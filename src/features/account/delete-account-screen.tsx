import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { OtpInput } from '@/components/ui/otp-input';
import { Screen } from '@/components/ui/screen';
import { Spacing } from '@/constants/theme';

import { verifyOtp } from '../auth/api';
import { useCodeRequest } from '../auth/use-code-request';
import { maskEmail } from '../auth/email';
import { isCompleteOtp, OTP_LENGTH } from '../auth/otp';
import { useAuth } from '../auth/provider';
import { useAccountEmail } from '../auth/use-account-email';
import { fetchMyCircles } from '../circles/api.ts';
import { confirmAction } from '../circles/confirmations.ts';
import type { CircleSummary } from '../circles/types.ts';
import { fetchDeletionStatus, requestAccountDeletion } from './api.ts';

type Step = 'intro' | 'send_code' | 'enter_code' | 'done';
const AUTO_SIGN_OUT_MS = 8000;

const CONSEQUENCES = [
  'Your photos, captions and profile are removed.',
  "Photos other members shared are not affected.",
  'You leave all your circles.',
  'This cannot be undone.',
  'You are signed out on every device.',
  'You must first hand over or delete any circle you own.',
];

export function DeleteAccountScreen() {
  const router = useRouter();
  const { signOut, state } = useAuth();
  const me = state.status === 'signedIn' ? state.userId : '';
  const email = useAccountEmail();
  const requestCode = useCodeRequest();
  const [step, setStep] = useState<Step>('intro');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [owned, setOwned] = useState<CircleSummary[] | null>(null);
  const [code, setCode] = useState('');
  const flight = useRef(false);

  async function guarded(fn: () => Promise<void>) {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await fn();
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  /** `afterReauth` allows exactly one automatic retry once a fresh code is verified. */
  async function submitRequest(afterReauth: boolean) {
    const res = await requestAccountDeletion();
    if (res.ok) {
      await fetchDeletionStatus(); // read while the token is still valid; the honest wording below does not depend on its content
      setStep('done');
      return;
    }
    if (res.reason === 'owns_circles') {
      const mine = await fetchMyCircles(me);
      setOwned(mine.ok ? mine.value.filter((c) => c.ownerId === me) : []);
      setFailure(res.failure.message);
    } else if (res.reason === 'reauth_required' && !afterReauth) {
      setStep('send_code');
    } else setFailure(res.failure.message);
  }

  const sendCode = () =>
    guarded(async () => {
      if (!email) return setFailure("We couldn't read your account email. Please sign out and sign in again.");
      const res = await requestCode(email, true);
      if (res.ok) {
        setCode('');
        setStep('enter_code');
      } else setFailure(res.failure.message);
    });
  const verify = (value: string) =>
    guarded(async () => {
      if (!email || !isCompleteOtp(value)) return;
      const res = await verifyOtp(email, value);
      if (!res.ok) {
        setCode('');
        return setFailure(res.failure.message);
      }
      await submitRequest(true);
    });

  useEffect(() => {
    if (step !== 'done') return;
    const t = setTimeout(() => void signOut(), AUTO_SIGN_OUT_MS);
    return () => clearTimeout(t);
  }, [step, signOut]);

  if (step === 'done') {
    return (
      <Screen centered>
        <ThemedText type="title">Your account is closed</ThemedText>
        <ThemedText>Your account is closed. Removal of your data is in progress; it usually completes within a few minutes. You will be signed out.</ThemedText>
        <Button label="Sign out now" variant="secondary" onPress={() => void signOut()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <BackButton onPress={() => router.back()} disabled={busy} />
      <ThemedText type="title">Delete account</ThemedText>
      {failure ? <Banner message={failure} /> : null}
      {step === 'intro' ? (
        <>
          <Card tone="danger">
            <ThemedText type="bodyStrong">This permanently removes your account.</ThemedText>
            {CONSEQUENCES.map((c) => (
              <ThemedText key={c}>{`• ${c}`}</ThemedText>
            ))}
          </Card>
          {owned && owned.length > 0 ? (
            <Card>
              <ThemedText type="bodyStrong">Circles you still own</ThemedText>
              {owned.map((c) => (
                <View key={c.id} style={styles.row}>
                  <ThemedText style={styles.grow}>{c.name}</ThemedText>
                  <Button label="Open" size="sm" variant="secondary" accessibilityLabel={`Open ${c.name} to hand over or delete it`} onPress={() => router.push(`/circles/${c.id}`)} />
                </View>
              ))}
              <ThemedText type="caption" themeColor="textSecondary">Hand each one to another member (they must accept) or delete it, then come back here.</ThemedText>
            </Card>
          ) : null}
          <Button
            label="Delete my account"
            variant="danger"
            size="lg"
            loading={busy}
            onPress={() =>
              confirmAction(
                { title: 'Delete your account?', message: 'Your account closes now and your data is removed. This cannot be undone.', confirmLabel: 'Delete account', destructive: true },
                () => void guarded(() => submitRequest(false)),
              )
            }
          />
          <Button label="Keep my account" variant="secondary" disabled={busy} onPress={() => router.back()} />
        </>
      ) : (
        <>
          <ThemedText>For your security, please confirm it is you with a new email code first.</ThemedText>
          {step === 'send_code' ? (
            <Button label={email ? `Send a code to ${maskEmail(email)}` : 'Send code'} size="lg" loading={busy} disabled={!email} onPress={() => void sendCode()} />
          ) : (
            <>
              <ThemedText themeColor="textSecondary">{`Enter the ${OTP_LENGTH}-digit code we sent to ${email ? maskEmail(email) : 'your email'}.`}</ThemedText>
              <OtpInput
                value={code}
                length={OTP_LENGTH}
                error={Boolean(failure)}
                disabled={busy}
                onChange={(v) => {
                  setCode(v);
                  if (failure) setFailure(null);
                  if (isCompleteOtp(v)) void verify(v);
                }}
              />
              <Button label="Confirm and delete account" variant="danger" size="lg" loading={busy} disabled={!isCompleteOtp(code)} onPress={() => void verify(code)} />
              <Button label="Send a new code" variant="ghost" size="sm" disabled={busy} onPress={() => void sendCode()} />
            </>
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two }, grow: { flex: 1 } });
