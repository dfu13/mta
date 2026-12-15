import { useEffect, useMemo, useState } from 'react';
import { Clock, MapPin, Search, Trash2, X } from 'lucide-react';
import type {
  DestinationIcon,
  DestinationSchedule,
  PinnedLocation,
  SavedDestination,
  Station,
} from '../types';
import { usePlaceSearch } from '../hooks/usePlaceSearch';
import {
  createDestinationId,
  formatScheduleSummary,
  isOvernightSchedule,
  LABEL_PRESETS,
  SCHEDULE_PRESETS,
  WEEKDAY_FULL,
  WEEKDAY_LETTER,
  WEEKDAY_ORDER,
} from '../utils/destinations';
import { DestinationIconGlyph } from './DestinationIconGlyph';
import { RouteBullet } from './RouteBullet';

const ICON_OPTIONS: Array<{ id: DestinationIcon; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'work', label: 'Work' },
  { id: 'gym', label: 'Gym' },
  { id: 'school', label: 'School' },
  { id: 'pin', label: 'Pin' },
];

interface DestinationModalProps {
  stations: Station[];
  stationById: Map<string, Station>;
  distanceByStation: Map<string, number>;
  editing: SavedDestination | null;
  initialStationId?: string | null;
  initialPin?: PinnedLocation | null;
  biasLocation?: { lat: number; lon: number } | null;
  onSave: (destination: SavedDestination) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}

