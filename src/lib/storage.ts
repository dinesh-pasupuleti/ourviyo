import * as SecureStore from 'expo-secure-store';

import { createChunkedStore, type AsyncKV } from './chunked-store.ts';

const options: SecureStore.SecureStoreOptions = {
  // Not synced or restored onto another device; readable only while the device is unlocked (foreground use).
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const secureKv: AsyncKV = {
  get: (key) => SecureStore.getItemAsync(key, options),
  set: (key, value) => SecureStore.setItemAsync(key, value, options),
  del: (key) => SecureStore.deleteItemAsync(key, options),
};

/** Supabase `auth.storage` adapter: encrypted at rest (Keychain / Android Keystore), chunked for large sessions. */
export const sessionStorage = createChunkedStore(secureKv);
export const SESSION_STORAGE_KEY = 'ourviyo-auth';
