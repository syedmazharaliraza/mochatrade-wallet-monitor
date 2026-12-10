import { Pressable, StyleSheet, Text, View } from 'react-native';
import { signOut, useAuth } from '../../src/core/session';
import { colors } from '../../src/ui/colors';

export default function SettingsScreen() {
  const { profile } = useAuth();

  // Reset simulates session expiry: a sign-out that keeps the profile's data. The (app) gate
  // redirects to sign-in once the session is gone.
  const leaveSession = signOut;

  return (
    <View style={styles.container}>
      <Text style={styles.label}>Signed in as</Text>
      <Text style={styles.profileName}>{profile?.name ?? 'Unknown profile'}</Text>
      <Pressable accessibilityRole="button" onPress={leaveSession} style={styles.action}>
        <Text style={styles.actionLabel}>Switch profile / Sign out</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={leaveSession} style={styles.action}>
        <Text style={styles.actionLabel}>Reset session (simulate expiry)</Text>
      </Pressable>
      <Text style={styles.hint}>
        Signing out keeps this profile&apos;s alert rules, inbox and checkpoints on the device.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  label: { fontSize: 13, color: colors.mutedText },
  profileName: { fontSize: 18, fontWeight: '600', color: colors.text },
  action: {
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionLabel: { fontSize: 15, fontWeight: '600', color: colors.accent },
  hint: { fontSize: 13, color: colors.mutedText },
});
