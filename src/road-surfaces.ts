import type { ExpressionSpecification, FilterSpecification, Map } from 'maplibre-gl';

const colors = {
  paved: { line: '#faf7ee', casing: '#cbc6b9' },
  unpaved: { line: '#c3945f', casing: '#906943' },
  unknown: { line: '#b7bdc1', casing: '#858f98' },
} as const;

const surface: ExpressionSpecification = [
  'match', ['get', 'surface'], 'paved', 'paved', 'unpaved', 'unpaved', 'unknown',
];

// Liberty splits roads into separate line layers for fills, casings, bridges and tunnels.
const roadLine = /^(road|bridge|tunnel)_(motorway(_link)?|service_track|link|street|minor|secondary_tertiary|trunk_primary)(_casing)?$/;

export function initRoadSurfaces(control: HTMLDetailsElement, map: Map): void {
  const layers = map.getStyle().layers
    .filter(layer => layer.type === 'line' || layer.type === 'symbol')
    .filter(layer =>
      layer.source === 'openmaptiles' && layer['source-layer'] === 'transportation' &&
      (layer.type === 'line' ? roadLine.test(layer.id) : layer.id.startsWith('road_one_way_arrow')),
    );
  if (layers.length === 0) return;

  for (const layer of layers) {
    if (layer.type !== 'line') continue;
    const part = layer.id.endsWith('_casing') ? 'casing' : 'line';
    map.setPaintProperty(layer.id, 'line-color', [
      'match', surface, 'paved', colors.paved[part], 'unpaved', colors.unpaved[part], colors.unknown[part],
    ]);
  }

  const choices = (Object.keys(colors) as (keyof typeof colors)[]).map(name => {
    const input = control.querySelector<HTMLInputElement>(`input[value="${name}"]`)!;
    input.parentElement!.style.setProperty('--road-color', colors[name].line);
    return { name, input };
  });

  function updateVisibility(): void {
    const visible = choices.filter(({ input }) => input.checked).map(({ name }) => name);
    const visibleSurface: FilterSpecification = ['in', surface, ['literal', visible]];

    for (const layer of layers) {
      if (visible.length === choices.length) {
        map.setFilter(layer.id, layer.filter);
        continue;
      }

      // The oneway layers can also draw arrows for paths.
      const filter: FilterSpecification = layer.type === 'symbol'
        ? ['any', ['in', ['get', 'class'], ['literal', ['path', 'pedestrian']]], visibleSurface]
        : visibleSurface;
      // Liberty uses expression filters, which can be combined with the surface check.
      const baseFilter = (layer.filter ?? true) as ExpressionSpecification | boolean;
      map.setFilter(layer.id, ['all', baseFilter, filter]);
    }
  }

  updateVisibility();
  control.addEventListener('change', updateVisibility);
  control.hidden = false;
}
