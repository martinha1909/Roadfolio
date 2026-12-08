import type { initAtlasRoadLayers } from './atlas-roads';
import type { initPersonalPlaceEditor } from './personal-place-editor';
import type { initRoadEditor } from './road-editor';
import { placeCategories, placeCategoryIds, type PlaceCategory } from './personal-place';
import { placeIcon } from './personal-place-symbols';
import { ratingLevels, type RatingLevel } from './road-rating';
import { explorationRoad } from './road-style';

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

  function updateFilterBadge(): void {
    const count = panel.querySelectorAll(
      '#road-filters input:not(:checked), #exploration-filters:not([hidden]) input:not(:checked)',
    ).length;
    badge.hidden = count === 0;
    badge.textContent = String(count);
    toggle.setAttribute('aria-label', count ? `Layers, ${count} active ${count === 1 ? 'filter' : 'filters'}` : 'Layers');
  }

  toggle.addEventListener('click', () => setLayersOpen(panel.hidden === true, true));
  close.addEventListener('click', () => setLayersOpen(false, true));
  document.addEventListener('pointerdown', event => {
    if (panel.hidden || controls.hidden) return;
    const path = event.composedPath();
    if (!path.includes(panel) && !path.includes(toggle) && !path.includes(terrain)) setLayersOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || panel.hidden || controls.hidden) return;
    event.preventDefault();
    setLayersOpen(false, true);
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
  controls.hidden = false;
}
