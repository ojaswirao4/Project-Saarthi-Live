"""Live traffic data from TomTom, fetched by the server and passed to the apps through the hub.

Two TomTom APIs, with the key from keys.env (any name containing TOMTOM, e.g. TOMTOM_API_KEY=...):
  - Traffic Flow (flowSegmentData): the speed now and the usual free-flow speed on a road, at sample points along the
    area's main roads (from its OpenStreetMap network).
  - Traffic Incidents (incidentDetails): crashes, closures, road works, jams in the area now.

One fetch is shared by every app: the server checks an area only while someone from it is online, every few minutes,
and counts the calls of each TomTom API against a monthly budget kept just under TomTom's free monthly allowance for
that API (see BUDGET), kept in data/tomtom-usage.json. The month's budget is shared out day by day, and the checks are
spaced out so that each day's share lasts the day: the free allowance then lasts the whole month.
Python standard library only.
"""
import json
import math
import calendar
import os
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

def _tls():
    """Certificates to trust: Python's defaults, Windows' own store and certifi's list if installed (a server started
    by another program can miss one of them). Verification stays on."""
    ctx = ssl.create_default_context()
    for store in ('ROOT', 'CA'):
        try:
            for cert, enc, trust in ssl.enum_certificates(store):
                if enc == 'x509_asn' and (trust is True or '1.3.6.1.5.5.7.3.1' in trust):
                    try:
                        ctx.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(cert))
                    except ssl.SSLError:
                        pass
        except (AttributeError, OSError):
            pass  # not Windows
    try:
        import certifi
        ctx.load_verify_locations(certifi.where())
    except (ImportError, OSError, ssl.SSLError):
        pass
    return ctx


TLS = _tls()
FLOW_EVERY = 300        # seconds between two checks of one area
POINTS = 14             # sample points per area
GAP = 300               # metres between two sample points
# Calls a month for each TomTom API: a little under TomTom's free monthly allowance (docs.tomtom.com/pricing, Dec 2026:
# Traffic Flow segment data 20K, Traffic Incidents details 2.5K, traffic flow tiles 200K, Routing 20K, Reverse
# Geocoding 20K). Past the free allowance TomTom charges per 1,000 (EUR 1.00, 2.00, 0.10, 1.00, 1.00) from prepaid credit,
# or blocks the calls when there is none. To spend paid credit, raise these.
BUDGET = {'flow': 19000, 'inc': 2400, 'tiles': 190000, 'route': 19000, 'rgeo': 19000}
NAMES = {'flow': 'road speed', 'inc': 'incident', 'tiles': 'traffic tile', 'route': 'route', 'rgeo': 'road name'}
ACTIVE_HOURS = 12       # hours a day someone is assumed online: the checks are spaced so a day's share lasts this long
TILE_Z = 12             # one tile at zoom 12 is about 10 x 10 km here
# Speeds and incidents for the whole city around each area, not only the area itself: flow tiles (no road names,
# speed as a share of the usual speed) and one incidents call per city. Named speeds stay for the area's main roads.
REGIONS = {
    'noida': {'name': 'Noida', 'bbox': [77.29, 28.44, 77.47, 28.64], 'areas': ['fco', 's62', 's34']},
    'delhi': {'name': 'Central Delhi', 'bbox': [77.16, 28.57, 77.27, 28.67], 'areas': ['cp']},
}
REGION_OF = {a: r for r, v in REGIONS.items() for a in v['areas']}
SKIP_ROADS = {'Minor local road', 'Other road'}

ICON = {0: 'Unknown', 1: 'Crash', 2: 'Fog', 3: 'Dangerous conditions', 4: 'Rain', 5: 'Ice', 6: 'Jam', 7: 'Lane closed',
        8: 'Road closed', 9: 'Road works', 10: 'Wind', 11: 'Flooding', 14: 'Broken-down vehicle'}
