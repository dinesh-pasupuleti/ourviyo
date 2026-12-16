// react-native-web's Alert.alert does nothing, which would silently break every confirmation (sign out, leave, delete, block).
import { Alert, type AlertButton } from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';

function show(title: string, message?: string, buttons?: AlertButton[]): void {
  const c = Colors[window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'];
  const list: AlertButton[] = buttons?.length ? buttons : [{ text: 'OK' }];
  const overlay = document.createElement('div');
  overlay.dataset.ourviyoDialog = '';
  overlay.style.cssText = `position:fixed;inset:0;z-index:10000;display:flex;align-items:flex-end;justify-content:center;padding:${Spacing.three}px ${Spacing.three}px calc(${Spacing.three}px + env(safe-area-inset-bottom));background:${c.overlay}`;
  const sheet = document.createElement('div');
  sheet.setAttribute('role', 'alertdialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', title);
  sheet.style.cssText = `width:100%;max-width:440px;max-height:100%;overflow-y:auto;background:${c.backgroundElement};color:${c.text};border-radius:${Radius.lg}px;padding:${Spacing.four}px;font:16px/1.5 system-ui`;
  const heading = document.createElement('strong');
  heading.textContent = title;
  heading.style.cssText = 'display:block;font-size:18px';
  sheet.append(heading);
  if (message) {
    const body = document.createElement('p');
    body.textContent = message;
    body.style.cssText = `color:${c.textSecondary};margin:${Spacing.two}px 0 0`;
    sheet.append(body);
  }
  let closed = false;
  const close = (button?: AlertButton) => {
    if (closed) return;
    closed = true;
    overlay.remove();
    button?.onPress?.();
  };
  const ordered = [...list].sort((a, b) => Number(a.style === 'cancel') - Number(b.style === 'cancel')); // cancel last, as on iOS
  for (const button of ordered) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = button.text ?? 'OK';
    const filled = button.style !== 'cancel';
    const tone = button.style === 'destructive' ? c.danger : c.primary;
    el.style.cssText = `display:block;width:100%;min-height:48px;margin-top:${Spacing.three}px;border-radius:${Radius.pill}px;font:600 16px system-ui;border:2px solid ${filled ? tone : c.borderStrong};background:${filled ? tone : 'transparent'};color:${filled ? c.onPrimary : c.text}`;
    el.onclick = () => close(button);
    sheet.append(el);
  }
  overlay.append(sheet);
  overlay.onkeydown = (e) => {
    if (e.key === 'Escape') close(list.find((b) => b.style === 'cancel'));
  };
  document.body.append(overlay);
  const buttonsShown = sheet.querySelectorAll('button');
  buttonsShown[buttonsShown.length - 1]?.focus();
}

export function installWebAlert(): void {
  Alert.alert = show;
}
