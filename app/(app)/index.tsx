import { Link, Stack, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { walletConfig, type WalletConfig } from '../../src/config/wallets';
import { selectLatestFill } from '../../src/core/feed';
import {
  useConnectionError,
  useConnectionStatus,
  useNow,
  useUnreadAlertCount,
  useWalletFeed,
} from '../../src/core/session';
import { colors } from '../../src/ui/colors';
import { liveStatusText } from '../../src/ui/statusText';
import { WalletRow } from '../../src/ui/WalletRow';

interface WatchlistItemProps {
  wallet: WalletConfig;
  onSelect: (address: string) => void;
}

function WatchlistItem({ wallet, onSelect }: WatchlistItemProps) {
  const connection = useConnectionStatus();
  const latestFill = useWalletFeed(wallet.address, selectLatestFill);
  const now = useNow();
  const syncStatus = useWalletFeed(wallet.address, (state) => state.syncStatus);
  const isSubscribed = useWalletFeed(wallet.address, (state) => state.isSubscribed);
  return (
    <WalletRow
      label={wallet.label}
      address={wallet.address}
      latestFill={latestFill}
      syncStatus={syncStatus}
      now={now}
      liveStatus={liveStatusText(connection, isSubscribed)}
      onSelect={onSelect}
    />
  );
}

function HeaderLinks() {
  const unreadCount = useUnreadAlertCount();
  return (
    <View style={styles.headerLinks}>
      <Link href="/inbox" accessibilityRole="link">
        <Text style={styles.headerLink}>
          {unreadCount > 0 ? `Inbox (${unreadCount})` : 'Inbox'}
        </Text>
      </Link>
      <Link href="/settings" accessibilityRole="link">
        <Text style={styles.headerLink}>Settings</Text>
      </Link>
    </View>
  );
}

// The header calls this as a plain function, so the hooks live in the component it returns.
function renderHeaderLinks() {
  return <HeaderLinks />;
}

export default function WatchlistScreen() {
  const router = useRouter();
  const connectionError = useConnectionError();
  const openWallet = useCallback(
    (address: string) => router.push({ pathname: '/wallets/[address]', params: { address } }),
    [router],
  );

  if (!walletConfig.isValid) {
    return null;
  }
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ headerRight: renderHeaderLinks }} />
      {connectionError === null ? null : (
        <Text style={styles.error}>Connection error: {connectionError}</Text>
      )}
      {walletConfig.wallets.map((wallet) => (
        <WatchlistItem key={wallet.address} wallet={wallet} onSelect={openWallet} />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  headerLinks: { flexDirection: 'row', gap: 16 },
  headerLink: { fontSize: 15, fontWeight: '600', color: colors.accent },
  error: { padding: 12, fontSize: 13, color: colors.mutedText },
});
