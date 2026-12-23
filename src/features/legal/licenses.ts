// The third-party notices shown in the app. The data is generated at build time from what is actually distributed
// (scripts/licenses/generate.mjs); this file only checks its shape and groups it for display.
export type LicenseEntry = { name: string; version: string; license: string; url: string; text: string };

/** Turns the generated data into entries, or throws if it is malformed (a broken generate step must not ship an empty page). */
export function parseLicenses(data: unknown): LicenseEntry[] {
  if (typeof data !== 'object' || data === null) throw new Error('licenses: not an object');
  const { packages, texts } = data as { packages?: unknown; texts?: unknown };
  if (!Array.isArray(packages) || !Array.isArray(texts) || packages.length === 0) throw new Error('licenses: no packages');
  if (!texts.every((t): t is string => typeof t === 'string' && t.length > 0)) throw new Error('licenses: bad text');
  return packages.map((raw): LicenseEntry => {
    const p = raw as Record<string, unknown>;
    const text = typeof p.text === 'number' ? texts[p.text] : undefined;
    if (typeof p.name !== 'string' || typeof p.version !== 'string' || typeof p.license !== 'string' || typeof p.url !== 'string' || typeof text !== 'string') {
      throw new Error('licenses: bad entry');
    }
    return { name: p.name, version: p.version, license: p.license, url: p.url, text };
  });
}

/**
 * For display only: license files are hard-wrapped at about 80 columns, which reads raggedly on a phone. Joins the wrapped lines of
 * plain paragraphs. Texts with indented structure (the Apache License) are left exactly as they are. The shipped text files are never reflowed.
 */
export function reflow(text: string): string {
  if (/^[ \t]{2,}\S/m.test(text)) return text;
  return text.replace(/([^\n])\n(?=[^\n])/g, '$1 ');
}

/** Case-insensitive match on name or license; an empty query matches everything. */
export function filterLicenses(entries: LicenseEntry[], query: string): LicenseEntry[] {
  const q = query.trim().toLowerCase();
  return q === '' ? entries : entries.filter((e) => e.name.toLowerCase().includes(q) || e.license.toLowerCase().includes(q));
}
