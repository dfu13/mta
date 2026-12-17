import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {
  LiveTrain,
  PinnedLocation,
  SavedDestination,
  Station,
  StaticSubwayData,
  TripProgressState,
} from '../types';
import type { ActiveNavWalkPaths } from '../services/walkingClient';
import type { DestinationOption } from '../utils/destinations';
import {
  createHeadingArrowSprite,
  createMtaLogoSprite,
  createPathLogoSprite,
  createSubwayEntranceSprite,
  createTrainSprite,
  interpolateTrainPose,
  resolveTrackPolyline,
  ROUTE_COLORS,
  routeMatchesFilter,
} from '../utils/transit';

export interface UserLocation {
  lat: number;
  lon: number;
  accuracy?: number;
  simulated?: boolean;
}

interface SubwayMapProps {
  staticData: StaticSubwayData | null;
  trains: LiveTrain[];
  selectedStationId: string | null;
  selectedTrainId: string | null;
  droppedPin?: PinnedLocation | null;
  savedPinDestinations?: SavedDestination[];
  activeRoute?: DestinationOption | null;
  activeRouteDest?: Station | null;
  activeRouteWalkPaths?: ActiveNavWalkPaths | null;
  activeRouteProgress?: TripProgressState | null;
  highlightedExit?: { lat: number; lon: number; label: string } | null;
  fitRouteNonce?: number;
  mobileBottomPadding?: number;
  favoriteIds: Set<string>;
  activeLineFilter: readonly string[];
  userLocation: UserLocation | null;
  flyRequest: {
    lat: number;
    lon: number;
    zoom?: number;
    bearing?: number;
    pitch?: number;
    noSidebarPadding?: boolean;
    nonce: number;
  } | null;
  onSelectStation: (stationId: string) => void;
  onSelectTrain: (train: LiveTrain | null) => void;
  onDropPin?: (coords: { lat: number; lon: number }) => void;
  onSelectSavedPin?: (dest: SavedDestination) => void;
}

const NYC_CENTER: [number, number] = [-73.9845, 40.742];

// Subtle coordinate nudge for stacked 23rd St (PATH) so its logo + label sit cleanly beside 23 St (MTA)
const STACKED_PATH_COORD_NUDGE: Record<string, [number, number]> = {
  PATH_23S: [0.00022, -0.0001],
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildStationsGeoJson(
  stations: Station[],
  favoriteIds: Set<string>,
  selectedStationId: string | null,
  activeLineFilter: readonly string[]
) {
  const hasFilter = activeLineFilter.length > 0;
  return {
    type: 'FeatureCollection' as const,
    features: stations.map((st) => {
      const matches =
        !hasFilter || st.routes.some((r) => routeMatchesFilter(r, activeLineFilter));
      const isPath = st.id.startsWith('PATH_');
      const isSelected = selectedStationId === st.id;
      const isFav = favoriteIds.has(st.id);
      const isHub = st.routes.length >= 3 || st.platforms.length > 1;
      const nudge = isPath ? STACKED_PATH_COORD_NUDGE[st.id] : undefined;
      const lon = nudge ? st.lon + nudge[0] : st.lon;
      const lat = nudge ? st.lat + nudge[1] : st.lat;
      return {
        type: 'Feature' as const,
        properties: {
          id: st.id,
          name: st.name,
          borough: st.borough,
          routesStr: st.routes.join(' '),
          isHub: isHub ? 1 : 0,
          isPath: isPath ? 1 : 0,
          isFav: isFav ? 1 : 0,
          isSelected: isSelected ? 1 : 0,
          matchesFilter: matches ? 1 : 0,
          sortKey: isSelected ? 0 : isFav ? 1 : isHub ? 2 : 3,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [lon, lat],
        },
      };
    }),
  };
}

function buildStationAreasGeoJson(
  staticData: StaticSubwayData,
  favoriteIds: Set<string>,
  selectedStationId: string | null,
  activeLineFilter: readonly string[]
) {
  const hasFilter = activeLineFilter.length > 0;
  const stationMap = new Map(staticData.stations.map((s) => [s.id, s]));
  const feats = staticData.stationAreas?.features ?? [];
  return {
    type: 'FeatureCollection' as const,
    features: feats.map((f) => {
      const ids =
        f.properties.stationIds && f.properties.stationIds.length > 0
          ? f.properties.stationIds
          : [f.properties.stationId];
      const primarySt = stationMap.get(f.properties.stationId);
      const matches =
        !hasFilter ||
        ids.some((id) =>
          Boolean(stationMap.get(id)?.routes.some((r) => routeMatchesFilter(r, activeLineFilter)))
        );
      const isSelected = Boolean(selectedStationId && ids.includes(selectedStationId));
      const isFav = ids.some((id) => favoriteIds.has(id));
      return {
        ...f,
        properties: {
          ...f.properties,
          routesStr: primarySt?.routes.join(' ') ?? '',
          centerLon: primarySt?.lon ?? 0,
          centerLat: primarySt?.lat ?? 0,
          isFav: isFav ? 1 : 0,
          isSelected: isSelected ? 1 : 0,
          matchesFilter: matches ? 1 : 0,
        },
      };
    }),
  };
}

function buildEntrancesGeoJson(
  staticData: StaticSubwayData,
  activeLineFilter: readonly string[]
) {
  const hasFilter = activeLineFilter.length > 0;
  const stationMap = new Map(staticData.stations.map((s) => [s.id, s]));
  const list = staticData.entrances ?? [];
  return {
    type: 'FeatureCollection' as const,
    features: list.map(([lon, lat, stationId, kind, label]) => {
      const st = stationMap.get(stationId);
      const matches =
        !hasFilter ||
        Boolean(st?.routes.some((r) => routeMatchesFilter(r, activeLineFilter)));
      const sprite =
        kind === 1 ? 'entrance-elevator' : kind === 2 ? 'entrance-exit' : 'entrance-entry';
      return {
        type: 'Feature' as const,
        properties: {
          stationId,
          stationName: st?.name ?? '',
          label,
          sprite,
          matchesFilter: matches ? 1 : 0,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [lon, lat],
        },
      };
    }),
  };
}

function buildTrainsGeoJson(
  trains: LiveTrain[],
  activeLineFilter: readonly string[],
  selectedTrainId: string | null,
  nowSec: number,
  staticData?: StaticSubwayData | null
) {
  const filtered =
    activeLineFilter.length > 0
      ? trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter))
      : trains;

  return {
    type: 'FeatureCollection' as const,
    features: filtered.map((t) => {
      const pose = interpolateTrainPose(t, nowSec, staticData);
      const spriteKey = ROUTE_COLORS[t.routeId] ? `train-${t.routeId}` : 'train-S';
      return {
        type: 'Feature' as const,
        properties: {
          tripId: t.tripId,
          routeId: t.routeId,
          destination: t.destination,
          status: t.status,
          sprite: spriteKey,
          bearing: pose.bearing,
          isSelected: selectedTrainId === t.tripId ? 1 : 0,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: pose.coords,
        },
      };
    }),
  };
}

