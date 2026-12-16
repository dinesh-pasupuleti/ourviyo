#!/usr/bin/env python3
"""Refuse to distribute an APK that is not a production build. Reads the file only; prints no project reference.

    python3 -I scripts/setup/check-release-apk.py <file.apk>

Needs the two local, uncommitted references: supabase/.temp/project-ref (development) and ~/OurviyoBackups/.prod-ref.
"""
import hashlib
import pathlib
import re
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    apk = pathlib.Path(sys.argv[1])
    dev = (ROOT / 'supabase/.temp/project-ref').read_text().strip().encode()
    prod = (pathlib.Path.home() / 'OurviyoBackups/.prod-ref').read_text().strip().encode()
    if not dev or not prod or dev == prod:
        sys.exit('STOP: the development and production references are missing or identical')
    model = hashlib.sha256((ROOT / 'assets/models/nsfw-screen.tflite').read_bytes()).hexdigest()
    with zipfile.ZipFile(apk) as z:
        bundle = b''.join(z.read(n) for n in z.namelist() if n.endswith('index.android.bundle'))
        has_model = any(hashlib.sha256(z.read(n)).hexdigest() == model for n in z.namelist() if not n.endswith('/'))
        secret = any(re.search(rb'sb_secret_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{8}|-----BEGIN PRIVATE KEY-----\s*MII', z.read(n)) for n in z.namelist())
    checks = {
        'points at production': prod in bundle,
        'does not point at development': dev not in bundle,
        'includes the photo screening model': has_model,
        'no secret or private key found': not secret,
        'includes a real Turnstile site key': re.search(rb'0x4AAAAAA[A-Za-z0-9_-]{10,}', bundle) is not None,
        'no Turnstile test key': re.search(rb'[123]x0{15,}[A-F]{2}', bundle) is None,
        'includes the Turnstile origin': b'https://ourviyo-website.vercel.app' in bundle,
    }
    for name, ok in checks.items():
        print('PASS ' if ok else 'FAIL ', name)
    print('sha256   ', hashlib.sha256(apk.read_bytes()).hexdigest())
    print('sizeBytes', apk.stat().st_size)
    sys.exit(0 if all(checks.values()) else 'DO NOT DISTRIBUTE THIS FILE')


if __name__ == '__main__':
    main()
