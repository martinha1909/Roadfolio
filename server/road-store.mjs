import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openRoadStore(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 3000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS roads (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      body TEXT NOT NULL
    ) STRICT;
  `);
  const list = db.prepare('SELECT body FROM roads ORDER BY id');
  const named = db.prepare(`
    SELECT id, body ->> '$.details.name' AS name,
      body ->> '$.line[0][0]' AS lon, body ->> '$.line[0][1]' AS lat,
      CASE WHEN id GLOB 'mapped-[0-9]*' THEN body ->> '$.wayId' END AS wayId
    FROM roads WHERE name IS NOT NULL ORDER BY id
  `);
  const wayCorrections = db.prepare("SELECT body FROM roads WHERE id GLOB 'mapped-[0-9]*'");
  const find = db.prepare('SELECT body FROM roads WHERE id = ?');
  const insert = db.prepare('INSERT INTO roads VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const update = db.prepare('UPDATE roads SET version = ?, body = ? WHERE id = ? AND version = ?');
  const remove = db.prepare('DELETE FROM roads WHERE id = ? AND version = ?');

  return {
    list: () => list.all().map(({ body }) => JSON.parse(body)),
    named: () => named.all().map(({ id, name, lon, lat, wayId }) => ({ id, name, center: [lon, lat], wayId })),
    wayCorrections: () => new Map(wayCorrections.all().map(({ body }) => {
      const road = JSON.parse(body);
      return [road.wayId, road];
    })),
    get(id) {
      const row = find.get(id);
      return row && JSON.parse(row.body);
    },
    save(road, expectedVersion) {
      const body = JSON.stringify(road);
      const result = expectedVersion === 0
        ? insert.run(road.id, road.version, body)
        : update.run(road.version, body, road.id, expectedVersion);
      if (result.changes === 1) return true;
      // Retrying after a lost response can acknowledge the same committed edit.
      return find.get(road.id)?.body === body;
    },
    remove: (id, version) => remove.run(id, version).changes === 1,
    close: () => db.close(),
  };
}
