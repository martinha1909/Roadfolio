import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionalNameQuery, regionalPlaceSuggestions } from '../src/regional-place-search.ts';

const ottawa = [-75.6972, 45.4215];
const lake = { name: 'Hay Lake', province: 'Ontario', category: 'Lake', lat: 45.37745, lng: -78.18438,
  bbox: [-78.252778, 45.3437417, -78.139906, 45.4121978] };
const remoteLake = { ...lake, province: 'Alberta', lat: 58.835, lng: -118.8258333, bbox: null };

test('Canadian places rank an exact nearby name first and retain its category and bounds', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.hostname, 'geolocator.api.geo.ca');
    return Response.json([remoteLake, { ...lake, name: 'Hay Lakes' }, lake]);
  });
  const { places, features } = await regionalPlaceSuggestions('Hay Lake', ottawa, new AbortController().signal);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(places[0], {
    name: 'Hay Lake', category: 'Lake', detail: 'Ontario, Canada', center: [lake.lng, lake.lat],
    bounds: [[-78.252778, 45.3437417], [-78.139906, 45.4121978]], zoom: 13,
  });
  assert.deepEqual(features, []);
});

test('a partial name uses a small search area near the closest matching named feature', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.hostname === 'geolocator.api.geo.ca') {
      return Response.json(url.searchParams.get('q') === 'Hay Lake' ? [remoteLake, lake] : []);
    }
    assert.equal(url.hostname, 'ovp.dresel.systems');
    assert.ok(url.searchParams.get('data').includes(regionalNameQuery('Hay Lake Landin', [lake.lng, lake.lat])));
    return Response.json({ elements: [{
      type: 'way', id: 33862231, center: { lon: -78.1630943, lat: 45.3884179 },
      tags: { name: 'Hay Lake Landing Road', highway: 'residential' },
    }] });
  });
  const { places, features } = await regionalPlaceSuggestions('Hay Lake Landin', ottawa, new AbortController().signal);
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(places, []);
  assert.equal(features[0].properties.name, 'Hay Lake Landing Road');
  assert.equal(features[0].properties.osm_id, 33862231);
  assert.equal(features[0].properties.osm_key, 'highway');
});

test('regional prefix queries escape regular expression punctuation', () => {
  assert.ok(regionalNameQuery('St. Johns (West)', ottawa).includes(JSON.stringify('^St\\. Johns \\(West\\)')));
});
