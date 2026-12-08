import { Marker, type Map as MapLibreMap } from 'maplibre-gl';
import { AtlasRequestError, atlasClient, newAtlasId } from './atlas-client';
import type { Coordinates } from './geography';
import {
  isPlaceDetails, placeCategories, placeCategoryIds, placeNameLimit, placeNotesLimit,
  type PersonalPlace, type PlaceCategory,
} from './personal-place';
import { initPersonalPlaceSymbols, personalPlaceMinZoom, placeIcon } from './personal-place-symbols';

export function initPersonalPlaceEditor(map: MapLibreMap, controls: HTMLElement, roadPanel: HTMLElement) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = get('personal-place-panel');
  const add = get<HTMLButtonElement>('add-personal-place');
  const close = get<HTMLButtonElement>('personal-place-close');
  const form = get<HTMLFormElement>('personal-place-form');
  const fields = get<HTMLFieldSetElement>('personal-place-fields');
  const view = get('personal-place-view');
  const choices = get('personal-place-choices');
  const edit = get<HTMLButtonElement>('personal-place-edit');
  const location = get('personal-place-location');
  const name = get<HTMLInputElement>('personal-place-name');
  const primary = get<HTMLSelectElement>('personal-place-primary');
  const notes = get<HTMLTextAreaElement>('personal-place-notes');
  const title = get('personal-place-title');
  const status = get('personal-places-status');
  const message = get('personal-place-message');
  const symbols = initPersonalPlaceSymbols(map);
  name.maxLength = placeNameLimit;
  notes.maxLength = placeNotesLimit;

  const categories = placeCategoryIds.map(category => {
    const label = document.createElement('label');
    label.className = 'road-detail-flag';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = category;
    label.append(input, placeIcon(category), placeCategories[category].label);
    get('personal-place-categories').append(label);
    return { category, input };
  });

  const markerElement = document.createElement('span');
  markerElement.className = 'personal-place-preview';
  markerElement.setAttribute('aria-hidden', 'true');
  const marker = new Marker({ element: markerElement });
  const canvas = map.getCanvas();
  let places = new Map<string, PersonalPlace>();
  let visibleCategories = placeCategoryIds;
  let selected: PersonalPlace | undefined;
  let draft: { id: string; point?: Coordinates } | undefined;
  let picking = false;
  let busy = false;
  let active = false;
  let returnFocus: HTMLElement = canvas;
  let loading: AbortController | undefined;

  function renderSymbols() {
    symbols.filter(visibleCategories, draft ? selected?.id : undefined);
    marker.remove();
    const point = draft?.point;
    if (!point) return;
    markerElement.replaceChildren(...(primary.value ? [placeIcon(primary.value as PlaceCategory)] : []));
    marker.setLngLat(point).addTo(map);
  }

  function showPanel() {
    panel.hidden = false;
    controls.hidden = true;
    location.hidden = !picking;
    form.hidden = picking || !draft;
    view.hidden = !selected || Boolean(draft);
    choices.hidden = Boolean(draft || selected);
    canvas.classList.toggle('personal-place-picking', picking);
    title.textContent = draft ? (selected ? 'Edit place' : 'Add place') : selected?.name ?? 'Choose a place';
    get('personal-place-cancel-location').hidden = !draft?.point;
    get('personal-place-delete').hidden = !selected;
    message.textContent = '';
    renderSymbols();
    panel.focus({ preventScroll: true });
  }

  function selectedCategories(): PlaceCategory[] {
    const checked = categories.filter(({ input }) => input.checked).map(({ category }) => category);
    const first = primary.value as PlaceCategory;
    return checked.includes(first) ? [first, ...checked.filter(category => category !== first)] : checked;
  }

  function updatePrimary(preferred: PlaceCategory | '' = primary.value as PlaceCategory) {
    const checked = categories.filter(({ input }) => input.checked).map(({ category }) => category);
    primary.replaceChildren(...checked.map(category => new Option(placeCategories[category].label, category)));
    if (preferred && checked.includes(preferred)) primary.value = preferred;
    get('personal-place-primary-field').hidden = checked.length < 2;
  }

  function openDraft() {
    draft = { id: selected?.id ?? newAtlasId(), point: selected?.point };
    name.value = selected?.name ?? '';
    notes.value = selected?.notes ?? '';
    get<HTMLDetailsElement>('personal-place-notes-section').open = Boolean(notes.value);
    for (const { category, input } of categories) input.checked = selected?.categories.includes(category) ?? false;
    updatePrimary(selected?.categories[0] ?? '');
    picking = !draft.point;
    showPanel();
  }

  function showPlace(place: PersonalPlace) {
    selected = place;
    draft = undefined;
    picking = false;
    get('personal-place-tags').replaceChildren(...place.categories.map(category => {
      const item = document.createElement('li');
      item.append(placeIcon(category), placeCategories[category].label);
      return item;
    }));
    get('personal-place-view-notes').textContent = place.notes;
    showPanel();
  }

  function choosePlace(nearby: PersonalPlace[]) {
    choices.replaceChildren(...nearby.map(place => {
      const button = document.createElement('button');
      button.type = 'button';
      button.append(placeIcon(place.categories[0]), place.name);
      button.addEventListener('click', () => showPlace(place));
      return button;
    }));
    showPanel();
    choices.querySelector('button')?.focus({ preventScroll: true });
  }

  function finish() {
    selected = undefined;
    draft = undefined;
    picking = false;
    panel.hidden = true;
    controls.hidden = false;
    canvas.classList.remove('personal-place-picking');
    renderSymbols();
    returnFocus.focus({ preventScroll: true });
  }

  function setPoint(point: Coordinates) {
    if (!draft || !picking) return;
    draft.point = point;
    picking = false;
    showPanel();
  }

  function tryClose() {
    if (busy) return;
    if (draft) {
      const checked = selectedCategories();
      const changed = name.value !== (selected?.name ?? '') || notes.value !== (selected?.notes ?? '')
        || checked.join() !== (selected?.categories.join() ?? '')
        || (selected && draft.point?.join() !== selected.point.join());
      if (changed && !window.confirm('Discard unsaved place changes?')) return;
    }
    finish();
  }

  async function refresh() {
    loading?.abort();
    const request = new AbortController();
    loading = request;
    status.hidden = true;
    try {
      const stored = await atlasClient.places(request.signal);
      if (request.signal.aborted) return;
      places = new Map(stored.map(place => [place.id, place]));
      symbols.display(places.values());
    } catch {
      if (request.signal.aborted) return;
      status.textContent = 'Personal places couldn’t load.';
      status.hidden = false;
    } finally {
      if (loading === request) loading = undefined;
    }
  }

  async function mutate(action: () => Promise<void>) {
    if (busy) return;
    loading?.abort();
    busy = fields.disabled = close.disabled = true;
    message.textContent = '';
    try {
      await action();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : 'Couldn’t save this place.';
      if (error instanceof AtlasRequestError && error.status === 409) void refresh();
    } finally {
      busy = fields.disabled = close.disabled = false;
    }
  }

  add.addEventListener('click', () => {
    returnFocus = add;
    openDraft();
  });
  edit.addEventListener('click', openDraft);
  close.addEventListener('click', tryClose);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      tryClose();
    }
  });
  get('personal-place-center').addEventListener('click', () => setPoint(map.getCenter().wrap().toArray()));
  get('personal-place-move').addEventListener('click', () => {
    picking = true;
    showPanel();
  });
  get('personal-place-cancel-location').addEventListener('click', () => {
    picking = false;
    showPanel();
  });
  for (const { input } of categories) input.addEventListener('change', () => {
    updatePrimary();
    renderSymbols();
  });
  primary.addEventListener('change', renderSymbols);

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!draft || picking || busy) return;
    const details = { point: draft.point, name: name.value.trim(), categories: selectedCategories(), notes: notes.value.trim() };
    if (!isPlaceDetails(details)) {
      message.textContent = 'Enter a name and choose at least one category.';
      if (!details.name) name.focus();
      else categories[0].input.focus();
      return;
    }
    const place = { ...details, id: draft.id, version: selected?.version ?? 0 };
    void mutate(async () => {
      const saved = await atlasClient.savePlace(place);
      places.set(saved.id, saved);
      symbols.display(places.values());
      status.hidden = true;
      showPlace(saved);
      if (map.getZoom() < personalPlaceMinZoom) map.easeTo({ center: saved.point, zoom: personalPlaceMinZoom + 1 });
      void refresh();
    });
  });
  get('personal-place-delete').addEventListener('click', () => {
    const place = selected;
    if (!place || busy || !window.confirm('Delete this place from your atlas?')) return;
    void mutate(async () => {
      await atlasClient.removePlace(place);
      places.delete(place.id);
      symbols.display(places.values());
      finish();
      void refresh();
    });
  });

  map.on('click', event => {
    if (!active || !roadPanel.hidden) return;
    if (!panel.hidden) {
      event.preventDefault();
      if (picking && !busy) setPoint(event.lngLat.wrap().toArray());
      return;
    }
    const { x, y } = event.point;
    const hit = symbols.hits(event.point)[0] ?? symbols.hits([[x - 5, y - 5], [x + 5, y + 5]])[0];
    const place = hit && places.get(String(hit.properties.id));
    if (!place) return;
    event.preventDefault();
    returnFocus = canvas;
    const anchor = map.project(place.point);
    const nearby = [...places.values()].filter(candidate => {
      if (candidate.id === place.id) return false;
      if (!candidate.categories.some(category => visibleCategories.includes(category))) return false;
      if (map.getZoom() < 14) return candidate.point.join() === place.point.join();
      return map.project(candidate.point).dist(anchor) <= 12;
    });
    if (nearby.length > 0) choosePlace([place, ...nearby]);
    else showPlace(place);
  });
  map.on('mousemove', event => {
    if (!active || !panel.hidden || !roadPanel.hidden) {
      canvas.classList.remove('personal-place-hover');
      return;
    }
    canvas.classList.toggle('personal-place-hover', symbols.hits(event.point).length > 0);
  });
  canvas.addEventListener('mouseleave', () => canvas.classList.remove('personal-place-hover'));

  document.addEventListener('visibilitychange', () => {
    if (active && !document.hidden && !busy) void refresh();
  });

  return {
    setExploration(enabled: boolean) {
      active = enabled;
      add.hidden = !enabled;
      symbols.show(enabled);
      if (enabled) void refresh();
      else {
        loading?.abort();
        status.hidden = true;
        canvas.classList.remove('personal-place-hover');
      }
    },
    filter(categories: PlaceCategory[]) {
      visibleCategories = categories;
      symbols.filter(visibleCategories, draft ? selected?.id : undefined);
    },
  };
}
