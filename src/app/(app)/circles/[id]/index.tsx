import { useLocalSearchParams } from 'expo-router';

import { CircleDetailScreen } from '@/features/circles/screens/circle-detail-screen';

export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CircleDetailScreen circleId={typeof id === 'string' ? id : ''} />;
}