/**
 * Projects `targetPt` onto the nearest segment of `coords` and returns the remaining
 * forward tail `[projectedPt, ...remaining]` so passed track trims away cleanly behind the train.
 */
function slicePolylineFromPoint(
  coords: [number, number][],
  targetPt: [number, number]
): [number, number][] {
  if (coords.length < 2) return coords;
  const cosLat = Math.cos((targetPt[1] * Math.PI) / 180);
  let bestSeg = 0;
  let bestT = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestProj: [number, number] = coords[0];

  for (let i = 0; i < coords.length - 1; i++) {
    const ax = coords[i][0] * cosLat;
    const ay = coords[i][1];
    const bx = coords[i + 1][0] * cosLat;
    const by = coords[i + 1][1];
    const px = targetPt[0] * cosLat;
    const py = targetPt[1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-14 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const projX = ax + dx * t;
    const projY = ay + dy * t;
    const distSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSeg = i;
      bestT = t;
      bestProj = [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t];
    }
  }

  // Only trim if the live position is reasonably close to this leg's track (~850m)
  if (Math.sqrt(bestDistSq) > 0.008) return coords;
  if (bestSeg === 0 && bestT < 0.02) return coords;
  const tail = coords.slice(bestSeg + 1);
  if (tail.length === 0) return [bestProj, coords[coords.length - 1]];
  return [bestProj, ...tail];
}

