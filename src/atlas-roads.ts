import type { LineString } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import {
  hasDetails, requiresSpecializedVehicle, roadClassForHighway, roadSections, roadWayIds, type Road, type RoadClass, type Surface,
} from './road';

import { roadLabelPaint } from './map-labels';
import { roadColor, roadMarkingPaint, roadMarkings } from './road-style';

const local = [1.2, 1.8, 2.5, 5, 14];
const widths = {
  motorway: [2.1, 3.1, 5, 7.5, 19],
  major: [1.8, 2.7, 4.4, 6.7, 18],
  secondary: [1.4, 2.3, 3.6, 5.5, 13],
  local,
  link: [1, 1.5, 2.5, 4.4, 11.5],
  service: [0.8, 1.2, 1.7, 2.5, 7.5],
} as const;

function roadWidth(casing: number): ExpressionSpecification {
  const stops = [8, 12, 14, 16, 20];
  const width: ExpressionSpecification = ['interpolate', ['linear'], ['zoom']];
  for (const [index, zoom] of stops.entries()) {
    const at = (tier: RoadClass) => widths[tier][index] + casing;
    width.push(zoom, ['match', ['get', 'roadClass'],
      'motorway', at('motorway'), 'major', at('major'), 'secondary', at('secondary'),
      'link', at('link'), 'service', at('service'), at('local')]);
  }
  return width;
}

const sourceId = 'roadfolio-atlas-roads';
const casingId = 'roadfolio-atlas-road-casing';
const lineId = 'roadfolio-atlas-road-line';
const labelId = 'roadfolio-atlas-road-label';
const markings = Object.keys(roadMarkings) as (keyof typeof roadMarkings)[];

export function initAtlasRoadLayers(map: Map) {
  map.addSource(sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const before = map.getStyle().layers.find(layer => layer.type === 'symbol' && layer['source-layer'] === 'transportation_name')?.id;
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  for (const [id, part] of [[casingId, 'casing'], [lineId, 'line']] as const) {
    map.addLayer({
      id, type: 'line', source: sourceId, minzoom: 8, layout: lineLayout,
      paint: {
        'line-color': roadColor(part),
        'line-width': roadWidth(part === 'casing' ? 1.4 : 0),
      },
    }, before);
  }
  for (const key of markings) {
    map.addLayer({
      id: `${sourceId}-${key}`, type: 'line', source: sourceId, minzoom: 8,
      layout: { ...lineLayout, 'line-cap': 'butt' },
      paint: roadMarkingPaint(key),
      filter: ['==', ['get', key], true],
    }, before);
  }
  map.addLayer({
    id: labelId, type: 'symbol', source: sourceId, minzoom: 13,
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
    const filter: ExpressionSpecification = ['all', ['in', ['get', 'surface'], ['literal', surfaces]],
      ...hidden.map(key => ['!=', ['get', key], true] as ExpressionSpecification)];
    for (const id of [casingId, lineId, labelId]) map.setFilter(id, filter);
    for (const key of markings) map.setFilter(`${sourceId}-${key}`, ['all', filter, ['==', ['get', key], true]]);
  }

  return { display, filter, lineId };
}
