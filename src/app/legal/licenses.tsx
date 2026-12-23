import { useRouter } from 'expo-router';

import { LicensesScreen } from '@/features/legal/licenses-screen';

export default function Licenses() {
  const router = useRouter();
  return <LicensesScreen onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />;
}
