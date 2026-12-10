import { resolve } from 'node:path';
import { dividedRoadSections } from '../src/divided-road.ts';
import { isCoordinates, positionLine, positionRoadLines } from '../src/geography.ts';
import { isDriveMonth, mergeDriveRanges, uncoveredDriveRanges } from '../src/drive-history.ts';
import { addedRoadId, hasDetails, isRoadEdits, isRoadLine, roadLines } from '../src/road.ts';
import { isPlaceDetails } from '../src/personal-place.ts';
import { createMappedLookup } from './mapped-roads.mjs';
import { openRoadStore } from './road-store.mjs';
import { namedRoadQuery, numberedRoadQuery } from '../src/road-search.ts';
import { applyRating, maxBatchRatingStretches, maxRatingNoteLength, ratingLevels, ratingRoadPieces } from '../src/road-rating.ts';
import { isValidRoadSelection, overlaps, rangeOnPiece, rangeOnRoad, roadSelectionPieces, sameLine, selectionRanges } from '../src/road-selection.ts';

const mappedRoadId = /^mapped-([1-9][0-9]{0,14})$/;
const identityId = /^mapped-(?:road|route)-[1-9][0-9]{0,14}$/;
const maxBody = 1024 * 1024;
const roadReferenceKeys = ['id', 'point', 'roadVersion', 'sourceRevision'];

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readEdit(request, keys, subject = 'road') {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, `Send the ${subject} edit as JSON.`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBody) chunks.push(chunk);
  }
  if (size > maxBody) throw new RequestError(413, `This ${subject} edit is too large.`);
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError(400, 'Invalid JSON.');
  }
  if (!body || !Number.isSafeInteger(body.version) || body.version < 0
      || Object.keys(body).some(key => !keys.includes(key))) {
    throw new RequestError(400, `Invalid ${subject} edit.`);
  }
  return body;
}

