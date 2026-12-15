import type { LiveTrain, RouteMeta, StaticSubwayData, TripTiming } from '../types';

export const ROUTE_COLORS: Record<string, { bg: string; fg: string; label: string }> = {
  '1': { bg: '#D82233', fg: '#FFFFFF', label: '1' },
  '2': { bg: '#D82233', fg: '#FFFFFF', label: '2' },
  '3': { bg: '#D82233', fg: '#FFFFFF', label: '3' },
  '4': { bg: '#009952', fg: '#FFFFFF', label: '4' },
  '5': { bg: '#009952', fg: '#FFFFFF', label: '5' },
  '6': { bg: '#009952', fg: '#FFFFFF', label: '6' },
  '6X': { bg: '#009952', fg: '#FFFFFF', label: '6' },
  '7': { bg: '#9A38A1', fg: '#FFFFFF', label: '7' },
  '7X': { bg: '#9A38A1', fg: '#FFFFFF', label: '7' },
  A: { bg: '#0062CF', fg: '#FFFFFF', label: 'A' },
  C: { bg: '#0062CF', fg: '#FFFFFF', label: 'C' },
  E: { bg: '#0062CF', fg: '#FFFFFF', label: 'E' },
  B: { bg: '#EB6800', fg: '#FFFFFF', label: 'B' },
  D: { bg: '#EB6800', fg: '#FFFFFF', label: 'D' },
  F: { bg: '#EB6800', fg: '#FFFFFF', label: 'F' },
  FX: { bg: '#EB6800', fg: '#FFFFFF', label: 'F' },
  M: { bg: '#EB6800', fg: '#FFFFFF', label: 'M' },
  G: { bg: '#799534', fg: '#FFFFFF', label: 'G' },
  J: { bg: '#8E5C33', fg: '#FFFFFF', label: 'J' },
  Z: { bg: '#8E5C33', fg: '#FFFFFF', label: 'Z' },
  L: { bg: '#7C858C', fg: '#FFFFFF', label: 'L' },
  N: { bg: '#F6BC26', fg: '#111318', label: 'N' },
  Q: { bg: '#F6BC26', fg: '#111318', label: 'Q' },
  R: { bg: '#F6BC26', fg: '#111318', label: 'R' },
  W: { bg: '#F6BC26', fg: '#111318', label: 'W' },
  S: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  GS: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  FS: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  H: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  SI: { bg: '#08179C', fg: '#FFFFFF', label: 'SIR' },
  SIR: { bg: '#08179C', fg: '#FFFFFF', label: 'SIR' },
  PATH: { bg: '#0077C8', fg: '#FFFFFF', label: 'PATH' },
  PATH_RED: { bg: '#D93A30', fg: '#FFFFFF', label: 'PATH' },
  PATH_GRN: { bg: '#65C100', fg: '#FFFFFF', label: 'PATH' },
  PATH_BLU: { bg: '#4D92FB', fg: '#FFFFFF', label: 'PATH' },
  PATH_YEL: { bg: '#FF9900', fg: '#111318', label: 'PATH' },
  PATH_BLU_YEL: { bg: '#4D92FB', fg: '#FFFFFF', label: 'PATH' },
};

export const FILTER_ROUTES = [
  '1', '2', '3', '4', '5', '6', '7',
  'A', 'C', 'E', 'B', 'D', 'F', 'M',
  'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W',
  'GS', 'SI', 'PATH',
];

export function getRouteStyle(routeId: string, routesMap?: Record<string, RouteMeta>) {
  const key = routeId.toUpperCase();
  if (ROUTE_COLORS[key]) return ROUTE_COLORS[key];
  const meta = routesMap?.[routeId];
  if (meta) {
    return { bg: meta.color, fg: meta.textColor, label: meta.shortName || routeId };
  }
  return { bg: '#7C858C', fg: '#FFFFFF', label: routeId.slice(0, 2) };
}

export function isExpressRoute(routeId: string): boolean {
  return routeId.endsWith('X') && routeId.length === 2;
}

