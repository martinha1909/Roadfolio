import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import type { Coordinates } from './geography';
import { landBackground } from './landscape-style';
import { mapSelection } from './road-style';

const searchLabelId = 'roadfolio-search-label';
export const searchPinId = 'roadfolio-search-pin';
export const physicalRegionLabelsId = 'roadfolio-physical-regions';
const labelFont = ['Noto Sans Regular'];
const boldLabelFont = ['Noto Sans Bold'];
const terrainLabelHalo = '#FBFAF4';

// The broad anchors follow NRCan physiography. Range and fjord anchors follow local topographic maps.
const physicalRegions = [
  { name: 'Canadian Shield', center: [-76, 51.45], rank: 0 },
  { name: 'Appalachian Mountains', center: [-70.59, 46.59], rank: 0 },
  { name: 'Torngat Mountains', center: [-64.28, 59.47], rank: 1 },
  { name: 'Laurentian Mountains', center: [-74.36, 46.47], rank: 1 },
  { name: 'Saint Lawrence Lowlands', center: [-72.78, 46], rank: 1 },
  { name: 'Abitibi Upland', center: [-76.85, 49.72], rank: 1 },
  { name: 'Monts Chic-Chocs', center: [-66.32, 48.92], rank: 2 },
  { name: 'White Mountains', center: [-71.37, 44.23], rank: 2 },
  { name: 'Saguenay Fjord', center: [-70.29, 48.26], rank: 2 },
  { name: 'Monts Groulx (Uapishka)', center: [-67.98, 51.60], rank: 2 },
] satisfies { name: string; center: Coordinates; rank: number }[];

const placeLabelSizes: Record<string, ExpressionSpecification> = {
  label_other: ['interpolate', ['linear'], ['zoom'], 9, 11.5, 13, 14],
  label_village: ['interpolate', ['linear'], ['zoom'], 9, 13.5, 13, 16],
  label_town: ['interpolate', ['linear'], ['zoom'], 6, 14, 12, 18.25],
  label_city: ['interpolate', ['linear'], ['zoom'], 4, 14.5, 7, 18.5, 12, 22.5],
  label_city_capital: ['interpolate', ['linear'], ['zoom'], 4, 15.5, 7, 19.5, 12, 24],
};

export const roadLabelPaint = {
  'text-color': '#394F63',
  'text-halo-color': landBackground,
  'text-halo-width': 1.15,
  'text-halo-blur': 0.23,
};

export function styleBasemapLabels(map: Map): void {
  const waterLabelPaint = { ...roadLabelPaint, 'text-color': '#1C425D', 'text-halo-color': '#EEF6F8',
    'text-halo-width': 1.4, 'text-halo-blur': 0.2 };
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol') continue;
    if (layer.id === 'poi_transit') {
      map.setPaintProperty(layer.id, 'icon-opacity', 0.75);
      map.setPaintProperty(layer.id, 'text-opacity', 0.82);
    }
    const source = layer['source-layer'];
    const paint = layer.id.startsWith('highway-name-') ? roadLabelPaint
      : source === 'water_name' || source === 'waterway' ? waterLabelPaint : undefined;
    if (paint) {
      if (paint === waterLabelPaint) map.setLayoutProperty(layer.id, 'text-letter-spacing', 0.025);
      for (const property of Object.keys(paint) as (keyof typeof paint)[]) {
        map.setPaintProperty(layer.id, property, paint[property]);
      }
    }
  }
  for (const [id, size] of Object.entries(placeLabelSizes)) {
    const layer = map.getLayer(id);
    if (layer?.type !== 'symbol' || layer.sourceLayer !== 'place') continue;
    const city = id.startsWith('label_city');
    map.setLayoutProperty(id, 'text-size', size);
    map.setLayoutProperty(id, 'text-font', boldLabelFont);
    map.setLayoutProperty(id, 'text-transform', 'none');
    map.setLayoutProperty(id, 'text-letter-spacing', 0.01);
    map.setLayoutProperty(id, 'text-padding', city ? 4 : 3);
    map.setPaintProperty(id, 'text-color', city ? '#182A39' : id === 'label_town' ? '#203542' : '#324752');
    map.setPaintProperty(id, 'text-halo-color', terrainLabelHalo);
    map.setPaintProperty(id, 'text-halo-width', city ? 1.85 : 1.55);
    map.setPaintProperty(id, 'text-halo-blur', 0.2);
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
      'text-color': '#2E5040',
      'text-halo-color': terrainLabelHalo,
      'text-halo-width': 1.35,
      'text-halo-blur': 0.22,
    },
  }, firstPlaceLabel?.id);
}

export function addPhysicalRegionLabels(map: Map): void {
  const firstSymbol = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
  const rank: ExpressionSpecification = ['get', 'rank'];
  map.addSource(physicalRegionLabelsId, {
    type: 'geojson',
    attribution: '<a href="https://atlas.gc.ca/phys/en/index.html" title="Physiographic regions · Natural Resources Canada">© NRCan</a>',
    data: {
      type: 'FeatureCollection',
      features: physicalRegions.map(({ name, center, rank }) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: center },
        properties: { name, rank },
      })),
    },
  });
  map.addLayer({
    id: physicalRegionLabelsId,
    type: 'symbol',
    source: physicalRegionLabelsId,
    minzoom: 4,
    maxzoom: 12,
    filter: ['step', ['zoom'], ['==', rank, 0], 6, ['<=', rank, 1], 7, true, 10, ['>', rank, 0], 11, ['==', rank, 2]],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Italic'],
      'text-size': ['interpolate', ['linear'], ['zoom'],
        4, 14, 6, ['match', rank, 0, 18, 1, 15, 12], 9, ['match', rank, 0, 21, 1, 18, 15],
        12, 16],
      'text-letter-spacing': 0.055,
      'text-max-width': 16,
      'text-padding': 4,
      'text-variable-anchor': ['center', 'top', 'bottom'],
      'symbol-sort-key': rank,
    },
    paint: {
      'text-color': '#294639',
      'text-halo-color': terrainLabelHalo,
      'text-halo-width': 1.65,
      'text-halo-blur': 0.24,
      'text-opacity': ['interpolate', ['linear'], ['zoom'],
        4, 0.35, 5, 0.96, 6, ['match', rank, 0, 0.98, 1, 0.55, 0], 7, ['match', rank, 2, 0.55, 0.98],
        8, 0.96, 10, ['match', rank, 0, 0, 1, 0.7, 0.92], 11, ['match', rank, 2, 0.75, 0],
        12, 0],
    },
  }, firstSymbol);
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
      'circle-color': mapSelection.line,
      'circle-radius': 6,
      'circle-stroke-color': mapSelection.casing,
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
      'text-color': mapSelection.text,
      'text-halo-color': mapSelection.casing,
      'text-halo-width': 2,
    },
  });
}
