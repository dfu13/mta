import { X } from 'lucide-react';
import type { LiveTrain } from '../types';
import { RouteBullet } from './RouteBullet';
import { formatClockTime, formatMinutesAway } from '../utils/transit';

interface TrainInspectorProps {
  train: LiveTrain;
  nowMs: number;
  raisedForNavBar?: boolean;
  onClose: () => void;
  onSelectStation: (stationId: string) => void;
}

export function TrainInspector({
  train,
  nowMs,
  raisedForNavBar = false,
  onClose,
  onSelectStation,
}: TrainInspectorProps) {
  const statusText =
    train.status === 'STOPPED_AT'
      ? `At ${train.nextStationName}`
      : train.status === 'INCOMING_AT'
        ? `Approaching ${train.nextStationName}`
        : `In transit to ${train.nextStationName}`;

  return (
    <aside
      className={`train-inspector ${raisedForNavBar ? 'with-nav-collapsed' : ''}`}
      id="train-inspector-card"
      aria-label="Selected train details"
    >
      <div className="train-inspector-head">
        <div className="train-inspector-title">
          <RouteBullet routeId={train.routeId} size="lg" />
          <div style={{ minWidth: 0 }}>
            <div className="train-inspector-dest">{train.destination}</div>
            <div className="train-inspector-sub">
              {train.routeId.startsWith('PATH')
                ? train.direction === 'N'
                  ? 'To New York'
                  : 'To New Jersey'
                : train.direction === 'N'
                  ? 'Northbound'
                  : 'Southbound'}{' '}
              &middot; {statusText}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close train details"
        >
          <X size={15} />
        </button>
      </div>

      <div className="train-stops-list">
        <div className="section-label" style={{ padding: '2px 8px 4px' }}>
          Next Stops (Click for arrivals)
        </div>
        {train.upcomingStops.map((stop) => {
          const eta = formatMinutesAway(stop.arrivalTime, nowMs);
          return (
            <button
              key={`${stop.stationId}-${stop.arrivalTime}`}
              type="button"
              className="train-stop-row"
              onClick={() => {
                onClose();
                onSelectStation(stop.stationId);
              }}
            >
              <span className="train-stop-name">
                <span className="train-stop-dot" />
                <span>{stop.name}</span>
              </span>
              <span className={`mini-arrival-time ${eta.imminent ? 'imminent' : ''}`}>
                {eta.text}{' '}
                <span style={{ fontWeight: 500, color: 'var(--ink-muted)', fontSize: 11 }}>
                  ({formatClockTime(stop.arrivalTime)})
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
