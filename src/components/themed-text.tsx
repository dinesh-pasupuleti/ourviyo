import { Text, type TextProps } from 'react-native';

import { Fonts, Type, type ThemeColor, type TypeName } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type ThemedTextProps = TextProps & { type?: TypeName; themeColor?: ThemeColor };

/** Text in the First Light type scale. Display and title are announced as headers. */
export function ThemedText({ style, type = 'body', themeColor, accessibilityRole, ...rest }: ThemedTextProps) {
  const theme = useTheme();
  const t = Type[type];
  const role = accessibilityRole ?? (type === 'display' || type === 'title' || type === 'heading' ? 'header' : undefined);
  return (
    <Text
      accessibilityRole={role}
      maxFontSizeMultiplier={t.maxScale}
      style={[
        { color: theme[themeColor ?? 'text'], fontSize: t.fontSize, lineHeight: t.lineHeight, fontWeight: t.fontWeight, fontFamily: Fonts?.[t.family] },
        style,
      ]}
      {...rest}
    />
  );
}
