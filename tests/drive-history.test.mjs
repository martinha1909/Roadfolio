import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';
import { openRoadStore } from '../server/road-store.mjs';
import { dividedRoadSections } from '../src/divided-road.ts';
import { driveCoverage } from '../src/drive-history.ts';
import { positionRoadLines } from '../src/geography.ts';
import { roadLines } from '../src/road.ts';
import { roadSelectionPieces } from '../src/road-selection.ts';

test('drive history keeps distinct monthly visits on physical stretches across route directions and atlas restarts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'roadfolio-drives-test-'));
  const database = join(dir, 'atlas.sqlite');
  const previous = process.env.ROADFOLIO_ATLAS_DB;
  process.env.ROADFOLIO_ATLAS_DB = database;
  let server;
  t.after(async () => {
    await server?.close();
    if (previous === undefined) delete process.env.ROADFOLIO_ATLAS_DB;
    else process.env.ROADFOLIO_ATLAS_DB = previous;
    await rm(dir, { recursive: true, force: true });
  });
  async function start() {
    server = await createServer({ cacheDir: join(dir, 'vite'), server: { host: '127.0.0.1', port: 0 } });
    await server.listen();
  }
  async function request(path, body, method = body ? 'PUT' : 'GET') {
    const response = await fetch(`http://127.0.0.1:${server.httpServer.address().port}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  function history(id, roadVersion = 1, source = '') {
    return request(`/drives?road=${id}&lon=-75.7&lat=45.41&version=${roadVersion}${source}`);
  }

  const id = 'a'.repeat(32);
  const [a, b, c] = [[-75.70, 45.41], [-75.69, 45.42], [-75.68, 45.43]];
  const store = openRoadStore(database);
  const mapped = { kind: 'mapped', version: 1, sourceRevision: 'fixture-v1', details: {}, stretches: [], providerDetails: {} };
  const way = { ...mapped, id: 'mapped-7', wayId: 7, line: [a, b] };
  const route = { ...mapped, id: 'mapped-route-10', wayId: 7, line: [c, b],
    pieces: [{ wayId: 8, line: [c, b] }, { wayId: 7, line: [b, a] }] };
  const lane = [[-75.6998, 45.41], [-75.6898, 45.42]];
  const divided = { ...mapped, id: 'mapped-route-11', wayId: 7, line: [a, b],
    pieces: [{ wayId: 7, line: [a, b] }, { wayId: 11, line: lane.toReversed() }],
    route: { relationId: 11, directions: { 7: 'northbound', 11: 'southbound' } } };
  store.save(way, 0);
  store.save(route, 0);
  store.save(divided, 0);
  store.close();
  await start();

  const road = { id, point: a, roadVersion: 1 };
  const stretch = { from: 0.2, to: 0.6 };
  function add(driveId, month, geometry = { road, selection: { range: stretch } }) {
    return request('/drives/' + driveId, { version: 0, month, ...geometry });
  }
  assert.equal((await request('/roads/' + id, { line: [a, b, c], details: {}, stretches: [], version: 0 })).status, 200);
  assert.deepEqual((await history(id)).body, []);
  const first = 'b'.repeat(32);
  const second = 'c'.repeat(32);
  const whole = 'd'.repeat(32);
  for (const invalid of ['2023-13', '2024-02-29', '0000-06', '2026-1']) {
    assert.equal((await add(first, invalid)).status, 400);
  }
  const entry = await add(first, '2024-02');
  assert.equal(entry.status, 200);
  assert.deepEqual(await add(first, '2024-02'), entry);
  assert.equal((await add(first, '2024-02', { road, selection: { wholeRoad: true } })).status, 409);
  assert.equal((await add(second, '2024-02')).status, 200);
  assert.equal((await add(whole, '2025-02', { road, selection: { wholeRoad: true } })).status, 200);
  const visits = (await history(id)).body;
  assert.equal(visits.filter(drive => driveCoverage(drive, [stretch]) === 'full').length, 3);
  assert.equal(visits.filter(drive => driveCoverage(drive, [{ from: 0, to: 1 }]) === 'full').length, 1);
  assert.equal(driveCoverage(visits.find(drive => drive.id === first), [{ from: 0.5, to: 0.8 }]), 'partial');
  assert.equal(driveCoverage(visits.find(drive => drive.id === first), [{ from: 0.7, to: 0.8 }]), undefined);

  const rating = { ...road, version: 0, range: stretch, value: { level: 'enjoyable', note: 'Test' } };
  assert.equal((await request('/roads/ratings', rating)).status, 200);
  assert.equal((await request('/roads/ratings', { ...rating, version: 1, value: null })).status, 200);
  assert.deepEqual((await history(id)).body, visits);

  const routeReference = { ...road, id: route.id, sourceRevision: mapped.sourceRevision };
  const boundary = roadSelectionPieces(route)[1].from;
  const ranges = [{ from: boundary * 0.5, to: boundary }, { from: boundary + (1 - boundary) * 0.25, to: 1 }];
  const paired = 'e'.repeat(32);
  assert.equal((await add(paired, '2024-11', { road: routeReference, selection: { ranges } })).status, 200);
  const versionQuery = '&source=' + mapped.sourceRevision;
  const signedHistory = (await history(route.id, 1, versionQuery)).body;
  assert.equal(signedHistory.length, 1);
  assert.equal(driveCoverage(signedHistory[0], ranges), 'full');
  const wayHistory = (await history(way.id, 1, versionQuery)).body;
  assert.equal(wayHistory.length, 1);
  assert.equal(driveCoverage(wayHistory[0], [{ from: 0, to: 0.75 }]), 'full');
  assert.equal(driveCoverage(wayHistory[0], [{ from: 0.8, to: 1 }]), undefined);

  const edit = { version: 1, month: '2026-01' };
  const revised = await request('/drives/' + first, edit);
  assert.deepEqual(revised, { status: 200, body: { id: first, version: 2, month: edit.month, inferred: false } });
  assert.deepEqual(await request('/drives/' + first, edit), revised);
  assert.equal((await request('/drives/' + first, { version: 1 }, 'DELETE')).status, 409);
  await server.close();
  const legacy = new DatabaseSync(database);
  legacy.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE legacy_drives (id TEXT PRIMARY KEY, version INTEGER NOT NULL, date TEXT NOT NULL) STRICT;
    INSERT INTO legacy_drives SELECT id, version, month || '-01' FROM drives;
    DROP TABLE drives;
    ALTER TABLE legacy_drives RENAME TO drives;
    PRAGMA user_version = 0;
  `);
  legacy.prepare('UPDATE drives SET date = ? WHERE id = ?').run('2026-01-27', first);
  legacy.prepare('UPDATE drives SET date = ? WHERE id = ?').run('2026-01-10', second);
  legacy.close();
  await start();
  const migrated = (await history(id)).body;
  assert.equal(migrated.length, 3);
  assert.deepEqual(migrated.filter(drive => drive.month === '2026-01').map(drive => [drive.id, drive.version]),
    [[first, 2], [second, 1]]);
  assert.equal(migrated.filter(drive => driveCoverage(drive, [stretch]) === 'full').length, 3);
  assert.equal((await request('/drives/' + first, { version: 2 }, 'DELETE')).status, 200);
  assert.equal((await request('/drives/' + first, { version: 2 }, 'DELETE')).status, 200);
  assert.equal((await history(id)).body.length, 2);

  assert.equal((await request('/roads/' + id, { line: [a, c], details: {}, stretches: [], version: 1 })).status, 200);
  assert.equal((await history(id)).status, 409);
  assert.equal((await add(first, '2026-02')).status, 409);
  const earlier = (await history(id, 2)).body;
  assert.equal(earlier.length, 2);
  assert.ok(earlier.every(drive => driveCoverage(drive, [stretch]) === 'earlier'));

  const newRoad = 'f'.repeat(32);
  assert.equal((await request('/roads/' + newRoad, { line: [a, b, c], details: {}, stretches: [], version: 0 })).status, 200);
  const narrow = { from: 0, to: 0.4 };
  const overlap = { from: 0.2, to: 0.8 };
  const grade = { ...rating, id: newRoad, range: narrow, version: 2 };
  assert.equal((await request('/roads/ratings', grade)).status, 200);
  const [inferred] = (await history(newRoad)).body;
  assert.equal(inferred.month, null);
  assert.equal(inferred.inferred, true);
  assert.equal(driveCoverage(inferred, [narrow]), 'full');
  assert.equal((await request('/roads/ratings', { ...grade, version: 3, value: { level: 'average' } })).status, 200);
  assert.deepEqual((await history(newRoad)).body, [inferred]);
  assert.equal((await request('/roads/ratings', { ...grade, version: 4, range: overlap })).status, 200);
  const extended = (await history(newRoad)).body;
  assert.equal(extended.length, 2);
  const additional = extended.find(item => item.id !== inferred.id);
  assert.equal(additional.inferred, true);
  assert.deepEqual(additional.ranges, [{ from: 0.4, to: 0.8 }]);
  assert.equal(driveCoverage(additional, [overlap]), 'partial');
  assert.equal(driveCoverage(additional, [{ from: 0.2, to: 0.4 }]), undefined);
  assert.equal((await request('/roads/ratings', { ...grade, version: 5, range: { from: 0, to: 0.8 }, value: null })).status, 200);
  assert.deepEqual((await history(newRoad)).body, extended);
  assert.equal((await request('/drives/' + inferred.id, { version: 1, month: '2025-12' })).body.inferred, false);
  const confirmed = (await history(newRoad)).body;
  assert.equal(confirmed.length, 2);
  assert.equal(confirmed.find(item => item.id === inferred.id).month, '2025-12');

  const undatedId = '9'.repeat(32);
  const logged = await add(undatedId, null, { road: { ...road, id: newRoad }, selection: { range: narrow } });
  assert.deepEqual(logged, { status: 200, body: { id: undatedId, version: 1, month: null, inferred: false } });
  assert.deepEqual(await add(undatedId, null, { road: { ...road, id: newRoad }, selection: { range: narrow } }), logged);
  const leftLaneRange = { from: 0, to: roadSelectionPieces(divided)[1].from };
  const pairedLanes = dividedRoadSections(divided, positionRoadLines(roadLines(divided))).sections([], [])[0];
  const signedRoad = { ...routeReference, id: divided.id };
  const prior = await add('8'.repeat(32), '2025-09', { road: signedRoad, selection: { range: leftLaneRange } });
  assert.equal(prior.status, 200);
  const beforePaired = (await history(divided.id, 1, versionQuery)).body;
  assert.equal((await request('/roads/ratings', {
    ...signedRoad, version: 6, ranges: [{ from: pairedLanes.from, to: pairedLanes.to }, pairedLanes.paired], value: { level: 'average' },
  })).status, 200);
  assert.deepEqual((await history(divided.id, 1, versionQuery)).body, beforePaired);
});

