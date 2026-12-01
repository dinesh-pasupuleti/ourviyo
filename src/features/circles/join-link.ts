/** Maps an incoming system URL for the invite link to the Join screen (the code is read there; it never travels in route state). */
export function joinLinkTarget(path: string): string | null {
  return /^(?:ourviyo:\/\/\/?|\/)join\/?(?:[?#].*)?$/i.test(path.trim()) ? '/circles/join' : null;
}
