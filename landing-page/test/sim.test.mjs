// The browser model of the button counter. The page's argument rests on it:
// Rev A must count one bouncing press twice, and Rev B must count it once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEBOUNCE_MS, PRESS, counts, falls } from '../lib/sim.ts';

test('a clean press counts once on both revisions', () => {
  const clean = [[0, 1], [2, 0]];
  for (const rev of ['A', 'B']) assert.equal(counts(rev, clean).length, 1, rev);
});

test('the bouncing press has two falling edges, and Rev A counts both', () => {
  assert.deepEqual(falls(PRESS), [2, 4]);
  assert.deepEqual(counts('A'), [2, 4]);
});

test('Rev B counts the bouncing press once, after the line settles', () => {
  assert.deepEqual(counts('B'), [4 + DEBOUNCE_MS]);
});
