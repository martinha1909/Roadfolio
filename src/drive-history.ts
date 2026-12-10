import { overlaps, roadRangeEpsilon, selectionRanges, type RoadRange, type RoadReference, type RoadSelection } from './road-selection.ts';

export type DriveRecord = { id: string; version: number; month: string | null; inferred: boolean };
export type DriveOnRoad = DriveRecord & { ranges: RoadRange[]; unmatched: boolean };
export type NewDrive = { month: string | null; road: RoadReference; selection: RoadSelection };

export function isDriveMonth(value: unknown): value is string | null {
  return value === null
    || (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && !value.startsWith('0000'));
}

export function mergeDriveRanges(ranges: readonly RoadRange[]): RoadRange[] {
  const result: RoadRange[] = [];
  for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = result.at(-1);
    if (last && from <= last.to + roadRangeEpsilon) last.to = Math.max(last.to, to);
    else result.push({ from, to });
  }
  return result;
}

export function uncoveredDriveRanges(ranges: readonly RoadRange[], history: readonly RoadRange[]): RoadRange[] {
  const covered = mergeDriveRanges(history);
  const missing: RoadRange[] = [];
  for (const range of mergeDriveRanges(ranges)) {
    let from = range.from;
    for (const saved of covered) {
      if (saved.to <= from + roadRangeEpsilon) continue;
      if (saved.from >= range.to - roadRangeEpsilon) break;
      if (saved.from - from > roadRangeEpsilon) missing.push({ from, to: saved.from });
      from = saved.to;
    }
    if (range.to - from > roadRangeEpsilon) missing.push({ from, to: range.to });
  }
  return missing;
}

export function driveCoverage(drive: DriveOnRoad, selected: readonly RoadRange[], requireAll = false): 'full' | 'partial' | 'earlier' | undefined {
  // Either carriageway covers the same physical section.
  const covers = (target: RoadRange) => drive.ranges.some(range =>
    range.from <= target.from + roadRangeEpsilon && range.to >= target.to - roadRangeEpsilon);
  if (requireAll ? selected.every(covers) : selected.some(covers)) return 'full';
  if (selected.some(target => drive.ranges.some(range => overlaps(range, target)))) return 'partial';
  if (!drive.ranges.length && drive.unmatched) return 'earlier';
}

export function driveStatistics(records: readonly DriveOnRoad[], selection: RoadSelection) {
  const ranges = selectionRanges(selection);
  const full = records.filter(record => driveCoverage(record, ranges, 'routeRanges' in selection) === 'full');
  const dates = full.flatMap(record => record.month === null ? [] : [record.month]);
  const month = full.length === 0 ? undefined : dates.length < full.length ? null : dates.sort().at(-1);
  return { count: full.length, minimum: full.some(record => record.inferred), month };
}
