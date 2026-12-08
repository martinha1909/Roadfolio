import type { Coordinates } from './geography.ts';

// OpenStreetMap stores coordinates to seven decimal places. Interpolated endpoints
// can differ slightly from the same stored vertex due to floating-point arithmetic.
function vertexKey([lon, lat]: Coordinates): string {
  return `${Math.round(lon * 1e7)},${Math.round(lat * 1e7)}`;
}

export function splitAtRoadJunctions(lines: readonly Coordinates[][], nearbyRoads: readonly Coordinates[][] = []): Coordinates[][][] {
  const owners = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    for (const point of line) {
      const key = vertexKey(point);
      const previous = owners.get(key);
      if (previous === undefined) owners.set(key, index);
      else if (previous !== index) owners.set(key, -1);
    }
  }
  for (const road of nearbyRoads) {
    for (const point of road) {
      const key = vertexKey(point);
      if (owners.has(key)) owners.set(key, -1);
    }
  }

  // The GeoJSON tiler keeps each line's endpoints when simplifying at lower zooms.
  return lines.map(line => {
    const parts: Coordinates[][] = [];
    let start = 0;
    for (let index = 1; index < line.length - 1; index++) {
      if (owners.get(vertexKey(line[index])) !== -1) continue;
      parts.push(line.slice(start, index + 1));
      start = index;
    }
    parts.push(start ? line.slice(start) : line);
    return parts;
  });
}
