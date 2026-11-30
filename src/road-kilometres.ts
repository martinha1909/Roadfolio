import { connectedRoadQuery, fetchOverpass, type Coordinates, type OverpassElement } from './overpass';

export type KilometreRange = { start: number; end?: number };

type Marker = { kilometre: number; center: Coordinates; estimated: boolean };
type LocatedMarker = Marker & { along: number };
type RouteVertex = { center: Coordinates; along: number };
type RoadNode = { center: Coordinates; neighbors: Set<number> };

type KilometreResult =
  | { points: Marker[]; line?: Coordinates[] }
  | { issue: 'route' | 'markers' };

const baskatong = {
  name: 'Chemin du Baskatong',
  detail: 'Ferme-Neuve, Québec',
  center: [-75.558, 46.724] satisfies Coordinates,
  category: 'Road',
  zoom: 15,
  road: { wayIds: [38261924], countryCode: 'CA' },
};

// The park's map shows km 10 near the welcome centre. The park's directions
// identify km 16 as the Windigo junction. Use the branch through the park.
const baskatongWays = [38261924, 1365095242, 1423639184, 1423639185, 1365095243];
const baskatongMarkers: readonly Marker[] = [
  { kilometre: 10, center: [-75.5577, 46.72415], estimated: true },
  { kilometre: 16, center: [-75.5926604, 46.7667324], estimated: false },
];

// Nearby searches commonly use the same road geometry and markers.
let lastRoad: { query: string; countryCode?: string; elements: OverpassElement[] } | undefined;

export function findPublishedRoad(query: string) {
  if (/^(?:(?:chemin|chem\.?|ch\.?)\s+(?:du\s+)?)?baskatong(?:\s*,?\s+ferme-neuve(?:\s*,?\s+(?:qc|québec|quebec))?(?:\s*,?\s+canada)?)?$/i.test(query)) {
    return baskatong;
  }
}

export function formatKilometres({ start, end }: KilometreRange): string {
  return end === undefined ? `km ${start}` : `km ${start} to km ${end}`;
}

function orderRoad(ways: readonly OverpassElement[]): RouteVertex[] | undefined {
  const nodes = new Map<number, RoadNode>();
  for (const { nodes: ids, geometry } of ways) {
    if (!ids || !geometry || ids.length < 2 || ids.length !== geometry.length) return;
    for (let i = 0; i < ids.length; i++) {
      const { lon, lat } = geometry[i];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
      const id = ids[i];
      let node = nodes.get(id);
      if (!node) {
        node = { center: [lon, lat], neighbors: new Set() };
        nodes.set(id, node);
      }
      if (i > 0 && ids[i - 1] !== id) {
        node.neighbors.add(ids[i - 1]);
        nodes.get(ids[i - 1])!.neighbors.add(id);
      }
    }
  }

  const ends = [...nodes].filter(([, node]) => node.neighbors.size === 1);
  if (ends.length !== 2 || [...nodes.values()].some(node => node.neighbors.size > 2)) return;
  const path: RouteVertex[] = [];
  let current: number | undefined = ends[0][0];
  let previous: number | undefined;
  let along = 0;
  while (current !== undefined && path.length < nodes.size) {
    const node: RoadNode = nodes.get(current)!;
    const last = path.at(-1);
    if (last) along += distance(last.center, node.center);
    path.push({ center: node.center, along });
    const next: number | undefined = [...node.neighbors].find(id => id !== previous);
    previous = current;
    current = next;
  }
  if (path.length === nodes.size && current === undefined && along > 0) return path;
}

function distance(a: Coordinates, b: Coordinates): number {
  const radians = Math.PI / 180;
  const dLat = (b[1] - a[1]) * radians;
  const dLon = (b[0] - a[0]) * radians;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function interpolate(a: Coordinates, b: Coordinates, fraction: number): Coordinates {
  return [a[0] + fraction * (b[0] - a[0]), a[1] + fraction * (b[1] - a[1])];
}

function projectMarker(path: readonly RouteVertex[], marker: Marker): LocatedMarker | undefined {
  let best: LocatedMarker | undefined;
  let closest = 50;
  const scale = Math.cos(marker.center[1] * Math.PI / 180);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (a.along === b.along) continue;
    const dx = (b.center[0] - a.center[0]) * scale;
    const dy = b.center[1] - a.center[1];
    const x = (marker.center[0] - a.center[0]) * scale;
    const y = marker.center[1] - a.center[1];
    const fraction = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx ** 2 + dy ** 2)));
    const projected = interpolate(a.center, b.center, fraction);
    const gap = distance(projected, marker.center);
    if (gap < closest) {
      closest = gap;
      best = { ...marker, along: a.along + fraction * (b.along - a.along) };
    }
  }
  return best;
}

function pointAt(path: readonly RouteVertex[], along: number): Coordinates {
  const i = path.findIndex(vertex => vertex.along > along);
  if (i === -1) return path.at(-1)!.center;
  const a = path[i - 1];
  const b = path[i];
  return interpolate(a.center, b.center, (along - a.along) / (b.along - a.along));
}

