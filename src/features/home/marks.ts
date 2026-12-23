import * as SecureStore from 'expo-secure-store';

import { readCelebrated, writeCelebrated } from '../social/celebrated.ts';

/** What was already celebrated on this device, per circle and kind (so Home never celebrates the same thing twice). Streaks share the circle page's record. */
const key = (kind: string, circleId: string) => `ourviyo.celebrate.${kind}.${circleId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function readMark(kind: 'photos' | 'anniversary' | 'streak', circleId: string): Promise<number> {
  if (kind === 'streak') return readCelebrated(circleId);
  try {
    const v = Number(await SecureStore.getItemAsync(key(kind, circleId)));
    return Number.isInteger(v) && v > 0 ? v : 0;
  } catch {
    return Number.MAX_SAFE_INTEGER;   // when unsure, do not celebrate: never repeat
  }
}
export async function writeMark(kind: 'photos' | 'anniversary' | 'streak', circleId: string, value: number): Promise<void> {
  if (kind === 'streak') return writeCelebrated(circleId, value);
  try {
    await SecureStore.setItemAsync(key(kind, circleId), String(value));
  } catch {
    // may celebrate once more; nothing else depends on it
  }
}