function buildActiveRouteGeoJson(
  activeRoute: DestinationOption | null | undefined,
  activeRouteDest: Station | null | undefined,
  walkPaths: ActiveNavWalkPaths | null | undefined,
  staticData: StaticSubwayData | null,
  userLocation: UserLocation | null,
  highlightedExit?: { lat: number; lon: number; label: string } | null,
  tripProgress?: TripProgressState | null
) {
  const lineFeatures: Array<{
    type: 'Feature';
    properties: { kind: 'walk' | 'ride'; color: string };
    geometry: { type: 'LineString'; coordinates: [number, number][] };
  }> = [];
  const waypointFeatures: Array<{
    type: 'Feature';
    properties: { role: 'board' | 'transfer' | 'arrive' | 'exit'; color: string };
    geometry: { type: 'Point'; coordinates: [number, number] };
  }> = [];
  const allCoords: [number, number][] = [];

  if (!activeRoute || !staticData) {
    return {
      lines: { type: 'FeatureCollection' as const, features: lineFeatures },
      waypoints: { type: 'FeatureCollection' as const, features: waypointFeatures },
      coords: allCoords,
    };
  }

  const stationMap = new Map(staticData.stations.map((s) => [s.id, s]));
  const stopsMap = staticData.stops;

  const resolveStopPoint = (
    parentStopId: string | undefined,
    stationId: string
  ): { id: string; lon: number; lat: number } | null => {
    if (parentStopId && stopsMap[parentStopId]) {
      const ps = stopsMap[parentStopId];
      return { id: parentStopId, lon: ps.lon, lat: ps.lat };
    }
    const st = stationMap.get(stationId);
    if (!st) return null;
    return { id: st.stopIds[0] ?? st.id, lon: st.lon, lat: st.lat };
  };

  // Pre-build every transit leg's exact platform-anchored polyline so transfers & walks connect seamlessly
  const builtLegs: Array<{
    leg: (typeof activeRoute.legs)[number];
    color: string;
    coords: [number, number][];
    startPt: [number, number] | null;
    endPt: [number, number] | null;
  }> = [];

  for (const leg of activeRoute.legs) {
    const color = ROUTE_COLORS[leg.routeId]?.bg ?? '#0062CF';
    const stopEntries =
      leg.stops && leg.stops.length >= 2
        ? leg.stops.map((s) => ({ parentStopId: s.parentStopId, stationId: s.stationId }))
        : [
            { parentStopId: leg.fromParentStopId, stationId: leg.fromStationId },
            { parentStopId: leg.toParentStopId, stationId: leg.toStationId },
          ];

    const legCoords: [number, number][] = [];
    for (let k = 0; k < stopEntries.length - 1; k++) {
      const pA = resolveStopPoint(stopEntries[k].parentStopId, stopEntries[k].stationId);
      const pB = resolveStopPoint(stopEntries[k + 1].parentStopId, stopEntries[k + 1].stationId);
      if (!pA || !pB) continue;
      const resolved = resolveTrackPolyline(
        pA.id,
        pB.id,
        pA.lon,
        pA.lat,
        pB.lon,
        pB.lat,
        staticData,
        leg.routeId
      );
      const segPts: [number, number][] = resolved
        ? resolved.reverse
          ? [...resolved.pts].reverse()
          : resolved.pts
        : [
            [pA.lon, pA.lat],
            [pB.lon, pB.lat],
          ];
      for (const pt of segPts) {
        if (
          legCoords.length === 0 ||
          legCoords[legCoords.length - 1][0] !== pt[0] ||
          legCoords[legCoords.length - 1][1] !== pt[1]
        ) {
          legCoords.push(pt);
        }
      }
    }

    const fallbackStart = resolveStopPoint(leg.fromParentStopId, leg.fromStationId);
    const fallbackEnd = resolveStopPoint(leg.toParentStopId, leg.toStationId);
    const startPt: [number, number] | null =
      legCoords[0] ?? (fallbackStart ? [fallbackStart.lon, fallbackStart.lat] : null);
    const endPt: [number, number] | null =
      legCoords[legCoords.length - 1] ?? (fallbackEnd ? [fallbackEnd.lon, fallbackEnd.lat] : null);

    builtLegs.push({ leg, color, coords: legCoords, startPt, endPt });
  }

  const boardedIdx = tripProgress?.boardedLegIndex ?? null;
  const completedIdx = tripProgress?.completedLegIndex ?? null;
  const hasStartedTransit = boardedIdx !== null || completedIdx !== null;

  // Initial walk from user location to first leg's boarding entrance/platform —
  // hidden once the rider has already boarded or completed the first leg!
  if (userLocation && !hasStartedTransit) {
    const startPt: [number, number] = [userLocation.lon, userLocation.lat];
    const originPt: [number, number] = builtLegs[0]?.startPt ?? [
      activeRoute.originStation.lon,
      activeRoute.originStation.lat,
    ];
    const walkCoords =
      walkPaths?.initial?.coords && walkPaths.initial.coords.length >= 2
        ? walkPaths.initial.coords
        : [startPt, originPt];
    lineFeatures.push({
      type: 'Feature',
      properties: { kind: 'walk', color: '#0062CF' },
      geometry: { type: 'LineString', coordinates: walkCoords },
    });
    for (const pt of walkCoords) allCoords.push(pt);
  }

  for (let i = 0; i < builtLegs.length; i++) {
    const { leg, color, coords: rawLegCoords, startPt, endPt } = builtLegs[i];
    const isCompletedLeg =
      (completedIdx !== null && i <= completedIdx) || (boardedIdx !== null && i < boardedIdx);
    const isRidingLeg = boardedIdx === i && !isCompletedLeg;

    // Draw this transit leg only if not yet completed
    if (!isCompletedLeg) {
      let drawCoords = rawLegCoords;
      if (isRidingLeg) {
        const anchorPt: [number, number] | null =
          tripProgress?.activeLegTrainCoords ??
          (userLocation && !userLocation.simulated ? [userLocation.lon, userLocation.lat] : null);
        if (anchorPt) {
          drawCoords = slicePolylineFromPoint(rawLegCoords, anchorPt);
        }
      }

      if (drawCoords.length >= 2) {
        lineFeatures.push({
          type: 'Feature',
          properties: { kind: 'ride', color },
          geometry: { type: 'LineString', coordinates: drawCoords },
        });
        for (const pt of drawCoords) allCoords.push(pt);
      }

      if (startPt && !isRidingLeg) {
        waypointFeatures.push({
          type: 'Feature',
          properties: { role: i === 0 ? 'board' : 'transfer', color },
          geometry: { type: 'Point', coordinates: startPt },
        });
        allCoords.push(startPt);
      }
    }

    // Transfer connector between Leg i's exit platform and Leg i+1's boarding platform
    if (i < builtLegs.length - 1) {
      const isTransferCompleted =
        (boardedIdx !== null && boardedIdx > i) || (completedIdx !== null && completedIdx > i);
      if (isTransferCompleted) continue;

      const nextBuilt = builtLegs[i + 1];
      const nextStartPt = nextBuilt.startPt;
      const isActiveTransferWalk = isCompletedLeg && !isTransferCompleted;

      if (endPt && nextStartPt) {
        const gapDeg = Math.hypot((nextStartPt[0] - endPt[0]) * 0.76, nextStartPt[1] - endPt[1]);
        const isDistinctPlatforms = gapDeg > 0.00022 || isActiveTransferWalk;
        if (isDistinctPlatforms) {
          const fallbackStart =
            isActiveTransferWalk && userLocation && !userLocation.simulated
              ? ([userLocation.lon, userLocation.lat] as [number, number])
              : endPt;
          const xferCoords =
            walkPaths?.transfers[i]?.coords && walkPaths.transfers[i].coords.length >= 2
              ? walkPaths.transfers[i].coords
              : [fallbackStart, nextStartPt];
          const isFreeUndergroundXfer =
            leg.toStationId === nextBuilt.leg.fromStationId ||
            Boolean(stationMap.get(leg.toStationId)?.inSystemTransfers?.includes(nextBuilt.leg.fromStationId));
          lineFeatures.push({
            type: 'Feature',
            properties: {
              kind: 'walk',
              color: isActiveTransferWalk || !isFreeUndergroundXfer ? '#0062CF' : '#475569',
            },
            geometry: { type: 'LineString', coordinates: xferCoords },
          });
          for (const pt of xferCoords) allCoords.push(pt);
        }
      }
      if (endPt && !isActiveTransferWalk) {
        waypointFeatures.push({
          type: 'Feature',
          properties: { role: 'transfer', color },
          geometry: { type: 'Point', coordinates: endPt },
        });
      }
    } else if (endPt) {
      if (
        activeRoute.alightStation &&
        activeRouteDest &&
        leg.toStationId !== activeRouteDest.id
      ) {
        if (!isCompletedLeg) {
          waypointFeatures.push({
            type: 'Feature',
            properties: { role: 'transfer', color },
            geometry: { type: 'Point', coordinates: endPt },
          });
          allCoords.push(endPt);
        }
        const finalStartFallback: [number, number] =
          isCompletedLeg && userLocation && !userLocation.simulated
            ? [userLocation.lon, userLocation.lat]
            : endPt;
        const finalWalkCoords =
          walkPaths?.final?.coords && walkPaths.final.coords.length >= 2
            ? walkPaths.final.coords
            : [finalStartFallback, [activeRouteDest.lon, activeRouteDest.lat] as [number, number]];
        lineFeatures.push({
          type: 'Feature',
          properties: { kind: 'walk', color: '#0062CF' },
          geometry: { type: 'LineString', coordinates: finalWalkCoords },
        });
        waypointFeatures.push({
          type: 'Feature',
          properties: { role: 'arrive', color: '#111318' },
          geometry: { type: 'Point', coordinates: [activeRouteDest.lon, activeRouteDest.lat] },
        });
        for (const pt of finalWalkCoords) allCoords.push(pt);
        allCoords.push([activeRouteDest.lon, activeRouteDest.lat]);
      } else {
        waypointFeatures.push({
          type: 'Feature',
          properties: { role: 'arrive', color: '#111318' },
          geometry: { type: 'Point', coordinates: endPt },
        });
        allCoords.push(endPt);
        if (highlightedExit) {
          const exPt: [number, number] = [highlightedExit.lon, highlightedExit.lat];
          if (Math.hypot(exPt[0] - endPt[0], exPt[1] - endPt[1]) > 0.0001) {
            lineFeatures.push({
              type: 'Feature',
              properties: { kind: 'walk', color: '#0062CF' },
              geometry: { type: 'LineString', coordinates: [endPt, exPt] },
            });
          }
          waypointFeatures.push({
            type: 'Feature',
            properties: { role: 'exit', color: '#0062CF' },
            geometry: { type: 'Point', coordinates: exPt },
          });
          allCoords.push(exPt);
        }
      }
    }
  }

  return {
    lines: { type: 'FeatureCollection' as const, features: lineFeatures },
    waypoints: { type: 'FeatureCollection' as const, features: waypointFeatures },
    coords: allCoords,
  };
}

