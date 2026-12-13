import { ArrowRight, ChevronRight, Footprints, Navigation, Pencil } from 'lucide-react';
import type { SavedDestination, Station } from '../types';
import type { DestinationItinerary, DestinationRouteResult } from '../utils/destinations';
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

function formatTransferSummary(itin: DestinationItinerary): string {
  if (itin.legs.length === 1) {
    const leg = itin.legs[0];
    const stopsText = leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`;
    return `Direct · ${itin.totalMinutes} min · ${stopsText}`;
  }
  if (itin.legs.length === 2) {
    const [leg1, leg2] = itin.legs;
    const xferLabel =
      leg1.toStationId === leg2.fromStationId
        ? leg1.toStationName
        : `${leg1.toStationName} → ${leg2.fromStationName}`;
    const dirHint = leg1.routeId === leg2.routeId ? ` (to ${leg2.headsign})` : '';
    return `Transfer at ${xferLabel}${dirHint} · ${itin.totalMinutes} min`;
  }
  const names = itin.legs.slice(0, -1).map((l) => l.toStationName);
  return `Via ${names.join(', ')} · ${itin.totalMinutes} min`;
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
  const upcomingItins =
    route && route.kind === 'routes'
      ? route.itineraries.filter((it) => it.departTime >= nowSec - 25).slice(0, 4)
      : [];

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
            {route && (route.kind === 'routes' || route.kind === 'no_trains' || route.kind === 'walk_transfer') ? (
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
                {route.kind === 'routes' && !route.isClosestStation && (
                  <span className="dest-origin-note">Nearest active</span>
                )}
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
      ) : route.kind === 'no_trains' || upcomingItins.length === 0 ? (
        <div className="dest-card-empty">
          No upcoming trains to {destStation.name} in the current live feed.
        </div>
      ) : (
        <div className="dest-itin-list">
          {upcomingItins.map((itin) => {
            const firstLeg = itin.legs[0];
            const eta = formatMinutesAway(itin.departTime, nowMs);
            const isDirect = itin.legs.length === 1;
            return (
              <div
                key={`${firstLeg.tripId}-${itin.departTime}-${itin.arriveTime}`}
                className="dest-itin-row"
              >
                <div className="dest-itin-left">
                  <div className="dest-itin-bullets">
                    {itin.legs.map((leg, idx) => (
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
                    <div className="dest-itin-headsign">
                      {isDirect ? firstLeg.headsign : `Board to ${firstLeg.headsign}`}
                    </div>
                    <div className="dest-itin-sub">{formatTransferSummary(itin)}</div>
                  </div>
                </div>
                <div className="dest-itin-right">
                  <div className={`dest-itin-eta ${eta.imminent ? 'imminent' : ''}`}>
                    {eta.text}
                  </div>
                  <div className="dest-itin-arr">arr {formatClockTime(itin.arriveTime)}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {route && route.kind === 'routes' && route.directAlternative && (
        <button
          type="button"
          className="dest-alt-bar"
          onClick={() => onSelectStation(route.directAlternative!.station.id)}
        >
          <span className="dest-alt-left">
            <span className="dest-alt-tag">Direct option</span>
            <span className="dest-alt-bullets">
              {route.directAlternative.routeIds.slice(0, 3).map((rid) => (
                <RouteBullet key={rid} routeId={rid} size="sm" />
              ))}
            </span>
            <span className="dest-alt-text">
              from {route.directAlternative.station.name} (
              {Math.max(1, Math.round(route.directAlternative.distanceMiles * 20))}m walk)
            </span>
          </span>
          <span className="dest-alt-time">
            {formatMinutesAway(route.directAlternative.nextDepartTime, nowMs).text}
          </span>
        </button>
      )}
    </article>
  );
}
