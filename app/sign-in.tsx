import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PROFILES } from '../src/config/profiles';
import {
  clearPendingHref,
  pendingLinkStore,
  usePendingHref,
  type WalletHref,
} from '../src/core/deepLink';
import { signIn, useAuth } from '../src/core/session';
import { colors } from '../src/ui/colors';

// The destination is read once when sign-in completes, so clearing it afterwards cannot change
// where this redirect goes.
function SignedInRedirect() {
  const [destination] = useState<WalletHref | '/'>(
    () => pendingLinkStore.getState().pendingHref ?? '/',
  );
  useEffect(() => {
    clearPendingHref();
  }, []);
  return <Redirect href={destination} withAnchor />;
}

export default function SignInScreen() {
  const { status } = useAuth();
  const pendingHref = usePendingHref();

  if (status === 'restoring') {
    return (
      <View style={styles.container}>
        <ActivityIndicator />
      </View>
    );
  }
  if (status === 'signedIn') {
    return <SignedInRedirect />;
  }
  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <Text style={styles.title}>Choose a demo profile</Text>
        <Text style={styles.hint}>
          Each profile keeps its own alert rules and inbox on this device.
        </Text>
        {pendingHref === null ? null : (
          <Text style={styles.hint}>Sign in to open the wallet you linked to.</Text>
        )}
        {PROFILES.map((profile) => (
          <Pressable
            key={profile.id}
            accessibilityRole="button"
            onPress={() => signIn(profile)}
            style={styles.profile}
          >
            <Text style={styles.profileName}>{profile.name}</Text>
          </Pressable>
        ))}
        {pendingHref === null ? null : (
          <Pressable accessibilityRole="button" onPress={clearPendingHref} style={styles.cancel}>
            <Text style={styles.cancelLabel}>Cancel</Text>
          </Pressable>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  title: { fontSize: 20, fontWeight: '600', color: colors.text },
  hint: { fontSize: 14, color: colors.mutedText, textAlign: 'center' },
  profile: {
    minWidth: 220,
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  profileName: { fontSize: 16, fontWeight: '600', color: colors.accent },
  cancel: { paddingVertical: 8, paddingHorizontal: 16 },
  cancelLabel: { fontSize: 15, color: colors.mutedText },
});
