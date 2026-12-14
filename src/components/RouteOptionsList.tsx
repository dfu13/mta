import { ChevronRight, Footprints } from 'lucide-react';
import type { Station } from '../types';
import {
  NEARBY_WALK_MAX_MINUTES,
  type DestinationItinerary,
  type DestinationOption,
  type DestinationRouteResult,
} from '../utils/destinations';
import { formatClockTime, formatMinutesAway } from '../utils/transit';
import { RouteBullet } from './RouteBullet';

export function formatTransferSummary(
  itin: DestinationItinerary & { alightStation?: Station; finalWalkMinutes?: number },
  compact = false
): string {
  const durText = `${itin.connectionTiming ? '~' : ''}${itin.totalMinutes} min`;
  const egressSuffix =
    itin.alightStation && itin.finalWalkMinutes
      ? ` · exit ${itin.alightStation.name} + ${itin.finalWalkMinutes}m walk`
      : '';
  if (itin.legs.length === 1) {
    const leg = itin.legs[0];
    const stopsText = leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`;
    if (egressSuffix) {
      return compact ? `Direct${egressSuffix}` : `Direct · ${durText}${egressSuffix}`;
    }
    return compact ? `Direct · ${stopsText}` : `Direct · ${durText} · ${stopsText}`;
  }
  if (itin.legs.length === 2) {
    const [leg1, leg2] = itin.legs;
    const xferLabel =
      leg1.toStationId === leg2.fromStationId
        ? leg1.toStationName
        : `${leg1.toStationName} → ${leg2.fromStationName}`;
    const dirHint = leg1.routeId === leg2.routeId ? ` (to ${leg2.headsign})` : '';
    return compact
      ? `via ${xferLabel}${dirHint}${egressSuffix}`
      : `Transfer at ${xferLabel}${dirHint} · ${durText}${egressSuffix}`;
  }
  const names = itin.legs.slice(0, -1).map((l) => l.toStationName);
  return compact
    ? `via ${names.join(', ')}${egressSuffix}`
    : `Via ${names.join(', ')} · ${durText}${egressSuffix}`;
}

function arrivalTooltip(timing?: 'scheduled' | 'estimated'): string | undefined {
  if (timing === 'scheduled') {
    return 'Connecting PATH time from published schedule (not yet in live feed)';
  }
  if (timing === 'estimated') {
    return 'Connecting PATH arrival estimated from current headway';
  }
  return undefined;
}

export function getUpcomingRouteOptions(
  route: DestinationRouteResult | null,
  nowMs: number,
  maxOptions = 6
): DestinationOption[] {
  if (!route || route.kind !== 'routes') return [];
  const nowSec = Math.floor(nowMs / 1000);
  return route.options.filter((opt) => opt.departTime >= nowSec - 25).slice(0, maxOptions);
}

interface RouteOptionsListProps {
  route: DestinationRouteResult | null;
  destStation: Station;
  nowMs: number;
  maxOptions?: number;
  onSelectStation: (stationId: string) => void;
  onSelectOption?: (option: DestinationOption) => void;
}

export function RouteOptionsList({
  route,
  destStation,
  nowMs,
  maxOptions = 6,
  onSelectStation,
  onSelectOption,
}: RouteOptionsListProps) {
  if (!route) {
    return <div className="dest-card-empty">Finding live trains&hellip;</div>;
  }

  if (route.kind === 'walk_transfer') {
    return (
      <div className="dest-card-walk">
        <Footprints size={15} aria-hidden="true" />
        <span>
          Connected to <strong>{route.originStation.name}</strong> &mdash; ~{route.walkMinutes} min
          walk, no train needed.
        </span>
      </div>
    );
  }

  const upcomingOptions = getUpcomingRouteOptions(route, nowMs, maxOptions);
  if (route.kind !== 'routes' || upcomingOptions.length === 0) {
    return (
      <div className="dest-card-empty">
        No upcoming trains to {destStation.name} within a {NEARBY_WALK_MAX_MINUTES}-min walk.
      </div>
    );
  }

  const hasMultipleOrigins = new Set(upcomingOptions.map((o) => o.originStation.id)).size > 1;

  return (
    <div className="dest-itin-list">
      {upcomingOptions.map((opt) => {
        const firstLeg = opt.legs[0];
        const eta = formatMinutesAway(opt.departTime, nowMs);
        const isDirect = opt.legs.length === 1;
        const subline = hasMultipleOrigins
          ? `To ${firstLeg.headsign} · ${formatTransferSummary(opt, true)}`
          : formatTransferSummary(opt, false);
        const rowContent = (
          <>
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
                    {onSelectOption ? (
                      <span className="dest-itin-headsign">{opt.originStation.name}</span>
                    ) : (
                      <button
                        type="button"
                        className="dest-itin-origin-btn"
                        onClick={() => onSelectStation(opt.originStation.id)}
                        title={`Open ${opt.originStation.name} departures`}
                      >
                        {opt.originStation.name}
                      </button>
                    )}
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
            <div className="dest-itin-right-group">
              <div className="dest-itin-right">
                <div className={`dest-itin-eta ${eta.imminent ? 'imminent' : ''}`}>
                  {eta.text}
                </div>
                <div className="dest-itin-arr" title={arrivalTooltip(opt.connectionTiming)}>
                  {opt.connectionTiming ? '~arr' : 'arr'} {formatClockTime(opt.arriveTime)}
                </div>
              </div>
              {onSelectOption && (
                <ChevronRight
                  size={15}
                  className="dest-itin-nav-chevron"
                  aria-hidden="true"
                />
              )}
            </div>
          </>
        );
        const key = `${opt.originStation.id}-${firstLeg.tripId}-${opt.departTime}-${opt.arriveTime}`;
        return onSelectOption ? (
          <button
            key={key}
            type="button"
            className="dest-itin-row clickable"
            onClick={() => onSelectOption(opt)}
            title={`View step-by-step directions to ${destStation.name}`}
          >
            {rowContent}
          </button>
        ) : (
          <div key={key} className="dest-itin-row">
            {rowContent}
          </div>
        );
      })}
    </div>
  );
}
