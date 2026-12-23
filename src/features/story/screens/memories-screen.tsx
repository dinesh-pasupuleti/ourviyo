import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LogoMark } from '@/components/ui/logo';
import { PressableScale } from '@/components/ui/pressable-scale';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback } from '@/lib/haptics';

import { useMyCircles } from '../../circles/hooks';
import { MysteryStats } from '../../mystery/components/mystery-stats';
import { RewindsSection } from '../../social/rewinds-section';
import { RetryImage } from '../../photos/components/retry-image';
import { useSignedUrls } from '../../photos/hooks';
import { monthLabel, storyDateLabel } from '../format.ts';
import { useMemories } from '../hooks.ts';
import type { MemoryRow } from '../manifest.ts';

/** Monthly memories archive (docs/STORY_DESIGN.md section 10): only playable highlights; empty days are never listed (P5-D11). */
export function MemoriesScreen() {
  const router = useRouter();
  const theme = useTheme();
  const [circle, setCircle] = useState<string | null>(null);
  const [jump, setJump] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { state, reload, loadMore } = useMemories(circle);
  const circles = useMyCircles();
  const circleList = circles.resource.status === 'ready' ? circles.resource.data : [];
  const covers = useSignedUrls(state.rows.map((r) => r.coverPostId).filter((x): x is string => !!x), 'thumb');
  const sections = useMemo(() => {
    const by = new Map<string, MemoryRow[]>();
    for (const r of state.rows) {
      const m = `${r.localDate.slice(0, 7)}-01`;
      by.set(m, [...(by.get(m) ?? []), r]);
    }
    return [...by.entries()].map(([month, data]) => ({ month, total: state.months.find((x) => x.month === month)?.stories ?? data.length, data }));
  }, [state.rows, state.months]);

  const filterName = circleList.find((c) => c.id === circle)?.name;
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      <View style={styles.top}>
        <BackButton onPress={() => router.back()} />
        {state.months.length > 1 ? <Button label="Jump to month" variant="ghost" size="sm" onPress={() => setJump(true)} /> : null}
      </View>
      <View style={styles.titleRow}>
        <ThemedText type="title">Memories</ThemedText>
      </View>
      <MysteryStats />
      {circleList.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {[{ id: null as string | null, name: 'All circles' }, ...circleList.map((c) => ({ id: c.id as string | null, name: c.name }))].map((c) => {
            const on = c.id === circle;
            return (
              <Pressable key={c.id ?? 'all'} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => {
                selectionFeedback();
                setCircle(c.id);
              }}
                style={[styles.chip, { borderColor: on ? theme.borderStrong : theme.border, backgroundColor: on ? theme.backgroundSelected : 'transparent' }]}>
                <ThemedText type="caption">{on ? `✓ ${c.name}` : c.name}</ThemedText>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {state.status === 'loading' && state.rows.length === 0 ? <Loading label="Loading memories" /> : null}
      {state.status === 'error' ? <ErrorRetry message={state.failure?.message ?? 'Please try again.'} onRetry={() => void reload()} /> : null}
      {state.status === 'ready' && state.rows.length === 0 ? (
        circle ? (
          <EmptyState title={`No highlights in ${filterName ?? 'this circle'} yet.`} body="Highlights appear here the morning after friends share.">
            <Button label="Show all circles" variant="ghost" onPress={() => setCircle(null)} />
          </EmptyState>
        ) : (
          <EmptyState illustration={<LogoMark size={56} />} title="Your memories will gather here" body="Yesterday's moments from your circles arrive as one highlight, opening for the whole circle at the same time." />
        )
      ) : null}
      <SectionList
        sections={sections}
        keyExtractor={(r) => r.storyId}
        stickySectionHeadersEnabled
        contentContainerStyle={styles.list}
        ListHeaderComponent={<RewindsSection circleId={circle} />}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={theme.primary}
            colors={[theme.primary]}
            onRefresh={() => {
              setRefreshing(true);
              void reload().finally(() => setRefreshing(false));
            }}
          />
        }
        onEndReached={() => void loadMore()}
        renderSectionHeader={({ section }) => (
          <View style={[styles.month, { backgroundColor: theme.background }]}>
            <ThemedText type="heading">{monthLabel(section.month)}</ThemedText>
            <ThemedText type="micro" themeColor="textSecondary">{`${section.total} highlight${section.total === 1 ? '' : 's'}`}</ThemedText>
          </View>
        )}
        renderItem={({ item }) => {
          const cover = item.coverPostId ? covers(item.coverPostId) : null;
          const date = storyDateLabel(item.localDate);
          return (
            <View>
            <PressableScale
              scaleTo={0.98}
              accessibilityRole="button"
              accessibilityLabel={`${date}, ${item.circleName}, ${item.photoCount} photos by ${item.contributorCount} friend${item.contributorCount === 1 ? '' : 's'}${item.isNew ? ', new' : ''}`}
              
              
              onPress={() => router.push({ pathname: '/story/[storyId]', params: { storyId: item.storyId } })}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.backgroundSelected }]}>
              <View style={[styles.cover, { backgroundColor: theme.backgroundElement }]}>
                {item.coverPostId ? <RetryImage postId={item.coverPostId} variant="thumb" uri={cover} recyclingKey={item.storyId} transition={180} compact style={StyleSheet.absoluteFill} /> : null}
              </View>
              <View style={styles.rowText}>
                <ThemedText type="bodyStrong">{date}</ThemedText>
                {circle ? null : <ThemedText type="caption" themeColor="textSecondary">{item.circleName}</ThemedText>}
                <ThemedText type="micro" themeColor="textSecondary">{`${item.photoCount} photo${item.photoCount === 1 ? '' : 's'} · ${item.contributorCount} friend${item.contributorCount === 1 ? '' : 's'}`}</ThemedText>
              </View>
              {item.isNew ? (
                <View style={[styles.newPill, { backgroundColor: theme.primary }]}>
                  <ThemedText type="micro" style={{ color: theme.onPrimary }}>New</ThemedText>
                </View>
              ) : null}
            </PressableScale>
            <View style={styles.actions}>
              <Button label="Play memories" size="sm" onPress={() => router.push({ pathname: '/story/[storyId]', params: { storyId: item.storyId } })} accessibilityLabel={`${date}, ${item.circleName}. Play memories`} />
              <Button label="Browse photos" size="sm" variant="secondary" onPress={() => router.push({ pathname: '/story/[storyId]/collage', params: { storyId: item.storyId } })} accessibilityLabel={`${date}, ${item.circleName}. Browse photos`} />
            </View>
            </View>
          );
        }}
        ListFooterComponent={state.loadingMore ? <ActivityIndicator accessibilityLabel="Loading earlier memories" /> : undefined}
      />
      <Modal visible={jump} transparent animationType="fade" onRequestClose={() => setJump(false)}>
        <Pressable style={[styles.scrim, { backgroundColor: theme.overlay }]} onPress={() => setJump(false)} accessibilityLabel="Close">
          <View style={[styles.sheet, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="heading">Jump to month</ThemedText>
            <ScrollView>
              {state.months.map((m) => (
                <Pressable key={m.month} accessibilityRole="button" style={styles.monthRow}
                  onPress={() => {
                    setJump(false);
                    const [y, mo] = m.month.split('-').map(Number);
                    const after = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10);
                    void reload({ beforeDate: after, beforeStory: '00000000-0000-0000-0000-000000000000' });
                  }}>
                  <ThemedText type="body">{`${monthLabel(m.month)} · ${m.stories}`}</ThemedText>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: Spacing.three },
  titleRow: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  chips: { paddingHorizontal: Spacing.three, gap: Spacing.two, paddingBottom: Spacing.two },
  chip: { minHeight: 36, borderWidth: 1.5, borderRadius: Radius.pill, paddingHorizontal: Spacing.three, justifyContent: 'center', marginVertical: 6 },
  list: { paddingBottom: Spacing.five },
  month: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  row: { minHeight: 88, flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: 12, paddingHorizontal: Spacing.three },
  cover: { width: 72, height: 72, borderRadius: Radius.md, overflow: 'hidden' },
  rowText: { flex: 1, gap: 2 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingBottom: Spacing.two, paddingLeft: Spacing.three + 72 + Spacing.three },
  newPill: { borderRadius: Radius.pill, paddingVertical: 2, paddingHorizontal: 8 },
  scrim: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '60%', padding: Spacing.four, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, gap: Spacing.two },
  monthRow: { minHeight: Layout.minTouch, justifyContent: 'center' },
});