function routeMatchesSingleFilter(routeId: string, filter: string): boolean {
  if (routeId === filter) return true;
  if (filter === '6' && routeId === '6X') return true;
  if (filter === '7' && routeId === '7X') return true;
  if (filter === 'F' && routeId === 'FX') return true;
  if (filter === 'GS' && (routeId === 'GS' || routeId === 'FS' || routeId === 'H' || routeId === 'S')) {
    return true;
  }
  if (filter === 'PATH' && routeId.startsWith('PATH')) {
    return true;
  }
  return false;
}

export function routeMatchesFilter(
  routeId: string,
  activeFilter: string | readonly string[] | null
): boolean {
  if (!activeFilter) return true;
  if (Array.isArray(activeFilter)) {
    if (activeFilter.length === 0) return true;
    return activeFilter.some((f) => routeMatchesSingleFilter(routeId, f));
  }
  return routeMatchesSingleFilter(routeId, activeFilter as string);
}

export function formatMinutesAway(
  arrivalEpochSec: number,
  nowMs: number,
  timing?: TripTiming
): {
  text: string;
  imminent: boolean;
  mins: number;
} {
  const diffSec = arrivalEpochSec - Math.floor(nowMs / 1000);
  const isScheduled = timing === 'scheduled' || timing === 'estimated';
  if (diffSec <= 40) {
    return {
      text: isScheduled ? 'sch. due' : 'Due',
      imminent: !isScheduled,
      mins: 0,
    };
  }
  const mins = Math.max(1, Math.round(diffSec / 60));
  if (isScheduled) {
    return { text: `sch. ${mins} min`, imminent: false, mins };
  }
  return { text: `in ${mins} min`, imminent: mins <= 2, mins };
}

const nycTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatClockTime(arrivalEpochSec: number): string {
  return nycTimeFormatter.format(new Date(arrivalEpochSec * 1000));
}

export function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.7613;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatDistance(miles: number, walkSec?: number): string {
  const walkMin =
    walkSec !== undefined
      ? Math.max(1, Math.round(walkSec / 60))
      : Math.max(1, Math.round(miles * 25)); // ~1.25x street-grid fallback
  if (miles < 0.12) {
    const ft = Math.round(miles * 5280);
    return `${ft} ft · ${walkMin}m walk`;
  }
  if (miles < 10) {
    return `${miles.toFixed(2)} mi · ${walkMin}m walk`;
  }
  return `${miles.toFixed(1)} mi`;
}

export function isWithinNycMetro(lat: number, lon: number): boolean {
  return lat >= 40.45 && lat <= 40.98 && lon >= -74.3 && lon <= -73.65;
}

export function computeGeoBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (Math.abs(lat1 - lat2) < 1e-6 && Math.abs(lon1 - lon2) < 1e-6) return 0;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Walks along a curved polyline by arc-length fraction t in [0, 1] and returns
 * exact [lon, lat] position + local tangent compass bearing so trains follow curves.
 */
export function sampleAlongPolyline(
  pts: [number, number][],
  t: number,
  reverse = false
): { coords: [number, number]; bearing: number } {
  const n = pts.length;
  if (n < 2) {
    return { coords: pts[0] ?? [0, 0], bearing: 0 };
  }

  const getPt = (idx: number): [number, number] => (reverse ? pts[n - 1 - idx] : pts[idx]);
  const cosLat = Math.cos(((getPt(0)[1] + getPt(n - 1)[1]) * 0.5 * Math.PI) / 180);

  let totalLen = 0;
  const segLens: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const a = getPt(i);
    const b = getPt(i + 1);
    const dx = (b[0] - a[0]) * cosLat;
    const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    segLens[i] = d;
    totalLen += d;
  }

  if (totalLen <= 1e-12) {
    return { coords: getPt(0), bearing: 0 };
  }

  const target = Math.max(0, Math.min(1, t)) * totalLen;
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    const segLen = segLens[i];
    if (acc + segLen >= target || i === n - 2) {
      const a = getPt(i);
      const b = getPt(i + 1);
      const localT = segLen > 1e-12 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0;
      const lon = a[0] + (b[0] - a[0]) * localT;
      const lat = a[1] + (b[1] - a[1]) * localT;
      const bearing = computeGeoBearing(a[1], a[0], b[1], b[0]);
      return { coords: [lon, lat], bearing: Math.round(bearing) };
    }
    acc += segLen;
  }

  const lastA = getPt(n - 2);
  const lastB = getPt(n - 1);
  return {
    coords: lastB,
    bearing: Math.round(computeGeoBearing(lastA[1], lastA[0], lastB[1], lastB[0])),
  };
}

