// Web variant: Cloudflare Turnstile runs in the page, on this site's own origin. Same contract as provider.tsx: a fresh
// single-use token per request, or a failure the caller shows.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, StyleSheet, useColorScheme, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { CaptchaResult } from '@/features/auth/request-code';

import { Context } from './web-context';
import { parseTurnstileMessage } from './turnstile';

export { useCaptcha } from './web-context';

const TIMEOUT_MS = 60_000;
const SITE_KEY = (process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim();
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

const failed = (message: string): CaptchaResult => ({ ok: false, failure: { kind: 'captcha', message } });
const CANNOT = "We couldn't confirm you're a person. Check your connection and try again.";
const CANCELLED = 'The check was cancelled. Please try again when you are ready.';

type Turnstile = {
  render(el: HTMLElement, options: Record<string, unknown>): unknown;
  remove(id: unknown): void;
};
function isTurnstile(v: unknown): v is Turnstile {
  return (typeof v === 'object' || typeof v === 'function') && v !== null && typeof Reflect.get(v, 'render') === 'function' && typeof Reflect.get(v, 'remove') === 'function';
}

let loading: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    const fail = () => {
      script.remove();
      loading = null; // the next attempt loads it again
      reject(new Error('turnstile unavailable'));
    };
    script.onload = () => {
      const api: unknown = Reflect.get(window, 'turnstile');
      if (isTurnstile(api)) resolve(api);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

function Challenge({ scheme, onResult }: { scheme: 'light' | 'dark'; onResult: (r: CaptchaResult) => void }) {
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let alive = true;
    let cleanup: (() => void) | null = null;
    void loadTurnstile().then(
      (api) => {
        if (!alive || !host.current) return;
        const id = api.render(host.current, {
          sitekey: SITE_KEY,
          theme: scheme,
          callback: (token: unknown) => {
            const m = parseTurnstileMessage(JSON.stringify({ type: 'token', token }));
            onResult(m?.type === 'token' ? { ok: true, token: m.token } : failed(CANNOT));
          },
          'error-callback': () => {
            onResult(failed(CANNOT));
            return true;
          },
        });
        cleanup = () => api.remove(id);
      },
      () => {
        if (alive) onResult(failed(CANNOT));
      },
    );
    return () => {
      alive = false;
      cleanup?.();
    };
  }, [scheme, onResult]);
  return <div ref={host} style={{ display: 'flex', justifyContent: 'center', minHeight: 70 }} />;
}

/** One challenge at a time, shown in a small sheet only while a code or password is being requested. */
export function CaptchaProvider({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const [open, setOpen] = useState(false);
  const pending = useRef<((r: CaptchaResult) => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finish = useCallback((result: CaptchaResult) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const resolve = pending.current;
    pending.current = null;
    setOpen(false);
    resolve?.(result);
  }, []);

  const ask = useCallback(() => {
    if (!SITE_KEY) return Promise.resolve(failed(CANNOT)); // a web build always has a site key (scripts/pwa/build.mjs)
    if (pending.current) return Promise.resolve(failed(CANNOT)); // never two at once
    return new Promise<CaptchaResult>((resolve) => {
      pending.current = resolve;
      setOpen(true);
      timer.current = setTimeout(() => finish(failed(CANNOT)), TIMEOUT_MS);
    });
  }, [finish]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <Context.Provider value={ask}>
      {children}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => finish(failed(CANCELLED))}>
        <View style={[styles.scrim, { backgroundColor: theme.overlay }]}>
          <View style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="bodyStrong">Quick check</ThemedText>
            <ThemedText type="caption" themeColor="textSecondary">Making sure you&apos;re a person. This usually takes a moment.</ThemedText>
            {open ? <Challenge scheme={scheme} onResult={finish} /> : null}
            <Button label="Cancel" variant="ghost" size="sm" onPress={() => finish(failed(CANCELLED))} />
          </View>
        </View>
      </Modal>
    </Context.Provider>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: 'center', padding: Spacing.three },
  sheet: { borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: Spacing.two, width: '100%', maxWidth: 440, alignSelf: 'center' },
});
