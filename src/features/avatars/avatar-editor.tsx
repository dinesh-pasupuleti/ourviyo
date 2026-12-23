import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback, successFeedback } from '@/lib/haptics';

import { removeAvatar, saveBuiltinAvatar, uploadAvatar } from './api.ts';
import { BUILTINS } from './builtin.ts';
import { AvatarCrop } from './crop-view';
import { parseAvatarPath, type CropRect } from './model.ts';
import { pickAvatarSource, type PickResult } from './pick.ts';
import { prepareAvatar } from './pipeline.ts';
import { setKnownAvatar } from './store.ts';

type Mode = 'menu' | 'builtin' | 'crop';
type Notice = { kind: 'error' | 'success'; text: string } | null;

/**
 * Change the profile picture: take a photo, choose from the gallery (both go through the round crop), pick one of 20 built-in pictures, or go back to
 * initials. Nothing is shown as saved until the server has confirmed it; the new picture then appears everywhere at once.
 */
export function AvatarEditor({ userId, name, currentPath: initialPath, onClose }: { userId: string; name: string; currentPath: string | null; onClose: () => void }) {
  const theme = useTheme();
  const [path, setPath] = useState<string | null>(initialPath);   // follows what the server confirmed, so the options stay right after a change
  const [mode, setMode] = useState<Mode>('menu');
  const [photo, setPhoto] = useState<{ uri: string; width: number; height: number } | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const current = parseAvatarPath(path);
  const hasPicture = current.kind !== 'initials';

  const finish = (text: string) => {
    successFeedback();
    setNotice({ kind: 'success', text });
    setMode('menu');
    setPhoto(null);
  };
  const pick = async (source: 'camera' | 'library') => {
    if (busy) return;
    setNotice(null);
    const r: PickResult = await pickAvatarSource(source);
    if (r.kind === 'photo') {
      setPhoto(r);
      setMode('crop');
    } else if (r.kind === 'error') setNotice({ kind: 'error', text: r.message });
  };
  const confirmCrop = async (rect: CropRect) => {
    if (!photo || busy) return;
    setBusy(true);
    setNotice(null);
    const prepared = await prepareAvatar(photo, rect);
    if (!prepared.ok) {
      setBusy(false);
      setNotice({ kind: 'error', text: prepared.message });
      setMode('menu');
      return;
    }
    const saved = await uploadAvatar(prepared.bytes);
    prepared.dispose();
    setBusy(false);
    if (!saved.ok) {
      setNotice({ kind: 'error', text: saved.failure.message });
      setMode('menu');
      return;
    }
    if (saved.value) {
      setPath(saved.value);
      setKnownAvatar(userId, parseAvatarPath(saved.value));
    }
    finish('Profile picture updated.');
  };
  const saveBuiltin = async () => {
    if (chosen === null || busy) return;
    setBusy(true);
    setNotice(null);
    const r = await saveBuiltinAvatar(chosen);
    setBusy(false);
    if (!r.ok) return setNotice({ kind: 'error', text: r.failure.message });
    setPath(`builtin:${chosen}`);
    setKnownAvatar(userId, { kind: 'builtin', id: chosen });
    finish('Profile picture updated.');
  };
  const switchToInitials = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const r = await removeAvatar();
    setBusy(false);
    if (!r.ok) return setNotice({ kind: 'error', text: r.failure.message });
    setPath(null);
    setKnownAvatar(userId, { kind: 'initials' });
    finish('Using your initials.');
  };

  if (mode === 'crop' && photo) return <AvatarCrop photo={photo} busy={busy} onConfirm={(rect) => void confirmCrop(rect)} onCancel={() => { setPhoto(null); setMode('menu'); }} />;

  if (mode === 'builtin') {
    return (
      <View style={styles.wrap}>
        <ThemedText type="title">Choose an avatar</ThemedText>
        {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
        <View style={styles.grid} accessibilityRole="radiogroup">
          {BUILTINS.map((b) => {
            const on = chosen === b.id;
            return (
              <PressableScale key={b.id} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={b.label} onPress={() => { selectionFeedback(); setChosen(b.id); }}
                style={[styles.cell, { backgroundColor: b.bg, borderColor: on ? theme.primary : 'transparent' }]}>
                <ThemedText style={styles.glyph}>{b.glyph}</ThemedText>
              </PressableScale>
            );
          })}
        </View>
        <Button label="Use this avatar" onPress={() => void saveBuiltin()} disabled={chosen === null} loading={busy} />
        <Button label="Back" variant="ghost" onPress={() => { setMode('menu'); setNotice(null); }} disabled={busy} />
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <ThemedText type="title">Profile picture</ThemedText>
      <Avatar name={name} seed={userId} size={112} />
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      <ThemedText type="caption" themeColor="textSecondary" style={styles.center}>Only people in your circles can see it. You can change or remove it any time.</ThemedText>
      <View style={styles.stack}>
        <Button label="Take a photo" onPress={() => void pick('camera')} loading={busy} />
        <Button label="Choose from gallery" variant="secondary" onPress={() => void pick('library')} disabled={busy} />
        <Button label="Choose an avatar" variant="secondary" onPress={() => { setNotice(null); setMode('builtin'); }} disabled={busy} />
        {hasPicture ? <Button label="Use my initials instead" variant="ghost" onPress={() => void switchToInitials()} disabled={busy} /> : null}
      </View>
      <Button label="Done" variant="ghost" onPress={onClose} disabled={busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.three, alignItems: 'center' },
  stack: { alignSelf: 'stretch', gap: Spacing.two },
  center: { textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.two },
  cell: { width: 62, height: 62, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center', borderWidth: 3 },
  glyph: { fontSize: 32, lineHeight: 42, textAlign: 'center' },
});
