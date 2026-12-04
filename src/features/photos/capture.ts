import { SESSION_MAX_DRIFT_MS, cameraCapture, selectCameraInstant, systemCaptureClock, type CaptureClock } from './camera-time.ts';
import { parseExifCaptureTime, type CaptureTime } from './capture-time.ts';
import type { CaptureParams } from './submission-runner.ts';
import type { TempGroup } from './temp-files.ts';

/**
 * Thin, typed wrappers around the system picker (expo-image-picker). The picker itself is injected (see capture-expo.ts),
 * so permission, cancellation and recovery mapping is unit-tested with fakes.
 *
 * EXIF is requested ONLY so the capture time can be read (DateTimeOriginal and OffsetTimeOriginal); the exif object is
 * parsed and dropped immediately, never stored, returned or logged.
 * Library photos: no permission is needed for the system picker; the original capture time is sent as recorded.
 * Camera photos: permission is requested just in time; the shot's time is fixed as the camera returns (camera-time.ts),
 * so it stays with the section it was taken in however long choosing circles or retrying takes.
 */
export type PickedPhoto = {
  source: 'camera' | 'library';
  uri: string;
  width: number;
  height: number;
  /** Camera: always an instant on the SERVER clock, fixed at capture. Library: the original EXIF time. */
  capture: CaptureTime;
  /** True when the photo came back through Android's pending-result recovery (treated as a library photo). */
  recovered: boolean;
};

export type CaptureOutcome =
  | { kind: 'photo'; photo: PickedPhoto }
  | { kind: 'cancelled' }
  | { kind: 'permission_denied'; canAskAgain: boolean; message: string }
  | { kind: 'permission_restricted'; message: string }
  | { kind: 'error'; message: string };

export type PortPermission = { granted: boolean; canAskAgain: boolean; status: string };
export type PortAsset = { uri: string; width: number; height: number; exif?: Record<string, unknown> | null; type?: string | null };
export type PortResult = { canceled: true } | { canceled: false; assets: readonly PortAsset[] };
export type PortPending = PortResult | { code: string; message: string } | null;
export type PickerPort = {
  requestCameraPermission(): Promise<PortPermission>;
  /** Launches the system camera (images only, no editing, exif on for the capture time). */
  launchCamera(): Promise<PortResult>;
  /** Launches the system library picker (images only, single selection, exif on). */
  launchLibrary(): Promise<PortResult>;
  /** Android only: result lost when the system killed the activity; null elsewhere or when nothing is pending. */
  getPending(): Promise<PortPending>;
  openSettings(): Promise<void>;
};

export const CAPTURE_MESSAGES = {
  clockUnknown: "We couldn't check the time with Ourviyo. Check your connection (and that a circle day is open for you), then take the photo again.",
  denied: 'Camera access is off. You can choose a photo from your library instead.',
  deniedSettings: 'Camera access is off for Ourviyo. You can turn it on in Settings, or choose a photo from your library.',
  restricted: 'The camera is restricted on this phone, so Ourviyo cannot use it. You can choose a photo from your library instead.',
  unreadable: "We couldn't read that photo. Please try another one.",
  failed: 'Something went wrong. Please try again.',
} as const;

const err = (message: string): CaptureOutcome => ({ kind: 'error', message });

function fromResult(result: PortResult, source: 'camera' | 'library', recovered: boolean, captureOf: (exif: CaptureTime) => CaptureTime = (exif) => exif): CaptureOutcome {
  if (result.canceled) return { kind: 'cancelled' };
  const asset = result.assets[0];
  if (!asset) return { kind: 'cancelled' };
  if (asset.type !== undefined && asset.type !== null && asset.type !== 'image') return err(CAPTURE_MESSAGES.unreadable);
  if (typeof asset.uri !== 'string' || asset.uri === '' || !(asset.width > 0) || !(asset.height > 0)) return err(CAPTURE_MESSAGES.unreadable);
  // Only the capture time is read; the exif object goes out of scope here (never stored or logged).
  const capture = captureOf(parseExifCaptureTime(asset.exif ?? null));
  return { kind: 'photo', photo: { source, uri: asset.uri, width: asset.width, height: asset.height, capture, recovered } };
}

/** Asks the server for its clock (any answer carrying server_now); failures are tolerated here and judged afterwards. */
export type ClockSync = () => Promise<void>;

