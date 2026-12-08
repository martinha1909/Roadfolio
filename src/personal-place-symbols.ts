import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import { placeCategories, placeCategoryIds, type PersonalPlace, type PlaceCategory } from './personal-place';

const layerId = 'roadfolio-personal-places';
export const personalPlaceMinZoom = 1.5;

function iconMarkup(category: PlaceCategory): string {
  const { color, icon } = placeCategories[category];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="48" height="48">
    <circle cx="12" cy="12" r="11" fill="${color}" stroke="#fff" stroke-width="1.2"/>
    <path d="${icon}" transform="translate(3 3) scale(.75)" stroke="#fff" fill="none"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function placeIcon(category: PlaceCategory): HTMLElement {
  const icon = document.createElement('span');
  icon.className = 'personal-place-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = iconMarkup(category);
  return icon;
}

export function initPersonalPlaceSymbols(map: Map) {
  map.addSource(layerId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  for (const category of placeCategoryIds) {
    const image = new Image();
    image.onload = () => {
      if (map.getSource(layerId) && !map.hasImage(`personal-place-${category}`)) {
        map.addImage(`personal-place-${category}`, image, { pixelRatio: 2 });
      }
    };
    image.src = `data:image/svg+xml,${encodeURIComponent(iconMarkup(category))}`;
  }

  const before = map.getStyle().layers.find(layer => layer.type === 'symbol'
    && layer['source-layer'] === 'transportation_name')?.id;
  map.addLayer({
    id: layerId, type: 'symbol', source: layerId, minzoom: personalPlaceMinZoom,
    layout: {
      visibility: 'none',
      'icon-image': ['concat', 'personal-place-', ['get', 'primary']],
      'icon-size': ['interpolate', ['linear'], ['zoom'],
        personalPlaceMinZoom, 0.54, 3, 0.64, 5, 0.82, 9, 0.94, 14, 1.04],
      'icon-padding': 3,
      'text-optional': true,
      'text-field': ['step', ['zoom'], '', 10, ['get', 'name']],
      'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
      'text-radial-offset': 1.12,
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 12, 15, 14],
      'text-font': ['Noto Sans Regular'],
      'text-max-width': 12,
    },
    paint: {
      'text-color': '#20333d',
      'text-halo-color': '#fff',
      'text-halo-width': 1.3,
    },
  }, before);

  return {
    show(active: boolean) {
      map.setLayoutProperty(layerId, 'visibility', active ? 'visible' : 'none');
    },
    display(places: Iterable<PersonalPlace>) {
      map.getSource<GeoJSONSource>(layerId)!.setData({
        type: 'FeatureCollection',
        features: Array.from(places, ({ id, point, name, categories }) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: point },
          properties: {
            id, name, primary: categories[0],
            ...Object.fromEntries(categories.map(category => [`category-${category}`, true])),
          },
        })),
      });
    },
    filter(visible: PlaceCategory[], editingId?: string) {
      const categoryFilter: ExpressionSpecification | boolean = visible.length > 0
        ? ['any', ...visible.map(category => ['has', `category-${category}`] as ExpressionSpecification)] : false;
      map.setFilter(layerId, editingId ? ['all', categoryFilter, ['!=', ['get', 'id'], editingId]] : categoryFilter);
    },
    hits(point: Parameters<Map['queryRenderedFeatures']>[0]) {
      return map.queryRenderedFeatures(point, { layers: [layerId] });
    },
  };
}
