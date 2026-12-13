import type { LiveTrain, RouteMeta } from '../types';

export const ROUTE_COLORS: Record<string, { bg: string; fg: string; label: string }> = {
  '1': { bg: '#D82233', fg: '#FFFFFF', label: '1' },
  '2': { bg: '#D82233', fg: '#FFFFFF', label: '2' },
  '3': { bg: '#D82233', fg: '#FFFFFF', label: '3' },
  '4': { bg: '#009952', fg: '#FFFFFF', label: '4' },
  '5': { bg: '#009952', fg: '#FFFFFF', label: '5' },
  '6': { bg: '#009952', fg: '#FFFFFF', label: '6' },
  '6X': { bg: '#009952', fg: '#FFFFFF', label: '6' },
  '7': { bg: '#9A38A1', fg: '#FFFFFF', label: '7' },
  '7X': { bg: '#9A38A1', fg: '#FFFFFF', label: '7' },
  A: { bg: '#0062CF', fg: '#FFFFFF', label: 'A' },
  C: { bg: '#0062CF', fg: '#FFFFFF', label: 'C' },
  E: { bg: '#0062CF', fg: '#FFFFFF', label: 'E' },
  B: { bg: '#EB6800', fg: '#FFFFFF', label: 'B' },
  D: { bg: '#EB6800', fg: '#FFFFFF', label: 'D' },
  F: { bg: '#EB6800', fg: '#FFFFFF', label: 'F' },
  FX: { bg: '#EB6800', fg: '#FFFFFF', label: 'F' },
  M: { bg: '#EB6800', fg: '#FFFFFF', label: 'M' },
  G: { bg: '#799534', fg: '#FFFFFF', label: 'G' },
  J: { bg: '#8E5C33', fg: '#FFFFFF', label: 'J' },
  Z: { bg: '#8E5C33', fg: '#FFFFFF', label: 'Z' },
  L: { bg: '#7C858C', fg: '#FFFFFF', label: 'L' },
  N: { bg: '#F6BC26', fg: '#111318', label: 'N' },
  Q: { bg: '#F6BC26', fg: '#111318', label: 'Q' },
  R: { bg: '#F6BC26', fg: '#111318', label: 'R' },
  W: { bg: '#F6BC26', fg: '#111318', label: 'W' },
  S: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  GS: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  FS: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  H: { bg: '#7C858C', fg: '#FFFFFF', label: 'S' },
  SI: { bg: '#08179C', fg: '#FFFFFF', label: 'SIR' },
  SIR: { bg: '#08179C', fg: '#FFFFFF', label: 'SIR' },
  PATH: { bg: '#0077C8', fg: '#FFFFFF', label: 'PATH' },
  PATH_RED: { bg: '#D93A30', fg: '#FFFFFF', label: 'PATH' },
  PATH_GRN: { bg: '#65C100', fg: '#FFFFFF', label: 'PATH' },
  PATH_BLU: { bg: '#4D92FB', fg: '#FFFFFF', label: 'PATH' },
  PATH_YEL: { bg: '#FF9900', fg: '#111318', label: 'PATH' },
  PATH_BLU_YEL: { bg: '#4D92FB', fg: '#FFFFFF', label: 'PATH' },
};

export const FILTER_ROUTES = [
  '1', '2', '3', '4', '5', '6', '7',
  'A', 'C', 'E', 'B', 'D', 'F', 'M',
  'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W',
  'GS', 'SI', 'PATH',
];

export function getRouteStyle(routeId: string, routesMap?: Record<string, RouteMeta>) {
  const key = routeId.toUpperCase();
  if (ROUTE_COLORS[key]) return ROUTE_COLORS[key];
  const meta = routesMap?.[routeId];
  if (meta) {
    return { bg: meta.color, fg: meta.textColor, label: meta.shortName || routeId };
  }
  return { bg: '#7C858C', fg: '#FFFFFF', label: routeId.slice(0, 2) };
}

export function isExpressRoute(routeId: string): boolean {
  return routeId.endsWith('X') && routeId.length === 2;
}

