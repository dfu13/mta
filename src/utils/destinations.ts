import type {
  DestinationIcon,
  DestinationSchedule,
  LiveTripSchedule,
  ParentStop,
  PinnedLocation,
  SavedDestination,
  Station,
  TripTiming,
  WalkEstimate,
} from '../types';
import { haversineMiles } from './transit';

export const DESTINATIONS_STORAGE_KEY = 'mta_davidrayfu_destinations_v1';

/** Monday-first display order using JS weekday indices (0 = Sun .. 6 = Sat). */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const WEEKDAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
export const WEEKDAY_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const VALID_ICONS: ReadonlySet<DestinationIcon> = new Set([
  'home',
  'work',
  'gym',
  'school',
  'pin',
]);

export const SCHEDULE_PRESETS: Array<{
  id: string;
  label: string;
  schedule: DestinationSchedule;
}> = [
  {
    id: 'always',
    label: '24/7',
    schedule: { days: [1, 2, 3, 4, 5, 6, 0], allDay: true, startTime: '00:00', endTime: '23:59' },
  },
  {
    id: 'weekdays-9-5',
    label: 'Weekdays 9–5',
    schedule: { days: [1, 2, 3, 4, 5], allDay: false, startTime: '09:00', endTime: '17:00' },
  },
  {
    id: 'weekdays-pm',
    label: 'Weekdays 6–11 PM',
    schedule: { days: [1, 2, 3, 4, 5], allDay: false, startTime: '18:00', endTime: '23:00' },
  },
  {
    id: 'weekends',
    label: 'Weekends',
    schedule: { days: [6, 0], allDay: true, startTime: '00:00', endTime: '23:59' },
  },
];

