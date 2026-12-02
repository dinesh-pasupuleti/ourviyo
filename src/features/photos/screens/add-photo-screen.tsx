import { usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native';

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
import { chooseFromLibrary, recoverPendingPhoto, takePhoto, trackPickedPhoto, type CaptureOutcome, type PickedPhoto } from '../capture.ts';
import { expoPickerPort } from '../capture-expo.ts';
import { confirmAction } from '../../circles/confirmations.ts';
import { buildDestinationRows, needsReplaceConfirmation, replaceConfirmation, type DestinationRow } from '../destinations.ts';
import { useMyCircles, useMyContributions, useSubmissionOptions, useViewerTimeZone } from '../hooks.ts';
import { CAPTION_MAX_CHARS, captionError, captionLength, normalizeCaption } from '../lean-profile.ts';
import type { ProcessedPhoto } from '../processing.ts';
import { processPickedPhoto } from '../processing-expo.ts';
import { usePhotos } from '../provider.tsx';
import { circleStatusText, isInFlight, isSettled, summarize, type CircleSubmission } from '../submission-machine.ts';
import { newTempGroup, type TempGroup } from '../temp-files.ts';

type Step = 'choose' | 'preview' | 'destinations' | 'progress';
type Processing = { status: 'idle' } | { status: 'working' } | { status: 'ready' } | { status: 'failed'; message: string };
type Notice = { kind: 'error' | 'info'; text: string; settings: boolean };

/**
 * One route, four steps: choose -> preview (caption) -> destinations -> progress. The photo is processed once while the
 * user types. Nothing is preselected. When opened from My photos with a replacement target, only that circle is offered.
 */
export function AddPhotoScreen() {
  const router = useRouter();
  const { send, replaceIntent } = usePhotos();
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
        handlePick(source === 'camera' ? await takePhoto(expoPickerPort) : await chooseFromLibrary(expoPickerPort));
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

  const startSend = (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>) => {
    const confirmation = needsReplaceConfirmation(rows) ? replaceConfirmation(rows) : null;
    if (confirmation) confirmAction(confirmation, () => doSend(rows, canReplaceIn)); // nothing is sent until the user agrees
    else doSend(rows, canReplaceIn);
  };
  const doSend = (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>) => {
    const photo = processed.current;
    if (!photo || !picked) return;
    processed.current = null; // the runner owns the processed photo from here
    const c = picked.capture;
    send.start(
      photo,
      picked.source === 'camera'
        ? { source: 'camera' }
        : { source: 'library', ...(c.kind === 'instant' || c.kind === 'local' ? { local: c.local } : {}), ...(c.kind === 'instant' ? { offsetMinutes: c.offsetMinutes } : {}) },
      rows.map((r) => ({ circleId: r.circleId, circleName: r.name, replacePostId: r.replacePostId, canReplace: canReplaceIn.has(r.circleId) })),
      normalizeCaption(caption),
    );
    pickedGroup.current?.dispose(); // the picker's camera copy is no longer needed
    pickedGroup.current = null;
    setStep('progress');
  };

  return (
    <Screen>
      <BackButton onPress={back} disabled={step === 'progress'} />
      <ThemedText type="title">{lock ? 'Replace a photo' : 'Add a photo'}</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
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

      {step === 'progress' ? <ProgressStep onDone={() => router.back()} onStartOver={startOver} /> : null}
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
  onSend: (rows: DestinationRow[], canReplaceIn: ReadonlySet<string>) => void;
  onCamera: () => void;
}) {
  const tz = useViewerTimeZone();
  const circles = useMyCircles();
  const options = useSubmissionOptions();
  const mine = useMyContributions();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  if (circles.resource.status === 'loading' || options.resource.status === 'loading') return <Loading label="Checking your circles" />;
  if (circles.resource.status === 'error') return <ErrorRetry message={circles.resource.failure.message} onRetry={() => void circles.refetch()} />;
  if (options.resource.status === 'error') return <ErrorRetry message={options.resource.failure.message} onRetry={() => void options.refetch()} />;

  const now = options.resource.at;
  const circleRefs = circles.resource.data.filter((c) => !props.lock || c.id === props.lock.circleId).map((c) => ({ id: c.id, name: c.name }));
  const built = buildDestinationRows(circleRefs, options.resource.data, mine.state.items, { source: props.picked.source, capture: props.picked.capture }, now, tz);
  const rows = built.map((r) => (props.lock && r.circleId === props.lock.circleId && r.disabledReason === null ? { ...r, replacePostId: props.lock.replacePostId, note: 'Sending replaces the photo you chose.' } : r));
  const canReplaceIn = new Set(mine.state.items.filter((m) => m.canReplace).map((m) => m.circleId));
  const chosen = rows.filter((r) => selected.has(r.circleId) && r.disabledReason === null);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <View style={styles.stack}>
      <ThemedText type="heading">Send to</ThemedText>
      <ThemedText themeColor="textSecondary">Choose the circles that should get this photo. Nothing is chosen for you.</ThemedText>
      {rows.map((r) => (
        <DestinationItem key={r.circleId} row={r} selected={selected.has(r.circleId)} onToggle={() => toggle(r.circleId)} />
      ))}
      {rows.some((r) => r.offerCamera) ? <Button label="Take a new photo with the camera" variant="secondary" onPress={props.onCamera} /> : null}
      <Button
        label={chosen.length === 0 ? 'Choose at least one circle' : `Send to ${chosen.length} ${chosen.length === 1 ? 'circle' : 'circles'}`}
        size="lg"
        disabled={chosen.length === 0 || !props.processingReady}
        onPress={() => props.onSend(chosen, canReplaceIn)}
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

function ProgressStep({ onDone, onStartOver }: { onDone: () => void; onStartOver: () => void }) {
  const { send } = usePhotos();
  const mine = useMyContributions();
  const state = send.state;
  if (!state) return <Loading label="Preparing" />;
  const settled = isSettled(state);
  const summary = summarize(state);
  const replaceTarget = (c: CircleSubmission): string | null =>
    mine.state.items.filter((m) => m.circleId === c.circleId && m.canReplace).sort((a, b) => b.committedAtMs - a.committedAtMs)[0]?.postId ?? null;
  const camera = state.order.some((id) => state.circles[id].failure?.offerCamera);
  return (
    <View style={styles.stack}>
      {state.order.map((id) => {
        const c = state.circles[id];
        const f = c.failure;
        const target = f?.offerReplace ? replaceTarget(c) : null;
        return (
          <Card key={id} accessibilityLabel={`${c.circleName}: ${circleStatusText(c)}`}>
            <ThemedText type="bodyStrong">{c.circleName}</ThemedText>
            <ThemedText themeColor={c.phase === 'failed' ? 'danger' : c.phase === 'done' ? 'success' : 'textSecondary'}>{c.phase === 'done' ? '✓ Sent' : c.phase === 'failed' ? `Couldn't send: ${circleStatusText(c)}` : circleStatusText(c)}</ThemedText>
            {f?.retryable ? <Button label="Retry" size="sm" variant="secondary" onPress={() => send.retry(id)} /> : null}
            {target ? <Button label="Replace my latest photo here" size="sm" variant="secondary" onPress={() => { const c2 = replaceConfirmation([{ name: c.circleName, replacePostId: target }]); if (c2) confirmAction(c2, () => send.chooseReplace(id, target)); }} /> : null}
          </Card>
        );
      })}
      {settled ? <Banner kind={summary.outcome === 'all_sent' ? 'success' : summary.outcome === 'partial' ? 'info' : 'error'} message={summary.text} /> : <ThemedText themeColor="textSecondary" accessibilityLiveRegion="polite">{summary.text}</ThemedText>}
      {settled && camera ? <Button label="Take a photo with the camera instead" variant="secondary" onPress={onStartOver} /> : null}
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
