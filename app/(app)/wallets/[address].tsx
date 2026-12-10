import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { findWallet, type WalletConfig } from '../../../src/config/wallets';
import {
  filterRows,
  isGapRow,
  type FeedRow,
  type SyncStatus,
  type WalletFilters,
} from '../../../src/core/feed';
import { markLoad } from '../../../src/core/loadMarks';
import { useSession, useWalletFeed, useWalletFilters } from '../../../src/core/session';
import { colors } from '../../../src/ui/colors';
import { FillRow } from '../../../src/ui/FillRow';
import { AlertSettings } from '../../../src/ui/AlertSettings';
import { FilterBar } from '../../../src/ui/FilterBar';
import { GapNotice } from '../../../src/ui/GapNotice';
import { Notice } from '../../../src/ui/Notice';
import { OlderFooter } from '../../../src/ui/OlderFooter';
import { WalletStatus } from '../../../src/ui/WalletStatus';

export { ErrorBoundary } from 'expo-router';

// Within this distance of the top the list follows new trades instead of holding them back.
const FOLLOW_LATEST_OFFSET_PX = 120;
const SCROLL_EVENT_THROTTLE_MS = 100;
const PILL_MARGIN_PX = 12;
// Keeps the last list item, the "Load older" footer, clear of the floating pill.
const PILL_CLEARANCE_PX = 64;

// FlashList can call these with `undefined` for a stale index while `data` shrinks (for example
// when a filter is cleared mid-scroll), so none of them may assume a row exists.
function extractRowKey(row: FeedRow | undefined, index: number): string {
  return row?.key ?? `missing-${index}`;
}

function rowType(row: FeedRow | undefined): 'gap' | 'fill' {
  return isGapRow(row) ? 'gap' : 'fill';
}

function isFilterActive(filters: WalletFilters): boolean {
  return filters.symbol.trim() !== '' || filters.side !== 'all';
}

