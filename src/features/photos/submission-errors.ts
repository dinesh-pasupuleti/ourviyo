/**
 * Server error codes the submission RPCs can raise (begin_submission, commit_submission, get_submission_state) and what
 * each means for the user. A single typed table: the unit tests assert every code has a message and that every code raised
 * by the capture-eligibility migration is listed.
 */
export type FailureKind =
  | 'capture_time'
  | 'deadline'
  | 'capacity'
  | 'not_member'
  | 'circle_gone'
  | 'rate_limited'
  | 'expired'
  | 'conflict'
  | 'invalid'
  | 'already_sent'
  | 'sign_in'
  | 'server'
  | 'network'
  | 'upload_denied'
  | 'upload_rejected'
  | 'unknown_outcome'
  | 'abandoned'
  | 'section'
  | 'limit'
  | 'start_over'
  | 'removed';

export type Stage = 'begin' | 'upload' | 'commit' | 'reconcile';
export type Resume = 'begin' | 'upload' | 'commit' | 'reconcile';

export type CodeInfo = {
  kind: FailureKind;
  message: string;
  retryable: boolean;
  /** Retry needs a NEW request id (the old request can no longer succeed as it is). */
  restart?: boolean;
  /** The user should be offered the camera instead. */
  offerCamera?: boolean;
  /** Retry must re-upload both files (the server could not find them). */
  resetUploads?: boolean;
  /** Overrides the stage the retry resumes from. */
  resume?: Resume;
};

const CAMERA = 'Take a new photo with the camera instead.';

/** A photo whose section is over: the one sentence used before sending (picker) and for the server's refusals. */
export const SECTION_ENDED_MESSAGE = 'This moment belongs to a section that has ended. Take a new photo to share in your current section.';

/** remove_submission also raises section_closed, where nothing is being sent; null keeps the table's wording. */
export function removalMessage(code: string): string | null {
  return code === 'section_closed' ? "This moment has ended, so that photo can't be taken back. You can still delete it permanently." : null;
}

