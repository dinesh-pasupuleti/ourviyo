const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('tflite'); // the on-device photo screening model

// iPhone web app (docs/PWA.md). Everything below applies to web only; Android and iOS resolve as before.
const own = path.join(__dirname, 'src') + path.sep;
const upstream = config.resolver.resolveRequest;
/** Packages that have a web replacement of our own when imported from src/. */
const webModules = {
  // private photos must not be written to the browser's HTTP cache
  'expo-image': path.join(__dirname, 'src', 'features', 'web', 'expo-image.tsx'),
};

// Expo Router packs every file under src/app into every platform's bundle, so web-only route files are hidden from Metro
// unless the web app is being built (scripts/pwa/build.mjs sets the flag).
if (!process.env.OURVIYO_WEB) {
  config.resolver.blockList = [config.resolver.blockList ?? []].flat().concat(/[\\/]src[\\/]app[\\/].*\.web\.tsx?$/);
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && Object.hasOwn(webModules, moduleName) && context.originModulePath.startsWith(own)) {
    return { type: 'sourceFile', filePath: webModules[moduleName] };
  }
  const result = (upstream ?? context.resolveRequest)(context, moduleName, platform);
  // Prefer `name.web.ts` over `name.ts` even where an import spells the extension, except from `name.web.ts` itself.
  if (platform === 'web' && result.type === 'sourceFile' && result.filePath.startsWith(own) && !/\.web\.tsx?$/.test(result.filePath)) {
    const web = result.filePath.replace(/\.(tsx?)$/, '.web.$1');
    if (web !== context.originModulePath && fs.existsSync(web)) return { type: 'sourceFile', filePath: web };
  }
  return result;
};

module.exports = config;
