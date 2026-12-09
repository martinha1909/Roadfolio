import type { ExpressionSpecification, Map } from 'maplibre-gl';
import artwork from './assets/road-shields.json';
import { basemapRoadClass, roadClassVisibility } from './road-style';

const prefix = 'roadfolio-shield-';
const shieldLayers = ['highway-shield-non-us', 'highway-shield-us-interstate', 'road_shield_us'];
const networkFields = ['network', ...Array.from({ length: 6 }, (_, index) => `route_${index + 1}_network`)];
const visibleRoadClass: ExpressionSpecification = ['any', ['!', ['has', 'class']], roadClassVisibility(basemapRoadClass)];

function hasNetwork(...values: string[]): ExpressionSpecification {
  return ['any', ...networkFields.map((field): ExpressionSpecification => [
    'in', ['to-string', ['get', field]], ['literal', values],
  ])];
}

const stateNetwork: ExpressionSpecification = ['coalesce', ...networkFields.map((field): ExpressionSpecification => [
  'get', ['to-string', ['get', field]], ['literal', artwork.networks],
]), 'neutral'];

const shield: ExpressionSpecification = [
  'case',
  hasNetwork('us-interstate', 'US:I'), 'us-interstate',
  hasNetwork('us-highway', 'US:US'), 'us-highway',
  hasNetwork('ca-transcanada', 'CA:transcanada', 'CA:transcanada:namedRoute'), 'transcanada',
  hasNetwork('CA:QC:A'), 'qc-autoroute',
  hasNetwork('CA:QC:R'), 'qc-route',
  hasNetwork('CA:ON:primary', 'CA:ON:primary:Toll'), 'on-primary',
  stateNetwork,
];

const ref: ExpressionSpecification = ['to-string', ['get', 'ref']];
const refLength: ExpressionSpecification = ['length', ref];
const refSize: ExpressionSpecification = ['to-string', ['min', 6, ['max', 1, refLength]]];
const shieldImage: ExpressionSpecification = [
  'let', 'shield', shield,
  ['coalesce',
    ['image', ['match', ['var', 'shield'],
      'us-highway', ['concat', 'us-highway_', refSize],
      'neutral', ['concat', prefix, 'neutral-', refSize],
      ['concat', prefix, ['var', 'shield']],
    ]],
    ['image', ['concat', prefix, 'neutral-', refSize]],
  ],
];

export async function styleRoadShields(map: Map): Promise<void> {
  const layers = shieldLayers.filter(id => map.getLayer(id)?.type === 'symbol');
  if (!layers.length) return;

  const image = (await map.loadImage(new URL('./assets/road-shields.png', import.meta.url).href)).data;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  context.drawImage(image, 0, 0);

  const textColor: ExpressionSpecification = ['match', shield, 'us-highway', '#20272D', '#34435B'];
  const textOffset: ExpressionSpecification = [
    'match', shield, 'us-highway', ['literal', [0, 0]], ['literal', [0, 0]],
  ];
  for (const [id, { x, y, width, height, color, offset }] of Object.entries(artwork.sprites)) {
    map.addImage(prefix + id, context.getImageData(x, y, width, height), { pixelRatio: 2 });
    if (id.startsWith('neutral-')) continue;
    textColor.splice(-1, 0, id, color);
    textOffset.splice(-1, 0, id, ['literal', offset]);
  }

  for (const id of layers) {
    const network: ExpressionSpecification = ['to-string', ['get', 'network']];
    const system: ExpressionSpecification = id === 'highway-shield-us-interstate'
      ? ['==', network, 'us-interstate']
      : id === 'road_shield_us'
        ? ['match', network, ['us-highway', 'us-state'], true, false]
        : ['match', network, ['us-interstate', 'us-highway', 'us-state'], false, true];
    map.setFilter(id, ['all', ['has', 'ref'], ['>', refLength, 0], ['<=', refLength, 6], system, visibleRoadClass,
      ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false]]);
    map.setLayoutProperty(id, 'icon-image', shieldImage);
    map.setLayoutProperty(id, 'icon-size', ['interpolate', ['linear'], ['zoom'], 7, 1.1, 11, 1.08, 14, 1]);
    map.setLayoutProperty(id, 'symbol-spacing', ['interpolate', ['linear'], ['zoom'], 7, 240, 13, 200]);
    map.setLayoutProperty(id, 'text-field', ref);
    map.setLayoutProperty(id, 'text-font', ['Noto Sans Bold']);
    map.setLayoutProperty(id, 'text-size', ['step', refLength, ['match', shield, 'neutral', 9, 10], 4, 8, 5, 7.5]);
    map.setLayoutProperty(id, 'text-offset', textOffset);
    map.setPaintProperty(id, 'text-color', textColor);
  }
}
