import { useEffect, useState } from 'react';
import { Bookmark, Clock, MapPin, Navigation, Star, Trash2, X } from 'lucide-react';
import type {
  DestinationIcon,
  DestinationSchedule,
  PinnedLocation,
  SavedDestination,
  Station,
} from '../types';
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

export type FavoriteModalTarget =
  | { kind: 'station'; station: Station }
  | { kind: 'pin'; pin: PinnedLocation };

interface FavoriteModalProps {
  target: FavoriteModalTarget;
  isStationSaved: boolean;
  editingDestination: SavedDestination | null;
  onSetStationSaved: (stationId: string, saved: boolean) => void;
  onSaveDestination: (destination: SavedDestination) => void;
  onDeleteDestination: (id: string) => void;
  onClose: () => void;
}

export function FavoriteModal({
  target,
  isStationSaved,
  editingDestination,
  onSetStationSaved,
  onSaveDestination,
  onDeleteDestination,
  onClose,
}: FavoriteModalProps) {
  const isStation = target.kind === 'station';
  const station = isStation ? target.station : null;
  const pin = !isStation ? target.pin : null;

  const isEditingAny = Boolean(editingDestination || (isStation && isStationSaved));

  // For stations: allow toggling Save Station (bookmark) and/or Save Destination (scheduled).
  // When adding a brand-new favorite on a station, default Save Station ON for fast 1-tap saving.
  const [saveStation, setSaveStation] = useState<boolean>(() =>
    isStation ? (isEditingAny ? isStationSaved : true) : false
  );
  const [saveDestination, setSaveDestination] = useState<boolean>(() =>
    isStation ? Boolean(editingDestination) : true
  );

  const [label, setLabel] = useState(editingDestination?.label ?? '');
  const [icon, setIcon] = useState<DestinationIcon>(editingDestination?.icon ?? 'pin');
  const [schedule, setSchedule] = useState<DestinationSchedule>(() =>
    editingDestination
      ? { ...editingDestination.schedule, days: [...editingDestination.schedule.days] }
      : { ...SCHEDULE_PRESETS[0].schedule, days: [...SCHEDULE_PRESETS[0].schedule.days] }
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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
    if (!editingDestination && preset.defaultSchedule) {
      setSchedule({ ...preset.defaultSchedule, days: [...preset.defaultSchedule.days] });
    }
  };

  const destinationValid = label.trim().length > 0 && schedule.days.length > 0;
  const canSave = isStation
    ? saveDestination
      ? destinationValid
      : saveStation || isEditingAny
    : destinationValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;

    if (station) {
      if (saveStation !== isStationSaved) {
        onSetStationSaved(station.id, saveStation);
      }
      if (saveDestination) {
        onSaveDestination({
          id: editingDestination?.id ?? createDestinationId(),
          label: label.trim().slice(0, 32),
          icon,
          stationId: station.id,
          schedule: {
            days: WEEKDAY_ORDER.filter((d) => schedule.days.includes(d)),
            allDay: schedule.allDay,
            startTime: schedule.startTime || '09:00',
            endTime: schedule.endTime || '17:00',
          },
        });
      } else if (editingDestination) {
        onDeleteDestination(editingDestination.id);
      }
      onClose();
      return;
    }

    if (pin) {
      onSaveDestination({
        id: editingDestination?.id ?? createDestinationId(),
        label: label.trim().slice(0, 32),
        icon,
        stationId: '',
        pin,
        schedule: {
          days: WEEKDAY_ORDER.filter((d) => schedule.days.includes(d)),
          allDay: schedule.allDay,
          startTime: schedule.startTime || '09:00',
          endTime: schedule.endTime || '17:00',
        },
      });
      onClose();
    }
  };

  const overnight = isOvernightSchedule(schedule);

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal-dialog"
        id="favorite-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fav-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="fav-modal-title" className="modal-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Star size={16} fill={isEditingAny ? 'currentColor' : 'none'} />
            <span>{isEditingAny ? 'Edit favorite' : 'Add favorite'}</span>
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
            {/* Fixed Target Location (read-only — no changing target here) */}
            <div className="form-field">
              <span className="form-label">{station ? 'Station' : 'Location'}</span>
              {station ? (
                <div className="dest-picked-station">
                  <div className="dest-picked-info">
                    <div className="dest-picked-name">{station.name}</div>
                    <div className="dest-picker-borough" style={{ marginTop: 2 }}>
                      {station.borough}
                    </div>
                    <div className="station-card-bullets" style={{ marginTop: 5 }}>
                      {station.routes.map((r) => (
                        <RouteBullet key={r} routeId={r} size="sm" />
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="dest-picked-station">
                  <div className="dest-picked-info">
                    <div className="dest-picked-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <MapPin size={14} style={{ color: '#0062cf', flexShrink: 0 }} />
                      <span>{pin!.label}</span>
                    </div>
                    <div className="dest-picker-borough" style={{ marginTop: 3 }}>
                      Pinned location &middot; {pin!.lat.toFixed(4)}, {pin!.lon.toFixed(4)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Station Favorite Type Toggles (Save Station + Save Destination) */}
            {station && (
              <div className="fav-type-toggles">
                <label className={`fav-type-option ${saveStation ? 'active' : ''}`}>
                  <input
                    id="toggle-save-station"
                    type="checkbox"
                    checked={saveStation}
                    onChange={(e) => setSaveStation(e.target.checked)}
                  />
                  <span className="fav-type-icon" aria-hidden="true">
                    <Bookmark size={16} fill={saveStation ? 'currentColor' : 'none'} />
                  </span>
                  <span className="fav-type-copy">
                    <span className="fav-type-title">Save station</span>
                    <span className="fav-type-sub">
                      Pin under Saved Stations with live countdowns
                    </span>
                  </span>
                </label>

                <label className={`fav-type-option ${saveDestination ? 'active' : ''}`}>
                  <input
                    id="toggle-save-destination"
                    type="checkbox"
                    checked={saveDestination}
                    onChange={(e) => setSaveDestination(e.target.checked)}
                  />
                  <span className="fav-type-icon" aria-hidden="true">
                    <Navigation size={15} />
                  </span>
                  <span className="fav-type-copy">
                    <span className="fav-type-title">Save destination</span>
                    <span className="fav-type-sub">
                      Show live commute routes on a schedule
                    </span>
                  </span>
                </label>
              </div>
            )}

            {/* Destination Configuration (always shown for non-station pins; shown for stations when Save Destination is checked) */}
            {saveDestination && (
              <>
                <div className="form-field">
                  <label className="form-label" htmlFor="dest-label-input">
                    Destination label
                  </label>
                  <div className="preset-chip-row">
                    {LABEL_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className={`preset-chip ${
                          label.trim().toLowerCase() === preset.label.toLowerCase() ? 'active' : ''
                        }`}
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
                          startTime:
                            !e.target.checked &&
                            prev.startTime === '00:00' &&
                            prev.endTime === '23:59'
                              ? '09:00'
                              : prev.startTime,
                          endTime:
                            !e.target.checked &&
                            prev.startTime === '00:00' &&
                            prev.endTime === '23:59'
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
                            setSchedule((prev) => ({
                              ...prev,
                              startTime: e.target.value || '09:00',
                            }))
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
                            setSchedule((prev) => ({
                              ...prev,
                              endTime: e.target.value || '17:00',
                            }))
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
              </>
            )}
          </div>

          <div className="modal-footer">
            {!station && editingDestination ? (
              confirmDelete ? (
                <button
                  type="button"
                  id="btn-confirm-delete-destination"
                  className="btn-danger"
                  onClick={() => {
                    onDeleteDestination(editingDestination.id);
                    onClose();
                  }}
                >
                  <Trash2 size={14} />
                  <span>Confirm remove</span>
                </button>
              ) : (
                <button
                  type="button"
                  id="btn-delete-destination"
                  className="btn-ghost-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={14} />
                  <span>Remove</span>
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
                id="btn-save-favorite"
                type="submit"
                className="btn-primary"
                disabled={!canSave}
              >
                {isEditingAny ? 'Save changes' : 'Save favorite'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
