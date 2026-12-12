import csv, json, math, collections

GTFS_DIR = '/tmp/gtfs_subway'

def haversine_m(lat1, lon1, lat2, lon2):
    R = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2 * R * math.asin(math.sqrt(a))

# 1. Load routes
ROUTE_FEED = {
    '1': 'gtfs', '2': 'gtfs', '3': 'gtfs', '4': 'gtfs', '5': 'gtfs', '6': 'gtfs', '6X': 'gtfs',
    '7': 'gtfs', '7X': 'gtfs', 'GS': 'gtfs', 'S': 'gtfs',
    'A': 'gtfs-ace', 'C': 'gtfs-ace', 'E': 'gtfs-ace', 'H': 'gtfs-ace', 'FS': 'gtfs-bdfm',
    'B': 'gtfs-bdfm', 'D': 'gtfs-bdfm', 'F': 'gtfs-bdfm', 'FX': 'gtfs-bdfm', 'M': 'gtfs-bdfm',
    'G': 'gtfs-g',
    'J': 'gtfs-jz', 'Z': 'gtfs-jz',
    'N': 'gtfs-nqrw', 'Q': 'gtfs-nqrw', 'R': 'gtfs-nqrw', 'W': 'gtfs-nqrw',
    'L': 'gtfs-l',
    'SI': 'gtfs-si', 'SIR': 'gtfs-si',
}

ROUTE_ORDER = [
    '1','2','3','4','5','6','6X','7','7X',
    'A','C','E','B','D','F','FX','M','G',
    'J','Z','L','N','Q','R','W','GS','FS','H','SI'
]
ROUTE_RANK = {r: i for i, r in enumerate(ROUTE_ORDER)}

routes = {}
with open(f'{GTFS_DIR}/routes.txt') as f:
    for r in csv.DictReader(f):
        rid = r['route_id']
        color = '#' + (r['route_color'] or '7C858C').lstrip('#')
        text_color = '#' + (r['route_text_color'] or 'FFFFFF').lstrip('#')
        if color.upper() == '#F6BC26':
            text_color = '#111318'
        routes[rid] = {
            'id': rid,
            'shortName': r['route_short_name'] or rid,
            'longName': r['route_long_name'],
            'color': color,
            'textColor': text_color,
            'feed': ROUTE_FEED.get(rid, 'gtfs'),
        }

# 2. Load stops
all_stops = {}
parents = {}
with open(f'{GTFS_DIR}/stops.txt') as f:
    for r in csv.DictReader(f):
        sid = r['stop_id']
        rec = {
            'id': sid,
            'name': r['stop_name'],
            'lat': float(r['stop_lat']),
            'lon': float(r['stop_lon']),
            'parent': r.get('parent_station') or '',
            'locationType': r.get('location_type') or '',
        }
        all_stops[sid] = rec
        if rec['locationType'] == '1' or not rec['parent']:
            parents[sid] = rec

# 3. Map trips -> routes, headsigns, shapes
trip_info = {}
route_shapes = collections.defaultdict(collections.Counter)
with open(f'{GTFS_DIR}/trips.txt') as f:
    for r in csv.DictReader(f):
        tid = r['trip_id']
        rid = r['route_id']
        trip_info[tid] = (rid, r['direction_id'], r['trip_headsign'], r['shape_id'])
        if r['shape_id']:
            route_shapes[rid][r['shape_id']] += 1

# 4. Scan stop_times.txt to know which routes serve each parent stop + direction headsigns
stop_routes = collections.defaultdict(set)
stop_dir_heads = collections.defaultdict(lambda: {'N': collections.Counter(), 'S': collections.Counter()})
with open(f'{GTFS_DIR}/stop_times.txt') as f:
    for r in csv.DictReader(f):
        tid = r['trip_id']
        if tid not in trip_info:
            continue
        rid, dir_id, headsign, _ = trip_info[tid]
        sid = r['stop_id']
        parent_id = all_stops[sid]['parent'] if sid in all_stops and all_stops[sid]['parent'] else sid
        if parent_id in parents:
            # Normalize express variants into base route for cleaner station badges if base exists, keep 6X/7X/FX
            stop_routes[parent_id].add(rid)
            if sid.endswith('N'):
                stop_dir_heads[parent_id]['N'][headsign] += 1
            elif sid.endswith('S'):
                stop_dir_heads[parent_id]['S'][headsign] += 1

