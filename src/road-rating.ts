import { geographicDistance, isContinuousRoadLine, positionRoadLines, type Coordinates } from './geography.ts';
import { roadLines, wholeRoadDetails, type Road, type RoadClass, type RoadDetails } from './road.ts';

export const ratingLevels = {
  exceptional: { label: 'Exceptional', color: '#7029C9', casing: '#F9F7F0' },
  enjoyable: { label: 'Enjoyable', color: '#169447', casing: '#21362D' },
  average: { label: 'Average', color: '#D4AC00', casing: '#574808' },
  'below-average': { label: 'Below average', color: '#E87524', casing: '#5D3A25' },
  unenjoyable: { label: 'Unenjoyable', color: '#C92F42', casing: '#F9F7F0' },
} as const;

export type RatingLevel = keyof typeof ratingLevels;
export type RoadRange = { from: number; to: number };
export type RatingSection = RoadRange & { paired?: RoadRange };
export type RatingSelection =
  | { wholeRoad: true; range?: never; ranges?: never }
  | { range: RoadRange; wholeRoad?: never; ranges?: never }
  | { ranges: [RoadRange, RoadRange]; wholeRoad?: never; range?: never };
export type RatingValue = { level: RatingLevel; note: string };
export type RoadRating = RoadRange & RatingValue;
export type RatingPiece = {
  key: string;
  roadId: string;
  wayId?: number;
  roadClass?: RoadClass;
  details: RoadDetails;
  line: Coordinates[];
  ratings: RoadRating[];
};
export type AtlasRatings = { version: number; pieces: RatingPiece[] };
export type RatingChange = (RatingSelection & { value: RatingValue | null }) | { clearOldGeometry: true };
export type RatingEdit = { id: string; roadVersion: number; sourceRevision?: string; point: Coordinates; version: number }
  & RatingChange;

export const wholeRoadRange = { from: 0, to: 1 } as const;
export const maxRatingNoteLength = 1000;
export const ratingRangeEpsilon = 1e-10;
export const minimumStretchLength = 0.5;

export function sameLine(a: Coordinates[], b: Coordinates[]): boolean {
  return a.length === b.length && a.every(([x, y], i) => x === b[i][0] && y === b[i][1]);
}

export function ratingRoadPieces(road: Road) {
  const lines = roadLines(road);
  const { parts, length } = positionRoadLines(lines);
  return parts.map(({ path, start, index }) => {
    const mapped = road.kind === 'mapped' ? road.pieces?.[index] ?? road : undefined;
    const wayId = mapped?.wayId;
    const line = lines[index];
    // A route can traverse an OSM way in either direction. Keep one coordinate order for stored intervals.
    const reverse = [...line].reverse();
    const reversed = JSON.stringify(line) > JSON.stringify(reverse);
    const piece: Omit<RatingPiece, 'ratings'> = {
      key: wayId === undefined ? road.id : `way-${wayId}`, roadId: road.id, wayId,
      roadClass: mapped?.roadClass,
      details: road.kind === 'mapped'
        ? { ...(road.pieces?.[index].details ?? road.providerDetails), ...road.details }
        : wholeRoadDetails(road),
      line: reversed ? reverse : line,
    };
    return { piece, from: start / length, to: (start + path.length) / length, reversed };
  });
}

export function reverseRange({ from, to }: RoadRange): RoadRange {
  return { from: 1 - to, to: 1 - from };
}

export function ratingRangesOnRoad(road: Road, state: ReadonlyMap<string, RatingPiece>): RoadRating[] {
  const results: RoadRating[] = [];
  const path = positionRoadLines(roadLines(road));
  for (const { piece, from, to, reversed } of ratingRoadPieces(road)) {
    const saved = state.get(piece.key);
    if (!saved || !sameLine(saved.line, piece.line)) continue;
    for (const rating of reversed ? [...saved.ratings].reverse() : saved.ratings) {
      const local = reversed ? reverseRange(rating) : rating;
      const range = { from: from + local.from * (to - from), to: from + local.to * (to - from) };
      const previous = results.at(-1);
      if (previous && Math.abs(previous.to - range.from) <= ratingRangeEpsilon && sameRating(previous, rating)
          && isContinuousRoadLine(path.section(previous.from, range.to))) {
        previous.to = range.to;
      } else {
        results.push({ ...rating, ...range });
      }
    }
  }
  return results;
}

