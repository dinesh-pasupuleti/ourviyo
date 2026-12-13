// The report reasons the database accepts (migration 28), with their on-screen labels.
export const REPORT_REASONS = [
  { value: 'sexual', label: 'Nudity or sexual content' },
  { value: 'violence', label: 'Violence or dangerous acts' },
  { value: 'harassment', label: 'Bullying or harassment' },
  { value: 'privacy', label: 'Shows someone without their consent' },
  { value: 'other', label: 'Something else' },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]['value'];

export type BlockedMember = { userId: string; displayName: string };

export function parseBlockedRows(raw: unknown): BlockedMember[] {
  if (!Array.isArray(raw)) return [];
  const out: BlockedMember[] = [];
  for (const row of raw) {
    if (typeof row !== 'object' || row === null) continue;
    const { user_id: id, display_name: name } = row as Record<string, unknown>;
    if (typeof id === 'string' && id.length > 0) out.push({ userId: id, displayName: typeof name === 'string' && name ? name.slice(0, 80) : 'Member' });
  }
  return out;
}