export function routeMatchesFilter(routeId: string, activeFilter: string | null): boolean {
  if (!activeFilter) return true;
  if (routeId === activeFilter) return true;
  if (activeFilter === '6' && routeId === '6X') return true;
  if (activeFilter === '7' && routeId === '7X') return true;
  if (activeFilter === 'F' && routeId === 'FX') return true;
  if (activeFilter === 'GS' && (routeId === 'GS' || routeId === 'FS' || routeId === 'H' || routeId === 'S')) {
    return true;
  }
  if (activeFilter === 'PATH' && routeId.startsWith('PATH')) {
    return true;
  }
  return false;
}

export function formatMinutesAway(arrivalEpochSec: number, nowMs: number): {
  text: string;
  imminent: boolean;
  mins: number;
} {
  const diffSec = arrivalEpochSec - Math.floor(nowMs / 1000);
  if (diffSec <= 40) {
    return { text: 'Due', imminent: true, mins: 0 };
  }
  const mins = Math.round(diffSec / 60);
  if (mins <= 1) {
    return { text: '1 min', imminent: true, mins: 1 };
  }
  return { text: `${mins} min`, imminent: mins <= 2, mins };
}

const nycTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatClockTime(arrivalEpochSec: number): string {
  return nycTimeFormatter.format(new Date(arrivalEpochSec * 1000));
}

export function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.7613;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatDistance(miles: number): string {
  if (miles < 0.12) {
    const ft = Math.round(miles * 5280);
    const walkMin = Math.max(1, Math.round(miles * 20));
    return `${ft} ft · ${walkMin}m walk`;
  }
  if (miles < 10) {
    const walkMin = Math.max(1, Math.round(miles * 20));
    return `${miles.toFixed(2)} mi · ${walkMin}m walk`;
  }
  return `${miles.toFixed(1)} mi`;
}

export function isWithinNycMetro(lat: number, lon: number): boolean {
  return lat >= 40.45 && lat <= 40.98 && lon >= -74.3 && lon <= -73.65;
}

export function computeGeoBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (Math.abs(lat1 - lat2) < 1e-6 && Math.abs(lon1 - lon2) < 1e-6) return 0;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Walks along a curved polyline by arc-length fraction t in [0, 1] and returns
 * exact [lon, lat] position + local tangent compass bearing so trains follow curves.
 */
export function sampleAlongPolyline(
  pts: [number, number][],
  t: number,
  reverse = false
): { coords: [number, number]; bearing: number } {
  const n = pts.length;
  if (n < 2) {
    return { coords: pts[0] ?? [0, 0], bearing: 0 };
  }

  const getPt = (idx: number): [number, number] => (reverse ? pts[n - 1 - idx] : pts[idx]);
  const cosLat = Math.cos(((getPt(0)[1] + getPt(n - 1)[1]) * 0.5 * Math.PI) / 180);

  let totalLen = 0;
  const segLens: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const a = getPt(i);
    const b = getPt(i + 1);
    const dx = (b[0] - a[0]) * cosLat;
    const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    segLens[i] = d;
    totalLen += d;
  }

  if (totalLen <= 1e-12) {
    return { coords: getPt(0), bearing: 0 };
  }

  const target = Math.max(0, Math.min(1, t)) * totalLen;
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    const segLen = segLens[i];
    if (acc + segLen >= target || i === n - 2) {
      const a = getPt(i);
      const b = getPt(i + 1);
      const localT = segLen > 1e-12 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0;
      const lon = a[0] + (b[0] - a[0]) * localT;
      const lat = a[1] + (b[1] - a[1]) * localT;
      const bearing = computeGeoBearing(a[1], a[0], b[1], b[0]);
      return { coords: [lon, lat], bearing: Math.round(bearing) };
    }
    acc += segLen;
  }

  const lastA = getPt(n - 2);
  const lastB = getPt(n - 1);
  return {
    coords: lastB,
    bearing: Math.round(computeGeoBearing(lastA[1], lastA[0], lastB[1], lastB[0])),
  };
}

