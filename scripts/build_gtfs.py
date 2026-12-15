import csv
import json
import math
import heapq
import collections
import os
import urllib.request

GTFS_DIR = '/tmp/gtfs_subway'
OUT_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'public',
    'subway-static.json',
)

def haversine_m(lat1, lon1, lat2, lon2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * R * math.asin(math.sqrt(min(1.0, a)))

def polyline_length_m(pts):
    total = 0.0
    for i in range(len(pts) - 1):
        total += haversine_m(pts[i][1], pts[i][0], pts[i + 1][1], pts[i + 1][0])
    return total

def bearing_deg(lon1, lat1, lon2, lat2):
    dl = math.radians(lon2 - lon1)
    p1, p2 = math.radians(lat1), math.radians(lat2)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0

def angle_diff_180(a, b):
    d = abs((a % 180.0) - (b % 180.0))
    return min(d, 180.0 - d)

def rdp(points, eps=0.00009):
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

def gentle_round_corners(pts):
    """Very light corner rounding (15%/85%) that softens sharp polygonal kinks while staying true to actual street & tunnel paths."""
    if len(pts) < 3:
        return pts
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        # Only round real bends (> 12 deg); keep straight avenues completely untouched!
        b1 = bearing_deg(x0, y0, x1, y1)
        b2 = bearing_deg(x1, y1, x2, y2)
        turn = abs(((b2 - b1 + 180.0) % 360.0) - 180.0)
        if turn < 12.0:
            out.append((x1, y1))
            continue
        # Clamp corner cut distance to <= 28m so curves hug the true track geometry tightly
        d_prev = haversine_m(y0, x0, y1, x1)
        d_next = haversine_m(y1, x1, y2, x2)
        f1 = min(0.22, 22.0 / max(d_prev, 1.0))
        f2 = min(0.22, 22.0 / max(d_next, 1.0))
        p_in = (x1 + (x0 - x1) * f1, y1 + (y0 - y1) * f1)
        p_out = (x1 + (x2 - x1) * f2, y1 + (y2 - y1) * f2)
        # Quadratic Bezier midpoint at t=0.5 for a crisp true arc tangent to both segments
        p_mid = (0.25 * p_in[0] + 0.5 * x1 + 0.25 * p_out[0], 0.25 * p_in[1] + 0.5 * y1 + 0.25 * p_out[1])
        out.append(p_in)
        out.append(p_mid)
        out.append(p_out)
    out.append(pts[-1])
    return out

def resample_polyline(pts, step_m=80.0):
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
    'PATH_RED': 'PATH_RED',
    'PATH_GRN': 'PATH_GRN',
    'PATH_BLU': 'PATH_BLU',
    'PATH_YEL': 'PATH_YEL',
}

TRUNK_COLOR = {
    '123': '#D82233',
    'ACE': '#0062CF',
    'BDFM': '#EB6800',
    'NQRW': '#F6BC26',
    '456': '#009952',
    '7': '#9A38A1',
    'G': '#799534',
    'JZ': '#8E5C33',
    'L': '#7C858C',
    'S': '#7C858C',
    'SI': '#08179C',
    'PATH_RED': '#D93A30',
    'PATH_GRN': '#65C100',
    'PATH_BLU': '#4D92FB',
    'PATH_YEL': '#FF9900',
}

TRUNK_ORDER = {
    '123': 0, '456': 1, 'ACE': 2, 'BDFM': 3,
    'PATH_BLU': 4, 'PATH_YEL': 5, 'PATH_RED': 6, 'PATH_GRN': 7,
    'NQRW': 8, '7': 9, 'G': 10, 'JZ': 11, 'L': 12, 'S': 13, 'SI': 14,
}

ROUTE_ORDER = [
    '1', '2', '3', '4', '5', '6', '6X', '7', '7X',
    'A', 'C', 'E', 'B', 'D', 'F', 'FX', 'M', 'G',
    'J', 'Z', 'L', 'N', 'Q', 'R', 'W', 'GS', 'FS', 'H', 'SI',
    'PATH_RED', 'PATH_GRN', 'PATH_BLU', 'PATH_YEL', 'PATH'
]
ROUTE_RANK = {r: i for i, r in enumerate(ROUTE_ORDER)}

