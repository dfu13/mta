import type { Station, WalkEstimate } from '../types';
import { haversineMiles } from '../utils/transit';

const VALHALLA_MATRIX_URL = 'https://valhalla1.openstreetmap.de/sources_to_targets';
const REQUEST_TIMEOUT_MS = 6500;
const ERROR_COOLDOWN_MS = 30_000;
export const MAX_WALK_MATRIX_TARGETS = 28;
/** Straight-line cutoff (miles) for requesting street-grid walking routes. */
export const MAX_ROUTED_STRAIGHT_MILES = 1.6;
/** Fallback street circuity multiplier over straight-line Haversine distance (~Manhattan grid). */
export const FALLBACK_GRID_MULTIPLIER = 1.25;
/** Baseline walking pace in minutes per actual walked mile (~3.0 mph). */
export const WALK_MINUTES_PER_MILE = 20;

// Quantize GPS origin to ~45m cells so minor GPS jitter doesn't re-trigger network calls
const LAT_CELL_DEG = 0.0004; // ~44.5 m
const LON_CELL_DEG = 0.00052; // ~44 m at NYC latitude (~40.75 N)
const MAX_CACHED_CELLS = 16;
const WALK_CACHE_STORAGE_KEY = 'mta_davidrayfu_walk_cache_v1';
const WALK_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_PERSISTED_CELLS = 12;

interface PersistedWalkCell {
  t: number; // updatedAt epoch ms
  e: Record<string, [number, number]>; // stationId -> [distanceMiles, durationSec]
}

const cellCache = new Map<string, { updatedAt: number; estimates: Map<string, WalkEstimate> }>();
let errorCooldownUntilMs = 0;

