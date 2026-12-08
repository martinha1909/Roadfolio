import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { initPlaceSearch } from './place-search';
import { initAtlasRoadLayers } from './atlas-roads';
import { initRoadFilters } from './road-filters';
import { initMapControls } from './map-controls';

const mapContainer = document.querySelector<HTMLElement>('#map')!;
const statusPanel = document.querySelector<HTMLElement>('#map-status')!;
const statusMessage = document.querySelector<HTMLElement>('#map-message')!;
const retryButton = document.querySelector<HTMLButtonElement>('#map-retry')!;
let mapReady = false;

function showStatus(message: string, retry = false): void {
  statusMessage.textContent = message;
  retryButton.hidden = !retry;
  statusPanel.hidden = false;
}

function showMapUnavailable(): void {
  if (navigator.onLine) {
    showStatus('The online map couldn’t load.', true);
  } else {
    showStatus('You’re offline. Connect to the internet to load the map.');
  }
}

retryButton.addEventListener('click', () => window.location.reload());
window.addEventListener('offline', showMapUnavailable);
window.addEventListener('online', () => {
  if (mapReady) {
    statusPanel.hidden = true;
  } else {
    showStatus('You’re back online. Try loading the map again.', true);
  }
});

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./service-worker.js').catch((error: unknown) => {
    console.warn('Roadfolio could not register its service worker.', error);
  });
}

if (navigator.onLine) {
  try {
    const [{ createMap }, { initMapViews }, { initRoadEditor }, { initPersonalPlaceEditor }] = await Promise.all([
      import('./map'),
      import('./map-views'),
      import('./road-editor'),
      import('./personal-place-editor'),
    ]);
    const map = createMap(mapContainer);
    map.on('sourcedata', ({ coord }) => {
      if (!mapReady && coord) {
        mapReady = true;
        if (navigator.onLine) statusPanel.hidden = true;
      }
    });
    map.on('error', ({ error }) => {
      console.warn('Roadfolio map error.', error);
      if (!mapReady) showMapUnavailable();
    });
    map.once('style.load', () => {
      initPlaceSearch(document.querySelector<HTMLFormElement>('#place-search')!, map);
      const atlas = initAtlasRoadLayers(map);
      const filters = initRoadFilters(document.querySelector<HTMLElement>('#road-filters')!, map, atlas);
      const controls = document.querySelector<HTMLElement>('#map-controls')!;
      initMapViews(controls, map);
      const places = initPersonalPlaceEditor(map, controls, document.getElementById('road-editor')!);
      const roads = initRoadEditor(map, atlas, filters);
      initMapControls(controls, atlas, roads, places);
    });
  } catch (error) {
    console.error('Roadfolio could not start the map.', error);
    showStatus('The map couldn’t start. Check that your browser supports WebGL.', true);
  }
} else {
  showMapUnavailable();
}
