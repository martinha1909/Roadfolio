import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';

const hiddenSurfacesKey = 'roadfolio:hidden-road-surfaces';
const hideRestrictedRoadsKey = 'roadfolio:hide-restricted-roads';
const restrictionColor = '#87364c';
const noPublicAccess: ExpressionSpecification = ['match', ['get', 'access'], ['no', 'private'], true, false];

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

export function initRoadFilters(control: HTMLDetailsElement, map: MapLibreMap): void {
  const styleLayers = map.getStyle().layers;
  const layers = styleLayers
    .filter(layer => layer.type === 'line' || layer.type === 'symbol')
    .filter(layer =>
      layer.source === 'openmaptiles' && layer['source-layer'] === 'transportation' &&
      (layer.type === 'line' ? roadLine.test(layer.id) : layer.id.startsWith('road_one_way_arrow')),
    );
  if (layers.length === 0) return;

  const markings = new Map<string, string>();
  for (const layer of layers) {
    if (layer.type !== 'line') continue;
    const part = layer.id.endsWith('_casing') ? 'casing' : 'line';
    map.setPaintProperty(layer.id, 'line-color', [
      'match', surface, 'paved', colors.paved[part], 'unpaved', colors.unpaved[part], colors.unknown[part],
    ]);
    if (part === 'casing') continue;

    // Match the base layer's zoom, width, and stacking order, so only drawn roads receive dashes.
    const id = `roadfolio-restricted-${layer.id}`;
    const next = styleLayers[styleLayers.indexOf(layer) + 1]?.id;
    map.addLayer({
      ...layer,
      id,
      filter: ['all', (layer.filter ?? true) as ExpressionSpecification | boolean, noPublicAccess],
      paint: {
        ...layer.paint,
        'line-color': restrictionColor,
        'line-dasharray': [1.6, 2.2],
      },
    }, next);
    markings.set(layer.id, id);
  }

  const restrictedRoads = control.querySelector<HTMLInputElement>('input[value="no-public-access"]')!;
  restrictedRoads.parentElement!.style.setProperty('--road-color', restrictionColor);
  const choices = (Object.keys(colors) as (keyof typeof colors)[]).map(name => {
    const input = control.querySelector<HTMLInputElement>(`input[value="${name}"]`)!;
    input.parentElement!.style.setProperty('--road-color', colors[name].line);
    return { name, input };
  });

  function updateVisibility(): void {
    const visible = choices.filter(({ input }) => input.checked).map(({ name }) => name);
    const allSurfaces = visible.length === choices.length;
    const visibleSurface: ExpressionSpecification | boolean = allSurfaces
      ? true : ['in', surface, ['literal', visible]];
    const roadVisibility: ExpressionSpecification | boolean = restrictedRoads.checked
      ? visibleSurface : ['all', visibleSurface, ['!', noPublicAccess]];

    for (const layer of layers) {
      // The oneway layers can also draw arrows for paths.
      const filter: ExpressionSpecification | boolean = layer.type === 'symbol'
        ? ['any', ['in', ['get', 'class'], ['literal', ['path', 'pedestrian']]], roadVisibility]
        : roadVisibility;
      // Liberty uses expression filters, which can be combined with the surface check.
      const baseFilter = (layer.filter ?? true) as ExpressionSpecification | boolean;
      map.setFilter(layer.id, allSurfaces && restrictedRoads.checked ? layer.filter : ['all', baseFilter, filter]);

      const marking = markings.get(layer.id);
      if (marking) {
        map.setLayoutProperty(marking, 'visibility', restrictedRoads.checked ? 'visible' : 'none');
        if (restrictedRoads.checked) {
          map.setFilter(marking, ['all', baseFilter, noPublicAccess, visibleSurface]);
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
    } catch {
      // The surface filters remain usable when browser storage is unavailable.
    }
  });
  control.open = true;
  control.hidden = false;
}
