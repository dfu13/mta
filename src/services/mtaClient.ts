import type {
  ArrivalItem,
  LiveFeedResponse,
  LiveTrain,
  LiveTripSchedule,
  LiveTripStop,
  ServiceAlert,
  Station,
  StationDeparturesResponse,
  StaticSubwayData,
  TrainStatus,
} from '../types';
import { decodeGtfsRtFeed } from '../utils/gtfsRtDecoder';
import { computeGeoBearing, sampleTrackBetweenStops } from '../utils/transit';
import { fetchLivePathData } from './pathClient';

const FEED_NAMES = [
  'gtfs',
  'gtfs-ace',
  'gtfs-bdfm',
  'gtfs-g',
  'gtfs-jz',
  'gtfs-nqrw',
  'gtfs-l',
  'gtfs-si',
] as const;

const V2_BASE = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct-v2%2F';
const V1_BASE = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2F';
const ALERTS_URL =
  'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/camsys%2Fsubway-alerts.json';

const ALERTS_TTL_MS = 60_000;

export interface LiveClientSnapshot extends LiveFeedResponse {
  arrivalsByStation: Map<string, ArrivalItem[]>;
  trips: LiveTripSchedule[];
  suspendedRoutes: string[];
}

let cachedAlerts: { updatedAt: number; alerts: ServiceAlert[] } = {
  updatedAt: 0,
  alerts: [],
};

function parseStopId(rawStopId: string): { parentId: string; dir: 'N' | 'S' } {
  if (rawStopId.endsWith('N')) return { parentId: rawStopId.slice(0, -1), dir: 'N' };
  if (rawStopId.endsWith('S')) return { parentId: rawStopId.slice(0, -1), dir: 'S' };
  return { parentId: rawStopId, dir: 'N' };
}

function normalizeRouteId(raw: string): string {
  const r = (raw || '').trim().toUpperCase();
  if (r === 'SIR') return 'SI';
  if (r === '5X') return '5';
  return r;
}

function mapVehicleStatus(code: number): TrainStatus {
  if (code === 1) return 'STOPPED_AT';
  if (code === 0) return 'INCOMING_AT';
  return 'IN_TRANSIT_TO';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

async function fetchFeedBuffer(feedName: string): Promise<Uint8Array | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 9000);
  try {
    let res = await fetch(`${V2_BASE}${feedName}`, { signal: controller.signal });
    if (!res.ok) {
      res = await fetch(`${V1_BASE}${feedName}`, { signal: controller.signal });
    }
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchServiceAlerts(staticData: StaticSubwayData): Promise<ServiceAlert[]> {
  const nowMs = Date.now();
  if (nowMs - cachedAlerts.updatedAt < ALERTS_TTL_MS && cachedAlerts.updatedAt > 0) {
    return cachedAlerts.alerts;
  }
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    const res = await fetch(ALERTS_URL, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!res.ok) return cachedAlerts.alerts;

    const json = (await res.json()) as {
      entity?: Array<{
        id?: string;
        alert?: {
          active_period?: Array<{ start?: number; end?: number }>;
          informed_entity?: Array<{ route_id?: string; stop_id?: string }>;
          header_text?: { translation?: Array<{ text?: string; language?: string }> };
          description_text?: { translation?: Array<{ text?: string; language?: string }> };
          effect?: string;
        };
      }>;
    };

    const nowSec = Math.floor(nowMs / 1000);
    const parsed: ServiceAlert[] = [];

    for (const ent of json.entity ?? []) {
      const a = ent.alert;
      if (!a) continue;
      const periods = a.active_period ?? [];
      if (periods.length > 0) {
        const activeNow = periods.some((p) => {
          const start = p.start ?? 0;
          const end = p.end ?? Number.MAX_SAFE_INTEGER;
          return nowSec >= start && nowSec <= end;
        });
        if (!activeNow) continue;
      }

      const header =
        a.header_text?.translation?.find((t) => t.language === 'en')?.text ??
        a.header_text?.translation?.[0]?.text ??
        '';
      if (!header) continue;

      const description =
        a.description_text?.translation?.find((t) => t.language === 'en')?.text ??
        a.description_text?.translation?.[0]?.text ??
        '';

      const routeSet = new Set<string>();
      const stationSet = new Set<string>();
      for (const ie of a.informed_entity ?? []) {
        if (ie.route_id) routeSet.add(normalizeRouteId(ie.route_id));
        if (ie.stop_id) {
          const { parentId } = parseStopId(ie.stop_id);
          const parentStop = staticData.stops[parentId];
          if (parentStop) stationSet.add(parentStop.stationId);
        }
      }

      if (routeSet.size === 0 && stationSet.size === 0) continue;

      parsed.push({
        id: ent.id || String(parsed.length),
        header: header.replace(/\s+/g, ' ').trim(),
        description: description.replace(/\s+/g, ' ').trim().slice(0, 320),
        routes: Array.from(routeSet),
        stations: Array.from(stationSet),
        effect: a.effect || 'OTHER_EFFECT',
      });
    }

    cachedAlerts = { updatedAt: nowMs, alerts: parsed.slice(0, 40) };
    return cachedAlerts.alerts;
  } catch {
    return cachedAlerts.alerts;
  }
}

