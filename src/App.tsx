import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Filter,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import type {
  LiveTrain,
  PinnedLocation,
  SavedDestination,
  Station,
  StaticSubwayData,
  WalkEstimate,
} from './types';
import {
  fetchLiveMtaSnapshot,
  loadStaticSubwayData,
  type LiveClientSnapshot,
} from './services/mtaClient';
import {
  closestPlatformToPoint,
  estimateFallbackWalk,
  fetchExitStreetNames,
  fetchPedestrianWalkMatrix,
  fetchPedestrianWalkPath,
  getCachedWalksForOrigin,
  getOriginCellKey,
  MAX_ROUTED_STRAIGHT_MILES,
  MAX_WALK_MATRIX_TARGETS,
  type ActiveNavWalkPaths,
} from './services/walkingClient';
import { usePlaceSearch } from './hooks/usePlaceSearch';
import { SubwayMap, type UserLocation } from './components/SubwayMap';
import { StopView } from './components/StopView';
import { PinDestinationView } from './components/PinDestinationView';
import { StationCard } from './components/StationCard';
import { DestinationCard } from './components/DestinationCard';
import { DestinationModal } from './components/DestinationModal';
import { DestinationIconGlyph } from './components/DestinationIconGlyph';
import { RouteBullet } from './components/RouteBullet';
import { RouteNavigationView } from './components/RouteNavigationView';
import { TrainInspector } from './components/TrainInspector';
import {
  buildTripIndex,
  computeDestinationRoute,
  computeRouteToPoint,
  computeRouteToStation,
  formatNextActiveLabel,
  formatScheduleSummary,
  isDestinationActive,
  isPinStationId,
  loadDestinations,
  makePinVirtualStation,
  saveDestinations,
  type DestinationOption,
} from './utils/destinations';
import {
  FILTER_ROUTES,
  formatClockTime,
  haversineMiles,
  interpolateTrainPose,
  isWithinNycMetro,
  routeMatchesFilter,
} from './utils/transit';
import { clusterStationExits, pickClosestCluster } from './utils/carBoarding';

const FAVORITES_STORAGE_KEY = 'mta_davidrayfu_favorites_v1';
const FEATURED_HUB_IDS = ['127', 'A31', '132', '635', 'D17', '631', '229', '235'];
const MIDTOWN_DEMO_LOC: UserLocation = {
  lat: 40.7505,
  lon: -73.9877,
  accuracy: 25,
  simulated: true,
};

