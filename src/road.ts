import { isCoordinates, positionLine, type Coordinates } from './geography.ts';

export const surfaces = ['paved', 'unpaved', 'unknown'] as const;
export type Surface = typeof surfaces[number];
const passengerCarValues = ['suitable', 'unsuitable', 'atv-only', 'unknown'] as const;
const publicAccessValues = ['public', 'restricted', 'unknown'] as const;

export type RoadDetails = {
  name?: string;
  surface?: Surface;
  closed?: boolean;
  passengerCars?: typeof passengerCarValues[number];
  publicAccess?: typeof publicAccessValues[number];
};

export type RoadStretch = {
  from: number;
  to: number;
  details: RoadDetails;
};

export type RoadEdits = { details: RoadDetails; stretches: RoadStretch[] };
type RoadRecord = RoadEdits & { id: string; version: number; line: Coordinates[] };
export type AddedRoad = RoadRecord & { kind: 'added' };
export type RoadClass = 'motorway' | 'major' | 'secondary' | 'local' | 'link' | 'service';

export function roadClassForHighway(highway: string, ramp = false): RoadClass {
  if (ramp || highway.endsWith('_link')) return 'link';
  if (highway === 'motorway') return 'motorway';
  if (highway === 'trunk' || highway === 'primary') return 'major';
  if (highway === 'secondary' || highway === 'tertiary') return 'secondary';
  if (highway === 'service' || highway === 'track') return 'service';
  return 'local';
}

export type MappedRoad = RoadRecord & {
  kind: 'mapped';
  wayId: number;
  roadClass?: RoadClass;
  sourceRevision: string;
  providerDetails: RoadDetails;
};
export type Road = AddedRoad | MappedRoad;

const addedRoadDefaults = {
  surface: 'paved',
  closed: false,
  passengerCars: 'suitable',
  publicAccess: 'public',
} satisfies RoadDetails;

export const addedRoadId = /^[a-f0-9]{32}$/;
export const maxRoadPoints = 10_000;
export const maxRoadStretches = 100;

export function newRoadId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key));
}

export function isRoadLine(value: unknown): value is Coordinates[] {
  return Array.isArray(value) && value.length >= 2 && value.length <= maxRoadPoints
    && value.every(isCoordinates) && positionLine(value).length > 0;
}

function optionalChoice(value: unknown, alternatives: readonly string[]): boolean {
  return value === undefined || (typeof value === 'string' && alternatives.includes(value));
}

function isRoadDetails(value: unknown): value is RoadDetails {
  return fields(value, ['name', 'surface', 'closed', 'passengerCars', 'publicAccess'])
    && (value.name === undefined || (typeof value.name === 'string' && value.name.length <= 160))
    && optionalChoice(value.surface, surfaces)
    && (value.closed === undefined || typeof value.closed === 'boolean')
    && optionalChoice(value.passengerCars, passengerCarValues)
    && optionalChoice(value.publicAccess, publicAccessValues);
}

export function hasDetails(details: RoadDetails): boolean {
  return Object.values(details).some(value => value !== undefined);
}

export function isRoadEdits(value: unknown): value is RoadEdits {
  return fields(value, ['details', 'stretches']) && isRoadDetails(value.details)
    && Array.isArray(value.stretches) && value.stretches.length <= maxRoadStretches
    && value.stretches.every((stretch: unknown) => fields(stretch, ['from', 'to', 'details'])
      && typeof stretch.from === 'number' && typeof stretch.to === 'number'
      && stretch.from >= 0 && stretch.to <= 1 && stretch.from < stretch.to
      && isRoadDetails(stretch.details) && hasDetails(stretch.details));
}

export function wholeRoadDetails(road: Road): RoadDetails {
  return { ...(road.kind === 'mapped' ? road.providerDetails : addedRoadDefaults), ...road.details };
}

export function requiresSpecializedVehicle(details: RoadDetails): boolean {
  return details.passengerCars === 'unsuitable' || details.passengerCars === 'atv-only';
}

export function roadSections(road: Road) {
  const position = positionLine(road.line);
  const base = wholeRoadDetails(road);
  const breaks = [...new Set([0, 1, ...road.stretches.flatMap(({ from, to }) => [from, to])])]
    .sort((a, b) => a - b);
  return breaks.slice(1).map((to, i) => {
    const from = breaks[i];
    const details = { ...base };
    for (const stretch of road.stretches) {
      if (stretch.from <= from && stretch.to >= to) Object.assign(details, stretch.details);
    }
    return { line: position.section(from, to), details };
  });
}
