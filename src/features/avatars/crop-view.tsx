import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { clampView, cropRect, MAX_ZOOM, type CropRect, type CropView } from './model.ts';

/** Round crop preview: what is inside the circle is exactly what becomes the picture. Drag to move, + and − (or the buttons) to zoom. */
export function AvatarCrop({ photo, busy, onConfirm, onCancel }: { photo: { uri: string; width: number; height: number }; busy: boolean; onConfirm: (rect: CropRect) => void; onCancel: () => void }) {
  const theme = useTheme();
  const { width: screenW } = useWindowDimensions();
  const view = Math.max(200, Math.min(300, screenW - Spacing.four * 2 - 16));
  const [v, setV] = useState<CropView>({ zoom: 1, dx: 0, dy: 0 });
  const start = useRef<CropView>(v);
  const latest = useRef<CropView>(v);
  useEffect(() => {
    latest.current = v;
  });
  const { width: w, height: h } = photo;
  // the responder reads the refs only when a touch happens, never while rendering
  /* eslint-disable react-hooks/refs */
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          start.current = latest.current;
        },
        onPanResponderMove: (_e, g) => setV(clampView(w, h, view, { ...start.current, dx: start.current.dx + g.dx, dy: start.current.dy + g.dy })),
      }),
    [w, h, view],
  );
  /* eslint-enable react-hooks/refs */
  const zoomBy = (d: number) => setV((cur) => clampView(w, h, view, { ...cur, zoom: cur.zoom + d }));
  const c = clampView(w, h, view, v);
  const scale = (view / Math.min(w, h)) * c.zoom;
  return (
    <View style={styles.wrap}>
      <ThemedText type="title">Position your picture</ThemedText>
      <ThemedText themeColor="textSecondary" style={styles.center}>Drag to move it. Everything inside the circle is your picture.</ThemedText>
      <View
        {...pan.panHandlers}
        accessible
        accessibilityLabel="Picture preview. Use the zoom buttons to resize."
        style={[styles.circle, { width: view, height: view, borderRadius: view / 2, borderColor: theme.accent, backgroundColor: theme.backgroundSelected }]}
        testID="avatar-crop">
        <Image source={{ uri: photo.uri }} contentFit="fill" style={{ position: 'absolute', width: w * scale, height: h * scale, left: view / 2 + c.dx - (w * scale) / 2, top: view / 2 + c.dy - (h * scale) / 2 }} />
      </View>
      <View style={[styles.zoom, { width: view }]}>
        <ZoomButton label="−" a11y="Zoom out" disabled={c.zoom <= 1} onPress={() => zoomBy(-0.25)} />
        <ThemedText type="caption" themeColor="textSecondary" style={styles.zoomText} numberOfLines={1}>{`Zoom ${Math.round(c.zoom * 100)}%`}</ThemedText>
        <ZoomButton label="+" a11y="Zoom in" disabled={c.zoom >= MAX_ZOOM} onPress={() => zoomBy(0.25)} />
      </View>
      <Button label="Use this picture" loading={busy} onPress={() => onConfirm(cropRect(w, h, view, c))} />
      <Button label="Cancel" variant="ghost" onPress={onCancel} disabled={busy} />
    </View>
  );
}

/** A round 48 pt control: fixed size, so it can never grow into the label beside it (the shared Button has a minimum width of 120). */
function ZoomButton({ label, a11y, disabled, onPress }: { label: string; a11y: string; disabled: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={[styles.zoomBtn, { backgroundColor: theme.backgroundElement, borderColor: theme.borderStrong, opacity: disabled ? 0.4 : 1 }]}>
      <ThemedText type="heading" style={styles.zoomGlyph}>{label}</ThemedText>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.three, alignItems: 'center' },
  center: { textAlign: 'center' },
  circle: { overflow: 'hidden', borderWidth: 3 },
  zoom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  zoomBtn: { width: 48, height: 48, borderRadius: 24, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  zoomGlyph: { textAlign: 'center', lineHeight: 26 },
  zoomText: { flex: 1, textAlign: 'center' },
});