INC_FIELDS = ('{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,'
              'events{description,code},startTime,endTime,from,to,length,delay,roadNumbers}}}')


def _encode(path):
    """Google's encoded polyline, from [(lat, lng), ...]."""
    out, plat, plng = [], 0, 0
    for lat, lng in path:
        ilat, ilng = int(round(lat * 1e5)), int(round(lng * 1e5))
        for v in (ilat - plat, ilng - plng):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1f)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plng = ilat, ilng
    return ''.join(out)


MANEUVER = {'TURN_LEFT': 'TURN_LEFT', 'TURN_RIGHT': 'TURN_RIGHT', 'BEAR_LEFT': 'TURN_SLIGHT_LEFT', 'BEAR_RIGHT': 'TURN_SLIGHT_RIGHT',
            'SHARP_LEFT': 'TURN_SHARP_LEFT', 'SHARP_RIGHT': 'TURN_SHARP_RIGHT', 'KEEP_LEFT': 'FORK_LEFT', 'KEEP_RIGHT': 'FORK_RIGHT',
            'MAKE_UTURN': 'UTURN_RIGHT', 'STRAIGHT': 'STRAIGHT', 'DEPART': 'DEPART', 'MOTORWAY_EXIT_LEFT': 'RAMP_LEFT',
            'MOTORWAY_EXIT_RIGHT': 'RAMP_RIGHT', 'ROUNDABOUT_LEFT': 'ROUNDABOUT_LEFT', 'ROUNDABOUT_RIGHT': 'ROUNDABOUT_RIGHT',
            'ROUNDABOUT_CROSS': 'ROUNDABOUT_LEFT', 'ROUNDABOUT_BACK': 'ROUNDABOUT_LEFT', 'ARRIVE': '', 'ENTER_MOTORWAY': 'MERGE', 'ENTER_FREEWAY': 'MERGE', 'ENTER_HIGHWAY': 'MERGE'}


def _google_shape(r):
    """One TomTom route as a Google Routes API route: path, times, traffic along it, and the turn-by-turn steps."""
    path = [(p['latitude'], p['longitude']) for leg in r.get('legs', []) for p in leg.get('points', [])]
    n = len(path)
    sm = r.get('summary', {})
    iv, at = [], 0  # traffic: TomTom names only the slow stretches; the rest is normal
    for sec in sorted((x for x in r.get('sections', []) if x.get('sectionType') == 'TRAFFIC'), key=lambda x: x.get('startPointIndex', 0)):
        a, b = sec.get('startPointIndex', 0), sec.get('endPointIndex', n - 1)
        if a < at or b <= a:
            continue
        if a > at:
            iv.append({'startPolylinePointIndex': at, 'endPolylinePointIndex': a, 'speed': 'NORMAL'})
        jam = sec.get('magnitudeOfDelay', 0) >= 3 or sec.get('simpleCategory') == 'ROAD_CLOSURE'
        iv.append({'startPolylinePointIndex': a, 'endPolylinePointIndex': b, 'speed': 'TRAFFIC_JAM' if jam else 'SLOW'})
        at = b
    if at < n - 1:
        iv.append({'startPolylinePointIndex': at, 'endPolylinePointIndex': n - 1, 'speed': 'NORMAL'})
    ins = (r.get('guidance') or {}).get('instructions') or []
    steps, streets = [], {}
    for i, x in enumerate(ins):
        nxt = ins[i + 1] if i + 1 < len(ins) else None
        m = max(0, (nxt['routeOffsetInMeters'] if nxt else sm.get('lengthInMeters', 0)) - x.get('routeOffsetInMeters', 0))
        a, b = x.get('pointIndex', 0), (nxt.get('pointIndex', n - 1) if nxt else n - 1)
        if x.get('street'):
            streets[x['street']] = streets.get(x['street'], 0) + m
        steps.append({'distanceMeters': m, 'staticDuration': f"{max(0, (nxt or {}).get('travelTimeInSeconds', sm.get('travelTimeInSeconds', 0)) - x.get('travelTimeInSeconds', 0))}s",
                      'navigationInstruction': {'instructions': x.get('message', ''), 'maneuver': MANEUVER.get(x.get('maneuver', ''), '')},
                      'polyline': {'encodedPolyline': _encode(path[a:b + 1] or path[a:a + 1])}})
    return {'duration': f"{sm.get('travelTimeInSeconds', 0)}s",
            'staticDuration': f"{sm.get('noTrafficTravelTimeInSeconds', sm.get('travelTimeInSeconds', 0))}s",
            'distanceMeters': sm.get('lengthInMeters', 0), 'description': max(streets, key=streets.get) if streets else '',
            'polyline': {'encodedPolyline': _encode(path)}, 'travelAdvisory': {'speedReadingIntervals': iv}, 'legs': [{'steps': steps}]}


