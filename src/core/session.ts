import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { findProfile, type Profile } from '../config/profiles';
import type { WalletConfig } from '../config/wallets';
import {
  clearActiveProfileId,
  loadActiveProfileId,
  loadWalletRecord,
  MAX_STORED_ALERTS,
  saveActiveProfileId,
  saveWalletRecord,
  type StoredAlert,
  type WalletRecord,
  createDefaultRecord,
} from '../storage/store';
import { decide, EMPTY_CHECKPOINT, parseThreshold, type ThresholdResult } from './alerts';
import {
  createFeedStore,
  DEFAULT_FILTERS,
  newestFillsCoverage,
  type FeedState,
  type FeedStore,
  type IngestCoverage,
  type SyncStatus,
  type TimeRange,
  type WalletFilters,
} from './feed';
import { FILLS_PAGE_LIMIT, SNAPSHOT_FILL_LIMIT, type ParsedFills } from './fills';
import { cancelLoadMeasurement, markLoad } from './loadMarks';
import {
  type RequestQueue,
  fetchRangeForward,
  fetchUserFills,
  type RangeFetchResult,
  type RequestPriority,
} from './history';
import { createFeedSocket, type ConnectionStatus, type FeedSocket } from './socket';

interface ConnectionState {
  status: ConnectionStatus;
  lastError: string | null;
}

interface FiltersState {
  byAddress: Readonly<Record<string, WalletFilters>>;
}

interface ClockState {
  now: number;
}

// Alert state loaded from storage before the socket subscribes, so a fill is never evaluated
// against a checkpoint that has not been read yet.
interface RecordsState {
  isLoaded: boolean;
  byAddress: Readonly<Record<string, WalletRecord>>;
}

// The newest alert, shown briefly as an in-app banner.
interface BannerState {
  latest: { address: string; alert: StoredAlert } | null;
}

interface AlertRuleInput {
  enabled: boolean;
  threshold: string;
}

type AuthStatus = 'restoring' | 'signedOut' | 'signedIn';

interface AuthState {
  status: AuthStatus;
  profile: Profile | null;
}

export interface Session {
  feedStores: ReadonlyMap<string, FeedStore>;
  connectionStore: StoreApi<ConnectionState>;
  filtersStore: StoreApi<FiltersState>;
  // One shared tick so relative times ("3 h ago") update without a timer per row.
  clockStore: StoreApi<ClockState>;
  recordsStore: StoreApi<RecordsState>;
  bannerStore: StoreApi<BannerState>;
  start: () => void;
  // Background: closes the connection and stops all timers and fetches; memory state is kept.
  pause: () => void;
  resume: () => void;
  reconnectNow: () => void;
  dispose: () => void;
  openWallet: (address: string) => () => void;
  loadOlder: (address: string) => void;
  retrySync: (address: string) => void;
  setWalletFilters: (address: string, filters: WalletFilters) => void;
  setForeground: (isForeground: boolean) => void;
  saveAlertRule: (address: string, input: AlertRuleInput) => ThresholdResult;
  markAlertRead: (address: string, alertId: string) => void;
  markAllAlertsRead: () => void;
  dismissBanner: () => void;
}

// The wallet whose screen is open. Every continuation of its async work checks that it is still
// the current selection before touching a store.
interface Selection {
  address: string;
  feedStore: FeedStore;
  controller: AbortController;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryAttempts: number;
  isSyncing: boolean;
  needsResync: boolean;
}

const SELECTED_FILL_LIMIT = 10_000;
const CLOSED_WALLET_FILL_LIMIT = 200;
const LIVE_TRIM_MARGIN = 500;
const RECOVERY_MAX_PAGES = 10;
const LOAD_OLDER_MAX_PAGES = 5;
const MAX_AUTO_RETRIES = 3;
const RETRY_BASE_MS = 2_000;
const MIN_OLDER_WINDOW_MS = 60_000;
const MAX_OLDER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const EMPTY_WINDOW_GROWTH_FACTOR = 8;
const FIRST_OLDER_WINDOW_MS = 60 * 60 * 1000;
const CLOCK_INTERVAL_MS = 15_000;
const BANNER_DURATION_MS = 5_000;

