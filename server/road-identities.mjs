import { createHash } from 'node:crypto';
import { geographicDistance, isCoordinates } from '../src/geography.ts';
import { normalizeRoadName, roadNameSearchRadius } from '../src/road-search.ts';

const ttl = 5 * 60_000;
const routeMember = member => member.type === 'way' && !/^(alternate|detour|link|spur|proposed)$/.test(member.role);

function wayDirection(way) {
  const { oneway, junction } = way.tags;
  if (oneway === '-1') return -1;
  if (['yes', '1', 'true'].includes(oneway) || (!oneway && junction === 'roundabout')) return 1;
  return 0;
}

function throughRoute(ways, endpoints, terminals) {
  if (terminals.length !== 2 || ![...endpoints.values()].some(ways => ways.size > 2)) return;

  function findPath(start, finish) {
    const queue = [start];
    const previous = new Map([[start, null]]);
    for (const node of queue) {
      if (node === finish) {
        const path = [];
        for (let at = finish; at !== start;) {
          const step = previous.get(at);
          path.push(step);
          at = step.from;
        }
        return path.reverse();
      }
      for (const way of endpoints.get(node)) {
        const reverse = node !== way.nodes[0];
        if (wayDirection(way) === (reverse ? 1 : -1)) continue;
        const next = way.nodes[reverse ? 0 : way.nodes.length - 1];
        if (previous.has(next)) continue;
        previous.set(next, { way, reverse, from: node });
        queue.push(next);
      }
    }
  }

  const [first, last] = terminals.map(({ node }) => node);
  const path = findPath(first, last) ?? findPath(last, first);
  if (!path) return;
  const included = new Set(path.map(step => step.way.id));
  const alignment = new Map(path.map(({ from }, index) => [from, index]));
  const end = path.at(-1);
  alignment.set(end.way.nodes[end.reverse ? 0 : end.way.nodes.length - 1], path.length);

  // Omit only opposing one-way chains that leave and rejoin the through alignment.
  const alternatives = new Map();
  const arrivals = new Set();
  for (const way of ways) {
    if (included.has(way.id)) continue;
    const direction = wayDirection(way);
    if (!direction) return;
    const [from, to] = direction === 1 ? [way.nodes[0], way.nodes.at(-1)] : [way.nodes.at(-1), way.nodes[0]];
    if (alternatives.has(from) || arrivals.has(to)) return;
    alternatives.set(from, to);
    arrivals.add(to);
  }
  let covered = 0;
  for (const start of alternatives.keys()) {
    if (arrivals.has(start)) continue;
    let finish = start;
    while (alternatives.has(finish)) {
      finish = alternatives.get(finish);
      covered++;
    }
    if (!(alignment.get(start) > alignment.get(finish))) return;
  }
  if (covered === alternatives.size) return path;
}

function orderWays(ways, signedRoute) {
  const remaining = new Map(ways.map(way => [way.id, way]));
  const endpoints = new Map();
  for (const way of ways) {
    for (const node of new Set([way.nodes[0], way.nodes.at(-1)])) {
      if (!endpoints.has(node)) endpoints.set(node, new Set());
      endpoints.get(node).add(way);
    }
  }

  const terminals = ways.flatMap(way => [way.nodes[0], way.nodes.at(-1)]
    .filter(node => endpoints.get(node).size === 1).map(node => ({ node, way })));
  const through = signedRoute && throughRoute(ways, endpoints, terminals);
  if (through) return through;

  const ordered = [];
  let terminalIndex = 0;
  let next;
  let at;
  while (remaining.size) {
    if (!next) {
      while (terminalIndex < terminals.length && !remaining.has(terminals[terminalIndex].way.id)) terminalIndex++;
      const terminal = terminals[terminalIndex];
      next = terminal?.way ?? remaining.values().next().value;
      at = terminal?.node ?? next.nodes[0];
    }
    const first = next.nodes[0];
    const last = next.nodes.at(-1);
    ordered.push({ way: next, reverse: at !== first });
    remaining.delete(next.id);
    endpoints.get(first).delete(next);
    endpoints.get(last).delete(next);
    at = at === first ? last : first;
    next = endpoints.get(at).values().next().value;
  }
  return ordered;
}

