import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('every route that can show private photo content is wrapped in the privacy shield (P5-D12)', () => {
  for (const route of ['src/app/(app)/index.tsx', 'src/app/(app)/memories.tsx', 'src/app/(app)/my-photos.tsx', 'src/app/(app)/add-photo.tsx']) {
    const src = read(route);
    assert.match(src, /<PrivacyShield>/, route);
  }
});

test('the story player, collage and viewer keep their own cover', () => {
  for (const f of ['screens/story-player-screen.tsx', 'screens/collage-screen.tsx', 'screens/viewer-screen.tsx']) assert.match(read(`src/features/story/${f}`), /<PrivacyCover/, f);
});

test('the shield is opaque, text-free and hidden from accessibility', () => {
  const src = read('src/components/ui/privacy-shield.tsx');
  assert.match(src, /accessibilityElementsHidden/);
  assert.match(src, /no-hide-descendants/);
  assert.doesNotMatch(src, /<Text|ThemedText/);
  assert.match(src, /useAppCovered/);
});
