// Validates the First Light palette against WCAG 2.x. Run: node --test tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Palette } from '../src/constants/palette.ts';

function lum(hex: string): number {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
}
export function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum ratio, why]
const TEXT_PAIRS: [string, string, number][] = [
  ['text', 'background', 4.5], ['text', 'backgroundElement', 4.5], ['text', 'backgroundSelected', 4.5],
  ['textSecondary', 'background', 4.5], ['textSecondary', 'backgroundElement', 4.5],
  ['onPrimary', 'primary', 4.5], ['onPrimary', 'primaryPressed', 4.5],
  ['primary', 'background', 4.5], ['primary', 'backgroundElement', 4.5],
  ['danger', 'background', 4.5], ['danger', 'dangerSurface', 4.5], ['text', 'dangerSurface', 4.5],
  ['success', 'background', 4.5], ['success', 'successSurface', 4.5], ['text', 'successSurface', 4.5],
  ['warning', 'background', 4.5],
];
// non-text UI components need 3:1 (input borders, focus rings)
const UI_PAIRS: [string, string, number][] = [['borderStrong', 'background', 3], ['borderStrong', 'backgroundElement', 3], ['primary', 'background', 3]];

for (const scheme of ['light', 'dark'] as const) {
  const p = Palette[scheme];
  test(`${scheme}: text pairs meet WCAG AA 4.5:1`, () => {
    for (const [fg, bg, min] of TEXT_PAIRS) {
      const r = ratio(p[fg as keyof typeof p] as string, p[bg as keyof typeof p] as string);
      assert.ok(r >= min, `${scheme} ${fg} on ${bg} = ${r.toFixed(2)} (< ${min})`);
    }
  });
  test(`${scheme}: UI component pairs meet 3:1`, () => {
    for (const [fg, bg, min] of UI_PAIRS) {
      const r = ratio(p[fg as keyof typeof p] as string, p[bg as keyof typeof p] as string);
      assert.ok(r >= min, `${scheme} ${fg} on ${bg} = ${r.toFixed(2)} (< ${min})`);
    }
  });
}

test('accent is documented as decorative: it must NOT be used as text (fails 4.5:1 in light)', () => {
  assert.ok(ratio(Palette.light.accent, Palette.light.background) < 4.5);
});

// ---- text inputs: the themed look must survive a caller's own style, in both schemes (caption dark-mode regression) ----
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inputNativeProps, inputStyle } from '../src/components/ui/input-style.ts';

for (const scheme of ['light', 'dark'] as const) {
  const p = Palette[scheme];
  test(`${scheme}: an input keeps themed text, background and border when the caller passes a layout-only style`, () => {
    const merged = Object.assign({}, ...inputStyle(p, { focused: false, error: false, editable: true }, { minHeight: 96, paddingTop: 8 }));
    assert.equal(merged.color, p.text);
    assert.equal(merged.backgroundColor, p.backgroundElement);
    assert.equal(merged.borderColor, p.borderStrong);
    assert.equal(merged.minHeight, 96);
    assert.ok(ratio(merged.color, merged.backgroundColor) >= 4.5, 'entered text is readable');
    assert.ok(ratio(p.textSecondary, merged.backgroundColor) >= 4.5, 'placeholder is readable');
  });
  test(`${scheme}: focus and error states use semantic tokens with 3:1 borders; cursor, selection and keyboard follow the scheme`, () => {
    const f = Object.assign({}, ...inputStyle(p, { focused: true, error: false, editable: true }));
    const e = Object.assign({}, ...inputStyle(p, { focused: false, error: true, editable: true }));
    assert.equal(f.borderColor, p.primary);
    assert.equal(e.borderColor, p.danger);
    assert.ok(ratio(f.borderColor, f.backgroundColor) >= 3 && ratio(p.borderStrong, f.backgroundColor) >= 3);
    const n = inputNativeProps(p, scheme);
    assert.equal(n.keyboardAppearance, scheme);
    assert.equal(n.cursorColor, p.primary);
    assert.equal(n.selectionColor, p.primary);
    assert.equal(n.placeholderTextColor, p.textSecondary);
  });
}

test('every text input in the app goes through TextField (or the OTP box): no raw TextInput elsewhere', () => {
  const offenders: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const full = join(d, f);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx$/.test(f) && !/(text-field|otp-input)\.tsx$/.test(f) && /<TextInput[\s>]/.test(readFileSync(full, 'utf8'))) offenders.push(full);
    }
  };
  walk('src');
  assert.deepEqual(offenders, [], 'raw TextInput bypasses the themed input style');
});

test('TextField merges the caller style after the themed style instead of replacing it', () => {
  const src = readFileSync('src/components/ui/text-field.tsx', 'utf8');
  assert.match(src, /style,\s*\.\.\.rest/, 'style must be destructured so {...rest} cannot overwrite the themed style');
  assert.match(src, /inputStyle\(theme,/);
});

// ===== story canvas (docs/STORY_DESIGN.md section 1) =====
import { StoryPalette } from '../src/constants/palette.ts';

/** Composite of `fg` at `alpha` over the opaque `bg`. */
function over(fg: string, alpha: number, bg: string): string {
  const c = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map((i) => Math.round(c(fg, i) * alpha + c(bg, i) * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}

test('story canvas: text, secondary text and progress meet contrast', () => {
  const s = StoryPalette;
  assert.ok(ratio(s.storyText, s.storyCanvas) >= 4.5);
  assert.ok(ratio(s.storyTextSecondary, s.storyCanvas) >= 4.5);
  assert.ok(ratio(s.storyText, Palette.dark.dawnStart) >= 4.5);
  assert.ok(ratio(s.storyTextSecondary, Palette.dark.dawnStart) >= 4.5);
  for (const photo of ['#FFFFFF', '#000000', '#808080']) {
    assert.ok(ratio(s.storyText, over(s.storyCanvas, s.storyScrimAlpha, photo)) >= 4.5, `name on scrim over ${photo}`);
  }
  assert.ok(ratio(s.storyProgressFill, over(s.storyText, s.storyProgressTrackAlpha, s.storyCanvas)) >= 3, 'progress fill vs track');
});

test('story canvas: secondary text is NOT safe on the scrim over a white photo (canvas only)', () => {
  const s = StoryPalette;
  assert.ok(ratio(s.storyTextSecondary, over(s.storyCanvas, s.storyScrimAlpha, '#FFFFFF')) < 4.5);
});
