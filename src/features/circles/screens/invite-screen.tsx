import { useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Spacing } from '@/constants/theme';

import { createInvite, revokeInvite } from '../api.ts';
import { OptionChooser } from '../components/option-chooser';
import { OwnerFrame, type OwnerContext } from '../components/owner-frame';
import { confirmRevokeInvite } from '../confirmations.ts';
import { useInvites } from '../hooks.ts';
import { buildShareMessage, formatInviteCode } from '../invite-code.ts';
import { DEFAULT_EXPIRY_DAYS, DEFAULT_MAX_USES, daysToHours, describeInvite, EXPIRY_OPTIONS, USES_OPTIONS } from '../invite-options.ts';
import { useActionRunner } from '../use-action-runner.ts';

const EXPIRY_CHOICES = EXPIRY_OPTIONS.map((o) => ({ value: o.days, label: o.label }));
const USES_CHOICES = USES_OPTIONS.map((o) => ({ value: o.uses, label: o.label }));

export function InviteScreen({ circleId }: { circleId: string }) {
  return <OwnerFrame circleId={circleId}>{(ctx) => <InviteBody circleId={circleId} ctx={ctx} />}</OwnerFrame>;
}

function InviteBody({ circleId, ctx }: { circleId: string; ctx: OwnerContext }) {
  const router = useRouter();
  const { resource: invites, refetch } = useInvites(circleId);
  const { busy, notice, perform } = useActionRunner(refetch);
  const [days, setDays] = useState<number>(DEFAULT_EXPIRY_DAYS);
  const [uses, setUses] = useState<number>(DEFAULT_MAX_USES);
  // The code lives only in this component's state: shown once, never stored, logged or refetched.
  const [code, setCode] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  async function share(value: string) {
    setShareError(null);
    try {
      await Share.share({ message: buildShareMessage(ctx.detail.circle.name, value) });
    } catch {
      setShareError("Couldn't open the share sheet. You can read the code out loud or type it to your friend.");
    }
  }

  return (
    <>
      <BackButton onPress={() => router.back()} />
      <ThemedText type="title">Invite people</ThemedText>
      <ThemedText themeColor="textSecondary">{`Anyone with the code can join "${ctx.detail.circle.name}" until it expires or is used up.`}</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}

      {code ? (
        <Card accessibilityLabel="New invitation code">
          <ThemedText type="caption" themeColor="textSecondary">Your invitation code</ThemedText>
          <ThemedText type="code" selectable accessibilityLabel={`Invitation code ${formatInviteCode(code).split('').join(' ')}`}>
            {formatInviteCode(code)}
          </ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">This code is shown only once and cannot be shown again. Share it now.</ThemedText>
          {shareError ? <Banner message={shareError} /> : null}
          <View style={styles.row}>
            <Button label="Share" onPress={() => void share(code)} />
            <Button label="Done" variant="secondary" onPress={() => setCode(null)} />
          </View>
        </Card>
      ) : (
        <View style={styles.form}>
          <OptionChooser label="Works for" options={EXPIRY_CHOICES} value={days} onChange={setDays} disabled={busy !== null} />
          <OptionChooser label="Can be used by" options={USES_CHOICES} value={uses} onChange={setUses} disabled={busy !== null} />
          <Button
            label="Create invitation"
            size="lg"
            loading={busy === 'create'}
            disabled={busy !== null}
            onPress={() => void perform('create', () => createInvite(circleId, daysToHours(days), uses), { onSuccess: (c) => void setCode(c) })}
          />
        </View>
      )}

      <View style={styles.form}>
        <ThemedText type="heading">Invitations</ThemedText>
        {invites.status === 'loading' ? <Loading /> : null}
        {invites.status === 'error' ? <ErrorRetry message={invites.failure.message} onRetry={() => void refetch()} /> : null}
        {invites.status === 'ready' && invites.data.length === 0 ? <ThemedText themeColor="textSecondary">No invitations yet.</ThemedText> : null}
        {invites.status === 'ready'
          ? invites.data.map((inv) => {
              const status = describeInvite(inv, invites.at);
              return (
                <Card key={inv.id}>
                  <ThemedText type="bodyStrong">{status.label}</ThemedText>
                  <ThemedText type="caption" themeColor="textSecondary">{`Created ${new Date(inv.created_at).toLocaleDateString()}`}</ThemedText>
                  {status.state === 'active' ? (
                    <Button
                      label="Revoke"
                      size="sm"
                      variant="dangerQuiet"
                      loading={busy === `revoke:${inv.id}`}
                      disabled={busy !== null}
                      onPress={() => confirmRevokeInvite(() => void perform(`revoke:${inv.id}`, () => revokeInvite(inv.id), { success: 'Invitation revoked.' }))}
                    />
                  ) : null}
                </Card>
              );
            })
          : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' }, form: { gap: Spacing.three } });
