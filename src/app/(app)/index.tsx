import { PrivacyShield } from '@/components/ui/privacy-shield';
import { MyCirclesScreen } from '@/features/circles/screens/my-circles-screen';

export default function Home() {
  return (
    <PrivacyShield>
      <MyCirclesScreen />
    </PrivacyShield>
  );
}
