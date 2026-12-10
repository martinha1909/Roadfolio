import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoadIdentities } from '../server/road-identities.mjs';
import { numberedRoadQuery } from '../src/road-search.ts';
import { isValidRoadRange, isValidRoadSelection, roadSectionAt } from '../src/road-selection.ts';
import { roadCorridor } from '../src/road-corridor.ts';
import { positionRoadLines } from '../src/geography.ts';
import { roadLines } from '../src/road.ts';

test('direct search requires a provincial highway reference', () => {
  for (const query of ['QC-301', 'qc‑301', 'Route 301, Québec, Canada']) {
    assert.equal(numberedRoadQuery(query).ref, '301');
    assert.ok(numberedRoadQuery(query).networks.includes('CA:QC:R'));
  }
  assert.deepEqual(numberedRoadQuery('Autoroute 5, Québec').networks, ['CA:QC:A']);
  assert.ok(numberedRoadQuery('ON 17').networks.includes('CA:ON:primary'));
  for (const query of ['Route 301', 'Route du Nord', 'Ottawa', '301 Main Street', 'QC-301A bridge']) {
    assert.equal(numberedRoadQuery(query), undefined);
  }
});

test('a numbered lookup returns a route identity without a geocoder or full geometry', async () => {
  const point = [-75.69, 45.42];
  const candidate = (id, network, ref) => ({
    type: 'relation', id, center: { lon: -76.35, lat: 45.77 },
    tags: { name: 'R 301', network, ref },
    members: [{ type: 'way', ref: 12, role: 'alternate' }, { type: 'way', ref: 31, role: '' }],
  });
  const queries = [];
  const lookup = createRoadIdentities(async query => {
    queries.push(query);
    return [candidate(1, 'CA:QC:R', '301'), candidate(2, 'CA:ON:primary', '301'), candidate(3, 'CA:QC:R', '302')];
  });
  const expected = [{ id: 'mapped-route-1', name: 'Route 301', center: [-76.35, 45.77], wayId: 31 }];
  assert.deepEqual(await lookup.searchNumberedRoute(numberedRoadQuery('QC-301'), point), expected);
  assert.deepEqual(await lookup.searchNumberedRoute(numberedRoadQuery('Route 301, Québec'), [-78, 45]), expected);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /\["network"="CA:QC:R"\]\["ref"="301"\]/);
  assert.match(queries[0], /out center/);
});

test('a signed route uses one connected alignment through opposing carriageways', async () => {
  const { road, points } = await fixtureRoute();
  assert.deepEqual(roadLines(road), [
    [points[1], points[2]], [points[2], points[3]], [points[3], points[4]],
  ]);
  assert.ok(isValidRoadRange({ from: 0, to: 1 }, positionRoadLines(roadLines(road))));
});

test('a signed route preserves a real data gap', async () => {
  const { road } = await fixtureRoute(true);
  assert.equal(road.pieces.length, 6);
  assert.equal(isValidRoadRange({ from: 0, to: 1 }, positionRoadLines(roadLines(road))), false);
});