function restoreSpaRedirectAndReadStation(): string | null {
  const params = new URLSearchParams(window.location.search);
  const redirected = params.get('p');
  if (redirected && redirected.startsWith('/')) {
    window.history.replaceState({}, '', redirected);
  }
  const match = window.location.pathname.match(/^\/stop\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function loadFavorites(): string[] {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function App() {
  const [staticData, setStaticData] = useState<StaticSubwayData | null>(null);
  const [liveData, setLiveData] = useState<LiveClientSnapshot | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // 2 Clean Primary Tabs: 'map' (Map View) and 'stops' (Favorites & Nearby View)
  const [activeView, setActiveView] = useState<'map' | 'stops'>('map');
  const [selectedStationId, setSelectedStationId] = useState<string | null>(() =>
    restoreSpaRedirectAndReadStation()
  );
  const [selectedTrainId, setSelectedTrainId] = useState<string | null>(null);
  const [droppedPin, setDroppedPin] = useState<PinnedLocation | null>(null);
  const [activeNavigation, setActiveNavigation] = useState<{
    option: DestinationOption;
    destStation: Station;
    destinationLabel?: string;
  } | null>(null);
  const [navWalkPaths, setNavWalkPaths] = useState<ActiveNavWalkPaths | null>(null);
  const [highlightedExit, setHighlightedExit] = useState<{
    lat: number;
    lon: number;
    label: string;
  } | null>(null);
  const [navMapPreview, setNavMapPreview] = useState(false);
  const [fitRouteNonce, setFitRouteNonce] = useState(0);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 780 : false
  );
  const [activeLineFilter, setActiveLineFilter] = useState<string[]>([]);
  const [lineFilterOpen, setLineFilterOpen] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 780px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobileViewport(e.matches);
      if (!e.matches) {
        setNavMapPreview(false);
      }
    };
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const [mapSearchQuery, setMapSearchQuery] = useState('');
  const [stopsSearchQuery, setStopsSearchQuery] = useState('');

  const [favoriteIdsList, setFavoriteIdsList] = useState<string[]>(() => loadFavorites());
  const [destinations, setDestinations] = useState<SavedDestination[]>(() => loadDestinations());
  const [manageDestinationsOpen, setManageDestinationsOpen] = useState(false);
  const [destModalState, setDestModalState] = useState<{
    editing: SavedDestination | null;
    initialStationId?: string | null;
    initialPin?: PinnedLocation | null;
  } | null>(null);
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'locating' | 'granted' | 'denied' | 'outside'>('idle');
  const [flyRequest, setFlyRequest] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);

  const watchIdRef = useRef<number | null>(null);

  // Resolve any legacy parent stop ID (e.g., L01 or A27) to its merged complex stationId
  const resolveStationId = useCallback(
    (rawId: string): string => {
      if (!staticData) return rawId;
      if (staticData.stations.some((s) => s.id === rawId)) return rawId;
      return staticData.stops[rawId]?.stationId ?? rawId;
    },
    [staticData]
  );

  // Migrate legacy favorite & destination IDs once staticData loads so combined complexes stay aligned
  useEffect(() => {
    if (!staticData) return;
    setFavoriteIdsList((prev) => {
      const migrated = Array.from(new Set(prev.map((id) => resolveStationId(id))));
      if (
        migrated.length === prev.length &&
        migrated.every((id, idx) => id === prev[idx])
      ) {
        return prev;
      }
      return migrated;
    });
    setDestinations((prev) => {
      let changed = false;
      const migrated = prev.map((d) => {
        if (d.pin || !d.stationId) return d;
        const resolved = resolveStationId(d.stationId);
        if (resolved !== d.stationId) {
          changed = true;
          return { ...d, stationId: resolved };
        }
        return d;
      });
      return changed ? migrated : prev;
    });
    if (selectedStationId) {
      const resolved = resolveStationId(selectedStationId);
      if (resolved !== selectedStationId) {
        setSelectedStationId(resolved);
      }
    }
  }, [staticData, resolveStationId, selectedStationId]);

  const favoriteIds = useMemo(() => new Set(favoriteIdsList), [favoriteIdsList]);

  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favoriteIdsList));
    } catch {
      // Ignore storage quota errors
    }
  }, [favoriteIdsList]);

  useEffect(() => {
    saveDestinations(destinations);
  }, [destinations]);

  // 1-second clock tick for smooth live countdown updates
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Load static GTFS network directly from /subway-static.json
  useEffect(() => {
    loadStaticSubwayData()
      .then((data) => setStaticData(data))
      .catch((err) => console.error('Failed to load static GTFS data:', err));
  }, []);

  // Fetch live MTA GTFS-RT v2 feeds directly in the browser every 15s
  const fetchLive = useCallback(
    async (manual = false) => {
      if (!staticData) return;
      if (manual) setIsRefreshing(true);
      try {
        const snap = await fetchLiveMtaSnapshot(staticData);
        if (snap.feedsHealthy > 0) {
          setLiveData(snap);
        }
      } catch (err) {
        console.error('Failed to fetch live MTA data:', err);
      } finally {
        setIsRefreshing(false);
      }
    },
    [staticData]
  );

  useEffect(() => {
    if (!staticData) return;
    void fetchLive();
    const timer = window.setInterval(() => void fetchLive(), 15_000);
    return () => window.clearInterval(timer);
  }, [staticData, fetchLive]);

  // Browser back/forward sync for /stop/:id
  useEffect(() => {
    const onPopState = () => {
      const match = window.location.pathname.match(/^\/stop\/([^/]+)/);
      setSelectedStationId(match ? decodeURIComponent(match[1]) : null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const stationById = useMemo(() => {
    const map = new Map<string, Station>();
    for (const st of staticData?.stations ?? []) {
      map.set(st.id, st);
    }
    return map;
  }, [staticData]);

  const selectedStation = selectedStationId
    ? stationById.get(resolveStationId(selectedStationId)) ?? null
    : null;

  useEffect(() => {
    if (selectedStation) {
      document.title = `${selectedStation.name} Live Trains — mta.davidrayfu.com`;
    } else {
      document.title = 'MTA Live Subway Map & Real-Time Arrivals — mta.davidrayfu.com';
    }
  }, [selectedStation]);

  // Geolocation watcher
  const requestUserLocation = useCallback((shouldFly = true) => {
    if (!('geolocation' in navigator)) {
      setGeoState('denied');
      return;
    }
    setGeoState('locating');

    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    let flewOnce = false;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        const inNyc = isWithinNycMetro(lat, lon);
        setUserLocation({ lat, lon, accuracy: pos.coords.accuracy, simulated: false });
        setGeoState(inNyc ? 'granted' : 'outside');
        if (shouldFly && inNyc && !flewOnce) {
          flewOnce = true;
          setFlyRequest({ lat, lon, zoom: 14.5, nonce: Date.now() });
        }
      },
      () => {
        setGeoState('denied');
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 15_000 }
    );
  }, []);

  useEffect(() => {
    if ('geolocation' in navigator) {
      requestUserLocation(false);
    }
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, [requestUserLocation]);

  const handleSelectStation = useCallback(
    (rawId: string) => {
      // If user clicked the virtual destination link for a pinned location inside Navigation View, reopen that pin
      if (isPinStationId(rawId)) {
        if (activeNavigation?.destStation && activeNavigation.destStation.id === rawId) {
          setDroppedPin({
            lat: activeNavigation.destStation.lat,
            lon: activeNavigation.destStation.lon,
            label: activeNavigation.destStation.name,
          });
          setActiveNavigation(null);
          setNavMapPreview(false);
          setSelectedStationId(null);
        }
        return;
      }
      const stationId = resolveStationId(rawId);
      const st = stationById.get(stationId);
      setActiveNavigation(null);
      setNavMapPreview(false);
      setDroppedPin(null);
      setSelectedStationId(stationId);
      setSelectedTrainId(null);
      setLineFilterOpen(false);
      setMapSearchQuery('');
      const nextUrl = `/stop/${encodeURIComponent(stationId)}`;
      if (window.location.pathname !== nextUrl) {
        window.history.pushState({ stationId }, '', nextUrl);
      }
      if (st) {
        setFlyRequest({ lat: st.lat, lon: st.lon, zoom: 14.8, nonce: Date.now() });
      }
    },
    [resolveStationId, stationById, activeNavigation]
  );

  const handleDropPin = useCallback((coords: { lat: number; lon: number }) => {
    const lat = Number(coords.lat.toFixed(6));
    const lon = Number(coords.lon.toFixed(6));
    const fallbackLabel = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const initialPin: PinnedLocation = { lat, lon, label: fallbackLabel };

    setActiveNavigation(null);
    setNavMapPreview(false);
    setSelectedStationId(null);
    setSelectedTrainId(null);
    setLineFilterOpen(false);
    setMapSearchQuery('');
    setDroppedPin(initialPin);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setFlyRequest({ lat, lon, zoom: 15.0, nonce: Date.now() });

    // Resolve real NYC street intersection name via Valhalla /locate
    void fetchExitStreetNames([{ id: 'pin', lat, lon, fallback: fallbackLabel }]).then(
      (resolved) => {
        const streetName = resolved.pin;
        if (!streetName || streetName === fallbackLabel) return;
        setDroppedPin((cur) =>
          cur && cur.lat === lat && cur.lon === lon ? { ...cur, label: streetName } : cur
        );
      }
    );
  }, []);

  const handleSelectPin = useCallback((pin: PinnedLocation) => {
    setActiveNavigation(null);
    setNavMapPreview(false);
    setSelectedStationId(null);
    setSelectedTrainId(null);
    setLineFilterOpen(false);
    setDroppedPin(pin);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setFlyRequest({ lat: pin.lat, lon: pin.lon, zoom: 15.0, nonce: Date.now() });
  }, []);

  const handleSelectSavedPin = useCallback(
    (dest: SavedDestination) => {
      if (!dest.pin) return;
      handleSelectPin(dest.pin);
    },
    [handleSelectPin]
  );

  const handleBackFromPin = useCallback(() => {
    setActiveNavigation(null);
    setNavMapPreview(false);
    setDroppedPin(null);
  }, []);

  const handleViewPinOnMap = useCallback(() => {
    if (!droppedPin) return;
    setActiveView('map');
    setLineFilterOpen(false);
    if (isMobileViewport) {
      setNavMapPreview(false);
      setActiveNavigation(null);
      setDroppedPin(null);
    }
    setFlyRequest({
      lat: droppedPin.lat,
      lon: droppedPin.lon,
      zoom: 15.2,
      nonce: Date.now(),
    });
  }, [droppedPin, isMobileViewport]);

  const handleBackFromStop = useCallback(() => {
    setActiveNavigation(null);
    setNavMapPreview(false);
    setSelectedStationId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleSelectRouteOption = useCallback(
    (option: DestinationOption, destStation: Station, destinationLabel?: string) => {
      setSelectedTrainId(null);
      setLineFilterOpen(false);
      setNavMapPreview(false);
      setActiveNavigation({ option, destStation, destinationLabel });
    },
    []
  );

  const handleBackFromNavigation = useCallback(() => {
    setNavMapPreview(false);
    setActiveNavigation(null);
  }, []);

  const handleCloseNavigation = useCallback(() => {
    setNavMapPreview(false);
    setActiveNavigation(null);
    setSelectedStationId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleViewNavigationOnMap = useCallback(() => {
    setActiveView('map');
    setLineFilterOpen(false);
    if (isMobileViewport) {
      setNavMapPreview(true);
    }
    setFitRouteNonce((n) => n + 1);
  }, [isMobileViewport]);

  const handleSwitchTab = useCallback((view: 'map' | 'stops') => {
    setActiveView(view);
    setLineFilterOpen(false);
    setNavMapPreview(false);
    setActiveNavigation(null);
    setSelectedStationId(null);
    setSelectedTrainId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleViewSelectedOnMap = useCallback(() => {
    if (!selectedStation) return;
    setActiveView('map');
    setLineFilterOpen(false);
    if (isMobileViewport) {
      setNavMapPreview(false);
      setActiveNavigation(null);
      setSelectedStationId(null);
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
    }
    setFlyRequest({
      lat: selectedStation.lat,
      lon: selectedStation.lon,
      zoom: 15.2,
      nonce: Date.now(),
    });
  }, [selectedStation, isMobileViewport]);

  const handleToggleLineFilter = useCallback((rid: string) => {
    setActiveLineFilter((prev) =>
      prev.includes(rid) ? prev.filter((id) => id !== rid) : [...prev, rid]
    );
  }, []);

  const handleToggleFavorite = useCallback(
    (rawId: string) => {
      const stationId = resolveStationId(rawId);
      setFavoriteIdsList((prev) =>
        prev.includes(stationId) ? prev.filter((id) => id !== stationId) : [stationId, ...prev]
      );
    },
    [resolveStationId]
  );

  const handleOpenAddDestination = useCallback((initialStationId?: string | null) => {
    setDestModalState({
      editing: null,
      initialStationId: initialStationId ?? null,
      initialPin: null,
    });
  }, []);

  const handleOpenSavePinDestination = useCallback((pin: PinnedLocation) => {
    setDestModalState({
      editing: null,
      initialStationId: null,
      initialPin: pin,
    });
  }, []);

  const handleOpenEditDestination = useCallback((destination: SavedDestination) => {
    setDestModalState({ editing: destination });
  }, []);

  const handleSaveDestination = useCallback((saved: SavedDestination) => {
    setDestinations((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      return exists ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev];
    });
    setDestModalState(null);
  }, []);

  const handleDeleteDestination = useCallback((id: string) => {
    setDestinations((prev) => {
      const next = prev.filter((d) => d.id !== id);
      if (next.length === 0) setManageDestinationsOpen(false);
      return next;
    });
    setDestModalState(null);
  }, []);

  const handleLocateFab = useCallback(() => {
    if (userLocation && isWithinNycMetro(userLocation.lat, userLocation.lon)) {
      setFlyRequest({
        lat: userLocation.lat,
        lon: userLocation.lon,
        zoom: 14.8,
        nonce: Date.now(),
      });
    } else {
      requestUserLocation(true);
    }
  }, [userLocation, requestUserLocation]);

  const handleUseMidtownDemo = useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setUserLocation(MIDTOWN_DEMO_LOC);
    setGeoState('granted');
    setFlyRequest({
      lat: MIDTOWN_DEMO_LOC.lat,
      lon: MIDTOWN_DEMO_LOC.lon,
      zoom: 14.4,
      nonce: Date.now(),
    });
  }, []);

  const handleSelectTrain = useCallback((train: LiveTrain | null) => {
    if (train) {
      setActiveNavigation(null);
      setNavMapPreview(false);
      setSelectedStationId(null);
      setDroppedPin(null);
      setLineFilterOpen(false);
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
      setSelectedTrainId(train.tripId);
    } else {
      setSelectedTrainId(null);
    }
  }, []);

  const handleSelectTrainFromStop = useCallback(
    (train: LiveTrain) => {
      setActiveView('map');
      setActiveNavigation(null);
      setNavMapPreview(false);
      setSelectedStationId(null);
      setDroppedPin(null);
      setLineFilterOpen(false);
      if (activeLineFilter.length > 0 && !routeMatchesFilter(train.routeId, activeLineFilter)) {
        setActiveLineFilter([]);
      }
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
      setSelectedTrainId(train.tripId);
      const { coords } = interpolateTrainPose(train, Date.now() / 1000, staticData);
      setFlyRequest({
        lat: coords[1],
        lon: coords[0],
        zoom: 14.8,
        nonce: Date.now(),
      });
    },
    [activeLineFilter, staticData]
  );

  const selectedTrain = useMemo(() => {
    if (!selectedTrainId || !liveData) return null;
    return liveData.trains.find((t) => t.tripId === selectedTrainId) ?? null;
  }, [selectedTrainId, liveData]);

  const straightDistanceByStation = useMemo(() => {
    const map = new Map<string, number>();
    if (!userLocation || !staticData) return map;
    for (const st of staticData.stations) {
      map.set(st.id, closestPlatformToPoint(st, userLocation.lat, userLocation.lon).straightMiles);
    }
    return map;
  }, [userLocation, staticData]);

  const hasNycLocation = Boolean(
    userLocation && isWithinNycMetro(userLocation.lat, userLocation.lon)
  );

  const originCellKey =
    hasNycLocation && userLocation
      ? getOriginCellKey(userLocation.lat, userLocation.lon)
      : null;

  const [routedWalksState, setRoutedWalksState] = useState<{
    cellKey: string | null;
    map: Map<string, WalkEstimate>;
  }>({ cellKey: null, map: new Map() });

  // Prioritized stations within walking distance for one batched Valhalla pedestrian matrix call
  const walkMatrixCandidates = useMemo(() => {
    if (!staticData || !hasNycLocation || !userLocation) return [];
    const byStraight = [...staticData.stations].sort(
      (a, b) =>
        (straightDistanceByStation.get(a.id) ?? 999) -
        (straightDistanceByStation.get(b.id) ?? 999)
    );
    const chosen: Station[] = [];
    const seen = new Set<string>();
    const addIfWalkable = (st: Station | undefined) => {
      if (!st || seen.has(st.id)) return;
      const d = straightDistanceByStation.get(st.id) ?? 999;
      if (d > MAX_ROUTED_STRAIGHT_MILES) return;
      seen.add(st.id);
      chosen.push(st);
    };

    // Always include the closest 22 stations (covers nearby list + 10-min walk routing)
    for (const st of byStraight.slice(0, 22)) {
      addIfWalkable(st);
    }
    // Also include selected stop, favorites, and saved destinations if within walking range
    if (selectedStation) addIfWalkable(selectedStation);
    for (const favId of favoriteIdsList) {
      if (chosen.length >= MAX_WALK_MATRIX_TARGETS) break;
      addIfWalkable(stationById.get(favId));
    }
    for (const dest of destinations) {
      if (chosen.length >= MAX_WALK_MATRIX_TARGETS) break;
      addIfWalkable(stationById.get(dest.stationId));
    }
    return chosen.slice(0, MAX_WALK_MATRIX_TARGETS);
  }, [
    staticData,
    hasNycLocation,
    userLocation,
    straightDistanceByStation,
    selectedStation,
    favoriteIdsList,
    destinations,
    stationById,
  ]);

  const walkMatrixKey = useMemo(() => {
    if (!originCellKey || walkMatrixCandidates.length === 0) return '';
    return `${originCellKey}|${walkMatrixCandidates.map((s) => s.id).join(',')}`;
  }, [originCellKey, walkMatrixCandidates]);

  useEffect(() => {
    if (!originCellKey || !userLocation || walkMatrixCandidates.length === 0) {
      setRoutedWalksState((prev) =>
        prev.cellKey === null && prev.map.size === 0 ? prev : { cellKey: null, map: new Map() }
      );
      return;
    }

    const cached = getCachedWalksForOrigin(userLocation.lat, userLocation.lon);
    if (cached) {
      setRoutedWalksState({ cellKey: originCellKey, map: new Map(cached) });
      const allPresent = walkMatrixCandidates.every((st) => cached.has(st.id));
      if (allPresent) return;
    }

    const controller = new AbortController();
    void fetchPedestrianWalkMatrix(
      userLocation.lat,
      userLocation.lon,
      walkMatrixCandidates,
      controller.signal
    ).then((result) => {
      if (controller.signal.aborted || result.size === 0) return;
      setRoutedWalksState({ cellKey: originCellKey, map: result });
    });

    return () => controller.abort();
  }, [walkMatrixKey, originCellKey]);

  const walkByStation = useMemo(() => {
    const map = new Map<string, WalkEstimate>();
    if (!userLocation || !staticData) return map;
    const activeRouted =
      originCellKey && routedWalksState.cellKey === originCellKey ? routedWalksState.map : null;
    for (const st of staticData.stations) {
      const routed = activeRouted?.get(st.id);
      if (routed) {
        map.set(st.id, routed);
      } else {
        const straight = straightDistanceByStation.get(st.id) ?? 999;
        map.set(st.id, estimateFallbackWalk(straight));
      }
    }
    return map;
  }, [userLocation, staticData, originCellKey, routedWalksState, straightDistanceByStation]);

  const distanceByStation = useMemo(() => {
    const map = new Map<string, number>();
    for (const [id, walk] of walkByStation.entries()) {
      map.set(id, walk.distanceMiles);
    }
    return map;
  }, [walkByStation]);

  const filterStationsByQuery = useCallback(
    (query: string, limit: number) => {
      const q = query.trim().toLowerCase();
      if (!q || !staticData) return [];
      const tokens = q.split(/\s+/);
      return staticData.stations
        .filter((st) => {
          const hay = `${st.name} ${st.borough} ${st.routes.join(' ')}`.toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        })
        .sort((a, b) => {
          const aExact = a.name.toLowerCase().startsWith(q) ? 0 : 1;
          const bExact = b.name.toLowerCase().startsWith(q) ? 0 : 1;
          if (aExact !== bExact) return aExact - bExact;
          const da = walkByStation.get(a.id)?.durationSec ?? 999_999;
          const db = walkByStation.get(b.id)?.durationSec ?? 999_999;
          return da - db;
        })
        .slice(0, limit);
    },
    [staticData, walkByStation]
  );

  const mapSearchResults = useMemo(
    () => filterStationsByQuery(mapSearchQuery, 6),
    [filterStationsByQuery, mapSearchQuery]
  );

  const stopsSearchResults = useMemo(
    () => filterStationsByQuery(stopsSearchQuery, 24),
    [filterStationsByQuery, stopsSearchQuery]
  );

  const { results: mapPlaceResults, loading: mapPlacesLoading } = usePlaceSearch(mapSearchQuery, {
    enabled: activeView === 'map',
    biasLat: hasNycLocation ? userLocation?.lat : undefined,
    biasLon: hasNycLocation ? userLocation?.lon : undefined,
    limit: 5,
  });

  const { results: stopsPlaceResults, loading: stopsPlacesLoading } = usePlaceSearch(
    stopsSearchQuery,
    {
      enabled: activeView === 'stops',
      biasLat: hasNycLocation ? userLocation?.lat : undefined,
      biasLon: hasNycLocation ? userLocation?.lon : undefined,
      limit: 6,
    }
  );

  const sortedStationsByDistance = useMemo(() => {
    if (!staticData || !hasNycLocation) return [];
    return [...staticData.stations].sort(
      (a, b) =>
        (walkByStation.get(a.id)?.durationSec ?? 999_999) -
        (walkByStation.get(b.id)?.durationSec ?? 999_999)
    );
  }, [staticData, hasNycLocation, walkByStation]);

  const nearbyStations = useMemo(() => {
    if (!staticData) return [];
    if (sortedStationsByDistance.length > 0) {
      return sortedStationsByDistance.slice(0, 16);
    }
    return FEATURED_HUB_IDS.map((id) => stationById.get(id)).filter(
      (s): s is Station => Boolean(s)
    );
  }, [staticData, sortedStationsByDistance, stationById]);

  const favoriteStations = useMemo(
    () =>
      favoriteIdsList
        .map((id) => stationById.get(id))
        .filter((s): s is Station => Boolean(s)),
    [favoriteIdsList, stationById]
  );

  const destinationsByStation = useMemo(() => {
    const map = new Map<string, SavedDestination[]>();
    for (const d of destinations) {
      if (!d.stationId) continue;
      const list = map.get(d.stationId);
      if (list) list.push(d);
      else map.set(d.stationId, [d]);
    }
    return map;
  }, [destinations]);

  const savedPinDestinations = useMemo(
    () => destinations.filter((d) => Boolean(d.pin)),
    [destinations]
  );

  const savedDestinationsForPin = useMemo(() => {
    if (!droppedPin) return [];
    return savedPinDestinations.filter(
      (d) =>
        d.pin &&
        haversineMiles(d.pin.lat, d.pin.lon, droppedPin.lat, droppedPin.lon) <= 0.03
    );
  }, [droppedPin, savedPinDestinations]);

  const tripIndex = useMemo(
    () => (liveData ? buildTripIndex(liveData.trips) : null),
    [liveData]
  );

  // Re-evaluate schedules on minute boundaries (and whenever liveData refreshes every 15s)
  const minuteBucket = Math.floor(nowMs / 60_000);

  const destinationStates = useMemo(() => {
    const evalMs = minuteBucket * 60_000;
    const nowSec = Math.floor(Date.now() / 1000);
    const closestId = sortedStationsByDistance[0]?.id ?? null;

    return destinations
      .map((dest) => {
        const station = dest.pin
          ? makePinVirtualStation(dest.pin)
          : stationById.get(dest.stationId) ?? null;
        const isActive = isDestinationActive(dest.schedule, evalMs);
        const isAtDestination = dest.pin
          ? Boolean(
              userLocation &&
                haversineMiles(userLocation.lat, userLocation.lon, dest.pin.lat, dest.pin.lon) <=
                  0.08
            )
          : Boolean(closestId && closestId === dest.stationId);
        const route =
          isActive && !isAtDestination && hasNycLocation && tripIndex && station
            ? computeDestinationRoute(
                dest,
                sortedStationsByDistance,
                walkByStation,
                tripIndex,
                stationById,
                nowSec,
                staticData?.transferWalkSec,
                staticData?.stops,
                userLocation
              )
            : null;
        const nextActiveLabel = isActive ? null : formatNextActiveLabel(dest.schedule, evalMs);
        return { dest, station, isActive, isAtDestination, route, nextActiveLabel };
      });
  }, [
    destinations,
    stationById,
    sortedStationsByDistance,
    walkByStation,
    tripIndex,
    hasNycLocation,
    userLocation,
    staticData?.transferWalkSec,
    staticData?.stops,
    minuteBucket,
  ]);

  const activeVisibleDestinations = useMemo(
    () => destinationStates.filter((s) => s.station && s.isActive && !s.isAtDestination),
    [destinationStates]
  );

  const activeAtHereDestinations = useMemo(
    () => destinationStates.filter((s) => s.station && s.isActive && s.isAtDestination),
    [destinationStates]
  );

  const selectedStationRoute = useMemo(() => {
    if (!selectedStation || !hasNycLocation || !tripIndex) return null;
    const existing = destinationStates.find(
      (s) => !s.dest.pin && s.dest.stationId === selectedStation.id && s.route !== null
    );
    if (existing?.route) return existing.route;
    const nowSec = Math.floor(Date.now() / 1000);
    return computeRouteToStation(
      selectedStation.id,
      sortedStationsByDistance,
      walkByStation,
      tripIndex,
      stationById,
      nowSec,
      staticData?.transferWalkSec,
      staticData?.stops
    );
  }, [
    selectedStation,
    hasNycLocation,
    tripIndex,
    destinationStates,
    sortedStationsByDistance,
    walkByStation,
    stationById,
    staticData?.transferWalkSec,
    staticData?.stops,
    minuteBucket,
  ]);

  const droppedPinRoute = useMemo(() => {
    if (!droppedPin || !hasNycLocation || !tripIndex) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    return computeRouteToPoint(
      droppedPin,
      sortedStationsByDistance,
      walkByStation,
      tripIndex,
      stationById,
      nowSec,
      userLocation,
      staticData?.transferWalkSec,
      staticData?.stops
    );
  }, [
    droppedPin,
    hasNycLocation,
    tripIndex,
    sortedStationsByDistance,
    walkByStation,
    stationById,
    userLocation,
    staticData?.transferWalkSec,
    staticData?.stops,
    minuteBucket,
  ]);

  const visibleTrainCount = useMemo(() => {
    if (!liveData) return 0;
    if (activeLineFilter.length === 0) return liveData.trainCount;
    return liveData.trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter)).length;
  }, [liveData, activeLineFilter]);

  // Fetch real OSM street-grid walking polylines & exact durations whenever a route is opened in Navigation View
  useEffect(() => {
    if (!activeNavigation) {
      setNavWalkPaths(null);
      return;
    }
    const { option, destStation } = activeNavigation;
    const stopsMap = staticData?.stops;
    const controller = new AbortController();
    let cancelled = false;
    setNavWalkPaths(null);

    const resolveStopCoord = (parentId: string | undefined, st: Station | undefined) => {
      if (parentId && stopsMap?.[parentId]) {
        return { lat: stopsMap[parentId].lat, lon: stopsMap[parentId].lon };
      }
      return st ? { lat: st.lat, lon: st.lon } : null;
    };

    const run = async () => {
      const next: ActiveNavWalkPaths = { transfers: {} };
      const tasks: Promise<void>[] = [];

      // 1. Initial walk: userLocation -> closest entry-allowed subway entrance (fallback to exact boarding platform)
      if (userLocation) {
        const firstLeg = option.legs[0];
        const boardPlat =
          (firstLeg?.fromParentStopId && stopsMap?.[firstLeg.fromParentStopId]
            ? {
                lat: stopsMap[firstLeg.fromParentStopId].lat,
                lon: stopsMap[firstLeg.fromParentStopId].lon,
              }
            : null) ??
          closestPlatformToPoint(option.originStation, userLocation.lat, userLocation.lon);
        const originEntClusters = firstLeg
          ? clusterStationExits(firstLeg.fromStationId, staticData?.entrances, {
              entryOnly: true,
              nearPlatform: boardPlat,
              maxDistFromPlatformM: 240,
            })
          : [];
        const bestOriginEnt = pickClosestCluster(
          originEntClusters,
          userLocation.lat,
          userLocation.lon
        );
        const walkTarget = bestOriginEnt ?? boardPlat;
        tasks.push(
          fetchPedestrianWalkPath(
            userLocation.lat,
            userLocation.lon,
            walkTarget.lat,
            walkTarget.lon,
            controller.signal
          ).then((p) => {
            if (p) next.initial = p;
          })
        );
      }

      // 2. Transfer walks between platforms (both out-of-system and long in-complex passageways like Port Authority <-> Times Sq 7)
      for (let i = 0; i < option.legs.length - 1; i++) {
        const leg = option.legs[i];
        const nextLeg = option.legs[i + 1];
        const fromSt = stationById.get(leg.toStationId);
        const toSt = stationById.get(nextLeg.fromStationId);
        const fromCoord = resolveStopCoord(leg.toParentStopId, fromSt);
        const toCoord = resolveStopCoord(nextLeg.fromParentStopId, toSt);
        if (!fromCoord || !toCoord) continue;
        // Skip only if identical physical platform
        if (
          leg.toParentStopId &&
          nextLeg.fromParentStopId &&
          leg.toParentStopId === nextLeg.fromParentStopId
        ) {
          continue;
        }
        if (leg.toStationId === nextLeg.fromStationId && !leg.toParentStopId && !nextLeg.fromParentStopId) {
          continue;
        }
        tasks.push(
          fetchPedestrianWalkPath(
            fromCoord.lat,
            fromCoord.lon,
            toCoord.lat,
            toCoord.lon,
            controller.signal
          ).then((p) => {
            if (p) next.transfers[i] = p;
          })
        );
      }

      // 3. Final walk: closest street exit at alighting station -> destStation
      if (option.alightStation && option.alightStation.id !== destStation.id) {
        const lastLeg = option.legs[option.legs.length - 1];
        const alightPlat =
          resolveStopCoord(lastLeg?.toParentStopId, option.alightStation) ??
          closestPlatformToPoint(option.alightStation, destStation.lat, destStation.lon);
        const alightExitClusters = clusterStationExits(
          option.alightStation.id,
          staticData?.entrances,
          { nearPlatform: alightPlat, maxDistFromPlatformM: 260 }
        );
        const bestAlightExit = pickClosestCluster(
          alightExitClusters,
          destStation.lat,
          destStation.lon
        );
        const walkStart = bestAlightExit ?? alightPlat;
        const destPlat = closestPlatformToPoint(destStation, walkStart.lat, walkStart.lon);
        tasks.push(
          fetchPedestrianWalkPath(
            walkStart.lat,
            walkStart.lon,
            destPlat.lat,
            destPlat.lon,
            controller.signal
          ).then((p) => {
            if (p) next.final = p;
          })
        );
      }

      await Promise.all(tasks);
      if (!cancelled) {
        setNavWalkPaths(next);
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeNavigation, userLocation, stationById, staticData?.stops, staticData?.entrances]);

  const updatedAgoSec = liveData ? Math.max(0, Math.floor((nowMs - liveData.updatedAt) / 1000)) : null;

  return (
    <main className="app-shell">
      {/* Full-Viewport Interactive Map (stays mounted for instant tab switching) */}
      <SubwayMap
        staticData={staticData}
        trains={liveData?.trains ?? []}
        selectedStationId={selectedStation?.id ?? null}
        selectedTrainId={selectedTrainId}
        droppedPin={droppedPin}
        savedPinDestinations={savedPinDestinations}
        activeRoute={activeNavigation?.option ?? null}
        activeRouteDest={activeNavigation?.destStation ?? null}
        activeRouteWalkPaths={navWalkPaths}
        highlightedExit={highlightedExit}
        fitRouteNonce={fitRouteNonce}
        favoriteIds={favoriteIds}
        activeLineFilter={activeLineFilter}
        userLocation={userLocation}
        flyRequest={flyRequest}
        onSelectStation={handleSelectStation}
        onSelectTrain={handleSelectTrain}
        onDropPin={handleDropPin}
        onSelectSavedPin={handleSelectSavedPin}
      />

      {/* Top Header Bar: Brand + Desktop 2-Tab Switcher + Map Controls */}
      <header className="top-nav">
        <div className="top-nav-left">
          <div className="brand-pill">
            <div className="brand-mark" aria-hidden="true">
              M
            </div>
            <div className="brand-meta">
              <h1 className="brand-title">mta.davidrayfu.com</h1>
              <div className="brand-subtitle">
                <span className={`live-dot ${updatedAgoSec && updatedAgoSec > 45 ? 'stale' : ''}`} />
                {liveData ? (
                  <span>
                    {visibleTrainCount} live trains &middot;{' '}
                    {updatedAgoSec !== null && updatedAgoSec < 3
                      ? 'just now'
                      : `${updatedAgoSec ?? 0}s ago`}
                  </span>
                ) : (
                  <span>Connecting to MTA&hellip;</span>
                )}
              </div>
            </div>
          </div>

          {/* Desktop 2-Tab Navigation */}
          <nav className="desktop-tab-bar" aria-label="Main views">
            <button
              id="desktop-tab-map"
              type="button"
              className={`desktop-tab-btn ${activeView === 'map' ? 'active' : ''}`}
              onClick={() => handleSwitchTab('map')}
            >
              <MapIcon size={15} />
              <span>Map</span>
            </button>
            <button
              id="desktop-tab-stops"
              type="button"
              className={`desktop-tab-btn ${activeView === 'stops' ? 'active' : ''}`}
              onClick={() => handleSwitchTab('stops')}
            >
              <Star size={15} fill={activeView === 'stops' ? 'currentColor' : 'none'} />
              <span>Destinations &amp; Favorites</span>
              {activeVisibleDestinations.length > 0 && (
                <span
                  className="tab-badge"
                  title={`${activeVisibleDestinations.length} active frequent ${
                    activeVisibleDestinations.length === 1 ? 'destination' : 'destinations'
                  }`}
                >
                  {activeVisibleDestinations.length}
                </span>
              )}
            </button>
          </nav>
        </div>

        {/* Right Controls: Quick Map Search, Line Filter, Refresh */}
        <div className="map-controls-row">
          {activeView === 'map' && (
            <>
              <div className="map-search-wrap">
                <Search size={15} className="search-icon" />
                <input
                  id="map-search-input"
                  type="text"
                  className="map-search-input"
                  placeholder="Search station, address, or place..."
                  value={mapSearchQuery}
                  onChange={(e) => setMapSearchQuery(e.target.value)}
                  autoComplete="off"
                />
                {mapSearchQuery && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setMapSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}

                {mapSearchQuery.trim() && (
                  <div className="map-search-dropdown" id="map-search-dropdown">
                    {mapSearchResults.length > 0 && (
                      <>
                        {(mapPlaceResults.length > 0 || mapPlacesLoading) && (
                          <div className="search-section-label">Subway &amp; PATH Stations</div>
                        )}
                        {mapSearchResults.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            className="search-result-row"
                            onClick={() => handleSelectStation(st.id)}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink-primary)' }}>
                                {st.name}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                                {st.borough}
                              </div>
                            </div>
                            <div className="station-card-bullets" style={{ justifyContent: 'flex-end' }}>
                              {st.routes.slice(0, 6).map((r) => (
                                <RouteBullet key={r} routeId={r} size="sm" />
                              ))}
                            </div>
                          </button>
                        ))}
                      </>
                    )}

                    {mapSearchQuery.trim().length >= 2 &&
                      (mapPlacesLoading || mapPlaceResults.length > 0) && (
                        <>
                          <div className="search-section-label">
                            Addresses &amp; Places{mapPlacesLoading ? ' · Searching…' : ''}
                          </div>
                          {mapPlaceResults.map((place) => (
                            <button
                              key={place.id}
                              type="button"
                              className="search-result-row"
                              onClick={() => {
                                handleSelectPin({
                                  lat: place.lat,
                                  lon: place.lon,
                                  label: place.name,
                                });
                                setMapSearchQuery('');
                              }}
                            >
                              <div className="place-result-left">
                                <span className="place-result-icon" aria-hidden="true">
                                  <MapPin size={13} />
                                </span>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink-primary)' }}>
                                    {place.name}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                                    {place.subtitle}
                                  </div>
                                </div>
                              </div>
                              {place.category && (
                                <span className="place-result-cat">{place.category}</span>
                              )}
                            </button>
                          ))}
                        </>
                      )}

                    {mapSearchResults.length === 0 &&
                      !mapPlacesLoading &&
                      mapPlaceResults.length === 0 && (
                        <div style={{ padding: '12px', fontSize: 13, color: 'var(--ink-muted)' }}>
                          No stations or places found
                        </div>
                      )}
                  </div>
                )}
              </div>

              <button
                id="btn-line-filter"
                type="button"
                className={`filter-toggle-btn ${activeLineFilter.length > 0 || lineFilterOpen ? 'active' : ''}`}
                onClick={() => setLineFilterOpen((o) => !o)}
                aria-expanded={lineFilterOpen}
              >
                {activeLineFilter.length > 0 ? (
                  <>
                    <span className="filter-toggle-bullets">
                      {activeLineFilter.slice(0, 3).map((rid) => (
                        <RouteBullet key={rid} routeId={rid} size="sm" />
                      ))}
                      {activeLineFilter.length > 3 && (
                        <span className="filter-toggle-extra">+{activeLineFilter.length - 3}</span>
                      )}
                    </span>
                    {activeLineFilter.length === 1 && <span>Line</span>}
                  </>
                ) : (
                  <>
                    <Filter size={15} />
                    <span>Lines</span>
                  </>
                )}
              </button>

              {lineFilterOpen && (
                <div className="line-filter-popover" id="line-filter-popover">
                  <div className="section-head">
                    <h2 className="section-label">
                      Filter Live Map by Lines
                      {activeLineFilter.length > 0 ? ` (${activeLineFilter.length})` : ''}
                    </h2>
                    <div className="line-filter-popover-actions">
                      {activeLineFilter.length > 0 && (
                        <button
                          id="btn-clear-line-filter"
                          type="button"
                          className="section-action"
                          onClick={() => setActiveLineFilter([])}
                        >
                          Show all
                        </button>
                      )}
                      <button
                        id="btn-close-line-filter"
                        type="button"
                        className="section-action"
                        onClick={() => setLineFilterOpen(false)}
                      >
                        Done
                      </button>
                    </div>
                  </div>
                  <div className="line-filter-grid" role="group" aria-label="Filter subway lines">
                    {FILTER_ROUTES.map((rid) => {
                      const selected = activeLineFilter.includes(rid);
                      const dimmed = activeLineFilter.length > 0 && !selected;
                      return (
                        <button
                          key={rid}
                          type="button"
                          className={`line-chip-bullet ${selected ? 'selected' : ''} ${
                            dimmed ? 'dimmed' : ''
                          }`}
                          onClick={() => handleToggleLineFilter(rid)}
                          aria-pressed={selected}
                          title={`Toggle ${rid === 'GS' ? 'Shuttle' : rid} line filter`}
                        >
                          <RouteBullet routeId={rid} size="md" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          <button
            id="btn-refresh-live"
            type="button"
            className={`icon-btn round ${isRefreshing ? 'spinning' : ''}`}
            onClick={() => void fetchLive(true)}
            title="Refresh live MTA data"
            aria-label="Refresh live MTA data"
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>

      {/* Map Floating Action Controls (Visible on Map View) */}
      {activeView === 'map' && (
        <div
          className={`map-fab-stack ${
            isMobileViewport && activeNavigation && navMapPreview ? 'above-nav-bar' : ''
          }`}
        >
          <button
            id="btn-locate-me"
            type="button"
            className={`map-fab ${geoState === 'granted' ? 'active' : ''}`}
            onClick={handleLocateFab}
            title="Center map on your current location"
            aria-label="Center map on your current location"
          >
            <LocateFixed size={19} />
          </button>

          <button
            id="btn-reset-nyc"
            type="button"
            className="map-fab"
            onClick={() =>
              setFlyRequest({ lat: 40.742, lon: -73.9845, zoom: 12.2, nonce: Date.now() })
            }
            title="Reset map to New York City"
            aria-label="Reset map to New York City"
          >
            <Compass size={19} />
          </button>
        </div>
      )}

      {/* Floating Route Preview Bar on Mobile when tapping "Map" from Directions */}
      {activeView === 'map' && activeNavigation && navMapPreview && isMobileViewport && !selectedTrain && (() => {
        const opt = activeNavigation.option;
        const initWalkSec = navWalkPaths?.initial?.durationSec ?? opt.originWalkSec;
        const lastLeg = opt.legs[opt.legs.length - 1];
        const hasFinal = Boolean(opt.alightStation && opt.finalWalkMinutes);
        const finalSec = hasFinal
          ? navWalkPaths?.final?.durationSec ?? opt.finalWalkSec ?? (opt.finalWalkMinutes ?? 1) * 60
          : 0;
        const effArrive = hasFinal ? lastLeg.arriveTime + finalSec : opt.arriveTime;
        const totalMin = Math.max(
          1,
          Math.round((initWalkSec + Math.max(60, effArrive - opt.departTime)) / 60)
        );
        return (
          <div className="nav-map-bar" id="nav-map-preview-bar" role="region" aria-label="Active route map preview">
            <div className="nav-map-bar-info">
              <div className="nav-map-bar-title">
                To {activeNavigation.destStation.name}
              </div>
              <div className="nav-map-bar-meta">
                {opt.legs.map((leg, idx) => (
                  <RouteBullet key={`${leg.tripId}-${idx}`} routeId={leg.routeId} size="sm" />
                ))}
                <span>
                  {opt.connectionTiming ? '~' : ''}
                  {totalMin} min &middot; {formatClockTime(effArrive)}
                </span>
              </div>
            </div>
            <div className="nav-map-bar-actions">
              <button
                id="btn-nav-show-steps"
                type="button"
                className="nav-map-steps-btn"
                onClick={() => setNavMapPreview(false)}
              >
                <List size={14} />
                <span>Steps</span>
              </button>
              <button
                id="btn-nav-bar-close"
                type="button"
                className="icon-btn"
                onClick={handleCloseNavigation}
                aria-label="Close directions"
                title="Close directions"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Selected Live Train Floating Inspector (Map View) */}
      {activeView === 'map' &&
        selectedTrain &&
        !selectedStation &&
        !droppedPin &&
        (!activeNavigation || navMapPreview) && (
        <TrainInspector
          train={selectedTrain}
          nowMs={nowMs}
          onClose={() => setSelectedTrainId(null)}
          onSelectStation={handleSelectStation}
        />
      )}

      {/* TAB 2: Dedicated Destinations & Favorites View (Zero Drag Bugs on Android/iOS!) */}
      {activeView === 'stops' && (
        <section className="stops-page" id="favorites-nearby-view" aria-label="Destinations and Favorites">
          <div className="stops-page-scroll">
            <div className="stops-page-inner">
              {/* Search Bar */}
              <div className="stops-search-bar">
                <Search size={16} className="search-icon" />
                <input
                  id="station-search-input"
                  type="text"
                  className="stops-search-input"
                  placeholder="Search stations, addresses, or places..."
                  value={stopsSearchQuery}
                  onChange={(e) => setStopsSearchQuery(e.target.value)}
                  autoComplete="off"
                />
                {stopsSearchQuery && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setStopsSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>

              {stopsSearchQuery.trim() ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {stopsSearchQuery.trim().length >= 2 &&
                    (stopsPlacesLoading || stopsPlaceResults.length > 0) && (
                      <div>
                        <div className="section-head">
                          <h2 className="section-label">
                            Addresses &amp; Places
                            {stopsPlacesLoading ? ' · Searching…' : ` (${stopsPlaceResults.length})`}
                          </h2>
                        </div>
                        {stopsPlaceResults.length > 0 && (
                          <div className="place-search-grid">
                            {stopsPlaceResults.map((place) => (
                              <button
                                key={place.id}
                                type="button"
                                className="place-result-card"
                                onClick={() => {
                                  handleSelectPin({
                                    lat: place.lat,
                                    lon: place.lon,
                                    label: place.name,
                                  });
                                }}
                              >
                                <div className="place-result-left">
                                  <span className="place-result-icon" aria-hidden="true">
                                    <MapPin size={14} />
                                  </span>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink-primary)' }}>
                                      {place.name}
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 2 }}>
                                      {place.subtitle}
                                    </div>
                                  </div>
                                </div>
                                {place.category && (
                                  <span className="place-result-cat">{place.category}</span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        Matching Stations ({stopsSearchResults.length})
                      </h2>
                    </div>
                    {stopsSearchResults.length === 0 ? (
                      !stopsPlacesLoading && stopsPlaceResults.length === 0 ? (
                        <div className="empty-card">
                          <div className="empty-card-icon">
                            <Search size={18} />
                          </div>
                          <div>
                            No stations or places matched &ldquo;{stopsSearchQuery}&rdquo;. Try an address, restaurant, street, or train line.
                          </div>
                        </div>
                      ) : (
                        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', padding: '2px 2px 6px' }}>
                          No subway or PATH stations matched &ldquo;{stopsSearchQuery}&rdquo;.
                        </div>
                      )
                    ) : (
                      <div className="stops-grid">
                        {stopsSearchResults.map((st) => (
                          <StationCard
                            key={st.id}
                            station={st}
                            nextArrivals={liveData?.nextByStation[st.id] ?? []}
                            walkEstimate={walkByStation.get(st.id) ?? null}
                            isFavorite={favoriteIds.has(st.id)}
                            destinationLabels={destinationsByStation.get(st.id)?.map((d) => d.label)}
                            nowMs={nowMs}
                            onSelect={handleSelectStation}
                            onToggleFavorite={handleToggleFavorite}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {/* Location Status Banner */}
                  {(geoState === 'denied' || geoState === 'outside') && (
                    <div className="location-banner">
                      <div className="location-banner-left">
                        <LocateFixed size={16} />
                        <span className="location-banner-text">
                          {geoState === 'outside'
                            ? 'Your GPS is outside NYC. Preview nearby stops from Midtown?'
                            : 'Enable GPS to sort nearby stops, or preview from Midtown.'}
                        </span>
                      </div>
                      <button
                        id="btn-demo-midtown"
                        type="button"
                        className="location-banner-btn"
                        onClick={handleUseMidtownDemo}
                      >
                        Midtown
                      </button>
                    </div>
                  )}

                  {/* Section 1: Frequent Destinations */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        Frequent Destinations
                        {hasNycLocation && activeVisibleDestinations.length > 0
                          ? ` (${activeVisibleDestinations.length})`
                          : ''}
                      </h2>
                      <div className="section-head-actions">
                        {destinations.length > 0 && (
                          <button
                            id="btn-manage-destinations"
                            type="button"
                            className="section-action"
                            onClick={() => setManageDestinationsOpen((o) => !o)}
                            aria-expanded={manageDestinationsOpen}
                          >
                            {manageDestinationsOpen ? 'Done' : `Manage (${destinations.length})`}
                          </button>
                        )}
                        <button
                          id="btn-add-destination"
                          type="button"
                          className="section-add-btn"
                          onClick={() => handleOpenAddDestination(null)}
                        >
                          <Plus size={13} />
                          <span>Add</span>
                        </button>
                      </div>
                    </div>

                    {manageDestinationsOpen && destinations.length > 0 && (
                      <div className="dest-manage-list" id="destinations-manage-list">
                        {destinationStates.map(({ dest, station, isActive, isAtDestination, nextActiveLabel }) => (
                          <div key={dest.id} className="dest-manage-row">
                            <div className="dest-manage-left">
                              <div className={`dest-icon-badge ${dest.icon}`} aria-hidden="true">
                                <DestinationIconGlyph icon={dest.icon} size={14} />
                              </div>
                              <div className="dest-manage-meta">
                                <div className="dest-manage-title">
                                  <span>{dest.label}</span>
                                  <span className="dest-manage-station">
                                    &middot; {station?.name ?? dest.stationId}
                                  </span>
                                </div>
                                <div className="dest-manage-sub">
                                  {formatScheduleSummary(dest.schedule)}
                                </div>
                              </div>
                            </div>
                            <div className="dest-manage-right">
                              <span
                                className={`dest-status-pill ${
                                  isAtDestination ? 'here' : isActive ? 'active' : ''
                                }`}
                              >
                                {isAtDestination
                                  ? "You're here"
                                  : isActive
                                    ? 'Active now'
                                    : nextActiveLabel ?? 'Inactive'}
                              </span>
                              <button
                                type="button"
                                className="dest-edit-btn"
                                onClick={() => handleOpenEditDestination(dest)}
                                aria-label={`Edit ${dest.label}`}
                                title="Edit destination"
                              >
                                <Pencil size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {destinations.length === 0 ? (
                      <div className="empty-card">
                        <div className="empty-card-icon">
                          <MapPin size={18} />
                        </div>
                        <div className="empty-card-body">
                          <span>
                            Save stations or press &amp; hold anywhere on the map to pin places like Home or Work with a schedule.
                          </span>
                          <button
                            id="btn-empty-add-destination"
                            type="button"
                            className="section-action"
                            onClick={() => handleOpenAddDestination(null)}
                          >
                            + Add destination
                          </button>
                        </div>
                      </div>
                    ) : !hasNycLocation ? (
                      <div className="empty-card">
                        <div className="empty-card-icon">
                          <LocateFixed size={18} />
                        </div>
                        <div className="empty-card-body">
                          <span>
                            Enable GPS (or preview from Midtown) to see live trains from nearby stations to your scheduled destinations.
                          </span>
                          {geoState !== 'denied' && geoState !== 'outside' && (
                            <div className="section-head-actions">
                              <button
                                type="button"
                                className="section-action"
                                onClick={handleUseMidtownDemo}
                              >
                                Preview Midtown
                              </button>
                              <button
                                type="button"
                                className="section-action"
                                onClick={() => requestUserLocation(true)}
                              >
                                Use my GPS
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    ) : activeVisibleDestinations.length > 0 ? (
                      <div className="destinations-grid">
                        {activeVisibleDestinations.map(({ dest, station, route }) => (
                          <DestinationCard
                            key={dest.id}
                            destination={dest}
                            destStation={station!}
                            route={route}
                            nowMs={nowMs}
                            onSelectStation={handleSelectStation}
                            onSelectPin={handleSelectPin}
                            onSelectRouteOption={handleSelectRouteOption}
                            onEdit={handleOpenEditDestination}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="empty-card">
                        <div className="empty-card-icon">
                          <MapPin size={18} />
                        </div>
                        <div>
                          {activeAtHereDestinations.length > 0
                            ? `You're already closest to ${activeAtHereDestinations
                                .map((s) => s.dest.label)
                                .join(' & ')} — no other destinations are scheduled right now.`
                            : 'No destinations are scheduled for right now.'}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Section 2: Saved Favorites */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        Saved Favorites ({favoriteStations.length})
                      </h2>
                      {favoriteStations.length > 0 && (
                        <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                          Live countdowns
                        </span>
                      )}
                    </div>

                    {favoriteStations.length === 0 ? (
                      <div className="empty-card">
                        <div className="empty-card-icon">
                          <Star size={18} />
                        </div>
                        <div>
                          No favorite stops yet. Tap the star icon on any station below or on the map to pin your regular stops here.
                        </div>
                      </div>
                    ) : (
                      <div className="stops-grid">
                        {favoriteStations.map((st) => (
                          <StationCard
                            key={st.id}
                            station={st}
                            nextArrivals={liveData?.nextByStation[st.id] ?? []}
                            walkEstimate={walkByStation.get(st.id) ?? null}
                            isFavorite={true}
                            destinationLabels={destinationsByStation.get(st.id)?.map((d) => d.label)}
                            nowMs={nowMs}
                            onSelect={handleSelectStation}
                            onToggleFavorite={handleToggleFavorite}
                          />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Section 3: Nearby Stops */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        {hasNycLocation && userLocation
                          ? userLocation.simulated
                            ? 'Nearby Stops — Midtown Preview'
                            : 'Closest Stops to You'
                          : 'Major NYC Transfer Hubs'}
                      </h2>
                      {!userLocation && geoState !== 'denied' && (
                        <button
                          type="button"
                          className="section-action"
                          onClick={() => requestUserLocation(true)}
                        >
                          Use my GPS
                        </button>
                      )}
                    </div>

                    <div className="stops-grid">
                      {nearbyStations.map((st) => (
                        <StationCard
                          key={st.id}
                          station={st}
                          nextArrivals={liveData?.nextByStation[st.id] ?? []}
                          walkEstimate={walkByStation.get(st.id) ?? null}
                          isFavorite={favoriteIds.has(st.id)}
                          destinationLabels={destinationsByStation.get(st.id)?.map((d) => d.label)}
                          nowMs={nowMs}
                          onSelect={handleSelectStation}
                          onToggleFavorite={handleToggleFavorite}
                        />
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {/* STOP DEPARTURES, PINNED DESTINATION & STEP-BY-STEP NAVIGATION VIEW */}
      {(activeNavigation || selectedStation || droppedPin) &&
        !(activeNavigation && navMapPreview && isMobileViewport) && (
        <>
          {activeView === 'stops' && (
            <div
              className="stop-drawer-backdrop"
              onClick={
                activeNavigation
                  ? handleCloseNavigation
                  : droppedPin
                    ? handleBackFromPin
                    : handleBackFromStop
              }
              aria-hidden="true"
            />
          )}
          <aside
            className={`stop-drawer-panel ${activeView === 'stops' ? 'over-stops' : ''}`}
            aria-label={
              activeNavigation
                ? 'Step-by-Step Directions'
                : droppedPin
                  ? 'Pinned Destination'
                  : 'Station Departures'
            }
          >
            {activeNavigation ? (
              <RouteNavigationView
                option={activeNavigation.option}
                destStation={activeNavigation.destStation}
                destinationLabel={activeNavigation.destinationLabel}
                allStationsById={stationById}
                staticData={staticData}
                stopsById={staticData?.stops}
                entrances={staticData?.entrances}
                transferWalkSec={staticData?.transferWalkSec}
                walkPaths={navWalkPaths}
                liveData={liveData}
                userLocation={userLocation}
                nowMs={nowMs}
                backLabel={
                  selectedStation
                    ? selectedStation.name
                    : droppedPin
                      ? droppedPin.label
                      : 'Back'
                }
                showViewOnMap={isMobileViewport || activeView === 'stops'}
                onBack={handleBackFromNavigation}
                onViewOnMap={handleViewNavigationOnMap}
                onClose={handleCloseNavigation}
                onSelectStation={handleSelectStation}
                onTrackTrain={handleSelectTrainFromStop}
                onHighlightExit={setHighlightedExit}
              />
            ) : selectedStation ? (
              <StopView
                station={selectedStation}
                allStationsById={stationById}
                transferWalkSec={staticData?.transferWalkSec}
                liveData={liveData}
                isRefreshing={isRefreshing}
                isFavorite={favoriteIds.has(selectedStation.id)}
                stationDestinations={destinationsByStation.get(selectedStation.id) ?? []}
                routeToStation={selectedStationRoute}
                walkEstimate={walkByStation.get(selectedStation.id) ?? null}
                hasNycLocation={hasNycLocation}
                userLocation={userLocation}
                nowMs={nowMs}
                backLabel={activeView === 'stops' ? 'Back' : 'Map'}
                showViewOnMap={activeView === 'stops'}
                onBack={handleBackFromStop}
                onViewOnMap={handleViewSelectedOnMap}
                onRefresh={() => void fetchLive(true)}
                onToggleFavorite={handleToggleFavorite}
                onAddDestination={handleOpenAddDestination}
                onEditDestination={handleOpenEditDestination}
                onSelectStation={handleSelectStation}
                onSelectTrain={handleSelectTrainFromStop}
                onSelectRouteOption={handleSelectRouteOption}
                onRequestLocation={() => requestUserLocation(true)}
                onUseMidtownDemo={handleUseMidtownDemo}
              />
            ) : droppedPin ? (
              <PinDestinationView
                pin={droppedPin}
                savedDestinations={savedDestinationsForPin}
                allStations={staticData?.stations ?? []}
                routeToPin={droppedPinRoute}
                isRefreshing={isRefreshing}
                hasNycLocation={hasNycLocation}
                userLocation={userLocation}
                nowMs={nowMs}
                backLabel={activeView === 'stops' ? 'Back' : 'Map'}
                showViewOnMap={activeView === 'stops'}
                onBack={handleBackFromPin}
                onViewOnMap={handleViewPinOnMap}
                onRefresh={() => void fetchLive(true)}
                onSaveAsDestination={handleOpenSavePinDestination}
                onEditDestination={handleOpenEditDestination}
                onSelectStation={handleSelectStation}
                onSelectRouteOption={handleSelectRouteOption}
                onRequestLocation={() => requestUserLocation(true)}
                onUseMidtownDemo={handleUseMidtownDemo}
              />
            ) : null}
          </aside>
        </>
      )}

      {/* ADD / EDIT DESTINATION MODAL */}
      {destModalState && staticData && (
        <DestinationModal
          stations={staticData.stations}
          stationById={stationById}
          distanceByStation={distanceByStation}
          editing={destModalState.editing}
          initialStationId={destModalState.initialStationId}
          initialPin={destModalState.initialPin}
          biasLocation={hasNycLocation ? userLocation : null}
          onSave={handleSaveDestination}
          onDelete={handleDeleteDestination}
          onClose={() => setDestModalState(null)}
        />
      )}

      {/* MOBILE BOTTOM 2-TAB NAVIGATION BAR (Android & iOS) */}
      <nav className="mobile-bottom-nav" aria-label="Mobile tabs">
        <button
          id="mobile-tab-map"
          type="button"
          className={`mobile-tab-btn ${activeView === 'map' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('map')}
        >
          <span className="mobile-tab-icon-wrap">
            <MapIcon size={20} />
          </span>
          <span>Map</span>
        </button>

        <button
          id="mobile-tab-stops"
          type="button"
          className={`mobile-tab-btn ${activeView === 'stops' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('stops')}
        >
          <span className="mobile-tab-icon-wrap">
            <Star size={20} fill={activeView === 'stops' ? 'currentColor' : 'none'} />
            {activeVisibleDestinations.length > 0 && (
              <span className="mobile-tab-count">{activeVisibleDestinations.length}</span>
            )}
          </span>
          <span>Destinations &amp; Favorites</span>
        </button>
      </nav>
    </main>
  );
}

export default App;