function WalletActivity({ wallet }: { wallet: WalletConfig }) {
  const { openWallet, loadOlder, retrySync, setWalletFilters } = useSession();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlashListRef<FeedRow>>(null);
  const isNearTopRef = useRef(true);
  const rows = useWalletFeed(wallet.address, (state) => state.rows);
  const pendingFills = useWalletFeed(wallet.address, (state) => state.pendingFills);
  const syncStatus = useWalletFeed(wallet.address, (state) => state.syncStatus);
  const olderStatus = useWalletFeed(wallet.address, (state) => state.olderStatus);
  const setFollowingLatest = useWalletFeed(wallet.address, (state) => state.setFollowingLatest);
  const showPending = useWalletFeed(wallet.address, (state) => state.showPending);
  const filters = useWalletFilters(wallet.address);

  const deferredSymbol = useDeferredValue(filters.symbol);
  const appliedFilters = useMemo<WalletFilters>(
    () => ({ symbol: deferredSymbol, side: filters.side }),
    [deferredSymbol, filters.side],
  );
  const isFiltered = isFilterActive(appliedFilters);
  const visibleRows = useMemo(() => {
    const filtered = filterRows(rows, appliedFilters);
    // Gap rows alone would hide that nothing matches.
    return isFiltered && !filtered.some((row) => !isGapRow(row)) ? [] : filtered;
  }, [rows, appliedFilters, isFiltered]);
  const visiblePendingCount = useMemo(
    () => filterRows(pendingFills, appliedFilters).length,
    [pendingFills, appliedFilters],
  );

  // The banner and inbox can push another wallet on top of this one, so the selection is taken
  // again whenever this screen regains focus.
  // Closing the selection resets the store to following the latest; if the user is still scrolled
  // down, live rows would shift what they are reading.
  useFocusEffect(
    useCallback(() => {
      const closeWallet = openWallet(wallet.address);
      if (!isNearTopRef.current) {
        setFollowingLatest(false);
      }
      return closeWallet;
    }, [openWallet, setFollowingLatest, wallet.address]),
  );

  // Snapshot rows can be on screen before the history response; the chain ends at the loaded list.
  const isHistoryVisible = visibleRows.length > 0 && syncStatus !== 'loading';
  useEffect(() => {
    if (!isHistoryVisible) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The frame callback runs before paint; the timeout lands after the frame was painted.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => markLoad('firstRow:paint'), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [isHistoryVisible]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const isNearTop = event.nativeEvent.contentOffset.y < FOLLOW_LATEST_OFFSET_PX;
      if (isNearTop !== isNearTopRef.current) {
        isNearTopRef.current = isNearTop;
        setFollowingLatest(isNearTop);
      }
    },
    [setFollowingLatest],
  );

  const handleShowPending = useCallback(() => {
    showPending();
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [showPending]);

  const handleLoadOlder = useCallback(() => loadOlder(wallet.address), [loadOlder, wallet.address]);
  // A filtered short list reports "end reached" again after every change, which would keep
  // loading by itself; with a filter on, only the footer button loads older trades.
  const handleEndReached = useCallback(() => {
    if (olderStatus === 'idle' && !isFiltered) {
      loadOlder(wallet.address);
    }
  }, [olderStatus, isFiltered, loadOlder, wallet.address]);
  const handleRetry = useCallback(() => retrySync(wallet.address), [retrySync, wallet.address]);
  const handleFiltersChange = useCallback(
    (next: WalletFilters) => setWalletFilters(wallet.address, next),
    [setWalletFilters, wallet.address],
  );

  const renderRow = useCallback(
    ({ item }: { item: FeedRow | undefined }) => {
      if (item === undefined) {
        return null;
      }
      return isGapRow(item) ? (
        <GapNotice gap={item} onLoad={handleRetry} />
      ) : (
        <FillRow fill={item} />
      );
    },
    [handleRetry],
  );

  // The header lives inside the list so iOS's automatic content inset keeps it below the
  // translucent navigation bar; Android and web already lay content out below their headers.
  const header = useMemo(
    () => (
      <View>
        <View style={styles.header}>
          <Text style={styles.address} selectable>
            {wallet.address}
          </Text>
          <WalletStatus address={wallet.address} onRetry={handleRetry} />
        </View>
        <AlertSettings address={wallet.address} label={wallet.label} />
        <FilterBar filters={filters} onChange={handleFiltersChange} />
      </View>
    ),
    [wallet.address, wallet.label, filters, handleRetry, handleFiltersChange],
  );

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title: wallet.label }} />
      <FlashList
        ref={listRef}
        data={visibleRows}
        renderItem={renderRow}
        keyExtractor={extractRowKey}
        getItemType={rowType}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyActivity
            hasHiddenRows={rows.length > 0}
            syncStatus={syncStatus}
            onRetry={handleRetry}
          />
        }
        ListFooterComponent={
          rows.length > 0 ? (
            <OlderFooter olderStatus={olderStatus} onLoadOlder={handleLoadOlder} />
          ) : null
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        onScroll={handleScroll}
        scrollEventThrottle={SCROLL_EVENT_THROTTLE_MS}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        // New trades are held in a pending buffer while the user is scrolled away, so the list
        // never needs to preserve the scroll position itself.
        maintainVisibleContentPosition={{ disabled: true }}
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: insets.bottom + PILL_CLEARANCE_PX }}
      />
      {visiblePendingCount > 0 ? (
        <View
          style={[styles.pillContainer, { bottom: insets.bottom + PILL_MARGIN_PX }]}
          pointerEvents="box-none"
        >
          <Pressable accessibilityRole="button" onPress={handleShowPending} style={styles.pill}>
            <Text style={styles.pillLabel}>
              {visiblePendingCount} new {visiblePendingCount === 1 ? 'trade' : 'trades'} ↑
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function EmptyActivity({
  hasHiddenRows,
  syncStatus,
  onRetry,
}: {
  hasHiddenRows: boolean;
  syncStatus: SyncStatus;
  onRetry: () => void;
}) {
  if (hasHiddenRows) {
    return <Notice title="No trades match the filters" />;
  }
  switch (syncStatus) {
    case 'failed':
      return (
        <Notice
          title="Could not load trades"
          lines={['Hyperliquid did not return a valid history.']}
          actionLabel="Retry"
          onAction={onRetry}
        />
      );
    case 'idle':
    case 'loading':
    case 'recovering':
      return <Notice title="Loading trades…" />;
    case 'synced':
    case 'partial':
    case 'stale':
      return (
        <Notice
          title="No trades"
          lines={['Hyperliquid returned no perp trades for this wallet.']}
        />
      );
  }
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
  pillContainer: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 16,
    backgroundColor: colors.accent,
  },
  pillLabel: { fontSize: 14, fontWeight: '600', color: colors.background },
});
