import type { TextStyle } from 'react-native';

/** The semantic First Light colors an input needs (a subset of the palette; keeps this module free of native imports). */
export type InputColors = { text: string; textSecondary: string; backgroundElement: string; borderStrong: string; primary: string; danger: string };

export type InputState = { focused: boolean; error: boolean; editable: boolean };

/**
 * The themed look of a text input: text, background, border and focus come ONLY from semantic tokens. A caller's `extra`
 * style is merged AFTER, so it can adjust layout (height, padding) but a layout-only style can never strip the theme.
 * (Regression: the caption field passed its own `style`, which replaced the whole themed style and left black text on a
 * dark background.)
 */
export function inputStyle(c: InputColors, s: InputState, extra?: TextStyle | TextStyle[] | null): TextStyle[] {
  const borderColor = s.error ? c.danger : s.focused ? c.primary : c.borderStrong;
  const base: TextStyle = { color: c.text, backgroundColor: c.backgroundElement, borderColor, borderWidth: s.focused || s.error ? 2 : 1.5, opacity: s.editable ? 1 : 0.4 };
  return [base, ...(Array.isArray(extra) ? extra : extra ? [extra] : [])];
}

/** Cursor, selection, placeholder and the iOS keyboard theme, all derived from the same tokens and the active scheme. */
export function inputNativeProps(c: InputColors, scheme: 'light' | 'dark') {
  return { placeholderTextColor: c.textSecondary, cursorColor: c.primary, selectionColor: c.primary, keyboardAppearance: scheme } as const;
}
