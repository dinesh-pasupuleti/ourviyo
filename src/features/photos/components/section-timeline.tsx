import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import type { CircleDay, DisplayState, SectionView } from '../sections.ts';
import { RetryImage } from './retry-image';

/** Every state has a glyph AND words, so meaning never depends on colour. Nothing here animates (reduced motion is moot). */
const GLYPH: Record<DisplayState, string> = { upcoming: '○', active: '●', uploading: '↑', shared: '✓', missed: '–', unavailable: '·' };

const spoken = (v: SectionView): string => `Moment ${v.section} of ${v.sectionCount}, ${v.window}, ${v.label}`;

export function SectionTimeline({ circleName, day, urlFor, onAdd }: { circleName: string; day: CircleDay; urlFor: (postId: string) => string | null; onAdd?: () => void }) {
  const theme = useTheme();
  return (
    <Card>
      <ThemedText type="heading">{circleName}</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">
        {day.progress}
      </ThemedText>
      {/* only the state line is a live region: the countdown below must not be announced every minute */}
      <ThemedText type="bodyStrong" accessibilityLiveRegion="polite">
        {day.headline}
      </ThemedText>
      {day.past.length > 0 ? (
        <View style={styles.strip}>
          {day.past.map((v) => (
            <View key={v.section} accessible accessibilityLabel={spoken(v)} style={[styles.chip, { borderColor: theme.border }]}>
              <ThemedText type="micro" themeColor={v.state === 'shared' ? 'success' : 'textSecondary'}>
                {`${GLYPH[v.state]} ${v.section} ${v.label}`}
              </ThemedText>
            </View>
          ))}
        </View>
      ) : null}
      {day.rows.map((v) => {
        const current = v.state === 'active' || v.state === 'uploading';
        return (
          <View key={v.section} style={[styles.row, { borderColor: current ? theme.primary : theme.border, backgroundColor: current ? theme.backgroundSelected : 'transparent' }]}>
            <View accessible accessibilityLabel={[spoken(v), current ? day.activeRemaining : null, v.detail].filter(Boolean).join(', ')} style={styles.head}>
              <View style={styles.text}>
                <ThemedText type={current ? 'bodyStrong' : 'caption'} themeColor={v.state === 'shared' ? 'success' : current ? 'text' : 'textSecondary'}>
                  {`${GLYPH[v.state]} ${v.window}`}
                </ThemedText>
                <ThemedText type="caption" themeColor="textSecondary">
                  {current && day.activeRemaining ? `${v.label}, ${day.activeRemaining}` : v.label}
                </ThemedText>
                {v.detail ? (
                  <ThemedText type="caption" themeColor="textSecondary">
                    {v.detail}
                  </ThemedText>
                ) : null}
              </View>
              {v.state === 'shared' && v.postId ? <RetryImage postId={v.postId} variant="thumb" uri={urlFor(v.postId)} label={`Your photo for moment ${v.section}`} compact rounded style={styles.thumb} /> : null}
            </View>
            {v.canAdd && onAdd ? <Button label="Add moment" accessibilityLabel={`Add moment to ${circleName}`} onPress={onAdd} /> : null}
          </View>
        );
      })}
      {day.nextOpens && day.active ? (
        <ThemedText type="caption" themeColor="textSecondary">
          {day.nextOpens}
        </ThemedText>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  chip: { borderWidth: 1, borderRadius: Radius.sm, paddingHorizontal: Spacing.two, paddingVertical: Spacing.one },
  row: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.two, gap: Spacing.two },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  text: { flex: 1, gap: Spacing.half },
  thumb: { width: 48, height: 48 },
});
