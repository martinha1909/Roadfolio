import type { Map } from 'maplibre-gl';
import { setSearchLabel } from './map-labels';
import { fetchRoadShape, setRoadHighlight } from './road-highlight';
import { createSearchHistory } from './search-history';

type Coordinates = [longitude: number, latitude: number];

export type Place = {
  name: string;
  detail: string;
  category?: string;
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
    osm_value?: string;
    osm_id?: number;
  };
};

const placeTypes: Record<string, { category: string; zoom: number }> = {
  country: { category: 'Country', zoom: 4 },
  state: { category: 'State', zoom: 6 },
  county: { category: 'County', zoom: 9 },
  city: { category: 'City', zoom: 12 },
  district: { category: 'District', zoom: 13 },
  locality: { category: 'Place', zoom: 13 },
  street: { category: 'Road', zoom: 15 },
  house: { category: 'Address', zoom: 16 },
  other: { category: 'Other', zoom: 15 },
};

const categoriesByTag: Partial<Record<string, string>> = {
  'place:city': 'City',
  'place:town': 'Town',
  'place:village': 'Village',
  'place:hamlet': 'Hamlet',
  'place:suburb': 'Suburb',
  'place:neighbourhood': 'Neighbourhood',
  'place:island': 'Island',
  'leisure:park': 'Park',
  'leisure:nature_reserve': 'Nature reserve',
  'boundary:protected_area': 'Protected area',
  'natural:peak': 'Peak',
  'natural:water': 'Water',
  'waterway:river': 'River',
  'highway:path': 'Trail',
  'highway:footway': 'Footpath',
  'highway:cycleway': 'Cycleway',
};

function parsePlaces(features: PhotonFeature[]): Place[] {
  const places: Place[] = [];
  for (const { geometry, properties } of features) {
    if (geometry?.type !== 'Point' || !properties) continue;
    const [longitude, latitude] = geometry.coordinates;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;

    const { type, name, street, housenumber, city, state, country, countrycode, extent } = properties;
    const { osm_type, osm_key, osm_value, osm_id } = properties;
    const title = name || [street, housenumber].filter(Boolean).join(' ') || city;
    if (!title) continue;
    const detail = [...new Set([city, state, country])]
      .filter((part) => part && part !== title)
      .join(', ');

    // Photon extents run from northwest to southeast. MapLibre takes southwest and northeast.
    const [west, north, east, south] = extent ?? [];
    const bounds: Place['bounds'] = [west, north, east, south].every(Number.isFinite)
      && west < east && south < north ? [[west, south], [east, north]] : undefined;

    const placeType = type && Object.hasOwn(placeTypes, type) ? placeTypes[type] : undefined;
    const zoom = placeType?.zoom ?? 15;
    const roadWayId = osm_type === 'W' && (type === 'street' || osm_key === 'highway')
      && typeof osm_id === 'number' && osm_id > 0 && Number.isSafeInteger(osm_id) ? osm_id : undefined;
    const category = categoriesByTag[`${osm_key}:${osm_value}`]
      ?? (roadWayId !== undefined ? 'Road' : placeType?.category);

    if (roadWayId !== undefined && city) {
      const match = places.find((place) => place.road && place.road.countryCode === countrycode
        && place.name === title && place.detail === detail);
      if (match?.road) {
        if (!match.road.wayIds.includes(roadWayId)) match.road.wayIds.push(roadWayId);
        continue;
      }
    }

    const road = roadWayId === undefined ? undefined : { wayIds: [roadWayId], countryCode: countrycode };
    places.push({ name: title, detail, category, center: [longitude, latitude], zoom, bounds, road });
  }
  return places;
}

export function initPlaceSearch(form: HTMLFormElement, map: Map): void {
  const input = form.querySelector<HTMLInputElement>('#place-query')!;
  const clearButton = form.querySelector<HTMLButtonElement>('#place-clear')!;
  const panel = form.querySelector<HTMLElement>('#place-results-panel')!;
  const results = form.querySelector<HTMLUListElement>('#place-results')!;
  const recentHeading = form.querySelector<HTMLElement>('#place-recent-heading')!;
  const message = form.querySelector<HTMLElement>('#place-search-message')!;
  const history = createSearchHistory();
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
    panel.hidden = true;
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
    setSearchLabel(map, place);
    history.remember(place);
    input.value = place.detail ? `${place.name}, ${place.detail}` : place.name;
    clearButton.hidden = false;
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

  function showResults(matches: Place[], recent = false): void {
    places = matches;
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
    recentHeading.hidden = !recent;
    results.setAttribute('aria-label', recent ? 'Recent searches' : 'Matching places');

    const options = places.map((place, index) => {
      const option = document.createElement('li');
      option.id = `place-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');

      const heading = document.createElement('span');
      heading.className = 'place-result-heading';
      const name = document.createElement('span');
      name.textContent = place.name;
      heading.append(name);
      if (place.category) {
        const category = document.createElement('span');
        category.className = 'place-result-category';
        category.textContent = place.category;
        heading.append(category);
      }
      option.append(heading);

      if (place.detail) {
        const detail = document.createElement('span');
        detail.className = 'place-result-detail';
        detail.textContent = place.detail;
        option.append(detail);
      }
      option.addEventListener('click', () => void select(place));
      return option;
    });

    message.textContent = '';
    results.replaceChildren(...options);
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function showRecentSearches(): void {
    if (!panel.hidden || timer !== undefined || request) return;
    const recent = history.list();
    if (recent.length) showResults(recent, true);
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

      const matches = parsePlaces(data.features);
      if (matches.length === 0) {
        message.textContent = 'No matching places.';
        return;
      }

      showResults(matches);
    });
  }

  function queueSearch(): void {
    dismiss();
    clearButton.hidden = input.value.length === 0;
    const queryLength = input.value.trim().length;
    if (queryLength === 0) {
      setRoadHighlight(map);
      setSearchLabel(map);
      showRecentSearches();
    }
    if (queryLength >= 3) {
      timer = window.setTimeout(() => {
        timer = undefined;
        void search();
      }, 450);
    }
  }

  input.addEventListener('focus', showRecentSearches);
  input.addEventListener('click', showRecentSearches);
  input.addEventListener('compositionstart', dismiss);
  input.addEventListener('compositionend', queueSearch);
  input.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) queueSearch();
  });
  clearButton.addEventListener('click', () => {
    input.value = '';
    queueSearch();
    input.focus();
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
