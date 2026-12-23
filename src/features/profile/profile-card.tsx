import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { PressableScale } from '@/components/ui/pressable-scale';
import { TextField } from '@/components/ui/text-field';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { successFeedback } from '@/lib/haptics';

import { saveDisplayName } from '../avatars/api.ts';
import { hasOffensiveWords, OFFENSIVE_MESSAGE } from '../safety/filter.ts';
import { NAME_FORBIDDEN, NAME_MAX } from './validation.ts';

/** The top of Profile & settings: the picture (tap or "Edit profile picture" to change it) and the display name. */
export function ProfileCard({ userId, savedName, onEditPicture, onNameSaved }: { userId: string; savedName: string; onEditPicture: () => void; onNameSaved: (name: string) => void }) {
  const theme = useTheme();
  const [name, setName] = useState(savedName);
  const [base, setBase] = useState(savedName);   // the name as the server last confirmed it
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const trimmed = name.trim();
  const changed = trimmed !== base.trim();

  const problem = (): string | null => {
    if (trimmed.length < 1) return 'Enter the name your friends know you by.';
    if (trimmed.length > NAME_MAX) return `Keep it to ${NAME_MAX} characters or fewer.`;
    if (NAME_FORBIDDEN.test(name)) return 'Use letters, numbers and normal punctuation only.';
    if (hasOffensiveWords(trimmed)) return OFFENSIVE_MESSAGE;
    return null;
  };
  const save = async () => {
    const p = problem();
    setSaved(false);
    if (p) return setError(p);
    setBusy(true);
    setError(null);
    const r = await saveDisplayName(trimmed);
    setBusy(false);
    if (!r.ok) return setError(r.failure.message);
    successFeedback();
    setSaved(true);
    setName(r.value);
    setBase(r.value);
    onNameSaved(r.value);
  };

  return (
    <View style={styles.card} testID="profile-card">
      <PressableScale onPress={onEditPicture} accessibilityRole="button" accessibilityLabel="Edit profile picture" style={styles.avatarBtn}>
        <Avatar name={name || savedName} seed={userId} size={96} />
        <View style={[styles.badge, { backgroundColor: theme.primary, borderColor: theme.background }]} accessibilityElementsHidden importantForAccessibility="no">
          <ThemedText style={styles.badgeIcon}>📷</ThemedText>
        </View>
      </PressableScale>
      <Button label="📷  Edit profile picture" variant="secondary" onPress={onEditPicture} accessibilityLabel="Edit profile picture" />
      <TextField label="Display name" value={name} onChangeText={(t) => { setName(t); setSaved(false); setError(null); }} maxLength={NAME_MAX + 10} autoCapitalize="words" autoCorrect={false}
        helper="Your friends in your circles see this name." error={error} returnKeyType="done" onSubmitEditing={() => { if (changed) void save(); }} />
      {changed ? <Button label="Save name" onPress={() => void save()} loading={busy} /> : null}
      {saved && !changed ? <ThemedText type="caption" style={{ color: theme.success }} accessibilityLiveRegion="polite">Name updated.</ThemedText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignSelf: 'stretch', gap: Spacing.three, alignItems: 'stretch' },
  avatarBtn: { alignSelf: 'center', width: 112, height: 112, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', right: 2, bottom: 2, width: 34, height: 34, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center', borderWidth: 3 },
  badgeIcon: { fontSize: 15, lineHeight: 20 },
});
