import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Fill } from '../core/fills';
import type { SyncStatus } from '../core/feed';
import { colors } from './colors';
import { formatRelativeTime } from './statusText';

interface WalletRowProps {
  label: string;
  address: string;
  latestFill: Fill | undefined;
  syncStatus: SyncStatus;
  liveStatus: string;
  now: number;
  onSelect: (address: string) => void;
}

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function latestTradeText(
  latestFill: Fill | undefined,
  syncStatus: SyncStatus,
  now: number,
): string {
  if (latestFill !== undefined) {
    const side = latestFill.side === 'B' ? 'Buy' : 'Sell';
    const age = formatRelativeTime(now, latestFill.time);
    return `${latestFill.coin} ${side} ${latestFill.notionalText} · ${age}`;
  }
  switch (syncStatus) {
    case 'failed':
      return 'Could not load trades';
    case 'idle':
    case 'loading':
    case 'recovering':
    case 'stale':
      return 'Loading…';
    case 'synced':
    case 'partial':
      return 'No perp trades';
  }
}

// Only the states a user should be warned about; a healthy wallet shows nothing here.
function syncNote(syncStatus: SyncStatus): string | null {
  switch (syncStatus) {
    case 'stale':
      return 'Out of date';
    case 'failed':
      return 'Sync failed';
    case 'partial':
      return 'Some trades may be missing';
    default:
      return null;
  }
}

export const WalletRow = memo(function WalletRow({
  label,
  address,
  latestFill,
  syncStatus,
  liveStatus,
  now,
  onSelect,
}: WalletRowProps) {
  const note = syncNote(syncStatus);
  return (
    <Pressable accessibilityRole="button" onPress={() => onSelect(address)} style={styles.row}>
      <View style={styles.line}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.detail}>{liveStatus}</Text>
      </View>
      <Text style={styles.detail}>{shortenAddress(address)}</Text>
      <Text style={styles.trade} numberOfLines={1}>
        {latestTradeText(latestFill, syncStatus, now)}
      </Text>
      {note === null ? null : <Text style={styles.detail}>{note}</Text>}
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
