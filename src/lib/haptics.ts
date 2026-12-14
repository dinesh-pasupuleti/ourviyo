/**
 * Light touch feedback. Loaded only when the installed app actually contains the native module (an older build that receives a
 * newer JavaScript bundle must not crash), and never allowed to fail an action.
 */
import { requireOptionalNativeModule } from 'expo';

type Haptics = typeof import('expo-haptics');
let loaded: Haptics | null | undefined;

function load(): Haptics | null {
  // required only when present, so a plain import cannot be used here
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (loaded === undefined) loaded = requireOptionalNativeModule('ExpoHaptics') ? (require('expo-haptics') as Haptics) : null;
  return loaded;
}

function play(run: (h: Haptics) => Promise<void>): void {
  const h = load();
  if (h) void run(h).catch(() => undefined);
}

/** A main action was pressed. */
export const tapFeedback = () => play((h) => h.impactAsync(h.ImpactFeedbackStyle.Light));
/** A choice or mode changed. */
export const selectionFeedback = () => play((h) => h.selectionAsync());
/** Something the person waited for worked. */
export const successFeedback = () => play((h) => h.notificationAsync(h.NotificationFeedbackType.Success));
