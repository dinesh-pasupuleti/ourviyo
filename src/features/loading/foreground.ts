import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

/** True while the app is in the foreground: looping animations run only then. */
export function useForeground(): boolean {
  const [fg, setFg] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setFg(s === 'active'));
    return () => sub.remove();
  }, []);
  return fg;
}

/** False while the phone reports no connection (the iPhone web app); the native app learns it from failed requests instead. */
export function useOnline(): boolean {
  const read = () => (Platform.OS === 'web' && typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true);
  const [online, setOnline] = useState(read);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** True once something has been loading for `ms` without an answer (a slow connection). Never delays anything; it only adds a reassuring line. */
export function useSlowHint(loading: boolean, ms = 8000): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setSlow(true), ms);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [loading, ms]);
  return loading && slow;
}
