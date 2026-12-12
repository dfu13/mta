/**
 * Lightweight, zero-dependency GTFS-Realtime protobuf wire decoder for browsers.
 * Decodes FeedMessage -> FeedEntity -> TripUpdate & VehiclePosition directly from
 * official MTA GTFS-RT v2 binary feeds.
 */

export interface DecodedStopTimeUpdate {
  stopSequence: number;
  stopId: string;
  arrivalTime: number;
  departureTime: number;
}

export interface DecodedTripUpdate {
  tripId: string;
  routeId: string;
  stopTimeUpdates: DecodedStopTimeUpdate[];
}

export interface DecodedVehiclePosition {
  tripId: string;
  routeId: string;
  currentStopSequence: number;
  currentStatus: number; // 0 = INCOMING_AT, 1 = STOPPED_AT, 2 = IN_TRANSIT_TO
  timestamp: number;
  stopId: string;
}

export interface DecodedFeedMessage {
  tripUpdates: DecodedTripUpdate[];
  vehicles: DecodedVehiclePosition[];
}

const textDecoder = new TextDecoder('utf-8');

class ProtoReader {
  private buf: Uint8Array;
  pos: number;
  readonly end: number;

  constructor(buf: Uint8Array, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }

  readVarint(): number {
    let result = 0;
    let multiplier = 1;
    while (this.pos < this.end) {
      const byte = this.buf[this.pos++];
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) break;
      multiplier *= 128;
    }
    return result;
  }

  readBytes(): Uint8Array {
    const len = this.readVarint();
    const start = this.pos;
    this.pos = Math.min(this.pos + len, this.end);
    return this.buf.subarray(start, this.pos);
  }

  readString(): string {
    return textDecoder.decode(this.readBytes());
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0: // varint
        this.readVarint();
        break;
      case 1: // 64-bit
        this.pos += 8;
        break;
      case 2: {
        // length-delimited
        const len = this.readVarint();
        this.pos += len;
        break;
      }
      case 3: // start group (deprecated)
        while (this.pos < this.end) {
          const tag = this.readVarint();
          const wt = tag & 7;
          if (wt === 4) break;
          this.skip(wt);
        }
        break;
      case 5: // 32-bit
        this.pos += 4;
        break;
      default:
        this.pos = this.end;
    }
  }
}

function decodeTripDescriptor(bytes: Uint8Array): { tripId: string; routeId: string } {
  const r = new ProtoReader(bytes);
  let tripId = '';
  let routeId = '';
  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      tripId = r.readString();
    } else if (field === 5 && wire === 2) {
      routeId = r.readString();
    } else {
      r.skip(wire);
    }
  }
  return { tripId, routeId };
}

function decodeStopTimeEvent(bytes: Uint8Array): number {
  const r = new ProtoReader(bytes);
  let time = 0;
  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 2 && wire === 0) {
      time = r.readVarint();
    } else {
      r.skip(wire);
    }
  }
  return time;
}

function decodeStopTimeUpdate(bytes: Uint8Array): DecodedStopTimeUpdate {
  const r = new ProtoReader(bytes);
  let stopSequence = 0;
  let stopId = '';
  let arrivalTime = 0;
  let departureTime = 0;

  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 0) {
      stopSequence = r.readVarint();
    } else if (field === 2 && wire === 2) {
      arrivalTime = decodeStopTimeEvent(r.readBytes());
    } else if (field === 3 && wire === 2) {
      departureTime = decodeStopTimeEvent(r.readBytes());
    } else if (field === 4 && wire === 2) {
      stopId = r.readString();
    } else {
      r.skip(wire);
    }
  }
  return { stopSequence, stopId, arrivalTime, departureTime };
}

function decodeTripUpdate(bytes: Uint8Array): DecodedTripUpdate | null {
  const r = new ProtoReader(bytes);
  let tripId = '';
  let routeId = '';
  const stopTimeUpdates: DecodedStopTimeUpdate[] = [];

  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const td = decodeTripDescriptor(r.readBytes());
      tripId = td.tripId;
      routeId = td.routeId;
    } else if (field === 2 && wire === 2) {
      stopTimeUpdates.push(decodeStopTimeUpdate(r.readBytes()));
    } else {
      r.skip(wire);
    }
  }
  if (!tripId) return null;
  return { tripId, routeId, stopTimeUpdates };
}

function decodeVehiclePosition(bytes: Uint8Array): DecodedVehiclePosition | null {
  const r = new ProtoReader(bytes);
  let tripId = '';
  let routeId = '';
  let currentStopSequence = 0;
  let currentStatus = 2; // default IN_TRANSIT_TO
  let timestamp = 0;
  let stopId = '';

  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const td = decodeTripDescriptor(r.readBytes());
      tripId = td.tripId;
      routeId = td.routeId;
    } else if (field === 3 && wire === 0) {
      currentStopSequence = r.readVarint();
    } else if (field === 4 && wire === 0) {
      currentStatus = r.readVarint();
    } else if (field === 5 && wire === 0) {
      timestamp = r.readVarint();
    } else if (field === 7 && wire === 2) {
      stopId = r.readString();
    } else {
      r.skip(wire);
    }
  }
  if (!tripId) return null;
  return { tripId, routeId, currentStopSequence, currentStatus, timestamp, stopId };
}

export function decodeGtfsRtFeed(buffer: Uint8Array): DecodedFeedMessage {
  const r = new ProtoReader(buffer);
  const tripUpdates: DecodedTripUpdate[] = [];
  const vehicles: DecodedVehiclePosition[] = [];

  while (r.pos < r.end) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;

    if (field === 2 && wire === 2) {
      const entityBytes = r.readBytes();
      const er = new ProtoReader(entityBytes);
      while (er.pos < er.end) {
        const etag = er.readVarint();
        const efield = etag >>> 3;
        const ewire = etag & 7;
        if (efield === 3 && ewire === 2) {
          const tu = decodeTripUpdate(er.readBytes());
          if (tu) tripUpdates.push(tu);
        } else if (efield === 4 && ewire === 2) {
          const vp = decodeVehiclePosition(er.readBytes());
          if (vp) vehicles.push(vp);
        } else {
          er.skip(ewire);
        }
      }
    } else {
      r.skip(wire);
    }
  }

  return { tripUpdates, vehicles };
}
