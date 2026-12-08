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
    CREATE TABLE IF NOT EXISTS personal_places (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      body TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS road_rating_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO road_rating_state VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS road_rating_pieces (
      key TEXT PRIMARY KEY,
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
  const listRatings = db.prepare('SELECT version, body FROM road_rating_state LEFT JOIN road_rating_pieces ON true ORDER BY key');
  const saveRating = db.prepare('INSERT INTO road_rating_pieces VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body');
  const removeRating = db.prepare('DELETE FROM road_rating_pieces WHERE key = ?');
  const advanceRatings = db.prepare('UPDATE road_rating_state SET version = version + 1 WHERE id = 1');

  const listPlaces = db.prepare('SELECT body FROM personal_places ORDER BY id');
  const findPlace = db.prepare('SELECT body FROM personal_places WHERE id = ?');
  const insertPlace = db.prepare('INSERT INTO personal_places VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const updatePlace = db.prepare('UPDATE personal_places SET version = ?, body = ? WHERE id = ? AND version = ?');
  const deletePlace = db.prepare('DELETE FROM personal_places WHERE id = ? AND version = ?');

  function ratings() {
    const rows = listRatings.all();
    return { version: rows[0].version, pieces: rows.flatMap(row => row.body ? [JSON.parse(row.body)] : []) };
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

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
    remove: (id, version) => transaction(() => {
      if (remove.run(id, version).changes !== 1) return false;
      if (removeRating.run(id).changes) advanceRatings.run();
      return true;
    }),
    ratings,
    updateRatings: (version, change) => transaction(() => {
      const current = ratings();
      if (current.version !== version) return;
      const changes = change(current.pieces);
      if (!changes.length) return current;
      for (const piece of changes) {
        if (piece.ratings.length) saveRating.run(piece.key, JSON.stringify(piece));
        else removeRating.run(piece.key);
      }
      advanceRatings.run();
      return ratings();
    }),
    places: () => listPlaces.all().map(({ body }) => JSON.parse(body)),
    savePlace(place, expectedVersion) {
      const body = JSON.stringify(place);
      const result = expectedVersion === 0
        ? insertPlace.run(place.id, place.version, body)
        : updatePlace.run(place.version, body, place.id, expectedVersion);
      return result.changes === 1 || findPlace.get(place.id)?.body === body;
    },
    removePlace: (id, version) => deletePlace.run(id, version).changes === 1 || !findPlace.get(id),
    close: () => db.close(),
  };
}