test('earlier ratings backfill uncovered geometry once and leave existing drives intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roadfolio-drives-backfill-'));
  const database = join(dir, 'atlas.sqlite');
  const roadId = 'a'.repeat(32);
  const key = 'way-7';
  const line = [[-75.7, 45.4], [-75.6, 45.4]];
  try {
    let store = openRoadStore(database);
    store.updateRatings(0, () => [{ key, roadId, line, ratings: [
      { from: 0, to: 0.4, level: 'enjoyable', note: '' },
      { from: 0.7, to: 1, level: 'average', note: '' },
    ] }]);
    store.saveDrive('b'.repeat(32), '2025-10', () => ({
      roadId, pieces: new Map([[key, { line, ranges: [{ from: 0.1, to: 0.4 }] }]]),
    }));
    store.close();
    const preBackfill = new DatabaseSync(database);
    preBackfill.exec('PRAGMA user_version = 0');
    preBackfill.close();
    store = openRoadStore(database);
    const rows = store.driveStretchesOnRoad(roadId, [key]);
    assert.equal(rows.length, 2);
    const inferred = rows.find(row => row.inferred === 1);
    assert.equal(inferred.month, null);
    assert.deepEqual(JSON.parse(inferred.body).ranges, [{ from: 0, to: 0.1 }, { from: 0.7, to: 1 }]);
    assert.equal(store.removeDrive(inferred.id, inferred.version), true);
    store.close();
    store = openRoadStore(database);
    assert.equal(store.driveStretchesOnRoad(roadId, [key]).length, 1);
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
