/** What the service worker kept about a push (public/sw.js), checked before it is sent anywhere. Claim id, stage and clock only. */
export type PushEvent = { claim: string; stage: 'received' | 'shown' | 'show_failed'; kind: 'capture' | 'highlight'; at: number; vis?: boolean; ver?: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parsePushEvent(value: unknown): PushEvent | null {
  if (typeof value !== 'object' || value === null) return null;
  const claim: unknown = Reflect.get(value, 'claim');
  const stage: unknown = Reflect.get(value, 'stage');
  const kind: unknown = Reflect.get(value, 'kind');
  const at: unknown = Reflect.get(value, 'at');
  const vis: unknown = Reflect.get(value, 'vis');
  const ver: unknown = Reflect.get(value, 'ver');
  if (typeof claim !== 'string' || !UUID.test(claim)) return null;
  if (stage !== 'received' && stage !== 'shown' && stage !== 'show_failed') return null;
  if (kind !== 'capture' && kind !== 'highlight') return null;
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 1e11 || at > 1e14) return null;
  return { claim, stage, kind, at, ...(typeof vis === 'boolean' ? { vis } : {}), ...(typeof ver === 'number' && Number.isInteger(ver) && ver >= 0 && ver < 10_000 ? { ver } : {}) };
}