export async function loadStaticSubwayData(): Promise<StaticSubwayData> {
  const [subwayRes, pathSchedRes, entrancesRes] = await Promise.all([
    fetch('/subway-static.json'),
    fetch('/path-schedule.json').catch(() => null),
    fetch('/subway-entrances.json').catch(() => null),
  ]);
  if (!subwayRes.ok) throw new Error('Failed to load static NYC subway data');
  const data = (await subwayRes.json()) as StaticSubwayData;
  if (pathSchedRes && pathSchedRes.ok) {
    try {
      data.pathSchedule = await pathSchedRes.json();
    } catch {
      // Fall back to headway-based PATH projection if schedule JSON cannot be parsed
    }
  }
  if (entrancesRes && entrancesRes.ok) {
    try {
      const parsed = (await entrancesRes.json()) as { entrances?: StaticSubwayData['entrances'] };
      if (Array.isArray(parsed.entrances)) {
        data.entrances = parsed.entrances;
      }
    } catch {
      // Ignore entrance JSON parse failures
    }
  }
  return data;
}

export async function fetchLiveMtaSnapshot(
  staticData: StaticSubwayData
): Promise<LiveClientSnapshot> {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  const [buffers, alerts, pathLive] = await Promise.all([
    Promise.all(FEED_NAMES.map((name) => fetchFeedBuffer(name))),
    fetchServiceAlerts(staticData),
    fetchLivePathData(staticData),
  ]);

  let feedsHealthy = 0;
  const trains: LiveTrain[] = [];
  const trips: LiveTripSchedule[] = [];
  const arrivalsByStation = new Map<string, ArrivalItem[]>();
  const seenTrips = new Set<string>();

  for (let i = 0; i < buffers.length; i++) {
    const buf = buffers[i];
    if (!buf) continue;
    try {
      const decoded = decodeGtfsRtFeed(buf);
      feedsHealthy++;

      const vehiclesByTrip = new Map(
        decoded.vehicles.map((v) => [
          v.tripId,
          {
            stopId: v.stopId,
            status: mapVehicleStatus(v.currentStatus),
          },
        ])
      );

      for (const tu of decoded.tripUpdates) {
        const tripId = tu.tripId;
        const routeId = normalizeRouteId(tu.routeId);
        if (!routeId || seenTrips.has(tripId)) continue;
        seenTrips.add(tripId);

        const stopTimes: Array<{
          rawStopId: string;
          parentId: string;
          stationId: string;
          dir: 'N' | 'S';
          arrTime: number;
          depTime: number;
        }> = [];

        for (const stu of tu.stopTimeUpdates) {
          if (!stu.stopId) continue;
          const { parentId, dir } = parseStopId(stu.stopId);
          const stopMeta = staticData.stops[parentId];
          if (!stopMeta) continue;
          const arrTime = stu.arrivalTime || stu.departureTime;
          const depTime = stu.departureTime || arrTime;
          if (!arrTime) continue;

          stopTimes.push({
            rawStopId: stu.stopId,
            parentId,
            stationId: stopMeta.stationId,
            dir,
            arrTime,
            depTime,
          });
        }

        if (stopTimes.length === 0) continue;

        const lastStop = stopTimes[stopTimes.length - 1];
        const destination = staticData.stops[lastStop.parentId]?.name || 'Terminal';
        const direction = lastStop.dir;
        const veh = vehiclesByTrip.get(tripId);

        let currentIdx = -1;
        let status: TrainStatus = 'IN_TRANSIT_TO';

        if (veh && veh.stopId) {
          const vehParsed = parseStopId(veh.stopId);
          currentIdx = stopTimes.findIndex(
            (st) => st.rawStopId === veh.stopId || st.parentId === vehParsed.parentId
          );
          status = veh.status;
        }

        if (currentIdx === -1) {
          currentIdx = stopTimes.findIndex((st) => st.arrTime >= nowSec - 15);
          if (currentIdx !== -1) {
            const target = stopTimes[currentIdx];
            if (Math.abs(target.arrTime - nowSec) <= 20) {
              status = 'STOPPED_AT';
            } else if (target.arrTime - nowSec <= 40) {
              status = 'INCOMING_AT';
            } else {
              status = 'IN_TRANSIT_TO';
            }
          }
        }

        const currentStopName =
          currentIdx >= 0 ? staticData.stops[stopTimes[currentIdx].parentId]?.name : undefined;

        const tripStops: LiveTripStop[] = [];
        for (let k = 0; k < stopTimes.length; k++) {
          const st = stopTimes[k];
          if (st.depTime >= nowSec - 30 && st.arrTime <= nowSec + 7200) {
            const prev = tripStops[tripStops.length - 1];
            if (!prev || prev.stationId !== st.stationId) {
              tripStops.push({
                stationId: st.stationId,
                parentStopId: st.parentId,
                arrTime: st.arrTime,
                depTime: st.depTime,
              });
            }
          }
          if (st.arrTime < nowSec - 25 || st.arrTime > nowSec + 5400) continue;

          const arrStatus: ArrivalItem['status'] = k === currentIdx ? status : 'SCHEDULED';
          let bucket = arrivalsByStation.get(st.stationId);
          if (!bucket) {
            bucket = [];
            arrivalsByStation.set(st.stationId, bucket);
          }
          bucket.push({
            tripId,
            routeId,
            direction: st.dir,
            destination,
            arrivalTime: st.arrTime,
            departureTime: st.depTime,
            stopId: st.rawStopId,
            status: arrStatus,
            currentStopName,
          });
        }

        if (tripStops.length >= 2) {
          trips.push({
            tripId,
            routeId,
            direction,
            destination,
            stops: tripStops,
          });
        }

        if (currentIdx === -1) continue;
        const nextSt = stopTimes[currentIdx];
        const firstTime = stopTimes[0].arrTime;
        const lastTime = stopTimes[stopTimes.length - 1].depTime;

        const isActive =
          (firstTime <= nowSec + 90 || (Boolean(veh) && nextSt.arrTime <= nowSec + 180)) &&
          lastTime >= nowSec - 30;
        if (!isActive) continue;

        const nextCoord = staticData.stops[nextSt.parentId];
        if (!nextCoord) continue;

        let prevParentId = nextSt.parentId;
        const nextParentId = nextSt.parentId;
        let prevLat = nextCoord.lat;
        let prevLon = nextCoord.lon;
        const nextLat = nextCoord.lat;
        const nextLon = nextCoord.lon;
        let depTime = nowSec;
        let arrTime = nextSt.arrTime;
        let lat = nextCoord.lat;
        let lon = nextCoord.lon;
        let bearing = 0;

        if (status === 'STOPPED_AT') {
          depTime = nextSt.depTime;
          arrTime = nextSt.depTime;
          const afterSt = stopTimes[currentIdx + 1];
          const beforeSt = stopTimes[currentIdx - 1];
          if (afterSt && staticData.stops[afterSt.parentId]) {
            const ac = staticData.stops[afterSt.parentId];
            bearing = computeGeoBearing(lat, lon, ac.lat, ac.lon);
          } else if (beforeSt && staticData.stops[beforeSt.parentId]) {
            const bc = staticData.stops[beforeSt.parentId];
            bearing = computeGeoBearing(bc.lat, bc.lon, lat, lon);
          }
        } else if (currentIdx > 0) {
          const prevSt = stopTimes[currentIdx - 1];
          const prevCoord = staticData.stops[prevSt.parentId];
          if (prevCoord) {
            prevParentId = prevSt.parentId;
            prevLat = prevCoord.lat;
            prevLon = prevCoord.lon;
            depTime = prevSt.depTime || prevSt.arrTime;
            arrTime = nextSt.arrTime;
            const span = Math.max(arrTime - depTime, 20);
            let frac = clamp((nowSec - depTime) / span, 0.06, 0.94);
            if (status === 'INCOMING_AT') frac = Math.max(frac, 0.86);

            const pose = sampleTrackBetweenStops(
              prevParentId,
              nextParentId,
              prevLon,
              prevLat,
              nextLon,
              nextLat,
              frac,
              staticData,
              routeId
            );
            lon = pose.coords[0];
            lat = pose.coords[1];
            bearing = pose.bearing;
          }
        } else {
          const afterSt = stopTimes[1];
          if (afterSt && staticData.stops[afterSt.parentId]) {
            const ac = staticData.stops[afterSt.parentId];
            bearing = computeGeoBearing(lat, lon, ac.lat, ac.lon);
          }
        }

        const upcomingStops = stopTimes.slice(currentIdx, currentIdx + 5).map((st) => ({
          stationId: st.stationId,
          name: staticData.stops[st.parentId]?.name || st.parentId,
          arrivalTime: st.arrTime,
        }));

        trains.push({
          tripId,
          routeId,
          direction,
          destination,
          status,
          lat: Number(lat.toFixed(6)),
          lon: Number(lon.toFixed(6)),
          bearing: Math.round(bearing),
          prevParentId,
          nextParentId,
          prevLat,
          prevLon,
          nextLat,
          nextLon,
          depTime,
          arrTime,
          nextStationId: nextSt.stationId,
          nextStationName: nextCoord.name,
          upcomingStops,
        });
      }
    } catch (err) {
      console.error(`Failed decoding MTA feed ${FEED_NAMES[i]}:`, err);
    }
  }

  // Merge live PATH arrivals, estimated trains, and trip schedules
  if (pathLive.healthy) {
    for (const [stId, list] of pathLive.arrivalsByStation.entries()) {
      const existing = arrivalsByStation.get(stId) ?? [];
      arrivalsByStation.set(stId, [...existing, ...list]);
    }
    trains.push(...pathLive.trains);
    trips.push(...pathLive.trips);
  }

  const nextByStation: Record<string, ArrivalItem[]> = {};
  for (const [stId, list] of arrivalsByStation.entries()) {
    list.sort((a, b) => a.arrivalTime - b.arrivalTime);
    const deduped: ArrivalItem[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const key = `${item.tripId}:${item.direction}`;
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(item);
      }
    }
    arrivalsByStation.set(stId, deduped);
    nextByStation[stId] = deduped.slice(0, 4);
  }

  const combinedAlerts =
    pathLive.alerts.length > 0 ? [...pathLive.alerts, ...alerts] : alerts;

  return {
    updatedAt: nowMs,
    feedsHealthy,
    feedsTotal: FEED_NAMES.length,
    trainCount: trains.length,
    trains,
    nextByStation,
    alerts: combinedAlerts,
    arrivalsByStation,
    trips,
    suspendedRoutes: pathLive.suspendedRoutes,
  };
}

