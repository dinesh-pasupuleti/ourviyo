import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Modal, StyleSheet, useColorScheme, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { CaptchaResult } from '@/features/auth/request-code';

import { challengePage, isAllowedUrl, parseTurnstileMessage, readCaptchaConfig } from './turnstile';

const TIMEOUT_MS = 60_000;
const CONFIG = readCaptchaConfig({ siteKey: process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY, origin: process.env.EXPO_PUBLIC_TURNSTILE_ORIGIN });

const failed = (message: string): CaptchaResult => ({ ok: false, failure: { kind: 'captcha', message } });
const CANNOT = "We couldn't confirm you're a person. Check your connection and try again.";
const CANCELLED = 'The check was cancelled. Please try again when you are ready.';

type Ask = () => Promise<CaptchaResult>;
const Context = createContext<Ask>(async () => ({ ok: true, token: null }));

/** Resolves with a fresh single-use token, or with `null` when no site key is configured (development builds without CAPTCHA). */
export function useCaptcha(): Ask {
  return useContext(Context);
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

  const ask = useCallback<Ask>(() => {
    if (!CONFIG) return Promise.resolve({ ok: true, token: null });
    if (pending.current) return Promise.resolve(failed(CANNOT));   // never two at once
    return new Promise<CaptchaResult>((resolve) => {
      pending.current = resolve;
      setOpen(true);
      timer.current = setTimeout(() => finish(failed(CANNOT)), TIMEOUT_MS);
    });
  }, [finish]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const onMessage = (e: WebViewMessageEvent) => {
    const m = parseTurnstileMessage(e.nativeEvent.data);
    if (!m) return;
    if (m.type === 'token') finish({ ok: true, token: m.token });
    else if (m.type === 'error') finish(failed(CANNOT));
  };

  const page = useMemo(() => (CONFIG ? challengePage(CONFIG.siteKey, scheme) : ''), [scheme]);

  return (
    <Context.Provider value={ask}>
      {children}
      {CONFIG ? (
        <Modal visible={open} transparent animationType="fade" onRequestClose={() => finish(failed(CANCELLED))}>
          <View style={[styles.scrim, { backgroundColor: theme.overlay }]}>
            <View style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.border }]} accessibilityViewIsModal>
              <ThemedText type="bodyStrong">Quick check</ThemedText>
              <ThemedText type="caption" themeColor="textSecondary">Making sure you&apos;re a person. This usually takes a moment.</ThemedText>
              {open ? (
                <View style={styles.web}>
                  <WebView
                    source={{ html: page, baseUrl: CONFIG.origin }}
                    originWhitelist={['https://*', 'about:*']}
                    onShouldStartLoadWithRequest={(req) => isAllowedUrl(req.url, CONFIG.origin)}
                    onMessage={onMessage}
                    onError={() => finish(failed(CANNOT))}
                    onHttpError={() => finish(failed(CANNOT))}
                    javaScriptEnabled
                    domStorageEnabled
                    allowFileAccess={false}
                    allowFileAccessFromFileURLs={false}
                    allowUniversalAccessFromFileURLs={false}
                    mixedContentMode="never"
                    setSupportMultipleWindows={false}
                    scrollEnabled={false}
                    style={styles.webview}
                  />
                </View>
              ) : null}
              <Button label="Cancel" variant="ghost" size="sm" onPress={() => finish(failed(CANCELLED))} />
            </View>
          </View>
        </Modal>
      ) : null}
    </Context.Provider>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: 'center', padding: Spacing.four },
  sheet: { borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: Spacing.two },
  web: { height: 90, overflow: 'hidden' },
  webview: { backgroundColor: 'transparent' },
});
