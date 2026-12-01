import { useCallback } from 'react';

import { useAuth } from '../auth/provider';
import { fetchCircleDetail, fetchIncomingTransfers, fetchInvites, fetchMyCircles } from './api.ts';
import { useResource } from './use-resource.ts';

/** The signed-in user's id for display decisions (owner or not). The server never trusts it. */
export function useMyId(): string {
  const { state } = useAuth();
  return state.status === 'signedIn' ? state.userId : '';
}

export function useMyCircles() {
  const me = useMyId();
  return useResource(useCallback(() => fetchMyCircles(me), [me]));
}
export function useCircleDetail(circleId: string) {
  const me = useMyId();
  return useResource(useCallback(() => fetchCircleDetail(me, circleId), [me, circleId]));
}
export function useIncomingTransfers() {
  return useResource(fetchIncomingTransfers);
}
export function useInvites(circleId: string) {
  return useResource(useCallback(() => fetchInvites(circleId), [circleId]));
}