export function overlaps(a: RoadRange, b: RoadRange): boolean {
  return Math.min(a.to, b.to) - Math.max(a.from, b.from) > ratingRangeEpsilon;
}

function sameRating(a: RatingValue, b: RatingValue): boolean {
  return a.level === b.level && a.note === b.note;
}

export function uniformRating(ranges: readonly RoadRating[], selection: RoadRange = wholeRoadRange): RatingValue | undefined {
  let first: RoadRating | undefined;
  let end = selection.from;
  for (const range of ranges) {
    if (!overlaps(range, selection)) continue;
    if (range.from > end + ratingRangeEpsilon || (first && !sameRating(first, range))) return;
    first ??= range;
    end = range.to;
  }
  if (selection.to - end <= ratingRangeEpsilon) return first;
}

export function uniformSectionRating(ranges: readonly RoadRating[], section: RatingSection): RatingValue | undefined {
  const first = uniformRating(ranges, section);
  if (!section.paired) return first;
  const second = uniformRating(ranges, section.paired);
  return first && second && sameRating(first, second) ? first : undefined;
}

export function ratingSplitSections(path: ReturnType<typeof positionRoadLines>, splits: readonly number[],
  ratings: readonly RoadRating[] = []): RoadRange[] {
  const boundaries = [...new Set([0, ...path.breaks, ...splits, ...ratings.flatMap(({ from, to }) => [from, to]), 1])]
    .sort((a, b) => a - b);
  return boundaries.slice(1).flatMap((to, index) => {
    const range = { from: boundaries[index], to };
    return isValidRatingRange(range, path) ? [range] : [];
  });
}

export function ratingSectionAt(
  sections: readonly RatingSection[], path: ReturnType<typeof positionRoadLines>, point: Coordinates,
  fraction = path.project(point).fraction,
): RatingSection | undefined {
  const intervals = (section: RatingSection) => section.paired ? [section, section.paired] : [section];
  if (path.breaks.includes(fraction)) {
    const previous = path.pointAt(fraction, true);
    if (geographicDistance(point, previous) < geographicDistance(point, path.pointAt(fraction))) {
      return sections.find(section => intervals(section).some(range => range.to === fraction));
    }
  }
  return sections.find(section => intervals(section).some(range => range.from <= fraction
    && (fraction < range.to || (fraction === 1 && range.to === 1))));
}

export function applyRating(ratings: readonly RoadRating[], range: RoadRange, value: RatingValue | null): RoadRating[] {
  const pieces = ratings.flatMap(rating => {
    if (!overlaps(rating, range)) return [{ ...rating }];
    const remaining: RoadRating[] = [];
    if (range.from - rating.from > ratingRangeEpsilon) remaining.push({ ...rating, to: range.from });
    if (rating.to - range.to > ratingRangeEpsilon) remaining.push({ ...rating, from: range.to });
    return remaining;
  });
  if (value) pieces.push({ ...range, ...value });
  const merged: RoadRating[] = [];
  for (const piece of pieces.sort((a, b) => a.from - b.from)) {
    const previous = merged.at(-1);
    if (previous && Math.abs(previous.to - piece.from) <= ratingRangeEpsilon && sameRating(previous, piece)) {
      previous.to = piece.to;
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

export function isValidRatingRange(range: RoadRange, path: ReturnType<typeof positionRoadLines>): boolean {
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.from < 0 || range.to > 1) return false;
  return (range.to - range.from) * path.length >= minimumStretchLength
    && !path.breaks.some(boundary => range.from < boundary && boundary < range.to);
}

export function isValidRatingSelection(selection: RatingSelection, path: ReturnType<typeof positionRoadLines>): boolean {
  if (selection.wholeRoad) return path.length >= minimumStretchLength;
  if (!selection.ranges) return isValidRatingRange(selection.range, path);
  const [a, b] = selection.ranges;
  return selection.ranges.length === 2 && Boolean(a && b)
    && isValidRatingRange(a, path) && isValidRatingRange(b, path) && a.to <= b.from;
}
