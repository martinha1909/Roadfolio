import { createHash } from 'node:crypto';
import { fetchOverpass } from '../src/overpass.ts';
import { isRoadLine, roadClassForHighway } from '../src/road.ts';
import { positionLine } from '../src/geography.ts';
import { createRoadIdentities } from './road-identities.mjs';

const paved = new Set(['paved', 'asphalt', 'concrete', 'concrete:lanes', 'concrete:plates',
  'paving_stones', 'sett', 'cobblestone', 'metal', 'wood', 'chipseal']);
const unpaved = new Set(['unpaved', 'compacted', 'fine_gravel', 'gravel', 'rock', 'pebblestone',
  'ground', 'dirt', 'earth', 'grass', 'sand', 'mud', 'clay', 'woodchips']);
const allowed = new Set(['yes', 'permissive', 'designated']);
const restricted = new Set(['no', 'private', 'customers', 'destination', 'delivery', 'permit', 'forestry', 'agricultural']);
const nonRoads = new Set(['footway', 'steps', 'pedestrian', 'cycleway', 'bridleway', 'corridor', 'platform', 'construction', 'proposed']);

function isMappedWay(way) {
  const tags = way.tags ?? {};
  return way.type === 'way' && Number.isSafeInteger(way.id) && way.id > 0 && tags.highway
    && !nonRoads.has(tags.highway) && tags.area !== 'yes';
}

function sourceRoad(way) {
  if (!isMappedWay(way)) return;
  const { tags } = way;
  const line = way.geometry?.map(point => [point.lon, point.lat]);
  if (!isRoadLine(line)) return;
  const vehicle = tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle;
  const access = vehicle ?? tags.access;
  const providerDetails = {
    name: tags.name ?? tags.ref,
    surface: paved.has(tags.surface) ? 'paved' : unpaved.has(tags.surface) ? 'unpaved' : 'unknown',
    publicAccess: restricted.has(access) ? 'restricted' : allowed.has(access) ? 'public' : 'unknown',
    passengerCars: tags.atv === 'designated' && vehicle === 'no' ? 'atv-only' : 'unknown',
  };
  const roadClass = roadClassForHighway(tags.highway);
  const sourceRevision = createHash('sha256').update(JSON.stringify({ line, providerDetails, roadClass })).digest('hex');
  return { id: `mapped-${way.id}`, sourceRevision, kind: 'mapped', wayId: way.id, roadClass, version: 0, line,
    providerDetails, details: {}, stretches: [] };
}

async function loadWays(query, point) {
  const northAmerica = point && point[0] >= -170 && point[0] <= -50 && point[1] >= 15;
  const sources = northAmerica ? ['CA', undefined] : [undefined, 'CA'];
  for (const [index, region] of sources.entries()) {
    try {
      return await fetchOverpass(query, region, AbortSignal.timeout(9_000), true);
    } catch (error) {
      if (index === sources.length - 1) throw error;
    }
  }
}

export function createMappedLookup() {
  const cache = new Map();

  function cachedRoad(id) {
    const cached = cache.get(id);
    return cached?.expires > Date.now() ? cached.road : undefined;
  }

  function remember(road) {
    cache.delete(road.wayId);
    cache.set(road.wayId, { road, expires: Date.now() + 5 * 60_000 });
    if (cache.size > 128) cache.delete(cache.keys().next().value);
    return road;
  }

  return {
    ...createRoadIdentities(loadWays, isMappedWay, sourceRoad),
    async byId(id, point) {
      const cached = cachedRoad(id);
      if (cached) return cached;
      const ways = await loadWays(`way(id:${id})["highway"]; out geom;`, point);
      const way = ways.find(candidate => candidate.id === id);
      const road = way && sourceRoad(way);
      return road && remember(road);
    },
    async nearby(point, wayIds, probes) {
      const hits = new Map();
      for (const id of wayIds) {
        const cached = cachedRoad(id);
        if (cached) hits.set(id, cached);
      }
      const missing = wayIds.filter(id => !hits.has(id));
      const query = [
        missing.length ? `way(id:${missing.join(',')})["highway"];` : '',
        ...probes.map(([lon, lat]) => `way(around:60,${lat},${lon})["highway"];`),
      ].join('');
      if (!query) return [...hits.values()];

      const ways = await loadWays(`(${query}); out geom;`, point);
      const nearby = [];
      const requested = new Set(wayIds);
      for (const way of ways) {
        const road = sourceRoad(way);
        if (!road) continue;
        if (requested.has(road.wayId)) hits.set(road.wayId, remember(road));
        else if (probes.length) nearby.push(road);
      }
      const closest = nearby
        .map(road => {
          const line = positionLine(road.line);
          return { road, distance: Math.min(...probes.map(probe => line.project(probe).distance)) };
        })
        .filter(({ distance }) => distance <= 60)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 12).map(({ road }) => remember(road));
      return [...hits.values(), ...closest];
    },
  };
}