interface TrackEdge {
  to: number;
  distM: number;
  routes: Set<string>;
}

interface TrackSeg {
  system: 'MTA' | 'PATH';
  u: number;
  v: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  lenM: number;
  routes: Set<string>;
}

interface TrackGraph {
  nodes: [number, number][];
  adj: TrackEdge[][];
  segs: TrackSeg[];
  stationStopIds: Map<string, string[]>;
  cache: Map<string, { pts: [number, number][]; reverse: boolean } | null>;
}

const trackGraphCache = new WeakMap<StaticSubwayData, TrackGraph>();

function approxMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180);
  return Math.hypot((lon2 - lon1) * cosLat, lat2 - lat1) * 111320;
}

function baseRouteId(routeId?: string): string | null {
  if (!routeId) return null;
  if (routeId === '6X') return '6';
  if (routeId === '7X') return '7';
  if (routeId === 'FX') return 'F';
  return routeId;
}

function getTrackGraph(staticData: StaticSubwayData): TrackGraph {
  const existing = trackGraphCache.get(staticData);
  if (existing) return existing;

  const nodes: [number, number][] = [];
  const adj: TrackEdge[][] = [];
  const segs: TrackSeg[] = [];
  const nodeByKey = new Map<string, number>();
  const endpointsBySystem: Record<'MTA' | 'PATH', number[]> = { MTA: [], PATH: [] };
  const endpointSet = new Set<number>();

  const getNode = (system: 'MTA' | 'PATH', lon: number, lat: number): number => {
    const key = `${system}:${lon.toFixed(5)},${lat.toFixed(5)}`;
    const found = nodeByKey.get(key);
    if (found !== undefined) return found;
    const idx = nodes.length;
    nodes.push([lon, lat]);
    adj.push([]);
    nodeByKey.set(key, idx);
    return idx;
  };

  for (const ft of staticData.lines.features) {
    const system: 'MTA' | 'PATH' = ft.properties.system === 'PATH' ? 'PATH' : 'MTA';
    const routes = new Set<string>(ft.properties.routes ?? [ft.properties.routeId]);
    const cs = ft.geometry.coordinates;
    if (cs.length < 2) continue;

    for (let i = 0; i < cs.length - 1; i++) {
      const [ax, ay] = cs[i];
      const [bx, by] = cs[i + 1];
      const lenM = approxMeters(ax, ay, bx, by);
      if (lenM < 0.2) continue;
      const u = getNode(system, ax, ay);
      const v = getNode(system, bx, by);
      if (u === v) continue;
      adj[u].push({ to: v, distM: lenM, routes });
      adj[v].push({ to: u, distM: lenM, routes });
      segs.push({ system, u, v, ax, ay, bx, by, lenM, routes });
    }

    const first = getNode(system, cs[0][0], cs[0][1]);
    const last = getNode(system, cs[cs.length - 1][0], cs[cs.length - 1][1]);
    for (const ep of [first, last]) {
      if (!endpointSet.has(ep)) {
        endpointSet.add(ep);
        endpointsBySystem[system].push(ep);
      }
    }
  }

  // Bridge tiny rounding gaps (<= 8m) between feature endpoints of the same system
  const emptyRoutes = new Set<string>();
  for (const system of ['MTA', 'PATH'] as const) {
    const eps = endpointsBySystem[system];
    for (let i = 0; i < eps.length; i++) {
      const a = eps[i];
      const [ax, ay] = nodes[a];
      for (let j = i + 1; j < eps.length; j++) {
        const b = eps[j];
        const [bx, by] = nodes[b];
        if (Math.abs(ax - bx) > 0.00015 || Math.abs(ay - by) > 0.00015) continue;
        const d = approxMeters(ax, ay, bx, by);
        if (d <= 8) {
          adj[a].push({ to: b, distM: d, routes: emptyRoutes });
          adj[b].push({ to: a, distM: d, routes: emptyRoutes });
        }
      }
    }
  }

  const stationStopIds = new Map<string, string[]>();
  for (const st of staticData.stations) {
    stationStopIds.set(st.id, st.stopIds);
  }

  const graph: TrackGraph = { nodes, adj, segs, stationStopIds, cache: new Map() };
  trackGraphCache.set(staticData, graph);
  return graph;
}