COMPLEX_NAME_OVERRIDES = {
    frozenset(['127', '725', '902', 'R16']): 'Times Sq-42 St',
    frozenset(['A27']): '42 St-Port Authority',
    frozenset(['D19', 'L02']): '14 St / 6 Av',
    frozenset(['A31', 'L01']): '14 St / 8 Av',
    frozenset(['228', 'A36', 'E01']): 'Chambers St / WTC / Park Pl',
    frozenset(['629', 'R11']): 'Lexington Av/59 St',
    frozenset(['637', 'D21']): 'Broadway-Lafayette / Bleecker St',
    frozenset(['640', 'M21']): 'Brooklyn Bridge-City Hall / Chambers St',
    frozenset(['710', 'G14']): 'Jackson Hts-Roosevelt Av / 74 St',
    frozenset(['719', 'F09', 'G22']): 'Court Sq',
    frozenset(['112', 'A09']): '168 St-Washington Hts',
    frozenset(['232', '423']): 'Borough Hall',
    frozenset(['239', 'S04']): 'Franklin Av / Botanic Garden',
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
with open(f'{GTFS_DIR}/trips.txt') as f:
    for r in csv.DictReader(f):
        trip_info[r['trip_id']] = (r['route_id'], r['direction_id'], r['trip_headsign'], r['shape_id'])

# 4. Scan stop_times for routes per stop, headsigns, and directed stop pairs
stop_routes = collections.defaultdict(set)
stop_dir_heads = collections.defaultdict(lambda: {'N': collections.Counter(), 'S': collections.Counter()})
pair_shapes = collections.defaultdict(collections.Counter)   # (u, v) -> Counter(shape_id)
pair_routes = collections.defaultdict(collections.Counter)   # (u, v) undirected -> Counter(route_id)

trip_stops = collections.defaultdict(list)
with open(f'{GTFS_DIR}/stop_times.txt') as f:
    for r in csv.DictReader(f):
        tid = r['trip_id']
        if tid not in trip_info:
            continue
        rid, _, headsign, _ = trip_info[tid]
        sid = r['stop_id']
        parent_id = all_stops[sid]['parent'] if sid in all_stops and all_stops[sid]['parent'] else sid
        if parent_id in parents:
            stop_routes[parent_id].add(rid)
            if sid.endswith('N'):
                stop_dir_heads[parent_id]['N'][headsign] += 1
            elif sid.endswith('S'):
                stop_dir_heads[parent_id]['S'][headsign] += 1
            trip_stops[tid].append((int(r['stop_sequence']), parent_id))

# Normalize express variants to base route for track graph membership
def base_route(rid):
    if rid in ('6X', '7X', 'FX'):
        return rid[0]
    return rid

for tid, seq_list in trip_stops.items():
    rid, _, _, shape_id = trip_info[tid]
    if not shape_id:
        continue
    brid = base_route(rid)
    seq_list.sort(key=lambda x: x[0])
    for i in range(len(seq_list) - 1):
        u = seq_list[i][1]
        v = seq_list[i + 1][1]
        if u != v:
            pair_shapes[(u, v)][shape_id] += 1
            ekey = (u, v) if u < v else (v, u)
            pair_routes[ekey][brid] += 1

# 5. Merge official MTA transfer complexes
# Keep out-of-system 4-block street walk Lex/63 St (B08) <-> Lex/59 St (629/R11) as linked stations
SEPARATE_TRANSFER_STOPS = {'B08'}
transfer_adj = collections.defaultdict(set)
in_system_adj = collections.defaultdict(set)
merge_adj = collections.defaultdict(set)
with open(f'{GTFS_DIR}/transfers.txt') as f:
    for r in csv.DictReader(f):
        a, b = r['from_stop_id'], r['to_stop_id']
        if a != b and a in parents and b in parents:
            transfer_adj[a].add(b)
            transfer_adj[b].add(a)
            if a in SEPARATE_TRANSFER_STOPS or b in SEPARATE_TRANSFER_STOPS:
                continue
            in_system_adj[a].add(b)
            in_system_adj[b].add(a)
            dist = haversine_m(parents[a]['lat'], parents[a]['lon'], parents[b]['lat'], parents[b]['lon'])
            same_name = parents[a]['name'].lower().strip() == parents[b]['name'].lower().strip()
            # Merge stops that share the same station name & footprint (<=310m) or tightly
            # co-located platforms (<=165m), while keeping long-walk distinct stations
            # (e.g. Times Sq <-> Port Authority, 14 St 1/2/3 <-> 14 St/6 Av) separate & linked.
            if (same_name and dist <= 310) or (not same_name and dist <= 165):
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

MTA_STATIONS_CACHE = '/tmp/mta_stations.json'
BOROUGH_CODE_MAP = {
    'M': 'Manhattan',
    'Bk': 'Brooklyn',
    'Q': 'Queens',
    'Bx': 'Bronx',
    'SI': 'Staten Island',
}

def load_official_mta_stations():
    raw_rows = []
    if not os.path.exists(MTA_STATIONS_CACHE):
        try:
            req = urllib.request.Request(
                'https://data.ny.gov/resource/39hk-dx4f.json?$limit=1000',
                headers={'User-Agent': 'mta.davidrayfu.com-build/1.0'},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw_bytes = resp.read()
            with open(MTA_STATIONS_CACHE, 'wb') as f:
                f.write(raw_bytes)
            raw_rows = json.loads(raw_bytes.decode('utf-8'))
        except Exception as exc:
            print(f"Warning: could not fetch MTA stations metadata ({exc})")
    else:
        try:
            raw_rows = json.load(open(MTA_STATIONS_CACHE))
        except Exception:
            raw_rows = []
    return {r['gtfs_stop_id']: r for r in raw_rows if r.get('gtfs_stop_id')}

official_mta_by_stop = load_official_mta_stations()

def format_direction_title(raw_labels, fallback):
    cleaned = []
    for lbl in raw_labels:
        s = (lbl or '').strip()
        if not s:
            continue
        if s == 'Ferry':
            s = 'St. George Ferry'
        if s not in cleaned:
            cleaned.append(s)
    if not cleaned:
        return fallback
    non_last = [x for x in cleaned if x.lower() != 'last stop']
    if non_last:
        cleaned = non_last
    if len(cleaned) > 1:
        for drop_if, drop_val in [
            ('Southbound', 'Outbound'),
            ('Northbound', 'Outbound'),
            ('Downtown', 'Southbound'),
            ('Uptown', 'Northbound'),
            ('Manhattan', 'Northbound'),
            ('Manhattan', 'Southbound'),
            ('Manhattan', 'Inbound'),
        ]:
            if drop_if in cleaned and drop_val in cleaned:
                cleaned = [x for x in cleaned if x != drop_val]
    priority = {'Manhattan': 0, 'Uptown': 1, 'Downtown': 1, 'Queens': 2, 'The Bronx': 2, 'Brooklyn': 2}
    cleaned = [x for _, x in sorted(enumerate(cleaned), key=lambda p: (priority.get(p[1], 5), p[0]))]
    if len(cleaned) <= 2:
        return ' & '.join(cleaned)
    return f'{cleaned[0]} & {cleaned[1]}'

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

    official_rows = [official_mta_by_stop[p] for p in comp if p in official_mta_by_stop]
    official_boro = next(
        (BOROUGH_CODE_MAP[r['borough']] for r in official_rows if r.get('borough') in BOROUGH_CODE_MAP),
        None,
    )
    north_title = format_direction_title(
        [r.get('north_direction_label') for r in official_rows],
        'Northbound',
    )
    south_title = format_direction_title(
        [r.get('south_direction_label') for r in official_rows],
        'Southbound',
    )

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

    platforms = [{'lat': round(cl['lat'], 6), 'lon': round(cl['lon'], 6)} for cl in plat_clusters]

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
        'borough': official_boro or guess_borough(lat, lon, station_id),
        'stopIds': comp,
        'routes': sorted_rts,
        'northTitle': north_title,
        'southTitle': south_title,
        'northLabel': ' / '.join(top_n) if top_n else north_title,
        'southLabel': ' / '.join(top_s) if top_s else south_title,
        'transfers': [],
        'inSystemTransfers': [],
        'platforms': platforms,
    })

station_by_id = {s['id']: s for s in stations}

for s in stations:
    linked = set()
    in_sys = set()
    for pid in s['stopIds']:
        for nb in transfer_adj[pid]:
            nb_st = stop_to_station.get(nb)
            if nb_st and nb_st != s['id'] and nb_st in station_by_id:
                linked.add(nb_st)
        for nb in in_system_adj[pid]:
            nb_st = stop_to_station.get(nb)
            if nb_st and nb_st != s['id'] and nb_st in station_by_id:
                in_sys.add(nb_st)
    s['transfers'] = sorted(linked)
    s['inSystemTransfers'] = sorted(in_sys)

# 6. Load needed shapes from shapes.txt
needed_shapes = set()
for (u, v), counter in pair_shapes.items():
    for sid, _ in counter.most_common(3):
        needed_shapes.add(sid)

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
        t = 0.0 if len2 <= 1e-16 else max(0.0, min(1.0, (px * dx + py * dy) / len2))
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
    total = polyline_length_m(pts)
    if straight > 50 and total > max(straight * 3.2, straight + 900):
        return None
    return pts

# 7. Extract curved stop-to-stop geometry for EVERY canonical parent stop pair (u < v)
edge_poly = {}  # (u, v) -> [(lon, lat), ...]
curved_segments = {}  # "u|v" -> [[lon, lat], ...]

for (u, v) in sorted(pair_routes.keys()):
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

    if not best_poly:
        best_poly = [(u_rec['lon'], u_rec['lat']), (v_rec['lon'], v_rec['lat'])]

    simp = rdp(best_poly, eps=0.00003)
    edge_poly[(u, v)] = simp
    if len(simp) >= 3:
        curved_segments[f'{u}|{v}'] = [[round(x, 5), round(y, 5)] for x, y in simp]

# 8. Build ONE Unified Deduplicated Graph per Color Trunk!
#    Merge parent stops inside the same complex ONLY when physically colocated (<= 80m, like
#    F15/M18 at Delancey-Essex). Keep distant platforms inside a complex (like D24 Brighton vs
#    R31 4th Ave at Atlantic Av-Barclays Ctr [184m], or A36 Chambers vs E01 WTC [198m]) as
#    distinct track nodes so separate same-color tunnels (B vs D, Q vs N/R/W, A/C vs E) never
#    overwrite each other!
stop_to_track_node = {}
for st in stations:
    pids = [p for p in st.get('stopIds', []) if p in parents]
    reps = []
    for p in pids:
        matched = None
        for r in reps:
            if haversine_m(parents[p]['lat'], parents[p]['lon'], parents[r]['lat'], parents[r]['lon']) <= 80.0:
                matched = r
                break
        if matched:
            stop_to_track_node[p] = matched
        else:
            reps.append(p)
            stop_to_track_node[p] = p

trunk_raw_edges = collections.defaultdict(dict)  # trunk -> {(su, sv): set(routes)}
trunk_edge_poly = collections.defaultdict(dict)  # trunk -> {(su, sv): best_poly_oriented_su_to_sv}
trunk_edge_votes = collections.defaultdict(int)  # (trunk, su, sv) -> max votes

for (u, v), rcounter in pair_routes.items():
    su = stop_to_track_node.get(u, stop_to_station.get(u, u))
    sv = stop_to_track_node.get(v, stop_to_station.get(v, v))
    if su == sv:
        continue
    sp = (su, sv) if su < sv else (sv, su)
    # Orient edge_poly[(u, v)] to match (sp[0] -> sp[1])
    raw_poly = edge_poly[(u, v)]
    oriented_poly = raw_poly if su < sv else list(reversed(raw_poly))

    for rid, cnt in rcounter.items():
        if cnt < 4:
            continue
        trunk = ROUTE_TRUNK.get(rid)
        if not trunk:
            continue
        trunk_raw_edges[trunk].setdefault(sp, set()).add(rid)
        if cnt > trunk_edge_votes[(trunk, sp[0], sp[1])]:
            trunk_edge_votes[(trunk, sp[0], sp[1])] = cnt
            trunk_edge_poly[trunk][sp] = oriented_poly

