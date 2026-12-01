import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';

import { redeemInvite } from '../api.ts';
import { formatInviteCode, isCompleteInviteCode, normalizeInviteCode, parseInviteLink } from '../invite-code.ts';
import { mapRedeemStatus, type RedeemOutcome } from '../redeem-status.ts';

type Result = { outcome: RedeemOutcome; circleId: string | null };

/** The code is kept in component state only. An invite link prefills the field; joining always needs the button. */
export function JoinCircleScreen() {
  const router = useRouter();
  const url = Linking.useLinkingURL();
  const [seenUrl, setSeenUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  if (url !== seenUrl) {
    setSeenUrl(url);
    const fromLink = parseInviteLink(url);
    if (fromLink) setCode(formatInviteCode(fromLink));
  }

  async function join() {
    if (inFlight.current || !isCompleteInviteCode(code)) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    setResult(null);
    const res = await redeemInvite(normalizeInviteCode(code));
    inFlight.current = false;
    setBusy(false);
    if (!res.ok) return setFailure(res.failure.message);
    const outcome = mapRedeemStatus(res.value.status);
    if (outcome.kind === 'joined' && res.value.circleId) {
      setCode('');
      router.replace(`/circles/${res.value.circleId}`);
    } else setResult({ outcome, circleId: res.value.circleId });
  }

  return (
    <Screen>
      <BackButton onPress={() => router.back()} disabled={busy} />
      <ThemedText type="title">Join with a code</ThemedText>
      <ThemedText themeColor="textSecondary">Ask the circle owner for an invitation, then paste or type the code here.</ThemedText>
      {failure ? <Banner message={failure} /> : null}
      {result ? <Banner kind={result.outcome.kind === 'already_member' ? 'info' : 'error'} message={result.outcome.message} /> : null}
      <TextField
        label="Invitation code"
        value={code}
        onChangeText={(v) => {
          setCode(formatInviteCode(parseInviteLink(v) ?? v));
          setResult(null);
          setFailure(null);
        }}
        helper="Letters and numbers; dashes and spaces are fine."
        autoCapitalize="characters"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        editable={!busy}
        returnKeyType="go"
        onSubmitEditing={() => void join()}
      />
      <Button label="Join circle" size="lg" loading={busy} disabled={!isCompleteInviteCode(code)} onPress={() => void join()} />
      {result?.outcome.kind === 'already_member' && result.circleId ? <Button label="Open circle" variant="secondary" onPress={() => router.replace(`/circles/${result.circleId}`)} /> : null}
    </Screen>
  );
}
