// Run by the CI build only: adjusts app.json for a free-Apple-ID build. Never commit its output.
import { readFileSync, writeFileSync } from 'node:fs';

const config = JSON.parse(readFileSync('app.json', 'utf8'));
const { expo } = config;

// A separate identifier, so a free account never claims the one the real app will use.
expo.ios.bundleIdentifier = 'com.ourviyo.app.sideload';
// Free accounts cannot sign the push entitlement.
expo.plugins = expo.plugins.map((p) =>
  Array.isArray(p) && p[0] === 'expo-notifications' ? [p[0], { ...p[1], enableRemoteNotifications: false }] : p,
);
// Over-the-air updates would replace the bundle injected on the Mac.
expo.updates = { ...expo.updates, enabled: false };

writeFileSync('app.json', JSON.stringify(config, null, 2) + '\n');
