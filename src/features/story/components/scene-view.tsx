import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { Avatar } from '@/components/ui/avatar';
import { Radius, Spacing, StoryMotion, StoryPalette } from '@/constants/theme';

import { assignSlots, fitFor, heroIndex, LAYOUTS, type Template } from '../layouts.ts';
import type { ChapterKey, Scene, StoryPost } from '../manifest.ts';
import { chipOpacity, ENTER_MS, sceneOpacity, singleTransform, tileDelay, tileStyle, type Transition } from '../motion.ts';
import { frameExtra, framePad, sceneExtra, type ThemeSpec } from '../themes.ts';
import { FrameChrome, frameBox } from './theme-layers';
import { ChapterMark, CHAPTER_LABEL, Pill, StoryText } from './story-parts';

export type ImageSource = { display: string | null; thumb: string | null };
type Box = { width: number; height: number };

export type SceneViewProps = {
  scene: Scene;
  startMs: number;
  elapsed: SharedValue<number>;
  box: Box;
  posts: ReadonlyMap<string, StoryPost>;
  nameOf: (userId: string) => string;
  sourceOf: (postId: string) => ImageSource;
  failed: ReadonlySet<string>;
  onImageError: (postId: string) => void;
  templateIndex: number;
  move: number;
  enter: Transition;
  leaveByDip: boolean;
  reduced: boolean;
  overlayChapter: ChapterKey | null;
  /** The day's playback theme; absent for the plain look (older paths, tests). */
  theme?: ThemeSpec;
};

/** The photos of a scene that can actually be shown on this device, and the layout to use (re-laid out if any dropped). */
export function usableScene(scene: Scene, posts: ReadonlyMap<string, StoryPost>, failed: ReadonlySet<string>, templateIndex: number) {
  const usable = scene.posts.map((id) => posts.get(id)).filter((p): p is StoryPost => !!p && !failed.has(p.id));
  if (usable.length === 0) return null;
  const landscapes = usable.filter((p) => p.width > p.height).length;
  const layout = `g${usable.length}l${landscapes}`;
  const variants = LAYOUTS[layout];
  if (!variants) return null;
  const same = layout === scene.layout;
  const template: Template = variants[same ? templateIndex % variants.length : 0];
  const placed = assignSlots(template, usable.map((p) => ({ ...p, landscape: p.width > p.height })));
  return placed ? { usable, template, placed } : null;
}

function Photo({ source, onError, fit }: { source: ImageSource; onError: () => void; fit: 'cover' | 'contain' }) {
  const uri = source.display ?? source.thumb;
  if (!uri) return null;
  // memory cache only (P5-D7): private photos never reach the disk cache; the display image crossfades over the thumbnail
  return <Image source={{ uri }} cachePolicy="memory" contentFit={fit} transition={StoryMotion.chipFade} onError={onError} style={StyleSheet.absoluteFill} accessible={false} />;
}

export function SceneView(p: SceneViewProps) {
  const plan = usableScene(p.scene, p.posts, p.failed, p.templateIndex);
  const themeKey = p.theme?.key;
  const container = useAnimatedStyle(() => {
    const opacity = sceneOpacity(p.elapsed.value - p.startMs, p.scene.ms, p.enter, p.leaveByDip, p.reduced);
    if (!themeKey) return { opacity };
    const e = sceneExtra(themeKey, p.elapsed.value - p.startMs, p.scene.ms, p.reduced);
    return { opacity, transform: [{ perspective: 900 }, { translateX: e.tx }, { translateY: e.ty }, { rotateY: `${e.rotY}deg` }, { scale: e.scale }] };
  });
  if (!plan) return null;
  const { width: W, height: H } = p.box;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, themeKey === 'scrapbook' ? styles.originLeft : null, container]} pointerEvents="none">
      {p.overlayChapter ? <ChapterOverlay chapter={p.overlayChapter} elapsed={p.elapsed} startMs={p.startMs} reduced={p.reduced} /> : null}
      {plan.placed.length === 1 ? (
        <SingleFrame {...p} post={plan.placed[0].photo} rect={plan.placed[0].slot.r} W={W} H={H} />
      ) : (
        plan.placed.map(({ slot, photo }, j) => (
          <Tile key={photo.id} {...p} post={photo} rect={slot.r} W={W} H={H} index={j} count={plan.placed.length} hero={heroIndex(plan.template) === j} />
        ))
      )}
    </Animated.View>
  );
}

