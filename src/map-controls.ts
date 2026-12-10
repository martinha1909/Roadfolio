import type { initAtlasRoadLayers } from './atlas-roads';
import type { initPersonalPlaceEditor } from './personal-place-editor';
import type { initRoadEditor } from './road-editor';
import { placeCategories, placeCategoryIds, type PlaceCategory } from './personal-place';
import { placeIcon } from './personal-place-symbols';
import { ratingLevels, type RatingLevel } from './road-rating';
import { explorationRoad } from './road-style';

const toolbarStorageKey = 'roadfolio.map-toolbar';

function addLayerChoice(container: HTMLElement, value: string, text: string, sample: HTMLElement): void {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = value;
  input.checked = true;
  label.append(input, text, sample);
  container.append(label);
}

export function initMapControls(
  controls: HTMLElement,
  atlas: ReturnType<typeof initAtlasRoadLayers>,
  roads: ReturnType<typeof initRoadEditor>,
  places: ReturnType<typeof initPersonalPlaceEditor>,
): void {
  const toolbarToggle = controls.querySelector<HTMLButtonElement>('#map-toolbar-toggle')!;
  const modeSwitch = controls.querySelector<HTMLElement>('#map-mode-switch')!;
  const tray = controls.querySelector<HTMLElement>('#map-toolbar-tray')!;
  const toggle = controls.querySelector<HTMLButtonElement>('#layers-toggle')!;
  const panel = controls.querySelector<HTMLElement>('#layers-panel')!;
  const close = controls.querySelector<HTMLButtonElement>('#layers-close')!;
  const terrain = controls.querySelector<HTMLButtonElement>('#terrain-toggle')!;
  const badge = controls.querySelector<HTMLElement>('#active-filters')!;
  const conventional = controls.querySelector<HTMLButtonElement>('#conventional-mode')!;
  const exploration = controls.querySelector<HTMLButtonElement>('#exploration-mode')!;
  const explorationFilters = controls.querySelector<HTMLElement>('#exploration-filters')!;
  const ratings = controls.querySelector<HTMLElement>('#rating-legend')!;
  const categories = controls.querySelector<HTMLElement>('#personal-place-filters')!;
  const narrowLayout = matchMedia('(max-width: 48rem)');
  let toolbarPreference: boolean | undefined;
  try {
    const saved = localStorage.getItem(toolbarStorageKey);
    if (saved === 'expanded' || saved === 'collapsed') toolbarPreference = saved === 'expanded';
  } catch {
    // Use the layout default when browser storage is unavailable.
  }

  for (const [level, { label, color }] of Object.entries(ratingLevels)) {
    const swatch = document.createElement('span');
    swatch.className = 'rating-swatch';
    swatch.setAttribute('aria-hidden', 'true');
    swatch.style.setProperty('--rating-color', color);
    addLayerChoice(ratings, level, label, swatch);
  }
  const unrated = document.createElement('div');
  unrated.className = 'unrated-sample';
  const swatch = document.createElement('span');
  swatch.className = 'rating-swatch';
  swatch.setAttribute('aria-hidden', 'true');
  swatch.style.setProperty('--rating-color', explorationRoad.line);
  unrated.append('Unrated', swatch);
  ratings.append(unrated);

  for (const category of placeCategoryIds) {
    addLayerChoice(categories, category, placeCategories[category].label, placeIcon(category));
  }

  function setExploration(active: boolean): void {
    if (explorationFilters.hidden === !active) return;
    conventional.setAttribute('aria-pressed', String(!active));
    exploration.setAttribute('aria-pressed', String(active));
    explorationFilters.hidden = !active;
    void roads.setExploration(active);
    places.setExploration(active);
    updateFilterBadge();
  }

  function setLayersOpen(open: boolean, restoreFocus = false): void {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) close.focus({ preventScroll: true });
    else if (restoreFocus) toggle.focus({ preventScroll: true });
  }

  function setToolbarOpen(open: boolean): void {
    if (!open) {
      const focused = document.activeElement;
      if (tray.contains(focused) || modeSwitch.contains(focused) || panel.contains(focused)) {
        toolbarToggle.focus({ preventScroll: true });
      }
      if (!panel.hidden) setLayersOpen(false);
    }
    tray.inert = !open;
    modeSwitch.hidden = !open;
    const label = open ? 'Hide map tools' : 'Show map tools';
    toolbarToggle.setAttribute('aria-expanded', String(open));
    toolbarToggle.setAttribute('aria-label', label);
    toolbarToggle.title = label;
  }

  function saveToolbarPreference(open: boolean): void {
    toolbarPreference = open;
    setToolbarOpen(open);
    try {
      localStorage.setItem(toolbarStorageKey, open ? 'expanded' : 'collapsed');
    } catch {
      // Keep the current setting for this page.
    }
  }

  function updateFilterBadge(): void {
    const count = panel.querySelectorAll(
      '#road-filters input:not(:checked), #exploration-filters:not([hidden]) input:not(:checked)',
    ).length;
    badge.hidden = count === 0;
    badge.textContent = String(count);
    toggle.setAttribute('aria-label', count ? `Layers, ${count} active ${count === 1 ? 'filter' : 'filters'}` : 'Layers');
  }

  toggle.addEventListener('click', () => setLayersOpen(panel.hidden === true, true));
  toolbarToggle.addEventListener('click', () => saveToolbarPreference(tray.inert));
  narrowLayout.addEventListener('change', ({ matches }) => {
    if (toolbarPreference === undefined) setToolbarOpen(!matches);
  });
  close.addEventListener('click', () => setLayersOpen(false, true));
  document.addEventListener('pointerdown', event => {
    if (panel.hidden || controls.hidden) return;
    const path = event.composedPath();
    if (!path.includes(panel) && !path.includes(toggle) && !path.includes(terrain) && !path.includes(toolbarToggle)) {
      setLayersOpen(false);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || controls.hidden) return;
    if (!panel.hidden) {
      event.preventDefault();
      setLayersOpen(false, true);
    } else if (!tray.inert && (tray.contains(document.activeElement)
        || modeSwitch.contains(document.activeElement) || document.activeElement === toolbarToggle)) {
      event.preventDefault();
      saveToolbarPreference(false);
    }
  });
  conventional.addEventListener('click', () => setExploration(false));
  exploration.addEventListener('click', () => setExploration(true));
  ratings.addEventListener('change', () => atlas.filterRatings(
    Array.from(ratings.querySelectorAll<HTMLInputElement>('input:checked'), input => input.value as RatingLevel),
  ));
  categories.addEventListener('change', () => places.filter(
    Array.from(categories.querySelectorAll<HTMLInputElement>('input:checked'), input => input.value as PlaceCategory),
  ));
  panel.addEventListener('change', updateFilterBadge);
  updateFilterBadge();
  setToolbarOpen(toolbarPreference ?? !narrowLayout.matches);
  controls.hidden = false;
}
