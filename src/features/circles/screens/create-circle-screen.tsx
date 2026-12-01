import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';

import { createCircle } from '../api.ts';
import { OptionChooser } from '../components/option-chooser';
import { CIRCLE_NAME_MAX, validateCircleName } from '../circle-name.ts';
import { photoLimitLabel } from '../limit-text.ts';
import { DEFAULT_PHOTO_LIMIT, PHOTO_LIMIT_CHOICES } from '../types.ts';

const LIMIT_OPTIONS = PHOTO_LIMIT_CHOICES.map((n) => ({ value: n, label: String(n) }));

export function CreateCircleScreen() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [limit, setLimit] = useState<number>(DEFAULT_PHOTO_LIMIT);
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const nameError = touched ? validateCircleName(name) : null;

  async function submit() {
    if (inFlight.current) return;
    setTouched(true);
    if (validateCircleName(name)) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const res = await createCircle(name, limit);
    inFlight.current = false;
    setBusy(false);
    if (res.ok) router.replace(`/circles/${res.value}`);
    else setFailure(res.failure.message);
  }

  return (
    <Screen>
      <BackButton onPress={() => router.back()} disabled={busy} />
      <ThemedText type="title">Create a circle</ThemedText>
      {failure ? <Banner message={failure} /> : null}
      <TextField
        label="Circle name"
        value={name}
        onChangeText={(v) => setName(v)}
        onBlur={() => setTouched(true)}
        error={nameError}
        helper={`Up to ${CIRCLE_NAME_MAX} characters. Only members will see it.`}
        maxLength={CIRCLE_NAME_MAX + 20}
        editable={!busy}
        autoCapitalize="words"
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
      />
      <View style={styles.block}>
        <OptionChooser label="Photos a day" options={LIMIT_OPTIONS} value={limit} onChange={setLimit} disabled={busy} />
        <ThemedText type="caption" themeColor="textSecondary">
          Each person can share up to this many photos a day. You chose {photoLimitLabel(limit)}; the owner can change it later.
        </ThemedText>
      </View>
      <Button label="Create circle" size="lg" loading={busy} onPress={() => void submit()} />
    </Screen>
  );
}
const styles = StyleSheet.create({ block: { gap: Spacing.two } });
