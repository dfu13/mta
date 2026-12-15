import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  Route,
  Star,
} from 'lucide-react';
import type {
  ArrivalItem,
  LiveTrain,
  PinnedLocation,
  SavedDestination,
  Station,
  WalkEstimate,
} from '../types';
import { buildStationDepartures, type LiveClientSnapshot } from '../services/mtaClient';
import {
  formatScheduleSummary,
  getTransferWalkMinutes,
  makePinVirtualStation,
  NEARBY_WALK_MAX_MINUTES,
  type DestinationOption,
  type DestinationRouteResult,
} from '../utils/destinations';
import { DestinationIconGlyph } from './DestinationIconGlyph';
import { RouteBullet } from './RouteBullet';
import { getUpcomingRouteOptions, RouteOptionsList } from './RouteOptionsList';
import {
  formatClockTime,
  formatDistance,
  formatMinutesAway,
  haversineMiles,
} from '../utils/transit';
import type { UserLocation } from './SubwayMap';

export type LocationTarget =
  | { kind: 'station'; station: Station }
  | { kind: 'pin'; pin: PinnedLocation };

interface LocationDetailsViewProps {
  location: LocationTarget;
  allStations: Station[];
  allStationsById: Map<string, Station>;
  transferWalkSec?: Record<string, number>;
  liveData: LiveClientSnapshot | null;
  isRefreshing: boolean;
  isFavorite: boolean;
  savedDestinations: SavedDestination[];
  routeToLocation: DestinationRouteResult | null;
  walkEstimate?: WalkEstimate | null;
  hasNycLocation: boolean;
  userLocation: UserLocation | null;
  nowMs: number;
  backLabel: string;
  showViewOnMap?: boolean;
  onBack: () => void;
  onViewOnMap?: () => void;
  onRefresh: () => void;
  onToggleFavorite: (stationId: string) => void;
  onAddStationDestination: (stationId: string) => void;
  onSavePinDestination: (pin: PinnedLocation) => void;
  onEditDestination: (destination: SavedDestination) => void;
  onSelectStation: (stationId: string) => void;
  onSelectTrain: (train: LiveTrain) => void;
  onSelectRouteOption: (
    option: DestinationOption,
    destStation: Station,
    destinationLabel?: string
  ) => void;
  onRequestLocation: () => void;
  onUseMidtownDemo: () => void;
}

function formatStatusLabel(item: ArrivalItem): string {
  if (item.timing === 'scheduled') return 'Scheduled';
  if (item.status === 'STOPPED_AT') return 'At platform';
  if (item.status === 'INCOMING_AT') return 'Approaching';
  if (item.routeId.startsWith('PATH')) return 'Live PATH';
  if (item.currentStopName) return `Near ${item.currentStopName}`;
  return 'Scheduled';
}

function arrivalMatchesFilter(routeId: string, filter: string): boolean {
  if (routeId === filter) return true;
  if (filter === 'PATH' && routeId.startsWith('PATH')) return true;
  if ((filter === 'PATH_BLU' || filter === 'PATH_YEL') && routeId === 'PATH_BLU_YEL') {
    return true;
  }
  if (filter === '6' && routeId === '6X') return true;
  if (filter === '7' && routeId === '7X') return true;
  if (filter === 'F' && routeId === 'FX') return true;
  return false;
}

