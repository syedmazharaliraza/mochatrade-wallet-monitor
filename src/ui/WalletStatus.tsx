import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { selectLatestFill } from '../core/feed';
import { useConnectionStatus, useNow, useWalletFeed } from '../core/session';
import { colors } from './colors';
import { lastTradeText, liveStatusText, syncStatusText } from './statusText';

interface WalletStatusProps {
  address: string;
  onRetry: () => void;
}

// Owns the shared clock subscription so the 15 s tick re-renders only these two lines.
export const WalletStatus = memo(function WalletStatus({ address, onRetry }: WalletStatusProps) {
  const now = useNow();
  const connection = useConnectionStatus();
  const isSubscribed = useWalletFeed(address, (state) => state.isSubscribed);
  const syncStatus = useWalletFeed(address, (state) => state.syncStatus);
  const hasHole = useWalletFeed(address, (state) => state.gaps.length > 0);
  const lastFillTime = useWalletFeed(address, (state) => selectLatestFill(state)?.time);

  const syncText = syncStatusText(syncStatus, { isSubscribed, hasHole });
  const isWorking = syncStatus === 'loading' || syncStatus === 'recovering';
  const canRetry = syncStatus === 'failed' || (hasHole && isSubscribed && !isWorking);
  return (
    <View style={styles.container}>
      <Text style={styles.status}>
        {liveStatusText(connection, isSubscribed)} · {lastTradeText(now, lastFillTime, syncStatus)}
      </Text>
      {syncText === null ? null : (
        <View style={styles.syncLine}>
          <Text style={styles.status}>{syncText}</Text>
          {canRetry ? (
            <Pressable accessibilityRole="button" onPress={onRetry}>
              <Text style={styles.retry}>Retry</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { gap: 4 },
  status: { fontSize: 13, color: colors.mutedText },
  syncLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  retry: { fontSize: 13, fontWeight: '600', color: colors.accent },
});
