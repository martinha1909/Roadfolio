import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

test('places persist in the shared atlas with independent versions and validated categories', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'roadfolio-places-test-'));
  const previous = process.env.ROADFOLIO_ATLAS_DB;
  process.env.ROADFOLIO_ATLAS_DB = join(dir, 'atlas.sqlite');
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

  await start();
  assert.deepEqual(await request('/places'), { status: 200, body: [] });
  const id = 'c'.repeat(32);
  const path = '/places/' + id;
  const details = { point: [-75.8, 45.48], name: ' River bend ', categories: ['viewpoint', 'solitude'], notes: ' Windy ' };
  const road = { line: [details.point, [-75.79, 45.49]], details: {}, stretches: [], version: 0 };
  assert.equal((await request('/roads/' + id, road)).status, 200);
  const rating = { version: 0, roadVersion: 1, id, point: details.point,
    range: { from: 0, to: 1 }, value: { level: 'enjoyable', note: '' } };
  const ratings = await request('/roads/ratings', rating);
  assert.equal(ratings.status, 200);

  for (const invalid of [{ name: ' ' }, { categories: [] }, { categories: ['other'] },
    { categories: ['trailhead', 'trailhead'] }, { point: [0, 91] }]) {
    assert.equal((await request(path, { ...details, ...invalid, version: 0 })).status, 400);
  }
  const created = { id, version: 1, ...details, name: 'River bend', notes: 'Windy' };
  assert.deepEqual(await request(path, { ...details, version: 0 }), { status: 200, body: created });
  assert.deepEqual(await request(path, { ...details, version: 0 }), { status: 200, body: created });
  const edit = { ...details, point: [-75.79, 45.51], categories: ['trailhead', 'viewpoint'], notes: '', version: 1 };
  const updated = { ...edit, id, name: 'River bend', version: 2 };
  assert.deepEqual(await request(path, edit), { status: 200, body: updated });
  assert.equal((await request(path, { ...edit, notes: 'Older edit' })).status, 409);
  assert.equal((await request(path, { version: 1 }, 'DELETE')).status, 409);

  await server.close();
  await start();
  assert.deepEqual((await request('/places')).body, [updated]);
  assert.equal((await request(path, { version: 2 }, 'DELETE')).status, 200);
  assert.equal((await request(path, { version: 2 }, 'DELETE')).status, 200);
  assert.deepEqual((await request('/places')).body, []);
  assert.deepEqual(await request('/roads/ratings'), ratings);
  assert.equal((await request('/roads')).body[0].id, id);
});
