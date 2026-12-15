import { ArrowRight, Footprints, Pencil } from 'lucide-react';
import type { PinnedLocation, SavedDestination, Station } from '../types';
import {
  NEARBY_WALK_MAX_MINUTES,
  type DestinationOption,
  type DestinationRouteResult,
} from '../utils/destinations';
import { formatDistance } from '../utils/transit';
import { DestinationIconGlyph } from './DestinationIconGlyph';
import { getUpcomingRouteOptions, RouteOptionsList } from './RouteOptionsList';

interface DestinationCardProps {
  destination: SavedDestination;
  destStation: Station;
  route: DestinationRouteResult | null;
  nowMs: number;
  onSelectStation: (stationId: string) => void;
  onSelectPin?: (pin: PinnedLocation) => void;
  onSelectRouteOption: (option: DestinationOption, destStation: Station, label: string) => void;
  onEdit: (destination: SavedDestination) => void;
}

export function DestinationCard({
  destination,
  destStation,
  route,
  nowMs,
  onSelectStation,
  onSelectPin,
  onSelectRouteOption,
  onEdit,
}: DestinationCardProps) {
  const upcomingOptions = getUpcomingRouteOptions(route, nowMs, 6);
  const distinctOriginIds = new Set(upcomingOptions.map((o) => o.originStation.id));
  const hasMultipleOrigins = distinctOriginIds.size > 1;
  const singleOrigin =
    !hasMultipleOrigins && upcomingOptions.length > 0 ? upcomingOptions[0] : null;
  const isPinned = Boolean(destination.pin);

  const handleOpenDestination = () => {
    if (destination.pin && onSelectPin) {
      onSelectPin(destination.pin);
    } else {
      onSelectStation(destStation.id);
    }
  };

  return (
    <article className="dest-card" aria-label={`Trains to ${destination.label}`}>
      <div className="dest-card-head">
        <div className="dest-card-title-wrap">
          <div className={`dest-icon-badge ${destination.icon}`} aria-hidden="true">
            <DestinationIconGlyph icon={destination.icon} size={15} />
          </div>
          <div className="dest-card-title-meta">
            <div className="dest-card-label-row">
              <span className="dest-card-label">{destination.label}</span>
              <ArrowRight size={12} className="dest-card-arrow" aria-hidden="true" />
              <button
                type="button"
                className="dest-station-link"
                onClick={handleOpenDestination}
                title={isPinned ? `Open ${destStation.name} destination` : `Open ${destStation.name} departures`}
              >
                {destStation.name}
              </button>
            </div>

            {route && route.kind === 'routes' && hasMultipleOrigins ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Footprints size={11} aria-hidden="true" />
                  <span>
                    From {distinctOriginIds.size} stations within {NEARBY_WALK_MAX_MINUTES}m walk
                  </span>
                </span>
              </div>
            ) : route && route.kind === 'routes' && singleOrigin ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Footprints size={11} aria-hidden="true" />
                  <span>From</span>
                  <button
                    type="button"
                    className="dest-origin-btn"
                    onClick={() => onSelectStation(singleOrigin.originStation.id)}
                  >
                    {singleOrigin.originStation.name}
                  </button>
                </span>
                <span className="dest-origin-dist">
                  {formatDistance(singleOrigin.originDistanceMiles, singleOrigin.originWalkSec)}
                </span>
                {route.isFallbackOrigin && (
                  <span className="dest-origin-note">Nearest active</span>
                )}
              </div>
            ) : route && (route.kind === 'no_trains' || route.kind === 'walk_transfer') ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Footprints size={11} aria-hidden="true" />
                  <span>From</span>
                  <button
                    type="button"
                    className="dest-origin-btn"
                    onClick={() => onSelectStation(route.originStation.id)}
                  >
                    {route.originStation.name}
                  </button>
                </span>
                <span className="dest-origin-dist">
                  {formatDistance(route.originDistanceMiles, route.originWalkSec)}
                </span>
              </div>
            ) : (
              <div className="dest-origin-line">
                <span>{isPinned ? 'Pinned location' : destStation.borough}</span>
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          className="dest-edit-btn"
          onClick={() => onEdit(destination)}
          aria-label={`Edit ${destination.label} destination`}
          title="Edit destination"
        >
          <Pencil size={14} />
        </button>
      </div>

      <RouteOptionsList
        route={route}
        destStation={destStation}
        nowMs={nowMs}
        maxOptions={6}
        onSelectStation={onSelectStation}
        onSelectOption={(opt) => onSelectRouteOption(opt, destStation, destination.label)}
      />
    </article>
  );
}
