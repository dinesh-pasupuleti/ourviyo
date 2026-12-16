/**
 * Web session storage: the whole session as ONE localStorage value. A single setItem is atomic, so two tabs can only replace
 * each other's session, never interleave parts of it (the chunked store is for the phones' size-limited secure storage).
 */
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function createSessionStore(storage: () => Store) {
  return {
    getItem: async (key: string): Promise<string | null> => storage().getItem(key),
    setItem: async (key: string, value: string): Promise<void> => storage().setItem(key, value),
    removeItem: async (key: string): Promise<void> => storage().removeItem(key),
  };
}