# 5. Load transfers & build station merges (same name OR within 110m inside a transfer complex)
transfer_adj = collections.defaultdict(set)
with open(f'{GTFS_DIR}/transfers.txt') as f:
    for r in csv.DictReader(f):
        a, b = r['from_stop_id'], r['to_stop_id']
        if a != b and a in parents and b in parents:
            transfer_adj[a].add(b)
            transfer_adj[b].add(a)

# Build merge adjacency: connected in transfers AND (same normalized name OR distance <= 120m)
merge_adj = collections.defaultdict(set)
for a, nbs in transfer_adj.items():
    for b in nbs:
        dist = haversine_m(parents[a]['lat'], parents[a]['lon'], parents[b]['lat'], parents[b]['lon'])
        same_name = parents[a]['name'].lower().strip() == parents[b]['name'].lower().strip()
        if same_name or dist <= 120:
            merge_adj[a].add(b)
            merge_adj[b].add(a)

visited = set()
groups = []
for pid in sorted(parents.keys()):
    if pid in visited:
        continue
    comp = []
    q = [pid]
    visited.add(pid)
    while q:
        cur = q.pop()
        comp.append(cur)
        for nb in merge_adj[cur]:
            if nb not in visited:
                visited.add(nb)
                q.append(nb)
    comp.sort()
    groups.append(comp)

stop_to_station = {}
stations = []

def guess_borough(lat, lon, sid):
    if sid.startswith('S'):
        return 'Staten Island'
    if lat > 40.805 and lon > -73.935:
        return 'Bronx'
    if lat > 40.799 and lon > -73.928:
        return 'Bronx'
    if lon > -73.958 and lat > 40.735 and not (lat < 40.775 and lon < -73.942):
        # Queens vs Upper East Side
        if lon > -73.941 or (lat < 40.755 and lon > -73.956):
            return 'Queens'
    if lat < 40.737 and lon > -73.968:
        if lat < 40.703 or lon > -73.962:
            if lon > -73.895 and lat > 40.695:
                return 'Queens'
            return 'Brooklyn'
    if lat < 40.700 and lon > -74.045:
        return 'Brooklyn'
    if lon < -74.05:
        return 'Staten Island'
    return 'Manhattan'

for comp in groups:
    station_id = comp[0]
    for pid in comp:
        stop_to_station[pid] = station_id

    # Pick most common name (or shortest clean name)
    name_counts = collections.Counter(parents[p]['name'] for p in comp)
    name = name_counts.most_common(1)[0][0]
    lat = round(sum(parents[p]['lat'] for p in comp) / len(comp), 6)
    lon = round(sum(parents[p]['lon'] for p in comp) / len(comp), 6)

    rts = set()
    n_heads = collections.Counter()
    s_heads = collections.Counter()
    for p in comp:
        rts |= stop_routes[p]
        n_heads.update(stop_dir_heads[p]['N'])
        s_heads.update(stop_dir_heads[p]['S'])

    # Hide 6X/7X/FX from static bullet list if 6/7/F already present (keeps station bullets clean)
    display_rts = set(rts)
    for base, exp in [('6', '6X'), ('7', '7X'), ('F', 'FX')]:
        if base in display_rts and exp in display_rts:
            display_rts.discard(exp)

    sorted_rts = sorted(display_rts, key=lambda x: (ROUTE_RANK.get(x, 99), x))
    if not sorted_rts:
        # Skip non-revenue / unused stops if any
        continue

    top_n = [h for h, _ in n_heads.most_common(2)]
    top_s = [h for h, _ in s_heads.most_common(2)]

    stations.append({
        'id': station_id,
        'name': name,
        'lat': lat,
        'lon': lon,
        'borough': guess_borough(lat, lon, station_id),
        'stopIds': comp,
        'routes': sorted_rts,
        'northLabel': ' / '.join(top_n) if top_n else 'Northbound / Uptown',
        'southLabel': ' / '.join(top_s) if top_s else 'Southbound / Downtown',
        'transfers': [],
    })

station_by_id = {s['id']: s for s in stations}

