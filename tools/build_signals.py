"""Build js/osm-signals.js for SAARTHI Live from the OpenStreetMap extracts of the four areas.

  python build_signals.py <osm-cache dir> <out js>

Per area: every node tagged highway=traffic_signals (src 'osm'), merged when within 35 m (one junction), named after
the roads that meet there; and every at-grade crossing of two differently named main roads (trunk/primary/secondary)
with no mapped signal within 60 m (src 'inferred': OSM under-maps signals in Indian cities, so these are to be
confirmed by the officers' survey)."""
import json, math, os, re, sys

MAIN = {'trunk', 'primary', 'secondary', 'trunk_link', 'primary_link', 'secondary_link'}
CROSS = {'trunk', 'primary', 'secondary'}
ROADS = MAIN | {'tertiary', 'tertiary_link', 'residential', 'unclassified', 'service', 'living_street', 'motorway', 'motorway_link'}


GRADE = re.compile(r'(?i)flyover|underpass|overpass|bypass|expressway|elevated|bridge')


def root(name):  # 'NH 9', 'NH9', 'Maharaja Agrasen Marg (Flyover)' -> one road
    return re.sub(r'[^a-z0-9]', '', re.sub(r'\(.*?\)', '', name.lower()))


def dist(a, b):
    k = math.cos(math.radians(a[0])) * 111320
    return math.hypot((a[1] - b[1]) * k, (a[0] - b[0]) * 110540)


def build(path):
    d = json.load(open(path, encoding='utf-8'))
    nodes, ways = {}, []
    for e in d['elements']:
        if e['type'] == 'node' and e.get('lat') is not None:
            nodes[e['id']] = e
        elif e['type'] == 'way' and (e.get('tags') or {}).get('highway') in ROADS:
            ways.append(e)
    at = {}  # node id -> ways through it
    for w in ways:
        for n in w.get('nodes', []):
            at.setdefault(n, []).append(w)

    def roads_at(nid, near=None):
        names = []
        for w in at.get(nid, []):
            nm = (w.get('tags') or {}).get('name')
            if nm and nm not in names:
                names.append(nm)
        if not names and near:  # a signal node on an unnamed carriageway: the named roads close by
            for w in ways:
                nm = (w.get('tags') or {}).get('name')
                if not nm or nm in names:
                    continue
                if any(n in nodes and dist(near, (nodes[n]['lat'], nodes[n]['lon'])) < 40 for n in w.get('nodes', [])):
                    names.append(nm)
        return names

    sig = []
    for nid, e in nodes.items():
        if (e.get('tags') or {}).get('highway') == 'traffic_signals':
            p = (e['lat'], e['lon'])
            g = next((s for s in sig if dist(s['p'], p) < 60), None)
            if g:
                for r in roads_at(nid, p):
                    if r not in g['roads']:
                        g['roads'].append(r)
                g['n'] += 1
            else:
                sig.append({'p': p, 'roads': roads_at(nid, p), 'src': 'osm', 'n': 1})
    inf = []
    for nid, ws in at.items():
        if nid not in nodes:
            continue
        cls = [(w.get('tags') or {}) for w in ws if (w.get('tags') or {}).get('highway') in CROSS]
        cls = [t for t in cls if not t.get('bridge') and not t.get('tunnel') and t.get('layer', '0') in ('0', '')
               and not GRADE.search(t.get('name') or '')]
        names = {}
        for t in cls:
            nm = t.get('name') or t.get('ref')
            if nm and root(nm) not in names:
                names[root(nm)] = nm
        if len(names) < 2:
            continue
        names = list(names.values())
        p = (nodes[nid]['lat'], nodes[nid]['lon'])
        if any(dist(s['p'], p) < 60 for s in sig) or any(dist(s['p'], p) < 60 for s in inf):
            continue
        inf.append({'p': p, 'roads': sorted(names), 'src': 'inferred', 'n': 1})
    out = []
    for i, s in enumerate(sig + inf):
        seen = set()
        s['roads'] = [r for r in s['roads'] if not (root(r) in seen or seen.add(root(r))) and not (GRADE.search(r) and len(s['roads']) > 1)] or s['roads'][:1]
        name = ' × '.join(s['roads'][:2]) if s['roads'] else 'Signal'
        out.append({'id': f"{'o' if s['src'] == 'osm' else 'i'}{i + 1}", 'lat': round(s['p'][0], 6), 'lng': round(s['p'][1], 6),
                    'name': name, 'roads': s['roads'][:4], 'src': s['src']})
    return out


if __name__ == '__main__':
    src, dst = sys.argv[1], sys.argv[2]
    data = {}
    for a in ('fco', 'cp', 's62', 's34'):
        data[a] = build(os.path.join(src, f'{a}.json'))
        print(a, 'osm', sum(1 for s in data[a] if s['src'] == 'osm'), 'inferred', sum(1 for s in data[a] if s['src'] == 'inferred'))
    js = ('/* Traffic signals of the four areas, from OpenStreetMap (© OpenStreetMap contributors, ODbL; extract of Oct-Nov 2026).\n'
          ' * src "osm": mapped in OSM. src "inferred": a crossing of two main roads with no signal mapped (OSM under-maps\n'
          ' * signals in Indian cities), to be confirmed by the officers\' survey. Built by tools/build_signals.py. */\n'
          'window.SAARTHI_OSM_SIGNALS = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';\n')
    open(dst, 'w', encoding='utf-8', newline='\n').write(js)
