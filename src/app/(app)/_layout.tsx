import { Stack } from 'expo-router';
import { Platform } from 'react-native';

import { PhotosProvider } from '@/features/photos/provider';

/** Screens that can be dragged away: the screen underneath stays visible behind them. */
const DISMISSABLE = { presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } } as const;

/** The photo provider lives here so it ends with the signed-in session (sign-out, account deletion, ended session). */
export default function AppLayout() {
  return (
    <PhotosProvider>
      <Stack screenOptions={{ headerShown: false, animation: Platform.OS === 'android' ? 'ios_from_right' : 'default' }}>
        <Stack.Screen name="story/[storyId]/index" options={{ ...DISMISSABLE, statusBarStyle: 'light' }} />
        <Stack.Screen name="story/[storyId]/photo/[postId]" options={DISMISSABLE} />
      </Stack>
    </PhotosProvider>
  );
}
