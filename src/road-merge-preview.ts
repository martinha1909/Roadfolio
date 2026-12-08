import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, JumpToOptions, Map as MapLibreMap } from 'maplibre-gl';
import { positionLine, type Coordinates } from './geography';
import { roadShapeFromLines } from './road-highlight';
import { planRoadMerge, type IncomingRoad, type RoadMergeDecision } from './road-merge';
import { roadColors } from './road-style';
import { roadLines, type Road } from './road';

const sourceId = 'roadfolio-merge-preview';
const layers = [`${sourceId}-casing`, `${sourceId}-roads`, `${sourceId}-conflicts`, `${sourceId}-labels`];
const colors = { existing: '#66717A', addition: '#19764A', 'existing-conflict': '#1C559C', conflict: '#A65A0A' };
type PreviewProperties = {
  kind?: keyof typeof colors; label?: string; roadId?: string; focused?: boolean; muted?: boolean; conflictId?: string;
};
type ConflictResolution = { kind: 'match'; roadId: string } | { kind: 'add' } | { kind: 'exclude' };
type Conflict = {
  decision: Extract<RoadMergeDecision, { status: 'conflict' }>;
  label: string;
  candidates: Road[];
  continuation?: Coordinates[];
};
type ReviewFocus = { conflict: Conflict; choice?: ConflictResolution; hoveredRoadId?: string };

function samplePlan() {
  const duplicate: Coordinates[] = [[-76.092, 46.5048], [-76.0905, 46.505], [-76.088, 46.5048]];
  const original: Coordinates[] = [[-76.092, 46.5035], [-76.089, 46.5035]];
  const extension: Coordinates[] = [original[0], [-76.086, 46.5035]];
  const straight: Coordinates[] = [[-76.092, 46.5024], [-76.086, 46.5024]];
  const slanted: Coordinates[] = [[-76.0915, 46.50135], [-76.0865, 46.5011]];
  const bent: Coordinates[] = [[-76.092, 46.5000], [-76.089, 46.50023], [-76.086, 46.50008]];
  // This fixture has a known continuation so the mock can show the effect of a partial match.
  const continuation: Coordinates[] = [[-76.0854, 46.50018], [-76.0848, 46.5004]];
  const added: Coordinates[] = [[-76.091, 46.4989], [-76.089, 46.49865], [-76.087, 46.49885]];
  const offsetRoad = (line: Coordinates[], offset: number) => line.map(([lon, lat]): Coordinates => [lon, lat + offset]);
  const reference: { line: Coordinates[]; name: string }[] = [
    { line: duplicate, name: 'Existing duplicate' },
    { line: original, name: 'Existing approach' },
    { line: offsetRoad(straight, 0.00010), name: 'North road' },
    { line: offsetRoad(straight, -0.00010), name: 'South road' },
    { line: offsetRoad(slanted, 0.00010), name: 'Hillside road' },
    { line: offsetRoad(bent, 0.00010), name: 'Upper bend' },
    { line: offsetRoad(bent, -0.00010), name: 'Lower bend' },
  ];
  const existing: Road[] = reference.map(({ line, name }, index) => ({
    id: `sample-existing-${index}`, kind: 'added', version: 0, line, details: { name }, stretches: [],
  }));
  const incoming = [
    { id: 'duplicate', line: [...duplicate].reverse() },
    { id: 'extension', line: extension },
    { id: 'parallel', line: straight },
    { id: 'hillside', line: slanted },
    { id: 'bend', line: [...bent, ...continuation] },
    { id: 'new', line: added },
    { id: 'unreadable', line: null },
  ] satisfies IncomingRoad[];
  const decisions = planRoadMerge(incoming, existing);
  const conflicts: Conflict[] = decisions.filter(decision => decision.status === 'conflict').map((decision, index) => ({
    decision, label: `Conflict ${index + 1}`,
    candidates: existing.filter(road => decision.candidateRoadIds.includes(road.id)),
    continuation: decision.incomingId === 'bend' ? continuation : undefined,
  }));
  return {
    existing, incoming, decisions, conflicts,
    bounds: roadShapeFromLines([...existing.flatMap(roadLines), ...incoming.flatMap(({ line }) => line ? [line] : [])]).bounds,
  };
}

