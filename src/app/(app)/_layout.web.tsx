// Web navigation: the native stack has no transitions in a browser, so the JavaScript stack provides them.
import { Stack, TransitionPresets } from 'expo-router/js-stack';
import { StyleSheet } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { PhotosProvider } from '@/features/photos/provider';

/** A reload on a deep path still has Home underneath, so Back always leads somewhere. */
export const unstable_settings = { initialRouteName: 'index' };

/** Screens that can be dragged away: the screen underneath stays visible behind them. */
const DISMISSABLE = { presentation: 'transparentModal', ...TransitionPresets.ModalFadeTransition, cardStyle: { backgroundColor: 'transparent' }, gestureEnabled: false } as const;

export default function AppLayout() {
  const reduced = useReducedMotion();
  return (
    <PhotosProvider>
      <Stack
        detachInactiveScreens={false}
        screenOptions={{ headerShown: false, ...TransitionPresets.SlideFromRightIOS, animation: reduced ? 'none' : 'slide_from_right', cardStyle: styles.card, detachPreviousScreen: false, gestureEnabled: false }}>
        <Stack.Screen name="story/[storyId]/index" options={reduced ? { ...DISMISSABLE, animation: 'none' } : { ...DISMISSABLE, animation: 'fade' }} />
        <Stack.Screen name="story/[storyId]/photo/[postId]" options={reduced ? { ...DISMISSABLE, animation: 'none' } : { ...DISMISSABLE, animation: 'fade' }} />
      </Stack>
    </PhotosProvider>
  );
}

const styles = StyleSheet.create({ card: { flex: 1 } });
