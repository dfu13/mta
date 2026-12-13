import csv
import json
import math
import collections
import os

GTFS_DIR = '/tmp/gtfs_subway'
OUT_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public', 'subway-static.json')

def haversine_m(lat1, lon1, lat2, lon2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * R * math.asin(math.sqrt(min(1.0, a)))

def bearing_deg(lon1, lat1, lon2, lat2):
    dl = math.radians(lon2 - lon1)
    p1, p2 = math.radians(lat1), math.radians(lat2)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0

def angle_diff_180(a, b):
    """Smallest angle between two undirected line orientations in [0, 90]."""
    d = abs((a % 180.0) - (b % 180.0))
    return min(d, 180.0 - d)

def rdp(points, eps=0.00010):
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
        left = rdp(points[:idx + 1], eps)
        right = rdp(points[idx:], eps)
        return left[:-1] + right
    return [points[0], points[-1]]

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

ROUTE_TRUNK = {
    '1': '123', '2': '123', '3': '123',
    'A': 'ACE', 'C': 'ACE', 'E': 'ACE',
    'B': 'BDFM', 'D': 'BDFM', 'F': 'BDFM', 'FX': 'BDFM', 'M': 'BDFM',
    'N': 'NQRW', 'Q': 'NQRW', 'R': 'NQRW', 'W': 'NQRW',
    '4': '456', '5': '456', '6': '456', '6X': '456',
    '7': '7', '7X': '7',
    'G': 'G',
    'J': 'JZ', 'Z': 'JZ',
    'L': 'L',
    'GS': 'S', 'FS': 'S', 'H': 'S', 'S': 'S',
    'SI': 'SI',
}

TRUNK_ORDER = {
    '123': 0, 'ACE': 1, 'BDFM': 2, 'NQRW': 3, '456': 4,
    '7': 5, 'G': 6, 'JZ': 7, 'L': 8, 'S': 9, 'SI': 10,
}

ROUTE_ORDER = [
    '1', '2', '3', '4', '5', '6', '6X', '7', '7X',
    'A', 'C', 'E', 'B', 'D', 'F', 'FX', 'M', 'G',
    'J', 'Z', 'L', 'N', 'Q', 'R', 'W', 'GS', 'FS', 'H', 'SI'
]
ROUTE_RANK = {r: i for i, r in enumerate(ROUTE_ORDER)}

# Clean human-friendly names for multi-name official MTA transfer complexes
COMPLEX_NAME_OVERRIDES = {
    frozenset(['127', '725', '902', 'A27', 'R16']): 'Times Sq-42 St / Port Authority',
    frozenset(['132', 'D19', 'L02']): '14 St / 6 Av',
    frozenset(['A31', 'L01']): '14 St / 8 Av',
    frozenset(['228', 'A36', 'E01', 'R25']): 'Chambers St / WTC / Park Pl',
    frozenset(['629', 'R11']): 'Lexington Av/59 St',
    frozenset(['630', 'F11']): 'Lexington Av/53 St / 51 St',
    frozenset(['637', 'D21']): 'Broadway-Lafayette / Bleecker St',
    frozenset(['640', 'M21']): 'Brooklyn Bridge-City Hall / Chambers St',
    frozenset(['710', 'G14']): 'Jackson Hts-Roosevelt Av / 74 St',
    frozenset(['719', 'F09', 'G22']): 'Court Sq',
    frozenset(['724', 'D16']): '42 St-Bryant Pk / 5 Av',
    frozenset(['112', 'A09']): '168 St-Washington Hts',
    frozenset(['232', '423', 'R28']): 'Borough Hall / Court St',
    frozenset(['239', 'S04']): 'Franklin Av / Botanic Garden',
    frozenset(['G29', 'L10']): 'Metropolitan Av / Lorimer St',
    frozenset(['B16', 'N04']): '62 St / New Utrecht Av',
}

# 1. Load routes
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

# 3. Load trips
trip_info = {}
route_shapes = collections.defaultdict(collections.Counter)
with open(f'{GTFS_DIR}/trips.txt') as f:
    for r in csv.DictReader(f):
        tid = r['trip_id']
        rid = r['route_id']
        trip_info[tid] = (rid, r['direction_id'], r['trip_headsign'], r['shape_id'])
        if r['shape_id']:
            route_shapes[rid][r['shape_id']] += 1

# 4. Scan stop_times to gather stop->routes, headsigns, and consecutive stop pairs -> shape_id
stop_routes = collections.defaultdict(set)
stop_dir_heads = collections.defaultdict(lambda: {'N': collections.Counter(), 'S': collections.Counter()})
pair_shapes = collections.defaultdict(collections.Counter)  # (u, v) -> Counter(shape_id)

trip_stops = collections.defaultdict(list)
with open(f'{GTFS_DIR}/stop_times.txt') as f:
    for r in csv.DictReader(f):
        tid = r['trip_id']
        if tid not in trip_info:
            continue
        rid, dir_id, headsign, shape_id = trip_info[tid]
        sid = r['stop_id']
        parent_id = all_stops[sid]['parent'] if sid in all_stops and all_stops[sid]['parent'] else sid
        if parent_id in parents:
            stop_routes[parent_id].add(rid)
            if sid.endswith('N'):
                stop_dir_heads[parent_id]['N'][headsign] += 1
            elif sid.endswith('S'):
                stop_dir_heads[parent_id]['S'][headsign] += 1
            trip_stops[tid].append((int(r['stop_sequence']), parent_id))

for tid, seq_list in trip_stops.items():
    rid, _, _, shape_id = trip_info[tid]
    if not shape_id:
        continue
    seq_list.sort(key=lambda x: x[0])
    for i in range(len(seq_list) - 1):
        u = seq_list[i][1]
        v = seq_list[i + 1][1]
        if u != v:
            pair_shapes[(u, v)][shape_id] += 1

# 5. Merge official MTA transfer complexes from transfers.txt
# Merge all connected stops in transfers.txt whose transfer edge is <= 340m
# (combines 14 St/8 Av, 14 St/6 Av, Times Sq/Port Authority, Chambers/WTC, Bleecker/Bway-Laf, etc.
# while keeping out-of-system street transfers like Lex/63 St <-> Lex/59 St at their own street coords)
transfer_adj = collections.defaultdict(set)
merge_adj = collections.defaultdict(set)
with open(f'{GTFS_DIR}/transfers.txt') as f:
    for r in csv.DictReader(f):
        a, b = r['from_stop_id'], r['to_stop_id']
        if a != b and a in parents and b in parents:
            transfer_adj[a].add(b)
            transfer_adj[b].add(a)
            dist = haversine_m(parents[a]['lat'], parents[a]['lon'], parents[b]['lat'], parents[b]['lon'])
            same_name = parents[a]['name'].lower().strip() == parents[b]['name'].lower().strip()
            if same_name or dist <= 340:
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

def guess_borough(lat, lon, sid):
    if sid.startswith('S'):
        return 'Staten Island'
    if lat > 40.805 and lon > -73.935:
        return 'Bronx'
    if lat > 40.799 and lon > -73.928:
        return 'Bronx'
    if lon > -73.958 and lat > 40.735 and not (lat < 40.775 and lon < -73.942):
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

stop_to_station = {}
stations = []
transfer_connectors = []

for comp in groups:
    station_id = comp[0]
    for pid in comp:
        stop_to_station[pid] = station_id

    fset = frozenset(comp)
    if fset in COMPLEX_NAME_OVERRIDES:
        name = COMPLEX_NAME_OVERRIDES[fset]
    else:
        uniq_names = list(dict.fromkeys(parents[p]['name'] for p in comp))
        name = ' / '.join(uniq_names[:2]) if len(uniq_names) > 1 else uniq_names[0]

    lat = round(sum(parents[p]['lat'] for p in comp) / len(comp), 6)
    lon = round(sum(parents[p]['lon'] for p in comp) / len(comp), 6)

    rts = set()
    n_heads = collections.Counter()
    s_heads = collections.Counter()
    for p in comp:
        rts |= stop_routes[p]
        n_heads.update(stop_dir_heads[p]['N'])
        s_heads.update(stop_dir_heads[p]['S'])

    display_rts = set(rts)
    for base, exp in [('6', '6X'), ('7', '7X'), ('F', 'FX')]:
        if base in display_rts and exp in display_rts:
            display_rts.discard(exp)

    sorted_rts = sorted(display_rts, key=lambda x: (ROUTE_RANK.get(x, 99), x))
    if not sorted_rts:
        continue

    top_n = [h for h, _ in n_heads.most_common(2)]
    top_s = [h for h, _ in s_heads.most_common(2)]

    # Cluster nearby platforms inside this complex (within 75m) so dots sit cleanly on tracks
    # and draw Google-Maps-style white transfer connector bars between separated platforms (> 75m apart)
    plat_clusters = []
    for p in comp:
        placed = False
        for cl in plat_clusters:
            if haversine_m(parents[p]['lat'], parents[p]['lon'], cl['lat'], cl['lon']) <= 75:
                cl['pids'].append(p)
                cl['lat'] = sum(parents[x]['lat'] for x in cl['pids']) / len(cl['pids'])
                cl['lon'] = sum(parents[x]['lon'] for x in cl['pids']) / len(cl['pids'])
                placed = True
                break
        if not placed:
            plat_clusters.append({'pids': [p], 'lat': parents[p]['lat'], 'lon': parents[p]['lon']})

    platforms = [
        {'lat': round(cl['lat'], 6), 'lon': round(cl['lon'], 6)}
        for cl in plat_clusters
    ]

    if len(platforms) >= 2:
        used = {0}
        while len(used) < len(platforms):
            best = None
            for i in used:
                for j in range(len(platforms)):
                    if j in used:
                        continue
                    d = haversine_m(platforms[i]['lat'], platforms[i]['lon'], platforms[j]['lat'], platforms[j]['lon'])
                    if best is None or d < best[0]:
                        best = (d, i, j)
            if best:
                _, i, j = best
                used.add(j)
                transfer_connectors.append({
                    'type': 'Feature',
                    'properties': {'stationId': station_id},
                    'geometry': {
                        'type': 'LineString',
                        'coordinates': [
                            [platforms[i]['lon'], platforms[i]['lat']],
                            [platforms[j]['lon'], platforms[j]['lat']],
                        ],
                    },
                })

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
        'platforms': platforms,
    })

