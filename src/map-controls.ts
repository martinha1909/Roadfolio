export function initMapControls(controls: HTMLElement): void {
  const toggle = controls.querySelector<HTMLButtonElement>('#layers-toggle')!;
  const panel = controls.querySelector<HTMLElement>('#layers-panel')!;
  const close = controls.querySelector<HTMLButtonElement>('#layers-close')!;
  const terrain = controls.querySelector<HTMLButtonElement>('#terrain-toggle')!;
  const badge = controls.querySelector<HTMLElement>('#active-filters')!;
  const filters = controls.querySelector<HTMLElement>('#road-filters')!;

  function setLayersOpen(open: boolean, restoreFocus = false): void {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) close.focus({ preventScroll: true });
    else if (restoreFocus) toggle.focus({ preventScroll: true });
  }

  function updateFilterBadge(): void {
    const count = filters.querySelectorAll('input[type="checkbox"]:not(:checked)').length;
    badge.hidden = count === 0;
    badge.textContent = String(count);
    toggle.setAttribute('aria-label', count ? `Layers, ${count} active road ${count === 1 ? 'filter' : 'filters'}` : 'Layers');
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
  filters.addEventListener('change', updateFilterBadge);
  updateFilterBadge();
  controls.hidden = false;
}
