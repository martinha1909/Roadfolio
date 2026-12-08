import { geographicDistance, positionLine, type Coordinates } from './geography.ts';
import { isRoadLine, roadLines, type Road } from './road.ts';

export type IncomingRoad = { id: string; line: unknown };

export type RoadMergeDecision = { incomingId: string } & (
  | { status: 'invalid'; reason: 'invalid-line' }
  | { status: 'duplicate'; matchedRoadIds: string[] }
  | { status: 'add' | 'extend'; additions: Coordinates[][]; matchedRoadIds: string[] }
  | { status: 'conflict'; reason: 'nearby-alignment'; line: Coordinates[]; candidateRoadIds: string[] }
);

type Interval = [from: number, to: number];
type ReferenceSegment = { roadId: string; start: Coordinates; end: Coordinates };

// Provisional tolerances in metres for the geometry fixtures. Calibrate against real sources.
const coincidentDistance = 1;
const reviewDistance = 15;
const minimumParallelCosine = Math.cos(Math.PI / 9);
const metresPerDegree = geographicDistance([0, 0], [1, 0]);
const radians = Math.PI / 180;
const distanceEpsilon = 0.001;

function stripOverlap(from: number, to: number, start: Coordinates, end: Coordinates, width: number): Interval | undefined {
  const slope = (end[1] - start[1]) / (end[0] - start[0]);
  if (slope === 0) return Math.abs(start[1]) <= width ? [from, to] : undefined;

  const atLowerEdge = start[0] + (-width - start[1]) / slope;
  const atUpperEdge = start[0] + (width - start[1]) / slope;
  const clippedFrom = Math.max(from, Math.min(atLowerEdge, atUpperEdge));
  const clippedTo = Math.min(to, Math.max(atLowerEdge, atUpperEdge));
  return clippedTo - clippedFrom > distanceEpsilon ? [clippedFrom, clippedTo] : undefined;
}

function uncoveredIntervals(coverage: Interval[], length: number): Interval[] {
  coverage.sort(([a], [b]) => a - b);
  const gaps: Interval[] = [];
  let coveredUntil = 0;
  for (const [from, to] of coverage) {
    if (from - coveredUntil > distanceEpsilon) gaps.push([coveredUntil, from]);
    coveredUntil = Math.max(coveredUntil, to);
  }
  if (length - coveredUntil > distanceEpsilon) gaps.push([coveredUntil, length]);
  return gaps;
}

function additionLine(path: ReturnType<typeof positionLine>, [from, to]: Interval): Coordinates[] {
  const points = path.section(from / path.length, to / path.length);
  // Roundoff at a cut can return both an existing vertex and its interpolated copy.
  if (points.length > 2 && geographicDistance(points[0], points[1]) <= distanceEpsilon) points.shift();
  if (points.length > 2 && geographicDistance(points.at(-2)!, points.at(-1)!) <= distanceEpsilon) points.pop();
  return points;
}

function compareRoad(incomingId: string, line: Coordinates[], reference: ReferenceSegment[]): RoadMergeDecision {
  const path = positionLine(line);
  const coverage: Interval[] = [];
  const matched = new Set<string>();
  const nearby: { roadId: string; interval: Interval }[] = [];
  let offset = 0;

  for (let index = 1; index < line.length; index++) {
    const start = line[index - 1];
    const end = line[index];
    const length = geographicDistance(start, end);
    if (!length) continue;

    // Resolve coordinates along and across the incoming segment in a local metre grid.
    const longitudeScale = metresPerDegree * Math.cos((start[1] + end[1]) / 2 * radians);
    const longitudeOffset = (longitude: number, origin = start[0]) =>
      ((longitude - origin + 540) % 360 - 180) * longitudeScale;
    const dx = longitudeOffset(end[0]);
    const dy = (end[1] - start[1]) * metresPerDegree;
    const planarLength = Math.hypot(dx, dy);
    if (!planarLength) {
      offset += length;
      continue;
    }
    const alongScale = length / planarLength;
    const distanceAlongPath = (x: number) => {
      if (x <= distanceEpsilon) return offset;
      if (planarLength - x <= distanceEpsilon) return offset + length;
      return offset + x * alongScale;
    };
    const toSegmentAxes = (x: number, latitude: number): Coordinates => {
      const y = (latitude - start[1]) * metresPerDegree;
      return [(x * dx + y * dy) / planarLength, (y * dx - x * dy) / planarLength];
    };

    for (const segment of reference) {
      const referenceX = longitudeOffset(segment.start[0]);
      const a = toSegmentAxes(referenceX, segment.start[1]);
      const b = toSegmentAxes(referenceX + longitudeOffset(segment.end[0], segment.start[0]), segment.end[1]);
      const along = Math.abs(b[0] - a[0]);
      if (!along || along < Math.hypot(along, b[1] - a[1]) * minimumParallelCosine) continue;

      const from = Math.max(0, Math.min(a[0], b[0]));
      const to = Math.min(planarLength, Math.max(a[0], b[0]));
      if (to - from <= distanceEpsilon) continue;
      const close = stripOverlap(from, to, a, b, reviewDistance);
      if (!close) continue;
      nearby.push({ roadId: segment.roadId, interval: [distanceAlongPath(close[0]), distanceAlongPath(close[1])] });

      const same = stripOverlap(from, to, a, b, coincidentDistance);
      if (same) {
        coverage.push([distanceAlongPath(same[0]), distanceAlongPath(same[1])]);
        matched.add(segment.roadId);
      }
    }
    offset += length;
  }

  const gaps = uncoveredIntervals(coverage, path.length);
  const candidateRoadIds = [...new Set(nearby.filter(({ interval: [from, to] }) => gaps.some(([start, end]) =>
    Math.min(to, end) - Math.max(from, start) > distanceEpsilon)).map(({ roadId }) => roadId))].sort();
  if (candidateRoadIds.length) return { incomingId, status: 'conflict', reason: 'nearby-alignment', line, candidateRoadIds };

  const matchedRoadIds = [...matched].sort();
  if (gaps.length === 0 && matched.size) return { incomingId, status: 'duplicate', matchedRoadIds };

  const additions = matched.size ? gaps.map(gap => additionLine(path, gap)) : [line];
  return { incomingId, status: matched.size ? 'extend' : 'add', additions, matchedRoadIds };
}

export function planRoadMerge(incoming: readonly IncomingRoad[], existing: readonly Road[]): RoadMergeDecision[] {
  const reference: ReferenceSegment[] = [];
  for (const road of existing) {
    for (const line of roadLines(road)) {
      for (let index = 1; index < line.length; index++) {
        reference.push({ roadId: road.id, start: line[index - 1], end: line[index] });
      }
    }
  }
  return incoming.map(({ id, line }) => isRoadLine(line)
    ? compareRoad(id, line, reference)
    : { incomingId: id, status: 'invalid', reason: 'invalid-line' });
}
