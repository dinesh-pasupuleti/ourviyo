/**
 * Deep links may carry any query string. Add photo takes no parameters from a URL (a replacement target arrives only
 * through the in-app one-time intent), so for that route every query and fragment is stripped before navigation.
 */
export function stripAddPhotoParams(path: string): string {
  return /^(?:[a-z][a-z0-9+.-]*:\/\/[^/]*)?\/?(?:\(app\)\/)?add-photo(?:[?#].*)?$/i.test(path) ? path.replace(/[?#].*$/, '') : path;
}
