import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { isValidRatingRange, ratingRangesOnRoad, ratingRoadPieces, reverseRange } from '../src/road-rating.ts';
import { positionRoadLines } from '../src/geography.ts';
import { openRoadStore } from '../server/road-store.mjs';

const roadId = 'a'.repeat(32);
const line = [[-75.70, 45.41], [-75.69, 45.425], [-75.68, 45.41]];
const enjoyable = { level: 'enjoyable', note: 'Original note' };
const exceptional = { level: 'exceptional', note: 'View at the bend' };
const mapped = (id, wayId, coordinates, pieces = undefined) => ({
  id, kind: 'mapped', version: 1, sourceRevision: 'fixture-v1', wayId,
  line: coordinates, details: {}, stretches: [], providerDetails: {}, pieces,
});

test('a mapped way has the same rating boundaries on a route in either direction', () => {
  const road = mapped('mapped-7', 7, line);
  const route = mapped('mapped-route-9', 7, line.toReversed(), [{ wayId: 7, line: line.toReversed(), details: {} }]);
  const [{ piece, reversed }] = ratingRoadPieces(road);
  assert.deepEqual(ratingRoadPieces(route)[0].piece.line, piece.line);
  const local = { from: 0.25, to: 0.5 };
  const saved = new Map([[piece.key, { ...piece, ratings: [{ ...(reversed ? reverseRange(local) : local), ...enjoyable }] }]]);
  assert.deepEqual(ratingRangesOnRoad(road, saved), [{ ...local, ...enjoyable }]);
  assert.deepEqual(ratingRangesOnRoad(route, saved), [{ from: 0.5, to: 0.75, ...enjoyable }]);
});

test('a stretch cannot cross missing geometry between road pieces', () => {
  const parts = [{ wayId: 7, line }, { wayId: 8, line: [[-75.60, 45.41], [-75.59, 45.41]] }];
  const path = positionRoadLines(parts.map(piece => piece.line));
  assert.equal(isValidRatingRange({ from: 0, to: 0.5 }, path), true);
  assert.equal(isValidRatingRange({ from: 0, to: 1 }, path), false);
});

test('shared atlas applies, persists and clears only the selected ranges', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'roadfolio-rating-test-'));
  const db = join(dir, 'atlas.sqlite');
  const previous = process.env.ROADFOLIO_ATLAS_DB;
  process.env.ROADFOLIO_ATLAS_DB = db;
  let server;
  t.after(async () => {
    await server?.close();
    if (previous === undefined) delete process.env.ROADFOLIO_ATLAS_DB;
    else process.env.ROADFOLIO_ATLAS_DB = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const store = openRoadStore(db);
  const route = mapped('mapped-route-9', 7, line.toReversed(), [{ wayId: 7, line: line.toReversed(), details: {} }]);
  store.save(mapped('mapped-7', 7, line), 0);
  store.save(route, 0);
  store.close();
  server = await createServer({ cacheDir: join(dir, 'vite'), server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/api/roads`;
  async function request(path, body, method = body ? 'PUT' : 'GET') {
    const response = await fetch(url + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  function edit(version, range, value, overrides = {}) {
    return request('/ratings', { version, roadVersion: 1, id: roadId, point: line[0], range, value, ...overrides });
  }

  assert.equal((await request('/' + roadId, { version: 0, line, details: {}, stretches: [] })).status, 200);
  assert.equal((await edit(0, { from: 0, to: 1 }, enjoyable)).status, 200);
  assert.equal((await edit(1, { from: 0.25, to: 0.75 }, exceptional)).status, 200);
  const first = await request('/ratings');
  assert.deepEqual(first.body.pieces[0].ratings, [
    { from: 0, to: 0.25, ...enjoyable }, { from: 0.25, to: 0.75, ...exceptional }, { from: 0.75, to: 1, ...enjoyable },
  ]);
  assert.equal((await edit(1, { from: 0, to: 1 }, null)).status, 409);
  assert.equal((await edit(2, { from: 0.25, to: 0.75 }, null)).status, 200);
  assert.equal((await request('/ratings')).body.pieces[0].ratings.length, 2);

  const olderWays = { id: 'mapped-7', sourceRevision: 'fixture-v1' };
  assert.equal((await edit(3, { from: 0, to: 1 }, enjoyable, olderWays)).status, 200);
  assert.equal((await edit(4, { from: 0, to: 0.25 }, exceptional, { ...olderWays, id: 'mapped-route-9' })).status, 200);
  let state = (await request('/ratings')).body;
  const saved = new Map(state.pieces.map(piece => [piece.key, piece]));
  assert.equal(state.pieces.filter(piece => piece.wayId === 7).length, 1);
  assert.equal(ratingRangesOnRoad(mapped('mapped-7', 7, line), saved).at(-1).level, 'exceptional');

  const moved = [[-75.70, 45.41], [-75.69, 45.43], [-75.68, 45.41]];
  assert.equal((await request('/' + roadId, { version: 1, line: moved, details: {}, stretches: [] })).status, 200);
  assert.equal((await edit(5, { from: 0, to: 1 }, enjoyable)).status, 409);
  assert.equal((await edit(5, { from: 0, to: 1 }, enjoyable, { roadVersion: 2 })).status, 409);
  state = (await request('/ratings')).body;
  assert.deepEqual(state.pieces.find(piece => piece.key === roadId).line, line.toReversed());
  assert.deepEqual((await request('/ratings', {
    id: roadId, roadVersion: 2, version: 5, point: line[0], clearOldGeometry: true,
  })).body.pieces.map(piece => piece.key), ['way-7']);
});
