import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { SUPPORT_EMAIL } from '@/constants/support';
import { confirmSignOut } from '@/features/auth/confirm-sign-out';
import { useServiceStatus } from '@/features/service/provider';
import { usageText } from '@/features/service/status';
import { useAuth } from '@/features/auth/provider';
import { useAccountEmail } from '@/features/auth/use-account-email';
import { LegalLinks } from '@/features/legal/legal-links';
import { NotificationSettingsSection } from '@/features/notifications/settings-section';
import { AvatarEditor } from '@/features/avatars/avatar-editor';
import { setTimeZone } from '@/features/profile/api';
import { ProfileCard } from '@/features/profile/profile-card';
import { TimeZonePicker } from '@/features/profile/time-zone-picker';
import { zoneSummary } from '@/features/profile/timezones';
import { BlockedSection } from '@/features/safety/blocked-section';
import { successFeedback } from '@/lib/haptics';

export default function Settings() {
  const { status: service } = useServiceStatus();
  const router = useRouter();
  const accountEmail = useAccountEmail();
  const { state, signOut, reloadProfile } = useAuth();
  const profile = state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile : null;
  const [picking, setPicking] = useState(false);
  const [editingPicture, setEditingPicture] = useState(false);
  const nameDirty = useRef(false);
  // a saved name reaches the rest of the app when this screen is left, however it is left (the card keeps its own "Name updated" until then)
  useEffect(() => () => { if (nameDirty.current) reloadProfile(); }, [reloadProfile]);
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
      successFeedback();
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
  if (editingPicture && profile) {
    return (
      <Screen>
        <BackButton onPress={() => { setEditingPicture(false); reloadProfile(); }} />
        <AvatarEditor userId={profile.id} name={profile.display_name} currentPath={profile.avatar_path} onClose={() => { setEditingPicture(false); reloadProfile(); }} />
      </Screen>
    );
  }
  return (
    <Screen>
      <BackButton onPress={() => router.back()} />
      <ThemedText type="title">Profile and settings</ThemedText>
      {profile ? <ProfileCard userId={profile.id} savedName={profile.display_name} onEditPicture={() => setEditingPicture(true)} onNameSaved={() => { nameDirty.current = true; }} /> : null}
      {message ? <Banner kind={message.kind} message={message.text} /> : null}
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Email</ThemedText>
        <ThemedText type="bodyStrong" selectable>{accountEmail ?? ''}</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">Only you can see this. You sign in with a code sent here.</ThemedText>
      </View>
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Time zone</ThemedText>
        <ThemedText type="bodyStrong">{profile ? zoneSummary(profile.timezone).title : ''}</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">{profile ? zoneSummary(profile.timezone).subtitle : ''}</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">You can change this once every 24 hours.</ThemedText>
        <Button label="Change time zone" variant="secondary" size="sm" loading={busy} onPress={() => setPicking(true)} />
      </View>
      {service ? (
        <View style={styles.block}>
          <ThemedText type="caption" themeColor="textSecondary">Your photo storage</ThemedText>
          <ThemedText type="bodyStrong">{usageText(service)}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            {service.retentionDays === null ? 'Photos are kept until you delete them.' : `Photos are kept for ${service.retentionDays} days. Save the ones you want in My photos.`}
          </ThemedText>
        </View>
      ) : null}
      <NotificationSettingsSection />
      <BlockedSection />
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Privacy and terms</ThemedText>
        <LegalLinks />
        {SUPPORT_EMAIL ? <Button label="Contact support" variant="ghost" size="sm" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`).catch(() => undefined)} /> : null}
      </View>
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">About</ThemedText>
        <Button label="Open source licenses" variant="ghost" size="sm" onPress={() => router.push('/legal/licenses')} />
      </View>
      <View style={styles.block}>
        <ThemedText type="caption" themeColor="textSecondary">Delete account</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">Permanently removes your account and data. It cannot be undone.</ThemedText>
        <Button label="Delete account" variant="dangerQuiet" size="sm" onPress={() => router.push('/delete-account')} />
      </View>
      {__DEV__ ? <Button label="Photo spike (dev only)" variant="secondary" size="sm" onPress={() => router.push('/photo-spike')} /> : null}
      <Button
        label="Sign out"
        variant="secondary"
        onPress={() =>
          confirmSignOut(async () => {
            if (!(await signOut())) setMessage({ kind: 'error', text: "Couldn't sign out on this device. Please try again." });
          })
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({ block: { gap: 4, alignItems: 'flex-start' } });
