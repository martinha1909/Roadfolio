import { Map, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { addNaturalAreaLabels } from './map-labels';

export function createMap(container: HTMLElement): Map {
  setWorkerUrl(workerUrl);
  const map = new Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [-75.6972, 45.4215],
    zoom: 11.5,
  });
  map.addControl(new NavigationControl(), 'top-right');
  map.once('style.load', () => addNaturalAreaLabels(map));
  return map;
}
