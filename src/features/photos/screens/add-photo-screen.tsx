import { usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { PhotoImage } from '../components/photo-image';
import { captureParams, chooseFromLibrary, recoverPendingPhoto, takePhoto, trackPickedPhoto, type CaptureOutcome, type PickedPhoto } from '../capture.ts';
import { expoPickerPort } from '../capture-expo.ts';
import { confirmAction } from '../../circles/confirmations.ts';
import { buildDestinationRows, captureSelection, needsReplaceConfirmation, nextOptionBoundary, overdueBoundary, pruneSelection, replaceConfirmation, type DestinationRow, type Selection } from '../destinations.ts';
import { syncServerClock, useMyCircles, useMyContributions, useSectionClock, useSubmissionOptions, useTodaySections, useViewerTimeZone } from '../hooks.ts';
import { CAPTION_MAX_CHARS, captionError, captionLength, normalizeCaption } from '../lean-profile.ts';
import type { ProcessedPhoto } from '../processing.ts';
import { processPickedPhoto } from '../processing-expo.ts';
import { usePhotos } from '../provider.tsx';
import { useAuth } from '@/features/auth/provider';
import { markFirstShare } from '@/features/notifications/use-ask';
import { successFeedback } from '@/lib/haptics';
import { buildDays, momentEndedText, nextTryText, sectionClosedText } from '../sections.ts';
import { deviceInstant, serverNow } from '../server-clock.ts';
import { circleStatusText, isInFlight, isSettled, summarize, type CircleSubmission } from '../submission-machine.ts';
import { newTempGroup, type TempGroup } from '../temp-files.ts';
import { useServiceStatus } from '../../service/provider.tsx';
import { uploadNotice } from '../../service/status.ts';

type Step = 'choose' | 'preview' | 'destinations' | 'progress';
type Processing = { status: 'idle' } | { status: 'working' } | { status: 'ready' } | { status: 'failed'; message: string };
type Notice = { kind: 'error' | 'info'; text: string; settings: boolean };

/**
 * One route, four steps: choose -> preview (caption) -> destinations -> progress. The photo is processed once while the
 * user types. Nothing is preselected. When opened from My photos with a replacement target, only that circle is offered.
 */
export function AddPhotoScreen() {
  const { status: service } = useServiceStatus();
  const router = useRouter();
  const { send, replaceIntent } = usePhotos();
  useSubmissionOptions(); // learns the server clock before the camera can be opened (a shot is stamped as it returns)
  // A replacement target comes ONLY from in-app navigation (a one-time intent held in the provider), never from the URL.
  const [lock, setLock] = useState<{ circleId: string; replacePostId: string } | null>(null);
  useEffect(() => {
    const intent = replaceIntent.take();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (intent) setLock({ circleId: intent.circleId, replacePostId: intent.postId });
  }, [replaceIntent]);

  const [step, setStep] = useState<Step>('choose');
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const [processing, setProcessing] = useState<Processing>({ status: 'idle' });
  const [caption, setCaption] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<ReadonlyMap<string, Selection>>(new Map());
  const pickedGroup = useRef<TempGroup | null>(null);
  const processed = useRef<ProcessedPhoto | null>(null);
  const token = useRef(0);
  const sendReset = useRef(send.reset);
  useEffect(() => {
    sendReset.current = send.reset;
  }, [send.reset]);

  const discard = useCallback(() => {
    token.current++;
    pickedGroup.current?.dispose();
    pickedGroup.current = null;
    processed.current?.dispose();
    processed.current = null;
  }, []);
  useEffect(
    () => () => {
      discard();
      sendReset.current(); // leaving: nothing keeps uploading or holding the photo
    },
    [discard],
  );

  const handlePick = useCallback(
    (o: CaptureOutcome) => {
      if (o.kind === 'cancelled') return;
      if (o.kind === 'permission_denied') return setNotice({ kind: 'info', text: o.message, settings: !o.canAskAgain });
      if (o.kind === 'permission_restricted' || o.kind === 'error') return setNotice({ kind: 'error', text: o.message, settings: false });
      discard();
      setNotice(null);
      const group = newTempGroup();
      trackPickedPhoto(group, o.photo);
      pickedGroup.current = group;
      const mine = token.current;
      setPicked(o.photo);
      setProcessing({ status: 'working' });
      setStep('preview');
      void processPickedPhoto(o.photo).then((res) => {
        if (mine !== token.current) {
          if (res.ok) res.photo.dispose();
          return;
        }
        if (res.ok) {
          processed.current = res.photo;
          setProcessing({ status: 'ready' });
        } else {
          setProcessing({ status: 'failed', message: res.message });
        }
      });
    },
    [discard],
  );

  const pick = useCallback(
    async (source: 'camera' | 'library') => {
      if (busy) return;
      setBusy(true);
      try {
        handlePick(source === 'camera' ? await takePhoto(expoPickerPort, undefined, syncServerClock) : await chooseFromLibrary(expoPickerPort));
      } finally {
        setBusy(false);
      }
    },
    [busy, handlePick],
  );

  useEffect(() => {
    let alive = true;
    void recoverPendingPhoto(expoPickerPort).then((o) => {
      if (alive && o) handlePick(o);
    });
    return () => {
      alive = false;
    };
  }, [handlePick]);

  const inFlight = send.state ? isInFlight(send.state) : false;
  usePreventRemove(inFlight, ({ repeat }) => {
    Alert.alert('Leave while sending?', 'Circles that already confirmed have your photo. A circle that is still finishing may still receive it, so check My photos afterwards. Circles that have not started will not get it.', [
      { text: 'Keep sending', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => { send.reset(); repeat(); } },
    ]);
  });

  const back = () => {
    if (step === 'preview') {
      discard();
      setPicked(null);
      setProcessing({ status: 'idle' });
      setStep('choose');
    } else if (step === 'destinations') setStep('preview');
    else router.back();
  };
  const startOver = () => {
    send.reset();
    discard();
    setPicked(null);
    setProcessing({ status: 'idle' });
    setStep('choose');
  };
  const newShot = () => {
    startOver();
    void pick('camera');
  };

  const startSend = (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>, chosen: ReadonlyMap<string, Selection>) => {
    const confirmation = needsReplaceConfirmation(rows) ? replaceConfirmation(rows) : null;
    if (confirmation) confirmAction(confirmation, () => doSend(rows, canReplaceIn, chosen)); // nothing is sent until the user agrees
    else doSend(rows, canReplaceIn, chosen);
  };
  const doSend = (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>, chosen: ReadonlyMap<string, Selection>) => {
    const photo = processed.current;
    if (!photo || !picked) return;
    // If a boundary passed while a dialog was open, the server refuses the send (section_changed): the choice is sent as made.
    setSent(chosen);
    processed.current = null; // the runner owns the processed photo from here
    send.start(
      photo,
      captureParams(picked),
      rows.map((r) => ({ circleId: r.circleId, circleName: r.name, replacePostId: r.replacePostId, canReplace: canReplaceIn.has(r.circleId), expected: chosen.get(r.circleId)?.expected ?? null })),
      normalizeCaption(caption),
    );
    pickedGroup.current?.dispose(); // the picker's camera copy is no longer needed
    pickedGroup.current = null;
    setStep('progress');
  };

  const room = service ? uploadNotice(service) : null;

  return (
    <Screen>
      <BackButton onPress={back} disabled={step === 'progress'} />
      <ThemedText type="title">{lock ? 'Replace a photo' : 'Add a photo'}</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      {room && step === 'choose' ? <Banner kind={room.kind} message={room.message} /> : null}
      {notice?.settings ? <Button label="Open Settings" variant="secondary" onPress={() => void Linking.openSettings()} /> : null}

      {step === 'choose' ? (
        <View style={styles.stack}>
          <ThemedText themeColor="textSecondary">Only photos you add to circles you choose are shared. Your friends see them when the story opens.</ThemedText>
          <Button label="Take a photo" size="lg" loading={busy} onPress={() => void pick('camera')} />
          <Button label="Choose from library" variant="secondary" disabled={busy} onPress={() => void pick('library')} />
        </View>
      ) : null}

      {step === 'preview' && picked ? (
        <PreviewStep picked={picked} processing={processing} caption={caption} onCaption={setCaption} onNext={() => setStep('destinations')} onRetry={() => void pick(picked.source)} busy={busy} />
      ) : null}

      {step === 'destinations' && picked ? <DestinationsStep picked={picked} lock={lock} processingReady={processing.status === 'ready'} onSend={startSend} onCamera={() => { setStep('choose'); void pick('camera'); }} /> : null}

      {step === 'progress' ? <ProgressStep sent={sent} onDone={() => router.back()} onStartOver={startOver} onCamera={newShot} /> : null}
    </Screen>
  );
}

function PreviewStep(props: { picked: PickedPhoto; processing: Processing; caption: string; onCaption: (s: string) => void; onNext: () => void; onRetry: () => void; busy: boolean }) {
  const { picked, processing, caption } = props;
  const error = captionError(caption);
  const count = captionLength(caption);
  return (
    <View style={styles.stack}>
      <PhotoImage uri={picked.uri} label="Your photo preview" fit="contain" style={{ width: '100%', aspectRatio: picked.width / picked.height, maxHeight: 420 }} />
      {processing.status === 'working' ? <Loading label="Getting your photo ready" /> : null}
      {processing.status === 'failed' ? <Banner message={processing.message} /> : null}
      <TextField
        label="Caption (optional)"
        value={caption}
        onChangeText={props.onCaption}
        multiline
        textAlignVertical="top"
        error={error}
        helper={`${count} of ${CAPTION_MAX_CHARS} characters`}
        maxLength={400} // UTF-16 units; the 100 code-point rule still decides validity
        style={styles.caption}
      />
      <Button label="Choose circles" size="lg" disabled={processing.status !== 'ready' || error !== null} onPress={props.onNext} />
      <Button label={picked.source === 'camera' ? 'Retake' : 'Choose another'} variant="secondary" disabled={props.busy} onPress={props.onRetry} />
    </View>
  );
}

function DestinationsStep(props: {
  picked: PickedPhoto;
  lock: { circleId: string; replacePostId: string } | null;
  processingReady: boolean;
  onSend: (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>, chosen: ReadonlyMap<string, Selection>) => void;
  onCamera: () => void;
}) {
  const tz = useViewerTimeZone();
  const circles = useMyCircles();
  const options = useSubmissionOptions();
  const mine = useMyContributions();
  const sections = useTodaySections();
  const [selected, setSelected] = useState<ReadonlyMap<string, Selection>>(new Map()); // circle -> the moment it was chosen for
  const [endedNotice, setEndedNotice] = useState(false);
  const opts = options.resource.status === 'ready' ? options.resource.data : [];
  const fetchedAt = options.resource.status === 'ready' ? options.resource.at : 0;
  const { refetch: refetchOptions } = options;
  const { refetch: refetchSections } = sections;
  const { reload } = mine;
  const refresh = useCallback(() => {
    void refetchOptions();
    void refetchSections();
    void reload();
  }, [refetchOptions, refetchSections, reload]);
  const clockNow = useSectionClock({ refreshAtMs: nextOptionBoundary(opts, fetchedAt), overdueBoundary: overdueBoundary(opts, fetchedAt) }, fetchedAt, refresh);
  // A choice whose moment ended is removed at once (adjusting state during render), with a notice until the next choice.
  const pruned = options.resource.status === 'ready' ? pruneSelection(selected, opts, Math.max(clockNow, fetchedAt)) : null;
  if (pruned && pruned.dropped.length > 0) {
    setSelected(pruned.kept);
    setEndedNotice(true);
  }

  if (circles.resource.status === 'loading' || options.resource.status === 'loading' || sections.resource.status === 'loading') return <Loading label="Checking your circles" />;
  if (circles.resource.status === 'error') return <ErrorRetry message={circles.resource.failure.message} onRetry={() => void circles.refetch()} />;
  if (options.resource.status === 'error') return <ErrorRetry message={options.resource.failure.message} onRetry={refresh} />;
  if (sections.resource.status === 'error') return <ErrorRetry message={sections.resource.failure.message} onRetry={refresh} />;

  const now = Math.max(clockNow, fetchedAt);
  const circleRefs = circles.resource.data.filter((c) => !props.lock || c.id === props.lock.circleId).map((c) => ({ id: c.id, name: c.name }));
  const sectionRows = sections.resource.data;
  const quietCircles = new Set(buildDays(sectionRows, circleRefs.map((c) => c.id), now, tz).filter((d) => d.quiet !== null).map((d) => d.circleId));
  const built = buildDestinationRows(circleRefs, opts, mine.state.items, { source: props.picked.source, capture: props.picked.capture }, now, tz, { sections: sectionRows, quietCircles });
  const lockItem = props.lock ? mine.state.items.find((m) => m.postId === props.lock?.replacePostId) : undefined;
  const rows = built.map((r) => {
    if (!props.lock || r.circleId !== props.lock.circleId) return r;
    // Replacing a chosen photo: only while the server still says it can be replaced.
    if (lockItem && !lockItem.canReplace) return { ...r, disabledReason: 'This moment has ended, so that photo can no longer be replaced.' };
    const sameMoment = !lockItem || lockItem.section === null || lockItem.section === opts.find((o) => o.circleId === r.circleId)?.currentSection;
    if (!sameMoment) return { ...r, disabledReason: 'This moment has ended, so that photo can no longer be replaced.' };
    // A used moment is expected when replacing; eligibility reasons (closed, capture time) still apply.
    return r.disabledReason === null ? { ...r, replacePostId: props.lock.replacePostId, note: 'Sending replaces the photo you chose.' } : r;
  });
  const canReplaceIn = new Set(mine.state.items.filter((m) => m.canReplace).map((m) => m.circleId));
  const chosen = rows.filter((r) => selected.has(r.circleId) && r.disabledReason === null);
  const toggle = (id: string) => {
    setEndedNotice(false);
    setSelected((s) => {
      const n = new Map(s);
      if (n.has(id)) n.delete(id);
      else n.set(id, captureSelection(opts.find((o) => o.circleId === id))); // captured now, sent unchanged
      return n;
    });
  };

  return (
    <View style={styles.stack}>
      <ThemedText type="heading">Send to</ThemedText>
      <ThemedText themeColor="textSecondary">Choose the circles that should get this photo. Nothing is chosen for you.</ThemedText>
      {endedNotice ? <Banner kind="info" message="A moment ended while you were choosing, so that choice was cleared. Check the circles and choose again." /> : null}
      {rows.map((r) => (
        <DestinationItem key={r.circleId} row={r} selected={selected.has(r.circleId) && r.disabledReason === null} onToggle={() => toggle(r.circleId)} />
      ))}
      {props.picked.source === 'library' || rows.some((r) => r.offerCamera) ? <Button label="Take a new photo with the camera" variant="secondary" onPress={props.onCamera} /> : null}
      <Button
        label={chosen.length === 0 ? 'Choose at least one circle' : `Send to ${chosen.length} ${chosen.length === 1 ? 'circle' : 'circles'}`}
        size="lg"
        disabled={chosen.length === 0 || !props.processingReady}
        onPress={() => props.onSend(chosen, canReplaceIn, selected)}
      />
    </View>
  );
}

function DestinationItem({ row, selected, onToggle }: { row: DestinationRow; selected: boolean; onToggle: () => void }) {
  const theme = useTheme();
  const disabled = row.disabledReason !== null;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={`${row.name}. ${row.quota}. ${row.disabledReason ?? row.note ?? row.deadline}`}
      disabled={disabled}
      onPress={onToggle}
      style={[styles.dest, { borderColor: selected ? theme.primary : theme.border, backgroundColor: selected ? theme.backgroundSelected : theme.backgroundElement, opacity: disabled ? 0.6 : 1 }]}>
      <View style={styles.destHead}>
        <ThemedText type="bodyStrong" style={styles.flex}>{row.name}</ThemedText>
        <ThemedText type="bodyStrong" themeColor={selected ? 'primary' : 'textSecondary'}>{selected ? '✓ Selected' : disabled ? '' : 'Tap to select'}</ThemedText>
      </View>
      {row.quota ? <ThemedText type="caption" themeColor="textSecondary">{row.quota}</ThemedText> : null}
      {row.deadline && !disabled ? <ThemedText type="caption" themeColor="textSecondary">{row.deadline}</ThemedText> : null}
      {row.note ? <ThemedText type="caption">{row.note}</ThemedText> : null}
      {row.disabledReason ? <ThemedText type="caption" themeColor="danger">{row.disabledReason}</ThemedText> : null}
    </Pressable>
  );
}

