import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { findWallet } from '../config/wallets';
import { useSession } from '../core/session';
import { colors } from './colors';
import { alertSummary } from './statusText';

// Leaves room for the "new trades" pill, which sits at the bottom of the wallet screen.
const BANNER_BOTTOM_MARGIN_PX = 64;

export function AlertBanner() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { bannerStore, markAlertRead, dismissBanner } = useSession();
  const latest = useStore(bannerStore, (state) => state.latest);
  if (latest === null) {
    return null;
  }
  const wallet = findWallet(latest.address);
  if (wallet === undefined) {
    return null;
  }

  const handlePress = () => {
    markAlertRead(wallet.address, latest.alert.id);
    dismissBanner();
    router.push({ pathname: '/wallets/[address]', params: { address: wallet.address } });
  };

  return (
    <View
      style={[styles.container, { bottom: insets.bottom + BANNER_BOTTOM_MARGIN_PX }]}
      pointerEvents="box-none"
    >
      <View style={styles.banner}>
        <Pressable accessibilityRole="button" onPress={handlePress} style={styles.content}>
          <Text style={styles.title}>{wallet.label}</Text>
          <Text style={styles.body}>{alertSummary(latest.alert)}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss alert"
          onPress={dismissBanner}
          style={styles.close}
        >
          <Text style={styles.body}>✕</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { position: 'absolute', left: 12, right: 12, alignItems: 'center' },
  banner: {
    width: '100%',
    maxWidth: 480,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: colors.text,
  },
  content: { flex: 1, padding: 12, gap: 2 },
  close: { padding: 12 },
  title: { fontSize: 14, fontWeight: '700', color: colors.background },
  body: { fontSize: 14, color: colors.background },
});
