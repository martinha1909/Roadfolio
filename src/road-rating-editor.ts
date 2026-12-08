import { Marker, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl';
import { atlasClient, AtlasRequestError } from './atlas-client';
import { dividedRoadRating, type RatingSplit } from './divided-road-rating';
import { positionRoadLines, type Coordinates } from './geography';
import { snapRoadEndpoint } from './road-drawing';
import {
  isValidRatingRange, isValidRatingSelection, maxRatingNoteLength, minimumStretchLength, overlaps, ratingLevels, ratingRangeEpsilon,
  ratingRangesOnRoad, ratingRoadPieces, ratingSectionAt, ratingSplitSections, sameLine, uniformRating, uniformSectionRating,
  wholeRoadRange, type AtlasRatings, type RatingChange, type RatingEdit, type RatingLevel, type RatingPiece,
  type RatingSection, type RatingSelection, type RoadRange,
} from './road-rating';
import { roadLines, type Road } from './road';

type Handle = 'start' | 'end';
type RatingScope = 'whole' | 'stretch' | 'split';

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
  const sectionFields = form.querySelector<HTMLElement>('#rating-section-fields')!;
  const wholeButton = form.querySelector<HTMLButtonElement>('#rate-whole')!;
  const stretchButton = form.querySelector<HTMLButtonElement>('#rate-stretch')!;
  const splitButton = form.querySelector<HTMLButtonElement>('#rate-split')!;
  const undoSplit = form.querySelector<HTMLButtonElement>('#rating-undo-split')!;
  const doneSplitting = form.querySelector<HTMLButtonElement>('#rating-done-splitting')!;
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
  let draft: { road: Road; point: Coordinates; path: ReturnType<typeof positionRoadLines>;
    divided: ReturnType<typeof dividedRoadRating> } | undefined;
  let range: RatingSection = wholeRoadRange;
  let limits: RoadRange = wholeRoadRange;
  let startingValues = '';
  let picking: 'endpoints' | 'splits' | undefined;
  let scope: RatingScope = 'whole';
  let sectionSelected = false;
  let splits: RatingSplit[] = [];
  let splitStart = 0;
  let sections: RatingSection[] = [];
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
    return JSON.stringify([level, note.value, selection()]);
  }

  function selection(): RatingSelection {
    if (scope === 'whole') return { wholeRoad: true };
    const { from, to, paired } = range;
    return paired ? { ranges: [{ from, to }, paired] } : { range: { from, to } };
  }

  function formattedLength({ from, to }: RoadRange) {
    const metres = (to - from) * draft!.path.length;
    return metres < 1000 ? `${Math.round(metres)} m` : `${distance.format(metres / 1000)} km`;
  }

  function lengthLabel() {
    if (scope === 'whole') return `${formattedLength(range)} of mapped road selected`;
    return range.paired ? `${formattedLength(range)} selected in both directions` : `${formattedLength(range)} selected`;
  }

  function update() {
    if (!draft) return;
    const hasSelection = scope !== 'split' || sectionSelected;
    const ranges = ratingRangesOnRoad(draft.road, pieces);
    const intersects = (other: RoadRange) => overlaps(other, range) || Boolean(range.paired && overlaps(other, range.paired));
    const rated = ranges.some(intersects);
    const changed = changedPieces();
    const conflict = scope === 'whole' ? changed.length > 0 : changed.some(intersects);
    const valid = hasSelection && isValidRatingSelection(selection(), draft.path);
    fields.hidden = Boolean(picking);
    sectionFields.hidden = !hasSelection;
    save.parentElement!.hidden = !hasSelection;
    cancel.hidden = !picking;
    cancel.textContent = picking === 'splits' ? 'Cancel' : 'Cancel endpoint selection';
    undoSplit.hidden = picking === 'splits' ? splits.length === splitStart
      : Boolean(picking) || scope !== 'split' || splits.length === 0;
    doneSplitting.hidden = picking !== 'splits';
    doneSplitting.disabled = splits.length === splitStart;
    wholeButton.setAttribute('aria-pressed', String(scope === 'whole'));
    wholeButton.disabled = ranges.length > 0 && !uniformRating(ranges);
    wholeButton.title = wholeButton.disabled ? 'Remove section ratings to select the whole road.' : '';
    stretchButton.setAttribute('aria-pressed', String(scope === 'stretch'));
    splitButton.setAttribute('aria-pressed', String(scope === 'split'));
    extent.textContent = !snapshot ? 'Ratings are unavailable. Reopen Personal exploration to retry.'
      : conflict ? 'Road geometry changed. Earlier ratings are displayed on the old line.'
      : !valid ? scope === 'whole' ? 'This road has no ratable geometry.' : 'Choose a continuous stretch of this road.'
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
      ? Math.max(limits.from, Math.min(fraction, range.to - spacing))
      : Math.min(limits.to, Math.max(fraction, range.from + spacing)) };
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
      if (!direction || !draft || picking) return;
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
    const selecting = picking === 'endpoints';
    if (!draft || !active || (selecting ? first === undefined
      : scope !== 'stretch' || range.paired || !isValidRatingRange(range, draft.path))) {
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

  function selectionAt(road: Road, point: Coordinates) {
    const path = positionRoadLines(roadLines(road));
    const candidate = dividedRoadRating(road, path);
    const ranges = ratingRangesOnRoad(road, pieces);
    const pairedSections = candidate?.sections([], ranges);
    const divided = pairedSections ? candidate : undefined;
    const whole = ranges.length === 0 || Boolean(uniformRating(ranges));
    const section: RatingSection | undefined = whole ? wholeRoadRange : ratingSectionAt(
      pairedSections ?? ratingSplitSections(path, [], ranges), path, point,
    );
    return { path, ranges, whole, section, divided };
  }

  function open(road: Road, point: Coordinates) {
    const { path, ranges, whole, section, divided } = selectionAt(road, point);
    draft = { road, point, path, divided };
    range = section ?? { from: 0, to: 0 };
    limits = range.paired && path.project(point).fraction >= range.paired.from ? range.paired : range;
    picking = undefined;
    sectionSelected = false;
    splits = [];
    sections = [];
    first = undefined;
    scope = whole ? 'whole' : 'stretch';
    reversed = false;
    const saved = uniformSectionRating(ranges, range);
    level = saved?.level;
    note.value = saved?.note ?? '';
    noteSection.open = !!note.value;
    startingValues = formValues();
    update();
  }

  function choose(active: boolean) {
    picking = active ? 'endpoints' : undefined;
    first = undefined;
    callbacks.message(active ? 'Tap the start on the highlighted road.' : '');
    update();
    if (active) cancel.focus({ preventScroll: true });
  }

  function pickEndpoint(fraction: number) {
    if (!draft) return;
    if (fraction < limits.from - ratingRangeEpsilon || fraction > limits.to + ratingRangeEpsilon) {
      callbacks.message('Choose endpoints within the selected section.');
      return;
    }
    fraction = Math.min(limits.to, Math.max(limits.from, fraction));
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
    scope = 'stretch';
    choose(false);
    stretchButton.focus({ preventScroll: true });
  }

  function canSwitchSection() {
    return formValues() === startingValues || window.confirm('Discard unsaved rating changes?');
  }

  function loadSection(section: RatingSection) {
    range = section;
    sectionSelected = true;
    const saved = uniformSectionRating(ratingRangesOnRoad(draft!.road, pieces), section);
    level = saved?.level;
    note.value = saved?.note ?? '';
    noteSection.open = !!note.value;
    startingValues = formValues();
    callbacks.message('');
    update();
  }

  function beginSplitting() {
    if (!draft || !canSwitchSection()) return;
    if (!setSplits(splits) || !sections.length) {
      callbacks.message('This road has no ratable sections.');
      return;
    }
    picking = 'splits';
    splitStart = splits.length;
    first = undefined;
    callbacks.message('Tap the road to add split points.');
    update();
    cancel.focus({ preventScroll: true });
  }

  function setSplits(next: RatingSplit[]) {
    const { road, path, divided } = draft!;
    const ratings = ratingRangesOnRoad(road, pieces);
    const nextSections = divided ? divided.sections(next, ratings) : ratingSplitSections(path, next.map(([fraction]) => fraction), ratings);
    if (!nextSections) return false;
    splits = next;
    sections = nextSections;
    return true;
  }

  function showSplitSections() {
    picking = undefined;
    scope = 'split';
    sectionSelected = false;
    level = undefined;
    note.value = '';
    startingValues = formValues();
    callbacks.message('Tap a section to rate it.');
    update();
    splitButton.focus({ preventScroll: true });
  }

  function handleMapClick(event: MapMouseEvent): boolean {
    if (!draft || (!picking && scope !== 'split')) return false;
    const fraction = snapRoadEndpoint(map, event, draft.path);
    if (fraction === undefined) {
      if (picking) callbacks.message('Tap closer to the highlighted road.');
      return Boolean(picking);
    }
    if (picking === 'endpoints') {
      pickEndpoint(fraction);
    } else if (picking === 'splits') {
      const split: RatingSplit | undefined = draft.divided ? draft.divided.pair(fraction) : [fraction];
      if (!split) {
        callbacks.message('The opposite carriageway could not be matched here.');
        return true;
      }
      const section = ratingSectionAt(sections, draft.path, event.lngLat.wrap().toArray(), fraction);
      const [cut, opposite] = split;
      if (!section || !canSplit(section, cut)
          || (section.paired && (opposite === undefined || !canSplit(section.paired, opposite)))
          || !setSplits([...splits, split])) {
        callbacks.message('Tap inside a section, away from an existing boundary.');
      } else {
        callbacks.message('Tap to add another split, or choose Done splitting.');
        update();
      }
    } else {
      const section = ratingSectionAt(sections, draft.path, event.lngLat.wrap().toArray(), fraction);
      if (section && (section === range && sectionSelected || canSwitchSection())) {
        limits = section.paired && fraction >= section.paired.from ? section.paired : section;
        if (!sectionSelected || section !== range) loadSection(section);
      }
    }
    return true;
  }

  function canSplit(section: RoadRange, fraction: number): boolean {
    const path = draft!.path;
    return isValidRatingRange({ from: section.from, to: fraction }, path)
      && isValidRatingRange({ from: fraction, to: section.to }, path);
  }

  function persist(change: RatingChange) {
    if (!draft || !snapshot || dragging) return;
    const { road, point, path } = draft;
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
      } else if (scope === 'split') {
        loadSection(range);
        callbacks.message(change.value ? 'Section rating saved.' : 'Section rating removed.');
      } else if (!change.value) {
        open(road, path.pointAt((range.from + range.to) / 2));
        callbacks.message('Rating removed.');
      } else {
        callbacks.finish();
      }
    });
  }

  wholeButton.addEventListener('click', () => {
    if (wholeButton.disabled) return;
    if (scope === 'split') {
      if (!canSwitchSection()) return;
      scope = 'whole';
      limits = wholeRoadRange;
      loadSection(wholeRoadRange);
      return;
    }
    range = limits = wholeRoadRange;
    scope = 'whole';
    update();
  });
  stretchButton.addEventListener('click', () => {
    if (scope === 'split') {
      if (!sectionSelected && wholeButton.disabled) {
        callbacks.message('Tap a section first.');
        return;
      }
      if (!canSwitchSection()) return;
      if (sectionSelected) loadSection(range);
      if (!wholeButton.disabled) limits = wholeRoadRange;
    }
    choose(true);
  });
  cancel.addEventListener('click', () => {
    const splitting = picking === 'splits';
    if (splitting) setSplits(splits.slice(0, splitStart));
    choose(false);
    if (scope === 'split' && !sectionSelected) callbacks.message('Tap a section to rate it.');
    (splitting ? splitButton : stretchButton).focus({ preventScroll: true });
  });
  splitButton.addEventListener('click', beginSplitting);
  doneSplitting.addEventListener('click', showSplitSections);
  undoSplit.addEventListener('click', () => {
    if (!draft) return;
    if (picking === 'splits') {
      if (splits.length === splitStart) return;
      setSplits(splits.slice(0, -1));
      callbacks.message(splits.length === splitStart ? 'Tap the road to add split points.'
        : 'Tap to add another split, or choose Done splitting.');
      update();
      return;
    }
    if (!canSwitchSection()) return;
    if (splits.length === 1) {
      open(draft.road, draft.point);
      splitButton.focus({ preventScroll: true });
    } else {
      setSplits(splits.slice(0, -1));
      showSplitSections();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled && level) persist({ ...selection(), value: { level, note: note.value } });
  });
  remove.addEventListener('click', () => { if (!remove.disabled) persist({ ...selection(), value: null }); });
  clearOld.addEventListener('click', () => {
    if (window.confirm('Remove ratings attached to the previous road geometry?')) persist({ clearOldGeometry: true });
  });

  return {
    load, open, handleMapClick, syncHandles,
    previewRoadSelection(road: Road, point: Coordinates) {
      const { path, section } = selectionAt(road, point);
      if (!section) return [];
      const primary = path.section(section.from, section.to);
      return section.paired ? [...primary, ...path.section(section.paired.from, section.paired.to)] : primary;
    },
    close() { draft = undefined; picking = undefined; first = undefined; syncHandles(false); },
    get editing() { return !!draft; },
    get dirty() { return !!draft && formValues() !== startingValues; },
    get selecting() { return Boolean(picking); },
    get preview() {
      const color = level ? ratingLevels[level].color : undefined;
      const splitting = picking === 'splits' || (scope === 'split' && !picking);
      const hasSelection = !picking && (scope !== 'split' || sectionSelected);
      const lines = !draft ? [] : splitting ? roadLines(draft.road)
        : picking === 'endpoints' ? draft.path.section(limits.from, limits.to) : [];
      return { from: hasSelection ? range.from : first, to: hasSelection ? range.to : undefined, color, path: draft?.path,
        paired: hasSelection ? range.paired : undefined,
        lines, splitPoints: splitting ? splits.flat().filter(fraction => fraction !== undefined) : undefined };
    },
  };
}
