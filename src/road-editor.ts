import { MapMouseEvent, type Map as MapLibreMap } from 'maplibre-gl';
import { atlasClient, newAtlasId } from './atlas-client';
import type { initAtlasRoadLayers } from './atlas-roads';
import { geographicDistance, isContinuousRoadLine, positionLine, positionRoadLines, type Coordinates } from './geography';
import { initRoadBatchEditor } from './road-batch-editor';
import { initRoadDrawing, snapRoadEndpoint, type DrawingMode } from './road-drawing';
import type { initRoadFilters } from './road-filters';
import { initRoadExploration } from './road-exploration';
import { setRoadHighlight } from './road-highlight';
import {
  hasDetails, isRoadLine, maxRoadStretches, requiresSpecializedVehicle, roadLines, roadWayIds, wholeRoadDetails,
  type Road, type RoadStretch,
} from './road';

type Mode = DrawingMode | 'pick' | 'rating' | 'batch';
const maxRatedRoadHits = 8;

function roadChoiceLabel(road: Road, point: Coordinates): string {
  const title = wholeRoadDetails(road).name || 'Unnamed road';
  if (road.kind === 'added') return `${title} · added road`;
  if (!road.route || road.details.name) return title;

  const { network, ref } = road.route;
  switch (network.toUpperCase()) {
    case 'CA:ON:OTTAWA': {
      const routeLabel = `Ottawa Road ${ref}`;
      let streetName: string | undefined;
      let closest = Infinity;
      for (const piece of road.pieces ?? []) {
        const { distance } = positionLine(piece.line).project(point);
        if (distance < closest) {
          closest = distance;
          streetName = piece.details.name?.trim();
        }
      }
      if (streetName && streetName !== ref && streetName !== routeLabel) return `${streetName} · ${routeLabel}`;
      return title === ref ? routeLabel : title;
    }
    case 'CA:QC:R':
      return /^\d+[a-z]?$/i.test(ref) ? `QC-${ref}` : title;
    default:
      return title;
  }
}

