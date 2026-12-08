import { geographicDistance, isCoordinates, type Coordinates } from './geography.ts';
import { fetchOverpass } from './overpass.ts';
import { normalizeRoadName } from './road-search.ts';
import type { GeocoderFeature, Place } from './place-search.ts';

type GeolocatorResult = {
  name?: string;
  province?: string;
  category?: string;
  lat?: number;
  lng?: number;
  bbox?: number[];
};

export async function canadianPlaces(query: string, signal: AbortSignal): Promise<Place[]> {
  const url = new URL('https://geolocator.api.geo.ca/');
  url.search = new URLSearchParams({ q: query, lang: 'en', keys: 'geonames,locate' }).toString();
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Canadian place search is unavailable.');
  const result: GeolocatorResult[] = await response.json();
  return result.flatMap(({ name, province, category, lat, lng, bbox }) => {
    const center = [lng, lat];
    if (typeof name !== 'string' || !name || !isCoordinates(center)
        || /^(road|street|highway|address|intersection)$/i.test(category ?? '')) return [];
    const [west, south, east, north] = bbox ?? [];
    const southwest = [west, south];
    const northeast = [east, north];
    const bounds: Place['bounds'] = isCoordinates(southwest) && isCoordinates(northeast)
      && west < east && south < north ? [southwest, northeast] : undefined;
    return [{ name, detail: [province, 'Canada'].filter(Boolean).join(', '), category, center, bounds, zoom: 13 }];
  });
}

export function regionalNameQuery(prefix: string, [lon, lat]: Coordinates): string {
  // Materialize the small area before matching names. An unrestricted tag regex is slow.
  const dx = Math.min(0.25, 0.07 / Math.cos(lat * Math.PI / 180));
  const area = [Math.max(-90, lat - 0.07), Math.max(-180, lon - dx),
    Math.min(90, lat + 0.07), Math.min(180, lon + dx)].map(value => value.toFixed(4)).join(',');
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `nwr(${area})->.scope; nwr.scope["name"~${JSON.stringify('^' + escaped)},i]; out tags center 32;`;
}

export async function regionalPlaceSuggestions(
  query: string, center: Coordinates, signal: AbortSignal,
): Promise<{ places: Place[]; features: GeocoderFeature[] }> {
  const title = query.split(',')[0].trim().replace(/\s+/g, ' ');
  if (!title || title.length > 100) return { places: [], features: [] };
  const prefix = normalizeRoadName(title);
  const canadianView = center[0] >= -142 && center[0] <= -52 && center[1] >= 41 && center[1] <= 84;
  const places = canadianView ? await canadianPlaces(query, signal).catch(() => []) : [];
  signal.throwIfAborted();
  const matching = places.filter(place => normalizeRoadName(place.name).startsWith(prefix))
    .sort((a, b) => Number(normalizeRoadName(b.name) === prefix) - Number(normalizeRoadName(a.name) === prefix)
      || geographicDistance(center, a.center) - geographicDistance(center, b.center))
    .slice(0, 5);
  if (matching.length || prefix.length < 5) return { places: matching, features: [] };

  const parentName = title.includes(' ') ? title.slice(0, title.lastIndexOf(' ')) : '';
  const hints = canadianView && parentName.length >= 4 ? await canadianPlaces(parentName, signal).catch(() => []) : [];
  signal.throwIfAborted();
  const parent = normalizeRoadName(parentName);
  const nearby = hints.filter(place => normalizeRoadName(place.name) === parent
    && geographicDistance(center, place.center) <= 350_000)
    .sort((a, b) => geographicDistance(center, a.center) - geographicDistance(center, b.center))[0];
  const anchor = nearby?.center ?? center;
  const [lon, lat] = anchor;
  const northAmerica = lon >= -170 && lon <= -50 && lat >= 15;
  const elements = await fetchOverpass(
    regionalNameQuery(title, anchor), northAmerica ? 'CA' : undefined, signal, true,
  ).catch(() => []);
  const features = elements.flatMap(({ id, type, tags, center, lat, lon }): GeocoderFeature[] => {
    const point = [center?.lon ?? lon, center?.lat ?? lat];
    if (!tags?.name || !isCoordinates(point)) return [];
    const osmKey = ['highway', 'water', 'place', 'natural', 'leisure', 'boundary', 'waterway']
      .find(key => tags[key]);
    return [{
      geometry: { type: 'Point', coordinates: point },
      properties: {
        name: tags.name, osm_id: id, osm_type: type === 'way' ? 'W' : undefined,
        osm_key: osmKey, osm_value: osmKey && tags[osmKey],
      },
    }];
  });
  return { places: matching, features };
}