function reply(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function isRoadReference(road) {
  return road && typeof road.id === 'string' && [addedRoadId, mappedRoadId, identityId].some(pattern => pattern.test(road.id))
    && isCoordinates(road.point) && Number.isSafeInteger(road.roadVersion) && road.roadVersion >= 0
    && (road.sourceRevision === undefined || typeof road.sourceRevision === 'string');
}

function withLegacyEdits(road, store) {
  const saved = store.get(road.id);
  if (saved) return saved;
  if (!road.pieces) return road;

  const corrections = store.wayCorrections();
  if (!road.pieces.some(piece => corrections.has(piece.wayId))) return road;

  const { length, parts } = positionRoadLines(roadLines(road));
  const inherited = [];
  const stretches = [];
  for (const { path, start, index } of parts) {
    const previous = corrections.get(road.pieces[index].wayId);
    if (!previous) continue;
    const fraction = local => (start + local * path.length) / length;
    if (hasDetails(previous.details)) inherited.push({ from: fraction(0), to: fraction(1), details: previous.details });
    const old = positionLine(previous.line);
    for (const edit of previous.stretches) {
      const a = path.project(old.pointAt(edit.from));
      const b = path.project(old.pointAt(edit.to));
      if (a.distance > 30 || b.distance > 30 || a.fraction === b.fraction) {
        // Keep the existing saved record on its original geometry.
        return { ...road, editConflict: 'An earlier correction could not be placed on the updated road geometry.' };
      }
      stretches.push({ from: fraction(Math.min(a.fraction, b.fraction)),
        to: fraction(Math.max(a.fraction, b.fraction)), details: edit.details });
    }
  }
  return inherited.length || stretches.length ? { ...road, inherited, stretches } : road;
}

function validRating(value) {
  return value && Object.hasOwn(ratingLevels, value.level) && (value.note === undefined || validNote(value.note));
}

function validNote(note) {
  return typeof note === 'string' && note.length <= maxRatingNoteLength;
}

function isSelectionObject(selection) {
  return selection && typeof selection === 'object' && !Array.isArray(selection)
    && Object.keys(selection).every(key => ['wholeRoad', 'range', 'ranges', 'routeRanges'].includes(key));
}

function validSelection(road, selection) {
  return (!('routeRanges' in selection) || !!road.route)
    && isValidRoadSelection(selection, positionRoadLines(roadLines(road)));
}

function ratingChanges(road, edit, current) {
  const changes = [];
  const selected = selectionRanges(edit);
  for (const positioned of ratingRoadPieces(road)) {
    const { piece } = positioned;
    const previous = current.get(piece.key);
    const changed = previous && !sameLine(previous.line, piece.line);
    if (edit.clearOldGeometry) {
      if (changed) changes.push({ ...piece, ratings: [] });
      continue;
    }
    const localRanges = selected.map(range => rangeOnPiece(range, positioned)).filter(Boolean);
    if (!localRanges.length) continue;
    if (changed) throw new RequestError(409, 'This stretch has ratings on an older road line. Review them before saving.');
    const ratings = localRanges.reduce((ratings, range) => {
      if (edit.note === undefined) return applyRating(ratings, range, edit.value);
      if (uncoveredDriveRanges([range], ratings).length) {
        throw new RequestError(400, 'Choose a rating before adding notes to unrated stretches.');
      }
      return ratings.filter(rating => overlaps(rating, range)).reduce((updated, rating) => applyRating(updated, {
        from: Math.max(range.from, rating.from), to: Math.min(range.to, rating.to),
      }, { level: rating.level, note: edit.note }), ratings);
    }, previous?.ratings ?? []);
    if (JSON.stringify(ratings) !== JSON.stringify(previous?.ratings ?? [])) {
      const updated = { ...piece, ratings };
      changes.push(updated);
      current.set(piece.key, updated);
    }
  }
  return changes;
}

function drivePieces(positions, selected) {
  const pieces = new Map();
  for (const piece of positions) {
    const ranges = selected.map(range => rangeOnPiece(range, piece)).filter(Boolean);
    if (ranges.length) pieces.set(piece.key, { line: piece.line, ranges });
  }
  return pieces;
}

export function roadApi() {
  function register(server) {
    const databasePath = resolve(process.env.ROADFOLIO_ATLAS_DB ?? 'exploration-data/roads.sqlite');
    const mapped = createMappedLookup();
    let store;
    server.httpServer?.once('close', () => store?.close());

    async function getRoad(id, point) {
      const saved = store.get(id);
      if (saved) return saved;
      const wayId = Number(mappedRoadId.exec(id)?.[1]);
      if (wayId || identityId.test(id)) {
        const road = await (wayId ? mapped.byId(wayId, point) : mapped.byIdentity(id, point)).catch(() => {
          throw new RequestError(502, 'The default road data could not be loaded. Try again.');
        });
        if (road) return withLegacyEdits(road, store);
      }
      throw new RequestError(404, 'This road could not be found.');
    }

    function currentRoad(road, { id, roadVersion, sourceRevision }) {
      const saved = store.get(id);
      const current = saved ?? road;
      if ((!saved && road.version !== 0) || current.version !== roadVersion
          || (current.kind === 'mapped' && current.sourceRevision !== sourceRevision)) {
        throw new RequestError(409, 'The road changed. Reopen it to check the stretch.');
      }
      return current;
    }

    function equivalentDriveCoverage(road, previous) {
      const divided = dividedRoadSections(road, positionRoadLines(roadLines(road)));
      if (!divided) return new Map();
      const positions = new Map(roadSelectionPieces(road).map(piece => [piece.key, piece]));
      const direct = [];
      function useRanges(key, { line, ranges }) {
        const piece = positions.get(key);
        if (piece && sameLine(line, piece.line)) direct.push(...ranges.map(range => rangeOnRoad(range, piece)));
      }
      for (const piece of previous) useRanges(piece.key, { line: piece.line, ranges: piece.ratings });
      for (const { key, body } of store.driveStretchesOnRoad(road.id, [...positions.keys()])) useRanges(key, JSON.parse(body));
      if (!direct.length) return new Map();
      const covered = mergeDriveRanges(direct);
      const sections = divided.sections([], covered) ?? [];
      const equivalent = sections.flatMap(({ from, to, paired }) => {
        const primary = { from, to };
        if (!uncoveredDriveRanges([primary], covered).length || !uncoveredDriveRanges([paired], covered).length) {
          return [primary, paired];
        }
        return [];
      });
      return drivePieces(positions.values(), mergeDriveRanges(equivalent));
    }

    async function editRatings(request) {
      const edit = await readEdit(request, ['version', ...roadReferenceKeys,
        'range', 'ranges', 'routeRanges', 'wholeRoad', 'value', 'clearOldGeometry']);
      const { id, point, range, ranges, routeRanges, wholeRoad, value, clearOldGeometry } = edit;
      if (!isRoadReference(edit)) throw new RequestError(400, 'Choose a road to rate.');
      if (clearOldGeometry === true) {
        if (range !== undefined || ranges !== undefined || routeRanges !== undefined || wholeRoad !== undefined || value !== undefined) {
          throw new RequestError(400, 'Removing older ratings must be a separate action.');
        }
      } else if (clearOldGeometry !== undefined || (value !== null && !validRating(value))) {
        throw new RequestError(400, 'Choose a valid rating for the whole road or a stretch.');
      }
      const road = await getRoad(id, point);
      let selectedRoad;
      const updated = store.updateRatings(edit.version, pieces => {
        const current = currentRoad(road, edit);
        if (!clearOldGeometry && !validSelection(current, edit)) {
          throw new RequestError(400, wholeRoad ? 'This road has no ratable geometry.' : 'Choose endpoints on a continuous part of the road.');
        }
        selectedRoad = current;
        return ratingChanges(current, {
          ...edit, value: value ? { level: value.level, note: value.note?.trim() } : value,
        }, new Map(pieces.map(piece => [piece.key, piece])));
      }, value && (previous => equivalentDriveCoverage(selectedRoad, previous)));
      if (!updated) throw new RequestError(409, 'Ratings changed on another device. Review the refreshed ratings before saving.');
      return updated;
    }

    async function editBatchRatings(request) {
      const { version, targets, value, note, driveMonth } = await readEdit(request, ['version', 'targets', 'value', 'note', 'driveMonth'], 'batch');
      const addingDrive = driveMonth !== undefined;
      if ((!addingDrive && !value && note === undefined) || (value !== undefined && !validRating(value))
          || (note !== undefined && (value !== undefined || !validNote(note)))
          || (addingDrive && !isDriveMonth(driveMonth))
          || !Array.isArray(targets) || targets.length < 1 || targets.length > maxBatchRatingStretches
          || targets.some(target => !target || !isRoadReference(target.road) || !isSelectionObject(target.selection)
            || (addingDrive ? typeof target.driveId !== 'string' || !addedRoadId.test(target.driveId) : target.driveId !== undefined))
          || (addingDrive && new Set(targets.map(target => target.driveId)).size !== targets.length)) {
        throw new RequestError(400, 'Choose valid stretches and a rating or drive to apply.');
      }
      const loaded = new Map();
      for (const { road } of targets) {
        if (!loaded.has(road.id)) loaded.set(road.id, getRoad(road.id, road.point));
      }
      const roads = new Map(await Promise.all([...loaded].map(async ([id, road]) => [id, await road])));
      const selectedRoads = new Map();
      const updated = store.updateRatings(version, (previous, saveDrive) => {
        const ratings = new Map(previous.map(piece => [piece.key, piece]));
        const changes = new Map();
        const coverage = new Map();
        for (const { road, selection, driveId } of targets) {
          const current = currentRoad(roads.get(road.id), road);
          if (!validSelection(current, selection)) throw new RequestError(400, 'A selected stretch is no longer valid.');
          selectedRoads.set(current.id, current);
          const pieces = drivePieces(roadSelectionPieces(current), selectionRanges(selection));
          for (const [key, piece] of pieces) {
            const earlier = coverage.get(key);
            if (earlier && (!sameLine(earlier.line, piece.line)
                || piece.ranges.some(range => earlier.ranges.some(saved => overlaps(range, saved))))) {
              throw new RequestError(400, 'Two selected stretches cover the same road. Remove one and try again.');
            }
            coverage.set(key, { line: piece.line, ranges: [...(earlier?.ranges ?? []), ...piece.ranges] });
          }
          if (addingDrive && !saveDrive(driveId, driveMonth, { roadId: current.id, pieces })) {
            throw new RequestError(409, 'A drive changed on another device. Review the selection before saving.');
          }
          if (value || note !== undefined) {
            const edit = value ? { ...selection, value: { level: value.level, note: value.note?.trim() } }
              : { ...selection, note: note.trim() };
            for (const piece of ratingChanges(current, edit, ratings)) changes.set(piece.key, piece);
          }
        }
        return [...changes.values()];
      }, value && !addingDrive && (previous => {
        const equivalent = new Map();
        for (const road of selectedRoads.values()) {
          for (const [key, piece] of equivalentDriveCoverage(road, previous)) {
            const earlier = equivalent.get(key);
            if (!earlier || sameLine(earlier.line, piece.line)) {
              equivalent.set(key, { line: piece.line, ranges: [...(earlier?.ranges ?? []), ...piece.ranges] });
            }
          }
        }
        return equivalent;
      }));
      if (!updated) throw new RequestError(409, 'Ratings changed on another device. Review the refreshed ratings before saving.');
      return updated;
    }

    async function drivesOnRoad(query) {
      const reference = {
        id: query.get('road'), point: [Number(query.get('lon')), Number(query.get('lat'))],
        roadVersion: Number(query.get('version')), sourceRevision: query.get('source') ?? undefined,
      };
      if (!['lon', 'lat', 'version'].every(key => query.has(key)) || !isRoadReference(reference)) {
        throw new RequestError(400, 'Choose a road to view its drive history.');
      }
      const road = currentRoad(await getRoad(reference.id, reference.point), reference);
      const pieces = new Map(roadSelectionPieces(road).map(piece => [piece.key, piece]));
      const drives = new Map();
      for (const { id, version, month, inferred, key, body } of store.driveStretchesOnRoad(road.id, [...pieces.keys()])) {
        const drive = drives.get(id) ?? { id, version, month, inferred: Boolean(inferred), ranges: [], unmatched: false };
        const saved = JSON.parse(body);
        const piece = pieces.get(key);
        if (piece && sameLine(piece.line, saved.line)) {
          for (const range of saved.ranges) drive.ranges.push(rangeOnRoad(range, piece));
        } else {
          drive.unmatched = true;
        }
        drives.set(id, drive);
      }
      return [...drives.values()].map(drive => ({ ...drive, ranges: mergeDriveRanges(drive.ranges) }));
    }

    async function createDrive(id, month, reference, selection) {
      if (!isRoadReference(reference) || !isSelectionObject(selection)) {
        throw new RequestError(400, 'Choose the road stretch you drove.');
      }
      const road = await getRoad(reference.id, reference.point);
      return store.saveDrive(id, month, () => {
        const current = currentRoad(road, reference);
        if (!validSelection(current, selection)) {
          throw new RequestError(400, 'Choose the road stretch you drove.');
        }
        return { roadId: current.id, pieces: drivePieces(roadSelectionPieces(current), selectionRanges(selection)) };
      });
    }

    function atlasEndpoint(path, handle) {
      server.middlewares.use(path, async (request, response) => {
        try {
          store ??= openRoadStore(databasePath);
          const url = new URL(request.url, 'http://roadfolio.local');
          await handle(request, response, url);
        } catch (error) {
          if (error instanceof RequestError) {
            reply(response, error.status, { message: error.message });
          } else {
            console.error('Roadfolio atlas request failed:', error);
            reply(response, 500, { message: 'The shared atlas could not complete the request. Try again.' });
          }
        }
      });
    }

    atlasEndpoint('/api/drives', async (request, response, url) => {
      const id = url.pathname.slice(1);
      const { method } = request;
      if (!id && method === 'GET') return reply(response, 200, await drivesOnRoad(url.searchParams));
      if (!addedRoadId.test(id)) throw new RequestError(404, 'This drive could not be found.');
      if (method === 'DELETE') {
        const { version } = await readEdit(request, ['version'], 'drive');
        if (version < 1) throw new RequestError(400, 'Choose a saved drive.');
        if (store.removeDrive(id, version)) return reply(response, 200, {});
      } else if (method === 'PUT') {
        const { version, month, road, selection } = await readEdit(request, ['version', 'month', 'road', 'selection'], 'drive');
        if (!isDriveMonth(month)) throw new RequestError(400, 'Enter a month and year or mark the date unknown.');
        if (version > 0 && (road !== undefined || selection !== undefined)) {
          throw new RequestError(400, 'Choose a new month and year for this drive.');
        }
        const saved = version === 0 ? await createDrive(id, month, road, selection) : store.editDriveMonth(id, version, month);
        if (saved) return reply(response, 200, saved);
      } else {
        throw new RequestError(405, 'Unsupported drive operation.');
      }
      throw new RequestError(409, 'This drive changed on another device. Review the refreshed drive history.');
    });

    atlasEndpoint('/api/places', async (request, response, url) => {
      const id = url.pathname.slice(1);
      const { method } = request;
      if (!id && method === 'GET') return reply(response, 200, store.places());
      if (!/^[a-f0-9]{32}$/.test(id)) throw new RequestError(404, 'This place could not be found.');
      if (method === 'DELETE') {
        const { version } = await readEdit(request, ['version'], 'place');
        if (!store.removePlace(id, version)) {
          throw new RequestError(409, 'This place changed on another device. Reopen it before deleting.');
        }
        return reply(response, 200, {});
      }
      if (method !== 'PUT') throw new RequestError(405, 'Unsupported place operation.');
      const edit = await readEdit(request, ['version', 'point', 'name', 'categories', 'notes'], 'place');
      if (!isPlaceDetails(edit)) throw new RequestError(400, 'Choose a location, a name and at least one valid category.');
      const { version, point, name, categories, notes } = edit;
      const place = { id, version: version + 1, point, name: name.trim(), categories, notes: notes.trim() };
      if (!store.savePlace(place, version)) {
        throw new RequestError(409, 'This place changed on another device. Reopen it before saving.');
      }
      reply(response, 200, place);
    });

    atlasEndpoint('/api/roads', async (request, response, url) => {
      const id = url.pathname.slice(1);
      const method = request.method;
      if (id === 'ratings/batch') {
        if (method === 'PUT') return reply(response, 200, await editBatchRatings(request));
        throw new RequestError(405, 'Unsupported batch rating operation.');
      }
      if (id === 'ratings') {
        if (method === 'GET') return reply(response, 200, store.ratings());
        if (method === 'PUT') return reply(response, 200, await editRatings(request));
        throw new RequestError(405, 'Unsupported rating operation.');
      }
      if (method === 'GET') {
        const { searchParams } = url;
        if (!id) return reply(response, 200, searchParams.has('named') ? store.named() : store.list());
        const point = searchParams.has('lon') && searchParams.has('lat')
          ? [Number(searchParams.get('lon')), Number(searchParams.get('lat'))] : undefined;
        if ((point && !isCoordinates(point)) || (id === 'nearby' && !point)) {
          throw new RequestError(400, 'Choose a location on the map.');
        }
        if (id === 'search-name') {
          const name = namedRoadQuery(searchParams.get('q') ?? '');
          if (!point || !name) throw new RequestError(400, 'Enter a road name and choose a map location.');
          const results = await mapped.searchName(name, point).catch(() => {
            throw new RequestError(502, 'Couldn’t check mapped road names. Try again.');
          });
          return reply(response, 200, results.map(({ road, center, wayId }) => ({
            id: road.id, name: store.get(road.id)?.details.name || road.name || name, center, wayId,
          })));
        }
        if (id === 'search-route') {
          const route = numberedRoadQuery(searchParams.get('q') ?? '');
          if (!point || !route) throw new RequestError(400, 'Enter a road number and its province or county.');
          const results = await mapped.searchNumberedRoute(route, point).catch(() => {
            throw new RequestError(502, 'Couldn’t look up numbered roads. Try again.');
          });
          return reply(response, 200, results.map(result => ({
            ...result, detail: route.detail, countryCode: route.countryCode,
          })));
        }
        if (id === 'nearby' || id === 'resolve' || id === 'identify') {
          const wayIds = [...new Set(searchParams.getAll('way').map(Number))];
          if (wayIds.length > 32 || wayIds.some(id => !Number.isSafeInteger(id) || id < 1 || id >= 1e15)) {
            throw new RequestError(400, 'Invalid mapped road selection.');
          }
          if (id === 'identify') {
            const query = searchParams.get('q')?.slice(0, 160);
            const results = await mapped.identify(wayIds, point, query).catch(() => {
              throw new RequestError(502, 'Couldn’t identify matching roads. Try again.');
            });
            return reply(response, 200, results.map(({ road, matches }) => ({
              road: { id: road.id, name: store.get(road.id)?.details.name ?? road.name, signed: road.signed }, matches,
            })));
          }
          if (id === 'resolve') {
            const query = searchParams.get('q')?.slice(0, 160);
            const results = await mapped.resolve(wayIds, point, query).catch(() => {
              throw new RequestError(502, 'Couldn’t identify the whole road. Try again.');
            });
            return reply(response, 200, results.map(({ road, matches }) => ({
              road: withLegacyEdits(road, store), matches,
            })));
          }
          const probes = [...new Set(searchParams.getAll('probe'))].map(value => value.split(',').map(Number));
          if (probes.length > 6 || !probes.every(isCoordinates)) {
            throw new RequestError(400, 'Invalid mapped road location.');
          }
          if (!probes.length && searchParams.get('scan') !== 'false') probes.push(point);
          const roads = await mapped.nearby(point, wayIds, probes).catch(() => {
            throw new RequestError(502, 'The default road data could not be loaded. Try again.');
          });
          return reply(response, 200, roads.map(road => store.get(road.id) ?? road));
        }
        return reply(response, 200, await getRoad(id, point));
      }

      const added = addedRoadId.test(id);
      const wayId = Number(mappedRoadId.exec(id)?.[1]);
      if (!added && !wayId && !identityId.test(id)) throw new RequestError(404, 'This road could not be found.');
      if (method === 'DELETE') {
        if (!added) throw new RequestError(405, 'Default map roads support metadata corrections.');
        const { version } = await readEdit(request, ['version']);
        if (!store.remove(id, version) && store.get(id)) {
          throw new RequestError(409, 'This road changed on another device. Reopen it before deleting.');
        }
        return reply(response, 200, {});
      }
      if (method !== 'PUT') throw new RequestError(405, 'Unsupported road operation.');

      const { version, line, details, stretches, sourceRevision, reset } = await readEdit(request, [
        'version', 'details', 'stretches', ...(added ? ['line'] : ['sourceRevision', 'reset']),
      ]);
      if (!isRoadEdits({ details, stretches }) || (added && !isRoadLine(line))) {
        throw new RequestError(400, 'Check the road line, details, and segment endpoints.');
      }
      let road;
      if (added) {
        road = { id, kind: 'added', version: version + 1, line, details, stretches };
      } else {
        const source = store.get(id) ?? (version === 0 ? await (wayId ? mapped.byId(wayId) : mapped.byIdentity(id)).catch(() => {
          throw new RequestError(502, 'The default road data could not be loaded. Try again.');
        }) : undefined);
        if (!source) throw new RequestError(404, 'This default road could not be found.');
        const original = withLegacyEdits(source, store);
        if (original.editConflict) throw new RequestError(409, original.editConflict);
        if (sourceRevision !== original.sourceRevision) {
          throw new RequestError(409, 'The mapped geometry or details changed. Reopen the road before saving.');
        }
        road = { ...original, version: version + 1, details, stretches };
        if (reset === true) delete road.inherited;
      }
      if (!store.save(road, version)) {
        throw new RequestError(409, 'This road changed on another device. Reopen it before saving.');
      }
      reply(response, 200, road);
    });
  }

  return { name: 'roadfolio-atlas', configureServer: register, configurePreviewServer: register };
}
