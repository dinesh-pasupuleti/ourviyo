import { useLocalSearchParams } from 'expo-router';

import { PrivacyShield } from '@/components/ui/privacy-shield';
import { isUuid } from '@/features/story/manifest';
import { MysteryScreen } from '@/features/mystery/screens/mystery-screen';

export default function MysteryRoute() {
  const { circle } = useLocalSearchParams<{ circle?: string }>();
  return (
    <PrivacyShield>
      <MysteryScreen circleId={isUuid(circle) ? circle : null} />
    </PrivacyShield>
  );
}
