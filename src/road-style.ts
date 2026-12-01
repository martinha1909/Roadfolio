import type { ExpressionSpecification, LineLayerSpecification } from 'maplibre-gl';

export const roadColors = {
  paved: { line: '#64748B', casing: '#DCE3E9' },
  unpaved: { line: '#B48750', casing: '#765837' },
  unknown: { line: '#A1A1AA', casing: '#666672' },
} as const;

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

export function roadMarkingPaint(key: keyof typeof roadMarkings): NonNullable<LineLayerSpecification['paint']> {
  const { color, offset, dash }: RoadMarking = roadMarkings[key];
  return {
    'line-color': color,
    'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.9, 12, 1.35, 17, 1.8],
    'line-offset': ['interpolate', ['linear'], ['zoom'], 5, offset * 0.5, 16, offset],
    ...(dash ? { 'line-dasharray': [...dash] } : {}),
  };
}
