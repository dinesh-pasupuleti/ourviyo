import { getCalendars } from 'expo-localization';
import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { Radius, Spacing } from '@/constants/theme';
import { confirmSignOut } from '@/features/auth/confirm-sign-out';
import { useAuth } from '@/features/auth/provider';
import { LegalLinks } from '@/features/legal/legal-links';
import { completeOnboarding } from '@/features/profile/api';
import { TimeZonePicker } from '@/features/profile/time-zone-picker';
import { isSupportedTimeZone, pickDetectedTimeZone, zoneSummary } from '@/features/profile/timezones';
import { NAME_MAX, validateOnboarding, type OnboardingErrors } from '@/features/profile/validation';
import { useTheme } from '@/hooks/use-theme';

function deviceZone(): string | null {
  try {
    return pickDetectedTimeZone(getCalendars()[0]?.timeZone);
  } catch {
    return null;
  }
}

export default function ProfileOnboarding() {
  const theme = useTheme();
  const { state, reloadProfile, signOut } = useAuth();
  const startName = state.status === 'signedIn' && state.profile.kind === 'ready' && state.profile.profile.display_name !== 'New member' ? state.profile.profile.display_name : '';
  const [name, setName] = useState(startName);
  const [zone, setZone] = useState<string | null>(() => deviceZone());
  const [zoneConfirmed, setZoneConfirmed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [age, setAge] = useState(false);
  const [errors, setErrors] = useState<OnboardingErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zoneChanged, setZoneChanged] = useState(false);
  const inFlight = useRef(false);

  // Android can change the device zone while the app is open: offer it again, never switch silently.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      const now = deviceZone();
      if (now && zone && now !== zone) setZoneChanged(true);
    });
    return () => sub.remove();
  }, [zone]);

  async function submit() {
    if (inFlight.current) return;
    const errs = validateOnboarding({ displayName: name, timeZone: zoneConfirmed ? zone : null, ageConfirmed: age }, isSupportedTimeZone);
    setErrors(errs);
    if (Object.keys(errs).length > 0 || !zone) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const res = await completeOnboarding({ displayName: name.trim(), timeZone: zone, ageConfirmed: age });
    inFlight.current = false;
    setBusy(false);
    if (res.ok) reloadProfile();
    else setFailure(res.failure.message);
  }

  if (picking) {
    return (
      <Screen scroll={false}>
        <ThemedText type="title">Your time zone</ThemedText>
        <TimeZonePicker
          selected={zone}
          onCancel={() => setPicking(false)}
          onSelect={(tz) => {
            setZone(tz);
            setZoneConfirmed(true);
            setZoneChanged(false);
            setPicking(false);
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <View style={styles.head}>
        <ThemedText type="title">Almost there</ThemedText>
        <ThemedText themeColor="textSecondary">Tell your friends who you are, and confirm when your day begins.</ThemedText>
      </View>
      {failure ? <Banner message={failure} /> : null}
      <TextField
        label="Display name"
        value={name}
        onChangeText={setName}
        error={errors.displayName}
        helper={name.length >= 40 ? `${name.trim().length}/${NAME_MAX}` : 'Shown to the people in your circles.'}
        maxLength={NAME_MAX + 10}
        editable={!busy}
        autoComplete="name"
        textContentType="name"
        returnKeyType="done"
      />
      <View style={styles.zone}>
        <ThemedText type="caption" themeColor="textSecondary">
          Time zone
        </ThemedText>
        <View style={[styles.zoneRow, { borderColor: errors.timeZone ? theme.danger : theme.borderStrong, backgroundColor: theme.backgroundElement }]}>
          <View style={styles.flex}>
            <ThemedText type="bodyStrong">{zone ? zoneSummary(zone).title : 'Not detected'}</ThemedText>
            <ThemedText type="caption" themeColor="textSecondary">
              {zone ? zoneSummary(zone).subtitle : "We couldn't read your device's time zone. Please choose one."}
            </ThemedText>
          </View>
          <Button label={zone ? 'Change' : 'Choose'} variant="secondary" size="sm" onPress={() => setPicking(true)} disabled={busy} />
        </View>
        {zone && !zoneConfirmed ? (
          <Button label="Yes, that's right" variant="ghost" size="sm" onPress={() => setZoneConfirmed(true)} disabled={busy} />
        ) : null}
        {zoneConfirmed ? (
          <ThemedText type="caption" themeColor="success">
            ✓ Confirmed. Your daily window and 8 AM reveal follow this time zone.
          </ThemedText>
        ) : null}
        {zoneChanged ? <Banner kind="info" message="Your device time zone changed. Tap Change if you want to use the new one." /> : null}
        {errors.timeZone ? (
          <ThemedText type="caption" themeColor="danger" accessibilityRole="alert">
            {errors.timeZone}
          </ThemedText>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: age, disabled: busy }}
        accessibilityLabel="I am 18 or older and agree to the terms of use and privacy policy"
        onPress={() => setAge(!age)}
        style={styles.check}>
        <View style={[styles.box, { borderColor: errors.ageConfirmed ? theme.danger : theme.borderStrong, backgroundColor: age ? theme.primary : theme.backgroundElement }]}>
          {age ? <ThemedText type="bodyStrong" themeColor="onPrimary">✓</ThemedText> : null}
        </View>
        <ThemedText style={styles.flex}>I am 18 or older and agree to the Terms of use and Privacy policy.</ThemedText>
      </Pressable>
      <LegalLinks />
      {errors.ageConfirmed ? (
        <ThemedText type="caption" themeColor="danger" accessibilityRole="alert">
          {errors.ageConfirmed}
        </ThemedText>
      ) : null}
      <ThemedText type="caption" themeColor="textSecondary">
        Ourviyo is private by design: only people in your circles see your name or photos, and your friends&apos; photos stay hidden until the story opens at your first local 8 AM after everyone&apos;s day has ended. We store your email, name and time zone to run your account.
      </ThemedText>
      <Button label="Continue" size="lg" loading={busy} onPress={submit} />
      <Button label="Sign out" variant="ghost" size="sm" onPress={() => confirmSignOut(() => void signOut())} disabled={busy} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  flex: { flex: 1 },
  zone: { gap: Spacing.one },
  zoneRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, borderWidth: 1.5, borderRadius: Radius.md, padding: Spacing.three },
  check: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 48 },
  box: { width: 28, height: 28, borderRadius: 8, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
});
