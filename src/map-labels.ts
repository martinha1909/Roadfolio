import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import type { Coordinates } from './geography';
import { landBackground } from './landscape-style';

const searchLabelId = 'roadfolio-search-label';
export const searchPinId = 'roadfolio-search-pin';
const labelFont = ['Noto Sans Regular'];

const placeLabelSizes: Record<string, ExpressionSpecification> = {
  label_other: ['interpolate', ['linear'], ['zoom'], 9, 10, 13, 12],
  label_village: ['interpolate', ['linear'], ['zoom'], 9, 11, 13, 13],
  label_town: ['interpolate', ['linear'], ['zoom'], 6, 11, 12, 15],
  label_city: ['interpolate', ['linear'], ['zoom'], 4, 12, 7, 15, 12, 19],
  label_city_capital: ['interpolate', ['linear'], ['zoom'], 4, 13, 7, 16, 12, 20],
};

export const roadLabelPaint = {
  'text-color': '#455D70',
  'text-halo-color': landBackground,
  'text-halo-width': 0.95,
  'text-halo-blur': 0.35,
};

export function styleBasemapLabels(map: Map): void {
  const waterLabelPaint = { ...roadLabelPaint, 'text-color': '#3E647B' };
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol') continue;
    const source = layer['source-layer'];
    const paint = layer.id.startsWith('highway-name-') ? roadLabelPaint
      : source === 'water_name' || source === 'waterway' ? waterLabelPaint : undefined;
    if (paint) {
      if (paint === waterLabelPaint) map.setLayoutProperty(layer.id, 'text-letter-spacing', 0.06);
      for (const property of Object.keys(paint) as (keyof typeof paint)[]) {
        map.setPaintProperty(layer.id, property, paint[property]);
      }
    }
  }
  for (const [id, size] of Object.entries(placeLabelSizes)) {
    const layer = map.getLayer(id);
    if (layer?.type !== 'symbol' || layer.sourceLayer !== 'place') continue;
    map.setLayoutProperty(id, 'text-size', size);
    map.setLayoutProperty(id, 'text-font', labelFont);
    map.setLayoutProperty(id, 'text-transform', 'none');
    map.setLayoutProperty(id, 'text-letter-spacing', 0.015);
    map.setLayoutProperty(id, 'text-padding', id.startsWith('label_city') ? 4 : 3);
    map.setPaintProperty(id, 'text-color', '#344743');
    map.setPaintProperty(id, 'text-halo-color', landBackground);
    map.setPaintProperty(id, 'text-halo-width', 1);
    map.setPaintProperty(id, 'text-halo-blur', 0.35);
  }
}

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
      'text-size': ['interpolate', ['linear'], ['zoom'], 8, 10, 14, 13],
      'text-padding': 4,
      'text-max-width': 14,
      'symbol-sort-key': ['coalesce', ['get', 'rank'], 100],
    },
    paint: {
      'text-color': '#476952',
      'text-halo-color': landBackground,
      'text-halo-width': 1,
      'text-halo-blur': 0.4,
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
