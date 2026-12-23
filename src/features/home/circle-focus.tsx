import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback } from '@/lib/haptics';

import { useResource } from '../circles/use-resource.ts';
import { localDateIn } from '../photos/eligibility.ts';
import { useSubmissionOptions, useViewerTimeZone } from '../photos/hooks';
import { fetchParticipation } from './api.ts';
import { CaptureCard } from './capture-card';
import { FriendUniverse } from './friend-universe';

type Circle = { id: string; name: string };

/** Today in one circle: what you can do (capture, with progress and time) and what your friends are doing (Friend Universe). With several circles, chips switch between them. */
export function CircleFocus({ circles }: { circles: readonly Circle[] }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const tz = useViewerTimeZone();
  const [picked, setPicked] = useState<string | null>(null);
  const circle = circles.find((c) => c.id === picked) ?? circles[0];
  const options = useSubmissionOptions();
  const opts = options.resource.status === 'ready' ? options.resource.data : [];
  const option = circle ? opts.find((o) => o.circleId === circle.id) : undefined;
  const [loadedAt] = useState(() => Date.now());
  const localDate = option?.localDate ?? localDateIn(loadedAt, tz) ?? new Date(loadedAt).toISOString().slice(0, 10);
  if (!circle) return null;
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.duration(360)} style={styles.stack}>
      {circles.length > 1 ? <ThemedText type="caption" themeColor="textSecondary">Showing today for:</ThemedText> : null}
      {circles.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="tablist">
          {circles.map((c) => {
            const on = c.id === circle.id;
            return (
              <Pressable key={c.id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${c.name}${on ? ', showing' : ''}`} onPress={() => { selectionFeedback(); setPicked(c.id); }}
                style={[styles.chip, { backgroundColor: on ? theme.primary : theme.backgroundElement, borderColor: on ? theme.primary : theme.border }]}>
                <ThemedText type="bodyStrong" style={{ color: on ? theme.onPrimary : theme.text }} numberOfLines={1}>{c.name}</ThemedText>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      <CaptureCard option={option} loading={options.resource.status === 'loading'} tz={tz} localDate={localDate} circleName={circle.name} />
      <Participation key={`${circle.id}:${localDate}`} circleId={circle.id} circleName={circle.name} localDate={localDate} />
    </Animated.View>
  );
}

function Participation({ circleId, circleName, localDate }: { circleId: string; circleName: string; localDate: string }) {
  const { resource, refetch } = useResource(() => fetchParticipation(circleId, localDate));
  const seen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (seen.current) void refetch();   // back on Home: look again (the first look is the load itself)
      seen.current = true;
    }, [refetch]),
  );
  return <FriendUniverse circleName={circleName} data={resource.status === 'ready' ? resource.data : null} loading={resource.status === 'loading'} failed={resource.status === 'error'} onRetry={() => void refetch()} />;
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  chips: { gap: Spacing.two, paddingVertical: 2, paddingRight: Spacing.three },
  chip: { minHeight: 44, maxWidth: 220, paddingHorizontal: Spacing.three, borderRadius: Radius.pill, borderWidth: 1, justifyContent: 'center' },
});
