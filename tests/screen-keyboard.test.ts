import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// react-native-web closes the keyboard on ANY scroll when a ScrollView has keyboardDismissMode="on-drag". Safari scrolls while someone types
// in a multi-line field, so the keyboard closed after every character (caption field, iPhone, 19 December 2026). The browser suite
// tests/pwa-e2e/typing.mjs types into every field; this keeps the cause from coming back unnoticed.
const screen = readFileSync(new URL('../src/components/ui/screen.tsx', import.meta.url), 'utf8');

test('the web build never dismisses the keyboard on scroll', () => {
  assert.doesNotMatch(screen, /keyboardDismissMode="on-drag"/, 'a literal on-drag applies to the web build too');
  assert.match(screen, /Platform\.OS === 'web' \? 'none' : 'on-drag'/);
});
test('no other scroll view in the app asks for it', () => {
  for (const file of ['features/profile/time-zone-picker.tsx', 'features/circles/screens/my-circles-screen.tsx', 'features/story/screens/viewer-screen.tsx']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), /keyboardDismissMode=["{]\s*'?on-drag/, file);
  }
});
