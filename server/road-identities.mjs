import { createHash } from 'node:crypto';

const ttl = 5 * 60_000;
const routeMember = member => member.type === 'way' && !/^(alternate|detour|link|spur|proposed)$/.test(member.role);

function orderWays(ways) {
  const remaining = new Map(ways.map(way => [way.id, way]));
  const endpoints = new Map();
  for (const way of ways) {
    for (const node of new Set([way.nodes[0], way.nodes.at(-1)])) {
      if (!endpoints.has(node)) endpoints.set(node, new Set());
      endpoints.get(node).add(way);
    }
  }

  const ordered = [];
  const terminals = ways.flatMap(way => [way.nodes[0], way.nodes.at(-1)]
    .filter(node => endpoints.get(node).size === 1).map(node => ({ node, way })));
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

function routeMatchesQuery(route, title) {
  if (!title) return false;
  const prefix = /^([a-z]{2})-/i.exec(title)?.[1].toUpperCase();
  return (!prefix || route.tags.network.toUpperCase().split(':').includes(prefix))
    && routeTokens(route.tags.ref).includes(routeTokens(title)[0]);
}

function routeName(route) {
  const { name, ref } = route.tags;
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

  function makeRoad(ways, route, ref) {
    const sources = new Map(ways.map(way => [way.id, sourceRoad(way)]));
    const usable = ways.filter(way => sources.get(way.id));
    if (!usable.length) return;
    const ordered = orderWays(usable);
    const { id: localId, anchor, name } = namedRoadIdentity(usable, ref);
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
    return remember(id, {
      id, sourceRevision, kind: 'mapped', wayId: anchor, roadClass: first.roadClass, version: 0, line: first.line,
      pieces, providerDetails, details: {}, stretches: [],
      ...(route ? { route: { relationId: route.id, network: route.tags.network, ref: route.tags.ref } } : {}),
    });
  }

  async function loadRoute(id, point, knownRoute) {
    const cachedRoad = cached(`mapped-route-${id}`);
    if (cachedRoad) return cachedRoad;
    const elements = await loadWays(`rel(id:${id})->.route; .route out body; way(r.route)["highway"]; out geom;`, point);
    const route = knownRoute ?? elements.find(element => element.type === 'relation' && element.id === id);
    if (route?.tags?.route !== 'road' || !route.tags.network || !route.tags.ref) return;
    const ways = new Map(elements.filter(usableWay).map(way => [way.id, way]));
    const members = [...new Set(route.members.filter(routeMember).map(member => member.ref))];
    return makeRoad(members.map(id => ways.get(id)).filter(Boolean), route);
  }

  async function loadConnected(seeds, key, value, point, summaries) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const query = `way(id:${seeds.map(seed => seed.id).join(',')}); complete(256) { >; way(bn)["highway"][${key}~${JSON.stringify(`^${escaped}$`)},i]; }; out ${summaries ? 'body' : 'geom'};`;
    const elements = await loadWays(query, point);
    const ref = key === 'ref' ? value : undefined;
    return connectedGroups(elements.filter(way => usableWay(way) && isMappedWay(way)
      && (summaries || sourceRoad(way)) && way.tags[key]?.toLowerCase() === value.toLowerCase()))
      .map(ways => ({ ways, road: summaries ? namedRoadIdentity(ways, ref) : makeRoad(ways, undefined, ref) }));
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

  return {
    resolve,
    identify: (wayIds, point, query) => resolve(wayIds, point, query, true),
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
