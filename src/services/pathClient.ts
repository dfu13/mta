import type {
  ArrivalItem,
  LiveTrain,
  LiveTripSchedule,
  LiveTripStop,
  PathScheduledCorridor,
  ServiceAlert,
  StaticSubwayData,
  TrainStatus,
} from '../types';
import { getNycDayAndMinutes } from '../utils/destinations';
import { computeGeoBearing, sampleTrackBetweenStops } from '../utils/transit';

const PATH_PROXY_URL = 'https://path-proxy.dfu-lfhs.workers.dev/';
const PATH_ALERTS_URL = 'https://path-proxy.dfu-lfhs.workers.dev/alerts';
const PATH_ALERTS_TTL_MS = 30_000;
const PATH_ALERTS_STALE_MAX_MS = 5 * 60_000;
const PATH_MSG_MAX_AGE_SEC = 600; // ignore ridepath entries whose lastUpdated is >10 min old
const PATH_MSG_EXPIRED_SEC = 300; // ignore entries whose computed arrival passed >5 min ago
const PATH_PROJECTION_HORIZON_SEC = 7200; // match MTA trip horizon (2 hours)
const MIN_PROJECTED_HEADWAY_SEC = 300; // 5 min floor
const MAX_PROJECTED_HEADWAY_SEC = 2400; // 40 min ceiling (overnight PATH)
const LIVE_DEDUPE_BUFFER_SEC = 180; // 3 min buffer past last live origin departure

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function defaultPathHeadwaySec(nowMs: number): number {
  const { day, minutes } = getNycDayAndMinutes(nowMs);
  if (minutes < 6 * 60 || minutes >= 23 * 60 + 30) return 2400; // 40 min late night
  if (day >= 1 && day <= 5) {
    const isPeak =
      (minutes >= 6 * 60 + 30 && minutes < 9 * 60 + 30) ||
      (minutes >= 16 * 60 && minutes < 19 * 60);
    return isPeak ? 480 : 900; // 8 min peak, 15 min off-peak
  }
  return 1200; // 20 min weekend daytime
}

const nycDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getNycCalendarParts(epochMs: number) {
  const parts = nycDateFormatter.formatToParts(new Date(epochMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = '';
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
    else if (p.type === 'weekday') weekday = p.value;
  }
  return { year, month, day, hour, minute, second, weekday };
}

function nycWallMinuteToEpochSec(
  year: number,
  month: number,
  day: number,
  minuteOfDay: number
): number {
  const dayOffset = Math.floor(minuteOfDay / 1440);
  const remMin = ((minuteOfDay % 1440) + 1440) % 1440;
  const h = Math.floor(remMin / 60);
  const m = remMin % 60;
  const utcTarget = Date.UTC(year, month - 1, day + dayOffset, h, m, 0);
  const guess = utcTarget + 5 * 3600_000; // initial EST guess
  const p = getNycCalendarParts(guess);
  const seenAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.floor((guess - (seenAsUtc - utcTarget)) / 1000);
}

type DayBucket = 'weekday' | 'saturday' | 'sunday';

function weekdayToBucket(weekday: string): DayBucket {
  if (weekday === 'Sat') return 'saturday';
  if (weekday === 'Sun') return 'sunday';
  return 'weekday';
}

interface ExpandedScheduledTrip {
  depSec: number;
  stops: LiveTripStop[];
}

function buildNycServiceDays(nowSec: number) {
  const today = getNycCalendarParts(nowSec * 1000);
  return [-1, 0, 1].map((offset) => {
    const dt = new Date(Date.UTC(today.year, today.month - 1, today.day + offset, 12, 0, 0));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const midnightSec = nycWallMinuteToEpochSec(y, m, d, 0);
    const noonSec = nycWallMinuteToEpochSec(y, m, d, 720);
    const isNormalDay = noonSec - midnightSec === 43200;
    const bucket = weekdayToBucket(getNycCalendarParts(noonSec * 1000).weekday);
    const toEpoch = (minOfDay: number) =>
      isNormalDay ? midnightSec + minOfDay * 60 : nycWallMinuteToEpochSec(y, m, d, minOfDay);
    return { bucket, toEpoch };
  });
}

function expandScheduledCorridorTrips(
  sc: PathScheduledCorridor,
  serviceDays: ReturnType<typeof buildNycServiceDays>,
  minDepSec: number,
  maxDepSec: number,
  staticData: StaticSubwayData
): ExpandedScheduledTrip[] {
  const out: ExpandedScheduledTrip[] = [];
  for (const day of serviceDays) {
    const rows = sc[day.bucket];
    for (const row of rows) {
      const originMin = row[0];
      const depSec = day.toEpoch(originMin);
      if (depSec < minDepSec || depSec > maxDepSec) continue;
      const stops: LiveTripStop[] = [];
      for (let k = 0; k < sc.stops.length; k++) {
        const off = k === 0 ? 0 : row[k];
        if (off < 0) continue; // skipped stop (e.g. overnight 9 St / 23 St closure)
        const stationId = sc.stops[k];
        if (!staticData.stops[stationId]) continue;
        const t = day.toEpoch(originMin + off);
        stops.push({ stationId, arrTime: t, depTime: t });
      }
      if (stops.length >= 2) {
        out.push({ depSec, stops });
      }
    }
  }
  out.sort((a, b) => a.depSec - b.depSec);
  return out;
}

interface RidePathMessage {
  target: string;
  secondsToArrival: string;
  arrivalTimeMessage: string;
  lineColor: string;
  headSign: string;
  lastUpdated: string;
}

interface RidePathStationResult {
  consideredStation: string;
  destinations: Array<{
    label: string; // 'ToNY' | 'ToNJ'
    messages: RidePathMessage[];
  }>;
}

interface RidePathResponse {
  results?: RidePathStationResult[];
}

export function mapPathColorToRouteId(lineColor: string): string {
  const norm = (lineColor || '').toUpperCase().replace(/#/g, '').trim();
  if (norm.includes('4D92FB') && norm.includes('FF9900')) return 'PATH_BLU_YEL';
  if (norm.includes('D93A30')) return 'PATH_RED';
  if (norm.includes('65C100')) return 'PATH_GRN';
  if (norm.includes('4D92FB')) return 'PATH_BLU';
  if (norm.includes('FF9900')) return 'PATH_YEL';
  return 'PATH';
}

// Ordered PATH service sequences with typical inter-station travel times (seconds) from PATH GTFS
interface PathCorridorSpec {
  target: string;
  dir: 'N' | 'S';
  routeIds: string[];
  viaHoboken?: boolean;
  stops: string[];
  durations: number[]; // length = stops.length - 1
}

const PATH_CORRIDORS: PathCorridorSpec[] = [
  // Newark <-> WTC (Red)
  {
    target: 'WTC',
    dir: 'N',
    routeIds: ['PATH_RED'],
    stops: ['NWK', 'HAR', 'JSQ', 'GRV', 'EXP', 'WTC'],
    durations: [120, 660, 240, 180, 240],
  },
  {
    target: 'NWK',
    dir: 'S',
    routeIds: ['PATH_RED'],
    stops: ['WTC', 'EXP', 'GRV', 'JSQ', 'HAR', 'NWK'],
    durations: [240, 180, 300, 660, 120],
  },
  // Hoboken <-> WTC (Green)
  {
    target: 'WTC',
    dir: 'N',
    routeIds: ['PATH_GRN'],
    stops: ['HOB', 'NEW', 'EXP', 'WTC'],
    durations: [240, 180, 240],
  },
  {
    target: 'HOB',
    dir: 'S',
    routeIds: ['PATH_GRN'],
    stops: ['WTC', 'EXP', 'NEW', 'HOB'],
    durations: [240, 180, 480],
  },
  // Hoboken <-> 33rd St (Blue)
  {
    target: '33S',
    dir: 'N',
    routeIds: ['PATH_BLU'],
    stops: ['HOB', 'CHR', '09S', '14S', '23S', '33S'],
    durations: [540, 60, 120, 60, 180],
  },
  {
    target: 'HOB',
    dir: 'S',
    routeIds: ['PATH_BLU'],
    stops: ['33S', '23S', '14S', '09S', 'CHR', 'HOB'],
    durations: [120, 60, 120, 60, 780],
  },
  // JSQ <-> 33rd St direct (Yellow)
  {
    target: '33S',
    dir: 'N',
    routeIds: ['PATH_YEL'],
    viaHoboken: false,
    stops: ['JSQ', 'GRV', 'NEW', 'CHR', '09S', '14S', '23S', '33S'],
    durations: [240, 240, 480, 60, 120, 60, 180],
  },
  {
    target: 'JSQ',
    dir: 'S',
    routeIds: ['PATH_YEL'],
    viaHoboken: false,
    stops: ['33S', '23S', '14S', '09S', 'CHR', 'NEW', 'GRV', 'JSQ'],
    durations: [120, 60, 120, 60, 480, 240, 300],
  },
  // JSQ <-> 33rd St via Hoboken (Blue+Yellow weekend/late-night)
  {
    target: '33S',
    dir: 'N',
    routeIds: ['PATH_BLU_YEL'],
    viaHoboken: true,
    stops: ['JSQ', 'GRV', 'NEW', 'HOB', 'CHR', '09S', '14S', '23S', '33S'],
    durations: [240, 240, 480, 540, 60, 120, 60, 180],
  },
  {
    target: 'JSQ',
    dir: 'S',
    routeIds: ['PATH_BLU_YEL'],
    viaHoboken: true,
    stops: ['33S', '23S', '14S', '09S', 'CHR', 'HOB', 'NEW', 'GRV', 'JSQ'],
    durations: [120, 60, 120, 60, 780, 240, 240, 300],
  },
];

const ALL_PATH_ROUTES = [
  'PATH_RED',
  'PATH_GRN',
  'PATH_BLU',
  'PATH_YEL',
  'PATH_BLU_YEL',
] as const;

// Ordered longest-first so "JSQ-33 via HOB" is consumed before "JSQ-33"
const PATH_LINE_PATTERNS: Array<{ re: RegExp; routeId: string }> = [
  { re: /\b(?:JSQ|33)\s*[-–/]\s*(?:33|JSQ)\s+via\s+(?:HOB|HOBOKEN)\b/gi, routeId: 'PATH_BLU_YEL' },
  { re: /\b(?:NWK\s*[-–/]\s*WTC|WTC\s*[-–/]\s*NWK)\b/gi, routeId: 'PATH_RED' },
  { re: /\b(?:HOB\s*[-–/]\s*WTC|WTC\s*[-–/]\s*HOB)\b/gi, routeId: 'PATH_GRN' },
  { re: /\b(?:HOB\s*[-–/]\s*33|33\s*[-–/]\s*HOB)\b/gi, routeId: 'PATH_BLU' },
  { re: /\b(?:JSQ\s*[-–/]\s*33|33\s*[-–/]\s*JSQ)\b/gi, routeId: 'PATH_YEL' },
];

const PATH_STATION_ALIAS: Record<string, string> = {
  NWK: 'PATH_NWK',
  HAR: 'PATH_HAR',
  JSQ: 'PATH_JSQ',
  GRV: 'PATH_GRV',
  EXP: 'PATH_EXP',
  EXPL: 'PATH_EXP',
  WTC: 'PATH_WTC',
  NEW: 'PATH_NEW',
  NWPT: 'PATH_NEW',
  HOB: 'PATH_HOB',
  CHR: 'PATH_CHR',
  '09S': 'PATH_09S',
  '9S': 'PATH_09S',
  '14S': 'PATH_14S',
  '23S': 'PATH_23S',
  '33S': 'PATH_33S',
};

const ALL_LINES_RE =
  /\b(?:all\s+(?:path\s+)?(?:lines|service|trains)|system[- ]?wide|path\s+service\s+(?:(?:is|remains|has\s+been)\s+)?(?:suspended|delayed|resum\w*|restored|operating\s+normally))\b/i;
const RESUMING_RE =
  /\b(?:resum\w*|restored|normal service|operating normally|back in service|no longer suspended)\b/i;
const SUSPENDED_RE = /\b(?:suspended|suspension|no service)\b/i;
const DELAYED_RE = /\bdelay\w*\b/i;
const FACILITY_ONLY_RE = /\b(?:elevator|escalator)\b/i;
const CROSS_HONOR_RE = /\bcross[- ]?honor/i;

function extractPathRoutes(text: string): string[] {
  const found = new Set<string>();
  let remaining = text;
  for (const { re, routeId } of PATH_LINE_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(remaining)) {
      found.add(routeId);
      re.lastIndex = 0;
      remaining = remaining.replace(re, ' ');
    }
  }
  return Array.from(found);
}

type PathLineState = 'normal' | 'delayed' | 'suspended';

interface EverbridgeIncident {
  CreatedDate?: string | number;
  ModifiedDate?: string | number;
  incidentMessage?: {
    subject?: string;
    preMessage?: string;
    formVariableItems?: Array<{
      variableName?: string;
      val?: string[];
    }>;
  };
}

export interface ParsedPathAlerts {
  alerts: ServiceAlert[];
  suspendedRoutes: Set<string>;
}

/**
 * Parse PANYNJ's Everbridge PATH incidents JSON into ServiceAlerts and currently suspended routes.
 * Parses per-clause statuses from preMessage (since Everbridge only has one Status dropdown even
 * when one line is suspended and another is resuming), falling back to formVariableItems.
 * Safely returns empty results if the proxy hasn't been updated yet (e.g. returns ridepath.json).
 */
export function parsePathAlertsResponse(json: unknown): ParsedPathAlerts {
  const empty: ParsedPathAlerts = { alerts: [], suspendedRoutes: new Set() };
  if (!json || typeof json !== 'object') return empty;
  const body = json as { status?: unknown; data?: unknown };
  if (body.status !== 'Success' || !Array.isArray(body.data)) return empty;

  const incidents = [...(body.data as EverbridgeIncident[])].sort((a, b) => {
    const ta = Number(a?.ModifiedDate ?? a?.CreatedDate ?? 0) || 0;
    const tb = Number(b?.ModifiedDate ?? b?.CreatedDate ?? 0) || 0;
    return ta - tb; // oldest first so newer updates override per-route state
  });

  const routeState = new Map<string, PathLineState>();
  const alerts: ServiceAlert[] = [];

  for (let i = 0; i < incidents.length; i++) {
    const inc = incidents[i];
    const msg = inc?.incidentMessage;
    if (!msg) continue;

    const header = (msg.subject || 'PATH Service Alert').replace(/\s+/g, ' ').trim();
    const rawPre = (msg.preMessage || '').trim();
    const description = rawPre.replace(/\s+/g, ' ').trim();

    const vars = new Map<string, string[]>();
    for (const item of msg.formVariableItems ?? []) {
      if (item?.variableName && Array.isArray(item.val)) {
        vars.set(item.variableName.toLowerCase(), item.val.map((v) => String(v)));
      }
    }

    const formLines = extractPathRoutes((vars.get('lines') ?? []).join(' '));
    const formStatus = (vars.get('status') ?? []).join(' ');
    const stationSet = new Set<string>();
    for (const s of vars.get('station') ?? []) {
      const mapped = PATH_STATION_ALIAS[s.trim().toUpperCase()];
      if (mapped) stationSet.add(mapped);
    }

    const alertRoutes = new Set<string>(formLines);
    let incidentHasSuspension = false;
    let incidentHasDelay = false;
    let matchedClauseStatus = false;

    const clauses = rawPre
      .split(/[.;\n]+/)
      .map((c) => c.replace(/^\s*\d{1,2}:\d{2}\s*[AP]M\s*:\s*/i, '').trim())
      .filter(Boolean);

    for (const clause of clauses) {
      if (FACILITY_ONLY_RE.test(clause)) continue;
      let clauseRoutes = extractPathRoutes(clause);
      for (const r of clauseRoutes) alertRoutes.add(r);
      if (clauseRoutes.length === 0 && !CROSS_HONOR_RE.test(clause) && ALL_LINES_RE.test(clause)) {
        clauseRoutes = [...ALL_PATH_ROUTES];
      }
      if (clauseRoutes.length === 0) continue;

      const isResuming = RESUMING_RE.test(clause);
      const isSuspended = !isResuming && SUSPENDED_RE.test(clause);
      const isDelayed = DELAYED_RE.test(clause);

      if (isSuspended) {
        matchedClauseStatus = true;
        incidentHasSuspension = true;
        for (const r of clauseRoutes) {
          routeState.set(r, 'suspended');
          alertRoutes.add(r);
        }
      } else if (isResuming) {
        matchedClauseStatus = true;
        if (isDelayed) incidentHasDelay = true;
        const next: PathLineState = isDelayed ? 'delayed' : 'normal';
        for (const r of clauseRoutes) {
          routeState.set(r, next);
          alertRoutes.add(r);
        }
      } else if (isDelayed) {
        matchedClauseStatus = true;
        incidentHasDelay = true;
        for (const r of clauseRoutes) {
          routeState.set(r, 'delayed');
          alertRoutes.add(r);
        }
      }
    }

    // Fallback to structured formVariableItems if preMessage had no explicit line-status clause
    if (!matchedClauseStatus && formLines.length > 0 && formStatus) {
      const isResuming = RESUMING_RE.test(formStatus);
      const isSuspended = !isResuming && SUSPENDED_RE.test(formStatus);
      const isDelayed = DELAYED_RE.test(formStatus);
      if (isSuspended) {
        incidentHasSuspension = true;
        for (const r of formLines) routeState.set(r, 'suspended');
      } else if (isResuming) {
        if (isDelayed) incidentHasDelay = true;
        const next: PathLineState = isDelayed ? 'delayed' : 'normal';
        for (const r of formLines) routeState.set(r, next);
      } else if (isDelayed) {
        incidentHasDelay = true;
        for (const r of formLines) routeState.set(r, 'delayed');
      }
    }

    if (alertRoutes.size === 0 && stationSet.size === 0) {
      for (const r of ALL_PATH_ROUTES) alertRoutes.add(r);
    }

    const idStamp = String(inc.ModifiedDate ?? inc.CreatedDate ?? i);
    alerts.push({
      id: `path-alert-${idStamp}-${i}`,
      header,
      description,
      routes: Array.from(alertRoutes),
      stations: Array.from(stationSet),
      effect: incidentHasSuspension
        ? 'NO_SERVICE'
        : incidentHasDelay
          ? 'SIGNIFICANT_DELAYS'
          : 'OTHER_EFFECT',
    });
  }

  const suspendedRoutes = new Set<string>();
  for (const [routeId, state] of routeState.entries()) {
    if (state === 'suspended') suspendedRoutes.add(routeId);
  }

  // Return newest alerts first for display
  alerts.reverse();
  return { alerts, suspendedRoutes };
}

let cachedPathAlerts: { updatedAt: number; data: ParsedPathAlerts } = {
  updatedAt: 0,
  data: { alerts: [], suspendedRoutes: new Set() },
};

async function fetchPathAlerts(nowMs: number): Promise<ParsedPathAlerts> {
  if (nowMs - cachedPathAlerts.updatedAt < PATH_ALERTS_TTL_MS) {
    return cachedPathAlerts.data;
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(PATH_ALERTS_URL, { signal: controller.signal });
    if (!res.ok) {
      return nowMs - cachedPathAlerts.updatedAt < PATH_ALERTS_STALE_MAX_MS
        ? cachedPathAlerts.data
        : { alerts: [], suspendedRoutes: new Set() };
    }
    const parsed = parsePathAlertsResponse(await res.json());
    cachedPathAlerts = { updatedAt: nowMs, data: parsed };
    return parsed;
  } catch {
    return nowMs - cachedPathAlerts.updatedAt < PATH_ALERTS_STALE_MAX_MS
      ? cachedPathAlerts.data
      : { alerts: [], suspendedRoutes: new Set() };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface PathLiveResult {
  healthy: boolean;
  arrivalsByStation: Map<string, ArrivalItem[]>;
  trains: LiveTrain[];
  trips: LiveTripSchedule[];
  alerts: ServiceAlert[];
  suspendedRoutes: string[];
}

export async function fetchLivePathData(staticData: StaticSubwayData): Promise<PathLiveResult> {
  const arrivalsByStation = new Map<string, ArrivalItem[]>();
  const trains: LiveTrain[] = [];
  const trips: LiveTripSchedule[] = [];
  const nowMs = Date.now();

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);

  const alertsPromise = fetchPathAlerts(nowMs);

  try {
    const [res, pathAlerts] = await Promise.all([
      fetch(PATH_PROXY_URL, { signal: controller.signal }),
      alertsPromise,
    ]);
    const suspendedSet = pathAlerts.suspendedRoutes;
    const suspendedRoutes = Array.from(suspendedSet);
    if (!res.ok) {
      return {
        healthy: false,
        arrivalsByStation,
        trains,
        trips,
        alerts: pathAlerts.alerts,
        suspendedRoutes,
      };
    }
    const json = (await res.json()) as RidePathResponse;
    const nowSec = Math.floor(Date.now() / 1000);

    // Index raw upcoming arrivals per station code for train position estimation
    type IndexedMsg = {
      stationCode: string;
      dir: 'N' | 'S';
      target: string;
      routeId: string;
      headSign: string;
      viaHoboken: boolean;
      arrTime: number;
      secsAway: number;
    };

    const byStationCode = new Map<string, IndexedMsg[]>();

    for (const stRes of json.results ?? []) {
      const code = (stRes.consideredStation || '').toUpperCase();
      const stationId = `PATH_${code}`;
      if (!staticData.stops[stationId]) continue;

      const list: ArrivalItem[] = [];
      const idxList: IndexedMsg[] = [];

      for (const dest of stRes.destinations ?? []) {
        const dir: 'N' | 'S' = dest.label === 'ToNJ' ? 'S' : 'N';
        for (let mIdx = 0; mIdx < (dest.messages ?? []).length; mIdx++) {
          const msg = dest.messages[mIdx];
          const rawSec = Number(msg.secondsToArrival);
          if (!Number.isFinite(rawSec)) continue;

          // Compute exact epoch arrival timestamp anchored to lastUpdated when available;
          // drop stale/expired messages instead of clamping them to "Due" indefinitely.
          const updatedMs = Date.parse(msg.lastUpdated);
          const hasUpdated = Number.isFinite(updatedMs);
          const baseSec = hasUpdated ? Math.floor(updatedMs / 1000) : nowSec;
          const rawArrTime = baseSec + rawSec;
          if (
            hasUpdated &&
            (nowSec - baseSec > PATH_MSG_MAX_AGE_SEC || rawArrTime < nowSec - PATH_MSG_EXPIRED_SEC)
          ) {
            continue;
          }
          const arrTime = Math.max(nowSec, rawArrTime);
          const secsAway = Math.max(0, arrTime - nowSec);
          const routeId = mapPathColorToRouteId(msg.lineColor);
          if (suspendedSet.has(routeId)) continue;
          const headSign = (msg.headSign || msg.target || 'PATH').trim();
          const viaHoboken =
            routeId === 'PATH_BLU_YEL' || headSign.toLowerCase().includes('via hoboken');

          let status: ArrivalItem['status'] = 'SCHEDULED';
          const msgText = (msg.arrivalTimeMessage || '').toLowerCase();
          if (msgText.includes('arrived') || secsAway <= 20) {
            status = 'STOPPED_AT';
          } else if (msgText.includes('arriving') || secsAway <= 55) {
            status = 'INCOMING_AT';
          }

          list.push({
            tripId: `path-${code}-${dir}-${msg.target}-${arrTime}-${mIdx}`,
            routeId,
            direction: dir,
            destination: headSign,
            arrivalTime: arrTime,
            departureTime: arrTime,
            stopId: `${stationId}${dir}`,
            status,
            currentStopName:
              status === 'STOPPED_AT'
                ? staticData.stops[stationId].name
                : status === 'INCOMING_AT'
                  ? `Approaching ${staticData.stops[stationId].name.replace(' (PATH)', '')}`
                  : 'PATH Live',
          });

          idxList.push({
            stationCode: code,
            dir,
            target: (msg.target || '').toUpperCase(),
            routeId,
            headSign,
            viaHoboken,
            arrTime,
            secsAway,
          });
        }
      }

      list.sort((a, b) => a.arrivalTime - b.arrivalTime);
      arrivalsByStation.set(stationId, list);
      byStationCode.set(code, idxList);
    }

    // Estimate active PATH train locations along curved tracks from consecutive station countdowns
    const emittedTrainKeys = new Set<string>();

    for (const corridor of PATH_CORRIDORS) {
      for (let i = 1; i < corridor.stops.length; i++) {
        const prevCode = corridor.stops[i - 1];
        const nextCode = corridor.stops[i];
        const segDur = corridor.durations[i - 1];
        const prevId = `PATH_${prevCode}`;
        const nextId = `PATH_${nextCode}`;
        const prevStop = staticData.stops[prevId];
        const nextStop = staticData.stops[nextId];
        if (!prevStop || !nextStop) continue;

        const nextMsgs = (byStationCode.get(nextCode) ?? []).filter((m) => {
          if (m.dir !== corridor.dir || m.target !== corridor.target) return false;
          if (!corridor.routeIds.includes(m.routeId)) return false;
          if (corridor.viaHoboken === true && !m.viaHoboken) return false;
          if (corridor.viaHoboken === false && m.viaHoboken) return false;
          return true;
        });

        const prevMsgs = (byStationCode.get(prevCode) ?? []).filter((m) => {
          if (m.dir !== corridor.dir || m.target !== corridor.target) return false;
          if (!corridor.routeIds.includes(m.routeId)) return false;
          if (corridor.viaHoboken === true && !m.viaHoboken) return false;
          if (corridor.viaHoboken === false && m.viaHoboken) return false;
          return true;
        });

        for (const nm of nextMsgs) {
          // Only consider trains currently between prevStop and nextStop (0 <= secsAway <= segDur)
          if (nm.secsAway > segDur + 20) continue;

          // If prevStop has a matching train arriving BEFORE nm.secsAway, this train hasn't passed prevStop yet
          const notYetDepartedPrev = prevMsgs.some(
            (pm) => pm.secsAway <= nm.secsAway + 15 && pm.secsAway >= Math.max(0, nm.secsAway - segDur - 60)
          );
          if (notYetDepartedPrev) continue;

          // Deduplicate trains shared across overlapping corridors (e.g. EXP -> WTC on Red vs Green)
          const dedupeKey = `${prevCode}-${nextCode}-${nm.routeId}-${Math.round(nm.arrTime / 45)}`;
          if (emittedTrainKeys.has(dedupeKey)) continue;
          emittedTrainKeys.add(dedupeKey);

          const status: TrainStatus =
            nm.secsAway <= 20 ? 'STOPPED_AT' : nm.secsAway <= 50 ? 'INCOMING_AT' : 'IN_TRANSIT_TO';
          const depTime = nm.arrTime - segDur;
          const frac = Math.max(0.05, Math.min(0.96, 1 - nm.secsAway / Math.max(segDur, 30)));

          let lat = nextStop.lat;
          let lon = nextStop.lon;
          let bearing = computeGeoBearing(prevStop.lat, prevStop.lon, nextStop.lat, nextStop.lon);

          if (status !== 'STOPPED_AT') {
            const pose = sampleTrackBetweenStops(
              prevId,
              nextId,
              prevStop.lon,
              prevStop.lat,
              nextStop.lon,
              nextStop.lat,
              frac,
              staticData,
              nm.routeId
            );
            lon = pose.coords[0];
            lat = pose.coords[1];
            bearing = pose.bearing;
          }

          // Build upcoming stops list for TrainInspector
          const upcomingStops: LiveTrain['upcomingStops'] = [];
          let estTime = nm.arrTime;
          for (let k = i; k < Math.min(corridor.stops.length, i + 5); k++) {
            const cCode = corridor.stops[k];
            const cId = `PATH_${cCode}`;
            const st = staticData.stops[cId];
            if (st) {
              upcomingStops.push({
                stationId: cId,
                name: st.name,
                arrivalTime: estTime,
              });
            }
            if (k < corridor.durations.length) {
              estTime += corridor.durations[k];
            }
          }

          trains.push({
            tripId: `path-live-${dedupeKey}`,
            routeId: nm.routeId,
            direction: nm.dir,
            destination: nm.headSign,
            status,
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            bearing: Math.round(bearing),
            prevParentId: prevId,
            nextParentId: nextId,
            prevLat: prevStop.lat,
            prevLon: prevStop.lon,
            nextLat: nextStop.lat,
            nextLon: nextStop.lon,
            depTime,
            arrTime: nm.arrTime,
            nextStationId: nextId,
            nextStationName: nextStop.name,
            upcomingStops,
          });
        }
      }
    }

    // Build deduplicated live PATH trip schedules for destination routing
    const tripBuckets = new Map<
      string,
      {
        corridor: PathCorridorSpec;
        routeId: string;
        headSign: string;
        earliestIdx: number;
        observedTimes: Map<number, number>;
      }
    >();

    interface CorridorProjectionStat {
      cIdx: number;
      corridor: PathCorridorSpec;
      routeId: string;
      headSign: string;
      latestOriginDep: number;
      headwaySec: number | null;
    }
    const activeCorridors: CorridorProjectionStat[] = [];
    const routeHeadways = new Map<string, number>();

    for (let cIdx = 0; cIdx < PATH_CORRIDORS.length; cIdx++) {
      const corridor = PATH_CORRIDORS[cIdx];
      // Precompute remaining travel time from each stop index to the terminal
      const remToEnd = new Array<number>(corridor.stops.length).fill(0);
      for (let i = corridor.stops.length - 2; i >= 0; i--) {
        remToEnd[i] = remToEnd[i + 1] + corridor.durations[i];
      }
      const totalDur = remToEnd[0];

      let originLatest: { dep: number; routeId: string; headSign: string } | null = null;
      let impliedLatest: { dep: number; routeId: string; headSign: string } | null = null;
      const stationGaps: number[] = [];

      for (let i = 0; i < corridor.stops.length; i++) {
        const code = corridor.stops[i];
        const msgs = (byStationCode.get(code) ?? [])
          .filter((m) => {
            if (m.dir !== corridor.dir || m.target !== corridor.target) return false;
            if (!corridor.routeIds.includes(m.routeId)) return false;
            if (corridor.viaHoboken === true && !m.viaHoboken) return false;
            if (corridor.viaHoboken === false && m.viaHoboken) return false;
            return true;
          })
          .sort((a, b) => a.arrTime - b.arrTime);

        const elapsedFromOrigin = totalDur - remToEnd[i];
        for (let j = 0; j < msgs.length; j++) {
          const m = msgs[j];
          const estTerminalArr = m.arrTime + remToEnd[i];
          const bucketKey = `${cIdx}-${m.routeId}-${Math.round(estTerminalArr / 120)}`;
          let bucket = tripBuckets.get(bucketKey);
          if (!bucket) {
            bucket = {
              corridor,
              routeId: m.routeId,
              headSign: m.headSign,
              earliestIdx: i,
              observedTimes: new Map(),
            };
            tripBuckets.set(bucketKey, bucket);
          }
          if (i < bucket.earliestIdx) bucket.earliestIdx = i;
          const prevObs = bucket.observedTimes.get(i);
          if (prevObs === undefined || m.arrTime < prevObs) {
            bucket.observedTimes.set(i, m.arrTime);
          }

          if (i === 0 && (!originLatest || m.arrTime > originLatest.dep)) {
            originLatest = { dep: m.arrTime, routeId: m.routeId, headSign: m.headSign };
          }
          const impliedDep = m.arrTime - elapsedFromOrigin;
          if (!impliedLatest || impliedDep > impliedLatest.dep) {
            impliedLatest = { dep: impliedDep, routeId: m.routeId, headSign: m.headSign };
          }

          if (j > 0) {
            const prev = msgs[j - 1];
            const gap = m.arrTime - prev.arrTime;
            // Skip duplicate/glitch gaps and trains holding at the origin terminal
            if (gap >= 180 && !(i === 0 && prev.secsAway <= 45)) {
              stationGaps.push(gap);
            }
          }
        }
      }

      const anchor =
        originLatest && (!impliedLatest || impliedLatest.dep <= originLatest.dep + 180)
          ? originLatest
          : impliedLatest;
      if (anchor) {
        const headwaySec = stationGaps.length > 0 ? median(stationGaps) : null;
        if (headwaySec !== null) {
          // Use the larger direction's headway so a single bunched pair doesn't under-estimate
          const prev = routeHeadways.get(anchor.routeId) ?? 0;
          if (headwaySec > prev) routeHeadways.set(anchor.routeId, headwaySec);
        }
        activeCorridors.push({
          cIdx,
          corridor,
          routeId: anchor.routeId,
          headSign: anchor.headSign,
          latestOriginDep: anchor.dep,
          headwaySec,
        });
      }
    }

    for (const [key, bucket] of tripBuckets.entries()) {
      const { corridor, earliestIdx, observedTimes } = bucket;
      const stops: LiveTripStop[] = [];
      let runningTime = observedTimes.get(earliestIdx) ?? nowSec;

      for (let k = earliestIdx; k < corridor.stops.length; k++) {
        const obs = observedTimes.get(k);
        if (obs !== undefined && obs >= runningTime - 60) {
          runningTime = Math.max(runningTime, obs);
        }
        const stationId = `PATH_${corridor.stops[k]}`;
        if (staticData.stops[stationId]) {
          stops.push({
            stationId,
            arrTime: runningTime,
            depTime: runningTime,
          });
        }
        if (k < corridor.durations.length) {
          runningTime += corridor.durations[k];
        }
      }

      if (stops.length >= 2) {
        trips.push({
          tripId: `path-trip-${key}`,
          routeId: bucket.routeId,
          direction: corridor.dir,
          destination: bucket.headSign,
          stops,
        });
      }
    }

    // RidePATH only publishes the next ~2 departures per destination (~10–40 min ahead),
    // which is shorter than many MTA-to-PATH rides. Append bundled timetable trips (or
    // headway-estimated trips as fallback) strictly for destination routing — never station
    // boards or live map trains.
    const horizonSec = nowSec + PATH_PROJECTION_HORIZON_SEC;
    const activeByKey = new Map<string, CorridorProjectionStat>();
    const winnerByOd = new Map<string, CorridorProjectionStat>();
    for (const stat of activeCorridors) {
      const originId = `PATH_${stat.corridor.stops[0]}`;
      const targetId = `PATH_${stat.corridor.target}`;
      activeByKey.set(`${stat.routeId}|${stat.corridor.dir}|${originId}|${targetId}`, stat);
      // Avoid double-projecting mutually exclusive services (e.g. JSQ-33S direct vs via Hoboken)
      const odKey = `${stat.corridor.stops[0]}|${stat.corridor.target}|${stat.corridor.dir}`;
      const prev = winnerByOd.get(odKey);
      if (!prev || stat.latestOriginDep > prev.latestOriginDep) {
        winnerByOd.set(odKey, stat);
      }
    }

    const coveredOdKeys = new Set<string>();
    const scheduledCorridorKeys = new Set<string>();
    if (staticData.pathSchedule?.corridors.length) {
      const serviceDays = buildNycServiceDays(nowSec);
      for (const sc of staticData.pathSchedule.corridors) {
        if (suspendedSet.has(sc.routeId)) continue;
        const originId = sc.stops[0];
        const targetId = sc.stops[sc.stops.length - 1];
        const key = `${sc.routeId}|${sc.dir}|${originId}|${targetId}`;
        const odKey = `${originId.replace('PATH_', '')}|${targetId.replace('PATH_', '')}|${sc.dir}`;
        const stat = activeByKey.get(key);

        const windowTrips = expandScheduledCorridorTrips(
          sc,
          serviceDays,
          nowSec - 3600,
          horizonSec,
          staticData
        );
        if (windowTrips.length > 0) {
          scheduledCorridorKeys.add(key);
        }

        let cutoffSec: number;
        if (stat) {
          cutoffSec = stat.latestOriginDep + LIVE_DEDUPE_BUFFER_SEC;
        } else {
          // If the timetable expects a train right now (past 10m to next 15m) yet RidePATH
          // shows zero live trains on this corridor, treat it as suspended/replaced today.
          const expectedNow = windowTrips.some(
            (t) => t.depSec >= nowSec - 600 && t.depSec <= nowSec + 900
          );
          if (expectedNow) continue;
          // Otherwise the corridor simply starts later in the 2-hour window (e.g. 10 AM switch)
          cutoffSec = nowSec + 900;
        }

        let emitted = 0;
        for (const st of windowTrips) {
          if (st.depSec <= cutoffSec || st.depSec > horizonSec) continue;
          trips.push({
            tripId: `path-sched-${sc.id}-${st.depSec}`,
            routeId: sc.routeId,
            direction: sc.dir,
            destination: sc.headsign,
            stops: st.stops,
            timing: 'scheduled',
          });
          emitted++;
        }
        if (emitted > 0) coveredOdKeys.add(odKey);
      }
    }

    // Headway-based fallback: only when no timetable is loaded, or a live corridor has zero
    // scheduled trips around now (e.g. holiday/special service pattern) and no sibling O/D
    // service already covers the upcoming window.
    const fallbackHeadway = defaultPathHeadwaySec(nowSec * 1000);
    for (const [odKey, stat] of winnerByOd.entries()) {
      if (coveredOdKeys.has(odKey) || suspendedSet.has(stat.routeId)) continue;
      const originId = `PATH_${stat.corridor.stops[0]}`;
      const targetId = `PATH_${stat.corridor.target}`;
      const key = `${stat.routeId}|${stat.corridor.dir}|${originId}|${targetId}`;
      // Respect end-of-service: if the timetable had trips recently and simply ended for the night, don't fabricate more
      if (staticData.pathSchedule && scheduledCorridorKeys.has(key)) continue;

      const rawHeadway = routeHeadways.get(stat.routeId) ?? stat.headwaySec ?? fallbackHeadway;
      const clamped = Math.min(
        MAX_PROJECTED_HEADWAY_SEC,
        Math.max(MIN_PROJECTED_HEADWAY_SEC, rawHeadway)
      );
      const headwaySec = Math.round(clamped / 60) * 60;

      let dep = stat.latestOriginDep + headwaySec;
      while (dep <= nowSec) dep += headwaySec;

      while (dep <= horizonSec) {
        const stops: LiveTripStop[] = [];
        let runningTime = dep;
        for (let k = 0; k < stat.corridor.stops.length; k++) {
          const stationId = `PATH_${stat.corridor.stops[k]}`;
          if (staticData.stops[stationId]) {
            stops.push({
              stationId,
              arrTime: runningTime,
              depTime: runningTime,
            });
          }
          if (k < stat.corridor.durations.length) {
            runningTime += stat.corridor.durations[k];
          }
        }
        if (stops.length >= 2) {
          trips.push({
            tripId: `path-est-${stat.cIdx}-${stat.routeId}-${dep}`,
            routeId: stat.routeId,
            direction: stat.corridor.dir,
            destination: stat.headSign,
            stops,
            timing: 'estimated',
          });
        }
        dep += headwaySec;
      }
    }

    return {
      healthy: true,
      arrivalsByStation,
      trains,
      trips,
      alerts: pathAlerts.alerts,
      suspendedRoutes,
    };
  } catch (err) {
    console.warn('PATH live fetch failed (MTA feeds unaffected):', err);
    const fallbackAlerts = await alertsPromise;
    return {
      healthy: false,
      arrivalsByStation,
      trains,
      trips,
      alerts: fallbackAlerts.alerts,
      suspendedRoutes: Array.from(fallbackAlerts.suspendedRoutes),
    };
  } finally {
    window.clearTimeout(timer);
  }
}
