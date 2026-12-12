import { PrivacyShield } from '@/components/ui/privacy-shield';
import { AddPhotoScreen } from '@/features/photos/screens/add-photo-screen';

export default function Route() {
  return (
    <PrivacyShield>
      <AddPhotoScreen />
    </PrivacyShield>
  );
}
