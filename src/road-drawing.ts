import { Marker, type ExpressionSpecification, type GeoJSONSource, type Map, type MapMouseEvent } from 'maplibre-gl';
import type { Feature, Point as GeoPoint, LineString } from 'geojson';
import { positionLine, positionRoadLines, type Coordinates } from './geography';
import { maxRoadPoints } from './road';
import type { RoadRange } from './road-selection';
import { mapSelection } from './road-style';

export type DrawingMode = 'points' | 'freehand' | 'pan' | 'stretch' | 'view';
type RatingPreview = { color?: string; path?: ReturnType<typeof positionRoadLines>; splitPoints?: readonly number[]; paired?: RoadRange;
  routeRanges?: RoadRange[]; targeting?: boolean; candidateLines?: Coordinates[][] };
const sourceId = 'roadfolio-road-draft';

export function snapRoadEndpoint(
  map: Map, event: MapMouseEvent, path: ReturnType<typeof positionRoadLines>,
): number | undefined {
  const { fraction, point: location } = path.project(event.lngLat.wrap().toArray());
  const point = map.project(location);
  const worldWidth = 512 * (2 ** map.getZoom());
  const dx = ((point.x - event.point.x + 1.5 * worldWidth) % worldWidth) - worldWidth / 2;
  return Math.hypot(dx, point.y - event.point.y) <= 24 ? fraction : undefined;
}

