import { isCoordinates, positionLine, positionRoadLines, type Coordinates } from './geography.ts';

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

export type RoadPiece = {
  wayId: number;
  line: Coordinates[];
  roadClass?: RoadClass;
  details: RoadDetails;
};

export type RoadEdits = { details: RoadDetails; stretches: RoadStretch[] };
type RoadRecord = RoadEdits & { id: string; version: number; line: Coordinates[] };
export type AddedRoad = RoadRecord & { kind: 'added' };
export type RoadClass = 'motorway' | 'major' | 'secondary' | 'local' | 'link' | 'service';

export const roadClassByHighway = {
  motorway: 'motorway', trunk: 'major', primary: 'major', secondary: 'secondary', tertiary: 'secondary',
  link: 'link', service: 'service', track: 'service',
} as const satisfies Record<string, RoadClass>;

export function roadClassForHighway(highway: string, ramp = false): RoadClass {
  if (ramp || highway.endsWith('_link')) return 'link';
  return Object.hasOwn(roadClassByHighway, highway) ? roadClassByHighway[highway as keyof typeof roadClassByHighway] : 'local';
}

export type MappedRoad = RoadRecord & {
  kind: 'mapped';
  wayId: number;
  roadClass?: RoadClass;
  sourceRevision: string;
  providerDetails: RoadDetails;
  pieces?: RoadPiece[];
  route?: { relationId: number; network: string; ref: string };
  inherited?: RoadStretch[];
  editConflict?: string;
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

export function roadLines(road: Road): Coordinates[][] {
  return road.kind === 'mapped' && road.pieces ? road.pieces.map(piece => piece.line) : [road.line];
}

export function roadWayIds(road: MappedRoad): number[] {
  return road.pieces?.map(piece => piece.wayId) ?? [road.wayId];
}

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

export function roadSections(road: Road): {
  line: Coordinates[]; from: number; to: number; details: RoadDetails; wayId?: number; roadClass?: RoadClass;
}[] {
  if (road.kind === 'mapped' && road.pieces) {
    const { pieces } = road;
    const { length, parts } = positionRoadLines(roadLines(road));
    return parts.flatMap(({ path, start, index }) => {
      const piece = pieces[index];
      const from = start / length;
      const to = (start + path.length) / length;
      const local = (edits: RoadStretch[]) => edits.filter(stretch => stretch.from < to && stretch.to > from)
        .map(stretch => ({ details: stretch.details, from: Math.max(0, (stretch.from - from) / (to - from)),
          to: Math.min(1, (stretch.to - from) / (to - from)) }));
      const inherited = local(road.inherited ?? []);
      const stretches = local(road.stretches);
      if (!hasDetails(road.details) && !stretches.length && !inherited.length) return [];
      return splitRoadLine(path, piece.details, stretches, road.details, inherited)
        .map(section => ({ ...section, wayId: piece.wayId, roadClass: piece.roadClass }));
    });
  }
  const base = wholeRoadDetails(road);
  return splitRoadLine(positionLine(road.line), base, road.stretches)
    .map(section => ({ ...section, ...(road.kind === 'mapped' ? { wayId: road.wayId, roadClass: road.roadClass } : {}) }));
}

function splitRoadLine(position: ReturnType<typeof positionLine>, base: RoadDetails, stretches: RoadStretch[],
  whole: RoadDetails = {}, inherited: RoadStretch[] = []) {
  const breaks = [...new Set([0, 1, ...[...inherited, ...stretches].flatMap(({ from, to }) => [from, to])])]
    .sort((a, b) => a - b);
  return breaks.slice(1).map((to, i) => {
    const from = breaks[i];
    const details = { ...base };
    for (const stretch of inherited) {
      if (stretch.from <= from && stretch.to >= to) Object.assign(details, stretch.details);
    }
    Object.assign(details, whole);
    for (const stretch of stretches) {
      if (stretch.from <= from && stretch.to >= to) Object.assign(details, stretch.details);
    }
    return { line: position.section(from, to), from, to, details };
  });
}
