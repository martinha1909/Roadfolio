import type { Map } from 'maplibre-gl';
import palette from './land-cover-palette.json';
import { loadRegionalRaster } from './regional-raster';

export const landCoverColors = {
  Forest: palette.forest,
  Farmland: palette.farmland,
  Developed: palette.developed,
  Water: palette.water,
} as const;

export const landBackground = palette.background;

export async function addWorldCover(map: Map): Promise<void> {
  const source = await loadRegionalRaster('./land-cover/worldcover.json');
  if (!source) return;
  const { minzoom, maxzoom } = source;
  const id = 'roadfolio-worldcover';
  const style = map.getStyle();
  if (!style || map.getSource(id)) return;
  const before = style.layers.find(layer => layer.type !== 'background' && layer.type !== 'raster')?.id;
  map.addSource(id, source);
  map.addLayer({
    id, type: 'raster', source: id, minzoom: Math.max(0, minzoom - 1),
    paint: {
      'raster-opacity': ['interpolate', ['linear'], ['zoom'],
        Math.max(0, minzoom - 1), 0, minzoom + 0.65, 1, maxzoom + 1, 0.94, maxzoom + 5, 0.58],
      'raster-fade-duration': 160,
    },
  }, before);
}

export function styleLandscape(map: Map): void {
  const water = palette.water;
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'background') {
      map.setPaintProperty(layer.id, 'background-color', landBackground);
    } else if (layer.type === 'fill' && layer['source-layer'] === 'water') {
      map.setPaintProperty(layer.id, 'fill-color', water);
    } else if (layer.type === 'line' && layer['source-layer'] === 'waterway') {
      map.setPaintProperty(layer.id, 'line-color', water);
    } else if (layer.type === 'line' && layer['source-layer'] === 'boundary') {
      const provincial = layer.id === 'boundary_3';
      map.setPaintProperty(layer.id, 'line-color', '#70808A');
      map.setPaintProperty(layer.id, 'line-opacity', ['interpolate', ['linear'], ['zoom'],
        4, provincial ? 0.22 : 0.54, 9, provincial ? 0.41 : 0.66, 15, provincial ? 0.36 : 0.55]);
      map.setPaintProperty(layer.id, 'line-width', ['interpolate', ['linear'], ['zoom'],
        4, provincial ? 0.6 : 0.8, 9, provincial ? 0.95 : 1.35, 15, provincial ? 1.25 : 1.8]);
    }
  }
  if (map.getLayer('natural_earth')?.type === 'raster') {
    map.setPaintProperty('natural_earth', 'raster-opacity',
      ['interpolate', ['linear'], ['zoom'], 0, 0.62, 4, 0.39, 6.9, 0.02]);
  }
  for (const [id, color] of Object.entries({
    landcover_wood: landCoverColors.Forest,
    landcover_grass: palette.grass,
    landuse_residential: landCoverColors.Developed,
    landuse_hospital: landCoverColors.Developed,
    landuse_school: landCoverColors.Developed,
  })) {
    if (map.getLayer(id)?.type !== 'fill') continue;
    map.setPaintProperty(id, 'fill-color', color);
    map.setPaintProperty(id, 'fill-opacity', 1);
    map.setPaintProperty(id, 'fill-antialias', true);
  }
  if (map.getLayer('park')?.type === 'fill') {
    map.setPaintProperty('park', 'fill-color', '#A9C3A8');
    map.setPaintProperty('park', 'fill-outline-color', '#A9C3A8');
    map.setPaintProperty('park', 'fill-opacity', 0.16);
  }

  if (map.getLayer('park_outline')?.type === 'line') {
    map.setPaintProperty('park_outline', 'line-color', '#728876');
    map.setPaintProperty('park_outline', 'line-opacity',
      ['interpolate', ['linear'], ['zoom'], 6, 0.12, 12, 0.32]);
  }

  if (map.getSource('openmaptiles')?.type !== 'vector') return;

  map.addLayer({
    id: 'roadfolio-land-developed',
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landuse',
    filter: ['match', ['get', 'class'], ['commercial', 'industrial', 'retail', 'university'], true, false],
    paint: { 'fill-color': landCoverColors.Developed },
  }, map.getLayer('landcover_wood')?.id);
  map.addLayer({
    id: 'roadfolio-land-farmland',
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landcover',
    filter: ['==', ['get', 'class'], 'farmland'],
    paint: { 'fill-color': landCoverColors.Farmland },
  }, map.getStyle().layers.find(layer => layer.type === 'line' && layer['source-layer'] === 'waterway')?.id);
}
