import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { walletConfig } from '../../src/config/wallets';
import { useNow, useSession } from '../../src/core/session';
import type { StoredAlert } from '../../src/storage/store';
import { colors } from '../../src/ui/colors';
import { Notice } from '../../src/ui/Notice';
import { alertSummary, formatRelativeTime } from '../../src/ui/statusText';

interface InboxItem {
  address: string;
  walletLabel: string;
  alert: StoredAlert;
}

const EMPTY_ALERTS: readonly StoredAlert[] = [];
const wallets = walletConfig.isValid ? walletConfig.wallets : [];

interface InboxRowProps {
  item: InboxItem;
  now: number;
  onOpen: (item: InboxItem) => void;
}

const InboxRow = memo(function InboxRow({ item, now, onOpen }: InboxRowProps) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(item)}
      style={[styles.row, item.alert.read ? null : styles.rowUnread]}
    >
      <Text style={[styles.walletLabel, item.alert.read ? null : styles.unreadText]}>
        {item.walletLabel}
      </Text>
      <Text style={styles.summary}>{alertSummary(item.alert)}</Text>
      <Text style={styles.time}>{formatRelativeTime(now, item.alert.time)}</Text>
    </Pressable>
  );
});

export default function InboxScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { recordsStore, markAlertRead, markAllAlertsRead } = useSession();
  // Only the alert lists are selected, so checkpoint-only updates do not re-render the inbox.
  const alertLists = useStore(
    recordsStore,
    useShallow((state) =>
      wallets.map((wallet) => state.byAddress[wallet.address]?.alerts ?? EMPTY_ALERTS),
    ),
  );
  const now = useNow();

  const items = useMemo(() => {
    const collected: InboxItem[] = [];
    wallets.forEach((wallet, index) => {
      for (const alert of alertLists[index] ?? EMPTY_ALERTS) {
        collected.push({ address: wallet.address, walletLabel: wallet.label, alert });
      }
    });
    return collected.sort((a, b) => b.alert.time - a.alert.time);
  }, [alertLists]);

  const handleOpen = useCallback(
    (item: InboxItem) => {
      markAlertRead(item.address, item.alert.id);
      router.push({ pathname: '/wallets/[address]', params: { address: item.address } });
    },
    [markAlertRead, router],
  );

  if (items.length === 0) {
    return (
      <Notice
        title="No alerts yet"
        lines={['Set a threshold on a wallet to be told about large trades.']}
      />
    );
  }
  return (
    <FlatList
      style={styles.container}
      data={items}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: insets.bottom }}
      keyExtractor={(item) => `${item.address}:${item.alert.id}`}
      renderItem={({ item }) => <InboxRow item={item} now={now} onOpen={handleOpen} />}
      ListHeaderComponent={
        <Pressable accessibilityRole="button" onPress={markAllAlertsRead} style={styles.markAll}>
          <Text style={styles.markAllLabel}>Mark all read</Text>
        </Pressable>
      }
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  markAll: { alignSelf: 'flex-end', paddingHorizontal: 16, paddingVertical: 10 },
  markAllLabel: { fontSize: 15, fontWeight: '600', color: colors.accent },
  row: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowUnread: { backgroundColor: colors.gapBackground },
  walletLabel: { fontSize: 15, color: colors.text },
  unreadText: { fontWeight: '700' },
  summary: { fontSize: 14, color: colors.text },
  time: { fontSize: 13, color: colors.mutedText },
});
