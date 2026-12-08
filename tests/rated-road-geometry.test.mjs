import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitAtRoadJunctions } from '../src/rated-road-geometry.ts';

test('keeps shared junctions and rating boundaries as separate line ends', () => {
  const start = [-75.4, 45.3];
  const bend = [-75.3, 45.32];
  const junction = [-75.25, 45.3];
  const boundary = [-75.2, 45.3];
  const lines = [
    [start, bend, junction, boundary],
    [[-75.250000001, 45.3], [-75.25, 45.4]],
    [boundary, [-75.1, 45.3]],
  ];

  assert.deepEqual(splitAtRoadJunctions(lines), [
    [[start, bend, junction], [junction, boundary]],
    [lines[1]],
    [lines[2]],
  ]);
});

test('keeps isolated curves intact and leaves a geometric crossing separate', () => {
  const lines = [
    [[-76, 45], [-75.7, 45.1], [-75.4, 45]],
    [[-75.7, 45.0], [-75.7, 45.3]],
  ];
  assert.deepEqual(splitAtRoadJunctions(lines), lines.map(line => [line]));
  assert.deepEqual(splitAtRoadJunctions([lines[0]], [[[-75.7, 45.1], [-75.7, 45.3]]]), [
    [lines[0].slice(0, 2), lines[0].slice(1)],
  ]);
});
