// Start-up of the iPhone web app. Imported once, by lib/storage.web.ts, and never part of the phone apps.
import { installWebAccessibility } from './accessibility.ts';
import { installWebAlert } from './dialog.ts';
import { showInstallScreen } from './install-screen.ts';
import { watchForReconnect } from './reconnect.ts';
import { watchForUpdates } from './updates.ts';

/**
 * iOS does not resize the page for the keyboard: it slides the whole document up instead. The app is kept exactly as tall as the
 * visible area, so the focused field's own scroll view can bring it into view and nothing jumps.
 */
function followVisualViewport(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const apply = () => {
    if (vv.scale > 1.01) return; // pinch zoom is not a keyboard
    const root = document.documentElement;
    const keyboard = window.innerHeight - vv.height > 120;
    root.style.setProperty('--ov-height', `${Math.round(vv.height)}px`);
    root.toggleAttribute('data-ov-keyboard', keyboard);
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    const field = document.activeElement;
    if (keyboard && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) field.scrollIntoView({ block: 'nearest' });
  };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  document.addEventListener('focusout', () => setTimeout(apply, 50));
  apply();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installWebAlert();
  installWebAccessibility();
  followVisualViewport();
  watchForUpdates();
  watchForReconnect();
  if (document.body) showInstallScreen();
  else document.addEventListener('DOMContentLoaded', showInstallScreen);
}