function ChapterOverlay({ chapter, elapsed, startMs, reduced }: { chapter: ChapterKey; elapsed: SharedValue<number>; startMs: number; reduced: boolean }) {
  const style = useAnimatedStyle(() => {
    const e = reduced ? 1 : chipOpacity(elapsed.value - startMs, 180, false);
    return { opacity: e, transform: [{ translateY: 8 * (1 - e) }] };
  });
  return (
    <Animated.View style={[styles.overlay, style]}>
      <ChapterMark chapter={chapter} size={16} />
      <StoryText type="title" accessibilityRole="header">{CHAPTER_LABEL[chapter]}</StoryText>
    </Animated.View>
  );
}

type FrameProps = SceneViewProps & { post: StoryPost; rect: readonly [number, number, number, number]; W: number; H: number };

/** A single photo: the rect is a maximum box; the photo is fitted whole (never cropped), top-anchored, name and caption beneath. */
function SingleFrame(p: FrameProps) {
  const [x, y, w, h] = p.rect;
  const aspect = p.post.width / p.post.height;
  const maxW = w * p.W;
  const maxH = h * p.H;
  const fp0 = p.theme ? framePad(p.theme, maxW, maxH) : { pad: 0, bottom: 0 };
  const fw = Math.min(maxW - 2 * fp0.pad, (maxH - fp0.pad - fp0.bottom) * aspect);
  const fh = fw / aspect;
  const fp = p.theme ? framePad(p.theme, fw, fh) : fp0;
  const left = x * p.W + (p.templateIndex % 4 === 2 ? fp.pad : p.templateIndex % 4 === 3 ? maxW - fw - fp.pad : (maxW - fw) / 2);
  const top = y * p.H + fp.pad;
  const themeKey = p.theme?.key;
  const life = p.scene.ms + (p.enter === 'dissolve' ? 700 : 0);
  const inner = useAnimatedStyle(() => {
    const tau = p.elapsed.value - p.startMs + (p.enter === 'dissolve' ? 700 : 0);
    const s = singleTransform(tau, life, p.move, p.reduced);
    return { transform: [{ translateX: s.tx * fw }, { translateY: s.ty * fh }, { scale: s.scale }] };
  });
  const themed = useAnimatedStyle(() => {
    if (!themeKey) return {};
    const e = frameExtra(themeKey, p.elapsed.value - p.startMs, life, 0, p.reduced);
    return { opacity: e.op, transform: [{ perspective: 800 }, { translateX: e.tx }, { translateY: e.ty }, { rotate: `${e.rot}deg` }, { rotateY: `${e.rotY}deg` }, { scale: e.scale }] };
  });
  // the name and caption come up with the photo: a fade and a small rise (no motion when reduced)
  const meta = useAnimatedStyle(() => {
    const e = chipOpacity(p.elapsed.value - p.startMs, 280, p.reduced);
    return { opacity: e, transform: [{ translateY: p.reduced ? 0 : 10 * (1 - e) }] };
  });
  const name = p.nameOf(p.post.userId);
  return (
    <>
      <Animated.View style={[{ position: 'absolute', left, top, width: fw, height: fh }, themed]}>
        {p.theme ? <View style={[{ position: 'absolute', left: -fp.pad, top: -fp.pad, width: fw + 2 * fp.pad, height: fh + fp.pad + fp.bottom }, frameBox(p.theme, 0, 0)]} /> : null}
        <View style={[styles.frame, { left: 0, top: 0, width: fw, height: fh }, p.theme ? { borderRadius: Math.min(p.theme.frame.radius, 22) } : null]}>
          <Animated.View style={[StyleSheet.absoluteFill, inner]}>
            <Photo source={p.sourceOf(p.post.id)} onError={() => p.onImageError(p.post.id)} fit="contain" />
          </Animated.View>
          {p.theme?.tint ? <View style={[StyleSheet.absoluteFill, { backgroundColor: p.theme.tint }]} /> : null}
        </View>
        {p.theme ? <FrameChrome theme={p.theme} w={fw} h={fh} idx={0} elapsed={p.elapsed} startMs={p.startMs} delay={0} reduced={p.reduced} /> : null}
      </Animated.View>
      <Animated.View style={[styles.meta, { left, top: top + fh + fp.bottom + Spacing.three, width: Math.max(fw, 160) }, meta]}>
        <View style={styles.nameRow}>
          <Avatar name={name} seed={p.post.userId} size={24} scheme="dark" />
          <StoryText type="caption" style={styles.bold} numberOfLines={1}>{name}</StoryText>
        </View>
        {p.post.caption ? (
          <StoryText type="body" numberOfLines={3} maxScale={1.5}>{p.post.caption}</StoryText>
        ) : null}
      </Animated.View>
    </>
  );
}

