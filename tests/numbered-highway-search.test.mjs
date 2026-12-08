import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoadIdentities } from '../server/road-identities.mjs';
import { numberedHighwayQuery } from '../src/road-search.ts';

test('direct search requires a provincial highway reference', () => {
  for (const query of ['QC-301', 'qc‑301', 'Route 301, Québec, Canada']) {
    assert.equal(numberedHighwayQuery(query).ref, '301');
    assert.ok(numberedHighwayQuery(query).networks.includes('CA:QC:R'));
  }
  assert.deepEqual(numberedHighwayQuery('Autoroute 5, Québec').networks, ['CA:QC:A']);
  assert.ok(numberedHighwayQuery('ON 17').networks.includes('CA:ON:primary'));
  for (const query of ['Route 301', 'Route du Nord', 'Ottawa', '301 Main Street', 'QC-301A bridge']) {
    assert.equal(numberedHighwayQuery(query), undefined);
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
  assert.deepEqual(await lookup.searchNumberedRoute(numberedHighwayQuery('QC-301'), point), expected);
  assert.deepEqual(await lookup.searchNumberedRoute(numberedHighwayQuery('Route 301, Québec'), [-78, 45]), expected);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /\["network"="CA:QC:R"\]\["ref"="301"\]/);
  assert.match(queries[0], /out center/);
});
