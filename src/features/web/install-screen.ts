// Shown once per browser tab when Ourviyo is opened in Safari on an iPhone instead of from the Home Screen.
import { Colors, Radius, Spacing } from '@/constants/theme';

import { readBrowserFacts, shouldExplainInstall } from './platform.ts';

const DISMISSED = 'ourviyo.install.dismissed';

function dismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISSED) === '1';
  } catch {
    return false;
  }
}

export function showInstallScreen(): void {
  if (!shouldExplainInstall(readBrowserFacts()) || dismissed()) return;
  const c = Colors[window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'];
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, css: string) => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.cssText = css;
    return node;
  };
  const page = document.createElement('div');
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-label', 'Add Ourviyo to your Home Screen');
  page.style.cssText = `position:fixed;inset:0;z-index:9500;overflow-y:auto;background:${c.background};color:${c.text};font:16px/1.5 system-ui;padding:calc(${Spacing.five}px + env(safe-area-inset-top)) ${Spacing.four}px calc(${Spacing.four}px + env(safe-area-inset-bottom))`;
  const box = document.createElement('div');
  box.style.cssText = `max-width:440px;margin:0 auto;display:flex;flex-direction:column;gap:${Spacing.three}px`;
  const icon = document.createElement('img');
  icon.src = '/icon-192.png';
  icon.alt = '';
  icon.style.cssText = `width:72px;height:72px;border-radius:${Radius.md}px`;
  box.append(icon, el('h1', 'Add Ourviyo to your Home Screen', 'margin:0;font:600 30px/1.25 ui-serif,Georgia,serif'), el('p', 'Ourviyo works as an app on your iPhone. It takes a few seconds:', `margin:0;color:${c.textSecondary}`));
  const steps = document.createElement('ol');
  steps.style.cssText = `margin:0;padding:${Spacing.three}px ${Spacing.three}px ${Spacing.three}px ${Spacing.five}px;background:${c.backgroundElement};border:1px solid ${c.border};border-radius:${Radius.lg}px;display:flex;flex-direction:column;gap:${Spacing.two}px`;
  for (const step of [
    'Tap the Share button in Safari (the square with an arrow pointing up). On some iPhones it is inside the ••• menu.',
    'Choose Add to Home Screen. You may need to scroll down, or tap More.',
    'Tap Add. If you see Open as Web App, leave it on.',
    'Open Ourviyo from your Home Screen and sign in there.',
  ]) steps.append(el('li', step, ''));
  box.append(steps, el('p', 'Sign in after you have added it: the Home Screen app keeps its own data, so signing in here in Safari does not carry over.', `margin:0;color:${c.textSecondary}`));
  box.append(el('p', 'Got an invitation? Copy the message with the code first. You can paste it in the app under Join with a code.', `margin:0;color:${c.textSecondary}`));
  const later = el('button', 'Continue in Safari for now', `min-height:48px;border-radius:${Radius.pill}px;border:2px solid ${c.borderStrong};background:transparent;color:${c.text};font:600 16px system-ui`);
  later.type = 'button';
  later.onclick = () => {
    try {
      window.sessionStorage.setItem(DISMISSED, '1');
    } catch {
      // it will simply show again
    }
    page.remove();
  };
  box.append(later);
  page.append(box);
  document.body.append(page);
}