// A snapshot that proves no range (all 30 fills in one millisecond) still starts a head: it holds
// the newest fills at ack time, so nothing exists after its newest millisecond. That millisecond
// itself stays uncovered, so a gap forms against the frozen window and recovery refetches it.
function snapshotHeadCoverage(parsed: ParsedFills): TimeRange | null {
  const range = newestFillsCoverage(parsed, SNAPSHOT_FILL_LIMIT);
  if (range !== null || parsed.rawNewestTime === null) {
    return range;
  }
  const headStart = parsed.rawNewestTime + 1;
  return { start: headStart, end: headStart };
}

function coverageOf(range: TimeRange | null): IngestCoverage {
  return range === null ? {} : { range };
}

function isSettledStatus(status: SyncStatus): boolean {
  return status === 'synced' || status === 'partial' || status === 'stale';
}

// The queue is passed in because the API's rate limit applies to the device: one queue shared by
// every session keeps the budget and 429 backoff across a profile switch.
export function createSession(
  wallets: readonly WalletConfig[],
  profileId: string,
  requestQueue: RequestQueue,
): Session {
  const feedStores = new Map<string, FeedStore>();
  for (const wallet of wallets) {
    feedStores.set(wallet.address, createFeedStore());
  }
  const connectionStore = createStore<ConnectionState>(() => ({
    status: 'connecting',
    lastError: null,
  }));
  const filtersStore = createStore<FiltersState>(() => ({ byAddress: {} }));
  const clockStore = createStore<ClockState>(() => ({ now: Date.now() }));
  const recordsStore = createStore<RecordsState>(() => ({ isLoaded: false, byAddress: {} }));
  const bannerStore = createStore<BannerState>(() => ({ latest: null }));
  const lazyHistoryRequested = new Set<string>();
  const inFlightFetches = new Map<string, Promise<ParsedFills | null>>();
  const loadedHistory = new Set<string>();
  // Wallets whose newest window was created by the current subscription's snapshot; only that
  // window may grow with live frames, never an older one left behind by a dropped subscription.
  const liveHeadAddresses = new Set<string>();
  const olderWindowMsByAddress = new Map<string, number>();
  let selection: Selection | null = null;
  let sessionController = new AbortController();
  // Bumped by dispose(); continuations that started under an older epoch must not touch state.
  let epoch = 0;
  let isRunning = false;
  let socket: FeedSocket | null = null;
  let clockTimer: ReturnType<typeof setInterval> | null = null;
  let bannerTimer: ReturnType<typeof setTimeout> | null = null;
  let isForeground = true;
  let isPaused = false;

  // Screens open wallets in effects that run before the session starts (and again after a
  // StrictMode dispose), so a fresh controller is made on demand once the old one was aborted.
  function currentSignal(): AbortSignal {
    if (sessionController.signal.aborted) {
      sessionController = new AbortController();
    }
    return sessionController.signal;
  }

  function isCurrent(candidate: Selection): boolean {
    return selection === candidate && !candidate.controller.signal.aborted;
  }

  // What a wallet reads when nothing is in progress. Only a possible-loss marker is `partial`; a
  // hole that can still be fetched, or a dropped subscription, is `stale` until it is recovered.
  function restingStatus(address: string): SyncStatus {
    const feed = feedStores.get(address)?.getState();
    if (feed === undefined || !loadedHistory.has(address)) {
      return 'idle';
    }
    if (!feed.isSubscribed) {
      return 'stale';
    }
    if (feed.possibleLossTimes.length > 0) {
      return 'partial';
    }
    return feed.gaps.length > 0 ? 'stale' : 'synced';
  }

  // One request per wallet at a time: a lazy load and an opened wallet share the same response.
  function fetchLatest(address: string, priority: RequestPriority): Promise<ParsedFills | null> {
    const inFlight = inFlightFetches.get(address);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const request: Promise<ParsedFills | null> = fetchUserFills(
      requestQueue,
      address,
      currentSignal(),
      priority,
    )
      .catch(() => null)
      .finally(() => {
        if (inFlightFetches.get(address) === request) {
          inFlightFetches.delete(address);
        }
      });
    inFlightFetches.set(address, request);
    return request;
  }

  function applyLatestPage(feedStore: FeedStore, page: ParsedFills): void {
    const range = newestFillsCoverage(page, FILLS_PAGE_LIMIT);
    feedStore.getState().ingest(page.fills, coverageOf(range));
  }

  // An empty answer for a range that must hold a known fill contradicts what the feed already
  // has, so the range is not claimed as covered and the doubt is shown as a possible loss.
  function applyRange(
    feedStore: FeedStore,
    result: RangeFetchResult,
    mustHoldFill?: TimeRange,
  ): void {
    const feed = feedStore.getState();
    const isContradiction =
      mustHoldFill !== undefined &&
      result.rawCount === 0 &&
      result.failure === null &&
      feed.fills.some((fill) => fill.time >= mustHoldFill.start && fill.time <= mustHoldFill.end);
    if (isContradiction) {
      feed.ingest([], { possibleLossTimes: [mustHoldFill.start] });
      return;
    }
    feed.ingest(result.fills, {
      ...coverageOf(result.coveredRange),
      possibleLossTimes: result.possibleLossTimes,
    });
  }

  function clearRetryTimer(target: Selection): void {
    if (target.retryTimer !== null) {
      clearTimeout(target.retryTimer);
      target.retryTimer = null;
    }
  }

  // Upstream failures retry on their own a few times, then wait for the user's manual retry.
  function failSync(target: Selection): void {
    clearRetryTimer(target);
    target.needsResync = false;
    target.feedStore.getState().setSyncStatus('failed');
    if (target.retryAttempts >= MAX_AUTO_RETRIES) {
      return;
    }
    const delay = RETRY_BASE_MS * 2 ** target.retryAttempts;
    target.retryAttempts += 1;
    target.retryTimer = setTimeout(() => {
      target.retryTimer = null;
      void runSync(target);
    }, delay);
  }

  // Loads the newest fills if needed, then fills the holes newest-first within one page budget.
  // Status is `synced` only when no hole is left.
  async function syncPass(target: Selection): Promise<void> {
    // A pass that was aborted by pause() stays stale after resume() gives the selection a new controller.
    const signal = target.controller.signal;
    const isStillCurrent = (): boolean => isCurrent(target) && !signal.aborted;
    if (!isStillCurrent()) {
      return;
    }
    const { address, feedStore } = target;
    if (!loadedHistory.has(address)) {
      feedStore.getState().setSyncStatus('loading');
      markLoad('fetch:start');
      const page = await fetchLatest(address, 'user');
      if (!isStillCurrent()) {
        return;
      }
      if (page === null) {
        failSync(target);
        return;
      }
      markLoad('fetch:end');
      applyLatestPage(feedStore, page);
      markLoad('ingest:end');
      loadedHistory.add(address);
    }
    let pagesLeft = RECOVERY_MAX_PAGES;
    for (const gap of feedStore.getState().gaps) {
      if (pagesLeft <= 0) {
        break;
      }
      feedStore.getState().setSyncStatus('recovering');
      const result = await fetchRangeForward(
        requestQueue,
        address,
        gap.start,
        gap.end,
        signal,
        pagesLeft,
        'user',
      );
      if (!isStillCurrent()) {
        return;
      }
      applyRange(feedStore, result, gap);
      if (result.failure !== null) {
        failSync(target);
        return;
      }
      pagesLeft -= result.pageCount;
    }
    // Recovery may add many rows; the open wallet keeps its newest SELECTED_FILL_LIMIT.
    if (feedStore.getState().fills.length > SELECTED_FILL_LIMIT) {
      feedStore.getState().trimToLatest(SELECTED_FILL_LIMIT);
    }
    target.retryAttempts = 0;
    feedStore.getState().setSyncStatus(restingStatus(address));
  }

  // Passes never overlap; a request that arrives mid-pass (for example a new snapshot) runs once more.
  async function runSync(target: Selection): Promise<void> {
    clearRetryTimer(target);
    if (target.isSyncing) {
      target.needsResync = true;
      return;
    }
    target.isSyncing = true;
    const signal = target.controller.signal;
    try {
      do {
        target.needsResync = false;
        await syncPass(target);
      } while (target.needsResync && isCurrent(target));
    } catch {
      if (isCurrent(target) && !signal.aborted) {
        failSync(target);
      }
    } finally {
      target.isSyncing = false;
    }
  }

  // Closing a wallet drops its work and its older rows so only the open wallet holds a long list.
  function closeSelection(target: Selection): void {
    if (selection !== target) {
      return;
    }
    selection = null;
    target.controller.abort();
    clearRetryTimer(target);
    olderWindowMsByAddress.delete(target.address);
    const feed = target.feedStore.getState();
    feed.setFollowingLatest(true);
    feed.trimToLatest(CLOSED_WALLET_FILL_LIMIT);
    feed.setOlderStatus('idle');
    feed.setSyncStatus(restingStatus(target.address));
  }

  function initialOlderWindowMs(feed: FeedState): number {
    const newest = feed.fills[0];
    const oldest = feed.fills[feed.fills.length - 1];
    if (newest === undefined || oldest === undefined || newest.time <= oldest.time) {
      return FIRST_OLDER_WINDOW_MS;
    }
    // A busy wallet fills a page in minutes; asking for an hour would span many pages at once.
    const loadedSpan = newest.time - oldest.time;
    return Math.min(
      FIRST_OLDER_WINDOW_MS,
      Math.max(MIN_OLDER_WINDOW_MS, Math.floor(loadedSpan * 0.75)),
    );
  }

  function nextOlderWindowMs(windowMs: number, result: RangeFetchResult): number {
    // An empty window says nothing about how far back the next fill is, so it grows quickly
    // without jumping to the start of history; a non-full page means the window was too small.
    if (result.rawCount === 0) {
      // Past the cap a wider window cannot help, so the next request probes from the start.
      return windowMs >= MAX_OLDER_WINDOW_MS
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_OLDER_WINDOW_MS, windowMs * EMPTY_WINDOW_GROWTH_FACTOR);
    }
    return result.pageCount === 1 ? Math.min(MAX_OLDER_WINDOW_MS, windowMs * 2) : windowMs;
  }

  async function loadOlderPage(target: Selection): Promise<void> {
    const { address, feedStore } = target;
    const feed = feedStore.getState();
    const newestWindow = feed.windows[feed.windows.length - 1];
    // Loading older and syncing share one lock so they never fetch the same hole twice.
    if (
      feed.olderStatus === 'loading' ||
      feed.olderStatus === 'exhausted' ||
      feed.olderStatus === 'limit' ||
      target.isSyncing ||
      !loadedHistory.has(address) ||
      newestWindow === undefined
    ) {
      return;
    }
    if (feed.fills.length >= SELECTED_FILL_LIMIT) {
      feed.setOlderStatus('limit');
      return;
    }
    // A hole left by an earlier partial load is finished before anything older is requested.
    const gap = feed.gaps[0];
    if (gap === undefined && newestWindow.start <= 0) {
      feed.setOlderStatus('exhausted');
      return;
    }
    const windowMs = olderWindowMsByAddress.get(address) ?? initialOlderWindowMs(feed);
    const range = gap ?? {
      start: Math.max(0, newestWindow.start - windowMs),
      end: newestWindow.start,
    };

    const signal = target.controller.signal;
    target.isSyncing = true;
    feed.setOlderStatus('loading');
    try {
      const result = await fetchRangeForward(
        requestQueue,
        address,
        range.start,
        range.end,
        signal,
        // The [0, C] request is a probe for the start of history; a full page there is finished
        // later through the gap path.
        gap === undefined && range.start === 0 ? 1 : LOAD_OLDER_MAX_PAGES,
        'user',
      );
      if (!isCurrent(target) || signal.aborted) {
        return;
      }
      applyRange(feedStore, result, gap);
      if (gap === undefined && result.isComplete) {
        olderWindowMsByAddress.set(address, nextOlderWindowMs(windowMs, result));
      }
      const after = feedStore.getState();
      if (result.failure !== null) {
        after.setOlderStatus('failed');
        return;
      }
      if (after.fills.length > SELECTED_FILL_LIMIT) {
        after.trimToLatest(SELECTED_FILL_LIMIT);
        after.setOlderStatus('limit');
        return;
      }
      const reachedStart = after.windows[after.windows.length - 1]?.start === 0;
      after.setOlderStatus(reachedStart ? 'exhausted' : 'idle');
    } catch {
      // Only an abort throws here: the wallet was closed or the app paused, so nothing is left to update.
    } finally {
      target.isSyncing = false;
      if (target.needsResync && isCurrent(target)) {
        void runSync(target);
      }
    }
  }

  // Needed when a snapshot holds no perp fills; the request queue serializes and deprioritizes it.
  async function loadLatestInBackground(address: string): Promise<void> {
    const feedStore = feedStores.get(address);
    if (feedStore === undefined || loadedHistory.has(address) || selection?.address === address) {
      return;
    }
    const signal = currentSignal();
    feedStore.getState().setSyncStatus('loading');
    const page = await fetchLatest(address, 'background');
    // An opened wallet runs the same sync and owns the status from then on.
    if (signal.aborted || loadedHistory.has(address) || selection?.address === address) {
      return;
    }
    if (page === null) {
      feedStore.getState().setSyncStatus('failed');
      lazyHistoryRequested.delete(address);
      return;
    }
    applyLatestPage(feedStore, page);
    loadedHistory.add(address);
    feedStore.getState().trimToLatest(CLOSED_WALLET_FILL_LIMIT);
    feedStore.getState().setSyncStatus(restingStatus(address));
  }

  // A snapshot only holds the last 30 fills, so a wallet whose recent fills are all spot or
  // HIP-3 needs one REST call to learn its latest perp trade or that it has none.
  function requestLazyHistory(address: string): void {
    if (lazyHistoryRequested.has(address)) {
      return;
    }
    lazyHistoryRequested.add(address);
    void loadLatestInBackground(address);
  }

  function afterSnapshot(user: string, feedStore: FeedStore): void {
    if (feedStore.getState().fills.length === 0) {
      requestLazyHistory(user);
    }
    if (selection?.address === user) {
      void runSync(selection);
      return;
    }
    if (isSettledStatus(feedStore.getState().syncStatus)) {
      feedStore.getState().setSyncStatus(restingStatus(user));
    }
  }

  function handleSubscriptionChange(user: string, isSubscribed: boolean): void {
    const feed = feedStores.get(user)?.getState();
    if (feed === undefined) {
      return;
    }
    if (!isSubscribed) {
      liveHeadAddresses.delete(user);
    }
    if (!isSubscribed && feed.isSubscribed) {
      feed.freezeLiveCoverage();
    }
    feed.setSubscribed(isSubscribed);
    // Fills may be missed while unsubscribed; the next snapshot decides whether anything is.
    if (!isSubscribed && isSettledStatus(feed.syncStatus)) {
      feed.setSyncStatus('stale');
    }
  }

  async function loadRecords(): Promise<Record<string, WalletRecord>> {
    const records = await Promise.all(
      wallets.map((wallet) => loadWalletRecord(profileId, wallet.address)),
    );
    const byAddress: Record<string, WalletRecord> = {};
    wallets.forEach((wallet, index) => {
      const record = records[index];
      if (record !== undefined) {
        byAddress[wallet.address] = record;
      }
    });
    return byAddress;
  }

  // The record and its alerts are written in one call so an alert and its checkpoint stay atomic.
  function commitRecords(changed: Record<string, WalletRecord>): void {
    recordsStore.setState((state) => ({ byAddress: { ...state.byAddress, ...changed } }));
    for (const [address, record] of Object.entries(changed)) {
      saveWalletRecord(profileId, address, record);
    }
  }

  function commitRecord(address: string, record: WalletRecord): void {
    commitRecords({ [address]: record });
  }

  function clearBannerTimer(): void {
    if (bannerTimer !== null) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
  }

  function dismissBanner(): void {
    clearBannerTimer();
    bannerStore.setState({ latest: null });
  }

  function showBanner(address: string, alert: StoredAlert): void {
    clearBannerTimer();
    bannerStore.setState({ latest: { address, alert } });
    bannerTimer = setTimeout(dismissBanner, BANNER_DURATION_MS);
  }

  // Check and mark run in one synchronous pass over the batch, so a fill delivered twice
  // yields one alert.
  function evaluateLiveFills(address: string, fills: ParsedFills['fills']): void {
    const { isLoaded, byAddress } = recordsStore.getState();
    const record = byAddress[address];
    if (!isLoaded || record === undefined || record.rule === null || !record.rule.enabled) {
      return;
    }
    const initialCheckpoint = record.checkpoint ?? EMPTY_CHECKPOINT;
    let checkpoint = initialCheckpoint;
    const created: StoredAlert[] = [];
    const now = Date.now();
    for (const fill of fills) {
      const decision = decide(record.rule, checkpoint, fill, { isLive: true, isForeground, now });
      checkpoint = decision.checkpoint;
      if (decision.alert !== null) {
        created.push(decision.alert);
      }
    }
    if (checkpoint === initialCheckpoint) {
      return;
    }
    created.sort((a, b) => b.time - a.time);
    commitRecord(address, {
      ...record,
      checkpoint,
      alerts:
        created.length === 0
          ? record.alerts
          : [...created, ...record.alerts].slice(0, MAX_STORED_ALERTS),
    });
    const newest = created[0];
    if (newest !== undefined) {
      showBanner(address, newest);
    }
  }

  // A batch is judged by when it was received, so queued fills are delivered before the flag flips.
  function applyForeground(nextIsForeground: boolean): void {
    socket?.flushPending();
    isForeground = nextIsForeground;
  }

  function connect(): void {
    socket = createFeedSocket({
      // Errors arrive after the socket opens, so going live is the point where an old one is stale.
      onStatusChange: (status) =>
        connectionStore.setState(status === 'live' ? { status, lastError: null } : { status }),
      onError: (message) => connectionStore.setState({ lastError: message }),
      onSubscriptionChange: handleSubscriptionChange,
      onFills: (user, parsed, origin) => {
        const feedStore = feedStores.get(user);
        if (feedStore === undefined) {
          return;
        }
        if (origin === 'snapshot') {
          const range = snapshotHeadCoverage(parsed);
          if (range === null) {
            liveHeadAddresses.delete(user);
          } else {
            liveHeadAddresses.add(user);
          }
          feedStore.getState().ingest(parsed.fills, coverageOf(range));
          afterSnapshot(user, feedStore);
          return;
        }
        evaluateLiveFills(user, parsed.fills);
        feedStore.getState().ingest(parsed.fills);
        // After a drop the window stays frozen even if a batch was still queued.
        if (parsed.rawNewestTime !== null && liveHeadAddresses.has(user)) {
          feedStore.getState().extendLiveCoverage(parsed.rawNewestTime);
        }
        // The margins avoid trimming on every batch.
        const keptFillLimit =
          selection?.address === user ? SELECTED_FILL_LIMIT : CLOSED_WALLET_FILL_LIMIT;
        const margin = selection?.address === user ? LIVE_TRIM_MARGIN : CLOSED_WALLET_FILL_LIMIT;
        if (feedStore.getState().fills.length > keptFillLimit + margin) {
          feedStore.getState().trimToLatest(keptFillLimit);
        }
      },
    });
    for (const address of feedStores.keys()) {
      socket.subscribe(address);
    }
  }

  return {
    feedStores,
    connectionStore,
    filtersStore,
    clockStore,
    recordsStore,
    bannerStore,

    start: () => {
      if (isRunning) {
        return;
      }
      isRunning = true;
      const startEpoch = epoch;
      connectionStore.setState({ status: 'connecting', lastError: null });
      clockTimer = setInterval(() => clockStore.setState({ now: Date.now() }), CLOCK_INTERVAL_MS);
      void loadRecords().then((byAddress) => {
        if (epoch !== startEpoch) {
          return;
        }
        recordsStore.setState({ isLoaded: true, byAddress });
        if (!isPaused) {
          connect();
        }
      });
    },

    pause: () => {
      if (!isRunning || isPaused) {
        return;
      }
      isPaused = true;
      applyForeground(false);
      socket?.pause();
      if (clockTimer !== null) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
      dismissBanner();
      sessionController.abort();
      inFlightFetches.clear();
      lazyHistoryRequested.clear();
      for (const [address, feedStore] of feedStores) {
        const { syncStatus } = feedStore.getState();
        if (syncStatus === 'loading' || syncStatus === 'recovering') {
          feedStore.getState().setSyncStatus(restingStatus(address));
        }
      }
      if (selection !== null) {
        // Aborting keeps the selection; resume() re-syncs it from the next snapshot.
        selection.controller.abort();
        clearRetryTimer(selection);
        if (selection.feedStore.getState().olderStatus === 'loading') {
          selection.feedStore.getState().setOlderStatus('idle');
        }
      }
      if (socket === null) {
        connectionStore.setState({ status: 'paused' });
      }
    },

    resume: () => {
      applyForeground(true);
      if (!isRunning || !isPaused) {
        return;
      }
      isPaused = false;
      if (selection !== null) {
        selection.controller = new AbortController();
      }
      clockStore.setState({ now: Date.now() });
      clockTimer = setInterval(() => clockStore.setState({ now: Date.now() }), CLOCK_INTERVAL_MS);
      if (socket !== null) {
        socket.resume();
        return;
      }
      connectionStore.setState({ status: 'connecting' });
      if (recordsStore.getState().isLoaded) {
        connect();
      }
    },

    reconnectNow: () => socket?.reconnectNow(),

    dispose: () => {
      epoch += 1;
      isRunning = false;
      isPaused = false;
      sessionController.abort();
      socket?.dispose();
      socket = null;
      if (selection !== null) {
        closeSelection(selection);
      }
      if (clockTimer !== null) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
      dismissBanner();
      lazyHistoryRequested.clear();
      inFlightFetches.clear();
      loadedHistory.clear();
      olderWindowMsByAddress.clear();
      liveHeadAddresses.clear();
      filtersStore.setState({ byAddress: {} });
      recordsStore.setState({ isLoaded: false, byAddress: {} });
      for (const feedStore of feedStores.values()) {
        feedStore.getState().setSubscribed(false);
      }
    },

    openWallet: (address) => {
      const feedStore = feedStores.get(address);
      if (feedStore === undefined) {
        return () => {};
      }
      if (selection !== null) {
        closeSelection(selection);
      }
      const opened: Selection = {
        address,
        feedStore,
        controller: new AbortController(),
        retryTimer: null,
        retryAttempts: 0,
        isSyncing: false,
        needsResync: false,
      };
      selection = opened;
      // Only a first load is measured; reopening a loaded wallet has no fetch to split out.
      if (loadedHistory.has(address)) {
        cancelLoadMeasurement();
      } else {
        markLoad('wallet:open');
      }
      void runSync(opened);
      return () => closeSelection(opened);
    },

    loadOlder: (address) => {
      if (!isPaused && selection?.address === address) {
        void loadOlderPage(selection);
      }
    },

    retrySync: (address) => {
      if (!isPaused && selection?.address === address) {
        selection.retryAttempts = 0;
        void runSync(selection);
      }
    },

    setWalletFilters: (address, filters) =>
      filtersStore.setState((state) => ({ byAddress: { ...state.byAddress, [address]: filters } })),

    setForeground: applyForeground,

    saveAlertRule: (address, input) => {
      const threshold = parseThreshold(input.threshold);
      const { isLoaded, byAddress } = recordsStore.getState();
      if (!threshold.isValid || !isLoaded || !feedStores.has(address)) {
        return threshold;
      }
      const record = byAddress[address] ?? createDefaultRecord();
      const previous = record.rule;
      const isActivation =
        input.enabled &&
        (previous === null || !previous.enabled || previous.threshold !== threshold.value);
      // The device clock is the reference: fills at or after this time may alert.
      const activatedAt = isActivation || previous === null ? Date.now() : previous.activatedAt;
      commitRecord(address, {
        ...record,
        rule: { enabled: input.enabled, threshold: threshold.value, activatedAt },
      });
      return threshold;
    },

    markAlertRead: (address, alertId) => {
      const record = recordsStore.getState().byAddress[address];
      if (record === undefined || !record.alerts.some((a) => a.id === alertId && !a.read)) {
        return;
      }
      commitRecord(address, {
        ...record,
        alerts: record.alerts.map((a) => (a.id === alertId ? { ...a, read: true } : a)),
      });
    },

    markAllAlertsRead: () => {
      const changed: Record<string, WalletRecord> = {};
      for (const [address, record] of Object.entries(recordsStore.getState().byAddress)) {
        if (record.alerts.some((a) => !a.read)) {
          changed[address] = {
            ...record,
            alerts: record.alerts.map((a) => ({ ...a, read: true })),
          };
        }
      }
      if (Object.keys(changed).length > 0) {
        commitRecords(changed);
      }
    },

    dismissBanner,
  };
}

