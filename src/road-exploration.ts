import { Marker, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl';
import { atlasClient, AtlasRequestError } from './atlas-client';
import { dividedRoadSections, type RoadSplit } from './divided-road';
import { uncoveredDriveRanges } from './drive-history';
import { initDriveHistory } from './drive-history-editor';
import { positionRoadLines, type Coordinates } from './geography';
import { snapRoadEndpoint } from './road-drawing';
import { roadCorridor } from './road-corridor';
import {
  maxRatingNoteLength, ratingLevels, ratingRangesOnRoad, ratingRoadPieces, uniformRating, uniformSectionRating,
  type AtlasRatings, type RatingChange, type RatingEdit, type RatingLevel, type RatingPiece, type RatingValue,
} from './road-rating';
import {
  isValidRoadRange, isValidRoadSelection, minimumStretchLength, overlaps, roadRangeEpsilon, roadSectionAt, roadSplitSections,
  sameLine, sectionRanges, selectionRanges, wholeRoadRange, type RoadReference, type RoadSection, type RoadSelection, type RoadRange,
} from './road-selection';
import { roadLines, type Road } from './road';
import { addRatingOptions } from './rating-options';

type Handle = 'start' | 'end';
type SelectionScope = 'whole' | 'stretch' | 'split';
type ExplorationEdit = 'rating' | 'notes';

export function initRoadExploration(
  panel: HTMLElement,
  map: MapLibreMap,
  callbacks: {
    display: (pieces: RatingPiece[]) => void;
    redraw: () => void;
    message: (text: string) => void;
    run: (action: () => Promise<void>) => Promise<void>;
  },
) {
  const form = panel.querySelector<HTMLFormElement>('#road-rating')!;
  const noteForm = panel.querySelector<HTMLFormElement>('#road-rating-note')!;
  const fields = panel.querySelector<HTMLElement>('#road-rating-fields')!;
  const sectionFields = panel.querySelector<HTMLElement>('#rating-section-fields')!;
  const tools = panel.querySelector<HTMLElement>('#edit-exploration-stretch')!;
  const toolsToggle = panel.querySelector<HTMLElement>('#edit-exploration-stretch-toggle')!;
  const wholeButton = panel.querySelector<HTMLButtonElement>('#rate-whole')!;
  const stretchButton = panel.querySelector<HTMLButtonElement>('#rate-stretch')!;
  const splitButton = panel.querySelector<HTMLButtonElement>('#rate-split')!;
  const undoSplit = panel.querySelector<HTMLButtonElement>('#rating-undo-split')!;
  const doneSplitting = panel.querySelector<HTMLButtonElement>('#rating-done-splitting')!;
  const extent = panel.querySelector<HTMLElement>('#rate-extent')!;
  const splitNavigation = panel.querySelector<HTMLElement>('#split-navigation')!;
  const splitSummary = panel.querySelector<HTMLElement>('#split-summary')!;
  const previousSection = panel.querySelector<HTMLButtonElement>('#split-previous')!;
  const nextSection = panel.querySelector<HTMLButtonElement>('#split-next')!;
  const cancel = panel.querySelector<HTMLButtonElement>('#rate-cancel')!;
  const options = panel.querySelector<HTMLElement>('#rating-options')!;
  const ratingStatus = panel.querySelector<HTMLElement>('#rating-status')!;
  const ratingCurrent = panel.querySelector<HTMLElement>('#rating-current')!;
  const ratingCurrentName = panel.querySelector<HTMLElement>('#rating-current-name')!;
  const ratingFields = panel.querySelector<HTMLElement>('#rating-edit-fields')!;
  const ratingEdit = panel.querySelector<HTMLButtonElement>('#rating-edit')!;
  const ratingCancel = panel.querySelector<HTMLButtonElement>('#rating-cancel')!;
  const note = panel.querySelector<HTMLTextAreaElement>('#rating-note')!;
  const noteFields = panel.querySelector<HTMLElement>('#rating-note-fields')!;
  const noteText = panel.querySelector<HTMLElement>('#rating-note-text')!;
  const noteEdit = panel.querySelector<HTMLButtonElement>('#rating-note-edit')!;
  const noteCancel = panel.querySelector<HTMLButtonElement>('#rating-note-cancel')!;
  const noteSave = panel.querySelector<HTMLButtonElement>('#rating-note-save')!;
  const save = panel.querySelector<HTMLButtonElement>('#rating-save')!;
  const remove = panel.querySelector<HTMLButtonElement>('#rating-remove')!;
  const clearOld = panel.querySelector<HTMLButtonElement>('#rating-remove-old')!;
  note.maxLength = maxRatingNoteLength;
  const distance = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  let snapshot: AtlasRatings | undefined;
  let pieces = new Map<string, RatingPiece>();
  let draft: { road: Road; reference: RoadReference; path: ReturnType<typeof positionRoadLines>;
    divided: ReturnType<typeof dividedRoadSections>; corridor: ReturnType<typeof roadCorridor> } | undefined;
  let range: RoadSection = wholeRoadRange;
  let limits: RoadRange = wholeRoadRange;
  let editor: ExplorationEdit | undefined;
  let saved: RatingValue | undefined;
  let savedLevel: RatingLevel | undefined;
  let picking: 'endpoints' | 'splits' | undefined;
  let scope: SelectionScope = 'whole';
  let sectionSelected = false;
  let splits: RoadSplit[] = [];
  let splitStart = 0;
  let sections: RoadSection[] = [];
  let reversed = false;
  let first: number | undefined;
  let corridorEnds: [number, number] | undefined;
  let level: RatingLevel | undefined;
  let stretchEdited = false;
  const handles = new Map<Handle, Marker>();
  let dragging: Handle | undefined;
  let previewFrame: number | undefined;
  const history = initDriveHistory(panel, callbacks.run, callbacks.message, () => {
    if (draft && !stretchEdited && !editor && !history.editing) {
      selectInitialStretch(draft.road, draft.reference.point, history.records.flatMap(drive => drive.ranges));
    }
  }, () => {
    showStretchTools(false);
    callbacks.redraw();
  });

  addRatingOptions(options, name => {
    level = name;
    update();
  });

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

  function ratingDirty() {
    if (editor === 'rating') return level !== savedLevel;
    return editor === 'notes' && note.value !== (saved?.note ?? '');
  }

  function dirty() {
    return ratingDirty() || history.dirty;
  }

  function sectionSelection(whole: boolean, section: RoadSection): RoadSelection {
    if (whole) return { wholeRoad: true };
    if (section.routeRanges) return { routeRanges: section.routeRanges };
    const { from, to, paired } = section;
    return paired ? { ranges: [{ from, to }, paired] } : { range: { from, to } };
  }

  function selection(): RoadSelection {
    return sectionSelection(scope === 'whole', range);
  }

  function formattedLength(section: RoadSection) {
    const metres = (section.routeRanges?.reduce((sum, item) => sum + item.to - item.from, 0)
      ?? section.to - section.from) * draft!.path.length;
    return metres < 1000 ? `${Math.round(metres)} m` : `${distance.format(metres / 1000)} km`;
  }

  function lengthLabel() {
    if (scope === 'whole') return `${formattedLength(range)} of mapped road selected`;
    return range.paired ? `${formattedLength(range)} selected in both directions`
      : `${formattedLength(range)}${range.routeRanges ? ' of mapped road' : ''} selected`;
  }

  function activeSplitIndex() {
    if (!sectionSelected) return -1;
    const same = (a: RoadRange, b: RoadRange) => Math.abs(a.from - b.from) <= roadRangeEpsilon
      && Math.abs(a.to - b.to) <= roadRangeEpsilon;
    const active = sectionRanges(range);
    return sections.findIndex(section => {
      const ranges = sectionRanges(section);
      return ranges.length === active.length && ranges.every((item, index) => same(item, active[index]));
    });
  }

  function update(resetRating = false) {
    if (!draft) return;
    const hasSelection = scope !== 'split' || sectionSelected;
    const ranges = ratingRangesOnRoad(draft.road, pieces);
    const activeRanges = sectionRanges(range);
    const intersects = (other: RoadRange) => activeRanges.some(item => overlaps(other, item));
    const rated = ranges.some(intersects);
    const changed = changedPieces();
    const conflict = scope === 'whole' ? changed.length > 0 : changed.some(intersects);
    const valid = hasSelection && isValidRoadSelection(selection(), draft.path);
    const mixed = scope === 'whole' && ranges.length > 0 && !uniformRating(ranges);
    saved = hasSelection ? uniformSectionRating(ranges, range) : undefined;
    savedLevel = saved?.level ?? (rated && hasSelection
      ? uniformSectionRating(ranges, range, (a, b) => a.level === b.level)?.level : undefined);
    const editingRating = editor === 'rating';
    const editingNotes = editor === 'notes';
    if (!editingRating || resetRating) level = savedLevel;
    const canSave = !!snapshot && valid && !mixed && !conflict && !dragging;
    fields.hidden = Boolean(picking);
    sectionFields.hidden = !hasSelection;
    cancel.hidden = !picking;
    cancel.textContent = picking === 'splits' ? 'Cancel' : 'Cancel endpoint selection';
    undoSplit.hidden = picking === 'splits' ? splits.length === splitStart
      : Boolean(picking) || scope !== 'split' || splits.length === 0;
    doneSplitting.hidden = picking !== 'splits';
    doneSplitting.disabled = splits.length === splitStart;
    wholeButton.setAttribute('aria-pressed', String(scope === 'whole'));
    stretchButton.setAttribute('aria-pressed', String(scope === 'stretch'));
    splitButton.setAttribute('aria-pressed', String(scope === 'split'));
    const inSplit = scope === 'split' && !picking;
    const sectionIndex = activeSplitIndex();
    extent.hidden = inSplit;
    extent.textContent = hasSelection ? lengthLabel() : 'Tap a section on the map.';
    splitNavigation.hidden = !inSplit;
    previousSection.disabled = sectionIndex <= 0;
    nextSection.disabled = sectionIndex >= sections.length - 1;
    const sectionRating = savedLevel ? ratingLevels[savedLevel].label : rated ? 'Mixed' : 'Unrated';
    splitSummary.textContent = sectionIndex < 0 ? `${sections.length} sections · Choose a section`
      : `Section ${sectionIndex + 1} of ${sections.length} · ${formattedLength(range)} · ${sectionRating}`;
    ratingStatus.textContent = !snapshot ? 'Ratings are unavailable. Reopen Personal exploration to retry.'
      : conflict ? 'Road geometry changed. Earlier ratings are displayed on the old line.'
      : mixed ? 'This road has separate ratings. Choose a stretch to edit its rating.'
        : !valid ? 'Choose a continuous road stretch.' : '';
    ratingStatus.hidden = !ratingStatus.textContent;
    const rating = level ? ratingLevels[level] : undefined;
    ratingCurrent.style.setProperty('--rating-color', rating?.color ?? '');
    ratingCurrentName.textContent = rating?.label ?? (rated ? 'Mixed' : 'Unrated');
    ratingFields.hidden = !editingRating;
    ratingEdit.hidden = editingRating;
    ratingEdit.disabled = !snapshot || !valid || (!changed.length && !canSave);
    ratingEdit.setAttribute('aria-expanded', String(editingRating));
    remove.hidden = !rated || mixed;
    remove.disabled = !canSave;
    clearOld.hidden = changed.length === 0;
    save.disabled = !editingRating || !canSave || !level;
    noteFields.hidden = !editingNotes;
    noteEdit.hidden = editingNotes || !saved;
    noteEdit.disabled = !canSave;
    noteEdit.setAttribute('aria-expanded', String(editingNotes));
    noteText.hidden = editingNotes;
    noteText.textContent = saved?.note || (ranges.some(item => item.note && intersects(item)) ? 'Notes vary by stretch.' : 'No notes');
    noteSave.disabled = !editingNotes || !canSave || !saved;
    for (const choice of options.querySelectorAll('button')) {
      choice.disabled = !canSave;
      choice.setAttribute('aria-pressed', String(choice.value === level));
    }
    history.select(valid && !picking && !dragging ? selection() : undefined);
    callbacks.redraw();
  }

  function boundary(handle: Handle) {
    return (handle === 'start') !== reversed ? 'from' : 'to';
  }

  function handleFraction(handle: Handle) {
    return corridorEnds ? corridorEnds[handle === 'start' ? 0 : 1] : range[boundary(handle)];
  }

  function showStretchTools(visible: boolean) {
    tools.hidden = !visible;
    toolsToggle.setAttribute('aria-expanded', String(visible));
  }

  function moveHandle(handle: Handle, fraction: number) {
    if (!draft || form.closest('fieldset')?.disabled) return;
    stretchEdited = true;
    if (corridorEnds && draft.corridor) {
      const ends: [number, number] = [...corridorEnds];
      ends[handle === 'start' ? 0 : 1] = fraction;
      const section = draft.corridor.between(...ends);
      if (section && isValidRoadSelection({ routeRanges: section.routeRanges! }, draft.path)) {
        corridorEnds = ends;
        range = section;
      }
      return;
    }
    const key = boundary(handle);
    const spacing = (minimumStretchLength + 0.000001) / draft.path.length;
    const next = { ...range, [key]: key === 'from'
      ? Math.max(limits.from, Math.min(fraction, range.to - spacing))
      : Math.min(limits.to, Math.max(fraction, range.from + spacing)) };
    if (isValidRoadRange(next, draft.path)) range = next;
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
      const fraction = handleFraction(name) + direction * (event.shiftKey ? 25 : 5) / draft.path.length;
      moveHandle(name, fraction);
      update();
    });
    marker.on('dragstart', () => {
      dragging = name;
      save.disabled = remove.disabled = clearOld.disabled = true;
      history.select(undefined);
    });
    marker.on('drag', () => {
      if (!draft) return;
      const { path } = draft;
      moveHandle(name, path.project(marker.getLngLat().wrap().toArray()).fraction);
      const key = boundary(name);
      marker.setLngLat(path.pointAt(handleFraction(name), !corridorEnds && key === 'to'));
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
    if (!draft || !active || picking === 'splits' || (selecting ? first === undefined
      : tools.hidden || editor || scope !== 'stretch' || range.paired
        || (!corridorEnds && (range.routeRanges || !isValidRoadRange(range, draft.path))))) {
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
      const location = draft.path.pointAt(selecting ? first! : handleFraction(name), !selecting && !corridorEnds && key === 'to');
      const current = handles.get(name);
      if (current) {
        if (current.isDraggable() === selecting) current.setDraggable(!selecting);
        current.getElement().classList.toggle('rating-handle-fixed', selecting);
        current.getElement().tabIndex = selecting ? -1 : 0;
        if (dragging !== name) current.setLngLat(location);
      } else {
        const marker = makeHandle(name).setLngLat(location).setDraggable(!selecting).addTo(map);
        marker.getElement().classList.toggle('rating-handle-fixed', selecting);
        marker.getElement().tabIndex = selecting ? -1 : 0;
        handles.set(name, marker);
      }
    }
  }

  function selectionAt(road: Road, point: Coordinates, driven: readonly RoadRange[] = []) {
    const path = positionRoadLines(roadLines(road));
    const candidate = dividedRoadSections(road, path);
    const ranges = ratingRangesOnRoad(road, pieces);
    const boundaries = [...ranges, ...driven];
    const pairedSections = candidate?.sections([], boundaries);
    const divided = pairedSections ? candidate : undefined;
    const whole = (!ranges.length || Boolean(uniformRating(ranges)))
      && driven.every(item => item.from <= roadRangeEpsilon && item.to >= 1 - roadRangeEpsilon);
    const section: RoadSection | undefined = whole ? wholeRoadRange : roadSectionAt(
      pairedSections ?? roadSplitSections(path, [], boundaries), path, point,
    );
    return { path, whole, section, divided };
  }

  function selectInitialStretch(road: Road, point: Coordinates, driven?: readonly RoadRange[]) {
    const { path, whole, section, divided } = selectionAt(road, point, driven);
    const reference = roadReference(road, point);
    draft = { road, reference, path, divided, corridor: divided ? undefined : roadCorridor(road, path) };
    range = section ?? { from: 0, to: 0 };
    limits = range.paired && path.project(point).fraction >= range.paired.from ? range.paired : range;
    picking = undefined;
    sectionSelected = false;
    splits = [];
    sections = [];
    first = undefined;
    corridorEnds = undefined;
    scope = whole ? 'whole' : 'stretch';
    reversed = false;
    editor = undefined;
    update();
  }

  function roadReference(road: Road, point: Coordinates): RoadReference {
    return { id: road.id, point, roadVersion: road.version,
      sourceRevision: road.kind === 'mapped' ? road.sourceRevision : undefined };
  }

  function open(road: Road, point: Coordinates) {
    history.close();
    showStretchTools(false);
    stretchEdited = false;
    selectInitialStretch(road, point);
    history.open(draft!.reference);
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
    if (first === undefined) {
      first = fraction;
      callbacks.message('Tap the other endpoint on the highlighted road.');
      callbacks.redraw();
      return;
    }
    const next: RoadSection | undefined = draft.corridor ? draft.corridor.between(first, fraction)
      : { from: Math.min(first, fraction), to: Math.max(first, fraction) };
    if (!next || !isValidRoadSelection(next.routeRanges ? { routeRanges: next.routeRanges } : { range: next }, draft.path)) {
      callbacks.message('Choose two distinct endpoints on a continuous stretch.');
      return;
    }
    reversed = first > fraction;
    corridorEnds = next.routeRanges ? [first, fraction] : undefined;
    range = next;
    scope = 'stretch';
    choose(false);
    stretchButton.focus({ preventScroll: true });
  }

  function canSwitchSection() {
    if (dirty() && !window.confirm('Discard unsaved exploration changes?')) return false;
    history.cancel();
    editor = undefined;
    return true;
  }

  function editExploration(next?: ExplorationEdit) {
    editor = next;
    level = savedLevel;
    note.value = saved?.note ?? '';
    callbacks.message('');
    update();
  }

  function loadSection(section: RoadSection, keepRating = false) {
    if (section !== range) corridorEnds = undefined;
    range = section;
    sectionSelected = true;
    editor = keepRating ? 'rating' : undefined;
    callbacks.message('');
    update(true);
  }

  function selectSplitSection(section: RoadSection, fraction: number) {
    const keepRating = editor === 'rating';
    if ((!sectionSelected || section !== range) && !canSwitchSection()) return false;
    limits = section.paired && fraction >= section.paired.from ? section.paired : section;
    if (!sectionSelected || section !== range) loadSection(section, keepRating);
    return true;
  }

  function navigateSplit(step: -1 | 1) {
    if (!draft || scope !== 'split' || picking) return;
    const index = activeSplitIndex();
    const section = sections[index + step];
    if (!section) return;
    const middle = (section.from + section.to) / 2;
    if (!selectSplitSection(section, middle)) return;
    const point = draft.path.pointAt(middle);
    const screen = map.project(point);
    const canvas = map.getCanvas().getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    const width = Math.min(canvas.width, box.width > canvas.width / 2 ? canvas.width : box.left - canvas.left);
    const height = Math.min(canvas.height, box.width > canvas.width / 2 ? box.top - canvas.top : canvas.height);
    if (screen.x < 32 || screen.x > width - 32 || screen.y < 32 || screen.y > height - 32) {
      map.easeTo({ center: point, offset: [(width - canvas.width) / 2, (height - canvas.height) / 2] });
    }
  }

  function beginSplitting() {
    if (!draft || !canSwitchSection()) return;
    if (!setSplits(splits) || !sections.length) {
      callbacks.message('This road has no ratable sections.');
      return;
    }
    picking = 'splits';
    stretchEdited = true;
    splitStart = splits.length;
    first = undefined;
    callbacks.message('Tap the road to add split points.');
    update();
    cancel.focus({ preventScroll: true });
  }

  function setSplits(next: RoadSplit[]) {
    const { road, path, divided, corridor } = draft!;
    const boundaries = [...ratingRangesOnRoad(road, pieces), ...history.records.flatMap(drive => drive.ranges)];
    const nextSections = corridor ? corridor.sections(next)
      : divided ? divided.sections(next, boundaries) : roadSplitSections(path, next.map(([fraction]) => fraction), boundaries);
    if (!nextSections) return false;
    if (corridor && next.length > splits.length && nextSections.length <= sections.length) return false;
    splits = next;
    sections = nextSections;
    return true;
  }

  function showSplitSections() {
    picking = undefined;
    scope = 'split';
    sectionSelected = false;
    editor = undefined;
    callbacks.message('Tap a section on the map or choose Next.');
    update();
    toolsToggle.focus({ preventScroll: true });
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
      const split: RoadSplit | undefined = draft.corridor ? draft.corridor.splitAt(fraction)
        : draft.divided ? draft.divided.pair(fraction) : [fraction];
      if (!split) {
        callbacks.message('The opposite carriageway could not be matched here.');
        return true;
      }
      const section = roadSectionAt(sections, draft.path, event.lngLat.wrap().toArray(), fraction);
      const [cut, opposite] = split;
      const inside = section && (draft.corridor ? sectionRanges(section).some(part => part.from <= cut && cut <= part.to)
        : canSplit(section, cut) && (!section.paired || (opposite !== undefined && canSplit(section.paired, opposite))));
      if (!inside
          || !setSplits([...splits, split])) {
        callbacks.message('Tap inside a section, away from an existing boundary.');
      } else {
        callbacks.message('Tap to add another split, or choose Done splitting.');
        update();
      }
    } else {
      const section = roadSectionAt(sections, draft.path, event.lngLat.wrap().toArray(), fraction);
      if (section) selectSplitSection(section, fraction);
    }
    return true;
  }

  function canSplit(section: RoadRange, fraction: number): boolean {
    const path = draft!.path;
    return isValidRoadRange({ from: section.from, to: fraction }, path)
      && isValidRoadRange({ from: fraction, to: section.to }, path);
  }

  function persist(change: RatingChange) {
    if (!draft || !snapshot || dragging) return;
    const { reference } = draft;
    const edit: RatingEdit = {
      ...reference, version: snapshot.version,
      ...change,
    };
    const editingNotes = editor === 'notes';
    const keepRating = scope === 'split' && editor === 'rating';
    let completed = false;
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
        loadSection(range, keepRating);
        if (change.value && !editingNotes) await history.refresh();
        callbacks.message(editingNotes ? 'Notes saved.'
          : change.value ? (scope === 'split' ? 'Section rating saved.' : 'Rating saved.')
            : (scope === 'split' ? 'Section rating removed.' : 'Rating removed.'));
        completed = true;
      }
    }).then(() => {
      if (completed) (keepRating ? (save.disabled ? ratingCancel : save) : editingNotes ? noteEdit : ratingEdit)
        .focus({ preventScroll: true });
    });
  }

  wholeButton.addEventListener('click', () => {
    if (!canSwitchSection()) return;
    stretchEdited = true;
    limits = wholeRoadRange;
    scope = 'whole';
    loadSection(wholeRoadRange);
  });
  stretchButton.addEventListener('click', () => {
    if (!canSwitchSection()) return;
    stretchEdited = true;
    limits = wholeRoadRange;
    choose(true);
  });
  cancel.addEventListener('click', () => {
    const splitting = picking === 'splits';
    if (splitting) setSplits(splits.slice(0, splitStart));
    choose(false);
    if (scope === 'split' && !sectionSelected) callbacks.message('Tap a section to explore it.');
    (splitting ? splitButton : stretchButton).focus({ preventScroll: true });
  });
  splitButton.addEventListener('click', beginSplitting);
  previousSection.addEventListener('click', () => navigateSplit(-1));
  nextSection.addEventListener('click', () => navigateSplit(1));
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
      selectInitialStretch(draft.road, draft.reference.point, history.records.flatMap(drive => drive.ranges));
      toolsToggle.focus({ preventScroll: true });
    } else {
      setSplits(splits.slice(0, -1));
      showSplitSections();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled && level) persist({ ...selection(), value: { level } });
  });
  noteForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!noteSave.disabled && saved) persist({ ...selection(), value: { level: saved.level, note: note.value } });
  });
  remove.addEventListener('click', () => { if (!remove.disabled) persist({ ...selection(), value: null }); });
  clearOld.addEventListener('click', () => {
    if (window.confirm('Remove ratings attached to the previous road geometry?')) persist({ clearOldGeometry: true });
  });
  ratingEdit.addEventListener('click', () => {
    if (ratingDirty() && !window.confirm('Discard unsaved rating or note changes?')) return;
    showStretchTools(false);
    editExploration('rating');
    const choice = options.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:enabled')
      ?? options.querySelector<HTMLButtonElement>('button:enabled');
    (choice ?? ratingCancel).focus({ preventScroll: true });
  });
  noteEdit.addEventListener('click', () => {
    if (ratingDirty() && !window.confirm('Discard unsaved rating or note changes?')) return;
    showStretchTools(false);
    editExploration('notes');
    note.focus();
  });
  ratingCancel.addEventListener('click', () => {
    editExploration();
    ratingEdit.focus({ preventScroll: true });
  });
  noteCancel.addEventListener('click', () => {
    editExploration();
    noteEdit.focus({ preventScroll: true });
  });
  toolsToggle.addEventListener('click', () => {
    const opening = tools.hidden === true;
    if (opening && !canSwitchSection()) return;
    showStretchTools(opening);
    update();
  });

  return {
    load, open, handleMapClick, syncHandles, setSnapshot,
    get ratingsVersion() { return snapshot?.version; },
    activeTarget() {
      if (!draft || picking || (scope === 'split' && !sectionSelected)) return;
      const selected = selection();
      if (isValidRoadSelection(selected, draft.path)) {
        return { road: draft.road, reference: draft.reference, selection: selected, drives: history.loadedRecords };
      }
    },
    async targetAt(road: Road, point: Coordinates) {
      const reference = roadReference(road, point);
      const drives = await atlasClient.drives(reference, AbortSignal.timeout(22_000));
      const { path, whole, section } = selectionAt(road, point, drives.flatMap(drive => drive.ranges));
      if (!section) return;
      const selection = sectionSelection(whole, section);
      if (isValidRoadSelection(selection, path)) return { road, reference, selection, drives };
    },
    ratingState(road: Road, selection: RoadSelection) {
      const selected = selectionRanges(selection);
      const ratings = ratingRangesOnRoad(road, pieces).filter(rating => selected.some(range => overlaps(range, rating)));
      const first = ratings[0];
      const full = !!first && !uncoveredDriveRanges(selected, ratings).length;
      return {
        rated: !!first, full,
        level: full && ratings.every(rating => rating.level === first.level) ? first.level : undefined,
        note: !ratings.some(rating => rating.note) ? ''
          : full && ratings.every(rating => rating.note === first.note) ? first.note : null,
      };
    },
    previewRoadSelection(road: Road, point: Coordinates) {
      const { path, section } = selectionAt(road, point);
      if (!section) return [];
      return sectionRanges(section).flatMap(interval => path.section(interval.from, interval.to));
    },
    close() { draft = undefined; picking = undefined; first = undefined; history.close(); syncHandles(false); },
    get editing() { return !!draft; },
    get dirty() { return !!draft && dirty(); },
    get selecting() { return Boolean(picking); },
    get preview() {
      const color = level ? ratingLevels[level].color : undefined;
      const splitting = picking === 'splits' || (scope === 'split' && !picking);
      const hasSelection = !picking && (scope !== 'split' || sectionSelected);
      const lines = !draft ? [] : picking === 'endpoints' ? draft.path.section(limits.from, limits.to)
        : splitting || scope === 'stretch' ? roadLines(draft.road) : [];
      return { from: hasSelection ? range.from : first, to: hasSelection ? range.to : undefined, color, path: draft?.path,
        paired: hasSelection ? range.paired : undefined,
        routeRanges: hasSelection ? range.routeRanges : undefined,
        lines, targeting: Boolean(picking) || (splitting && !sectionSelected),
        splitPoints: splitting ? splits.flat().filter(fraction => fraction !== undefined) : undefined };
    },
  };
}
