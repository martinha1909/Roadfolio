import type { Map } from 'maplibre-gl';
import { setSearchLabels } from './map-labels';
import { fetchRoadShape, roadShapeFromLines, setRoadHighlight } from './road-highlight';
import { fetchRoadKilometres, findPublishedRoad, formatKilometres, type KilometreRange } from './road-kilometres';
import { createSearchHistory } from './search-history';
import { geographicDistance, type Coordinates } from './geography';
import { atlasClient, type RoadIdentity } from './atlas-client';
import { roadLines } from './road';
import { regionalPlaceSuggestions } from './regional-place-search';
import { expandRoadAbbreviations, namedRoadQuery, normalizeRoadName, numberedRoadQuery, roadNameSearchRadius } from './road-search';

export type Place = {
  name: string;
  detail: string;
  category?: string;
  center: Coordinates;
  zoom: number;
  road?: { wayIds: number[]; countryCode?: string; id?: string };
  kilometres?: KilometreRange;
  bounds?: [southwest: Coordinates, northeast: Coordinates];
};

export type GeocoderFeature = {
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
  'boundary:national_park': 'Park',
  'natural:peak': 'Peak',
  'natural:water': 'Water',
  'water:lake': 'Lake',
  'waterway:river': 'River',
  'highway:path': 'Trail',
  'highway:footway': 'Footpath',
  'highway:cycleway': 'Cycleway',
};

