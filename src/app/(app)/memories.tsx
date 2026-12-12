import { PrivacyShield } from '@/components/ui/privacy-shield';
import { MemoriesScreen } from '@/features/story/screens/memories-screen';

export default function MemoriesRoute() {
  return (
    <PrivacyShield>
      <MemoriesScreen />
    </PrivacyShield>
  );
}
