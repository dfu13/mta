import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LiveTrain, Station, StaticSubwayData } from '../types';
import {
  BUBBLE_GAP_CANVAS_PX,
  BUBBLE_SLOT_CANVAS_PX,
  createHeadingArrowSprite,
  createOverlapBubbleSprite,
  createPathStopTriangleSprite,
  createTrainSprite,
  interpolateTrainPose,
  type OverlapBubbleVisualItem,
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

// Pure real-world geographic distance thresholds (meters), completely independent of map zoom
const PATH_MTA_MERGE_METERS = 105; // groups co-located PATH+MTA hubs (14 St, 23 St, 33 St/Herald Sq, WTC)
const TRAIN_STATION_MERGE_METERS = 65; // groups trains at or right beside a station platform
const TRAIN_TRAIN_MERGE_METERS = 65; // groups trains physically right next to each other on track

const NYC_COS_LAT = Math.cos((40.74 * Math.PI) / 180);
const METERS_PER_DEG_LAT = 111_320;
const METERS_PER_DEG_LON = METERS_PER_DEG_LAT * NYC_COS_LAT;

function geoDistMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * METERS_PER_DEG_LON;
  const dy = (lat2 - lat1) * METERS_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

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

function getBubbleIconSize(zoom: number): number {
  return interpolateStops(zoom, [
    [10, 0.5],
    [13, 0.72],
    [16, 0.94],
  ]);
}

type BubbleSlotItem =
  | { kind: 'station'; station: Station }
  | { kind: 'train'; train: LiveTrain }
  | { kind: 'more'; count: number; allStations: Station[]; allTrains: LiveTrain[] };

interface BubbleMeta {
  id: string;
  coords: [number, number];
  slots: BubbleSlotItem[];
  allStations: Station[];
  allTrains: LiveTrain[];
}

interface BuiltScene {
  stationsGeoJson: {
    type: 'FeatureCollection';
    features: Array<{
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
        inBubble: number;
      };
      geometry: { type: 'Point'; coordinates: [number, number] };
    }>;
  };
  trainsGeoJson: {
    type: 'FeatureCollection';
    features: Array<{
      type: 'Feature';
      properties: {
        tripId: string;
        routeId: string;
        destination: string;
        status: string;
        sprite: string;
        bearing: number;
        isSelected: number;
        inBubble: number;
      };
      geometry: { type: 'Point'; coordinates: [number, number] };
    }>;
  };
  bubblesGeoJson: {
    type: 'FeatureCollection';
    features: Array<{
      type: 'Feature';
      properties: {
        bubbleId: string;
        sprite: string;
        slotCount: number;
      };
      geometry: { type: 'Point'; coordinates: [number, number] };
    }>;
  };
  bubblesById: Map<string, BubbleMeta>;
  spriteSpecs: Map<
    string,
    { items: OverlapBubbleVisualItem[]; highlight: 'default' | 'fav' | 'selected' }
  >;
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

function buildMapEntitiesScene(
  staticData: StaticSubwayData,
  trains: LiveTrain[],
  favoriteIds: Set<string>,
  selectedStationId: string | null,
  selectedTrainId: string | null,
  activeLineFilter: string | null,
  nowSec: number
): BuiltScene {
  // 1. Enumerate all station platform nodes
  interface PlatformNode {
    idx: number;
    station: Station;
    lon: number;
    lat: number;
    isPath: boolean;
    matchesFilter: boolean;
    clusterId: number;
  }

  const platforms: PlatformNode[] = [];
  for (const st of staticData.stations) {
    const matches =
      !activeLineFilter || st.routes.some((r) => routeMatchesFilter(r, activeLineFilter));
    const isPath = st.id.startsWith('PATH_');
    const pts = st.platforms && st.platforms.length > 0 ? st.platforms : [{ lat: st.lat, lon: st.lon }];
    for (const p of pts) {
      platforms.push({
        idx: platforms.length,
        station: st,
        lon: p.lon,
        lat: p.lat,
        isPath,
        matchesFilter: matches,
        clusterId: -1,
      });
    }
  }

  interface Cluster {
    id: number;
    platformIndices: number[];
    trainIndices: number[];
    anchorLon: number;
    anchorLat: number;
  }

  const clusters: Cluster[] = [];

  // 2. Group physically co-located PATH + MTA station platforms (within PATH_MTA_MERGE_METERS)
  const mtaPlatforms = platforms.filter((p) => !p.isPath && p.matchesFilter);
  const pathPlatforms = platforms.filter((p) => p.isPath && p.matchesFilter);

  for (const pp of pathPlatforms) {
    let bestMta: PlatformNode | null = null;
    let bestDist = PATH_MTA_MERGE_METERS;
    for (const mp of mtaPlatforms) {
      if (mp.clusterId !== -1) continue;
      const d = geoDistMeters(pp.lon, pp.lat, mp.lon, mp.lat);
      if (d <= bestDist) {
        bestDist = d;
        bestMta = mp;
      }
    }
    if (bestMta) {
      const cid = clusters.length;
      pp.clusterId = cid;
      bestMta.clusterId = cid;
      clusters.push({
        id: cid,
        platformIndices: [bestMta.idx, pp.idx],
        trainIndices: [],
        anchorLon: (bestMta.lon + pp.lon) / 2,
        anchorLat: (bestMta.lat + pp.lat) / 2,
      });
    }
  }

  // 3. Evaluate all visible live trains (deterministic order so slots never flicker)
  const visibleTrains = (
    activeLineFilter
      ? trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter))
      : trains
  ).sort((a, b) => {
    if (a.tripId === selectedTrainId) return -1;
    if (b.tripId === selectedTrainId) return 1;
    return a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0;
  });

  const trainPoses = visibleTrains.map((t) => interpolateTrainPose(t, nowSec, staticData));
  const activePlatforms = platforms.filter((p) => p.matchesFilter);

  // Spatial bucket grid (150m cells) for fast geographic proximity lookups
  const CELL_LAT = 150 / METERS_PER_DEG_LAT;
  const CELL_LON = 150 / METERS_PER_DEG_LON;
  const platGrid = new Map<string, PlatformNode[]>();
  for (const p of activePlatforms) {
    const key = `${Math.floor(p.lon / CELL_LON)},${Math.floor(p.lat / CELL_LAT)}`;
    let arr = platGrid.get(key);
    if (!arr) {
      arr = [];
      platGrid.set(key, arr);
    }
    arr.push(p);
  }

  // Track train-only clusters separately for mid-block train-train overlaps
  const trainOnlyClusters: Cluster[] = [];
  const trainClusterId = new Array<number>(visibleTrains.length).fill(-1);

  for (let ti = 0; ti < visibleTrains.length; ti++) {
    const t = visibleTrains[ti];
    const [tlon, tlat] = trainPoses[ti].coords;

    // 3a. Check if train is at or within TRAIN_STATION_MERGE_METERS of a station platform
    const gx = Math.floor(tlon / CELL_LON);
    const gy = Math.floor(tlat / CELL_LAT);
    let bestPlat: PlatformNode | null = null;
    let bestPlatDist = t.status === 'STOPPED_AT' ? Math.max(TRAIN_STATION_MERGE_METERS, 90) : TRAIN_STATION_MERGE_METERS;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = platGrid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const p of bucket) {
          const d = geoDistMeters(tlon, tlat, p.lon, p.lat);
          if (d <= bestPlatDist) {
            bestPlatDist = d;
            bestPlat = p;
          }
        }
      }
    }

    if (bestPlat) {
      if (bestPlat.clusterId === -1) {
        const cid = clusters.length;
        bestPlat.clusterId = cid;
        clusters.push({
          id: cid,
          platformIndices: [bestPlat.idx],
          trainIndices: [ti],
          anchorLon: bestPlat.lon,
          anchorLat: bestPlat.lat,
        });
        trainClusterId[ti] = cid;
      } else {
        clusters[bestPlat.clusterId].trainIndices.push(ti);
        trainClusterId[ti] = bestPlat.clusterId;
      }
      continue;
    }

    // 3b. Otherwise check if within TRAIN_TRAIN_MERGE_METERS of another mid-block train
    let joined: Cluster | null = null;
    let bestTrainDist = TRAIN_TRAIN_MERGE_METERS;
    for (const tc of trainOnlyClusters) {
      const d = geoDistMeters(tlon, tlat, tc.anchorLon, tc.anchorLat);
      if (d <= bestTrainDist) {
        bestTrainDist = d;
        joined = tc;
      }
    }

    if (joined) {
      joined.trainIndices.push(ti);
      const count = joined.trainIndices.length;
      joined.anchorLon += (tlon - joined.anchorLon) / count;
      joined.anchorLat += (tlat - joined.anchorLat) / count;
      trainClusterId[ti] = joined.id;
    } else {
      const cid = clusters.length;
      const cl: Cluster = {
        id: cid,
        platformIndices: [],
        trainIndices: [ti],
        anchorLon: tlon,
        anchorLat: tlat,
      };
      clusters.push(cl);
      trainOnlyClusters.push(cl);
      trainClusterId[ti] = cid;
    }
  }

  // 4. Materialize bubbles for every cluster containing >= 2 icons
  const platformInBubble = new Uint8Array(platforms.length);
  const trainInBubble = new Uint8Array(visibleTrains.length);
  const bubblesById = new Map<string, BubbleMeta>();
  const spriteSpecs = new Map<
    string,
    { items: OverlapBubbleVisualItem[]; highlight: 'default' | 'fav' | 'selected' }
  >();
  const bubbleFeatures: BuiltScene['bubblesGeoJson']['features'] = [];

  for (const cl of clusters) {
    const uniqueStations: Station[] = [];
    const seenStIds = new Set<string>();
    for (const pIdx of cl.platformIndices) {
      const st = platforms[pIdx].station;
      if (!seenStIds.has(st.id)) {
        seenStIds.add(st.id);
        uniqueStations.push(st);
      }
    }
    // Order MTA station circle first, then PATH station triangle
    uniqueStations.sort((a, b) => {
      const ap = a.id.startsWith('PATH_') ? 1 : 0;
      const bp = b.id.startsWith('PATH_') ? 1 : 0;
      return ap - bp;
    });

    const clTrains = cl.trainIndices.map((idx) => visibleTrains[idx]);
    const totalItems = uniqueStations.length + clTrains.length;
    if (totalItems < 2) continue;

    for (const pIdx of cl.platformIndices) platformInBubble[pIdx] = 1;
    for (const tIdx of cl.trainIndices) trainInBubble[tIdx] = 1;

    // Keep pills compact: stations first + up to 2 train bullets (or 1 + "+N" if 2 stations + multiple trains)
    const maxTrainsShown = uniqueStations.length >= 2 ? 1 : 2;
    const slots: BubbleSlotItem[] = [];
    const visualItems: OverlapBubbleVisualItem[] = [];
    let hasSelected = false;
    let hasFav = false;

    for (const st of uniqueStations) {
      const isSel = selectedStationId === st.id;
      const isFav = favoriteIds.has(st.id);
      if (isSel) hasSelected = true;
      if (isFav) hasFav = true;
      const state: 'default' | 'fav' | 'selected' = isSel ? 'selected' : isFav ? 'fav' : 'default';
      slots.push({ kind: 'station', station: st });
      visualItems.push({ kind: st.id.startsWith('PATH_') ? 'path' : 'mta', state });
    }

    const overflow = clTrains.length > maxTrainsShown;
    const shownTrains = overflow ? clTrains.slice(0, maxTrainsShown) : clTrains;
    for (const tr of shownTrains) {
      const isSel = selectedTrainId === tr.tripId;
      if (isSel) hasSelected = true;
      slots.push({ kind: 'train', train: tr });
      visualItems.push({ kind: 'train', routeId: tr.routeId, selected: isSel });
    }

    if (overflow) {
      const hiddenCount = clTrains.length - shownTrains.length;
      slots.push({
        kind: 'more',
        count: hiddenCount,
        allStations: uniqueStations,
        allTrains: clTrains,
      });
      visualItems.push({ kind: 'more', count: hiddenCount });
    }

    const highlight: 'default' | 'fav' | 'selected' = hasSelected
      ? 'selected'
      : hasFav
        ? 'fav'
        : 'default';

    const spriteKey =
      `pill|${highlight}|` +
      visualItems
        .map((vi) =>
          vi.kind === 'mta' || vi.kind === 'path'
            ? `${vi.kind}:${vi.state}`
            : vi.kind === 'train'
              ? `tr:${vi.routeId}${vi.selected ? ':s' : ''}`
              : `more:${vi.count}`
        )
        .join('|');

    if (!spriteSpecs.has(spriteKey)) {
      spriteSpecs.set(spriteKey, { items: visualItems, highlight });
    }

    const bubbleId =
      uniqueStations.length > 0
        ? `st:${uniqueStations.map((s) => s.id).join('+')}@p${cl.platformIndices[0]}`
        : `tr:${clTrains.map((t) => t.tripId).join('+')}`;
    const coords: [number, number] = [cl.anchorLon, cl.anchorLat];
    bubblesById.set(bubbleId, {
      id: bubbleId,
      coords,
      slots,
      allStations: uniqueStations,
      allTrains: clTrains,
    });

    bubbleFeatures.push({
      type: 'Feature',
      properties: {
        bubbleId,
        sprite: spriteKey,
        slotCount: slots.length,
      },
      geometry: {
        type: 'Point',
        coordinates: coords,
      },
    });
  }

  // 5. Build un-bubbled station & train GeoJSONs
  const stationFeatures = platforms.map((p) => {
    const st = p.station;
    return {
      type: 'Feature' as const,
      properties: {
        id: st.id,
        name: st.name,
        borough: st.borough,
        routesStr: st.routes.join(' '),
        isHub: st.routes.length >= 3 || st.platforms.length > 1 ? 1 : 0,
        isPath: p.isPath ? 1 : 0,
        isFav: favoriteIds.has(st.id) ? 1 : 0,
        isSelected: selectedStationId === st.id ? 1 : 0,
        matchesFilter: p.matchesFilter ? 1 : 0,
        inBubble: platformInBubble[p.idx],
      },
      geometry: {
        type: 'Point' as const,
        coordinates: [p.lon, p.lat] as [number, number],
      },
    };
  });

  const trainFeatures = visibleTrains.map((t, idx) => {
    const pose = trainPoses[idx];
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
        inBubble: trainInBubble[idx],
      },
      geometry: {
        type: 'Point' as const,
        coordinates: pose.coords,
      },
    };
  });

  return {
    stationsGeoJson: { type: 'FeatureCollection', features: stationFeatures },
    trainsGeoJson: { type: 'FeatureCollection', features: trainFeatures },
    bubblesGeoJson: { type: 'FeatureCollection', features: bubbleFeatures },
    bubblesById,
    spriteSpecs,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatStationRoutesTooltip(routes: string[]): string {
  return routes
    .map((r) => (r.startsWith('PATH') ? 'PATH' : r))
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join(' ');
}

function formatTrainStatusTooltip(status: string): string {
  if (status === 'STOPPED_AT') return 'At station';
  if (status === 'INCOMING_AT') return 'Approaching';
  return 'In transit';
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
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);
  const pickerPopupRef = useRef<maplibregl.Popup | null>(null);
  const bubblesByIdRef = useRef<Map<string, BubbleMeta>>(new Map());
  const registeredBubbleSpritesRef = useRef<Set<string>>(new Set());
  const [mapReady, setMapReady] = useState(false);

  const trainsRef = useRef<LiveTrain[]>(trains);
  trainsRef.current = trains;

  const staticDataRef = useRef<StaticSubwayData | null>(staticData);
  staticDataRef.current = staticData;

  const favoriteIdsRef = useRef<Set<string>>(favoriteIds);
  favoriteIdsRef.current = favoriteIds;

  const selectedStationIdRef = useRef<string | null>(selectedStationId);
  selectedStationIdRef.current = selectedStationId;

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
      map.addSource('overlap-bubbles', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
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

      // 1. MTA solid track line white casing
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

      // 2b. PATH dotted track white halo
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

      // 4. Favorite station gold highlight halo (standalone non-bubbled stations)
      map.addLayer({
        id: 'stations-fav-halo',
        type: 'circle',
        source: 'subway-stations',
        filter: ['all', ['==', ['get', 'isFav'], 1], ['!=', ['get', 'inBubble'], 1]],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 13, 9.5, 16, 13],
          'circle-color': 'rgba(245, 166, 35, 0.28)',
          'circle-stroke-color': '#D98200',
          'circle-stroke-width': 2,
        },
      });

      // 5. Selected station vibrant blue ring (standalone non-bubbled stations)
      map.addLayer({
        id: 'stations-selected-ring',
        type: 'circle',
        source: 'subway-stations',
        filter: ['all', ['==', ['get', 'isSelected'], 1], ['!=', ['get', 'inBubble'], 1]],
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
        filter: ['all', ['!=', ['get', 'isPath'], 1], ['!=', ['get', 'inBubble'], 1]],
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

      // 6b. PATH station markers (white triangle with charcoal outline)
      map.addLayer({
        id: 'path-station-triangles',
        type: 'symbol',
        source: 'subway-stations',
        filter: ['all', ['==', ['get', 'isPath'], 1], ['!=', ['get', 'inBubble'], 1]],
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

      // 8. Standalone live train directional heading arrows
      map.addLayer({
        id: 'live-trains-arrows',
        type: 'symbol',
        source: 'live-trains',
        filter: ['!=', ['get', 'inBubble'], 1],
        layout: {
          'icon-image': 'train-arrow',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.65, 13, 0.9, 16, 1.12],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // 9. Standalone live train circular route bullets
      map.addLayer({
        id: 'live-trains-bullets',
        type: 'symbol',
        source: 'live-trains',
        filter: ['!=', ['get', 'inBubble'], 1],
        layout: {
          'icon-image': ['get', 'sprite'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.46, 12.5, 0.66, 15, 0.84],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // 10. Compact oval bubbles grouping physically co-located icons (PATH+MTA, train+station, train+train)
      map.addLayer({
        id: 'overlap-bubbles',
        type: 'symbol',
        source: 'overlap-bubbles',
        layout: {
          'icon-image': ['get', 'sprite'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 13, 0.72, 16, 0.94],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      const hoverPopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 14,
      });
      hoverPopupRef.current = hoverPopup;

      const pickerPopup = new maplibregl.Popup({
        closeButton: true,
        closeOnClick: true,
        offset: 16,
        maxWidth: '250px',
      });
      pickerPopupRef.current = pickerPopup;

      const resolveBubbleSlot = (
        bubble: BubbleMeta,
        point: maplibregl.Point
      ): BubbleSlotItem => {
        const center = map.project(bubble.coords);
        const iconSize = getBubbleIconSize(map.getZoom());
        const slotPitchPx = ((BUBBLE_SLOT_CANVAS_PX + BUBBLE_GAP_CANVAS_PX) / 2) * iconSize;
        const n = bubble.slots.length;
        const rel = (point.x - center.x) / Math.max(slotPitchPx, 1) + (n - 1) / 2;
        const idx = Math.max(0, Math.min(n - 1, Math.round(rel)));
        return bubble.slots[idx];
      };

      const renderSlotTooltipHtml = (slot: BubbleSlotItem): string => {
        if (slot.kind === 'station') {
          return `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
            <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(slot.station.name)}</div>
            <div style="font-size:11px;color:#5a616e;margin-top:2px;">Lines: ${escapeHtml(
              formatStationRoutesTooltip(slot.station.routes)
            )}</div>
          </div>`;
        }
        if (slot.kind === 'train') {
          const label = ROUTE_COLORS[slot.train.routeId]?.label ?? slot.train.routeId;
          return `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
            <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(label)} &rarr; ${escapeHtml(slot.train.destination)}</div>
            <div style="font-size:11px;color:#5a616e;margin-top:2px;">${formatTrainStatusTooltip(slot.train.status)}</div>
          </div>`;
        }
        return `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
          <div style="font-weight:700;font-size:12.5px;color:#111318;">+${slot.count} more ${slot.count === 1 ? 'train' : 'trains'}</div>
          <div style="font-size:11px;color:#5a616e;margin-top:2px;">Click to pick</div>
        </div>`;
      };

      const openBubblePicker = (bubble: BubbleMeta) => {
        hoverPopup.remove();
        const wrap = document.createElement('div');
        wrap.style.fontFamily = "'Plus Jakarta Sans', sans-serif";
        wrap.style.minWidth = '180px';
        wrap.style.display = 'flex';
        wrap.style.flexDirection = 'column';
        wrap.style.gap = '4px';
        wrap.style.padding = '2px 0';

        for (const st of bubble.allStations) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.style.cssText =
            'display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:5px 7px;border:none;border-radius:8px;background:#f5f7fa;cursor:pointer;font-family:inherit;';
          const marker = st.id.startsWith('PATH_')
            ? '<span style="font-size:13px;line-height:1;">&#9651;</span>'
            : '<span style="display:inline-block;width:10px;height:10px;border-radius:999px;background:#fff;border:2px solid #111318;flex-shrink:0;"></span>';
          btn.innerHTML = `${marker}<span style="font-size:12px;font-weight:700;color:#111318;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(st.name)}</span>`;
          btn.onclick = () => {
            pickerPopup.remove();
            onSelectTrainRef.current(null);
            onSelectStationRef.current(st.id);
          };
          wrap.appendChild(btn);
        }

        for (const tr of bubble.allTrains) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.style.cssText =
            'display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:5px 7px;border:none;border-radius:8px;background:transparent;cursor:pointer;font-family:inherit;';
          const style = ROUTE_COLORS[tr.routeId] ?? { bg: '#7C858C', fg: '#FFFFFF', label: tr.routeId };
          btn.innerHTML = `<span style="display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 3px;border-radius:999px;background:${style.bg};color:${style.fg};font-size:${style.label.length > 2 ? 8 : 11}px;font-weight:800;flex-shrink:0;">${escapeHtml(style.label)}</span><span style="font-size:12px;font-weight:600;color:#111318;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(tr.destination)}</span>`;
          btn.onclick = () => {
            pickerPopup.remove();
            onSelectTrainRef.current(tr);
          };
          wrap.appendChild(btn);
        }

        pickerPopup.setLngLat(bubble.coords).setDOMContent(wrap).addTo(map);
      };

      // Hover over oval bubbles: update tooltip smoothly as cursor moves across icons inside the pill
      const handleBubbleHover = (e: maplibregl.MapLayerMouseEvent) => {
        map.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        const bid = String(feat?.properties?.bubbleId || '');
        const bubble = bubblesByIdRef.current.get(bid);
        if (!bubble) return;
        const slot = resolveBubbleSlot(bubble, e.point);
        hoverPopup.setLngLat(bubble.coords).setHTML(renderSlotTooltipHtml(slot)).addTo(map);
      };

      map.on('mouseenter', 'overlap-bubbles', handleBubbleHover);
      map.on('mousemove', 'overlap-bubbles', handleBubbleHover);
      map.on('mouseleave', 'overlap-bubbles', () => {
        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      });

      map.on('mouseenter', 'live-trains-bullets', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const coords = feat.geometry.coordinates as [number, number];
        const routeId = String(feat.properties?.routeId || '');
        const label = ROUTE_COLORS[routeId]?.label ?? routeId;
        const dest = String(feat.properties?.destination || '');
        const st = String(feat.properties?.status || '');
        hoverPopup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
              <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(label)} &rarr; ${escapeHtml(dest)}</div>
              <div style="font-size:11px;color:#5a616e;margin-top:2px;">${formatTrainStatusTooltip(st)}</div>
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
        const coords = feat.geometry.coordinates as [number, number];
        const name = String(feat.properties?.name || '');
        const routesStr = String(feat.properties?.routesStr || '')
          .replace(/PATH_[A-Z]+/g, 'PATH')
          .split(' ')
          .filter((v, i, arr) => arr.indexOf(v) === i)
          .join(' ');
        hoverPopup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
              <div style="font-weight:700;font-size:12.5px;color:#111318;">${escapeHtml(name)}</div>
              <div style="font-size:11px;color:#5a616e;margin-top:2px;">Lines: ${escapeHtml(routesStr)}</div>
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

      // Click handler: oval bubbles (per-slot!), then standalone trains, then standalone stations
      map.on('click', (e) => {
        const bubbleHits = map.queryRenderedFeatures(e.point, {
          layers: ['overlap-bubbles'],
        });
        if (bubbleHits.length > 0) {
          const bid = String(bubbleHits[0].properties?.bubbleId || '');
          const bubble = bubblesByIdRef.current.get(bid);
          if (bubble) {
            const slot = resolveBubbleSlot(bubble, e.point);
            if (slot.kind === 'station') {
              pickerPopup.remove();
              onSelectTrainRef.current(null);
              onSelectStationRef.current(slot.station.id);
              return;
            }
            if (slot.kind === 'train') {
              pickerPopup.remove();
              onSelectTrainRef.current(slot.train);
              return;
            }
            openBubblePicker(bubble);
            return;
          }
          // If the bubble dissolved in the exact millisecond before click, still open its station
          if (bid.startsWith('st:')) {
            const firstStationId = bid.slice(3).split('@')[0].split('+')[0];
            if (firstStationId) {
              pickerPopup.remove();
              onSelectTrainRef.current(null);
              onSelectStationRef.current(firstStationId);
              return;
            }
          }
        }

        const trainHits = map.queryRenderedFeatures(e.point, {
          layers: ['live-trains-bullets'],
        });
        if (trainHits.length > 0) {
          const tripId = String(trainHits[0].properties?.tripId || '');
          const matched = trainsRef.current.find((t) => t.tripId === tripId);
          if (matched) {
            pickerPopup.remove();
            onSelectTrainRef.current(matched);
            return;
          }
        }

        const stationHits = map.queryRenderedFeatures(e.point, {
          layers: [
            'path-station-triangles',
            'stations-dots',
            'stations-fav-halo',
            'transfer-connectors-casing',
          ],
        });
        if (stationHits.length > 0) {
          const props = stationHits[0].properties;
          const stationId = String(props?.id || props?.stationId || '');
          if (stationId) {
            pickerPopup.remove();
            onSelectTrainRef.current(null);
            onSelectStationRef.current(stationId);
            return;
          }
        }

        pickerPopup.remove();
        onSelectTrainRef.current(null);
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      userMarkerRef.current?.remove();
      hoverPopupRef.current?.remove();
      pickerPopupRef.current?.remove();
      registeredBubbleSpritesRef.current.clear();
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

  // Update station labels
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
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

  // Update stations, live trains, and geographic oval bubbles immediately & smoothly every 1s
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const map = mapRef.current;

    const syncScene = () => {
      const sd = staticDataRef.current;
      if (!sd) return;
      const scene = buildMapEntitiesScene(
        sd,
        trainsRef.current,
        favoriteIdsRef.current,
        selectedStationIdRef.current,
        selectedTrainIdRef.current,
        activeFilterRef.current,
        Date.now() / 1000
      );

      // Register any newly needed oval bubble sprites before updating GeoJSON
      const reg = registeredBubbleSpritesRef.current;
      for (const [key, spec] of scene.spriteSpecs.entries()) {
        if (!map.hasImage(key)) {
          map.addImage(key, createOverlapBubbleSprite(spec.items, spec.highlight), {
            pixelRatio: 2,
          });
          reg.add(key);
        }
      }
      // Periodically prune stale bubble sprites if cache grows large
      if (reg.size > 320) {
        for (const key of Array.from(reg)) {
          if (!scene.spriteSpecs.has(key)) {
            if (map.hasImage(key)) map.removeImage(key);
            reg.delete(key);
          }
        }
      }

      bubblesByIdRef.current = scene.bubblesById;

      const stationSrc = map.getSource('subway-stations') as maplibregl.GeoJSONSource | undefined;
      if (stationSrc) stationSrc.setData(scene.stationsGeoJson);

      const trainSrc = map.getSource('live-trains') as maplibregl.GeoJSONSource | undefined;
      if (trainSrc) trainSrc.setData(scene.trainsGeoJson);

      const bubbleSrc = map.getSource('overlap-bubbles') as maplibregl.GeoJSONSource | undefined;
      if (bubbleSrc) bubbleSrc.setData(scene.bubblesGeoJson);
    };

    syncScene();
    const timer = window.setInterval(syncScene, 1000);
    return () => window.clearInterval(timer);
  }, [mapReady, staticData, trains, favoriteIds, selectedStationId, selectedTrainId, activeLineFilter]);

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
      padding:
        isDesktop && selectedStationId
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
