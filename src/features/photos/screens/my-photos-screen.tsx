import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { confirmAction } from '../../circles/confirmations.ts';
import { PhotoImage } from '../components/photo-image';
import { deleteContribution, removeSubmission } from '../api.ts';
import { dayLabel } from '../destinations.ts';
import { localDateIn, timeOfDay } from '../eligibility.ts';
import { useMyContributions, useSignedUrls, useViewerTimeZone } from '../hooks.ts';
import { usePhotos } from '../provider.tsx';
import type { Contribution } from '../types.ts';

/** My own photos only: every day, every circle, newest first. Other members' content is never requested or shown. */
export function MyPhotosScreen() {
  const router = useRouter();
  const tz = useViewerTimeZone();
  const { replaceIntent } = usePhotos();
  const { state, reload, loadMore } = useMyContributions();
  const [open, setOpen] = useState<Contribution | null>(null);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const url = useSignedUrls(state.items.map((i) => i.postId), 'thumb');
  const [openedAt] = useState(() => Date.now()); // advisory, only to label "Today" and "Yesterday"
  const today = localDateIn(openedAt, tz);

  const groups = useMemo(() => {
    const out: { date: string; items: Contribution[] }[] = [];
    for (const it of state.items) {
      const g = out[out.length - 1];
      if (g && g.date === it.localDate) g.items.push(it);
      else out.push({ date: it.localDate, items: [it] });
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

  if (open) {
    return (
      <Viewer
        item={open}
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
            { title: 'Take this photo back?', message: `It is removed from ${open.circleName} and your spot is freed, so you can add another. This only works until the deadline. Your other circles are not affected.`, confirmLabel: 'Remove photo', destructive: true },
            () => void act(() => removeSubmission(open.postId), `Removed from ${open.circleName}.`),
          )
        }
        onDelete={() =>
          confirmAction(
            { title: 'Delete this photo permanently?', message: `It is deleted from ${open.circleName} for good. Your other circles are not affected. This can't be undone.`, confirmLabel: 'Delete permanently', destructive: true },
            () => void act(() => deleteContribution(open.postId), `Deleted from ${open.circleName}.`),
          )
        }
      />
    );
  }

  return (
    <Screen>
      <BackButton onPress={() => router.back()} />
      <ThemedText type="title">My photos</ThemedText>
      <ThemedText themeColor="textSecondary">Only you can see this list. Photos you shared stay private to each circle until its story opens.</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      {state.status === 'loading' ? <Loading label="Loading your photos" /> : null}
      {state.status === 'error' && state.failure ? <ErrorRetry message={state.failure.message} onRetry={() => void reload()} /> : null}
      {state.status === 'ready' && state.items.length === 0 ? <EmptyState title="No photos yet" body="Photos you add to your circles will appear here." /> : null}
      {groups.map((g) => (
        <View key={g.date} style={styles.group}>
          <ThemedText type="heading">{dayLabel(g.date, today)}</ThemedText>
          {g.items.map((it) => (
            <ItemRow key={it.postId} item={it} uri={url(it.postId)} tz={tz} onPress={() => { setNotice(null); setOpen(it); }} />
          ))}
        </View>
      ))}
      {state.hasMore ? <Button label="Show older photos" variant="secondary" loading={state.loadingMore} onPress={() => void loadMore()} /> : null}
      {state.status === 'ready' && state.failure ? <Banner kind="info" message={state.failure.message} /> : null}
    </Screen>
  );
}

function ItemRow({ item, uri, tz, onPress }: { item: Contribution; uri: string | null; tz: string; onPress: () => void }) {
  const theme = useTheme();
  const time = timeOfDay(item.committedAtMs, tz);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Photo in ${item.circleName}${time ? `, added at ${time}` : ''}${item.caption ? `, caption: ${item.caption}` : ''}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement, borderColor: theme.border }]}>
      <PhotoImage uri={uri} label="Photo thumbnail" style={styles.thumb} />
      <View style={styles.rowText}>
        <ThemedText type="bodyStrong">{item.circleName}</ThemedText>
        {time ? <ThemedText type="caption" themeColor="textSecondary">{`Added at ${time}`}</ThemedText> : null}
        {item.caption ? <ThemedText type="caption" numberOfLines={2}>{item.caption}</ThemedText> : null}
      </View>
    </Pressable>
  );
}

function Viewer(props: {
  item: Contribution;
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
  return (
    <Screen>
      <BackButton onPress={props.onClose} label="Back to my photos" disabled={props.busy} />
      <ThemedText type="heading">{item.circleName}</ThemedText>
      {props.notice ? <Banner kind={props.notice.kind} message={props.notice.text} /> : null}
      <PhotoImage uri={url(item.postId)} label={`Your photo in ${item.circleName}`} fit="contain" style={{ width: '100%', aspectRatio: item.width > 0 && item.height > 0 ? item.width / item.height : 3 / 4 }} />
      {time ? <ThemedText type="caption" themeColor="textSecondary">{`${dayLabel(item.localDate, null)}, added at ${time}`}</ThemedText> : null}
      {item.caption ? <ThemedText selectable>{item.caption}</ThemedText> : null}
      <Card>
        <ThemedText type="caption" themeColor="textSecondary">Changes apply to this circle only.</ThemedText>
        {item.canReplace ? <Button label="Replace with another photo" variant="secondary" disabled={props.busy} onPress={props.onReplace} /> : null}
        {item.canRemove ? <Button label="Take back (remove)" variant="dangerQuiet" loading={props.busy} onPress={props.onRemove} /> : null}
        <Button label="Delete permanently" variant="danger" loading={props.busy} onPress={props.onDelete} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  group: { gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.three, borderWidth: 1, borderRadius: Radius.md, padding: Spacing.two, minHeight: Layout.minTouch },
  thumb: { width: 72, height: 72 },
  rowText: { flex: 1, gap: Spacing.half, justifyContent: 'center' },
});
