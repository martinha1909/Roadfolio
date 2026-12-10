import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { uncoveredDriveRanges } from '../src/drive-history.ts';
import { sameLine } from '../src/road-selection.ts';

const driveColumns = `(
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  month TEXT,
  inferred INTEGER NOT NULL DEFAULT 0 CHECK (inferred IN (0, 1)),
  CHECK (inferred = 0 OR month IS NULL)
) STRICT`;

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
    CREATE TABLE IF NOT EXISTS drives ${driveColumns};
    CREATE TABLE IF NOT EXISTS drive_stretches (
      drive_id TEXT NOT NULL REFERENCES drives(id) ON DELETE CASCADE,
      piece_key TEXT NOT NULL,
      road_id TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (drive_id, piece_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS drive_stretches_by_piece ON drive_stretches (piece_key);
    CREATE INDEX IF NOT EXISTS drive_stretches_by_road ON drive_stretches (road_id);
  `);
  // Keep drive_stretches intact while replacing the legacy parent table.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    transaction(() => {
      const columns = new Set(db.prepare("SELECT name FROM pragma_table_info('drives')").all().map(row => row.name));
      if (columns.has('inferred')) return;
      const priorMonth = columns.has('month') ? 'month' : 'date';
      db.exec(`
        CREATE TABLE migrated_drives ${driveColumns};
        INSERT INTO migrated_drives (id, version, month) SELECT id, version, substr(${priorMonth}, 1, 7) FROM drives;
        DROP TABLE drives;
        ALTER TABLE migrated_drives RENAME TO drives;
      `);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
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
  const listDriveStretches = db.prepare(`
    SELECT drives.id, drives.version, drives.month, drives.inferred, stretch.piece_key AS key, stretch.body
    FROM (
      SELECT * FROM drive_stretches WHERE piece_key IN (SELECT value FROM json_each(?))
      UNION
      SELECT * FROM drive_stretches WHERE road_id = ?
    ) AS stretch JOIN drives ON drives.id = stretch.drive_id
    ORDER BY month DESC, id, key
  `);
  const findDrive = db.prepare('SELECT id, version, month, inferred FROM drives WHERE id = ?');
  const insertDrive = db.prepare('INSERT INTO drives VALUES (?, 1, ?, ?) ON CONFLICT(id) DO NOTHING');
  const insertDriveStretch = db.prepare('INSERT INTO drive_stretches VALUES (?, ?, ?, ?)');
  const driveStretches = db.prepare('SELECT piece_key, road_id, body FROM drive_stretches WHERE drive_id = ?');
  const changeDriveMonth = db.prepare(`
    UPDATE drives SET month = ?, inferred = CASE WHEN ? IS NULL THEN inferred ELSE 0 END, version = version + 1
    WHERE id = ? AND version = ?
    RETURNING id, version, month, inferred
  `);
  const deleteDrive = db.prepare('DELETE FROM drives WHERE id = ? AND version = ?');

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

  function insertDriveRecord(id, month, roadId, pieces, inferred = false) {
    if (insertDrive.run(id, month, Number(inferred)).changes !== 1) return false;
    for (const [key, piece] of pieces) insertDriveStretch.run(id, key, roadId, JSON.stringify(piece));
    return true;
  }

  function driveRecord(row) {
    return { ...row, inferred: Boolean(row.inferred) };
  }

  function saveDriveRecord(id, month, { roadId, pieces }) {
    if (insertDriveRecord(id, month, roadId, pieces)) return driveRecord(findDrive.get(id));
    const existing = findDrive.get(id);
    const saved = driveStretches.all(id);
    if (existing.version === 1 && !existing.inferred && existing.month === month && saved.length === pieces.size
        && saved.every(row => row.road_id === roadId && row.body === JSON.stringify(pieces.get(row.piece_key)))) {
      return driveRecord(existing);
    }
  }

  function inferDrives(changes, previous = [], equivalent = new Map()) {
    const candidates = new Map(changes.filter(piece => piece.ratings.length).map(piece => [piece.key, piece]));
    if (!candidates.size) return;
    const coverage = new Map();
    function addCoverage(key, line, ranges) {
      const target = candidates.get(key);
      if (!target || !sameLine(target.line, line)) return;
      const covered = coverage.get(key) ?? [];
      covered.push(...ranges);
      coverage.set(key, covered);
    }
    for (const piece of previous) addCoverage(piece.key, piece.line, piece.ratings);
    for (const [key, piece] of equivalent) addCoverage(key, piece.line, piece.ranges);
    for (const row of listDriveStretches.all(JSON.stringify([...candidates.keys()]), null)) {
      const { line, ranges } = JSON.parse(row.body);
      addCoverage(row.key, line, ranges);
    }
    const byRoad = new Map();
    for (const [key, { roadId, line, ratings }] of candidates) {
      const ranges = uncoveredDriveRanges(ratings, coverage.get(key) ?? []);
      if (!ranges.length) continue;
      if (!byRoad.has(roadId)) byRoad.set(roadId, new Map());
      byRoad.get(roadId).set(key, { line, ranges });
    }
    for (const [roadId, pieces] of byRoad) {
      if (!insertDriveRecord(randomBytes(16).toString('hex'), null, roadId, pieces, true)) {
        throw new Error('Could not allocate an inferred drive ID.');
      }
    }
  }

  transaction(() => {
    if (db.prepare('PRAGMA user_version').get().user_version >= 1) return;
    // Ratings retain coverage and road identity. Earlier individual drives cannot be reconstructed from them.
    inferDrives(ratings().pieces);
    db.exec('PRAGMA user_version = 1');
  });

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
    updateRatings: (version, change, inferCoverage) => transaction(() => {
      const current = ratings();
      if (current.version !== version) return;
      const changes = change(current.pieces, saveDriveRecord);
      if (!changes.length) return current;
      if (inferCoverage) inferDrives(changes, current.pieces, inferCoverage(current.pieces));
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
    driveStretchesOnRoad: (id, keys) => listDriveStretches.all(JSON.stringify(keys), id),
    saveDrive: (id, month, getStretches) => transaction(() => saveDriveRecord(id, month, getStretches())),
    editDriveMonth(id, version, month) {
      const saved = changeDriveMonth.get(month, month, id, version) ?? findDrive.get(id);
      if (saved?.version === version + 1 && saved.month === month) return driveRecord(saved);
    },
    removeDrive: (id, version) => deleteDrive.run(id, version).changes === 1 || !findDrive.get(id),
    close: () => db.close(),
  };
}
