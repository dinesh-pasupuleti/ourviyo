import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/provider';
import { isAppleMobile, readBrowserFacts } from '@/features/web/platform';

import { fetchNotificationPrefs } from './api';
import type { PermissionState } from './ask-state.ts';
import { getPermission, requestPermission, syncPushRegistration } from './native';
import { NotificationSettingsSection as Shared } from './settings-section.tsx';

/**
 * The shared notification settings, plus what only the web app needs: an account can already be opted in (from another phone)
 * while this iPhone has never been asked for permission, and on an iPhone notifications exist only in the Home Screen app.
 */
export function NotificationSettingsSection() {
  const { state } = useAuth();
  const userId = state.status === 'signedIn' ? state.userId : null;
  const [device, setDevice] = useState<{ permission: PermissionState; optedIn: boolean } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    void Promise.all([getPermission(), fetchNotificationPrefs(userId)]).then(([permission, prefs]) => {
      if (alive) setDevice({ permission, optedIn: prefs.ok && prefs.value.optedIn });
    });
    return () => {
      alive = false;
    };
  }, [userId, round]);
  const facts = readBrowserFacts();
  const needsInstall = isAppleMobile(facts) && !facts.standalone;

  const allow = async () => {
    const permission = await requestPermission();
    if (permission === 'granted' && userId) await syncPushRegistration(userId);
    setRound((n) => n + 1);
  };

  return (
    <View style={styles.block}>
      <Shared key={round} />
      {needsInstall ? (
        <ThemedText type="caption" themeColor="textSecondary">On an iPhone, notifications work only after you add Ourviyo to your Home Screen (Share, then Add to Home Screen) and open it from there.</ThemedText>
      ) : null}
      {device?.optedIn && device.permission === 'undetermined' ? (
        <>
          <ThemedText type="caption" themeColor="textSecondary">Notifications are on for your account, but this phone has not allowed them yet.</ThemedText>
          <Button label="Allow on this phone" size="sm" onPress={() => void allow()} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ block: { gap: Spacing.two, alignItems: 'stretch' } });
