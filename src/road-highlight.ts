import type { Coordinates } from './geography';
import type { FitBoundsOptions, GeoJSONSource, Map } from 'maplibre-gl';
import { searchPinId } from './map-labels';
import { connectedRoadQuery, fetchOverpass } from './overpass';
import { mapSelection } from './road-style';

type RoadShape = {
  lines: Coordinates[][];
  bounds: [southwest: Coordinates, northeast: Coordinates];
};

const highlightId = 'road-search-highlight';

export async function fetchRoadShape(
  wayIds: readonly number[],
  roadName: string,
  countryCode: string | undefined,
  signal: AbortSignal,
): Promise<RoadShape | undefined> {
  const elements = await fetchOverpass(`${connectedRoadQuery(wayIds, roadName)}\nout geom;`, countryCode, signal);
  const lines: Coordinates[][] = [];

  for (const way of elements) {
    if (way.type !== 'way' || !Array.isArray(way.geometry) || way.geometry.length < 2) continue;
    if (!way.geometry.every(point => point && Number.isFinite(point.lon) && Number.isFinite(point.lat))) continue;
    lines.push(way.geometry.map(({ lon, lat }) => [lon, lat]));
  }
  if (lines.length) return roadShapeFromLines(lines);
}

export function roadShapeFromLines(lines: Coordinates[][]): RoadShape {
  const southwest: Coordinates = [Infinity, Infinity];
  const northeast: Coordinates = [-Infinity, -Infinity];
  for (const line of lines) {
    for (const [lon, lat] of line) {
      southwest[0] = Math.min(southwest[0], lon);
      southwest[1] = Math.min(southwest[1], lat);
      northeast[0] = Math.max(northeast[0], lon);
      northeast[1] = Math.max(northeast[1], lat);
    }
  }
  return { lines, bounds: [southwest, northeast] };
}

export function setRoadHighlight(map: Map, road?: RoadShape, padding: FitBoundsOptions['padding'] = 48): void {
  const source = map.getSource<GeoJSONSource>(highlightId);
  if (!road) {
    source?.setData({ type: 'FeatureCollection', features: [] });
    return;
  }

  const feature = {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'MultiLineString' as const, coordinates: road.lines },
  };

  if (source) {
    source.setData(feature);
  } else {
    map.addSource(highlightId, { type: 'geojson', data: feature });
    const before = map.getLayer(searchPinId) ? searchPinId : undefined;
    for (const [id, color, outset] of [
      [`${highlightId}-casing`, mapSelection.casing, 2], [highlightId, mapSelection.line, 0],
    ] as const) {
      map.addLayer({
        id, source: highlightId, type: 'line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': color,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3 + outset, 16, 6.5 + outset],
          'line-opacity': 0.96,
        },
      }, before);
    }
  }

  map.fitBounds(road.bounds, { padding, maxZoom: 16 });
}
