import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { requestOtp } from '@/features/auth/api';
import { isValidEmail, normalizeEmail } from '@/features/auth/email';

export default function EmailEntry() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const inFlight = useRef(false); // duplicate-request guard that does not wait for a re-render

  async function submit() {
    if (inFlight.current) return;
    if (!isValidEmail(email)) {
      setFieldError("That doesn't look like an email address.");
      return;
    }
    setFieldError(null);
    setFailure(null);
    setRateLimited(false);
    inFlight.current = true;
    setBusy(true);
    const res = await requestOtp(email);
    inFlight.current = false;
    setBusy(false);
    if (res.ok) router.push({ pathname: '/verify', params: { email: normalizeEmail(email) } });
    else {
      setFailure(res.failure.message);
      setRateLimited(res.failure.kind === 'rate_limited'); // a code was sent a moment ago and is still valid
    }
  }

  return (
    <Screen>
      <View style={styles.head}>
        <BackButton onPress={() => router.back()} disabled={busy} />
        <ThemedText type="title">What&apos;s your email?</ThemedText>
        <ThemedText themeColor="textSecondary">We&apos;ll send you a 6-digit code. No password needed, and it works for new and returning members alike.</ThemedText>
      </View>
      {failure ? <Banner message={failure} /> : null}
      <TextField
        label="Email"
        value={email}
        onChangeText={(t) => {
          setEmail(t);
          if (fieldError) setFieldError(null);
        }}
        error={fieldError}
        editable={!busy}
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        autoCorrect={false}
        textContentType="emailAddress"
        returnKeyType="send"
        onSubmitEditing={submit}
        autoFocus
      />
      <Button label="Send code" size="lg" loading={busy} onPress={submit} />
      {rateLimited && isValidEmail(email) ? (
        <Button label="I already have a code" variant="secondary" onPress={() => router.push({ pathname: '/verify', params: { email: normalizeEmail(email) } })} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 12, alignItems: 'flex-start' } });
