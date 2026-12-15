import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { OtpInput } from '@/components/ui/otp-input';
import { Screen } from '@/components/ui/screen';
import { verifyOtp } from '@/features/auth/api';
import { useCodeRequest } from '@/features/auth/use-code-request';
import { registrationNotice, type RegistrationStatus } from '@/features/auth/request-code';
import { isValidEmail, maskEmail } from '@/features/auth/email';
import { isCompleteOtp, OTP_LENGTH, RESEND_COOLDOWN_SECONDS } from '@/features/auth/otp';
import { formatCountdown, remainingSeconds, shouldShowSlowHint } from '@/features/auth/resend-timer';

export default function Verify() {
  const router = useRouter();
  const { email: rawEmail, registration: rawRegistration } = useLocalSearchParams<{ email?: string; registration?: string }>();
  const requestCode = useCodeRequest();
  const registration: RegistrationStatus = rawRegistration === 'full' || rawRegistration === 'paused' ? rawRegistration : 'open';
  const email = typeof rawEmail === 'string' && isValidEmail(rawEmail) ? rawEmail : '';
  useEffect(() => {
    if (!email) router.replace('/email'); // a deep link with a missing or malformed address starts over
  }, [email, router]);
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  // Wall-clock deadline (not a chain of one-second timers): stays correct while the user is in their mail app.
  const [sentAt, setSentAt] = useState(() => Date.now());
  const [availableAt, setAvailableAt] = useState(() => Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
  const [now, setNow] = useState(() => Date.now());
  const seconds = remainingSeconds(availableAt, now);
  const inFlight = useRef(false);
  const setSeconds = useCallback((n: number) => setAvailableAt(Date.now() + n * 1000), []);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') setNow(Date.now()); // refresh immediately on returning to the app
    });
    return () => {
      clearInterval(tick);
      sub.remove();
    };
  }, []);

  const submit = useCallback(
    async (value: string) => {
      if (inFlight.current || !isCompleteOtp(value) || !email) return;
      inFlight.current = true;
      setVerifying(true);
      setFailure(null);
      const res = await verifyOtp(email, value);
      inFlight.current = false;
      setVerifying(false);
      if (!res.ok) {
        setFailure(res.failure.message);
        if (res.failure.retryAfterSeconds) setSeconds(res.failure.retryAfterSeconds);
        setCode(''); // success needs no navigation here: the session event moves the user to the next route group
      }
    },
    [email, setSeconds],
  );

  async function resend() {
    if (resending || seconds > 0 || !email) return;
    setResending(true);
    setFailure(null);
    setInfo(null);
    const res = await requestCode(email);
    setResending(false);
    if (res.ok) {
      setSeconds(RESEND_COOLDOWN_SECONDS);
      setSentAt(Date.now());
      setInfo('A new code is on its way. Only the newest code works.');
      setCode('');
    } else {
      setFailure(res.failure.message);
      if (res.failure.retryAfterSeconds) setSeconds(res.failure.retryAfterSeconds);
    }
  }

  return (
    <Screen>
      <View style={styles.head}>
        <BackButton onPress={() => router.back()} disabled={verifying} />
        <ThemedText type="title">Check your email</ThemedText>
        <ThemedText themeColor="textSecondary">Enter the {OTP_LENGTH}-digit code we sent to {maskEmail(email)}. It expires in 10 minutes.</ThemedText>
      </View>
      {registrationNotice(registration) ? <Banner kind="info" message={registrationNotice(registration) ?? ''} /> : null}
      {failure ? <Banner message={failure} /> : info ? <Banner kind="success" message={info} /> : null}
      {shouldShowSlowHint(sentAt, now, verifying) && seconds > 0 ? (
        <Banner kind="info" message="Taking a while? Email can take a minute or two. Check Spam or Promotions. Please wait for the timer before asking for another code: a new code replaces the old one." />
      ) : null}
      <OtpInput
        value={code}
        length={OTP_LENGTH}
        error={Boolean(failure)}
        disabled={verifying}
        onChange={(v) => {
          setCode(v);
          if (failure) setFailure(null);
          if (isCompleteOtp(v)) void submit(v);
        }}
      />
      <Button label="Verify" size="lg" loading={verifying} disabled={!isCompleteOtp(code)} onPress={() => submit(code)} />
      <View style={styles.row}>
        <Button
          label={seconds > 0 ? `Resend code in ${formatCountdown(seconds)}` : 'Resend code'}
          variant="ghost"
          size="sm"
          loading={resending}
          disabled={seconds > 0}
          onPress={resend}
        />
        <Button label="Use a different email" variant="ghost" size="sm" disabled={verifying} onPress={() => router.replace('/email')} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 12, alignItems: 'flex-start' }, row: { gap: 4, alignItems: 'center' } });
