import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { initPlaceSearch } from './place-search';
import { initAtlasRoadLayers } from './atlas-roads';
import { initRoadFilters } from './road-filters';

const mapContainer = document.querySelector<HTMLElement>('#map')!;
const statusPanel = document.querySelector<HTMLElement>('#map-status')!;
const statusMessage = document.querySelector<HTMLElement>('#map-message')!;
const retryButton = document.querySelector<HTMLButtonElement>('#map-retry')!;
const toolsToggle = document.querySelector<HTMLButtonElement>('#map-tools-toggle')!;
const toolsPanel = document.querySelector<HTMLElement>('#map-tools-panel')!;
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

toolsToggle.addEventListener('click', () => {
  toolsPanel.hidden = !toolsPanel.hidden;
  toolsToggle.setAttribute('aria-expanded', String(!toolsPanel.hidden));
});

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
    const [{ createMap }, { initMapViews }, { initRoadEditor }] = await Promise.all([
      import('./map'),
      import('./map-views'),
      import('./road-editor'),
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
      const filters = initRoadFilters(document.querySelector<HTMLDetailsElement>('#road-filters')!, map, atlas);
      const mapOptions = document.querySelector<HTMLDetailsElement>('#map-options')!;
      initMapViews(mapOptions, map);
      mapOptions.open = true;
      mapOptions.hidden = false;
      initRoadEditor(map, atlas, filters);
    });
  } catch (error) {
    console.error('Roadfolio could not start the map.', error);
    showStatus('The map couldn’t start. Check that your browser supports WebGL.', true);
  }
} else {
  showMapUnavailable();
}
