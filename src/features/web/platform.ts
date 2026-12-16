/** What kind of browser window the web app is running in. Pure; the caller passes the browser values in. */
export type BrowserFacts = { userAgent: string; platform: string; maxTouchPoints: number; standalone: boolean };

export function isAppleMobile(f: Pick<BrowserFacts, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
  // iPadOS Safari calls itself a Mac; the touch points tell them apart
  return /iPhone|iPad|iPod/.test(f.userAgent) || (f.platform === 'MacIntel' && f.maxTouchPoints > 1);
}

/** The "add me to the Home Screen" page is for an iPhone or iPad that opened the site in a browser tab. */
export function shouldExplainInstall(f: BrowserFacts): boolean {
  return isAppleMobile(f) && !f.standalone;
}

export function readBrowserFacts(): BrowserFacts {
  const home: unknown = Reflect.get(navigator, 'standalone');
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: home === true || window.matchMedia('(display-mode: standalone)').matches,
  };
}
