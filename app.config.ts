import type { ConfigContext, ExpoConfig } from 'expo/config';

// app.json stays the single source of truth. The Firebase client file (google-services.json) is never committed: EAS Build supplies it
// as a file environment variable (GOOGLE_SERVICES_JSON); a local build can place the file next to this one (it is git-ignored).
/** EXPO_PUBLIC_* values are compiled into the app: refuse to start or build if one of them is a privileged Supabase key. */
function assertNoSecretInPublicEnv(): void {
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('EXPO_PUBLIC_') || !value) continue;
    const payload = value.split('.')[1];
    const legacyServiceRole = value.startsWith('eyJ') && !!payload && atob(payload.replace(/-/g, '+').replace(/_/g, '/')).includes('"service_role"');
    if (value.trim().startsWith('sb_secret_') || legacyServiceRole) throw new Error(`${name} holds a secret key. Only the publishable key may be public.`);
  }
}

export default ({ config }: ConfigContext): ExpoConfig => {
  assertNoSecretInPublicEnv();
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON ?? config.android?.googleServicesFile;
  return {
    ...config,
    name: config.name ?? 'Ourviyo',
    slug: config.slug ?? 'ourviyo',
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
  };
};
