import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  Route,
} from 'lucide-react';
import type { PinnedLocation, SavedDestination, Station } from '../types';
import {
  formatScheduleSummary,
  makePinVirtualStation,
  NEARBY_WALK_MAX_MINUTES,
  type DestinationOption,
  type DestinationRouteResult,
} from '../utils/destinations';
import { formatDistance, haversineMiles } from '../utils/transit';
import { DestinationIconGlyph } from './DestinationIconGlyph';
import { RouteBullet } from './RouteBullet';
import { getUpcomingRouteOptions, RouteOptionsList } from './RouteOptionsList';
import type { UserLocation } from './SubwayMap';

interface PinDestinationViewProps {
  pin: PinnedLocation;
  savedDestinations: SavedDestination[];
  allStations: Station[];
  routeToPin: DestinationRouteResult | null;
  isRefreshing: boolean;
  hasNycLocation: boolean;
  userLocation: UserLocation | null;
  nowMs: number;
  backLabel: string;
  showViewOnMap?: boolean;
  onBack: () => void;
  onViewOnMap?: () => void;
  onRefresh: () => void;
  onSaveAsDestination: (pin: PinnedLocation) => void;
  onEditDestination: (destination: SavedDestination) => void;
  onSelectStation: (stationId: string) => void;
  onSelectRouteOption: (option: DestinationOption, destStation: Station, label?: string) => void;
  onRequestLocation: () => void;
  onUseMidtownDemo: () => void;
}

export function PinDestinationView({
  pin,
  savedDestinations,
  allStations,
  routeToPin,
  isRefreshing,
  hasNycLocation,
  userLocation,
  nowMs,
  backLabel,
  showViewOnMap,
  onBack,
  onViewOnMap,
  onRefresh,
  onSaveAsDestination,
  onEditDestination,
  onSelectStation,
  onSelectRouteOption,
  onRequestLocation,
  onUseMidtownDemo,
}: PinDestinationViewProps) {
  const [directionsExpanded, setDirectionsExpanded] = useState(true);

  const virtualStation = useMemo(() => makePinVirtualStation(pin), [pin]);

  const distanceText = useMemo(() => {
    if (!userLocation) return null;
    const straightMi = haversineMiles(userLocation.lat, userLocation.lon, pin.lat, pin.lon);
    if (straightMi > 40) return null;
    const streetMi = straightMi * 1.28;
    const walkSec = Math.max(45, Math.round(streetMi * 1200));
    return formatDistance(streetMi, walkSec);
  }, [userLocation, pin.lat, pin.lon]);

  const nearbyStationsToPin = useMemo(() => {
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
  }, [allStations, pin.lat, pin.lon]);

  const isAtPin = routeToPin?.kind === 'at_destination';
  const upcomingDirections = getUpcomingRouteOptions(routeToPin, nowMs, 5);
  const directionOriginIds = new Set(upcomingDirections.map((o) => o.originStation.id));
  const directionsSubtitle =
    !hasNycLocation
      ? ''
      : !routeToPin
        ? 'Checking routes…'
        : routeToPin.kind === 'walk_transfer'
          ? `~${routeToPin.walkMinutes}m walk`
          : routeToPin.kind === 'routes' && directionOriginIds.size > 1
            ? `From ${directionOriginIds.size} stations (${NEARBY_WALK_MAX_MINUTES}m walk)`
            : routeToPin.kind === 'routes' && upcomingDirections.length > 0
              ? `From ${upcomingDirections[0].originStation.name} · ${upcomingDirections[0].walkMinutes}m walk`
              : '';

  const primarySaved = savedDestinations[0] ?? null;

  return (
    <div className="stop-view" id="pin-destination-view" aria-label="Pinned destination details">
      <div className="stop-view-topbar">
        <button
          id="btn-back-from-pin"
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
              id="btn-pin-view-on-map"
              type="button"
              className="view-map-btn"
              onClick={onViewOnMap}
              title="Show pinned location on map"
            >
              <MapIcon size={14} />
              <span>Map</span>
            </button>
          )}

          <button
            id="btn-refresh-pin"
            type="button"
            className={`icon-btn ${isRefreshing ? 'spinning' : ''}`}
            onClick={onRefresh}
            title="Refresh live routes"
            aria-label="Refresh live routes"
          >
            <RefreshCw size={15} />
          </button>

          <button
            id="btn-set-pin-destination"
            type="button"
            className={`favorite-pill-btn ${primarySaved ? 'is-dest-pill' : ''}`}
            onClick={() =>
              primarySaved ? onEditDestination(primarySaved) : onSaveAsDestination(pin)
            }
            title={
              primarySaved
                ? `Edit ${primarySaved.label} destination`
                : 'Save pinned location as destination'
            }
          >
            <MapPin size={14} />
            <span>{primarySaved ? primarySaved.label : 'Save destination'}</span>
          </button>
        </div>
      </div>

      <div className="stop-view-hero">
        <div className="pin-view-eyebrow">
          <MapPin size={12} />
          <span>{primarySaved ? 'Saved Pinned Destination' : 'Pinned Location'}</span>
        </div>
        <h2 className="stop-view-title">{pin.label}</h2>
        <div className="stop-view-subtitle">
          <span>
            {pin.lat.toFixed(4)}, {pin.lon.toFixed(4)}
          </span>
          {distanceText && (
            <>
              <span>&middot;</span>
              <span>{distanceText}</span>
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
                title={`Edit ${dest.label} schedule`}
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
      </div>

      <div className="stop-view-body">
        {isAtPin ? (
          <div className="empty-card">
            <div className="empty-card-icon">
              <MapPin size={18} />
            </div>
            <div>You&apos;re right at this pinned location.</div>
          </div>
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
                  route={routeToPin}
                  destStation={virtualStation}
                  nowMs={nowMs}
                  maxOptions={5}
                  onSelectStation={onSelectStation}
                  onSelectOption={(opt) =>
                    onSelectRouteOption(opt, virtualStation, primarySaved?.label ?? pin.label)
                  }
                />
              ) : (
                <div className="get-here-prompt">
                  <span>
                    Enable GPS (or preview from Midtown) to see live trains and walking directions
                    to this pin.
                  </span>
                  <div className="get-here-prompt-actions">
                    <button
                      type="button"
                      className="section-action"
                      onClick={onUseMidtownDemo}
                    >
                      Preview Midtown
                    </button>
                    <button
                      type="button"
                      className="section-action"
                      onClick={onRequestLocation}
                    >
                      Use my GPS
                    </button>
                  </div>
                </div>
              ))}
          </section>
        )}

        {nearbyStationsToPin.length > 0 && (
          <div className="transfers-box" aria-label="Nearest stations to this pin">
            <h3 className="section-label">Nearest Stations to This Pin</h3>
            {nearbyStationsToPin.map(({ station, walkSec }) => (
              <button
                key={station.id}
                type="button"
                className="transfer-btn"
                onClick={() => onSelectStation(station.id)}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-primary)' }}>
                    {station.name}
                  </div>
                  <div className="station-card-bullets" style={{ marginTop: 5 }}>
                    {station.routes.slice(0, 7).map((r) => (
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
        )}
      </div>
    </div>
  );
}
