import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft,
  Compass,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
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
import { LocationDetailsView, type LocationTarget } from './components/LocationDetailsView';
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
  formatClockTime,
  haversineMiles,
  interpolateTrainPose,
  isWithinNycMetro,
} from './utils/transit';
import { clusterStationExits, pickClosestCluster } from './utils/carBoarding';

const FAVORITES_STORAGE_KEY = 'mta_davidrayfu_favorites_v1';
const EMPTY_LINE_FILTER: readonly string[] = [];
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

  // Floating Destinations & Favorites window toggle (Map is always live underneath)
  const [savedWindowOpen, setSavedWindowOpen] = useState(false);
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
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 844
  );
  const [drawerTopPx, setDrawerTopPx] = useState<number | null>(null);
  const [isDrawerDragging, setIsDrawerDragging] = useState(false);
  const topNavRef = useRef<HTMLElement | null>(null);
  const drawerDragRef = useRef<{
    pointerId: number;
    startY: number;
    startTop: number;
    lastY: number;
    lastTime: number;
    vy: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 780px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobileViewport(e.matches);
      if (!e.matches) {
        setNavMapPreview(false);
        setDrawerTopPx(null);
        setIsDrawerDragging(false);
      }
    };
    const onResize = () => {
      setViewportHeight(window.innerHeight);
    };
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    window.addEventListener('resize', onResize);
    return () => {
      mq.removeEventListener('change', onChange);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const [mapSearchQuery, setMapSearchQuery] = useState('');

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
    bearing?: number;
    pitch?: number;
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
      setSavedWindowOpen(false);
      setActiveNavigation(null);
      setNavMapPreview(false);
      setDroppedPin(null);
      setSelectedStationId(stationId);
      setSelectedTrainId(null);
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

    setSavedWindowOpen(false);
    setActiveNavigation(null);
    setNavMapPreview(false);
    setSelectedStationId(null);
    setSelectedTrainId(null);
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
    setSavedWindowOpen(false);
    setActiveNavigation(null);
    setNavMapPreview(false);
    setSelectedStationId(null);
    setSelectedTrainId(null);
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
    setSavedWindowOpen(false);
    setActiveNavigation(null);
    setNavMapPreview(false);
    setDroppedPin(null);
  }, []);

  const handleViewPinOnMap = useCallback(() => {
    if (!droppedPin) return;
    setSavedWindowOpen(false);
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
    setSavedWindowOpen(false);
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
      setSavedWindowOpen(false);
      setSelectedTrainId(null);
      setNavMapPreview(false);
      // Always associate navigation with the destination location so Back returns to it
      if (isPinStationId(destStation.id)) {
        setSelectedStationId(null);
        setDroppedPin((cur) => {
          if (
            cur &&
            Math.abs(cur.lat - destStation.lat) < 0.0001 &&
            Math.abs(cur.lon - destStation.lon) < 0.0001
          ) {
            return cur;
          }
          return {
            lat: destStation.lat,
            lon: destStation.lon,
            label: destStation.name,
          };
        });
      } else {
        const resolvedId = resolveStationId(destStation.id);
        setDroppedPin(null);
        setSelectedStationId(resolvedId);
        const nextUrl = `/stop/${encodeURIComponent(resolvedId)}`;
        if (window.location.pathname !== nextUrl) {
          window.history.pushState({ stationId: resolvedId }, '', nextUrl);
        }
      }
      setActiveNavigation({ option, destStation, destinationLabel });
    },
    [resolveStationId]
  );

  const handleBackFromNavigation = useCallback(() => {
    setNavMapPreview(false);
    setActiveNavigation(null);
  }, []);

  const handleCloseNavigation = useCallback(() => {
    setSavedWindowOpen(false);
    setNavMapPreview(false);
    setActiveNavigation(null);
    setSelectedStationId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleViewNavigationOnMap = useCallback(() => {
    setSavedWindowOpen(false);
    setNavMapPreview(false);
    if (isMobileViewport) {
      const half = Math.round(viewportHeight * 0.48);
      const peek = Math.max(200, viewportHeight - 120);
      setDrawerTopPx((cur) => (cur === null || cur < half - 24 ? half : peek));
    }
    setFitRouteNonce((n) => n + 1);
  }, [isMobileViewport, viewportHeight]);

  const handleToggleSavedWindow = useCallback(() => {
    if (savedWindowOpen) {
      setSavedWindowOpen(false);
      return;
    }
    setNavMapPreview(false);
    setActiveNavigation(null);
    setSelectedStationId(null);
    setSelectedTrainId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setSavedWindowOpen(true);
  }, [savedWindowOpen]);

  const handleViewSelectedOnMap = useCallback(() => {
    if (!selectedStation) return;
    setSavedWindowOpen(false);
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
      setSavedWindowOpen(false);
      setActiveNavigation(null);
      setNavMapPreview(false);
      setSelectedStationId(null);
      setDroppedPin(null);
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
      setSavedWindowOpen(false);
      setActiveNavigation(null);
      setNavMapPreview(false);
      setSelectedStationId(null);
      setDroppedPin(null);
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
    [staticData]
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

  const { results: mapPlaceResults, loading: mapPlacesLoading } = usePlaceSearch(mapSearchQuery, {
    enabled: true,
    biasLat: hasNycLocation ? userLocation?.lat : undefined,
    biasLon: hasNycLocation ? userLocation?.lon : undefined,
    limit: 5,
  });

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

  const selectedLocation = useMemo<LocationTarget | null>(() => {
    if (selectedStation) return { kind: 'station', station: selectedStation };
    if (droppedPin) return { kind: 'pin', pin: droppedPin };
    return null;
  }, [selectedStation, droppedPin]);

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
  const isFeedStale = Boolean(updatedAgoSec !== null && updatedAgoSec > 45);
  const refreshAgeLabel = !liveData
    ? '…'
    : updatedAgoSec === null || updatedAgoSec < 5
      ? 'now'
      : updatedAgoSec < 60
        ? `${updatedAgoSec}s`
        : `${Math.floor(updatedAgoSec / 60)}m`;

  const isNavDrawerOpen = Boolean(activeNavigation && !(navMapPreview && isMobileViewport));
  const isDetailDrawerOpen = Boolean(
    (activeNavigation || selectedLocation) && !(activeNavigation && navMapPreview && isMobileViewport)
  );
  const navMode: 'map' | 'favorites' | 'location' | 'navigation' = isNavDrawerOpen
    ? 'navigation'
    : selectedLocation
      ? 'location'
      : savedWindowOpen
        ? 'favorites'
        : 'map';

  // Reset mobile split sheet back to expanded whenever both Location Details and Navigation close
  useEffect(() => {
    if (!isDetailDrawerOpen) {
      setDrawerTopPx(null);
      setIsDrawerDragging(false);
    }
  }, [isDetailDrawerOpen]);

  const topNavBottom = topNavRef.current?.getBoundingClientRect().bottom;
  const expandedDrawerTop =
    topNavBottom && topNavBottom > 30 ? Math.round(topNavBottom + 8) : 60;
  const halfDrawerTop = Math.round(viewportHeight * 0.48);
  const peekDrawerTop = Math.max(expandedDrawerTop + 140, viewportHeight - 120);
  const effectiveDrawerTop =
    drawerTopPx === null
      ? expandedDrawerTop
      : Math.max(expandedDrawerTop, Math.min(peekDrawerTop, drawerTopPx));
  const isDrawerSplit =
    isMobileViewport && isDetailDrawerOpen && effectiveDrawerTop > expandedDrawerTop + 6;
  const mobileSheetHeight =
    isMobileViewport && isDetailDrawerOpen
      ? Math.max(0, viewportHeight - effectiveDrawerTop)
      : 0;

  const frameMapForSplit = (nextTop: number | null) => {
    if (nextTop === null || nextTop <= expandedDrawerTop + 10) return;
    if (activeNavigation) {
      setFitRouteNonce((n) => n + 1);
    } else if (selectedLocation) {
      const target =
        selectedLocation.kind === 'station' ? selectedLocation.station : selectedLocation.pin;
      setFlyRequest({
        lat: target.lat,
        lon: target.lon,
        zoom: 14.8,
        nonce: Date.now(),
      });
    }
  };

  const handleDrawerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobileViewport) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawerDragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startTop: effectiveDrawerTop,
      lastY: e.clientY,
      lastTime: e.timeStamp,
      vy: 0,
      moved: false,
    };
    setIsDrawerDragging(true);
  };

  const handleDrawerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = drawerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) > 4) {
      drag.moved = true;
    }
    const dt = Math.max(1, e.timeStamp - drag.lastTime);
    drag.vy = (e.clientY - drag.lastY) / dt;
    drag.lastY = e.clientY;
    drag.lastTime = e.timeStamp;
    const clamped = Math.max(
      expandedDrawerTop,
      Math.min(peekDrawerTop, Math.round(drag.startTop + dy))
    );
    setDrawerTopPx(clamped);
  };

  const handleDrawerPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = drawerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    drawerDragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsDrawerDragging(false);

    let nextTop: number | null;
    if (!drag.moved) {
      // Tap handle to cycle cleanly: Full -> 50/50 Split -> Peek -> Full
      if (effectiveDrawerTop <= expandedDrawerTop + 36) {
        nextTop = halfDrawerTop;
      } else if (effectiveDrawerTop < peekDrawerTop - 60) {
        nextTop = peekDrawerTop;
      } else {
        nextTop = null;
      }
    } else if (drag.vy > 0.45) {
      // Fast downward flick
      nextTop = effectiveDrawerTop < halfDrawerTop - 24 ? halfDrawerTop : peekDrawerTop;
    } else if (drag.vy < -0.45) {
      // Fast upward flick
      nextTop = effectiveDrawerTop > halfDrawerTop + 24 ? halfDrawerTop : null;
    } else if (effectiveDrawerTop <= expandedDrawerTop + 28) {
      nextTop = null;
    } else if (effectiveDrawerTop >= peekDrawerTop - 28) {
      nextTop = peekDrawerTop;
    } else {
      // Keep exact user-selected split position
      nextTop = effectiveDrawerTop;
    }

    const wasExpanded = drag.startTop <= expandedDrawerTop + 10;
    setDrawerTopPx(nextTop);
    if (wasExpanded || !drag.moved) {
      frameMapForSplit(nextTop);
    }
  };

  const handleNavPrimaryClick = () => {
    if (navMode === 'map') {
      handleToggleSavedWindow();
    } else if (navMode === 'favorites') {
      setSavedWindowOpen(false);
    } else if (navMode === 'location') {
      if (selectedLocation?.kind === 'pin') {
        handleBackFromPin();
      } else {
        handleBackFromStop();
      }
    } else if (navMode === 'navigation') {
      handleBackFromNavigation();
    }
  };

  const navPrimaryLabel =
    navMode === 'map'
      ? 'Open Favorites'
      : navMode === 'navigation'
        ? 'Back to location'
        : 'Back to Map';

  const titleBarLabel =
    navMode === 'favorites'
      ? 'Favorites'
      : navMode === 'location' && selectedLocation
        ? selectedLocation.kind === 'station'
          ? selectedLocation.station.name
          : selectedLocation.pin.label
        : navMode === 'navigation' && activeNavigation
          ? activeNavigation.destinationLabel ?? activeNavigation.destStation.name
          : '';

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
        mobileBottomPadding={mobileSheetHeight}
        favoriteIds={favoriteIds}
        activeLineFilter={EMPTY_LINE_FILTER}
        userLocation={userLocation}
        flyRequest={flyRequest}
        onSelectStation={handleSelectStation}
        onSelectTrain={handleSelectTrain}
        onDropPin={handleDropPin}
        onSelectSavedPin={handleSelectSavedPin}
      />

      {/* Unified Top Bar: Navigation Button + Dynamic Search/Title Bar + Refresh */}
      <header className="top-nav" ref={topNavRef}>
        <div className="top-nav-left">
          <button
            id="btn-nav-primary"
            type="button"
            className="map-fab saved-fab"
            onClick={handleNavPrimaryClick}
            aria-label={navPrimaryLabel}
            title={navPrimaryLabel}
          >
            {navMode === 'map' ? (
              <Star size={18} />
            ) : navMode === 'navigation' ? (
              <ArrowLeft size={18} />
            ) : (
              <MapIcon size={18} />
            )}
            {navMode === 'map' && activeVisibleDestinations.length > 0 && (
              <span className="map-fab-badge">{activeVisibleDestinations.length}</span>
            )}
          </button>

          {navMode === 'map' ? (
            <div className="map-search-wrap">
              <Search size={16} className="search-icon" />
              <input
                id="map-search-input"
                type="text"
                className="map-search-input"
                placeholder="Search stations, addresses, or places..."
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
          ) : (
            <div className="top-title-bar" id="top-title-bar" title={titleBarLabel}>
              {navMode === 'favorites' ? (
                <Star size={16} fill="currentColor" className="top-title-icon" aria-hidden="true" />
              ) : navMode === 'location' ? (
                <MapPin size={16} className="top-title-icon" aria-hidden="true" />
              ) : (
                <Navigation size={15} className="top-title-icon" aria-hidden="true" />
              )}
              <span className="top-title-text">{titleBarLabel}</span>
            </div>
          )}
        </div>

        {/* Top-Right Control: Refresh with Staleness */}
        <div className="map-controls-row">
          <button
            id="btn-refresh-live"
            type="button"
            className={`map-fab refresh-fab ${isRefreshing ? 'spinning' : ''} ${
              isFeedStale ? 'stale' : ''
            }`}
            onClick={() => void fetchLive(true)}
            title={
              liveData
                ? `Refresh live data (updated ${
                    updatedAgoSec !== null && updatedAgoSec < 3
                      ? 'just now'
                      : `${updatedAgoSec ?? 0}s ago`
                  })`
                : 'Connecting to MTA…'
            }
            aria-label={`Refresh live data (${refreshAgeLabel})`}
          >
            <RefreshCw size={14} />
            <span className="map-fab-age">{refreshAgeLabel}</span>
          </button>
        </div>
      </header>

      {/* Map Floating Action Controls (Bottom-Right Stack: Locate, Reorient North) */}
      <div
        className={`map-fab-stack ${
          isMobileViewport && activeNavigation && navMapPreview ? 'above-nav-bar' : ''
        } ${
          isDrawerSplit && effectiveDrawerTop - expandedDrawerTop >= 120 ? 'above-split-sheet' : ''
        } ${isDrawerDragging ? 'dragging-sheet' : ''}`}
        style={
          isDrawerSplit && effectiveDrawerTop - expandedDrawerTop >= 120
            ? { bottom: `${viewportHeight - effectiveDrawerTop + 12}px` }
            : undefined
        }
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
            setFlyRequest({
              lat: 40.742,
              lon: -73.9845,
              zoom: 12.2,
              bearing: 0,
              pitch: 0,
              nonce: Date.now(),
            })
          }
          title="Reorient north & reset map to New York City"
          aria-label="Reorient north and reset map to New York City"
        >
          <Compass size={19} />
        </button>
      </div>

      {/* Floating Route Preview Bar on Mobile when tapping "Map" from Directions */}
      {!savedWindowOpen && activeNavigation && navMapPreview && isMobileViewport && !selectedTrain && (() => {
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
      {!savedWindowOpen &&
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

      {/* FAVORITES WINDOW (Left Panel on Desktop, Covers Map on Mobile) */}
      {savedWindowOpen && (
        <aside
          className="saved-window-panel"
          id="favorites-nearby-view"
          aria-label="Favorites"
        >
          <div className="saved-window-scroll">
            <div className="stops-page-inner">
                  {/* Location Status Banner */}
                  {(geoState === 'denied' || geoState === 'outside') && (
                    <div className="location-banner">
                      <div className="location-banner-left">
                        <LocateFixed size={16} />
                        <span className="location-banner-text">
                          {geoState === 'outside'
                            ? 'Your GPS is outside NYC. Preview nearby stations from Midtown?'
                            : 'Enable GPS to sort nearby stations, or preview from Midtown.'}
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

                  {/* Section 1: Saved Destinations */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        Saved Destinations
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

                  {/* Section 2: Saved Stations */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">
                        Saved Stations ({favoriteStations.length})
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
                          No saved stations yet. Tap the star icon on any station below or on the map to pin your regular stations here.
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

                  {/* Section 3: Nearby Stations */}
                  <div>
                    <div className="section-head">
                      <h2 className="section-label">Nearby Stations</h2>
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
            </div>
          </div>
        </aside>
      )}

      {/* LOCATION DETAILS & STEP-BY-STEP NAVIGATION VIEW */}
      {(activeNavigation || selectedLocation) &&
        !(activeNavigation && navMapPreview && isMobileViewport) && (
          <aside
            className={`stop-drawer-panel ${isDrawerSplit ? 'is-split' : ''} ${
              isDrawerDragging ? 'is-dragging' : ''
            }`}
            style={isMobileViewport ? { top: `${effectiveDrawerTop}px` } : undefined}
            aria-label={activeNavigation ? 'Step-by-Step Directions' : 'Location Details'}
          >
            {isMobileViewport && (
              <div
                id="sheet-drag-handle"
                className="sheet-drag-handle"
                role="slider"
                aria-label="Drag to resize map split view"
                aria-orientation="vertical"
                aria-valuemin={expandedDrawerTop}
                aria-valuemax={peekDrawerTop}
                aria-valuenow={effectiveDrawerTop}
                tabIndex={0}
                onPointerDown={handleDrawerPointerDown}
                onPointerMove={handleDrawerPointerMove}
                onPointerUp={handleDrawerPointerUp}
                onPointerCancel={handleDrawerPointerUp}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const next =
                      effectiveDrawerTop < halfDrawerTop - 20 ? halfDrawerTop : peekDrawerTop;
                    setDrawerTopPx(next);
                    frameMapForSplit(next);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    const next = effectiveDrawerTop > halfDrawerTop + 20 ? halfDrawerTop : null;
                    setDrawerTopPx(next);
                  }
                }}
              >
                <span className="sheet-drag-pill" aria-hidden="true" />
              </div>
            )}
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
                  selectedLocation
                    ? selectedLocation.kind === 'station'
                      ? selectedLocation.station.name
                      : selectedLocation.pin.label
                    : activeNavigation.destStation.name
                }
                showViewOnMap={isMobileViewport}
                onBack={handleBackFromNavigation}
                onViewOnMap={handleViewNavigationOnMap}
                onClose={handleCloseNavigation}
                onSelectStation={handleSelectStation}
                onTrackTrain={handleSelectTrainFromStop}
                onHighlightExit={setHighlightedExit}
              />
            ) : selectedLocation ? (
              <LocationDetailsView
                location={selectedLocation}
                allStations={staticData?.stations ?? []}
                allStationsById={stationById}
                transferWalkSec={staticData?.transferWalkSec}
                liveData={liveData}
                isRefreshing={isRefreshing}
                isFavorite={
                  selectedLocation.kind === 'station'
                    ? favoriteIds.has(selectedLocation.station.id)
                    : false
                }
                savedDestinations={
                  selectedLocation.kind === 'station'
                    ? destinationsByStation.get(selectedLocation.station.id) ?? []
                    : savedDestinationsForPin
                }
                routeToLocation={
                  selectedLocation.kind === 'station' ? selectedStationRoute : droppedPinRoute
                }
                walkEstimate={
                  selectedLocation.kind === 'station'
                    ? walkByStation.get(selectedLocation.station.id) ?? null
                    : null
                }
                hasNycLocation={hasNycLocation}
                userLocation={userLocation}
                nowMs={nowMs}
                backLabel="Map"
                showViewOnMap={false}
                onBack={
                  selectedLocation.kind === 'station' ? handleBackFromStop : handleBackFromPin
                }
                onViewOnMap={
                  selectedLocation.kind === 'station'
                    ? handleViewSelectedOnMap
                    : handleViewPinOnMap
                }
                onRefresh={() => void fetchLive(true)}
                onToggleFavorite={handleToggleFavorite}
                onAddStationDestination={handleOpenAddDestination}
                onSavePinDestination={handleOpenSavePinDestination}
                onEditDestination={handleOpenEditDestination}
                onSelectStation={handleSelectStation}
                onSelectTrain={handleSelectTrainFromStop}
                onSelectRouteOption={handleSelectRouteOption}
                onRequestLocation={() => requestUserLocation(true)}
                onUseMidtownDemo={handleUseMidtownDemo}
              />
            ) : null}
          </aside>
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
    </main>
  );
}

export default App;
