import type { ParentStop, Station, StaticSubwayData, SubwayEntranceTuple } from '../types';
import type { DestinationOption, RouteLeg } from './destinations';
import { resolveTrackPolyline } from './transit';

export interface TrainCarSpec {
  carCount: number;
  lengthMeters: number;
  carFeet: number;
}

export type BoardingSection = 'front' | 'middle' | 'back' | 'any';

export interface CarBoardingAdvice {
  section: BoardingSection;
  label: string;
  carRangeLabel: string;
  carCount: number;
  highlightStart: number; // 1-indexed from front (1 = front car)
  highlightEnd: number;   // 1-indexed inclusive
  reason: string;
  /** Signed projection along train travel direction in meters (+ = front, - = back) */
  alongMeters: number;
}

export interface ExitCluster {
  id: string;
  lon: number;
  lat: number;
  stationId: string;
  primaryKind: 0 | 1 | 2;
  hasElevator: boolean;
  isExitOnly: boolean;
  fallbackLabel: string;
  count: number;
  /** Position along train travel axis in meters (+ = front, - = back) when computed for a leg */
  alongMeters?: number;
  boarding?: CarBoardingAdvice;
}

/**
 * Real NYC Subway (A/B Division) and PATH train car counts & total train lengths.
 */
export function getTrainCarSpec(routeId: string): TrainCarSpec {
  const r = routeId.toUpperCase();
  if (r.startsWith('PATH')) {
    if (r === 'PATH_RED') {
      return { carCount: 9, lengthMeters: 141, carFeet: 51 };
    }
    return { carCount: 8, lengthMeters: 125, carFeet: 51 };
  }
  if (r === '7' || r === '7X') {
    return { carCount: 11, lengthMeters: 171, carFeet: 51 };
  }
  if (r === '1' || r === '2' || r === '3' || r === '4' || r === '5' || r === '6' || r === '6X') {
    return { carCount: 10, lengthMeters: 155, carFeet: 51 };
  }
  if (r === 'GS' || r === 'S') {
    return { carCount: 6, lengthMeters: 93, carFeet: 51 };
  }
  if (r === 'FS') {
    return { carCount: 2, lengthMeters: 46, carFeet: 75 };
  }
  if (r === 'H') {
    return { carCount: 5, lengthMeters: 91, carFeet: 60 };
  }
  if (r === 'G') {
    return { carCount: 5, lengthMeters: 91, carFeet: 60 };
  }
  if (r === 'SI') {
    return { carCount: 4, lengthMeters: 91, carFeet: 75 };
  }
  // 8-car 75ft full-length B Division (~600ft / 183m)
  if (r === 'B' || r === 'D' || r === 'N' || r === 'Q' || r === 'W') {
    return { carCount: 8, lengthMeters: 183, carFeet: 75 };
  }
  // 8-car 60ft B Division (~480ft / 146m)
  if (r === 'C' || r === 'J' || r === 'Z' || r === 'L' || r === 'M') {
    return { carCount: 8, lengthMeters: 146, carFeet: 60 };
  }
  // 10-car 60ft full-length B Division (~600ft / 183m): A, E, F, FX, R
  return { carCount: 10, lengthMeters: 183, carFeet: 60 };
}

function toLocalMeters(lat0: number, lon0: number, lat1: number, lon1: number): [number, number] {
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  return [(lon1 - lon0) * cosLat * 111320, (lat1 - lat0) * 111320];
}

export function distMeters(lat0: number, lon0: number, lat1: number, lon1: number): number {
  const [dx, dy] = toLocalMeters(lat0, lon0, lat1, lon1);
  return Math.hypot(dx, dy);
}

/**
 * Resolve exact platform coordinates for a stop on a RouteLeg.
 */
export function resolveLegStopCoord(
  stop: { stationId: string; parentStopId?: string },
  stopsById?: Record<string, ParentStop>,
  allStationsById?: Map<string, Station>
): { lat: number; lon: number } | null {
  if (stop.parentStopId && stopsById?.[stop.parentStopId]) {
    const p = stopsById[stop.parentStopId];
    return { lat: p.lat, lon: p.lon };
  }
  const st = allStationsById?.get(stop.stationId);
  if (st) return { lat: st.lat, lon: st.lon };
  return null;
}

