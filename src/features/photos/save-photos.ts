// Saving your own photos to the phone. The phone, server and file steps are passed in, so the loop is testable.
export type SaveOutcome = { saved: number; failed: number; stopped: 'permission' | 'offline' | null };

export type SavePorts = {
  /** All of my own photo ids, a page at a time; null cursor starts. */
  page(cursor: unknown): Promise<{ ids: string[]; next: unknown } | null>;
  /** Short-lived links for up to 50 ids; 'wait' when the server asks us to slow down. */
  sign(ids: string[]): Promise<{ id: string; url: string }[] | 'wait' | null>;
  allow(): Promise<boolean>;
  save(url: string): Promise<boolean>;
  pause(ms: number): Promise<void>;
};

const BATCH = 50;
const WAIT_MS = 60_000;

export async function savePhotos(ports: SavePorts, onProgress: (done: number) => void): Promise<SaveOutcome> {
  const out: SaveOutcome = { saved: 0, failed: 0, stopped: null };
  if (!(await ports.allow())) return { ...out, stopped: 'permission' };
  let cursor: unknown = null;
  do {
    const page = await ports.page(cursor);
    if (!page) return { ...out, stopped: 'offline' };
    for (let i = 0; i < page.ids.length; i += BATCH) {
      const ids = page.ids.slice(i, i + BATCH);
      let links = await ports.sign(ids);
      if (links === 'wait') {
        await ports.pause(WAIT_MS);
        links = await ports.sign(ids);
      }
      if (!links || links === 'wait') return { ...out, stopped: 'offline' };
      out.failed += ids.length - links.length;
      for (const link of links) {
        if (await ports.save(link.url)) out.saved++;
        else out.failed++;
        onProgress(out.saved);
      }
    }
    cursor = page.next;
  } while (cursor);
  return out;
}

export function saveSummary(o: SaveOutcome): { kind: 'success' | 'error' | 'info'; message: string } {
  if (o.stopped === 'permission') return { kind: 'error', message: "Ourviyo can't add to your photo library. Allow it in your phone's settings, then try again." };
  const saved = o.saved === 1 ? '1 photo' : `${o.saved} photos`;
  if (o.stopped === 'offline') return { kind: 'error', message: `Saved ${saved}, then lost the connection. Try again to finish.` };
  if (o.failed > 0) return { kind: 'info', message: `Saved ${saved}. ${o.failed} could not be saved. Try again for the rest.` };
  return { kind: 'success', message: `Saved ${saved} to your phone.` };
}