export const authStore = createStore<AuthState>(() => ({ status: 'restoring', profile: null }));

// Resolves the stored profile id against the known profiles, so an unknown or stale id means
// signed out rather than a session for a profile that does not exist.
export async function restoreAuth(): Promise<void> {
  const profile = findProfile((await loadActiveProfileId()) ?? '');
  if (authStore.getState().status !== 'restoring') {
    return;
  }
  authStore.setState(
    profile === undefined
      ? { status: 'signedOut', profile: null }
      : { status: 'signedIn', profile },
  );
}

export function signIn(profile: Profile): void {
  saveActiveProfileId(profile.id);
  authStore.setState({ status: 'signedIn', profile });
}

// Only the active-profile selection is cleared; the profile's stored rules, alerts and
// checkpoints stay for its next sign-in.
export function signOut(): void {
  clearActiveProfileId();
  authStore.setState({ status: 'signedOut', profile: null });
}

export function useAuth(): AuthState {
  return useStore(authStore);
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) {
    throw new Error('useSession must be used below the session provider');
  }
  return session;
}

export function useConnectionStatus(): ConnectionStatus {
  const { connectionStore } = useSession();
  return useStore(connectionStore, (state) => state.status);
}

export function useConnectionError(): string | null {
  const { connectionStore } = useSession();
  return useStore(connectionStore, (state) => state.lastError);
}

export function useWalletFeed<Selected>(
  address: string,
  selector: (state: FeedState) => Selected,
): Selected {
  const { feedStores } = useSession();
  const feedStore = feedStores.get(address);
  if (feedStore === undefined) {
    throw new Error(`No feed for wallet ${address}`);
  }
  return useStore(feedStore, selector);
}

export function useWalletFilters(address: string): WalletFilters {
  const { filtersStore } = useSession();
  return useStore(filtersStore, (state) => state.byAddress[address] ?? DEFAULT_FILTERS);
}

export function useUnreadAlertCount(): number {
  const { recordsStore } = useSession();
  return useStore(recordsStore, (state) =>
    Object.values(state.byAddress).reduce(
      (total, record) => total + record.alerts.filter((alert) => !alert.read).length,
      0,
    ),
  );
}

export function useNow(): number {
  const { clockStore } = useSession();
  return useStore(clockStore, (state) => state.now);
}