function connectedGroups(ways) {
  const byNode = new Map();
  for (const way of ways) {
    for (const node of way.nodes) {
      if (!byNode.has(node)) byNode.set(node, []);
      byNode.get(node).push(way);
    }
  }

  const seen = new Set();
  const groups = [];
  for (const way of ways) {
    if (seen.has(way.id)) continue;
    const group = [way];
    seen.add(way.id);
    for (const item of group) {
      for (const node of item.nodes) {
        for (const neighbour of byNode.get(node) ?? []) {
          if (seen.has(neighbour.id)) continue;
          seen.add(neighbour.id);
          group.push(neighbour);
        }
        byNode.delete(node);
      }
    }
    groups.push(group);
  }
  return groups;
}

const usableWay = element => element.type === 'way' && element.nodes?.length >= 2;
const routeTokens = value => value?.match(/\d+[a-z]?/gi)?.map(token => token.toUpperCase()) ?? [];
const signedQuery = /^(?:(?:route|highway|autoroute|interstate|[a-z]{1,3})[ -]*)?\d+[a-z]?$/i;
const nameTags = ['name', 'alt_name', 'old_name', 'name:fr', 'alt_name:fr', 'old_name:fr',
  'name:en', 'alt_name:en', 'old_name:en'];
const articles = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'of', 'the']);
const mainRoads = new Set(['motorway', 'trunk', 'primary']);

function nameVariants(title) {
  const spaced = title.normalize('NFC').replace(/\p{Pd}/gu, '-').replace(/\s+/g, ' ');
  const words = spaced.split(/[ -]+/).filter(Boolean).map((word, index) => {
    const lower = word.toLowerCase();
    return index > 0 && articles.has(lower) ? lower : lower[0].toUpperCase() + lower.slice(1);
  });
  const variants = new Set([spaced, words.join(' ')]);
  for (let i = 0; i < words.length - 1 && variants.size < 6; i++) {
    if (articles.has(words[i]) || articles.has(words[i + 1])) continue;
    variants.add([...words.slice(0, i), `${words[i]}-${words[i + 1]}`, ...words.slice(i + 2)].join(' '));
  }
  return [...variants];
}

function regionalBounds([lon, lat]) {
  const latitudeRange = roadNameSearchRadius / 111_200;
  const longitudeRange = Math.min(180, latitudeRange / Math.cos(lat * Math.PI / 180));
  const wrap = value => ((value + 540) % 360) - 180;
  return [Math.max(-90, lat - latitudeRange), longitudeRange === 180 ? -180 : wrap(lon - longitudeRange),
    Math.min(90, lat + latitudeRange), longitudeRange === 180 ? 180 : wrap(lon + longitudeRange)]
    .map(value => value.toFixed(4)).join(',');
}

function routeMatchesQuery(route, title) {
  if (!title) return false;
  const prefix = /^([a-z]{2})-/i.exec(title)?.[1].toUpperCase();
  return (!prefix || route.tags.network.toUpperCase().split(':').includes(prefix))
    && routeTokens(route.tags.ref).includes(routeTokens(title)[0]);
}

function routeName(route, county = false) {
  const { name, ref, network } = route.tags;
  if (county && !name) {
    const jurisdiction = network.split(':').at(-1).replace(/ county$/i, '');
    return `${jurisdiction} County Road ${ref.replace(/^CR\s+/i, '')}`;
  }
  return (name || ref).replace(/^R\s+(?=\d)/i, 'Route ');
}

function namedRoadIdentity(ways, ref) {
  const anchor = ways.reduce((min, way) => Math.min(min, way.id), Infinity);
  const name = ways[0].tags.name ?? ways[0].tags.ref;
  return { id: `mapped-${ways.length > 1 ? 'road-' : ''}${anchor}`, anchor,
    name: ref && ways.some(way => (way.tags.name ?? way.tags.ref) !== name) ? ref : name };
}

