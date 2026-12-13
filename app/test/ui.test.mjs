// The decisions of the page that need no browser: the status of every stage, and the link state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, STATUS_TEXT, initialResults, reduceResults, stageViews } from '../public/lib/stages.mjs';
import { afterClose, retryDelay } from '../public/lib/connection.mjs';
import { sanitizeSvgText } from '../public/lib/diagram.mjs';

const call = (id, tool, input = {}) => ({ type: 'agent', event: { type: 'tool_call', id, server: 'slop', tool, input } });
const result = (id, ok, text) => ({ type: 'agent', event: { type: 'tool_result', id, ok, text } });
const run = (msgs, opts) => msgs.reduce((s, m) => reduceResults(s, m, opts), initialResults());
const statusOf = (views, id) => views.find((v) => v.id === id).status;

test('every stage always has a status, and a stage with no backend says not yet', () => {
  for (const [disk, agent] of [[null, null], [{}, 'claude']]) {
    const views = stageViews(disk, initialResults(), { agent });
    assert.deepEqual(views.map((v) => v.id), ['chat', 'diagram', 'spec', 'logic', 'hardware', 'build', 'flash', 'larp', 'proof', 'report']);
    for (const v of views) {
      assert.ok(STATUS_TEXT[v.status], `${v.id}: ${v.status}`);
      assert.equal(v.text, STATUS_TEXT[v.status]);
    }
    for (const s of STAGES.filter((x) => x.notYet)) assert.equal(views.find((v) => v.id === s.id).text, 'not yet');
  }
  assert.equal(statusOf(stageViews(null, initialResults(), { agent: null }), 'chat'), 'off');
  assert.equal(stageViews(null, initialResults()).find((v) => v.id === 'proof').beta, true);
});

test('a tool result sets its stage, and a new result turns the later ones stale', () => {
  const first = [call('a', 'check'), result('a', true, 'check: holds'), call('b', 'generate')];
  let views = stageViews({ logic: { status: 'ready', note: '4 of 4 generated' } }, run(first));
  assert.equal(statusOf(views, 'spec'), 'pass');
  assert.equal(statusOf(views, 'logic'), 'running');
  const s = run([...first, result('b', true, 'generate: written'), call('c', 'build'), result('c', false, 'build: failed'), call('d', 'check'), result('d', true, 'check: holds')]);
  views = stageViews(null, s);
  assert.equal(statusOf(views, 'spec'), 'pass');
  assert.equal(statusOf(views, 'logic'), 'stale');
  assert.equal(statusOf(views, 'build'), 'stale');
});

test('a check of another spec, a trace and a stub tool do not set the result of a stage', () => {
  const opts = { projectSpec: 'quint/tank_pump/system_v2.qnt' };
  let s = run([call('a', 'check', { spec: './quint/tank_pump/system_v1.qnt' }), result('a', false, 'check: violated')], opts);
  let spec = stageViews({ spec: { status: 'ready', note: 'on disk' } }, s).find((v) => v.id === 'spec');
  assert.equal(spec.status, 'ready');
  assert.match(spec.note, /check on quint\/tank_pump\/system_v1\.qnt: violated/);

  s = run([call('a', 'trace'), result('a', false, 'trace: holds')], opts);
  assert.equal(statusOf(stageViews(null, s), 'spec'), 'todo');

  s = run([call('a', 'report_verify'), result('a', false, 'report_verify is not implemented yet')], opts);
  assert.deepEqual(s.results, {});

  // A host replay belongs to the LARP stage, which is not built: the stage keeps saying so.
  s = run([call('a', 'replay_host'), result('a', true, 'replay_host: matches')], opts);
  const larp = stageViews(null, s).find((v) => v.id === 'larp');
  assert.equal(larp.text, 'not yet');
  assert.match(larp.note, /matches/);
});

test('a lost connection or a new chat leaves no stage running', () => {
  const s = run([call('a', 'check'), result('a', true, 'check: holds'), call('b', 'build')]);
  const again = reduceResults(s, { type: 'reconnected' });
  assert.equal(again.results.build, undefined);
  assert.equal(again.results.spec.status, 'pass');
  assert.deepEqual(reduceResults(s, { type: 'agent', event: { type: 'reset' } }), initialResults());
});

test('a closed link asks for a new launch link only when the session is gone', () => {
  assert.equal(afterClose(401), 'session');
  for (const status of [200, 500, null]) assert.equal(afterClose(status), 'retry');
  assert.ok(retryDelay(0) > 0);
  assert.ok(retryDelay(50) >= retryDelay(0));
  assert.equal(retryDelay(50), retryDelay(500), 'the delay has a ceiling');
});

test('a drawn diagram carries no script', () => {
  const clean = sanitizeSvgText('<svg onload="x()"><a href="javascript:alert(1)">n</a><g onclick=\'y()\'/></svg>');
  assert.doesNotMatch(clean, /onload|onclick|javascript:/i);
});