export function SubwayMap({
  staticData,
  trains,
  selectedStationId,
  selectedTrainId,
  droppedPin,
  savedPinDestinations,
  activeRoute,
  activeRouteDest,
  activeRouteWalkPaths,
  activeRouteProgress,
  highlightedExit,
  fitRouteNonce,
  mobileBottomPadding,
  favoriteIds,
  activeLineFilter,
  userLocation,
  flyRequest,
  onSelectStation,
  onSelectTrain,
  onDropPin,
  onSelectSavedPin,
}: SubwayMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const droppedPinMarkerRef = useRef<maplibregl.Marker | null>(null);
  const savedPinMarkersRef = useRef<maplibregl.Marker[]>([]);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const mobileBottomPaddingRef = useRef<number>(mobileBottomPadding ?? 0);
  mobileBottomPaddingRef.current = mobileBottomPadding ?? 0;
  const [mapReady, setMapReady] = useState(false);

  const trainsRef = useRef<LiveTrain[]>(trains);
  trainsRef.current = trains;

  const staticDataRef = useRef<StaticSubwayData | null>(staticData);
  staticDataRef.current = staticData;

  const activeFilterRef = useRef<readonly string[]>(activeLineFilter);
  activeFilterRef.current = activeLineFilter;

  const selectedTrainIdRef = useRef<string | null>(selectedTrainId);
  selectedTrainIdRef.current = selectedTrainId;

  const onSelectStationRef = useRef(onSelectStation);
  onSelectStationRef.current = onSelectStation;

  const onSelectTrainRef = useRef(onSelectTrain);
  onSelectTrainRef.current = onSelectTrain;

  const onDropPinRef = useRef(onDropPin);
  onDropPinRef.current = onDropPin;

  const onSelectSavedPinRef = useRef(onSelectSavedPin);
  onSelectSavedPinRef.current = onSelectSavedPin;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: NYC_CENTER,
      zoom: 12.2,
      minZoom: 9.8,
      maxZoom: 17.5,
      maxBounds: [
        [-74.38, 40.44],
        [-73.58, 40.99],
      ],
      attributionControl: false,
    });

    map.on('load', () => {
      for (const routeId of Object.keys(ROUTE_COLORS)) {
        const key = `train-${routeId}`;
        if (!map.hasImage(key)) {
          map.addImage(key, createTrainSprite(routeId), { pixelRatio: 2 });
        }
      }
      if (!map.hasImage('train-arrow')) {
        map.addImage('train-arrow', createHeadingArrowSprite(), { pixelRatio: 2 });
      }
      for (const variant of ['default', 'fav', 'selected'] as const) {
        if (!map.hasImage(`mta-logo-${variant}`)) {
          map.addImage(`mta-logo-${variant}`, createMtaLogoSprite(variant), { pixelRatio: 2 });
        }
        if (!map.hasImage(`path-logo-${variant}`)) {
          map.addImage(`path-logo-${variant}`, createPathLogoSprite(variant), { pixelRatio: 2 });
        }
      }
      for (const kind of ['entry', 'elevator', 'exit'] as const) {
        const key = `entrance-${kind}`;
        if (!map.hasImage(key)) {
          map.addImage(key, createSubwayEntranceSprite(kind), { pixelRatio: 2 });
        }
      }

      map.addSource('station-areas', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-entrances', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('live-trains', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-stations', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('nav-route-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('nav-route-waypoints', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      // 1. Accurate OSM station-area footprints (fade in on zoom 13.0 -> 14.2; visual-only, connected across linked stations)
      map.addLayer({
        id: 'station-areas-fill',
        type: 'fill',
        source: 'station-areas',
        minzoom: 13.0,
        paint: {
          'fill-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#D98200',
            '#6B7280',
          ],
          'fill-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.0,
            0,
            14.2,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.05, ['==', ['get', 'isSelected'], 1], 0.26, 0.2],
            16,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.06, ['==', ['get', 'isSelected'], 1], 0.28, 0.22],
          ],
        },
      });

      // 1b. MTA station-area solid border
      map.addLayer({
        id: 'station-areas-outline-mta',
        type: 'line',
        source: 'station-areas',
        minzoom: 13.0,
        filter: ['!=', ['get', 'isPath'], 1],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#D98200',
            '#4B5563',
          ],
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.0,
            ['case', ['==', ['get', 'isSelected'], 1], 2.0, 1.4],
            14.5,
            ['case', ['==', ['get', 'isSelected'], 1], 2.5, 1.75],
            16,
            ['case', ['==', ['get', 'isSelected'], 1], 3.0, 2.1],
          ],
          'line-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.0,
            0,
            14.2,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.1, ['==', ['get', 'isSelected'], 1], 0.9, 0.62],
            16,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.12, ['==', ['get', 'isSelected'], 1], 0.92, 0.68],
          ],
        },
      });

      // 1c. PATH station-area dotted border (matches dotted PATH tracks)
      map.addLayer({
        id: 'station-areas-outline-path',
        type: 'line',
        source: 'station-areas',
        minzoom: 13.0,
        filter: ['==', ['get', 'isPath'], 1],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#D98200',
            '#1F2937',
          ],
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.0,
            ['case', ['==', ['get', 'isSelected'], 1], 2.2, 1.6],
            14.5,
            ['case', ['==', ['get', 'isSelected'], 1], 2.7, 2.0],
            16,
            ['case', ['==', ['get', 'isSelected'], 1], 3.2, 2.4],
          ],
          'line-dasharray': [0.5, 2.1],
          'line-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.0,
            0,
            14.2,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.12, ['==', ['get', 'isSelected'], 1], 0.95, 0.8],
            16,
            ['case', ['==', ['get', 'matchesFilter'], 0], 0.14, ['==', ['get', 'isSelected'], 1], 0.98, 0.85],
          ],
        },
      });

      // Parallel side-by-side track spacing (top-level zoom interpolate required by MapLibre GL spec)
      const offsetExpr: maplibregl.ExpressionSpecification = [
        'interpolate',
        ['linear'],
        ['zoom'],
        10,
        ['*', ['get', 'offsetSlot'], 2.7],
        13,
        ['*', ['get', 'offsetSlot'], 4.2],
        16,
        ['*', ['get', 'offsetSlot'], 5.8],
      ];

      // 2. MTA solid track lines
      map.addLayer({
        id: 'subway-lines-casing',
        type: 'line',
        source: 'subway-lines',
        filter: ['!=', ['get', 'system'], 'PATH'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.3, 13, 5.0, 16, 6.8],
          'line-offset': offsetExpr,
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.9, 0.14],
        },
      });

      map.addLayer({
        id: 'subway-lines-stroke',
        type: 'line',
        source: 'subway-lines',
        filter: ['!=', ['get', 'system'], 'PATH'],
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
          'line-sort-key': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0],
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.1, 13, 3.3, 16, 4.6],
          'line-offset': offsetExpr,
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.96, 0.14],
        },
      });

      // 3. PATH 4-color dotted track lines
      map.addLayer({
        id: 'path-lines-stroke',
        type: 'line',
        source: 'subway-lines',
        filter: ['==', ['get', 'system'], 'PATH'],
        layout: {
          'line-join': 'round',
          'line-cap': 'butt',
          'line-sort-key': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0],
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.4, 13, 3.6, 16, 5.0],
          'line-dasharray': [1.25, 1.2],
          'line-offset': offsetExpr,
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.98, 0.14],
        },
      });

      // 4. Subtle semi-transparent street-level subway entrance markers (visual only, fade in >= 13.8)
      map.addLayer({
        id: 'subway-entrances',
        type: 'symbol',
        source: 'subway-entrances',
        minzoom: 13.8,
        layout: {
          'icon-image': ['get', 'sprite'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.58, 15.5, 0.78, 17, 0.94],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.8,
            0,
            14.5,
            ['case', ['==', ['get', 'matchesFilter'], 1], 0.52, 0.12],
          ],
        },
      });

      // 4b. Active step-by-step navigation route highlight (walk dashed + highlighted transit legs + waypoints)
      map.addLayer({
        id: 'nav-route-walk',
        type: 'line',
        source: 'nav-route-lines',
        filter: ['==', ['get', 'kind'], 'walk'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.8, 14, 4.0, 16, 5.2],
          'line-dasharray': [0.5, 2.0],
          'line-opacity': 0.9,
        },
      });

      map.addLayer({
        id: 'nav-route-ride-casing',
        type: 'line',
        source: 'nav-route-lines',
        filter: ['==', ['get', 'kind'], 'ride'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7.5, 13, 10.0, 16, 12.5],
          'line-opacity': 0.96,
        },
      });

      map.addLayer({
        id: 'nav-route-ride-stroke',
        type: 'line',
        source: 'nav-route-lines',
        filter: ['==', ['get', 'kind'], 'ride'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 13, 6.2, 16, 8.0],
          'line-opacity': 1,
        },
      });

      map.addLayer({
        id: 'nav-route-waypoints',
        type: 'circle',
        source: 'nav-route-waypoints',
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', ['==', ['get', 'role'], 'exit'], 4.5, 5.5],
            14,
            ['case', ['==', ['get', 'role'], 'exit'], 6.5, 7.5],
            16,
            ['case', ['==', ['get', 'role'], 'exit'], 8.0, 9.0],
          ],
          'circle-color': [
            'case',
            ['==', ['get', 'role'], 'arrive'],
            '#111318',
            ['==', ['get', 'role'], 'exit'],
            '#0062CF',
            '#ffffff',
          ],
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'role'], 'arrive'],
            '#ffffff',
            ['==', ['get', 'role'], 'exit'],
            '#ffffff',
            ['get', 'color'],
          ],
          'circle-stroke-width': 3,
        },
      });

      // 4c. MTA & PATH station logos + adjacent station names (always visible & clickable, underneath live trains)
      map.addLayer({
        id: 'mta-station-logos',
        type: 'symbol',
        source: 'subway-stations',
        filter: ['!=', ['get', 'isPath'], 1],
        layout: {
          'symbol-sort-key': ['get', 'sortKey'],
          'icon-image': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            'mta-logo-selected',
            ['==', ['get', 'isFav'], 1],
            'mta-logo-fav',
            'mta-logo-default',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.46, 12.5, 0.64, 15, 0.78],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10, 13, 11.5, 15.5, 13],
          'text-variable-anchor': ['left', 'right'],
          'text-radial-offset': 1.05,
          'text-justify': 'auto',
          'text-max-width': 11,
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'icon-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.92, 0.2],
          'text-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#B45309',
            '#111318',
          ],
          'text-halo-color': 'rgba(255, 255, 255, 0.96)',
          'text-halo-width': 1.8,
          'text-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.96, 0.2],
        },
      });

      map.addLayer({
        id: 'path-station-logos',
        type: 'symbol',
        source: 'subway-stations',
        filter: ['==', ['get', 'isPath'], 1],
        layout: {
          'symbol-sort-key': ['get', 'sortKey'],
          'icon-image': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            'path-logo-selected',
            ['==', ['get', 'isFav'], 1],
            'path-logo-fav',
            'path-logo-default',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.46, 12.5, 0.64, 15, 0.78],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10, 13, 11.5, 15.5, 13],
          'text-variable-anchor': ['left', 'right'],
          'text-radial-offset': 1.35,
          'text-justify': 'auto',
          'text-max-width': 11,
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'icon-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.92, 0.2],
          'text-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#B45309',
            '#111318',
          ],
          'text-halo-color': 'rgba(255, 255, 255, 0.96)',
          'text-halo-width': 1.8,
          'text-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.96, 0.2],
        },
      });

      // 5. Live trains (rendered on top of clickable station logo + name labels)
      map.addLayer({
        id: 'live-trains-selected-ring',
        type: 'circle',
        source: 'live-trains',
        filter: ['==', ['get', 'isSelected'], 1],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 14, 13, 19, 16, 24],
          'circle-color': 'rgba(0, 98, 207, 0.22)',
          'circle-stroke-color': '#0062CF',
          'circle-stroke-width': 2.6,
          'circle-stroke-opacity': 0.95,
        },
      });

      map.addLayer({
        id: 'live-trains-arrows',
        type: 'symbol',
        source: 'live-trains',
        layout: {
          'icon-image': 'train-arrow',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.65, 13, 0.9, 16, 1.12],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      map.addLayer({
        id: 'live-trains-bullets',
        type: 'symbol',
        source: 'live-trains',
        layout: {
          'icon-image': ['get', 'sprite'],
          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', ['==', ['get', 'isSelected'], 1], 0.58, 0.46],
            12.5,
            ['case', ['==', ['get', 'isSelected'], 1], 0.8, 0.66],
            15,
            ['case', ['==', ['get', 'isSelected'], 1], 1.0, 0.84],
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      const hoverPopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 14,
      });
      popupRef.current = hoverPopup;

      const formatStationRoutes = (raw: string) =>
        raw
          .replace(/PATH_[A-Z_]+/g, 'PATH')
          .split(' ')
          .filter((v, i, arr) => v && arr.indexOf(v) === i)
          .join(' ');

      // Hover handler: live trains > station logo/name (areas & entrances are visual-only)
      map.on('mousemove', (e) => {
        const trainHits = map.queryRenderedFeatures(e.point, {
          layers: ['live-trains-bullets'],
        });
        if (trainHits.length > 0) {
          map.getCanvas().style.cursor = 'pointer';
          const feat = trainHits[0];
          if (feat.geometry.type === 'Point') {
            const coords = feat.geometry.coordinates as [number, number];
            const routeId = String(feat.properties?.routeId || '');
            const label = ROUTE_COLORS[routeId]?.label ?? routeId;
            const dest = String(feat.properties?.destination || '');
            const st = String(feat.properties?.status || '');
            const statusText =
              st === 'STOPPED_AT' ? 'At station' : st === 'INCOMING_AT' ? 'Approaching' : 'In transit';
            hoverPopup
              .setLngLat(coords)
              .setHTML(
                `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
                  <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(label)} &rarr; ${escapeHtml(dest)}</div>
                  <div style="font-size:11px;color:#5a616e;margin-top:2px;">${statusText}</div>
                </div>`
              )
              .addTo(map);
          }
          return;
        }

        const logoHits = map.queryRenderedFeatures(e.point, {
          layers: ['path-station-logos', 'mta-station-logos'],
        });
        if (logoHits.length > 0) {
          map.getCanvas().style.cursor = 'pointer';
          const feat = logoHits[0];
          const name = String(feat.properties?.name || '');
          const routesStr = formatStationRoutes(String(feat.properties?.routesStr || ''));
          const coords =
            feat.geometry.type === 'Point'
              ? (feat.geometry.coordinates as [number, number])
              : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);
          hoverPopup
            .setLngLat(coords)
            .setHTML(
              `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
                <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(name)}</div>
                <div style="font-size:11px;color:#5a616e;margin-top:2px;">Lines: ${escapeHtml(routesStr)}</div>
              </div>`
            )
            .addTo(map);
          return;
        }

        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      });

      map.getCanvas().addEventListener('mouseleave', () => {
        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      });

      // Click handler: live trains > station logo/name (areas are visual-only)
      map.on('click', (e) => {
        if (Date.now() < suppressClickUntilRef.current) return;

        const trainHits = map.queryRenderedFeatures(e.point, {
          layers: ['live-trains-bullets'],
        });
        if (trainHits.length > 0) {
          const tripId = String(trainHits[0].properties?.tripId || '');
          const matched = trainsRef.current.find((t) => t.tripId === tripId);
          if (matched) {
            onSelectTrainRef.current(matched);
            return;
          }
        }

        const zoom = map.getZoom();
        const pad = zoom < 13.0 ? 4 : 2;
        const logoHits = map.queryRenderedFeatures(
          [
            [e.point.x - pad, e.point.y - pad],
            [e.point.x + pad, e.point.y + pad],
          ],
          { layers: ['path-station-logos', 'mta-station-logos'] }
        );
        if (logoHits.length > 0) {
          const stationId = String(logoHits[0].properties?.id || '');
          if (stationId) {
            onSelectTrainRef.current(null);
            onSelectStationRef.current(stationId);
            return;
          }
        }

        onSelectTrainRef.current(null);
      });

      setMapReady(true);
    });

    // Press-and-hold anywhere on the map (touch or mouse, ~480ms without dragging) to drop a destination pin
    const canvas = map.getCanvas();
    let holdTimer: number | null = null;
    let holdStartX = 0;
    let holdStartY = 0;

    const cancelHold = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    const startHold = (clientX: number, clientY: number) => {
      cancelHold();
      holdStartX = clientX;
      holdStartY = clientY;
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        if (!onDropPinRef.current) return;
        const rect = canvas.getBoundingClientRect();
        const relX = holdStartX - rect.left;
        const relY = holdStartY - rect.top;
        const lngLat = map.unproject([relX, relY]);
        suppressClickUntilRef.current = Date.now() + 450;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(18);
          } catch {
            // ignore
          }
        }
        onDropPinRef.current({ lat: lngLat.lat, lon: lngLat.lng });
      }, 420);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      startHold(e.clientX, e.clientY);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (holdTimer === null) return;
      if (Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY) > 8) {
        cancelHold();
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        cancelHold();
        return;
      }
      startHold(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (holdTimer === null) return;
      if (e.touches.length !== 1) {
        cancelHold();
        return;
      }
      if (Math.hypot(e.touches[0].clientX - holdStartX, e.touches[0].clientY - holdStartY) > 10) {
        cancelHold();
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      if (Date.now() < suppressClickUntilRef.current) {
        e.preventDefault();
      }
    };

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', cancelHold);
    canvas.addEventListener('mouseleave', cancelHold);
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: true });
    canvas.addEventListener('touchend', cancelHold);
    canvas.addEventListener('touchcancel', cancelHold);
    canvas.addEventListener('contextmenu', onContextMenu);
    map.on('dragstart', cancelHold);
    map.on('zoomstart', cancelHold);

    mapRef.current = map;

    return () => {
      cancelHold();
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', cancelHold);
      canvas.removeEventListener('mouseleave', cancelHold);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', cancelHold);
      canvas.removeEventListener('touchcancel', cancelHold);
      canvas.removeEventListener('contextmenu', onContextMenu);
      userMarkerRef.current?.remove();
      droppedPinMarkerRef.current?.remove();
      for (const m of savedPinMarkersRef.current) m.remove();
      savedPinMarkersRef.current = [];
      popupRef.current?.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update subway track lines and street-level subway entrances
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const src = mapRef.current.getSource('subway-lines') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData({
        type: 'FeatureCollection',
        features: staticData.lines.features.map((f) => {
          const featureRoutes = f.properties.routes ?? [f.properties.routeId];
          const matches = featureRoutes.some((r) => routeMatchesFilter(r, activeLineFilter));
          return {
            ...f,
            properties: {
              ...f.properties,
              matchesFilter: matches ? 1 : 0,
            },
          };
        }),
      });
    }

    const entSrc = mapRef.current.getSource('subway-entrances') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (entSrc) {
      entSrc.setData(buildEntrancesGeoJson(staticData, activeLineFilter));
    }
  }, [mapReady, staticData, activeLineFilter]);

  // Update station logos and grey station area footprints
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const stationSrc = mapRef.current.getSource('subway-stations') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (stationSrc) {
      stationSrc.setData(
        buildStationsGeoJson(
          staticData.stations,
          favoriteIds,
          selectedStationId,
          activeLineFilter
        )
      );
    }

    const areaSrc = mapRef.current.getSource('station-areas') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (areaSrc) {
      areaSrc.setData(
        buildStationAreasGeoJson(staticData, favoriteIds, selectedStationId, activeLineFilter)
      );
    }
  }, [mapReady, staticData, favoriteIds, selectedStationId, activeLineFilter]);

  // Update live trains immediately on data change AND interpolate smoothly every 1s
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const updateTrainsLayer = () => {
      const src = mapRef.current?.getSource('live-trains') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(
        buildTrainsGeoJson(
          trainsRef.current,
          activeFilterRef.current,
          selectedTrainIdRef.current,
          Date.now() / 1000,
          staticDataRef.current
        )
      );
    };

    updateTrainsLayer();
    const timer = window.setInterval(updateTrainsLayer, 1000);
    return () => window.clearInterval(timer);
  }, [mapReady, trains, activeLineFilter, selectedTrainId, staticData]);

  // Render pulsing blue User Current Location marker
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    if (!userLocation) {
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      return;
    }

    if (!userMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'user-location-marker';
      el.setAttribute('aria-label', 'Your current location');
      el.innerHTML = `<div class="user-location-pulse"></div><div class="user-location-dot"></div>`;
      userMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([userLocation.lon, userLocation.lat])
        .addTo(mapRef.current);
    } else {
      userMarkerRef.current.setLngLat([userLocation.lon, userLocation.lat]);
    }
  }, [mapReady, userLocation]);

  // Render active Dropped Pin marker (from press-and-hold or inspecting a pinned destination)
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    if (!droppedPin) {
      droppedPinMarkerRef.current?.remove();
      droppedPinMarkerRef.current = null;
      return;
    }

    if (!droppedPinMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'dropped-pin-marker';
      el.setAttribute('aria-label', droppedPin.label || 'Pinned location');
      el.innerHTML = `<div class="dropped-pin-body"><div class="dropped-pin-teardrop"><div class="dropped-pin-dot"></div></div><div class="dropped-pin-shadow"></div></div>`;
      droppedPinMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([droppedPin.lon, droppedPin.lat])
        .addTo(mapRef.current);
    } else {
      droppedPinMarkerRef.current.setLngLat([droppedPin.lon, droppedPin.lat]);
    }
  }, [mapReady, droppedPin]);

  // Render clickable icon-only map markers for saved non-station pinned destinations
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    for (const m of savedPinMarkersRef.current) m.remove();
    savedPinMarkersRef.current = [];

    const iconSvg = (icon: SavedDestination['icon']): string => {
      switch (icon) {
        case 'home':
          return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
        case 'work':
          return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/></svg>';
        case 'gym':
          return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.4 14.4 9.6 9.6"/><path d="M18.657 21.485a2 2 0 1 1-2.829-2.828l-1.767 1.768a2 2 0 1 1-2.829-2.829l6.364-6.364a2 2 0 1 1 2.829 2.829l-1.768 1.767a2 2 0 1 1 2.828 2.829z"/><path d="m21.5 21.5-1.4-1.4"/><path d="M3.9 3.9 2.5 2.5"/><path d="M6.404 12.768a2 2 0 1 1-2.829-2.829l1.768-1.767a2 2 0 1 1-2.828-2.829l2.828-2.828a2 2 0 1 1 2.829 2.828l1.767-1.768a2 2 0 1 1 2.829 2.829z"/></svg>';
        case 'school':
          return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></svg>';
        case 'pin':
        default:
          return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>';
      }
    };

    const list = savedPinDestinations ?? [];
    for (const dest of list) {
      if (!dest.pin) continue;
      // Keep the MapLibre marker root element free of CSS transitions/transforms so
      // panning and zooming update its position immediately with zero lag.
      const wrap = document.createElement('div');
      wrap.className = 'saved-pin-marker-wrap';

      const el = document.createElement('button');
      el.type = 'button';
      el.className = `saved-pin-marker ${dest.icon}`;
      el.title = `${dest.label} (${dest.pin.label})`;
      el.setAttribute('aria-label', `${dest.label}: ${dest.pin.label}`);
      el.innerHTML = iconSvg(dest.icon);
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onSelectSavedPinRef.current?.(dest);
      });
      wrap.appendChild(el);

      const marker = new maplibregl.Marker({ element: wrap, anchor: 'center' })
        .setLngLat([dest.pin.lon, dest.pin.lat])
        .addTo(mapRef.current);
      savedPinMarkersRef.current.push(marker);
    }

    return () => {
      for (const m of savedPinMarkersRef.current) m.remove();
      savedPinMarkersRef.current = [];
    };
  }, [mapReady, savedPinDestinations]);

  // Render highlighted active navigation route & fit map bounds once per opened route
  const lastFittedRouteRef = useRef<DestinationOption | null>(null);
  const lastFitNonceRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const lineSrc = mapRef.current.getSource('nav-route-lines') as
      | maplibregl.GeoJSONSource
      | undefined;
    const wpSrc = mapRef.current.getSource('nav-route-waypoints') as
      | maplibregl.GeoJSONSource
      | undefined;

    const built = buildActiveRouteGeoJson(
      activeRoute,
      activeRouteDest,
      activeRouteWalkPaths,
      staticData,
      userLocation,
      highlightedExit,
      activeRouteProgress
    );
    lineSrc?.setData(built.lines);
    wpSrc?.setData(built.waypoints);

    if (!activeRoute) {
      lastFittedRouteRef.current = null;
      lastFitNonceRef.current = undefined;
      return;
    }

    const shouldFit =
      lastFittedRouteRef.current !== activeRoute ||
      (fitRouteNonce !== undefined && lastFitNonceRef.current !== fitRouteNonce);

    if (shouldFit && built.coords.length >= 2) {
      lastFittedRouteRef.current = activeRoute;
      lastFitNonceRef.current = fitRouteNonce;
      const bounds = new maplibregl.LngLatBounds();
      for (const pt of built.coords) {
        bounds.extend(pt);
      }
      const isDesktop = window.innerWidth > 780;
      const safeMobileBottom = Math.min(
        Math.round(window.innerHeight * 0.62),
        Math.max(40, mobileBottomPaddingRef.current + 28)
      );
      mapRef.current.fitBounds(bounds, {
        padding: isDesktop
          ? { left: 456, right: 64, top: 96, bottom: 56 }
          : { left: 36, right: 36, top: 84, bottom: safeMobileBottom },
        maxZoom: 15.0,
        duration: 750,
        essential: true,
      });
    }
  }, [
    mapReady,
    activeRoute,
    activeRouteDest,
    activeRouteWalkPaths,
    activeRouteProgress,
    highlightedExit,
    fitRouteNonce,
    staticData,
    userLocation,
  ]);

  // Handle smooth flyTo requests (deduplicated by nonce so changing activeRoute/selection never replays a stale flyTo)
  const lastFlyNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!mapReady || !mapRef.current || !flyRequest) return;
    if (lastFlyNonceRef.current === flyRequest.nonce) return;
    lastFlyNonceRef.current = flyRequest.nonce;
    const isDesktop = window.innerWidth > 780;
    const safeMobileBottom = Math.min(
      Math.round(window.innerHeight * 0.62),
      Math.max(40, mobileBottomPaddingRef.current + 20)
    );
    mapRef.current.flyTo({
      center: [flyRequest.lon, flyRequest.lat],
      zoom: flyRequest.zoom ?? Math.max(mapRef.current.getZoom(), 14.2),
      ...(flyRequest.bearing !== undefined ? { bearing: flyRequest.bearing } : {}),
      ...(flyRequest.pitch !== undefined ? { pitch: flyRequest.pitch } : {}),
      padding:
        isDesktop && !flyRequest.noSidebarPadding && (selectedStationId || droppedPin || activeRoute)
          ? { left: 420, right: 32, top: 80, bottom: 32 }
          : !isDesktop && (selectedStationId || droppedPin || activeRoute)
            ? {
                left: 20,
                right: 20,
                top: 76,
                bottom: flyRequest.noSidebarPadding ? 140 : safeMobileBottom,
              }
            : { left: 20, right: 20, top: 80, bottom: 96 },
      duration: 700,
      essential: true,
    });
  }, [mapReady, flyRequest, selectedStationId, droppedPin, activeRoute]);

  return (
    <div
      ref={containerRef}
      id="subway-map"
      className="map-viewport"
      aria-label="Interactive NYC Subway Live Map"
    />
  );
}
