import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { OtpInput } from '@/components/ui/otp-input';
import { Screen } from '@/components/ui/screen';
import { requestOtp, verifyOtp } from '@/features/auth/api';
import { isValidEmail, maskEmail } from '@/features/auth/email';
import { isCompleteOtp, OTP_LENGTH, RESEND_COOLDOWN_SECONDS } from '@/features/auth/otp';

export default function Verify() {
  const router = useRouter();
  const { email: rawEmail } = useLocalSearchParams<{ email?: string }>();
  const email = typeof rawEmail === 'string' && isValidEmail(rawEmail) ? rawEmail : '';
  useEffect(() => {
    if (!email) router.replace('/email'); // a deep link with a missing or malformed address starts over
  }, [email, router]);
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(RESEND_COOLDOWN_SECONDS);
  const inFlight = useRef(false);

  useEffect(() => {
    if (seconds <= 0) return;
    const t = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [seconds]);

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
    [email],
  );

  async function resend() {
    if (resending || seconds > 0 || !email) return;
    setResending(true);
    setFailure(null);
    setInfo(null);
    const res = await requestOtp(email);
    setResending(false);
    if (res.ok) {
      setSeconds(RESEND_COOLDOWN_SECONDS);
      setInfo('A new code is on its way.');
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
      {failure ? <Banner message={failure} /> : info ? <Banner kind="success" message={info} /> : null}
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
          label={seconds > 0 ? `Resend code in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : 'Resend code'}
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
