/** Shapes the photo screens use (parsed from server rows at the boundary in api.ts). */
export type SubmissionOption = {
  circleId: string;
  localDate: string;
  hasWindow: boolean;
  opensAtMs: number;
  closesAtMs: number;
  photoLimit: number;
  used: number;
  remaining: number;
};

export type Contribution = {
  postId: string;
  circleId: string;
  circleName: string;
  localDate: string;
  slot: number;
  caption: string | null;
  capturedAtMs: number | null;
  committedAtMs: number;
  width: number;
  height: number;
  canRemove: boolean;
  canReplace: boolean;
};

export type ContributionCursor = { beforeDate: string; beforeCommitted: string; beforeId: string };
export type ContributionPage = { items: Contribution[]; next: ContributionCursor | null };
