import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  LocateFixed,
  Navigation,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import type { LiveTrain, Station, StaticSubwayData } from './types';
import {
  fetchLiveMtaSnapshot,
  loadStaticSubwayData,
  type LiveClientSnapshot,
} from './services/mtaClient';
import { SubwayMap, type UserLocation } from './components/SubwayMap';
import { StopView } from './components/StopView';
import { StationCard } from './components/StationCard';
import { RouteBullet } from './components/RouteBullet';
import { TrainInspector } from './components/TrainInspector';
import {
  FILTER_ROUTES,
  haversineMiles,
  isWithinNycMetro,
  routeMatchesFilter,
} from './utils/transit';

const FAVORITES_STORAGE_KEY = 'mta_davidrayfu_favorites_v1';
const FEATURED_HUB_IDS = ['127', '635', 'D17', '631', '229', '235', 'L08', '710'];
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

  const [selectedStationId, setSelectedStationId] = useState<string | null>(() =>
    restoreSpaRedirectAndReadStation()
  );
  const [selectedTrainId, setSelectedTrainId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'explore' | 'favorites'>('explore');
  const [activeLineFilter, setActiveLineFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileCollapsed, setMobileCollapsed] = useState(false);

  const [favoriteIdsList, setFavoriteIdsList] = useState<string[]>(() => loadFavorites());
  const favoriteIds = useMemo(() => new Set(favoriteIdsList), [favoriteIdsList]);

  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'locating' | 'granted' | 'denied' | 'outside'>('idle');
  const [flyRequest, setFlyRequest] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);

  const watchIdRef = useRef<number | null>(null);

  // Persist favorites in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favoriteIdsList));
    } catch {
      // Ignore storage quota errors
    }
  }, [favoriteIdsList]);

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

  // Fetch live MTA GTFS-RT v2 feeds directly in the browser and poll every 15s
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

  // Lookup maps
  const stationById = useMemo(() => {
    const map = new Map<string, Station>();
    for (const st of staticData?.stations ?? []) {
      map.set(st.id, st);
    }
    return map;
  }, [staticData]);

  // Update page title dynamically when viewing a stop
  const selectedStation = selectedStationId ? stationById.get(selectedStationId) ?? null : null;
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

  // Request user location once on startup (silently if not granted)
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
    (stationId: string) => {
      const st = stationById.get(stationId);
      setSelectedStationId(stationId);
      setSelectedTrainId(null);
      setMobileCollapsed(false);
      setSearchQuery('');
      const nextUrl = `/stop/${encodeURIComponent(stationId)}`;
      if (window.location.pathname !== nextUrl) {
        window.history.pushState({ stationId }, '', nextUrl);
      }
      if (st) {
        setFlyRequest({ lat: st.lat, lon: st.lon, zoom: 14.8, nonce: Date.now() });
      }
    },
    [stationById]
  );

  const handleBackToMap = useCallback(() => {
    setSelectedStationId(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const handleToggleFavorite = useCallback((stationId: string) => {
    setFavoriteIdsList((prev) =>
      prev.includes(stationId) ? prev.filter((id) => id !== stationId) : [stationId, ...prev]
    );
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
    setSelectedTrainId(train ? train.tripId : null);
  }, []);

  const selectedTrain = useMemo(() => {
    if (!selectedTrainId || !liveData) return null;
    return liveData.trains.find((t) => t.tripId === selectedTrainId) ?? null;
  }, [selectedTrainId, liveData]);

  // Compute distance from user location for every station
  const distanceByStation = useMemo(() => {
    const map = new Map<string, number>();
    if (!userLocation || !staticData) return map;
    for (const st of staticData.stations) {
      map.set(st.id, haversineMiles(userLocation.lat, userLocation.lon, st.lat, st.lon));
    }
    return map;
  }, [userLocation, staticData]);

  // Search results
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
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
        const da = distanceByStation.get(a.id) ?? 999;
        const db = distanceByStation.get(b.id) ?? 999;
        return da - db;
      })
      .slice(0, 24);
  }, [searchQuery, staticData, distanceByStation]);

  // Nearby or Featured stations for Explore tab
  const exploreStations = useMemo(() => {
    if (!staticData) return [];
    let pool = staticData.stations;
    if (activeLineFilter) {
      pool = pool.filter((st) => st.routes.some((r) => routeMatchesFilter(r, activeLineFilter)));
    }

    if (userLocation && isWithinNycMetro(userLocation.lat, userLocation.lon)) {
      return [...pool]
        .sort((a, b) => (distanceByStation.get(a.id) ?? 999) - (distanceByStation.get(b.id) ?? 999))
        .slice(0, 14);
    }

    if (activeLineFilter) {
      return pool.slice(0, 18);
    }

    const featured = FEATURED_HUB_IDS.map((id) => stationById.get(id)).filter(
      (s): s is Station => Boolean(s)
    );
    return featured;
  }, [staticData, activeLineFilter, userLocation, distanceByStation, stationById]);

  // Favorited stations list
  const favoriteStations = useMemo(
    () =>
      favoriteIdsList
        .map((id) => stationById.get(id))
        .filter((s): s is Station => Boolean(s)),
    [favoriteIdsList, stationById]
  );

  const visibleTrainCount = useMemo(() => {
    if (!liveData) return 0;
    if (!activeLineFilter) return liveData.trainCount;
    return liveData.trains.filter((t) => routeMatchesFilter(t.routeId, activeLineFilter)).length;
  }, [liveData, activeLineFilter]);

  const updatedAgoSec = liveData ? Math.max(0, Math.floor((nowMs - liveData.updatedAt) / 1000)) : null;

  return (
    <main className="app-shell">
      {/* Full-Viewport Interactive Subway Map */}
      <SubwayMap
        staticData={staticData}
        trains={liveData?.trains ?? []}
        selectedStationId={selectedStationId}
        selectedTrainId={selectedTrainId}
        favoriteIds={favoriteIds}
        activeLineFilter={activeLineFilter}
        userLocation={userLocation}
        flyRequest={flyRequest}
        onSelectStation={handleSelectStation}
        onSelectTrain={handleSelectTrain}
      />

      {/* Map Floating Action Controls (Top-Right) */}
      <div className="map-fab-stack">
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

      {/* Selected Live Train Floating Inspector */}
      {selectedTrain && (
        <TrainInspector
          train={selectedTrain}
          nowMs={nowMs}
          onClose={() => setSelectedTrainId(null)}
          onSelectStation={handleSelectStation}
        />
      )}

      {/* Floating Left Transit Rail / Bottom Sheet on Mobile */}
      <aside
        className={`side-panel ${selectedStation ? 'stop-open' : ''} ${
          mobileCollapsed && !selectedStation ? 'collapsed' : ''
        }`}
        aria-label="MTA Subway Navigator"
      >
        <div
          className="mobile-sheet-handle"
          onClick={() => setMobileCollapsed((c) => !c)}
          role="button"
          tabIndex={0}
          aria-label="Toggle station drawer height"
        >
          <div className="mobile-sheet-bar" />
        </div>

        {selectedStation ? (
          <StopView
            station={selectedStation}
            allStationsById={stationById}
            liveData={liveData}
            isRefreshing={isRefreshing}
            isFavorite={favoriteIds.has(selectedStation.id)}
            userLocation={userLocation}
            nowMs={nowMs}
            onBack={handleBackToMap}
            onRefresh={() => void fetchLive(true)}
            onToggleFavorite={handleToggleFavorite}
            onSelectStation={handleSelectStation}
          />
        ) : (
          <>
            {/* Brand Header */}
            <header className="panel-header">
              <div className="brand-group">
                <div className="brand-mark" aria-hidden="true">
                  M
                </div>
                <div className="brand-text">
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
                      <span>Connecting to MTA feeds&hellip;</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="header-actions">
                <button
                  id="btn-refresh-live"
                  type="button"
                  className={`icon-btn ${isRefreshing ? 'spinning' : ''}`}
                  onClick={() => void fetchLive(true)}
                  title="Refresh live train locations"
                  aria-label="Refresh live train locations"
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </header>

            {/* Instant Search */}
            <div className="search-section">
              <div className="search-input-wrap">
                <Search size={16} className="search-icon" />
                <input
                  id="station-search-input"
                  type="text"
                  className="search-input"
                  placeholder="Search stations, boroughs, or lines..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  autoComplete="off"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>

            {/* Explore / Favorites Switcher */}
            {!searchQuery.trim() && (
              <nav className="panel-tabs" aria-label="Panel sections">
                <button
                  id="tab-explore"
                  type="button"
                  className={`panel-tab ${activeTab === 'explore' ? 'active' : ''}`}
                  onClick={() => setActiveTab('explore')}
                >
                  <Navigation size={14} />
                  <span>Explore</span>
                </button>
                <button
                  id="tab-favorites"
                  type="button"
                  className={`panel-tab ${activeTab === 'favorites' ? 'active' : ''}`}
                  onClick={() => setActiveTab('favorites')}
                >
                  <Star size={14} fill={favoriteStations.length > 0 ? 'currentColor' : 'none'} />
                  <span>Favorites</span>
                  {favoriteStations.length > 0 && (
                    <span className="tab-badge">{favoriteStations.length}</span>
                  )}
                </button>
              </nav>
            )}

            {/* Main Scrollable Area */}
            <div className="panel-scroll">
              {searchQuery.trim() ? (
                <>
                  <div className="section-head">
                    <h2 className="section-label">
                      Matching Stations ({searchResults.length})
                    </h2>
                  </div>
                  {searchResults.length === 0 ? (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <Search size={20} />
                      </div>
                      <h3 className="empty-title">No stations found</h3>
                      <p className="empty-copy">
                        Try searching by station name like &ldquo;Times Sq&rdquo;, &ldquo;Bedford&rdquo;, or a route like &ldquo;Q&rdquo;.
                      </p>
                    </div>
                  ) : (
                    <div className="station-list">
                      {searchResults.map((st) => (
                        <StationCard
                          key={st.id}
                          station={st}
                          nextArrivals={liveData?.nextByStation[st.id] ?? []}
                          distanceMiles={distanceByStation.get(st.id) ?? null}
                          isFavorite={favoriteIds.has(st.id)}
                          nowMs={nowMs}
                          onSelect={handleSelectStation}
                          onToggleFavorite={handleToggleFavorite}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : activeTab === 'favorites' ? (
                <>
                  <div className="section-head">
                    <h2 className="section-label">Saved Favorite Stops</h2>
                    {favoriteStations.length > 0 && (
                      <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        Live countdowns
                      </span>
                    )}
                  </div>

                  {favoriteStations.length === 0 ? (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <Star size={20} />
                      </div>
                      <h3 className="empty-title">No favorite stops yet</h3>
                      <p className="empty-copy">
                        Click any station on the map or tap the star icon on a stop to pin it here for instant train times.
                      </p>
                    </div>
                  ) : (
                    <div className="station-list">
                      {favoriteStations.map((st) => (
                        <StationCard
                          key={st.id}
                          station={st}
                          nextArrivals={liveData?.nextByStation[st.id] ?? []}
                          distanceMiles={distanceByStation.get(st.id) ?? null}
                          isFavorite={true}
                          nowMs={nowMs}
                          onSelect={handleSelectStation}
                          onToggleFavorite={handleToggleFavorite}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {/* User Location Status Banner */}
                  {geoState === 'denied' && (
                    <div className="location-banner">
                      <div className="location-banner-left">
                        <LocateFixed size={15} />
                        <span className="location-banner-text">
                          Enable location to see nearby stops, or preview from Midtown.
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

                  {geoState === 'outside' && (
                    <div className="location-banner">
                      <div className="location-banner-left">
                        <LocateFixed size={15} />
                        <span className="location-banner-text">
                          Your GPS is outside NYC. Preview nearby stops in Midtown?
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

                  {/* Line Filter Strip */}
                  <div className="line-filter-block">
                    <div className="section-head">
                      <h2 className="section-label">Filter Live Map by Line</h2>
                      {activeLineFilter && (
                        <button
                          id="btn-clear-line-filter"
                          type="button"
                          className="section-action"
                          onClick={() => setActiveLineFilter(null)}
                        >
                          Show all
                        </button>
                      )}
                    </div>
                    <div className="line-filter-grid" role="group" aria-label="Filter subway lines">
                      {FILTER_ROUTES.map((rid) => {
                        const selected = activeLineFilter === rid;
                        const dimmed = activeLineFilter !== null && !selected;
                        return (
                          <button
                            key={rid}
                            type="button"
                            className={`line-chip-bullet ${selected ? 'selected' : ''} ${
                              dimmed ? 'dimmed' : ''
                            }`}
                            onClick={() => setActiveLineFilter(selected ? null : rid)}
                            aria-pressed={selected}
                            title={`Filter map to ${rid === 'GS' ? 'Shuttle' : rid} line`}
                          >
                            <RouteBullet routeId={rid} size="md" />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Nearby / Major Hub Stations */}
                  <div className="section-head">
                    <h2 className="section-label">
                      {userLocation && isWithinNycMetro(userLocation.lat, userLocation.lon)
                        ? userLocation.simulated
                          ? 'Stops Near Midtown (Preview)'
                          : 'Closest Stops to You'
                        : activeLineFilter
                          ? `Stations on the ${activeLineFilter === 'GS' ? 'Shuttle' : activeLineFilter} Line`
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

                  <div className="station-list">
                    {exploreStations.map((st) => (
                      <StationCard
                        key={st.id}
                        station={st}
                        nextArrivals={liveData?.nextByStation[st.id] ?? []}
                        distanceMiles={distanceByStation.get(st.id) ?? null}
                        isFavorite={favoriteIds.has(st.id)}
                        nowMs={nowMs}
                        onSelect={handleSelectStation}
                        onToggleFavorite={handleToggleFavorite}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </aside>
    </main>
  );
}

export default App;