/**
 * Compute the unit travel vector (ux, uy) in local meters pointing toward the
 * FRONT of the train as it arrives at the alighting platform of `leg`.
 * Uses the actual curved track polyline tangent entering the platform when available.
 */
export function getLegArrivalHeading(
  leg: RouteLeg,
  stopsById?: Record<string, ParentStop>,
  allStationsById?: Map<string, Station>,
  staticData?: StaticSubwayData | null
): { origin: { lat: number; lon: number }; ux: number; uy: number } | null {
  if (leg.stops.length < 2) return null;
  const lastStop = leg.stops[leg.stops.length - 1];
  const origin = resolveLegStopCoord(lastStop, stopsById, allStationsById);
  if (!origin) return null;

  // Prefer the local tangent of the real curved track entering the alighting platform
  const prevStop = leg.stops[leg.stops.length - 2];
  const prevCoord = resolveLegStopCoord(prevStop, stopsById, allStationsById);
  if (staticData && prevCoord) {
    const prevPid = prevStop.parentStopId ?? allStationsById?.get(prevStop.stationId)?.stopIds[0];
    const lastPid = lastStop.parentStopId ?? allStationsById?.get(lastStop.stationId)?.stopIds[0];
    if (prevPid && lastPid) {
      const poly = resolveTrackPolyline(
        prevPid,
        lastPid,
        prevCoord.lon,
        prevCoord.lat,
        origin.lon,
        origin.lat,
        staticData,
        leg.routeId
      );
      if (poly && poly.pts.length >= 2) {
        const ordered = poly.reverse ? [...poly.pts].reverse() : poly.pts;
        const endPt = ordered[ordered.length - 1];
        // Walk backwards along the track ~55m–130m to capture the true platform tangent (handles 90° curves like 7 into Hudson Yards)
        for (let i = ordered.length - 2; i >= 0; i--) {
          const pt = ordered[i];
          const [dx, dy] = toLocalMeters(pt[1], pt[0], endPt[1], endPt[0]);
          const mag = Math.hypot(dx, dy);
          if (mag >= 45 || i === 0) {
            if (mag >= 5) {
              return { origin, ux: dx / mag, uy: dy / mag };
            }
          }
        }
      }
    }
  }

  // Fallback: straight vector from prior stop to alighting stop
  for (let i = leg.stops.length - 2; i >= 0; i--) {
    const prev = resolveLegStopCoord(leg.stops[i], stopsById, allStationsById);
    if (!prev) continue;
    const [dx, dy] = toLocalMeters(prev.lat, prev.lon, origin.lat, origin.lon);
    const mag = Math.hypot(dx, dy);
    if (mag >= 40) {
      return { origin, ux: dx / mag, uy: dy / mag };
    }
  }
  return null;
}

/**
 * Map a signed along-platform offset (meters, + = front, - = back) to a
 * car section and 1-indexed car range (Car 1 = front of train).
 */
