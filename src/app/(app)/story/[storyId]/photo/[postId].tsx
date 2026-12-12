import { useLocalSearchParams } from 'expo-router';

import { isUuid } from '@/features/story/manifest';
import { NotAvailable } from '@/features/story/screens/not-available';
import { ViewerScreen } from '@/features/story/screens/viewer-screen';

export default function PhotoRoute() {
  const { storyId, postId } = useLocalSearchParams<{ storyId: string; postId: string }>();
  return isUuid(storyId) && isUuid(postId) ? <ViewerScreen storyId={storyId} postId={postId} /> : <NotAvailable />;
}
