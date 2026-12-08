import { geographicDistance, positionRoadLines } from './geography.ts';
import { roadLines, type Road } from './road.ts';
import { isValidRatingRange, minimumStretchLength, ratingRangeEpsilon, type RatingSection, type RoadRating } from './road-rating.ts';

export type RatingSplit = readonly [fraction: number, opposite?: number];

const oppositeDirections: Record<string, string> = {
  north: 'south', south: 'north', east: 'west', west: 'east', forward: 'backward', backward: 'forward',
};

// Resist jumps to a distant part of a route and tolerate wide freeway medians at interchanges.
const maxCarriagewayDistance = 200;

export function dividedRoadRating(road: Road, path: ReturnType<typeof positionRoadLines>) {
  if (road.kind !== 'mapped' || !road.pieces || !road.route?.directions) return;
  const roles = road.route.directions;
  const directions = road.pieces.map(({ wayId }) => roles[wayId]?.toLowerCase().replace(/bound$/, ''));
  const direction = directions[0];
  const boundary = directions.findIndex(role => role !== direction);
  if (!direction || boundary <= 0 || !oppositeDirections[direction]
      || directions.slice(boundary).some(role => role !== oppositeDirections[direction])) return;

  const lines = roadLines(road);
  const left = positionRoadLines(lines.slice(0, boundary));
  const right = positionRoadLines(lines.slice(boundary));
  if (!left.length || !right.length || left.breaks.length || right.breaks.length) return;
  const join = left.length / path.length;
  const sameEnds = geographicDistance(left.pointAt(0), right.pointAt(0)) <= maxCarriagewayDistance
    && geographicDistance(left.pointAt(1), right.pointAt(1)) <= maxCarriagewayDistance;
  const oppositeEnds = geographicDistance(left.pointAt(0), right.pointAt(1)) <= maxCarriagewayDistance
    && geographicDistance(left.pointAt(1), right.pointAt(0)) <= maxCarriagewayDistance;
  if (sameEnds === oppositeEnds) return;
  const start: readonly [number, number] = [0, oppositeEnds ? 1 : join];
  const finish: readonly [number, number] = [join, oppositeEnds ? join : 1];

  function pair(fraction: number): readonly [number, number] | undefined {
    if (fraction === 0) return start;
    if (fraction === join) return oppositeEnds ? finish : start;
    if (fraction === 1) return oppositeEnds ? start : finish;
    const onLeft = fraction < join;
    const other = (onLeft ? right : left).project(path.pointAt(fraction));
    if (other.distance > maxCarriagewayDistance) return;
    return onLeft ? [fraction, join + other.fraction * (1 - join)] : [other.fraction * join, fraction];
  }

  function sections(splits: readonly RatingSplit[], ratings: readonly RoadRating[]): RatingSection[] | undefined {
    const points: Array<readonly [number, number]> = [start, finish];
    function add(cut: RatingSplit) {
      const [a, b] = cut;
      if (b === undefined) return false;
      if (points.some(([first, second]) => Math.abs(a - first) <= ratingRangeEpsilon
        && Math.abs(b - second) <= ratingRangeEpsilon)) return true;
      if (points.some(([first, second]) => Math.min(Math.abs(a - first), Math.abs(b - second)) * path.length
        < minimumStretchLength || (a > first) !== (oppositeEnds ? b < second : b > second))) return false;
      points.push([a, b]);
      return true;
    }
    if (!splits.every(add)) return;
    const saved = [...new Set(ratings.flatMap(({ from, to }) => [from, to]))]
      .filter(endpoint => [0, join, 1].every(end => Math.abs(endpoint - end) > ratingRangeEpsilon))
      .map(endpoint => ({ endpoint, cut: pair(endpoint) }));
    for (const { endpoint, cut } of saved) {
      if (!cut) return;
      // A split was projected in one direction. Match both saved endpoints without projecting it back.
      const side = endpoint < join ? 0 : 1;
      const match = saved.find(other => (other.endpoint < join) !== (side === 0) && other.cut
        && (Math.abs(other.endpoint - cut[1 - side]) <= ratingRangeEpsilon
          || Math.abs(endpoint - other.cut[side]) <= ratingRangeEpsilon));
      const savedCut = match ? [side === 0 ? endpoint : match.endpoint, side === 1 ? endpoint : match.endpoint] as const : cut;
      if (!add(savedCut)) return;
    }
    points.sort((a, b) => a[0] - b[0]);

    return points.slice(1).flatMap(([to, opposite], index) => {
      const [from, previous] = points[index];
      const range = { from, to, paired: oppositeEnds ? { from: opposite, to: previous } : { from: previous, to: opposite } };
      return isValidRatingRange(range, path) && isValidRatingRange(range.paired, path) ? [range] : [];
    });
  }

  return { pair, sections };
}