interface SegProjection {
  segIdx: number;
  seg: TrackSeg;
  t: number;
  distM: number;
  pt: [number, number];
}

function projectOntoTracks(
  graph: TrackGraph,
  system: 'MTA' | 'PATH',
  lon: number,
  lat: number,
  maxDistM = 140
): SegProjection[] {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const hits: SegProjection[] = [];
  for (let i = 0; i < graph.segs.length; i++) {
    const s = graph.segs[i];
    if (s.system !== system) continue;
    const dx = (s.bx - s.ax) * cosLat;
    const dy = s.by - s.ay;
    const vx = (lon - s.ax) * cosLat;
    const vy = lat - s.ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 <= 1e-18 ? 0 : Math.max(0, Math.min(1, (vx * dx + vy * dy) / l2));
    const ex = vx - t * dx;
    const ey = vy - t * dy;
    const distM = Math.hypot(ex, ey) * 111320;
    if (distM <= maxDistM) {
      hits.push({
        segIdx: i,
        seg: s,
        t,
        distM,
        pt: [s.ax + (s.bx - s.ax) * t, s.ay + (s.by - s.ay) * t],
      });
    }
  }
  hits.sort((a, b) => a.distM - b.distM);
  return hits.slice(0, 8);
}

function findPolylineOnTrackGraph(
  graph: TrackGraph,
  system: 'MTA' | 'PATH',
  routeId: string | undefined,
  prevLon: number,
  prevLat: number,
  nextLon: number,
  nextLat: number
): [number, number][] | null {
  const straightM = approxMeters(prevLon, prevLat, nextLon, nextLat);
  if (straightM < 30) return null;

  const starts = projectOntoTracks(graph, system, prevLon, prevLat);
  const ends = projectOntoTracks(graph, system, nextLon, nextLat);
  if (starts.length === 0 || ends.length === 0) return null;

  // Fast path: both stops lie on the exact same straight segment
  if (starts[0].segIdx === ends[0].segIdx && starts[0].distM <= 25 && ends[0].distM <= 25) {
    return [starts[0].pt, ends[0].pt];
  }

  const baseRt = baseRouteId(routeId);
  const edgeMult = (routes: Set<string>) =>
    (routeId && routes.has(routeId)) || (baseRt && routes.has(baseRt)) ? 1.0 : 1.08;

  // Check if any start/end pair shares the same segment directly
  let bestSameSegCost = Number.POSITIVE_INFINITY;
  let bestSameSeg: [number, number][] | null = null;
  for (const sp of starts) {
    for (const ep of ends) {
      if (sp.segIdx === ep.segIdx) {
        const c = sp.distM + ep.distM + Math.abs(ep.t - sp.t) * sp.seg.lenM * edgeMult(sp.seg.routes);
        if (c < bestSameSegCost) {
          bestSameSegCost = c;
          bestSameSeg = [sp.pt, ep.pt];
        }
      }
    }
  }

  const n = graph.nodes.length;
  const dist = new Float64Array(n);
  dist.fill(Number.POSITIVE_INFINITY);
  const parent = new Int32Array(n);
  parent.fill(-1);
  const startOf = new Int32Array(n);
  startOf.fill(-1);

  // Map node -> cheapest (cost, endProjIdx) to reach destination
  const endEdges = new Map<number, { cost: number; endIdx: number }>();
  for (let ei = 0; ei < ends.length; ei++) {
    const ep = ends[ei];
    const m = edgeMult(ep.seg.routes);
    const cu = ep.distM + ep.t * ep.seg.lenM * m;
    const cv = ep.distM + (1 - ep.t) * ep.seg.lenM * m;
    const pu = endEdges.get(ep.seg.u);
    if (!pu || cu < pu.cost) endEdges.set(ep.seg.u, { cost: cu, endIdx: ei });
    const pv = endEdges.get(ep.seg.v);
    if (!pv || cv < pv.cost) endEdges.set(ep.seg.v, { cost: cv, endIdx: ei });
  }

  // Tiny binary min-heap of [cost, node]
  const heapCost: number[] = [];
  const heapNode: number[] = [];
  const push = (c: number, u: number) => {
    let i = heapCost.length;
    heapCost.push(c);
    heapNode.push(u);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapCost[p] <= heapCost[i]) break;
      [heapCost[p], heapCost[i]] = [heapCost[i], heapCost[p]];
      [heapNode[p], heapNode[i]] = [heapNode[i], heapNode[p]];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const c = heapCost[0];
    const u = heapNode[0];
    const lc = heapCost.pop()!;
    const lu = heapNode.pop()!;
    if (heapCost.length > 0) {
      heapCost[0] = lc;
      heapNode[0] = lu;
      let i = 0;
      const len = heapCost.length;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let sm = i;
        if (l < len && heapCost[l] < heapCost[sm]) sm = l;
        if (r < len && heapCost[r] < heapCost[sm]) sm = r;
        if (sm === i) break;
        [heapCost[i], heapCost[sm]] = [heapCost[sm], heapCost[i]];
        [heapNode[i], heapNode[sm]] = [heapNode[sm], heapNode[i]];
        i = sm;
      }
    }
    return [c, u];
  };

  for (let si = 0; si < starts.length; si++) {
    const sp = starts[si];
    const m = edgeMult(sp.seg.routes);
    const cu = sp.distM + sp.t * sp.seg.lenM * m;
    const cv = sp.distM + (1 - sp.t) * sp.seg.lenM * m;
    if (cu < dist[sp.seg.u]) {
      dist[sp.seg.u] = cu;
      parent[sp.seg.u] = -1;
      startOf[sp.seg.u] = si;
      push(cu, sp.seg.u);
    }
    if (cv < dist[sp.seg.v]) {
      dist[sp.seg.v] = cv;
      parent[sp.seg.v] = -1;
      startOf[sp.seg.v] = si;
      push(cv, sp.seg.v);
    }
  }

  const maxCost = Math.max(straightM * 2.6, straightM + 900);
  let bestTotal = bestSameSegCost;
  let bestEndNode = -1;
  let bestEndIdx = -1;

  while (heapCost.length > 0) {
    const [d, u] = pop();
    if (d !== dist[u]) continue;
    if (d >= bestTotal || d > maxCost) break;

    const ee = endEdges.get(u);
    if (ee && d + ee.cost < bestTotal) {
      bestTotal = d + ee.cost;
      bestEndNode = u;
      bestEndIdx = ee.endIdx;
    }

    for (const edge of graph.adj[u]) {
      const nd = d + edge.distM * edgeMult(edge.routes);
      if (nd < dist[edge.to] && nd < bestTotal && nd <= maxCost) {
        dist[edge.to] = nd;
        parent[edge.to] = u;
        startOf[edge.to] = startOf[u];
        push(nd, edge.to);
      }
    }
  }

  if (bestEndNode === -1) return bestSameSeg;

  const chain: number[] = [];
  let cur = bestEndNode;
  while (cur !== -1) {
    chain.push(cur);
    cur = parent[cur];
  }
  chain.reverse();

  const raw: [number, number][] = [starts[startOf[bestEndNode]].pt];
  for (const nid of chain) raw.push(graph.nodes[nid]);
  raw.push(ends[bestEndIdx].pt);

  const out: [number, number][] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    if (approxMeters(prev[0], prev[1], raw[i][0], raw[i][1]) >= 0.5) {
      out.push(raw[i]);
    }
  }
  return out.length >= 2 ? out : null;
}

