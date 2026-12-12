import type { ConfigContext, ExpoConfig } from 'expo/config';

// app.json stays the single source of truth. The Firebase client file (google-services.json) is never committed: EAS Build supplies it
// as a file environment variable (GOOGLE_SERVICES_JSON); a local build can place the file next to this one (it is git-ignored).
export default ({ config }: ConfigContext): ExpoConfig => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON ?? (config.android?.googleServicesFile as string | undefined);
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
  };
};
