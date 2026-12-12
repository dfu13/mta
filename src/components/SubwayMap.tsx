import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LiveTrain, Station, StaticSubwayData } from '../types';
import {
  createHeadingArrowSprite,
  createTrainSprite,
  interpolateTrainCoord,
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

function buildStationsGeoJson(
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
          borough: st.borough,
          routesStr: st.routes.join(' '),
          isHub: st.routes.length >= 3 ? 1 : 0,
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
  nowSec: number
) {
  const filtered = activeLineFilter
    ? trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter))
    : trains;

  return {
    type: 'FeatureCollection' as const,
    features: filtered.map((t) => {
      const coords = interpolateTrainCoord(t, nowSec);
      const spriteKey = ROUTE_COLORS[t.routeId] ? `train-${t.routeId}` : 'train-S';
      return {
        type: 'Feature' as const,
        properties: {
          tripId: t.tripId,
          routeId: t.routeId,
          sprite: spriteKey,
          bearing: t.bearing,
          isSelected: selectedTrainId === t.tripId ? 1 : 0,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: coords,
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

  const activeFilterRef = useRef<string | null>(activeLineFilter);
  activeFilterRef.current = activeLineFilter;

  const selectedTrainIdRef = useRef<string | null>(selectedTrainId);
  selectedTrainIdRef.current = selectedTrainId;

  const onSelectStationRef = useRef(onSelectStation);
  onSelectStationRef.current = onSelectStation;

  const onSelectTrainRef = useRef(onSelectTrain);
  onSelectTrainRef.current = onSelectTrain;

  // Initialize MapLibre GL map once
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
      // Register official route bullet sprites + directional arrow sprite
      for (const routeId of Object.keys(ROUTE_COLORS)) {
        const key = `train-${routeId}`;
        if (!map.hasImage(key)) {
          map.addImage(key, createTrainSprite(routeId), { pixelRatio: 2 });
        }
      }
      if (!map.hasImage('train-arrow')) {
        map.addImage('train-arrow', createHeadingArrowSprite(), { pixelRatio: 2 });
      }

      // Empty GeoJSON sources initialized cleanly
      map.addSource('subway-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('subway-stations', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('live-trains', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      // 1. Track line white casing
      map.addLayer({
        id: 'subway-lines-casing',
        type: 'line',
        source: 'subway-lines',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.6, 13, 5.4, 16, 7.2],
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.85, 0.18],
        },
      });

      // 2. Track lines colored by official MTA trunk colors
      map.addLayer({
        id: 'subway-lines-stroke',
        type: 'line',
        source: 'subway-lines',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.0, 13, 3.2, 16, 4.6],
          'line-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 0.92, 0.16],
        },
      });

      // 3. Favorite station gold highlight halo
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

      // 4. Selected station vibrant blue ring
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

      // 5. Station dots
      map.addLayer({
        id: 'stations-dots',
        type: 'circle',
        source: 'subway-stations',
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', ['==', ['get', 'isHub'], 1], 3.4, 2.2],
            13,
            ['case', ['==', ['get', 'isHub'], 1], 5.6, 4.1],
            16,
            ['case', ['==', ['get', 'isHub'], 1], 8.0, 6.2],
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
          'circle-stroke-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            1.1,
            13,
            1.8,
            16,
            2.2,
          ],
          'circle-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0.25],
          'circle-stroke-opacity': ['case', ['==', ['get', 'matchesFilter'], 1], 1, 0.25],
        },
      });

      // 6. Station labels (clean adaptive density)
      map.addLayer({
        id: 'stations-labels',
        type: 'symbol',
        source: 'subway-stations',
        minzoom: 11.4,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 14, 12.5],
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-max-width': 11,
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
            ['step', ['zoom'], ['case', ['==', ['get', 'isHub'], 1], 0.9, 0], 13.0, 0.92],
          ],
        },
      });

      // 7. Live train directional heading arrows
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

      // 8. Live train circular MTA route bullets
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
            0.46,
            12.5,
            0.66,
            15,
            0.84,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // Hover tooltip for stations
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

      map.on('mouseenter', 'stations-dots', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const coords = feat.geometry.coordinates as [number, number];
        const name = String(feat.properties?.name || '');
        const routesStr = String(feat.properties?.routesStr || '');
        hoverPopup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-family:'Plus Jakarta Sans',sans-serif;padding:2px 4px;">
              <div style="font-weight:700;font-size:12.5px;color:#111318;">${name}</div>
              <div style="font-size:11px;color:#5a616e;margin-top:2px;">Lines: ${routesStr}</div>
            </div>`
          )
          .addTo(map);
      });

      map.on('mouseleave', 'stations-dots', () => {
        map.getCanvas().style.cursor = '';
        hoverPopup.remove();
      });

      // Click handler: prioritize live train, then station stop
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
          layers: ['stations-dots', 'stations-fav-halo'],
        });
        if (stationHits.length > 0) {
          const stationId = String(stationHits[0].properties?.id || '');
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

  // Update static subway track lines when staticData or line filter changes
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const src = mapRef.current.getSource('subway-lines') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    src.setData({
      type: 'FeatureCollection',
      features: staticData.lines.features.map((f) => ({
        ...f,
        properties: {
          ...f.properties,
          matchesFilter: routeMatchesFilter(f.properties.routeId, activeLineFilter) ? 1 : 0,
        },
      })),
    });
  }, [mapReady, staticData, activeLineFilter]);

  // Update stations GeoJSON whenever favorites, selection, or filter changes
  useEffect(() => {
    if (!mapReady || !mapRef.current || !staticData) return;
    const src = mapRef.current.getSource('subway-stations') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    src.setData(
      buildStationsGeoJson(staticData.stations, favoriteIds, selectedStationId, activeLineFilter)
    );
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
          Date.now() / 1000
        )
      );
    };

    updateTrainsLayer();
    const timer = window.setInterval(updateTrainsLayer, 1000);
    return () => window.clearInterval(timer);
  }, [mapReady, trains, activeLineFilter, selectedTrainId]);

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

  // Handle smooth flyTo requests (station selection or Locate Me)
  useEffect(() => {
    if (!mapReady || !mapRef.current || !flyRequest) return;
    const isDesktop = window.innerWidth > 780;
    mapRef.current.flyTo({
      center: [flyRequest.lon, flyRequest.lat],
      zoom: flyRequest.zoom ?? Math.max(mapRef.current.getZoom(), 14.2),
      padding: isDesktop
        ? { left: 430, right: 40, top: 40, bottom: 40 }
        : { left: 20, right: 20, top: 40, bottom: 320 },
      duration: 750,
      essential: true,
    });
  }, [mapReady, flyRequest]);

  return <div ref={containerRef} id="subway-map" className="map-viewport" aria-label="Interactive NYC Subway Live Map" />;
}
