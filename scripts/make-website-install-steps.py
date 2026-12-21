# Generates website/install-1.svg .. install-6.svg: labelled illustrations of the iPhone install steps (not screenshots). Usage: python3 -I scripts/make-website-install-steps.py website
import sys
out = sys.argv[1]
P, PD, ACC = '#B4492B', '#8F3820', '#E8A33D'
def icon(x, y, s):
    k = s / 1024
    return (f'<g transform="translate({x} {y}) scale({k})"><rect width="1024" height="1024" rx="230" fill="#FBF6EF"/>'
            f'<circle cx="512" cy="512" r="343" fill="none" stroke="{P}" stroke-width="72"/>'
            f'<clipPath id="c{x}{y}"><rect width="1024" height="614"/></clipPath><g clip-path="url(#c{x}{y})"><path d="M358.5 614a153.5 153.5 0 0 1 307 0z" fill="{ACC}"/></g>'
            f'<rect x="307" y="614" width="410" height="13" fill="{P}"/></g>')
def hl(x, y, w, h, r=14):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="none" stroke="{P}" stroke-width="5"/><rect x="{x-6}" y="{y-6}" width="{w+12}" height="{h+12}" rx="{r+6}" fill="none" stroke="{P}" stroke-opacity=".28" stroke-width="5"/>'
def arrow(x1, y1, x2, y2):
    return (f'<defs><marker id="a" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="{P}"/></marker></defs>'
            f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{P}" stroke-width="6" stroke-linecap="round" marker-end="url(#a)"/>')
def label(x, y, w, text):
    w = int(len(text) * 9.2 + 40); x = 180 - w // 2   # sized to the text, centred in the phone
    return f'<rect x="{x}" y="{y}" width="{w}" height="34" rx="17" fill="{P}"/><text x="{x+w/2}" y="{y+23}" text-anchor="middle" font-size="17" font-weight="700" fill="#fff">{text}</text>'
def phone(body, title, alt):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 700" role="img" aria-label="{alt}" font-family="-apple-system,system-ui,Segoe UI,Roboto,sans-serif">'
            f'<title>{title}</title>'
            '<rect x="10" y="6" width="340" height="660" rx="52" fill="#1d1a18"/><rect x="18" y="14" width="324" height="644" rx="44" fill="#fff"/>'
            '<rect x="132" y="24" width="96" height="26" rx="13" fill="#1d1a18"/>'
            '<text x="52" y="44" font-size="14" font-weight="600" fill="#1d1a18">9:41</text>'
            '<rect x="288" y="32" width="26" height="11" rx="3" fill="none" stroke="#1d1a18" stroke-opacity=".5"/><rect x="290" y="34" width="19" height="7" rx="1.5" fill="#1d1a18"/>'
            + body +
            '<text x="180" y="690" text-anchor="middle" font-size="13" fill="#6B5D53">Illustration, not a real screenshot</text></svg>\n')
def page(): # the site inside Safari
    return ('<rect x="18" y="60" width="324" height="520" fill="#FBF6EF"/>' + icon(140, 150, 80) +
            '<text x="180" y="270" text-anchor="middle" font-size="26" font-weight="700" fill="#2A211C" font-family="ui-serif,Georgia,serif">Ourviyo</text>'
            '<text x="180" y="300" text-anchor="middle" font-size="15" fill="#6B5D53">Your day together,</text><text x="180" y="320" text-anchor="middle" font-size="15" fill="#6B5D53">revealed at 8 AM.</text>'
            f'<rect x="70" y="360" width="220" height="48" rx="24" fill="{P}"/><text x="180" y="391" text-anchor="middle" font-size="17" font-weight="600" fill="#fff">Sign in</text>')
def bar(share=False, url=True):
    s = ('<rect x="18" y="580" width="324" height="78" fill="#f4f1ee"/>'
         '<rect x="38" y="590" width="284" height="36" rx="18" fill="#e4dfda"/>'
         '<text x="180" y="613" text-anchor="middle" font-size="15" fill="#2A211C">ourviyo.expo.app</text>'
         '<g fill="none" stroke="#4a4540" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">'
         '<path d="M62 645l-9 -8 9 -8"/><path d="M110 629l9 8 -9 8"/>'
         '<path d="M180 640v-18M172 629l8 -8 8 8"/><path d="M165 633h-5v18h40v-18h-5" />'
         '<path d="M246 631v17l8 -5 8 5v-17z"/><rect x="291" y="630" width="18" height="18" rx="3"/></g>')
    return s
def sheet(items, hi):
    b = '<rect x="18" y="60" width="324" height="598" fill="#00000055"/><rect x="18" y="150" width="324" height="508" rx="22" fill="#f2f1ee"/>'
    b += '<text x="40" y="190" font-size="16" font-weight="700" fill="#1d1a18">Ourviyo</text><text x="40" y="210" font-size="13" fill="#6B5D53">ourviyo.expo.app</text>'
    y = 235
    for i, t in enumerate(items):
        b += f'<rect x="32" y="{y}" width="296" height="48" rx="12" fill="#fff"/><text x="52" y="{y+30}" font-size="16" fill="#1d1a18">{t}</text><circle cx="304" cy="{y+24}" r="9" fill="none" stroke="#6B5D53" stroke-width="2"/>'
        if i == hi: b += hl(32, y, 296, 48, 12)
        y += 56
    return b, 235 + 56 * hi

files = {}
# 1 Safari
files[1] = phone(page() + bar() + hl(36, 588, 288, 40, 20) + arrow(180, 540, 180, 572) + label(0, 70, 0, '1  Open in Safari'),
                 'Step 1: open Ourviyo in Safari', 'Safari on an iPhone showing the Ourviyo page, with the address bar ourviyo.expo.app outlined')
# 2 Share
files[2] = phone(page() + bar() + hl(158, 610, 44, 44, 12) + arrow(250, 540, 196, 604) + label(0, 70, 0, '2  Tap the Share button'),
                 'Step 2: tap the Share button', 'Safari toolbar with the Share button, a square with an upward arrow, outlined')
# 3 Add to Home Screen
b, y = sheet(['Copy', 'Add to Bookmarks', 'Add to Home Screen', 'Find on Page'], 2)
files[3] = phone(page() + bar() + b + arrow(318, 120, 318, 224) .replace('x1="318"', 'x1="318"') + label(60, 100, 240, '3  Add to Home Screen'),
                 'Step 3: choose Add to Home Screen', 'The iPhone share sheet with Add to Home Screen outlined')
# fix: arrow should point to the row; build explicitly
b, y = sheet(['Copy', 'Add to Bookmarks', 'Add to Home Screen', 'Find on Page'], 2)
files[3] = phone(page() + bar() + b + label(0, 100, 0, '3  Choose Add to Home Screen'),
                 'Step 3: choose Add to Home Screen', 'The iPhone share sheet with Add to Home Screen outlined')
# 4 Add dialog
d = ('<rect x="18" y="60" width="324" height="598" fill="#f2f1ee"/>'
     '<text x="172" y="100" text-anchor="middle" font-size="14" font-weight="700" fill="#1d1a18">Add to Home Screen</text>'
     '<text x="34" y="100" font-size="15" fill="#007aff">Cancel</text><text x="312" y="100" text-anchor="end" font-size="16" font-weight="700" fill="#007aff">Add</text>'
     + hl(268, 78, 50, 32, 10) +
     '<rect x="32" y="130" width="296" height="110" rx="14" fill="#fff"/>' + icon(48, 148, 64) +
     '<text x="128" y="172" font-size="16" fill="#1d1a18">Ourviyo</text><line x1="128" y1="188" x2="316" y2="188" stroke="#e3d8ca"/>'
     '<text x="128" y="214" font-size="13" fill="#6B5D53">https://ourviyo.expo.app</text>'
     '<rect x="32" y="262" width="296" height="56" rx="14" fill="#fff"/><text x="52" y="296" font-size="16" fill="#1d1a18">Open as Web App</text>'
     '<rect x="268" y="276" width="44" height="28" rx="14" fill="#34c759"/><circle cx="298" cy="290" r="11" fill="#fff"/>' + hl(32, 262, 296, 56, 14) +
     '<text x="40" y="350" font-size="12" fill="#6B5D53">An icon will be added to your Home Screen.</text>'
     + label(0, 440, 0, '4  Open as Web App on, tap Add'))
files[4] = phone(d, 'Step 4: switch on Open as Web App if shown, then tap Add', 'The Add to Home Screen dialog with the Open as Web App switch and the Add button outlined')
# 5 Home screen
cols = [38, 105, 172, 239]; rows = [100, 190, 280, 370]
h = '<rect x="18" y="60" width="324" height="598" fill="#7a9fc4"/><rect x="18" y="360" width="324" height="298" fill="#c9a98a" opacity=".35"/>'
names = ['Phone', 'Maps', 'Notes', 'Photos']
import itertools
n = 0
for ry in rows[:3]:
    for cx in cols:
        if (ry, cx) == (rows[2], cols[3]): continue
        h += f'<rect x="{cx+6}" y="{ry}" width="54" height="54" rx="13" fill="#ffffff" opacity=".85"/>'; n += 1
h += icon(cols[3]+6, rows[2], 54) + '<text x="%d" y="%d" text-anchor="middle" font-size="11" fill="#fff" font-weight="600">Ourviyo</text>' % (cols[3]+33, rows[2]+72)
h += hl(cols[3]+0, rows[2]-6, 66, 90, 14) + arrow(180, 500, cols[3]+20, rows[2]+96) + '<rect x="40" y="590" width="280" height="62" rx="24" fill="#ffffff" opacity=".4"/>' + label(0, 520, 0, '5  Open it from the Home Screen')
files[5] = phone(h, 'Step 5: open Ourviyo from the Home Screen', 'The iPhone Home Screen with the Ourviyo icon outlined')
# 6 Sign in + notifications
s = ('<rect x="18" y="60" width="324" height="598" fill="#FBF6EF"/>' + icon(150, 100, 60) +
     '<text x="180" y="210" text-anchor="middle" font-size="22" font-weight="700" fill="#2A211C" font-family="ui-serif,Georgia,serif">Sign in</text>'
     '<rect x="44" y="240" width="272" height="46" rx="12" fill="#fff" stroke="#E3D8CA"/><text x="60" y="269" font-size="15" fill="#8C7B6C">Your email address</text>'
     f'<rect x="44" y="302" width="272" height="46" rx="23" fill="{P}"/><text x="180" y="331" text-anchor="middle" font-size="16" font-weight="600" fill="#fff">Send my code</text>'
     '<rect x="18" y="60" width="324" height="598" fill="#00000066"/>'
     '<rect x="50" y="380" width="260" height="190" rx="18" fill="#f2f1ee"/>'
     '<text x="180" y="412" text-anchor="middle" font-size="15" font-weight="700" fill="#1d1a18">“Ourviyo” Would Like to</text><text x="180" y="432" text-anchor="middle" font-size="15" font-weight="700" fill="#1d1a18">Send You Notifications</text>'
     '<text x="180" y="460" text-anchor="middle" font-size="12" fill="#4a4540">Notifications may include alerts and sounds.</text>'
     '<line x1="50" y1="490" x2="310" y2="490" stroke="#cfcac4"/><line x1="180" y1="490" x2="180" y2="570" stroke="#cfcac4"/>'
     '<text x="115" y="536" text-anchor="middle" font-size="16" fill="#007aff">Don’t Allow</text><text x="245" y="536" text-anchor="middle" font-size="16" font-weight="700" fill="#007aff">Allow</text>'
     + hl(184, 494, 122, 72, 12) + label(0, 590, 0, '6  Sign in, then tap Allow'))
files[6] = phone(s, 'Step 6: sign in and allow notifications', 'The Ourviyo sign-in screen with the notifications prompt and its Allow button outlined')
for k, v in files.items():
    open(f'{out}/install-{k}.svg', 'w').write(v)
