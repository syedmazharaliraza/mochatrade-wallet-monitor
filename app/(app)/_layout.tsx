import { Redirect, Stack, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { setPendingHref } from '../../src/core/deepLink';
import { useAuth } from '../../src/core/session';
import { AlertBanner } from '../../src/ui/AlertBanner';

// A deep link must open on the watchlist when there is nothing to go back to.
export const unstable_settings = { anchor: 'index' };

export default function AppLayout() {
  const { status } = useAuth();
  const pathname = usePathname();

  // Saves a wallet link opened while signed out (cold start, or a web load/refresh) so sign-in can resume it.
  useEffect(() => {
    if (status === 'signedOut') {
      setPendingHref(pathname);
    }
  }, [status, pathname]);

  // Restoring reads storage, which is fast but async; showing sign-in meanwhile would flash it
  // for a user who is already signed in.
  if (status === 'restoring') {
    return (
      <View style={styles.loading}>
        <ActivityIndicator />
      </View>
    );
  }
  if (status === 'signedOut') {
    return <Redirect href="/sign-in" />;
  }
  return (
    <View style={styles.container}>
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Wallets' }} />
        <Stack.Screen name="wallets/[address]" options={{ title: 'Activity' }} />
        <Stack.Screen name="inbox" options={{ title: 'Inbox' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      </Stack>
      <AlertBanner />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