test('signed stretch selections follow junctions through mixed single and divided roadway', async () => {
  const points = {
    1: [-75.84, 45.41], 2: [-75.82, 45.41], 3: [-75.818, 45.41], 4: [-75.80, 45.41],
    5: [-75.809, 45.4102], 6: [-75.819, 45.4103], 7: [-75.819, 45.4097], 8: [-75.809, 45.4098],
    9: [-75.79, 45.41], 10: [-75.78, 45.41], 11: [-75.775, 45.41],
  };
  const way = (id, nodes, oneway) => ({
    id, nodes, type: 'way', tags: { highway: 'primary', oneway },
    geometry: nodes.map(node => ({ lon: points[node][0], lat: points[node][1] })),
  });
  const ways = [
    way(20, [3, 5, 4], 'yes'), way(21, [1, 2]), way(22, [4, 8, 3], 'yes'),
    way(23, [2, 6, 3, 7, 2], 'yes'), way(24, [4, 9]), way(25, [10, 11]),
  ];
  const relation = {
    type: 'relation', id: 1, tags: { route: 'road', network: 'CA:QC:R', ref: '148' },
    members: ways.map(({ id }) => ({ type: 'way', ref: id, role: '' })),
  };
  const lookup = createRoadIdentities(async query => query.startsWith('rel(') ? [relation, ...ways] : [],
    () => true, ({ id, nodes }) => ({ wayId: id, line: nodes.map(node => points[node]), providerDetails: {} }));
  const road = await lookup.byIdentity('mapped-route-1', points[1]);
  const path = positionRoadLines(roadLines(road));
  const corridor = roadCorridor(road, path);
  const start = path.project([-75.83, 45.41]).fraction;
  const a = path.project([-75.807, 45.41015556]).fraction;
  const b = path.project([-75.807, 45.40984444]).fraction;
  const cut = corridor.splitAt(a);
  assert.equal(cut.length, 2);
  const parts = corridor.sectionsAfterCut([corridor.splitAt(start), cut]);
  const middle = corridor.between(start, a);
  assert.equal(middle.cuts.size, 2);
  assert.equal(roadSectionAt(parts, path, points[5]).cuts.size, 2);
  assert.equal(roadSectionAt(parts, path, points[8]).cuts.size, 2);
  assert.ok(isValidRoadSelection({ routeRanges: middle.routeRanges }, path));
  assert.ok(corridor.between(start, b));
  assert.equal(corridor.between(start, path.project([-75.778, 45.41]).fraction), undefined);
});

test('splitting parallel carriageways succeeds when the total section count stays the same', () => {
  const east = [[-71.29, 46.724], [-71.27, 46.724]];
  const west = [[-71.29, 46.7244], [-71.27, 46.7244]];
  const road = {
    kind: 'mapped', pieces: [{ wayId: 20, line: east }, { wayId: 21, line: west }],
    route: { oneWays: { 20: 1, 21: -1 }, junctions: {} },
  };
  const path = positionRoadLines(roadLines(road));
  const corridor = roadCorridor(road, path);
  const cut = corridor.splitAt(path.project([-71.28, 46.724]).fraction);
  assert.equal(cut.length, 2);
  const result = corridor.sectionsAfterCut([cut]);
  assert.equal(result.length, corridor.sections([]).length);
  assert.equal(result.length, 2);
  assert.ok(result.every(section => section.routeRanges.length === 2
    && isValidRoadSelection({ routeRanges: section.routeRanges }, path)));
  assert.equal(corridor.sectionsAfterCut([cut, cut]), undefined);
  assert.equal(corridor.sectionsAfterCut([[0]]), undefined);
});

async function fixtureRoute(disconnected = false) {
  const points = {
    1: [-79.4, 45.4], 2: [-79.3, 45.4], 3: [-79.2, 45.4], 4: [-79.1, 45.4],
    5: [-79.25, 45.401], 6: [-79, 45.4], 7: [-78.9, 45.4],
  };
  const way = (id, nodes, oneway) => ({
    id, nodes, type: 'way', tags: { highway: 'primary', name: 'Highway 60', oneway },
  });
  const ways = [
    way(11, [1, 2]),
    way(12, [3, 5], 'yes'),
    way(13, [2, 3], 'yes'),
    way(14, [5, 2], 'yes'),
    way(15, [4, 3]),
  ];
  if (disconnected) ways.push(way(16, [6, 7]));
  const relation = {
    id: 1, type: 'relation', tags: { route: 'road', name: 'Highway 60', network: 'CA:ON:primary', ref: '60' },
    members: ways.map(({ id }) => ({ type: 'way', ref: id, role: '' })),
  };
  const lookup = createRoadIdentities(async () => [relation, ...ways], () => true, ({ id, nodes, tags }) => ({
    wayId: id, line: nodes.map(node => points[node]), providerDetails: { name: tags.name },
  }));
  return { road: await lookup.byIdentity('mapped-route-1', points[1]), points };
}