function mergePathScheduledDepartures(
  stationId: string,
  liveArrivals: ArrivalItem[],
  live: LiveClientSnapshot
): ArrivalItem[] {
  const nowSec = Math.floor(live.updatedAt / 1000);
  const latestLiveByRouteDir = new Map<string, number>();
  for (const a of liveArrivals) {
    const key = `${a.routeId}:${a.direction}`;
    const prev = latestLiveByRouteDir.get(key);
    if (prev === undefined || a.arrivalTime > prev) {
      latestLiveByRouteDir.set(key, a.arrivalTime);
    }
  }

  // Collect candidate PATH departures from bundled timetable (and upstream-observed live trips
  // not yet in this station's 2-train RidePATH window), skipping terminating stops and headway guesses.
  const candidates: ArrivalItem[] = [];
  for (const trip of live.trips) {
    if (!trip.routeId.startsWith('PATH') || trip.timing === 'estimated') continue;
    const stopIdx = trip.stops.findIndex((s) => s.stationId === stationId);
    if (stopIdx === -1 || stopIdx === trip.stops.length - 1) continue;
    const st = trip.stops[stopIdx];
    if (st.arrTime < nowSec - 25 || st.arrTime > nowSec + 7200) continue;

    const latestLive = latestLiveByRouteDir.get(`${trip.routeId}:${trip.direction}`);
    if (latestLive !== undefined && st.arrTime <= latestLive + 180) continue;

    candidates.push({
      tripId: trip.tripId,
      routeId: trip.routeId,
      direction: trip.direction,
      destination: trip.destination,
      arrivalTime: st.arrTime,
      departureTime: st.depTime,
      stopId: `${stationId}${trip.direction}`,
      status: 'SCHEDULED',
      timing: 'scheduled',
    });
  }

  candidates.sort((a, b) => a.arrivalTime - b.arrivalTime);

  const merged: ArrivalItem[] = [...liveArrivals];
  for (const cand of candidates) {
    const candDest = cand.destination.toLowerCase();
    const isDup = merged.some(
      (m) =>
        m.direction === cand.direction &&
        (m.routeId === cand.routeId || m.destination.toLowerCase() === candDest) &&
        Math.abs(m.arrivalTime - cand.arrivalTime) <= 180
    );
    if (!isDup) merged.push(cand);
  }

  merged.sort((a, b) => a.arrivalTime - b.arrivalTime);
  return merged;
}