function previewData(sample: ReturnType<typeof samplePlan>, resolutions: ReadonlyMap<string, ConflictResolution>,
  review?: ReviewFocus): FeatureCollection<LineString | Point, PreviewProperties> {
  const features: Feature<LineString | Point, PreviewProperties>[] = [];

  for (const road of sample.existing) {
    const conflict = review
      ? (review.conflict.candidates.includes(road) ? review.conflict : undefined)
      : sample.conflicts.find(({ decision }) => decision.candidateRoadIds.includes(road.id)
        && !resolutions.has(decision.incomingId));
    const focusId = review?.hoveredRoadId ?? (review?.choice?.kind === 'match' ? review.choice.roadId : undefined);
    for (const coordinates of roadLines(road)) {
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates },
        properties: { kind: conflict ? 'existing-conflict' : 'existing', roadId: road.id,
          focused: review && road.id === focusId, muted: review && (!conflict || (!!focusId && road.id !== focusId)),
          conflictId: conflict?.decision.incomingId } });
    }
  }
  for (const [index, decision] of sample.decisions.entries()) {
    if (decision.status === 'invalid') continue;
    const inFocus = review?.conflict.decision === decision;
    const muted = !!review && !inFocus;
    let labelAt = sample.incoming[index].line!;
    let label = 'Duplicate';
    let conflictId: string | undefined;
    if (decision.status === 'conflict') {
      const conflict = sample.conflicts.find(item => item.decision === decision)!;
      conflictId = decision.incomingId;
      const choice = inFocus ? review.choice : resolutions.get(conflictId);
      label = conflict.label;
      if (choice?.kind === 'match') {
        const road = conflict.candidates.find(road => road.id === choice.roadId)!;
        labelAt = road.line;
        label += conflict.continuation ? ' · Matched + extension' : ' · Matched';
        if (conflict.continuation) {
          const coordinates = [road.line.at(-1)!, ...conflict.continuation];
          features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates },
            properties: { kind: 'addition', conflictId, muted } });
        }
      } else if (choice?.kind === 'add') {
        label += ' · Separate road';
      } else if (choice?.kind === 'exclude') {
        label += ' · Excluded';
      }
      if (!choice || choice.kind === 'add' || inFocus) {
        // Retain a faint source trace while comparing a proposed match or exclusion.
        const sourceTrace = !!choice && choice.kind !== 'add';
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: decision.line },
          properties: { kind: choice?.kind === 'add' ? 'addition' : 'conflict', conflictId,
            muted: muted || sourceTrace } });
      }
    } else if (decision.status !== 'duplicate') {
      for (const coordinates of decision.additions) {
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind: 'addition', muted } });
      }
      labelAt = decision.additions[0];
      label = decision.status === 'extend' ? 'Extension' : 'New road';
    }
    if (!review) {
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: positionLine(labelAt).pointAt(0.5) },
        properties: { label, conflictId } });
    }
  }

  return { type: 'FeatureCollection', features };
}

