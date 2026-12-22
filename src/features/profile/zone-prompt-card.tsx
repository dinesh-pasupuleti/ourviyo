import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/provider';
import { sessionStorage } from '@/lib/storage';

import { setTimeZone } from './api';
import { deviceZone } from './device-zone';
import { zoneSummary } from './timezones.ts';
import { keepKey, zoneToOffer } from './zone-prompt.ts';

const KEEP_KEY = 'ourviyo-zone-keep';

/**
 * Offers the device's time zone when it differs from the saved one: when the app opens and each time it returns to the foreground.
 * It never changes anything by itself. "Keep" is remembered for that exact pair, so it is not asked again until the device is in yet another zone.
 */
export function ZonePrompt() {
  const { state, reloadProfile } = useAuth();
  const saved = state.status === 'signedIn' && state.profile.kind === 'ready' && state.profile.profile.onboarded_at ? state.profile.profile.timezone : null;
  const [offer, setOffer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const busyRef = useRef(false);

  const check = useCallback(async () => {
    if (saved === null || busyRef.current) return;
    const kept = await sessionStorage.getItem(KEEP_KEY).catch(() => null);
    setOffer(zoneToOffer(deviceZone(), saved, kept));
  }, [saved]);

  useEffect(() => {
    void check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check();
    });
    return () => sub.remove();
  }, [check]);

  async function keep(device: string) {
    if (saved !== null) await sessionStorage.setItem(KEEP_KEY, keepKey(saved, device)).catch(() => undefined);
    setOffer(null);
  }

  async function change(device: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNote(null);
    const res = await setTimeZone(device);
    busyRef.current = false;
    setBusy(false);
    if (res.ok) {
      setOffer(null);
      setNote({ kind: 'success', text: 'Time zone updated. It applies from your next circle day; days already started keep their original schedule.' });
      reloadProfile();
    } else {
      // Most often the 24 hour cooldown. Say why, and do not ask again for this trip; Settings can still change it later.
      await keep(device);
      setNote({ kind: 'error', text: `${res.failure.message} You can also change it any time in Settings.` });
    }
  }

  if (note) return <Banner kind={note.kind} message={note.text} />;
  if (offer === null || saved === null) return null;
  const to = zoneSummary(offer);
  const from = zoneSummary(saved);
  return (
    <Card>
      <ThemedText type="heading">Are you in a new time zone?</ThemedText>
      <ThemedText>Your phone is now set to {to.title} ({to.subtitle}). Ourviyo is using {from.title} ({from.subtitle}).</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">
        Your day and reminders follow your time zone. Memories open for the whole circle at once, shown in your time. A switch applies from your next circle day; days already started keep their schedule, and you can change it again after 24 hours.
      </ThemedText>
      <View style={styles.actions}>
        <Button label="Switch to my current time zone" onPress={() => void change(offer)} loading={busy} disabled={busy} />
        <Button label="Keep my existing time zone" variant="secondary" onPress={() => void keep(offer)} disabled={busy} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({ actions: { gap: Spacing.two } });
