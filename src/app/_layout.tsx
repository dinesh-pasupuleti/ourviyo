import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useState } from 'react';
import { useColorScheme, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { ThemedText } from '@/components/themed-text';
import { Screen } from '@/components/ui/screen';
import { AuthProvider, useAuth } from '@/features/auth/provider';
import { CaptchaProvider } from '@/features/captcha/provider';
import { NotificationsBridge } from '@/features/notifications/bridge';
import { LaunchScreen } from '@/features/loading/launch-screen';
import { ServiceGate } from '@/features/service/provider';
import { Colors } from '@/constants/theme';
import { getEnv } from '@/lib/env';

SplashScreen.preventAutoHideAsync();

function navTheme(scheme: 'light' | 'dark') {
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const c = Colors[scheme];
  return { ...base, colors: { ...base.colors, background: c.background, card: c.background, text: c.text, border: c.border, primary: c.primary } };
}

/** Route groups are guarded by the session state: a user can only ever mount the group their state allows. */
function RootNavigator() {
  const { route } = useAuth();
  const [launching, setLaunching] = useState(true);
  const launched = useCallback(() => setLaunching(false), []);
  // The branded launch screen takes over from the native splash on our own first frame and fades out the moment the session is known.
  // It covers the app, never delays it: the stack below is mounted and usable as soon as `route` leaves 'splash'.
  const launch = launching ? <LaunchScreen ready={route !== 'splash'} onDone={launched} /> : null;
  if (route !== 'splash') SplashScreen.hide();
  return (
    <View style={{ flex: 1 }}>
      {route === 'splash' ? null : (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={route === 'auth'}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={route === 'onboarding'}>
        <Stack.Screen name="(onboarding)" />
      </Stack.Protected>
      <Stack.Protected guard={route === 'app'}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={route === 'retry'}>
        <Stack.Screen name="retry" />
      </Stack.Protected>
      <Stack.Protected guard={route === 'deleting'}>
        <Stack.Screen name="deleting" />
      </Stack.Protected>
    </Stack>
      )}
      {launch}
    </View>
  );
}

export default function RootLayout() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const env = getEnv();
  if (!env.ok) {
    SplashScreen.hide();
    return (
      <Screen centered>
        <ThemedText type="title">Configuration needed</ThemedText>
        <ThemedText themeColor="textSecondary">{env.reason}</ThemedText>
      </Screen>
    );
  }
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={navTheme(scheme)}>
        <AuthProvider>
          <CaptchaProvider>
            <NotificationsBridge />
            <ServiceGate>
              <RootNavigator />
            </ServiceGate>
          </CaptchaProvider>
        </AuthProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
