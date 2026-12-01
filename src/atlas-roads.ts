import type { LineString } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import {
  hasDetails, requiresSpecializedVehicle, roadClassForHighway, roadSections, roadWayIds, type Road, type RoadClass, type Surface,
} from './road';

import { roadLabelPaint } from './map-labels';
import { roadClassVisibility, roadColor, roadMarkingPaint, roadMarkings, roadOpacity, roadWidth } from './road-style';

const sourceId = 'roadfolio-atlas-roads';
const casingId = 'roadfolio-atlas-road-casing';
const lineId = 'roadfolio-atlas-road-line';
const labelId = 'roadfolio-atlas-road-label';
const markings = Object.keys(roadMarkings) as (keyof typeof roadMarkings)[];
const atlasRoadClass: ExpressionSpecification = ['get', 'roadClass'];
const visibleRoadClass = roadClassVisibility(atlasRoadClass);
const roadLineOpacity = roadOpacity(atlasRoadClass);

export function initAtlasRoadLayers(map: Map) {
  map.addSource(sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const before = map.getStyle().layers.find(layer => layer.type === 'symbol' && layer['source-layer'] === 'transportation_name')?.id;
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  for (const [id, part] of [[casingId, 'casing'], [lineId, 'line']] as const) {
    map.addLayer({
      id, type: 'line', source: sourceId, layout: lineLayout,
      filter: visibleRoadClass,
      paint: {
        'line-color': roadColor(part),
        'line-width': roadWidth(part, atlasRoadClass),
        'line-opacity': roadLineOpacity,
      },
    }, before);
  }
  for (const key of markings) {
    map.addLayer({
      id: `${sourceId}-${key}`, type: 'line', source: sourceId,
      layout: { ...lineLayout, 'line-cap': 'butt' },
      paint: { ...roadMarkingPaint(key), 'line-opacity': roadLineOpacity },
      filter: ['all', visibleRoadClass, ['==', ['get', key], true]],
    }, before);
  }
  map.addLayer({
    id: labelId, type: 'symbol', source: sourceId, minzoom: 13,
    filter: visibleRoadClass,
    layout: {
      'symbol-placement': 'line',
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 13,
    },
    paint: roadLabelPaint,
  });

  let visible: (ReturnType<typeof roadSections>[number] & { roadId: string })[] = [];
  const inferredClasses = new globalThis.Map<number, RoadClass>();
  let unresolvedWays: number[] = [];

  function inferClassesFromTiles(): boolean {
    if (!unresolvedWays.length || map.getSource('openmaptiles')?.type !== 'vector') return false;
    const features = map.querySourceFeatures('openmaptiles', {
      sourceLayer: 'transportation',
      filter: ['in', ['id'], ['literal', unresolvedWays.map(id => id * 10 + 2)]],
    });
    // Older atlas records can use exact unmerged tile features to recover the road class.
    for (const { id, properties } of features) {
      if (typeof id !== 'number' || typeof properties.class !== 'string') continue;
      inferredClasses.set((id - 2) / 10, roadClassForHighway(properties.class, properties.ramp === 1));
    }
    const remaining = unresolvedWays.filter(id => !inferredClasses.has(id));
    const changed = remaining.length !== unresolvedWays.length;
    unresolvedWays = remaining;
    return changed;
  }

  function updateSource() {
    const features = visible.map(({ roadId, line, details, roadClass, wayId }) => ({
      type: 'Feature' as const,
      geometry: { type: 'LineString', coordinates: line } satisfies LineString,
      properties: {
        roadId,
        roadClass: roadClass ?? (wayId === undefined ? 'local' : inferredClasses.get(wayId) ?? 'local'),
        name: details.name ?? '',
        surface: details.surface ?? 'unknown',
        'no-public-access': details.publicAccess === 'restricted',
        closed: details.closed === true,
        'unsuitable-for-cars': requiresSpecializedVehicle(details),
      },
    }));
    map.getSource<GeoJSONSource>(sourceId)?.setData({ type: 'FeatureCollection', features });
  }

  map.on('idle', () => {
    if (inferClassesFromTiles()) updateSource();
  });

  function display(roads: readonly Road[]) {
    const replacedWays = new Set(roads.flatMap(road => road.kind === 'mapped' && road.pieces ? roadWayIds(road) : []));
    visible = roads.filter(road => road.kind === 'added' || (road.pieces || !replacedWays.has(road.wayId))
      && (hasDetails(road.details) || road.stretches.length || road.inherited?.length))
      .flatMap(road => roadSections(road).map(section => ({ ...section, roadId: road.id })));
    unresolvedWays = [...new Set(visible.flatMap(({ wayId, roadClass }) =>
      wayId !== undefined && !roadClass && !inferredClasses.has(wayId) ? [wayId] : []))];
    inferClassesFromTiles();
    updateSource();
    return [...new Set(visible.flatMap(({ wayId }) => wayId === undefined ? [] : [wayId]))];
  }

  function filter(surfaces: Surface[], hidden: (keyof typeof roadMarkings)[]) {
    const filter: ExpressionSpecification = ['all', visibleRoadClass, ['in', ['get', 'surface'], ['literal', surfaces]],
      ...hidden.map(key => ['!=', ['get', key], true] as ExpressionSpecification)];
    for (const id of [casingId, lineId, labelId]) map.setFilter(id, filter);
    for (const key of markings) map.setFilter(`${sourceId}-${key}`, ['all', filter, ['==', ['get', key], true]]);
  }

  return { display, filter, lineId };
}
