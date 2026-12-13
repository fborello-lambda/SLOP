import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_APP_URL, appUrl } from '../lib/app-url.ts';

test('the SLOP button goes to the address the app server prints', () => {
  assert.equal(appUrl({}), DEFAULT_APP_URL);
  // 127.0.0.1, not localhost: the app's session cookie belongs to the host the server prints.
  assert.equal(DEFAULT_APP_URL, 'http://127.0.0.1:5173/');
});

test('SLOP_APP_URL changes the address', () => {
  assert.equal(appUrl({ SLOP_APP_URL: 'https://slop.example/app?a=1&b="2"' }), 'https://slop.example/app?a=1&b=%222%22');
});

test('SLOP_APP_URL=off turns the app link off', () => {
  assert.equal(appUrl({ SLOP_APP_URL: 'off' }), null);
});

test('SLOP_APP_URL rejects bad values', () => {
  assert.throws(() => appUrl({ SLOP_APP_URL: 'javascript:alert(1)' }), /http or https/);
  assert.throws(() => appUrl({ SLOP_APP_URL: 'not a url' }), /not a valid URL/);
  assert.throws(() => appUrl({ SLOP_APP_URL: '' }), /SLOP_APP_URL is empty/);
});
