import { useLocalSearchParams } from 'expo-router';

import { CircleSettingsScreen } from '@/features/circles/screens/circle-settings-screen';

export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CircleSettingsScreen circleId={typeof id === 'string' ? id : ''} />;
}
