import { haversineMiles } from '../utils/transit';

export interface PlaceSearchResult {
  id: string;
  name: string;
  subtitle: string;
  lat: number;
  lon: number;
  source: 'geosearch' | 'photon';
  category?: string;
}

// NYC + NJ (PATH) metro bounds
const METRO_BBOX = {
  minLon: -74.32,
  minLat: 40.47,
  maxLon: -73.66,
  maxLat: 40.96,
};

const PHOTON_URL = 'https://photon.komoot.io/api/';
const GEOSEARCH_URL = 'https://geosearch.planninglabs.nyc/v2/autocomplete';

const searchCache = new Map<string, PlaceSearchResult[]>();
const MAX_CACHE = 80;

function inMetroBounds(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= METRO_BBOX.minLat &&
    lat <= METRO_BBOX.maxLat &&
    lon >= METRO_BBOX.minLon &&
    lon <= METRO_BBOX.maxLon
  );
}

/** Convert ALL-CAPS NYC PAD street names like "350 5 AVENUE" -> "350 5 Avenue" */
function titleCaseNycAddress(raw: string): string {
  const smallWords = new Set(['of', 'the', 'and', 'at', 'in', 'on']);
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      if (!word) return '';
      if (idx > 0 && smallWords.has(word)) return word;
      // Preserve ordinals like 5th, 14th, 2nd, 3rd, 1st
      if (/^\d+(st|nd|rd|th)$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ')
    .replace(/\bSt\b/g, 'St')
    .replace(/\bAve\b/g, 'Av');
}

function formatPhotonCategory(osmKey?: string, osmValue?: string): string | undefined {
  if (!osmValue) return undefined;
  const skip = new Set(['yes', 'house', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary']);
  if (skip.has(osmValue)) return undefined;
  const labelMap: Record<string, string> = {
    restaurant: 'Restaurant',
    cafe: 'Café',
    coffee_shop: 'Café',
    bar: 'Bar',
    pub: 'Bar',
    fast_food: 'Food',
    bakery: 'Bakery',
    ice_cream: 'Dessert',
    supermarket: 'Grocery',
    mall: 'Market',
    park: 'Park',
    museum: 'Museum',
    attraction: 'Landmark',
    hotel: 'Hotel',
    hospital: 'Hospital',
    university: 'University',
    school: 'School',
    library: 'Library',
    theatre: 'Theater',
    cinema: 'Cinema',
    fitness_centre: 'Gym',
    sports_centre: 'Gym',
  };
  if (labelMap[osmValue]) return labelMap[osmValue];
  if (osmKey === 'amenity' || osmKey === 'tourism' || osmKey === 'leisure') {
    return osmValue.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  }
  return undefined;
}

interface PhotonFeature {
  geometry?: { type?: string; coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    osm_key?: string;
    osm_value?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    locality?: string;
    district?: string;
    city?: string;
    state?: string;
  };
}

interface GeoSearchFeature {
  geometry?: { type?: string; coordinates?: [number, number] };
  properties?: {
    gid?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    borough?: string;
    neighbourhood?: string;
    locality?: string;
    label?: string;
  };
}

async function queryPhoton(
  query: string,
  biasLat: number,
  biasLon: number,
  signal: AbortSignal
): Promise<PlaceSearchResult[]> {
  const params = new URLSearchParams({
    q: query,
    lat: biasLat.toFixed(4),
    lon: biasLon.toFixed(4),
    bbox: `${METRO_BBOX.minLon},${METRO_BBOX.minLat},${METRO_BBOX.maxLon},${METRO_BBOX.maxLat}`,
    limit: '7',
    lang: 'en',
  });
  const resp = await fetch(`${PHOTON_URL}?${params.toString()}`, { signal });
  if (!resp.ok) return [];
  const data = (await resp.json()) as { features?: PhotonFeature[] };
  const out: PlaceSearchResult[] = [];

  for (const f of data.features ?? []) {
    const coords = f.geometry?.coordinates;
    const p = f.properties;
    if (!coords || coords.length < 2 || !p) continue;
    const [lon, lat] = coords;
    if (!inMetroBounds(lat, lon)) continue;

    // Skip subway/rail station duplicates since our local MTA/PATH station index already shows them with bullets
    if (
      p.osm_key === 'railway' &&
      (p.osm_value === 'station' || p.osm_value === 'subway_entrance' || p.osm_value === 'stop')
    ) {
      continue;
    }

    const streetLine = [p.housenumber, p.street].filter(Boolean).join(' ').trim();
    const name = (p.name || streetLine || p.locality || '').trim();
    if (!name) continue;

    const areaParts: string[] = [];
    if (p.name && streetLine && streetLine.toLowerCase() !== p.name.toLowerCase()) {
      areaParts.push(streetLine);
    }
    const area = p.district || p.locality || p.city;
    if (area && !name.toLowerCase().includes(area.toLowerCase())) {
      areaParts.push(area);
    } else if (p.city && p.city !== 'New York' && !areaParts.includes(p.city)) {
      areaParts.push(p.city);
    }
    if (p.state === 'New Jersey' || p.state === 'NJ') {
      if (!areaParts.some((x) => x.includes('NJ'))) areaParts.push('NJ');
    }

    out.push({
      id: `photon:${p.osm_type ?? 'n'}:${p.osm_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
      name,
      subtitle: areaParts.join(' · ') || 'NYC Metro',
      lat,
      lon,
      source: 'photon',
      category: formatPhotonCategory(p.osm_key, p.osm_value),
    });
  }
  return out;
}

async function queryNycGeoSearch(
  query: string,
  signal: AbortSignal
): Promise<PlaceSearchResult[]> {
  const params = new URLSearchParams({
    text: query,
    size: '5',
  });
  const resp = await fetch(`${GEOSEARCH_URL}?${params.toString()}`, { signal });
  if (!resp.ok) return [];
  const data = (await resp.json()) as { features?: GeoSearchFeature[] };
  const out: PlaceSearchResult[] = [];

  for (const f of data.features ?? []) {
    const coords = f.geometry?.coordinates;
    const p = f.properties;
    if (!coords || coords.length < 2 || !p) continue;
    const [lon, lat] = coords;
    if (!inMetroBounds(lat, lon)) continue;

    const rawName = p.name || [p.housenumber, p.street].filter(Boolean).join(' ');
    if (!rawName) continue;
    const name = titleCaseNycAddress(rawName);

    const subParts: string[] = [];
    if (p.neighbourhood) subParts.push(p.neighbourhood);
    if (p.borough && p.borough !== p.neighbourhood) subParts.push(p.borough);

    out.push({
      id: `geosearch:${p.gid ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
      name,
      subtitle: subParts.join(', ') || 'New York, NY',
      lat,
      lon,
      source: 'geosearch',
      category: 'NYC Address',
    });
  }
  return out;
}

function normalizeForDedup(s: string): string {
  return s
    .toLowerCase()
    .replace(/\bavenue\b/g, 'av')
    .replace(/\bave\b/g, 'av')
    .replace(/\bstreet\b/g, 'st')
    .replace(/\bboulevard\b/g, 'blvd')
    .replace(/\bplace\b/g, 'pl')
    .replace(/\bwest\b/g, 'w')
    .replace(/\beast\b/g, 'e')
    .replace(/\bnorth\b/g, 'n')
    .replace(/\bsouth\b/g, 's')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Search NYC & NJ addresses, intersections, landmarks, and restaurants by querying
 * NYC Planning GeoSearch and Photon (OpenStreetMap) in parallel.
 */
export async function searchPlaces(
  rawQuery: string,
  options?: {
    biasLat?: number;
    biasLon?: number;
    limit?: number;
    signal?: AbortSignal;
  }
): Promise<PlaceSearchResult[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];

  const biasLat = options?.biasLat ?? 40.742;
  const biasLon = options?.biasLon ?? -73.9845;
  const limit = options?.limit ?? 6;
  const cacheKey = `${query.toLowerCase()}|${biasLat.toFixed(2)},${biasLon.toFixed(2)}`;
  const cached = searchCache.get(cacheKey);
  if (cached) return cached.slice(0, limit);

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (options?.signal) {
    if (options.signal.aborted) return [];
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), 7500);

  try {
    const [geoRes, photonRes] = await Promise.allSettled([
      queryNycGeoSearch(query, controller.signal),
      queryPhoton(query, biasLat, biasLon, controller.signal),
    ]);

    const geoItems = geoRes.status === 'fulfilled' ? geoRes.value : [];
    const photonItems = photonRes.status === 'fulfilled' ? photonRes.value : [];

    // Prioritize NYC GeoSearch when query looks like an address (starts with house number) or intersection ("&" / "and")
    const looksLikeAddressOrIntersection =
      /^\d+\s/.test(query) || /\s(&|and|at)\s/i.test(query);

    const combined = looksLikeAddressOrIntersection
      ? [...geoItems, ...photonItems]
      : [...photonItems, ...geoItems];

    // Deduplicate near-identical places (same normalized name within 0.15 mi, or same spot within 0.04 mi)
    const deduped: PlaceSearchResult[] = [];
    for (const item of combined) {
      const normName = normalizeForDedup(item.name);
      const isDup = deduped.some((existing) => {
        const distMi = haversineMiles(existing.lat, existing.lon, item.lat, item.lon);
        const existingNorm = normalizeForDedup(existing.name);
        if (normName === existingNorm && distMi < 0.2) return true;
        if (distMi < 0.035 && (normName.includes(existingNorm) || existingNorm.includes(normName))) {
          return true;
        }
        return false;
      });
      if (!isDup) {
        deduped.push(item);
      }
      if (deduped.length >= Math.max(limit, 8)) break;
    }

    if (deduped.length > 0) {
      if (searchCache.size >= MAX_CACHE) {
        const oldest = searchCache.keys().next().value;
        if (oldest !== undefined) searchCache.delete(oldest);
      }
      searchCache.set(cacheKey, deduped);
    }
    return deduped.slice(0, limit);
  } catch {
    return [];
  } finally {
    window.clearTimeout(timer);
    if (options?.signal) options.signal.removeEventListener('abort', onParentAbort);
  }
}
