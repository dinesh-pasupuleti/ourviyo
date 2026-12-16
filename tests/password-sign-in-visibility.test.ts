import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { usesPasswordSignIn } from '../src/features/auth/email.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const screen = read('src/app/(auth)/email.tsx');

test('the reviewer address gets password sign-in, however it is typed', () => {
  for (const typed of ['review@demo.example.invalid', 'Review@Demo.Example.INVALID', '  review@demo.example.invalid ']) {
    assert.equal(usesPasswordSignIn(typed), true, typed);
  }
});

test('every other address gets a code', () => {
  for (const typed of [
    '', 'someone@example.com', 'review', 'review@', 'review@demo.example.invali', 'review@demo.example.invalid.com',
    'xreview@demo.example.invalid', 'review+1@demo.example.invalid', 'review@example.invalid',
    'maya@demo.example.invalid', 'sam@demo.example.invalid', 'priya@demo.example.invalid',
  ]) {
    assert.equal(usesPasswordSignIn(typed), false, typed);
  }
});

test('the address is the one the reviewer account is seeded with', () => {
  const seeded = /"reviewer": \("([^"]+)"/.exec(read('scripts/ops/demo.py'))?.[1];
  assert.ok(seeded);
  assert.equal(usesPasswordSignIn(seeded), true);
});

test('password mode comes only from the email: there is no toggle', () => {
  assert.match(screen, /const usePassword = usesPasswordSignIn\(email\);/);
  assert.doesNotMatch(screen, /setUsePassword|Sign in with a password|Email me a code instead/);
  assert.match(screen, /\{usePassword \? \(\s*<TextField label="Password"/);
});

test('a typed password is dropped when the address stops being the reviewer one', () => {
  assert.match(screen, /if \(!usesPasswordSignIn\(t\)\) setPassword\(''\);/);
});

test('the app cannot create, change or reset a password', () => {
  const root = new URL('../src', import.meta.url).pathname;
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 50);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /resetPasswordForEmail|\.signUp\(|updateUser\(\s*\{[^}]*password|textContentType="newPassword"/, file);
  }
});
