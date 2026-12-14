import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { SUPPORT_EMAIL } from '@/constants/support';

import { confirmSignOut } from '../auth/confirm-sign-out.ts';
import { useAuth } from '../auth/provider.tsx';
import { fetchServiceStatus } from './api.ts';
import type { ServiceStatus } from './status.ts';

const REFRESH_MS = 5 * 60_000;

type Value = { status: ServiceStatus | null; refresh: () => Promise<void> };
const ServiceContext = createContext<Value>({ status: null, refresh: async () => undefined });

export const useServiceStatus = () => useContext(ServiceContext);

/** Asks the server how things stand while signed in, and replaces the app with a notice during maintenance. */
export function ServiceGate({ children }: { children: ReactNode }) {
  const { route, signOut } = useAuth();
  const signedIn = route !== 'auth' && route !== 'splash';
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(async () => {
    const next = await fetchServiceStatus();
    if (next) setStatus(next); // a failed check keeps what was last known
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      sub.remove();
    };
  }, [signedIn, refresh]);

  if (signedIn && status?.maintenance) {
    return (
      <Screen centered>
        <ThemedText type="title">Ourviyo is being looked after</ThemedText>
        <ThemedText themeColor="textSecondary">{status.message ?? 'We are doing some maintenance. Your memories are safe. Please check back soon.'}</ThemedText>
        <Button
          label="Check again"
          loading={checking}
          onPress={() => {
            setChecking(true);
            void refresh().finally(() => setChecking(false));
          }}
        />
        <ThemedText type="caption" themeColor="textSecondary">{`To delete your account while we are closed, or to ask anything, email ${SUPPORT_EMAIL}.`}</ThemedText>
        <Button label="Sign out" variant="ghost" size="sm" onPress={() => confirmSignOut(async () => void (await signOut()))} />
      </Screen>
    );
  }
  return <ServiceContext.Provider value={{ status: signedIn ? status : null, refresh }}>{children}</ServiceContext.Provider>;
}
