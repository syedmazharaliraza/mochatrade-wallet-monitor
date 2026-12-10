import { Redirect } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { PROFILES } from '../src/config/profiles';
import { signIn, useAuth } from '../src/core/session';
import { colors } from '../src/ui/colors';

export default function SignInScreen() {
  const { status } = useAuth();

  if (status === 'restoring') {
    return (
      <View style={styles.container}>
        <ActivityIndicator />
      </View>
    );
  }
  if (status === 'signedIn') {
    return <Redirect href="/" />;
  }
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Choose a demo profile</Text>
      <Text style={styles.hint}>
        Each profile keeps its own alert rules and inbox on this device.
      </Text>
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
    </View>
  );
}

const styles = StyleSheet.create({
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
});
