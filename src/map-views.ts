import { addProtocol, type Map } from 'maplibre-gl';
import contour from 'maplibre-contour';
import { landBackground, landCoverColors } from './landscape-style';
import { addPhysicalRegionLabels, physicalRegionLabelsId } from './map-labels';
import { loadRegionalRaster } from './regional-raster';

const viewStorageKey = 'roadfolio:map-view';
const elevationId = 'roadfolio-elevation';
const contourId = 'roadfolio-contours';
const hillshadeId = 'roadfolio-hillshade';
const elevationTintId = 'roadfolio-elevation-tint';
const compositeId = 'roadfolio-composite-relief';
const contourLabelId = 'roadfolio-contour-labels';
const contourMinZoom = 11;
const terrainLayers = [compositeId, elevationTintId, hillshadeId, physicalRegionLabelsId];

async function addCompositeRelief(map: Map): Promise<void> {
  const source = await loadRegionalRaster('./terrain-relief/relief.json');
  if (!source || !map.getLayer(elevationTintId)) return;
  const fadeEndZoom = 10.8;
  map.addSource(compositeId, source);
  map.addLayer({
    id: compositeId, source: compositeId, type: 'raster',
    minzoom: 3.5, maxzoom: fadeEndZoom,
    layout: { visibility: 'none' },
    paint: {
      'raster-opacity': ['interpolate', ['linear'], ['zoom'],
        3.5, 0, 5, 0.92, 8.3, 0.89, 9.5, 0.53, fadeEndZoom, 0],
      'raster-fade-duration': 180,
    },
  }, elevationTintId);
}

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
    id: elevationTintId,
    type: 'color-relief',
    source: elevationId,
    minzoom: 4,
    paint: {
      'color-relief-color': ['interpolate', ['linear'], ['elevation'],
        -500, 'rgba(222,232,231,0)', 0, 'rgba(222,232,231,0.18)', 100, 'rgba(222,232,231,0.16)',
        320, 'rgba(235,232,215,0)', 650, 'rgba(179,159,131,0.16)', 1100, 'rgba(159,139,117,0.24)',
        2300, 'rgba(148,135,128,0.26)', 4000, 'rgba(182,188,194,0.28)'],
      'color-relief-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.35, 7, 0.92, 10, 0.87, 15, 0.42],
    },
  }, before);
  map.addLayer({
    id: hillshadeId,
    type: 'hillshade',
    source: elevationId,
    paint: {
      'hillshade-method': 'multidirectional',
      'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 3, 0.12, 7, 0.5, 10, 0.52, 15, 0.29],
      'hillshade-shadow-color': ['#374A42', 'rgba(63,83,72,0.48)', 'rgba(73,86,74,0.46)'],
      'hillshade-highlight-color': ['rgba(250,246,230,0.82)', 'rgba(249,248,235,0.38)', 'rgba(249,247,231,0.34)'],
      'hillshade-illumination-anchor': 'map',
      'hillshade-illumination-direction': [315, 45, 245],
      // Thirty-degree illumination leaves flat ground at the neutral shading value.
      'hillshade-illumination-altitude': [30, 30, 30],
    },
  }, before);
  addPhysicalRegionLabels(map);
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
    if (visible && !map.getLayer(hillshadeId)) {
      addTerrain(map);
      void addCompositeRelief(map).then(() => {
        if (enabled && map.getLayer(compositeId)) map.setLayoutProperty(compositeId, 'visibility', 'visible');
      }).catch(error => console.warn('Roadfolio could not load the regional terrain relief.', error));
    }
    for (const id of terrainLayers) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    }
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
