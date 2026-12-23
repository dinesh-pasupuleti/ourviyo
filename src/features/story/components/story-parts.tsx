import type { ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextProps, type TextStyle } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { LogoMark } from '@/components/ui/logo';
import { Colors, Fonts, Radius, StoryPalette, Type, type TypeName } from '@/constants/theme';

import type { ChapterKey } from '../manifest.ts';
import { easeOutCubic, span } from '../motion.ts';
import type { ThemeSpec } from '../themes.ts';
import { fontFamily } from './theme-layers';

/** Story-canvas text: First Light type scale in the fixed dark story colours (P5-D5). */
export function StoryText({ type = 'body', secondary = false, maxScale, style, ...rest }: TextProps & { type?: TypeName; secondary?: boolean; maxScale?: number; style?: StyleProp<TextStyle> }) {
  const t = Type[type];
  return (
    <Text
      maxFontSizeMultiplier={maxScale ?? Math.min(t.maxScale, 1.3)}
      style={[{ color: secondary ? StoryPalette.storyTextSecondary : StoryPalette.storyText, fontSize: t.fontSize, lineHeight: t.lineHeight, fontWeight: t.fontWeight, fontFamily: Fonts?.[t.family] }, style]}
      {...rest}
    />
  );
}

export const CHAPTER_LABEL: Record<ChapterKey, string> = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', night: 'Night' };

/**
 * The chapter mark (docs/STORY_DESIGN.md 4.1): a sun on a horizon in the dark palette; night is the ring alone. `rise` 0..1
 * animates the dawn (morning rises, evening sinks); static when omitted.
 */
export function ChapterMark({ chapter, size = 56, rise }: { chapter: ChapterKey; size?: number; rise?: SharedValue<number> }) {
  const sun = size * 0.5;
  const style = useAnimatedStyle(() => {
    const r = rise ? rise.value : 1;
    if (chapter === 'morning') return { transform: [{ translateY: sun * (1 - r) }] };
    if (chapter === 'evening') return { transform: [{ translateY: sun * 0.35 * r }] };
    if (chapter === 'afternoon') return { opacity: r, transform: [{ scale: 0.92 + 0.08 * r }] };
    return {};
  });
  if (chapter === 'night') {
    return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: StoryPalette.storyTextSecondary }} />;
  }
  const horizon = chapter === 'afternoon' ? size * 0.78 : size * 0.6;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: horizon, overflow: 'hidden' }}>
        <Animated.View style={[{ position: 'absolute', left: (size - sun) / 2, top: horizon - (chapter === 'afternoon' ? sun * 1.15 : sun / 2), width: sun, height: sun, borderRadius: sun / 2, backgroundColor: Colors.dark.accent }, style]} />
      </View>
      <View style={{ position: 'absolute', left: size * 0.1, right: size * 0.1, top: horizon, height: 2, backgroundColor: Colors.dark.primary }} />
    </View>
  );
}

/** One segment per chapter, width proportional to its duration; the fill is driven by the story clock (transform only). */
export function ProgressSegments({ elapsed, chapters, manualIndex }: { elapsed: SharedValue<number>; chapters: { startMs: number; endMs: number }[]; manualIndex: number | null }) {
  return (
    <View style={styles.progress} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {chapters.map((c, i) => (
        <Segment key={i} elapsed={elapsed} startMs={c.startMs} endMs={c.endMs} manualFill={manualIndex === null ? null : i < manualIndex ? 1 : i > manualIndex ? 0 : 0.5} />
      ))}
    </View>
  );
}
function Segment({ elapsed, startMs, endMs, manualFill }: { elapsed: SharedValue<number>; startMs: number; endMs: number; manualFill: number | null }) {
  const fill = useAnimatedStyle(() => ({
    transform: [{ scaleX: manualFill ?? span(elapsed.value, startMs, endMs) }],
  }));
  return (
    <View style={[styles.segment, { flexGrow: Math.max(1, endMs - startMs), minWidth: 24 }]}>
      <Animated.View style={[styles.fill, { transformOrigin: 'left' }, fill]} />
    </View>
  );
}

/** A full-screen title card (docs/STORY_DESIGN.md 4.1); every value derives from the clock. */
export function TitleCard({ elapsed, startMs, ms, chapter, line, reduced, theme }: { elapsed: SharedValue<number>; startMs: number; ms: number; chapter: ChapterKey; line: string; reduced: boolean; theme?: ThemeSpec }) {
  const card = useAnimatedStyle(() => {
    const t = elapsed.value - startMs;
    if (reduced) return { opacity: span(t, 0, 120) };
    return { opacity: Math.min(easeOutCubic(span(t, 0, 280)), 1 - span(t, ms - 280, ms)) };
  });
  const name = useAnimatedStyle(() => {
    const t = elapsed.value - startMs;
    const e = reduced ? 1 : easeOutCubic(span(t, 90, 790));
    return { opacity: e, transform: [{ translateY: 8 * (1 - e) }] };
  });
  const sub = useAnimatedStyle(() => ({ opacity: reduced ? 1 : span(elapsed.value - startMs, 180, 880) }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.titleCard, card]}>
      <View style={styles.titleBlock}>
        <ChapterMark chapter={chapter} />
        <Animated.View style={name}>
          <StoryText type="display" accessibilityRole="header" style={theme ? { fontFamily: fontFamily(theme.title.font), fontStyle: theme.title.italic ? 'italic' : 'normal', letterSpacing: theme.title.spacing, textTransform: theme.title.upper ? 'uppercase' : 'none', fontWeight: theme.title.weight } : undefined}>{CHAPTER_LABEL[chapter]}</StoryText>
        </Animated.View>
        <Animated.View style={sub}>
          <StoryText type="caption" secondary numberOfLines={1}>{line}</StoryText>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

/** Opaque cover shown at once when the app leaves the foreground (P5-D12); no text, hidden from accessibility. */
export function PrivacyCover({ dark = true, background }: { dark?: boolean; background?: string }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: background ?? (dark ? StoryPalette.storyCanvas : Colors.light.background) }]}>
      <LogoMark size={64} scheme={dark ? 'dark' : undefined} />
    </View>
  );
}

export function Pill({ children }: { children: ReactNode }) {
  return <View style={styles.pill}>{children}</View>;
}

const styles = StyleSheet.create({
  progress: { flexDirection: 'row', gap: 4, height: 3 },
  segment: { height: 3, borderRadius: Radius.pill, backgroundColor: StoryPalette.storyProgressTrack, overflow: 'hidden' },
  fill: { flex: 1, backgroundColor: StoryPalette.storyProgressFill },
  titleCard: { backgroundColor: StoryPalette.storyCanvas, alignItems: 'center' },
  titleBlock: { position: 'absolute', top: '42%', alignItems: 'center', gap: 12, transform: [{ translateY: -60 }] },
  cover: { alignItems: 'center', justifyContent: 'center', zIndex: 100 },
  pill: { alignSelf: 'flex-start', backgroundColor: StoryPalette.storyScrim, borderRadius: Radius.pill, paddingVertical: 2, paddingHorizontal: 8 },
});