export function initRoadDrawing(
  map: Map,
  onLine: (line: Coordinates[], selected?: number) => void,
  onVertex: (index: number) => void,
  onMessage: (message: string) => void,
) {
  map.addSource(sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const lineColor: ExpressionSpecification = ['match', ['get', 'part'],
    'stretch', '#E69A39', 'rating-road', '#6B7C91',
    'rating-range', ['coalesce', ['get', 'ratingColor'], mapSelection.line],
    mapSelection.line];
  for (const [id, outset] of [[`${sourceId}-casing`, 2], [sourceId, 0]] as const) {
    map.addLayer({
      id, source: sourceId, type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round',
        'line-sort-key': ['case', ['==', ['get', 'part'], 'rating-range'], 1, 0] },
      paint: {
        'line-color': outset ? ['case', ['all', ['==', ['get', 'part'], 'rating-range'], ['has', 'ratingColor']],
          mapSelection.text, mapSelection.casing] : lineColor,
        'line-width': ['match', ['get', 'part'], 'stretch', 8 + outset, 'rating-range', 6 + 2 * outset,
          'preview', 3 + outset, 'rating-road', 3 + outset, 4 + outset],
        'line-opacity': ['match', ['get', 'part'], 'preview', outset ? 0.85 : 0.68, 'rating-road', 0.64, 1],
      },
    });
  }
  map.addLayer({
    id: `${sourceId}-points`, source: sourceId, type: 'circle',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-color': ['match', ['get', 'part'], 'split-point', mapSelection.text, lineColor],
      'circle-radius': ['match', ['get', 'part'], 'split-point', 4, 6],
      'circle-stroke-color': mapSelection.casing,
      'circle-stroke-width': 2,
    },
  });

  const canvas = map.getCanvasContainer();
  let mode: DrawingMode = 'view';
  let line: Coordinates[] = [];
  let markers: Marker[] = [];
  let restorePan = false;
  let restoreTouchZoom = false;
  let restoreDoubleClick = false;
  let stroke: { id: number; points: Coordinates[]; x: number; y: number } | undefined;
  let ignoreClickUntil = 0;

  function render(lines: Coordinates[][], start?: number, end?: number, preview = false, rating?: RatingPreview) {
    const features: Feature<LineString | GeoPoint>[] = [];
    const roadPart = preview ? 'preview' : rating ? (rating.targeting ? 'rating-target' : 'rating-road') : undefined;
    for (const points of lines) {
      if (points.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: points },
        properties: roadPart ? { part: roadPart } : {} });
      else if (points.length) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: points[0] }, properties: {} });
    }
    for (const coordinates of rating?.candidateLines ?? []) {
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { part: 'preview' } });
    }
    if (rating?.path && rating.splitPoints) {
      for (const fraction of rating.splitPoints) {
        features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: rating.path.pointAt(fraction) },
          properties: { part: 'split-point' } });
      }
    }
    if (start !== undefined) {
      const path = rating?.path ?? positionRoadLines(lines);
      if (end !== undefined) {
        const ranges = rating?.routeRanges ?? [{ from: start, to: end }, ...(rating?.paired ? [rating.paired] : [])];
        const selected = ranges.flatMap(range => path.section(range.from, range.to));
        for (const coordinates of selected) {
          features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates },
            properties: rating ? { part: 'rating-range', ratingColor: rating.color } : { part: 'stretch' } });
        }
      }
      if (!rating) {
        for (const [index, fraction] of (end === undefined ? [start] : [start, end]).entries()) {
          features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: path.pointAt(fraction, index === 1) },
            properties: { part: 'stretch' } });
        }
      }
    }
    map.getSource<GeoJSONSource>(sourceId)?.setData({ type: 'FeatureCollection', features });
  }

  function setMode(next: DrawingMode) {
    if (mode === next) return;
    if (mode === 'freehand') {
      if (restorePan) map.dragPan.enable();
      if (restoreTouchZoom) map.touchZoomRotate.enable();
    }
    if (mode === 'points' && restoreDoubleClick) map.doubleClickZoom.enable();
    mode = next;
    if (mode === 'freehand') {
      restorePan = map.dragPan.isEnabled();
      restoreTouchZoom = map.touchZoomRotate.isEnabled();
      map.dragPan.disable();
      map.touchZoomRotate.disable();
    }
    if (mode === 'points') {
      restoreDoubleClick = map.doubleClickZoom.isEnabled();
      map.doubleClickZoom.disable();
    }
    canvas.classList.toggle('road-freehand', mode === 'freehand');
    map.getCanvas().style.cursor = mode === 'points' || mode === 'freehand' || mode === 'stretch' ? 'crosshair' : '';
  }

  function coordinate(event: PointerEvent): Coordinates {
    const { left, top } = canvas.getBoundingClientRect();
    return map.unproject([event.clientX - left, event.clientY - top]).wrap().toArray();
  }

  canvas.addEventListener('pointerdown', event => {
    if (mode !== 'freehand' || event.target !== map.getCanvas() || event.button !== 0 || stroke) return;
    event.preventDefault();
    const start = coordinate(event);
    if (line.length && map.project(start).dist(map.project(line.at(-1)!)) > 22) {
      onMessage('Start at the end of the line to continue it, or choose Clear line.');
      return;
    }
    stroke = { id: event.pointerId, points: [...line, ...(line.length ? [] : [start])],
      x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    onMessage('');
    render([stroke.points]);
  });

  canvas.addEventListener('pointermove', event => {
    if (stroke?.id !== event.pointerId || stroke.points.length >= maxRoadPoints) return;
    if (Math.hypot(event.clientX - stroke.x, event.clientY - stroke.y) < 8) return;
    const point = coordinate(event);
    stroke.points.push(point);
    stroke.x = event.clientX;
    stroke.y = event.clientY;
    render([stroke.points]);
  });

  canvas.addEventListener('pointerup', event => {
    if (stroke?.id !== event.pointerId) return;
    const points = stroke.points;
    if (points.length < maxRoadPoints && Math.hypot(event.clientX - stroke.x, event.clientY - stroke.y) >= 2) {
      points.push(coordinate(event));
    }
    stroke = undefined;
    ignoreClickUntil = performance.now() + 250;
    onLine(points);
  });

  function cancelStroke(event: PointerEvent) {
    if (stroke?.id !== event.pointerId) return;
    stroke = undefined;
    render([line]);
  }
  canvas.addEventListener('pointercancel', cancelStroke);
  canvas.addEventListener('lostpointercapture', cancelStroke);

  return {
    show(lines: Coordinates[][], next: DrawingMode | 'preview', selected?: number, start?: number, end?: number,
      rating?: RatingPreview) {
      setMode(next === 'preview' ? 'view' : next);
      line = lines[0] ?? [];
      render(lines, start, end, next === 'preview', rating);
      markers.forEach(marker => marker.remove());
      markers = [];
      if (mode !== 'points') return;

      markers = line.map((point, i) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'road-vertex';
        element.setAttribute('aria-label', `Road point ${i + 1}`);
        element.setAttribute('aria-pressed', String(i === selected));
        const marker = new Marker({ element, draggable: true }).setLngLat(point).addTo(map);
        const moved = () => {
          const copy = [...line];
          copy[i] = marker.getLngLat().wrap().toArray();
          return copy;
        };
        element.addEventListener('click', event => {
          event.stopPropagation();
          markers.forEach((other, index) => other.getElement().setAttribute('aria-pressed', String(index === i)));
          onVertex(i);
        });
        marker.on('drag', () => render([moved()]));
        marker.on('dragend', () => onLine(moved(), i));
        return marker;
      });
    },
    addPoint(event: MapMouseEvent) {
      if (mode !== 'points' || performance.now() < ignoreClickUntil) return;
      if (line.length >= maxRoadPoints) {
        onMessage('This road has reached the point limit.');
        return;
      }
      const next = [...line];
      const point = event.lngLat.wrap().toArray();
      let index = line.length;
      if (line.length > 1) {
        const path = positionLine(line);
        const projected = path.project(point);
        if (projected.fraction > 0 && projected.fraction < 1
            && map.project(path.pointAt(projected.fraction)).dist(event.point) <= 14) index = projected.segment + 1;
      }
      next.splice(index, 0, point);
      onLine(next, index);
    },
  };
}