export function initMergePreview(controls: HTMLElement, map: MapLibreMap): void {
  const open = controls.querySelector<HTMLButtonElement>('#merge-preview-open')!;
  const panel = controls.querySelector<HTMLElement>('#merge-preview')!;
  const close = panel.querySelector<HTMLButtonElement>('#merge-preview-close')!;
  const toolbar = controls.querySelector<HTMLElement>('.map-toolbar')!;
  const layersToggle = controls.querySelector<HTMLButtonElement>('#layers-toggle')!;
  const layersClose = controls.querySelector<HTMLButtonElement>('#layers-close')!;
  const overview = panel.querySelector<HTMLElement>('#merge-preview-overview')!;
  const review = panel.querySelector<HTMLElement>('#merge-review')!;
  const reviewTitle = panel.querySelector<HTMLElement>('#merge-review-title')!;
  const reviewList = panel.querySelector<HTMLElement>('#merge-review-list')!;
  const summary = panel.querySelector<HTMLElement>('#merge-review-summary')!;
  const outcomes = panel.querySelector<HTMLElement>('#merge-outcomes')!;
  const outcomePreview = panel.querySelector<HTMLElement>('#merge-outcome-preview')!;
  const confirm = panel.querySelector<HTMLButtonElement>('#merge-review-confirm')!;
  const simulate = panel.querySelector<HTMLButtonElement>('#merge-simulate')!;
  const result = panel.querySelector<HTMLElement>('#merge-result')!;
  const sample = samplePlan();
  const resolutions = new Map<string, ConflictResolution>();
  const counts = { duplicate: 0, extend: 0, add: 0, conflict: 0, invalid: 0 };
  for (const decision of sample.decisions) counts[decision.status]++;
  let returnView: JumpToOptions | undefined;
  let focus: ReviewFocus | undefined;

  for (const [kind, color] of Object.entries(colors)) {
    panel.querySelector<HTMLElement>(`.merge-swatch.${kind}`)!.style.setProperty('--merge-color', color);
  }
  panel.querySelector('#merge-duplicates')!.textContent = String(counts.duplicate);
  panel.querySelector('#merge-extensions')!.textContent = String(counts.extend);
  panel.querySelector('#merge-new-roads')!.textContent = String(counts.add);
  panel.querySelector('#merge-conflicts')!.textContent = String(counts.conflict);
  const unreadable = panel.querySelector<HTMLElement>('#merge-unreadable')!;
  unreadable.hidden = !counts.invalid;
  unreadable.textContent = `Unreadable entries · ${counts.invalid}`;

  function redraw(): void {
    map.getSource<GeoJSONSource>(sourceId)?.setData(previewData(sample, resolutions, focus));
  }

  function frame(bounds: typeof sample.bounds): void {
    const viewport = map.getContainer().getBoundingClientRect();
    const panelBounds = panel.getBoundingClientRect();
    const padding = panelBounds.width < viewport.width * 0.6
      ? { top: 112, bottom: 55, left: Math.ceil(panelBounds.right - viewport.left + 25), right: 48 }
      : { top: Math.min(125, Math.round(viewport.height * 0.23)),
        bottom: Math.min(Math.round(viewport.height * 0.72), Math.ceil(viewport.bottom - panelBounds.top + 16)),
        left: 30, right: 30,
    };
    map.fitBounds(bounds, { padding, maxZoom: 16.3, duration: 450 });
  }

  function chooseOutcome(choice?: ConflictResolution): void {
    if (!focus) return;
    focus.choice = choice;
    focus.hoveredRoadId = undefined;
    confirm.disabled = !choice;
    const value = choice?.kind === 'match' ? choice.roadId : choice?.kind;
    for (const radio of outcomes.querySelectorAll('input')) radio.checked = radio.value === value;

    const { candidates, continuation } = focus.conflict;
    switch (choice?.kind) {
      case 'match': {
        const road = candidates.find(road => road.id === choice.roadId)!;
        outcomePreview.textContent = continuation
          ? `Keep ${road.details.name} and add the green extension.`
          : `Keep ${road.details.name} with its current path, details and history.`;
        break;
      }
      case 'add':
        outcomePreview.textContent = 'The green line becomes a new road. Existing roads stay as they are.';
        break;
      case 'exclude':
        outcomePreview.textContent = 'Leave the incoming road out of this import.';
        break;
      default:
        outcomePreview.textContent = 'Compare the dashed incoming road with the blue roads on the map.';
    }
    redraw();
  }

  function openReview(conflict: Conflict): void {
    if (focus?.conflict === conflict) return;
    focus = { conflict };
    overview.hidden = true;
    result.hidden = true;
    review.hidden = false;
    reviewTitle.textContent = `${conflict.label} of ${counts.conflict}`;
    const choices: { label: string; resolution: ConflictResolution }[] = [
      ...conflict.candidates.map(road => ({
        label: `Match with ${road.details.name}`,
        resolution: { kind: 'match' as const, roadId: road.id },
      })),
      { label: 'Keep as a separate road', resolution: { kind: 'add' } },
      { label: 'Exclude from this import', resolution: { kind: 'exclude' } },
    ];
    outcomes.replaceChildren();
    for (const { label, resolution } of choices) {
      const option = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'merge-outcome';
      radio.value = resolution.kind === 'match' ? resolution.roadId : resolution.kind;
      option.className = 'merge-outcome';
      option.append(radio, label);
      radio.addEventListener('change', () => chooseOutcome(resolution));
      if (resolution.kind === 'match') {
        option.addEventListener('pointerenter', event => {
          if (event.pointerType !== 'mouse' || focus?.conflict !== conflict) return;
          focus.hoveredRoadId = resolution.roadId;
          redraw();
        });
        option.addEventListener('pointerleave', () => {
          if (focus?.conflict !== conflict || !focus.hoveredRoadId) return;
          focus.hoveredRoadId = undefined;
          redraw();
        });
      }
      outcomes.append(option);
    }
    chooseOutcome(resolutions.get(conflict.decision.incomingId));
    panel.scrollTop = 0;
    reviewTitle.focus({ preventScroll: true });
    frame(roadShapeFromLines([conflict.decision.line, ...conflict.candidates.flatMap(roadLines)]).bounds);
  }

  const reviewItems = sample.conflicts.map(conflict => {
    const button = document.createElement('button');
    const label = document.createElement('span');
    const status = document.createElement('span');
    button.type = 'button';
    button.className = 'tool-button merge-review-item';
    button.setAttribute('aria-controls', 'merge-review');
    label.textContent = conflict.label;
    status.className = 'merge-review-status';
    button.append(label, status);
    button.addEventListener('click', () => openReview(conflict));
    reviewList.append(button);
    return { conflict, button, status };
  });

  function showOverview(returnTo?: HTMLElement): void {
    focus = undefined;
    review.hidden = true;
    result.hidden = true;
    overview.hidden = false;
    const excluded = [...resolutions.values()].filter(choice => choice.kind === 'exclude').length;
    summary.textContent = `${resolutions.size} of ${counts.conflict} resolved${excluded ? ` · ${excluded} excluded` : ''}`;
    simulate.disabled = resolutions.size < counts.conflict;
    for (const { conflict, status } of reviewItems) {
      const choice = resolutions.get(conflict.decision.incomingId);
      switch (choice?.kind) {
        case 'match':
          status.textContent = `Matched to ${conflict.candidates.find(road => road.id === choice.roadId)!.details.name}`
            + (conflict.continuation ? ' + extension' : '');
          break;
        case 'add': status.textContent = 'Separate road'; break;
        case 'exclude': status.textContent = 'Excluded'; break;
        default: status.textContent = 'Needs review';
      }
    }
    panel.scrollTop = 0;
    redraw();
    frame(sample.bounds);
    returnTo?.focus();
  }

  function backToOverview(): void {
    const row = reviewItems.find(({ conflict }) => conflict === focus?.conflict);
    showOverview(row?.button ?? simulate);
  }

  confirm.addEventListener('click', () => {
    if (!focus?.choice) return;
    const { conflict, choice } = focus;
    resolutions.set(conflict.decision.incomingId, choice);
    const nextIndex = sample.conflicts.indexOf(conflict) + 1;
    const next = [...sample.conflicts.slice(nextIndex), ...sample.conflicts.slice(0, nextIndex)]
      .find(({ decision }) => !resolutions.has(decision.incomingId));
    if (next) openReview(next);
    else backToOverview();
  });
  panel.querySelector('#merge-review-back')!.addEventListener('click', backToOverview);
  panel.querySelector('#merge-result-back')!.addEventListener('click', backToOverview);

  simulate.addEventListener('click', () => {
    if (resolutions.size < counts.conflict) return;
    const choices = [...resolutions.values()];
    const added = counts.add + choices.filter(choice => choice.kind === 'add').length;
    const extensions = counts.extend + sample.conflicts.filter(({ continuation, decision }) =>
      continuation && resolutions.get(decision.incomingId)?.kind === 'match').length;
    const matched = choices.filter(choice => choice.kind === 'match').length;
    const excluded = choices.filter(choice => choice.kind === 'exclude').length;
    result.querySelector('#merge-result-additions')!.textContent = String(added);
    result.querySelector('#merge-result-extensions')!.textContent = String(extensions);
    result.querySelector('#merge-result-matches')!.textContent = String(matched);
    result.querySelector('#merge-result-excluded')!.textContent = String(excluded);
    overview.hidden = true;
    result.hidden = false;
    panel.scrollTop = 0;
    frame(sample.bounds);
    result.querySelector<HTMLElement>('#merge-result-title')!.focus({ preventScroll: true });
  });

  open.addEventListener('click', () => {
    if (!panel.hidden) return;
    resolutions.clear();
    returnView = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
    layersClose.click();
    toolbar.hidden = true;
    panel.hidden = false;
    close.focus({ preventScroll: true });

    map.addSource(sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const lineLayout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    const opacity: ExpressionSpecification = ['case', ['==', ['get', 'muted'], true], 0.24, 1];
    map.addLayer({
      id: layers[0], type: 'line', source: sourceId, layout: lineLayout,
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': roadColors.paved.casing, 'line-width': ['case', ['==', ['get', 'focused'], true], 9, 6],
        'line-opacity': opacity },
    });
    map.addLayer({
      id: layers[1], type: 'line', source: sourceId, layout: lineLayout,
      filter: ['in', ['get', 'kind'], ['literal', ['existing', 'existing-conflict', 'addition']]],
      paint: {
        'line-color': ['match', ['get', 'kind'],
          'existing-conflict', colors['existing-conflict'], 'addition', colors.addition, colors.existing],
        'line-width': ['case', ['==', ['get', 'focused'], true], 6, 3.5],
        'line-opacity': opacity,
      },
    });
    map.addLayer({
      id: layers[2], type: 'line', source: sourceId, layout: lineLayout,
      filter: ['==', ['get', 'kind'], 'conflict'],
      paint: { 'line-color': colors.conflict, 'line-width': 3.5, 'line-dasharray': [2, 1.5], 'line-opacity': opacity },
    });
    map.addLayer({
      id: layers[3], type: 'symbol', source: sourceId,
      filter: ['==', ['geometry-type'], 'Point'],
      layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12,
        'text-anchor': 'bottom', 'text-offset': [0, -0.9],
      },
      paint: { 'text-color': '#253746', 'text-halo-width': 1.5, 'text-halo-color': roadColors.paved.casing },
    });
    showOverview();
  });

  map.on('click', event => {
    if (panel.hidden || !result.hidden) return;
    const { x, y } = event.point;
    const labels = map.queryRenderedFeatures(event.point, { layers: [layers[3]] });
    const labelled = sample.conflicts.find(conflict => labels.some(feature =>
      feature.properties.conflictId === conflict.decision.incomingId));
    if (labelled) return openReview(labelled);

    const hits = map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: [layers[1], layers[2]] });
    const point = event.lngLat.wrap().toArray();
    let nearest: { conflict: Conflict; candidateId?: string; distance: number } | undefined;
    for (const hit of hits) {
      const conflict = sample.conflicts.find(item => item.decision.incomingId === hit.properties.conflictId);
      if (!conflict || (focus && conflict !== focus.conflict)) continue;
      const road = conflict.candidates.find(item => item.id === hit.properties.roadId);
      const { distance } = positionLine(road?.line ?? conflict.decision.line).project(point);
      if (!nearest || distance < nearest.distance) nearest = { conflict, candidateId: road?.id, distance };
    }
    if (!nearest) return;
    openReview(nearest.conflict);
    if (nearest.candidateId) chooseOutcome({ kind: 'match', roadId: nearest.candidateId });
  });

  function closePreview(): void {
    if (panel.hidden) return;
    for (const layer of [...layers].reverse()) map.removeLayer(layer);
    map.removeSource(sourceId);
    panel.hidden = true;
    toolbar.hidden = false;
    layersToggle.focus({ preventScroll: true });
    map.easeTo({ ...returnView, duration: 450 });
  }

  close.addEventListener('click', closePreview);
  document.addEventListener('keydown', event => {
    if (panel.hidden || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    if (overview.hidden) backToOverview();
    else closePreview();
  });
}
