import type { MappedRoad, Road, RoadEdits } from './road';
import type { Coordinates } from './geography';

async function request<T>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const url = new URL(`./api/roads${path}`, document.baseURI);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      signal: AbortSignal.timeout(22_000),
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('The shared atlas is unreachable. Try again.');
  }
  const data = await response.json().catch(() => undefined);
  if (!response.ok || data === undefined) throw new Error(data?.message ?? 'The shared atlas is unavailable.');
  return data as T;
}

export const atlasClient = {
  list: () => request<Road[]>(),
  nearby: ([lon, lat]: Coordinates, wayIds: number[], probes: Coordinates[]) => {
    const query = new URLSearchParams({ lon: String(lon), lat: String(lat), scan: 'false' });
    wayIds.forEach(id => query.append('way', String(id)));
    probes.forEach(point => query.append('probe', point.map(value => value.toFixed(6)).join(',')));
    return request<MappedRoad[]>(`/nearby?${query}`);
  },
  save: (road: Road, { details, stretches }: RoadEdits) => request<Road>(`/${road.id}`, 'PUT', {
    version: road.version, details, stretches, ...(road.kind === 'added' ? { line: road.line } : { sourceRevision: road.sourceRevision }),
  }),
  remove: (road: Road) => request<Record<string, never>>(`/${road.id}`, 'DELETE', { version: road.version }),
};
