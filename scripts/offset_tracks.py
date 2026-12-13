"""
Consistent parallel-corridor orientation, smoothing, and offset-slot assignment
for NYC Subway + PATH trunk LineStrings.

Can be imported by build_gtfs.py or executed standalone to re-offset an existing
public/subway-static.json without needing raw GTFS CSVs in /tmp:

    python3 scripts/offset_tracks.py
"""

import collections
import heapq
import json
import math
import os
import sys

# Keep 123 & 456 adjacent so they stay paired on Flatbush Ave alongside BDFM & NQRW,
# and preserve the visual left-to-right ordering on Queens Blvd (ACE, BDFM, NQRW),
# 6th Ave (BDFM, PATH_BLU, PATH_YEL), CPW (ACE, BDFM), and Culver (BDFM, G).
TRUNK_ORDER = {
    '123': 0,
    '456': 1,
    'ACE': 2,
    'BDFM': 3,
    'PATH_BLU': 4,
    'PATH_YEL': 5,
    'PATH_RED': 6,
    'PATH_GRN': 7,
    'NQRW': 8,
    '7': 9,
    'G': 10,
    'JZ': 11,
    'L': 12,
    'S': 13,
    'SI': 14,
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

PARALLEL_DIST_M = 36.0       # True perpendicular distance for shared-corridor detection
PARALLEL_COS_MIN = 0.88      # cos(28.3 deg) — lines must be nearly parallel
ALIGN_DIST_M = 48.0          # Slightly wider window for orientation-graph edge weighting
PROBE_STEP_M = 40.0          # Uniform arc-length spacing for parallel-trunk probes
MIN_INTERIOR_RUN_M = 300.0   # Absorb short interior jogs/crossings (< 300m)
MIN_END_RUN_M = 260.0        # Absorb tiny end-of-chain flickers (< 260m)
TAPER_HALF_M = 32.0          # Half-length of each midpoint transition step (64m total)
GRID_CELL = 0.0007           # ~75m spatial hash cell
METERS_PER_DEG = 111320.0


def haversine_m(lat1, lon1, lat2, lon2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * R * math.asin(math.sqrt(min(1.0, a)))


def unit_vec(p1, p2):
    cos_lat = math.cos(math.radians((p1[1] + p2[1]) * 0.5))
    dx = (p2[0] - p1[0]) * cos_lat
    dy = p2[1] - p1[1]
    n = math.hypot(dx, dy)
    if n <= 1e-12:
        return 0.0, 0.0, 0.0
    return dx / n, dy / n, n * METERS_PER_DEG


def pt_seg_dist_m(px, py, x1, y1, x2, y2):
    cos_lat = math.cos(math.radians(py))
    dx = (x2 - x1) * cos_lat
    dy = y2 - y1
    vx = (px - x1) * cos_lat
    vy = py - y1
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 <= 1e-18 else max(0.0, min(1.0, (vx * dx + vy * dy) / l2))
    ex = vx - t * dx
    ey = vy - t * dy
    return math.hypot(ex, ey) * METERS_PER_DEG


def dedupe_pts(pts, min_m=0.4):
    if not pts:
        return []
    out = [tuple(pts[0])]
    for p in pts[1:]:
        if haversine_m(out[-1][1], out[-1][0], p[1], p[0]) >= min_m:
            out.append(tuple(p))
    if len(out) == 1 and len(pts) >= 2:
        out.append(tuple(pts[-1]))
    return out


def rdp(points, eps=0.000018):
    if len(points) < 3:
        return list(points)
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
        left = rdp(points[: idx + 1], eps)
        right = rdp(points[idx:], eps)
        return left[:-1] + right
    return [points[0], points[-1]]


def smooth_sharp_bends(pts, min_turn_deg=18.0, max_cut_m=32.0):
    """Smooth noticeably faceted corners using bounded quadratic-Bezier sub-arcs
    so tracks curve cleanly without drifting away from true street/tunnel geometry."""
    if len(pts) < 3:
        return list(pts)
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        u1x, u1y, d_prev = unit_vec((x0, y0), (x1, y1))
        u2x, u2y, d_next = unit_vec((x1, y1), (x2, y2))
        if d_prev < 2.0 or d_next < 2.0:
            out.append((x1, y1))
            continue
        dot = max(-1.0, min(1.0, u1x * u2x + u1y * u2y))
        turn = math.degrees(math.acos(dot))
        if turn < min_turn_deg or turn > 140.0:
            out.append((x1, y1))
            continue
        f1 = min(0.28, max_cut_m / d_prev)
        f2 = min(0.28, max_cut_m / d_next)
        p_in = (x1 + (x0 - x1) * f1, y1 + (y0 - y1) * f1)
        p_out = (x1 + (x2 - x1) * f2, y1 + (y2 - y1) * f2)
        out.append(p_in)
        for t in (0.33, 0.67):
            mt = 1.0 - t
            out.append((
                mt * mt * p_in[0] + 2 * mt * t * x1 + t * t * p_out[0],
                mt * mt * p_in[1] + 2 * mt * t * y1 + t * t * p_out[1],
            ))
        out.append(p_out)
    out.append(pts[-1])
    return dedupe_pts(out, min_m=0.5)


def cumulative_lengths(pts):
    cum = [0.0]
    for i in range(len(pts) - 1):
        cum.append(cum[-1] + haversine_m(pts[i][1], pts[i][0], pts[i + 1][1], pts[i + 1][0]))
    return cum


def sample_at_s(pts, cum, s):
    total = cum[-1]
    if s <= 0.0:
        ux, uy, _ = unit_vec(pts[0], pts[1])
        return pts[0][0], pts[0][1], ux, uy
    if s >= total:
        ux, uy, _ = unit_vec(pts[-2], pts[-1])
        return pts[-1][0], pts[-1][1], ux, uy
    # Binary search
    lo, hi = 0, len(cum) - 1
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if cum[mid] <= s:
            lo = mid
        else:
            hi = mid
    seg_len = cum[lo + 1] - cum[lo]
    t = 0.0 if seg_len <= 1e-9 else (s - cum[lo]) / seg_len
    x = pts[lo][0] + (pts[lo + 1][0] - pts[lo][0]) * t
    y = pts[lo][1] + (pts[lo + 1][1] - pts[lo][1]) * t
    ux, uy, _ = unit_vec(pts[lo], pts[lo + 1])
    return x, y, ux, uy


def slice_by_arc(pts, cum, s0, s1):
    """Return exact sub-polyline between arc-lengths s0 and s1, keeping all interior vertices."""
    total = cum[-1]
    s0 = max(0.0, min(total, s0))
    s1 = max(s0, min(total, s1))
    x0, y0, _, _ = sample_at_s(pts, cum, s0)
    x1, y1, _, _ = sample_at_s(pts, cum, s1)
    out = [(x0, y0)]
    for i in range(1, len(pts) - 1):
        if s0 + 0.5 < cum[i] < s1 - 0.5:
            out.append(pts[i])
    out.append((x1, y1))
    return dedupe_pts(out, min_m=0.4)


def build_segment_grid(chains):
    """Index all chain segments (subdivided to <= 70m) in a spatial hash grid."""
    grid = collections.defaultdict(list)
    for ci, (trunk, _rts, pts, _cum) in enumerate(chains):
        for k in range(len(pts) - 1):
            p1, p2 = pts[k], pts[k + 1]
            ux, uy, lm = unit_vec(p1, p2)
            if lm < 0.5:
                continue
            steps = max(1, int(math.ceil(lm / 70.0)))
            for s in range(steps):
                t0 = s / steps
                t1 = (s + 1) / steps
                ax = p1[0] + (p2[0] - p1[0]) * t0
                ay = p1[1] + (p2[1] - p1[1]) * t0
                bx = p1[0] + (p2[0] - p1[0]) * t1
                by = p1[1] + (p2[1] - p1[1]) * t1
                gx0 = int(math.floor(min(ax, bx) / GRID_CELL))
                gx1 = int(math.floor(max(ax, bx) / GRID_CELL))
                gy0 = int(math.floor(min(ay, by) / GRID_CELL))
                gy1 = int(math.floor(max(ay, by) / GRID_CELL))
                rec = (ci, trunk, ax, ay, bx, by, ux, uy)
                for gx in range(gx0, gx1 + 1):
                    for gy in range(gy0, gy1 + 1):
                        grid[(gx, gy)].append(rec)
    return grid


def canonical_seed_sign(pts):
    """Canonical initial orientation for a component root (roughly W->E / S->N)."""
    x1, y1 = pts[0]
    x2, y2 = pts[-1]
    dx = (x2 - x1) * math.cos(math.radians((y1 + y2) * 0.5))
    dy = y2 - y1
    return 1 if (dx + dy) >= 0 else -1


def orient_chains_globally(chains):
    """
    Assign a single consistent direction (+1 keep, -1 reverse) to every continuous
    chain using a maximum-weight spanning tree + greedy 1-opt over:
      - cross-trunk parallel overlaps (so parallel lines share the same left/right frame)
      - same-trunk parallel overlaps (e.g. express/local or branching junctions)
      - same-trunk endpoint continuations (so adjacent branches flow smoothly without flipping)
    """
    n = len(chains)
    if n == 0:
        return chains

    grid = build_segment_grid(chains)
    # Accumulate signed votes between unordered chain pairs (i < j): [same_weight, opp_weight]
    pair_votes = collections.defaultdict(lambda: [0.0, 0.0])

    # 1. Parallel overlap votes (both cross-trunk and same-trunk)
    for ci, (trunk, _rts, pts, cum) in enumerate(chains):
        total = cum[-1]
        if total < 10.0:
            continue
        n_probes = max(1, int(math.ceil(total / 50.0)))
        for p in range(n_probes):
            s = (p + 0.5) * (total / n_probes)
            px, py, ux, uy = sample_at_s(pts, cum, s)
            gx = int(math.floor(px / GRID_CELL))
            gy = int(math.floor(py / GRID_CELL))
            best_per_chain = {}
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for (cj, _tj, ax, ay, bx, by, oux, ouy) in grid.get((gx + dx, gy + dy), ()):
                        if cj == ci:
                            continue
                        dot = ux * oux + uy * ouy
                        if abs(dot) < 0.866:
                            continue
                        d = pt_seg_dist_m(px, py, ax, ay, bx, by)
                        if d <= ALIGN_DIST_M:
                            prev = best_per_chain.get(cj)
                            if prev is None or d < prev[0]:
                                best_per_chain[cj] = (d, dot)
            for cj, (_d, dot) in best_per_chain.items():
                key = (ci, cj) if ci < cj else (cj, ci)
                w = 2.0 if chains[cj][0] != trunk else 1.5
                if dot > 0:
                    pair_votes[key][0] += w
                else:
                    pair_votes[key][1] += w

    def endpoint_is_parallel(pt, uvec, self_trunk):
        gx = int(math.floor(pt[0] / GRID_CELL))
        gy = int(math.floor(pt[1] / GRID_CELL))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for (_cj, tj, ax, ay, bx, by, oux, ouy) in grid.get((gx + dx, gy + dy), ()):
                    if tj == self_trunk:
                        continue
                    if abs(uvec[0] * oux + uvec[1] * ouy) < 0.85:
                        continue
                    if pt_seg_dist_m(pt[0], pt[1], ax, ay, bx, by) <= ALIGN_DIST_M:
                        return True
        return False

    # 2. Same-trunk endpoint continuation votes (strong inside parallel corridors, weak on solo runs)
    for i in range(n):
        ti, _ri, pi, _ci = chains[i]
        if len(pi) < 2:
            continue
        ui_start = unit_vec(pi[0], pi[min(1, len(pi) - 1)])
        ui_end = unit_vec(pi[max(0, len(pi) - 2)], pi[-1])
        for j in range(i + 1, n):
            tj, _rj, pj, _cj = chains[j]
            if ti != tj or len(pj) < 2:
                continue
            uj_start = unit_vec(pj[0], pj[min(1, len(pj) - 1)])
            uj_end = unit_vec(pj[max(0, len(pj) - 2)], pj[-1])
            # Check all 4 endpoint meetings
            checks = [
                (pi[-1], ui_end, pj[0], uj_start, +1),   # end -> start (aligned if dot > 0)
                (pi[0], ui_start, pj[-1], uj_end, +1),   # start <- end (aligned if dot > 0)
                (pi[-1], ui_end, pj[-1], uj_end, -1),    # end <-> end (needs flip if dot < 0)
                (pi[0], ui_start, pj[0], uj_start, -1),  # start <-> start (needs flip if dot < 0)
            ]
            for pa, va, pb, vb, base_sign in checks:
                if haversine_m(pa[1], pa[0], pb[1], pb[0]) <= 8.0 and va[2] > 0.5 and vb[2] > 0.5:
                    dot = va[0] * vb[0] + va[1] * vb[1]
                    is_par = endpoint_is_parallel(pa, va, ti)
                    base_w = 250.0 if is_par else 2.0
                    if base_sign == 1 and dot > 0.45:
                        pair_votes[(i, j)][0] += base_w * dot
                    elif base_sign == -1 and dot < -0.45:
                        pair_votes[(i, j)][1] += base_w * (-dot)

    adj = collections.defaultdict(list)
    for (i, j), (same_w, opp_w) in pair_votes.items():
        net = same_w - opp_w
        if abs(net) < 0.5:
            continue
        sign = 1 if net >= 0 else -1
        weight = abs(net)
        adj[i].append((j, sign, weight))
        adj[j].append((i, sign, weight))

    # Prim's maximum-weight spanning forest
    flip = [0] * n
    order = sorted(range(n), key=lambda k: -chains[k][3][-1])
    for root in order:
        if flip[root] != 0:
            continue
        flip[root] = canonical_seed_sign(chains[root][2])
        heap = []
        for nb, sign, w in adj[root]:
            if flip[nb] == 0:
                heapq.heappush(heap, (-w, root, nb, sign))
        while heap:
            _neg_w, src, dst, sign = heapq.heappop(heap)
            if flip[dst] != 0:
                continue
            flip[dst] = flip[src] * sign
            for nb, nsign, nw in adj[dst]:
                if flip[nb] == 0:
                    heapq.heappush(heap, (-nw, dst, nb, nsign))

    # Greedy 1-opt refinement for any frustrated cycle
    for _ in range(25):
        improved = False
        for i in range(n):
            score = 0.0
            for j, sign, w in adj[i]:
                score += w if (flip[i] * flip[j] == sign) else -w
            if score < -1e-6:
                flip[i] = -flip[i]
                improved = True
        if not improved:
            break

    oriented = []
    for i, (trunk, rts, pts, cum) in enumerate(chains):
        if flip[i] < 0:
            rpts = list(reversed(pts))
            oriented.append((trunk, rts, rpts, cumulative_lengths(rpts)))
        else:
            oriented.append((trunk, rts, pts, cum))
    return oriented


def stitch_features_to_chains(features):
    """Reconstruct continuous (trunk, routes, pts) chains from split GeoJSON features."""
    by_group = collections.defaultdict(list)
    for ft in features:
        p = ft['properties']
        trunk = p['trunk']
        rts = tuple(p.get('routes') or [p['routeId']])
        pts = dedupe_pts([(c[0], c[1]) for c in ft['geometry']['coordinates']], min_m=0.4)
        if len(pts) >= 2:
            by_group[(trunk, rts)].append(pts)

    trunk_chains = collections.defaultdict(list)
    for (trunk, rts), segs in by_group.items():
        m = len(segs)
        # Cluster endpoints within 2.5m to find degree-2 seams
        def key_of(pt):
            return (round(pt[0], 5), round(pt[1], 5))

        ep_map = collections.defaultdict(list)  # key -> list of (seg_idx, end_flag: 0=start, 1=end)
        for idx, pts in enumerate(segs):
            ep_map[key_of(pts[0])].append((idx, 0))
            ep_map[key_of(pts[-1])].append((idx, 1))

        # Merge endpoint keys that are within 2.5m of each other
        keys = list(ep_map.keys())
        parent = {k: k for k in keys}

        def find(k):
            while parent[k] != k:
                parent[k] = parent[parent[k]]
                k = parent[k]
            return k

        for a in range(len(keys)):
            ka = keys[a]
            for b in range(a + 1, len(keys)):
                kb = keys[b]
                if abs(ka[0] - kb[0]) <= 0.00004 and abs(ka[1] - kb[1]) <= 0.00004:
                    if haversine_m(ka[1], ka[0], kb[1], kb[0]) <= 2.5:
                        ra, rb = find(ka), find(kb)
                        if ra != rb:
                            parent[rb] = ra

        node_inc = collections.defaultdict(list)
        seg_nodes = []
        for idx, pts in enumerate(segs):
            n0 = find(key_of(pts[0]))
            n1 = find(key_of(pts[-1]))
            seg_nodes.append((n0, n1))
            node_inc[n0].append((idx, 0))
            node_inc[n1].append((idx, 1))

        used = [False] * m

        def walk_from(start_idx, start_dir):
            # start_dir = +1 means traverse seg[0 -> -1], -1 means [-1 -> 0]
            used[start_idx] = True
            pts = list(segs[start_idx]) if start_dir == 1 else list(reversed(segs[start_idx]))
            cur_node = seg_nodes[start_idx][1] if start_dir == 1 else seg_nodes[start_idx][0]
            while True:
                inc = node_inc[cur_node]
                if len(inc) != 2:
                    break
                nxt = None
                for s_idx, end_flag in inc:
                    if not used[s_idx]:
                        nxt = (s_idx, end_flag)
                        break
                if nxt is None:
                    break
                s_idx, end_flag = nxt
                nxt_pts = list(segs[s_idx]) if end_flag == 0 else list(reversed(segs[s_idx]))
                # Verify we don't fold back 180 deg onto ourselves
                u1 = unit_vec(pts[-2], pts[-1])
                u2 = unit_vec(nxt_pts[0], nxt_pts[1])
                if u1[2] > 0.5 and u2[2] > 0.5 and (u1[0] * u2[0] + u1[1] * u2[1]) < -0.5:
                    break
                used[s_idx] = True
                pts.extend(nxt_pts[1:])
                cur_node = seg_nodes[s_idx][1] if end_flag == 0 else seg_nodes[s_idx][0]
            return dedupe_pts(pts, min_m=0.4)

        # Start from non-degree-2 nodes first, then any remaining closed loops
        for idx in range(m):
            if used[idx]:
                continue
            n0, n1 = seg_nodes[idx]
            if len(node_inc[n0]) != 2:
                trunk_chains[trunk].append((walk_from(idx, 1), list(rts)))
            elif len(node_inc[n1]) != 2:
                trunk_chains[trunk].append((walk_from(idx, -1), list(rts)))
        for idx in range(m):
            if not used[idx]:
                trunk_chains[trunk].append((walk_from(idx, 1), list(rts)))

    return trunk_chains


def build_offset_features(trunk_chains, smooth_bends=True):
    """
    Given trunk_chains: {trunk: [(pts, routes_list), ...]},
    returns (features, parallel_run_count, stats).
    """
    raw_chains = []
    for trunk in sorted(trunk_chains.keys(), key=lambda t: TRUNK_ORDER.get(t, 99)):
        for pts, rts in trunk_chains[trunk]:
            clean = dedupe_pts(pts, min_m=0.4)
            if len(clean) < 2:
                continue
            if smooth_bends:
                clean = smooth_sharp_bends(clean, min_turn_deg=18.0, max_cut_m=32.0)
            cum = cumulative_lengths(clean)
            if cum[-1] < 1.0:
                continue
            raw_chains.append((trunk, rts, clean, cum))

    # Globally align chain orientations so parallel trunks share one left/right frame
    chains = orient_chains_globally(raw_chains)
    grid = build_segment_grid(chains)

    def query_parallel(px, py, ux, uy, self_trunk):
        gx = int(math.floor(px / GRID_CELL))
        gy = int(math.floor(py / GRID_CELL))
        found = {self_trunk}
        # Also record best (dist, dot) per other trunk for anchor-sign verification
        best_dot = {}
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for (_cj, tj, ax, ay, bx, by, oux, ouy) in grid.get((gx + dx, gy + dy), ()):
                    if tj == self_trunk:
                        continue
                    dot = ux * oux + uy * ouy
                    if abs(dot) < PARALLEL_COS_MIN:
                        continue
                    d = pt_seg_dist_m(px, py, ax, ay, bx, by)
                    if d <= PARALLEL_DIST_M:
                        found.add(tj)
                        prev = best_dot.get(tj)
                        if prev is None or d < prev[0]:
                            best_dot[tj] = (d, dot)
        return tuple(sorted(found, key=lambda t: TRUNK_ORDER.get(t, 99))), best_dot

    features = []
    parallel_run_count = 0
    frustrated_flips = 0

    for trunk, rts, pts, cum in chains:
        total = cum[-1]
        color = TRUNK_COLOR[trunk]
        n_probes = max(1, int(math.ceil(total / PROBE_STEP_M)))
        step = total / n_probes

        probe_sets = []
        probe_dots = []
        for p in range(n_probes):
            s = (p + 0.5) * step
            px, py, ux, uy = sample_at_s(pts, cum, s)
            pset, bdot = query_parallel(px, py, ux, uy, trunk)
            probe_sets.append(pset)
            probe_dots.append(bdot)

        # Build arc-length runs [p_start, p_end, active_trunks]
        runs = []
        ps = 0
        for p in range(1, n_probes):
            if probe_sets[p] != probe_sets[ps]:
                runs.append([ps, p, probe_sets[ps]])
                ps = p
        runs.append([ps, n_probes, probe_sets[ps]])

        # Absorb short micro-runs (measured in real meters) to eliminate jogs at crossings
        changed = True
        while changed and len(runs) > 1:
            changed = False
            for i in range(len(runs)):
                run_m = (runs[i][1] - runs[i][0]) * step
                is_end = i == 0 or i == len(runs) - 1
                thresh = MIN_END_RUN_M if is_end else MIN_INTERIOR_RUN_M
                if run_m < thresh:
                    left_m = (runs[i - 1][1] - runs[i - 1][0]) * step if i > 0 else -1.0
                    right_m = (runs[i + 1][1] - runs[i + 1][0]) * step if i < len(runs) - 1 else -1.0
                    if 0 < i < len(runs) - 1 and runs[i - 1][2] == runs[i + 1][2]:
                        runs[i - 1][1] = runs[i + 1][1]
                        del runs[i : i + 2]
                        changed = True
                        break
                    cur_set = set(runs[i][2])
                    left_score = (len(cur_set & set(runs[i - 1][2])), left_m) if i > 0 else (-1, -1.0)
                    right_score = (
                        (len(cur_set & set(runs[i + 1][2])), right_m)
                        if i < len(runs) - 1
                        else (-1, -1.0)
                    )
                    if left_score >= right_score and i > 0:
                        runs[i - 1][1] = runs[i][1]
                        del runs[i]
                        changed = True
                        break
                    elif i < len(runs) - 1:
                        runs[i + 1][0] = runs[i][0]
                        del runs[i]
                        changed = True
                        break

        # Compute signed offsetSlot for each run in THIS chain's continuous orientation
        slot_runs = []  # [s0, s1, slot]
        for p0, p1, active_trunks in runs:
            k = len(active_trunks)
            rank = active_trunks.index(trunk)
            slot = round(rank - (k - 1) / 2.0, 2)
            if k > 1 and slot != 0.0:
                anchor = active_trunks[0]
                if anchor != trunk:
                    dot_sum = 0.0
                    for p in range(p0, p1):
                        rec = probe_dots[p].get(anchor)
                        if rec is not None:
                            dot_sum += rec[1]
                    if dot_sum < 0.0:
                        # Frustrated cycle fallback: invert slot instead of flipping coordinates
                        slot = -slot
                        frustrated_flips += 1
            s0 = p0 * step
            s1 = total if p1 == n_probes else p1 * step
            if slot_runs and slot_runs[-1][2] == slot:
                slot_runs[-1][1] = s1
            else:
                slot_runs.append([s0, s1, slot])

        # Insert smooth arc-length midpoint tapers (never creating tiny <30m stubs)
        final_runs = []
        for idx, (s0, s1, slot) in enumerate(slot_runs):
            if idx == 0:
                final_runs.append([s0, s1, slot])
                continue
            prev = final_runs[-1]
            prev_slot = prev[2]
            diff = abs(slot - prev_slot)
            prev_len = prev[1] - prev[0]
            cur_len = s1 - s0
            if diff >= 0.9 and prev_len >= 180.0 and cur_len >= 180.0:
                # Two gentle 50m intermediate steps for a >= 1.0-slot transition
                mid = s0
                prev[1] = mid - 50.0
                t1 = round(prev_slot + (slot - prev_slot) / 3.0, 2)
                t2 = round(prev_slot + 2.0 * (slot - prev_slot) / 3.0, 2)
                final_runs.append([mid - 50.0, mid, t1])
                final_runs.append([mid, mid + 50.0, t2])
                final_runs.append([mid + 50.0, s1, slot])
            elif diff >= 0.4 and prev_len >= 120.0 and cur_len >= 120.0:
                mid = s0
                prev[1] = mid - TAPER_HALF_M
                mid_slot = round((prev_slot + slot) * 0.5, 2)
                final_runs.append([mid - TAPER_HALF_M, mid + TAPER_HALF_M, mid_slot])
                final_runs.append([mid + TAPER_HALF_M, s1, slot])
            else:
                final_runs.append([s0, s1, slot])

        for s0, s1, slot in final_runs:
            if s1 - s0 < 1.0:
                continue
            run_pts = slice_by_arc(pts, cum, s0, s1)
            if len(run_pts) < 2:
                continue
            simp_run = rdp(run_pts, eps=0.000018)
            if len(simp_run) < 2:
                continue
            if slot != 0.0:
                parallel_run_count += 1
            features.append({
                'type': 'Feature',
                'properties': {
                    'trunk': trunk,
                    'system': 'PATH' if trunk.startswith('PATH') else 'MTA',
                    'routes': rts,
                    'routeId': rts[0],
                    'color': color,
                    'offsetSlot': slot,
                },
                'geometry': {
                    'type': 'LineString',
                    'coordinates': [[round(x, 5), round(y, 5)] for x, y in simp_run],
                },
            })

    stats = {
        'chains': len(chains),
        'features': len(features),
        'parallel_runs': parallel_run_count,
        'frustrated_flips': frustrated_flips,
    }
    return features, parallel_run_count, stats


def main():
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    json_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(repo_root, 'public', 'subway-static.json')
    with open(json_path) as f:
        data = json.load(f)

    old_count = len(data['lines']['features'])
    trunk_chains = stitch_features_to_chains(data['lines']['features'])
    features, _par, stats = build_offset_features(trunk_chains, smooth_bends=True)
    data['lines']['features'] = features

    with open(json_path, 'w') as f:
        json.dump(data, f, separators=(',', ':'))

    size_kb = os.path.getsize(json_path) / 1024.0
    print(
        f"Re-offset {json_path}: {old_count} -> {stats['features']} features "
        f"from {stats['chains']} continuous chains "
        f"(parallel runs: {stats['parallel_runs']}, frustrated flips: {stats['frustrated_flips']}, "
        f"size: {size_kb:.1f} KB)"
    )


if __name__ == '__main__':
    main()
