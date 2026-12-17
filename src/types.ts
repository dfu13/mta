export interface RouteMeta {
  id: string;
  shortName: string;
  longName: string;
  color: string;
  textColor: string;
  feed: string;
}

export interface StationPlatform {
  lat: number;
  lon: number;
}

export interface Station {
  id: string;
  name: string;
  lat: number;
  lon: number;
  borough: string;
  stopIds: string[];
  routes: string[];
  northLabel: string;
  southLabel: string;
  northTitle?: string;
  southTitle?: string;
  transfers: string[];
  inSystemTransfers?: string[];
  platforms: StationPlatform[];
}

export interface ParentStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  stationId: string;
}

export interface LineFeature {
  type: 'Feature';
  properties: {
    routeId: string;
    routes?: string[];
    trunk: string;
    system?: 'MTA' | 'PATH';
    color: string;
    offsetSlot: number;
    shapeId?: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface ConnectorFeature {
  type: 'Feature';
  properties: {
    stationId: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface StationAreaFeature {
  type: 'Feature';
  properties: {
    stationId: string;
    stationIds?: string[];
    name: string;
    isComplex: number;
    isPath: number;
  };
  geometry:
    | {
        type: 'Polygon';
        coordinates: [number, number][][];
      }
    | {
        type: 'MultiPolygon';
        coordinates: [number, number][][][];
      };
}

/** Compact entrance tuple: [lon, lat, stationId, kind (0=entry, 1=ADA elevator/ramp, 2=exit-only), label] */
export type SubwayEntranceTuple = [number, number, string, 0 | 1 | 2, string];

export interface PathScheduledCorridor {
  id: string;
  routeId: string;
  dir: 'N' | 'S';
  headsign: string;
  stops: string[];
  /** Compact trips: [originMinFromMidnight, offsetMin1, ...]; -1 = stop skipped (e.g. overnight closure) */
  weekday: number[][];
  saturday: number[][];
  sunday: number[][];
}

export interface PathScheduleData {
  generatedAt: string;
  source: string;
  corridors: PathScheduledCorridor[];
}

export interface StaticSubwayData {
  routes: Record<string, RouteMeta>;
  stations: Station[];
  stops: Record<string, ParentStop>;
  segments: Record<string, [number, number][]>;
  connectors: {
    type: 'FeatureCollection';
    features: ConnectorFeature[];
  };
  stationAreas?: {
    type: 'FeatureCollection';
    features: StationAreaFeature[];
  };
  lines: {
    type: 'FeatureCollection';
    features: LineFeature[];
  };
  /** Precomputed OSM street-grid pedestrian walking seconds keyed by sorted "stationA|stationB" */
  transferWalkSec?: Record<string, number>;
  pathSchedule?: PathScheduleData;
  entrances?: SubwayEntranceTuple[];
}

export interface WalkEstimate {
  /** Walking distance in miles (street-grid distance when routed, straight-line when fallback). */
  distanceMiles: number;
  /** Walking duration in seconds. */
  durationSec: number;
  /** True when computed via OSM street-grid pedestrian routing; false when math fallback. */
  routed: boolean;
}

export type TrainStatus = 'STOPPED_AT' | 'INCOMING_AT' | 'IN_TRANSIT_TO';

export interface LiveTrain {
  tripId: string;
  routeId: string;
  direction: 'N' | 'S';
  destination: string;
  status: TrainStatus;
  lat: number;
  lon: number;
  bearing: number;
  prevParentId: string;
  nextParentId: string;
  prevLat: number;
  prevLon: number;
  nextLat: number;
  nextLon: number;
  depTime: number;
  arrTime: number;
  nextStationId: string;
  nextStationName: string;
  upcomingStops: {
    stationId: string;
    name: string;
    arrivalTime: number;
  }[];
}

export interface ArrivalItem {
  tripId: string;
  routeId: string;
  direction: 'N' | 'S';
  destination: string;
  arrivalTime: number;
  departureTime: number;
  stopId: string;
  status: TrainStatus | 'SCHEDULED';
  currentStopName?: string;
  /** Omitted or 'live' for real-time countdowns; 'scheduled' for bundled timetable rows. */
  timing?: TripTiming;
}

export interface ServiceAlert {
  id: string;
  header: string;
  description: string;
  routes: string[];
  stations: string[];
  effect: string;
}

export interface LiveFeedResponse {
  updatedAt: number;
  feedsHealthy: number;
  feedsTotal: number;
  trainCount: number;
  trains: LiveTrain[];
  nextByStation: Record<string, ArrivalItem[]>;
  alerts: ServiceAlert[];
}

export interface StationDeparturesResponse {
  updatedAt: number;
  station: Station;
  northbound: ArrivalItem[];
  southbound: ArrivalItem[];
  alerts: ServiceAlert[];
  approachingTrains: LiveTrain[];
  suspendedRoutes?: string[];
}

export type DestinationIcon = 'home' | 'work' | 'gym' | 'school' | 'pin';

export interface DestinationSchedule {
  /** JS weekday indices: 0 = Sun, 1 = Mon, ..., 6 = Sat */
  days: number[];
  /** Active 00:00–24:00 on every selected day */
  allDay: boolean;
  /** 24-hour 'HH:MM' in America/New_York */
  startTime: string;
  /** 24-hour 'HH:MM' in America/New_York (if < startTime and !allDay, spans midnight) */
  endTime: string;
}

export interface PinnedLocation {
  lat: number;
  lon: number;
  label: string;
}

export interface SavedDestination {
  id: string;
  label: string;
  icon: DestinationIcon;
  /** Empty string when this destination is a custom map pin rather than a subway station */
  stationId: string;
  /** Present when this destination is a dropped pin on the map */
  pin?: PinnedLocation;
  schedule: DestinationSchedule;
}

export interface LiveTripStop {
  stationId: string;
  parentStopId?: string;
  arrTime: number;
  depTime: number;
}

export type TripTiming = 'live' | 'scheduled' | 'estimated';

export interface LiveTripSchedule {
  tripId: string;
  routeId: string;
  direction: 'N' | 'S';
  destination: string;
  stops: LiveTripStop[];
  /** Omitted or 'live' for real-time feeds; 'scheduled' for bundled timetable; 'estimated' for headway fallback. */
  timing?: TripTiming;
}

export interface TripProgressState {
  /** Which leg index the rider is currently boarded on (null = before boarding or between legs). */
  boardedLegIndex: number | null;
  boardedSource: 'manual' | 'auto' | null;
  /** Highest leg index the rider has exited (auto-arrived or manually marked off). */
  completedLegIndex: number | null;
  /** Live [lon, lat] position of the active train so the map trims already-passed track behind it. */
  activeLegTrainCoords?: [number, number] | null;
}
