# Ourviyo download page

A static page: no framework, build step, tracking or packages. It is not part of the mobile app and talks to no backend.

Preview: `python3 -I -m http.server 4173 --bind 127.0.0.1 --directory website`, then open <http://127.0.0.1:4173>.
`?platform=android` or `?platform=ios` shows each phone's layout on a computer.

**Vercel publishes this folder on every push to `main`**: treat a commit here as going public.

## Release a new Android version (owner approval first)
1. Build with the `production` profile and check the APK.
2. Create a GitHub release tagged `android-v<version>-<build>` with the file named `ourviyo-<version>-<build>.apk`.
3. Update `release.json` (`version`, `build`, `releaseDate`, `sizeBytes`, `sha256`, `url`; `published: true`).

The page links a download only when the address matches the version and build in `release.json`.

## iPhone
The iPhone version is a web app saved to the Home Screen (docs/PWA.md): set `ios.webAppUrl` to its public `https://<name>.expo.app` address, only after the production web app is deployed and checked. There is no TestFlight or App Store release.

## Privacy and terms
`privacy.html` and `terms.html` are generated from `src/features/legal/content.ts`:
`node --experimental-strip-types scripts/make-website-legal.mjs`. `tests/website.test.ts` fails if they differ.

## iPhone install pictures
`install-1.svg` to `install-6.svg` are drawn illustrations (each says so on its face), not screenshots. Regenerate with `python3 -I scripts/make-website-install-steps.py website`. Replace them with real screenshots only if they show the real app and no personal data.
