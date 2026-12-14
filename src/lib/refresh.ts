/** Pull to refresh: whatever is on screen registers a reload, and the pull waits for all of them. Holds no data. */
type Reload = () => Promise<unknown>;
const reloads = new Set<Reload>();

export function subscribeRefresh(reload: Reload): () => void {
  reloads.add(reload);
  return () => void reloads.delete(reload);
}

export async function refreshVisible(): Promise<void> {
  await Promise.allSettled([...reloads].map((r) => r()));
}
