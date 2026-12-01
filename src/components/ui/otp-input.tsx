import { useEffect, useRef, type ComponentRef } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { sanitizeOtp } from '@/features/auth/otp';
import { useTheme } from '@/hooks/use-theme';

export type OtpInputProps = {
  value: string;
  onChange: (value: string) => void;
  length?: number;
  disabled?: boolean;
  error?: boolean;
  autoFocus?: boolean;
};

/**
 * One hidden TextInput receives typing, paste and one-time-code autofill; the boxes only display it.
 * Announced as a single field. Boxes are flexible so six digits fit a 320 dp screen.
 */
export function OtpInput({ value, onChange, length = 6, disabled = false, error = false, autoFocus = true }: OtpInputProps) {
  const theme = useTheme();
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!disabled && value === '') ref.current?.focus();
  }, [disabled, value]);
  const half = Math.ceil(length / 2);
  return (
    <Pressable onPress={() => ref.current?.focus()} accessible={false}>
      <View style={styles.row}>
        {Array.from({ length }).map((_, i) => (
          <View key={i} style={[styles.box, i === half && styles.gap, {
            backgroundColor: theme.backgroundElement,
            borderColor: error ? theme.danger : i === Math.min(value.length, length - 1) && !disabled ? theme.primary : theme.borderStrong,
            borderWidth: error || i === value.length ? 2 : 1.5,
            opacity: disabled ? 0.5 : 1,
          }]}>
            <ThemedText type="code" accessibilityElementsHidden importantForAccessibility="no">
              {value[i] ?? ''}
            </ThemedText>
          </View>
        ))}
      </View>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={(t) => onChange(sanitizeOtp(t, length))}
        editable={!disabled}
        autoFocus={autoFocus}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={length}
        caretHidden
        contextMenuHidden={false}
        accessibilityLabel={`Verification code, ${length} digits`}
        accessibilityHint="Enter the code from your email"
        style={styles.hidden}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'center', gap: Spacing.two },
  box: { flex: 1, maxWidth: 52, minWidth: 36, height: 56, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  gap: { marginLeft: Spacing.three },
  hidden: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0.015, color: 'transparent' },
});
