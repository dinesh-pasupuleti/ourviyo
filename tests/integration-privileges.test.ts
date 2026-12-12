import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

/**
 * The service_role DATABASE role intentionally has no privilege on application tables (docs/ROADMAP.md Phase 1C). Owner-run
 * suites may use the privileged key only for the Auth admin API, the Storage API and (separately) SQL through the CLI; a table
 * access through the Data API with that key fails with 42501 (found by the first story-e2e run, 2026-12-12).
 */
const dir = new URL('../scripts/integration/', import.meta.url);
const scripts = readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== 'db-preflight.mjs');

test('no owner-run suite reads or writes a table with the privileged client', () => {
  for (const f of scripts) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /\badmin\.from\(/, `${f}: admin.from(...) would run as service_role and be refused (42501)`);
    assert.doesNotMatch(src, /\badmin\.rpc\(/, `${f}: admin.rpc(...) would run as service_role`);
  }
});

test('story-e2e onboards users as themselves and runs a credentials preflight', () => {
  const src = readFileSync(new URL('story-e2e.mjs', dir), 'utf8');
  assert.match(src, /complete_onboarding/);
  assert.match(src, /user_metadata/);
  assert.match(src, /INCORRECT CREDENTIALS/);
  assert.match(src, /async function preflight/);
  assert.doesNotMatch(src, /from\('profiles'\)\.update/);
});

test('notify-e2e keeps the kill switch safe: it refuses to start unless OFF, turns it on only for --chain, and restores OFF on every exit path', () => {
  const src = readFileSync(new URL('notify-e2e.mjs', dir), 'utf8');
  assert.match(src, /the kill switch is not OFF/);
  assert.match(src, /process\.argv\.includes\('--chain'\)/);
  assert.match(src, /process\.on\('SIGINT'[\s\S]*notifications_enabled = false/);
  assert.match(src, /finally \{[\s\S]*notifications_enabled = false/);
  assert.match(src, /async function preflight/);
  assert.match(src, /complete_onboarding/);
  assert.doesNotMatch(src, /sb_secret_[A-Za-z0-9]/, 'no key material in the script');
});