export function computeCarBoardingForTarget(
  leg: RouteLeg,
  targetLat: number,
  targetLon: number,
  reason: string,
  stopsById?: Record<string, ParentStop>,
  allStationsById?: Map<string, Station>,
  staticData?: StaticSubwayData | null
): CarBoardingAdvice | null {
  const spec = getTrainCarSpec(leg.routeId);
  const heading = getLegArrivalHeading(leg, stopsById, allStationsById, staticData);
  if (!heading) return null;

  const [tx, ty] = toLocalMeters(heading.origin.lat, heading.origin.lon, targetLat, targetLon);
  const alongMeters = tx * heading.ux + ty * heading.uy;

  // Normalized position along train from Back (0.0) to Front (1.0)
  const norm = Math.max(0, Math.min(1, 0.5 + alongMeters / spec.lengthMeters));
  const n = spec.carCount;

  // Convert to 1-indexed car range (Car 1 = front, Car n = back)
  let section: BoardingSection;
  let label: string;
  let highlightStart: number;
  let highlightEnd: number;

  if (n <= 4) {
    if (norm >= 0.62) {
      section = 'front';
      label = 'Front of train';
      highlightStart = 1;
      highlightEnd = Math.max(1, Math.floor(n / 2));
    } else if (norm <= 0.38) {
      section = 'back';
      label = 'Back of train';
      highlightStart = Math.max(1, n - Math.floor(n / 2) + 1);
      highlightEnd = n;
    } else {
      section = 'middle';
      label = 'Middle of train';
      highlightStart = 1;
      highlightEnd = n;
    }
  } else if (norm >= 0.68) {
    section = 'front';
    label = 'Front of train';
    highlightStart = 1;
    highlightEnd = norm >= 0.88 ? Math.min(2, n) : Math.min(3, Math.ceil(n * 0.3));
  } else if (norm <= 0.32) {
    section = 'back';
    label = 'Back of train';
    const span = norm <= 0.12 ? 2 : Math.min(3, Math.ceil(n * 0.3));
    highlightStart = Math.max(1, n - span + 1);
    highlightEnd = n;
  } else {
    section = 'middle';
    label = 'Middle of train';
    // Shift slightly toward front/back middle when clearly off-center
    const centerCar = Math.round(1 + (1 - norm) * (n - 1));
    const halfSpan = n >= 10 ? 1 : 1;
    highlightStart = Math.max(2, centerCar - halfSpan);
    highlightEnd = Math.min(n - 1, centerCar + halfSpan);
    if (highlightEnd < highlightStart) {
      highlightStart = Math.max(1, centerCar);
      highlightEnd = Math.min(n, centerCar);
    }
  }

  const carRangeLabel =
    highlightStart === highlightEnd
      ? `Car ${highlightStart} of ${n}`
      : `Cars ${highlightStart}–${highlightEnd} of ${n}`;

  return {
    section,
    label,
    carRangeLabel,
    carCount: n,
    highlightStart,
    highlightEnd,
    reason,
    alongMeters,
  };
}

/**
 * Cross-platform / same-platform transfer advice.
 */
export function makeAnyCarAdvice(routeId: string, reason: string): CarBoardingAdvice {
  const spec = getTrainCarSpec(routeId);
  return {
    section: 'any',
    label: 'Any car',
    carRangeLabel: `All ${spec.carCount} cars`,
    carCount: spec.carCount,
    highlightStart: 1,
    highlightEnd: spec.carCount,
    reason,
    alongMeters: 0,
  };
}

/**
 * Cluster raw subway entrances at a station into distinct street-corner exit groups (~32m radius).
 */
export function clusterStationExits(
  stationId: string,
  entrances: SubwayEntranceTuple[] | undefined,
  options?: {
    entryOnly?: boolean;
    nearPlatform?: { lat: number; lon: number } | null;
    maxDistFromPlatformM?: number;
  }
): ExitCluster[] {
  if (!entrances || entrances.length === 0) return [];
  const nearPlat = options?.nearPlatform ?? null;
  const maxDist = options?.maxDistFromPlatformM ?? 320;

  let stationEnts = entrances.filter((e) => e[2] === stationId);
  if (options?.entryOnly) {
    // kind === 2 is Exit Only
    const entryAllowed = stationEnts.filter((e) => e[3] !== 2);
    if (entryAllowed.length > 0) stationEnts = entryAllowed;
  }
  if (stationEnts.length === 0) return [];

  // Prefer entrances near the specific alighting platform inside big complexes (like Times Sq)
  if (nearPlat) {
    const nearby = stationEnts.filter(
      (e) => distMeters(nearPlat.lat, nearPlat.lon, e[1], e[0]) <= maxDist
    );
    if (nearby.length > 0) {
      stationEnts = nearby;
    }
  }

  const priority = { 1: 3, 0: 2, 2: 1 };
  const clusters: ExitCluster[] = [];

  for (const [lon, lat, stId, kind, label] of stationEnts) {
    let matched: ExitCluster | null = null;
    for (const c of clusters) {
      if (distMeters(lat, lon, c.lat, c.lon) <= 32) {
        matched = c;
        break;
      }
    }
    if (matched) {
      // Average coordinates lightly, keep highest-priority kind (ADA Elevator > Entry > Exit Only)
      const total = matched.count + 1;
      matched.lon = Number(((matched.lon * matched.count + lon) / total).toFixed(6));
      matched.lat = Number(((matched.lat * matched.count + lat) / total).toFixed(6));
      matched.count = total;
      if (kind === 1) matched.hasElevator = true;
      if (kind !== 2) matched.isExitOnly = false;
      if (priority[kind] > priority[matched.primaryKind]) {
        matched.primaryKind = kind;
        matched.fallbackLabel = label;
      }
    } else {
      clusters.push({
        id: `${stId}:${lat.toFixed(5)},${lon.toFixed(5)}`,
        lon,
        lat,
        stationId: stId,
        primaryKind: kind,
        hasElevator: kind === 1,
        isExitOnly: kind === 2,
        fallbackLabel: label,
        count: 1,
      });
    }
  }

  return clusters;
}

