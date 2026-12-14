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

const cellCache = new Map<string, Map<string, WalkEstimate>>();
let errorCooldownUntilMs = 0;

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
 * Returns any already-cached street-grid walk estimates for this ~45m GPS cell.
 */
export function getCachedWalksForOrigin(lat: number, lon: number): Map<string, WalkEstimate> | null {
  return cellCache.get(getOriginCellKey(lat, lon)) ?? null;
}

/**
 * Fetches true OSM street-grid pedestrian walking times & distances from `origin`
 * to up to `MAX_WALK_MATRIX_TARGETS` candidate stations in a single batched Valhalla
 * `sources_to_targets` matrix call. Results are cached per ~45m GPS cell.
 */
export async function fetchPedestrianWalkMatrix(
  originLat: number,
  originLon: number,
  candidateStations: Station[],
  signal?: AbortSignal
): Promise<Map<string, WalkEstimate>> {
  const cellKey = getOriginCellKey(originLat, originLon);
  let cell = cellCache.get(cellKey);
  if (!cell) {
    cell = new Map();
    if (cellCache.size >= MAX_CACHED_CELLS) {
      const oldestKey = cellCache.keys().next().value;
      if (oldestKey !== undefined) cellCache.delete(oldestKey);
    }
    cellCache.set(cellKey, cell);
  }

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
      const entry = row[i];
      const st = missing[i].station;
      if (
        entry &&
        typeof entry.time === 'number' &&
        Number.isFinite(entry.time) &&
        typeof entry.distance === 'number' &&
        Number.isFinite(entry.distance)
      ) {
        cell.set(st.id, {
          distanceMiles: Math.max(0, entry.distance),
          durationSec: Math.max(0, Math.round(entry.time)),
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
