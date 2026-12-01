import { resolve } from 'node:path';
import { isCoordinates } from '../src/geography.ts';
import { addedRoadId, isRoadEdits, isRoadLine } from '../src/road.ts';
import { createMappedLookup } from './mapped-roads.mjs';
import { openRoadStore } from './road-store.mjs';

const mappedRoadId = /^mapped-([1-9][0-9]{0,14})$/;
const maxBody = 1024 * 1024;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readEdit(request, keys) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send the road edit as JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBody) chunks.push(chunk);
  }
  if (size > maxBody) throw new RequestError(413, 'This road edit is too large.');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError(400, 'Invalid JSON.');
  }
  if (!body || !Number.isSafeInteger(body.version) || body.version < 0
      || Object.keys(body).some(key => !keys.includes(key))) {
    throw new RequestError(400, 'Invalid road edit.');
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

export function roadApi() {
  function register(server) {
    const databasePath = resolve(process.env.ROADFOLIO_ATLAS_DB ?? 'exploration-data/roads.sqlite');
    const mapped = createMappedLookup();
    let store;
    server.httpServer?.once('close', () => store?.close());

    server.middlewares.use('/api/roads', async (request, response) => {
      const url = new URL(request.url, 'http://roadfolio.local');
      const id = url.pathname.slice(1);
      const method = request.method;
      try {
        store ??= openRoadStore(databasePath);
        if (method === 'GET') {
          if (!id) return reply(response, 200, store.list());
          const { searchParams } = url;
          const point = searchParams.has('lon') && searchParams.has('lat')
            ? [Number(searchParams.get('lon')), Number(searchParams.get('lat'))] : undefined;
          if ((point && !isCoordinates(point)) || (id === 'nearby' && !point)) {
            throw new RequestError(400, 'Choose a location on the map.');
          }
          if (id === 'nearby') {
            const wayIds = [...new Set(searchParams.getAll('way').map(Number))];
            if (wayIds.length > 32 || wayIds.some(id => !Number.isSafeInteger(id) || id < 1 || id >= 1e15)) {
              throw new RequestError(400, 'Invalid mapped road selection.');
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
          const saved = store.get(id);
          if (saved) return reply(response, 200, saved);
          const wayId = Number(mappedRoadId.exec(id)?.[1]);
          if (wayId) {
            const road = await mapped.byId(wayId, point).catch(() => {
              throw new RequestError(502, 'The default road data could not be loaded. Try again.');
            });
            if (road) return reply(response, 200, road);
          }
          throw new RequestError(404, 'This road could not be found.');
        }

        const added = addedRoadId.test(id);
        const wayId = Number(mappedRoadId.exec(id)?.[1]);
        if (!added && !wayId) throw new RequestError(404, 'This road could not be found.');
        if (method === 'DELETE') {
          if (!added) throw new RequestError(405, 'Default map roads support metadata corrections.');
          const { version } = await readEdit(request, ['version']);
          if (!store.remove(id, version) && store.get(id)) {
            throw new RequestError(409, 'This road changed on another device. Reopen it before deleting.');
          }
          return reply(response, 200, {});
        }
        if (method !== 'PUT') throw new RequestError(405, 'Unsupported road operation.');

        const { version, line, details, stretches, sourceRevision } = await readEdit(request, [
          'version', 'details', 'stretches', added ? 'line' : 'sourceRevision',
        ]);
        if (!isRoadEdits({ details, stretches }) || (added && !isRoadLine(line))) {
          throw new RequestError(400, 'Check the road line, details, and segment endpoints.');
        }
        let road;
        if (added) {
          road = { id, kind: 'added', version: version + 1, line, details, stretches };
        } else {
          const original = store.get(id) ?? (version === 0 ? await mapped.byId(wayId).catch(() => {
            throw new RequestError(502, 'The default road data could not be loaded. Try again.');
          }) : undefined);
          if (!original) throw new RequestError(404, 'This default road could not be found.');
          if (sourceRevision !== original.sourceRevision) {
            throw new RequestError(409, 'The mapped geometry or details changed. Reopen the road before saving.');
          }
          road = { ...original, version: version + 1, details, stretches };
        }
        if (!store.save(road, version)) {
          throw new RequestError(409, 'This road changed on another device. Reopen it before saving.');
        }
        reply(response, 200, road);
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

  return { name: 'roadfolio-atlas', configureServer: register, configurePreviewServer: register };
}
