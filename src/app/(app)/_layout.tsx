import { Stack } from 'expo-router';

import { PhotosProvider } from '@/features/photos/provider';

/** The photo provider lives here so it ends with the signed-in session (sign-out, account deletion, ended session). */
export default function AppLayout() {
  return (
    <PhotosProvider>
      <Stack screenOptions={{ headerShown: false }} />
    </PhotosProvider>
  );
}
