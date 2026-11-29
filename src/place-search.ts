import type { Map } from 'maplibre-gl';
import { fetchRoadShape, setRoadHighlight } from './road-highlight';

type Coordinates = [longitude: number, latitude: number];

type Place = {
  name: string;
  detail: string;
  center: Coordinates;
  zoom: number;
  road?: { wayIds: number[]; countryCode?: string };
  bounds?: [southwest: Coordinates, northeast: Coordinates];
};

type PhotonFeature = {
  geometry?: { type: string; coordinates: number[] };
  properties?: {
    type?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    extent?: number[];
    osm_type?: string;
    osm_key?: string;
    osm_id?: number;
  };
};

const placeZooms: Record<string, number> = {
  country: 4,
  state: 6,
  county: 9,
  city: 12,
  district: 13,
  locality: 13,
  street: 15,
  house: 16,
};

function parsePlaces(features: PhotonFeature[]): Place[] {
  const places: Place[] = [];
  for (const { geometry, properties } of features) {
    if (geometry?.type !== 'Point' || !properties) continue;
    const [longitude, latitude] = geometry.coordinates;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;

    const { type, name, street, housenumber, city, state, country, countrycode, extent } = properties;
    const { osm_type, osm_key, osm_id } = properties;
    const title = name || [street, housenumber].filter(Boolean).join(' ') || city;
    if (!title) continue;
    const detail = [...new Set([city, state, country])]
      .filter((part) => part && part !== title)
      .join(', ');

    // Photon extents run from northwest to southeast. MapLibre takes southwest and northeast.
    const [west, north, east, south] = extent ?? [];
    const bounds: Place['bounds'] = [west, north, east, south].every(Number.isFinite)
      && west < east && south < north ? [[west, south], [east, north]] : undefined;

    const zoom = type && Object.hasOwn(placeZooms, type) ? placeZooms[type] : 15;
    const roadWayId = osm_type === 'W' && (type === 'street' || osm_key === 'highway')
      && typeof osm_id === 'number' && osm_id > 0 && Number.isSafeInteger(osm_id) ? osm_id : undefined;

    if (roadWayId !== undefined && city) {
      const match = places.find((place) => place.road && place.road.countryCode === countrycode
        && place.name === title && place.detail === detail);
      if (match?.road) {
        if (!match.road.wayIds.includes(roadWayId)) match.road.wayIds.push(roadWayId);
        continue;
      }
    }

    const road = roadWayId === undefined ? undefined : { wayIds: [roadWayId], countryCode: countrycode };
    places.push({ name: title, detail, center: [longitude, latitude], zoom, bounds, road });
  }
  return places;
}

export function initPlaceSearch(form: HTMLFormElement, map: Map): void {
  const input = form.querySelector<HTMLInputElement>('#place-query')!;
  const results = form.querySelector<HTMLUListElement>('#place-results')!;
  const message = form.querySelector<HTMLElement>('#place-search-message')!;
  let timer: number | undefined;
  let request: AbortController | undefined;
  let places: Place[] = [];
  let activeIndex = -1;

  function dismiss(): void {
    window.clearTimeout(timer);
    timer = undefined;
    request?.abort();
    request = undefined;
    places = [];
    activeIndex = -1;
    results.replaceChildren();
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    message.textContent = '';
  }

  async function lookup(
    status: string,
    failure: string,
    timeoutMs: number,
    load: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    const controller = new AbortController();
    request = controller;
    message.textContent = status;
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      await load(controller.signal);
    } catch {
      if (request === controller) message.textContent = failure;
    } finally {
      window.clearTimeout(timeout);
      if (request === controller) request = undefined;
    }
  }

  async function select(place: Place): Promise<void> {
    dismiss();
    setRoadHighlight(map);
    input.value = place.detail ? `${place.name}, ${place.detail}` : place.name;
    input.blur();

    if (place.road) {
      const { wayIds, countryCode } = place.road;
      await lookup('Loading road…', 'Couldn’t load the road highlight. Try again.', 22000, async (signal) => {
        const road = await fetchRoadShape(wayIds, place.name, countryCode, signal);
        signal.throwIfAborted();
        if (!road) {
          message.textContent = 'No mapped road shape was found.';
          return;
        }
        setRoadHighlight(map, road);
        message.textContent = '';
      });
      return;
    }

    if (place.bounds) {
      map.fitBounds(place.bounds, { padding: 40, maxZoom: 16 });
    } else {
      map.flyTo({ center: place.center, zoom: place.zoom });
    }
  }

  async function search(): Promise<void> {
    const query = input.value.trim();
    if (query.length < 3 || request) return;
    if (!navigator.onLine) {
      message.textContent = 'Connect to the internet to search for places.';
      return;
    }

    await lookup('Searching…', 'Place search is unavailable. Try again.', 10000, async (signal) => {
      const url = new URL('https://photon.komoot.io/api/');
      url.search = new URLSearchParams({ q: query, limit: '5' }).toString();
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`Photon returned HTTP ${response.status}`);
      const data = await response.json() as { features?: PhotonFeature[] } | null;
      if (!Array.isArray(data?.features)) throw new Error('Invalid Photon response');
      signal.throwIfAborted();

      places = parsePlaces(data.features);
      if (places.length === 0) {
        message.textContent = 'No matching places.';
        return;
      }

      const options = places.map((place, index) => {
        const option = document.createElement('li');
        option.id = `place-option-${index}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = place.name;
        if (place.detail) {
          const detail = document.createElement('span');
          detail.textContent = place.detail;
          option.append(detail);
        }
        option.addEventListener('click', () => void select(place));
        return option;
      });
      message.textContent = '';
      results.replaceChildren(...options);
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    });
  }

  function queueSearch(): void {
    dismiss();
    const queryLength = input.value.trim().length;
    if (queryLength === 0) setRoadHighlight(map);
    if (queryLength >= 3) {
      timer = window.setTimeout(() => {
        timer = undefined;
        void search();
      }, 450);
    }
  }

  input.addEventListener('compositionstart', dismiss);
  input.addEventListener('compositionend', queueSearch);
  input.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) queueSearch();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (places.length) {
      void select(places[Math.max(0, activeIndex)]);
    } else {
      window.clearTimeout(timer);
      timer = undefined;
      void search();
    }
  });

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape' && (timer !== undefined || places.length || request || message.textContent)) {
        event.preventDefault();
      }
      dismiss();
    } else if (places.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      results.children[activeIndex]?.setAttribute('aria-selected', 'false');
      if (event.key === 'ArrowDown') {
        activeIndex = (activeIndex + 1) % places.length;
      } else {
        activeIndex = activeIndex <= 0 ? places.length - 1 : activeIndex - 1;
      }
      const option = results.children[activeIndex];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!event.composedPath().includes(form) && (!request || document.activeElement === input)) dismiss();
  });

  window.addEventListener('offline', () => {
    const wasLoading = request !== undefined;
    dismiss();
    if (wasLoading || document.activeElement === input) {
      message.textContent = 'Connect to the internet to search for places.';
    }
  });
  window.addEventListener('online', () => {
    message.textContent = '';
  });

  form.hidden = false;
}