export function DestinationModal({
  stations,
  stationById,
  distanceByStation,
  editing,
  initialStationId,
  initialPin,
  biasLocation,
  onSave,
  onDelete,
  onClose,
}: DestinationModalProps) {
  const [pinLocation, setPinLocation] = useState<PinnedLocation | null>(
    editing?.pin ?? initialPin ?? null
  );
  const [stationId, setStationId] = useState<string>(
    editing?.pin || initialPin ? '' : editing?.stationId ?? initialStationId ?? ''
  );
  const [pickingStation, setPickingStation] = useState<boolean>(
    !(editing?.pin || initialPin || editing?.stationId || initialStationId)
  );
  const [stationQuery, setStationQuery] = useState('');

  const [label, setLabel] = useState(editing?.label ?? '');
  const [icon, setIcon] = useState<DestinationIcon>(editing?.icon ?? 'pin');
  const [schedule, setSchedule] = useState<DestinationSchedule>(() =>
    editing
      ? { ...editing.schedule, days: [...editing.schedule.days] }
      : { ...SCHEDULE_PRESETS[0].schedule, days: [...SCHEDULE_PRESETS[0].schedule.days] }
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  const { results: placeResults, loading: placesLoading } = usePlaceSearch(stationQuery, {
    enabled: pickingStation,
    biasLat: biasLocation?.lat,
    biasLon: biasLocation?.lon,
    limit: 5,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const selectedStation = stationId ? stationById.get(stationId) ?? null : null;

  const filteredStations = useMemo(() => {
    const q = stationQuery.trim().toLowerCase();
    if (!q) {
      // Show closest stations if available, otherwise popular first slice
      if (distanceByStation.size > 0) {
        return [...stations]
          .sort((a, b) => (distanceByStation.get(a.id) ?? 999) - (distanceByStation.get(b.id) ?? 999))
          .slice(0, 8);
      }
      const featured = ['127', 'A31', 'G21', '635', 'D17', '631', '229', '235'];
      return featured
        .map((id) => stationById.get(id))
        .filter((s): s is Station => Boolean(s));
    }
    const tokens = q.split(/\s+/);
    return stations
      .filter((st) => {
        const hay = `${st.name} ${st.borough} ${st.routes.join(' ')}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      })
      .sort((a, b) => {
        const aExact = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bExact = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        return (distanceByStation.get(a.id) ?? 999) - (distanceByStation.get(b.id) ?? 999);
      })
      .slice(0, 8);
  }, [stationQuery, stations, stationById, distanceByStation]);

  const toggleDay = (day: number) => {
    setSchedule((prev) => {
      const has = prev.days.includes(day);
      const days = has ? prev.days.filter((d) => d !== day) : [...prev.days, day];
      return { ...prev, days };
    });
  };

  const applyLabelPreset = (preset: (typeof LABEL_PRESETS)[number]) => {
    setLabel(preset.label);
    setIcon(preset.icon);
    if (!editing && preset.defaultSchedule) {
      setSchedule({ ...preset.defaultSchedule, days: [...preset.defaultSchedule.days] });
    }
  };

  const hasTarget = Boolean(pinLocation || selectedStation);
  const canSave = hasTarget && label.trim().length > 0 && schedule.days.length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    const schedPayload = {
      days: WEEKDAY_ORDER.filter((d) => schedule.days.includes(d)),
      allDay: schedule.allDay,
      startTime: schedule.startTime || '09:00',
      endTime: schedule.endTime || '17:00',
    };
    if (pinLocation) {
      onSave({
        id: editing?.id ?? createDestinationId(),
        label: label.trim().slice(0, 32),
        icon,
        stationId: '',
        pin: pinLocation,
        schedule: schedPayload,
      });
      return;
    }
    if (!selectedStation) return;
    onSave({
      id: editing?.id ?? createDestinationId(),
      label: label.trim().slice(0, 32),
      icon,
      stationId: selectedStation.id,
      schedule: schedPayload,
    });
  };

  const overnight = isOvernightSchedule(schedule);

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dest-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="dest-modal-title" className="modal-title">
            {editing ? 'Edit destination' : 'Add destination'}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close dialog"
          >
            <X size={16} />
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="modal-body">
          {/* 1. Target Selection (Pinned location OR Subway station) */}
          <div className="form-field">
            <label className="form-label" htmlFor="dest-station-search">
              {pinLocation && !pickingStation ? 'Pinned destination' : 'Destination'}
            </label>

            {pinLocation && !pickingStation ? (
              <div className="dest-picked-station">
                <div className="dest-picked-info">
                  <div className="dest-picked-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <MapPin size={14} style={{ color: '#0062cf', flexShrink: 0 }} />
                    <span>{pinLocation.label}</span>
                  </div>
                  <div className="dest-picker-borough" style={{ marginTop: 3 }}>
                    Pinned map spot &middot; {pinLocation.lat.toFixed(4)}, {pinLocation.lon.toFixed(4)}
                  </div>
                </div>
                <button
                  type="button"
                  className="section-action"
                  onClick={() => {
                    setPickingStation(true);
                    setStationQuery('');
                  }}
                >
                  Change
                </button>
              </div>
            ) : selectedStation && !pickingStation ? (
              <div className="dest-picked-station">
                <div className="dest-picked-info">
                  <div className="dest-picked-name">{selectedStation.name}</div>
                  <div className="station-card-bullets" style={{ marginTop: 4 }}>
                    {selectedStation.routes.map((r) => (
                      <RouteBullet key={r} routeId={r} size="sm" />
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  className="section-action"
                  onClick={() => {
                    setPickingStation(true);
                    setStationQuery('');
                  }}
                >
                  Change
                </button>
              </div>
            ) : (
              <div className="dest-station-picker">
                <div className="dest-picker-input-wrap">
                  <Search size={15} className="search-icon" />
                  <input
                    id="dest-station-search"
                    type="text"
                    className="form-input with-icon"
                    placeholder="Search station, address, or place (e.g. 350 5th Ave, Chelsea Market)..."
                    value={stationQuery}
                    onChange={(e) => setStationQuery(e.target.value)}
                    autoComplete="off"
                    autoFocus={!selectedStation && !pinLocation}
                  />
                  {(selectedStation || pinLocation) && (
                    <button
                      type="button"
                      className="search-clear"
                      onClick={() => setPickingStation(false)}
                      aria-label="Keep current target"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="dest-picker-results" role="listbox" aria-label="Matching stations and places">
                  {stationQuery.trim().length >= 2 && (placesLoading || placeResults.length > 0) && (
                    <>
                      <div className="search-section-label">
                        Addresses &amp; Places{placesLoading ? ' · Searching…' : ''}
                      </div>
                      {placeResults.map((place) => (
                        <button
                          key={place.id}
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="dest-picker-row"
                          onClick={() => {
                            setPinLocation({ lat: place.lat, lon: place.lon, label: place.name });
                            setStationId('');
                            if (!label.trim()) {
                              setLabel(place.name.slice(0, 32));
                            }
                            setPickingStation(false);
                            setStationQuery('');
                          }}
                        >
                          <div className="place-result-left">
                            <span className="place-result-icon" aria-hidden="true">
                              <MapPin size={13} />
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div className="dest-picker-name">{place.name}</div>
                              <div className="dest-picker-borough">{place.subtitle}</div>
                            </div>
                          </div>
                          {place.category && (
                            <span className="place-result-cat">{place.category}</span>
                          )}
                        </button>
                      ))}
                    </>
                  )}

                  {filteredStations.length > 0 && (
                    <>
                      {stationQuery.trim().length >= 2 && (
                        <div className="search-section-label">Subway &amp; PATH Stations</div>
                      )}
                      {filteredStations.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          role="option"
                          aria-selected={st.id === stationId}
                          className={`dest-picker-row ${st.id === stationId ? 'selected' : ''}`}
                          onClick={() => {
                            setPinLocation(null);
                            setStationId(st.id);
                            setPickingStation(false);
                            setStationQuery('');
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div className="dest-picker-name">{st.name}</div>
                            <div className="dest-picker-borough">{st.borough}</div>
                          </div>
                          <div className="station-card-bullets" style={{ justifyContent: 'flex-end' }}>
                            {st.routes.slice(0, 6).map((r) => (
                              <RouteBullet key={r} routeId={r} size="sm" />
                            ))}
                          </div>
                        </button>
                      ))}
                    </>
                  )}

                  {filteredStations.length === 0 && !placesLoading && placeResults.length === 0 && (
                    <div className="dest-picker-empty">No stations or places found</div>
                  )}
                </div>
                <div className="dest-pin-tip">
                  <MapPin size={12} />
                  <span>Tip: You can also press &amp; hold anywhere on the map to drop a pin.</span>
                </div>
              </div>
            )}
          </div>

          {/* 2. Label & Icon */}
          <div className="form-field">
            <label className="form-label" htmlFor="dest-label-input">
              Label
            </label>
            <div className="preset-chip-row">
              {LABEL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={`preset-chip ${label.trim().toLowerCase() === preset.label.toLowerCase() ? 'active' : ''}`}
                  onClick={() => applyLabelPreset(preset)}
                >
                  <DestinationIconGlyph icon={preset.icon} size={13} />
                  <span>{preset.label}</span>
                </button>
              ))}
            </div>
            <div className="dest-label-row">
              <input
                id="dest-label-input"
                type="text"
                className="form-input"
                placeholder="e.g. Home, Work, Gym..."
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={32}
                required
              />
              <div className="dest-icon-picker" role="group" aria-label="Choose icon">
                {ICON_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dest-icon-option ${icon === opt.id ? 'active' : ''}`}
                    onClick={() => setIcon(opt.id)}
                    aria-label={opt.label}
                    aria-pressed={icon === opt.id}
                    title={opt.label}
                  >
                    <DestinationIconGlyph icon={opt.id} size={15} />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 3. Schedule */}
          <div className="form-field">
            <div className="form-label-row">
              <span className="form-label">Show during schedule</span>
              <span className="form-hint">NYC time (ET)</span>
            </div>

            <div className="preset-chip-row">
              {SCHEDULE_PRESETS.map((preset) => {
                const sameDays =
                  preset.schedule.days.length === schedule.days.length &&
                  preset.schedule.days.every((d) => schedule.days.includes(d));
                const sameTime =
                  (preset.schedule.allDay && schedule.allDay) ||
                  (!preset.schedule.allDay &&
                    !schedule.allDay &&
                    preset.schedule.startTime === schedule.startTime &&
                    preset.schedule.endTime === schedule.endTime);
                const isActive = sameDays && sameTime;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`preset-chip ${isActive ? 'active' : ''}`}
                    onClick={() =>
                      setSchedule({ ...preset.schedule, days: [...preset.schedule.days] })
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="weekday-grid" role="group" aria-label="Days of the week">
              {WEEKDAY_ORDER.map((day) => {
                const active = schedule.days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    className={`weekday-btn ${active ? 'active' : ''}`}
                    onClick={() => toggleDay(day)}
                    aria-label={WEEKDAY_FULL[day]}
                    aria-pressed={active}
                  >
                    {WEEKDAY_LETTER[day]}
                  </button>
                );
              })}
            </div>

            <label className="allday-toggle">
              <input
                type="checkbox"
                checked={schedule.allDay}
                onChange={(e) =>
                  setSchedule((prev) => ({
                    ...prev,
                    allDay: e.target.checked,
                    startTime: !e.target.checked && prev.startTime === '00:00' && prev.endTime === '23:59'
                      ? '09:00'
                      : prev.startTime,
                    endTime: !e.target.checked && prev.startTime === '00:00' && prev.endTime === '23:59'
                      ? '17:00'
                      : prev.endTime,
                  }))
                }
              />
              <span>All day (24 hours)</span>
            </label>

            {!schedule.allDay && (
              <div className="time-range-row">
                <div className="time-field">
                  <label className="time-field-label" htmlFor="dest-start-time">
                    From
                  </label>
                  <input
                    id="dest-start-time"
                    type="time"
                    className="form-input time-input"
                    value={schedule.startTime}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, startTime: e.target.value || '09:00' }))
                    }
                  />
                </div>
                <span className="time-range-dash" aria-hidden="true">
                  &ndash;
                </span>
                <div className="time-field">
                  <label className="time-field-label" htmlFor="dest-end-time">
                    To
                  </label>
                  <input
                    id="dest-end-time"
                    type="time"
                    className="form-input time-input"
                    value={schedule.endTime}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, endTime: e.target.value || '17:00' }))
                    }
                  />
                </div>
              </div>
            )}

            <div className="schedule-preview">
              <Clock size={13} aria-hidden="true" />
              <span>
                {formatScheduleSummary(schedule)}
                {overnight ? ' (overnight)' : ''}
              </span>
            </div>
          </div>
          </div>

          <div className="modal-footer">
            {editing && onDelete ? (
              confirmDelete ? (
                <button
                  type="button"
                  id="btn-confirm-delete-destination"
                  className="btn-danger"
                  onClick={() => onDelete(editing.id)}
                >
                  <Trash2 size={14} />
                  <span>Confirm delete</span>
                </button>
              ) : (
                <button
                  type="button"
                  id="btn-delete-destination"
                  className="btn-ghost-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={14} />
                  <span>Delete</span>
                </button>
              )
            ) : (
              <span />
            )}

            <div className="modal-footer-right">
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button
                id="btn-save-destination"
                type="submit"
                className="btn-primary"
                disabled={!canSave}
              >
                {editing ? 'Save changes' : 'Save destination'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
