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
  Bookmark,
  Compass,
  LocateFixed,
  MapPin,
  Navigation,
  Pencil,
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
  TripProgressState,
  WalkEstimate,
} from './types';
import {
  checkAndRefreshStaticData,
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
import { FavoriteModal, type FavoriteModalTarget } from './components/FavoriteModal';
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

interface NavigationPayload {
  option: DestinationOption;
  destStation: Station;
  destinationLabel?: string;
}

const EMPTY_TRIP_PROGRESS: TripProgressState = {
  boardedLegIndex: null,
  boardedSource: null,
  completedLegIndex: null,
  activeLegTrainCoords: null,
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

  // Floating pop-up windows (Favorites, Location, Route Preview, Train) never cancel an active trip
  const [savedWindowOpen, setSavedWindowOpen] = useState(false);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(() =>
    restoreSpaRedirectAndReadStation()
  );
  const [selectedTrainId, setSelectedTrainId] = useState<string | null>(null);
  const [droppedPin, setDroppedPin] = useState<PinnedLocation | null>(null);
  const [previewNavigation, setPreviewNavigation] = useState<NavigationPayload | null>(null);

  // Persistent Active Trip (lives in the draggable/collapsible slider window until explicitly ended)
  const [activeTrip, setActiveTrip] = useState<NavigationPayload | null>(null);
  const [activeTripProgress, setActiveTripProgress] =
    useState<TripProgressState>(EMPTY_TRIP_PROGRESS);
  const [isDesktopTripCollapsed, setIsDesktopTripCollapsed] = useState(false);
  const [navWalkPaths, setNavWalkPaths] = useState<ActiveNavWalkPaths | null>(null);
  const [highlightedExit, setHighlightedExit] = useState<{
    lat: number;
    lon: number;
    label: string;
  } | null>(null);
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
  const [favoriteModalState, setFavoriteModalState] = useState<{
    target: FavoriteModalTarget;
    editingDestination: SavedDestination | null;
  } | null>(null);
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'locating' | 'granted' | 'denied' | 'outside'>('idle');
  const [flyRequest, setFlyRequest] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    bearing?: number;
    pitch?: number;
    noSidebarPadding?: boolean;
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

  // Load static GTFS network (instant from Cache API when cached, with tiny
  // /data-version.json check on startup, tab resume, and every 6 hours)
  useEffect(() => {
    let cancelled = false;
    let lastVersionCheckMs = Date.now();
    const PERIODIC_CHECK_MS = 6 * 60 * 60 * 1000;
    const VISIBILITY_COOLDOWN_MS = 30 * 60 * 1000;

    const onUpdate = (fresh: StaticSubwayData) => {
      if (!cancelled) setStaticData(fresh);
    };

    loadStaticSubwayData({ onUpdate })
      .then((data) => {
        if (!cancelled) setStaticData(data);
      })
      .catch((err) => console.error('Failed to load static GTFS data:', err));

    const runCheck = () => {
      lastVersionCheckMs = Date.now();
      void checkAndRefreshStaticData(onUpdate);
    };

    const timer = window.setInterval(runCheck, PERIODIC_CHECK_MS);
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastVersionCheckMs >= VISIBILITY_COOLDOWN_MS
      ) {
        runCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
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
        const accuracy = pos.coords.accuracy;
        const inNyc = isWithinNycMetro(lat, lon);
        setUserLocation((prev) => {
          if (
            prev &&
            !prev.simulated &&
            haversineMiles(prev.lat, prev.lon, lat, lon) < 0.0075 && // ~12m jitter threshold
            Math.abs((prev.accuracy ?? accuracy) - accuracy) < 15
          ) {
            return prev;
          }
          return { lat, lon, accuracy, simulated: false };
        });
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

  const closeAllBrowsingPopups = useCallback(() => {
    setSavedWindowOpen(false);
    setPreviewNavigation(null);
    setSelectedStationId(null);
    setDroppedPin(null);
    setSelectedTrainId(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleSelectStation = useCallback(
    (rawId: string) => {
      // If user clicked the virtual destination link for a pinned location inside Navigation, open that pin pop-up
      if (isPinStationId(rawId)) {
        const navSrc = previewNavigation ?? activeTrip;
        if (navSrc?.destStation && navSrc.destStation.id === rawId) {
          setDroppedPin({
            lat: navSrc.destStation.lat,
            lon: navSrc.destStation.lon,
            label: navSrc.destStation.name,
          });
          setPreviewNavigation(null);
          setSelectedStationId(null);
          setSelectedTrainId(null);
          setSavedWindowOpen(false);
        }
        return;
      }
      const stationId = resolveStationId(rawId);
      const st = stationById.get(stationId);
      setSavedWindowOpen(false);
      setPreviewNavigation(null);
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
    [resolveStationId, stationById, previewNavigation, activeTrip]
  );

  const handleDropPin = useCallback((coords: { lat: number; lon: number }) => {
    const lat = Number(coords.lat.toFixed(6));
    const lon = Number(coords.lon.toFixed(6));
    const fallbackLabel = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const initialPin: PinnedLocation = { lat, lon, label: fallbackLabel };

    setSavedWindowOpen(false);
    setPreviewNavigation(null);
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
    setPreviewNavigation(null);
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

  const handleCloseLocationPopup = useCallback(() => {
    setSavedWindowOpen(false);
    setPreviewNavigation(null);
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
      // Keep the destination location associated so Back returns from Route Preview to Location Pop-Up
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
      setPreviewNavigation({ option, destStation, destinationLabel });
    },
    [resolveStationId]
  );

  const handleBackFromPreview = useCallback(() => {
    setPreviewNavigation(null);
  }, []);

  const handleClosePreview = useCallback(() => {
    setPreviewNavigation(null);
    setSelectedStationId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleStartTrip = useCallback(() => {
    if (!previewNavigation) return;
    setActiveTrip(previewNavigation);
    setActiveTripProgress(EMPTY_TRIP_PROGRESS);
    setIsDesktopTripCollapsed(false);
    setDrawerTopPx(null);
    setPreviewNavigation(null);
    setSelectedStationId(null);
    setDroppedPin(null);
    setSavedWindowOpen(false);
    setSelectedTrainId(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setFitRouteNonce((n) => n + 1);
  }, [previewNavigation]);

  const handleEndTrip = useCallback(() => {
    setActiveTrip(null);
    setActiveTripProgress(EMPTY_TRIP_PROGRESS);
    setIsDesktopTripCollapsed(false);
    setDrawerTopPx(null);
    setHighlightedExit(null);
  }, []);

  const handleToggleSavedWindow = useCallback(() => {
    if (savedWindowOpen) {
      setSavedWindowOpen(false);
      return;
    }
    setPreviewNavigation(null);
    setSelectedStationId(null);
    setSelectedTrainId(null);
    setDroppedPin(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setSavedWindowOpen(true);
  }, [savedWindowOpen]);

  const handleToggleFavorite = useCallback(
    (rawId: string) => {
      const stationId = resolveStationId(rawId);
      setFavoriteIdsList((prev) =>
        prev.includes(stationId) ? prev.filter((id) => id !== stationId) : [stationId, ...prev]
      );
    },
    [resolveStationId]
  );

  const handleSetStationSaved = useCallback(
    (rawId: string, saved: boolean) => {
      const stationId = resolveStationId(rawId);
      setFavoriteIdsList((prev) => {
        const exists = prev.includes(stationId);
        if (saved && !exists) return [stationId, ...prev];
        if (!saved && exists) return prev.filter((id) => id !== stationId);
        return prev;
      });
    },
    [resolveStationId]
  );

  const handleOpenFavoriteForLocation = useCallback(
    (editingDestination?: SavedDestination | null) => {
      if (selectedStation) {
        setFavoriteModalState({
          target: { kind: 'station', station: selectedStation },
          editingDestination: editingDestination ?? null,
        });
      } else if (droppedPin) {
        setFavoriteModalState({
          target: { kind: 'pin', pin: droppedPin },
          editingDestination: editingDestination ?? null,
        });
      }
    },
    [selectedStation, droppedPin]
  );

  const handleOpenEditDestination = useCallback(
    (destination: SavedDestination) => {
      if (destination.pin) {
        setFavoriteModalState({
          target: { kind: 'pin', pin: destination.pin },
          editingDestination: destination,
        });
        return;
      }
      const station = stationById.get(resolveStationId(destination.stationId));
      if (!station) return;
      setFavoriteModalState({
        target: { kind: 'station', station },
        editingDestination: destination,
      });
    },
    [stationById, resolveStationId]
  );

  const handleSaveDestination = useCallback((saved: SavedDestination) => {
    setDestinations((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      return exists ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev];
    });
  }, []);

  const handleDeleteDestination = useCallback((id: string) => {
    setDestinations((prev) => {
      const next = prev.filter((d) => d.id !== id);
      if (next.length === 0) setManageDestinationsOpen(false);
      return next;
    });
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

  const handleTrackTrainInActiveTrip = useCallback(
    (train: LiveTrain) => {
      setSavedWindowOpen(false);
      setPreviewNavigation(null);
      setSelectedStationId(null);
      setDroppedPin(null);
      setSelectedTrainId(train.tripId);
      if (window.innerWidth <= 780) {
        setDrawerTopPx(window.innerHeight);
      } else {
        setIsDesktopTripCollapsed(true);
      }
      const { coords } = interpolateTrainPose(train, Date.now() / 1000, staticData);
      setFlyRequest({
        lat: coords[1],
        lon: coords[0],
        zoom: 14.8,
        noSidebarPadding: true,
        nonce: Date.now(),
      });
    },
    [staticData]
  );

  const handleSelectTrain = useCallback(
    (train: LiveTrain | null) => {
      if (train) {
        setSavedWindowOpen(false);
        setPreviewNavigation(null);
        setSelectedStationId(null);
        setDroppedPin(null);
        if (window.location.pathname !== '/') {
          window.history.pushState({}, '', '/');
        }
        setSelectedTrainId(train.tripId);
        if (activeTrip) {
          if (window.innerWidth <= 780) {
            setDrawerTopPx(window.innerHeight);
          } else {
            setIsDesktopTripCollapsed(true);
          }
        }
      } else {
        setSelectedTrainId(null);
      }
    },
    [activeTrip]
  );

  const handleSelectTrainFromStop = useCallback(
    (train: LiveTrain) => {
      setSavedWindowOpen(false);
      setPreviewNavigation(null);
      setSelectedStationId(null);
      setDroppedPin(null);
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
      setSelectedTrainId(train.tripId);
      if (activeTrip) {
        if (window.innerWidth <= 780) {
          setDrawerTopPx(window.innerHeight);
        } else {
          setIsDesktopTripCollapsed(true);
        }
      }
      const { coords } = interpolateTrainPose(train, Date.now() / 1000, staticData);
      setFlyRequest({
        lat: coords[1],
        lon: coords[0],
        zoom: 14.8,
        noSidebarPadding: true,
        nonce: Date.now(),
      });
    },
    [staticData, activeTrip]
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

  // Map displays Route Preview while previewing, otherwise the running Active Trip
  const displayedNavigation = previewNavigation ?? activeTrip;
  const displayedTripProgress = previewNavigation
    ? null
    : activeTrip
      ? activeTripProgress
      : null;

  const navUserLocationRef = useRef<UserLocation | null>(null);
  navUserLocationRef.current = userLocation;
  const navOriginKey = userLocation
    ? `${userLocation.lat.toFixed(4)},${userLocation.lon.toFixed(4)}`
    : '';
  const lastNavTargetRef = useRef<NavigationPayload | null>(null);

  const progressBoardedIdx = displayedTripProgress?.boardedLegIndex ?? null;
  const progressCompletedIdx = displayedTripProgress?.completedLegIndex ?? null;

  // Fetch real OSM street-grid walking polylines dynamically as the trip progresses
  useEffect(() => {
    if (!displayedNavigation) {
      lastNavTargetRef.current = null;
      setNavWalkPaths(null);
      return;
    }
    const routeChanged = lastNavTargetRef.current !== displayedNavigation;
    lastNavTargetRef.current = displayedNavigation;
    const { option, destStation } = displayedNavigation;
    const curUserLoc = navUserLocationRef.current;
    const stopsMap = staticData?.stops;
    const controller = new AbortController();
    let cancelled = false;
    if (routeChanged) {
      setNavWalkPaths(null);
    }

    const resolveStopCoord = (parentId: string | undefined, st: Station | undefined) => {
      if (parentId && stopsMap?.[parentId]) {
        return { lat: stopsMap[parentId].lat, lon: stopsMap[parentId].lon };
      }
      return st ? { lat: st.lat, lon: st.lon } : null;
    };

    const hasStartedTransit = progressBoardedIdx !== null || progressCompletedIdx !== null;
    const lastLegIdx = option.legs.length - 1;

    const run = async () => {
      const tasks: Promise<void>[] = [];

      // 1. Initial walk: only needed before boarding leg 0 (once on the train, never route back to the origin stop!)
      if (curUserLoc && !hasStartedTransit) {
        const firstLeg = option.legs[0];
        const boardPlat =
          (firstLeg?.fromParentStopId && stopsMap?.[firstLeg.fromParentStopId]
            ? {
                lat: stopsMap[firstLeg.fromParentStopId].lat,
                lon: stopsMap[firstLeg.fromParentStopId].lon,
              }
            : null) ??
          closestPlatformToPoint(option.originStation, curUserLoc.lat, curUserLoc.lon);
        const originEntClusters = firstLeg
          ? clusterStationExits(firstLeg.fromStationId, staticData?.entrances, {
              entryOnly: true,
              nearPlatform: boardPlat,
              maxDistFromPlatformM: 240,
            })
          : [];
        const bestOriginEnt = pickClosestCluster(
          originEntClusters,
          curUserLoc.lat,
          curUserLoc.lon
        );
        const walkTarget = bestOriginEnt ?? boardPlat;
        tasks.push(
          fetchPedestrianWalkPath(
            curUserLoc.lat,
            curUserLoc.lon,
            walkTarget.lat,
            walkTarget.lon,
            controller.signal
          ).then((p) => {
            if (!cancelled && p) {
              setNavWalkPaths((prev) => ({
                transfers: prev?.transfers ?? {},
                final: prev?.final,
                initial: p,
              }));
            }
          })
        );
      } else if (hasStartedTransit) {
        setNavWalkPaths((prev) =>
          prev?.initial ? { transfers: prev.transfers, final: prev.final } : prev
        );
      }

      // 2. Transfer walks: skip completed transfers; when actively transferring, route live from userLocation!
      for (let i = 0; i < option.legs.length - 1; i++) {
        const isTransferCompleted =
          (progressBoardedIdx !== null && progressBoardedIdx > i) ||
          (progressCompletedIdx !== null && progressCompletedIdx > i);
        if (isTransferCompleted) continue;

        const leg = option.legs[i];
        const nextLeg = option.legs[i + 1];
        const fromSt = stationById.get(leg.toStationId);
        const toSt = stationById.get(nextLeg.fromStationId);
        const fromCoord = resolveStopCoord(leg.toParentStopId, fromSt);
        const toCoord = resolveStopCoord(nextLeg.fromParentStopId, toSt);
        if (!fromCoord || !toCoord) continue;

        const isActiveTransferWalk = progressCompletedIdx === i;
        if (
          !isActiveTransferWalk &&
          leg.toParentStopId &&
          nextLeg.fromParentStopId &&
          leg.toParentStopId === nextLeg.fromParentStopId
        ) {
          continue;
        }
        if (
          !isActiveTransferWalk &&
          leg.toStationId === nextLeg.fromStationId &&
          !leg.toParentStopId &&
          !nextLeg.fromParentStopId
        ) {
          continue;
        }

        // If rider is actively walking this transfer with real nearby GPS, start from live userLocation!
        let startCoord = fromCoord;
        let targetCoord = toCoord;
        if (
          isActiveTransferWalk &&
          curUserLoc &&
          !curUserLoc.simulated &&
          haversineMiles(curUserLoc.lat, curUserLoc.lon, toCoord.lat, toCoord.lon) <= 1.2
        ) {
          startCoord = { lat: curUserLoc.lat, lon: curUserLoc.lon };
          const nextEntClusters = clusterStationExits(
            nextLeg.fromStationId,
            staticData?.entrances,
            { entryOnly: true, nearPlatform: toCoord, maxDistFromPlatformM: 240 }
          );
          const bestNextEnt = pickClosestCluster(nextEntClusters, curUserLoc.lat, curUserLoc.lon);
          if (bestNextEnt) targetCoord = bestNextEnt;
        }

        const legIdx = i;
        tasks.push(
          fetchPedestrianWalkPath(
            startCoord.lat,
            startCoord.lon,
            targetCoord.lat,
            targetCoord.lon,
            controller.signal
          ).then((p) => {
            if (!cancelled && p) {
              setNavWalkPaths((prev) => ({
                initial: prev?.initial,
                final: prev?.final,
                transfers: { ...(prev?.transfers ?? {}), [legIdx]: p },
              }));
            }
          })
        );
      }

      // 3. Final walk: once last leg is exited, route live from userLocation -> destStation!
      if (option.alightStation && option.alightStation.id !== destStation.id) {
        const lastLeg = option.legs[lastLegIdx];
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
        const isFinalWalkActive =
          progressCompletedIdx !== null && progressCompletedIdx >= lastLegIdx;
        const useLiveFinalOrigin =
          isFinalWalkActive &&
          curUserLoc &&
          !curUserLoc.simulated &&
          haversineMiles(curUserLoc.lat, curUserLoc.lon, destStation.lat, destStation.lon) <= 1.5;

        const walkStart = useLiveFinalOrigin
          ? { lat: curUserLoc.lat, lon: curUserLoc.lon }
          : (bestAlightExit ?? alightPlat);
        const destPlat = closestPlatformToPoint(destStation, walkStart.lat, walkStart.lon);
        tasks.push(
          fetchPedestrianWalkPath(
            walkStart.lat,
            walkStart.lon,
            destPlat.lat,
            destPlat.lon,
            controller.signal
          ).then((p) => {
            if (!cancelled && p) {
              setNavWalkPaths((prev) => ({
                initial: prev?.initial,
                transfers: prev?.transfers ?? {},
                final: p,
              }));
            }
          })
        );
      }

      await Promise.all(tasks);
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    displayedNavigation,
    navOriginKey,
    progressBoardedIdx,
    progressCompletedIdx,
    stationById,
    staticData?.stops,
    staticData?.entrances,
  ]);

  const updatedAgoSec = liveData ? Math.max(0, Math.floor((nowMs - liveData.updatedAt) / 1000)) : null;
  const isFeedStale = Boolean(updatedAgoSec !== null && updatedAgoSec > 45);
  const refreshAgeLabel = !liveData
    ? '…'
    : updatedAgoSec === null || updatedAgoSec < 5
      ? 'now'
      : updatedAgoSec < 60
        ? `${updatedAgoSec}s`
        : `${Math.floor(updatedAgoSec / 60)}m`;

  const hasBrowsingPopup = Boolean(
    savedWindowOpen || previewNavigation || selectedLocation || selectedTrain
  );
  const isActiveTripOpen = Boolean(activeTrip);

  // Reset mobile split slider back to expanded whenever the active trip ends
  useEffect(() => {
    if (!isActiveTripOpen) {
      setDrawerTopPx(null);
      setIsDrawerDragging(false);
      setIsDesktopTripCollapsed(false);
    }
  }, [isActiveTripOpen]);

  const topNavBottom = topNavRef.current?.getBoundingClientRect().bottom;
  const expandedDrawerTop =
    topNavBottom && topNavBottom > 30 ? Math.round(topNavBottom + 8) : 60;
  const halfDrawerTop = Math.round(viewportHeight * 0.48);
  const peekDrawerTop = Math.max(expandedDrawerTop + 140, viewportHeight - 104);
  const rawDrawerTop =
    drawerTopPx === null
      ? expandedDrawerTop
      : Math.max(expandedDrawerTop, Math.min(peekDrawerTop, drawerTopPx));
  // Whenever a browsing pop-up opens on top of an active trip, cleanly tuck the active trip slider to the bottom bar
  const effectiveDrawerTop = hasBrowsingPopup ? peekDrawerTop : rawDrawerTop;
  const isDrawerSplit =
    isMobileViewport && isActiveTripOpen && effectiveDrawerTop > expandedDrawerTop + 6;
  const isMobileTripPeeked =
    isMobileViewport && isActiveTripOpen && effectiveDrawerTop >= peekDrawerTop - 24;
  const isTripSliderCollapsed =
    isActiveTripOpen &&
    (isMobileViewport ? isMobileTripPeeked : isDesktopTripCollapsed || hasBrowsingPopup);
  const mobileSheetHeight =
    isMobileViewport && isActiveTripOpen
      ? Math.max(0, viewportHeight - effectiveDrawerTop)
      : 0;

  const frameMapForSplit = (nextTop: number | null) => {
    if (nextTop === null || nextTop <= expandedDrawerTop + 10) return;
    if (activeTrip) {
      setFitRouteNonce((n) => n + 1);
    }
  };

  const handleDrawerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobileViewport) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (hasBrowsingPopup) {
      closeAllBrowsingPopups();
    }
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

  return (
    <main className="app-shell">
      {/* Full-Viewport Interactive Map (stays mounted for instant switching) */}
      <SubwayMap
        staticData={staticData}
        trains={liveData?.trains ?? []}
        selectedStationId={selectedStation?.id ?? null}
        selectedTrainId={selectedTrainId}
        droppedPin={droppedPin}
        savedPinDestinations={savedPinDestinations}
        activeRoute={displayedNavigation?.option ?? null}
        activeRouteDest={displayedNavigation?.destStation ?? null}
        activeRouteWalkPaths={navWalkPaths}
        activeRouteProgress={displayedTripProgress}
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

      {/* Unified Top Bar: Favorites Pop-Up Toggle + Always-Available Search Bar + Refresh */}
      <header className="top-nav" ref={topNavRef}>
        <div className="top-nav-left">
          <button
            id="btn-nav-primary"
            type="button"
            className={`map-fab saved-fab ${savedWindowOpen ? 'active' : ''}`}
            onClick={handleToggleSavedWindow}
            aria-label={savedWindowOpen ? 'Close Favorites' : 'Open Favorites'}
            title={savedWindowOpen ? 'Close Favorites' : 'Open Favorites'}
            aria-pressed={savedWindowOpen}
          >
            <Star size={18} fill={savedWindowOpen ? 'currentColor' : 'none'} />
            {!savedWindowOpen && activeVisibleDestinations.length > 0 && (
              <span className="map-fab-badge">{activeVisibleDestinations.length}</span>
            )}
          </button>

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

      {/* 1. LIVE TRAIN POP-UP WINDOW */}
      {selectedTrain && !savedWindowOpen && !previewNavigation && !selectedLocation && (
        <TrainInspector
          train={selectedTrain}
          nowMs={nowMs}
          raisedForNavBar={isActiveTripOpen}
          onClose={() => setSelectedTrainId(null)}
          onSelectStation={handleSelectStation}
        />
      )}

      {/* 2. FAVORITES POP-UP WINDOW */}
      {savedWindowOpen && (
        <aside
          className={`popup-window-panel ${isActiveTripOpen ? 'with-active-trip-bar' : ''}`}
          id="favorites-nearby-view"
          aria-label="Favorites"
        >
          <div className="popup-window-header">
            <div className="popup-window-title-group">
              <Star size={16} fill="currentColor" className="popup-window-icon fav" aria-hidden="true" />
              <span className="popup-window-title">Favorites</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSavedWindowOpen(false)}
              aria-label="Close Favorites"
            >
              <X size={15} />
            </button>
          </div>
          <div className="popup-window-scroll">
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
                                title="Edit favorite"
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
                          <Navigation size={17} />
                        </div>
                        <div className="empty-card-body">
                          <span>
                            No saved destinations yet. Tap the star on any station or pinned location to save it as a destination with a schedule.
                          </span>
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
                          <Navigation size={17} />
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
                          <Bookmark size={18} />
                        </div>
                        <div>
                          No saved stations yet. Tap the bookmark icon on any station below or tap the star on a station page to save it here.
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

      {/* 3. ROUTE PREVIEW OR LOCATION DETAILS POP-UP WINDOW */}
      {(previewNavigation || selectedLocation) && !savedWindowOpen && (
        <aside
          className={`popup-window-panel ${isActiveTripOpen ? 'with-active-trip-bar' : ''}`}
          id={previewNavigation ? 'route-preview-popup' : 'location-details-popup'}
          aria-label={previewNavigation ? 'Route Preview' : 'Location Details'}
        >
          <div className="popup-window-header">
            <div className="popup-window-title-group">
              {previewNavigation && (
                <button
                  type="button"
                  id="btn-preview-back"
                  className="icon-btn"
                  onClick={handleBackFromPreview}
                  aria-label="Back to location"
                  title="Back to location"
                >
                  <ArrowLeft size={15} />
                </button>
              )}
              {previewNavigation ? (
                <Navigation size={15} className="popup-window-icon" aria-hidden="true" />
              ) : (
                <MapPin size={16} className="popup-window-icon" aria-hidden="true" />
              )}
              <span className="popup-window-title">
                {previewNavigation
                  ? previewNavigation.destinationLabel ?? previewNavigation.destStation.name
                  : selectedLocation?.kind === 'station'
                    ? selectedLocation.station.name
                    : selectedLocation?.pin.label}
              </span>
            </div>
            <button
              type="button"
              id="btn-popup-close"
              className="icon-btn"
              onClick={previewNavigation ? handleClosePreview : handleCloseLocationPopup}
              aria-label={previewNavigation ? 'Close route preview' : 'Close location details'}
            >
              <X size={15} />
            </button>
          </div>
          <div className="popup-window-body">
            {previewNavigation ? (
              <RouteNavigationView
                mode="preview"
                option={previewNavigation.option}
                destStation={previewNavigation.destStation}
                destinationLabel={previewNavigation.destinationLabel}
                allStationsById={stationById}
                staticData={staticData}
                stopsById={staticData?.stops}
                entrances={staticData?.entrances}
                transferWalkSec={staticData?.transferWalkSec}
                walkPaths={navWalkPaths}
                liveData={liveData}
                userLocation={userLocation}
                nowMs={nowMs}
                hasActiveTripElsewhere={isActiveTripOpen}
                onStartTrip={handleStartTrip}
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
                onOpenFavoriteModal={handleOpenFavoriteForLocation}
                onSelectStation={handleSelectStation}
                onSelectTrain={handleSelectTrainFromStop}
                onSelectRouteOption={handleSelectRouteOption}
                onRequestLocation={() => requestUserLocation(true)}
                onUseMidtownDemo={handleUseMidtownDemo}
              />
            ) : null}
          </div>
        </aside>
      )}

      {/* 4. PERSISTENT ACTIVE TRIP SLIDER WINDOW (Only closes on explicit End Trip) */}
      {activeTrip && (
        <aside
          className={`stop-drawer-panel trip-slider-panel ${isDrawerSplit ? 'is-split' : ''} ${
            isDrawerDragging ? 'is-dragging' : ''
          } ${!isMobileViewport && isTripSliderCollapsed ? 'is-desktop-collapsed' : ''}`}
          style={isMobileViewport ? { top: `${effectiveDrawerTop}px` } : undefined}
          aria-label="Active Trip"
        >
          {isMobileViewport && (
            <div
              id="sheet-drag-handle"
              className="sheet-drag-handle"
              role="slider"
              aria-label="Drag to resize active trip view"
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
                  if (hasBrowsingPopup) closeAllBrowsingPopups();
                  const next = effectiveDrawerTop > halfDrawerTop + 20 ? halfDrawerTop : null;
                  setDrawerTopPx(next);
                }
              }}
            >
              <span className="sheet-drag-pill" aria-hidden="true" />
            </div>
          )}
          <RouteNavigationView
            mode="active"
            option={activeTrip.option}
            destStation={activeTrip.destStation}
            destinationLabel={activeTrip.destinationLabel}
            allStationsById={stationById}
            staticData={staticData}
            stopsById={staticData?.stops}
            entrances={staticData?.entrances}
            transferWalkSec={staticData?.transferWalkSec}
            walkPaths={previewNavigation ? null : navWalkPaths}
            liveData={liveData}
            userLocation={userLocation}
            nowMs={nowMs}
            tripProgress={activeTripProgress}
            onTripProgressChange={setActiveTripProgress}
            isCollapsed={isTripSliderCollapsed}
            canCollapse={!isMobileViewport}
            onToggleCollapse={() => {
              if (hasBrowsingPopup) {
                closeAllBrowsingPopups();
                setIsDesktopTripCollapsed(false);
                setDrawerTopPx(null);
                return;
              }
              if (isMobileViewport) {
                setDrawerTopPx(isMobileTripPeeked ? null : peekDrawerTop);
              } else {
                setIsDesktopTripCollapsed((c) => !c);
              }
            }}
            onEndTrip={handleEndTrip}
            onSelectStation={handleSelectStation}
            onTrackTrain={handleTrackTrainInActiveTrip}
            onHighlightExit={previewNavigation ? undefined : setHighlightedExit}
          />
        </aside>
      )}

      {/* ADD / EDIT FAVORITE MODAL */}
      {favoriteModalState && (
        <FavoriteModal
          target={favoriteModalState.target}
          isStationSaved={
            favoriteModalState.target.kind === 'station'
              ? favoriteIds.has(favoriteModalState.target.station.id)
              : false
          }
          editingDestination={favoriteModalState.editingDestination}
          onSetStationSaved={handleSetStationSaved}
          onSaveDestination={handleSaveDestination}
          onDeleteDestination={handleDeleteDestination}
          onClose={() => setFavoriteModalState(null)}
        />
      )}
    </main>
  );
}

export default App;
