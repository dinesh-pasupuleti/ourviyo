import * as SecureStore from 'expo-secure-store';

/** The highest streak milestone already celebrated on this device for a circle (so a celebration shows once). Local, not synced. */
const key = (circleId: string) => `ourviyo.streak.${circleId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function readCelebrated(circleId: string): Promise<number> {
  try {
    const v = Number(await SecureStore.getItemAsync(key(circleId)));
    return Number.isInteger(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}
export async function writeCelebrated(circleId: string, milestone: number): Promise<void> {
  try {
    await SecureStore.setItemAsync(key(circleId), String(milestone));
  } catch {
    // a celebration may repeat; nothing else depends on it
  }
}
