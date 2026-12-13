import { useLocalSearchParams, useRouter } from 'expo-router';

import { PRIVACY, TERMS } from '@/features/legal/content';
import { LegalScreen } from '@/features/legal/legal-screen';

/** Reachable signed in or out (it sits outside the protected groups). */
export default function Legal() {
  const router = useRouter();
  const { doc } = useLocalSearchParams();
  return <LegalScreen doc={doc === 'terms' ? TERMS : PRIVACY} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />;
}
