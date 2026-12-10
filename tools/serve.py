"""Serve SAARTHI Live locally and link its three apps (citizen, controller, police).

SAARTHI Live runs on Google Maps: live traffic, real routes and travel times in traffic, real place search and
the phone's GPS. The server holds the Google key and makes the Routes, Places and Geocoding requests for the
apps; the map itself is drawn by the Maps JavaScript API in the browser.

  python tools/serve.py              → http://localhost:8767 on this computer only
  python tools/serve.py 8766         → another port
  python tools/serve.py 8766 lan     → also reachable from phones on the same Wi-Fi (http://<this PC's IP>:8766)

Opened as plain files the apps still link up between tabs of one browser; the server adds other devices.
It also keeps the street map working: OpenStreetMap's tile servers refuse a page with no web address.
Python standard library only: nothing to install.
"""
import hashlib
import math
import json
import re
import os
import queue
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from live_feeds import Feeds  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import open_db  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8767
LAN = 'lan' in sys.argv[2:]
DB = open_db(ROOT)
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
         '.svg': 'image/svg+xml', '.png': 'image/png', '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream',
         '.txt': 'text/plain; charset=utf-8', '.gz': 'application/gzip'}
# Cross-origin isolation lets the offline speech model (Whisper, in vendor/ and models/) use all CPU cores.
# 'credentialless' keeps the map tiles and web fonts from other sites loading as before.
ISOLATE = {}  # no offline speech model here; Google Maps loads its scripts from Google's servers

# ------------------------------------------------------------------ cloud voice (optional)
# ElevenLabs reads notifications aloud in the citizen app; Deepgram turns all speech into text (controller, citizen, police).
# The keys stay on this computer, in keys.env next to this project (kept out of git), or in environment variables:
#   ELEVENLABS_API_KEY=...   DEEPGRAM_API_KEY=...   (optional: ELEVENLABS_VOICE_ID=..., ELEVENLABS_MODEL=...)
# Read on every request, so a key added while the server runs works straight away. Without keys the apps use
# the browser's voice and the offline speech model instead.
#   GOOGLE_MAPS_API_KEY=...  (Maps JavaScript, Routes, Places (New) and Geocoding APIs enabled on it)
# A key missing here is also looked for in the keys.env of "Project Saarthi Modified" next to this folder.
KEYS_FILE = os.path.join(ROOT, 'keys.env')
# The offline speech models (Whisper, Vosk, e5): from this folder if downloaded here (python tools/get_speech_model.py),
# otherwise from the "Project Saarthi Modified" folder next to it, where they already are.
SPEECH_ROOT = next((d for d in (ROOT, os.path.join(os.path.dirname(ROOT), 'Project Saarthi Modified'))
                    if os.path.isdir(os.path.join(d, 'models')) and os.path.isdir(os.path.join(d, 'vendor'))), None)
KEYS_FALLBACK = os.path.join(os.path.dirname(ROOT), 'Project Saarthi Modified', 'keys.env')


def _read_keys(path):
    out = {}
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    k, v = line.split('=', 1)
                    if v.strip():
                        out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def keys():
    out = _read_keys(KEYS_FALLBACK)
    out.update(_read_keys(KEYS_FILE))
    for k in ('ELEVENLABS_API_KEY', 'DEEPGRAM_API_KEY', 'ELEVENLABS_VOICE_ID', 'ELEVENLABS_MODEL', 'GOOGLE_MAPS_API_KEY'):
        if os.environ.get(k) and not out.get(k):
            out[k] = os.environ[k]
    return out


tts_cache = {}  # the same notice read twice costs one request
voices_for = {}  # API key -> {'ids': Indian-accent female voices to try, 'at': when looked up}
free_plan = set()  # API keys whose plan cannot use Voice Library voices through the API


