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
};

export const FILTER_ROUTES = [
  '1', '2', '3', '4', '5', '6', '7',
  'A', 'C', 'E', 'B', 'D', 'F', 'M',
  'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W',
  'GS', 'SI',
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

export function interpolateTrainCoord(train: LiveTrain, nowSec: number): [number, number] {
  if (
    train.status === 'STOPPED_AT' ||
    (train.prevLat === train.nextLat && train.prevLon === train.nextLon)
  ) {
    return [train.lon, train.lat];
  }
  const span = Math.max(train.arrTime - train.depTime, 20);
  const raw = (nowSec - train.depTime) / span;
  const t = Math.max(0.05, Math.min(0.96, raw));
  const lat = train.prevLat + (train.nextLat - train.prevLat) * t;
  const lon = train.prevLon + (train.nextLon - train.prevLon) * t;
  return [lon, lat];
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

  // Crisp outer shadow halo
  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.34)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;

  // White collar ring
  ctx.beginPath();
  ctx.arc(cx, cy, r + 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Official colored fill
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = style.bg;
  ctx.fill();

  // Letter / number label
  ctx.fillStyle = style.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fontSize = style.label.length > 2 ? 15 : 25;
  ctx.font = `800 ${fontSize}px "Helvetica Neue", "Plus Jakarta Sans", Arial, sans-serif`;
  ctx.fillText(style.label, cx, cy + 1);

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
  // Triangle pointing straight up at top edge of train circle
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
