import { addProtocol, type Map } from 'maplibre-gl';
import contour from 'maplibre-contour';
import { landBackground, landCoverColors } from './landscape-style';

const viewStorageKey = 'roadfolio:map-view';
const elevationId = 'roadfolio-elevation';
const contourId = 'roadfolio-contours';
const hillshadeId = 'roadfolio-hillshade';
const contourLabelId = 'roadfolio-contour-labels';
const contourMinZoom = 11;
function addTerrain(map: Map): void {
  // Mapterhorn's global archive has elevation tiles through zoom 12.
  const maxzoom = 12;
  const dem = new contour.DemSource({
    id: elevationId,
    url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
    encoding: 'terrarium',
    maxzoom,
    worker: true,
  });
  dem.setupMaplibre({ addProtocol });
  map.addSource(elevationId, {
    type: 'raster-dem',
    tiles: [dem.sharedDemProtocolUrl],
    encoding: 'terrarium',
    tileSize: 512,
    maxzoom,
    attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
  });
  map.addSource(contourId, {
    type: 'vector',
    tiles: [dem.contourProtocolUrl({
      thresholds: { [contourMinZoom]: [100, 500], 12: [50, 200], 14: [20, 100] },
    })],
    minzoom: contourMinZoom,
    maxzoom: 15,
  });

  const before = map.getStyle().layers.find(layer =>
    layer.type === 'line' && layer['source-layer'] === 'waterway',
  )?.id;
  map.addLayer({
    id: hillshadeId,
    type: 'hillshade',
    source: elevationId,
    paint: {
      'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 3, 0.08, 7, 0.32, 10, 0.34, 15, 0.18],
      'hillshade-shadow-color': '#4F6259',
      'hillshade-highlight-color': '#F8F6E9',
      'hillshade-accent-color': '#7E897A',
      'hillshade-illumination-anchor': 'map',
      'hillshade-illumination-direction': 315,
    },
  }, before);
  map.addLayer({
    id: contourId,
    type: 'line',
    source: contourId,
    'source-layer': 'contours',
    minzoom: contourMinZoom,
    paint: {
      'line-color': '#807467',
      'line-opacity': ['match', ['get', 'level'], 1, 0.44, 0.24],
      'line-width': ['match', ['get', 'level'], 1, 0.85, 0.45],
    },
  }, before);
  map.addLayer({
    id: contourLabelId,
    type: 'symbol',
    source: contourId,
    'source-layer': 'contours',
    minzoom: 12,
    filter: ['==', ['get', 'level'], 1],
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 300,
      'text-field': ['concat', ['to-string', ['get', 'ele']], ' m'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 11,
    },
    paint: {
      'text-color': '#65594F',
      'text-halo-color': landBackground,
      'text-halo-width': 1,
    },
  }, before);
}

export function initMapViews(controls: HTMLElement, map: Map): void {
  const terrainButton = controls.querySelector<HTMLButtonElement>('#terrain-toggle')!;
  const options = controls.querySelector<HTMLElement>('#terrain-options')!;
  const legend = controls.querySelector<HTMLUListElement>('#terrain-legend')!;
  const contours = controls.querySelector<HTMLInputElement>('#terrain-contours')!;
  const contourControl = contours.closest('label')!;
  const hasLandCover = map.getSource('openmaptiles')?.type === 'vector';
  if (hasLandCover) {
    for (const [label, color] of Object.entries(landCoverColors)) {
      const item = document.createElement('li');
      item.textContent = label;
      item.style.setProperty('--land-cover-color', color);
      legend.append(item);
    }
    legend.hidden = false;
  }

  contours.checked = false;
  let enabled = false;
  function updateContours(): void {
    for (const id of [contourId, contourLabelId]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', enabled && contours.checked ? 'visible' : 'none');
    }
  }

  function setTerrainVisible(visible: boolean): void {
    if (visible && !map.getLayer(hillshadeId)) addTerrain(map);
    if (map.getLayer(hillshadeId)) map.setLayoutProperty(hillshadeId, 'visibility', visible ? 'visible' : 'none');
    enabled = visible;
    updateContours();
    terrainButton.setAttribute('aria-pressed', String(enabled));
    options.hidden = !hasLandCover && !enabled;
    contourControl.hidden = !enabled;
  }

  contours.addEventListener('change', updateContours);
  terrainButton.addEventListener('click', () => {
    setTerrainVisible(!enabled);
    try {
      localStorage.setItem(viewStorageKey, enabled ? 'terrain' : 'standard');
    } catch {
      // Terrain remains usable when browser storage is unavailable.
    }
  });

  let savedView: string | null = null;
  try {
    savedView = localStorage.getItem(viewStorageKey);
  } catch {
    // Keep the standard view when browser storage is unavailable.
  }
  setTerrainVisible(savedView === 'terrain' || savedView === 'landscape');
  terrainButton.hidden = false;
}
