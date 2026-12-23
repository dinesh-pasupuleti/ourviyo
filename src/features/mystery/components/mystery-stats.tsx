import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';

import { useResource } from '../../circles/use-resource.ts';
import { fetchMystery } from '../api.ts';
import { statsLine } from '../model.ts';

/** Your own totals from the mystery photo game, on the Memories page. Nothing until you have made a guess. */
export function MysteryStats() {
  const { resource } = useResource(() => fetchMystery());
  const line = resource.status === 'ready' ? statsLine(resource.data.stats) : null;
  if (!line) return null;
  return <ThemedText type="caption" themeColor="textSecondary" style={styles.line} testID="mystery-stats-line">{`Mystery photo · ${line}`}</ThemedText>;
}

const styles = StyleSheet.create({ line: { paddingHorizontal: Spacing.three } });
