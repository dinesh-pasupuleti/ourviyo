import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';

import { blockMember, reportPhoto } from './api.ts';
import { confirmBlock } from './confirmations.ts';
import { REPORT_REASONS } from './reasons.ts';
import { useBlockChange } from './use-block-change.ts';

/** Report this photo or block its author. Shown only for other people's photos. `onDone` reloads what the viewer may see. */
export function PhotoActions({ postId, authorId, authorName, onDone }: { postId: string; authorId: string; authorName: string; onDone: (message: string) => void }) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runBlockChange = useBlockChange();

  async function run(call: () => ReturnType<typeof blockMember>, message: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await call();
    setBusy(false);
    if (res.ok) {
      setChoosing(false);
      onDone(message);
    } else setError(res.failure.message);
  }

  return (
    <View style={styles.box}>
      {error ? <Banner kind="error" message={error} /> : null}
      {choosing ? (
        <>
          <ThemedText type="caption" themeColor="textSecondary">Why are you reporting this photo? It will be hidden from you.</ThemedText>
          {REPORT_REASONS.map((r) => (
            <Button key={r.value} label={r.label} size="sm" variant="secondary" disabled={busy} onPress={() => void run(() => reportPhoto(postId, r.value), 'Thank you. The photo is now hidden from you.')} />
          ))}
          <Button label="Cancel" size="sm" variant="ghost" disabled={busy} onPress={() => setChoosing(false)} />
        </>
      ) : (
        <View style={styles.row}>
          <Button label="Report photo" size="sm" variant="ghost" disabled={busy} onPress={() => setChoosing(true)} />
          <Button label={`Block ${authorName}`} size="sm" variant="ghost" loading={busy} onPress={() => confirmBlock(authorName, () => void run(() => runBlockChange(() => blockMember(authorId)), `${authorName} is blocked.`))} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: Spacing.two }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two } });
