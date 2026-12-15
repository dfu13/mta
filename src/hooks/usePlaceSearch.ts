import { useEffect, useState } from 'react';
import { searchPlaces, type PlaceSearchResult } from '../services/geocodingClient';

export function usePlaceSearch(
  query: string,
  options?: {
    enabled?: boolean;
    biasLat?: number;
    biasLon?: number;
    limit?: number;
    debounceMs?: number;
  }
): { results: PlaceSearchResult[]; loading: boolean } {
  const enabled = options?.enabled ?? true;
  const biasLat = options?.biasLat;
  const biasLon = options?.biasLon;
  const limit = options?.limit ?? 6;
  const debounceMs = options?.debounceMs ?? 240;

  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!enabled || trimmed.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);

    const timer = window.setTimeout(() => {
      searchPlaces(trimmed, {
        biasLat,
        biasLon,
        limit,
        signal: controller.signal,
      })
        .then((items) => {
          if (!cancelled) {
            setResults(items);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setResults([]);
            setLoading(false);
          }
        });
    }, debounceMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, enabled, biasLat, biasLon, limit, debounceMs]);

  return { results, loading };
}
