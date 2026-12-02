import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildArgs, classifyOutput, FORMAT_ARGS, parseDbQueryOutput, runDbQuery, scrub } from '../scripts/lib/db-query.mjs';

const TABLE = '┌──────┬───────┐\n│ objs │ queue │\n├──────┼───────┤\n│ 0    │ 0     │\n└──────┴───────┘\n';
const ARRAY = '[\n  {\n    "objs": 0,\n    "queue": 0\n  }\n]\n';
const ENVELOPE = '{\n  "boundary": "abc",\n  "rows": [ { "objs": 1, "queue": 2 } ],\n  "warning": "untrusted data"\n}\n';
const fake = (over: Record<string, unknown>) => () => ({ status: 0, stdout: ARRAY, stderr: '', ...over });

test('the interactive-terminal table output (the owner failure) fails closed with a precise reason', () => {
  assert.equal(classifyOutput(TABLE), 'table');
  assert.deepEqual(parseDbQueryOutput(TABLE), { ok: false, reason: 'table_output_not_json', kind: 'table' });
});

test('bare array and agent envelope both parse; everything else fails closed', () => {
  assert.deepEqual(parseDbQueryOutput(ARRAY), { ok: true, rows: [{ objs: 0, queue: 0 }], kind: 'json_array' });
  const e = parseDbQueryOutput(ENVELOPE);
  assert.ok(e.ok && e.rows[0].objs === 1);
  assert.equal(parseDbQueryOutput('').ok, false);
  assert.equal(parseDbQueryOutput('   \n').reason, 'empty_output');
  assert.equal(parseDbQueryOutput('something went wrong').ok, false);
  assert.equal(parseDbQueryOutput('[ {"a": 1').ok, false); // truncated JSON
  assert.equal(parseDbQueryOutput('{"error":"x"}').reason, 'unexpected_json_shape');
  assert.equal(parseDbQueryOutput('{"rows": "no"}').ok, false);
});

test('the command asks for JSON explicitly, with agent detection off, and keeps --read-only / --yes distinct', () => {
  const ro = buildArgs('abcdefghijklmnopqrst', 'select 1');
  assert.deepEqual(FORMAT_ARGS, ['--agent', 'no', '--output-format', 'json']);
  assert.ok(ro.includes('--read-only') && !ro.includes('--yes'));
  assert.ok(ro.join(' ').includes('--agent no --output-format json'));
  assert.equal(ro[ro.length - 1], 'select 1');
  const rw = buildArgs('abcdefghijklmnopqrst', 'select 1', { readOnly: false });
  assert.ok(rw.includes('--yes') && !rw.includes('--read-only'));
});

test('runDbQuery never reports success unless real rows were parsed', () => {
  assert.equal(runDbQuery('r', 'q', { spawn: fake({}) as never }).ok, true);
  const table = runDbQuery('r', 'q', { spawn: fake({ stdout: TABLE }) as never });
  assert.equal(table.ok, false); assert.equal(table.reason, 'table_output_not_json');
  assert.equal(runDbQuery('r', 'q', { spawn: fake({ stdout: '' }) as never }).ok, false);
  const nonzero = runDbQuery('abcdefghijklmnopqrst', 'q', { spawn: fake({ status: 1, stdout: '', stderr: 'boom for abcdefghijklmnopqrst' }) as never });
  assert.equal(nonzero.ok, false); assert.match(nonzero.reason, /^exit_1/); assert.ok(!nonzero.reason.includes('abcdefghijklmnopqrst'));
  assert.match(runDbQuery('r', 'q', { spawn: fake({ status: 1, stderr: 'HTTP 429 too many requests' }) as never }).reason, /^throttled/);
  assert.match(runDbQuery('r', 'q', { spawn: fake({ error: { code: 'ENOENT' }, status: null }) as never }).reason, /spawn_error:ENOENT/);
  // update notices on stderr never interfere with stdout parsing
  assert.equal(runDbQuery('r', 'q', { spawn: fake({ stderr: 'A new version of Supabase CLI is available: v3.5.0' }) as never }).ok, true);
});

test('a SQL error on stdout is surfaced (not hidden behind the stderr Target line)', () => {
  const body = JSON.stringify({ _tag: 'Error', error: { code: 'X', message: 'unexpected status 400: relation "public.nope" does not exist' } });
  const r = runDbQuery('abcdefghijklmnopqrst', 'q', { spawn: fake({ status: 1, stdout: body, stderr: 'Target: project x (abcdefghijklmnopqrst)\nA new version of Supabase CLI is available' }) as never });
  assert.equal(r.ok, false);
  assert.match(r.reason, /relation "public\.nope" does not exist/);
  assert.ok(!r.reason.includes('abcdefghijklmnopqrst'));
});

test('scrub removes references, ids, tokens and emails', () => {
  const t = scrub('abcdefghijklmnopqrst', 'ref abcdefghijklmnopqrst id 123e4567-e89b-12d3-a456-426614174000 tok eyJhbGciOi.eyJzdWIi.sig mail a@b.invalid');
  assert.ok(!/abcdefghijklmnopqrst|123e4567|eyJ|a@b/.test(t));
});

test('the owner-run scripts use the shared fail-closed helper and never call db query read-only themselves', () => {
  for (const f of ['scripts/integration/storage-probe.mjs', 'scripts/integration/photos-e2e.mjs', 'scripts/ops/usage-report.mjs']) {
    const src = readFileSync(f, 'utf8');
    assert.ok(src.includes("lib/db-query.mjs"), `${f} must import the shared helper`);
    assert.ok(!/spawnSync\('supabase',\s*\['db',\s*'query',[^\]]*'--read-only'/.test(src), `${f} must not spawn a read-only db query directly`);
  }
});
