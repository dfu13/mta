import { ArrowRight, ChevronRight, Footprints, Navigation, Pencil } from 'lucide-react';
import type { SavedDestination, Station } from '../types';
import {
  NEARBY_WALK_MAX_MINUTES,
  type DestinationItinerary,
  type DestinationRouteResult,
} from '../utils/destinations';
import { formatClockTime, formatDistance, formatMinutesAway } from '../utils/transit';
import { DestinationIconGlyph } from './DestinationIconGlyph';
import { RouteBullet } from './RouteBullet';

interface DestinationCardProps {
  destination: SavedDestination;
  destStation: Station;
  route: DestinationRouteResult | null;
  nowMs: number;
  onSelectStation: (stationId: string) => void;
  onEdit: (destination: SavedDestination) => void;
}

function formatTransferSummary(itin: DestinationItinerary, compact = false): string {
  const durText = `${itin.hasEstimatedLeg ? '~' : ''}${itin.totalMinutes} min`;
  if (itin.legs.length === 1) {
    const leg = itin.legs[0];
    const stopsText = leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`;
    return compact
      ? `Direct · ${stopsText}`
      : `Direct · ${durText} · ${stopsText}`;
  }
  if (itin.legs.length === 2) {
    const [leg1, leg2] = itin.legs;
    const xferLabel =
      leg1.toStationId === leg2.fromStationId
        ? leg1.toStationName
        : `${leg1.toStationName} → ${leg2.fromStationName}`;
    const dirHint = leg1.routeId === leg2.routeId ? ` (to ${leg2.headsign})` : '';
    return compact
      ? `via ${xferLabel}${dirHint}`
      : `Transfer at ${xferLabel}${dirHint} · ${durText}`;
  }
  const names = itin.legs.slice(0, -1).map((l) => l.toStationName);
  return compact ? `via ${names.join(', ')}` : `Via ${names.join(', ')} · ${durText}`;
}

export function DestinationCard({
  destination,
  destStation,
  route,
  nowMs,
  onSelectStation,
  onEdit,
}: DestinationCardProps) {
  const nowSec = Math.floor(nowMs / 1000);
  const upcomingOptions =
    route && route.kind === 'routes'
      ? route.options.filter((opt) => opt.departTime >= nowSec - 25).slice(0, 6)
      : [];

  const distinctOriginIds = new Set(upcomingOptions.map((o) => o.originStation.id));
  const hasMultipleOrigins = distinctOriginIds.size > 1;
  const singleOrigin =
    !hasMultipleOrigins && upcomingOptions.length > 0 ? upcomingOptions[0] : null;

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
                onClick={() => onSelectStation(destStation.id)}
                title={`Open ${destStation.name} departures`}
              >
                {destStation.name}
              </button>
            </div>

            {route && route.kind === 'routes' && hasMultipleOrigins ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Navigation size={11} aria-hidden="true" />
                  <span>
                    From {distinctOriginIds.size} stations within {NEARBY_WALK_MAX_MINUTES}m walk
                  </span>
                </span>
              </div>
            ) : route && route.kind === 'routes' && singleOrigin ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Navigation size={11} aria-hidden="true" />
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
                  {formatDistance(singleOrigin.originDistanceMiles)}
                </span>
                {route.isFallbackOrigin && (
                  <span className="dest-origin-note">Nearest active</span>
                )}
              </div>
            ) : route && (route.kind === 'no_trains' || route.kind === 'walk_transfer') ? (
              <div className="dest-origin-line">
                <span className="dest-origin-from">
                  <Navigation size={11} aria-hidden="true" />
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
                  {formatDistance(route.originDistanceMiles)}
                </span>
              </div>
            ) : (
              <div className="dest-origin-line">
                <span>{destStation.borough}</span>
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

      {!route ? (
        <div className="dest-card-empty">Finding live trains&hellip;</div>
      ) : route.kind === 'walk_transfer' ? (
        <div className="dest-card-walk">
          <Footprints size={15} aria-hidden="true" />
          <span>
            Connected to <strong>{route.originStation.name}</strong> &mdash; short walk, no train needed.
          </span>
        </div>
      ) : route.kind === 'no_trains' || upcomingOptions.length === 0 ? (
        <div className="dest-card-empty">
          No upcoming trains to {destStation.name} within a {NEARBY_WALK_MAX_MINUTES}-min walk.
        </div>
      ) : (
        <div className="dest-itin-list">
          {upcomingOptions.map((opt) => {
            const firstLeg = opt.legs[0];
            const eta = formatMinutesAway(opt.departTime, nowMs);
            const isDirect = opt.legs.length === 1;
            const subline = hasMultipleOrigins
              ? `To ${firstLeg.headsign} · ${formatTransferSummary(opt, true)}`
              : formatTransferSummary(opt, false);
            return (
              <div
                key={`${opt.originStation.id}-${firstLeg.tripId}-${opt.departTime}-${opt.arriveTime}`}
                className="dest-itin-row"
              >
                <div className="dest-itin-left">
                  <div className="dest-itin-bullets">
                    {opt.legs.map((leg, idx) => (
                      <span key={`${leg.tripId}-${idx}`} className="dest-itin-bullet-step">
                        {idx > 0 && (
                          <ChevronRight
                            size={11}
                            className="dest-itin-chevron"
                            aria-hidden="true"
                          />
                        )}
                        <RouteBullet routeId={leg.routeId} size="sm" />
                      </span>
                    ))}
                  </div>
                  <div className="dest-itin-info">
                    {hasMultipleOrigins ? (
                      <div className="dest-itin-origin-row">
                        <button
                          type="button"
                          className="dest-itin-origin-btn"
                          onClick={() => onSelectStation(opt.originStation.id)}
                          title={`Open ${opt.originStation.name} departures`}
                        >
                          {opt.originStation.name}
                        </button>
                        <span className="dest-itin-walk">{opt.walkMinutes}m walk</span>
                      </div>
                    ) : (
                      <div className="dest-itin-headsign">
                        {isDirect ? firstLeg.headsign : `Board to ${firstLeg.headsign}`}
                      </div>
                    )}
                    <div className="dest-itin-sub" title={subline}>
                      {subline}
                    </div>
                  </div>
                </div>
                <div className="dest-itin-right">
                  <div className={`dest-itin-eta ${eta.imminent ? 'imminent' : ''}`}>
                    {eta.text}
                  </div>
                  <div
                    className="dest-itin-arr"
                    title={
                      opt.hasEstimatedLeg
                        ? 'Connecting PATH arrival estimated from current headway'
                        : undefined
                    }
                  >
                    {opt.hasEstimatedLeg ? '~arr' : 'arr'} {formatClockTime(opt.arriveTime)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