/** A tile of a multi-photo scene: staggered entry, hero push, a name chip once settled (no captions, no avatars). */
function Tile(p: FrameProps & { index: number; count: number; hero: boolean }) {
  const [x, y, w, h] = p.rect;
  const left = x * p.W;
  const top = y * p.H;
  const tw = w * p.W;
  const th = h * p.H;
  const delay = tileDelay(p.index, p.count, p.move);
  const leftHalf = x + w / 2 < 0.5;
  const tp = p.theme ? framePad(p.theme, tw, th) : { pad: 0, bottom: 0 };
  const themeKey = p.theme?.key;
  const tile = useAnimatedStyle(() => {
    const s = tileStyle(p.elapsed.value - p.startMs, p.scene.ms, delay, p.move, leftHalf, p.hero, p.reduced, StoryMotion.enterOffset);
    if (!themeKey) return { opacity: s.opacity, transform: [{ translateX: s.tx }, { translateY: s.ty }] };
    const e = frameExtra(themeKey, p.elapsed.value - p.startMs - delay, p.scene.ms, p.index, p.reduced);
    return { opacity: s.opacity * e.op, transform: [{ perspective: 800 }, { translateX: s.tx + e.tx }, { translateY: s.ty + e.ty }, { rotate: `${e.rot}deg` }, { rotateY: `${e.rotY}deg` }, { scale: e.scale }] };
  });
  const inner = useAnimatedStyle(() => {
    const s = tileStyle(p.elapsed.value - p.startMs, p.scene.ms, delay, p.move, leftHalf, p.hero, p.reduced, StoryMotion.enterOffset);
    return { transform: [{ scale: s.imageScale }] };
  });
  const chip = useAnimatedStyle(() => ({ opacity: chipOpacity(p.elapsed.value - p.startMs, delay + ENTER_MS, p.reduced) }));
  const fullName = p.nameOf(p.post.userId);
  const name = tw < 128 ? (fullName.split(/\s+/)[0] ?? fullName) : fullName;
  // a captioned tile carries its name and caption on a translucent band at its foot, sized to the tile (never more than about 40% of it);
  // tiles too small to read a caption on keep the name chip
  const caption = p.post.caption && tw >= 96 && th >= 110 ? p.post.caption : null;
  const lines = th >= 200 ? 3 : th >= 140 ? 2 : 1;
  const band = useAnimatedStyle(() => {
    const e = chipOpacity(p.elapsed.value - p.startMs, delay + ENTER_MS, p.reduced);
    return { opacity: e, transform: [{ translateY: p.reduced ? 0 : 10 * (1 - e) }] };
  });
  return (
    <Animated.View style={[styles.frame, { left, top, width: tw, height: th }, p.theme ? { ...frameBox(p.theme, tp.pad, tp.bottom), overflow: 'hidden' } : null, tile]}>
      <View style={{ position: 'absolute', left: tp.pad, top: tp.pad, right: tp.pad, bottom: tp.bottom, overflow: 'hidden', borderRadius: p.theme ? Math.min(p.theme.frame.radius, 6) : 0 }}>
        <Animated.View style={[StyleSheet.absoluteFill, inner]}>
          <Photo source={p.sourceOf(p.post.id)} onError={() => p.onImageError(p.post.id)} fit={fitFor((tw - 2 * tp.pad) / (th - tp.pad - tp.bottom), p.post.width / p.post.height)} />
        </Animated.View>
        {p.theme?.tint ? <View style={[StyleSheet.absoluteFill, { backgroundColor: p.theme.tint }]} /> : null}
      </View>
      {p.theme ? <FrameChrome theme={p.theme} w={tw} h={th} idx={p.index} elapsed={p.elapsed} startMs={p.startMs} delay={delay} reduced={p.reduced} /> : null}
      {caption ? (
        <Animated.View style={[styles.band, { maxHeight: th * 0.42 }, band]}>
          <StoryText type="micro" style={styles.bold} numberOfLines={1}>{name}</StoryText>
          <StoryText type={tw >= 200 && th >= 280 ? 'caption' : 'micro'} numberOfLines={lines} maxScale={1.3}>{caption}</StoryText>
        </Animated.View>
      ) : (
        <Animated.View style={[styles.chip, { maxWidth: tw - 16 }, chip]}>
          <Pill>
            <StoryText type="micro" numberOfLines={1}>{name}</StoryText>
          </Pill>
        </Animated.View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  originLeft: { transformOrigin: '0% 50%' },
  frame: { position: 'absolute', borderRadius: Radius.sm, overflow: 'hidden' },
  meta: { position: 'absolute', gap: Spacing.two },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  bold: { fontWeight: '600' },
  chip: { position: 'absolute', left: 8, bottom: 8 },
  band: { position: 'absolute', left: 0, right: 0, bottom: 0, gap: 2, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: StoryPalette.storyScrim, overflow: 'hidden' },
  overlay: { position: 'absolute', left: 0, top: 0, flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});
