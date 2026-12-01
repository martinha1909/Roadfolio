import type { Map } from 'maplibre-gl';

export const landCoverColors = {
  Forest: '#D4E4CF',
  Farmland: '#EDE4C8',
  Developed: '#E1DEDA',
};

export const landBackground = '#F5F3ED';
export const terrainLandCoverLayers = ['roadfolio-land-developed', 'roadfolio-land-farmland'] as const;

export function styleLandscape(map: Map): void {
  const water = '#A5CDE2';
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'background') {
      map.setPaintProperty(layer.id, 'background-color', landBackground);
    } else if (layer.type === 'fill' && layer['source-layer'] === 'water') {
      map.setPaintProperty(layer.id, 'fill-color', water);
    } else if (layer.type === 'line' && layer['source-layer'] === 'waterway') {
      map.setPaintProperty(layer.id, 'line-color', water);
    }
  }
  for (const [id, color] of Object.entries({
    landcover_wood: landCoverColors.Forest,
    landcover_grass: '#E5EBDD',
    landuse_residential: landCoverColors.Developed,
    landuse_hospital: landCoverColors.Developed,
    landuse_school: landCoverColors.Developed,
    park: '#E2EBDC',
  })) {
    if (map.getLayer(id)?.type !== 'fill') continue;
    map.setPaintProperty(id, 'fill-color', color);
    map.setPaintProperty(id, 'fill-opacity', 1);
  }

  if (map.getLayer('park_outline')?.type === 'line') {
    map.setPaintProperty('park_outline', 'line-color', '#819581');
    map.setPaintProperty('park_outline', 'line-opacity', 0.45);
  }

  if (map.getSource('openmaptiles')?.type !== 'vector') return;

  map.addLayer({
    id: terrainLandCoverLayers[0],
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landuse',
    filter: ['match', ['get', 'class'], ['commercial', 'industrial', 'retail', 'university'], true, false],
    layout: { visibility: 'none' },
    paint: { 'fill-color': landCoverColors.Developed },
  }, map.getLayer('landcover_wood')?.id);
  map.addLayer({
    id: terrainLandCoverLayers[1],
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landcover',
    filter: ['==', ['get', 'class'], 'farmland'],
    layout: { visibility: 'none' },
    paint: { 'fill-color': landCoverColors.Farmland },
  }, map.getStyle().layers.find(layer => layer.type === 'line' && layer['source-layer'] === 'waterway')?.id);
}
