import type { GeoJSONSource, Map } from 'maplibre-gl';

export const searchLabelId = 'roadfolio-search-label';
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

export function setSearchLabel(map: Map, place?: { name: string; center: [number, number] }): void {
  const source = map.getSource<GeoJSONSource>(searchLabelId);
  if (!place) {
    source?.setData({ type: 'FeatureCollection', features: [] });
    return;
  }

  const label = {
    type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: place.center },
    properties: { name: place.name },
  };
  if (source) {
    source.setData(label);
    return;
  }

  map.addSource(searchLabelId, { type: 'geojson', data: label });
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
    },
    paint: {
      'text-color': '#174c41',
      'text-halo-color': '#fff',
      'text-halo-width': 2,
    },
  });
}