export function buildStationDepartures(
  station: Station,
  live: LiveClientSnapshot
): StationDeparturesResponse {
  const raw = live.arrivalsByStation.get(station.id) ?? [];
  const all = station.id.startsWith('PATH_')
    ? mergePathScheduledDepartures(station.id, raw, live)
    : raw;
  const northbound = all.filter((a) => a.direction === 'N').slice(0, 24);
  const southbound = all.filter((a) => a.direction === 'S').slice(0, 24);

  const stationRouteSet = new Set(station.routes);
  if (stationRouteSet.has('PATH_BLU') || stationRouteSet.has('PATH_YEL')) {
    stationRouteSet.add('PATH_BLU_YEL');
  }
  const relevantAlerts = live.alerts.filter(
    (al) =>
      al.stations.includes(station.id) ||
      al.routes.some((r) => stationRouteSet.has(r))
  );

  const suspendedSet = new Set(live.suspendedRoutes);
  const suspendedRoutes = station.routes.filter((r) => suspendedSet.has(r));

  const approachingTrains = live.trains.filter(
    (t) =>
      t.nextStationId === station.id ||
      t.upcomingStops.some((u) => u.stationId === station.id)
  );

  return {
    updatedAt: live.updatedAt,
    station,
    northbound,
    southbound,
    alerts: relevantAlerts.slice(0, 6),
    approachingTrains: approachingTrains.slice(0, 20),
    suspendedRoutes,
  };
}
