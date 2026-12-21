import { getCalendars } from 'expo-localization';

import { pickDetectedTimeZone } from './timezones.ts';

/** The device's current IANA zone, or null when it cannot be read or is not a zone name we support. Read again whenever the app comes forward. */
export function deviceZone(): string | null {
  try {
    return pickDetectedTimeZone(getCalendars()[0]?.timeZone);
  } catch {
    return null;
  }
}
