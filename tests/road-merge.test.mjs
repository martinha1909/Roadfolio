import assert from 'node:assert/strict';
import test from 'node:test';
import { geographicDistance } from '../src/geography.ts';
import { planRoadMerge } from '../src/road-merge.ts';

const a = [-76.1, 46.5];
const b = [-76.097, 46.5];
const c = [-76.094, 46.5];
const mid = [-76.0985, 46.5];
const branch = [-76.097, 46.502];

function existing(id, line, name = 'Forestry Road') {
  return { id, kind: 'added', version: 1, line, details: { name }, stretches: [] };
}

function compare(line, reference = [existing('original', [a, b])]) {
  return planRoadMerge([{ id: 'incoming', line }], reference)[0];
}

function checkLine(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(geographicDistance(actual[i], expected[i]) < 0.01,
      `Point ${i} differs by ${geographicDistance(actual[i], expected[i])} m`);
  }
}

test('reports identical, reversed, and more finely drawn lines as duplicates', () => {
  for (const line of [[a, b], [b, a], [a, mid, mid, b], [b, mid, a]]) {
    assert.deepEqual(compare(line), { incomingId: 'incoming', status: 'duplicate', matchedRoadIds: ['original'] });
  }
});

test('recognizes the same bends with different point spacing and drawing direction', () => {
  const corner = [-76.098, 46.501];
  const dense = [c, [-76.096, 46.5005], corner, [-76.099, 46.5005], a];
  assert.deepEqual(compare(dense, [existing('bent', [a, corner, c])]), {
    incomingId: 'incoming', status: 'duplicate', matchedRoadIds: ['bent'],
  });
});

test('adds only the extension even when its junction falls between input points', () => {
  for (const [line, expected] of [[[a, c], [b, c]], [[c, mid, a], [c, b]]]) {
    const decision = compare(line);
    assert.equal(decision.status, 'extend');
    assert.deepEqual(decision.matchedRoadIds, ['original']);
    assert.equal(decision.additions.length, 1);
    checkLine(decision.additions[0], expected);
  }
});

test('adds a branch at a junction without duplicating the common approach', () => {
  const decision = compare([a, mid, b, branch]);
  assert.equal(decision.status, 'extend');
  assert.deepEqual(decision.additions, [[b, branch]]);
  assert.equal(compare([b, branch]).status, 'add');
});

test('keeps an uncovered gap between two existing stretches', () => {
  const decision = compare([a, c], [existing('west', [a, mid]), existing('east', [b, c])]);
  assert.equal(decision.status, 'extend');
  assert.deepEqual(decision.matchedRoadIds, ['east', 'west']);
  assert.equal(decision.additions.length, 1);
  checkLine(decision.additions[0], [mid, b]);
});

test('combines the pieces of an existing mapped road in the comparison', () => {
  const route = {
    id: 'mapped-route-148', kind: 'mapped', wayId: 1, sourceRevision: 'test', version: 1,
    line: [mid, a], providerDetails: { name: 'Route 148' }, details: {}, stretches: [],
    pieces: [{ wayId: 1, line: [mid, a], details: {} }, { wayId: 2, line: [b, mid], details: {} }],
  };
  assert.deepEqual(compare([a, b], [route]), {
    incomingId: 'incoming', status: 'duplicate', matchedRoadIds: ['mapped-route-148'],
  });
});

test('reports a conflict when an incoming line runs between nearby parallel roads', () => {
  const shifted = (line, latitude) => line.map(([lon, lat]) => [lon, lat + latitude]);
  const north = existing('north', shifted([a, b], 0.00006));
  const south = existing('south', shifted([a, b], -0.00006));
  assert.deepEqual(compare([a, b], [south, north]), {
    incomingId: 'incoming', status: 'conflict', reason: 'nearby-alignment',
    line: [a, b], candidateRoadIds: ['north', 'south'],
  });
  assert.equal(compare([a, b], [north]).status, 'conflict');
});

test('a further parallel road does not prevent recognizing an exact duplicate', () => {
  const nearby = existing('nearby', [[a[0], a[1] + 0.00006], [b[0], b[1] + 0.00006]]);
  assert.deepEqual(compare([a, b], [nearby, existing('original', [a, b])]), {
    incomingId: 'incoming', status: 'duplicate', matchedRoadIds: ['original'],
  });
});

test('flags an uncertain extension even when the approach is an exact match', () => {
  const parallel = existing('parallel', [[b[0], b[1] + 0.00006], [c[0], c[1] + 0.00006]]);
  const outcome = compare([a, c], [existing('original', [a, b]), parallel]);
  assert.equal(outcome.status, 'conflict');
  assert.deepEqual(outcome.candidateRoadIds, ['parallel']);
});

test('adds roads with the same name elsewhere and roads crossing at a right angle', () => {
  const other = { id: 'elsewhere', name: 'Forestry Road', line: [[-76.1, 46.52], [-76.097, 46.52]] };
  const across = { id: 'crossing', line: [[mid[0], 46.499], [mid[0], 46.501]] };
  assert.deepEqual(planRoadMerge([other, across], [existing('original', [a, b])]), [
    { incomingId: 'elsewhere', status: 'add', additions: [other.line], matchedRoadIds: [] },
    { incomingId: 'crossing', status: 'add', additions: [across.line], matchedRoadIds: [] },
  ]);
});

test('reports unusable geometry while comparing the other inputs', () => {
  const inputs = [null, [], [a], [a, a], [a, [181, 46]], [a, [NaN, 46]], [a, b]];
  assert.deepEqual(planRoadMerge(inputs.map((line, id) => ({ id: String(id), line })), [existing('original', [a, b])]), [
    ...inputs.slice(0, -1).map((_, id) => ({ incomingId: String(id), status: 'invalid', reason: 'invalid-line' })),
    { incomingId: '6', status: 'duplicate', matchedRoadIds: ['original'] },
  ]);
});
