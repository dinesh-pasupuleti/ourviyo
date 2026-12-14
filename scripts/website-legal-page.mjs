const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** @param {import('../src/features/legal/content.ts').LegalDoc} doc */
export function legalPage(doc) {
  const sections = doc.sections.map((s) => [`    <h2>${escape(s.heading)}</h2>`, ...s.body.map((p) => `    <p>${escape(p)}</p>`)].join('\n')).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(doc.title)} · Ourviyo</title>
  <meta name="robots" content="noindex, nofollow">
  <meta name="color-scheme" content="light dark">
  <link rel="icon" href="favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="doc">
    <p><a href="index.html">← Ourviyo</a></p>
    <h1>${escape(doc.title)}</h1>
    <p class="hint">Last updated: ${escape(doc.updated)}</p>
${sections}
  </main>
  <footer><p><a href="support.html">Support</a> · <a href="privacy.html">Privacy policy</a> · <a href="terms.html">Terms of use</a></p></footer>
</body>
</html>
`;
}
