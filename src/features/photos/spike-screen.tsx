import { Image } from 'expo-image';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';

import { parseExifCaptureTime } from './capture-time.ts';
import { validateImageBytes, type ImageCheck } from './image-validate.ts';
import { fitDisplay, fitThumb, LEAN } from './lean-profile.ts';

/**
 * DEV-ONLY compatibility spike (Stage 4A). It processes ONE photo entirely on the device and shows what actually happened.
 * Nothing is uploaded, nothing is stored, and no value from the photo is logged. Use only photos you are happy to look at.
 */
type Row = { label: string; value: string };

async function readBytes(uri: string): Promise<Uint8Array> {
  const res = await fetch(uri);
  return new Uint8Array(await res.arrayBuffer());
}
const kb = (n: number): string => `${(n / 1024).toFixed(1)} KB`;
const verdict = (c: ImageCheck): string => (c.ok ? `OK ${c.format} ${c.width}x${c.height}, ${kb(c.bytes)}` : `REFUSED: ${c.reason}`);

async function encode(uri: string, size: { width: number; height: number }, format: ImageManipulator.SaveFormat, quality: number, cap: number) {
  const ctx = ImageManipulator.ImageManipulator.manipulate(uri, { maxWidth: cap, maxHeight: cap });
  ctx.resize({ width: size.width, height: size.height });
  const ref = await ctx.renderAsync();
  const out = await ref.saveAsync({ format, compress: quality });
  ctx.release();
  return out;
}

export function PhotoSpikeScreen() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [shown, setShown] = useState<{ display: string; thumb: string } | null>(null);
  const [needsSettings, setNeedsSettings] = useState(false);

  async function run(source: 'camera' | 'library') {
    if (busy) return;
    setBusy(true);
    setError(null);
    setRows([]);
    setShown(null);
    setNeedsSettings(false);
    try {
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          setNeedsSettings(!perm.canAskAgain);
          setError(perm.canAskAgain ? 'Camera permission was not granted.' : 'Camera access is off. You can turn it on in Settings.');
          return;
        }
      }
      const picked =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: false, quality: 1, exif: true })
          : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: false, quality: 1, exif: true });
      if (picked.canceled || !picked.assets[0]) return;
      const a = picked.assets[0];
      const t0 = Date.now();
      const exif: Record<string, unknown> | null = a.exif ?? null;
      const exifKeys = exif ? Object.keys(exif) : [];
      const capture = parseExifCaptureTime(exif);
      const inputBytes = a.fileSize ?? 0;
      const target = fitDisplay({ width: a.width, height: a.height });

      const tDisplay0 = Date.now();
      const display = await encode(a.uri, target, ImageManipulator.SaveFormat.WEBP, LEAN.displayQualities[0], LEAN.displayLongEdge);
      const displayMs = Date.now() - tDisplay0;
      const dBytes = await readBytes(display.uri);
      const dCheck = validateImageBytes(dBytes);
      const thumb = await encode(display.uri, fitThumb({ width: display.width, height: display.height }), ImageManipulator.SaveFormat.WEBP, LEAN.thumbQualities[0], LEAN.thumbLongEdge);
      const tBytes = await readBytes(thumb.uri);
      const tCheck = validateImageBytes(tBytes);
      const jpegDisplay = await encode(a.uri, target, ImageManipulator.SaveFormat.JPEG, 0.7, LEAN.displayLongEdge);
      const jBytes = await readBytes(jpegDisplay.uri);
      const jCheck = validateImageBytes(jBytes);

      const wantedWebp = dCheck.ok ? dCheck.format === 'webp' : false;
      setRows([
        { label: 'Source', value: source },
        { label: 'Picker reported', value: `${a.width}x${a.height}, ${a.mimeType ?? 'no mime type'}, ${a.fileName?.split('.').pop()?.toLowerCase() ?? 'no extension'}, ${inputBytes ? kb(inputBytes) : 'size unknown'}` },
        { label: 'Input metadata keys present', value: exifKeys.length ? `${exifKeys.length} keys (nested: ${Object.values(exif ?? {}).some((v) => typeof v === 'object' && v !== null) ? 'yes' : 'no'})` : 'none' },
        { label: 'Capture time parsed', value: capture.kind === 'instant' ? `exact instant ${capture.iso}` : capture.kind === 'local' ? `local wall clock ${capture.local} (no offset)` : capture.kind === 'invalid' ? `invalid: ${capture.reason}` : 'missing' },
        { label: 'WebP requested: bytes are really', value: dCheck.ok ? dCheck.format.toUpperCase() : 'unrecognized' },
        { label: 'Display (target 1080x1440 box, q0.65)', value: `${verdict(dCheck)} in ${displayMs} ms; planned ${target.width}x${target.height}` },
        { label: 'Thumbnail (360 px, q0.60)', value: verdict(tCheck) },
        { label: 'JPEG q0.70 comparison', value: verdict(jCheck) },
        { label: 'Verdict', value: wantedWebp && tCheck.ok && tCheck.format === 'webp' ? 'WebP encoding WORKS on this device; no metadata found in the output' : 'WebP NOT confirmed. Report this screen to Claude: the JPEG fallback may be required' },
        { label: 'Total processing time', value: `${Date.now() - t0} ms` },
      ]);
      setShown({ display: display.uri, thumb: thumb.uri });
    } catch (e) {
      setError(e instanceof Error ? e.message.slice(0, 200) : 'Something went wrong while processing the photo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <BackButton onPress={() => router.back()} disabled={busy} />
      <ThemedText type="title">Photo spike (dev only)</ThemedText>
      <ThemedText themeColor="textSecondary">Processes one photo on this phone and shows the real result. Nothing is uploaded or saved.</ThemedText>
      {error ? <Banner message={error} /> : null}
      {needsSettings ? <Button label="Open Settings" variant="secondary" onPress={() => void Linking.openSettings()} /> : null}
      <Button label="Choose from library" size="lg" loading={busy} onPress={() => void run('library')} />
      <Button label="Take a photo" variant="secondary" disabled={busy} onPress={() => void run('camera')} />
      {rows.map((r) => (
        <View key={r.label} style={styles.row}>
          <ThemedText type="caption" themeColor="textSecondary">{r.label}</ThemedText>
          <ThemedText selectable>{r.value}</ThemedText>
        </View>
      ))}
      {shown ? (
        <View style={styles.images}>
          <Image source={{ uri: shown.display }} style={styles.display} contentFit="contain" accessibilityLabel="Processed display image" />
          <Image source={{ uri: shown.thumb }} style={styles.thumb} contentFit="contain" accessibilityLabel="Processed thumbnail" />
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { gap: 2 },
  images: { gap: 12, alignItems: 'flex-start' },
  display: { width: '100%', aspectRatio: 3 / 4 },
  thumb: { width: 120, height: 120 },
});
