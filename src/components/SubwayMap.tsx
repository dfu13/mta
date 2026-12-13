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
    };
    geometry: { type: 'Point'; coordinates: [number, number] };
  }> = [];

  for (const st of stations) {
    const matches =
      !activeLineFilter || st.routes.some((r) => routeMatchesFilter(r, activeLineFilter));
    const props = {
      id: st.id,
      name: st.name,
      borough: st.borough,
      routesStr: st.routes.join(' '),
      isHub: st.routes.length >= 3 || st.platforms.length > 1 ? 1 : 0,
      isPath: st.id.startsWith('PATH_') ? 1 : 0,
      isFav: favoriteIds.has(st.id) ? 1 : 0,
      isSelected: selectedStationId === st.id ? 1 : 0,
      matchesFilter: matches ? 1 : 0,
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

function buildTrainsGeoJson(
  trains: LiveTrain[],
  activeLineFilter: string | null,
  selectedTrainId: string | null,
  nowSec: number,
  segments?: Record<string, [number, number][]>
) {
  const filtered = activeLineFilter
    ? trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter))
    : trains;

  return {
    type: 'FeatureCollection' as const,
    features: filtered.map((t) => {
      const pose = interpolateTrainPose(t, nowSec, segments);
      const spriteKey = ROUTE_COLORS[t.routeId] ? `train-${t.routeId}` : 'train-S';
      return {
        type: 'Feature' as const,
        properties: {
          tripId: t.tripId,
          routeId: t.routeId,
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

  const segmentsRef = useRef<Record<string, [number, number][]> | undefined>(staticData?.segments);
  segmentsRef.current = staticData?.segments;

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

      // 4. Favorite station gold highlight halo
      map.addLayer({
        id: 'stations-fav-halo',
        type: 'circle',
        source: 'subway-stations',
        filter: ['==', ['get', 'isFav'], 1],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 13, 9.5, 16, 13],
          'circle-color': 'rgba(245, 166, 35, 0.28)',
          'circle-stroke-color': '#D98200',
          'circle-stroke-width': 2,
        },
      });

      // 5. Selected station vibrant blue ring
      map.addLayer({
        id: 'stations-selected-ring',
        type: 'circle',
        source: 'subway-stations',
        filter: ['==', ['get', 'isSelected'], 1],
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

      // 6b. PATH station markers (white triangle with charcoal outline)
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

      map.on('mouseenter', 'live-trains-bullets', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'live-trains-bullets', () => {
        map.getCanvas().style.cursor = '';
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

      // Click handler: prioritize live train, then station dots/triangles/transfer connectors
      map.on('click', (e) => {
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

        const stationHits = map.queryRenderedFeatures(e.point, {
          layers: ['path-station-triangles', 'stations-dots', 'stations-fav-halo', 'transfer-connectors-casing'],
        });
        if (stationHits.length > 0) {
          const props = stationHits[0].properties;
          const stationId = String(props?.id || props?.stationId || '');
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

  // Update live trains immediately on data change AND interpolate along curved tracks every 1s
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
          segmentsRef.current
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