/**
 * Resolves the track polyline between two parent stops:
 *  1. Direct precomputed GTFS segment lookup (O(1))
 *  2. Same-station-complex segment lookup (handles cross-level reroutes like E on A32 -> D21)
 *  3. Cached shortest path along rendered track lines (handles skipped stops like 219 -> 221)
 */
export function resolveTrackPolyline(
  prevParentId: string,
  nextParentId: string,
  prevLon: number,
  prevLat: number,
  nextLon: number,
  nextLat: number,
  staticData?: StaticSubwayData | null,
  routeId?: string
): { pts: [number, number][]; reverse: boolean } | null {
  if (!staticData || !prevParentId || !nextParentId) return null;
  const { segments, stops } = staticData;

  const fKey = `${prevParentId}|${nextParentId}`;
  if (segments[fKey]) return { pts: segments[fKey], reverse: false };
  const rKey = `${nextParentId}|${prevParentId}`;
  if (segments[rKey]) return { pts: segments[rKey], reverse: true };

  const graph = getTrackGraph(staticData);
  const cacheKey = `${fKey}|${routeId ?? ''}`;
  if (graph.cache.has(cacheKey)) {
    return graph.cache.get(cacheKey) ?? null;
  }

  // Try sibling stopIds within the same merged station complexes (e.g. A32 <-> D20 at W 4 St)
  const prevStationId = stops[prevParentId]?.stationId;
  const nextStationId = stops[nextParentId]?.stationId;
  if (prevStationId && nextStationId && prevStationId !== nextStationId) {
    const prevSibs = graph.stationStopIds.get(prevStationId) ?? [prevParentId];
    const nextSibs = graph.stationStopIds.get(nextStationId) ?? [nextParentId];
    for (const p1 of prevSibs) {
      for (const p2 of nextSibs) {
        const fk = `${p1}|${p2}`;
        if (segments[fk]) {
          const hit = { pts: segments[fk], reverse: false };
          graph.cache.set(cacheKey, hit);
          return hit;
        }
        const rk = `${p2}|${p1}`;
        if (segments[rk]) {
          const hit = { pts: segments[rk], reverse: true };
          graph.cache.set(cacheKey, hit);
          return hit;
        }
      }
    }
  }

  const system: 'MTA' | 'PATH' =
    routeId?.startsWith('PATH') || prevParentId.startsWith('PATH_') ? 'PATH' : 'MTA';
  const poly = findPolylineOnTrackGraph(graph, system, routeId, prevLon, prevLat, nextLon, nextLat);
  const result = poly ? { pts: poly, reverse: false } : null;
  graph.cache.set(cacheKey, result);
  return result;
}

