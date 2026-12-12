import { PrivacyShield } from '@/components/ui/privacy-shield';
import { MyPhotosScreen } from '@/features/photos/screens/my-photos-screen';

export default function Route() {
  return (
    <PrivacyShield>
      <MyPhotosScreen />
    </PrivacyShield>
  );
}
