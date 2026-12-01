import { Directory, File, Paths } from 'expo-file-system';

import { configureTempFiles, createTempFiles, sweepTempFiles, type DirEntry, type FileApi } from './temp-files.ts';

/** expo-file-system (SDK 58 File API) adapter. Methods never throw; failures return false or an empty list. */
export const expoFileApi: FileApi = {
  cacheUri: Paths.cache.uri,
  remove(uri) {
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
      return true;
    } catch {
      return false;
    }
  },
  list(dirUri) {
    try {
      const dir = new Directory(dirUri);
      if (!dir.exists) return [];
      return dir.list().map((e): DirEntry => (e instanceof File ? { uri: e.uri, isFile: true, modifiedMs: e.lastModified } : { uri: e.uri, isFile: false, modifiedMs: null }));
    } catch {
      return [];
    }
  },
};

/** Call once at app start: configures the registry and sweeps leftovers older than one hour. */
export function initTempFiles(): void {
  configureTempFiles(createTempFiles(expoFileApi));
  sweepTempFiles();
}
