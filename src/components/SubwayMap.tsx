import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LiveTrain, Station, StaticSubwayData } from '../types';
import {
  createHeadingArrowSprite,
  createPathStopTriangleSprite,
  createTrainSprite,
  interpolateTrainPose,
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
  favoriteIds: Set<string>;
  activeLineFilter: string | null;
  userLocation: UserLocation | null;
  flyRequest: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  onSelectStation: (stationId: string) => void;
  onSelectTrain: (train: LiveTrain | null) => void;
}

const NYC_CENTER: [number, number] = [-73.9845, 40.742];

/**
 * Screen-space sprite offsets (pre icon-size scaling) for PATH stations that are
 * co-located with or very close to MTA stations, placing the PATH white triangle
 * cleanly side-by-side on the PATH dotted-track side of the MTA white circle.
 */
const PATH_OVERLAP_OFFSETS: Record<string, [number, number]> = {
  PATH_14S: [22, 12], // SE of 14 St / 6 Av (F/M) onto PATH dotted tracks
  PATH_23S: [20, 11], // SE of 23 St (F/M) onto PATH dotted tracks
  PATH_33S: [14, 8], // SE of 34 St-Herald Sq onto PATH dotted tracks
  PATH_WTC: [-12, -5], // WNW of WTC Cortlandt onto PATH WTC terminal side
};

function interpolateStops(z: number, stops: ReadonlyArray<readonly [number, number]>): number {
  if (z <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, v1] = stops[i - 1];
    const [z2, v2] = stops[i];
    if (z <= z2) {
      const t = (z - z1) / (z2 - z1);
      return v1 + t * (v2 - v1);
    }
  }
  return stops[stops.length - 1][1];
}

function getPathTriangleIconSize(zoom: number): number {
  return interpolateStops(zoom, [
    [10, 0.45],
    [13, 0.68],
    [16, 0.94],
  ]);
}

function getTrainBulletRadiusPx(zoom: number): number {
  const iconSize = interpolateStops(zoom, [
    [10, 0.46],
    [12.5, 0.66],
    [15, 0.84],
  ]);
  // 64px canvas @ pixelRatio 2 -> circle radius (22 + 3.5 border) = 12.75 CSS px at icon-size 1
  return 12.75 * iconSize;
}

function getMtaStationRadiusPx(zoom: number, isHub: boolean): number {
  const r = isHub
    ? interpolateStops(zoom, [
        [10, 3.3],
        [13, 5.4],
        [16, 7.8],
      ])
    : interpolateStops(zoom, [
        [10, 2.2],
        [13, 4.0],
        [16, 6.0],
      ]);
  const stroke = interpolateStops(zoom, [
    [10, 1.2],
    [13, 1.9],
    [16, 2.3],
  ]);
  return r + stroke * 0.8;
}

function getPathStationRadiusPx(zoom: number): number {
  // Triangle half-width 18.5 canvas px @ pixelRatio 2 = ~9.8 CSS px with stroke at icon-size 1
  return 9.8 * getPathTriangleIconSize(zoom);
}

function buildStationPlatformsGeoJson(
  stations: Station[],
  favoriteIds: Set<string>,
  selectedStationId: string | null,
  activeLineFilter: string | null
) {
  const features: Array<{
    type: 'Feature';
    properties: {
      id: string;
      name: string;
      borough: string;
      routesStr: string;
      isHub: number;
      isPath: number;
      isFav: number;
      isSelected: number;
      matchesFilter: number;
      iconOffset: [number, number];
    };
    geometry: { type: 'Point'; coordinates: [number, number] };
  }> = [];

  for (const st of stations) {
    const matches =
      !activeLineFilter || st.routes.some((r) => routeMatchesFilter(r, activeLineFilter));
    const isPath = st.id.startsWith('PATH_');
    const props = {
      id: st.id,
      name: st.name,
      borough: st.borough,
      routesStr: st.routes.join(' '),
      isHub: st.routes.length >= 3 || st.platforms.length > 1 ? 1 : 0,
      isPath: isPath ? 1 : 0,
      isFav: favoriteIds.has(st.id) ? 1 : 0,
      isSelected: selectedStationId === st.id ? 1 : 0,
      matchesFilter: matches ? 1 : 0,
      iconOffset: isPath ? PATH_OVERLAP_OFFSETS[st.id] ?? [0, 0] : ([0, 0] as [number, number]),
    };

    const pts = st.platforms && st.platforms.length > 0 ? st.platforms : [{ lat: st.lat, lon: st.lon }];
    for (const p of pts) {
      features.push({
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'Point',
          coordinates: [p.lon, p.lat],
        },
      });
    }
  }

  return { type: 'FeatureCollection' as const, features };
}

