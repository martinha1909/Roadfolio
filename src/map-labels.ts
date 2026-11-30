import type { GeoJSONSource, Map } from 'maplibre-gl';
import type { Coordinates } from './overpass';

const searchLabelId = 'roadfolio-search-label';
export const searchPinId = 'roadfolio-search-pin';
const labelFont = ['Noto Sans Regular'];

export function addNaturalAreaLabels(map: Map): void {
  if (map.getSource('openmaptiles')?.type !== 'vector') return;

  const firstPlaceLabel = map.getStyle().layers.find(layer =>
    layer.type === 'symbol' && layer['source-layer'] === 'place',
  );
  map.addLayer({
    id: 'roadfolio-natural-area-labels',
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': 'park',
    minzoom: 8,
    filter: ['all', ['==', ['geometry-type'], 'Point'], ['has', 'name']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': labelFont,
      'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 14, 14],
      'text-max-width': 14,
      'symbol-sort-key': ['coalesce', ['get', 'rank'], 100],
    },
    paint: {
      'text-color': '#316050',
      'text-halo-color': '#f7faf5',
      'text-halo-width': 1.3,
    },
  }, firstPlaceLabel?.id);
}

export function setSearchLabels(
  map: Map,
  labels: readonly { name: string; center: Coordinates; pin?: boolean }[] = [],
): void {
  const source = map.getSource<GeoJSONSource>(searchLabelId);
  const data = {
    type: 'FeatureCollection' as const,
    features: labels.map(({ name, center, pin }) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: center },
      properties: { name, pin: pin ?? false },
    })),
  };
  if (source) {
    source.setData(data);
    return;
  }
  if (labels.length === 0) return;

  map.addSource(searchLabelId, { type: 'geojson', data });
  map.addLayer({
    id: searchPinId,
    type: 'circle',
    source: searchLabelId,
    filter: ['==', ['get', 'pin'], true],
    paint: {
      'circle-color': '#156ddd',
      'circle-radius': 6,
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: searchLabelId,
    type: 'symbol',
    source: searchLabelId,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': labelFont,
      'text-size': 16,
      'text-max-width': 15,
      'text-allow-overlap': true,
      'text-offset': ['case', ['get', 'pin'], ['literal', [0, 1.35]], ['literal', [0, 0]]],
    },
    paint: {
      'text-color': '#174c41',
      'text-halo-color': '#fff',
      'text-halo-width': 2,
    },
  });
}
