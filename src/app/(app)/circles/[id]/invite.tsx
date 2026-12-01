import { useLocalSearchParams } from 'expo-router';

import { InviteScreen } from '@/features/circles/screens/invite-screen';

export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <InviteScreen circleId={typeof id === 'string' ? id : ''} />;
}
