/**
 * Random v4 UUID for request ids (idempotency keys, not secrets). Uses the platform generator when it exists and a
 * Math.random fallback otherwise (Hermes does not guarantee crypto.randomUUID). `random` is injectable for tests.
 */
function platformRandomUuid(): string | null {
  const c: unknown = Reflect.get(globalThis, 'crypto');
  if (typeof c === 'object' && c !== null) {
    const fn: unknown = Reflect.get(c, 'randomUUID');
    if (typeof fn === 'function') {
      const v: unknown = fn.call(c);
      if (typeof v === 'string') return v;
    }
  }
  return null;
}

export function newRequestId(random: () => number = Math.random): string {
  if (random === Math.random) {
    const p = platformRandomUuid();
    if (p) return p;
  }
  const bytes = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16));
  bytes[12] = '4';
  bytes[16] = ['8', '9', 'a', 'b'][Math.floor(random() * 4)];
  const s = bytes.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
