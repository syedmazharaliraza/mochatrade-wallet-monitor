import { Redirect, Stack } from 'expo-router';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useAuth } from '../../src/core/session';

export default function AppLayout() {
  const { status } = useAuth();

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
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Wallets' }} />
      <Stack.Screen name="wallets/[address]" options={{ title: 'Activity' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings' }} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