test('a missing route member is recovered only from an existing matching connector', async () => {
  const points = [[-77.398, 45.48], [-77.398, 45.47975], [-77.398, 45.47971], [-77.398, 45.478]];
  const way = (id, nodes, ref) => ({
    id, nodes, type: 'way', tags: { highway: 'secondary', name: 'Brudenell Road', ref },
    geometry: nodes.map(node => ({ lon: points[node - 1][0], lat: points[node - 1][1] })),
  });
  const members = [way(20, [1, 2], 'CR 512'), way(21, [3, 4], 'CR 512')];
  const relation = {
    id: 1, type: 'relation', tags: { route: 'road', name: 'County Road 512', network: 'CA:ON:Renfrew', ref: '512' },
    members: members.map(({ id }) => ({ type: 'way', ref: id, role: '' })),
  };
  for (const [connectors, expected] of [
    [[way(22, [3, 2], '512')], [20, 22, 21]],
    [[way(22, [3, 2], '511')], [20, 21]],
    [[way(22, [3, 2], '512'), way(23, [3, 2], '512')], [20, 21]],
  ]) {
    const lookup = createRoadIdentities(async query => {
      if (query.startsWith('rel(')) return [relation, ...members];
      assert.match(query, /node\(id:2,3\)/);
      return connectors;
    }, () => true, ({ id, geometry, tags }) => ({
      wayId: id, line: geometry.map(({ lon, lat }) => [lon, lat]), providerDetails: { name: tags.name },
    }));
    const road = await lookup.byIdentity('mapped-route-1', points[0]);
    assert.deepEqual(road.pieces.map(piece => piece.wayId), expected);
    assert.equal(isValidRoadRange({ from: 0, to: 1 }, positionRoadLines(roadLines(road))), expected.length === 3);
  }
});

test('county roads require an Ontario county name as well as a road number', () => {
  const matches = ['Renfrew County Road 515', 'renfrew county rd. 515', 'Renfrew CR-515',
    'County Road 515, Renfrew County, Ontario'];
  for (const query of matches) {
    assert.deepEqual(numberedRoadQuery(query), {
      county: true, ref: '515', networks: ['CA:ON:renfrew'], detail: 'Ontario, Canada', countryCode: 'CA',
    });
  }
  assert.deepEqual(numberedRoadQuery('Leeds and Grenville County Road 42').networks, ['CA:ON:leeds and grenville']);
  for (const query of ['County Road 515', 'County Road 515, Ontario', 'Renfrew Road 515',
    '515 Renfrew Road', 'Renfrew County Road 515, Nova Scotia']) {
    assert.equal(numberedRoadQuery(query), undefined);
  }
});

test('county route lookup matches county and number and keeps stable road identities', async () => {
  const point = [-75.69, 45.42];
  const centre = { lon: -77.4622533, lat: 45.3622449 };
  const route = (id, name, network, ref) => ({
    type: 'relation', id, center: centre, tags: { name, network, ref },
    members: [{ type: 'way', ref: 40079207, role: '' }],
  });
  const queries = [];
  const lookup = createRoadIdentities(async query => {
    queries.push(query);
    return [
      route(4127097, 'Renfrew County Road 515', 'CA:ON:Renfrew', '515'),
      route(2, 'Lanark County Road 515', 'CA:ON:Lanark', '515'),
      route(3, 'Renfrew County Road 512', 'CA:ON:Renfrew', '512'),
      route(4, 'Ontario Highway 515', 'CA:ON:primary', '515'),
      route(5, undefined, 'CA:ON:Leeds and Grenville', 'CR 42'),
    ];
  });
  const expected = [{ id: 'mapped-route-4127097', name: 'Renfrew County Road 515',
    center: [-77.4622533, 45.3622449], wayId: 40079207 }];
  assert.deepEqual(await lookup.searchNumberedRoute(numberedRoadQuery('Renfrew County Road 515'), point), expected);
  assert.deepEqual(await lookup.searchNumberedRoute(numberedRoadQuery('Renfrew CR 515'), point), expected);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /\["network"~"\^CA:ON:renfrew\$",i\]\["ref"="515"\]/);
  const [unnamed] = await lookup.searchNumberedRoute(numberedRoadQuery('Leeds and Grenville County Road 42'), point);
  assert.equal(unnamed.name, 'Leeds and Grenville County Road 42');
});