function hydrateWalkCellCache(): void {
  try {
    const raw = window.localStorage.getItem(WALK_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, PersistedWalkCell>;
    const now = Date.now();
    for (const [cellKey, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.t !== 'number' || now - entry.t > WALK_CACHE_TTL_MS) continue;
      if (!entry.e || typeof entry.e !== 'object') continue;
      const estimates = new Map<string, WalkEstimate>();
      for (const [stationId, tuple] of Object.entries(entry.e)) {
        if (Array.isArray(tuple) && tuple.length === 2) {
          estimates.set(stationId, {
            distanceMiles: tuple[0],
            durationSec: tuple[1],
            routed: true,
          });
        }
      }
      if (estimates.size > 0) {
        cellCache.set(cellKey, { updatedAt: entry.t, estimates });
      }
    }
  } catch {
    // Ignore corrupted or unavailable localStorage
  }
}

function persistWalkCellCache(): void {
  try {
    const now = Date.now();
    const entries = Array.from(cellCache.entries())
      .filter(([, v]) => v.estimates.size > 0 && now - v.updatedAt <= WALK_CACHE_TTL_MS)
      .slice(-MAX_PERSISTED_CELLS);
    const out: Record<string, PersistedWalkCell> = {};
    for (const [cellKey, val] of entries) {
      const rec: Record<string, [number, number]> = {};
      for (const [stationId, est] of val.estimates.entries()) {
        rec[stationId] = [Number(est.distanceMiles.toFixed(3)), est.durationSec];
      }
      out[cellKey] = { t: val.updatedAt, e: rec };
    }
    window.localStorage.setItem(WALK_CACHE_STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Ignore quota or private browsing errors
  }
}

hydrateWalkCellCache();

export function getOriginCellKey(lat: number, lon: number): string {
  return `${Math.round(lat / LAT_CELL_DEG)}:${Math.round(lon / LON_CELL_DEG)}`;
}

/**
 * Picks the closest platform coordinate in a station complex to a given origin,
 * falling back to the station centroid.
 */
export function closestPlatformToPoint(
  station: Station,
  lat: number,
  lon: number
): { lat: number; lon: number; straightMiles: number } {
  const platforms =
    station.platforms.length > 0 ? station.platforms : [{ lat: station.lat, lon: station.lon }];
  let best = platforms[0];
  let bestMiles = haversineMiles(lat, lon, best.lat, best.lon);
  for (let i = 1; i < platforms.length; i++) {
    const d = haversineMiles(lat, lon, platforms[i].lat, platforms[i].lon);
    if (d < bestMiles) {
      bestMiles = d;
      best = platforms[i];
    }
  }
  return { lat: best.lat, lon: best.lon, straightMiles: bestMiles };
}

/**
 * Fast offline fallback estimate (grid-adjusted straight-line walk) shown immediately
 * while Valhalla pedestrian routing resolves or if the routing API is unavailable.
 */
export function estimateFallbackWalk(straightMiles: number): WalkEstimate {
  const effectiveMiles = straightMiles * FALLBACK_GRID_MULTIPLIER;
  return {
    distanceMiles: straightMiles,
    durationSec: Math.max(30, Math.round(effectiveMiles * WALK_MINUTES_PER_MILE * 60)),
    routed: false,
  };
}

/**
 * Returns any already-cached street-grid walk estimates for this ~45m GPS cell
 * (expired entries older than WALK_CACHE_TTL_MS are automatically evicted).
 */
export function getCachedWalksForOrigin(lat: number, lon: number): Map<string, WalkEstimate> | null {
  const key = getOriginCellKey(lat, lon);
  const entry = cellCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > WALK_CACHE_TTL_MS) {
    cellCache.delete(key);
    return null;
  }
  return entry.estimates;
}

/**
 * Fetches true OSM street-grid pedestrian walking times & distances from `origin`
 * to up to `MAX_WALK_MATRIX_TARGETS` candidate stations in a single batched Valhalla
 * `sources_to_targets` matrix call. Results are cached per ~45m GPS cell with a 7-day TTL.
 */
export async function fetchPedestrianWalkMatrix(
  originLat: number,
  originLon: number,
  candidateStations: Station[],
  signal?: AbortSignal
): Promise<Map<string, WalkEstimate>> {
  const cellKey = getOriginCellKey(originLat, originLon);
  const now = Date.now();
  let entry = cellCache.get(cellKey);
  if (entry && now - entry.updatedAt > WALK_CACHE_TTL_MS) {
    cellCache.delete(cellKey);
    entry = undefined;
  }
  if (!entry) {
    entry = { updatedAt: now, estimates: new Map() };
    if (cellCache.size >= MAX_CACHED_CELLS) {
      const oldestKey = cellCache.keys().next().value;
      if (oldestKey !== undefined) cellCache.delete(oldestKey);
    }
    cellCache.set(cellKey, entry);
  }
  const cell = entry.estimates;

  const missing: Array<{ station: Station; lat: number; lon: number }> = [];
  for (const st of candidateStations) {
    if (cell.has(st.id)) continue;
    const p = closestPlatformToPoint(st, originLat, originLon);
    if (p.straightMiles > MAX_ROUTED_STRAIGHT_MILES) continue;
    missing.push({ station: st, lat: p.lat, lon: p.lon });
    if (missing.length >= MAX_WALK_MATRIX_TARGETS) break;
  }

  if (missing.length === 0 || Date.now() < errorCooldownUntilMs) {
    return new Map(cell);
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return new Map(cell);
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(VALHALLA_MATRIX_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        sources: [{ lat: Number(originLat.toFixed(6)), lon: Number(originLon.toFixed(6)) }],
        targets: missing.map((m) => ({
          lat: Number(m.lat.toFixed(6)),
          lon: Number(m.lon.toFixed(6)),
        })),
        costing: 'pedestrian',
        costing_options: {
          pedestrian: {
            use_ferry: 0,
            walking_speed: 5.0, // ~3.1 mph brisk city walking pace
          },
        },
        units: 'miles',
      }),
    });

    if (!res.ok) {
      errorCooldownUntilMs = Date.now() + ERROR_COOLDOWN_MS;
      return new Map(cell);
    }

    const json = (await res.json()) as {
      sources_to_targets?: Array<
        Array<{
          time?: number | null;
          distance?: number | null;
        }>
      >;
    };

    const row = json.sources_to_targets?.[0];
    if (!Array.isArray(row)) {
      return new Map(cell);
    }

    for (let i = 0; i < missing.length && i < row.length; i++) {
      const item = row[i];
      const st = missing[i].station;
      if (
        item &&
        typeof item.time === 'number' &&
        Number.isFinite(item.time) &&
        typeof item.distance === 'number' &&
        Number.isFinite(item.distance)
      ) {
        cell.set(st.id, {
          distanceMiles: Math.max(0, item.distance),
          durationSec: Math.max(0, Math.round(item.time)),
          routed: true,
        });
      } else {
        // Unreachable on foot (e.g. across a river with no pedestrian crossing)
        cell.set(st.id, {
          distanceMiles: 99,
          durationSec: 999_999,
          routed: true,
        });
      }
    }

    entry.updatedAt = Date.now();
    persistWalkCellCache();
    return new Map(cell);
  } catch {
    if (!signal?.aborted) {
      errorCooldownUntilMs = Date.now() + ERROR_COOLDOWN_MS;
    }
    return new Map(cell);
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

const VALHALLA_ROUTE_URL = 'https://valhalla1.openstreetmap.de/route';
const OSRM_FOOT_ROUTE_URL = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
const MAX_PATH_CACHE = 80;
const ROUTE_TIMEOUT_MS = 6500;

export interface PedestrianWalkPath {
  coords: [number, number][]; // [lon, lat][] following OSM streets
  distanceMiles: number;
  durationSec: number;
}

export interface ActiveNavWalkPaths {
  initial?: PedestrianWalkPath;
  transfers: Record<number, PedestrianWalkPath>;
  final?: PedestrianWalkPath;
}

const walkPathCache = new Map<string, PedestrianWalkPath>();
let valhallaRouteCooldownUntilMs = 0;

/**
 * Decodes Valhalla's default precision-6 encoded polyline into GeoJSON [lon, lat] pairs.
 */
export function decodeValhallaPolyline6(encoded: string): [number, number][] {
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const len = encoded.length;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

function walkPathCacheKey(fromLat: number, fromLon: number, toLat: number, toLon: number): string {
  return `${fromLat.toFixed(4)},${fromLon.toFixed(4)}->${toLat.toFixed(4)},${toLon.toFixed(4)}`;
}

function anchorWalkCoords(
  decoded: [number, number][],
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number
): [number, number][] {
  const coords: [number, number][] = [];
  if (haversineMiles(fromLat, fromLon, decoded[0][1], decoded[0][0]) > 0.004) {
    coords.push([fromLon, fromLat]);
  }
  coords.push(...decoded);
  const last = decoded[decoded.length - 1];
  if (haversineMiles(toLat, toLon, last[1], last[0]) > 0.004) {
    coords.push([toLon, toLat]);
  }
  return coords;
}

async function fetchValhallaFootPath(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  signal?: AbortSignal
): Promise<PedestrianWalkPath | null> {
  if (Date.now() < valhallaRouteCooldownUntilMs) return null;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return null;
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS);

  try {
    const res = await fetch(VALHALLA_ROUTE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        locations: [
          { lat: Number(fromLat.toFixed(6)), lon: Number(fromLon.toFixed(6)), radius: 50 },
          { lat: Number(toLat.toFixed(6)), lon: Number(toLon.toFixed(6)), radius: 50 },
        ],
        costing: 'pedestrian',
        costing_options: {
          pedestrian: {
            use_ferry: 0,
            walking_speed: 5.0,
          },
        },
        directions_options: { units: 'miles' },
      }),
    });

    if (res.status === 429 || res.status >= 500) {
      valhallaRouteCooldownUntilMs = Date.now() + 20_000;
      return null;
    }
    if (!res.ok) return null;

    const json = (await res.json()) as {
      trip?: {
        summary?: { time?: number; length?: number };
        legs?: Array<{ shape?: string }>;
      };
    };

    const shape = json.trip?.legs?.[0]?.shape;
    const time = json.trip?.summary?.time;
    const length = json.trip?.summary?.length;
    if (!shape || typeof time !== 'number' || typeof length !== 'number') {
      return null;
    }

    const decoded = decodeValhallaPolyline6(shape);
    if (decoded.length < 2) return null;

    return {
      coords: anchorWalkCoords(decoded, fromLat, fromLon, toLat, toLon),
      distanceMiles: Math.max(0, length),
      durationSec: Math.max(30, Math.round(time)),
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

async function fetchOsrmFootPath(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  signal?: AbortSignal
): Promise<PedestrianWalkPath | null> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return null;
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS);

  try {
    const url = `${OSRM_FOOT_ROUTE_URL}/${fromLon.toFixed(6)},${fromLat.toFixed(6)};${toLon.toFixed(6)},${toLat.toFixed(6)}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      code?: string;
      routes?: Array<{
        distance?: number;
        duration?: number;
        geometry?: { coordinates?: [number, number][] };
      }>;
    };

    const route = json.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;
    if (json.code !== 'Ok' || !route || !Array.isArray(rawCoords) || rawCoords.length < 2) {
      return null;
    }

    const distMiles = typeof route.distance === 'number' ? route.distance / 1609.344 : 0;
    // Use brisk ~3.1 mph pace consistent with Valhalla when OSRM foot duration is conservative
    const durationSec =
      distMiles > 0
        ? Math.max(30, Math.round((distMiles / 3.1) * 3600))
        : Math.max(30, Math.round(route.duration ?? 60));

    return {
      coords: anchorWalkCoords(rawCoords, fromLat, fromLon, toLat, toLon),
      distanceMiles: Math.max(0, distMiles),
      durationSec,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Fetches an exact OSM street-grid pedestrian walking path (geometry + time + distance)
 * via Valhalla `/route` with automatic fallback to OSRM Foot if Valhalla fails or rate-limits.
 */
export async function fetchPedestrianWalkPath(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  signal?: AbortSignal
): Promise<PedestrianWalkPath | null> {
  const straightMiles = haversineMiles(fromLat, fromLon, toLat, toLon);
  if (straightMiles < 0.005) {
    // Already right at the target (~8m) — return a direct micro-segment rather than null
    return {
      coords: [
        [fromLon, fromLat],
        [toLon, toLat],
      ],
      distanceMiles: straightMiles,
      durationSec: 15,
    };
  }

  const key = walkPathCacheKey(fromLat, fromLon, toLat, toLon);
  const cached = walkPathCache.get(key);
  if (cached) return cached;

  let result = await fetchValhallaFootPath(fromLat, fromLon, toLat, toLon, signal);
  if (!result && !signal?.aborted) {
    result = await fetchOsrmFootPath(fromLat, fromLon, toLat, toLon, signal);
  }
  if (!result) return null;

  if (walkPathCache.size >= MAX_PATH_CACHE) {
    const oldest = walkPathCache.keys().next().value;
    if (oldest !== undefined) walkPathCache.delete(oldest);
  }
  walkPathCache.set(key, result);
  return result;
}

const VALHALLA_LOCATE_URL = 'https://valhalla1.openstreetmap.de/locate';
const EXIT_NAMES_STORAGE_KEY = 'mta_davidrayfu_exit_names_v1';
const MAX_EXIT_NAME_CACHE = 400;
const MAX_PERSISTED_EXIT_NAMES = 160;
const exitStreetNameCache = new Map<string, { v: string; t: number }>();

function hydrateExitStreetNameCache(): void {
  try {
    const raw = window.localStorage.getItem(EXIT_NAMES_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { v: string; t: number }>;
    const now = Date.now();
    for (const [k, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.v === 'string' && typeof entry.t === 'number' && now - entry.t <= WALK_CACHE_TTL_MS) {
        exitStreetNameCache.set(k, entry);
      }
    }
  } catch {
    // Ignore corrupted or unavailable localStorage
  }
}

function persistExitStreetNameCache(): void {
  try {
    const now = Date.now();
    const entries = Array.from(exitStreetNameCache.entries())
      .filter(([, entry]) => now - entry.t <= WALK_CACHE_TTL_MS)
      .slice(-MAX_PERSISTED_EXIT_NAMES);
    const out: Record<string, { v: string; t: number }> = {};
    for (const [k, entry] of entries) {
      out[k] = entry;
    }
    window.localStorage.setItem(EXIT_NAMES_STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

hydrateExitStreetNameCache();

function shortenNycStreetName(raw: string): string {
  return raw
    .trim()
    .replace(/^East\s+/i, 'E ')
    .replace(/^West\s+/i, 'W ')
    .replace(/^North\s+/i, 'N ')
    .replace(/^South\s+/i, 'S ')
    .replace(/\bStreet\b/gi, 'St')
    .replace(/\bAvenue\b/gi, 'Av')
    .replace(/\bBoulevard\b/gi, 'Blvd')
    .replace(/\bPlace\b/gi, 'Pl')
    .replace(/\bSquare\b/gi, 'Sq')
    .replace(/\bParkway\b/gi, 'Pkwy')
    .replace(/\bDrive\b/gi, 'Dr')
    .replace(/\bWest$/i, 'W')
    .replace(/\bEast$/i, 'E');
}

interface ValhallaLocateEdge {
  edge_info?: {
    names?: string[];
  };
}

interface ValhallaLocateResult {
  edges?: ValhallaLocateEdge[];
}

/**
 * Batch-resolve real NYC street intersection names (e.g. "E 8th St & Broadway")
 * for subway entrances/exits using Valhalla's OSM /locate endpoint.
 */
export async function fetchExitStreetNames(
  points: Array<{ id: string; lat: number; lon: number; fallback: string }>,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing: Array<{ id: string; cacheKey: string; lat: number; lon: number; fallback: string }> = [];
  const now = Date.now();

  for (const pt of points) {
    const cacheKey = `${pt.lat.toFixed(5)},${pt.lon.toFixed(5)}`;
    const cached = exitStreetNameCache.get(cacheKey);
    if (cached && now - cached.t <= WALK_CACHE_TTL_MS) {
      out[pt.id] = cached.v;
    } else {
      if (cached) exitStreetNameCache.delete(cacheKey);
      missing.push({ ...pt, cacheKey });
    }
  }

  if (missing.length === 0) return out;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return out;
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), 5500);

  try {
    const resp = await fetch(VALHALLA_LOCATE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locations: missing.map((m) => ({ lat: m.lat, lon: m.lon, radius: 40 })),
        costing: 'pedestrian',
        verbose: true,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) return out;

    const results = (await resp.json()) as ValhallaLocateResult[];
    if (!Array.isArray(results)) return out;

    const resolvedAt = Date.now();
    for (let i = 0; i < missing.length && i < results.length; i++) {
      const item = missing[i];
      const edges = results[i]?.edges ?? [];
      const uniqueStreets: string[] = [];
      const seenNorm = new Set<string>();

      for (const edge of edges) {
        for (const rawName of edge.edge_info?.names ?? []) {
          const short = shortenNycStreetName(rawName);
          const norm = short.toLowerCase();
          if (!short || seenNorm.has(norm)) continue;
          seenNorm.add(norm);
          uniqueStreets.push(short);
          if (uniqueStreets.length >= 2) break;
        }
        if (uniqueStreets.length >= 2) break;
      }

      const resolved =
        uniqueStreets.length >= 2
          ? `${uniqueStreets[0]} & ${uniqueStreets[1]}`
          : uniqueStreets.length === 1
            ? uniqueStreets[0]
            : item.fallback;

      out[item.id] = resolved;
      if (exitStreetNameCache.size >= MAX_EXIT_NAME_CACHE) {
        const oldest = exitStreetNameCache.keys().next().value;
        if (oldest !== undefined) exitStreetNameCache.delete(oldest);
      }
      exitStreetNameCache.set(item.cacheKey, { v: resolved, t: resolvedAt });
    }

    persistExitStreetNameCache();
    return out;
  } catch {
    return out;
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