function mappedMarkers(elements: readonly OverpassElement[], ways: readonly OverpassElement[]): Marker[] {
  const roadNodes = new Set(ways.flatMap(way => way.nodes ?? []));
  const relation = elements.find(element => element.type === 'relation');
  const refs = new Set((relation?.tags?.ref ? [relation] : ways)
    .flatMap(element => (element.tags?.ref ?? '').split(';').map(ref => ref.trim()).filter(Boolean)));
  const markers: Marker[] = [];
  for (const { type, id, lat, lon, tags } of elements) {
    if (type !== 'node' || tags?.highway !== 'milestone' || lat === undefined || lon === undefined) continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const ref = tags.ref?.trim();
    // A nearby sign needs an explicit route match. Attached nodes can identify their road directly.
    if (!roadNodes.has(id) && (refs.size !== 1 || !ref || !refs.has(ref))) continue;
    if (ref && refs.size && !refs.has(ref)) continue;
    const match = /^(\d+(?:[.,]\d+)?)(?:\s*km)?$/i.exec(tags.distance?.trim() ?? '');
    if (!match) continue;
    const kilometre = Number(match[1].replace(',', '.'));
    if (Number.isFinite(kilometre)) markers.push({ kilometre, center: [lon, lat], estimated: false });
  }
  return markers;
}

export async function fetchRoadKilometres(
  road: { wayIds: readonly number[]; countryCode?: string },
  name: string,
  range: KilometreRange,
  signal: AbortSignal,
): Promise<KilometreResult> {
  const published = road.wayIds.some(id => baskatongWays.includes(id));
  const waysQuery = published
    ? `way(id:${baskatongWays.join(',')})["highway"];`
    : connectedRoadQuery(road.wayIds, name);
  // A single mapped road relation can establish continuity across name changes.
  // Bound the geometry request for routes with long or multipart relations.
  const signedRoute = published ? '' : `
rel(bw.road)["type"="route"]["route"="road"]->.routes;
if (routes.count(relations) == 1) {
  way(r.routes)["highway"]->.signed;
  if (signed.count(ways) > 0 && signed.count(ways) <= 256) {
    way.signed->.road;
    .routes out tags;
  }
}`;
  const query = `${waysQuery}
way._->.road;${signedRoute}
.road out geom;
node(around.road:35)["highway"="milestone"];
out body;`;
  let elements = lastRoad?.query === query && lastRoad.countryCode === road.countryCode ? lastRoad.elements : undefined;
  if (!elements) {
    elements = await fetchOverpass(query, road.countryCode, signal);
    signal.throwIfAborted();
    lastRoad = { query, countryCode: road.countryCode, elements };
  }
  const ways = elements.filter(element => element.type === 'way');
  if (published && ways.length !== baskatongWays.length) return { issue: 'route' };
  const markers = mappedMarkers(elements, ways);
  if (published) {
    for (const marker of baskatongMarkers) {
      if (!markers.some(mapped => mapped.kilometre === marker.kilometre)) markers.push(marker);
    }
  }
  const singlePoint = range.end === undefined || range.start === range.end;
  if (singlePoint) {
    const matches = markers.filter(marker => marker.kilometre === range.start);
    if (matches.length) {
      const first = matches[0];
      if (matches.some(marker => distance(marker.center, first.center) > 50)) return { issue: 'route' };
      return { points: [first] };
    }
  }

  const path = orderRoad(ways);
  if (!path) return { issue: 'route' };
  const anchors: LocatedMarker[] = [];
  for (const marker of markers) {
    const located = projectMarker(path, marker);
    if (!located) continue;
    const same = anchors.find(anchor => anchor.kilometre === located.kilometre);
    if (!same) anchors.push(located);
    else if (Math.abs(same.along - located.along) > 50) return { issue: 'route' };
  }
  anchors.sort((a, b) => a.kilometre - b.kilometre);
  const direction = anchors.length > 1 ? Math.sign(anchors.at(-1)!.along - anchors[0].along) : 1;
  if (anchors.some((anchor, i) => i > 0 && (anchor.along - anchors[i - 1].along) * direction <= 0)) {
    return { issue: 'route' };
  }

  const locate = (kilometre: number): LocatedMarker | undefined => {
    const exact = anchors.find(anchor => anchor.kilometre === kilometre);
    if (exact) return exact;
    const i = anchors.findIndex(anchor => anchor.kilometre > kilometre);
    if (i <= 0) return;
    const a = anchors[i - 1];
    const b = anchors[i];
    // Skip intervals whose signed numbers disagree substantially with the mapped length.
    const metresPerKilometre = Math.abs(b.along - a.along) / (b.kilometre - a.kilometre);
    if (metresPerKilometre < 750 || metresPerKilometre > 1250) return;
    const fraction = (kilometre - a.kilometre) / (b.kilometre - a.kilometre);
    const along = a.along + fraction * (b.along - a.along);
    return { kilometre, center: pointAt(path, along), estimated: true, along };
  };

  const start = locate(range.start);
  if (!start) return { issue: 'markers' };
  if (range.end === undefined || range.start === range.end) return { points: [start] };
  const end = locate(range.end);
  if (!end) return { issue: 'markers' };
  const from = Math.min(start.along, end.along);
  const to = Math.max(start.along, end.along);
  return {
    points: [start, end],
    line: [
      pointAt(path, from),
      ...path.filter(vertex => vertex.along > from && vertex.along < to).map(vertex => vertex.center),
      pointAt(path, to),
    ],
  };
}