class Feeds:
    def __init__(self, root, keys, broadcast):
        self.root, self.keys, self.broadcast = root, keys, broadcast
        self.usage_file = os.path.join(root, 'data', 'tomtom-usage.json')
        self.areas = self._areas()
        self.seen = {}        # area -> when someone from it was last online
        self.last = {}        # area -> when it was last checked
        self.latest = {}      # area -> {'flow': msg, 'inc': msg}
        self.status = {}      # area -> text of the last problem, or ''
        self.lock = threading.Lock()
        self.rcache = {}      # TomTom routes asked for in the last minute
        try:
            self.usage = json.load(open(self.usage_file, encoding='utf-8'))
        except (OSError, ValueError):
            self.usage = {}
        if 'month' not in self.usage:  # the old daily count: today's calls count towards this month (mostly road speeds)
            old = self.usage
            today = time.strftime('%Y-%m-%d')
            n = old.get('n', 0) if old.get('day') == today else 0
            t = old.get('tiles', 0) if old.get('day') == today else 0
            self.usage = {'month': today[:7], 'day': today, 'm': {'flow': n, 'tiles': t}, 'd': {'flow': n, 'tiles': t}, 'before': {}}
        self.rlast = {}       # region -> when its tiles were last fetched
        self.ilast = {}       # region -> when its incidents were last fetched

    # ------------------------------------------------------------ the key and the monthly budget
    def key(self):
        k = self.keys()
        for name, v in k.items():
            if 'TOMTOM' in name.upper() and v:
                return v
        return None

    def _roll(self):
        # a new day or a new month: start the counts again (the lock is held)
        day = time.strftime('%Y-%m-%d')
        u = self.usage
        if u.get('month') != day[:7]:
            u.update({'month': day[:7], 'm': {}, 'd': {}, 'before': {}, 'day': day})
        elif u.get('day') != day:
            u.update({'day': day, 'd': {}, 'before': dict(u.get('m', {}))})
        return u

    def share(self, kind):
        # calls of this kind allowed today: what was left of the month's budget at the start of today, split evenly
        # over the days left in the month (today included)
        with self.lock:
            u = self._roll()
            t = time.localtime()
            days = calendar.monthrange(t.tm_year, t.tm_mon)[1] - t.tm_mday + 1
            return max(0.0, (BUDGET[kind] - u['before'].get(kind, 0)) / days)

    def every(self, kind, cost, users=1):
        # seconds between two checks that cost `cost` calls each, done for `users` areas or cities, so that today's
        # share lasts ACTIVE_HOURS (never more often than every FLOW_EVERY seconds)
        sh = self.share(kind)
        return FLOW_EVERY if sh <= 0 else max(FLOW_EVERY, ACTIVE_HOURS * 3600 * cost * max(1, users) / sh)

    def _spend(self, n, kind):
        # count n calls of a kind. Road speeds, tiles and incidents keep to today's share; routes and road names (rare,
        # and needed when Google's own run out) may use the rest of the month's budget
        sh = self.share(kind) if kind in ('flow', 'tiles', 'inc') else None
        with self.lock:
            u = self._roll()
            m, d = u.setdefault('m', {}), u.setdefault('d', {})
            if m.get(kind, 0) + n > BUDGET[kind] or (sh is not None and d.get(kind, 0) + n > sh * 1.15):
                return False
            m[kind] = m.get(kind, 0) + n
            d[kind] = d.get(kind, 0) + n
            try:
                os.makedirs(os.path.dirname(self.usage_file), exist_ok=True)
                with open(self.usage_file, 'w', encoding='utf-8') as f:
                    json.dump(u, f)
            except OSError:
                pass
            return True

    def limit_text(self, kind):
        with self.lock:
            m = self._roll().get('m', {}).get(kind, 0)
        return (f"This month's free TomTom {NAMES[kind]} calls are used up ({BUDGET[kind]:,}); they start again on the 1st."
                if m >= BUDGET[kind] else f"Today's share of the monthly free TomTom {NAMES[kind]} calls is used up; checks resume tomorrow.")

    def info(self):
        with self.lock:
            u = self._roll()
            m, d, month = dict(u.get('m', {})), dict(u.get('d', {})), u['month']
        return {'tomtom': bool(self.key()), 'month': month,
                'budget': {k: {'month': BUDGET[k], 'usedMonth': m.get(k, 0), 'usedToday': d.get(k, 0), 'todayShare': int(self.share(k))} for k in BUDGET},
                'used': sum(d.values()), 'every': int(self.flow_every()),
                'regions': {r: {'name': v['name'], 'areas': v['areas'], 'checked': int(self.rlast.get(r, 0) * 1000)} for r, v in REGIONS.items()},
                'areas': {a: {'checked': int(self.last.get(a, 0) * 1000), 'problem': self.status.get(a, ''),
                              'points': len(v['points'])} for a, v in self.areas.items()}}

    # ------------------------------------------------------------ where to measure: the area's main roads
    def _areas(self):
        out = {}
        d = os.path.join(self.root, 'js', 'sim', 'networks')
        for fn in sorted(os.listdir(d)) if os.path.isdir(d) else []:
            if not fn.endswith('.js'):
                continue
            try:
                s = open(os.path.join(d, fn), encoding='utf-8').read()
                i = s.index('const N = ') + 10
                N = json.loads(s[i:s.index('\n', i)].rstrip().rstrip(';'))
            except (OSError, ValueError):
                continue
            lat0, lon0 = N['center']
            w, h = N['size']['w'], N['size']['h']
            kx, ky = math.cos(math.radians(lat0)) * 111320, 110540

            def ll(x, y):
                return [round(lat0 - (y - h / 2) / ky, 6), round(lon0 + (x - w / 2) / kx, 6)]
            # links of named roads, the biggest roads first, longest first
            links = []
            for L in N['links']:
                if L.get('kind', 'road') != 'road' or not L.get('name') or len(L.get('pts') or []) < 2:
                    continue
                pts = L['pts']
                ln = sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
                if ln < 60:
                    continue
                mid = pts[len(pts) // 2] if len(pts) > 2 else [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2]
                links.append((-(L.get('rank') or 0), -ln, L['name'], mid))
            links.sort()
            chosen, per_road = [], {}
            for _, _, name, mid in links:
                if len(chosen) >= POINTS:
                    break
                if per_road.get(name, 0) >= 3 or any(math.dist(mid, c[1]) < GAP for c in chosen):
                    continue
                chosen.append((name, mid))
                per_road[name] = per_road.get(name, 0) + 1
            sw, ne = ll(0, h), ll(w, 0)
            out[N['id']] = {'name': N.get('short') or N['id'],
                            'points': [{'road': n, 'lat': ll(*m)[0], 'lng': ll(*m)[1]} for n, m in chosen],
                            'bbox': [sw[1], sw[0], ne[1], ne[0]]}  # minLon, minLat, maxLon, maxLat
        return out

    # ------------------------------------------------------------ TomTom
    def _get(self, url):
        req = urllib.request.Request(url, headers={'Accept': 'application/json', 'User-Agent': 'SAARTHI-Live'})
        with urllib.request.urlopen(req, timeout=15, context=TLS) as r:
            return json.loads(r.read().decode('utf-8'))

    # ------------------------------------------------------------ routes, when Google's are refused
    def route(self, q):
        """TomTom Routing in live traffic, returned in the shape of Google's Routes API (so the apps need no change)."""
        key = self.key()
        if not key:
            return 503, {'error': 'no TomTom key for routes'}
        pts = [q['from']] + list(q.get('via') or []) + [q['to']]
        locs = ':'.join(f'{float(p[0]):.6f},{float(p[1]):.6f}' for p in pts)
        ck = (locs, bool(q.get('alternatives')), q.get('heading'))
        hit = self.rcache.get(ck)
        if hit and time.time() - hit[0] < 60:
            return 200, hit[1]
        if not self._spend(1, 'route'):
            return 429, {'error': "Route limit reached (Google's for today, TomTom's free routes for this month)"}
        alts = 2 if q.get('alternatives') and len(pts) == 2 else 0
        url = (f'https://api.tomtom.com/routing/1/calculateRoute/{locs}/json?key={urllib.parse.quote(key)}&traffic=true'
               f'&travelMode=car&routeType=fastest&computeTravelTimeFor=all&sectionType=traffic&instructionsType=text'
               f'&language=en-GB&maxAlternatives={alts}'
               + (f"&vehicleHeading={int(float(q['heading'])) % 360}" if q.get('heading') is not None else ''))
        try:
            d = self._get(url)
        except urllib.error.HTTPError as e:
            return e.code, {'error': f'TomTom route: HTTP {e.code}'}
        except (OSError, ValueError) as e:
            return 502, {'error': f'TomTom route: {e}'}
        out = {'routes': [_google_shape(r) for r in d.get('routes', [])], 'source': 'tomtom'}
        if len(self.rcache) > 300:
            self.rcache.clear()
        self.rcache[ck] = (time.time(), out)
        return 200, out

    def road_at(self, lat, lng):
        """TomTom reverse geocoding: the street at a point and its area (one call)."""
        key = self.key()
        if not key or not self._spend(1, 'rgeo'):
            return None, None
        try:
            d = self._get(f'https://api.tomtom.com/search/2/reverseGeocode/{float(lat):.6f},{float(lng):.6f}.json'
                          f'?key={urllib.parse.quote(key)}&returnRoadUse=false&language=en-GB')
        except (OSError, ValueError):
            return None, None
        a = ((d.get('addresses') or [{}])[0]).get('address') or {}
        return a.get('streetName') or None, a.get('municipalitySubdivision') or a.get('municipality') or None

    def flow_at(self, key, p):
        url = ('https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/16/json?unit=KMPH&point='
               f"{p['lat']},{p['lng']}&key={urllib.parse.quote(key)}")
        d = self._get(url).get('flowSegmentData') or {}
        pts = [[round(c['latitude'], 6), round(c['longitude'], 6)] for c in (d.get('coordinates') or {}).get('coordinate', [])]
        return {'road': p['road'], 'at': [p['lat'], p['lng']], 'cur': d.get('currentSpeed'), 'free': d.get('freeFlowSpeed'),
                'tt': d.get('currentTravelTime'), 'ftt': d.get('freeFlowTravelTime'), 'conf': d.get('confidence'),
                'closed': bool(d.get('roadClosure')), 'frc': d.get('frc'), 'pts': pts}

    def incidents(self, key, bbox):
        url = ('https://api.tomtom.com/traffic/services/5/incidentDetails?language=en-GB&timeValidityFilter=present'
               f"&bbox={','.join(str(round(v, 5)) for v in bbox)}&fields={urllib.parse.quote(INC_FIELDS)}&key={urllib.parse.quote(key)}")
        out = []
        for it in self._get(url).get('incidents') or []:
            pr, g = it.get('properties') or {}, it.get('geometry') or {}
            co = g.get('coordinates') or []
            pts = [[round(c[1], 6), round(c[0], 6)] for c in (co if g.get('type') == 'LineString' else [co])] if co else []
            if not pts:
                continue
            ev = pr.get('events') or []
            out.append({'id': pr.get('id') or f'{pts[0]}', 'kind': ICON.get(pr.get('iconCategory'), 'Incident'),
                        'icon': pr.get('iconCategory'), 'mag': pr.get('magnitudeOfDelay'),
                        'desc': '; '.join(e.get('description', '') for e in ev if e.get('description')),
                        'from': pr.get('from') or '', 'to': pr.get('to') or '', 'len': pr.get('length'),
                        'delay': pr.get('delay'), 'start': pr.get('startTime'), 'end': pr.get('endTime'),
                        'roads': pr.get('roadNumbers') or [], 'lat': pts[len(pts) // 2][0], 'lng': pts[len(pts) // 2][1], 'pts': pts})
        return out

    @staticmethod
    def _clip(pts, bbox, pad=0.004):
        """The part of a line inside the area (about 400 m around it), with one point either side kept."""
        x0, y0, x1, y1 = bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad
        inside = [y0 <= p[0] <= y1 and x0 <= p[1] <= x1 for p in pts]
        if not any(inside):
            return []
        i, j = inside.index(True), len(inside) - 1 - inside[::-1].index(True)
        return pts[max(0, i - 1): j + 2]

    def check(self, area):
        """Fetch the speeds and the incidents of one area now and send them to the apps."""
        A, key = self.areas.get(area), self.key()
        if not A or not key:
            return False
        if not self._spend(len(A['points']), 'flow'):
            self.status[area] = self.limit_text('flow')
            self.broadcast({'id': f'tt-st-{area}-{time.time()}', 'type': 'live-feed-status', 'area': area, 'at': int(time.time() * 1000), 'text': self.status[area]})
            return False
        self.last[area] = time.time()
        segs, seen, problem = [], set(), ''
        for p in A['points']:
            try:
                s = self.flow_at(key, p)
            except urllib.error.HTTPError as e:
                problem = f'TomTom flow: HTTP {e.code}'
                if e.code in (401, 403):
                    break
                continue
            except (OSError, ValueError) as e:
                problem = f'TomTom flow: {e}'
                continue
            s['pts'] = self._clip(s['pts'], A['bbox'])
            if len(s['pts']) < 2 or s['cur'] is None:
                continue
            sig = (tuple(s['pts'][0]), tuple(s['pts'][-1]))
            if sig in seen:
                continue
            seen.add(sig)
            segs.append(s)
        self.status[area] = problem
        now = int(time.time() * 1000)
        if segs or not problem:
            m = {'id': f'tt-flow-{area}-{now}', 'type': 'live-flow', 'area': area, 'at': now, 'src': 'TomTom', 'segs': segs, 'every': int(self.flow_every())}
            self.latest.setdefault(area, {})['flow'] = m
            self.broadcast(m)
        r = REGION_OF.get(area)
        if r:
            problem = self.check_region(r, key) or problem
        if problem:
            print(f'  {problem}', flush=True)
            self.broadcast({'id': f'tt-st-{area}-{now}', 'type': 'live-feed-status', 'area': area, 'at': now, 'text': problem})
        return True

    def check_region(self, r, key):
        """The whole city: flow tiles (speed against the usual speed on every road) and the incidents. Returns a problem or ''."""
        R = REGIONS[r]
        problem, now = '', int(time.time() * 1000)
        x0, y0 = tile_xy(R['bbox'][3], R['bbox'][0], TILE_Z)   # top left
        x1, y1 = tile_xy(R['bbox'][1], R['bbox'][2], TILE_Z)   # bottom right
        tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
        segs, measured = [], 0
        cities = self.live_regions()
        tiles_due = time.time() - self.rlast.get(r, 0) >= self.every('tiles', len(tiles), cities) - 20
        inc_due = time.time() - self.ilast.get(r, 0) >= self.every('inc', 1, cities) - 20
        if tiles_due and self._spend(len(tiles), 'tiles'):
            self.rlast[r] = time.time()
            for x, y in tiles:
                try:
                    t = decode_mvt(flow_tile(key, TILE_Z, x, y, 'relative'), TILE_Z, x, y)
                except urllib.error.HTTPError as e:
                    problem = f'TomTom flow tiles: HTTP {e.code}'; continue
                except (OSError, ValueError) as e:
                    problem = f'TomTom flow tiles: {e}'; continue
                for row in t.get('Traffic flow', []):
                    p = row['props']
                    lvl, typ = p.get('traffic_level'), p.get('road_type', '')
                    if lvl is None or typ in SKIP_ROADS:
                        continue
                    for line in row['lines']:
                        line = [q for q in line if R['bbox'][1] - 0.01 <= q[0] <= R['bbox'][3] + 0.01 and R['bbox'][0] - 0.01 <= q[1] <= R['bbox'][2] + 0.01]
                        if len(line) < 2:
                            continue
                        measured += 1
                        if lvl < 0.75:  # only slow roads are sent: Google's own traffic colours already show the rest
                            segs.append({'l': round(lvl, 2), 't': typ, 'p': [[round(a, 5), round(b, 5)] for a, b in line]})
            m = {'id': f'tt-tiles-{r}-{now}', 'type': 'live-tiles', 'region': r, 'regionName': R['name'], 'areas': R['areas'],
                 'at': now, 'src': 'TomTom', 'measured': measured, 'segs': segs}
            self.latest.setdefault('r:' + r, {})['tiles'] = m
            self.broadcast(m)
        elif tiles_due:
            problem = self.limit_text('tiles')
        if inc_due and self._spend(1, 'inc'):
            self.ilast[r] = time.time()
            try:
                inc = self.incidents(key, R['bbox'])
                m = {'id': f'tt-inc-{r}-{now}', 'type': 'live-incidents', 'region': r, 'regionName': R['name'], 'areas': R['areas'],
                     'at': now, 'src': 'TomTom', 'items': inc}
                self.latest.setdefault('r:' + r, {})['inc'] = m
                self.broadcast(m)
            except urllib.error.HTTPError as e:
                problem = problem or f'TomTom incidents: HTTP {e.code}'
            except (OSError, ValueError) as e:
                problem = problem or f'TomTom incidents: {e}'
        return problem

    def latest_for(self, area):
        return list(self.latest.get(area, {}).values()) + list(self.latest.get('r:' + REGION_OF.get(area, ''), {}).values())

    # ------------------------------------------------------------ the loop
    def live_areas(self):
        return [a for a in self.areas if time.time() - self.seen.get(a, 0) < 120]

    def live_regions(self):
        return len({REGION_OF.get(a) for a in self.live_areas()}) or 1

    def flow_every(self):
        # seconds between two road-speed checks of one area, so today's share lasts the day for every area online
        return self.every('flow', POINTS, len(self.live_areas()) or 1)

    def online(self, area):
        if area in self.areas:
            self.seen[area] = time.time()
            if time.time() - self.last.get(area, 0) > self.flow_every():  # first person in: check now if one is due
                self.last[area] = time.time()
                threading.Thread(target=self.check, args=(area,), daemon=True).start()

    def backlog(self):
        return [m for v in self.latest.values() for m in v.values()]

    def run(self):
        while True:
            time.sleep(15)
            if not self.key():
                continue
            now = time.time()
            for area in list(self.areas):
                if now - self.seen.get(area, 0) < 120 and now - self.last.get(area, 0) >= self.flow_every():
                    try:
                        self.check(area)
                    except Exception as e:  # a bad answer must not stop the loop
                        print(f'  TomTom: {e}', flush=True)

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()


# ------------------------------------------------------------------ traffic flow tiles (one call: about 10 x 10 km)
def _varint(b, i):
    r = s = 0
    while True:
        c = b[i]; i += 1
        r |= (c & 0x7f) << s; s += 7
        if c < 0x80:
            return r, i


def _fields(b):
    """Protocol buffer fields of one message: (field number, wire type, value)."""
    i, n = 0, len(b)
    while i < n:
        k, i = _varint(b, i)
        f, w = k >> 3, k & 7
        if w == 0:
            v, i = _varint(b, i)
        elif w == 1:
            v, i = b[i:i + 8], i + 8
        elif w == 2:
            ln, i = _varint(b, i); v, i = b[i:i + ln], i + ln
        elif w == 5:
            v, i = b[i:i + 4], i + 4
        else:
            raise ValueError('bad protobuf')
        yield f, w, v


def _packed(b):
    out, i = [], 0
    while i < len(b):
        v, i = _varint(b, i); out.append(v)
    return out


def _value(b):
    import struct
    for f, w, v in _fields(b):
        if f == 1: return v.decode('utf-8', 'replace')
        if f == 2: return struct.unpack('<f', v)[0]
        if f == 3: return struct.unpack('<d', v)[0]
        if f in (4, 5): return v
        if f == 6: return (v >> 1) ^ -(v & 1)
        if f == 7: return bool(v)
    return None


def decode_mvt(data, z, tx, ty):
    """A Mapbox vector tile -> {layer: [{'props': {...}, 'lines': [[[lat, lng], ...], ...]}]}."""
    import gzip
    if data[:2] == b'\x1f\x8b':
        data = gzip.decompress(data)
    out = {}
    n = 2 ** z
    for f, w, layer in _fields(data):
        if f != 3:
            continue
        name, feats, keys, vals, extent = '', [], [], [], 4096
        for g, _, v in _fields(layer):
            if g == 1: name = v.decode()
            elif g == 2: feats.append(v)
            elif g == 3: keys.append(v.decode())
            elif g == 4: vals.append(_value(v))
            elif g == 5: extent = v
        rows = []
        for fb in feats:
            tags, geom = [], []
            for g, w2, v in _fields(fb):
                if g == 2: tags = _packed(v)
                elif g == 4: geom = _packed(v)
            props = {keys[tags[i]]: vals[tags[i + 1]] for i in range(0, len(tags) - 1, 2)}
            lines, cur, x = [], None, 0
            y, i = 0, 0
            while i < len(geom):
                cmd, cnt = geom[i] & 7, geom[i] >> 3; i += 1
                if cmd in (1, 2):
                    for _ in range(cnt):
                        dx, dy = geom[i], geom[i + 1]; i += 2
                        x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1)
                        lng = (tx + x / extent) / n * 360 - 180
                        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty + y / extent) / n))))
                        if cmd == 1:
                            cur = [[round(lat, 6), round(lng, 6)]]; lines.append(cur)
                        else:
                            cur.append([round(lat, 6), round(lng, 6)])
            rows.append({'props': props, 'lines': lines})
        out[name] = rows
    return out


def tile_xy(lat, lng, z):
    n = 2 ** z
    r = math.radians(lat)
    return int((lng + 180) / 360 * n), int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)


def flow_tile(key, z, x, y, style='relative'):
    url = f'https://api.tomtom.com/traffic/map/4/tile/flow/{style}/{z}/{x}/{y}.pbf?key={urllib.parse.quote(key)}'
    req = urllib.request.Request(url, headers={'User-Agent': 'SAARTHI-Live'})
    with urllib.request.urlopen(req, timeout=20, context=TLS) as r:
        return r.read()
