import type { MappedRoad, Road, RoadEdits } from './road';
import type { Coordinates } from './geography';
import type { AtlasRatings, RatingEdit } from './road-rating';

export type RoadIdentity = { id: string; name?: string; signed?: boolean };

export class AtlasRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function roadLookupParams([lon, lat]: Coordinates, wayIds: number[], name?: string): URLSearchParams {
  const query = new URLSearchParams({ lon: String(lon), lat: String(lat) });
  wayIds.forEach(id => query.append('way', String(id)));
  if (name) query.set('q', name);
  return query;
}

async function request<T>(path = '', method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const url = new URL(`./api/roads${path}`, document.baseURI);
  let response: Response;
  const timeout = AbortSignal.timeout(22_000);
  try {
    response = await fetch(url, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('The shared atlas is unreachable. Try again.');
  }
  const data = await response.json().catch(() => undefined);
  if (!response.ok || data === undefined) {
    throw new AtlasRequestError(response.status, data?.message ?? 'The shared atlas is unavailable.');
  }
  return data as T;
}

export const atlasClient = {
  list: () => request<Road[]>(),
  ratings: () => request<AtlasRatings>('/ratings'),
  saveRating: (edit: RatingEdit) => request<AtlasRatings>('/ratings', 'PUT', edit),
  named: (signal: AbortSignal) => request<{ id: string; name: string; center: Coordinates; wayId: number | null }[]>(
    '?named', 'GET', undefined, signal),
  get: (id: string, [lon, lat]: Coordinates, signal?: AbortSignal) =>
    request<Road>(`/${encodeURIComponent(id)}?lon=${lon}&lat=${lat}`, 'GET', undefined, signal),
  identify: (point: Coordinates, wayIds: number[], name: string, signal: AbortSignal) =>
    request<{ road: RoadIdentity; matches: number[] }[]>(`/identify?${roadLookupParams(point, wayIds, name)}`,
      'GET', undefined, signal),
  searchName: ([lon, lat]: Coordinates, q: string, signal: AbortSignal) =>
    request<{ id: string; name: string; center: Coordinates; wayId: number }[]>(
      `/search-name?${new URLSearchParams({ lon: String(lon), lat: String(lat), q })}`, 'GET', undefined, signal),
  searchNumberedRoute: ([lon, lat]: Coordinates, q: string, signal: AbortSignal) =>
    request<{ id: string; name: string; detail: string; countryCode: string; center: Coordinates; wayId: number }[]>(
      `/search-route?${new URLSearchParams({ lon: String(lon), lat: String(lat), q })}`, 'GET', undefined, signal),
  resolve: (point: Coordinates, wayIds: number[], name?: string, signal?: AbortSignal) =>
    request<{ road: MappedRoad; matches: number[] }[]>(`/resolve?${roadLookupParams(point, wayIds, name)}`,
      'GET', undefined, signal),
  nearby: ([lon, lat]: Coordinates, wayIds: number[], probes: Coordinates[]) => {
    const query = new URLSearchParams({ lon: String(lon), lat: String(lat), scan: 'false' });
    wayIds.forEach(id => query.append('way', String(id)));
    probes.forEach(point => query.append('probe', point.map(value => value.toFixed(6)).join(',')));
    return request<MappedRoad[]>(`/nearby?${query}`);
  },
  save: (road: Road, { details, stretches }: RoadEdits, reset = false) => request<Road>(`/${road.id}`, 'PUT', {
    version: road.version, details, stretches, ...(road.kind === 'added' ? { line: road.line }
      : { sourceRevision: road.sourceRevision, reset }),
  }),
  remove: (road: Road) => request<Record<string, never>>(`/${road.id}`, 'DELETE', { version: road.version }),
};