def dijkstra_excluding(adj, start, goal, forbidden_edge):
    """Shortest path distance & edge list from start to goal excluding forbidden_edge."""
    pq = [(0.0, start, [])]
    best = {start: 0.0}
    while pq:
        d, u, path = heapq.heappop(pq)
        if d > best.get(u, float('inf')):
            continue
        if u == goal:
            return d, path
        if len(path) >= 12:
            continue
        for v, w, ekey in adj[u]:
            if ekey == forbidden_edge:
                continue
            nd = d + w
            if nd < best.get(v, float('inf')):
                best[v] = nd
                heapq.heappush(pq, (nd, v, path + [ekey]))
    return None, None

trunk_clean_edges = {}  # trunk -> {(su, sv): set(routes)}

for trunk, edges_dict in trunk_raw_edges.items():
    edge_len = {ekey: polyline_length_m(trunk_edge_poly[trunk][ekey]) for ekey in edges_dict}

    adj = collections.defaultdict(list)
    for (u, v), w in edge_len.items():
        adj[u].append((v, w, (u, v)))
        adj[v].append((u, w, (u, v)))

    kept = {k: set(v) for k, v in edges_dict.items()}

    # Collapse express/bypass chords onto the underlying local path ONLY when the physical geometry
    # actually runs along the same corridor (every sampled point within 140m of the local path),
    # preserving genuinely separate tunnels like the 63rd St Q tunnel vs 60th St N/R/W tunnel!
    def edge_follows_path(poly, path_edges):
        # Sample 3 interior points (25%, 50%, 75%) of poly and verify each is within 140m of path_edges
        if len(poly) < 2:
            return True
        res = resample_polyline(poly, step_m=90.0)
        n = len(res)
        sample_idxs = [n // 4, n // 2, (3 * n) // 4]
        for idx in sample_idxs:
            px, py = res[min(max(idx, 0), n - 1)]
            min_d = float('inf')
            for ae in path_edges:
                apoly = trunk_edge_poly[trunk].get(ae)
                if not apoly or len(apoly) < 2:
                    continue
                _, _, d_m, _, _ = project_point_onto_polyline(px, py, apoly)
                if d_m < min_d:
                    min_d = d_m
            if min_d > 140.0:
                return False
        return True

    for ekey in sorted(edges_dict.keys(), key=lambda e: edge_len[e], reverse=True):
        u, v = ekey
        direct_len = edge_len[ekey]
        alt_len, alt_edges = dijkstra_excluding(adj, u, v, ekey)
        if alt_len is not None and alt_edges:
            if alt_len <= max(direct_len * 1.24, direct_len + 220.0):
                if edge_follows_path(trunk_edge_poly[trunk][ekey], alt_edges):
                    rts = kept.pop(ekey, set())
                    for ae in alt_edges:
                        if ae in kept:
                            kept[ae] |= rts
                    adj[u] = [x for x in adj[u] if x[2] != ekey]
                    adj[v] = [x for x in adj[v] if x[2] != ekey]

    trunk_clean_edges[trunk] = kept

# 8b. Ingest Port Authority Trans-Hudson (PATH) stations & all 4 official PATH color lines
PATH_GTFS_DIR = '/tmp/gtfs_path'
if os.path.exists(f'{PATH_GTFS_DIR}/stops.txt') and os.path.exists(f'{PATH_GTFS_DIR}/shapes.txt'):
    PATH_LINE_META = [
        ('PATH_RED', 'PATH', 'Newark - World Trade Center', '#D93A30', '#FFFFFF'),
        ('PATH_GRN', 'PATH', 'Hoboken - World Trade Center', '#65C100', '#FFFFFF'),
        ('PATH_BLU', 'PATH', 'Hoboken - 33rd Street', '#4D92FB', '#FFFFFF'),
        ('PATH_YEL', 'PATH', 'Journal Square - 33rd Street', '#FF9900', '#111318'),
    ]
    for rid, sname, lname, col, tcol in PATH_LINE_META:
        routes[rid] = {
            'id': rid,
            'shortName': sname,
            'longName': lname,
            'color': col,
            'textColor': tcol,
            'feed': 'path',
        }

    # Load PATH GTFS shapes FIRST so we can snap PATH station dots directly onto track centerlines
    # (Port Authority's stops.txt puts some NJ station pins at street plazas up to 64m off the tracks!)
    path_shapes_raw = collections.defaultdict(list)
    with open(f'{PATH_GTFS_DIR}/shapes.txt') as f:
        for r in csv.DictReader(f):
            path_shapes_raw[r['shape_id']].append(
                (int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat']))
            )
    path_shapes = {
        sid: [(lon, lat) for _, lon, lat in sorted(pts, key=lambda x: x[0])]
        for sid, pts in path_shapes_raw.items()
    }

    # Map PATH GTFS parent stop_id -> (canonical code, display name, city/borough, nearby MTA complex ids, PATH lines, snap shape)
    PATH_STOP_META = {
        '26733': ('PATH_NWK', 'Newark Penn Station (PATH)', 'Newark, NJ', [], ['PATH_RED'], 'p_4496'),
        '26729': ('PATH_HAR', 'Harrison (PATH)', 'Harrison, NJ', [], ['PATH_RED'], 'p_4496'),
        '26731': ('PATH_JSQ', 'Journal Square (PATH)', 'Jersey City, NJ', [], ['PATH_RED', 'PATH_YEL'], 'p_4496'),
        '26728': ('PATH_GRV', 'Grove St (PATH)', 'Jersey City, NJ', [], ['PATH_RED', 'PATH_YEL'], 'p_4496'),
        '26727': ('PATH_EXP', 'Exchange Place (PATH)', 'Jersey City, NJ', [], ['PATH_RED', 'PATH_GRN'], 'p_4496'),
        '26732': ('PATH_NEW', 'Newport (PATH)', 'Jersey City, NJ', [], ['PATH_GRN', 'PATH_YEL'], 'p_4498'),
        '26730': ('PATH_HOB', 'Hoboken (PATH)', 'Hoboken, NJ', [], ['PATH_GRN', 'PATH_BLU'], 'p_4498'),
        '26734': ('PATH_WTC', 'World Trade Center (PATH)', 'Manhattan', ['138', '228', '229', 'R25'], ['PATH_RED', 'PATH_GRN'], 'p_4496'),
        '26726': ('PATH_CHR', 'Christopher St (PATH)', 'Manhattan', ['133'], ['PATH_BLU', 'PATH_YEL'], 'p_4498'),
        '26725': ('PATH_09S', '9th St (PATH)', 'Manhattan', ['A32'], ['PATH_BLU', 'PATH_YEL'], 'p_4498'),
        '26722': ('PATH_14S', '14th St (PATH)', 'Manhattan', ['D19'], ['PATH_BLU', 'PATH_YEL'], 'p_4498'),
        '26723': ('PATH_23S', '23rd St (PATH)', 'Manhattan', ['D18'], ['PATH_BLU', 'PATH_YEL'], 'p_4498'),
        '26724': ('PATH_33S', '33rd St (PATH)', 'Manhattan', ['D17', '128'], ['PATH_BLU', 'PATH_YEL'], 'p_4498'),
    }

    path_coords = {}
    with open(f'{PATH_GTFS_DIR}/stops.txt') as f:
        for r in csv.DictReader(f):
            gid = r['stop_id']
            if gid in PATH_STOP_META:
                code, name, boro, mta_links, path_rts, snap_shid = PATH_STOP_META[gid]
                raw_lat, raw_lon = float(r['stop_lat']), float(r['stop_lon'])
                snap_poly = path_shapes.get(snap_shid)
                if snap_poly:
                    _, _, d_m, proj_lon, proj_lat = project_point_onto_polyline(raw_lon, raw_lat, snap_poly)
                    if d_m <= 120.0:
                        raw_lon, raw_lat = proj_lon, proj_lat
                lat, lon = round(raw_lat, 6), round(raw_lon, 6)
                path_coords[code] = (lon, lat)
                parents[code] = {'id': code, 'name': name, 'lat': lat, 'lon': lon, 'parent': '', 'locationType': '1'}
                stop_to_station[code] = code
                transfers = [mid for mid in mta_links if mid in station_by_id]
                st_obj = {
                    'id': code,
                    'name': name,
                    'lat': lat,
                    'lon': lon,
                    'borough': boro,
                    'stopIds': [code],
                    'routes': path_rts,
                    'northTitle': 'To New York',
                    'southTitle': 'To New Jersey',
                    'northLabel': 'To New York',
                    'southLabel': 'To New Jersey',
                    'transfers': transfers,
                    'inSystemTransfers': [],
                    'platforms': [{'lat': lat, 'lon': lon}],
                }
                stations.append(st_obj)
                station_by_id[code] = st_obj
                for mid in transfers:
                    if code not in station_by_id[mid]['transfers']:
                        station_by_id[mid]['transfers'].append(code)

    # Physical PATH segment geometries (shared across trunks + train interpolation)
    PATH_SEGMENT_SHAPES = {
        ('PATH_NWK', 'PATH_HAR'): 'p_4496',
        ('PATH_HAR', 'PATH_JSQ'): 'p_4496',
        ('PATH_JSQ', 'PATH_GRV'): 'p_4496',
        ('PATH_GRV', 'PATH_EXP'): 'p_4496',
        ('PATH_EXP', 'PATH_WTC'): 'p_4496',
        ('PATH_GRV', 'PATH_NEW'): 'p_4498',
        ('PATH_EXP', 'PATH_NEW'): 'p_4507',
        ('PATH_NEW', 'PATH_HOB'): 'p_4498',
        ('PATH_NEW', 'PATH_CHR'): 'p_4499',
        ('PATH_HOB', 'PATH_CHR'): 'p_4498',
        ('PATH_CHR', 'PATH_09S'): 'p_4498',
        ('PATH_09S', 'PATH_14S'): 'p_4498',
        ('PATH_14S', 'PATH_23S'): 'p_4498',
        ('PATH_23S', 'PATH_33S'): 'p_4498',
    }

    path_seg_polys = {}
    for (u, v), shid in PATH_SEGMENT_SHAPES.items():
        if u not in path_coords or v not in path_coords:
            continue
        sp = (u, v) if u < v else (v, u)
        u_lon, u_lat = path_coords[sp[0]]
        v_lon, v_lat = path_coords[sp[1]]
        poly = path_shapes.get(shid)
        sliced = slice_polyline(poly, u_lon, u_lat, v_lon, v_lat) if poly else None
        if not sliced:
            sliced = [(u_lon, u_lat), (v_lon, v_lat)]
        simp = rdp(sliced, eps=0.00003)
        path_seg_polys[sp] = simp
        if len(simp) >= 3:
            curved_segments[f'{sp[0]}|{sp[1]}'] = [[round(x, 5), round(y, 5)] for x, y in simp]

    # Define the 4 official color-coded PATH lines
    PATH_TRUNK_STOPS = {
        'PATH_RED': ['PATH_NWK', 'PATH_HAR', 'PATH_JSQ', 'PATH_GRV', 'PATH_EXP', 'PATH_WTC'],
        'PATH_GRN': ['PATH_HOB', 'PATH_NEW', 'PATH_EXP', 'PATH_WTC'],
        'PATH_BLU': ['PATH_HOB', 'PATH_CHR', 'PATH_09S', 'PATH_14S', 'PATH_23S', 'PATH_33S'],
        'PATH_YEL': ['PATH_JSQ', 'PATH_GRV', 'PATH_NEW', 'PATH_CHR', 'PATH_09S', 'PATH_14S', 'PATH_23S', 'PATH_33S'],
    }

    for ptrunk, st_seq in PATH_TRUNK_STOPS.items():
        edges = {}
        for i in range(len(st_seq) - 1):
            u, v = st_seq[i], st_seq[i + 1]
            sp = (u, v) if u < v else (v, u)
            if sp in path_seg_polys:
                trunk_edge_poly[ptrunk][sp] = path_seg_polys[sp]
                edges[sp] = {ptrunk}
        trunk_clean_edges[ptrunk] = edges

# 9. Chain contiguous degree-2 edges of each trunk into LONG continuous branches,
#    keeping high-resolution GTFS vertices with very gentle bounded arc rounding!
def build_trunk_chains(trunk, edges_dict):
    adj = collections.defaultdict(list)
    for (u, v) in edges_dict.keys():
        adj[u].append(v)
        adj[v].append(u)

    visited_edges = set()
    chains = []

    start_nodes = [n for n, nbs in adj.items() if len(nbs) != 2]
    all_nodes = start_nodes + [n for n in adj.keys() if n not in start_nodes]

    for start in all_nodes:
        for nb in adj[start]:
            ekey = (start, nb) if start < nb else (nb, start)
            if ekey in visited_edges:
                continue

            cur_rts = edges_dict[ekey]
            chain_nodes = [start, nb]
            visited_edges.add(ekey)

            prev = start
            curr = nb
            while len(adj[curr]) == 2:
                nbs = adj[curr]
                nxt = nbs[0] if nbs[1] == prev else nbs[1]
                nekey = (curr, nxt) if curr < nxt else (nxt, curr)
                if nekey in visited_edges:
                    break
                if edges_dict[nekey] != cur_rts:
                    break
                visited_edges.add(nekey)
                chain_nodes.append(nxt)
                prev, curr = curr, nxt

            stitched = []
            for i in range(len(chain_nodes) - 1):
                a, b = chain_nodes[i], chain_nodes[i + 1]
                ek = (a, b) if a < b else (b, a)
                seg = trunk_edge_poly[trunk][ek]
                if a > b:
                    seg = list(reversed(seg))
                if not stitched:
                    stitched.extend(seg)
                else:
                    if haversine_m(stitched[-1][1], stitched[-1][0], seg[0][1], seg[0][0]) < 25:
                        stitched.extend(seg[1:])
                    else:
                        stitched.extend(seg)

            # High-resolution (~3.5m) simplification + gentle bounded corner rounding
            clean_pts = rdp(stitched, eps=0.000035)
            smooth_pts = gentle_round_corners(clean_pts)
            chains.append((smooth_pts, sorted(cur_rts, key=lambda x: (ROUTE_RANK.get(x, 99), x))))

    return chains

trunk_chains = {}
for trunk, edges_dict in trunk_clean_edges.items():
    trunk_chains[trunk] = build_trunk_chains(trunk, edges_dict)

# 10. Detect parallel overlapping DIFFERENT-color trunks, align chain orientations globally,
#     smooth remaining faceted bends, and compute collision-free side-by-side offsetSlots!
from offset_tracks import build_offset_features  # noqa: E402

features, parallel_run_count, _offset_stats = build_offset_features(trunk_chains, smooth_bends=True)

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

# 11. Precompute OSM street-grid pedestrian walking seconds for all out-of-system transfer pairs
def precompute_transfer_walk_sec(stations_list, st_by_id):
    pairs = set()
    for st in stations_list:
        for nb in st.get('transfers', []):
            if nb in st_by_id and nb != st['id']:
                a, b = sorted((st['id'], nb))
                pairs.add((a, b))
    if not pairs:
        return {}

    # For each pair, find the closest pair of platform coordinates
    pair_coords = []
    for a, b in sorted(pairs):
        sa, sb = st_by_id[a], st_by_id[b]
        pa = sa.get('platforms') or [{'lat': sa['lat'], 'lon': sa['lon']}]
        pb = sb.get('platforms') or [{'lat': sb['lat'], 'lon': sb['lon']}]
        best_d = float('inf')
        best_pair = (pa[0], pb[0])
        for p1 in pa:
            for p2 in pb:
                d = haversine_m(p1['lat'], p1['lon'], p2['lat'], p2['lon'])
                if d < best_d:
                    best_d = d
                    best_pair = (p1, p2)
        pair_coords.append((f"{a}|{b}", best_pair[0], best_pair[1]))

    # Group by first endpoint so each Valhalla request is a tiny 1xK matrix
    by_src = collections.defaultdict(list)
    for k, p1, p2 in pair_coords:
        src_key = (round(p1['lat'], 6), round(p1['lon'], 6))
        by_src[src_key].append((k, round(p2['lat'], 6), round(p2['lon'], 6)))

    walk_sec = {}
    try:
        for (slat, slon), targets_list in by_src.items():
            payload = json.dumps({
                'sources': [{'lat': slat, 'lon': slon}],
                'targets': [{'lat': tlat, 'lon': tlon} for _, tlat, tlon in targets_list],
                'costing': 'pedestrian',
                'costing_options': {
                    'pedestrian': {
                        'use_ferry': 0,
                        'walking_speed': 5.0,
                    }
                },
                'units': 'miles',
            }).encode('utf-8')
            req = urllib.request.Request(
                'https://valhalla1.openstreetmap.de/sources_to_targets',
                data=payload,
                headers={'Content-Type': 'application/json', 'User-Agent': 'mta.davidrayfu.com-build/1.0'},
                method='POST',
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode('utf-8'))
            row = (data.get('sources_to_targets') or [[]])[0]
            for idx, (k, _, _) in enumerate(targets_list):
                if idx < len(row):
                    t = row[idx].get('time')
                    if isinstance(t, (int, float)) and t >= 0:
                        walk_sec[k] = int(round(t))
        print(f"Precomputed OSM street-grid transfer walk times for {len(walk_sec)}/{len(pairs)} pairs:")
        for k in sorted(walk_sec):
            a, b = k.split('|')
            print(f"  {a} ({st_by_id[a]['name']}) <-> {b} ({st_by_id[b]['name']}): {walk_sec[k]}s street walk")
        return walk_sec
    except Exception as exc:
        print(f"Warning: could not precompute Valhalla transfer walk times ({exc}); runtime fallback will be used.")
        return {}

transfer_walk_sec = precompute_transfer_walk_sec(stations, station_by_id)

# 12. Load official NYC MTA Subway Entrances & Exits (cached in /tmp/mta_entrances.json)
ENTRANCES_CACHE = '/tmp/mta_entrances.json'
ENTRANCES_OUT_PATH = os.path.join(os.path.dirname(OUT_PATH), 'subway-entrances.json')

def load_subway_entrances(stations_list, stop_to_st, st_by_id):
    raw_rows = []
    if not os.path.exists(ENTRANCES_CACHE):
        try:
            req = urllib.request.Request(
                'https://data.ny.gov/resource/i9wp-a4ja.json?$limit=5000',
                headers={'User-Agent': 'mta.davidrayfu.com-build/1.0'},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw_bytes = resp.read()
            with open(ENTRANCES_CACHE, 'wb') as f:
                f.write(raw_bytes)
        except Exception as exc:
            print(f"Warning: could not fetch MTA entrances ({exc})")
    if os.path.exists(ENTRANCES_CACHE):
        try:
            raw_rows = json.load(open(ENTRANCES_CACHE))
        except Exception:
            raw_rows = []

    entrances_by_station = collections.defaultdict(list)
    entrances_by_parent = collections.defaultdict(list)
    all_entrances = []

    def classify_entrance(etype, entry_ok, exit_ok):
        et = (etype or 'Stair').strip()
        et_low = et.lower()
        en = (entry_ok or 'YES').strip().upper() == 'YES'
        ex = (exit_ok or 'YES').strip().upper() == 'YES'
        if not en and ex:
            return 2, 'Exit Only'
        if 'elevator' in et_low or 'ramp' in et_low:
            return 1, 'ADA Elevator' if 'elevator' in et_low else 'ADA Ramp'
        if 'escalator' in et_low:
            return 0, 'Escalator'
        if 'station house' in et_low:
            return 0, 'Station House'
        if 'easement' in et_low:
            return 0, 'Building Entrance'
        return 0, 'Subway Stairs'

    raw_candidates = []
    for r in raw_rows:
        try:
            lat = float(r['entrance_latitude'])
            lon = float(r['entrance_longitude'])
        except (KeyError, TypeError, ValueError):
            continue
        gtfs_id = (r.get('gtfs_stop_id') or '').strip()
        st_id = stop_to_st.get(gtfs_id)
        if not st_id or st_id not in st_by_id:
            # Fallback: nearest MTA station within 180m
            best_d = 180.0
            best_id = None
            for st in stations_list:
                if st['id'].startswith('PATH_'):
                    continue
                d = haversine_m(lat, lon, st['lat'], st['lon'])
                if d < best_d:
                    best_d = d
                    best_id = st['id']
            st_id = best_id
        if not st_id:
            continue

        # Resolve closest parent stop inside this station & distance to it
        st_pids = [p for p in st_by_id[st_id].get('stopIds', []) if p in parents]
        if gtfs_id and gtfs_id in parents and stop_to_st.get(gtfs_id) == st_id:
            parent_pid = gtfs_id
            own_dist_m = min(
                [haversine_m(lat, lon, parents[p]['lat'], parents[p]['lon']) for p in st_pids]
                or [haversine_m(lat, lon, parents[gtfs_id]['lat'], parents[gtfs_id]['lon'])]
            )
        elif st_pids:
            parent_pid = min(
                st_pids,
                key=lambda p: haversine_m(lat, lon, parents[p]['lat'], parents[p]['lon']),
            )
            own_dist_m = haversine_m(lat, lon, parents[parent_pid]['lat'], parents[parent_pid]['lon'])
        else:
            parent_pid = gtfs_id
            own_dist_m = haversine_m(lat, lon, st_by_id[st_id]['lat'], st_by_id[st_id]['lon'])

        # Drop blatant NY Open Data coordinate typos (e.g. R44 86 St exit mapped 875m away at 77 St)
        if own_dist_m > 350.0:
            continue

        kind, label = classify_entrance(
            r.get('entrance_type'),
            r.get('entry_allowed'),
            r.get('exit_allowed'),
        )
        raw_candidates.append((own_dist_m, round(lon, 6), round(lat, 6), st_id, parent_pid, kind, label))

    # Process closest-to-parent entrances first so shared out-of-fare-control building arcades
    # (e.g. 1633 Broadway listed under both 50 St 1 at 41m and 50 St C/E at 165m, or Dey St
    # Concourse listed under both Fulton St and WTC) attach ONLY to the station they sit next to,
    # preventing one station's grey footprint from extending across blocks into another!
    raw_candidates.sort(key=lambda item: item[0])
    priority = {1: 3, 0: 2, 2: 1}
    accepted_mta = []  # list of (lon, lat, st_id, record)

    for own_dist_m, lon, lat, st_id, parent_pid, kind, label in raw_candidates:
        # If this exact physical entrance (<= 8m) was already claimed by a CLOSER uncombined station, skip it
        claimed_by_other = False
        for ex_lon, ex_lat, ex_sid, _ in accepted_mta:
            if ex_sid != st_id and haversine_m(lat, lon, ex_lat, ex_lon) <= 8.0:
                claimed_by_other = True
                break
        if claimed_by_other:
            continue

        if parent_pid and parent_pid in parents:
            entrances_by_parent[parent_pid].append((lon, lat))

        # Deduplicate points within 5m of an existing entrance at the same station
        # Prefer ADA Elevator (1) > Entry (0) > Exit Only (2)
        merged = False
        for existing in entrances_by_station[st_id]:
            if haversine_m(lat, lon, existing[1], existing[0]) <= 5.0:
                if priority[kind] > priority[existing[3]]:
                    existing[3] = kind
                    existing[4] = label
                merged = True
                break
        if not merged:
            rec = [lon, lat, st_id, kind, label]
            entrances_by_station[st_id].append(rec)
            all_entrances.append(rec)
            accepted_mta.append((lon, lat, st_id, rec))

    # Also add any PATH GTFS location_type == 2 entrances if present
    path_stops_file = f'{PATH_GTFS_DIR}/stops.txt'
    if os.path.exists(path_stops_file):
        path_parent_to_code = {
            '26733': 'PATH_NWK', '26729': 'PATH_HAR', '26731': 'PATH_JSQ',
            '26728': 'PATH_GRV', '26727': 'PATH_EXP', '26732': 'PATH_NEW',
            '26730': 'PATH_HOB', '26734': 'PATH_WTC', '26726': 'PATH_CHR',
            '26725': 'PATH_09S', '26722': 'PATH_14S', '26723': 'PATH_23S',
            '26724': 'PATH_33S',
        }
        with open(path_stops_file) as f:
            for r in csv.DictReader(f):
                if r.get('location_type') == '2':
                    code = path_parent_to_code.get(r.get('parent_station', ''))
                    if code and code in st_by_id:
                        try:
                            lat, lon = float(r['stop_lat']), float(r['stop_lon'])
                        except ValueError:
                            continue
                        rec = [round(lon, 6), round(lat, 6), code, 0, 'PATH Entrance']
                        entrances_by_station[code].append(rec)
                        entrances_by_parent[code].append((round(lon, 6), round(lat, 6)))
                        all_entrances.append(rec)

    return all_entrances, entrances_by_station, entrances_by_parent

subway_entrances, entrances_by_station, entrances_by_parent = load_subway_entrances(
    stations, stop_to_station, station_by_id
)

with open(ENTRANCES_OUT_PATH, 'w') as f:
    json.dump({'entrances': subway_entrances}, f, separators=(',', ':'))
print(f"Generated {ENTRANCES_OUT_PATH}: {os.path.getsize(ENTRANCES_OUT_PATH)/1024.0:.1f} KB ({len(subway_entrances)} entrances)")

# 13. Build accurate station area footprints from OpenStreetMap platforms, indoor
#     mezzanines, and underground corridors (with geometric fallback when absent).
OSM_TRANSIT_PATH = '/tmp/osm_transit.geojson'

def load_osm_transit_geoms(path=OSM_TRANSIT_PATH):
    if not os.path.exists(path):
        print(f"Note: {path} not found; falling back to synthetic station area polygons")
        return [], [], []
    from shapely.geometry import shape

    raw = json.load(open(path))
    platforms = []   # (sys_kind, geom, props)
    indoors = []     # (sys_kind, geom, props)
    corridors = []   # (sys_kind, geom, props)

    def classify_system(p):
        net = (p.get('network') or '').lower()
        op = (p.get('operator') or '').lower()
        name = (p.get('name') or '').lower()
        if 'path' in net or 'port authority' in op or op == 'path' or '(path)' in name:
            return 'PATH'
        if (
            'nj transit' in net
            or 'new jersey transit' in op
            or 'lirr' in net
            or 'lirr' in op
            or 'long island rail' in op
            or 'metro-north' in net
            or 'metro-north' in op
            or 'amtrak' in net
            or 'amtrak' in op
            or 'airtrain' in net
            or 'airtrain' in name
            or 'moynihan' in name
            or 'bus terminal' in name
        ):
            return 'OTHER_RAIL'
        if p.get('bus') == 'yes' or p.get('ferry') == 'yes' or p.get('light_rail') == 'yes':
            if p.get('subway') != 'yes' and p.get('railway') != 'platform':
                return 'OTHER'
        if (
            'nyc subway' in net
            or 'new york city transit' in op
            or 'mta' in op
            or 'staten island' in net
            or 'staten island' in op
            or p.get('subway') == 'yes'
            or p.get('station') == 'subway'
        ):
            return 'MTA'
        return 'UNKNOWN'

    for feat in raw.get('features', []):
        p = feat.get('properties') or {}
        g = feat.get('geometry') or {}
        gt = g.get('type')
        if gt not in ('Polygon', 'MultiPolygon', 'LineString'):
            continue

        sys_kind = classify_system(p)
        if sys_kind in ('OTHER_RAIL', 'OTHER'):
            continue

        is_platform = p.get('railway') == 'platform' or p.get('public_transport') == 'platform'
        is_indoor = (
            p.get('indoor') in ('area', 'corridor', 'level')
            and gt in ('Polygon', 'MultiPolygon')
        )
        is_corridor = (
            gt == 'LineString'
            and p.get('highway') in ('corridor', 'footway', 'steps', 'pedestrian')
            and (
                p.get('tunnel') == 'yes'
                or str(p.get('layer', '')).startswith('-')
                or p.get('indoor') in ('yes', 'corridor')
                or p.get('highway') == 'corridor'
            )
        )

        if not (is_platform or is_indoor or is_corridor):
            continue

        try:
            geom = shape(g)
        except Exception:
            continue
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = geom.buffer(0)
            if geom.is_empty:
                continue

        if is_platform:
            area_m2 = geom.area * (111320.0 ** 2) * 0.75 if gt != 'LineString' else 0.0
            if area_m2 <= 14000.0:
                platforms.append((sys_kind, geom, p))
        elif is_indoor:
            area_m2 = geom.area * (111320.0 ** 2) * 0.75
            max_indoor = 12000.0 if sys_kind in ('MTA', 'PATH') else 3500.0
            if 15.0 <= area_m2 <= max_indoor:
                indoors.append((sys_kind, geom, p))
        elif is_corridor:
            corridors.append((sys_kind, geom, p))

    print(
        f"Loaded OSM transit geometries: {len(platforms)} platforms, "
        f"{len(indoors)} indoor mezzanines, {len(corridors)} underground corridors"
    )
    return platforms, indoors, corridors


def build_station_area_polygons(stations_list, st_by_id, segs_map, ent_by_parent):
    from shapely.geometry import LineString, Point, Polygon
    from shapely.ops import transform as shp_transform, unary_union
    from shapely.strtree import STRtree

    osm_platforms, osm_indoors, osm_corridors = load_osm_transit_geoms()

    # Precompute track tangent angle per parent stop from curved_segments (for fallback rectangles)
    stop_angles = collections.defaultdict(list)
    for key, pts in segs_map.items():
        if len(pts) < 2:
            continue
        u, v = key.split('|')
        cos_u = math.cos(math.radians(pts[0][1]))
        dx0 = (pts[1][0] - pts[0][0]) * cos_u
        dy0 = pts[1][1] - pts[0][1]
        if dx0 * dx0 + dy0 * dy0 > 1e-14:
            stop_angles[u].append(math.atan2(dy0, dx0))
        cos_v = math.cos(math.radians(pts[-1][1]))
        dx1 = (pts[-1][0] - pts[-2][0]) * cos_v
        dy1 = pts[-1][1] - pts[-2][1]
        if dx1 * dx1 + dy1 * dy1 > 1e-14:
            stop_angles[v].append(math.atan2(dy1, dx1))

    # Group distinct stations linked by free inSystemTransfers (e.g. Times Sq <-> Port Authority)
    # into a single connected OSM area polygon so selecting either highlights the entire complex.
    comp_visited = set()
    station_components = []
    for st in stations_list:
        sid = st['id']
        if sid in comp_visited:
            continue
        comp = []
        q = [sid]
        comp_visited.add(sid)
        while q:
            cur = q.pop()
            comp.append(cur)
            for nb in st_by_id[cur].get('inSystemTransfers', []):
                if nb in st_by_id and nb not in comp_visited:
                    comp_visited.add(nb)
                    q.append(nb)
        comp.sort()
        station_components.append(comp)

    # Map each parent stop to its component index and system ('PATH' or 'MTA')
    pid_to_comp = {}
    pid_to_sys = {}
    pid_list = []
    pid_pts = []
    for ci, comp_ids in enumerate(station_components):
        for sid in comp_ids:
            st = st_by_id[sid]
            sys_kind = 'PATH' if sid.startswith('PATH_') else 'MTA'
            for pid in st.get('stopIds', []):
                if pid in parents and pid not in pid_to_comp:
                    pid_to_comp[pid] = ci
                    pid_to_sys[pid] = sys_kind
                    pid_list.append(pid)
                    pid_pts.append(Point(parents[pid]['lon'], parents[pid]['lat']))

    pid_tree = STRtree(pid_pts) if pid_pts else None

    def dist_m_ll(geom_a, geom_b):
        # Fast approximate meter distance at NYC latitude (~40.75 N, cos=0.757)
        c1 = geom_a.centroid
        dx = 0.757
        # Use shapely distance on scaled coords for accuracy
        ga = shp_transform(lambda x, y, z=None: (x * dx * 111320.0, y * 111320.0), geom_a)
        gb = shp_transform(lambda x, y, z=None: (x * dx * 111320.0, y * 111320.0), geom_b)
        return ga.distance(gb)

    def compat_sys(osm_sys, stop_sys):
        if osm_sys == 'PATH':
            return stop_sys == 'PATH'
        if osm_sys == 'MTA':
            return stop_sys == 'MTA'
        return True  # UNKNOWN

    # Assign each OSM platform to its single closest compatible parent stop so adjacent
    # distinct stations (e.g. FiDi, 50 St, 34 St MTA vs 33rd St PATH) never cross-bleed.
    platforms_by_pid = collections.defaultdict(list)
    if pid_tree is not None:
        for osm_sys, geom, props in osm_platforms:
            max_m = 145.0 if osm_sys == 'PATH' else 55.0
            deg_pad = max_m / 84000.0
            cand_idxs = pid_tree.query(geom.buffer(deg_pad))
            best = None
            for idx in cand_idxs:
                pid = pid_list[idx]
                if not compat_sys(osm_sys, pid_to_sys[pid]):
                    continue
                d_m = dist_m_ll(geom, pid_pts[idx])
                if d_m <= max_m and (best is None or d_m < best[0]):
                    best = (d_m, pid)
            if best is not None:
                platforms_by_pid[best[1]].append(geom)

    # Index OSM indoor mezzanines & underground corridors for spatial lookup
    indoor_tree = STRtree([g for _, g, _ in osm_indoors]) if osm_indoors else None
    corridor_tree = STRtree([g for _, g, _ in osm_corridors]) if osm_corridors else None

    def make_oriented_rect(cx, cy, angle, umin, umax, vmin, vmax):
        ca, sa = math.cos(angle), math.sin(angle)
        corners = [(umax, vmax), (umin, vmax), (umin, vmin), (umax, vmin)]
        return Polygon([(cx + u * ca - v * sa, cy + u * sa + v * ca) for u, v in corners])

    area_features = []
    m_per_deg_lat = 111320.0
    osm_matched_stations = 0

    for ci, comp_ids in enumerate(station_components):
        comp_stations = [st_by_id[sid] for sid in comp_ids]
        comp_sys = 'PATH' if all(sid.startswith('PATH_') for sid in comp_ids) else 'MTA'
        all_pids = []
        for st in comp_stations:
            for pid in st.get('stopIds', []):
                if pid in parents and pid not in all_pids:
                    all_pids.append(pid)
        if not all_pids:
            continue

        lat0 = sum(parents[p]['lat'] for p in all_pids) / len(all_pids)
        lon0 = sum(parents[p]['lon'] for p in all_pids) / len(all_pids)
        m_per_deg_lon = m_per_deg_lat * math.cos(math.radians(lat0))

        def to_m(lon, lat):
            return ((lon - lon0) * m_per_deg_lon, (lat - lat0) * m_per_deg_lat)

        def to_ll(x, y):
            return [round(lon0 + x / m_per_deg_lon, 6), round(lat0 + y / m_per_deg_lat, 6)]

        def geom_to_m(g):
            return shp_transform(lambda x, y, z=None: ((x - lon0) * m_per_deg_lon, (y - lat0) * m_per_deg_lat), g)

        shapes = []
        platform_m_geoms = []
        platform_ll_geoms = []
        pid_xy = {}
        comp_ent_m = []
        has_any_osm = False

        # A. Add real OSM platform geometries per parent stop (or fallback rectangle if unmapped)
        for pid in all_pids:
            px, py = to_m(parents[pid]['lon'], parents[pid]['lat'])
            pid_xy[pid] = (px, py)

            raw_ents = ent_by_parent.get(pid, [])
            ent_local = []
            for elon, elat in raw_ents:
                ex, ey = to_m(elon, elat)
                if math.hypot(ex - px, ey - py) <= 185.0:
                    ent_local.append((ex, ey))
                    comp_ent_m.append((ex, ey, elon, elat))

            matched_plats = platforms_by_pid.get(pid, [])
            if matched_plats:
                has_any_osm = True
                for pg in matched_plats:
                    platform_ll_geoms.append(pg)
                    pm = geom_to_m(pg)
                    if pm.geom_type == 'LineString':
                        pm_buf = pm.buffer(5.8, cap_style='flat', join_style='round', resolution=5)
                    else:
                        pm_buf = pm.buffer(2.2, join_style='round', resolution=5)
                    shapes.append(pm_buf)
                    platform_m_geoms.append(pm_buf)
            else:
                # Geometric fallback for stops without OSM platform geometry
                angs = stop_angles.get(pid, [])
                angle = None
                if angs:
                    sx = sum(math.cos(2.0 * a) for a in angs)
                    sy = sum(math.sin(2.0 * a) for a in angs)
                    if sx * sx + sy * sy > 1e-9:
                        angle = 0.5 * math.atan2(sy, sx)
                if angle is None:
                    angle = math.radians(61.0)
                ca, sa = math.cos(angle), math.sin(angle)
                us = [0.0]
                vs = [0.0]
                for ex, ey in ent_local:
                    u = (ex - px) * ca + (ey - py) * sa
                    v = -(ex - px) * sa + (ey - py) * ca
                    if abs(v) <= 42.0:
                        us.append(max(-145.0, min(145.0, u)))
                    if abs(u) <= 155.0 and abs(v) <= 34.0:
                        vs.append(v)
                umin = min(us) - 14.0
                umax = max(us) + 14.0
                if umax - umin < 70.0:
                    mid = 0.5 * (umin + umax)
                    umin, umax = mid - 35.0, mid + 35.0
                vmin = min(min(vs) - 10.0, -12.5)
                vmax = max(max(vs) + 10.0, 12.5)
                rect = make_oriented_rect(px, py, angle, umin, umax, vmin, vmax)
                shapes.append(rect)
                platform_m_geoms.append(rect)

        if has_any_osm:
            osm_matched_stations += 1

        # B. Add OSM indoor mezzanines / concourses attached to this complex's platforms
        base_m_union = unary_union(platform_m_geoms) if platform_m_geoms else None
        if indoor_tree is not None and base_m_union is not None:
            comp_ll_union = unary_union(
                platform_ll_geoms + [Point(parents[p]['lon'], parents[p]['lat']) for p in all_pids]
            )
            for idx in indoor_tree.query(comp_ll_union.buffer(0.0005)):
                osm_sys, ig, _ = osm_indoors[idx]
                if not compat_sys(osm_sys, comp_sys):
                    continue
                # Ensure this indoor area isn't strictly closer to a different station complex
                ig_c = ig.centroid
                nearest_ci = None
                nearest_d = 1e9
                if pid_tree is not None:
                    for pidx in pid_tree.query(ig.buffer(0.0012)):
                        pid_c = pid_list[pidx]
                        if not compat_sys(osm_sys, pid_to_sys[pid_c]):
                            continue
                        d_m = dist_m_ll(ig_c, pid_pts[pidx])
                        if d_m < nearest_d:
                            nearest_d = d_m
                            nearest_ci = pid_to_comp[pid_c]
                if nearest_ci is not None and nearest_ci != ci and osm_sys == 'UNKNOWN':
                    continue
                im = geom_to_m(ig)
                if im.distance(base_m_union) <= 14.0:
                    shapes.append(im.buffer(1.8, join_style='round', resolution=5))

        # C. Add OSM underground pedestrian corridors & transfer passageways (2-hop flood from platforms/mezzanines)
        if corridor_tree is not None and shapes:
            seed_m = unary_union(shapes)
            comp_ll_env = unary_union(
                platform_ll_geoms
                + [Point(parents[p]['lon'], parents[p]['lat']) for p in all_pids]
                + [Point(elon, elat) for _, _, elon, elat in comp_ent_m]
            )
            cand_corrs = []
            for idx in corridor_tree.query(comp_ll_env.buffer(0.0008)):
                osm_sys, cg, _ = osm_corridors[idx]
                if not compat_sys(osm_sys, comp_sys):
                    continue
                cm = geom_to_m(cg)
                # Keep corridors strictly near this complex (never sprawling across whole blocks)
                min_pid_d = min(
                    math.hypot(cm.centroid.x - px, cm.centroid.y - py)
                    for px, py in pid_xy.values()
                )
                if min_pid_d > 165.0:
                    continue
                cand_corrs.append((idx, cg, cm, osm_sys))

            used_corr = set()
            frontier = seed_m
            for _hop in range(2):
                added_hop = []
                for idx, cg, cm, osm_sys in cand_corrs:
                    if idx in used_corr:
                        continue
                    if cm.distance(frontier) <= 10.0:
                        # Skip if corridor midpoint is clearly closer to another unrelated station
                        mid_pt = cg.interpolate(0.5, normalized=True)
                        other_closer = False
                        if pid_tree is not None:
                            d_self = min(dist_m_ll(mid_pt, Point(parents[p]['lon'], parents[p]['lat'])) for p in all_pids)
                            for pidx in pid_tree.query(mid_pt.buffer(0.0012)):
                                pid_c = pid_list[pidx]
                                if pid_to_comp[pid_c] == ci:
                                    continue
                                if not compat_sys(osm_sys, pid_to_sys[pid_c]):
                                    continue
                                if dist_m_ll(mid_pt, pid_pts[pidx]) + 15.0 < d_self:
                                    other_closer = True
                                    break
                        if other_closer:
                            continue
                        used_corr.add(idx)
                        cbuf = cm.buffer(4.2, cap_style='round', join_style='round', resolution=4)
                        shapes.append(cbuf)
                        added_hop.append(cbuf)
                if not added_hop:
                    break
                frontier = unary_union([frontier] + added_hop)

        # D. Lightly cover street-level entrances not already inside the OSM footprint
        cur_union = unary_union(shapes) if shapes else None
        if cur_union is not None and comp_ent_m:
            from shapely.ops import nearest_points
            for ex, ey, _, _ in comp_ent_m:
                ept = Point(ex, ey)
                d_ent = ept.distance(cur_union)
                if d_ent > 1.5 and d_ent <= 110.0:
                    p_on_area, _ = nearest_points(cur_union, ept)
                    shapes.append(LineString([p_on_area, ept]).buffer(5.5, cap_style='round', resolution=4))
                if d_ent <= 110.0:
                    shapes.append(ept.buffer(7.0, resolution=5))

        # E. Ensure multi-platform complexes stay connected as one cohesive clickable area
        if len(all_pids) >= 2:
            cur_merged = unary_union(shapes)
            if cur_merged.geom_type == 'MultiPolygon':
                from shapely.ops import nearest_points
                parts = [p for p in cur_merged.geoms if p.area >= 30.0]
                if len(parts) >= 2:
                    connected = {0}
                    while len(connected) < len(parts):
                        best_pair = None
                        for i in connected:
                            for j in range(len(parts)):
                                if j in connected:
                                    continue
                                d = parts[i].distance(parts[j])
                                if best_pair is None or d < best_pair[0]:
                                    best_pair = (d, i, j)
                        if best_pair is None:
                            break
                        _, i, j = best_pair
                        connected.add(j)
                        pa, pb = nearest_points(parts[i], parts[j])
                        if pa.distance(pb) > 0.5:
                            shapes.append(LineString([pa, pb]).buffer(7.5, cap_style='round', resolution=4))

        # F. Union + crisp smoothing + topology-preserving simplification
        from shapely import set_precision
        merged = unary_union(shapes)
        merged = merged.buffer(4.5, join_style='round', resolution=6).buffer(-2.2, join_style='round', resolution=6)
        merged = set_precision(merged, 0.25)
        merged = merged.simplify(2.0, preserve_topology=True)

        polys = (
            list(merged.geoms)
            if merged.geom_type == 'MultiPolygon'
            else ([merged] if merged.geom_type == 'Polygon' else [])
        )
        if not polys:
            continue

        def ring_to_ll(ring_coords):
            pts = [to_ll(x, y) for x, y in ring_coords]
            if pts and pts[0] != pts[-1]:
                pts.append(pts[0])
            return pts

        if len(polys) == 1:
            p = polys[0]
            coords = [ring_to_ll(p.exterior.coords)] + [
                ring_to_ll(r.coords) for r in p.interiors if Polygon(r).area >= 350.0
            ]
            geom_out = {'type': 'Polygon', 'coordinates': coords}
        else:
            multi_coords = []
            for p in polys:
                if p.area < 40.0:
                    continue
                multi_coords.append(
                    [ring_to_ll(p.exterior.coords)]
                    + [ring_to_ll(r.coords) for r in p.interiors if Polygon(r).area >= 350.0]
                )
            if not multi_coords:
                continue
            geom_out = {'type': 'MultiPolygon', 'coordinates': multi_coords}

        is_complex = 1 if (len(comp_stations) >= 2 or len(all_pids) >= 2) else 0
        area_features.append({
            'type': 'Feature',
            'properties': {
                'stationId': comp_ids[0],
                'stationIds': comp_ids,
                'name': ' / '.join(st['name'] for st in comp_stations[:2]),
                'isComplex': is_complex,
                'isPath': 1 if comp_sys == 'PATH' else 0,
            },
            'geometry': geom_out,
        })

    print(f"OSM-backed station areas: {osm_matched_stations}/{len(area_features)} stations matched real OSM platforms")
    return area_features

station_area_features = build_station_area_polygons(
    stations, station_by_id, curved_segments, entrances_by_parent
)

# Build clean underground walkway bridge connectors between distinct stations linked by free in-system transfers
def build_in_system_transfer_connectors(stations_list, st_by_id, area_feats):
    from shapely.geometry import Point, shape
    from shapely.ops import nearest_points

    area_by_sid = {
        f['properties']['stationId']: shape(f['geometry'])
        for f in area_feats
    }
    seen_pairs = set()
    connectors = []
    for st in stations_list:
        a = st['id']
        for b in st.get('inSystemTransfers', []):
            if b not in st_by_id or a == b:
                continue
            pair = tuple(sorted((a, b)))
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)
            ga = area_by_sid.get(a) or Point(st['lon'], st['lat'])
            gb = area_by_sid.get(b) or Point(st_by_id[b]['lon'], st_by_id[b]['lat'])
            pa, pb = nearest_points(ga, gb)
            # Connect closest points on the two footprints (or centroids if they already touch)
            if haversine_m(pa.y, pa.x, pb.y, pb.x) < 12.0:
                sa, sb = st_by_id[a], st_by_id[b]
                coords = [[sa['lon'], sa['lat']], [sb['lon'], sb['lat']]]
            else:
                coords = [
                    [round(pa.x, 6), round(pa.y, 6)],
                    [round(pb.x, 6), round(pb.y, 6)],
                ]
            connectors.append({
                'type': 'Feature',
                'properties': {
                    'fromStationId': a,
                    'toStationId': b,
                    'kind': 'in_system_transfer',
                },
                'geometry': {
                    'type': 'LineString',
                    'coordinates': coords,
                },
            })
    print(f"In-system underground transfer connectors: {len(connectors)} pairs")
    return connectors

in_system_transfer_connectors = build_in_system_transfer_connectors(
    stations, station_by_id, station_area_features
)

out = {
    'routes': routes,
    'stations': stations,
    'stops': parent_stops_out,
    'segments': curved_segments,
    'connectors': {
        'type': 'FeatureCollection',
        'features': in_system_transfer_connectors,
    },
    'stationAreas': {
        'type': 'FeatureCollection',
        'features': station_area_features,
    },
    'lines': {
        'type': 'FeatureCollection',
        'features': features,
    },
    'transferWalkSec': transfer_walk_sec,
}

os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
with open(OUT_PATH, 'w') as f:
    json.dump(out, f, separators=(',', ':'))

size_kb = os.path.getsize(OUT_PATH) / 1024.0
print(f"Generated {OUT_PATH}: {size_kb:.1f} KB")
print(f"Stations: {len(stations)}, Station Areas: {len(station_area_features)}, Curved segments: {len(curved_segments)}")
print(f"Unified trunk track features: {len(features)} (parallel offset runs: {parallel_run_count})")
print("\nBDFM edges around West 4th / Bway-Laf / Grand / DeKalb / Barclays:")
watch = {'A32', '637', 'D21', 'D22', 'F14', 'F15', 'F16', '132', 'R30', 'D24', 'R31'}
for (u, v), rts in sorted(trunk_clean_edges['BDFM'].items()):
    if u in watch or v in watch:
        un = station_by_id.get(u, parents.get(u, {'name': u}))['name']
        vn = station_by_id.get(v, parents.get(v, {'name': v}))['name']
        print(f"  {u} ({un}) <-> {v} ({vn}) : {sorted(rts)}")
