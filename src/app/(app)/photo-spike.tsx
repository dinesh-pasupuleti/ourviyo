import { Redirect } from 'expo-router';

import { PhotoSpikeScreen } from '@/features/photos/spike-screen';

/** Development-only compatibility spike; unreachable in release builds. */
export default function PhotoSpike() {
  if (!__DEV__) return <Redirect href="/" />;
  return <PhotoSpikeScreen />;
}
