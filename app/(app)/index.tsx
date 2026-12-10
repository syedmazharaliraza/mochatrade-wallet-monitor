import { Link, Stack, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { walletConfig, type WalletConfig } from '../../src/config/wallets';
import { selectLatestFill } from '../../src/core/feed';
import {
  useConnectionError,
  useConnectionStatus,
  useNow,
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

function SettingsLink() {
  return (
    <Link href="/settings" accessibilityRole="link">
      <Text style={styles.headerLink}>Settings</Text>
    </Link>
  );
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
      <Stack.Screen options={{ headerRight: SettingsLink }} />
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
  headerLink: { fontSize: 15, fontWeight: '600', color: colors.accent },
  error: { padding: 12, fontSize: 13, color: colors.mutedText },
});
