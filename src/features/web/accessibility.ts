// react-native-web answers "a screen reader is on" unconditionally (which would stop every story from playing) and hands
// reduce-motion listeners a media-query event instead of a boolean. A web page cannot detect VoiceOver, so the answer is "no".
import { AccessibilityInfo } from 'react-native';

export function installWebAccessibility(): void {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  Object.assign(AccessibilityInfo, {
    isScreenReaderEnabled: () => Promise.resolve(false),
    isReduceMotionEnabled: () => Promise.resolve(query.matches),
    addEventListener(event: string, handler: (value: boolean) => void) {
      if (event !== 'reduceMotionChanged') return { remove: () => undefined };
      const listener = (e: MediaQueryListEvent) => handler(e.matches);
      query.addEventListener('change', listener);
      return { remove: () => query.removeEventListener('change', listener) };
    },
  });
}