station_by_id = {s['id']: s for s in stations}

for s in stations:
    linked = set()
    for pid in s['stopIds']:
        for nb in transfer_adj[pid]:
            nb_st = stop_to_station.get(nb)
            if nb_st and nb_st != s['id'] and nb_st in station_by_id:
                linked.add(nb_st)
    s['transfers'] = sorted(linked)

# 6. Load all needed shapes from shapes.txt
needed_shapes = set()
for rid, counter in route_shapes.items():
    if rid in ('6X', '7X', 'FX'):
        continue
    for sid, _ in counter.most_common(6):
        needed_shapes.add(sid)

for (u, v), counter in pair_shapes.items():
    top_sid = counter.most_common(1)[0][0]
    needed_shapes.add(top_sid)

shape_pts = collections.defaultdict(list)
with open(f'{GTFS_DIR}/shapes.txt') as f:
    for r in csv.DictReader(f):
        sid = r['shape_id']
        if sid in needed_shapes:
            shape_pts[sid].append((int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat'])))

shape_coords = {}
for sid, pts_raw in shape_pts.items():
    pts_raw.sort(key=lambda x: x[0])
    shape_coords[sid] = [(lon, lat) for _, lon, lat in pts_raw]

# 7. Extract curved stop-to-stop track segments for accurate train interpolation
def project_point_onto_polyline(lon, lat, poly):
    best_d2 = float('inf')
    best = (0, 0.0, lon, lat)
    cos_lat = math.cos(math.radians(lat))
    for i in range(len(poly) - 1):
        x1, y1 = poly[i]
        x2, y2 = poly[i + 1]
        dx = (x2 - x1) * cos_lat
        dy = y2 - y1
        px = (lon - x1) * cos_lat
        py = lat - y1
        len2 = dx * dx + dy * dy
        if len2 <= 1e-16:
            t = 0.0
        else:
            t = max(0.0, min(1.0, (px * dx + py * dy) / len2))
        proj_x = x1 + t * (x2 - x1)
        proj_y = y1 + t * (y2 - y1)
        ex = (lon - proj_x) * cos_lat
        ey = lat - proj_y
        d2 = ex * ex + ey * ey
        if d2 < best_d2:
            best_d2 = d2
            best = (i, t, proj_x, proj_y)
    dist_m = math.sqrt(best_d2) * 111320.0
    return best[0], best[1], dist_m, best[2], best[3]

def slice_polyline(poly, u_lon, u_lat, v_lon, v_lat):
    i1, t1, d1, _, _ = project_point_onto_polyline(u_lon, u_lat, poly)
    i2, t2, d2, _, _ = project_point_onto_polyline(v_lon, v_lat, poly)
    if d1 > 350 or d2 > 350:
        return None
    pos1 = i1 + t1
    pos2 = i2 + t2
    if abs(pos2 - pos1) < 1e-5:
        return None

    pts = [(u_lon, u_lat)]
    if pos1 < pos2:
        for k in range(i1 + 1, i2 + 1):
            pts.append(poly[k])
    else:
        for k in range(i1, i2, -1):
            pts.append(poly[k])
    pts.append((v_lon, v_lat))

    straight = haversine_m(u_lat, u_lon, v_lat, v_lon)
    total = 0.0
    for k in range(len(pts) - 1):
        total += haversine_m(pts[k][1], pts[k][0], pts[k + 1][1], pts[k + 1][0])
    if straight > 50 and total > max(straight * 3.2, straight + 900):
        return None
    return pts

curved_segments = {}  # "u|v" (u < v) -> [[lon, lat], ...]
canonical_pairs = set()
for (u, v) in pair_shapes.keys():
    canonical_pairs.add((u, v) if u < v else (v, u))

for (u, v) in sorted(canonical_pairs):
    cand_shapes = []
    if (u, v) in pair_shapes:
        cand_shapes.extend([s for s, _ in pair_shapes[(u, v)].most_common(3)])
    if (v, u) in pair_shapes:
        cand_shapes.extend([s for s, _ in pair_shapes[(v, u)].most_common(3)])

    u_rec, v_rec = parents[u], parents[v]
    best_poly = None
    for sid in cand_shapes:
        poly = shape_coords.get(sid)
        if not poly or len(poly) < 2:
            continue
        sliced = slice_polyline(poly, u_rec['lon'], u_rec['lat'], v_rec['lon'], v_rec['lat'])
        if sliced:
            best_poly = sliced
            break

    if best_poly:
        simp = rdp(best_poly, eps=0.00008)
        if len(simp) >= 3:
            curved_segments[f'{u}|{v}'] = [[round(x, 5), round(y, 5)] for x, y in simp]

# 8. Build Google-Maps-style Side-by-Side Offset Subway Track GeoJSON
def resample_polyline(pts, step_m=90.0):
    if len(pts) < 2:
        return pts
    out = [pts[0]]
    for i in range(len(pts) - 1):
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        d = haversine_m(y1, x1, y2, x2)
        if d <= step_m:
            out.append((x2, y2))
        else:
            steps = max(2, int(round(d / step_m)))
            for s in range(1, steps + 1):
                f = s / steps
                out.append((x1 + (x2 - x1) * f, y1 + (y2 - y1) * f))
    return out

selected_route_polylines = []
seen_keys = set()
for rid in ROUTE_ORDER:
    if rid not in route_shapes or rid in ('6X', '7X', 'FX'):
        continue
    trunk = ROUTE_TRUNK[rid]
    color = routes[rid]['color']
    cands = [s for s, _ in route_shapes[rid].most_common(6)]
    picked = 0
    for sid in cands:
        pts = shape_coords.get(sid)
        if not pts or len(pts) < 2:
            continue
        simp = rdp(pts, eps=0.00014)
        k1 = (rid, round(simp[0][0], 3), round(simp[0][1], 3), round(simp[-1][0], 3), round(simp[-1][1], 3))
        k2 = (rid, round(simp[-1][0], 3), round(simp[-1][1], 3), round(simp[0][0], 3), round(simp[0][1], 3))
        if k1 in seen_keys or k2 in seen_keys:
            continue
        seen_keys.add(k1)
        selected_route_polylines.append((rid, trunk, color, sid, simp))
        picked += 1
        if picked >= 3:
            break

CELL = 0.00065  # ~72m
grid = collections.defaultdict(list)
trunk_resampled = {}
for rid, trunk, color, sid, simp in selected_route_polylines:
    res = resample_polyline(simp, step_m=85.0)
    trunk_resampled[(rid, sid)] = res
    for i in range(len(res) - 1):
        x1, y1 = res[i]
        x2, y2 = res[i + 1]
        mx, my = (x1 + x2) * 0.5, (y1 + y2) * 0.5
        ang = bearing_deg(x1, y1, x2, y2) % 180.0
        gx, gy = int(math.floor(mx / CELL)), int(math.floor(my / CELL))
        grid[(gx, gy)].append((trunk, mx, my, ang))

def find_parallel_trunks(mx, my, ang, self_trunk):
    gx, gy = int(math.floor(mx / CELL)), int(math.floor(my / CELL))
    found = {self_trunk}
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for tr, ox, oy, oang in grid.get((gx + dx, gy + dy), ()):
                if tr in found:
                    continue
                if angle_diff_180(ang, oang) <= 32.0:
                    if haversine_m(my, mx, oy, ox) <= 78.0:
                        found.add(tr)
    return tuple(sorted(found, key=lambda t: TRUNK_ORDER.get(t, 99)))

def canonical_dir_sign(pts):
    x1, y1 = pts[0]
    x2, y2 = pts[-1]
    dx = (x2 - x1) * math.cos(math.radians((y1 + y2) * 0.5))
    dy = y2 - y1
    if abs(dy) >= abs(dx) * 0.65:
        return 1 if dy >= 0 else -1
    return 1 if dx >= 0 else -1

features = []
overlap_run_count = 0

for rid, trunk, color, sid, _ in selected_route_polylines:
    res = trunk_resampled[(rid, sid)]
    n_segs = len(res) - 1
    if n_segs < 1:
        continue

    raw_sets = []
    for i in range(n_segs):
        x1, y1 = res[i]
        x2, y2 = res[i + 1]
        mx, my = (x1 + x2) * 0.5, (y1 + y2) * 0.5
        ang = bearing_deg(x1, y1, x2, y2) % 180.0
        raw_sets.append(find_parallel_trunks(mx, my, ang, trunk))

    # Smooth micro-segment trunk sets (3-neighbor majority)
    smooth_sets = list(raw_sets)
    for i in range(1, n_segs - 1):
        if raw_sets[i - 1] == raw_sets[i + 1] and raw_sets[i] != raw_sets[i - 1]:
            smooth_sets[i] = raw_sets[i - 1]

    runs = []
    start = 0
    for i in range(1, n_segs):
        if smooth_sets[i] != smooth_sets[start]:
            runs.append((start, i, smooth_sets[start]))
            start = i
    runs.append((start, n_segs, smooth_sets[start]))

    for s_idx, e_idx, active_trunks in runs:
        run_pts = res[s_idx:e_idx + 1]
        if len(run_pts) < 2:
            continue

        k = len(active_trunks)
        rank = active_trunks.index(trunk)
        slot = rank - (k - 1) / 2.0

        if k > 1:
            overlap_run_count += 1
            if canonical_dir_sign(run_pts) < 0:
                run_pts = list(reversed(run_pts))

        simp_run = rdp(run_pts, eps=0.00010)
        features.append({
            'type': 'Feature',
            'properties': {
                'routeId': rid,
                'trunk': trunk,
                'color': color,
                'offsetSlot': round(slot, 2),
                'shapeId': sid,
            },
            'geometry': {
                'type': 'LineString',
                'coordinates': [[round(x, 5), round(y, 5)] for x, y in simp_run],
            },
        })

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
    'segments': curved_segments,
    'connectors': {
        'type': 'FeatureCollection',
        'features': transfer_connectors,
    },
    'lines': {
        'type': 'FeatureCollection',
        'features': features,
    },
}

os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
with open(OUT_PATH, 'w') as f:
    json.dump(out, f, separators=(',', ':'))

size_kb = os.path.getsize(OUT_PATH) / 1024.0
print(f"Generated {OUT_PATH}: {size_kb:.1f} KB")
print(f"Stations: {len(stations)}, Parent stops: {len(parent_stops_out)}, Transfer connector bars: {len(transfer_connectors)}")
print(f"Curved stop-to-stop segments: {len(curved_segments)}, Track features: {len(features)} (parallel offset runs: {overlap_run_count})")
for q in ['14 St / 8 Av', '14 St / 6 Av', 'Times Sq-42 St / Port Authority', 'Chambers St / WTC / Park Pl', 'Broadway-Lafayette / Bleecker St']:
    for s in stations:
        if s['name'] == q:
            print(f"  complex: {s['id']} | {s['name']} | routes={s['routes']} | platforms={len(s['platforms'])}")