export const SERVER_ERROR_TABLE = {
  // capture time (begin_submission; library photos, and camera photos in strict windows)
  capture_time_missing: { kind: 'capture_time', message: `This photo has no capture time, so we can't tell if it was taken today. ${CAMERA}`, retryable: false, offerCamera: true },
  capture_time_invalid: { kind: 'capture_time', message: `We couldn't read when this photo was taken. ${CAMERA}`, retryable: false, offerCamera: true },
  capture_time_ambiguous: { kind: 'capture_time', message: `We couldn't tell exactly when this photo was taken, because the clocks changed around then. ${CAMERA}`, retryable: false, offerCamera: true },
  capture_outside_window: { kind: 'capture_time', message: `This photo wasn't taken within today's window for this circle. Only photos taken today can be added from your library. ${CAMERA}`, retryable: false, offerCamera: true },
  capture_in_future: { kind: 'capture_time', message: "This photo's time is in the future. Check your phone's date and time, or take a new photo with the camera.", retryable: false, offerCamera: true },
  invalid_capture_source: { kind: 'invalid', message: 'Something went wrong with this photo. Please start again.', retryable: false },
  // strict time sections
  section_changed: { kind: 'section', message: SECTION_ENDED_MESSAGE, retryable: false, offerCamera: true },
  no_open_section: { kind: 'section', message: "There isn't an open moment in this circle right now, so this photo was not shared.", retryable: false },
  section_closed: { kind: 'section', message: SECTION_ENDED_MESSAGE, retryable: false, offerCamera: true },
  section_already_used: { kind: 'capacity', message: "You've already shared your photo for this moment in this circle.", retryable: false },
  section_in_progress: { kind: 'conflict', message: 'A photo is waiting to finish for this moment. It expires after about 30 minutes. Tap retry later; we will check first so nothing is sent twice.', retryable: true, resume: 'reconcile' },
  section_attempts_exhausted: { kind: 'limit', message: "You've used all the tries for this moment, including photos you removed or replaced, so this photo was not shared. Wait for the next moment.", retryable: false },
  capture_outside_section: { kind: 'capture_time', message: SECTION_ENDED_MESSAGE, retryable: false, offerCamera: true },
  // windows and deadlines
  no_open_window: { kind: 'deadline', message: "Photos can't be added to this circle right now, so this photo was not shared.", retryable: false },
  window_closed: { kind: 'deadline', message: 'The deadline for this circle has passed, so this photo could not be added.', retryable: false },
  // capacity and replacement
  daily_limit_reached: { kind: 'capacity', message: "You've already added all your photos for today in this circle.", retryable: false },
  user_storage_full: { kind: 'capacity', message: "You've reached your photo storage limit. Delete some older photos in My photos, then try again.", retryable: false },
  storage_full: { kind: 'capacity', message: 'Ourviyo has no room for new photos right now. Please contact support.', retryable: false },
  uploads_paused: { kind: 'capacity', message: 'New photos are paused for now. Please try again later.', retryable: false },
  maintenance: { kind: 'capacity', message: 'Ourviyo is being maintained. Please try again later.', retryable: false },
  replacement_target_gone: { kind: 'conflict', message: 'The photo you wanted to replace is no longer there.', retryable: false },
  replacement_in_progress: { kind: 'conflict', message: 'Another replacement is already in progress for this photo. Try again in a moment.', retryable: true },
  // membership, circle and account
  not_authorized: { kind: 'not_member', message: "You're no longer a member of this circle, so this photo was not added.", retryable: false },
  not_found: { kind: 'circle_gone', message: 'This circle is no longer available.', retryable: false },
  not_authenticated: { kind: 'sign_in', message: 'Please sign in again to send this photo.', retryable: false },
  not_onboarded: { kind: 'invalid', message: 'Finish setting up your profile first.', retryable: false },
  // pending post lifecycle
  pending_expired: { kind: 'expired', message: 'This upload took too long. Tap retry to start it again.', retryable: true, restart: true },
  not_pending: { kind: 'removed', message: "This photo is no longer waiting to be sent. If you removed or deleted it, it stays removed. Add the photo again from the start if you want to send it.", retryable: false },
  objects_missing: { kind: 'server', message: "Your photo didn't finish uploading. Tap retry to upload it again.", retryable: true, resetUploads: true, resume: 'upload' },
  idempotency_conflict: { kind: 'conflict', message: 'This send got mixed up with an earlier attempt. Tap retry to start it again.', retryable: true, restart: true },
  already_committed: { kind: 'already_sent', message: 'A photo was already sent for this request.', retryable: false },
  // input validation
  invalid_request: { kind: 'invalid', message: 'Something went wrong with this photo. Please start again.', retryable: false },
  invalid_dimensions: { kind: 'invalid', message: "This photo's size isn't allowed. Try another one.", retryable: false },
  invalid_caption: { kind: 'invalid', message: "This caption can't be used. Please shorten or change it.", retryable: false },
  // limits and server trouble
  rate_limited: { kind: 'rate_limited', message: 'Too many attempts in a short time. Please wait a minute and try again.', retryable: true },
  freeze_inputs_missing: { kind: 'server', message: 'Ourviyo is having trouble right now. Please try again in a moment.', retryable: true },
  config_missing: { kind: 'server', message: 'Ourviyo is having trouble right now. Please try again in a moment.', retryable: true },
} as const satisfies Record<string, CodeInfo>;

export type ServerErrorCode = keyof typeof SERVER_ERROR_TABLE;
export const SERVER_ERROR_CODES = Object.keys(SERVER_ERROR_TABLE) as ServerErrorCode[];

export function isServerErrorCode(code: string): code is ServerErrorCode {
  return Object.prototype.hasOwnProperty.call(SERVER_ERROR_TABLE, code);
}

export const UNKNOWN_CODE_INFO: CodeInfo = { kind: 'server', message: 'Something went wrong. Please try again.', retryable: true };

export function infoForCode(code: string): CodeInfo {
  return isServerErrorCode(code) ? SERVER_ERROR_TABLE[code] : UNKNOWN_CODE_INFO;
}
