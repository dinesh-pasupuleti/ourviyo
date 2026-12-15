import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { fetchRegistrationStatus, signInWithPassword } from '@/features/auth/api';
import { useCaptcha } from '@/features/captcha/provider';
import { useCodeRequest } from '@/features/auth/use-code-request';
import { registrationNotice, type RegistrationStatus } from '@/features/auth/request-code';
import { isValidEmail, normalizeEmail } from '@/features/auth/email';

export default function EmailEntry() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [registration, setRegistration] = useState<RegistrationStatus>('open');
  const requestCode = useCodeRequest();
  const captcha = useCaptcha();
  const inFlight = useRef(false); // duplicate-request guard that does not wait for a re-render

  useEffect(() => {
    let live = true;
    void fetchRegistrationStatus().then((s) => live && setRegistration(s));
    return () => { live = false; };
  }, []);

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
    if (usePassword) {
      const human = await captcha();
      const signedIn = human.ok ? await signInWithPassword(email, password, human.token ?? undefined) : human;
      inFlight.current = false;
      setBusy(false);
      if (!signedIn.ok) setFailure(signedIn.failure.message); // success needs no navigation: the session event does it
      return;
    }
    const res = await requestCode(email);
    inFlight.current = false;
    setBusy(false);
    if (res.ok) router.push({ pathname: '/verify', params: { email: normalizeEmail(email), ...(res.registration !== 'open' ? { registration: res.registration } : {}) } });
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
      {registrationNotice(registration) ? <Banner kind="info" message={registrationNotice(registration) ?? ''} /> : null}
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
        returnKeyType={usePassword ? 'next' : 'send'}
        onSubmitEditing={usePassword ? undefined : submit}
        autoFocus
      />
      {usePassword ? (
        <TextField label="Password" value={password} onChangeText={setPassword} editable={!busy} secureTextEntry autoCapitalize="none" autoCorrect={false} textContentType="password" returnKeyType="go" onSubmitEditing={submit} />
      ) : null}
      <Button label={usePassword ? 'Sign in' : 'Send code'} size="lg" loading={busy} disabled={usePassword && password.length === 0} onPress={submit} />
      <Button label={usePassword ? 'Email me a code instead' : 'Sign in with a password'} variant="ghost" size="sm" disabled={busy} onPress={() => { setUsePassword(!usePassword); setPassword(''); setFailure(null); }} />
      {rateLimited && isValidEmail(email) ? (
        <Button label="I already have a code" variant="secondary" onPress={() => router.push({ pathname: '/verify', params: { email: normalizeEmail(email) } })} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 12, alignItems: 'flex-start' } });
