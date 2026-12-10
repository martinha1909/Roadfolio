import { isContinuousRoadLine, positionRoadLines, type Coordinates } from './geography.ts';
import { roadLines, wholeRoadDetails, type Road, type RoadClass, type RoadDetails } from './road.ts';
import {
  overlaps, rangeOnRoad, roadSelectionPieces, roadRangeEpsilon, sameLine, sectionRanges, wholeRoadRange,
  type RoadRange, type RoadReference, type RoadSection, type RoadSelection,
} from './road-selection.ts';

export const ratingLevels = {
  exceptional: { label: 'Exceptional', color: '#7029C9', casing: '#F9F7F0' },
  enjoyable: { label: 'Enjoyable', color: '#169447', casing: '#21362D' },
  average: { label: 'Average', color: '#D4AC00', casing: '#574808' },
  'below-average': { label: 'Below average', color: '#E87524', casing: '#5D3A25' },
  unenjoyable: { label: 'Unenjoyable', color: '#C92F42', casing: '#F9F7F0' },
} as const;

export type RatingLevel = keyof typeof ratingLevels;
export type RatingValue = { level: RatingLevel; note: string };
type RatingUpdate = { level: RatingLevel; note?: string };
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
export const maxRatingNoteLength = 1000;

export type RatingChange = (RoadSelection & { value: RatingUpdate | null }) | { clearOldGeometry: true };
export type RatingEdit = RoadReference & { version: number } & RatingChange;
export const maxBatchRatingStretches = 30;
export type BatchRatingEdit = {
  version: number;
  targets: { road: RoadReference; selection: RoadSelection; driveId?: string }[];
  value?: RatingUpdate;
  note?: string;
  driveMonth?: string | null;
};

export function ratingRoadPieces(road: Road) {
  return roadSelectionPieces(road).map(({ index, key, wayId, line, from, to, reversed }) => {
    const mapped = road.kind === 'mapped' ? road.pieces?.[index] ?? road : undefined;
    const piece: Omit<RatingPiece, 'ratings'> = {
      key, roadId: road.id, wayId, line, roadClass: mapped?.roadClass,
      details: road.kind === 'mapped' ? { ...(road.pieces?.[index].details ?? road.providerDetails), ...road.details }
        : wholeRoadDetails(road),
    };
    return { piece, from, to, reversed };
  });
}

export function ratingRangesOnRoad(road: Road, state: ReadonlyMap<string, RatingPiece>): RoadRating[] {
  const results: RoadRating[] = [];
  const path = positionRoadLines(roadLines(road));
  for (const { piece, from, to, reversed } of ratingRoadPieces(road)) {
    const saved = state.get(piece.key);
    if (!saved || !sameLine(saved.line, piece.line)) continue;
    for (const rating of reversed ? [...saved.ratings].reverse() : saved.ratings) {
      const range = rangeOnRoad(rating, { from, to, reversed });
      const previous = results.at(-1);
      if (previous && Math.abs(previous.to - range.from) <= roadRangeEpsilon && sameRating(previous, rating)
          && isContinuousRoadLine(path.section(previous.from, range.to))) {
        previous.to = range.to;
      } else {
        results.push({ ...rating, ...range });
      }
    }
  }
  return results;
}

function sameRating(a: RatingValue, b: RatingValue): boolean {
  return a.level === b.level && a.note === b.note;
}

export function uniformRating(ranges: readonly RoadRating[], selection: RoadRange = wholeRoadRange,
  same = sameRating): RatingValue | undefined {
  let first: RoadRating | undefined;
  let end = selection.from;
  for (const range of ranges) {
    if (!overlaps(range, selection)) continue;
    if (range.from > end + roadRangeEpsilon || (first && !same(first, range))) return;
    first ??= range;
    end = range.to;
  }
  if (selection.to - end <= roadRangeEpsilon) return first;
}

export function uniformSectionRating(ranges: readonly RoadRating[], section: RoadSection, same = sameRating): RatingValue | undefined {
  const intervals = sectionRanges(section);
  const first = uniformRating(ranges, intervals[0], same);
  return first && intervals.slice(1).every(interval => {
    const value = uniformRating(ranges, interval, same);
    return value && same(first, value);
  }) ? first : undefined;
}

export function applyRating(ratings: readonly RoadRating[], range: RoadRange, value: RatingUpdate | null): RoadRating[] {
  const pieces = ratings.flatMap(rating => {
    if (!overlaps(rating, range)) return [{ ...rating }];
    const remaining: RoadRating[] = [];
    if (range.from - rating.from > roadRangeEpsilon) remaining.push({ ...rating, to: range.from });
    if (rating.to - range.to > roadRangeEpsilon) remaining.push({ ...rating, from: range.to });
    return remaining;
  });
  if (value?.note !== undefined) {
    pieces.push({ ...range, level: value.level, note: value.note });
  } else if (value) {
    // A rating-only edit preserves notes on every part of the selected stretch.
    let from = range.from;
    for (const rating of ratings) {
      if (!overlaps(rating, range)) continue;
      const start = Math.max(range.from, rating.from);
      const end = Math.min(range.to, rating.to);
      if (start - from > roadRangeEpsilon) pieces.push({ from, to: start, level: value.level, note: '' });
      pieces.push({ from: start, to: end, level: value.level, note: rating.note });
      from = end;
    }
    if (range.to - from > roadRangeEpsilon) pieces.push({ from, to: range.to, level: value.level, note: '' });
  }
  const merged: RoadRating[] = [];
  for (const piece of pieces.sort((a, b) => a.from - b.from)) {
    const previous = merged.at(-1);
    if (previous && Math.abs(previous.to - piece.from) <= roadRangeEpsilon && sameRating(previous, piece)) {
      previous.to = piece.to;
    } else {
      merged.push(piece);
    }
  }
  return merged;
}
