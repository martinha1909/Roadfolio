import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';

import type { initAtlasRoadLayers } from './atlas-roads';
import { positionLine, type Coordinates } from './geography';
import { roadClassForHighway } from './road';
import {
  basemapRoadClass, explorationRoad, roadClassVisibility, roadColor, roadColors as colors,
  roadMarkingDash, roadMarkingPaint, roadMarkings, roadOpacity, roadSurface, roadWidth,
} from './road-style';

const hiddenSurfacesKey = 'roadfolio:hidden-road-surfaces';
const hideRestrictedRoadsKey = 'roadfolio:hide-restricted-roads';
const hiddenMarkingsKey = 'roadfolio:hidden-road-markings';
const noPublicAccess: ExpressionSpecification = ['match', ['get', 'access'], ['no', 'private'], true, false];
const visibleRoadClass = roadClassVisibility(basemapRoadClass);
const roadLineOpacity = roadOpacity(basemapRoadClass);

// Liberty splits roads into separate line layers for fills, casings, bridges and tunnels.
const roadLine = /^(road|bridge|tunnel)_(motorway(_link)?|service_track|link|street|minor|secondary_tertiary|trunk_primary)(_casing)?$/;

export function initRoadFilters(
  control: HTMLElement,
  map: MapLibreMap,
  atlas: ReturnType<typeof initAtlasRoadLayers>,
) {
  const styleLayers = map.getStyle().layers;
  const layers = styleLayers
    .filter(layer => layer.type === 'line' || layer.type === 'symbol')
    .filter(layer =>
      layer.source === 'openmaptiles' && layer['source-layer'] === 'transportation' &&
      (layer.type === 'line' ? roadLine.test(layer.id) : layer.id.startsWith('road_one_way_arrow')),
    );
  const roadLineLayers = layers.filter(layer => layer.type === 'line').map(layer => layer.id);
  const nameLayers = styleLayers.filter(layer => layer.type === 'symbol').filter(layer => layer.source === 'openmaptiles' && layer['source-layer'] === 'transportation_name'
    && JSON.stringify(layer.layout?.['text-field'])?.includes('name'));
  let replaced: number[] = [];

  const markings = new Map<string, string>();
  for (const layer of layers) {
    if (layer.type !== 'line') continue;
    const part = layer.id.endsWith('_casing') ? 'casing' : 'line';
    map.setPaintProperty(layer.id, 'line-color', roadColor(part));
    map.setPaintProperty(layer.id, 'line-width', roadWidth(part, basemapRoadClass));
    map.setPaintProperty(layer.id, 'line-opacity', roadLineOpacity);
    map.setLayoutProperty(layer.id, 'line-cap', 'round');
    map.setLayoutProperty(layer.id, 'line-join', 'round');
    if (part === 'casing') continue;

    // Keep access markings with their road layer's zoom range and stacking order.
    const id = `roadfolio-restricted-${layer.id}`;
    const next = styleLayers[styleLayers.indexOf(layer) + 1]?.id;
    map.addLayer({
      ...layer,
      id,
      filter: ['all', (layer.filter ?? true) as ExpressionSpecification | boolean, noPublicAccess],
      layout: { ...layer.layout, 'line-cap': 'butt' },
      paint: { ...roadMarkingPaint('no-public-access'), 'line-opacity': roadLineOpacity },
    }, next);
    markings.set(layer.id, id);
  }

  const accessChoices = (Object.keys(roadMarkings) as (keyof typeof roadMarkings)[]).map(name => {
    const input = control.querySelector<HTMLInputElement>(`input[value="${name}"]`)!;
    const { color } = roadMarkings[name];
    const sample = input.parentElement!.querySelector<HTMLElement>('.road-legend-sample')!;
    sample.style.setProperty('--road-color', color);
    return { name, input, sample };
  });
  function updateMarkingLegend(exploring: boolean) {
    for (const { name, sample } of accessChoices) {
      const dash = roadMarkingDash(name, exploring);
      sample.style.backgroundColor = dash ? 'transparent' : '';
      if (dash) {
        const { color } = roadMarkings[name];
        const [dashLength, gap] = dash.map(value => `${value * 3}px`);
        sample.style.backgroundImage = `repeating-linear-gradient(90deg, ${color} 0 ${dashLength}, transparent ${dashLength} calc(${dashLength} + ${gap}))`;
      } else {
        sample.style.backgroundImage = '';
      }
    }
  }
  updateMarkingLegend(false);
  const restrictedRoads = accessChoices[0].input;
  const choices = (Object.keys(colors) as (keyof typeof colors)[]).map(name => {
    const input = control.querySelector<HTMLInputElement>(`input[value="${name}"]`)!;
    const sample = input.parentElement!.querySelector<HTMLElement>('.road-legend-sample')!;
    sample.style.setProperty('--road-color', colors[name].line);
    sample.style.setProperty('--road-casing', colors[name].casing);
    return { name, input, sample };
  });

  function updateVisibility(): void {
    const visible = choices.filter(({ input }) => input.checked).map(({ name }) => name);
    const allSurfaces = visible.length === choices.length;
    const excluded = accessChoices.filter(({ input }) => !input.checked).map(({ name }) => name);
    atlas.filter(visible, excluded);
    const visibleOriginal: ExpressionSpecification | boolean = replaced.length === 0
      ? true : ['step', ['zoom'], true, 14, ['!', ['in', ['id'], ['literal', replaced]]]];
    for (const layer of nameLayers) {
      map.setFilter(layer.id, ['all', (layer.filter ?? true) as ExpressionSpecification | boolean, visibleRoadClass, visibleOriginal]);
    }
    const visibleSurface: ExpressionSpecification | boolean = allSurfaces
      ? true : ['in', roadSurface, ['literal', visible]];
    const roadVisibility: ExpressionSpecification | boolean = restrictedRoads.checked
      ? visibleSurface : ['all', visibleSurface, ['!', noPublicAccess]];

    for (const layer of layers) {
      // The oneway layers can also draw arrows for paths.
      const filter: ExpressionSpecification | boolean = layer.type === 'symbol'
        ? ['any', ['in', ['get', 'class'], ['literal', ['path', 'pedestrian']]], roadVisibility]
        : roadVisibility;
      // Liberty uses expression filters, which can be combined with the surface check.
      const baseFilter = (layer.filter ?? true) as ExpressionSpecification | boolean;
      map.setFilter(layer.id, ['all', baseFilter, visibleRoadClass, filter, visibleOriginal]);

      const marking = markings.get(layer.id);
      if (marking) {
        map.setLayoutProperty(marking, 'visibility', restrictedRoads.checked ? 'visible' : 'none');
        if (restrictedRoads.checked) {
          map.setFilter(marking, ['all', baseFilter, visibleRoadClass, noPublicAccess, visibleSurface, visibleOriginal]);
        }
      }
    }
  }

  let hidden: string[] = [];
  restrictedRoads.checked = true;
  try {
    const saved = localStorage.getItem(hiddenSurfacesKey);
    if (saved) hidden = saved.split(',');
    restrictedRoads.checked = localStorage.getItem(hideRestrictedRoadsKey) !== 'true';
    const hiddenMarkings = localStorage.getItem(hiddenMarkingsKey)?.split(',') ?? [];
    for (const { name, input } of accessChoices.slice(1)) input.checked = !hiddenMarkings.includes(name);
  } catch {
    // Show all surfaces when browser storage is unavailable.
  }
  if (!hidden.every(name => choices.some(choice => choice.name === name))) hidden = [];
  for (const { name, input } of choices) input.checked = !hidden.includes(name);
  updateVisibility();

  control.addEventListener('change', () => {
    updateVisibility();
    try {
      localStorage.setItem(hiddenSurfacesKey, choices.filter(({ input }) => !input.checked).map(({ name }) => name).join(','));
      localStorage.setItem(hideRestrictedRoadsKey, String(!restrictedRoads.checked));
      localStorage.setItem(hiddenMarkingsKey, accessChoices.slice(1)
        .filter(({ input }) => !input.checked).map(({ name }) => name).join(','));
    } catch {
      // The surface filters remain usable when browser storage is unavailable.
    }
  });
  return {
    setExploration(active: boolean) {
      for (const id of roadLineLayers) {
        const part = id.endsWith('_casing') ? 'casing' : 'line';
        map.setPaintProperty(id, 'line-color', active ? explorationRoad[part] : roadColor(part));
      }
      atlas.setExploration(active);
      updateMarkingLegend(active);
      for (const { name, sample } of choices) {
        const { line, casing } = active ? explorationRoad : colors[name];
        sample.style.setProperty('--road-color', line);
        sample.style.setProperty('--road-casing', casing);
      }
    },
    replaceMappedWays(wayIds: number[]) {
      replaced = wayIds.map(id => id * 10 + 2);
      updateVisibility();
    },
    waysAt(area: Parameters<MapLibreMap['queryRenderedFeatures']>[0], point: Coordinates, tolerance: number) {
      const wayIds = new Set<number>();
      const merged = new Map<string, { roadClass: ReturnType<typeof roadClassForHighway>; point: Coordinates; distance: number }>();
      for (const feature of map.queryRenderedFeatures(area, { layers: roadLineLayers })) {
        const { id, properties, geometry } = feature;
        // Planetiler's unmerged way IDs encode the OSM ID plus the way suffix.
        if (typeof id === 'number' && id > 2 && id % 10 === 2) {
          wayIds.add((id - 2) / 10);
        } else if (typeof properties.class === 'string') {
          const roadClass = roadClassForHighway(properties.class, properties.ramp === 1);
          const lines = geometry.type === 'LineString' ? [geometry.coordinates]
            : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
          for (const line of lines) {
            if (line.length < 2) continue;
            const path = positionLine(line.map(([lon, lat]) => [lon, lat]));
            const { fraction, distance } = path.project(point);
            if (distance > tolerance) continue;
            const snapped = path.pointAt(fraction);
            const key = `${roadClass}:${snapped.map(value => value.toFixed(6)).join(',')}`;
            if (!merged.has(key)) merged.set(key, { roadClass, point: snapped, distance });
          }
        }
      }
      const probes = [...merged.values()].sort((a, b) => a.distance - b.distance).slice(0, 6);
      return { wayIds, probes };
    },
  };
}
