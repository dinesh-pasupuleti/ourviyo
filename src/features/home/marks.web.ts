import { readCelebrated, writeCelebrated } from '../social/celebrated.ts';

const key = (kind: string, circleId: string) => `ourviyo.celebrate.${kind}.${circleId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function readMark(kind: 'photos' | 'anniversary' | 'streak', circleId: string): Promise<number> {
  if (kind === 'streak') return readCelebrated(circleId);
  try {
    const v = Number(window.localStorage.getItem(key(kind, circleId)));
    return Number.isInteger(v) && v > 0 ? v : 0;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
export async function writeMark(kind: 'photos' | 'anniversary' | 'streak', circleId: string, value: number): Promise<void> {
  if (kind === 'streak') return writeCelebrated(circleId, value);
  try {
    window.localStorage.setItem(key(kind, circleId), String(value));
  } catch {
    // may celebrate once more
  }
}