export function interpolateTrainPose(
  train: LiveTrain,
  nowSec: number,
  segments?: Record<string, [number, number][]>
): { coords: [number, number]; bearing: number } {
  if (
    train.status === 'STOPPED_AT' ||
    train.prevParentId === train.nextParentId ||
    (train.prevLat === train.nextLat && train.prevLon === train.nextLon)
  ) {
    return { coords: [train.lon, train.lat], bearing: train.bearing };
  }

  const span = Math.max(train.arrTime - train.depTime, 20);
  const raw = (nowSec - train.depTime) / span;
  let t = Math.max(0.05, Math.min(0.96, raw));
  if (train.status === 'INCOMING_AT') {
    t = Math.max(t, 0.86);
  }

  // Look up exact curved track polyline between prevParentId and nextParentId
  if (segments && train.prevParentId && train.nextParentId) {
    const forwardKey = `${train.prevParentId}|${train.nextParentId}`;
    const reverseKey = `${train.nextParentId}|${train.prevParentId}`;
    if (segments[forwardKey]) {
      return sampleAlongPolyline(segments[forwardKey], t, false);
    }
    if (segments[reverseKey]) {
      return sampleAlongPolyline(segments[reverseKey], t, true);
    }
  }

  const lat = train.prevLat + (train.nextLat - train.prevLat) * t;
  const lon = train.prevLon + (train.nextLon - train.prevLon) * t;
  return {
    coords: [lon, lat],
    bearing: Math.round(computeGeoBearing(train.prevLat, train.prevLon, train.nextLat, train.nextLon)),
  };
}

/**
 * Generates crisp high-DPI canvas image data for a circular MTA route bullet
 * to use as WebGL symbol sprites on MapLibre GL.
 */
export function createTrainSprite(routeId: string): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const style = getRouteStyle(routeId);

  const cx = size / 2;
  const cy = size / 2;
  const r = 22;

  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.34)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;

  ctx.beginPath();
  ctx.arc(cx, cy, r + 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Official colored fill (supports dual-color split for PATH via Hoboken)
  if (routeId === 'PATH_BLU_YEL') {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#4D92FB';
    ctx.fillRect(0, 0, size, size);
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(size, size);
    ctx.lineTo(0, size);
    ctx.closePath();
    ctx.fillStyle = '#FF9900';
    ctx.fill();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = style.bg;
    ctx.fill();
  }

  ctx.fillStyle = routeId === 'PATH_BLU_YEL' ? '#FFFFFF' : style.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fontSize = style.label.length >= 4 ? 12 : style.label.length > 2 ? 15 : 25;
  ctx.font = `800 ${fontSize}px "Helvetica Neue", "Plus Jakarta Sans", Arial, sans-serif`;
  ctx.fillText(style.label, cx, cy + 0.5);

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a small crisp directional heading pointer sprite rotated by train bearing.
 */
export function createHeadingArrowSprite(): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  ctx.beginPath();
  ctx.moveTo(cx, 1);
  ctx.lineTo(cx + 8, 12);
  ctx.lineTo(cx - 8, 12);
  ctx.closePath();

  ctx.fillStyle = '#111318';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

/**
 * Generates a crisp high-DPI triangle sprite for PATH stations
 * (white fill + charcoal border matching MTA circles, plus gold/blue states).
 */
export function createPathStopTriangleSprite(variant: 'default' | 'fav' | 'selected'): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const topY = 7;
  const bottomY = 39;
  const halfBase = 18.5;

  const fill =
    variant === 'selected' ? '#0062CF' : variant === 'fav' ? '#FFF5E0' : '#FFFFFF';
  const stroke =
    variant === 'selected' ? '#FFFFFF' : variant === 'fav' ? '#D98200' : '#111318';

  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.lineTo(cx + halfBase, bottomY);
  ctx.lineTo(cx - halfBase, bottomY);
  ctx.closePath();

  ctx.lineJoin = 'round';
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4.6;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}
