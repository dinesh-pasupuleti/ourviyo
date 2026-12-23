import { useLocalSearchParams } from 'expo-router';

import { isUuid } from '@/features/story/manifest';
import { NotAvailable } from '@/features/story/screens/not-available';
import { ViewerScreen } from '@/features/story/screens/viewer-screen';

export default function PhotoRoute() {
  const { storyId, postId, comment, item, n } = useLocalSearchParams<{ storyId: string; postId: string; comment?: string; item?: string; n?: string }>();
  return isUuid(storyId) && isUuid(postId) ? <ViewerScreen storyId={storyId} postId={postId} openThread={isUuid(comment) ? comment : undefined} openItem={isUuid(comment) && isUuid(item) ? item : undefined} openNonce={typeof n === 'string' && /^[0-9a-z]{1,16}$/.test(n) ? n : undefined} /> : <NotAvailable />;
}
