// The bench in the hero: what the strip says and when the count goes wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOOT_TICKS, START, reduce, view } from '../lib/bench-state.ts';

const ticks = (s, k) => Array.from({ length: k }).reduce((acc) => reduce(acc, { type: 'tick' }), s);
const set = (s, patch) => reduce(s, { type: 'set', patch });
const tap = (s) => reduce(reduce(s, { type: 'press' }), { type: 'release' });

test('the recorded press counts twice on Rev A', () => {
  let s = ticks(set(START, { autoAt: 2 }), 2);
  const v = view(s);
  assert.deepEqual([v.presses, v.count, v.bug, v.offer], [1, 2, true, true]);
  assert.equal(v.coach.lead, '1 press, 2 counts.');
  s = ticks(s, 2);
  assert.equal(s.key, false);
});

test('Rev B counts each press once', () => {
  const s = tap(tap(set(START, { rev: 'B' })));
  const v = view(s);
  assert.deepEqual([v.presses, v.count, v.solved], [2, 2, true]);
  assert.equal(v.coach.lead, '2 presses, 2 counts.');
});

test('holding the button counts one press, not one per tick', () => {
  const s = ticks(reduce(set(START, { rev: 'B' }), { type: 'press' }), 10);
  assert.equal(s.count, 1);
});

test('the reset button restarts the board and clears the count', () => {
  let s = reduce(tap(START), { type: 'reboot' });
  assert.deepEqual([view(s).off, s.count], [true, 0]);
  assert.equal(tap(s).presses, 0, 'a press while booting does nothing');
  s = ticks(s, BOOT_TICKS);
  assert.equal(view(s).off, false);
});
