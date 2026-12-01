import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';

import { cancelOwnershipTransfer, cancelPendingLimit, deleteCircle, removeMember, renameCircle, requestOwnershipTransfer, setPhotoLimit } from '../api.ts';
import { CIRCLE_NAME_MAX, validateCircleName } from '../circle-name.ts';
import { MemberRow } from '../components/member-row';
import { OptionChooser } from '../components/option-chooser';
import { OwnerFrame, type OwnerContext } from '../components/owner-frame';
import { confirmCancelTransfer, confirmDeleteCircle, confirmRemove, confirmRequestTransfer } from '../confirmations.ts';
import { describeLimits, formatShareDate, photoLimitLabel } from '../limit-text.ts';
import { otherMembers } from '../members.ts';
import { transferView } from '../transfer.ts';
import { PHOTO_LIMIT_CHOICES } from '../types.ts';
import { useActionRunner } from '../use-action-runner.ts';

const LIMIT_OPTIONS = PHOTO_LIMIT_CHOICES.map((n) => ({ value: n, label: String(n) }));

export function CircleSettingsScreen({ circleId }: { circleId: string }) {
  return <OwnerFrame circleId={circleId}>{(ctx) => <SettingsBody circleId={circleId} ctx={ctx} />}</OwnerFrame>;
}

function SettingsBody({ circleId, ctx }: { circleId: string; ctx: OwnerContext }) {
  const router = useRouter();
  const { circle, members, transfer } = ctx.detail;
  const { busy, notice, perform } = useActionRunner(ctx.refetch);
  const [name, setName] = useState(circle.name);
  const [touched, setTouched] = useState(false);
  const [limit, setLimit] = useState<number>(circle.pendingLimit?.photo_limit ?? circle.currentPhotoLimit);
  const lock = busy !== null;
  const nameError = touched ? validateCircleName(name) : null;
  const nameChanged = name.trim() !== circle.name;
  const others = otherMembers(members, ctx.me);
  const view = transferView(transfer, ctx.at);
  const effectiveLimit = circle.pendingLimit?.photo_limit ?? circle.currentPhotoLimit;

  return (
    <>
      <BackButton onPress={() => router.back()} />
      <ThemedText type="title">Circle settings</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}

      <Card>
        <ThemedText type="heading">Name</ThemedText>
        <TextField label="Circle name" value={name} onChangeText={setName} onBlur={() => setTouched(true)} error={nameError} maxLength={CIRCLE_NAME_MAX + 20} editable={!lock} autoCapitalize="words" />
        <Button
          label="Save name"
          size="sm"
          loading={busy === 'rename'}
          disabled={lock || !nameChanged || validateCircleName(name) !== null}
          onPress={() => void perform('rename', () => renameCircle(circleId, name), { success: 'Circle renamed.' })}
        />
      </Card>

      <Card>
        <ThemedText type="heading">Photos a day</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">{`Each person can share up to this many photos a day. Now: ${describeLimits(circle.currentPhotoLimit, circle.pendingLimit)}.`}</ThemedText>
        {circle.pendingLimit ? (
          <Banner kind="info" message={`Scheduled: ${photoLimitLabel(circle.pendingLimit.photo_limit)} from ${formatShareDate(circle.pendingLimit.effective_from_date)}.`} />
        ) : null}
        <OptionChooser label="Photos a day" options={LIMIT_OPTIONS} value={limit} onChange={setLimit} disabled={lock} />
        <Button
          label="Change photo limit"
          size="sm"
          loading={busy === 'limit'}
          disabled={lock || limit === effectiveLimit}
          onPress={() =>
            void perform('limit', () => setPhotoLimit(circleId, limit), {
              onSuccess: (date) => ({ kind: 'success', text: `Applies from ${formatShareDate(date)}; days already started keep their limit.` }),
            })
          }
        />
        {circle.pendingLimit ? (
          <Button
            label="Cancel scheduled change"
            size="sm"
            variant="secondary"
            loading={busy === 'cancel-limit'}
            disabled={lock}
            onPress={() => void perform('cancel-limit', () => cancelPendingLimit(circleId), { onSuccess: () => ({ kind: 'success', text: 'Scheduled change cancelled.' }) })}
          />
        ) : null}
      </Card>

      <Card>
        <ThemedText type="heading">Hand over ownership</ThemedText>
        {view.kind === 'outgoing' ? (
          <>
            <ThemedText themeColor="textSecondary">{`Waiting for ${view.toName} to accept. You stay the owner until they do; this request ${view.expires}.`}</ThemedText>
            <Button
              label="Cancel request"
              size="sm"
              variant="dangerQuiet"
              loading={busy === 'cancel-transfer'}
              disabled={lock}
              onPress={() => confirmCancelTransfer(view.toName, () => void perform('cancel-transfer', () => cancelOwnershipTransfer(circleId), { success: 'Ownership request cancelled.' }))}
            />
          </>
        ) : others.length === 0 ? (
          <ThemedText themeColor="textSecondary">Invite someone to the circle first. Ownership can only go to a current member who accepts.</ThemedText>
        ) : (
          <>
            <ThemedText type="caption" themeColor="textSecondary">Choose a member. They must accept before anything changes, and you stay the owner until they do.</ThemedText>
            {others.map((m) => (
              <MemberRow key={m.user_id} member={m} isMe={false}>
                <Button
                  label="Ask"
                  size="sm"
                  variant="secondary"
                  accessibilityLabel={`Ask ${m.display_name} to become owner`}
                  loading={busy === `transfer:${m.user_id}`}
                  disabled={lock}
                  onPress={() =>
                    confirmRequestTransfer(m.display_name, circle.name, () =>
                      void perform(`transfer:${m.user_id}`, () => requestOwnershipTransfer(circleId, m.user_id), { success: `Request sent to ${m.display_name}.` }),
                    )
                  }
                />
              </MemberRow>
            ))}
          </>
        )}
      </Card>

      {others.length > 0 ? (
        <Card>
          <ThemedText type="heading">Remove a member</ThemedText>
          {others.map((m) => (
            <MemberRow key={m.user_id} member={m} isMe={false}>
              <Button
                label="Remove"
                size="sm"
                variant="dangerQuiet"
                accessibilityLabel={`Remove ${m.display_name}`}
                loading={busy === `remove:${m.user_id}`}
                disabled={lock}
                onPress={() => confirmRemove(m.display_name, () => void perform(`remove:${m.user_id}`, () => removeMember(circleId, m.user_id), { success: `${m.display_name} was removed.` }))}
              />
            </MemberRow>
          ))}
        </Card>
      ) : null}

      <Card tone="danger">
        <ThemedText type="heading" themeColor="danger">Delete circle</ThemedText>
        <ThemedText>Deleting removes this circle and its photos for everyone, straight away. This cannot be undone.</ThemedText>
        <View style={styles.gap}>
          <Button
            label="Delete circle"
            variant="danger"
            loading={busy === 'delete'}
            disabled={lock}
            onPress={() => confirmDeleteCircle(circle.name, () => void perform('delete', () => deleteCircle(circleId, circle.name), { leaving: true, onSuccess: () => router.replace('/') }))}
          />
        </View>
      </Card>
    </>
  );
}

const styles = StyleSheet.create({ gap: { marginTop: Spacing.two } });
