import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { dividedRoadSections } from '../src/divided-road.ts';
import {
  applyRating, ratingRangesOnRoad, ratingRoadPieces, uniformRating, uniformSectionRating,
} from '../src/road-rating.ts';
import { isValidRoadRange, isValidRoadSelection, roadSectionAt, roadSplitSections, reverseRange } from '../src/road-selection.ts';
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

test('editing enjoyment independently preserves existing notes on overlapping stretches', () => {
  const previous = [{ from: 0, to: 0.4, ...enjoyable }, { from: 0.5, to: 1, ...exceptional }];
  const level = 'average';
  assert.deepEqual(applyRating(previous, { from: 0.2, to: 0.8 }, { level }), [
    { from: 0, to: 0.2, ...enjoyable },
    { from: 0.2, to: 0.4, level, note: enjoyable.note },
    { from: 0.4, to: 0.5, level, note: '' },
    { from: 0.5, to: 0.8, level, note: exceptional.note },
    { from: 0.8, to: 1, ...exceptional },
  ]);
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
  assert.equal(isValidRoadRange({ from: 0, to: 0.5 }, path), true);
  assert.equal(isValidRoadRange({ from: 0, to: 1 }, path), false);
  assert.equal(isValidRoadSelection({ wholeRoad: true }, path), true);
  assert.equal(isValidRoadSelection({ wholeRoad: true }, positionRoadLines([])), false);
});

test('a uniform whole-road rating can be reopened across separate pieces', () => {
  const road = mapped('mapped-route-15', 8, line, [
    { wayId: 8, line, details: {} },
    { wayId: 9, line: [[-75.60, 45.41], [-75.59, 45.41]], details: {} },
  ]);
  const stored = new Map(ratingRoadPieces(road).map(({ piece }) => [
    piece.key, { ...piece, ratings: [{ from: 0, to: 1, ...enjoyable }] },
  ]));
  const ranges = ratingRangesOnRoad(road, stored);
  assert.equal(ranges.length, 2);
  assert.equal(uniformRating(ranges)?.level, enjoyable.level);
  assert.equal(uniformRating(ranges)?.note, enjoyable.note);
  assert.equal(uniformRating([{ ...ranges[0], note: 'Different' }, ranges[1]]), undefined);
  assert.equal(uniformRating(ranges.slice(1)), undefined);
  assert.equal(uniformRating(ranges, { from: 0.2, to: 0.3 })?.level, enjoyable.level);
});

test('split rating sections share boundaries and stop at genuine geometry gaps', () => {
  const disconnected = [[-75.60, 45.41], [-75.59, 45.41]];
  const path = positionRoadLines([line, disconnected]);
  const [boundary] = path.breaks;
  const sections = roadSplitSections(path, [0.9, 0.2]);
  assert.deepEqual(sections, [
    { from: 0, to: 0.2 }, { from: 0.2, to: boundary }, { from: boundary, to: 0.9 }, { from: 0.9, to: 1 },
  ]);
  assert.deepEqual(path.section(sections[1].from, sections[1].to).at(-1).at(-1), line.at(-1));
  assert.deepEqual(path.section(sections[2].from, sections[2].to)[0][0], disconnected[0]);
  assert.equal(isValidRoadRange({ from: 0.2, to: 0.9 }, path), false);
});

test('rating selection follows the clicked rated or unrated section', () => {
  const disconnected = [[-75.60, 45.41], [-75.59, 45.41]];
  const path = positionRoadLines([line, disconnected]);
  const [gap] = path.breaks;
  const rated = { from: 0.2, to: 0.4, ...enjoyable };
  const sections = roadSplitSections(path, [], [rated]);
  assert.deepEqual(roadSectionAt(sections, path, path.pointAt(0.3)), { from: 0.2, to: 0.4 });
  assert.deepEqual(roadSectionAt(sections, path, path.pointAt(0.5)), { from: 0.4, to: gap });
  assert.deepEqual(roadSectionAt(sections, path, line.at(-1)), { from: 0.4, to: gap });
  assert.deepEqual(roadSectionAt(sections, path, disconnected[0]), { from: gap, to: 1 });
});

