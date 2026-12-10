import type { MappedRoad, Road, RoadEdits } from './road';
import type { Coordinates } from './geography';
import type { AtlasRatings, BatchRatingEdit, RatingEdit } from './road-rating';
import type { PersonalPlace } from './personal-place';
import type { DriveOnRoad, DriveRecord, NewDrive } from './drive-history';
import type { RoadReference } from './road-selection';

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

async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const url = new URL(`./api${path}`, document.baseURI);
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

export function newAtlasId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
}

export const atlasClient = {
  places: (signal?: AbortSignal) => request<PersonalPlace[]>('/places', 'GET', undefined, signal),
  savePlace: ({ id, ...edit }: PersonalPlace) => request<PersonalPlace>(`/places/${id}`, 'PUT', edit),
  removePlace: ({ id, version }: PersonalPlace) => request<Record<string, never>>(`/places/${id}`, 'DELETE', { version }),
  list: () => request<Road[]>('/roads'),
  ratings: () => request<AtlasRatings>('/roads/ratings'),
  saveRating: (edit: RatingEdit) => request<AtlasRatings>('/roads/ratings', 'PUT', edit),
  saveBatchRating: (edit: BatchRatingEdit) => request<AtlasRatings>('/roads/ratings/batch', 'PUT', edit),
  drives: ({ id, point: [lon, lat], roadVersion, sourceRevision }: RoadReference, signal: AbortSignal) => {
    const query = new URLSearchParams({ road: id, lon: String(lon), lat: String(lat), version: String(roadVersion) });
    if (sourceRevision !== undefined) query.set('source', sourceRevision);
    return request<DriveOnRoad[]>(`/drives?${query}`, 'GET', undefined, signal);
  },
  addDrive: (id: string, drive: NewDrive) => request<DriveRecord>(`/drives/${id}`, 'PUT', { version: 0, ...drive }),
  editDriveMonth: ({ id, version }: DriveRecord, month: string | null) =>
    request<DriveRecord>(`/drives/${id}`, 'PUT', { version, month }),
  removeDrive: ({ id, version }: DriveRecord) => request<Record<string, never>>(`/drives/${id}`, 'DELETE', { version }),
  named: (signal: AbortSignal) => request<{ id: string; name: string; center: Coordinates; wayId: number | null }[]>(
    '/roads?named', 'GET', undefined, signal),
  get: (id: string, [lon, lat]: Coordinates, signal?: AbortSignal) =>
    request<Road>(`/roads/${encodeURIComponent(id)}?lon=${lon}&lat=${lat}`, 'GET', undefined, signal),
  identify: (point: Coordinates, wayIds: number[], name: string, signal: AbortSignal) =>
    request<{ road: RoadIdentity; matches: number[] }[]>(`/roads/identify?${roadLookupParams(point, wayIds, name)}`,
      'GET', undefined, signal),
  searchName: ([lon, lat]: Coordinates, q: string, signal: AbortSignal) =>
    request<{ id: string; name: string; center: Coordinates; wayId: number }[]>(
      `/roads/search-name?${new URLSearchParams({ lon: String(lon), lat: String(lat), q })}`, 'GET', undefined, signal),
  searchNumberedRoute: ([lon, lat]: Coordinates, q: string, signal: AbortSignal) =>
    request<{ id: string; name: string; detail: string; countryCode: string; center: Coordinates; wayId: number }[]>(
      `/roads/search-route?${new URLSearchParams({ lon: String(lon), lat: String(lat), q })}`, 'GET', undefined, signal),
  resolve: (point: Coordinates, wayIds: number[], name?: string, signal?: AbortSignal) =>
    request<{ road: MappedRoad; matches: number[] }[]>(`/roads/resolve?${roadLookupParams(point, wayIds, name)}`,
      'GET', undefined, signal),
  nearby: ([lon, lat]: Coordinates, wayIds: number[], probes: Coordinates[]) => {
    const query = new URLSearchParams({ lon: String(lon), lat: String(lat), scan: 'false' });
    wayIds.forEach(id => query.append('way', String(id)));
    probes.forEach(point => query.append('probe', point.map(value => value.toFixed(6)).join(',')));
    return request<MappedRoad[]>(`/roads/nearby?${query}`);
  },
  save: (road: Road, { details, stretches }: RoadEdits, reset = false) => request<Road>(`/roads/${road.id}`, 'PUT', {
    version: road.version, details, stretches, ...(road.kind === 'added' ? { line: road.line }
      : { sourceRevision: road.sourceRevision, reset }),
  }),
  remove: (road: Road) => request<Record<string, never>>(`/roads/${road.id}`, 'DELETE', { version: road.version }),
};
