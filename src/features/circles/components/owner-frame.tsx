import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';

import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry, Loading } from '@/components/ui/status-views';

import { useCircleDetail, useMyId } from '../hooks.ts';
import type { CircleDetail } from '../types.ts';

export type OwnerContext = { detail: CircleDetail; refetch: () => Promise<void>; at: number; me: string };

/**
 * Owner-only screens re-read the circle on every visit and render only if the server says you are its owner.
 * Anything else (member, former member, deleted circle) gets a friendly "not available" state.
 */
export function OwnerFrame({ circleId, children }: { circleId: string; children: (ctx: OwnerContext) => ReactNode }) {
  const router = useRouter();
  const me = useMyId();
  const { resource, refetch } = useCircleDetail(circleId);
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  if (resource.status === 'loading') return <Screen><Loading /></Screen>;
  if (resource.status === 'error') {
    return (
      <Screen>
        <BackButton onPress={back} />
        <ErrorRetry message={resource.failure.message} onRetry={() => void refetch()} />
      </Screen>
    );
  }
  const detail = resource.data;
  if (!detail || detail.circle.ownerId !== me) {
    return (
      <Screen centered>
        <EmptyState title="Not available" body={detail ? 'Only the circle owner can use this page.' : "This circle isn't available. It may have been deleted, or you may no longer have access."}>
          <Button label="Back to my circles" onPress={() => router.replace('/')} />
        </EmptyState>
      </Screen>
    );
  }
  return <Screen>{children({ detail, refetch, at: resource.at, me })}</Screen>;
}
