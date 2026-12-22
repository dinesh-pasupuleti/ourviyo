import { Image } from 'expo-image';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Layout, Motion, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { usePhotos } from '../provider';
import type { Variant } from '../signed-url-cache.ts';

/** How long a photo may stay "loading" (no URL yet) before the person is offered Retry instead of an endless spinner. */
export const LOADING_PATIENCE_MS = 10_000;

/**
 * A private photo from a signed URL that never leaves the person staring at a blank box. While the URL is on its way it shows a spinner;
 * if the URL does not arrive in time, or the picture fails to load or decode, it says so and offers Retry. Retry forgets that photo's URL and
 * wait (the cache asks the server again at once, with the person's own session) and mounts a fresh image. Memory cache only, like every private
 * photo; nothing about the photo is logged. `compact` is for small tiles: just a retry mark.
 */
export function RetryImage({
  postId,
  variant,
  uri,
  placeholderUri = null,
  fit = 'cover',
  recyclingKey,
  transition = Motion.quick,
  compact = false,
  rounded = false,
  label,
  style,
}: {
  postId: string;
  variant: Variant;
  uri: string | null;
  placeholderUri?: string | null;
  fit?: 'cover' | 'contain';
  recyclingKey?: string;
  transition?: number;
  compact?: boolean;
  rounded?: boolean;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const { urls } = usePhotos();
  const [attempt, setAttempt] = useState(0);
  const [failedUri, setFailedUri] = useState<string | null>(null); // the URL that failed: a NEW URL (refreshed) is a fresh try
  const [waited, setWaited] = useState(false);

  useEffect(() => {
    if (uri !== null) return;
    const t = setTimeout(() => setWaited(true), LOADING_PATIENCE_MS);
    return () => clearTimeout(t);
  }, [uri, attempt]);

  const retry = useCallback(() => {
    setFailedUri(null);
    setWaited(false);
    setAttempt((n) => n + 1);
    // both sizes: the viewer shows the thumbnail while the full picture is on its way
    urls.invalidate([postId], 'display');
    urls.invalidate([postId], 'thumb');
    void urls.ensure([postId], variant);
  }, [urls, postId, variant]);

  const corners = rounded ? { borderRadius: Radius.sm } : null;
  const failed = (uri !== null && failedUri === uri) || (uri === null && waited);
  if (failed) {
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: theme.backgroundSelected }, corners, style]}>
        {compact ? (
          <Pressable accessibilityRole="button" accessibilityLabel={label ? `${label}. Retry loading` : 'Retry loading photo'} onPress={retry} hitSlop={Layout.minTouch / 2} style={styles.mark}>
            <ThemedText type="heading" themeColor="textSecondary">↻</ThemedText>
          </Pressable>
        ) : (
          <>
            <ThemedText type="body" themeColor="textSecondary" style={styles.message}>This photo didn&apos;t load.</ThemedText>
            <Button label="Retry" variant="secondary" size="sm" onPress={retry} />
          </>
        )}
      </View>
    );
  }
  if (uri === null) {
    return (
      <View accessible accessibilityLabel={label ? `${label}, loading` : 'Loading photo'} style={[styles.fill, styles.center, { backgroundColor: theme.backgroundSelected }, corners, style]}>
        {compact ? null : <ActivityIndicator color={theme.textSecondary} />}
      </View>
    );
  }
  return (
    <View style={[styles.fill, corners, style]}>
      <Image
        key={attempt}
        source={{ uri }}
        placeholder={placeholderUri ? { uri: placeholderUri } : null}
        placeholderContentFit={fit}
        recyclingKey={recyclingKey}
        cachePolicy="memory"
        contentFit={fit}
        transition={transition}
        accessibilityLabel={label}
        accessible={label !== undefined}
        onError={() => setFailedUri(uri)}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center', gap: Spacing.two },
  message: { textAlign: 'center' },
  mark: { width: Layout.minTouch, height: Layout.minTouch, alignItems: 'center', justifyContent: 'center' },
});
