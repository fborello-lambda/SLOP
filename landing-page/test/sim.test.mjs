// The browser model of the bench. It is an illustration, but the page's whole argument rests on it:
// Rev A must break the rule in exactly the two ways the page shows, and Rev B must not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BRIGHT, DARK, HOT, outputs, safe, stepA, stepB } from '../lib/sim.ts';
import { TRACES } from '../content/traces.ts';

const MODES = ['Idle', 'Night', 'Alarm'];
const INPUTS = [];
for (const light of [0, DARK - 1, DARK, BRIGHT, BRIGHT + 1, 4075])
  for (const temp of [20, HOT, HOT + 1, 80])
    for (const key of [false, true]) INPUTS.push({ light, temp, key });

test('Rev B keeps the rule from every mode, on every input', () => {
  for (const mode of MODES) for (const i of INPUTS) assert.ok(safe(stepB(mode, i), i), `${mode} ${JSON.stringify(i)}`);
});

test('Rev A breaks the rule only by staying in Night while it is hot', () => {
  const broken = [];
  for (const mode of MODES) for (const i of INPUTS) if (!safe(stepA(mode, i), i)) broken.push([mode, stepA(mode, i)]);
  assert.ok(broken.length > 0);
  // A hot Night either stays in Night or wakes to Idle for one step. Neither sounds the buzzer.
  for (const [from, to] of broken) assert.ok(from === 'Night' && to !== 'Alarm', `${from} -> ${to}`);
});

test('Rev A never leaves Alarm, Rev B leaves it on the key once it has cooled', () => {
  for (const i of INPUTS) assert.equal(stepA('Alarm', i), 'Alarm');
  assert.equal(stepB('Alarm', { light: 2900, temp: 31, key: true }), 'Idle');
  assert.equal(stepB('Alarm', { light: 2900, temp: 31, key: false }), 'Alarm');
  assert.equal(stepB('Alarm', { light: 2900, temp: 71, key: true }), 'Alarm');
});

test('the strip follows the light and the buzzer follows Alarm', () => {
  assert.deepEqual(outputs('Night', { light: 125, temp: 24, key: false }), { led: 'Night', strip: true, buzzer: false });
  assert.deepEqual(outputs('Alarm', { light: 2850, temp: 71, key: false }), { led: 'Alarm', strip: false, buzzer: true });
});

test('the traces under the state machine are what the two revisions do', () => {
  for (const { name, rows } of TRACES) {
    let a = 'Idle';
    let b = 'Idle';
    for (const row of rows) {
      // the firmware steps several times between two rows
      for (let n = 0; n < 4; n++) { a = stepA(a, row); b = stepB(b, row); }
      const said = (mode) => [mode, outputs(mode, row).buzzer ? 'buzzer on' : 'buzzer off'];
      assert.deepEqual(row.a, said(a), `${name} ${row.t} Rev A`);
      assert.deepEqual(row.b, said(b), `${name} ${row.t} Rev B`);
      assert.equal(Boolean(row.bad), a !== b, `${name} ${row.t}: marked where the revisions part`);
    }
  }
});
