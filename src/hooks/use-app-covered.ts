import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

/** True whenever the app is not in the foreground (inactive or background): private photo screens render an opaque cover (P5-D12). */
export function useAppCovered(): boolean {
  const [covered, setCovered] = useState(AppState.currentState !== 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => setCovered(s !== 'active'));
    return () => sub.remove();
  }, []);
  return covered;
}