export async function takePhoto(port: PickerPort, clock: CaptureClock = systemCaptureClock, sync: ClockSync = async () => {}): Promise<CaptureOutcome> {
  try {
    const perm = await port.requestCameraPermission();
    if (!perm.granted) {
      if (perm.status === 'restricted') return { kind: 'permission_restricted', message: CAPTURE_MESSAGES.restricted };
      return { kind: 'permission_denied', canAskAgain: perm.canAskAgain, message: perm.canAskAgain ? CAPTURE_MESSAGES.denied : CAPTURE_MESSAGES.deniedSettings };
    }
    // learn the server clock BEFORE the camera opens when we do not have a fresh one
    if (clock.serverOffsetMs() === null) await sync().catch(() => {});
    const openedAtMs = clock.now(); // immediately around the camera: a permission dialog is not part of the session
    const openedMono = clock.mono?.();
    const result = await port.launchCamera();
    const returnedAtMs = clock.now();
    const returnedMono = clock.mono?.();
    if (result.canceled) return { kind: 'cancelled' };
    // the device clock changed while the camera was open: the opening time and any offset no longer describe the same clock
    if (openedMono !== undefined && returnedMono !== undefined && Math.abs(returnedAtMs - openedAtMs - (returnedMono - openedMono)) > SESSION_MAX_DRIFT_MS) {
      return err(CAPTURE_MESSAGES.clockUnknown);
    }
    // a long camera session, or a device clock changed meanwhile, makes the offset stale: ask again, and never guess
    if (clock.serverOffsetMs() === null) await sync().catch(() => {});
    const offsetMs = clock.serverOffsetMs();
    if (offsetMs === null) return err(CAPTURE_MESSAGES.clockUnknown);
    return fromResult(result, 'camera', false, (exif) => cameraCapture(exif, { openedAtMs, returnedAtMs }, clock, offsetMs));
  } catch {
    return err(CAPTURE_MESSAGES.failed);
  }
}

export async function chooseFromLibrary(port: PickerPort): Promise<CaptureOutcome> {
  try {
    return fromResult(await port.launchLibrary(), 'library', false);
  } catch {
    return err(CAPTURE_MESSAGES.failed);
  }
}

/**
 * Android: if the system killed the app while the picker was open, the selection can be recovered once at launch.
 * The picker does not say which one was used, so the result is treated as a library photo (stricter server rules, no clock
 * correction). The camera's opening time died with the app, so only the photo's own EXIF time counts: without one that is
 * readable and not in the future the capture time is missing, and the photo is refused for strict sections.
 * Returns null when nothing is pending.
 */
export async function recoverPendingPhoto(port: PickerPort, clock: CaptureClock = systemCaptureClock): Promise<CaptureOutcome | null> {
  try {
    const pending = await port.getPending();
    if (pending === null) return null;
    if ('code' in pending) return err(CAPTURE_MESSAGES.failed);
    if (pending.canceled) return null;
    return fromResult(pending, 'library', true, (exif) => recoveredCapture(exif, clock));
  } catch {
    return null;
  }
}

function recoveredCapture(exif: CaptureTime, clock: CaptureClock): CaptureTime {
  if (exif.kind === 'invalid') return exif;
  return selectCameraInstant(exif, null, clock.now(), clock.deviceOffsetMinutes) === null ? { kind: 'missing' } : exif;
}

/** What begin_submission is told about a photo. Built once per send and reused unchanged for every circle and retry. */
export function captureParams(photo: Pick<PickedPhoto, 'source' | 'capture'>): CaptureParams {
  const c = photo.capture;
  return {
    source: photo.source,
    ...(c.kind === 'instant' || c.kind === 'local' ? { local: c.local } : {}),
    ...(c.kind === 'instant' ? { offsetMinutes: c.offsetMinutes } : {}),
  };
}

export function openAppSettings(port: PickerPort): Promise<void> {
  return port.openSettings().catch(() => undefined);
}

/**
 * Registers the picker's file for cleanup. Camera captures and the picker's own cache copy of a library pick (inside the
 * cache `ImagePicker/` directory) are app-owned and deleted when the group is disposed; a uri anywhere else is the user's
 * original and is never deleted (see TempGroup.addPicked).
 */
export function trackPickedPhoto(group: TempGroup, photo: PickedPhoto): void {
  group.addPicked(photo.uri, photo.source);
}
