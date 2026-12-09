import { geographicDistance, positionRoadLines, type Coordinates } from './geography.ts';
import { roadLines, type Road } from './road.ts';

export type RoadRange = { from: number; to: number };
export type RoadSection = RoadRange & { paired?: RoadRange; routeRanges?: RoadRange[] };
export type RoadSelection =
  | { wholeRoad: true; range?: never; ranges?: never }
  | { range: RoadRange; wholeRoad?: never; ranges?: never }
  | { ranges: [RoadRange, RoadRange]; wholeRoad?: never; range?: never }
  | { routeRanges: RoadRange[]; wholeRoad?: never; range?: never; ranges?: never };
export type RoadReference = { id: string; roadVersion: number; sourceRevision?: string; point: Coordinates };

export const wholeRoadRange = { from: 0, to: 1 } as const;
export const roadRangeEpsilon = 1e-10;
export const minimumStretchLength = 0.5;

export function sameLine(a: Coordinates[], b: Coordinates[]): boolean {
  return a.length === b.length && a.every(([x, y], i) => x === b[i][0] && y === b[i][1]);
}

export function overlaps(a: RoadRange, b: RoadRange): boolean {
  return Math.min(a.to, b.to) - Math.max(a.from, b.from) > roadRangeEpsilon;
}

export function reverseRange({ from, to }: RoadRange): RoadRange {
  return { from: 1 - to, to: 1 - from };
}

export function roadSelectionPieces(road: Road) {
  const lines = roadLines(road);
  const { parts, length } = positionRoadLines(lines);
  return parts.map(({ path, start, index }) => {
    const wayId = road.kind === 'added' ? undefined : (road.pieces?.[index] ?? road).wayId;
    const line = lines[index];
    // Store intervals consistently even when another route traverses this way in reverse.
    const reverse = [...line].reverse();
    const reversed = JSON.stringify(line) > JSON.stringify(reverse);
    return {
      index, wayId, key: wayId === undefined ? road.id : `way-${wayId}`, line: reversed ? reverse : line,
      from: start / length, to: (start + path.length) / length, reversed,
    };
  });
}

export function rangeOnPiece(range: RoadRange, { from, to, reversed }: RoadRange & { reversed: boolean }) {
  const start = Math.max(range.from, from);
  const end = Math.min(range.to, to);
  if (end - start <= roadRangeEpsilon) return;
  const local = { from: (start - from) / (to - from), to: (end - from) / (to - from) };
  return reversed ? reverseRange(local) : local;
}

export function rangeOnRoad(range: RoadRange, { from, to, reversed }: RoadRange & { reversed: boolean }): RoadRange {
  const local = reversed ? reverseRange(range) : range;
  return { from: from + local.from * (to - from), to: from + local.to * (to - from) };
}

export function roadSplitSections(path: ReturnType<typeof positionRoadLines>, splits: readonly number[],
  ranges: readonly RoadRange[] = []): RoadRange[] {
  const boundaries = [...new Set([0, ...path.breaks, ...splits, ...ranges.flatMap(({ from, to }) => [from, to]), 1])]
    .sort((a, b) => a - b);
  return boundaries.slice(1).flatMap((to, index) => {
    const range = { from: boundaries[index], to };
    return isValidRoadRange(range, path) ? [range] : [];
  });
}

export function roadSectionAt(
  sections: readonly RoadSection[], path: ReturnType<typeof positionRoadLines>, point: Coordinates,
  fraction = path.project(point).fraction,
): RoadSection | undefined {
  if (path.breaks.includes(fraction)) {
    const previous = path.pointAt(fraction, true);
    if (geographicDistance(point, previous) < geographicDistance(point, path.pointAt(fraction))) {
      return sections.find(section => sectionRanges(section).some(range => range.to === fraction));
    }
  }
  return sections.find(section => sectionRanges(section).some(range => range.from <= fraction
    && (fraction < range.to || (fraction === 1 && range.to === 1))));
}

export function sectionRanges(section: RoadSection): readonly RoadRange[] {
  return section.routeRanges ?? (section.paired ? [section, section.paired] : [section]);
}

export function isValidRoadRange(range: RoadRange, path: ReturnType<typeof positionRoadLines>): boolean {
  if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.from < 0 || range.to > 1) return false;
  return (range.to - range.from) * path.length >= minimumStretchLength
    && !path.breaks.some(boundary => range.from < boundary && boundary < range.to);
}

export function selectionRanges(selection: RoadSelection): readonly RoadRange[] {
  if ('routeRanges' in selection) return selection.routeRanges;
  return selection.wholeRoad ? [wholeRoadRange] : selection.ranges ?? [selection.range];
}

export function isValidRoadSelection(selection: RoadSelection, path: ReturnType<typeof positionRoadLines>): boolean {
  if ('routeRanges' in selection) {
    const { routeRanges } = selection;
    return selection.wholeRoad === undefined && selection.range === undefined && selection.ranges === undefined
      && Array.isArray(routeRanges) && routeRanges.length > 0
      && routeRanges.every((range, index) => range && Number.isFinite(range.from) && Number.isFinite(range.to)
        && range.from >= 0 && range.to <= 1 && range.from < range.to
        && !path.breaks.some(boundary => range.from < boundary && boundary < range.to)
        && (index === 0 || routeRanges[index - 1].to <= range.from))
      && routeRanges.reduce((sum, range) => sum + range.to - range.from, 0) * path.length >= minimumStretchLength;
  }
  if (selection.wholeRoad === true) {
    return selection.range === undefined && selection.ranges === undefined && path.length >= minimumStretchLength;
  }
  if (selection.wholeRoad !== undefined) return false;
  if (selection.ranges === undefined) return isValidRoadRange(selection.range, path);
  if (selection.range !== undefined || !Array.isArray(selection.ranges) || selection.ranges.length !== 2) return false;
  const [a, b] = selection.ranges;
  return isValidRoadRange(a, path) && isValidRoadRange(b, path) && a.to <= b.from;
}
