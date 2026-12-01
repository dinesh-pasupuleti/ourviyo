import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Spacing } from '@/constants/theme';

import { joinedLabel, roleLabel } from '../members.ts';
import type { Member } from '../types.ts';

export function MemberRow({ member, isMe, children }: { member: Member; isMe: boolean; children?: ReactNode }) {
  const name = member.display_name || 'Member';
  return (
    <View accessible accessibilityLabel={`${name}${isMe ? ', you' : ''}, ${roleLabel(member.role)}, ${joinedLabel(member.joined_at)}`} style={styles.row}>
      <Avatar name={name} seed={member.user_id} />
      <View style={styles.text}>
        <ThemedText type="bodyStrong" numberOfLines={1}>
          {name}
          {isMe ? ' (you)' : ''}
        </ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">
          {roleLabel(member.role)} · {joinedLabel(member.joined_at)}
        </ThemedText>
      </View>
      {children}
    </View>
  );
}
const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 48 }, text: { flex: 1 } });
