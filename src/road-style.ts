import type { ExpressionSpecification, LineLayerSpecification } from 'maplibre-gl';
import { roadClassByHighway, type RoadClass } from './road';

export const roadColors = {
  paved: { line: '#637889', casing: '#F6F4EB' },
  unpaved: { line: '#A27649', casing: '#EDDBBD' },
  unknown: { line: '#87858A', casing: '#EEEAE3' },
} as const;

export const mapSelection = { line: '#2457BB', casing: '#FCFBF5', text: '#19396C' } as const;

const zoomStops = [5, 8, 10, 13, 16, 20] as const;
type RoadWidths = readonly [number, number, number, number, number, number];
const roadClasses = {
  motorway:  { minZoom: 5,  opacity: 1.0, line: [0.8, 2.0, 2.55, 4.3, 7.7, 18], casing: [0.4, 0.9, 1.15, 1.6, 2.1, 3.0] },
  major:     { minZoom: 6,  opacity: 1.0, line: [0.6, 1.4, 1.8, 3.1, 6, 16],    casing: [0.4, 0.7, 0.85, 1.15, 1.6, 2.5] },
  secondary: { minZoom: 10, opacity: 0.95, line: [0, 0, 0.85, 1.7, 3.9, 12],     casing: [0, 0, 0.45, 0.55, 0.9, 1.7] },
  local:     { minZoom: 13, opacity: 0.89, line: [0, 0, 0, 0.9, 2.55, 10],       casing: [0, 0, 0, 0.35, 0.55, 1.1] },
  link:      { minZoom: 13, opacity: 0.94, line: [0, 0, 0, 1.15, 3.3, 10],     casing: [0, 0, 0, 0.4, 0.75, 1.4] },
  service:   { minZoom: 14, opacity: 0.93, line: [0, 0, 0, 0.7, 1.9, 8],       casing: [0, 0, 0, 0.35, 0.55, 1.2] },
} as const satisfies Record<RoadClass, { minZoom: number; opacity: number; line: RoadWidths; casing: RoadWidths }>;
const tiers = Object.keys(roadClasses) as RoadClass[];
const visibilityStops = [...new Set(tiers.map(tier => roadClasses[tier].minZoom))].sort((a, b) => a - b);

export const basemapRoadClass: ExpressionSpecification = ['case', ['==', ['get', 'ramp'], 1], 'link',
  ['coalesce', ['get', ['to-string', ['get', 'class']], ['literal', roadClassByHighway]], 'local']];

export function roadClassVisibility(roadClass: ExpressionSpecification): ExpressionSpecification {
  const filter: ExpressionSpecification = ['step', ['zoom'], false];
  for (const zoom of visibilityStops) {
    filter.push(zoom, ['in', roadClass, ['literal', tiers.filter(tier => roadClasses[tier].minZoom <= zoom)]]);
  }
  return filter;
}

type RoadMarking = { color: string; offset: number; dash?: readonly [number, number] };
export const roadMarkings = {
  'no-public-access': { color: '#881337', offset: 2.2, dash: [2.5, 1.6] },
  closed: { color: '#DC2626', offset: -2.2, dash: undefined },
  'unsuitable-for-cars': { color: '#7C3AED', offset: 4.8, dash: [1, 1.4] },
} as const satisfies Record<string, RoadMarking>;

export const roadSurface: ExpressionSpecification = [
  'match', ['get', 'surface'], 'paved', 'paved', 'unpaved', 'unpaved', 'unknown',
];

export function roadColor(part: 'line' | 'casing'): ExpressionSpecification {
  return ['match', roadSurface, 'paved', roadColors.paved[part],
    'unpaved', roadColors.unpaved[part], roadColors.unknown[part]];
}

function byRoadClass(roadClass: ExpressionSpecification, at: (tier: RoadClass) => number): ExpressionSpecification {
  return ['match', roadClass, 'motorway', at('motorway'), 'major', at('major'),
    'secondary', at('secondary'), 'link', at('link'), 'service', at('service'), at('local')];
}

export function roadWidth(part: 'line' | 'casing', roadClass: ExpressionSpecification): ExpressionSpecification {
  const width: ExpressionSpecification = ['interpolate', ['linear'], ['zoom']];
  for (const [index, zoom] of zoomStops.entries()) {
    const at = (tier: RoadClass) => roadClasses[tier].line[index] + (part === 'casing' ? roadClasses[tier].casing[index] : 0);
    width.push(zoom, byRoadClass(roadClass, at));
  }
  return width;
}

export function roadOpacity(roadClass: ExpressionSpecification): ExpressionSpecification {
  const opacity: ExpressionSpecification = ['interpolate', ['linear'], ['zoom']];
  const stops = visibilityStops.flatMap(zoom => [zoom, zoom + 0.9]);
  for (const zoom of stops) {
    opacity.push(zoom, byRoadClass(roadClass, tier => {
      const { minZoom, opacity } = roadClasses[tier];
      return opacity * Math.max(0, Math.min(1, (zoom - minZoom) / 0.9));
    }));
  }
  return opacity;
}

export function roadMarkingPaint(key: keyof typeof roadMarkings): NonNullable<LineLayerSpecification['paint']> {
  const { color, offset, dash }: RoadMarking = roadMarkings[key];
  return {
    'line-color': color,
    'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.9, 12, 1.35, 17, 1.8],
    'line-offset': ['interpolate', ['linear'], ['zoom'], 5, offset * 0.5, 16, offset],
    ...(dash ? { 'line-dasharray': [...dash] } : {}),
  };
}
