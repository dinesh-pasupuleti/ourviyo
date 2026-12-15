// Cloudflare Turnstile for React Native: the challenge page, the messages it sends back, and the navigation rules of the
// WebView that shows it. Pure functions, no React, so they are tested without a device.

export type CaptchaConfig = { siteKey: string; origin: string };
export type TurnstileMessage = { type: 'token'; token: string } | { type: 'error'; code: string } | { type: 'expired' };

const SITE_KEY = /^[0-9A-Za-z_-]{10,64}$/;
const TOKEN = /^[0-9A-Za-z._-]{1,2048}$/;
const ORIGIN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i;

/** Both values are public. Returns null when either is missing or malformed: the app then sends no token (development only). */
export function readCaptchaConfig(raw: { siteKey?: string | undefined; origin?: string | undefined }): CaptchaConfig | null {
  const siteKey = (raw.siteKey ?? '').trim();
  const origin = (raw.origin ?? '').trim().replace(/\/$/, '');
  return SITE_KEY.test(siteKey) && ORIGIN.test(origin) ? { siteKey, origin } : null;
}

/** The only page the WebView ever shows. The site key is checked before it is placed in the page. */
export function challengePage(siteKey: string, scheme: 'light' | 'dark'): string {
  if (!SITE_KEY.test(siteKey)) throw new Error('invalid site key');
  const theme = scheme === 'dark' ? 'dark' : 'light';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;background:transparent}body{display:flex;align-items:center;justify-content:center;min-height:100vh}</style>
<script>
function post(m){window.ReactNativeWebView.postMessage(JSON.stringify(m));}
function onTurnstileLoad(){
  turnstile.render('#w',{sitekey:${JSON.stringify(siteKey)},theme:${JSON.stringify(theme)},
    callback:function(t){post({type:'token',token:t});},
    'error-callback':function(c){post({type:'error',code:String(c)});return true;},
    'expired-callback':function(){post({type:'expired'});},
    'timeout-callback':function(){post({type:'expired'});}});
}
</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad" async defer onerror="post({type:'error',code:'script'})"></script>
</head><body><div id="w"></div></body></html>`;
}

/** Validates what the page posted. Anything else is ignored. */
export function parseTurnstileMessage(data: unknown): TurnstileMessage | null {
  if (typeof data !== 'string' || data.length > 4096) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const m = value as { type?: unknown; token?: unknown; code?: unknown };
  if (m.type === 'token' && typeof m.token === 'string' && TOKEN.test(m.token)) return { type: 'token', token: m.token };
  if (m.type === 'error' && typeof m.code === 'string') return { type: 'error', code: m.code.slice(0, 40) };
  if (m.type === 'expired') return { type: 'expired' };
  return null;
}

/** The WebView may load its own page and Cloudflare's challenge, nothing else (no link in the challenge can take it elsewhere). */
export function isAllowedUrl(url: string, origin: string): boolean {
  if (url === 'about:blank' || url === 'about:srcdoc') return true;
  const host = /^https:\/\/([^/:?#]+)/i.exec(url)?.[1]?.toLowerCase();
  const own = /^https:\/\/([^/:?#]+)/i.exec(origin)?.[1]?.toLowerCase();
  if (!host) return false;
  return host === own || host === 'cloudflare.com' || host.endsWith('.cloudflare.com');
}