export const LABEL_PRESETS: Array<{
  label: string;
  icon: DestinationIcon;
  defaultSchedule?: DestinationSchedule;
}> = [
  { label: 'Home', icon: 'home', defaultSchedule: SCHEDULE_PRESETS[0].schedule },
  { label: 'Work', icon: 'work', defaultSchedule: SCHEDULE_PRESETS[1].schedule },
  { label: 'Gym', icon: 'gym' },
  { label: 'School', icon: 'school' },
];

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function loadDestinations(): SavedDestination[] {
  try {
    const raw = window.localStorage.getItem(DESTINATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: SavedDestination[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' && item.id ? item.id : null;
      const label = typeof item.label === 'string' ? item.label.trim() : '';
      const stationId = typeof item.stationId === 'string' ? item.stationId.trim() : '';
      let pin: PinnedLocation | undefined;
      if (
        item.pin &&
        typeof item.pin === 'object' &&
        typeof item.pin.lat === 'number' &&
        Number.isFinite(item.pin.lat) &&
        typeof item.pin.lon === 'number' &&
        Number.isFinite(item.pin.lon)
      ) {
        pin = {
          lat: item.pin.lat,
          lon: item.pin.lon,
          label:
            typeof item.pin.label === 'string' && item.pin.label.trim()
              ? item.pin.label.trim().slice(0, 64)
              : `${item.pin.lat.toFixed(4)}, ${item.pin.lon.toFixed(4)}`,
        };
      }
      const icon: DestinationIcon = VALID_ICONS.has(item.icon) ? item.icon : 'pin';
      const sched = item.schedule;
      if (!id || !label || (!stationId && !pin) || !sched || typeof sched !== 'object') continue;
      const days: number[] = Array.isArray(sched.days)
        ? Array.from(
            new Set<number>(
              sched.days.filter(
                (d: unknown): d is number =>
                  typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6
              )
            )
          )
        : [];
      const allDay = Boolean(sched.allDay);
      const startTime =
        typeof sched.startTime === 'string' && TIME_RE.test(sched.startTime)
          ? sched.startTime
          : '09:00';
      const endTime =
        typeof sched.endTime === 'string' && TIME_RE.test(sched.endTime)
          ? sched.endTime
          : '17:00';
      result.push({
        id,
        label: label.slice(0, 32),
        icon,
        stationId: pin ? '' : stationId,
        ...(pin ? { pin } : {}),
        schedule: { days, allDay, startTime, endTime },
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function saveDestinations(list: SavedDestination[]): void {
  try {
    window.localStorage.setItem(DESTINATIONS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function createDestinationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `dest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const nycPartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getNycDayAndMinutes(nowMs: number): { day: number; minutes: number } {
  const parts = nycPartsFormatter.formatToParts(new Date(nowMs));
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'weekday') day = WEEKDAY_MAP[p.value] ?? 0;
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  return { day, minutes: hour * 60 + minute };
}

export function parseTimeMinutes(hhmm: string): number {
  const m = TIME_RE.exec(hhmm);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isOvernightSchedule(schedule: DestinationSchedule): boolean {
  if (schedule.allDay) return false;
  return parseTimeMinutes(schedule.endTime) < parseTimeMinutes(schedule.startTime);
}

export function isDestinationActive(schedule: DestinationSchedule, nowMs: number): boolean {
  if (schedule.days.length === 0) return false;
  const { day, minutes } = getNycDayAndMinutes(nowMs);
  if (schedule.allDay) return schedule.days.includes(day);

  const start = parseTimeMinutes(schedule.startTime);
  const end = parseTimeMinutes(schedule.endTime);
  if (start === end) return schedule.days.includes(day);

  if (start < end) {
    return schedule.days.includes(day) && minutes >= start && minutes < end;
  }

  // Overnight window (e.g. 22:00–02:00): active late on enabled day, or early next day
  const prevDay = (day + 6) % 7;
  return (
    (schedule.days.includes(day) && minutes >= start) ||
    (schedule.days.includes(prevDay) && minutes < end)
  );
}

export function formatTime12h(hhmm: string): string {
  const total = parseTimeMinutes(hhmm);
  const h24 = Math.floor(total / 60) % 24;
  const min = total % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return min === 0 ? `${h12} ${period}` : `${h12}:${String(min).padStart(2, '0')} ${period}`;
}

export function formatScheduleSummary(schedule: DestinationSchedule): string {
  const daySet = new Set(schedule.days);
  if (daySet.size === 0) return 'Paused (no days)';

  const isAllDays = daySet.size === 7;
  const isWeekdays =
    daySet.size === 5 && [1, 2, 3, 4, 5].every((d) => daySet.has(d));
  const isWeekends = daySet.size === 2 && daySet.has(6) && daySet.has(0);

  let dayLabel: string;
  if (isAllDays) dayLabel = 'Every day';
  else if (isWeekdays) dayLabel = 'Weekdays';
  else if (isWeekends) dayLabel = 'Weekends';
  else dayLabel = WEEKDAY_ORDER.filter((d) => daySet.has(d)).map((d) => WEEKDAY_SHORT[d]).join(', ');

  if (schedule.allDay || parseTimeMinutes(schedule.startTime) === parseTimeMinutes(schedule.endTime)) {
    return isAllDays ? 'Every day · 24/7' : `${dayLabel} · All day`;
  }

  return `${dayLabel} · ${formatTime12h(schedule.startTime)}–${formatTime12h(schedule.endTime)}`;
}

export function formatNextActiveLabel(schedule: DestinationSchedule, nowMs: number): string {
  if (schedule.days.length === 0) return 'Paused';
  const { day, minutes } = getNycDayAndMinutes(nowMs);
  const start = parseTimeMinutes(schedule.startTime);
  const isAllDay = schedule.allDay || start === parseTimeMinutes(schedule.endTime);

  if (!isAllDay && schedule.days.includes(day) && minutes < start) {
    return `Active at ${formatTime12h(schedule.startTime)}`;
  }

  for (let offset = 1; offset <= 7; offset++) {
    const candidate = (day + offset) % 7;
    if (schedule.days.includes(candidate)) {
      const dayText = offset === 1 ? 'Tomorrow' : WEEKDAY_SHORT[candidate];
      return isAllDay ? `Active ${dayText}` : `Active ${dayText} ${formatTime12h(schedule.startTime)}`;
    }
  }
  return 'Paused';
}

/* ========================================================
   LIVE REAL-TIME TRANSIT ROUTING (0, 1, or 2 transfers)
   ======================================================== */

const MIN_IN_STATION_TRANSFER_SEC = 120; // 2 min within a station complex
const MIN_OUT_OF_SYSTEM_TRANSFER_SEC = 240; // 4 min floor (stairs + exiting/entering turnstiles)
const OUT_OF_SYSTEM_GATE_BUFFER_SEC = 180; // 3 min overhead for stairs & faregates on top of walk
const MAX_TRANSFER_WAIT_SEC = 2400; // 40 min max wait (covers late-night MTA and PATH headways)
const MAX_ORIGIN_CANDIDATES = 48;
const DIRECT_PREFER_HORIZON_SEC = 1500; // 25 min: if a direct train leaves soon, prefer it
export const NEARBY_WALK_MAX_MINUTES = 10;
const NEARBY_WALK_MAX_SEC = NEARBY_WALK_MAX_MINUTES * 60;
const WALK_MINUTES_PER_MILE = 20; // ~3 mph actual walked pace
const FALLBACK_GRID_MULTIPLIER = 1.25;
const WALK_GRACE_SEC = 60; // 1-min brisk-walk / GPS-jitter buffer
const MAX_MULTI_ORIGIN_OPTIONS = 6;
const FALLBACK_ORIGIN_MAX_SEC = 35 * 60; // 35-min street-walk cap for sparse outer-borough fallbacks

function minPlatformDistanceMiles(a: Station, b: Station): number {
  const pa = a.platforms.length > 0 ? a.platforms : [{ lat: a.lat, lon: a.lon }];
  const pb = b.platforms.length > 0 ? b.platforms : [{ lat: b.lat, lon: b.lon }];
  let best = Number.POSITIVE_INFINITY;
  for (const p1 of pa) {
    for (const p2 of pb) {
      const d = haversineMiles(p1.lat, p1.lon, p2.lat, p2.lon);
      if (d < best) best = d;
    }
  }
  return best;
}

function lookupPrecomputedTransferSec(
  fromId: string,
  toId: string,
  transferWalkSec?: Record<string, number>
): number | undefined {
  if (!transferWalkSec) return undefined;
  const key = fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
  return transferWalkSec[key];
}

/** Minimum transfer time (seconds) between two stations, using precomputed street-grid walk + gates (or underground passage). */
export function getTransferSeconds(
  from: Station | undefined,
  to: Station | undefined,
  transferWalkSec?: Record<string, number>
): number {
  if (!from || !to || from.id === to.id) return MIN_IN_STATION_TRANSFER_SEC;
  const isFreeUnderground = Boolean(from.inSystemTransfers?.includes(to.id));
  const precomputed = lookupPrecomputedTransferSec(from.id, to.id, transferWalkSec);
  const walkSec =
    precomputed !== undefined
      ? precomputed
      : minPlatformDistanceMiles(from, to) * FALLBACK_GRID_MULTIPLIER * WALK_MINUTES_PER_MILE * 60;
  if (isFreeUnderground) {
    // Free underground passageway (no exiting/re-entering faregates)
    const rounded = Math.round((walkSec + 60) / 60) * 60;
    return Math.max(MIN_IN_STATION_TRANSFER_SEC, rounded);
  }
  const rounded = Math.round((walkSec + OUT_OF_SYSTEM_GATE_BUFFER_SEC) / 60) * 60;
  return Math.max(MIN_OUT_OF_SYSTEM_TRANSFER_SEC, rounded);
}

/** Rounded walk-plus-gate transfer estimate in minutes for display. */
export function getTransferWalkMinutes(
  from: Station,
  to: Station,
  transferWalkSec?: Record<string, number>
): number {
  return Math.round(getTransferSeconds(from, to, transferWalkSec) / 60);
}

/**
 * Minimum transfer time (seconds) between two platforms inside the SAME merged station complex,
 * factoring in the actual underground passageway walking distance (e.g. A27 Port Authority ->
 * 725 Times Sq 7 is 267m ~ 5.5 min, whereas 127 -> 725 is 26m = 2 min).
 */
export function getInComplexTransferSeconds(
  fromParentId: string | undefined,
  toParentId: string | undefined,
  stopsById?: Record<string, ParentStop>
): number {
  if (!fromParentId || !toParentId || fromParentId === toParentId || !stopsById) {
    return MIN_IN_STATION_TRANSFER_SEC;
  }
  const p1 = stopsById[fromParentId];
  const p2 = stopsById[toParentId];
  if (!p1 || !p2) return MIN_IN_STATION_TRANSFER_SEC;
  const straightMiles = haversineMiles(p1.lat, p1.lon, p2.lat, p2.lon);
  if (straightMiles < 0.025) {
    // < ~40m (adjacent / cross-platform / stacked levels)
    return MIN_IN_STATION_TRANSFER_SEC;
  }
  const walkSec = straightMiles * FALLBACK_GRID_MULTIPLIER * WALK_MINUTES_PER_MILE * 60;
  const total = Math.round((walkSec + 75) / 30) * 30;
  return Math.max(MIN_IN_STATION_TRANSFER_SEC, total);
}

interface TripStopRef {
  tripIdx: number;
  stopIdx: number;
  parentStopId?: string;
  arrTime: number;
  depTime: number;
}

export interface LiveTripIndex {
  trips: LiveTripSchedule[];
  byStation: Map<string, TripStopRef[]>;
}

export function buildTripIndex(trips: LiveTripSchedule[]): LiveTripIndex {
  const byStation = new Map<string, TripStopRef[]>();
  for (let tIdx = 0; tIdx < trips.length; tIdx++) {
    const stops = trips[tIdx].stops;
    for (let sIdx = 0; sIdx < stops.length; sIdx++) {
      const st = stops[sIdx];
      let list = byStation.get(st.stationId);
      if (!list) {
        list = [];
        byStation.set(st.stationId, list);
      }
      list.push({
        tripIdx: tIdx,
        stopIdx: sIdx,
        parentStopId: st.parentStopId,
        arrTime: st.arrTime,
        depTime: st.depTime,
      });
    }
  }
  for (const list of byStation.values()) {
    list.sort((a, b) => a.depTime - b.depTime);
  }
  return { trips, byStation };
}

export interface RouteLegStop {
  stationId: string;
  parentStopId?: string;
  stationName: string;
  arrivalTime: number;
  departureTime: number;
}

export interface RouteLeg {
  tripId: string;
  routeId: string;
  headsign: string;
  fromStationId: string;
  fromParentStopId?: string;
  fromStationName: string;
  toStationId: string;
  toParentStopId?: string;
  toStationName: string;
  departTime: number;
  arriveTime: number;
  stopCount: number;
  stops: RouteLegStop[];
  timing?: TripTiming;
}

export interface DestinationItinerary {
  legs: RouteLeg[];
  transferStationIds: string[];
  outOfSystemTransfer: boolean;
  departTime: number;
  arriveTime: number;
  totalMinutes: number;
  /** Worst non-live timing across legs ('scheduled' or 'estimated'); omitted when all legs are live. */
  connectionTiming?: 'scheduled' | 'estimated';
}

export interface DestinationOption extends DestinationItinerary {
  originStation: Station;
  originDistanceMiles: number;
  originWalkSec: number;
  walkMinutes: number;
  /** Present when alighting at a different nearby station and walking to destStation */
  alightStation?: Station;
  finalWalkSec?: number;
  finalWalkMinutes?: number;
  finalWalkMiles?: number;
}

export type DestinationRouteResult =
  | { kind: 'missing_station' }
  | { kind: 'at_destination'; closestStation: Station }
  | {
      kind: 'walk_transfer';
      originStation: Station;
      originDistanceMiles: number;
      originWalkSec: number;
      destStation: Station;
      walkMinutes: number;
    }
  | {
      kind: 'no_trains';
      originStation: Station;
      originDistanceMiles: number;
      originWalkSec: number;
      destStation: Station;
    }
  | {
      kind: 'routes';
      closestStation: Station;
      closestDistanceMiles: number;
      /** True when no station within a 10-min walk had service and we fell back to a farther station */
      isFallbackOrigin: boolean;
      destStation: Station;
      options: DestinationOption[];
    };

function timingRank(timing?: TripTiming): number {
  if (timing === 'estimated') return 2;
  if (timing === 'scheduled') return 1;
  return 0;
}

function isNonLive(timing?: TripTiming): boolean {
  return timing === 'scheduled' || timing === 'estimated';
}

function makeLeg(
  trip: LiveTripSchedule,
  fromIdx: number,
  toIdx: number,
  stationById: Map<string, Station>
): RouteLeg {
  const from = trip.stops[fromIdx];
  const to = trip.stops[toIdx];
  const stops: RouteLegStop[] = trip.stops.slice(fromIdx, toIdx + 1).map((s) => ({
    stationId: s.stationId,
    parentStopId: s.parentStopId,
    stationName: stationById.get(s.stationId)?.name ?? s.stationId,
    arrivalTime: s.arrTime,
    departureTime: s.depTime,
  }));
  return {
    tripId: trip.tripId,
    routeId: trip.routeId,
    headsign: trip.destination,
    fromStationId: from.stationId,
    fromParentStopId: from.parentStopId,
    fromStationName: stationById.get(from.stationId)?.name ?? from.stationId,
    toStationId: to.stationId,
    toParentStopId: to.parentStopId,
    toStationName: stationById.get(to.stationId)?.name ?? to.stationId,
    departTime: from.depTime,
    arriveTime: to.arrTime,
    stopCount: toIdx - fromIdx,
    stops,
    ...(isNonLive(trip.timing) ? { timing: trip.timing } : {}),
  };
}

function makeItinerary(
  legs: RouteLeg[],
  transferStationIds: string[],
  outOfSystemTransfer: boolean
): DestinationItinerary {
  const departTime = legs[0].departTime;
  const arriveTime = legs[legs.length - 1].arriveTime;
  let connectionTiming: 'scheduled' | 'estimated' | undefined;
  for (const l of legs) {
    if (l.timing === 'estimated') {
      connectionTiming = 'estimated';
      break;
    }
    if (l.timing === 'scheduled') {
      connectionTiming = 'scheduled';
    }
  }
  return {
    legs,
    transferStationIds,
    outOfSystemTransfer,
    departTime,
    arriveTime,
    totalMinutes: Math.max(1, Math.round((arriveTime - departTime) / 60)),
    ...(connectionTiming ? { connectionTiming } : {}),
  };
}

function findDirectItineraries(
  originId: string,
  destId: string,
  index: LiveTripIndex,
  stationById: Map<string, Station>,
  minDepartSec: number,
  includeNonLive = false
): DestinationItinerary[] {
  const refs = index.byStation.get(originId);
  if (!refs) return [];
  const results: DestinationItinerary[] = [];
  const seenTrips = new Set<string>();

  for (const ref of refs) {
    if (ref.depTime < minDepartSec) continue;
    const trip = index.trips[ref.tripIdx];
    // Keep displayed boarding countdowns strictly live; scheduled/estimated trips are only
    // for downstream connections (or shadow pruning of silly detour transfers).
    if ((!includeNonLive && isNonLive(trip.timing)) || seenTrips.has(trip.tripId)) continue;
    for (let k = ref.stopIdx + 1; k < trip.stops.length; k++) {
      if (trip.stops[k].stationId === destId) {
        if (trip.stops[k].arrTime >= ref.depTime) {
          seenTrips.add(trip.tripId);
          results.push(makeItinerary([makeLeg(trip, ref.stopIdx, k, stationById)], [], false));
        }
        break;
      }
    }
  }
  results.sort((a, b) => a.departTime - b.departTime);
  return results;
}

interface DestReachEntry {
  tripIdx: number;
  stopIdx: number;
  destStopIdx: number;
  parentStopId?: string;
  depTime: number;
  destArrTime: number;
  rank: number;
}

function buildDestReachMap(
  destId: string,
  index: LiveTripIndex,
  nowSec: number
): Map<string, DestReachEntry[]> {
  const map = new Map<string, DestReachEntry[]>();
  const destRefs = index.byStation.get(destId);
  if (!destRefs) return map;

  for (const dRef of destRefs) {
    if (dRef.arrTime < nowSec) continue;
    const trip = index.trips[dRef.tripIdx];
    const rank = timingRank(trip.timing);
    for (let s = 0; s < dRef.stopIdx; s++) {
      const st = trip.stops[s];
      if (st.depTime < nowSec - 15) continue;
      let list = map.get(st.stationId);
      if (!list) {
        list = [];
        map.set(st.stationId, list);
      }
      list.push({
        tripIdx: dRef.tripIdx,
        stopIdx: s,
        destStopIdx: dRef.stopIdx,
        parentStopId: st.parentStopId,
        depTime: st.depTime,
        destArrTime: dRef.arrTime,
        rank,
      });
    }
  }

  for (const list of map.values()) {
    list.sort((a, b) => a.depTime - b.depTime);
  }
  return map;
}

function findBestConnectingLeg(
  entries: DestReachEntry[],
  arrTime: number,
  fromParentId: string | undefined,
  fixedOutXferSec: number | null,
  stopsById: Record<string, ParentStop> | undefined,
  excludeTripIdx: number,
  excludeTripIdx2 = -1
): { entry: DestReachEntry; xferSec: number } | null {
  let best: { entry: DestReachEntry; xferSec: number } | null = null;
  const minPossibleBoard = arrTime + (fixedOutXferSec ?? MIN_IN_STATION_TRANSFER_SEC);
  const maxBoard = minPossibleBoard + MAX_TRANSFER_WAIT_SEC;
  for (const e of entries) {
    if (e.depTime < minPossibleBoard) continue;
    if (e.depTime > maxBoard) break;
    if (e.tripIdx === excludeTripIdx || e.tripIdx === excludeTripIdx2) continue;
    const reqXfer =
      fixedOutXferSec !== null
        ? fixedOutXferSec
        : getInComplexTransferSeconds(fromParentId, e.parentStopId, stopsById);
    if (e.depTime < arrTime + reqXfer) continue;
    if (
      !best ||
      e.destArrTime < best.entry.destArrTime ||
      (e.destArrTime === best.entry.destArrTime && e.rank < best.entry.rank)
    ) {
      best = { entry: e, xferSec: reqXfer };
    }
    // Once we have a candidate and departures are already past its arrival, stop scanning
    if (best && e.depTime >= best.entry.destArrTime) break;
  }
  return best;
}

/**
 * Remove itineraries that are strictly worse than a later-departing option
 * (departing earlier yet arriving later or equal), while keeping direct rides
 * unless a transfer beats them by at least 10 minutes.
 */
function pruneItineraries(items: DestinationItinerary[]): DestinationItinerary[] {
  const sorted = [...items].sort((a, b) => {
    if (a.departTime !== b.departTime) return a.departTime - b.departTime;
    if (a.arriveTime !== b.arriveTime) return a.arriveTime - b.arriveTime;
    return a.legs.length - b.legs.length;
  });

  // Walk from latest departure to earliest, tracking best arrival seen so far
  const kept: DestinationItinerary[] = [];
  let minLaterArr = Number.POSITIVE_INFINITY;
  let minLaterLegs = Number.POSITIVE_INFINITY;

  for (let i = sorted.length - 1; i >= 0; i--) {
    const cur = sorted[i];
    const isDirect = cur.legs.length === 1;
    const dominated = isDirect
      ? cur.arriveTime > minLaterArr + 600 // keep direct unless transfer arrives 10+ min sooner
      : cur.arriveTime > minLaterArr ||
        (cur.arriveTime === minLaterArr && cur.legs.length >= minLaterLegs);

    if (!dominated) {
      kept.push(cur);
      if (cur.arriveTime < minLaterArr) {
        minLaterArr = cur.arriveTime;
        minLaterLegs = cur.legs.length;
      } else if (cur.arriveTime === minLaterArr && cur.legs.length < minLaterLegs) {
        minLaterLegs = cur.legs.length;
      }
    }
  }

  return kept.reverse();
}

export function findItineraries(
  originId: string,
  destId: string,
  index: LiveTripIndex,
  stationById: Map<string, Station>,
  nowSec: number,
  maxResults = 4,
  options?: {
    minDepartSec?: number;
    destReach?: Map<string, DestReachEntry[]>;
    allowTwoTransfer?: boolean;
    transferWalkSec?: Record<string, number>;
    stopsById?: Record<string, ParentStop>;
  }
): DestinationItinerary[] {
  if (originId === destId) return [];

  const minDepartSec = options?.minDepartSec ?? nowSec - 15;
  const allowTwoTransfer = options?.allowTwoTransfer ?? true;
  const transferWalkSec = options?.transferWalkSec;
  const stopsById = options?.stopsById;

  // 1. Direct (0-transfer) live trips
  const direct = findDirectItineraries(originId, destId, index, stationById, minDepartSec);
  if (direct.length > 0 && direct[0].departTime <= minDepartSec + DIRECT_PREFER_HORIZON_SEC) {
    return direct.slice(0, maxResults);
  }

  // 2. 1-transfer live trips (using backward reach map from destination)
  const destReach = options?.destReach ?? buildDestReachMap(destId, index, nowSec);
  const originRefs = (index.byStation.get(originId) ?? [])
    .filter((r) => r.depTime >= minDepartSec && !isNonLive(index.trips[r.tripIdx].timing))
    .slice(0, MAX_ORIGIN_CANDIDATES);

  const oneTransfer: DestinationItinerary[] = [];
  const seenLeg1 = new Set<string>();

  for (const ref1 of originRefs) {
    const trip1 = index.trips[ref1.tripIdx];
    if (seenLeg1.has(trip1.tripId)) continue;
    seenLeg1.add(trip1.tripId);

    let bestForTrip: { itin: DestinationItinerary; score: number } | null = null;

    for (let k = ref1.stopIdx + 1; k < trip1.stops.length; k++) {
      const mid = trip1.stops[k];
      if (mid.stationId === destId) break; // already covered by direct search

      const midStation = stationById.get(mid.stationId);
      const xferIds = midStation?.transfers.length
        ? [mid.stationId, ...midStation.transfers]
        : [mid.stationId];

      for (const xferId of xferIds) {
        const reachList = destReach.get(xferId);
        if (!reachList) continue;
        const isCrossStation = xferId !== mid.stationId;
        const isOut = isCrossStation && !midStation?.inSystemTransfers?.includes(xferId);
        const fixedCrossXfer = isCrossStation
          ? getTransferSeconds(midStation, stationById.get(xferId), transferWalkSec)
          : null;
        const matched = findBestConnectingLeg(
          reachList,
          mid.arrTime,
          mid.parentStopId,
          fixedCrossXfer,
          stopsById,
          ref1.tripIdx
        );
        if (!matched) continue;
        const { entry: leg2Ref, xferSec } = matched;

        const score = leg2Ref.destArrTime + (isOut ? xferSec / 2 : Math.max(0, xferSec - 120) / 4);
        if (!bestForTrip || score < bestForTrip.score) {
          const trip2 = index.trips[leg2Ref.tripIdx];
          const leg1 = makeLeg(trip1, ref1.stopIdx, k, stationById);
          const leg2 = makeLeg(trip2, leg2Ref.stopIdx, leg2Ref.destStopIdx, stationById);
          bestForTrip = {
            itin: makeItinerary([leg1, leg2], [mid.stationId], isOut),
            score,
          };
        }
      }
    }

    if (bestForTrip) {
      oneTransfer.push(bestForTrip.itin);
    }
  }

  if (direct.length > 0 || oneTransfer.length > 0) {
    return pruneItineraries([...direct, ...oneTransfer]).slice(0, maxResults);
  }

  if (!allowTwoTransfer) return [];

  // 3. 2-transfer fallback (only when 0- and 1-transfer have no live options)
  const twoTransfer: DestinationItinerary[] = [];
  const seenLeg1Two = new Set<string>();

  for (const ref1 of originRefs.slice(0, 20)) {
    const trip1 = index.trips[ref1.tripIdx];
    if (seenLeg1Two.has(trip1.tripId)) continue;
    seenLeg1Two.add(trip1.tripId);

    let bestForTrip: { itin: DestinationItinerary; score: number } | null = null;

    for (let k1 = ref1.stopIdx + 1; k1 < trip1.stops.length; k1++) {
      const mid1 = trip1.stops[k1];
      const mid1Station = stationById.get(mid1.stationId);
      const xfer1Ids = mid1Station?.transfers.length
        ? [mid1.stationId, ...mid1Station.transfers]
        : [mid1.stationId];

      for (const x1 of xfer1Ids) {
        const isCross1 = x1 !== mid1.stationId;
        const isOut1 = isCross1 && !mid1Station?.inSystemTransfers?.includes(x1);
        const fixedCrossXfer1 = isCross1
          ? getTransferSeconds(mid1Station, stationById.get(x1), transferWalkSec)
          : null;
        const minPossibleBoard2 = mid1.arrTime + (fixedCrossXfer1 ?? MIN_IN_STATION_TRANSFER_SEC);
        const leg2Refs = index.byStation.get(x1);
        if (!leg2Refs) continue;

        let checkedLeg2 = 0;
        for (const ref2 of leg2Refs) {
          if (ref2.depTime < minPossibleBoard2) continue;
          if (ref2.depTime > minPossibleBoard2 + MAX_TRANSFER_WAIT_SEC) break;
          if (ref2.tripIdx === ref1.tripIdx) continue;
          const xferSec1 =
            fixedCrossXfer1 !== null
              ? fixedCrossXfer1
              : getInComplexTransferSeconds(mid1.parentStopId, ref2.parentStopId, stopsById);
          if (ref2.depTime < mid1.arrTime + xferSec1) continue;
          if (++checkedLeg2 > 10) break;

          const trip2 = index.trips[ref2.tripIdx];
          for (let k2 = ref2.stopIdx + 1; k2 < trip2.stops.length; k2++) {
            const mid2 = trip2.stops[k2];
            if (bestForTrip && mid2.arrTime >= bestForTrip.score) break;

            const mid2Station = stationById.get(mid2.stationId);
            const xfer2Ids = mid2Station?.transfers.length
              ? [mid2.stationId, ...mid2Station.transfers]
              : [mid2.stationId];

            for (const x2 of xfer2Ids) {
              const reachList = destReach.get(x2);
              if (!reachList) continue;
              const isCross2 = x2 !== mid2.stationId;
              const isOut2 = isCross2 && !mid2Station?.inSystemTransfers?.includes(x2);
              const fixedCrossXfer2 = isCross2
                ? getTransferSeconds(mid2Station, stationById.get(x2), transferWalkSec)
                : null;
              const matched3 = findBestConnectingLeg(
                reachList,
                mid2.arrTime,
                mid2.parentStopId,
                fixedCrossXfer2,
                stopsById,
                ref1.tripIdx,
                ref2.tripIdx
              );
              if (!matched3) continue;
              const { entry: leg3Ref, xferSec: xferSec2 } = matched3;

              const score =
                leg3Ref.destArrTime +
                (isOut1 ? xferSec1 / 2 : 0) +
                (isOut2 ? xferSec2 / 2 : 0);
              if (!bestForTrip || score < bestForTrip.score) {
                const trip3 = index.trips[leg3Ref.tripIdx];
                bestForTrip = {
                  itin: makeItinerary(
                    [
                      makeLeg(trip1, ref1.stopIdx, k1, stationById),
                      makeLeg(trip2, ref2.stopIdx, k2, stationById),
                      makeLeg(trip3, leg3Ref.stopIdx, leg3Ref.destStopIdx, stationById),
                    ],
                    [mid1.stationId, mid2.stationId],
                    isOut1 || isOut2
                  ),
                  score,
                };
              }
            }
          }
        }
      }
    }

    if (bestForTrip) {
      twoTransfer.push(bestForTrip.itin);
    }
  }

  return pruneItineraries(twoTransfer).slice(0, maxResults);
}

const NEARBY_ALIGHT_MAX_MINUTES = 8;
const NEARBY_ALIGHT_MAX_SEC = NEARBY_ALIGHT_MAX_MINUTES * 60;
const MAX_NEARBY_ALIGHT_STATIONS = 6;

function estimateStationWalk(
  from: Station,
  to: Station,
  transferWalkSec?: Record<string, number>
): { distanceMiles: number; durationSec: number } {
  const straightMiles = minPlatformDistanceMiles(from, to);
  const precomputed = lookupPrecomputedTransferSec(from.id, to.id, transferWalkSec);
  const durationSec =
    precomputed !== undefined
      ? Math.max(60, precomputed)
      : Math.max(60, Math.round(straightMiles * FALLBACK_GRID_MULTIPLIER * WALK_MINUTES_PER_MILE * 60));
  return {
    distanceMiles: straightMiles * FALLBACK_GRID_MULTIPLIER,
    durationSec,
  };
}

function getTotalWalkMinutes(opt: DestinationOption): number {
  return opt.walkMinutes + (opt.finalWalkMinutes ?? 0);
}

function mergeAndRankOptions(
  raw: DestinationOption[],
  maxResults = MAX_MULTI_ORIGIN_OPTIONS,
  shadowDirects: DestinationOption[] = []
): DestinationOption[] {
  // 1. Same boarding train seen at multiple nearby stations (or multiple nearby alighting stops):
  //    keep the best door-to-door arrival (preferring staying on-train to exact dest & shorter walks on ties)
  const byFirstTrip = new Map<string, DestinationOption>();
  for (const opt of raw) {
    const key = opt.legs[0].tripId;
    const prev = byFirstTrip.get(key);
    if (!prev) {
      byFirstTrip.set(key, opt);
      continue;
    }
    const optHasEgress = Boolean(opt.alightStation);
    const prevHasEgress = Boolean(prev.alightStation);
    const optTotalWalk = getTotalWalkMinutes(opt);
    const prevTotalWalk = getTotalWalkMinutes(prev);
    const sameOrigin = Math.abs(opt.originDistanceMiles - prev.originDistanceMiles) <= 1e-6;

    const better = sameOrigin
      ? // Same boarding station: pick sooner door-to-door arrival; on near-tie (<= 45s) prefer exact destination over egress walk
        opt.arriveTime < prev.arriveTime - 45 ||
        (Math.abs(opt.arriveTime - prev.arriveTime) <= 45 &&
          (Number(optHasEgress) < Number(prevHasEgress) ||
            (optHasEgress === prevHasEgress &&
              (opt.arriveTime < prev.arriveTime ||
                (opt.arriveTime === prev.arriveTime &&
                  (opt.legs.length < prev.legs.length ||
                    (opt.legs.length === prev.legs.length && optTotalWalk < prevTotalWalk)))))))
      : // Different boarding station on same train: prefer closer origin walk unless door-to-door is clearly faster
        opt.originDistanceMiles < prev.originDistanceMiles - 1e-6 &&
          opt.arriveTime <= prev.arriveTime + 45;

    if (better) {
      byFirstTrip.set(key, opt);
    }
  }

  // 2. Different transfer routes connecting to the exact same final train: keep the best arrival / shortest walk
  //    (direct rides are always preserved so a user can weigh 1-seat vs shorter walk + transfer)
  const directOpts: DestinationOption[] = [];
  const byLastTransferTrip = new Map<string, DestinationOption>();
  for (const opt of byFirstTrip.values()) {
    if (opt.legs.length === 1) {
      directOpts.push(opt);
      continue;
    }
    const lastKey = opt.legs[opt.legs.length - 1].tripId;
    const prev = byLastTransferTrip.get(lastKey);
    const optWalk = getTotalWalkMinutes(opt);
    const prevWalk = prev ? getTotalWalkMinutes(prev) : Number.POSITIVE_INFINITY;
    if (
      !prev ||
      opt.arriveTime < prev.arriveTime - 45 ||
      (Math.abs(opt.arriveTime - prev.arriveTime) <= 45 &&
        (optWalk < prevWalk ||
          (optWalk === prevWalk &&
            (opt.legs.length < prev.legs.length ||
              (opt.legs.length === prev.legs.length &&
                (Number(opt.outOfSystemTransfer) < Number(prev.outOfSystemTransfer) ||
                  (opt.outOfSystemTransfer === prev.outOfSystemTransfer &&
                    opt.departTime > prev.departTime)))))))
    ) {
      byLastTransferTrip.set(lastKey, opt);
    }
  }

  const deduped = [...directOpts, ...byLastTransferTrip.values()];

  // 3. Drop options strictly dominated in transfers, total walk time, leave-by time, and arrival time
  let kept = deduped.filter((b, bi) => {
    const bLeave = b.departTime - b.walkMinutes * 60;
    const bWalk = getTotalWalkMinutes(b);
    for (let ai = 0; ai < deduped.length; ai++) {
      if (ai === bi) continue;
      const a = deduped[ai];
      const aLeave = a.departTime - a.walkMinutes * 60;
      const aWalk = getTotalWalkMinutes(a);
      const noWorse =
        a.legs.length <= b.legs.length &&
        aWalk <= bWalk &&
        aLeave >= bLeave &&
        a.arriveTime <= b.arriveTime &&
        timingRank(a.connectionTiming) <= timingRank(b.connectionTiming);
      const strictlyBetter =
        a.legs.length < b.legs.length ||
        aWalk < bWalk ||
        aLeave > bLeave ||
        a.arriveTime < b.arriveTime ||
        (!a.alightStation && Boolean(b.alightStation)) ||
        a.originDistanceMiles < b.originDistanceMiles;
      if (noWorse && strictlyBetter) return false;
    }
    return true;
  });

  // 3b. Drop transfer detours beaten by an upcoming (undisplayed) scheduled/estimated direct
  //     train from a nearby station whose live feed horizon already ended (e.g. PATH WTC).
  if (shadowDirects.length > 0) {
    const afterShadow = kept.filter((b) => {
      if (b.legs.length === 1) return true;
      const bLeave = b.departTime - b.walkMinutes * 60;
      const bWalk = getTotalWalkMinutes(b);
      for (const s of shadowDirects) {
        const sLeave = s.departTime - s.walkMinutes * 60;
        const sWalk = getTotalWalkMinutes(s);
        const arrMargin = b.connectionTiming ? 0 : 300;
        if (
          sWalk <= bWalk &&
          sLeave >= bLeave &&
          s.arriveTime + arrMargin <= b.arriveTime
        ) {
          return false;
        }
      }
      return true;
    });
    if (afterShadow.length > 0) kept = afterShadow;
  }

  // 4. Sort soonest door-to-door arrival first, preferring fewer transfers and shorter total walk on ties
  kept.sort((a, b) => {
    if (a.arriveTime !== b.arriveTime) return a.arriveTime - b.arriveTime;
    if (a.legs.length !== b.legs.length) return a.legs.length - b.legs.length;
    const walkDiff = getTotalWalkMinutes(a) - getTotalWalkMinutes(b);
    if (walkDiff !== 0) return walkDiff;
    if (Boolean(a.alightStation) !== Boolean(b.alightStation)) {
      return a.alightStation ? 1 : -1;
    }
    return b.departTime - a.departTime;
  });

  return kept.slice(0, maxResults);
}

function isBacktrackTransfer(
  itin: DestinationItinerary,
  originWalkSec: number,
  walkByStation: Map<string, WalkEstimate>
): boolean {
  if (itin.legs.length <= 1) return false;
  for (let i = 0; i < itin.legs.length; i++) {
    const leg = itin.legs[i];
    if (i > 0) {
      const w = walkByStation.get(leg.fromStationId);
      if (w !== undefined && w.durationSec < originWalkSec - 15) return true;
    }
    if (i < itin.legs.length - 1) {
      const w = walkByStation.get(leg.toStationId);
      if (w !== undefined && w.durationSec < originWalkSec - 15) return true;
    }
  }
  return false;
}

function makeStationOptions(
  cand: Station,
  walk: WalkEstimate,
  itineraries: DestinationItinerary[],
  egress?: { alightStation: Station; walkSec: number; distanceMiles: number }
): DestinationOption[] {
  const walkMinutes = Math.max(1, Math.round(walk.durationSec / 60));
  if (!egress) {
    return itineraries.map((itin) => ({
      ...itin,
      originStation: cand,
      originDistanceMiles: walk.distanceMiles,
      originWalkSec: walk.durationSec,
      walkMinutes,
    }));
  }
  const finalWalkMinutes = Math.max(1, Math.round(egress.walkSec / 60));
  return itineraries.map((itin) => {
    const arriveTime = itin.arriveTime + egress.walkSec;
    return {
      ...itin,
      arriveTime,
      totalMinutes: Math.max(1, Math.round((arriveTime - itin.departTime) / 60)),
      originStation: cand,
      originDistanceMiles: walk.distanceMiles,
      originWalkSec: walk.durationSec,
      walkMinutes,
      alightStation: egress.alightStation,
      finalWalkSec: egress.walkSec,
      finalWalkMinutes,
      finalWalkMiles: egress.distanceMiles,
    };
  });
}

function minDepartForWalk(walkSec: number, nowSec: number): number {
  // Keep imminent departures visible for very close stops (<= 2m walk);
  // otherwise filter out trains that depart before you could reasonably reach the station.
  return walkSec <= 120 ? nowSec - 15 : nowSec + walkSec - WALK_GRACE_SEC;
}

export function computeRouteToStation(
  destStationId: string,
  sortedStations: Station[],
  walkByStation: Map<string, WalkEstimate>,
  index: LiveTripIndex,
  stationById: Map<string, Station>,
  nowSec: number,
  transferWalkSec?: Record<string, number>,
  stopsById?: Record<string, ParentStop>
): DestinationRouteResult {
  const destStation = stationById.get(destStationId);
  if (!destStation || sortedStations.length === 0) {
    return { kind: 'missing_station' };
  }

  const closest = sortedStations[0];
  if (closest.id === destStation.id) {
    return { kind: 'at_destination', closestStation: closest };
  }

  const closestWalk = walkByStation.get(closest.id) ?? {
    distanceMiles: 0,
    durationSec: 60,
    routed: false,
  };
  const destWalkSec = walkByStation.get(destStation.id)?.durationSec ?? Number.POSITIVE_INFINITY;

  if (closest.transfers.includes(destStation.id)) {
    return {
      kind: 'walk_transfer',
      originStation: closest,
      originDistanceMiles: closestWalk.distanceMiles,
      originWalkSec: closestWalk.durationSec,
      destStation,
      walkMinutes: getTransferWalkMinutes(closest, destStation, transferWalkSec),
    };
  }

  // Gather all stations within a 10-minute street walk that aren't farther to walk than the destination
  const nearbyCandidates: Array<{ station: Station; walk: WalkEstimate }> = [];
  for (const cand of sortedStations) {
    const w = walkByStation.get(cand.id);
    if (!w) continue;
    if (w.durationSec > NEARBY_WALK_MAX_SEC) break;
    if (w.durationSec >= destWalkSec) continue;
    if (cand.id === destStation.id) continue;
    nearbyCandidates.push({ station: cand, walk: w });
  }
  const nearbyOriginIds = new Set(nearbyCandidates.map((c) => c.station.id));

  // Gather nearby alighting stations within an 8-minute walk of destStation so riders can
  // take a faster direct (or simpler) train to a nearby stop and walk the last few minutes!
  const nearbyDestCandidates: Array<{
    station: Station;
    walkSec: number;
    distanceMiles: number;
  }> = [];
  for (const cand of sortedStations) {
    if (cand.id === destStation.id || nearbyOriginIds.has(cand.id)) continue;
    // Fast straight-line prefilter (~0.4 mi max straight-line for 8-min street walk)
    if (minPlatformDistanceMiles(cand, destStation) > 0.42) continue;
    const est = estimateStationWalk(cand, destStation, transferWalkSec);
    if (est.durationSec > NEARBY_ALIGHT_MAX_SEC) continue;
    if (est.durationSec >= destWalkSec) continue;
    nearbyDestCandidates.push({
      station: cand,
      walkSec: est.durationSec,
      distanceMiles: est.distanceMiles,
    });
  }
  nearbyDestCandidates.sort((a, b) => a.walkSec - b.walkSec);
  const topAlightCandidates = nearbyDestCandidates.slice(0, MAX_NEARBY_ALIGHT_STATIONS);

  const destReach = buildDestReachMap(destStation.id, index, nowSec);
  const rawOptions: DestinationOption[] = [];
  const shadowDirects: DestinationOption[] = [];

  for (const { station, walk } of nearbyCandidates) {
    const minDep = minDepartForWalk(walk.durationSec, nowSec);
    const itins = findItineraries(station.id, destStation.id, index, stationById, nowSec, 8, {
      minDepartSec: minDep,
      destReach,
      allowTwoTransfer: false,
      transferWalkSec,
      stopsById,
    }).filter((it) => !isBacktrackTransfer(it, walk.durationSec, walkByStation));
    if (itins.length > 0) {
      rawOptions.push(...makeStationOptions(station, walk, itins));
      if (itins.some((it) => it.legs.length === 1)) {
        const nonLiveDirect = findDirectItineraries(
          station.id,
          destStation.id,
          index,
          stationById,
          minDep,
          true
        ).filter((it) => Boolean(it.connectionTiming));
        if (nonLiveDirect.length > 0) {
          shadowDirects.push(...makeStationOptions(station, walk, nonLiveDirect));
        }
      }
    }
  }

  // Also search nearby destination alighting stops + final walk (direct across top 6,
  // and 1-transfer across closest 3 when beneficial)
  for (let dIdx = 0; dIdx < topAlightCandidates.length; dIdx++) {
    const alight = topAlightCandidates[dIdx];
    const allowOneTransfer = dIdx < 3;
    const alightReach = allowOneTransfer
      ? buildDestReachMap(alight.station.id, index, nowSec)
      : undefined;

    for (const { station, walk } of nearbyCandidates) {
      if (station.id === alight.station.id) continue;
      // Don't suggest walking at both ends if combined walking >= walking straight to destStation
      if (walk.durationSec + alight.walkSec >= destWalkSec - 30) continue;

      const minDep = minDepartForWalk(walk.durationSec, nowSec);
      const itins = allowOneTransfer
        ? findItineraries(station.id, alight.station.id, index, stationById, nowSec, 4, {
            minDepartSec: minDep,
            destReach: alightReach,
            allowTwoTransfer: false,
            transferWalkSec,
            stopsById,
          }).filter(
            (it) =>
              !isBacktrackTransfer(it, walk.durationSec, walkByStation) &&
              // Never transfer AT the destination just to ride away and walk back
              !it.transferStationIds.includes(destStation.id)
          )
        : findDirectItineraries(station.id, alight.station.id, index, stationById, minDep).slice(0, 4);

      if (itins.length > 0) {
        rawOptions.push(
          ...makeStationOptions(station, walk, itins, {
            alightStation: alight.station,
            walkSec: alight.walkSec,
            distanceMiles: alight.distanceMiles,
          })
        );
      }
    }
  }

  // If no 0- or 1-transfer options exist within a 10-min walk, try 2-transfer on the closest few
  if (rawOptions.length === 0 && nearbyCandidates.length > 0) {
    for (const { station, walk } of nearbyCandidates.slice(0, 4)) {
      const itins = findItineraries(station.id, destStation.id, index, stationById, nowSec, 4, {
        minDepartSec: minDepartForWalk(walk.durationSec, nowSec),
        destReach,
        allowTwoTransfer: true,
        transferWalkSec,
        stopsById,
      }).filter((it) => !isBacktrackTransfer(it, walk.durationSec, walkByStation));
      if (itins.length > 0) {
        rawOptions.push(...makeStationOptions(station, walk, itins));
      }
    }
  }

  if (rawOptions.length > 0) {
    return {
      kind: 'routes',
      closestStation: closest,
      closestDistanceMiles: closestWalk.distanceMiles,
      isFallbackOrigin: false,
      destStation,
      options: mergeAndRankOptions(rawOptions, MAX_MULTI_ORIGIN_OPTIONS, shadowDirects),
    };
  }

  // Fallback: no station within a 10-min walk (or none with live service) — check nearest farther stops
  const checkedIds = new Set(nearbyCandidates.map((c) => c.station.id));
  for (let i = 0; i < Math.min(sortedStations.length, 16); i++) {
    const cand = sortedStations[i];
    if (cand.id === destStation.id || checkedIds.has(cand.id)) continue;
    const w = walkByStation.get(cand.id);
    if (!w) continue;
    const isFirstOverall = i === 0;
    if (!isFirstOverall && (w.durationSec > FALLBACK_ORIGIN_MAX_SEC || w.durationSec >= destWalkSec)) {
      break;
    }
    const alt = findItineraries(cand.id, destStation.id, index, stationById, nowSec, 4, {
      minDepartSec: minDepartForWalk(w.durationSec, nowSec),
      destReach,
      allowTwoTransfer: true,
      transferWalkSec,
      stopsById,
    });
    if (alt.length > 0) {
      return {
        kind: 'routes',
        closestStation: closest,
        closestDistanceMiles: closestWalk.distanceMiles,
        isFallbackOrigin: cand.id !== closest.id,
        destStation,
        options: makeStationOptions(cand, w, alt),
      };
    }
  }

  return {
    kind: 'no_trains',
    originStation: closest,
    originDistanceMiles: closestWalk.distanceMiles,
    originWalkSec: closestWalk.durationSec,
    destStation,
  };
}

export function isPinStationId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith('PIN:'));
}

export function makePinVirtualStation(pin: PinnedLocation, id?: string): Station {
  return {
    id: id ?? `PIN:${pin.lat.toFixed(5)},${pin.lon.toFixed(5)}`,
    name: pin.label || 'Pinned Location',
    borough: 'Pinned Location',
    lat: pin.lat,
    lon: pin.lon,
    routes: [],
    stopIds: [],
    platforms: [{ lat: pin.lat, lon: pin.lon }],
    transfers: [],
    northLabel: '',
    southLabel: '',
  };
}

function estimateWalkToPoint(fromLat: number, fromLon: number, toLat: number, toLon: number) {
  const straightMiles = haversineMiles(fromLat, fromLon, toLat, toLon);
  // NYC street grid Manhattan-factor (~1.28x) at ~20 min/mile (3 mph)
  const streetMiles = straightMiles * 1.28;
  const durationSec = Math.max(45, Math.round(streetMiles * 1200));
  return { distanceMiles: streetMiles, durationSec };
}

function estimateStationToPinWalk(station: Station, pin: PinnedLocation) {
  let bestStraight = haversineMiles(station.lat, station.lon, pin.lat, pin.lon);
  for (const p of station.platforms) {
    const d = haversineMiles(p.lat, p.lon, pin.lat, pin.lon);
    if (d < bestStraight) bestStraight = d;
  }
  const streetMiles = bestStraight * 1.28;
  const durationSec = Math.max(45, Math.round(streetMiles * 1200));
  return { distanceMiles: streetMiles, durationSec };
}

/**
 * Compute live transit routes (walk -> train(s) -> walk) to an arbitrary dropped map pin.
 */
export function computeRouteToPoint(
  pin: PinnedLocation,
  sortedStations: Station[],
  walkByStation: Map<string, WalkEstimate>,
  index: LiveTripIndex,
  stationById: Map<string, Station>,
  nowSec: number,
  userLocation?: { lat: number; lon: number } | null,
  transferWalkSec?: Record<string, number>,
  stopsById?: Record<string, ParentStop>
): DestinationRouteResult {
  if (sortedStations.length === 0) {
    return { kind: 'missing_station' };
  }

  const destStation = makePinVirtualStation(pin);
  const closest = sortedStations[0];
  const closestWalk = walkByStation.get(closest.id) ?? {
    distanceMiles: 0,
    durationSec: 60,
    routed: false,
  };

  const directWalk = userLocation
    ? estimateWalkToPoint(userLocation.lat, userLocation.lon, pin.lat, pin.lon)
    : null;
  const destWalkSec = directWalk?.durationSec ?? Number.POSITIVE_INFINITY;

  // Already right at the pinned spot (<= ~2 min walk / 0.08 mi straight)
  if (userLocation && haversineMiles(userLocation.lat, userLocation.lon, pin.lat, pin.lon) <= 0.08) {
    return { kind: 'at_destination', closestStation: closest };
  }

  // Gather origin stations within a 10-minute walk that aren't farther than walking straight to the pin
  const nearbyCandidates: Array<{ station: Station; walk: WalkEstimate }> = [];
  for (const cand of sortedStations) {
    const w = walkByStation.get(cand.id);
    if (!w) continue;
    if (w.durationSec > NEARBY_WALK_MAX_SEC) break;
    if (w.durationSec >= destWalkSec) continue;
    nearbyCandidates.push({ station: cand, walk: w });
  }

  // Gather closest alighting stations near the dropped pin (up to ~15 min walk; always keep closest 3)
  const PIN_ALIGHT_MAX_SEC = 15 * 60;
  const allAlightScored = sortedStations
    .map((station) => {
      const est = estimateStationToPinWalk(station, pin);
      return { station, walkSec: est.durationSec, distanceMiles: est.distanceMiles };
    })
    .sort((a, b) => a.walkSec - b.walkSec);

  const topAlightCandidates = allAlightScored
    .filter((c, i) => i < 3 || c.walkSec <= PIN_ALIGHT_MAX_SEC)
    .filter((c) => c.walkSec < destWalkSec - 30)
    .slice(0, 6);

  // If the pin is a quick walk away (<= 8 min) and no station can beat walking, suggest walking directly
  if (directWalk && directWalk.durationSec <= 8 * 60 && topAlightCandidates.length === 0) {
    return {
      kind: 'walk_transfer',
      originStation: closest,
      originDistanceMiles: closestWalk.distanceMiles,
      originWalkSec: closestWalk.durationSec,
      destStation,
      walkMinutes: Math.max(1, Math.round(directWalk.durationSec / 60)),
    };
  }

  const rawOptions: DestinationOption[] = [];
  const shadowDirects: DestinationOption[] = [];

  for (let dIdx = 0; dIdx < topAlightCandidates.length; dIdx++) {
    const alight = topAlightCandidates[dIdx];
    const allowOneTransfer = dIdx < 4;
    const alightReach = allowOneTransfer
      ? buildDestReachMap(alight.station.id, index, nowSec)
      : undefined;

    for (const { station, walk } of nearbyCandidates) {
      if (station.id === alight.station.id) continue;
      // Don't suggest transit when combined walking at both ends is nearly as long as walking straight there
      if (walk.durationSec + alight.walkSec >= destWalkSec - 45) continue;

      const minDep = minDepartForWalk(walk.durationSec, nowSec);
      const itins = allowOneTransfer
        ? findItineraries(station.id, alight.station.id, index, stationById, nowSec, 5, {
            minDepartSec: minDep,
            destReach: alightReach,
            allowTwoTransfer: false,
            transferWalkSec,
            stopsById,
          }).filter((it) => !isBacktrackTransfer(it, walk.durationSec, walkByStation))
        : findDirectItineraries(station.id, alight.station.id, index, stationById, minDep).slice(0, 4);

      if (itins.length > 0) {
        rawOptions.push(
          ...makeStationOptions(station, walk, itins, {
            alightStation: alight.station,
            walkSec: alight.walkSec,
            distanceMiles: alight.distanceMiles,
          })
        );
      }
    }
  }

  // Fallback: 2-transfer search on closest origin x closest 2 alighting stations
  if (rawOptions.length === 0 && nearbyCandidates.length > 0 && topAlightCandidates.length > 0) {
    for (const alight of topAlightCandidates.slice(0, 2)) {
      const alightReach = buildDestReachMap(alight.station.id, index, nowSec);
      for (const { station, walk } of nearbyCandidates.slice(0, 4)) {
        if (station.id === alight.station.id) continue;
        if (walk.durationSec + alight.walkSec >= destWalkSec - 45) continue;
        const itins = findItineraries(station.id, alight.station.id, index, stationById, nowSec, 4, {
          minDepartSec: minDepartForWalk(walk.durationSec, nowSec),
          destReach: alightReach,
          allowTwoTransfer: true,
          transferWalkSec,
          stopsById,
        }).filter((it) => !isBacktrackTransfer(it, walk.durationSec, walkByStation));
        if (itins.length > 0) {
          rawOptions.push(
            ...makeStationOptions(station, walk, itins, {
              alightStation: alight.station,
              walkSec: alight.walkSec,
              distanceMiles: alight.distanceMiles,
            })
          );
        }
      }
    }
  }

  if (rawOptions.length > 0) {
    return {
      kind: 'routes',
      closestStation: closest,
      closestDistanceMiles: closestWalk.distanceMiles,
      isFallbackOrigin: false,
      destStation,
      options: mergeAndRankOptions(rawOptions, MAX_MULTI_ORIGIN_OPTIONS, shadowDirects),
    };
  }

  if (directWalk && directWalk.durationSec <= 18 * 60) {
    return {
      kind: 'walk_transfer',
      originStation: closest,
      originDistanceMiles: closestWalk.distanceMiles,
      originWalkSec: closestWalk.durationSec,
      destStation,
      walkMinutes: Math.max(1, Math.round(directWalk.durationSec / 60)),
    };
  }

  return {
    kind: 'no_trains',
    originStation: closest,
    originDistanceMiles: closestWalk.distanceMiles,
    originWalkSec: closestWalk.durationSec,
    destStation,
  };
}

export function computeDestinationRoute(
  dest: SavedDestination,
  sortedStations: Station[],
  walkByStation: Map<string, WalkEstimate>,
  index: LiveTripIndex,
  stationById: Map<string, Station>,
  nowSec: number,
  transferWalkSec?: Record<string, number>,
  stopsById?: Record<string, ParentStop>,
  userLocation?: { lat: number; lon: number } | null
): DestinationRouteResult {
  if (dest.pin) {
    return computeRouteToPoint(
      dest.pin,
      sortedStations,
      walkByStation,
      index,
      stationById,
      nowSec,
      userLocation,
      transferWalkSec,
      stopsById
    );
  }
  return computeRouteToStation(
    dest.stationId,
    sortedStations,
    walkByStation,
    index,
    stationById,
    nowSec,
    transferWalkSec,
    stopsById
  );
}