function parsePlaces(features: GeocoderFeature[], groupByLocality: boolean): Place[] {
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

    if (groupByLocality && roadWayId !== undefined && city) {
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

function resultName(place: Place): string {
  return place.kilometres ? `${place.name} ${formatKilometres(place.kilometres)}` : place.name;
}

function duplicatePlace(a: Place, b: Place, distance: number): boolean {
  if (a.road && b.road && a.road.wayIds.some(id => b.road!.wayIds.includes(id))) return true;
  return Boolean(a.road) === Boolean(b.road) && normalizeRoadName(a.name) === normalizeRoadName(b.name)
    && geographicDistance(a.center, b.center) <= distance;
}

function parseKilometre(value: string): number | undefined {
  if (!/^\d+(?:[.,]\d+)?$/.test(value.trim())) return;
  const kilometre = Number(value.replace(',', '.'));
  if (Number.isFinite(kilometre)) return kilometre;
}

export function initPlaceSearch(form: HTMLFormElement, map: Map): void {
  const searchToggle = document.querySelector<HTMLButtonElement>('#map-tools-toggle')!;
  const input = form.querySelector<HTMLInputElement>('#place-query')!;
  const clearButton = form.querySelector<HTMLButtonElement>('#place-clear')!;
  const kilometreToggle = form.querySelector<HTMLButtonElement>('#kilometre-toggle')!;
  const kilometreOptions = form.querySelector<HTMLElement>('#kilometre-options')!;
  const kilometreIndicator = kilometreToggle.querySelector<HTMLElement>('.active-dot')!;
  const kilometreMode = form.querySelector<HTMLSelectElement>('#kilometre-mode')!;
  const kilometreFields = form.querySelector<HTMLElement>('#kilometre-fields')!;
  const startField = form.querySelector<HTMLInputElement>('#kilometre-start')!;
  const endField = form.querySelector<HTMLInputElement>('#kilometre-end')!;
  const panel = form.querySelector<HTMLElement>('#place-results-panel')!;
  const results = form.querySelector<HTMLUListElement>('#place-results')!;
  const recentHeading = form.querySelector<HTMLElement>('#place-recent-heading')!;
  const message = form.querySelector<HTMLElement>('#place-search-message')!;
  const toolbar = document.querySelector<HTMLElement>('.map-toolbar')!;
  const layersPanel = document.getElementById('layers-panel')!;
  const roadEditor = document.getElementById('road-editor')!;
  const history = createSearchHistory();
  let timer: number | undefined;
  let request: AbortController | undefined;
  let places: Place[] = [];
  let activeIndex = -1;

  function setKilometreOptionsOpen(open: boolean): void {
    kilometreOptions.hidden = !open;
    kilometreToggle.setAttribute('aria-expanded', String(open));
  }

  function updateKilometreFields(): void {
    const enabled = kilometreMode.value !== 'off';
    const range = kilometreMode.value === 'range';
    kilometreIndicator.hidden = !enabled;
    kilometreToggle.setAttribute('aria-label', enabled ? `Kilometre search, ${range ? 'range' : 'single point'} active` : 'Kilometre search');
    kilometreFields.hidden = !enabled;
    startField.disabled = !enabled;
    startField.placeholder = range ? 'Start km' : 'Kilometre';
    startField.setAttribute('aria-label', range ? 'Start kilometre' : 'Kilometre');
    endField.hidden = !range;
    endField.disabled = !range;
    input.placeholder = enabled ? 'Search for a road' : 'Search for a place';
    input.setAttribute('aria-label', input.placeholder);
  }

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
      if (request === controller && !places.length) message.textContent = failure;
    } finally {
      window.clearTimeout(timeout);
      if (request === controller) request = undefined;
    }
  }

  function frameResult(center: Coordinates, zoom: number, bounds?: Place['bounds']): void {
    const viewport = map.getContainer().getBoundingClientRect();
    const editor = roadEditor.getBoundingClientRect();
    const zoomControls = map.getContainer().querySelector('.maplibregl-ctrl-top-right .maplibregl-ctrl-group')
      ?.getBoundingClientRect();
    const bottomEditor = editor.width > viewport.width * 0.6;
    const upperEdge = Math.max(form.getBoundingClientRect().bottom,
      zoomControls && zoomControls.width > zoomControls.height ? zoomControls.bottom : viewport.top);
    const bottomEdge = Math.min(toolbar.getBoundingClientRect().top || viewport.bottom,
      layersPanel.getBoundingClientRect().top || viewport.bottom,
      bottomEditor ? editor.top : viewport.bottom);
    const top = Math.min(viewport.height * 0.34, Math.max(24, upperEdge - viewport.top + 14));
    const maxBottom = viewport.height - top - Math.min(36, viewport.height * 0.1);
    const padding = {
      top: Math.round(top),
      bottom: Math.round(Math.min(maxBottom, Math.max(24, viewport.bottom - bottomEdge + 14))),
      left: 28,
      right: editor.width && !bottomEditor
        ? Math.round(Math.min(viewport.width * 0.52, viewport.right - editor.left + 14)) : 28,
    };
    const nearby = map.getBounds().contains(center);
    const duration = nearby ? 420 : 720;
    if (bounds) {
      map.fitBounds(bounds, { padding, maxZoom: 16, duration, linear: nearby });
    } else {
      const offset: [number, number] = [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
      if (nearby) map.easeTo({ center, zoom, offset, duration });
      else map.flyTo({ center, zoom, offset, duration });
    }
  }

  async function select(place: Place): Promise<void> {
    dismiss();
    setRoadHighlight(map);
    setSearchLabels(map, place.kilometres ? [] : [place]);
    input.value = place.detail ? `${place.name}, ${place.detail}` : place.name;
    kilometreMode.value = place.kilometres?.end !== undefined ? 'range' : place.kilometres ? 'at' : 'off';
    startField.value = place.kilometres ? String(place.kilometres.start) : '';
    endField.value = place.kilometres?.end === undefined ? '' : String(place.kilometres.end);
    updateKilometreFields();
    setKilometreOptionsOpen(false);
    clearButton.hidden = false;
    if (document.activeElement instanceof HTMLElement && form.contains(document.activeElement)) {
      document.activeElement.blur();
    }

    if (place.road && place.kilometres) {
      const { road, kilometres } = place;
      await lookup('Locating kilometre markers…', 'Couldn’t check kilometre markers. Try again.', 22000, async (signal) => {
        const result = await fetchRoadKilometres(road, place.name, kilometres, signal);
        signal.throwIfAborted();
        if ('issue' in result) {
          message.textContent = result.issue === 'route'
            ? 'Couldn’t identify a single signed route for this road.'
            : 'There aren’t enough mapped kilometre references to locate this request.';
          return;
        }
        setSearchLabels(map, result.points.map(({ kilometre, center, estimated }) => ({
          name: `km ${kilometre}${estimated ? '\nEstimated' : ''}`,
          center,
          pin: true,
        })));
        message.textContent = '';
        const shape = result.line && roadShapeFromLines([result.line]);
        if (shape) setRoadHighlight(map, shape);
        frameResult(result.points[0].center, 15, shape?.bounds);
        history.remember(place);
      });
      return;
    }

    if (place.road) {
      const { id, wayIds, countryCode } = place.road;
      await lookup('Loading road…', 'Couldn’t load the road highlight. Try again.', 22000, async (signal) => {
        let selected = id ? await atlasClient.get(id, place.center, signal) : undefined;
        if (!selected && place.category === 'Road') {
          const resolved = await atlasClient.resolve(place.center, wayIds, place.name, signal);
          if (resolved.length === 1) selected = resolved[0].road;
        }
        const road = selected ? roadShapeFromLines(roadLines(selected))
          : await fetchRoadShape(wayIds, place.name, countryCode, signal);
        signal.throwIfAborted();
        if (!road) {
          message.textContent = 'No mapped road shape was found.';
          return;
        }
        message.textContent = '';
        setRoadHighlight(map, road);
        frameResult(place.center, place.zoom, road.bounds);
        history.remember(selected ? { ...place, road: { id: selected.id, wayIds, countryCode } } : place);
      });
      return;
    }

    history.remember(place);
    frameResult(place.center, place.zoom, place.bounds);
  }

  function showResults(matches: Place[], recent = false, selectedIndex = -1): void {
    places = matches;
    activeIndex = selectedIndex;
    input.removeAttribute('aria-activedescendant');
    recentHeading.hidden = !recent;
    results.setAttribute('aria-label', recent ? 'Recent searches' : 'Matching places');

    const options = places.map((place, index) => {
      const option = document.createElement('li');
      option.id = `place-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === activeIndex));

      const heading = document.createElement('span');
      heading.className = 'place-result-heading';
      const name = document.createElement('span');
      name.textContent = resultName(place);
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
    if (activeIndex !== -1) input.setAttribute('aria-activedescendant', options[activeIndex].id);
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function showRecentSearches(): void {
    if (!panel.hidden || timer !== undefined || request) return;
    const recent = history.list().filter(place => {
      if (kilometreMode.value === 'off') return true;
      return place.kilometres !== undefined && (place.kilometres.end !== undefined) === (kilometreMode.value === 'range');
    });
    if (recent.length) showResults(recent, true);
  }

  async function search(): Promise<void> {
    const query = input.value.trim();
    if (query.length < 3 || request) return;
    if (!navigator.onLine) {
      message.textContent = 'Connect to the internet to search for places.';
      return;
    }

    let kilometres: KilometreRange | undefined;
    if (kilometreMode.value !== 'off') {
      const start = parseKilometre(startField.value);
      const range = kilometreMode.value === 'range';
      const end = range ? parseKilometre(endField.value) : undefined;
      if (start === undefined || (range && end === undefined)) {
        message.textContent = range ? 'Enter valid start and end kilometres.' : 'Enter a valid kilometre.';
        return;
      }
      kilometres = { start, end };
      const publishedRoad = findPublishedRoad(query);
      if (publishedRoad) {
        showResults([{ ...publishedRoad, kilometres }]);
        return;
      }
    }

    await lookup('Searching…', 'Place search is unavailable. Try again.', 24000, async (signal) => {
      const namedRoad = kilometres ? undefined : namedRoadQuery(query);
      const center = map.getCenter().wrap().toArray();
      const numberedRoad = !kilometres && numberedRoadQuery(query);
      if (numberedRoad) {
        const routes = await atlasClient.searchNumberedRoute(center, query, signal).catch(() => undefined);
        signal.throwIfAborted();
        if (routes?.length) {
          showResults(routes.map(({ id, name, detail, center, wayId, countryCode }) => ({
            name, detail, category: 'Road', center, zoom: 15, road: { id, wayIds: [wayId], countryCode },
          })));
          return;
        }
        if (numberedRoad.county) {
          message.textContent = routes ? 'No matching county road.' : 'Couldn’t check county road numbers. Try again.';
          return;
        }
      }
      const url = new URL('https://photon.komoot.io/api/');
      const [lon, lat] = center;
      url.search = new URLSearchParams({
        q: expandRoadAbbreviations(query), limit: '5', lon: String(lon), lat: String(lat),
      }).toString();
      const local = kilometres ? Promise.resolve([]) : atlasClient.named(signal).catch(() => []);
      let preferPhoton = false;
      let earlyMatches = false;
      const namedMatches = namedRoad ? atlasClient.searchName(center, namedRoad, signal).catch(() => undefined)
        .then(roads => {
          const matches: Place[] | undefined = roads?.map(({ id, name, center, wayId }) => ({
            name, detail: '', category: 'Road', center, zoom: 15, road: { id, wayIds: [wayId] },
          }));
          // Keep exact road matches usable while the geocoder is still pending.
          if (matches?.length && !preferPhoton && request?.signal === signal && !signal.aborted) {
            showResults(matches);
            earlyMatches = true;
          }
          return matches;
        }) : Promise.resolve([]);
      const useRegional = !kilometres && !numberedRoad && !namedRoad;
      const photon = fetch(url, { signal: useRegional ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : signal })
        .then(async response => {
          if (!response.ok) throw new Error(`Photon returned HTTP ${response.status}`);
          return await response.json() as { features?: GeocoderFeature[] } | null;
        }).catch(error => {
          if (!namedRoad && !useRegional) throw error;
          return null;
        });
      const regional = useRegional ? (async () => {
        const prefix = normalizeRoadName(query.split(',')[0]);
        if (!prefix) return [];
        let timeout: number | undefined;
        const delayed = new Promise<boolean>(resolve => { timeout = window.setTimeout(() => resolve(true), 1_200); });
        const needRegional = await Promise.race([delayed, photon.then(data => !data?.features?.some(feature => {
          const point = feature.geometry?.coordinates;
          return point?.length === 2 && geographicDistance(center, [point[0], point[1]]) <= 350_000
            && normalizeRoadName(feature.properties?.name ?? feature.properties?.street ?? '').startsWith(prefix);
        }))]).finally(() => window.clearTimeout(timeout));
        if (!needRegional || signal.aborted) return [];
        const { places, features } = await regionalPlaceSuggestions(
          query, center, AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        );
        const nearby = parsePlaces(features, false).sort((a, b) => Number(normalizeRoadName(b.name) === prefix)
          - Number(normalizeRoadName(a.name) === prefix)
          || geographicDistance(center, a.center) - geographicDistance(center, b.center));
        for (const place of nearby) {
          if (!places.some(match => duplicatePlace(match, place, 750))) places.push(place);
          if (places.length >= 5) break;
        }
        if (places.length && request?.signal === signal && !signal.aborted) {
          showResults(places);
          earlyMatches = true;
        }
        return places;
      })().catch(() => []) : Promise.resolve([]);
      const [data, nearby] = await Promise.all([photon, regional]);
      signal.throwIfAborted();
      const features = Array.isArray(data?.features) ? data.features : undefined;
      if (!features && !namedRoad && !nearby.length) throw new Error('Invalid Photon response');

      let matches = parsePlaces(features ?? [], !!kilometres);
      if (kilometres) {
        const name = query.split(',')[0].trim();
        const matchesName = (place: Place) => place.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0;
        const matchesPlace = matches.some(place => !place.road && matchesName(place));
        matches = matches.filter(place => place.road && (!matchesPlace || matchesName(place)))
          .map(place => ({ ...place, kilometres }));
      } else {
        const isMappedRoad = (place: Place) => place.road && place.category === 'Road';
        const target = namedRoad && normalizeRoadName(namedRoad);
        const isExact = (place: Place) => normalizeRoadName(place.name) === target;
        const hasRegionalMatch = matches.some(place => isMappedRoad(place) && isExact(place)
          && geographicDistance(center, place.center) <= roadNameSearchRadius);
        preferPhoton = hasRegionalMatch && !earlyMatches;
        const direct = preferPhoton ? [] : await namedMatches;
        signal.throwIfAborted();
        const mapped = matches.filter(place => isMappedRoad(place) && (!direct?.length || isExact(place)));
        const wayIds = [...new Set(mapped.flatMap(place => place.road!.wayIds))];
        const resolved = wayIds.length ? await atlasClient.identify(mapped[0].center, wayIds, query, signal).catch(() => undefined) : [];
        const bySeed = new globalThis.Map<number, RoadIdentity[]>();
        const seen = new Set(direct?.map(place => place.road?.id));
        for (const { road, matches } of resolved ?? []) {
          for (const wayId of matches) {
            const roads = bySeed.get(wayId) ?? [];
            roads.push(road);
            bySeed.set(wayId, roads);
          }
        }
        matches = matches.flatMap(place => {
          if (!isMappedRoad(place)) return [place];
          const seed = place.road!;
          return (bySeed.get(seed.wayIds[0]) ?? []).filter(road => !seen.has(road.id)).map(road => {
            seen.add(road.id);
            return { ...place, name: road.name || place.name,
              detail: road.signed ? place.detail.split(', ').slice(-2).join(', ') : place.detail,
              road: { ...seed, id: road.id } };
          });
        });
        if (direct?.length) matches.unshift(...direct);
        const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
        for (const { id, name, center, wayId } of await local) {
          if (!normalize(name).includes(normalize(query)) || seen.has(id)) continue;
          if (wayId !== null && bySeed.has(wayId)) continue;
          matches.push({ name, detail: 'Personal atlas', category: 'Road', center, zoom: 15, road: { id, wayIds: [] } });
        }
        signal.throwIfAborted();
        if (!nearby.length && (!direct || (!resolved && !direct.length))) {
          if (matches.length) showResults(matches);
          message.textContent = !direct ? 'Couldn’t check mapped road names. Try again.' : 'Couldn’t load matching roads. Try again.';
          return;
        }
        if (nearby.length) matches = [...nearby, ...matches.filter(place =>
          !nearby.some(candidate => duplicatePlace(candidate, place, 5_000)))];
        if (!features && !matches.length) throw new Error('Place search is unavailable.');
      }
      if (matches.length === 0) {
        message.textContent = kilometres ? 'No matching records.' : 'No matching places.';
        return;
      }

      showResults(matches, false, earlyMatches ? activeIndex : -1);
    });
  }

  function queueSearch(): void {
    dismiss();
    clearButton.hidden = input.value.length === 0;
    const queryLength = input.value.trim().length;
    if (queryLength === 0) {
      setRoadHighlight(map);
      setSearchLabels(map);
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
  searchToggle.addEventListener('click', () => {
    form.hidden = !form.hidden;
    searchToggle.setAttribute('aria-expanded', String(!form.hidden));
    if (form.hidden) setKilometreOptionsOpen(false);
  });
  input.addEventListener('compositionstart', dismiss);
  input.addEventListener('compositionend', queueSearch);
  input.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) queueSearch();
  });
  kilometreToggle.addEventListener('click', () => setKilometreOptionsOpen(kilometreOptions.hidden === true));
  kilometreMode.addEventListener('change', () => {
    updateKilometreFields();
    queueSearch();
  });
  startField.addEventListener('input', queueSearch);
  endField.addEventListener('input', queueSearch);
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

  form.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || kilometreOptions.hidden) return;
    event.preventDefault();
    setKilometreOptionsOpen(false);
    kilometreToggle.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (event.composedPath().includes(form)) return;
    setKilometreOptionsOpen(false);
    if (!request || document.activeElement === input) dismiss();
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

  updateKilometreFields();
  form.hidden = false;
  searchToggle.setAttribute('aria-expanded', 'true');
  searchToggle.disabled = false;
}
