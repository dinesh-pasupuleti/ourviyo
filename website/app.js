// Detects the visitor's platform and fills the download buttons from release.json. No tracking, no storage, no external calls.
'use strict';

const APK = /^https:\/\/github\.com\/dinesh-pasupuleti\/ourviyo\/releases\/download\/android-v(\d+\.\d+\.\d+)-(\d+)\/ourviyo-\1-\2\.apk$/;
const WEB_APP = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.expo\.app\/?$/;   // the iPhone web app, a plain https address with no path or query
const byId = (id) => document.getElementById(id);

function detectPlatform() {
  const forced = new URLSearchParams(location.search).get('platform');   // ?platform=ios, for checking both layouts
  if (forced === 'android' || forced === 'ios') return forced;
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return 'other';
}

function prioritise(platform) {
  if (platform === 'other') return;
  for (const container of [byId('actions'), byId('guides')]) {
    const mine = container.querySelector(`[data-for="${platform}"]`);
    // both stay visible; the visitor's own platform only goes first
    container.prepend(mine);                                             // moved in the DOM, so reading order matches
  }
  const other = platform === 'android' ? 'ios' : 'android';   // stays visible and equally prominent; only the order changes
  byId('guides').querySelector(`[data-for="${other}"]`).open = false;
}

function setLink(button, url) {
  if (url) {
    button.href = url;
    button.removeAttribute('aria-disabled');
    button.removeAttribute('role');
  } else {
    button.removeAttribute('href');
    button.setAttribute('role', 'link');
    button.setAttribute('aria-disabled', 'true');
  }
}

function show(release) {
  const { android, ios, channel } = release;
  const match = APK.exec(android.url);
  const valid = match && match[1] === android.version && Number(match[2]) === android.build;   // the file must be this version
  const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${android.releaseDate}T00:00:00Z`));
  byId('channel').textContent = channel;
  byId('android-meta').textContent = `Android: version ${android.version} (${android.build}) · ${date} · ${Math.round(android.sizeBytes / 1e6)}\u00a0MB`;
  setLink(byId('android-button'), valid && android.published ? android.url : null);
  byId('android-button').classList.toggle('pending', Boolean(valid && !android.published));
  const note = byId('android-note');
  note.hidden = Boolean(valid && android.published);
  note.textContent = valid ? 'Not published yet.' : 'This download is temporarily unavailable.';
  byId('sha').textContent = android.sha256;
  byId('checksum').hidden = false;

  if (WEB_APP.test(ios.webAppUrl ?? '')) {
    setLink(byId('ios-button'), ios.webAppUrl);
  } else {
    byId('ios-label').textContent = 'iPhone';
    byId('ios-tag').hidden = false;
    byId('ios-meta').textContent = 'iPhone: coming soon.';
    byId('ios-soon').hidden = false;
  }
}

// Chat apps open links in a built-in browser that cannot install anything. Say so, with the right way out for this phone.
function inAppBrowser(platform) {
  const ua = navigator.userAgent;
  const named = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|TikTok|musical_ly|Twitter|LinkedInApp|MicroMessenger|Telegram/i.test(ua);
  const iosWebView = platform === 'ios' && !/Safari\//.test(ua);                    // a Safari-based browser always says Safari; a web view does not
  const iosOtherBrowser = platform === 'ios' && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  if (!(named || iosWebView || iosOtherBrowser)) return;
  const steps = byId('inapp-steps');
  const add = (text) => { const li = document.createElement('li'); li.textContent = text; steps.append(li); };
  if (platform === 'ios') {
    byId('inapp-text').textContent = iosOtherBrowser && !named ? 'On iPhone, Ourviyo installs from Safari. Please open this page in Safari.' : 'You are viewing this page inside another app (such as WhatsApp or Instagram). On iPhone, Ourviyo installs from Safari.';
    add('Tap the Share or ⋯ button of this page (or the compass icon).');
    add('Choose Open in Safari (or Open in Browser).');
    add('If you cannot find it, copy this page’s address, open Safari and paste it in.');
  } else {
    byId('inapp-text').textContent = 'You are viewing this page inside another app (such as WhatsApp or Instagram). The download works from Chrome or your usual browser.';
    add('Tap the ⋮ or ⋯ menu of this page.');
    add('Choose Open in Chrome (or Open in Browser).');
    add('Then tap Download for Android.');
  }
  byId('inapp').hidden = false;
}

setLink(byId('android-button'), null);
setLink(byId('ios-button'), null);
const platform = detectPlatform();
prioritise(platform);
inAppBrowser(platform);
fetch('release.json', { cache: 'no-cache' })
  .then((response) => (response.ok ? response.json() : Promise.reject(new Error('unavailable'))))
  .then(show)
  .catch(() => {
    byId('android-meta').textContent = 'Release details could not be loaded. Please refresh.';
  });
