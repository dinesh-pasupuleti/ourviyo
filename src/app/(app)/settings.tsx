import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { useAuth } from '@/features/auth/provider';
import { setTimeZone } from '@/features/profile/api';
import { TimeZonePicker } from '@/features/profile/time-zone-picker';
import { formatTimeZone, offsetLabel } from '@/features/profile/timezones';

export default function Settings() {
  const router = useRouter();
  const { state, signOut, reloadProfile } = useAuth();
  const profile = state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile : null;
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  async function change(tz: string) {
    setPicking(false);
    if (busy || !profile || tz === profile.timezone) return;
    setBusy(true);
    setMessage(null);
    const res = await setTimeZone(tz);
    setBusy(false);
    if (res.ok) {
      setMessage({ kind: 'success', text: 'Time zone updated. It applies from your next circle day; days already started keep their original schedule.' });
      reloadProfile();
    } else setMessage({ kind: 'error', text: res.failure.message });
  }

  if (picking) {
    return (
      <Screen scroll={false}>
        <ThemedText type="title">Your time zone</ThemedText>
        <TimeZonePicker selected={profile?.timezone ?? null} onSelect={change} onCancel={() => setPicking(false)} />
      </Screen>
    );
  }
  return (
    <Screen>
      <Button label="Back" variant="ghost" size="sm" onPress={() => router.back()} />
      <ThemedText type="title">Settings</ThemedText>
      {message ? <Banner kind={message.kind} message={message.text} /> : null}
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Display name</ThemedText>
        <ThemedText type="bodyStrong">{profile?.display_name ?? ''}</ThemedText>
      </View>
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Time zone</ThemedText>
        <ThemedText type="bodyStrong">{profile ? `${formatTimeZone(profile.timezone)} ${offsetLabel(profile.timezone) ?? ''}` : ''}</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">You can change this once every 24 hours.</ThemedText>
        <Button label="Change time zone" variant="secondary" size="sm" loading={busy} onPress={() => setPicking(true)} />
      </View>
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Privacy and terms</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">The privacy policy and terms will be published before the beta opens to more people.</ThemedText>
      </View>
      <Button
        label="Sign out"
        variant="secondary"
        onPress={async () => {
          if (!(await signOut())) setMessage({ kind: 'error', text: "Couldn't sign out on this device. Please try again." });
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({ block: { gap: 4, alignItems: 'flex-start' } });
