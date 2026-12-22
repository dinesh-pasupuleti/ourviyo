import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { refreshVisible } from '@/lib/refresh';

import { confirmAction } from '../../circles/confirmations.ts';
import { RetryImage } from '../components/retry-image';
import { deleteContribution, removeSubmission } from '../api.ts';
import { dayLabel } from '../destinations.ts';
import { saveSummary } from '../save-photos.ts';
import { saveMyPhotos } from '../save-photos-expo.ts';
import { localDateIn, timeOfDay } from '../eligibility.ts';
import { useMyContributions, useSectionClock, useSignedUrls, useTodaySections, useViewerTimeZone } from '../hooks.ts';
import { usePhotos } from '../provider.tsx';
import { serverNow } from '../server-clock.ts';
import { buildDays, deleteNote, momentActions, momentLabel, nextRefreshAt, type SectionRow } from '../sections.ts';
import type { Contribution } from '../types.ts';

/** My own photos only: every day, every circle, newest first. Other members' content is never requested or shown. */
export function MyPhotosScreen() {
  const router = useRouter();
  const theme = useTheme();
  const tz = useViewerTimeZone();
  const [refreshing, setRefreshing] = useState(false);
  const { replaceIntent } = usePhotos();
  const { state, reload, loadMore } = useMyContributions();
  const [open, setOpen] = useState<Contribution | null>(null);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<number | null>(null);
  const url = useSignedUrls(state.items.map((i) => i.postId), 'thumb');
  const sections = useTodaySections();
  const rows = sections.resource.status === 'ready' ? sections.resource.data : [];
  const fetchedAt = sections.resource.status === 'ready' ? sections.resource.at : 0;
  const { refetch: refetchSections } = sections;
  const refresh = useCallback(() => {
    void refetchSections();
    void reload(); // can_replace and can_remove change when a moment ends
  }, [refetchSections, reload]);
  const clockNow = useSectionClock({ refreshAtMs: nextRefreshAt(buildDays(rows, [...new Set(rows.map((r) => r.circleId))], fetchedAt, tz)), overdueBoundary: null }, fetchedAt, refresh);
  const now = Math.max(clockNow, fetchedAt);
  const today = localDateIn(serverNow(rows[0], now), tz); // advisory, only to label "Today" and "Yesterday"

  const groups = useMemo(() => {
    const out: { date: string; data: Contribution[] }[] = [];
    for (const it of state.items) {
      const g = out[out.length - 1];
      if (g && g.date === it.localDate) g.data.push(it);
      else out.push({ date: it.localDate, data: [it] });
    }
    return out;
  }, [state.items]);

  async function act(call: () => Promise<{ ok: true } | { ok: false; failure: { message: string } }>, success: string) {
    if (busy) return;
    setBusy(true);
    const res = await call();
    setBusy(false);
    if (res.ok) {
      setNotice({ kind: 'success', text: success });
      setOpen(null);
      await reload();
    } else {
      setNotice({ kind: 'error', text: res.failure.message });
    }
  }

  async function saveAll() {
    if (saving !== null) return;
    setSaving(0);
    setNotice(null);
    const out = await saveMyPhotos(setSaving);
    setSaving(null);
    const summary = saveSummary(out);
    setNotice({ kind: summary.kind === 'error' ? 'error' : 'success', text: summary.message });
  }

  if (open) {
    return (
      <Viewer
        item={state.items.find((i) => i.postId === open.postId) ?? open}
        rows={rows}
        now={now}
        tz={tz}
        busy={busy}
        notice={notice}
        onClose={() => { setOpen(null); setNotice(null); }}
        onReplace={() =>
          confirmAction(
            { title: 'Replace this photo?', message: `You will choose a new photo. Once it is sent, this photo is deleted from ${open.circleName}. Your other circles are not affected.`, confirmLabel: 'Choose a new photo', destructive: true },
            () => {
              replaceIntent.set({ circleId: open.circleId, postId: open.postId }); // in-app only, never a URL parameter
              router.push('/add-photo');
            },
          )
        }
        onRemove={() =>
          confirmAction(
            { title: 'Take this photo back?', message: open.section === null ? `It is removed from ${open.circleName} and your spot is freed, so you can add another. This only works until the deadline. Your other circles are not affected.` : `It is removed from ${open.circleName}. While this moment is still open you can add another one; once it ends it stays empty. Your other circles are not affected.`, confirmLabel: 'Remove photo', destructive: true },
            () => void act(() => removeSubmission(open.postId), `Removed from ${open.circleName}.`),
          )
        }
        onDelete={() =>
          confirmAction(
            { title: 'Delete this photo permanently?', message: [`It is deleted from ${open.circleName} for good. Your other circles are not affected. This can't be undone.`, deleteNote(state.items.find((i) => i.postId === open.postId) ?? open, rows, Date.now())].filter(Boolean).join(' '), confirmLabel: 'Delete permanently', destructive: true },
            () => void act(() => deleteContribution(open.postId), `Deleted from ${open.circleName}.`),
          )
        }
      />
    );
  }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      <SectionList
        sections={groups}
        keyExtractor={(it) => it.postId}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={theme.primary}
            colors={[theme.primary]}
            onRefresh={() => {
              setRefreshing(true);
              void refreshVisible().finally(() => setRefreshing(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <BackButton onPress={() => router.back()} />
            <ThemedText type="title">My photos</ThemedText>
            <ThemedText themeColor="textSecondary">Only you can see this list. Photos you shared stay private to each circle until its story opens.</ThemedText>
            {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
            {state.status === 'ready' && state.items.length > 0 ? (
              <Button label={saving === null ? 'Save my photos to this phone' : `Saving... ${saving} done`} variant="secondary" loading={false} disabled={saving !== null} onPress={() => void saveAll()} />
            ) : null}
            {state.status === 'loading' ? <Loading label="Loading your photos" /> : null}
            {state.status === 'error' && state.failure ? <ErrorRetry message={state.failure.message} onRetry={() => void reload()} /> : null}
            {state.status === 'ready' && state.items.length === 0 ? <EmptyState title="No photos yet" body="Photos you add to your circles will appear here." /> : null}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <ThemedText type="heading" style={styles.day}>{dayLabel(section.date, today)}</ThemedText>
        )}
        renderItem={({ item }) => <ItemRow item={item} moment={momentLabel(item, rows, tz)} uri={url(item.postId)} tz={tz} onPress={() => { setNotice(null); setOpen(item); }} />}
        ListFooterComponent={
          <View style={styles.footer}>
            {state.hasMore ? <Button label="Show older photos" variant="secondary" loading={state.loadingMore} onPress={() => void loadMore()} /> : null}
            {state.status === 'ready' && state.failure ? <Banner kind="info" message={state.failure.message} /> : null}
          </View>
        }
      />
    </SafeAreaView>
  );
}

function ItemRow({ item, moment, uri, tz, onPress }: { item: Contribution; moment: string | null; uri: string | null; tz: string; onPress: () => void }) {
  const theme = useTheme();
  const time = timeOfDay(item.committedAtMs, tz);
  return (
    <PressableScale
      scaleTo={0.98}
      accessibilityRole="button"
      accessibilityLabel={`Photo in ${item.circleName}${moment ? `, ${moment}` : ''}${time ? `, added at ${time}` : ''}${item.caption ? `, caption: ${item.caption}` : ''}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement, borderColor: theme.border }]}>
      <RetryImage postId={item.postId} variant="thumb" uri={uri} label="Photo thumbnail" compact rounded style={styles.thumb} />
      <View style={styles.rowText}>
        <ThemedText type="bodyStrong">{item.circleName}</ThemedText>
        {moment ? <ThemedText type="caption" themeColor="textSecondary">{moment}</ThemedText> : null}
        {time ? <ThemedText type="caption" themeColor="textSecondary">{`Added at ${time}`}</ThemedText> : null}
        {item.caption ? <ThemedText type="caption" numberOfLines={2}>{item.caption}</ThemedText> : null}
      </View>
    </PressableScale>
  );
}

function Viewer(props: {
  item: Contribution;
  rows: readonly SectionRow[];
  now: number;
  tz: string;
  busy: boolean;
  notice: { kind: 'error' | 'success'; text: string } | null;
  onClose: () => void;
  onReplace: () => void;
  onRemove: () => void;
  onDelete: () => void;
}) {
  const { item } = props;
  const url = useSignedUrls([item.postId], 'display');
  const time = timeOfDay(item.committedAtMs, props.tz);
  const moment = momentLabel(item, props.rows, props.tz);
  const actions = momentActions(item, props.rows, props.now);
  return (
    <Screen>
      <BackButton onPress={props.onClose} label="Back to my photos" disabled={props.busy} />
      <ThemedText type="heading">{item.circleName}</ThemedText>
      {props.notice ? <Banner kind={props.notice.kind} message={props.notice.text} /> : null}
      <RetryImage postId={item.postId} variant="display" uri={url(item.postId)} label={`Your photo in ${item.circleName}`} fit="contain" rounded style={{ width: '100%', aspectRatio: item.width > 0 && item.height > 0 ? item.width / item.height : 3 / 4 }} />
      {time ? <ThemedText type="caption" themeColor="textSecondary">{`${dayLabel(item.localDate, null)}, added at ${time}`}</ThemedText> : null}
      {moment ? <ThemedText type="caption" themeColor="textSecondary">{moment}</ThemedText> : null}
      {item.caption ? <ThemedText selectable>{item.caption}</ThemedText> : null}
      <Card>
        <ThemedText type="caption" themeColor="textSecondary">Changes apply to this circle only.</ThemedText>
        {actions.explanation ? <ThemedText type="caption">{actions.explanation}</ThemedText> : null}
        {actions.canReplace ? <Button label="Replace with another photo" variant="secondary" disabled={props.busy} onPress={props.onReplace} /> : null}
        {actions.canRemove ? <Button label="Take back (remove)" variant="dangerQuiet" loading={props.busy} onPress={props.onRemove} /> : null}
        <Button label="Delete permanently" variant="danger" loading={props.busy} onPress={props.onDelete} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { width: '100%', maxWidth: Layout.maxFormWidth, alignSelf: 'center', padding: Layout.screenPadding },
  header: { gap: Spacing.four, paddingBottom: Spacing.two },
  day: { paddingTop: Spacing.three, paddingBottom: Spacing.two },
  footer: { gap: Spacing.three, paddingTop: Spacing.three },
  row: { marginBottom: Spacing.two, flexDirection: 'row', gap: Spacing.three, borderWidth: 1, borderRadius: Radius.md, padding: Spacing.two, minHeight: Layout.minTouch },
  thumb: { width: 72, height: 72 },
  rowText: { flex: 1, gap: Spacing.half, justifyContent: 'center' },
});
