import { FlashList } from '@shopify/flash-list';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { findWallet, type WalletConfig } from '../../../src/config/wallets';
import type { Fill } from '../../../src/core/fills';
import { useConnectionStatus, useSession, useWalletFeed } from '../../../src/core/session';
import { colors } from '../../../src/ui/colors';
import { FillRow } from '../../../src/ui/FillRow';
import { liveStatusText } from '../../../src/ui/liveStatusText';
import { Notice } from '../../../src/ui/Notice';

function renderFill({ item }: { item: Fill }) {
  return <FillRow fill={item} />;
}

function extractFillKey(fill: Fill): string {
  return fill.key;
}

function WalletActivity({ wallet }: { wallet: WalletConfig }) {
  const { openWallet } = useSession();
  const [attempt, setAttempt] = useState(0);
  const insets = useSafeAreaInsets();
  const connection = useConnectionStatus();
  const fills = useWalletFeed(wallet.address, (state) => state.fills);
  const syncStatus = useWalletFeed(wallet.address, (state) => state.syncStatus);
  const isSubscribed = useWalletFeed(wallet.address, (state) => state.isSubscribed);

  useEffect(() => {
    return openWallet(wallet.address);
  }, [openWallet, wallet.address, attempt]);

  // The header lives inside the list so iOS's automatic content inset keeps it below the
  // translucent navigation bar; Android and web already lay content out below their headers.
  const header = (
    <View style={styles.header}>
      <Text style={styles.address} selectable>
        {wallet.address}
      </Text>
      <Text style={styles.status}>
        {liveStatusText(connection, isSubscribed)}
        {syncStatus === 'loading' ? ' · Loading history…' : ''}
        {syncStatus === 'failed' ? ' · Could not load history' : ''}
      </Text>
    </View>
  );

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title: wallet.label }} />
      <FlashList
        data={fills}
        renderItem={renderFill}
        keyExtractor={extractFillKey}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyActivity
            syncStatus={syncStatus}
            onRetry={() => setAttempt((current) => current + 1)}
          />
        }
        contentInsetAdjustmentBehavior="automatic"
        // Prepended live fills must show at the top; Phase 2 adds an explicit pending buffer instead.
        maintainVisibleContentPosition={{ disabled: true }}
        contentContainerStyle={{ paddingBottom: insets.bottom }}
      />
    </View>
  );
}

function EmptyActivity({
  syncStatus,
  onRetry,
}: {
  syncStatus: 'idle' | 'loading' | 'synced' | 'failed';
  onRetry: () => void;
}) {
  if (syncStatus === 'synced') {
    return (
      <Notice title="No fills" lines={['Hyperliquid returned no perp fills for this wallet.']} />
    );
  }
  if (syncStatus === 'failed') {
    return (
      <Notice
        title="Could not load trades"
        lines={['Hyperliquid did not return a valid history.']}
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }
  return <Notice title="Loading trades…" />;
}

export default function WalletScreen() {
  const router = useRouter();
  const { address } = useLocalSearchParams<{ address: string }>();
  const wallet = typeof address === 'string' ? findWallet(address) : undefined;

  if (wallet === undefined) {
    return (
      <Notice
        title="Unknown wallet"
        lines={['This address is not in the monitored wallet list.']}
        actionLabel="Back to watchlist"
        onAction={() => router.replace('/')}
      />
    );
  }
  return <WalletActivity wallet={wallet} />;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  address: { fontSize: 13, color: colors.text },
  status: { fontSize: 13, color: colors.mutedText },
});
