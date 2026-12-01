import type { Database } from '@/types/database.types';

type Tables = Database['public']['Tables'];
type Fns = Database['public']['Functions'];

export type PendingLimit = { photo_limit: number; effective_from_date: string };

export type CircleSummary = {
  id: string;
  name: string;
  ownerId: string;
  currentPhotoLimit: number;
  frozenThroughDate: string | null;
  createdAt: string;
  memberCount: number;
  pendingLimit: PendingLimit | null;
};

export type Member = Fns['get_circle_members']['Returns'][number];
export type TransferRequest = Fns['get_circle_transfer_request']['Returns'][number];
export type IncomingTransfer = Fns['get_incoming_transfer_requests']['Returns'][number];
export type DeletionStatus = Fns['get_deletion_status']['Returns'][number];

/** Everything shown on the circle screen. `transfer` is the single pending ownership request, if any. */
export type CircleDetail = { circle: CircleSummary; members: Member[]; transfer: TransferRequest | null };

/** Invitation metadata. The secret hash is never selected. */
export type Invite = Pick<Tables['circle_invites']['Row'], 'id' | 'circle_id' | 'created_by' | 'expires_at' | 'max_uses' | 'used_count' | 'revoked_at' | 'created_at'>;

export type AcceptOutcome = 'accepted' | 'expired' | 'stale';
export const MEMBER_CAP = 20;
export const PHOTO_LIMIT_CHOICES = [1, 4, 6] as const;
export const DEFAULT_PHOTO_LIMIT = 4;
