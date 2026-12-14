import { Image } from 'expo-image';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Motion, Radius } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * A private photo from a signed URL or a local picked file. Memory cache only (cachePolicy "memory"): private images are
 * never written to the on-device disk cache, and the memory cache is emptied on sign-out. Plain placeholder while the URL
 * is not available yet.
 */
export function PhotoImage({ uri, label, style, fit = 'cover' }: { uri: string | null; label: string; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain' }) {
  const theme = useTheme();
  if (!uri) return <View accessible accessibilityLabel={`${label}, loading`} style={[styles.box, { backgroundColor: theme.backgroundSelected }, style]} />;
  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundSelected }, style]}>
      <Image source={{ uri }} cachePolicy="memory" contentFit={fit} transition={Motion.quick} accessibilityLabel={label} style={StyleSheet.absoluteFill} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { borderRadius: Radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' } });