export function sampleTrackBetweenStops(
  prevParentId: string,
  nextParentId: string,
  prevLon: number,
  prevLat: number,
  nextLon: number,
  nextLat: number,
  t: number,
  staticData?: StaticSubwayData | null,
  routeId?: string
): { coords: [number, number]; bearing: number } {
  const resolved = resolveTrackPolyline(
    prevParentId,
    nextParentId,
    prevLon,
    prevLat,
    nextLon,
    nextLat,
    staticData,
    routeId
  );
  if (resolved) {
    return sampleAlongPolyline(resolved.pts, t, resolved.reverse);
  }
  const lat = prevLat + (nextLat - prevLat) * t;
  const lon = prevLon + (nextLon - prevLon) * t;
  return {
    coords: [lon, lat],
    bearing: Math.round(computeGeoBearing(prevLat, prevLon, nextLat, nextLon)),
  };
}

export function interpolateTrainPose(
  train: LiveTrain,
  nowSec: number,
  staticData?: StaticSubwayData | null
): { coords: [number, number]; bearing: number } {
  if (
    train.status === 'STOPPED_AT' ||
    train.prevParentId === train.nextParentId ||
    (train.prevLat === train.nextLat && train.prevLon === train.nextLon)
  ) {
    return { coords: [train.lon, train.lat], bearing: train.bearing };
  }

  const span = Math.max(train.arrTime - train.depTime, 20);
  const raw = (nowSec - train.depTime) / span;
  let t = Math.max(0.05, Math.min(0.96, raw));
  if (train.status === 'INCOMING_AT') {
    t = Math.max(t, 0.86);
  }

  return sampleTrackBetweenStops(
    train.prevParentId,
    train.nextParentId,
    train.prevLon,
    train.prevLat,
    train.nextLon,
    train.nextLat,
    t,
    staticData,
    train.routeId
  );
}

