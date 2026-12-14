import { ActivityIndicator, StyleSheet, View, type PressableProps } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { tapFeedback } from '@/lib/haptics';

/** `danger` (filled) is for permanent deletions; `dangerQuiet` (outlined) for hard-to-undo but smaller steps like leaving or removing. */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerQuiet';
type Size = 'sm' | 'md' | 'lg';
const HEIGHT: Record<Size, number> = { sm: 40, md: 48, lg: 56 };

export type ButtonProps = Omit<PressableProps, 'children' | 'style'> & {
  label: string;
  variant?: Variant;
  size?: Size;
  loading?: boolean;
};

/** Pill button. While `loading` it ignores presses (duplicate-request prevention) and keeps its width. */
export function Button({ label, variant = 'primary', size = 'md', loading = false, disabled, onPress, ...rest }: ButtonProps) {
  const theme = useTheme();
  const inactive = Boolean(disabled) || loading;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy: loading }}
      hitSlop={size === 'sm' ? (Layout.minTouch - HEIGHT.sm) / 2 : 0}
      disabled={inactive}
      onPress={
        inactive || !onPress
          ? undefined
          : (e) => {
              if (variant === 'primary' || variant === 'danger') tapFeedback();
              onPress(e);
            }
      }
      style={({ pressed }) => [
        styles.base,
        { height: HEIGHT[size], paddingHorizontal: size === 'sm' ? Spacing.three : Spacing.four },
        variant === 'primary' && { backgroundColor: pressed ? theme.primaryPressed : theme.primary },
        variant === 'secondary' && { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement, borderWidth: 1.5, borderColor: theme.borderStrong },
        variant === 'ghost' && { backgroundColor: pressed ? theme.backgroundSelected : 'transparent' },
        variant === 'danger' && { backgroundColor: theme.danger, opacity: pressed ? 0.85 : 1 },
        variant === 'dangerQuiet' && { backgroundColor: pressed ? theme.dangerSurface : 'transparent', borderWidth: 1.5, borderColor: theme.danger },
        disabled && !loading && { opacity: 0.4 },
      ]}
      {...rest}>
      <View style={styles.row}>
        {loading ? (
          <ActivityIndicator color={variant === 'primary' || variant === 'danger' ? theme.onPrimary : variant === 'dangerQuiet' ? theme.danger : theme.primary} />
        ) : (
          <ThemedText type="bodyStrong" themeColor={variant === 'primary' || variant === 'danger' ? 'onPrimary' : variant === 'ghost' ? 'primary' : variant === 'dangerQuiet' ? 'danger' : 'text'}>
            {label}
          </ThemedText>
        )}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center', minWidth: 120 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