export function createRoadIdentities(loadWays, isMappedWay, sourceRoad) {
  const cache = new Map();

  function cached(key) {
    const entry = cache.get(key);
    if (entry?.expires > Date.now()) return entry.value;
    cache.delete(key);
  }

  function remember(key, value) {
    cache.delete(key);
    cache.set(key, { value, expires: Date.now() + ttl });
    if (cache.size > 512) cache.delete(cache.keys().next().value);
    return value;
  }

  function makeRoad(ways, route, ref, named = ways) {
    const sources = new Map(ways.map(way => [way.id, sourceRoad(way)]));
    const usable = ways.filter(way => sources.get(way.id));
    if (!usable.length) return;
    const ordered = orderWays(usable, Boolean(route));
    const { id: localId, anchor, name } = namedRoadIdentity(named.filter(way => sources.get(way.id)), ref);
    if (!route && usable.length === 1) return remember(localId, sources.get(anchor));
    const pieces = ordered.map(({ way, reverse }) => {
      const road = sources.get(way.id);
      return {
        wayId: road.wayId, line: reverse ? road.line.toReversed() : road.line,
        roadClass: road.roadClass, details: road.providerDetails,
      };
    });
    const first = pieces[0];
    const id = route ? `mapped-route-${route.id}` : localId;
    const providerDetails = { ...first.details, name: route ? routeName(route) : name };
    for (const key of ['surface', 'publicAccess', 'passengerCars']) {
      if (pieces.some(piece => piece.details[key] !== providerDetails[key])) providerDetails[key] = 'unknown';
    }
    const sourceRevision = createHash('sha256').update(JSON.stringify({ pieces, providerDetails })).digest('hex');
    const directions = route && Object.fromEntries(route.members.filter(member => routeMember(member) && member.role)
      .map(({ ref, role }) => [ref, role]));
    const oneWays = route && Object.fromEntries(ordered.flatMap(({ way, reverse }) => {
      const direction = wayDirection(way);
      return direction && way.tags.junction !== 'roundabout' ? [[way.id, reverse ? -direction : direction]] : [];
    }));
    const junctions = {};
    if (route) {
      const seen = new Set(), shared = new Set();
      for (const { way } of ordered) for (const node of way.nodes) {
        if (seen.has(node)) shared.add(node);
        else seen.add(node);
      }
      for (const { way, reverse } of ordered) {
        const joins = way.nodes.flatMap((node, index) => shared.has(node)
          ? [[reverse ? way.nodes.length - 1 - index : index, node]] : []);
        if (joins.length) junctions[way.id] = Object.fromEntries(joins);
      }
    }
    const road = {
      id, sourceRevision, kind: 'mapped', wayId: anchor, roadClass: first.roadClass, version: 0, line: first.line,
      pieces, providerDetails, details: {}, stretches: [],
      ...(route ? { route: { relationId: route.id, network: route.tags.network, ref: route.tags.ref, directions, oneWays, junctions } } : {}),
    };
    return route ? road : remember(id, road);
  }

  async function routeConnectors(road, ways, point) {
    const routeRef = routeTokens(road.route.ref);
    if (routeRef.length !== 1) return [];
    const ref = routeRef[0];
    const gapEnds = new Map();
    function endNode(id, coord) {
      const way = ways.get(id);
      const { lon, lat } = way.geometry[0];
      return coord[0] === lon && coord[1] === lat ? way.nodes[0] : way.nodes.at(-1);
    }
    for (let index = 1; index < road.pieces.length; index++) {
      const previous = road.pieces[index - 1];
      const next = road.pieces[index];
      const from = previous.line.at(-1);
      const to = next.line[0];
      const distance = geographicDistance(from, to);
      if (distance <= 1 || distance > 50) continue;
      const ends = [endNode(previous.wayId, from), endNode(next.wayId, to)].sort((a, b) => a - b);
      if (ends[0] !== ends[1]) gapEnds.set(ends.join(','), ends);
    }
    if (!gapEnds.size) return [];

    // Recover a mapped route piece only when it directly connects both open ends.
    const nodes = [...new Set([...gapEnds.values()].flat())].join(',');
    const query = `node(id:${nodes})->.ends; way(bn.ends)["highway"]["ref"]; out geom;`;
    const nearby = await loadWays(query, point).catch(() => []);
    const connectors = new Map();
    for (const way of nearby) {
      if (!usableWay(way) || ways.has(way.id) || !sourceRoad(way)) continue;
      const refs = routeTokens(way.tags.ref);
      if (refs.length !== 1 || refs[0] !== ref) continue;
      const key = [way.nodes[0], way.nodes.at(-1)].sort((a, b) => a - b).join(',');
      if (!gapEnds.has(key)) continue;
      connectors.set(key, connectors.has(key) ? null : way);
    }
    return [...connectors.values()].filter(Boolean);
  }

  async function loadRoute(id, point, knownRoute) {
    const cachedRoad = cached(`mapped-route-${id}`);
    if (cachedRoad) return cachedRoad;
    const elements = await loadWays(`rel(id:${id})->.route; .route out body; way(r.route)["highway"]; out geom;`, point);
    const route = knownRoute ?? elements.find(element => element.type === 'relation' && element.id === id);
    if (route?.tags?.route !== 'road' || !route.tags.network || !route.tags.ref) return;
    const ways = new Map(elements.filter(usableWay).map(way => [way.id, way]));
    const members = [...new Set(route.members.filter(routeMember).map(member => member.ref))];
    const memberWays = members.map(id => ways.get(id)).filter(Boolean);
    let road = makeRoad(memberWays, route);
    if (!road) return;
    const connectors = await routeConnectors(road, ways, point);
    if (connectors.length) road = makeRoad([...memberWays, ...connectors], route);
    return remember(road.id, road);
  }

  async function loadConnected(seeds, key, value, point, summaries) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const output = summaries ? 'body' : 'geom';
    const matches = way => usableWay(way) && isMappedWay(way) && (summaries || sourceRoad(way))
      && way.tags[key]?.toLowerCase() === value.toLowerCase();
    let elements;
    if (point && key === 'name' && seeds.some(way => mainRoads.has(way.tags.highway))) {
      const tagged = [...new Set(seeds.map(way => way.tags.name))]
        .map(name => `way["name"=${JSON.stringify(name)}];`);
      const query = `(${tagged.join('')}); way._["highway"](${regionalBounds(point)})->.named;
node(w.named:1,-1)->.ends;
(.named; way(bn.ends)["highway"]["bridge"]["bridge"!="no"]; way(bn.ends)["highway"]["tunnel"]["tunnel"!="no"];
way(bn.ends)["highway"][!"name"][!"ref"](if:length()<500);); out ${output} 1201;`;
      const regional = await loadWays(query, point).catch(() => []);
      const named = regional.filter(matches);
      const namedIds = new Set(named.map(way => way.id));
      if (regional.length < 1201 && seeds.every(way => namedIds.has(way.id))) {
        const endpoints = new Map();
        for (const way of named) {
          for (const node of [way.nodes[0], way.nodes.at(-1)]) {
            if (!endpoints.has(node)) endpoints.set(node, new Set());
            endpoints.get(node).add(way.tags.highway);
          }
        }
        // A structure joins a road only when the named road continues at both of its ends.
        const connectors = regional.filter(way => !namedIds.has(way.id) && usableWay(way) && isMappedWay(way)
          && endpoints.get(way.nodes[0])?.has(way.tags.highway)
          && endpoints.get(way.nodes.at(-1))?.has(way.tags.highway));
        elements = [...named, ...connectors];
      }
    }
    if (!elements) {
      const query = `way(id:${seeds.map(seed => seed.id).join(',')}); complete(256) { >; way(bn)["highway"][${key}~${JSON.stringify(`^${escaped}$`)},i]; }; out ${output};`;
      elements = (await loadWays(query, point)).filter(matches);
    }
    const ref = key === 'ref' ? value : undefined;
    return connectedGroups(elements).flatMap(ways => {
      const named = ways.filter(matches);
      if (!named.length) return [];
      return [{ ways, road: summaries ? namedRoadIdentity(named, ref) : makeRoad(ways, undefined, ref, named) }];
    });
  }

  async function resolve(wayIds, point, query, summaries = false) {
    const title = query?.split(',')[0].trim();
    const requestedRoute = title && signedQuery.test(title) ? title : undefined;
    const seedKey = id => `seed-${summaries ? 'summary' : 'road'}-${requestedRoute?.toUpperCase() ?? ''}-${id}`;
    const loaded = new Map();
    const missing = wayIds.filter(id => {
      const roads = cached(seedKey(id));
      if (roads) loaded.set(id, roads);
      return !roads;
    });
    if (missing.length) {
      const relationQuery = `way(id:${missing.join(',')})["highway"]->.seeds; .seeds out ${summaries ? 'body' : 'geom'}; rel(bw.seeds)["type"="route"]["route"="road"]["network"]["ref"]; out body;`;
      const elements = await loadWays(relationQuery, point);
      const seeds = elements.filter(way => usableWay(way) && isMappedWay(way) && (summaries || sourceRoad(way)));
      const relations = elements.filter(element => element.type === 'relation');
      const byMember = new Map(seeds.map(seed => [seed.id, []]));
      for (const route of relations) {
        for (const member of route.members.filter(routeMember)) byMember.get(member.ref)?.push(route);
      }
      const signed = new Map();
      const connected = new Map();
      for (const seed of seeds) {
        try {
          const options = byMember.get(seed.id);
          const matchingRoutes = options.filter(route => routeMatchesQuery(route, requestedRoute));
          const routes = matchingRoutes.length ? matchingRoutes : options;
          if (routes.length) {
            const chosen = [];
            for (const route of routes) {
              if (!signed.has(route.id)) {
                const identity = { id: `mapped-route-${route.id}`, name: routeName(route), signed: true };
                signed.set(route.id, summaries ? identity : await loadRoute(route.id, point, route));
              }
              const road = signed.get(route.id);
              if (road) chosen.push(road);
            }
            if (chosen.length) {
              loaded.set(seed.id, chosen);
              remember(seedKey(seed.id), chosen);
              continue;
            }
          }
          const key = seed.tags.ref ? 'ref' : seed.tags.name ? 'name' : undefined;
          if (!key) {
            const road = summaries ? namedRoadIdentity([seed]) : makeRoad([seed]);
            loaded.set(seed.id, [road]);
            remember(seedKey(seed.id), [road]);
            continue;
          }
          const value = seed.tags[key];
          const groupKey = `${key}=${value.toLowerCase()}`;
          if (!connected.has(groupKey)) {
            const sameTag = seeds.filter(other => other.tags[key]?.toLowerCase() === value.toLowerCase());
            connected.set(groupKey, await loadConnected(sameTag, key, value, point, summaries));
          }
          const group = connected.get(groupKey).find(({ ways }) => ways.some(way => way.id === seed.id));
          const road = group?.road ?? (summaries ? namedRoadIdentity([seed]) : makeRoad([seed]));
          loaded.set(seed.id, [road]);
          remember(seedKey(seed.id), [road]);
        } catch (error) {
          // A partial request must not turn a provider failure into editable way fragments.
          throw new Error('Could not resolve the whole road.', { cause: error });
        }
      }
    }
    const matches = new Map();
    for (const [id, roads] of loaded) {
      for (const road of roads) {
        if (!matches.has(road.id)) matches.set(road.id, { road, matches: [] });
        matches.get(road.id).matches.push(id);
      }
    }
    return [...matches.values()];
  }

  async function searchName(title, point) {
    const variants = nameVariants(title);
    const key = `name-${point.join(',')}-${JSON.stringify(variants)}`;
    const existing = cached(key);
    if (existing) return existing;

    // Fetch indexed tag values first and apply the regional filter to their union.
    const selectors = nameTags.flatMap(tag => variants.map(name =>
      `way[${JSON.stringify(tag)}=${JSON.stringify(name)}];`));
    const ways = await loadWays(`(${selectors.join('')}); way._["highway"](${regionalBounds(point)}); out center;`, point);
    const byName = new Map();
    const locations = new Map();
    for (const way of ways) {
      const center = [way.center?.lon, way.center?.lat];
      if (!isMappedWay(way) || !usableWay(way) || !isCoordinates(center)) continue;
      const distance = geographicDistance(point, center);
      if (distance > roadNameSearchRadius) continue;
      const name = normalizeRoadName(way.tags.ref ?? way.tags.name ?? title);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(way);
      locations.set(way.id, { center, distance });
    }

    const candidates = [...byName.values()].flatMap(connectedGroups).map(ways => {
      const nearest = ways.reduce((a, b) => locations.get(a.id).distance <= locations.get(b.id).distance ? a : b);
      return { id: nearest.id, extent: ways.some(way => mainRoads.has(way.tags.highway)) ? ways.length : 0,
        ...locations.get(nearest.id) };
    }).sort((a, b) => b.extent - a.extent || a.distance - b.distance).slice(0, 5);
    const results = await resolve(candidates.map(candidate => candidate.id), candidates[0]?.center ?? point, title, true);
    const matches = new Map();
    for (const { id, center } of candidates) {
      for (const { road, matches: wayIds } of results) {
        if (wayIds.includes(id) && !matches.has(road.id)) matches.set(road.id, { road, center, wayId: id });
      }
    }
    return remember(key, [...matches.values()]);
  }

  async function searchNumberedRoute({ networks, ref, county }, point) {
    const key = `numbered-${county ? 'county-' : ''}${networks.join(',')}-${ref}`;
    let matches = cached(key);
    if (!matches) {
      const refs = county ? [ref, `CR ${ref}`] : [ref];
      const selectors = networks.flatMap(network => {
        const filter = county ? `~${JSON.stringify(`^${network}$`)},i` : `=${JSON.stringify(network)}`;
        return refs.map(number =>
          `rel["type"="route"]["route"="road"]["network"${filter}]["ref"=${JSON.stringify(number)}];`);
      });
      const elements = await loadWays(`(${selectors.join('')}); out center 20;`, point);
      matches = elements.flatMap(route => {
        const center = [route.center?.lon, route.center?.lat];
        const network = route.tags?.network;
        const networkMatches = county ? networks.some(value => value.toLowerCase() === network?.toLowerCase())
          : networks.includes(network);
        if (route.type !== 'relation' || !Number.isSafeInteger(route.id) || route.id < 1
            || !networkMatches || !refs.includes(route.tags?.ref)
            || !isCoordinates(center)) return [];
        const wayId = route.members?.find(routeMember)?.ref;
        if (!Number.isSafeInteger(wayId) || wayId < 1) return [];
        return [{ id: `mapped-route-${route.id}`, name: routeName(route, county), center, wayId }];
      });
      remember(key, matches);
    }
    return [...matches].sort((a, b) => geographicDistance(point, a.center) - geographicDistance(point, b.center)).slice(0, 5);
  }

  return {
    resolve,
    identify: (wayIds, point, query) => resolve(wayIds, point, query, true),
    searchName, searchNumberedRoute,
    async byIdentity(id, point) {
      const existing = cached(id);
      if (existing) return existing;
      const parts = /^mapped-(road|route)-(\d+)$/.exec(id);
      if (!parts) return;
      if (parts[1] === 'route') return loadRoute(Number(parts[2]), point);
      return (await resolve([Number(parts[2])], point)).find(({ road }) => road.id === id)?.road;
    },
  };
}