export function LocationDetailsView({
  location,
  allStations,
  allStationsById,
  transferWalkSec,
  liveData,
  isRefreshing,
  isFavorite,
  savedDestinations,
  routeToLocation,
  walkEstimate,
  hasNycLocation,
  userLocation,
  nowMs,
  backLabel,
  showViewOnMap,
  onBack,
  onViewOnMap,
  onRefresh,
  onToggleFavorite,
  onAddStationDestination,
  onSavePinDestination,
  onEditDestination,
  onSelectStation,
  onSelectTrain,
  onSelectRouteOption,
  onRequestLocation,
  onUseMidtownDemo,
}: LocationDetailsViewProps) {
  const station = location.kind === 'station' ? location.station : null;
  const pin = location.kind === 'pin' ? location.pin : null;
  const locationKey = station ? `station:${station.id}` : `pin:${pin!.lat},${pin!.lon}`;

  const [routeFilter, setRouteFilter] = useState<string[]>([]);
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [directionsExpanded, setDirectionsExpanded] = useState(true);

  useEffect(() => {
    setRouteFilter([]);
    setAlertsExpanded(false);
    setDirectionsExpanded(true);
  }, [locationKey]);

  const toggleRouteFilter = (rid: string) => {
    setRouteFilter((prev) =>
      prev.includes(rid) ? prev.filter((id) => id !== rid) : [...prev, rid]
    );
  };

  // Destination station object for RouteOptionsList / Navigation (real station or virtual pin station)
  const routeDestStation = useMemo(
    () => (station ? station : makePinVirtualStation(pin!)),
    [station, pin]
  );

  // Station departures & alerts (only computed when viewing a station)
  const stationData = useMemo(() => {
    if (!station || !liveData) return null;
    return buildStationDepartures(station, liveData);
  }, [station, liveData]);

  const liveTrainByTripId = useMemo(() => {
    const map = new Map<string, LiveTrain>();
    if (!station) return map;
    for (const tr of liveData?.trains ?? []) {
      map.set(tr.tripId, tr);
    }
    return map;
  }, [station, liveData]);

  const findLiveTrainForArrival = (item: ArrivalItem): LiveTrain | null => {
    if (!station) return null;
    const exact = liveTrainByTripId.get(item.tripId);
    if (exact) return exact;
    if (item.routeId.startsWith('PATH') && item.timing !== 'scheduled' && liveData) {
      let best: LiveTrain | null = null;
      let bestDiff = 95;
      for (const tr of liveData.trains) {
        if (tr.routeId !== item.routeId || tr.direction !== item.direction) continue;
        const stopMatch = tr.upcomingStops.find((s) => s.stationId === station.id);
        if (!stopMatch) continue;
        const diff = Math.abs(stopMatch.arrivalTime - item.arrivalTime);
        if (diff <= bestDiff) {
          bestDiff = diff;
          best = tr;
        }
      }
      return best;
    }
    return null;
  };

  const hasSuspensionAlert = Boolean(stationData?.alerts.some((a) => a.effect === 'NO_SERVICE'));
  useEffect(() => {
    if (hasSuspensionAlert) setAlertsExpanded(true);
  }, [locationKey, hasSuspensionAlert]);

  const suspendedSet = useMemo(
    () => new Set(stationData?.suspendedRoutes ?? []),
    [stationData?.suspendedRoutes]
  );
  const allStationRoutesSuspended =
    Boolean(station && station.routes.length > 0 && station.routes.every((r) => suspendedSet.has(r)));
  const filteredRouteSuspended =
    routeFilter.length > 0 && routeFilter.every((rid) => suspendedSet.has(rid));

  const distanceText = useMemo(() => {
    if (station) {
      if (walkEstimate) {
        if (walkEstimate.distanceMiles > 40) return null;
        return formatDistance(walkEstimate.distanceMiles, walkEstimate.durationSec);
      }
      if (!userLocation) return null;
      const mi = haversineMiles(userLocation.lat, userLocation.lon, station.lat, station.lon);
      if (mi > 40) return null;
      return formatDistance(mi);
    }
    if (!userLocation || !pin) return null;
    const straightMi = haversineMiles(userLocation.lat, userLocation.lon, pin.lat, pin.lon);
    if (straightMi > 40) return null;
    const streetMi = straightMi * 1.28;
    const walkSec = Math.max(45, Math.round(streetMi * 1200));
    return formatDistance(streetMi, walkSec);
  }, [station, pin, walkEstimate, userLocation]);

  const isPathStation = Boolean(station?.id.startsWith('PATH_'));

  const filterArrivals = (items: ArrivalItem[]) => {
    const nowSec = Math.floor(nowMs / 1000);
    return items
      .filter((item) => item.arrivalTime >= nowSec - 25)
      .filter((item) => {
        if (routeFilter.length === 0) return true;
        return routeFilter.some((f) => arrivalMatchesFilter(item.routeId, f));
      })
      .slice(0, 10);
  };

  const northbound = useMemo(
    () => filterArrivals(stationData?.northbound ?? []),
    [stationData?.northbound, routeFilter, nowMs]
  );
  const southbound = useMemo(
    () => filterArrivals(stationData?.southbound ?? []),
    [stationData?.southbound, routeFilter, nowMs]
  );

  // Transfers for station locations
  const { inSystemTransferStations, outOfSystemTransferStations } = useMemo(() => {
    if (!station) {
      return { inSystemTransferStations: [] as Station[], outOfSystemTransferStations: [] as Station[] };
    }
    const inSysSet = new Set(station.inSystemTransfers ?? []);
    const inSys: Station[] = [];
    const outSys: Station[] = [];
    for (const tid of station.transfers) {
      const s = allStationsById.get(tid);
      if (!s) continue;
      if (inSysSet.has(tid)) inSys.push(s);
      else outSys.push(s);
    }
    return { inSystemTransferStations: inSys, outOfSystemTransferStations: outSys };
  }, [station, allStationsById]);

  // Nearby stations for non-station (pinned/searched) locations
  const nearbyStationsToPin = useMemo(() => {
    if (!pin) return [];
    return allStations
      .map((st) => {
        let bestStraight = haversineMiles(st.lat, st.lon, pin.lat, pin.lon);
        for (const p of st.platforms) {
          const d = haversineMiles(p.lat, p.lon, pin.lat, pin.lon);
          if (d < bestStraight) bestStraight = d;
        }
        const streetMi = bestStraight * 1.28;
        const walkSec = Math.max(45, Math.round(streetMi * 1200));
        return { station: st, streetMi, walkSec };
      })
      .sort((a, b) => a.walkSec - b.walkSec)
      .slice(0, 5);
  }, [allStations, pin]);

  const updatedSecAgo = stationData
    ? Math.max(0, Math.floor((nowMs - stationData.updatedAt) / 1000))
    : null;

  const isAtDestination = routeToLocation?.kind === 'at_destination';
  const maxRouteOptions = station ? 4 : 5;
  const upcomingDirections = getUpcomingRouteOptions(routeToLocation, nowMs, maxRouteOptions);
  const directionOriginIds = new Set(upcomingDirections.map((o) => o.originStation.id));
  const directionsSubtitle =
    !hasNycLocation
      ? ''
      : !routeToLocation
        ? 'Checking routes…'
        : routeToLocation.kind === 'walk_transfer'
          ? `~${routeToLocation.walkMinutes}m walk`
          : routeToLocation.kind === 'routes' && directionOriginIds.size > 1
            ? `From ${directionOriginIds.size} stations (${NEARBY_WALK_MAX_MINUTES}m walk)`
            : routeToLocation.kind === 'routes' && upcomingDirections.length > 0
              ? `From ${upcomingDirections[0].originStation.name} · ${upcomingDirections[0].walkMinutes}m walk`
              : '';

  const primarySaved = savedDestinations[0] ?? null;

  const renderArrivalRows = (items: ArrivalItem[], emptyMessage: string) => {
    if (!stationData) {
      return <div className="empty-arrivals">Loading live arrivals&hellip;</div>;
    }
    if (items.length === 0) {
      return (
        <div className="empty-arrivals">
          {filteredRouteSuspended
            ? routeFilter.length > 1
              ? 'Service suspended on selected lines — see alert above'
              : 'Service suspended on this line — see alert above'
            : isPathStation && allStationRoutesSuspended
              ? 'PATH service currently suspended — see alert above'
              : emptyMessage}
        </div>
      );
    }
    return items.map((item) => {
      const eta = formatMinutesAway(item.arrivalTime, nowMs, item.timing);
      const isScheduled = item.timing === 'scheduled';
      const liveTrain = findLiveTrainForArrival(item);
      const content = (
        <>
          <div className="arrival-left">
            <RouteBullet routeId={item.routeId} size="md" />
            <div className="arrival-info">
              <div className="arrival-dest">{item.destination}</div>
              <div className="arrival-status">
                <span
                  className={
                    !isScheduled &&
                    (item.status === 'STOPPED_AT' || item.status === 'INCOMING_AT')
                      ? 'status-tag'
                      : undefined
                  }
                >
                  {formatStatusLabel(item)}
                </span>
              </div>
            </div>
          </div>
          <div className="arrival-right-group">
            <div className="arrival-right">
              <div
                className={`arrival-countdown ${eta.imminent ? 'imminent' : ''} ${
                  isScheduled ? 'scheduled' : ''
                }`}
              >
                {eta.text}
              </div>
              <div className="arrival-clock">{formatClockTime(item.arrivalTime)}</div>
            </div>
            {liveTrain && <ChevronRight size={15} className="arrival-chevron" />}
          </div>
        </>
      );
      return liveTrain ? (
        <button
          key={`${item.tripId}-${item.stopId}`}
          type="button"
          className="arrival-row clickable"
          onClick={() => onSelectTrain(liveTrain)}
          title={`Show ${item.routeId} train to ${item.destination} on map`}
        >
          {content}
        </button>
      ) : (
        <div key={`${item.tripId}-${item.stopId}`} className="arrival-row">
          {content}
        </div>
      );
    });
  };

  return (
    <div
      className="stop-view"
      id="location-details-view"
      aria-label={station ? 'Station details' : 'Location details'}
    >
      {/* Shared Top Bar */}
      <div className="stop-view-topbar">
        <button
          id="btn-back-to-map"
          type="button"
          className="back-btn"
          onClick={onBack}
        >
          <ArrowLeft size={15} />
          <span>{backLabel}</span>
        </button>

        <div className="header-actions">
          {showViewOnMap && onViewOnMap && (
            <button
              id="btn-view-on-map"
              type="button"
              className="icon-btn"
              onClick={onViewOnMap}
              title="Show location on map"
              aria-label="Show location on map"
            >
              <MapIcon size={15} />
            </button>
          )}

          <button
            id="btn-refresh-location"
            type="button"
            className={`icon-btn ${isRefreshing ? 'spinning' : ''}`}
            onClick={onRefresh}
            title={station ? 'Refresh arrivals' : 'Refresh live routes'}
            aria-label={station ? 'Refresh arrivals' : 'Refresh live routes'}
          >
            <RefreshCw size={15} />
          </button>

          {station ? (
            <>
              <button
                id="btn-set-destination"
                type="button"
                className={`icon-btn ${primarySaved ? 'is-dest' : ''}`}
                onClick={() =>
                  primarySaved ? onEditDestination(primarySaved) : onAddStationDestination(station.id)
                }
                title={
                  primarySaved
                    ? `Edit ${primarySaved.label} destination`
                    : 'Save as destination'
                }
                aria-label={
                  primarySaved
                    ? `Edit ${primarySaved.label} destination`
                    : 'Save as destination'
                }
              >
                <MapPin size={15} />
              </button>

              <button
                id="btn-toggle-favorite"
                type="button"
                className={`favorite-pill-btn ${isFavorite ? 'is-fav' : ''}`}
                onClick={() => onToggleFavorite(station.id)}
                aria-pressed={isFavorite}
              >
                <Star size={14} fill={isFavorite ? 'currentColor' : 'none'} />
                <span>{isFavorite ? 'Favorited' : 'Favorite'}</span>
              </button>
            </>
          ) : (
            <button
              id="btn-set-destination"
              type="button"
              className={`favorite-pill-btn ${primarySaved ? 'is-dest-pill' : ''}`}
              onClick={() =>
                primarySaved ? onEditDestination(primarySaved) : onSavePinDestination(pin!)
              }
              title={
                primarySaved
                  ? `Edit ${primarySaved.label} destination`
                  : 'Save location as destination'
              }
            >
              <MapPin size={14} />
              <span>{primarySaved ? primarySaved.label : 'Save destination'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Shared Location Hero */}
      <div className="stop-view-hero">
        {pin && (
          <div className="pin-view-eyebrow">
            <MapPin size={12} />
            <span>{primarySaved ? 'Saved Destination' : 'Pinned Location'}</span>
          </div>
        )}

        <h2 className="stop-view-title">{station ? station.name : pin!.label}</h2>

        <div className="stop-view-subtitle">
          <span>
            {station ? station.borough : `${pin!.lat.toFixed(4)}, ${pin!.lon.toFixed(4)}`}
          </span>
          {distanceText && (
            <>
              <span>&middot;</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <MapPin size={12} />
                {distanceText}
              </span>
            </>
          )}
          {updatedSecAgo !== null && (
            <>
              <span>&middot;</span>
              <span>Updated {updatedSecAgo < 3 ? 'just now' : `${updatedSecAgo}s ago`}</span>
            </>
          )}
        </div>

        {savedDestinations.length > 0 && (
          <div className="stop-dest-chips">
            {savedDestinations.map((dest) => (
              <button
                key={dest.id}
                type="button"
                className="stop-dest-chip"
                onClick={() => onEditDestination(dest)}
                title="Edit destination schedule"
              >
                <DestinationIconGlyph icon={dest.icon} size={12} />
                <span className="stop-dest-chip-label">{dest.label}</span>
                <span className="stop-dest-chip-sched">
                  &middot; {formatScheduleSummary(dest.schedule)}
                </span>
              </button>
            ))}
          </div>
        )}

        {station && (
          <div className="stop-view-route-filter" role="group" aria-label="Filter arrivals by line">
            {station.routes.map((rid) => {
              const active = routeFilter.includes(rid);
              const dimmed = routeFilter.length > 0 && !active;
              return (
                <button
                  key={rid}
                  type="button"
                  className={`stop-route-toggle ${active ? 'active' : ''} ${dimmed ? 'dimmed' : ''}`}
                  onClick={() => toggleRouteFilter(rid)}
                  aria-pressed={active}
                  title={active ? `Remove ${rid} train filter` : `Filter to ${rid} train`}
                >
                  <RouteBullet routeId={rid} size="md" />
                </button>
              );
            })}
            {routeFilter.length > 0 && (
              <button
                type="button"
                className="section-action"
                onClick={() => setRouteFilter([])}
              >
                All lines
              </button>
            )}
          </div>
        )}
      </div>

      {/* Shared Body: Alerts (station), How to Get Here (all), Departures + Transfers (station) OR Nearby Stations (non-station) */}
      <div className="stop-view-body">
        {station && stationData && stationData.alerts.length > 0 && (
          <div className="alerts-card">
            <button
              type="button"
              className="alerts-toggle"
              onClick={() => setAlertsExpanded((v) => !v)}
              aria-expanded={alertsExpanded}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <AlertTriangle size={14} />
                <span>
                  {stationData.alerts.length} Active {isPathStation ? 'PATH' : 'MTA'} Service{' '}
                  {stationData.alerts.length === 1 ? 'Alert' : 'Alerts'}
                </span>
              </span>
              {alertsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            {alertsExpanded && (
              <div className="alerts-list">
                {stationData.alerts.map((al) => (
                  <div key={al.id} className="alert-item">
                    <div className="alert-item-header">{al.header}</div>
                    {al.description && <div>{al.description}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {isAtDestination ? (
          pin ? (
            <div className="empty-card">
              <div className="empty-card-icon">
                <MapPin size={18} />
              </div>
              <div>You&apos;re right at this location.</div>
            </div>
          ) : null
        ) : (
          <section className="direction-board" aria-label="How to get here">
            <button
              type="button"
              className={`get-here-toggle ${directionsExpanded ? 'expanded' : ''}`}
              onClick={() => setDirectionsExpanded((v) => !v)}
              aria-expanded={directionsExpanded}
            >
              <span className="direction-title">
                <Route size={13} />
                <span>How to get here</span>
              </span>
              <span className="get-here-toggle-right">
                {directionsSubtitle && (
                  <span className="direction-sub" title={directionsSubtitle}>
                    {directionsSubtitle}
                  </span>
                )}
                {directionsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </span>
            </button>

            {directionsExpanded &&
              (hasNycLocation ? (
                <RouteOptionsList
                  route={routeToLocation}
                  destStation={routeDestStation}
                  nowMs={nowMs}
                  maxOptions={maxRouteOptions}
                  onSelectStation={onSelectStation}
                  onSelectOption={(opt) =>
                    onSelectRouteOption(
                      opt,
                      routeDestStation,
                      pin ? primarySaved?.label ?? pin.label : undefined
                    )
                  }
                />
              ) : (
                <div className="get-here-prompt">
                  <span>Enable location to see live routes here.</span>
                  <div className="get-here-prompt-actions">
                    <button type="button" className="section-action" onClick={onUseMidtownDemo}>
                      Preview Midtown
                    </button>
                    <button type="button" className="section-action" onClick={onRequestLocation}>
                      Use GPS
                    </button>
                  </div>
                </div>
              ))}
          </section>
        )}

        {station ? (
          <>
            <section
              className="direction-board"
              aria-label={isPathStation ? 'To New York departures' : 'Northbound departures'}
            >
              <div className="direction-header">
                <div className="direction-title">
                  <ArrowUp size={14} />
                  <span>{isPathStation ? 'To New York' : 'Northbound / Uptown'}</span>
                </div>
                {!isPathStation && (
                  <div className="direction-sub" title={station.northLabel}>
                    {station.northLabel}
                  </div>
                )}
              </div>

              <div className="arrival-rows">
                {renderArrivalRows(
                  northbound,
                  isPathStation
                    ? 'No upcoming NY-bound PATH trains reported'
                    : 'No upcoming northbound trains reported'
                )}
              </div>
            </section>

            <section
              className="direction-board"
              aria-label={isPathStation ? 'To New Jersey departures' : 'Southbound departures'}
            >
              <div className="direction-header">
                <div className="direction-title">
                  <ArrowDown size={14} />
                  <span>{isPathStation ? 'To New Jersey' : 'Southbound / Downtown'}</span>
                </div>
                {!isPathStation && (
                  <div className="direction-sub" title={station.southLabel}>
                    {station.southLabel}
                  </div>
                )}
              </div>

              <div className="arrival-rows">
                {renderArrivalRows(
                  southbound,
                  isPathStation
                    ? 'No upcoming NJ-bound PATH trains reported'
                    : 'No upcoming southbound trains reported'
                )}
              </div>
            </section>

            {inSystemTransferStations.length > 0 && (
              <div className="transfers-box">
                <h3 className="section-label">Free Underground Transfers</h3>
                {inSystemTransferStations.map((tr) => (
                  <button
                    key={tr.id}
                    type="button"
                    className="transfer-btn"
                    onClick={() => onSelectStation(tr.id)}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-primary)' }}>
                        {tr.name}
                      </div>
                      <div className="station-card-bullets" style={{ marginTop: 5 }}>
                        {tr.routes.map((r) => (
                          <RouteBullet key={r} routeId={r} size="sm" />
                        ))}
                      </div>
                    </div>
                    <span className="transfer-btn-right">
                      <span className="transfer-walk-meta">
                        ~{getTransferWalkMinutes(station, tr, transferWalkSec)} min
                      </span>
                      <ChevronRight size={16} color="var(--ink-muted)" />
                    </span>
                  </button>
                ))}
              </div>
            )}

            {outOfSystemTransferStations.length > 0 && (
              <div className="transfers-box">
                <h3 className="section-label">Nearby Out-of-System Transfers</h3>
                {outOfSystemTransferStations.map((tr) => (
                  <button
                    key={tr.id}
                    type="button"
                    className="transfer-btn"
                    onClick={() => onSelectStation(tr.id)}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-primary)' }}>
                        {tr.name}
                      </div>
                      <div className="station-card-bullets" style={{ marginTop: 5 }}>
                        {tr.routes.map((r) => (
                          <RouteBullet key={r} routeId={r} size="sm" />
                        ))}
                      </div>
                    </div>
                    <span className="transfer-btn-right">
                      <span className="transfer-walk-meta">
                        ~{getTransferWalkMinutes(station, tr, transferWalkSec)} min
                      </span>
                      <ChevronRight size={16} color="var(--ink-muted)" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          nearbyStationsToPin.length > 0 && (
            <div className="transfers-box" aria-label="Nearby stations">
              <h3 className="section-label">Nearby Stations</h3>
              {nearbyStationsToPin.map(({ station: nearStation, walkSec }) => (
                <button
                  key={nearStation.id}
                  type="button"
                  className="transfer-btn"
                  onClick={() => onSelectStation(nearStation.id)}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-primary)' }}>
                      {nearStation.name}
                    </div>
                    <div className="station-card-bullets" style={{ marginTop: 5 }}>
                      {nearStation.routes.slice(0, 7).map((r) => (
                        <RouteBullet key={r} routeId={r} size="sm" />
                      ))}
                    </div>
                  </div>
                  <span className="transfer-btn-right">
                    <span className="transfer-walk-meta">
                      ~{Math.max(1, Math.round(walkSec / 60))} min
                    </span>
                    <ChevronRight size={16} color="var(--ink-muted)" />
                  </span>
                </button>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
