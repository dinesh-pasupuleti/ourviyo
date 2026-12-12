import { useLocalSearchParams } from 'expo-router';

import { isUuid } from '@/features/story/manifest';
import { CollageScreen } from '@/features/story/screens/collage-screen';
import { NotAvailable } from '@/features/story/screens/not-available';

export default function CollageRoute() {
  const { storyId } = useLocalSearchParams<{ storyId: string }>();
  return isUuid(storyId) ? <CollageScreen storyId={storyId} /> : <NotAvailable />;
}
