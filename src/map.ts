import { Map, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { addNaturalAreaLabels, styleBasemapLabels } from './map-labels';
import { addWorldCover, styleLandscape } from './landscape-style';
import { styleRoadShields } from './road-shields';

export function createMap(container: HTMLElement): Map {
  setWorkerUrl(workerUrl);
  const map = new Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [-75.6972, 45.4215],
    zoom: 11.5,
  });
  map.addControl(new NavigationControl(), 'top-right');
  map.once('style.load', () => {
    styleLandscape(map);
    void addWorldCover(map).catch(error => console.warn('Roadfolio could not load WorldCover land cover.', error));
    styleBasemapLabels(map);
    addNaturalAreaLabels(map);
    void styleRoadShields(map).catch(error => console.warn('Roadfolio could not load route shields.', error));
  });
  return map;
}
