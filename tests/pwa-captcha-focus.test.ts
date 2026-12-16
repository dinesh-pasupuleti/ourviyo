// Regression: the code screen opened under a CAPTCHA sheet that was still fading out, and lost focus, so typed digits went nowhere.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createSettler } from '../src/features/captcha/settle-after-close.ts';

function setup() {
  const events: string[] = [];
  let fallback: (() => void) | null = null;
  const s = createSettler<string>({
    close: () => events.push('close'),
    deliver: (v) => events.push(`deliver ${v}`),
    setTimer: (fn) => {
      fallback = fn;
      return () => void (fallback = null);
    },
  });
  return { s, events, runFallback: () => fallback?.() };
}

test('the answer is not delivered until the sheet has closed', () => {
  const { s, events } = setup();
  s.finish('token');
  assert.deepEqual(events, ['close']);
  s.closed();
  assert.deepEqual(events, ['close', 'deliver token']);
});
test('a sheet that never reports closing does not hang sign-in', () => {
  const { s, events, runFallback } = setup();
  s.finish('token');
  runFallback();
  assert.deepEqual(events, ['close', 'deliver token']);
});
test('one answer, delivered once', () => {
  const { s, events, runFallback } = setup();
  s.closed();
  s.finish('token');
  s.finish('late failure');
  s.closed();
  s.closed();
  runFallback();
  assert.deepEqual(events, ['close', 'deliver token']);
});
test('the web CAPTCHA sheet delivers through the settler, on dismiss', () => {
  const src = readFileSync(new URL('../src/features/captcha/provider.web.tsx', import.meta.url), 'utf8');
  assert.match(src, /createSettler</);
  assert.match(src, /onDismiss=\{settler\.closed\}/);
});
