import { Bookmark } from 'lucide-react';
import type { ArrivalItem, Station, WalkEstimate } from '../types';
import { RouteBullet } from './RouteBullet';
import { formatDistance, formatMinutesAway } from '../utils/transit';

interface StationCardProps {
  station: Station;
  nextArrivals: ArrivalItem[];
  walkEstimate?: WalkEstimate | null;
  distanceMiles?: number | null;
  isFavorite: boolean;
  destinationLabels?: string[];
  nowMs: number;
  onSelect: (stationId: string) => void;
  onToggleFavorite: (stationId: string) => void;
}

export function StationCard({
  station,
  nextArrivals,
  walkEstimate,
  distanceMiles,
  isFavorite,
  destinationLabels,
  nowMs,
  onSelect,
  onToggleFavorite,
}: StationCardProps) {
  const nowSec = Math.floor(nowMs / 1000);
  const upcoming = nextArrivals.filter((a) => a.arrivalTime >= nowSec - 25).slice(0, 3);
  const effMiles = walkEstimate ? walkEstimate.distanceMiles : distanceMiles ?? null;
  const effWalkSec = walkEstimate?.durationSec;

  return (
    <div
      className="station-card"
      role="button"
      tabIndex={0}
      onClick={() => onSelect(station.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(station.id);
        }
      }}
    >
      <div className="station-card-top">
        <div className="station-card-info">
          <div className="station-card-name-row">
            <span className="station-card-name">{station.name}</span>
            {destinationLabels && destinationLabels.map((lbl) => (
              <span key={lbl} className="dest-inline-tag">
                {lbl}
              </span>
            ))}
          </div>
          <div className="station-card-meta">
            <span>{station.borough}</span>
            {effMiles !== null && effMiles <= 40 && (
              <>
                <span>&middot;</span>
                <span>{formatDistance(effMiles, effWalkSec)}</span>
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          className={`fav-star-btn ${isFavorite ? 'is-fav' : ''}`}
          aria-label={isFavorite ? `Remove ${station.name} from saved stations` : `Save ${station.name}`}
          aria-pressed={isFavorite}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(station.id);
          }}
        >
          <Bookmark size={16} fill={isFavorite ? 'currentColor' : 'none'} />
        </button>
      </div>

      <div className="station-card-bullets">
        {station.routes.map((rid) => (
          <RouteBullet key={rid} routeId={rid} size="sm" />
        ))}
      </div>

      {upcoming.length > 0 && (
        <div className="mini-arrivals">
          {upcoming.map((arr) => {
            const eta = formatMinutesAway(arr.arrivalTime, nowMs);
            return (
              <div key={`${arr.tripId}-${arr.direction}`} className="mini-arrival-row">
                <div className="mini-arrival-left">
                  <RouteBullet routeId={arr.routeId} size="sm" />
                  <span className="mini-arrival-dest">{arr.destination}</span>
                </div>
                <span className={`mini-arrival-time ${eta.imminent ? 'imminent' : ''}`}>
                  {eta.text}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