test('a split on either carriageway selects both sides of the same highway section', () => {
  const north = [[-79.68, 44.2], [-79.68, 44.4]];
  const south = [[-79.6798, 44.4], [-79.6786, 44.2]];
  const road = {
    ...mapped('mapped-route-400', 8, north, [{ wayId: 8, line: north }, { wayId: 9, line: south }]),
    route: { directions: { 8: 'northbound', 9: 'southbound' } },
  };
  const path = positionRoadLines([north, south]);
  const divided = dividedRoadSections(road, path);
  for (const midway of [[-79.68, 44.3], [-79.6792, 44.3]]) {
    const split = divided.pair(path.project(midway).fraction);
    assert.equal(split.length, 2);
    const sections = divided.sections([split], []);
    assert.equal(sections.length, 2);
    assert.deepEqual(sections[0], {
      from: 0, to: split[0], paired: { from: split[1], to: 1 },
    });
    assert.equal(roadSectionAt(sections, path, [-79.68, 44.25]), sections[0]);
    assert.equal(roadSectionAt(sections, path, [-79.6798, 44.25]), sections[0]);
    assert.equal(roadSectionAt(sections, path, [-79.6798, 44.35]), sections[1]);
    const { from, to, paired } = sections[0];
    const ratings = [{ from, to, ...enjoyable }, { ...paired, ...enjoyable }];
    const reopened = divided.sections([], ratings);
    assert.deepEqual(reopened, sections);
    assert.deepEqual(uniformSectionRating(ratings, reopened[0]), ratings[0]);
  }
  assert.equal(dividedRoadSections({ ...road, route: { directions: { 8: 'northbound' } } }, path), undefined);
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
  const separated = mapped('mapped-route-15', 8, line, [
    { wayId: 8, line, details: {} },
    { wayId: 9, line: [[-75.60, 45.41], [-75.59, 45.41]], details: {} },
  ]);
  store.save(mapped('mapped-7', 7, line), 0);
  store.save(route, 0);
  store.save(separated, 0);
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

  const roadInfo = { id: separated.id, point: line[0], roadVersion: 1, sourceRevision: separated.sourceRevision };
  const acrossGap = { range: { from: 0, to: 1 }, value: enjoyable };
  assert.equal((await request('/ratings', { ...roadInfo, ...acrossGap, version: 6 })).status, 400);
  assert.equal((await request('/ratings', { ...roadInfo, ...acrossGap, wholeRoad: true, version: 6 })).status, 400);
  const rateWhole = (version, value) => request('/ratings', { ...roadInfo, wholeRoad: true, version, value });
  assert.equal((await rateWhole(6, enjoyable)).status, 200);
  const stored = (await request('/ratings')).body;
  const parts = stored.pieces.filter(piece => piece.roadId === separated.id);
  assert.deepEqual(parts.map(piece => piece.key), ['way-8', 'way-9']);
  for (const part of parts) {
    const source = ratingRoadPieces(separated).find(({ piece }) => piece.key === part.key).piece;
    assert.deepEqual(part.line, source.line);
    assert.deepEqual(part.ratings, [{ from: 0, to: 1, ...enjoyable }]);
  }
  assert.equal((await rateWhole(6, null)).status, 409);
  const removed = await rateWhole(7, null);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.pieces.map(piece => piece.key), ['way-7']);

  const paired = { ...roadInfo, version: 8, value: enjoyable };
  assert.equal((await request('/ratings', { ...paired, ranges: [{ from: 0, to: 0.1 }, { from: 0.05, to: 0.2 }] })).status, 400);
  const savedPair = await request('/ratings', { ...paired, ranges: [{ from: 0, to: 0.1 }, { from: 0.95, to: 1 }] });
  assert.equal(savedPair.status, 200);
  assert.equal(savedPair.body.version, 9);
  assert.deepEqual(savedPair.body.pieces.map(piece => piece.key), ['way-7', 'way-8', 'way-9']);
  const restored = await request('/ratings', { ...paired, version: 9, value: null,
    ranges: [{ from: 0, to: 0.1 }, { from: 0.95, to: 1 }] });
  assert.equal(restored.body.version, 10);
  assert.deepEqual(restored.body.pieces.map(piece => piece.key), ['way-7']);

  await t.test('batch ratings and dated drives are atomic and retain independent notes and history', async () => {
    const target = (road, selection, driveId) => ({ road, selection, driveId });
    const added = { id: roadId, roadVersion: 2, point: moved[0] };
    const way = { ...olderWays, roadVersion: 1, point: line[0] };
    const targets = [
      target(added, { range: { from: 0.2, to: 0.7 } }, 'b'.repeat(32)),
      target(way, { wholeRoad: true }, 'c'.repeat(32)),
    ];
    const edit = { version: 10, targets, value: { level: 'average' }, driveMonth: '2026-10' };
    const drives = async ({ id, roadVersion, sourceRevision }) => {
      const query = new URLSearchParams({ road: id, lon: '-75.70', lat: '45.41', version: roadVersion });
      if (sourceRevision) query.set('source', sourceRevision);
      const response = await fetch(url.replace('/roads', '/drives') + '?' + query);
      assert.equal(response.status, 200);
      return response.json();
    };
    const originalDrives = await drives(added);
    const stale = { ...targets[1], road: { ...way, roadVersion: 2 } };
    assert.equal((await request('/ratings/batch', { ...edit, targets: [targets[0], stale] })).status, 409);
    assert.deepEqual(await drives(added), originalDrives);
    assert.deepEqual((await request('/ratings')).body, restored.body);

    const alias = target({ ...way, id: route.id }, { wholeRoad: true }, 'd'.repeat(32));
    assert.equal((await request('/ratings/batch', { ...edit, targets: [...targets, alias] })).status, 400);
    assert.deepEqual(await drives(added), originalDrives);

    const saved = await request('/ratings/batch', edit);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.version, 11);
    assert.deepEqual(saved.body.pieces.find(piece => piece.key === 'way-7').ratings.map(rating => rating.note),
      restored.body.pieces[0].ratings.map(rating => rating.note));
    const newDrives = (await drives(added)).filter(row => !originalDrives.some(before => before.id === row.id));
    assert.equal(newDrives.length, 1);
    const { ranges, ...drive } = newDrives[0];
    assert.deepEqual(drive, { id: targets[0].driveId, version: 1, month: '2026-10', inferred: false, unmatched: false });
    assert.equal(ranges.length, 1);
    assert.ok(Math.abs(ranges[0].from - 0.2) < 1e-10 && Math.abs(ranges[0].to - 0.7) < 1e-10);
    assert.equal((await request('/ratings/batch', { ...edit, version: 11 })).status, 200);
    assert.equal((await drives(way)).filter(row => row.id === targets[1].driveId).length, 1);
    assert.equal((await drives(added)).length, originalDrives.length + 1);

    const partiallyRated = target(added, { wholeRoad: true });
    assert.equal((await request('/ratings/batch', { version: 11, targets: [partiallyRated], note: 'Trip notes' })).status, 400);
    const change = await request('/ratings', {
      ...added, ...targets[0].selection, version: 11, value: { level: 'exceptional' },
    });
    assert.equal(change.status, 200);
    const notes = await request('/ratings/batch', {
      version: change.body.version,
      targets: targets.map(({ road, selection }) => target(road, selection)),
      note: 'Trip notes',
    });
    assert.equal(notes.status, 200);
    assert.deepEqual(notes.body.pieces.map(piece => [piece.key, piece.ratings[0].level, piece.ratings[0].note]), [
      [roadId, 'exceptional', 'Trip notes'], ['way-7', 'average', 'Trip notes'],
    ]);
    assert.equal((await drives(added)).length, originalDrives.length + 1);
  });
});