/**
 * Pick the single closest entrance (entry-allowed) or exit to a target point.
 */
export function pickClosestCluster(
  clusters: ExitCluster[],
  targetLat: number,
  targetLon: number
): ExitCluster | null {
  if (clusters.length === 0) return null;
  let best = clusters[0];
  let bestD = distMeters(targetLat, targetLon, best.lat, best.lon);
  for (let i = 1; i < clusters.length; i++) {
    const d = distMeters(targetLat, targetLon, clusters[i].lat, clusters[i].lon);
    if (d < bestD) {
      bestD = d;
      best = clusters[i];
    }
  }
  return best;
}

export interface LegGuidance {
  legIndex: number;
  boarding: CarBoardingAdvice | null;
  /** Recommended exit cluster when this leg exits to a street walk (out-of-system transfer or final walk) */
  recommendedExit: ExitCluster | null;
  /** All distinct street exits at the final destination station (sorted Front -> Back) */
  destinationExits: ExitCluster[];
}

export interface RouteGuidance {
  /** Recommended street entrance for initial walk to first boarding station */
  boardingEntrance: ExitCluster | null;
  /** Per-leg car boarding & exit recommendations */
  legs: LegGuidance[];
}

/**
 * Compute full "which car to board" & "which exit to take" guidance for an entire itinerary.
 */
