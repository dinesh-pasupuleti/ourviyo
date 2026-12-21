import { Stack } from 'expo-router';
import { Platform, View } from 'react-native';

import { noteActivity } from '@/features/ota/activity';
import { OtaUpdates } from '@/features/ota/ota-updates';
import { PhotosProvider } from '@/features/photos/provider';

/** Screens that can be dragged away: the screen underneath stays visible behind them. */
const DISMISSABLE = { presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } } as const;

/** The photo provider lives here so it ends with the signed-in session (sign-out, account deletion, ended session). */
export default function AppLayout() {
  return (
    <PhotosProvider>
      <OtaUpdates />
      {/* Notes only WHEN the screen was last touched (never what), so an update restart waits for a quiet moment. Capture phase: touches are not intercepted. */}
      <View style={{ flex: 1 }} onTouchStartCapture={noteActivity}>
        <Stack screenOptions={{ headerShown: false, animation: Platform.OS === 'android' ? 'ios_from_right' : 'default' }}>
          <Stack.Screen name="story/[storyId]/index" options={{ ...DISMISSABLE, statusBarStyle: 'light' }} />
          <Stack.Screen name="story/[storyId]/photo/[postId]" options={DISMISSABLE} />
        </Stack>
      </View>
    </PhotosProvider>
  );
}