function buildStationLabelsGeoJson(
  stations: Station[],
  favoriteIds: Set<string>,
  selectedStationId: string | null,
  activeLineFilter: string | null
) {
  return {
    type: 'FeatureCollection' as const,
    features: stations.map((st) => {
      const matches =
        !activeLineFilter || st.routes.some((r) => routeMatchesFilter(r, activeLineFilter));
      return {
        type: 'Feature' as const,
        properties: {
          id: st.id,
          name: st.name,
          isHub: st.routes.length >= 3 || st.platforms.length > 1 ? 1 : 0,
          isFav: favoriteIds.has(st.id) ? 1 : 0,
          isSelected: selectedStationId === st.id ? 1 : 0,
          matchesFilter: matches ? 1 : 0,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [st.lon, st.lat],
        },
      };
    }),
  };
}

interface ScreenCircle {
  x: number;
  y: number;
  r: number;
}

function buildTrainsGeoJson(
  trains: LiveTrain[],
  activeLineFilter: string | null,
  selectedTrainId: string | null,
  nowSec: number,
  staticData?: StaticSubwayData | null,
  map?: maplibregl.Map | null
) {
  const filtered = activeLineFilter
    ? trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter))
    : trains;

  if (!map || !staticData) {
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

  const zoom = map.getZoom();
  const mapBearing = map.getBearing();
  const trainR = getTrainBulletRadiusPx(zoom);
  const pathIconSize = getPathTriangleIconSize(zoom);
  const pathR = getPathStationRadiusPx(zoom);
  const hubR = getMtaStationRadiusPx(zoom, true);
  const regularR = getMtaStationRadiusPx(zoom, false);
  const stationGap = 2.8;
  const trainGap = 2.0;
  const trainClearDist = trainR * 2 + trainGap;

  // Project all station platform markers (including offset PATH triangles) into screen space
  const stationCircles: ScreenCircle[] = [];
  for (const st of staticData.stations) {
    const isPath = st.id.startsWith('PATH_');
    const isHub = st.routes.length >= 3 || st.platforms.length > 1;
    const r = isPath ? pathR : isHub ? hubR : regularR;
    const off = isPath ? PATH_OVERLAP_OFFSETS[st.id] : undefined;
    const pts = st.platforms && st.platforms.length > 0 ? st.platforms : [{ lat: st.lat, lon: st.lon }];
    for (const p of pts) {
      const proj = map.project([p.lon, p.lat]);
      stationCircles.push({
        x: proj.x + (off ? off[0] * pathIconSize : 0),
        y: proj.y + (off ? off[1] * pathIconSize : 0),
        r,
      });
    }
  }

  // Spatial bucket grid (cell size 48px) for O(1) neighbor lookups
  const CELL = 48;
  const stationGrid = new Map<string, ScreenCircle[]>();
  const addToGrid = (grid: Map<string, ScreenCircle[]>, c: ScreenCircle) => {
    const gx = Math.floor(c.x / CELL);
    const gy = Math.floor(c.y / CELL);
    const key = `${gx},${gy}`;
    let arr = grid.get(key);
    if (!arr) {
      arr = [];
      grid.set(key, arr);
    }
    arr.push(c);
  };
  for (const sc of stationCircles) addToGrid(stationGrid, sc);

  const queryNearby = (grid: Map<string, ScreenCircle[]>, x: number, y: number): ScreenCircle[] => {
    const gx = Math.floor(x / CELL);
    const gy = Math.floor(y / CELL);
    const out: ScreenCircle[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get(`${gx + dx},${gy + dy}`);
        if (arr) {
          for (let i = 0; i < arr.length; i++) out.push(arr[i]);
        }
      }
    }
    return out;
  };

  // Deterministic ordering so trains at the same station never swap slots between ticks
  const ordered = [...filtered].sort((a, b) => {
    if (a.tripId === selectedTrainId) return -1;
    if (b.tripId === selectedTrainId) return 1;
    return a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0;
  });

  const placedTrainGrid = new Map<string, ScreenCircle[]>();

  const evalOverlap = (cx: number, cy: number): { stationPen: number; trainPen: number } => {
    let stationPen = 0;
    for (const sc of queryNearby(stationGrid, cx, cy)) {
      const minD = trainR + sc.r + stationGap;
      const d = Math.hypot(cx - sc.x, cy - sc.y);
      if (d < minD) stationPen += minD - d;
    }
    let trainPen = 0;
    for (const tc of queryNearby(placedTrainGrid, cx, cy)) {
      const d = Math.hypot(cx - tc.x, cy - tc.y);
      if (d < trainClearDist) trainPen += trainClearDist - d;
    }
    return { stationPen, trainPen };
  };

  const features = ordered.map((t) => {
    const pose = interpolateTrainPose(t, nowSec, staticData);
    const spriteKey = ROUTE_COLORS[t.routeId] ? `train-${t.routeId}` : 'train-S';
    const rawPt = map.project(pose.coords);
    let finalX = rawPt.x;
    let finalY = rawPt.y;

    const baseOverlap = evalOverlap(rawPt.x, rawPt.y);

    if (baseOverlap.stationPen > 0.2 || baseOverlap.trainPen > 0.2) {
      // Travel-aligned unit vectors in screen pixels (+fx/+fy = forward, +rx/+ry = right-hand side)
      const rad = ((pose.bearing - mapBearing) * Math.PI) / 180;
      const fx = Math.sin(rad);
      const fy = -Math.cos(rad);
      const rx = Math.cos(rad);
      const ry = Math.sin(rad);

      // Find closest overlapping station to compute smooth semicircular side-by-side clearance
      let nearestSt: ScreenCircle | null = null;
      let nearestStDist = Number.POSITIVE_INFINITY;
      for (const sc of queryNearby(stationGrid, rawPt.x, rawPt.y)) {
        const minD = trainR + sc.r + stationGap;
        const d = Math.hypot(rawPt.x - sc.x, rawPt.y - sc.y);
        if (d < minD && d < nearestStDist) {
          nearestStDist = d;
          nearestSt = sc;
        }
      }

      const fullSide = nearestSt ? trainR + nearestSt.r + stationGap + 0.5 : trainClearDist * 0.72;
      let smoothSide = fullSide;
      if (nearestSt && t.status !== 'STOPPED_AT') {
        const along = (rawPt.x - nearestSt.x) * fx + (rawPt.y - nearestSt.y) * fy;
        const clearR = trainR + nearestSt.r + stationGap + 0.5;
        if (Math.abs(along) < clearR) {
          smoothSide = Math.sqrt(clearR * clearR - along * along);
        }
      }

      const step = trainClearDist;
      const candidates: Array<[number, number]> = [];
      const pushLocal = (side: number, fwd: number) => {
        candidates.push([rawPt.x + rx * side + fx * fwd, rawPt.y + ry * side + fy * fwd]);
      };

      if (nearestSt) {
        // 1. Right-hand side of travel (smooth arc around station dot), then left-hand side
        pushLocal(smoothSide, 0);
        pushLocal(-smoothSide, 0);
        // 2. Full side-by-side right/left (needed if smoothSide grazed an adjacent station)
        if (Math.abs(fullSide - smoothSide) > 1.5) {
          pushLocal(fullSide, 0);
          pushLocal(-fullSide, 0);
        }
        // 3. Staggered along platform for multiple trains at the same hub
        pushLocal(fullSide, step * 0.85);
        pushLocal(fullSide, -step * 0.85);
        pushLocal(-fullSide, step * 0.85);
        pushLocal(-fullSide, -step * 0.85);
        // 4. Second lane side-by-side if hub has 3+ trains simultaneously
        pushLocal(fullSide + step, 0);
        pushLocal(-(fullSide + step), 0);
        pushLocal(fullSide + step, step * 0.85);
        pushLocal(fullSide + step, -step * 0.85);
        pushLocal(-(fullSide + step), step * 0.85);
        pushLocal(-(fullSide + step), -step * 0.85);
      } else {
        // Mid-block train-train overlap: step gently side-by-side perpendicular to track
        const halfSide = trainClearDist * 0.58;
        pushLocal(halfSide, 0);
        pushLocal(-halfSide, 0);
        pushLocal(trainClearDist, 0);
        pushLocal(-trainClearDist, 0);
        pushLocal(halfSide, step * 0.8);
        pushLocal(-halfSide, -step * 0.8);
      }

      let bestX = rawPt.x;
      let bestY = rawPt.y;
      let bestScore = baseOverlap.stationPen * 4 + baseOverlap.trainPen;

      for (const [cx, cy] of candidates) {
        const ov = evalOverlap(cx, cy);
        if (ov.stationPen <= 0.1 && ov.trainPen <= 0.1) {
          bestX = cx;
          bestY = cy;
          bestScore = 0;
          break;
        }
        // Strongly prioritize keeping stations uncovered, with small preference for staying close
        const shiftDist = Math.hypot(cx - rawPt.x, cy - rawPt.y);
        const score = ov.stationPen * 4 + ov.trainPen + shiftDist * 0.04;
        if (score < bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = cy;
        }
      }

      finalX = bestX;
      finalY = bestY;
    }

    addToGrid(placedTrainGrid, { x: finalX, y: finalY, r: trainR });

    const finalLngLat =
      finalX === rawPt.x && finalY === rawPt.y
        ? pose.coords
        : (() => {
            const u = map.unproject([finalX, finalY]);
            return [u.lng, u.lat] as [number, number];
          })();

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
        coordinates: finalLngLat,
      },
    };
  });

  return {
    type: 'FeatureCollection' as const,
    features,
  };
}

