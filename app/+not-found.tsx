import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '../src/ui/Notice';

// The unmatched path is deliberately not shown: it came from outside the app.
export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <SafeAreaView style={styles.container}>
      <Notice
        title="This link isn't valid"
        lines={['The page you tried to open does not exist.']}
        actionLabel="Back to watchlist"
        onAction={() => router.replace('/')}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
