const key = (storyId: string) => `ourviyo.unwrap.${storyId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function wasUnwrapped(storyId: string): Promise<boolean> {
  try {
    return window.localStorage.getItem(key(storyId)) === '1';
  } catch {
    return true;
  }
}
export async function markUnwrapped(storyId: string): Promise<void> {
  try {
    window.localStorage.setItem(key(storyId), '1');
  } catch {
    // the unwrap may show once more; nothing else depends on it
  }
}
