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
  Navigation,
  RefreshCw,
  Star,
} from 'lucide-react';
import type { ArrivalItem, LiveTrain, SavedDestination, Station, WalkEstimate } from '../types';
import { buildStationDepartures, type LiveClientSnapshot } from '../services/mtaClient';
import {
  formatScheduleSummary,
  getTransferWalkMinutes,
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

interface StopViewProps {
  station: Station;
  allStationsById: Map<string, Station>;
  transferWalkSec?: Record<string, number>;
  liveData: LiveClientSnapshot | null;
  isRefreshing: boolean;
  isFavorite: boolean;
  stationDestinations: SavedDestination[];
  routeToStation: DestinationRouteResult | null;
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
  onAddDestination: (stationId: string) => void;
  onEditDestination: (destination: SavedDestination) => void;
  onSelectStation: (stationId: string) => void;
  onSelectTrain: (train: LiveTrain) => void;
  onSelectRouteOption: (option: DestinationOption, destStation: Station) => void;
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

export function StopView({
  station,
  allStationsById,
  transferWalkSec,
  liveData,
  isRefreshing,
  isFavorite,
  stationDestinations,
  routeToStation,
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
  onAddDestination,
  onEditDestination,
  onSelectStation,
  onSelectTrain,
  onSelectRouteOption,
  onRequestLocation,
  onUseMidtownDemo,
}: StopViewProps) {
  const [routeFilter, setRouteFilter] = useState<string[]>([]);
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [directionsExpanded, setDirectionsExpanded] = useState(true);

  useEffect(() => {
    setRouteFilter([]);
    setAlertsExpanded(false);
    setDirectionsExpanded(true);
  }, [station.id]);

  const toggleRouteFilter = (rid: string) => {
    setRouteFilter((prev) =>
      prev.includes(rid) ? prev.filter((id) => id !== rid) : [...prev, rid]
    );
  };

  const data = useMemo(() => {
    if (!liveData) return null;
    return buildStationDepartures(station, liveData);
  }, [station, liveData]);

  const liveTrainByTripId = useMemo(() => {
    const map = new Map<string, LiveTrain>();
    for (const tr of liveData?.trains ?? []) {
      map.set(tr.tripId, tr);
    }
    return map;
  }, [liveData]);

  const findLiveTrainForArrival = (item: ArrivalItem): LiveTrain | null => {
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

  const hasSuspensionAlert = Boolean(data?.alerts.some((a) => a.effect === 'NO_SERVICE'));
  useEffect(() => {
    if (hasSuspensionAlert) setAlertsExpanded(true);
  }, [station.id, hasSuspensionAlert]);

  const suspendedSet = useMemo(
    () => new Set(data?.suspendedRoutes ?? []),
    [data?.suspendedRoutes]
  );
  const allStationRoutesSuspended =
    station.routes.length > 0 && station.routes.every((r) => suspendedSet.has(r));
  const filteredRouteSuspended =
    routeFilter.length > 0 && routeFilter.every((rid) => suspendedSet.has(rid));

  const distanceText = useMemo(() => {
    if (walkEstimate) {
      if (walkEstimate.distanceMiles > 40) return null;
      return formatDistance(walkEstimate.distanceMiles, walkEstimate.durationSec);
    }
    if (!userLocation) return null;
    const mi = haversineMiles(userLocation.lat, userLocation.lon, station.lat, station.lon);
    if (mi > 40) return null;
    return formatDistance(mi);
  }, [walkEstimate, userLocation, station.lat, station.lon]);

  const isPathStation = station.id.startsWith('PATH_');

  const arrivalMatchesFilter = (routeId: string, filter: string): boolean => {
    if (routeId === filter) return true;
    if (filter === 'PATH' && routeId.startsWith('PATH')) return true;
    if ((filter === 'PATH_BLU' || filter === 'PATH_YEL') && routeId === 'PATH_BLU_YEL') {
      return true;
    }
    if (filter === '6' && routeId === '6X') return true;
    if (filter === '7' && routeId === '7X') return true;
    if (filter === 'F' && routeId === 'FX') return true;
    return false;
  };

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
    () => filterArrivals(data?.northbound ?? []),
    [data?.northbound, routeFilter, nowMs]
  );
  const southbound = useMemo(
    () => filterArrivals(data?.southbound ?? []),
    [data?.southbound, routeFilter, nowMs]
  );

  const { inSystemTransferStations, outOfSystemTransferStations } = useMemo(() => {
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
  }, [station.transfers, station.inSystemTransfers, allStationsById]);

  const updatedSecAgo = data
    ? Math.max(0, Math.floor((nowMs - data.updatedAt) / 1000))
    : null;

  const isAtStation = routeToStation?.kind === 'at_destination';
  const upcomingDirections = getUpcomingRouteOptions(routeToStation, nowMs, 4);
  const directionOriginIds = new Set(upcomingDirections.map((o) => o.originStation.id));
  const directionsSubtitle =
    !hasNycLocation
      ? ''
      : !routeToStation
        ? 'Checking routes…'
        : routeToStation.kind === 'walk_transfer'
          ? `~${routeToStation.walkMinutes}m walk`
          : routeToStation.kind === 'routes' && directionOriginIds.size > 1
            ? `From ${directionOriginIds.size} stations (${NEARBY_WALK_MAX_MINUTES}m walk)`
            : routeToStation.kind === 'routes' && upcomingDirections.length > 0
              ? `From ${upcomingDirections[0].originStation.name} · ${upcomingDirections[0].walkMinutes}m walk`
              : '';

  return (
    <div className="stop-view" id="stop-departures-view">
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
              title="Show stop on map"
              aria-label="Show stop on map"
            >
              <MapIcon size={15} />
            </button>
          )}

          <button
            id="btn-refresh-stop"
            type="button"
            className={`icon-btn ${isRefreshing ? 'spinning' : ''}`}
            onClick={onRefresh}
            title="Refresh arrivals"
            aria-label="Refresh arrivals"
          >
            <RefreshCw size={15} />
          </button>

          <button
            id="btn-set-destination"
            type="button"
            className={`icon-btn ${stationDestinations.length > 0 ? 'is-dest' : ''}`}
            onClick={() =>
              stationDestinations.length > 0
                ? onEditDestination(stationDestinations[0])
                : onAddDestination(station.id)
            }
            title={
              stationDestinations.length > 0
                ? `Edit ${stationDestinations[0].label} destination`
                : 'Save as destination'
            }
            aria-label={
              stationDestinations.length > 0
                ? `Edit ${stationDestinations[0].label} destination`
                : 'Save as destination'
            }
          >
            <Navigation size={15} />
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
        </div>
      </div>

      <div className="stop-view-hero">
        <h2 className="stop-view-title">{station.name}</h2>
        <div className="stop-view-subtitle">
          <span>{station.borough}</span>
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

        {stationDestinations.length > 0 && (
          <div className="stop-dest-chips">
            {stationDestinations.map((dest) => (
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
      </div>

      <div className="stop-view-body">
        {data && data.alerts.length > 0 && (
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
                  {data.alerts.length} Active {isPathStation ? 'PATH' : 'MTA'} Service{' '}
                  {data.alerts.length === 1 ? 'Alert' : 'Alerts'}
                </span>
              </span>
              {alertsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            {alertsExpanded && (
              <div className="alerts-list">
                {data.alerts.map((al) => (
                  <div key={al.id} className="alert-item">
                    <div className="alert-item-header">{al.header}</div>
                    {al.description && <div>{al.description}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!isAtStation && (
          <section className="direction-board" aria-label="How to get here">
            <button
              type="button"
              className={`get-here-toggle ${directionsExpanded ? 'expanded' : ''}`}
              onClick={() => setDirectionsExpanded((v) => !v)}
              aria-expanded={directionsExpanded}
            >
              <span className="direction-title">
                <Navigation size={13} />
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
                  route={routeToStation}
                  destStation={station}
                  nowMs={nowMs}
                  maxOptions={4}
                  onSelectStation={onSelectStation}
                  onSelectOption={(opt) => onSelectRouteOption(opt, station)}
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

        <section className="direction-board" aria-label={isPathStation ? 'To New York departures' : 'Northbound departures'}>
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
            {!data ? (
              <div className="empty-arrivals">Loading live arrivals&hellip;</div>
            ) : northbound.length === 0 ? (
              <div className="empty-arrivals">
                {filteredRouteSuspended
                  ? routeFilter.length > 1
                    ? 'Service suspended on selected lines — see alert above'
                    : 'Service suspended on this line — see alert above'
                  : isPathStation && allStationRoutesSuspended
                    ? 'PATH service currently suspended — see alert above'
                    : isPathStation
                      ? 'No upcoming NY-bound PATH trains reported'
                      : 'No upcoming northbound trains reported'}
              </div>
            ) : (
              northbound.map((item) => {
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
              })
            )}
          </div>
        </section>

        <section className="direction-board" aria-label={isPathStation ? 'To New Jersey departures' : 'Southbound departures'}>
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
            {!data ? (
              <div className="empty-arrivals">Loading live arrivals&hellip;</div>
            ) : southbound.length === 0 ? (
              <div className="empty-arrivals">
                {filteredRouteSuspended
                  ? routeFilter.length > 1
                    ? 'Service suspended on selected lines — see alert above'
                    : 'Service suspended on this line — see alert above'
                  : isPathStation && allStationRoutesSuspended
                    ? 'PATH service currently suspended — see alert above'
                    : isPathStation
                      ? 'No upcoming NJ-bound PATH trains reported'
                      : 'No upcoming southbound trains reported'}
              </div>
            ) : (
              southbound.map((item) => {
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
              })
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
      </div>
    </div>
  );
}
