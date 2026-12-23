import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spacing } from '@/constants/theme';

import { useResource } from '../../circles/use-resource.ts';
import { fetchMystery } from '../api.ts';
import { openGames } from '../model.ts';

/** Home: an invitation to today's mystery photo, shown only while there is one to play. No photo, no name: just the question. */
export function MysteryCard() {
  const router = useRouter();
  const { resource, refetch } = useResource(() => fetchMystery());
  useFocusEffect(useCallback(() => void refetch(), [refetch]));
  const games = resource.status === 'ready' ? openGames(resource.data) : [];
  const first = games[0];
  if (!first) return null;
  return (
    <Card testID="mystery-home-card">
      <View style={styles.row}>
        <ThemedText type="heading" accessibilityElementsHidden importantForAccessibility="no">🔍</ThemedText>
        <View style={styles.copy}>
          <ThemedText type="bodyStrong">Mystery photo</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{games.length > 1 ? `Who captured it? ${games.length} circles have one.` : `Who captured it in ${first.circleName}?`}</ThemedText>
        </View>
      </View>
      <Button label="Guess" variant="secondary" onPress={() => router.push({ pathname: '/mystery', params: { circle: first.circleId } })} accessibilityLabel={`Guess who captured the mystery photo in ${first.circleName}`} />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  copy: { flex: 1, gap: 2 },
});