/**
 * Generates crisp high-DPI canvas image data for a circular MTA route bullet
 * to use as WebGL symbol sprites on MapLibre GL.
 */
export function createTrainSprite(routeId: string): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const style = getRouteStyle(routeId);

  const cx = size / 2;
  const cy = size / 2;
  const r = 22;

  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.34)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;

  ctx.beginPath();
  ctx.arc(cx, cy, r + 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Official colored fill (supports dual-color split for PATH via Hoboken)
  if (routeId === 'PATH_BLU_YEL') {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#4D92FB';
    ctx.fillRect(0, 0, size, size);
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(size, size);
    ctx.lineTo(0, size);
    ctx.closePath();
    ctx.fillStyle = '#FF9900';
    ctx.fill();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = style.bg;
    ctx.fill();
  }

  ctx.fillStyle = routeId === 'PATH_BLU_YEL' ? '#FFFFFF' : style.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fontSize = style.label.length >= 4 ? 12 : style.label.length > 2 ? 15 : 25;
  ctx.font = `800 ${fontSize}px "Helvetica Neue", "Plus Jakarta Sans", Arial, sans-serif`;
  ctx.fillText(style.label, cx, cy + 0.5);

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a small crisp directional heading pointer sprite rotated by train bearing.
 */
export function createHeadingArrowSprite(): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  ctx.beginPath();
  ctx.moveTo(cx, 1);
  ctx.lineTo(cx + 8, 12);
  ctx.lineTo(cx - 8, 12);
  ctx.closePath();

  ctx.fillStyle = '#111318';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a crisp high-DPI MTA logo badge (classic MTA blue circular emblem with
 * bold white MTA letters) designed to sit semi-transparently over tracks and trains.
 */
export function createMtaLogoSprite(variant: 'default' | 'fav' | 'selected'): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;
  const r = 21;

  // Outer highlight ring for selected or favorited stations
  if (variant === 'selected') {
    ctx.beginPath();
    ctx.arc(cx, cy, r + 8, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 98, 207, 0.24)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0062CF';
    ctx.stroke();
  } else if (variant === 'fav') {
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(245, 166, 35, 0.30)';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = '#D98200';
    ctx.stroke();
  }

  // Soft drop shadow + crisp white border halo
  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.28)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 2.5, 0, Math.PI * 2);
  ctx.fillStyle = variant === 'fav' ? '#FFE2A8' : '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Official MTA Blue emblem fill
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = variant === 'selected' ? '#0062CF' : '#0039A6';
  ctx.fill();

  // Subtle curved white arc at right edge (nod to the iconic MTA emblem)
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2.2, -Math.PI * 0.42, Math.PI * 0.42);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();

  // Crisp bold MTA lettering
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 15.5px "Helvetica Neue", "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('MTA', cx, cy + 0.8);

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a crisp high-DPI PATH logo badge (horizontal rounded pill in deep navy
 * with signature PATH cyan accent bar and bold white PATH letters) clearly distinct from MTA.
 */
