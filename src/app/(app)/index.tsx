import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { DawnBackdrop } from '@/components/ui/dawn-backdrop';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { useAuth } from '@/features/auth/provider';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const STEPS = [
  ['Share through the day', 'Add a few photos to the circles you choose.'],
  ['Wait for the reveal', "You can always see your own photos. Your friends' photos stay hidden until the story opens."],
  ['Open it together at 8', "Your story opens at your first local 8 AM after everyone's day has ended."],
] as const;

export default function Home() {
  const router = useRouter();
  const theme = useTheme();
  const { state } = useAuth();
  const profile = state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile : null;
  return (
    <Screen backdrop={<DawnBackdrop height={220} />}>
      <View style={styles.top}>
        <ThemedText type="heading">Hello{profile ? `, ${profile.display_name}` : ''}</ThemedText>
        {profile ? <Avatar name={profile.display_name} seed={profile.id} /> : null}
      </View>
      <EmptyState title="Your circles will live here" body="A circle is a small private group of close friends. Once you belong to one, its shared days and past memories appear on this screen.">
        <ThemedText type="caption" themeColor="textSecondary" style={styles.center}>
          Creating and joining circles arrives in the next update of this beta.
        </ThemedText>
      </EmptyState>
      <View style={styles.steps}>
        {STEPS.map(([title, body], i) => (
          <View key={title} style={[styles.step, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="bodyStrong">{`${i + 1}. ${title}`}</ThemedText>
            <ThemedText type="caption" themeColor="textSecondary">
              {body}
            </ThemedText>
          </View>
        ))}
      </View>
      <Button label="Settings" variant="secondary" onPress={() => router.push('/settings')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  center: { textAlign: 'center' },
  steps: { gap: Spacing.two },
  step: { borderWidth: 1, borderRadius: 14, padding: Spacing.three, gap: 2 },
});
