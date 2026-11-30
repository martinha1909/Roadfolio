import { addProtocol, type Map } from 'maplibre-gl';
import contour from 'maplibre-contour';

const viewStorageKey = 'roadfolio:map-view';
const elevationId = 'roadfolio-elevation';
const contourId = 'roadfolio-contours';
const hillshadeId = 'roadfolio-hillshade';
const contourLabelId = 'roadfolio-contour-labels';
const contourMinZoom = 11;
const landCoverId = 'roadfolio-terrain-cover';
const developedId = 'roadfolio-terrain-developed';
const landCoverColors = {
  Forest: '#91b99a',
  Farmland: '#ebd499',
  Developed: '#c8b8ce',
};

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
      'hillshade-exaggeration': 0.35,
      'hillshade-shadow-color': '#333d33',
    },
  }, before);
  map.addLayer({
    id: contourId,
    type: 'line',
    source: contourId,
    'source-layer': 'contours',
    minzoom: contourMinZoom,
    paint: {
      'line-color': '#765a46',
      'line-opacity': ['match', ['get', 'level'], 1, 0.55, 0.32],
      'line-width': ['match', ['get', 'level'], 1, 1, 0.55],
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
      'text-color': '#5d4939',
      'text-halo-color': '#fffaf1',
      'text-halo-width': 1,
    },
  }, before);
}

function addLandCover(map: Map): void {
  map.addLayer({
    id: developedId,
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landuse',
    filter: ['match', ['get', 'class'], [
      'residential', 'commercial', 'industrial', 'retail', 'school', 'university', 'hospital',
    ], true, false],
    paint: { 'fill-color': landCoverColors.Developed, 'fill-opacity': 0.85 },
  }, hillshadeId);
  map.addLayer({
    id: landCoverId,
    type: 'fill',
    source: 'openmaptiles',
    'source-layer': 'landcover',
    filter: ['match', ['get', 'class'], ['wood', 'farmland'], true, false],
    paint: {
      'fill-color': ['match', ['get', 'class'], 'wood', landCoverColors.Forest, landCoverColors.Farmland],
      'fill-opacity': 0.88,
    },
  }, hillshadeId);
}

export function initMapViews(controls: HTMLElement, map: Map): void {
  const terrainButton = controls.querySelector<HTMLButtonElement>('#terrain-toggle')!;
  const options = controls.querySelector<HTMLElement>('#terrain-options')!;
  const legend = controls.querySelector<HTMLUListElement>('#terrain-legend')!;
  const contours = controls.querySelector<HTMLInputElement>('#terrain-contours')!;
  const hasLandCover = map.getSource('openmaptiles')?.type === 'vector';
  const terrainLayers = [hillshadeId];
  if (hasLandCover) {
    terrainLayers.push(landCoverId, developedId);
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
      if (hasLandCover) addLandCover(map);
    }
    for (const id of terrainLayers) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    }
    enabled = visible;
    updateContours();
    terrainButton.setAttribute('aria-pressed', String(enabled));
    options.hidden = !enabled;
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