export function createPathLogoSprite(variant: 'default' | 'fav' | 'selected'): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const width = 80;
  const height = 56;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const pillW = 60;
  const pillH = 34;
  const rx = (width - pillW) / 2;
  const ry = (height - pillH) / 2;
  const rad = 11;

  const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  if (variant === 'selected') {
    drawRoundedRect(rx - 6, ry - 6, pillW + 12, pillH + 12, rad + 5);
    ctx.fillStyle = 'rgba(0, 119, 200, 0.24)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0077C8';
    ctx.stroke();
  } else if (variant === 'fav') {
    drawRoundedRect(rx - 5, ry - 5, pillW + 10, pillH + 10, rad + 4);
    ctx.fillStyle = 'rgba(245, 166, 35, 0.30)';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = '#D98200';
    ctx.stroke();
  }

  // Crisp white halo + shadow
  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.28)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 1.5;
  drawRoundedRect(rx - 2.2, ry - 2.2, pillW + 4.4, pillH + 4.4, rad + 2);
  ctx.fillStyle = variant === 'fav' ? '#FFE2A8' : '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Deep Port Authority / PATH navy pill fill
  drawRoundedRect(rx, ry, pillW, pillH, rad);
  ctx.fillStyle = variant === 'selected' ? '#0077C8' : '#0E2A47';
  ctx.fill();

  // Signature PATH cyan stripe along bottom edge
  ctx.save();
  drawRoundedRect(rx, ry, pillW, pillH, rad);
  ctx.clip();
  ctx.fillStyle = '#38BDF8';
  ctx.fillRect(rx, ry + pillH - 5, pillW, 5);
  ctx.restore();

  // Bold italicized PATH wordmark
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 15.5px "Helvetica Neue", "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('PATH', width / 2 - 0.5, height / 2 - 1.5);

  const imgData = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a crisp miniature street-level subway entrance marker sprite
 * (stairs for regular entry, blue elevator badge for ADA, crimson badge for Exit Only).
 */
export function createSubwayEntranceSprite(kind: 'entry' | 'elevator' | 'exit'): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 36;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const pad = 4;
  const box = size - pad * 2;
  const r = 7;

  const drawBox = (x: number, y: number, w: number, h: number, rad: number) => {
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  };

  // White outline + subtle shadow
  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.28)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  drawBox(pad - 1.5, pad - 1.5, box + 3, box + 3, r + 1.5);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  drawBox(pad, pad, box, box, r);
  ctx.fillStyle = kind === 'elevator' ? '#0062CF' : kind === 'exit' ? '#B91C1C' : '#1E293B';
  ctx.fill();

  ctx.strokeStyle = '#FFFFFF';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'entry') {
    // Crisp descending staircase steps glyph
    ctx.beginPath();
    ctx.moveTo(10, 24);
    ctx.lineTo(14.5, 24);
    ctx.lineTo(14.5, 20);
    ctx.lineTo(19, 20);
    ctx.lineTo(19, 16);
    ctx.lineTo(23.5, 16);
    ctx.lineTo(23.5, 12);
    ctx.lineTo(26, 12);
    ctx.stroke();
  } else if (kind === 'elevator') {
    // Crisp up/down elevator arrows glyph (distinct from the blue E train bullet)
    ctx.lineWidth = 2.2;
    // Up arrow (left)
    ctx.beginPath();
    ctx.moveTo(13.5, 24.5);
    ctx.lineTo(13.5, 11.5);
    ctx.moveTo(10, 15);
    ctx.lineTo(13.5, 11.5);
    ctx.lineTo(17, 15);
    // Down arrow (right)
    ctx.moveTo(22.5, 11.5);
    ctx.lineTo(22.5, 24.5);
    ctx.moveTo(19, 21);
    ctx.lineTo(22.5, 24.5);
    ctx.lineTo(26, 21);
    ctx.stroke();
  } else {
    // Outward arrow for Exit Only
    ctx.beginPath();
    ctx.moveTo(12, 23);
    ctx.lineTo(23, 12);
    ctx.moveTo(16, 12);
    ctx.lineTo(23, 12);
    ctx.lineTo(23, 19);
    ctx.stroke();
  }

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}