export function initRoadEditor(
  map: MapLibreMap,
  atlas: ReturnType<typeof initAtlasRoadLayers>,
  filters: ReturnType<typeof initRoadFilters>,
) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = get('road-editor');
  const controls = get<HTMLFieldSetElement>('road-editor-controls');
  const mapControls = get('map-controls');
  const ratingsStatus = get('ratings-status');
  const explorationPanel = get('road-exploration');
  const addRoad = get<HTMLButtonElement>('add-road');
  const selectMultiple = get<HTMLButtonElement>('select-multiple-roads');
  const close = get<HTMLButtonElement>('road-close');
  const done = get<HTMLButtonElement>('road-finish-shape');
  const form = get<HTMLFormElement>('road-details');
  const scope = get<HTMLSelectElement>('road-scope');
  const choiceMenu = get<HTMLDetailsElement>('road-choice-menu');
  const choiceLabel = get('road-choice-label');
  const choice = get('road-choice');
  const editChoice = get<HTMLButtonElement>('road-edit-choice');
  const name = get<HTMLInputElement>('road-name');
  const unpaved = get<HTMLInputElement>('road-surface');
  const closed = get<HTMLInputElement>('road-closure');
  const specialized = get<HTMLInputElement>('road-passenger');
  const restricted = get<HTMLInputElement>('road-access');
  const message = (text: string) => { get('road-message').textContent = text; };
  let roads: Road[] = [];
  let candidates: { roads: Road[]; point: Coordinates } | undefined;
  let selectedCandidate: Road | undefined;
  let previewCandidate: Road | undefined;
  let draft: Road | undefined;
  let startingState = '';
  let mode: Mode = 'view';
  let busy = false;
  let loaded = false;
  let exploring = false;
  let batching = false;
  let loadingRatings = false;
  let ratingsRequest = 0;
  let selectedPoint: number | undefined;
  let stretchIndex = -1;
  let start: number | undefined;
  let choosingFor: RoadStretch | undefined;
  let returnFocus: HTMLElement | undefined;
  const reviewedLines = new Map<RoadStretch, Coordinates[]>();
  const undo: Coordinates[][] = [];
  const drawing = initRoadDrawing(map, updateLine, index => {
    selectedPoint = index;
    get('road-remove-point').hidden = false;
  }, message);
  const exploration = initRoadExploration(panel, map, { display: atlas.displayRatings, redraw, message, run });
  const batch = initRoadBatchEditor(panel, {
    run, redraw, message,
    ratingsVersion: () => exploration.ratingsVersion,
    ratingState: exploration.ratingState,
    refreshRatings: exploration.load,
    saved: (ratings, text) => {
      exploration.setSnapshot(ratings);
      finish();
      ratingsStatus.textContent = text;
      ratingsStatus.hidden = false;
    },
  });

  async function setExploration(active: boolean) {
    if (active === exploring) return;
    exploring = active;
    selectMultiple.hidden = !active;
    selectMultiple.disabled = true;
    ratingsStatus.hidden = true;
    filters.setExploration(active);
    const request = ++ratingsRequest;
    loadingRatings = active;
    if (!active) return;
    ratingsStatus.textContent = 'Loading ratings…';
    ratingsStatus.hidden = false;
    try {
      await exploration.load();
      if (request === ratingsRequest) ratingsStatus.hidden = true;
    } catch (error) {
      if (request === ratingsRequest) ratingsStatus.textContent = error instanceof Error ? error.message : 'Ratings are unavailable.';
    } finally {
      if (request === ratingsRequest) {
        loadingRatings = false;
        selectMultiple.disabled = exploration.ratingsVersion === undefined;
      }
    }
  }

  function showRoads() {
    filters.replaceMappedWays(atlas.display(roads));
  }

  function showChoices() {
    get('road-choices').hidden = mode !== 'pick' || !candidates?.roads.length;
    selectedCandidate = previewCandidate = undefined;
    choiceMenu.open = false;
    choiceLabel.textContent = 'Choose a road';
    editChoice.disabled = true;
    choice.replaceChildren();
    if (mode !== 'pick' || !candidates) return;
    for (const road of candidates.roads) {
      const description = roadChoiceLabel(road, candidates.point);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = description;
      button.setAttribute('aria-pressed', 'false');
      const preview = () => {
        previewCandidate = road;
        redraw();
      };
      button.addEventListener('pointerenter', preview);
      button.addEventListener('focus', preview);
      button.addEventListener('click', () => {
        selectedCandidate = road;
        previewCandidate = undefined;
        choiceLabel.textContent = description;
        for (const option of choice.children) option.setAttribute('aria-pressed', String(option === button));
        choiceMenu.open = false;
        editChoice.disabled = false;
        editChoice.focus();
        redraw();
      });
      choice.append(button);
    }
  }

  function needsReview(stretch: RoadStretch): boolean {
    return reviewedLines.get(stretch) !== draft?.line;
  }

  function redraw() {
    exploration.syncHandles(mode === 'rating');
    if (mode === 'rating' && draft) {
      const { from, to, lines, ...rating } = exploration.preview;
      drawing.show(lines, exploration.selecting ? 'stretch' : 'view', undefined, from, to, rating);
      return;
    }
    if (batching) {
      const candidate = previewCandidate ?? selectedCandidate;
      const candidateLines = candidate && candidates && exploration.previewRoadSelection(candidate, candidates.point);
      drawing.show(batch.lines, 'view', undefined, undefined, undefined, { targeting: true, candidateLines: candidateLines || undefined });
      return;
    }
    const stretch = draft?.stretches[stretchIndex];
    const showStretch = mode === 'view' && stretch && !needsReview(stretch);
    const road = (mode === 'pick' ? previewCandidate ?? selectedCandidate : undefined) ?? draft;
    const drawingMode = mode === 'pick' ? (previewCandidate ? 'preview' : 'view')
      : mode === 'rating' || mode === 'batch' ? 'view' : mode;
    const lines = !road ? [] : exploring && mode === 'pick' && candidates
      ? exploration.previewRoadSelection(road, candidates.point) : roadLines(road);
    drawing.show(lines, drawingMode, selectedPoint,
      mode === 'stretch' ? start : showStretch ? stretch.from : undefined,
      showStretch ? stretch.to : undefined);
  }

  function refresh() {
    const shape = mode === 'points' || mode === 'freehand' || mode === 'pan';
    const detailsVisible = mode === 'view' && !!draft;
    const wasHidden = panel.hidden;
    const focused = document.activeElement;
    panel.hidden = !draft && mode !== 'pick' && !batching;
    mapControls.hidden = !panel.hidden;
    panel.dataset.mode = shape ? 'drawing' : mode;
    if (!panel.hidden) {
      get('road-editor-title').textContent = mode === 'pick' ? 'Choose a road'
        : mode === 'batch' ? 'Selected stretches'
        : mode === 'rating' ? wholeRoadDetails(draft!).name || 'Unnamed road'
        : draft?.kind === 'mapped' ? 'Edit road' : draft?.version ? 'Edit added road' : 'Add road';
    }
    get('road-shape-tools').hidden = !shape;
    done.hidden = !shape;
    form.hidden = !detailsVisible;
    explorationPanel.hidden = get('road-exploration-label').hidden = mode !== 'rating' && mode !== 'batch';
    explorationPanel.dataset.selection = mode === 'batch' ? 'multiple' : 'single';
    get('road-batch').hidden = mode !== 'batch';
    get('road-retry').hidden = loaded;
    get('road-cancel-stretch').hidden = mode !== 'stretch';
    get('road-edit-shape').hidden = draft?.kind !== 'added';
    get('road-delete').hidden = draft?.kind !== 'added' || !draft.version;
    get('road-reset').hidden = draft?.kind !== 'mapped' || (!draft.version && !draft.inherited?.length && !draft.stretches.length);
    get('road-remove-point').hidden = mode !== 'points' || selectedPoint === undefined;
    get('road-clear-line').hidden = !draft?.line.length;
    done.disabled = !isRoadLine(draft?.line);
    get<HTMLButtonElement>('road-undo').disabled = !undo.length;
    for (const value of ['points', 'freehand', 'pan'] as const) {
      get(`road-${value}`).setAttribute('aria-pressed', String(mode === value));
    }
    editChoice.textContent = batching ? 'Toggle this stretch' : exploring ? 'Explore selected road' : 'Edit selected road';
    const instructions = mode === 'pick' && candidates && candidates.roads.length > 1 ? 'Preview the roads and choose one.'
      : mode === 'points' ? 'Tap to add points. Drag a blue point to move it.'
      : mode === 'freehand' ? 'Drag along the road. Choose Pan map to move the map between strokes.'
      : mode === 'pan' ? 'Move the map, then choose Points or Freehand to continue drawing.'
      : mode === 'stretch' ? start === undefined ? 'Tap two points on the blue line to give that segment its own details.'
        : 'Tap the end of the segment on the blue line.'
      : mode === 'batch' ? 'Select a road or stretch on the map. Select it again to remove it.'
      : '';
    get('road-instructions').textContent = instructions;
    showChoices();
    if (detailsVisible) showDetails();
    redraw();

    if (wasHidden && !panel.hidden) {
      returnFocus = focused === addRoad ? addRoad : focused === selectMultiple ? selectMultiple : map.getCanvas();
      panel.focus({ preventScroll: true });
    } else if (!wasHidden && panel.hidden) {
      returnFocus?.focus({ preventScroll: true });
    } else if (!panel.hidden && focused && panel.contains(focused) && focused.closest('[hidden]')) {
      panel.focus({ preventScroll: true });
    }
  }

  function showDetails() {
    if (!draft) return;
    const stretch = draft.stretches[stretchIndex];
    const details = stretch?.details ?? draft.details;
    scope.replaceChildren(new Option('Whole road', '-1'));
    draft.stretches.forEach((item, index) => {
      scope.add(new Option(`Segment ${index + 1}${needsReview(item) ? ' · review endpoints' : ''}`, String(index)));
    });
    scope.value = String(stretchIndex);
    scope.disabled = draft.stretches.length === 0;
    get('road-stretch-tools').hidden = !stretch;
    get<HTMLButtonElement>('road-add-stretch').disabled = draft.stretches.length >= maxRoadStretches;
    const whole = wholeRoadDetails(draft);
    const effective = { ...whole, ...stretch?.details };
    name.value = details.name ?? '';
    name.placeholder = (stretch ? whole.name : draft.kind === 'mapped' ? draft.providerDetails.name : undefined) || 'Optional';
    unpaved.checked = effective.surface === 'unpaved';
    closed.checked = effective.closed === true;
    specialized.checked = requiresSpecializedVehicle(effective);
    restricted.checked = effective.publicAccess === 'restricted';
    get('road-save').textContent = draft.kind === 'mapped' ? 'Save' : 'Save road';
  }

  function changeMode(next: Mode) {
    mode = next;
    message('');
    refresh();
  }

  function openRoad(road: Road, point?: Coordinates) {
    exploration.close();
    draft = structuredClone(road);
    startingState = JSON.stringify(draft);
    stretchIndex = -1;
    selectedPoint = undefined;
    candidates = undefined;
    reviewedLines.clear();
    for (const stretch of draft.stretches) reviewedLines.set(stretch, draft.line);
    undo.length = 0;
    if (exploring && point) {
      setRoadHighlight(map);
      exploration.open(road, point);
      changeMode('rating');
      return;
    }
    changeMode(road.line.length ? 'view' : 'points');
    if (road.kind === 'mapped' && road.editConflict) message(road.editConflict);
  }

  function confirmDiscardChanges(): boolean {
    if (batching) return !batch.dirty || window.confirm('Discard unsaved exploration changes?');
    if (exploration.editing) return !exploration.dirty || window.confirm('Discard unsaved exploration changes?');
    return !draft || JSON.stringify(draft) === startingState || window.confirm('Discard unsaved road changes?');
  }

  function dismissPicker() {
    candidates = undefined;
    changeMode(batching ? 'batch' : exploration.editing ? 'rating' : 'view');
  }

  function finish() {
    batching = false;
    exploration.close();
    draft = undefined;
    dismissPicker();
    batch.reset();
  }

  function beginBatch() {
    if (exploration.ratingsVersion === undefined || !confirmDiscardChanges()) return false;
    const seed = exploration.activeTarget();
    exploration.close();
    draft = undefined;
    candidates = undefined;
    batching = true;
    ratingsStatus.hidden = true;
    batch.reset();
    changeMode('batch');
    if (seed) {
      batch.toggle(seed, roadChoiceLabel(seed.road, seed.reference.point));
      if (!seed.drives) {
        void atlasClient.drives(seed.reference, AbortSignal.timeout(22_000))
          .then(drives => batch.updateDrives(seed.reference, drives)).catch(() => undefined);
      }
    }
    return true;
  }

  function updateLine(line: Coordinates[], index?: number, recordUndo = true) {
    if (draft?.kind !== 'added' || busy || JSON.stringify(line) === JSON.stringify(draft.line)) return;
    if (recordUndo) {
      undo.push(draft.line);
      if (undo.length > 30) undo.shift();
    }
    draft.line = line;
    selectedPoint = index;
    message('');
    refresh();
  }

  function chooseStretch(stretch?: RoadStretch) {
    choosingFor = stretch;
    start = undefined;
    changeMode('stretch');
  }

  function selectEndpoint(event: MapMouseEvent) {
    if (!draft) return;
    const path = positionRoadLines(roadLines(draft));
    const fraction = snapRoadEndpoint(map, event, path);
    if (fraction === undefined) {
      message('Tap closer to the blue road line.');
      return;
    }
    if (start === undefined) {
      start = fraction;
      message('');
      refresh();
      return;
    }
    if (Math.abs(fraction - start) * path.length < 0.5) {
      message('Choose a different point for the end of the segment.');
      return;
    }
    const from = Math.min(start, fraction);
    const to = Math.max(start, fraction);
    if (!isContinuousRoadLine(path.section(from, to))) {
      message('Choose endpoints on a continuous part of the road.');
      return;
    }
    if (choosingFor) {
      Object.assign(choosingFor, { from, to });
      reviewedLines.set(choosingFor, draft.line);
    } else {
      const stretch = { from, to, details: {} };
      draft.stretches.push(stretch);
      reviewedLines.set(stretch, draft.line);
      stretchIndex = draft.stretches.length - 1;
    }
    changeMode('view');
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    controls.disabled = close.disabled = true;
    try {
      await action();
    } catch (error) {
      message(error instanceof Error ? error.message : 'The shared atlas request failed.');
    } finally {
      busy = false;
      controls.disabled = close.disabled = false;
    }
  }

  async function load() {
    await run(async () => {
      roads = await atlasClient.list();
      loaded = true;
      showRoads();
      refresh();
    });
  }

  function replaceSaved(road: Road) {
    roads = [...roads.filter(item => item.id !== road.id), road];
    showRoads();
    finish();
  }

  addRoad.addEventListener('click', () => {
    if (!busy && confirmDiscardChanges()) {
      openRoad({ id: newAtlasId(), kind: 'added', version: 0, line: [], details: {}, stretches: [] });
    }
  });
  selectMultiple.addEventListener('click', () => {
    if (!busy && !loadingRatings) beginBatch();
  });
  close.addEventListener('click', () => {
    if (busy) return;
    if (mode === 'pick') dismissPicker();
    else if (confirmDiscardChanges()) finish();
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    if (choiceMenu.open) {
      choiceMenu.open = false;
      choiceLabel.focus({ preventScroll: true });
    } else {
      close.click();
    }
  });
  get('road-retry').addEventListener('click', () => void load());
  for (const value of ['points', 'freehand', 'pan'] as const) {
    get(`road-${value}`).addEventListener('click', () => changeMode(value));
  }
  get('road-undo').addEventListener('click', () => {
    const previous = undo.pop();
    if (previous) updateLine(previous, undefined, false);
  });
  get('road-clear-line').addEventListener('click', () => updateLine([]));
  get('road-remove-point').addEventListener('click', () => {
    if (draft && selectedPoint !== undefined) updateLine(draft.line.filter((_, index) => index !== selectedPoint));
  });
  done.addEventListener('click', () => {
    if (draft && isRoadLine(draft.line)) {
      changeMode('view');
      if (draft.stretches.some(needsReview)) message('Review the affected segment endpoints before saving.');
    }
  });
  get('road-edit-shape').addEventListener('click', () => changeMode('points'));
  scope.addEventListener('change', () => {
    stretchIndex = Number(scope.value);
    showDetails();
    redraw();
  });
  get('road-add-stretch').addEventListener('click', () => chooseStretch());
  get('road-change-stretch').addEventListener('click', () => chooseStretch(draft?.stretches[stretchIndex]));
  get('road-cancel-stretch').addEventListener('click', () => changeMode('view'));
  get('road-remove-stretch').addEventListener('click', () => {
    const removed = draft?.stretches.splice(stretchIndex, 1)[0];
    if (removed) reviewedLines.delete(removed);
    stretchIndex = -1;
    refresh();
  });

  function activeDetails() {
    return draft?.stretches[stretchIndex]?.details ?? draft?.details;
  }

  name.addEventListener('input', () => {
    const details = activeDetails();
    if (!details) return;
    const value = name.value.trim();
    if (value) details.name = value;
    else delete details.name;
  });

  form.addEventListener('change', ({ target }) => {
    const details = activeDetails();
    if (!details) return;
    if (target === unpaved) details.surface = unpaved.checked ? 'unpaved' : 'paved';
    if (target === closed) details.closed = closed.checked;
    if (target === specialized) details.passengerCars = specialized.checked ? 'unsuitable' : 'suitable';
    if (target === restricted) details.publicAccess = restricted.checked ? 'restricted' : 'public';
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!draft) return;
    const road = draft;
    const stretches = road.stretches.filter(stretch => hasDetails(stretch.details));
    if (stretches.some(needsReview)) {
      message('Review the affected segment endpoints before saving.');
      return;
    }
    void run(async () => {
      message('Saving…');
      replaceSaved(await atlasClient.save(road, { details: road.details, stretches }));
    });
  });
  get('road-delete').addEventListener('click', () => {
    if (draft?.kind !== 'added' || !draft.version || !window.confirm('Delete this road and any ratings on it from your atlas?')) return;
    const road = draft;
    void run(async () => {
      await atlasClient.remove(road);
      roads = roads.filter(item => item.id !== road.id);
      showRoads();
      finish();
    });
  });
  get('road-reset').addEventListener('click', () => {
    if (draft?.kind !== 'mapped' || !window.confirm('Reset all your changes to this road?')) return;
    const road = draft;
    void run(async () => replaceSaved(await atlasClient.save(road, { details: {}, stretches: [] }, true)));
  });
  function clearRoadPreview() {
    if (!previewCandidate) return;
    previewCandidate = undefined;
    redraw();
  }
  choiceMenu.addEventListener('toggle', () => {
    if (!choiceMenu.open) clearRoadPreview();
  });
  choice.addEventListener('pointerleave', clearRoadPreview);
  choice.addEventListener('focusout', event => {
    if (!choice.contains(event.relatedTarget as Node | null)) clearRoadPreview();
  });
  editChoice.addEventListener('click', () => {
    if (!selectedCandidate || !candidates) return;
    const road = selectedCandidate;
    const { point } = candidates;
    if (batching) void run(() => toggleBatchRoad(road, point));
    else switchRoad(road, point);
  });

  function switchRoad(road: Road, point: Coordinates) {
    if (!exploring && road.id === draft?.id) dismissPicker();
    else if (confirmDiscardChanges()) openRoad(road, point);
    else message('');
  }

  async function toggleBatchRoad(road: Road, point: Coordinates) {
    dismissPicker();
    message('Checking road stretch…');
    const target = await exploration.targetAt(road, point);
    if (target) batch.toggle(target, roadChoiceLabel(road, point));
    else message('No selectable stretch found at this point.');
  }

  async function selectHits(hits: Road[], point: Coordinates) {
    hits = [...new Map(hits.map(road => [road.id, road])).values()];
    if (hits.length === 1) {
      if (batching) await toggleBatchRoad(hits[0], point);
      else switchRoad(hits[0], point);
      return;
    }
    if (hits.length === 0 && (draft || batching)) {
      dismissPicker();
      message('No editable road found at this point.');
      return;
    }
    candidates = { roads: hits, point };
    changeMode('pick');
    if (!hits.length) message('No editable road found at this point.');
  }

  function handleMapClick(event: MapMouseEvent) {
    if (event.defaultPrevented || busy || loadingRatings) return;
    if (mode === 'points') return drawing.addPoint(event);
    if (mode === 'stretch') return selectEndpoint(event);
    if (mode === 'freehand' || mode === 'pan') return;
    if (exploring && !batching && event.originalEvent.shiftKey && !exploration.selecting) {
      if (!beginBatch()) return;
    }
    if (mode === 'rating' && exploration.handleMapClick(event)) return;
    const { x, y } = event.point;
    const area: [[number, number], [number, number]] = [[x - 8, y - 8], [x + 8, y + 8]];
    const point = event.lngLat.wrap().toArray();
    const ratedIds = exploring ? [...new Set(map.queryRenderedFeatures(area, { layers: [atlas.ratingLineId] })
      .map(feature => String(feature.properties.roadId)))] : [];
    const getRatedHits = () => Promise.all(ratedIds.slice(0, maxRatedRoadHits)
      .map(id => roads.find(road => road.id === id) ?? atlasClient.get(id, point)));
    if (ratedIds.length) {
      const zoom = map.getZoom();
      if (zoom < 10 || (ratedIds.length > maxRatedRoadHits && zoom < map.getMaxZoom())) {
        map.easeTo({ center: point, zoom: Math.min(map.getMaxZoom(), Math.max(10, zoom + 2)) });
        return;
      }
      if (!batching) {
        void run(async () => {
          message('Loading rated road…');
          await selectHits(await getRatedHits(), point);
        });
        return;
      }
    }
    const atlasIds = new Set(map.queryRenderedFeatures(area, { layers: [atlas.lineId] })
      .map(feature => feature.properties.roadId));
    const saved = roads.filter(road => atlasIds.has(road.id));
    const known = saved.filter(road => road.kind === 'added' || road.pieces);
    const knownWays = new Set(known.flatMap(road => road.kind === 'mapped' ? roadWayIds(road) : []));
    const metresPerPixel = geographicDistance(point, map.unproject([x + 1, y]).wrap().toArray());
    const { wayIds, probes } = filters.waysAt(area, point, 12 * metresPerPixel);
    if (!wayIds.size && !probes.length && known.length === saved.length) {
      if ((known.length || ratedIds.length) && batching) {
        void run(async () => selectHits([...await getRatedHits(), ...known], point));
      }
      else if (known.length) void selectHits(known, point);
      else if (mode === 'pick') dismissPicker();
      return;
    }
    if (!draft && !batching) {
      candidates = { roads: known, point };
      changeMode('pick');
    }
    void run(async () => {
      message('Loading mapped road…');
      const [defaultRoads, ratedRoads] = await Promise.all([
        wayIds.size || probes.length
          ? atlasClient.nearby(point, [...wayIds].slice(0, 32), probes.map(hit => hit.point)) : [],
        getRatedHits(),
      ]);
      const probeTolerance = Math.max(12, Math.min(60, 5 * metresPerPixel));
      const hits = defaultRoads.filter(road => {
        if (atlasIds.has(road.id)) return false;
        const line = positionLine(road.line);
        return wayIds.has(road.wayId) ? line.project(point).distance <= Math.min(100, 18 * metresPerPixel)
          : probes.some(hit => hit.roadClass === road.roadClass && line.project(hit.point).distance <= probeTolerance);
      });
      const ids = [...new Set([...saved, ...hits].flatMap(road => road.kind === 'mapped' && !road.pieces
        && !knownWays.has(road.wayId) ? [road.wayId] : []))].slice(0, 32);
      const resolved = ids.length ? await atlasClient.resolve(point, ids) : [];
      await selectHits([...ratedRoads, ...known, ...resolved.map(({ road }) => road)], point);
    });
  }

  map.on('click', handleMapClick);
  let draggedZoomBox = false;
  map.on('boxzoomstart', () => { draggedZoomBox = true; });
  map.on('boxzoomend', () => { draggedZoomBox = false; });
  map.on('boxzoomcancel', ({ originalEvent }) => {
    // MapLibre consumes a Shift-click when its zoom box never starts moving.
    const clicked = !draggedZoomBox && originalEvent instanceof MouseEvent && originalEvent.shiftKey;
    draggedZoomBox = false;
    if (exploring && clicked && !exploration.selecting && get('personal-place-panel').hidden) {
      handleMapClick(new MapMouseEvent('click', map, originalEvent));
    }
  });

  void load();
  return { setExploration };
}
