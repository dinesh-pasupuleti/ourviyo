/** Pure part of router-web.ts: takes the email address out of a navigation to /verify, and puts it back for the screen. */
export function splitVerifyHref(href: unknown): { email: string; params: Record<string, string> } | null {
  if (typeof href !== 'object' || href === null || Reflect.get(href, 'pathname') !== '/verify') return null;
  const raw: unknown = Reflect.get(href, 'params');
  if (typeof raw !== 'object' || raw === null) return null;
  let email = '';
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    if (name === 'email') email = value;
    else if (name === 'registration') params[name] = value;
  }
  return email ? { email, params } : null;
}

/** The screen's parameters: the address comes from memory only. One that somebody put into the URL is ignored. */
export function withoutUrlEmail<T extends object>(urlParams: T, handedOver: string): Omit<T, 'email'> & { email?: string } {
  const { email: _ignored, ...rest }: T & { email?: unknown } = urlParams;
  return handedOver ? { ...rest, email: handedOver } : rest;
}