export function SubwayMap({
  staticData,
  trains,
  selectedStationId,
  selectedTrainId,
  favoriteIds,
  activeLineFilter,
  userLocation,
  flyRequest,
  onSelectStation,
  onSelectTrain,
}: SubwayMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const trainsRef = useRef<LiveTrain[]>(trains);
  trainsRef.current = trains;

  const staticDataRef = useRef<StaticSubwayData | null>(staticData);
  staticDataRef.current = staticData;

  const activeFilterRef = useRef<string | null>(activeLineFilter);
  activeFilterRef.current = activeLineFilter;

  const selectedTrainIdRef = useRef<string | null>(selectedTrainId);
  selectedTrainIdRef.current = selectedTrainId;

  const onSelectStationRef = useRef(onSelectStation);
  onSelectStationRef.current = onSelectStation;

  const onSelectTrainRef = useRef(onSelectTrain);
  onSelectTrainRef.current = onSelectTrain;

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
      attributionControl: { compact: true },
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
        const key = `path-stop-${variant}`;
        if (!map.hasImage(key)) {
          map.addImage(key, createPathStopTriangleSprite(variant), { pixelRatio: 2 });
        }
      }

      map.addSource('subway-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('transfer-connectors', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-stations', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-station-labels', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('live-trains', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      // Parallel side-by-side spacing (top-level zoom interpolate required by MapLibre GL spec)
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

      // 1. MTA solid track line white casing (offset to match parallel lanes)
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

      // 2. MTA solid colored trunk lines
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

      // 2b. PATH dotted track white backing halo for crisp visibility over streets & water
      map.addLayer({
        id: 'path-lines-casing',
        type: 'line',
        source: 'subway-lines',
        filter: ['==', ['get', 'system'], 'PATH'],
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.8, 13, 5.4, 16, 7.2],
          'line-offset': offsetExpr,
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.85, 0.12],
        },
      });

      // 2c. PATH official 4-color dotted tracks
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

      // 3. Google-Maps-style white transfer connector bars linking combined multi-platform complexes
      map.addLayer({
        id: 'transfer-connectors-casing',
        type: 'line',
        source: 'transfer-connectors',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#111318',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5.5, 13, 8.5, 16, 12],
          'line-opacity': 0.9,
        },
      });

      map.addLayer({
        id: 'transfer-connectors-core',
        type: 'line',
        source: 'transfer-connectors',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.2, 13, 5.2, 16, 8.0],
        },
      });

      // 4. Favorite station gold highlight halo (MTA dots; PATH triangles bake halo into sprite)
      map.addLayer({
        id: 'stations-fav-halo',
        type: 'circle',
        source: 'subway-stations',
        filter: ['all', ['!=', ['get', 'isPath'], 1], ['==', ['get', 'isFav'], 1]],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 13, 9.5, 16, 13],
          'circle-color': 'rgba(245, 166, 35, 0.28)',
          'circle-stroke-color': '#D98200',
          'circle-stroke-width': 2,
        },
      });

      // 5. Selected station vibrant blue ring (MTA dots; PATH triangles bake halo into sprite)
      map.addLayer({
        id: 'stations-selected-ring',
        type: 'circle',
        source: 'subway-stations',
        filter: ['all', ['!=', ['get', 'isPath'], 1], ['==', ['get', 'isSelected'], 1]],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 9, 13, 13, 16, 17],
          'circle-color': 'rgba(0, 98, 207, 0.18)',
          'circle-stroke-color': '#0062CF',
          'circle-stroke-width': 2.5,
        },
      });

      // 6. MTA station platform dots (white circle with charcoal outline)
      map.addLayer({
        id: 'stations-dots',
        type: 'circle',
        source: 'subway-stations',
        filter: ['!=', ['get', 'isPath'], 1],
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', ['==', ['get', 'isHub'], 1], 3.3, 2.2],
            13,
            ['case', ['==', ['get', 'isHub'], 1], 5.4, 4.0],
            16,
            ['case', ['==', ['get', 'isHub'], 1], 7.8, 6.0],
          ],
          'circle-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#0062CF',
            ['==', ['get', 'isFav'], 1],
            '#FFF5E0',
            '#FFFFFF',
          ],
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            '#FFFFFF',
            ['==', ['get', 'isFav'], 1],
            '#D98200',
            '#111318',
          ],
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 13, 1.9, 16, 2.3],
          'circle-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0.24],
          'circle-stroke-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0.24],
        },
      });

      // 6b. PATH station markers (white triangle with charcoal outline; offset side-by-side at shared MTA hubs)
      map.addLayer({
        id: 'path-station-triangles',
        type: 'symbol',
        source: 'subway-stations',
        filter: ['==', ['get', 'isPath'], 1],
        layout: {
          'icon-image': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            'path-stop-selected',
            ['==', ['get', 'isFav'], 1],
            'path-stop-fav',
            'path-stop-default',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.45, 13, 0.68, 16, 0.94],
          'icon-offset': ['get', 'iconOffset'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0.28],
        },
      });

      // 7. Station labels (one clean label per unified complex)
      map.addLayer({
        id: 'stations-labels',
        type: 'symbol',
        source: 'subway-station-labels',
        minzoom: 11.4,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 14, 12.5],
          'text-offset': [0, 1.2],
          'text-anchor': 'top',
          'text-max-width': 12,
          'text-optional': true,
        },
        paint: {
          'text-color': '#111318',
          'text-halo-color': 'rgba(255, 255, 255, 0.94)',
          'text-halo-width': 1.6,
          'text-opacity': [
            'case',
            ['any', ['==', ['get', 'isSelected'], 1], ['==', ['get', 'isFav'], 1]],
            1,
            ['==', ['get', 'matchesFilter'], 0],
            0,
            ['step', ['zoom'], ['case', ['==', ['get', 'isHub'], 1], 0.92, 0], 13.0, 0.94],
          ],
        },
      });

      // 8. Live train directional heading arrows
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

      // 9. Live train circular MTA route bullets
      map.addLayer({
        id: 'live-trains-bullets',
        type: 'symbol',
        source: 'live-trains',
        layout: {
          'icon-image': ['get', 'sprite'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.46, 12.5, 0.66, 15, 0.84],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      const hoverPopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 12,
      });
      popupRef.current = hoverPopup;

      map.on('mouseenter', 'live-trains-bullets', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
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
              <div style="font-weight:700;font-size:12.5px;color:#111318;">${label} &rarr; ${dest}</div>
              <div style="font-size:11px;color:#5a616e;margin-top:2px;">${statusText}</div>
            </div>`
          )
          .addTo(map);
      });
      map.on('mouseleave', 'live-trains-bullets', () => {
        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      });

      const handleStationEnter = (e: maplibregl.MapLayerMouseEvent) => {
        map.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const rawCoords = feat.geometry.coordinates as [number, number];
        const stId = String(feat.properties?.id || '');
        const off = PATH_OVERLAP_OFFSETS[stId];
        let popupCoords = rawCoords;
        if (off) {
          const p = map.project(rawCoords);
          const s = getPathTriangleIconSize(map.getZoom());
          const u = map.unproject([p.x + off[0] * s, p.y + off[1] * s]);
          popupCoords = [u.lng, u.lat];
        }
        const name = String(feat.properties?.name || '');
        const routesStr = String(feat.properties?.routesStr || '')
          .replace(/PATH_[A-Z]+/g, 'PATH')
          .split(' ')
          .filter((v, i, arr) => arr.indexOf(v) === i)
          .join(' ');
        hoverPopup
          .setLngLat(popupCoords)
          .setHTML(
            `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
              <div style="font-weight:700;font-size:12.5px;color:#111318;">${name}</div>
              <div style="font-size:11px;color:#5a616e;margin-top:2px;">Lines: ${routesStr}</div>
            </div>`
          )
          .addTo(map);
      };

      const handleStationLeave = () => {
        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      };

      map.on('mouseenter', 'stations-dots', handleStationEnter);
      map.on('mouseleave', 'stations-dots', handleStationLeave);
      map.on('mouseenter', 'path-station-triangles', handleStationEnter);
      map.on('mouseleave', 'path-station-triangles', handleStationLeave);

      map.on('mouseenter', 'transfer-connectors-casing', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'transfer-connectors-casing', () => {
        map.getCanvas().style.cursor = '';
      });

      const featureCenterDist = (feat: maplibregl.MapGeoJSONFeature, pt: maplibregl.Point): number => {
        if (feat.geometry.type !== 'Point') return 999;
        const coords = feat.geometry.coordinates as [number, number];
        const proj = map.project(coords);
        const stId = String(feat.properties?.id || '');
        const off = feat.layer.id === 'path-station-triangles' ? PATH_OVERLAP_OFFSETS[stId] : undefined;
        const s = off ? getPathTriangleIconSize(map.getZoom()) : 0;
        return Math.hypot(pt.x - (proj.x + (off ? off[0] * s : 0)), pt.y - (proj.y + (off ? off[1] * s : 0)));
      };

      const STATION_CLICK_LAYERS = [
        'path-station-triangles',
        'stations-dots',
        'stations-fav-halo',
        'transfer-connectors-casing',
      ];

      // Click handler: cleanly resolve side-by-side stations and trains by closest rendered center
      map.on('click', (e) => {
        const stationHits = map.queryRenderedFeatures(e.point, {
          layers: STATION_CLICK_LAYERS,
        });
        const trainHits = map.queryRenderedFeatures(e.point, {
          layers: ['live-trains-bullets'],
        });

        const pickStation = (hits: maplibregl.MapGeoJSONFeature[]) => {
          const sorted = [...hits].sort(
            (a, b) => featureCenterDist(a, e.point) - featureCenterDist(b, e.point)
          );
          const props = sorted[0]?.properties;
          const stationId = String(props?.id || props?.stationId || '');
          if (stationId) {
            onSelectTrainRef.current(null);
            onSelectStationRef.current(stationId);
            return true;
          }
          return false;
        };

        const pickTrain = (hits: maplibregl.MapGeoJSONFeature[]) => {
          const sorted = [...hits].sort(
            (a, b) => featureCenterDist(a, e.point) - featureCenterDist(b, e.point)
          );
          const tripId = String(sorted[0]?.properties?.tripId || '');
          const matched = trainsRef.current.find((t) => t.tripId === tripId);
          if (matched) {
            onSelectTrainRef.current(matched);
            return true;
          }
          return false;
        };

        if (stationHits.length > 0 && trainHits.length > 0) {
          const stDist = Math.min(...stationHits.map((h) => featureCenterDist(h, e.point)));
          const trDist = Math.min(...trainHits.map((h) => featureCenterDist(h, e.point)));
          // Give stations a slight tie-breaker edge when edges graze
          if (stDist <= trDist + 2) {
            if (pickStation(stationHits)) return;
          }
          if (pickTrain(trainHits)) return;
          if (pickStation(stationHits)) return;
        } else if (stationHits.length > 0) {
          if (pickStation(stationHits)) return;
        } else if (trainHits.length > 0) {
          if (pickTrain(trainHits)) return;
        }

        // Gentle +-5px touch tolerance for tapping small station circles/triangles on mobile
        const pad = 5;
        const bbox: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - pad, e.point.y - pad],
          [e.point.x + pad, e.point.y + pad],
        ];
        const nearStations = map.queryRenderedFeatures(bbox, { layers: STATION_CLICK_LAYERS });
        if (nearStations.length > 0 && pickStation(nearStations)) return;
        const nearTrains = map.queryRenderedFeatures(bbox, { layers: ['live-trains-bullets'] });
        if (nearTrains.length > 0 && pickTrain(nearTrains)) return;

        onSelectTrainRef.current(null);
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      userMarkerRef.current?.remove();
      popupRef.current?.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update static subway track lines & transfer connector bars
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

    const connSrc = mapRef.current.getSource('transfer-connectors') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (connSrc && staticData.connectors) {
      connSrc.setData(staticData.connectors);
    }
  }, [mapReady, staticData, activeLineFilter]);

  // Update station platform dots and unified complex labels
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const dotSrc = mapRef.current.getSource('subway-stations') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (dotSrc) {
      dotSrc.setData(
        buildStationPlatformsGeoJson(
          staticData.stations,
          favoriteIds,
          selectedStationId,
          activeLineFilter
        )
      );
    }
    const labelSrc = mapRef.current.getSource('subway-station-labels') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (labelSrc) {
      labelSrc.setData(
        buildStationLabelsGeoJson(
          staticData.stations,
          favoriteIds,
          selectedStationId,
          activeLineFilter
        )
      );
    }
  }, [mapReady, staticData, favoriteIds, selectedStationId, activeLineFilter]);

  // Update live trains immediately on data change, smoothly every 1s, and on zoom/rotate so side-by-side clearance adapts
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    let rafId: number | null = null;

    const updateTrainsLayer = () => {
      const src = map.getSource('live-trains') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(
        buildTrainsGeoJson(
          trainsRef.current,
          activeFilterRef.current,
          selectedTrainIdRef.current,
          Date.now() / 1000,
          staticDataRef.current,
          map
        )
      );
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateTrainsLayer();
      });
    };

    updateTrainsLayer();
    const timer = window.setInterval(updateTrainsLayer, 1000);
    map.on('zoom', scheduleUpdate);
    map.on('rotate', scheduleUpdate);
    return () => {
      window.clearInterval(timer);
      map.off('zoom', scheduleUpdate);
      map.off('rotate', scheduleUpdate);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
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

  // Handle smooth flyTo requests
  useEffect(() => {
    if (!mapReady || !mapRef.current || !flyRequest) return;
    const isDesktop = window.innerWidth > 780;
    mapRef.current.flyTo({
      center: [flyRequest.lon, flyRequest.lat],
      zoom: flyRequest.zoom ?? Math.max(mapRef.current.getZoom(), 14.2),
      padding: isDesktop && selectedStationId
        ? { left: 420, right: 32, top: 80, bottom: 32 }
        : { left: 20, right: 20, top: 80, bottom: 80 },
      duration: 700,
      essential: true,
    });
  }, [mapReady, flyRequest, selectedStationId]);

  return (
    <div
      ref={containerRef}
      id="subway-map"
      className="map-viewport"
      aria-label="Interactive NYC Subway Live Map"
    />
  );
}
