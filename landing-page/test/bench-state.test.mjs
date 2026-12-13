// The state behind the bench in the hero, and what the strip under the drawing says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NIGHT_LIGHT, START, coach, reduce, view } from '../lib/bench-state.ts';

const set = (s, patch) => reduce(s, { type: 'set', patch });
const tick = (s) => reduce(s, { type: 'tick' });

test('the page opens in daylight on Rev A', () => {
  const v = view(START);
  assert.equal(v.mode, 'Idle');
  assert.deepEqual([v.bug1, v.bug2, v.offer, v.solved], [false, false, false, false]);
  assert.equal(v.coach.lead, 'Daylight, 24 °C.');
});

test('a tick that changes nothing returns the same state', () => {
  assert.equal(tick(START), START);
  assert.equal(reduce(START, { type: 'keyUp' }), START);
});

test('the recorded day shows the key failure first', () => {
  let s = set(START, { time: '14:05', temp: 64, note: 'As designed.' });
  assert.deepEqual([s.mode, view(s).out.buzzer], ['Alarm', true]);
  assert.deepEqual(coach(s), { tone: '', lead: '14:05. 64 °C, and the buzzer sounds.', rest: 'As designed.' });
  s = set(s, { time: '14:09', temp: 31, note: 'The key should clear the alarm.' });
  assert.equal(coach(s).rest, 'The key should clear the alarm.');
  s = set(s, { time: '14:10', key: true });
  const v = view(s);
  assert.deepEqual([v.mode, v.bug2, v.coach.tone], ['Alarm', true, 'bad']);
  assert.equal(v.coach.lead, '14:10. 31 °C, key pressed, still in Alarm.');
  // nothing is offered while the recorded run is still playing
  assert.equal(view({ ...s, playing: true }).offer, false);
  assert.equal(v.offer, true);
});

test('the recorded day ends on the night failure: dark, hot, buzzer silent', () => {
  let s = set(START, { time: '21:30', light: NIGHT_LIGHT, note: 'As designed, so far.' });
  assert.equal(coach(s).rest, 'As designed, so far.');
  assert.equal(s.mode, 'Night');
  s = set(s, { time: '02:13', temp: 71 });
  const v = view(s);
  assert.equal(v.mode, 'Night');
  assert.equal(v.out.buzzer, false);
  assert.deepEqual([v.bug1, v.offer, v.coach.tone], [true, true, 'bad']);
  assert.equal(v.coach.lead, '02:13. Dark, 71 °C, and the buzzer is silent.');
});

test('the same inputs on Rev B sound the buzzer', () => {
  const night = set(set(START, { light: NIGHT_LIGHT }), { temp: 71 });
  const v = view(set(night, { rev: 'B', mode: 'Idle' }));
  assert.equal(v.mode, 'Alarm');
  assert.equal(v.out.buzzer, true);
  assert.deepEqual([v.bug1, v.offer, v.solved, v.coach.tone], [false, false, true, 'good']);
});

test('Rev A ignores the key in Alarm and the page says so', () => {
  let s = set(START, { temp: 70 });
  assert.equal(s.mode, 'Alarm');
  s = set(s, { temp: 31 });
  assert.equal(view(s).coach.rest, 'Press the key to clear the alarm.');
  s = set(s, { key: true });
  const v = view(s);
  assert.equal(v.mode, 'Alarm');
  assert.deepEqual([v.bug2, v.offer, v.coach.tone], [true, true, 'bad']);
  // a reboot is the only way out
  assert.equal(set(s, { mode: 'Idle', keyTried: false, key: false }).mode, 'Idle');
});

test('Rev B clears the alarm with the key and remembers it until the next input', () => {
  let s = set(START, { rev: 'B', temp: 70 });
  s = set(s, { temp: 31 });
  assert.equal(s.mode, 'Alarm');
  s = set(s, { key: true });
  assert.equal(s.mode, 'Idle');
  assert.equal(coach(s).lead, 'Cleared.');
  s = set(reduce(s, { type: 'keyUp' }), { light: 2000, cleared: false });
  assert.equal(coach(s).lead, 'Rev B follows the spec.');
});

test('cooling down in Night on Rev A leaves a note that the buzzer never sounded', () => {
  let s = set(set(START, { light: NIGHT_LIGHT }), { temp: 71 });
  s = set(s, { temp: 40 });
  assert.equal(s.missed, true);
  assert.equal(view(s).offer, true);
  assert.equal(coach(s).lead, 'Cooled to 40 °C. The buzzer never sounded.');
});
