// Expo config plugin: packages third-party notices for the native (Gradle/Maven) libraries into the APK.
// It copies licenses.gradle into the generated android/app and applies it. The Gradle task `ourviyoNativeLicenses` then writes
// assets/ourviyo/native-licenses.txt into the APK from each library's POM and the license files bundled inside its artifact, and FAILS the
// build when a library has neither (add a rule and its upstream text to rules.json and texts/).
const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

const APPLY = 'apply from: "ourviyo-licenses.gradle"';

module.exports = function withNativeLicenses(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const dest = path.join(cfg.modRequest.platformProjectRoot, 'app');
      for (const f of ['licenses.gradle', 'apache-2.0.txt', 'rules.json']) {
        fs.copyFileSync(path.join(__dirname, f), path.join(dest, f === 'licenses.gradle' ? 'ourviyo-licenses.gradle' : `ourviyo-licenses-${f}`));
      }
      fs.cpSync(path.join(__dirname, 'texts'), path.join(dest, 'ourviyo-licenses-texts'), { recursive: true });
      return cfg;
    },
  ]);
  return withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes(APPLY)) cfg.modResults.contents += `\n${APPLY}\n`;
    return cfg;
  });
};
module.exports.APPLY = APPLY;
