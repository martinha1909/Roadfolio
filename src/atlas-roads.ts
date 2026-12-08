import type { LineString, MultiLineString } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import {
  hasDetails, requiresSpecializedVehicle, roadClassForHighway, roadSections, roadWayIds,
  type Road, type RoadClass, type RoadDetails, type Surface,
} from './road';

import { roadLabelPaint } from './map-labels';
import {
  ratingLevels, ratingRoadPieces, type RatingLevel, type RatingPiece,
} from './road-rating';
import { roadRangeEpsilon, reverseRange, sameLine, type RoadRange } from './road-selection';
import { positionLine } from './geography';
import { splitAtRoadJunctions } from './rated-road-geometry';
import {
  explorationRoad, ratingDrawOrder, ratingWidth, roadClassVisibility, roadColor, roadMarkingPaint, roadMarkings, roadOpacity, roadWidth,
} from './road-style';

const sourceId = 'roadfolio-atlas-roads';
const casingId = 'roadfolio-atlas-road-casing';
const lineId = 'roadfolio-atlas-road-line';
const labelId = 'roadfolio-atlas-road-label';
const ratingSourceId = 'roadfolio-road-ratings';
const ratingLineId = 'roadfolio-rating-line';
const ratingCasingId = 'roadfolio-rating-casing';
const markings = Object.keys(roadMarkings) as (keyof typeof roadMarkings)[];
const atlasRoadClass: ExpressionSpecification = ['get', 'roadClass'];
const visibleRoadClass = roadClassVisibility(atlasRoadClass);
const roadLineOpacity = roadOpacity(atlasRoadClass);

