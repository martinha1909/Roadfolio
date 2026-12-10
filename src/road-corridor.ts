import { geographicDistance, positionLine, type Coordinates, type positionRoadLines } from './geography.ts';
import { roadLines, type Road } from './road.ts';
import { roadRangeEpsilon, type RoadRange, type RoadSection } from './road-selection.ts';
import type { RoadSplit } from './divided-road.ts';

type Edge = { a: Coordinates; b: Coordinates; startNode: string; endNode: string; from: number; to: number; piece: number };
type CorridorSection = RoadSection & { routeRanges: RoadRange[]; cuts: Set<number> };
const near = (a: number, b: number) => Math.abs(a - b) <= roadRangeEpsilon;
const vector = (a: Coordinates, b: Coordinates): Coordinates => [b[0] - a[0], b[1] - a[1]];
const dot = (a: Coordinates, b: Coordinates) => a[0] * b[0] + a[1] * b[1];
const oppositeSearchMetres = 80;

export function roadCorridor(road: Road, path: ReturnType<typeof positionRoadLines>) {
  if (road.kind !== 'mapped' || !road.pieces || !road.route?.oneWays || !road.route.junctions || !path.breaks.length) return;
  const lines = roadLines(road);
  const pieces = road.pieces;
  const { oneWays, junctions } = road.route;
  const edges = path.parts.flatMap(({ start, index }) => {
    const line = lines[index];
    const nodes = junctions[pieces[index].wayId];
    const node = (vertex: number) => nodes?.[vertex] === undefined ? `${index}:${vertex}` : String(nodes[vertex]);
    let offset = 0;
    return line.slice(1).flatMap((b, i): Edge[] => {
      const a = line[i], from = (start + offset) / path.length;
      offset += geographicDistance(a, b);
      const to = (start + offset) / path.length;
      return to > from ? [{ a, b, startNode: node(i), endNode: node(i + 1), from, to, piece: index }] : [];
    });
  });
  const findEdge = (fraction: number, point: Coordinates) => edges
    .filter(edge => edge.from <= fraction + roadRangeEpsilon && edge.to >= fraction - roadRangeEpsilon)
    .sort((a, b) => positionLine([a.a, a.b]).project(point).distance - positionLine([b.a, b.b]).project(point).distance)[0];

  function splitAt(fraction: number): RoadSplit {
    const point = path.pointAt(fraction);
    const edge = findEdge(fraction, point);
    if (!edge) return [fraction];
    const flow = oneWays[pieces[edge.piece].wayId];
    if (!flow || pieces[edge.piece].roadClass === 'link') return [fraction];
    const heading = vector(edge.a, edge.b);
    let best = oppositeSearchMetres;
    let counterpart: number | undefined;
    for (const other of edges) {
      const direction = oneWays[pieces[other.piece].wayId];
      if (other.piece === edge.piece || !direction || pieces[other.piece].roadClass === 'link') continue;
      if (point.some((value, i) => value < Math.min(other.a[i], other.b[i]) - 0.01
        || value > Math.max(other.a[i], other.b[i]) + 0.01)) continue;
      const tangent = vector(other.a, other.b);
      if (flow * direction * dot(heading, tangent) >= -0.75 * Math.hypot(...heading) * Math.hypot(...tangent)) continue;
      const hit = positionLine([other.a, other.b]).project(point);
      // A crossing or a distant continuation cannot be the other carriageway.
      const across = vector(point, [other.a[0] + tangent[0] * hit.fraction, other.a[1] + tangent[1] * hit.fraction]);
      if (Math.abs(dot(across, tangent)) > 0.5 * Math.hypot(...across) * Math.hypot(...tangent)
          || hit.distance < 2 || hit.distance >= best) continue;
      best = hit.distance;
      counterpart = other.from + hit.fraction * (other.to - other.from);
    }
    return counterpart === undefined ? [fraction] : [fraction, counterpart];
  }

  function sections(splits: readonly RoadSplit[]): CorridorSection[] {
    const boundaries = splits.flatMap(([first, other], index) => {
      const edge = findEdge(first, path.pointAt(first));
      if (!edge) return [];
      const axis = vector(edge.a, edge.b);
      return (other === undefined ? [first] : [first, other]).flatMap(fraction => {
        const point = path.pointAt(fraction);
        const segment = findEdge(fraction, point);
        if (!segment) return [];
        const node = near(fraction, segment.from) ? segment.startNode : near(fraction, segment.to) ? segment.endNode : undefined;
        return [{ fraction, segment, node, point, axis, index }];
      });
    });

    const slices: Array<{ from: number; to: number; ends: string[]; marks: string[] }> = [];
    const junctions = new Map<string, number[]>();
    for (const edge of edges) {
      const { startNode: a, endNode: b } = edge;
      const cuts = boundaries.filter(cut => cut.segment === edge || cut.node === a || cut.node === b);
      const stops = [edge.from, ...cuts.filter(cut => !cut.node).map(cut => cut.fraction), edge.to].sort((a, b) => a - b);
      for (let i = 1; i < stops.length; i++) {
        const from = stops[i - 1], to = stops[i];
        if (near(from, to)) continue;
        const ends: string[] = [], marks: string[] = [];
        for (const [at, node, inward] of [[from, near(from, edge.from) ? a : undefined, edge.b],
          [to, near(to, edge.to) ? b : undefined, edge.a]] as const) {
          const cut = cuts.find(cut => cut.node ? cut.node === node : near(cut.fraction, at));
          if (cut) marks.push(`${cut.index}:${dot(vector(cut.point, inward), cut.axis) >= 0 ? '+' : '-'}`);
          else if (node) ends.push(node);
        }
        for (const node of ends) {
          if (!junctions.has(node)) junctions.set(node, []);
          junctions.get(node)!.push(slices.length);
        }
        slices.push({ from, to, ends, marks });
      }
    }
    const visited = new Set<number>();
    const components = new Map<string, RoadRange[]>();
    for (const [i, slice] of slices.entries()) {
      if (visited.has(i)) continue;
      const pending = [slice], marks = new Set<string>();
      visited.add(i);
      for (const entry of pending) {
        entry.marks.forEach(mark => marks.add(mark));
        for (const node of entry.ends) for (const next of junctions.get(node) ?? []) {
          if (visited.has(next)) continue;
          visited.add(next);
          pending.push(slices[next]);
        }
      }
      const sorted = [...marks].sort();
      // Only join components severed by the same verified paired cuts, on the same side of each cut.
      const sameSides = sorted.length && new Set(sorted.map(mark => mark.split(':')[0])).size === sorted.length;
      const key = sameSides && sorted.every(mark => splits[Number(mark.split(':')[0])][1] !== undefined)
        ? sorted.join(',') : `${sorted.join(',')};${i}`;
      const ranges = components.get(key) ?? [];
      ranges.push(...pending.map(({ from, to }) => ({ from, to })));
      components.set(key, ranges);
    }
    return [...components.entries()].map(([key, ranges]) => {
      const routeRanges: RoadRange[] = [];
      for (const range of ranges.sort((a, b) => a.from - b.from)) {
        const last = routeRanges.at(-1);
        if (last && near(last.to, range.from) && !path.breaks.some(gap => near(gap, range.from))) last.to = range.to;
        else routeRanges.push({ ...range });
      }
      const longest = routeRanges.reduce((best, item) => item.to - item.from > best.to - best.from ? item : best);
      const cuts = new Set(key.split(';')[0].split(',').filter(Boolean).map(mark => Number(mark.split(':')[0])));
      return { ...longest, routeRanges, cuts };
    }).filter(section => section.routeRanges.reduce((sum, range) => sum + range.to - range.from, 0) * path.length >= 0.5);
  }

  function between(first: number, last: number) {
    const enclosed = sections([splitAt(first), splitAt(last)]).filter(section => section.cuts.size === 2);
    return enclosed.length === 1 ? enclosed[0] : undefined;
  }

  function sectionsAfterCut(splits: readonly RoadSplit[]) {
    const cut = splits.length - 1;
    const last = splits[cut];
    if (!last) return;
    const [fraction] = last;
    const result = sections(splits);
    const touching = result.filter(section => section.cuts.has(cut));
    // A paired cut can also join previously separate carriageways elsewhere in the route.
    const before = touching.find(section => section.routeRanges.some(range => near(range.to, fraction)));
    const after = touching.find(section => section.routeRanges.some(range => near(range.from, fraction)));
    if (before && after && before !== after) return result;
  }

  return { splitAt, sections, sectionsAfterCut, between };
}
