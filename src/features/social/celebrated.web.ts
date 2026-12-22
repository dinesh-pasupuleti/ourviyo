const key = (circleId: string) => `ourviyo.streak.${circleId.replace(/[^a-zA-Z0-9]/g, '')}`;

export async function readCelebrated(circleId: string): Promise<number> {
  try {
    const v = Number(window.localStorage.getItem(key(circleId)));
    return Number.isInteger(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}
export async function writeCelebrated(circleId: string, milestone: number): Promise<void> {
  try {
    window.localStorage.setItem(key(circleId), String(milestone));
  } catch {
    // a celebration may repeat; nothing else depends on it
  }
}
