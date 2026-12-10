import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Fill } from '../core/fills';
import type { SyncStatus } from '../core/feed';
import { colors } from './colors';

interface WalletRowProps {
  label: string;
  address: string;
  latestFill: Fill | undefined;
  syncStatus: SyncStatus;
  liveStatus: string;
  onSelect: (address: string) => void;
}

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function latestTradeText(latestFill: Fill | undefined, syncStatus: SyncStatus): string {
  if (latestFill !== undefined) {
    const side = latestFill.side === 'B' ? 'Buy' : 'Sell';
    return `${latestFill.coin} ${side} ${latestFill.notionalText} · ${latestFill.timeText}`;
  }
  switch (syncStatus) {
    case 'synced':
      return 'No fills';
    case 'failed':
      return 'Could not load trades';
    case 'idle':
    case 'loading':
      return 'Loading…';
  }
}

export const WalletRow = memo(function WalletRow({
  label,
  address,
  latestFill,
  syncStatus,
  liveStatus,
  onSelect,
}: WalletRowProps) {
  return (
    <Pressable accessibilityRole="button" onPress={() => onSelect(address)} style={styles.row}>
      <View style={styles.line}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.detail}>{liveStatus}</Text>
      </View>
      <Text style={styles.detail}>{shortenAddress(address)}</Text>
      <Text style={styles.trade} numberOfLines={1}>
        {latestTradeText(latestFill, syncStatus)}
      </Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 17, fontWeight: '600', color: colors.text },
  detail: { fontSize: 13, color: colors.mutedText },
  trade: { fontSize: 14, color: colors.text },
});
