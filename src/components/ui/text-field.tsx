import { forwardRef, useState, type ComponentRef } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

import { inputNativeProps, inputStyle } from './input-style';

export type TextFieldProps = TextInputProps & { label: string; helper?: string; error?: string | null };

/** Labelled input. Errors are shown as text (never color alone) and announced. */
export const TextField = forwardRef<ComponentRef<typeof TextInput>, TextFieldProps>(function TextField({ label, helper, error, editable = true, onFocus, onBlur, style, ...rest }, ref) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return (
    <View style={styles.wrap}>
      <ThemedText type="caption" themeColor="textSecondary" nativeID={`${label}-label`}>
        {label}
      </ThemedText>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        accessibilityHint={helper}
        editable={editable}
        {...inputNativeProps(theme, scheme)}
        maxFontSizeMultiplier={2}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        style={[styles.input, ...inputStyle(theme, { focused, error: Boolean(error), editable }, style as never)]}
        {...rest}
      />
      {error ? (
        <ThemedText type="caption" themeColor="danger" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </ThemedText>
      ) : helper ? (
        <ThemedText type="caption" themeColor="textSecondary">
          {helper}
        </ThemedText>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: Spacing.one },
  input: { minHeight: 52, borderRadius: Radius.md, paddingHorizontal: Spacing.three, fontSize: 16 },
});
