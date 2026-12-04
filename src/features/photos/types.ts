/** Shapes the photo screens use (parsed from server rows at the boundary in api.ts). */
import type { ClockAnchor } from './server-clock.ts';

export type SubmissionOption = ClockAnchor & {
  circleId: string;
  localDate: string;
  hasWindow: boolean;
  opensAtMs: number;
  closesAtMs: number;
  photoLimit: number;
  used: number;
  remaining: number;
  /** Strict sections: null for a legacy whole-day window. */
  sectionCount: number | null;
  /** The ACTIVE section now, or null when none is open (quiet period, between days, no window). */
  currentSection: number | null;
  sectionStartsAtMs: number | null;
  sectionEndsAtMs: number | null;
  /** Strict: the active section exists and is still unused. Legacy: capacity remains. */
  sectionAvailable: boolean;
  nextSectionStartsAtMs: number | null;
};

export type Contribution = {
  postId: string;
  circleId: string;
  circleName: string;
  localDate: string;
  slot: number | null;
  /** The moment (section) this photo belongs to; null for photos from legacy whole-day windows. */
  section: number | null;
  caption: string | null;
  capturedAtMs: number | null;
  committedAtMs: number;
  width: number;
  height: number;
  /** True only while the photo's ORIGINAL section is still open (legacy: the day window). */
  canRemove: boolean;
  canReplace: boolean;
};

export type ContributionCursor = { beforeDate: string; beforeCommitted: string; beforeId: string };
export type ContributionPage = { items: Contribution[]; next: ContributionCursor | null };
