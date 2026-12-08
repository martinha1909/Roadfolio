import { Marker, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl';
import { atlasClient, AtlasRequestError } from './atlas-client';
import { positionRoadLines, type Coordinates } from './geography';
import { snapRoadEndpoint } from './road-drawing';
import {
  isValidRatingRange, maxRatingNoteLength, minimumStretchLength, overlaps, ratingLevels, ratingRangeEpsilon, ratingRangesOnRoad,
  ratingRoadPieces, sameLine, type AtlasRatings, type RatingEdit, type RatingLevel, type RatingPiece, type RatingValue, type RoadRange,
} from './road-rating';
import { roadLines, type Road } from './road';

const whole = { from: 0, to: 1 };
type Handle = 'start' | 'end';

export function initRoadRatingEditor(
  panel: HTMLElement,
  map: MapLibreMap,
  callbacks: {
    display: (pieces: RatingPiece[]) => void;
    redraw: () => void;
    message: (text: string) => void;
    run: (action: () => Promise<void>) => Promise<void>;
    finish: () => void;
  },
) {
  const form = panel.querySelector<HTMLFormElement>('#road-rating')!;
  const fields = form.querySelector<HTMLElement>('#road-rating-fields')!;
  const wholeButton = form.querySelector<HTMLButtonElement>('#rate-whole')!;
  const stretchButton = form.querySelector<HTMLButtonElement>('#rate-stretch')!;
  const extent = form.querySelector<HTMLElement>('#rate-extent')!;
  const cancel = form.querySelector<HTMLButtonElement>('#rate-cancel')!;
  const options = form.querySelector<HTMLElement>('#rating-options')!;
  const note = form.querySelector<HTMLTextAreaElement>('#rating-note')!;
  const noteSection = form.querySelector<HTMLDetailsElement>('#rating-note-section')!;
  const save = form.querySelector<HTMLButtonElement>('#rating-save')!;
  const remove = form.querySelector<HTMLButtonElement>('#rating-remove')!;
  const clearOld = form.querySelector<HTMLButtonElement>('#rating-remove-old')!;
  note.maxLength = maxRatingNoteLength;
  const distance = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  let snapshot: AtlasRatings | undefined;
  let pieces = new Map<string, RatingPiece>();
  let draft: { road: Road; point: Coordinates; path: ReturnType<typeof positionRoadLines> } | undefined;
  let range: RoadRange = whole;
  let startingValues = '';
  let selecting = false;
  let stretch = false;
  let reversed = false;
  let first: number | undefined;
  let level: RatingLevel | undefined;
  const handles = new Map<Handle, Marker>();
  let dragging: Handle | undefined;
  let previewFrame: number | undefined;

  for (const name of Object.keys(ratingLevels) as RatingLevel[]) {
    const { label, color } = ratingLevels[name];
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.value = name;
    choice.className = 'rating-level';
    const dot = document.createElement('span');
    dot.className = 'rating-swatch';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.setProperty('--rating-color', color);
    choice.append(dot, label);
    choice.addEventListener('click', () => {
      level = name;
      update();
    });
    options.append(choice);
  }

  function setSnapshot(updated: AtlasRatings) {
    if (snapshot && updated.version < snapshot.version) return;
    snapshot = updated;
    pieces = new Map(updated.pieces.map(piece => [piece.key, piece]));
    callbacks.display(updated.pieces);
  }

  async function load() {
    setSnapshot(await atlasClient.ratings());
  }

  function changedPieces() {
    return draft ? ratingRoadPieces(draft.road).filter(({ piece }) => {
      const saved = pieces.get(piece.key);
      return saved && !sameLine(saved.line, piece.line);
    }) : [];
  }

  function formValues() {
    return JSON.stringify([level, note.value, range]);
  }

  function lengthLabel() {
    const metres = (range.to - range.from) * draft!.path.length;
    return metres < 1000 ? `${Math.round(metres)} m selected` : `${distance.format(metres / 1000)} km selected`;
  }

  function update() {
    if (!draft) return;
    const ranges = ratingRangesOnRoad(draft.road, pieces);
    const rated = ranges.some(saved => overlaps(saved, range));
    const changed = changedPieces();
    const conflict = changed.some(piece => overlaps(piece, range));
    const valid = isValidRatingRange(range, draft.path);
    fields.hidden = selecting;
    cancel.hidden = !selecting;
    wholeButton.setAttribute('aria-pressed', String(!stretch));
    stretchButton.setAttribute('aria-pressed', String(stretch));
    extent.textContent = !snapshot ? 'Ratings are unavailable. Reopen Personal exploration to retry.'
      : conflict ? 'Road geometry changed. Earlier ratings are displayed on the old line.'
      : !valid ? 'Choose a continuous stretch of this road.'
        : lengthLabel();
    remove.hidden = !rated;
    remove.disabled = !snapshot || conflict || !valid;
    clearOld.hidden = changed.length === 0;
    save.disabled = !snapshot || !level || conflict || !valid;
    for (const choice of options.querySelectorAll('button')) choice.setAttribute('aria-pressed', String(choice.value === level));
    callbacks.redraw();
  }

  function boundary(handle: Handle) {
    return (handle === 'start') !== reversed ? 'from' : 'to';
  }

  function moveHandle(handle: Handle, fraction: number) {
    if (!draft || form.closest('fieldset')?.disabled) return;
    const key = boundary(handle);
    const spacing = (minimumStretchLength + 0.000001) / draft.path.length;
    const next = { ...range, [key]: key === 'from'
      ? Math.max(0, Math.min(fraction, range.to - spacing))
      : Math.min(1, Math.max(fraction, range.from + spacing)) };
    if (isValidRatingRange(next, draft.path)) range = next;
  }

  function makeHandle(name: Handle) {
    const element = document.createElement('button');
    const label = document.createElement('span');
    element.type = 'button';
    element.className = `rating-handle rating-handle-${name}`;
    element.setAttribute('aria-label', name === 'start' ? 'Start endpoint' : 'End endpoint');
    label.textContent = name === 'start' ? 'Start' : 'End';
    element.append(label);
    const marker = new Marker({ element });
    element.addEventListener('click', event => event.stopPropagation());
    element.addEventListener('keydown', event => {
      const direction = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1
        : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 0;
      if (!direction || !draft || selecting) return;
      event.preventDefault();
      event.stopPropagation();
      const fraction = range[boundary(name)] + direction * (event.shiftKey ? 25 : 5) / draft.path.length;
      moveHandle(name, fraction);
      update();
    });
    marker.on('dragstart', () => {
      dragging = name;
      save.disabled = remove.disabled = clearOld.disabled = true;
    });
    marker.on('drag', () => {
      if (!draft) return;
      const { path } = draft;
      moveHandle(name, path.project(marker.getLngLat().wrap().toArray()).fraction);
      const key = boundary(name);
      marker.setLngLat(path.pointAt(range[key], key === 'to'));
      previewFrame ??= requestAnimationFrame(() => {
        previewFrame = undefined;
        extent.textContent = lengthLabel();
        callbacks.redraw();
      });
    });
    function finishDrag() {
      if (previewFrame !== undefined) cancelAnimationFrame(previewFrame);
      previewFrame = dragging = undefined;
      clearOld.disabled = false;
      update();
    }
    marker.on('dragend', finishDrag);
    element.addEventListener('touchcancel', () => {
      if (dragging !== name) return;
      marker.remove();
      handles.delete(name);
      finishDrag();
    });
    return marker;
  }

  function syncHandles(active: boolean) {
    if (!draft || !active || (selecting ? first === undefined : !stretch || !isValidRatingRange(range, draft.path))) {
      for (const marker of handles.values()) marker.remove();
      handles.clear();
      if (previewFrame !== undefined) cancelAnimationFrame(previewFrame);
      previewFrame = dragging = undefined;
      clearOld.disabled = false;
      return;
    }
    if (selecting && handles.has('end')) {
      handles.get('end')!.remove();
      handles.delete('end');
    }
    for (const name of (selecting ? ['start'] : ['start', 'end']) as Handle[]) {
      const key = boundary(name);
      const location = draft.path.pointAt(selecting ? first! : range[key], !selecting && key === 'to');
      const current = handles.get(name);
      if (current) {
        if (current.isDraggable() === selecting) current.setDraggable(!selecting);
        current.getElement().tabIndex = selecting ? -1 : 0;
        if (dragging !== name) current.setLngLat(location);
      } else {
        const marker = makeHandle(name).setLngLat(location).setDraggable(!selecting).addTo(map);
        marker.getElement().tabIndex = selecting ? -1 : 0;
        handles.set(name, marker);
      }
    }
  }

  function open(road: Road, point: Coordinates) {
    const path = positionRoadLines(roadLines(road));
    const { fraction } = path.project(point);
    const ranges = ratingRangesOnRoad(road, pieces);
    const hit = ranges.find(saved =>
      saved.from - ratingRangeEpsilon <= fraction && fraction <= saved.to + ratingRangeEpsilon);
    draft = { road, point, path };
    const from = ranges.reduce((end, saved) => saved.to <= fraction ? Math.max(end, saved.to) : end, 0);
    const to = ranges.find(saved => saved.from >= fraction)?.from ?? 1;
    range = hit ? { from: hit.from, to: hit.to } : { from, to };
    selecting = false;
    first = undefined;
    stretch = range.from !== 0 || range.to !== 1;
    reversed = false;
    level = hit?.level;
    note.value = hit?.note ?? '';
    noteSection.open = !!note.value;
    startingValues = formValues();
    update();
  }

  function choose(active: boolean) {
    selecting = active;
    first = undefined;
    callbacks.message(active ? 'Tap the start on the highlighted road.' : '');
    update();
    if (active) cancel.focus({ preventScroll: true });
  }

  function pickEndpoint(event: MapMouseEvent) {
    if (!draft || !selecting) return;
    const fraction = snapRoadEndpoint(map, event, draft.path);
    if (fraction === undefined) {
      callbacks.message('Tap closer to the highlighted road.');
      return;
    }
    if (first === undefined) {
      first = fraction;
      callbacks.message('Tap the other endpoint on the highlighted road.');
      callbacks.redraw();
      return;
    }
    const next = { from: Math.min(first, fraction), to: Math.max(first, fraction) };
    if (!isValidRatingRange(next, draft.path)) {
      callbacks.message('Choose two distinct endpoints on a continuous stretch.');
      return;
    }
    reversed = first > fraction;
    range = next;
    stretch = true;
    choose(false);
    stretchButton.focus({ preventScroll: true });
  }

  function persist(change: { range: RoadRange; value: RatingValue | null } | { clearOldGeometry: true }) {
    if (!draft || !snapshot || dragging) return;
    const { road, point } = draft;
    const edit: RatingEdit = {
      id: road.id, point, version: snapshot.version, roadVersion: road.version,
      sourceRevision: road.kind === 'mapped' ? road.sourceRevision : undefined,
      ...change,
    };
    void callbacks.run(async () => {
      try {
        setSnapshot(await atlasClient.saveRating(edit));
      } catch (error) {
        if (error instanceof AtlasRequestError && error.status === 409) {
          await load().catch(() => undefined);
          update();
        }
        throw error;
      }
      if ('clearOldGeometry' in change) {
        callbacks.message('Ratings on the old road line were removed.');
        update();
      } else {
        callbacks.finish();
      }
    });
  }

  wholeButton.addEventListener('click', () => { range = whole; stretch = false; update(); });
  stretchButton.addEventListener('click', () => choose(true));
  cancel.addEventListener('click', () => { choose(false); stretchButton.focus({ preventScroll: true }); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled && level) persist({ range, value: { level, note: note.value } });
  });
  remove.addEventListener('click', () => { if (!remove.disabled) persist({ range, value: null }); });
  clearOld.addEventListener('click', () => {
    if (window.confirm('Remove ratings attached to the previous road geometry?')) persist({ clearOldGeometry: true });
  });

  return {
    load, open, pickEndpoint, syncHandles,
    close() { draft = undefined; selecting = false; first = undefined; syncHandles(false); },
    get editing() { return !!draft; },
    get dirty() { return !!draft && formValues() !== startingValues; },
    get selecting() { return selecting; },
    get preview() {
      const color = level ? ratingLevels[level].color : undefined;
      return { from: selecting ? first : range.from, to: selecting ? undefined : range.to, color, path: draft?.path };
    },
  };
}
