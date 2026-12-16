import { configureTempFiles, createTempFiles, type FileApi, type TempFiles } from './temp-files.ts';

/** Web: "files" are object URLs held in memory; deleting one releases it. The app writes nothing to disk. */
export const webFileApi: FileApi = {
  get cacheUri() {
    return `blob:${window.location.origin}`;
  },
  remove(uri) {
    URL.revokeObjectURL(uri);
    return true;
  },
  list: () => [],
};

export function initTempFiles(): void {
  const files = createTempFiles(webFileApi);
  // In a browser a library pick is also just an object URL made by this app (never the person's original), so it is released too.
  const web: TempFiles = {
    ...files,
    group() {
      const group = files.group();
      return {
        add: group.add,
        addPicked: (uri) => group.add(uri, 'app'),
        remove: group.remove,
        dispose: group.dispose,
        get disposed() {
          return group.disposed;
        },
      };
    },
  };
  configureTempFiles(web);
}
