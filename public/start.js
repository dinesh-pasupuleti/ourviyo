// Loads the app, and only in a top-level window: inside anybody's frame nothing of it is fetched or mounted (clickjacking).
// _headers also sends frame-ancestors 'none'; this holds even where headers are not applied.
(() => {
  if (window.top !== window.self) return;
  const sources = (document.currentScript?.dataset.app ?? '').split(' ').filter(Boolean);
  for (const src of sources) {
    const script = document.createElement('script');
    script.src = src;
    script.async = false; // keep document order
    document.body.append(script);
  }
})();
