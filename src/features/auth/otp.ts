export const OTP_LENGTH = 6; // approved 2026-12-01 (hosted setting must match)
export const RESEND_COOLDOWN_SECONDS = 60; // operational default; hosted min interval is the authority

/** Keep digits only and cap the length (paste, autofill, hardware keyboards). */
export function sanitizeOtp(raw: string, length: number = OTP_LENGTH): string {
  return raw.replace(/\D/g, '').slice(0, length);
}
export function isCompleteOtp(code: string, length: number = OTP_LENGTH): boolean {
  return new RegExp(`^\\d{${length}}$`).test(code);
}
