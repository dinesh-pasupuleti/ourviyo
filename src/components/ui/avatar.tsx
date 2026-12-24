import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Colors, Fonts, Type } from '@/constants/theme';
import { builtinById } from '@/features/avatars/builtin.ts';
import { isUserId } from '@/features/avatars/model.ts';
import { useAvatar } from '@/features/avatars/store.ts';
import { useColorScheme } from '@/hooks/use-color-scheme';

const TINTS_LIGHT = ['#F6D9C4', '#EBD9A8', '#D9E3C5', '#CFE0DC', '#E4D2E3', '#F2CFCB'];
const TINTS_DARK = ['#5A3A2A', '#5A4A24', '#3C4A2E', '#2F4A45', '#4B3A4A', '#5A302D'];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * A person's picture: their chosen photo or built-in picture when the profile has one the viewer may see, otherwise initials on a deterministic
 * warm tint (also shown while a picture loads or if it fails). `seed` is the person's id, which is how the picture is looked up.
 */
export function Avatar({ name, seed, size = 40, scheme }: { name: string; seed: string; size?: number; scheme?: 'light' | 'dark' }) {
  const view = useAvatar(isUserId(seed) ? seed : null);
  const [broken, setBroken] = useState<string | null>(null);
  const built = view.kind === 'builtin' ? builtinById(view.id) : undefined;
  const system = useColorScheme();
  const theme = Colors[scheme ?? (system === 'dark' ? 'dark' : 'light')];       // the palette itself, never a scene's colours: the tints are fixed pastels
  const dark = theme.background === Colors.dark.background;
  const tint = (dark ? TINTS_DARK : TINTS_LIGHT)[hash(seed) % TINTS_LIGHT.length]!;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
  if (built) {
    return (
      <View accessibilityElementsHidden importantForAccessibility="no" style={[styles.box, { width: size, height: size, borderRadius: size / 2, backgroundColor: built.bg }]}>
        <Text maxFontSizeMultiplier={1.2} style={{ fontSize: size * 0.54, lineHeight: size * 0.7, textAlign: 'center' }}>{built.glyph}</Text>
      </View>
    );
  }
  const showImage = view.kind === 'image' && broken !== view.url;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no" style={[styles.box, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint, overflow: 'hidden' }]}>
      {showImage ? <Image source={{ uri: view.url }} style={StyleSheet.absoluteFill} contentFit="cover" transition={160} onError={() => setBroken(view.url)} /> : scheme ? (
        <Text maxFontSizeMultiplier={1.3} style={{ color: theme.text, fontSize: Type.caption.fontSize * (size < 28 ? 0.8 : 1), fontWeight: Type.caption.fontWeight, fontFamily: Fonts?.sans }}>{initials}</Text>
      ) : (
        <ThemedText type={size >= 56 ? 'heading' : 'caption'}>{initials}</ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ box: { alignItems: 'center', justifyContent: 'center' } });