export function computeRouteGuidance(
  option: DestinationOption,
  destStation: Station,
  userLocation: { lat: number; lon: number } | null,
  entrances: SubwayEntranceTuple[] | undefined,
  stopsById?: Record<string, ParentStop>,
  allStationsById?: Map<string, Station>,
  staticData?: StaticSubwayData | null
): RouteGuidance {
  const firstLeg = option.legs[0];
  const firstPlatform = firstLeg
    ? resolveLegStopCoord(
        { stationId: firstLeg.fromStationId, parentStopId: firstLeg.fromParentStopId },
        stopsById,
        allStationsById
      )
    : null;

  let boardingEntrance: ExitCluster | null = null;
  if (userLocation && firstLeg) {
    const originClusters = clusterStationExits(firstLeg.fromStationId, entrances, {
      entryOnly: true,
      nearPlatform: firstPlatform,
      maxDistFromPlatformM: 240,
    });
    boardingEntrance = pickClosestCluster(originClusters, userLocation.lat, userLocation.lon);
  }

  const legGuidances: LegGuidance[] = option.legs.map((leg, idx) => {
    const nextLeg = option.legs[idx + 1];
    const alightPlatform = resolveLegStopCoord(
      { stationId: leg.toStationId, parentStopId: leg.toParentStopId },
      stopsById,
      allStationsById
    );

    // Case 1: Transfer leg -> next train
    if (nextLeg) {
      const nextPlatform = resolveLegStopCoord(
        { stationId: nextLeg.fromStationId, parentStopId: nextLeg.fromParentStopId },
        stopsById,
        allStationsById
      );
      const isSameStation = leg.toStationId === nextLeg.fromStationId;
      const nextRouteLabel = nextLeg.routeId.startsWith('PATH') ? 'PATH' : nextLeg.routeId;

      if (isSameStation) {
        // Cross-platform / same parentStopId transfer
        if (
          (leg.toParentStopId && nextLeg.fromParentStopId && leg.toParentStopId === nextLeg.fromParentStopId) ||
          (alightPlatform &&
            nextPlatform &&
            distMeters(alightPlatform.lat, alightPlatform.lon, nextPlatform.lat, nextPlatform.lon) < 18)
        ) {
          return {
            legIndex: idx,
            boarding: makeAnyCarAdvice(
              leg.routeId,
              `Cross-platform transfer to ${nextRouteLabel}`
            ),
            recommendedExit: null,
            destinationExits: [],
          };
        }

        // In-complex underground transfer to a different platform (e.g. A27 -> 725, R20 -> L03)
        if (nextPlatform) {
          const boarding = computeCarBoardingForTarget(
            leg,
            nextPlatform.lat,
            nextPlatform.lon,
            `Closest to ${nextRouteLabel} transfer passageway`,
            stopsById,
            allStationsById,
            staticData
          );
          return {
            legIndex: idx,
            boarding,
            recommendedExit: null,
            destinationExits: [],
          };
        }
      } else if (nextPlatform) {
        // Out-of-system street transfer to another station -> pick best exit toward next station!
        const exitClusters = clusterStationExits(leg.toStationId, entrances, {
          nearPlatform: alightPlatform,
          maxDistFromPlatformM: 250,
        });
        const bestExit = pickClosestCluster(exitClusters, nextPlatform.lat, nextPlatform.lon);
        const target = bestExit ?? nextPlatform;
        const boarding = computeCarBoardingForTarget(
          leg,
          target.lat,
          target.lon,
          `Closest exit toward ${nextLeg.fromStationName} (${nextRouteLabel})`,
          stopsById,
          allStationsById,
          staticData
        );
        return {
          legIndex: idx,
          boarding,
          recommendedExit: bestExit,
          destinationExits: [],
        };
      }

      return { legIndex: idx, boarding: null, recommendedExit: null, destinationExits: [] };
    }

    // Case 2: Final train leg
    const exitClusters = clusterStationExits(leg.toStationId, entrances, {
      nearPlatform: alightPlatform,
      maxDistFromPlatformM: 260,
    });
    const heading = getLegArrivalHeading(leg, stopsById, allStationsById, staticData);

    // Annotate every exit cluster with its along-track offset & boarding advice
    const annotatedExits = exitClusters
      .map((ex) => {
        const boarding = computeCarBoardingForTarget(
          leg,
          ex.lat,
          ex.lon,
          `Closest to this exit`,
          stopsById,
          allStationsById,
          staticData
        );
        return {
          ...ex,
          alongMeters: boarding?.alongMeters ?? 0,
          boarding: boarding ?? undefined,
        };
      })
      .sort((a, b) => (b.alongMeters ?? 0) - (a.alongMeters ?? 0)); // Front -> Back

    // Sub-case 2a: Final walk to a different destination station (e.g. alight 8 St-NYU -> walk to Astor Pl)
    const hasFinalWalk = Boolean(option.alightStation && leg.toStationId !== destStation.id);
    if (hasFinalWalk) {
      const bestExit = pickClosestCluster(annotatedExits, destStation.lat, destStation.lon);
      const targetLat = bestExit?.lat ?? destStation.lat;
      const targetLon = bestExit?.lon ?? destStation.lon;
      const boarding = computeCarBoardingForTarget(
        leg,
        targetLat,
        targetLon,
        `Closest exit toward ${destStation.name}`,
        stopsById,
        allStationsById,
        staticData
      );
      return {
        legIndex: idx,
        boarding,
        recommendedExit: bestExit,
        destinationExits: annotatedExits,
      };
    }

    // Sub-case 2b: Arriving directly at the destination station -> let user see/pick any street exit!
    const defaultExit =
      annotatedExits.length === 1
        ? annotatedExits[0]
        : heading && annotatedExits.length > 0
          ? annotatedExits.reduce((best, cur) =>
              Math.abs(cur.alongMeters ?? 0) < Math.abs(best.alongMeters ?? 0) ? cur : best
            )
          : null;

    return {
      legIndex: idx,
      boarding: defaultExit?.boarding ?? null,
      recommendedExit: defaultExit,
      destinationExits: annotatedExits,
    };
  });

  return {
    boardingEntrance,
    legs: legGuidances,
  };
}
