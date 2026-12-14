import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { DawnBackdrop } from '@/components/ui/dawn-backdrop';
import { Wordmark } from '@/components/ui/logo';
import { Screen } from '@/components/ui/screen';
import { SUPPORT_EMAIL } from '@/constants/support';
import { useAuth } from '@/features/auth/provider';
import { LegalLinks } from '@/features/legal/legal-links';

export default function Welcome() {
  const router = useRouter();
  const { state } = useAuth();
  const ended = state.status === 'signedOut' && state.notice === 'session_ended';
  return (
    <Screen backdrop={<DawnBackdrop height={360} />} centered>
      <View style={styles.hero}>
        <Wordmark size={72} />
        <ThemedText type="heading" style={styles.center}>
          Little moments, opened together at 8.
        </ThemedText>
        <ThemedText themeColor="textSecondary" style={styles.center}>
          A private journal you share with the few people who matter. Everyone adds photos through the day; your story opens at your first local 8 AM after everyone&apos;s day has ended.
        </ThemedText>
      </View>
      {ended ? <Banner kind="info" message="Your session ended. Please sign in again." /> : null}
      <View style={styles.actions}>
        <Button label="Continue with email" size="lg" onPress={() => router.push('/email')} />
        <ThemedText type="caption" themeColor="textSecondary" style={styles.center}>
          Private. Only the people in your circles ever see your photos. Membership is by invitation{SUPPORT_EMAIL ? `: ask at ${SUPPORT_EMAIL}` : ''}.
        </ThemedText>
        <ThemedText type="caption" themeColor="textSecondary" style={styles.center}>
          By continuing you agree to the terms of use.
        </ThemedText>
        <LegalLinks />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: 16, paddingTop: 24 },
  center: { textAlign: 'center' },
  actions: { gap: 12 },
});