def _eleven_json(url, key):
    req = urllib.request.Request(url, headers={'xi-api-key': key, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


def indian_female_voices(key):
    """Indian-accent female voices: the account's own (My Voices, e.g. one made with Voice Design) first, then
    the ElevenLabs Voice Library (paid plans only)."""
    own, lib = [], []
    try:
        for v in _eleven_json('https://api.elevenlabs.io/v2/voices?page_size=100', key).get('voices', []):
            lab = {str(a).lower(): str(b).lower() for a, b in (v.get('labels') or {}).items()}
            about = f"{' '.join(lab.values())} {v.get('description') or ''} {v.get('name', '')}".lower()
            if 'indian' in about and lab.get('gender', 'female') != 'male' and ' male' not in f' {about}'.replace('female', ''):
                (lib if v.get('category') == 'professional' and v.get('sharing') else own).append(v['voice_id'])
    except (OSError, ValueError, KeyError):
        pass
    if key not in free_plan:
        for q in ('accent=indian', 'search=indian'):
            try:
                for v in _eleven_json(f'https://api.elevenlabs.io/v1/shared-voices?gender=female&language=en&page_size=20&{q}', key).get('voices', []):
                    about = f"{v.get('accent', '')} {v.get('description', '')} {v.get('name', '')}".lower()
                    if 'indian' in about and str(v.get('gender', '')).lower() == 'female':
                        lib.append(v['voice_id'])
            except (OSError, ValueError, KeyError):
                pass
    return list(dict.fromkeys(own)), list(dict.fromkeys(lib))[:4]


design_tried = {}  # API key -> when an Indian voice was last designed or tried (tried again 2 minutes after a failure)
INDIAN_VOICE = {
    'name': 'Saarthi Indian female',
    'description': ('A warm, clear Indian woman in her late twenties with a natural Indian English accent, '
                    'speaking calmly and politely at a steady pace, like a navigation assistant in a car.'),
    'text': ('Traffic alert. Lieutenant Vijyant Thapar Marg is closed near Tulsi Marg because of waterlogging. '
             'There is a way round through Dadri Road. Say yes to take it, or no to keep your route.'),
}


def _eleven_post(url, key, body, timeout=60):
    req = urllib.request.Request(url, data=json.dumps(body).encode('utf-8'), method='POST',
                                 headers={'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def design_indian_voice(key):
    """The account has no Indian-accent female voice of its own: design one with ElevenLabs Voice Design and save it
    under My Voices as "Saarthi Indian female" (the free plan can use its own voices through the API). Once only:
    after that it is found among the account's voices."""
    d = INDIAN_VOICE
    try:
        out = _eleven_post('https://api.elevenlabs.io/v1/text-to-voice/design?output_format=mp3_22050_32', key,
                           {'voice_description': d['description'], 'text': d['text'], 'model_id': 'eleven_multilingual_ttv_v2'}, timeout=90)
        previews = out.get('previews') or []
        if not previews:
            print('  ElevenLabs: Voice Design returned no voice', flush=True)
            return None
        made = _eleven_post('https://api.elevenlabs.io/v1/text-to-voice', key,
                            {'voice_name': d['name'], 'voice_description': d['description'], 'generated_voice_id': previews[0]['generated_voice_id'],
                             'labels': {'accent': 'indian', 'gender': 'female', 'use_case': 'navigation'}})
        print(f'  ElevenLabs: made the voice "{d["name"]}" (Indian accent, female) in your ElevenLabs account; it reads the citizen app from now on', flush=True)
        return made.get('voice_id')
    except urllib.error.HTTPError as e:
        body = e.read()[:300]
        print(f'  ElevenLabs: could not make an Indian voice with Voice Design (error {e.code} {body!r}). '
              'The API key may need the Voice Generation permission, or make one on elevenlabs.io (Voices > Voice Design, '
              'describe an Indian woman) and it will be used.', flush=True)
    except (OSError, ValueError, KeyError) as e:
        print(f'  ElevenLabs: Voice Design: {e}', flush=True)
    return None


def eleven_tts(text):
    """Speech in an Indian-accent female voice. When the account has none it can use (the free plan cannot use
    Voice Library voices through the API), 409: the app then uses the browser's Indian voice instead."""
    k = keys()
    key = k.get('ELEVENLABS_API_KEY')
    if not key:
        return 503, b'no ElevenLabs key', 'text/plain'
    model = k.get('ELEVENLABS_MODEL') or 'eleven_flash_v2_5'  # fast, and speaks Hindi too
    chosen = k.get('ELEVENLABS_VOICE_ID')                     # a voice set in keys.env wins
    tag = hashlib.sha1(f'{chosen}|{model}|{text}'.encode('utf-8')).hexdigest()
    if tag in tts_cache:
        return 200, tts_cache[tag], 'audio/mpeg'
    if chosen:
        tries = [chosen]
    else:
        got = voices_for.get(key)
        if not got or (not got['own'] and time.time() - got['at'] > 120):  # none yet: look again every 2 minutes
            own, lib = indian_female_voices(key)
            got = voices_for[key] = {'ids': own + lib, 'own': set(own), 'at': time.time()}
            print(f'  ElevenLabs: Indian-accent female voices: {len(own)} of your own, {len(lib)} in the Voice Library', flush=True)
        if not got['own'] and time.time() - design_tried.get(key, 0) > 120:  # none of its own: make one, the free plan can use it
            design_tried[key] = time.time()
            vid = design_indian_voice(key)
            if vid:
                got['ids'].insert(0, vid); got['own'].add(vid)
        tries = list(got['ids'])
    for voice in tries:
        if not chosen and key in free_plan and voice not in voices_for[key]['own']:
            continue  # a library voice: not on this plan
        req = urllib.request.Request(
            f'https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128',
            data=json.dumps({'text': text, 'model_id': model}).encode('utf-8'),
            headers={'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg'}, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                audio = r.read()
        except urllib.error.HTTPError as e:
            body = e.read()[:300]
            if e.code == 401 or e.code >= 500:
                print(f'  ElevenLabs: error {e.code} {body!r}', flush=True)
                return 502, b'ElevenLabs error', 'text/plain'  # a bad key or the service is down: another voice will not help
            if b'free_users' in body or b'paid_plan' in body:
                if key not in free_plan:
                    print('  ElevenLabs: this plan cannot use Voice Library voices through the API. For an Indian voice, make one'
                          ' with Voice Design (name it e.g. "Indian female") or upgrade; until then the browser\'s Indian voice reads.', flush=True)
                free_plan.add(key)
            else:
                print(f'  ElevenLabs: voice {voice}: error {e.code} {body!r}', flush=True)
            if not chosen and voice in voices_for[key]['ids']:
                voices_for[key]['ids'].remove(voice)  # skip it from now on
            continue
        except OSError as e:
            print(f'  ElevenLabs: {e}', flush=True)
            return 502, b'ElevenLabs unreachable', 'text/plain'
        if not chosen:
            ids = voices_for[key]['ids']
            ids.insert(0, ids.pop(ids.index(voice)))  # the voice that works goes first
        if len(tts_cache) > 200:
            tts_cache.clear()
        tts_cache[tag] = audio
        return 200, audio, 'audio/mpeg'
    return 409, b'no Indian-accent voice this ElevenLabs plan can use', 'text/plain'


def deepgram_stt(audio, lang, keyterms):
    key = keys().get('DEEPGRAM_API_KEY')
    if not key:
        return 503, {'error': 'no Deepgram key'}
    hindi = (lang or '').startswith('hi')
    # Nova-3 for English, with the area's road and place names as key terms; Nova-2 for Hindi
    base = [('model', 'nova-2'), ('language', 'hi')] if hindi else [('model', 'nova-3'), ('language', 'en')]
    base += [('smart_format', 'true'), ('punctuate', 'true')]
    tries = [base + [('keyterm', t) for t in keyterms[:60]]] if keyterms and not hindi else []
    tries.append(base)
    err = None
    for params in tries:
        req = urllib.request.Request('https://api.deepgram.com/v1/listen?' + urllib.parse.urlencode(params), data=audio,
                                     headers={'Authorization': f'Token {key}', 'Content-Type': 'audio/wav'}, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                out = json.loads(r.read().decode('utf-8'))
            alt = out['results']['channels'][0]['alternatives'][0]
            return 200, {'text': alt.get('transcript', ''), 'confidence': alt.get('confidence')}
        except urllib.error.HTTPError as e:
            err = f'error {e.code} {e.read()[:200]!r}'
            if e.code != 400:
                break  # a bad key or no credit: trying again will not help
        except (OSError, KeyError, IndexError, ValueError) as e:
            err = str(e)
            break
    print(f'  Deepgram: {err}', flush=True)
    return 502, {'error': 'Deepgram failed'}


# ------------------------------------------------------------------ Google Maps Platform (live data)
gcache = {}  # small cache: the same place search or address twice costs one request


def _gkey():
    return keys().get('GOOGLE_MAPS_API_KEY')


def _google(url, body=None, mask=None, ttl=0):
    """A request to a Google Maps Platform API with the key from keys.env. Returns (status, json)."""
    key = _gkey()
    if not key:
        return 503, {'error': 'no Google key: add GOOGLE_MAPS_API_KEY to keys.env'}
    ck = (url, json.dumps(body, sort_keys=True) if body is not None else '', mask)
    hit = gcache.get(ck)
    if ttl and hit and time.time() - hit[0] < ttl:
        return 200, hit[1]
    headers = {'X-Goog-Api-Key': key, 'Content-Type': 'application/json'}
    if mask:
        headers['X-Goog-FieldMask'] = mask
    if 'maps.googleapis.com' in url:  # the older web-service style (Geocoding): the key goes in the query
        url += ('&' if '?' in url else '?') + 'key=' + urllib.parse.quote(key)
        headers = {}
    req = urllib.request.Request(url, data=json.dumps(body).encode('utf-8') if body is not None else None,
                                 method='POST' if body is not None else 'GET', headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            out = json.loads(r.read().decode('utf-8'))
        if ttl:
            if len(gcache) > 500:
                gcache.clear()
            gcache[ck] = (time.time(), out)
        return 200, out
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read().decode('utf-8'))
            msg = (err.get('error') or {}).get('message') or str(err)[:300]
        except (ValueError, AttributeError):
            msg = f'HTTP {e.code}'
        print(f'  Google: {msg}', flush=True)
        return e.code, {'error': msg}
    except (OSError, ValueError) as e:
        print(f'  Google: {e}', flush=True)
        return 502, {'error': str(e)}


ROUTE_MASK = ('routes.duration,routes.staticDuration,routes.distanceMeters,routes.description,routes.polyline.encodedPolyline,'
              'routes.travelAdvisory.speedReadingIntervals,routes.legs.steps.distanceMeters,routes.legs.steps.staticDuration,'
              'routes.legs.steps.navigationInstruction,routes.legs.steps.polyline.encodedPolyline')


def g_route(q):
    """Routes API: driving routes in today's live traffic, with the traffic along each one (normal / slow / jam)."""
    def ll(p):
        return {'location': {'latLng': {'latitude': float(p[0]), 'longitude': float(p[1])}}}
    body = {'origin': ll(q['from']), 'destination': ll(q['to']), 'travelMode': 'DRIVE', 'routingPreference': 'TRAFFIC_AWARE_OPTIMAL',
            'computeAlternativeRoutes': bool(q.get('alternatives')), 'polylineQuality': 'HIGH_QUALITY',
            'extraComputations': ['TRAFFIC_ON_POLYLINE'], 'languageCode': 'en-IN', 'units': 'METRIC'}
    if q.get('heading') is not None:  # the way the car faces at the start: on a divided road, picks the carriageway
        body['origin']['location']['heading'] = int(float(q['heading'])) % 360
    if q.get('via'):
        body['intermediates'] = [dict(ll(p), via=True) for p in q['via']]
        body['computeAlternativeRoutes'] = False
    global GROUTE_OFF
    if time.time() >= GROUTE_OFF:
        code, out = _google('https://routes.googleapis.com/directions/v2:computeRoutes', body, ROUTE_MASK)
        if code == 200 or code == 400:
            return code, out
        if code in (403, 429):  # quota for the day used up, or the API refused: TomTom for half an hour, then Google again
            GROUTE_OFF = time.time() + 1800
            print(f"  Google routes refused ({out.get('error', code)}); TomTom routes for the next 30 min", flush=True)
    tcode, tout = FEEDS.route(q)
    return tcode, tout


GROUTE_OFF = 0  # time until which routes come from TomTom (Google's route quota was used up)


def g_places(text, lat, lng):
    """Places API (New) autocomplete, near the user."""
    body = {'input': text, 'languageCode': 'en', 'includedRegionCodes': ['in']}
    if lat and lng:
        body['locationBias'] = {'circle': {'center': {'latitude': float(lat), 'longitude': float(lng)}, 'radius': 30000.0}}
        body['origin'] = {'latitude': float(lat), 'longitude': float(lng)}
    code, out = _google('https://places.googleapis.com/v1/places:autocomplete', body, None, ttl=600)
    if code != 200:
        return code, out
    res = []
    for sg in out.get('suggestions', []):
        p = sg.get('placePrediction')
        if not p:
            continue
        sf = p.get('structuredFormat') or {}
        res.append({'id': p.get('placeId'), 'name': (sf.get('mainText') or {}).get('text') or (p.get('text') or {}).get('text'),
                    'more': (sf.get('secondaryText') or {}).get('text', ''),
                    'km': round(p['distanceMeters'] / 1000, 1) if p.get('distanceMeters') else None})
    return 200, {'places': res}


def g_nearby(kind, lat, lng, q=''):
    """Places API (New): the places of one kind nearest a point (e.g. hospitals for an ambulance), nearest first;
    with q, a text search for that kind near the point."""
    lat, lng = float(lat), float(lng)
    mask = 'places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.location'
    if q:
        body = {'textQuery': q, 'includedType': kind, 'languageCode': 'en', 'rankPreference': 'DISTANCE', 'pageSize': 20,
                'locationBias': {'circle': {'center': {'latitude': lat, 'longitude': lng}, 'radius': 15000.0}}}
        code, out = _google('https://places.googleapis.com/v1/places:searchText', body, mask, ttl=600)
    else:
        body = {'includedTypes': [kind], 'maxResultCount': 20, 'rankPreference': 'DISTANCE', 'languageCode': 'en',
                'locationRestriction': {'circle': {'center': {'latitude': lat, 'longitude': lng}, 'radius': 6000.0}}}
        code, out = _google('https://places.googleapis.com/v1/places:searchNearby', body, mask, ttl=3600)
    if code != 200:
        return code, out
    res = []
    for p in out.get('places', []):
        loc = p.get('location') or {}
        if loc.get('latitude') is None:
            continue
        k = math.cos(math.radians(lat)) * 111320
        d = math.hypot((loc['longitude'] - lng) * k, (loc['latitude'] - lat) * 110540)
        res.append({'id': p.get('id'), 'name': (p.get('displayName') or {}).get('text'), 'more': p.get('shortFormattedAddress') or p.get('formattedAddress') or '',
                    'lat': loc['latitude'], 'lng': loc['longitude'], 'km': round(d / 1000, 1)})
    if kind == 'hospital':  # Google tags many doctors' rooms as hospitals: keep the ones named as one, if any
        real = [p for p in res if re.search(r'(?i)hospital|medical|aiims|institute|nursing home|health ?cent|trauma|dispensary', p['name'] or '')
                and not re.search(r'(?i)^dr\.? |surgery$|dental|skin|eye care|physio|corporate|office\b', p['name'] or '')]
        res = real or res
    return 200, {'places': res}


def g_place(pid):
    """Places API (New) details: where a chosen place is."""
    code, out = _google('https://places.googleapis.com/v1/places/' + urllib.parse.quote(pid), None, 'id,displayName,formattedAddress,location', ttl=86400)
    if code != 200:
        return code, out
    loc = out.get('location') or {}
    return 200, {'id': out.get('id'), 'name': (out.get('displayName') or {}).get('text'), 'address': out.get('formattedAddress'),
                 'lat': loc.get('latitude'), 'lng': loc.get('longitude')}


GEO_WARNED = False


def g_road_alt(lat, lng):
    """The road at a point without the Geocoding API: the addresses of the places nearest the point (Places API),
    and else TomTom's reverse geocoding."""
    lat, lng = float(lat), float(lng)
    road = area = address = None
    body = {'maxResultCount': 10, 'rankPreference': 'DISTANCE', 'languageCode': 'en',
            'locationRestriction': {'circle': {'center': {'latitude': lat, 'longitude': lng}, 'radius': 120.0}}}
    code, out = _google('https://places.googleapis.com/v1/places:searchNearby', body,
                        'places.addressComponents,places.formattedAddress', ttl=3600)
    if code == 200:
        # the road named most often in the addresses around (the nearest count more); shop-written spellings vary
        votes, names = {}, {}
        for i, p in enumerate(out.get('places', [])):
            for c in p.get('addressComponents', []):
                t, name = c.get('types', []), (c.get('longText') or '').strip()
                if 'route' in t and name and not re.match(r'(?i)(way to|near|opp|behind|main$)', name):
                    k = re.sub(r'(?i)\b(road|rd|marg)\b\.?', 'rd', name).lower()
                    votes[k] = votes.get(k, 0) + 10 - i
                    if k not in names or (names[k].islower() and not name.islower()):
                        names[k] = name
                if not area and ('sublocality_level_1' in t or 'sublocality' in t or 'neighborhood' in t):
                    area = c.get('longText')
        if votes:
            road = names[max(votes, key=votes.get)]
            if road.islower():
                road = road.title()
    if not road:  # TomTom's reverse geocoding (one call)
        r2, a2 = FEEDS.road_at(lat, lng)
        road, area = road or r2, area or a2
    return 200, {'road': road, 'area': area, 'address': address}


def g_road(lat, lng):
    """Geocoding API, reverse: the road at a point (for a report or a closure) and the locality."""
    code, out = _google(f'https://maps.googleapis.com/maps/api/geocode/json?latlng={float(lat):.6f},{float(lng):.6f}&language=en', ttl=3600)
    if code != 200:
        return code, out
    if out.get('status') not in ('OK', 'ZERO_RESULTS'):
        global GEO_WARNED
        if not GEO_WARNED:
            print(f"  Google geocoding: {out.get('status')} {out.get('error_message', '')}; finding road names with Places + Routes instead", flush=True)
            GEO_WARNED = True
        return g_road_alt(lat, lng)
    road = area = None
    for r in out.get('results', []):
        for c in r.get('address_components', []):
            t = c.get('types', [])
            if not road and 'route' in t:
                road = c.get('long_name')
            if not area and ('sublocality_level_1' in t or 'sublocality' in t or 'neighborhood' in t):
                area = c.get('long_name')
        if road and area:
            break
    if not area:
        for r in out.get('results', []):
            for c in r.get('address_components', []):
                if 'locality' in c.get('types', []):
                    area = c.get('long_name')
                    break
            if area:
                break
    return 200, {'road': road, 'area': area, 'address': (out.get('results') or [{}])[0].get('formatted_address')}


# ------------------------------------------------------------------ hub: relay messages between the apps
KEEP = {'advisory', 'advisory-clear', 'report', 'report-update', 'task', 'task-status', 'receipt', 'signal-request', 'signal-reply', 'notice', 'plan-notice', 'notice-receipt'}
lock = threading.Lock()
# Every start of the server is a fresh demo: no advisories, reports or tasks from before (they stay in the database
# for the History page). `python tools/serve.py 8766 keep` carries on from the last 12 hours instead.
KEEP_OLD = 'keep' in sys.argv[2:]
EPOCH = str(int(time.time() * 1000))  # changes at each start and each reset: browsers drop their copy of older messages
kept = DB.journal() if KEEP_OLD else []  # messages an app opened later needs (advisories, reports, tasks...)
fresh = {}               # presence per sender, traffic per area: only the latest
clients = set()          # one queue per open event stream
# The officers' signal survey (signal working / not working / no signal here / a signal OSM does not have) is field
# data: kept in data/signal-survey.json across restarts and resets.
SURVEY_FILE = os.path.join(ROOT, 'data', 'signal-survey.json')
try:
    survey = json.load(open(SURVEY_FILE, encoding='utf-8'))
except (OSError, ValueError):
    survey = []


def relay(m):
    global kept
    DB.record(m)         # every advisory, report, task, update, action and login goes into the database
    t = m.get('type')
    with lock:
        if t == 'reset':
            global EPOCH
            kept = []; fresh.clear(); EPOCH = str(int(time.time() * 1000))
        elif t == 'signal-survey':
            global survey
            survey = (survey + [m])[-2000:]
            try:
                os.makedirs(os.path.dirname(SURVEY_FILE), exist_ok=True)
                with open(SURVEY_FILE, 'w', encoding='utf-8') as fh:
                    json.dump(survey, fh, ensure_ascii=False)
            except OSError:
                pass
        elif t in KEEP:
            kept.append(m)
            if len(kept) > 400:
                kept = kept[-400:]
        elif t == 'presence':
            fresh['p:' + str(m.get('from'))] = m
            FEEDS.online(m.get('area'))
        elif t == 'bye':
            fresh.pop('p:' + str(m.get('from')), None)
        elif t == 'traffic':
            fresh['t:' + str(m.get('area'))] = m
        line = f'data: {json.dumps(m, ensure_ascii=False)}\n\n'.encode('utf-8')
        for q in list(clients):
            q.put(line)


def feed_send(m):  # live data for the apps: sent to everyone, not kept in the database
    line = ('data: ' + json.dumps(m, ensure_ascii=False) + '\n\n').encode('utf-8')
    with lock:
        for q in list(clients):
            q.put(line)


# live speeds and incidents from TomTom (tools/live_feeds.py)
FEEDS = Feeds(ROOT, keys, feed_send)


class Handler(BaseHTTPRequestHandler):
    server_version = 'SAARTHI'

    def log_message(self, *a):  # quiet
        pass

    def _path(self):
        return urllib.parse.urlsplit(self.path).path

    def _send(self, code, body=b'', headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body and self.command != 'HEAD':
            self.wfile.write(body)

    def do_GET(self):
        url = self._path()
        if url.endswith('/hub/stream'):
            return self._stream()
        if url.endswith('/api/epoch'):  # this demo run: a browser holding messages from an older one drops them
            return self._send(200, json.dumps({'epoch': EPOCH}).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/voice'):  # which cloud voice services have a key (never the keys themselves)
            k = keys()
            out = {'tts': bool(k.get('ELEVENLABS_API_KEY')), 'stt': bool(k.get('DEEPGRAM_API_KEY'))}
            return self._send(200, json.dumps(out).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/feeds'):  # which live data sources are on, and today's TomTom calls (never the key)
            return self._send(200, json.dumps(FEEDS.info()).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/feeds/latest'):  # ?area=fco: the last speeds and incidents, for a page that just opened
            a = (urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('area') or [''])[0]
            return self._send(200, json.dumps(FEEDS.latest_for(a)).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/feeds/check'):  # ?area=fco: check now (at most once a minute)
            a = (urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('area') or [''])[0]
            ok = time.time() - FEEDS.last.get(a, 0) > 60 and FEEDS.check(a)
            return self._send(200, json.dumps({'checked': bool(ok), **FEEDS.info()}).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/config'):  # the Maps JavaScript key (a browser key: restrict it to this site in Google Cloud)
            key = _gkey()
            return self._send(200, json.dumps({'maps': bool(key), 'mapsKey': key or ''}).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/places') or url.endswith('/api/place') or url.endswith('/api/road') or url.endswith('/api/nearby'):
            q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).items()}
            try:
                if url.endswith('/api/places'):
                    code, out = g_places(q.get('q', '')[:120], q.get('lat'), q.get('lng'))
                elif url.endswith('/api/nearby'):
                    code, out = g_nearby(q.get('type', 'hospital')[:40], q['lat'], q['lng'], q.get('q', '')[:120])
                elif url.endswith('/api/place'):
                    code, out = g_place(q.get('id', ''))
                else:
                    code, out = g_road(q['lat'], q['lng'])
            except (KeyError, ValueError) as e:
                code, out = 400, {'error': str(e)}
            return self._send(code, json.dumps(out, ensure_ascii=False).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/history'):  # the History page: ?role=controller|citizen|police&name=...
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            try:
                out = DB.history((q.get('role') or [None])[0], (q.get('name') or [None])[0])
                return self._send(200, json.dumps(out, ensure_ascii=False).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
            except Exception as e:  # noqa: BLE001
                return self._send(500, str(e).encode('utf-8'))
        self._static(url)

    def do_HEAD(self):
        self._static(self._path())

    def do_POST(self):
        url = self._path()
        n = int(self.headers.get('Content-Length') or 0)
        if url.endswith('/api/tts'):  # {"text": "..."} -> speech (mp3) from ElevenLabs
            if n > 20_000:
                return self._send(413)
            try:
                text = str(json.loads(self.rfile.read(n).decode('utf-8')).get('text') or '').strip()[:1500]
            except (ValueError, AttributeError):
                return self._send(400)
            if not text:
                return self._send(400)
            code, body, ctype = eleven_tts(text)
            return self._send(code, body, {'Content-Type': ctype, 'Cache-Control': 'no-store'})
        if url.endswith('/api/stt'):  # a WAV recording -> {"text": "..."} from Deepgram; ?lang=en-IN|hi-IN&kt=<name>...
            if n > 8_000_000:
                return self._send(413)
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            code, out = deepgram_stt(self.rfile.read(n), (q.get('lang') or [''])[0], q.get('kt') or [])
            return self._send(code, json.dumps(out, ensure_ascii=False).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if url.endswith('/api/route'):  # {"from": [lat, lng], "to": [lat, lng], "alternatives": true, "via": [[lat, lng]]}
            try:
                code, out = g_route(json.loads(self.rfile.read(n).decode('utf-8')))
            except (ValueError, KeyError, TypeError, IndexError) as e:
                code, out = 400, {'error': str(e)}
            return self._send(code, json.dumps(out, ensure_ascii=False).encode('utf-8'), {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
        if not url.endswith('/hub'):
            return self._send(404, b'not found')
        if n > 1_000_000:
            return self._send(413)
        try:
            relay(json.loads(self.rfile.read(n).decode('utf-8')))
            self._send(204)
        except (ValueError, AttributeError):
            self._send(400)

    def _stream(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'keep-alive')
        self.end_headers()
        q = queue.Queue()
        with lock:
            backlog = survey + kept + list(fresh.values()) + FEEDS.backlog()
            clients.add(q)
        try:
            self.wfile.write(b'retry: 2000\n\n')
            for m in backlog:
                self.wfile.write(f'data: {json.dumps(m, ensure_ascii=False)}\n\n'.encode('utf-8'))
            self.wfile.flush()
            while True:
                try:
                    self.wfile.write(q.get(timeout=20))
                except queue.Empty:
                    self.wfile.write(b': ping\n\n')
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            with lock:
                clients.discard(q)

    def _static(self, url):
        p = os.path.normpath(os.path.join(ROOT, urllib.parse.unquote(url).lstrip('/')))
        if os.path.isdir(p):
            p = os.path.join(p, 'index.html')
        if not os.path.isfile(p) and SPEECH_ROOT and (url.startswith('/models/') or url.startswith('/vendor/')):
            # the offline speech models (about 550 MB) are not copied: they are read from the SAARTHI folder next to this one
            q = os.path.normpath(os.path.join(SPEECH_ROOT, urllib.parse.unquote(url).lstrip('/')))
            if q.startswith(SPEECH_ROOT) and os.path.isfile(q):
                p = q
        if not (p.startswith(ROOT) or (SPEECH_ROOT and p.startswith(SPEECH_ROOT))) or not os.path.isfile(p):
            return self._send(404, b'not found')
        big = url.startswith('/models/') or url.startswith('/vendor/')  # the speech models: let the browser keep them
        size = os.path.getsize(p)
        self.send_response(200)
        self.send_header('Content-Type', TYPES.get(os.path.splitext(p)[1].lower(), 'application/octet-stream'))
        self.send_header('Cache-Control', 'max-age=604800' if big else 'no-store')
        self.send_header('Content-Length', str(size))
        for k, v in ISOLATE.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command == 'HEAD':
            return
        try:
            with open(p, 'rb') as f:
                while True:
                    chunk = f.read(1 << 16)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def lan_addresses():
    out = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith('127.'):
                out.add(ip)
    except OSError:
        pass
    return sorted(out)


if __name__ == '__main__':
    try:
        srv = Server(('0.0.0.0' if LAN else '127.0.0.1', PORT), Handler)
    except OSError:
        print(f'Port {PORT} is already in use: SAARTHI (or another program) is already running there.')
        print(f'Open http://localhost:{PORT} in the browser, or start on another port: python tools/serve.py {PORT + 1}')
        sys.exit(1)
    print(f'SAARTHI Live: http://localhost:{PORT}  (Ctrl+C to stop)', flush=True)
    print(f'  database: {DB.file}', flush=True)
    k = keys()
    print(f"  voice: ElevenLabs {'on' if k.get('ELEVENLABS_API_KEY') else 'off (no key)'}, Deepgram {'on' if k.get('DEEPGRAM_API_KEY') else 'off (no key)'}"
          f"  (keys in {os.path.basename(KEYS_FILE)})", flush=True)
    print(f"  Google Maps: {'on' if k.get('GOOGLE_MAPS_API_KEY') else 'off: add GOOGLE_MAPS_API_KEY to keys.env'}", flush=True)
    print(f"  TomTom live speeds and incidents: {'on' if FEEDS.key() else 'off: add TOMTOM_API_KEY to keys.env'}", flush=True)
    FEEDS.start()
    if LAN:
        for ip in lan_addresses():
            print(f'  on phones (same Wi-Fi): http://{ip}:{PORT}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
