import { Stack, useLocalSearchParams } from 'expo-router';

import { isUuid } from '@/features/story/manifest';
import { StoryPlayerScreen } from '@/features/story/screens/story-player-screen';
import { NotAvailable } from '@/features/story/screens/not-available';

/** Full-screen highlight player. The id is validated here; access is decided by the backend. */
export default function StoryRoute() {
  const { storyId } = useLocalSearchParams<{ storyId: string }>();
  return (
    <>
      <Stack.Screen options={{ presentation: 'fullScreenModal', animation: 'fade', headerShown: false, statusBarStyle: 'light' }} />
      {isUuid(storyId) ? <StoryPlayerScreen storyId={storyId} /> : <NotAvailable />}
    </>
  );
}
