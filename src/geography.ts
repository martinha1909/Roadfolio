export type Coordinates = [longitude: number, latitude: number];

export function isCoordinates(value: unknown): value is Coordinates {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

const radians = Math.PI / 180;

export function geographicDistance(a: Coordinates, b: Coordinates): number {
  const lat = (b[1] - a[1]) * radians;
  const lon = (b[0] - a[0]) * radians;
  const h = Math.sin(lat / 2) ** 2
    + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin(lon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function isContinuousRoadLine(lines: Coordinates[][]): boolean {
  return lines.length > 0 && lines.every((line, index) =>
    index === 0 || geographicDistance(lines[index - 1].at(-1)!, line[0]) <= 1);
}

function interpolate(a: Coordinates, b: Coordinates, fraction: number): Coordinates {
  const longitude = a[0] + (((b[0] - a[0] + 540) % 360) - 180) * fraction;
  return [((longitude + 540) % 360) - 180, a[1] + (b[1] - a[1]) * fraction];
}

export function positionLine(line: readonly Coordinates[]) {
  const offsets = [0];
  for (let i = 1; i < line.length; i++) offsets.push(offsets[i - 1] + geographicDistance(line[i - 1], line[i]));
  const length = offsets.at(-1)!;

  function pointAt(fraction: number): Coordinates {
    if (fraction <= 0) return line[0];
    if (fraction >= 1) return line.at(-1)!;
    const target = fraction * length;
    const i = offsets.findIndex(offset => offset > target);
    if (i < 1) return line.at(-1)!;
    return interpolate(line[i - 1], line[i], (target - offsets[i - 1]) / (offsets[i] - offsets[i - 1]));
  }

  function section(from: number, to: number): Coordinates[] {
    return [
      pointAt(from),
      ...line.filter((_, i) => offsets[i] > from * length && offsets[i] < to * length),
      pointAt(to),
    ];
  }

  function project(point: Coordinates) {
    const lonScale = Math.cos(point[1] * radians);
    let best = { fraction: 0, distance: Infinity, segment: 0 };
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const x = (((b[0] - a[0] + 540) % 360) - 180) * lonScale;
      const y = b[1] - a[1];
      const dx = (((point[0] - a[0] + 540) % 360) - 180) * lonScale;
      const dy = point[1] - a[1];
      if (offsets[i] === offsets[i - 1]) continue;
      const local = Math.max(0, Math.min(1, (dx * x + dy * y) / (x ** 2 + y ** 2)));
      const gap = geographicDistance(point, interpolate(a, b, local));
      if (gap < best.distance) {
        best = { fraction: (offsets[i - 1] + local * (offsets[i] - offsets[i - 1])) / length,
          distance: gap, segment: i - 1 };
      }
    }
    return best;
  }

  return { length, pointAt, section, project };
}

export function positionRoadLines(lines: Coordinates[][]) {
  let length = 0;
  const parts = lines.flatMap((line, index) => {
    if (line.length < 2) return [];
    const path = positionLine(line);
    if (path.length === 0) return [];
    const start = length;
    length += path.length;
    return [{ path, start, index }];
  });
  const breaks = parts.flatMap(({ start, index }, i) =>
    i > 0 && !isContinuousRoadLine([lines[parts[i - 1].index], lines[index]]) ? [start / length] : []);

  function project(point: Coordinates) {
    let best = { fraction: 0, distance: Infinity, point };
    for (const { path, start } of parts) {
      const hit = path.project(point);
      if (hit.distance < best.distance) {
        best = { distance: hit.distance, fraction: (start + hit.fraction * path.length) / length,
          point: path.pointAt(hit.fraction) };
      }
    }
    return best;
  }

  function pointAt(fraction: number, end = false): Coordinates {
    const target = fraction * length;
    const part = parts.find(({ path, start }) => end
      ? fraction <= (start + path.length) / length : fraction < (start + path.length) / length) ?? parts.at(-1)!;
    return part.path.pointAt((target - part.start) / part.path.length);
  }

  function section(from: number, to: number): Coordinates[][] {
    return parts.flatMap(({ path, start }) => {
      if (from >= (start + path.length) / length || to <= start / length) return [];
      const lower = Math.max(0, (from * length - start) / path.length);
      const upper = Math.min(1, (to * length - start) / path.length);
      return lower < upper ? [path.section(lower, upper)] : [];
    });
  }

  return { length, parts, breaks, project, pointAt, section };
}