function ProgressStep({ sent, onDone, onStartOver, onCamera }: { sent: ReadonlyMap<string, Selection>; onDone: () => void; onStartOver: () => void; onCamera: () => void }) {
  const tz = useViewerTimeZone();
  const options = useSubmissionOptions();
  const { refetch } = options;
  const opts = options.resource.status === 'ready' ? options.resource.data : [];
  const fetchedAt = options.resource.status === 'ready' ? options.resource.at : 0;
  const [openedAt] = useState(() => Date.now());
  const ahead = [...sent.entries()].flatMap(([id, s]) => (s.endsAtMs === null ? [] : [deviceInstant(opts.find((o) => o.circleId === id), s.endsAtMs)])).filter((t) => t > Math.max(openedAt, fetchedAt));
  const refresh = useCallback(() => void refetch(), [refetch]);
  const now = useSectionClock({ refreshAtMs: ahead.length ? Math.min(...ahead) : null, overdueBoundary: null }, fetchedAt, refresh);
  const { send } = usePhotos();
  const mine = useMyContributions();
  const state = send.state;
  // VoiceOver ignores live regions: say the final outcome once when the send settles
  const announcement = state && isSettled(state) ? summarize(state).text : null;
  useEffect(() => {
    if (announcement && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);
  // the first successful share is the moment a notification ask makes sense (recorded once, per account, on this device)
  const { state: auth } = useAuth();
  const sharedUserId = auth.status === 'signedIn' ? auth.userId : null;
  const sentSomething = state !== null && isSettled(state) && (summarize(state).outcome === 'all_sent' || summarize(state).outcome === 'partial');
  useEffect(() => {
    if (sentSomething) successFeedback();
  }, [sentSomething]);
  useEffect(() => {
    if (sentSomething && sharedUserId) void markFirstShare(sharedUserId);
  }, [sentSomething, sharedUserId]);
  if (!state) return <Loading label="Preparing" />;
  const settled = isSettled(state);
  const summary = summarize(state);
  const replaceTarget = (c: CircleSubmission): string | null =>
    mine.state.items.filter((m) => m.circleId === c.circleId && m.canReplace && (m.section === null || m.section === (options.resource.status === 'ready' ? options.resource.data.find((o) => o.circleId === c.circleId)?.currentSection : undefined))).sort((a, b) => b.committedAtMs - a.committedAtMs)[0]?.postId ?? null;
  const camera = state.order.some((id) => state.circles[id].failure?.offerCamera);
  const momentGone = state.order.some((id) => state.circles[id].failure?.kind === 'section');
  return (
    <View style={styles.stack}>
      {state.order.map((id) => {
        const c = state.circles[id];
        const f = c.failure;
        const target = f?.offerReplace ? replaceTarget(c) : null;
        const end = sent.get(id)?.endsAtMs ?? null;
        const option = opts.find((o) => o.circleId === id);
        const nextStart = option?.nextSectionStartsAtMs ?? null;
        const serverTime = serverNow(option, Math.max(now, fetchedAt));
        const changed = f?.code === 'section_changed';
        const closed = f?.code === 'section_closed' || f?.code === 'no_open_section';
        const exhausted = f?.kind === 'limit';
        // While still sending past the boundary nothing is decided here: only the server's answer says sent or not.
        const crossed = end !== null && serverTime >= end && c.phase !== 'done' && c.phase !== 'failed';
        return (
          <Card key={id} accessibilityLabel={`${c.circleName}: ${circleStatusText(c)}`}>
            <ThemedText type="bodyStrong">{c.circleName}</ThemedText>
            <ThemedText themeColor={c.phase === 'failed' ? 'danger' : c.phase === 'done' ? 'success' : 'textSecondary'}>{c.phase === 'done' ? '✓ Sent' : c.phase === 'failed' ? (c.failure?.kind === 'unknown_outcome' ? circleStatusText(c) : `Couldn't send: ${circleStatusText(c)}`) : circleStatusText(c)}</ThemedText>
            {changed ? <ThemedText type="caption">{momentEndedText(nextStart, serverTime, tz)}</ThemedText> : null}
            {closed ? <ThemedText type="caption">{sectionClosedText(end, nextStart, serverTime, tz)}</ThemedText> : null}
            {exhausted ? <ThemedText type="caption">{nextTryText(nextStart, serverTime, tz)}</ThemedText> : null}
            {crossed ? <ThemedText type="caption">{`${sectionClosedText(end, nextStart, serverTime, tz)} We are checking with Ourviyo whether this photo arrived in time.`}</ThemedText> : null}
            {f?.retryable ? <Button label="Retry" size="sm" variant="secondary" onPress={() => send.retry(id)} /> : null}
            {target ? <Button label="Replace my latest photo here" size="sm" variant="secondary" onPress={() => { const c2 = replaceConfirmation([{ name: c.circleName, replacePostId: target }]); if (c2) confirmAction(c2, () => send.chooseReplace(id, target)); }} /> : null}
          </Card>
        );
      })}
      {settled ? <Banner kind={summary.outcome === 'all_sent' ? 'success' : summary.outcome === 'partial' ? 'info' : 'error'} message={summary.text} /> : <ThemedText themeColor="textSecondary" accessibilityLiveRegion="polite">{summary.text}</ThemedText>}
      {settled && camera ? <Button label="Take a new photo with the camera" variant="secondary" onPress={onCamera} /> : null}
      {settled && momentGone && !camera ? <Button label="Add a new photo" variant="secondary" onPress={onStartOver} /> : null}
      {settled ? <Button label="Done" size="lg" onPress={onDone} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  caption: { minHeight: 96, paddingTop: Spacing.two },
  dest: { minHeight: Layout.minTouch, borderWidth: 1.5, borderRadius: Radius.md, padding: Spacing.three, gap: Spacing.one },
  destHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1 },
});
