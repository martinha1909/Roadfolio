import { resolve } from 'node:path';
import { isCoordinates, positionLine, positionRoadLines } from '../src/geography.ts';
import { addedRoadId, hasDetails, isRoadEdits, isRoadLine, roadLines } from '../src/road.ts';
import { isPlaceDetails } from '../src/personal-place.ts';
import { createMappedLookup } from './mapped-roads.mjs';
import { openRoadStore } from './road-store.mjs';
import { namedRoadQuery, numberedRoadQuery } from '../src/road-search.ts';
import {
  applyRating, isValidRatingSelection, maxRatingNoteLength, ratingLevels, ratingRangeEpsilon, ratingRoadPieces,
  reverseRange, sameLine, wholeRoadRange,
} from '../src/road-rating.ts';

const mappedRoadId = /^mapped-([1-9][0-9]{0,14})$/;
const identityId = /^mapped-(?:road|route)-[1-9][0-9]{0,14}$/;
const maxBody = 1024 * 1024;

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

function ratingChanges(road, edit, saved) {
  const current = new Map(saved.map(piece => [piece.key, piece]));
  const changes = [];
  const selected = edit.wholeRoad ? [wholeRoadRange] : edit.ranges ?? [edit.range];
  for (const { piece, from, to, reversed } of ratingRoadPieces(road)) {
    const previous = current.get(piece.key);
    const changed = previous && !sameLine(previous.line, piece.line);
    if (edit.clearOldGeometry) {
      if (changed) changes.push({ ...piece, ratings: [] });
      continue;
    }
    const localRanges = edit.wholeRoad ? selected : selected.flatMap(range => {
      const start = Math.max(range.from, from);
      const end = Math.min(range.to, to);
      if (end - start <= ratingRangeEpsilon) return [];
      const local = { from: (start - from) / (to - from), to: (end - from) / (to - from) };
      return [reversed ? reverseRange(local) : local];
    });
    if (!localRanges.length) continue;
    if (changed) throw new RequestError(409, 'This stretch has ratings on an older road line. Review them before saving.');
    const ratings = localRanges.reduce((ratings, range) => applyRating(ratings, range, edit.value), previous?.ratings ?? []);
    if (JSON.stringify(ratings) !== JSON.stringify(previous?.ratings ?? [])) {
      const updated = { ...piece, ratings };
      changes.push(updated);
      current.set(piece.key, updated);
    }
  }
  return changes;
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

    async function editRatings(request) {
      const edit = await readEdit(request, ['version', 'id', 'roadVersion', 'sourceRevision', 'point',
        'range', 'ranges', 'wholeRoad', 'value', 'clearOldGeometry']);
      const { id, point, roadVersion, sourceRevision, range, ranges, wholeRoad, value, clearOldGeometry } = edit;
      if (typeof id !== 'string' || ![addedRoadId, mappedRoadId, identityId].some(pattern => pattern.test(id))
          || !isCoordinates(point) || !Number.isSafeInteger(roadVersion) || roadVersion < 0
          || (sourceRevision !== undefined && typeof sourceRevision !== 'string')) {
        throw new RequestError(400, 'Choose a road to rate.');
      }
      if (clearOldGeometry === true) {
        if (range !== undefined || ranges !== undefined || wholeRoad !== undefined || value !== undefined) {
          throw new RequestError(400, 'Removing older ratings must be a separate action.');
        }
      } else if (clearOldGeometry !== undefined
          || (wholeRoad === true ? range !== undefined || ranges !== undefined
            : wholeRoad !== undefined || (ranges === undefined ? !range : range !== undefined || !Array.isArray(ranges)))
          || (value !== null && (!value || !Object.hasOwn(ratingLevels, value.level)
            || typeof value.note !== 'string' || value.note.length > maxRatingNoteLength))) {
        throw new RequestError(400, 'Choose a valid rating for the whole road or a stretch.');
      }
      const road = await getRoad(id, point);
      const updated = store.updateRatings(edit.version, pieces => {
        const current = store.get(id);
        if ((!current && road.version !== 0) || (current?.version ?? road.version) !== roadVersion
            || (road.kind === 'mapped' && (current ?? road).sourceRevision !== sourceRevision)) {
          throw new RequestError(409, 'The road changed. Reopen it to check the stretch.');
        }
        if (!clearOldGeometry && !isValidRatingSelection(edit, positionRoadLines(roadLines(current ?? road)))) {
          throw new RequestError(400, wholeRoad ? 'This road has no ratable geometry.' : 'Choose endpoints on a continuous part of the road.');
        }
        return ratingChanges(current ?? road, {
          ...edit, value: value ? { level: value.level, note: value.note.trim() } : value,
        }, pieces);
      });
      if (!updated) throw new RequestError(409, 'Ratings changed on another device. Review the refreshed ratings before saving.');
      return updated;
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
