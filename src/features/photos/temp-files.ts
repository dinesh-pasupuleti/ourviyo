/**
 * Registry of app-owned temporary photo files (manipulator outputs and the camera capture the picker leaves in the cache
 * directory). Pure and injectable: the native file API is passed in (see temp-files-expo.ts), so this module runs in Node.
 *
 * Safety rules, enforced here and not left to callers:
 *  - only files registered as 'app' owned are ever deleted; 'user' owned uris (the original library photo) are never
 *    recorded, and a uri registered as 'user' anywhere is protected from deletion everywhere;
 *  - nothing outside the cache directory is deleted, even if mis-registered;
 *  - the startup sweep only looks inside the directories the manipulator and picker write to and only removes files
 *    older than the age limit that no active group is using.
 */
export type Owner = 'app' | 'user';
export type DirEntry = { uri: string; isFile: boolean; modifiedMs: number | null };
export type FileApi = {
  /** Cache directory uri. */
  cacheUri: string;
  /** Deletes one file; true when it is gone (deleted or already absent), false when deletion failed. Never throws. */
  remove(uri: string): boolean;
  /** Lists a directory; empty when it does not exist. Never throws. */
  list(dirUri: string): DirEntry[];
};

/** Sub-directories of the cache that the manipulator and picker write to (names to be confirmed on device). */
export const SWEEP_DIRS = ['ImageManipulator', 'ImagePicker'] as const;
export const SWEEP_MAX_AGE_MS = 60 * 60 * 1000;

export type TempGroup = {
  /** Registers a file. 'user' files are never tracked. A file added after dispose is deleted immediately. */
  add(uri: string, owner: Owner): void;
  /**
   * Registers a file the picker returned. A camera capture is always an app-owned cache copy. A library pick is app-owned
   * ONLY when the uri is inside the cache `ImagePicker/` directory (the picker's own copy, which still carries the full
   * EXIF and GPS data and must be deleted); anything else is the user's original and is protected from deletion.
   */
  addPicked(uri: string, source: 'camera' | 'library'): void;
  /** Deletes one tracked file now (for example a superseded encode attempt). */
  remove(uri: string): void;
  /** Deletes every tracked file; safe to call more than once. Returns how many files were deleted. */
  dispose(): number;
  readonly disposed: boolean;
};
export type TempFiles = {
  group(): TempGroup;
  /** Deletes the files of every active group (sign-out). Returns how many files were deleted. */
  clearAll(): number;
  /** Deletes leftovers older than the age limit in the sweep directories. Returns how many files were deleted. */
  sweep(): number;
  trackedCount(): number;
};

const withSlash = (u: string): string => (u.endsWith('/') ? u : `${u}/`);

export function createTempFiles(api: FileApi, now: () => number = Date.now, maxAgeMs: number = SWEEP_MAX_AGE_MS): TempFiles {
  const groups = new Set<Set<string>>();
  const protectedUris = new Set<string>();
  const cache = withSlash(api.cacheUri);

  const inCache = (uri: string): boolean => uri.startsWith(cache) && uri.length > cache.length && !uri.includes('..');
  const tracked = (): Set<string> => new Set([...groups].flatMap((g) => [...g]));
  const del = (uri: string): boolean => (protectedUris.has(uri) || !inCache(uri) ? false : api.remove(uri));

  function group(): TempGroup {
    const files = new Set<string>();
    groups.add(files);
    let disposed = false;
    function addFile(uri: string, owner: Owner): void {
      if (owner === 'user') {
        protectedUris.add(uri);
        return;
      }
      if (disposed) {
        del(uri);
        return;
      }
      files.add(uri);
    }
    return {
      addPicked(uri, source) {
        addFile(uri, source === 'camera' || uri.startsWith(`${cache}ImagePicker/`) ? 'app' : 'user');
      },
      add: addFile,
      remove(uri) {
        if (files.delete(uri)) del(uri);
      },
      dispose() {
        disposed = true;
        let n = 0;
        for (const uri of [...files]) if (del(uri)) n++;
        files.clear();
        groups.delete(files);
        return n;
      },
      get disposed() {
        return disposed;
      },
    };
  }

  return {
    group,
    clearAll() {
      let n = 0;
      for (const files of groups) {
        for (const uri of [...files]) if (del(uri)) n++;
        files.clear();
      }
      return n;
    },
    sweep() {
      const active = tracked();
      let n = 0;
      for (const dir of SWEEP_DIRS) {
        for (const entry of api.list(`${cache}${dir}`)) {
          if (!entry.isFile || entry.modifiedMs === null || active.has(entry.uri)) continue;
          if (now() - entry.modifiedMs > maxAgeMs && del(entry.uri)) n++;
        }
      }
      return n;
    },
    trackedCount: () => tracked().size,
  };
}

let shared: TempFiles | null = null;
/** Called once at startup by the Expo adapter (temp-files-expo.ts). */
export function configureTempFiles(t: TempFiles | null): void {
  shared = t;
}
export function newTempGroup(): TempGroup {
  if (!shared) throw new Error('temp files are not configured');
  return shared.group();
}
/** Sign-out: delete every app-owned temp photo file still tracked. No-op when not configured. */
export function clearAllTempFiles(): number {
  return shared ? shared.clearAll() : 0;
}
export function sweepTempFiles(): number {
  return shared ? shared.sweep() : 0;
}