export function initAtlasRoadLayers(map: Map) {
  map.addSource(sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // Keep short rated pieces in overview tiles while letting MapLibre simplify each
  // line at the tile's zoom. Junctions and rating endpoints are separate line ends.
  map.addSource(ratingSourceId, { type: 'geojson', tolerance: 0.05, maxzoom: 20,
    data: { type: 'FeatureCollection', features: [] } });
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
  for (const [id, part] of [[ratingCasingId, 'casing'], [ratingLineId, 'line']] as const) {
    map.addLayer({
      id, type: 'line', source: ratingSourceId,
      layout: { ...lineLayout, 'line-cap': 'butt', 'line-sort-key': ratingDrawOrder(atlasRoadClass), visibility: 'none' },
      paint: {
        'line-color': ['get', part === 'line' ? 'color' : 'casing'],
        'line-width': ratingWidth(part, atlasRoadClass),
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
  let displayedRoads: readonly Road[] = [];
  let ratings: readonly RatingPiece[] = [];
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

  function updateRatings() {
    const saved = new globalThis.Map(ratings.map(piece => [piece.key, piece]));
    const visibleByRoad = new globalThis.Map<string, typeof visible>();
    const nearbyRoads: typeof visible = [];
    for (const section of visible) {
      const key = section.wayId === undefined ? section.roadId : `way-${section.wayId}`;
      if (!saved.has(key)) {
        nearbyRoads.push(section);
        continue;
      }
      const lookup = `${section.roadId}:${key}`;
      const sections = visibleByRoad.get(lookup) ?? [];
      sections.push(section);
      visibleByRoad.set(lookup, sections);
    }
    const styles = new globalThis.Map<string, (RoadRange & { details: RoadDetails })[]>();
    for (const road of displayedRoads) {
      if (road.kind === 'added' ? !saved.has(road.id) : !roadWayIds(road).some(id => saved.has(`way-${id}`))) continue;
      for (const { piece, reversed } of ratingRoadPieces(road)) {
        const target = saved.get(piece.key);
        const sections = visibleByRoad.get(`${road.id}:${piece.key}`);
        if (!target || !sections || !sameLine(piece.line, target.line)) continue;
        if (styles.has(piece.key) && road.id !== target.roadId) continue;
        styles.set(piece.key, sections.map(({ from, to, details }) => ({
          ...(reversed ? reverseRange({ from, to }) : { from, to }), details,
        })));
      }
    }
    const fragments = [...ratings].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).flatMap(piece => {
      const path = positionLine(piece.line);
      const stylesForPiece = styles.get(piece.key) ?? [{ from: 0, to: 1, details: piece.details }];
      return piece.ratings.flatMap(rating => stylesForPiece.flatMap(section => {
        const from = Math.max(rating.from, section.from);
        const to = Math.min(rating.to, section.to);
        if (to - from <= roadRangeEpsilon) return [];
        return [{
          line: path.section(from, to),
          properties: {
            roadId: piece.roadId,
            roadClass: piece.roadClass ?? (piece.wayId === undefined ? 'local' : inferredClasses.get(piece.wayId) ?? 'local'),
            level: rating.level,
            color: ratingLevels[rating.level].color,
            casing: ratingLevels[rating.level].casing,
            surface: section.details.surface ?? 'unknown',
            'no-public-access': section.details.publicAccess === 'restricted',
            closed: section.details.closed === true,
            'unsuitable-for-cars': requiresSpecializedVehicle(section.details),
          },
        }];
      }));
    });
    const geometry = splitAtRoadJunctions(fragments.map(fragment => fragment.line), nearbyRoads.map(road => road.line));
    const features = fragments.map(({ properties }, index) => ({
      type: 'Feature' as const,
      geometry: { type: 'MultiLineString', coordinates: geometry[index] } satisfies MultiLineString,
      properties: { ...properties, order: index / fragments.length },
    }));
    map.getSource<GeoJSONSource>(ratingSourceId)?.setData({ type: 'FeatureCollection', features });
  }

  map.on('idle', () => {
    if (inferClassesFromTiles()) updateSource();
  });

  function display(roads: readonly Road[]) {
    const replacedWays = new Set(roads.flatMap(road => road.kind === 'mapped' && road.pieces ? roadWayIds(road) : []));
    displayedRoads = roads.filter(road => road.kind === 'added' || (road.pieces || !replacedWays.has(road.wayId))
      && (hasDetails(road.details) || road.stretches.length || road.inherited?.length));
    visible = displayedRoads.flatMap(road => roadSections(road).map(section => ({ ...section, roadId: road.id })));
    unresolvedWays = [...new Set(visible.flatMap(({ wayId, roadClass }) =>
      wayId !== undefined && !roadClass && !inferredClasses.has(wayId) ? [wayId] : []))];
    inferClassesFromTiles();
    updateSource();
    if (ratings.length) updateRatings();
    return [...new Set(visible.flatMap(({ wayId }) => wayId === undefined ? [] : [wayId]))];
  }

  let ratedRoadFilter: ExpressionSpecification | boolean = true;
  let enabledRatings = Object.keys(ratingLevels) as RatingLevel[];
  function filterRatings() {
    const filter: ExpressionSpecification = ['all', ratedRoadFilter, ['in', ['get', 'level'], ['literal', enabledRatings]]];
    for (const id of [ratingCasingId, ratingLineId]) map.setFilter(id, filter);
  }

  function filter(surfaces: Surface[], hidden: (keyof typeof roadMarkings)[]) {
    ratedRoadFilter = ['all', ['in', ['get', 'surface'], ['literal', surfaces]],
      ...hidden.map(key => ['!=', ['get', key], true] as ExpressionSpecification)];
    const filter: ExpressionSpecification = ['all', visibleRoadClass, ratedRoadFilter];
    for (const id of [casingId, lineId, labelId]) map.setFilter(id, filter);
    filterRatings();
    for (const key of markings) map.setFilter(`${sourceId}-${key}`, ['all', filter, ['==', ['get', key], true]]);
  }

  return {
    display, filter, lineId, ratingLineId,
    filterRatings(levels: RatingLevel[]) {
      enabledRatings = levels;
      filterRatings();
    },
    displayRatings(pieces: readonly RatingPiece[]) {
      ratings = pieces;
      updateRatings();
    },
    setExploration(active: boolean) {
      map.setPaintProperty(casingId, 'line-color', active ? explorationRoad.casing : roadColor('casing'));
      map.setPaintProperty(lineId, 'line-color', active ? explorationRoad.line : roadColor('line'));
      for (const id of [ratingLineId, ratingCasingId]) map.setLayoutProperty(id, 'visibility', active ? 'visible' : 'none');
      map.setPaintProperty(`${sourceId}-closed`, 'line-dasharray', roadMarkingPaint('closed', active)['line-dasharray']);
    },
  };
}
