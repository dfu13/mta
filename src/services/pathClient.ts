import type {
  ArrivalItem,
  LiveTrain,
  LiveTripSchedule,
  LiveTripStop,
  StaticSubwayData,
  TrainStatus,
} from '../types';
import { computeGeoBearing, sampleAlongPolyline } from '../utils/transit';

const PATH_PROXY_URL = 'https://path-proxy.dfu-lfhs.workers.dev/';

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

export interface PathLiveResult {
  healthy: boolean;
  arrivalsByStation: Map<string, ArrivalItem[]>;
  trains: LiveTrain[];
  trips: LiveTripSchedule[];
}

export async function fetchLivePathData(staticData: StaticSubwayData): Promise<PathLiveResult> {
  const arrivalsByStation = new Map<string, ArrivalItem[]>();
  const trains: LiveTrain[] = [];
  const trips: LiveTripSchedule[] = [];

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(PATH_PROXY_URL, { signal: controller.signal });
    if (!res.ok) {
      return { healthy: false, arrivalsByStation, trains, trips };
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

          // Compute exact epoch arrival timestamp anchored to lastUpdated when available
          const updatedMs = Date.parse(msg.lastUpdated);
          const baseSec = Number.isFinite(updatedMs) ? Math.floor(updatedMs / 1000) : nowSec;
          const arrTime = Math.max(nowSec, baseSec + rawSec);
          const secsAway = Math.max(0, arrTime - nowSec);
          const routeId = mapPathColorToRouteId(msg.lineColor);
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
    const segments = staticData.segments;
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
            const fKey = `${prevId}|${nextId}`;
            const rKey = `${nextId}|${prevId}`;
            if (segments[fKey]) {
              const pose = sampleAlongPolyline(segments[fKey], frac, false);
              lon = pose.coords[0];
              lat = pose.coords[1];
              bearing = pose.bearing;
            } else if (segments[rKey]) {
              const pose = sampleAlongPolyline(segments[rKey], frac, true);
              lon = pose.coords[0];
              lat = pose.coords[1];
              bearing = pose.bearing;
            } else {
              lat = prevStop.lat + (nextStop.lat - prevStop.lat) * frac;
              lon = prevStop.lon + (nextStop.lon - prevStop.lon) * frac;
            }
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

    for (let cIdx = 0; cIdx < PATH_CORRIDORS.length; cIdx++) {
      const corridor = PATH_CORRIDORS[cIdx];
      // Precompute remaining travel time from each stop index to the terminal
      const remToEnd = new Array<number>(corridor.stops.length).fill(0);
      for (let i = corridor.stops.length - 2; i >= 0; i--) {
        remToEnd[i] = remToEnd[i + 1] + corridor.durations[i];
      }

      for (let i = 0; i < corridor.stops.length; i++) {
        const code = corridor.stops[i];
        const msgs = (byStationCode.get(code) ?? []).filter((m) => {
          if (m.dir !== corridor.dir || m.target !== corridor.target) return false;
          if (!corridor.routeIds.includes(m.routeId)) return false;
          if (corridor.viaHoboken === true && !m.viaHoboken) return false;
          if (corridor.viaHoboken === false && m.viaHoboken) return false;
          return true;
        });

        for (const m of msgs) {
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
        }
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

    return { healthy: true, arrivalsByStation, trains, trips };
  } catch (err) {
    console.warn('PATH live fetch failed (MTA feeds unaffected):', err);
    return { healthy: false, arrivalsByStation, trains, trips };
  } finally {
    window.clearTimeout(timer);
  }
}
