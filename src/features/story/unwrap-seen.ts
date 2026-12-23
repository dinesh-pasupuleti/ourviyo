import * as SecureStore from 'expo-secure-store';

/** Whether the unwrap of a daily memory was already shown on this device (local only, not synced; it never gates access to the memory). */
const key = (storyId: string) => `ourviyo.unwrap.${storyId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function wasUnwrapped(storyId: string): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(key(storyId))) === '1';
  } catch {
    return true;   // when unsure, go straight to the memory
  }
}
export async function markUnwrapped(storyId: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(key(storyId), '1');
  } catch {
    // the unwrap may show once more; nothing else depends on it
  }
}