# Populate free transfers between distinct merged stations
for s in stations:
    linked = set()
    for pid in s['stopIds']:
        for nb in transfer_adj[pid]:
            nb_st = stop_to_station.get(nb)
            if nb_st and nb_st != s['id'] and nb_st in station_by_id:
                linked.add(nb_st)
    s['transfers'] = sorted(linked)

# 6. Build simplified GeoJSON subway track shapes per route
def rdp(points, eps=0.00018):
    if len(points) < 3:
        return points
    x1, y1 = points[0]
    x2, y2 = points[-1]
    dx, dy = x2 - x1, y2 - y1
    denom = math.hypot(dx, dy)
    max_d = -1.0
    idx = 0
    for i in range(1, len(points) - 1):
        px, py = points[i]
        if denom == 0:
            d = math.hypot(px - x1, py - y1)
        else:
            d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = rdp(points[:idx+1], eps)
        right = rdp(points[idx:], eps)
        return left[:-1] + right
    return [points[0], points[-1]]

# Choose representative shapes per route (top shapes covering branches without duplicating N/S overlap too heavily)
needed_shapes = {}
for rid, counter in route_shapes.items():
    if rid in ('6X', '7X', 'FX'):
        continue
    # Take up to 4 most common shapes per route (covers branches like A Far Rockaway / Lefferts, 5 Dyre / Nereid)
    for sid, _ in counter.most_common(6):
        needed_shapes.setdefault(sid, set()).add(rid)

shape_pts = collections.defaultdict(list)
with open(f'{GTFS_DIR}/shapes.txt') as f:
    for r in csv.DictReader(f):
        sid = r['shape_id']
        if sid in needed_shapes:
            shape_pts[sid].append((int(r['shape_pt_sequence']), round(float(r['shape_pt_lon']), 5), round(float(r['shape_pt_lat']), 5)))

# Deduplicate near-identical route shapes by color trunk
features = []
seen_keys = set()
for rid in ROUTE_ORDER:
    if rid not in route_shapes or rid in ('6X', '7X', 'FX'):
        continue
    color = routes[rid]['color']
    # Pick top 4 shapes for this route, preferring N direction first to avoid double-drawing identical tracks
    cands = [s for s, _ in route_shapes[rid].most_common(6)]
    picked = 0
    for sid in cands:
        pts_raw = sorted(shape_pts[sid], key=lambda x: x[0])
        if len(pts_raw) < 2:
            continue
        pts = [(lon, lat) for _, lon, lat in pts_raw]
        simp = rdp(pts, eps=0.00018)
        # Signature to avoid drawing identical N & S reverse shapes for same route
        k1 = (rid, simp[0], simp[-1], len(simp)//3)
        k2 = (rid, simp[-1], simp[0], len(simp)//3)
        if k1 in seen_keys or k2 in seen_keys:
            continue
        seen_keys.add(k1)
        features.append({
            'type': 'Feature',
            'properties': {
                'routeId': rid,
                'color': color,
                'shapeId': sid,
            },
            'geometry': {
                'type': 'LineString',
                'coordinates': [[lon, lat] for lon, lat in simp],
            }
        })
        picked += 1
        if picked >= 3:
            break

# Compact parent stops dictionary for fast server lookups
parent_stops_out = {
    pid: {
        'id': pid,
        'name': p['name'],
        'lat': round(p['lat'], 6),
        'lon': round(p['lon'], 6),
        'stationId': stop_to_station.get(pid, pid),
    }
    for pid, p in parents.items()
    if stop_to_station.get(pid) in station_by_id
}

out = {
    'routes': routes,
    'stations': stations,
    'stops': parent_stops_out,
    'lines': {
        'type': 'FeatureCollection',
        'features': features,
    }
}

with open('/tmp/subway-static.json', 'w') as f:
    json.dump(out, f, separators=(',', ':'))

import os
print(f"Generated /tmp/subway-static.json: {os.path.getsize('/tmp/subway-static.json')/1024:.1f} KB")
print(f"Stations: {len(stations)}, Parent stops: {len(parent_stops_out)}, Route track features: {len(features)}")
for sample_name in ['Times Sq-42 St', 'Fulton St', '14 St-Union Sq', '42 St-Port Authority Bus Terminal', 'Bedford Av']:
    matches = [s for s in stations if s['name'] == sample_name]
    for m in matches:
        print("  sample:", m['id'], m['name'], m['borough'], m['routes'], "transfers:", m['transfers'])
