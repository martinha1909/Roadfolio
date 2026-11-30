import type { GeoJSONSource, Map } from 'maplibre-gl';
import { searchLabelId } from './map-labels';

type Coordinates = [longitude: number, latitude: number];

type RoadShape = {
  lines: Coordinates[][];
  bounds: [southwest: Coordinates, northeast: Coordinates];
};

type OverpassWay = {
  type: string;
  geometry?: { lon: number; lat: number }[];
};

const highlightId = 'road-search-highlight';

export async function fetchRoadShape(
  wayIds: readonly number[],
  roadName: string,
  countryCode: string | undefined,
  signal: AbortSignal,
): Promise<RoadShape | undefined> {
  // Expand from the matched ways through shared nodes and keep their exact OSM name.
  const query = `[out:json][timeout:12];
way(id:${wayIds.join(',')})["highway"]["name"];
complete(256) {
  >;
  way(bn)["highway"]["name"=${JSON.stringify(roadName)}];
};
out geom;`;
  const endpoint = countryCode === 'CA' || countryCode === 'US'
    ? 'https://ovp.dresel.systems/api-na/interpreter'
    : 'https://overpass.private.coffee/api/interpreter';
  const response = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ data: query }),
    signal,
  });
  if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status}`);
  const data = await response.json() as { elements?: OverpassWay[]; remark?: string } | null;
  if (!Array.isArray(data?.elements) || data.remark) throw new Error('Incomplete Overpass response');

  const lines: Coordinates[][] = [];
  const southwest: Coordinates = [Infinity, Infinity];
  const northeast: Coordinates = [-Infinity, -Infinity];

  for (const way of data.elements) {
    if (way.type !== 'way' || !Array.isArray(way.geometry) || way.geometry.length < 2) continue;
    if (!way.geometry.every(point => point && Number.isFinite(point.lon) && Number.isFinite(point.lat))) continue;

    const line: Coordinates[] = [];
    for (const { lon, lat } of way.geometry) {
      line.push([lon, lat]);
      southwest[0] = Math.min(southwest[0], lon);
      southwest[1] = Math.min(southwest[1], lat);
      northeast[0] = Math.max(northeast[0], lon);
      northeast[1] = Math.max(northeast[1], lat);
    }
    lines.push(line);
  }

  if (lines.length) return { lines, bounds: [southwest, northeast] };
}

export function setRoadHighlight(map: Map, road?: RoadShape): void {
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
    map.addLayer({
      id: highlightId,
      source: highlightId,
      type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#156ddd',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3, 16, 7],
        'line-opacity': 0.9,
      },
    }, map.getLayer(searchLabelId) ? searchLabelId : undefined);
  }

  map.fitBounds(road.bounds, { padding: 48, maxZoom: 16 });
}
