import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { WalletConfig } from '../config/wallets';
import { createFeedStore, type FeedState, type FeedStore } from './feed';
import type { ParsedFills } from './fills';
import { fetchUserFills } from './history';
import { createFeedSocket, type ConnectionStatus, type FeedSocket } from './socket';

interface ConnectionState {
  status: ConnectionStatus;
  lastError: string | null;
}

export interface Session {
  feedStores: ReadonlyMap<string, FeedStore>;
  connectionStore: StoreApi<ConnectionState>;
  start: () => void;
  dispose: () => void;
  openWallet: (address: string) => () => void;
}

export function createSession(wallets: readonly WalletConfig[]): Session {
  const feedStores = new Map<string, FeedStore>();
  for (const wallet of wallets) {
    feedStores.set(wallet.address, createFeedStore());
  }
  const connectionStore = createStore<ConnectionState>(() => ({
    status: 'connecting',
    lastError: null,
  }));
  const lazyHistoryQueue: string[] = [];
  const lazyHistoryRequested = new Set<string>();
  const inFlightFetches = new Map<string, Promise<ParsedFills | null>>();
  let sessionController = new AbortController();
  let socket: FeedSocket | null = null;
  let isDrainingLazyQueue = false;

  // Screens open wallets in effects that run before the session starts (and again after a
  // StrictMode dispose), so a fresh controller is made on demand once the old one was aborted.
  function currentSignal(): AbortSignal {
    if (sessionController.signal.aborted) {
      sessionController = new AbortController();
    }
    return sessionController.signal;
  }

  // One request per wallet at a time: a lazy load and an opened wallet share the same response.
  function fetchHistory(address: string): Promise<ParsedFills | null> {
    const inFlight = inFlightFetches.get(address);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const request: Promise<ParsedFills | null> = fetchUserFills(address, currentSignal())
      .catch(() => null)
      .finally(() => {
        if (inFlightFetches.get(address) === request) {
          inFlightFetches.delete(address);
        }
      });
    inFlightFetches.set(address, request);
    return request;
  }

  // A response is only ingested while `isCurrent()` holds, so a late one cannot touch the screen.
  async function loadHistory(address: string, isCurrent: () => boolean): Promise<void> {
    const feedStore = feedStores.get(address);
    if (feedStore === undefined) {
      return;
    }
    const signal = currentSignal();
    feedStore.getState().setSyncStatus('loading');
    const parsed = await fetchHistory(address);
    if (signal.aborted || !isCurrent()) {
      return;
    }
    if (parsed === null) {
      feedStore.getState().setSyncStatus('failed');
      return;
    }
    feedStore.getState().ingest(parsed.fills, 'history');
    feedStore.getState().setSyncStatus('synced');
  }

  // Requests run one at a time: full pages are heavy and five parallel ones trip the rate limit.
  async function drainLazyHistoryQueue(): Promise<void> {
    if (isDrainingLazyQueue) {
      return;
    }
    isDrainingLazyQueue = true;
    const signal = currentSignal();
    while (!signal.aborted) {
      const address = lazyHistoryQueue.shift();
      if (address === undefined) {
        break;
      }
      const feedStore = feedStores.get(address);
      if (feedStore === undefined || feedStore.getState().syncStatus === 'synced') {
        continue;
      }
      await loadHistory(address, () => true);
      if (feedStore.getState().syncStatus === 'failed') {
        lazyHistoryRequested.delete(address);
      }
    }
    isDrainingLazyQueue = false;
  }

  // A snapshot only holds the last 30 fills, so a wallet whose recent fills are all spot or
  // HIP-3 needs one REST call to learn its latest perp trade or that it has none.
  function requestLazyHistory(address: string): void {
    if (lazyHistoryRequested.has(address)) {
      return;
    }
    lazyHistoryRequested.add(address);
    lazyHistoryQueue.push(address);
    void drainLazyHistoryQueue();
  }

  return {
    feedStores,
    connectionStore,

    start: () => {
      if (socket !== null) {
        return;
      }
      connectionStore.setState({ status: 'connecting', lastError: null });
      socket = createFeedSocket({
        // Errors arrive after the socket opens, so going live is the point where an old one is stale.
        onStatusChange: (status) =>
          connectionStore.setState(status === 'live' ? { status, lastError: null } : { status }),
        onError: (message) => connectionStore.setState({ lastError: message }),
        onSubscriptionChange: (user, isSubscribed) => {
          feedStores.get(user)?.getState().setSubscribed(isSubscribed);
        },
        onFills: (user, parsed, origin) => {
          const feedStore = feedStores.get(user);
          if (feedStore === undefined) {
            return;
          }
          feedStore.getState().ingest(parsed.fills, origin);
          if (origin === 'snapshot' && feedStore.getState().fills.length === 0) {
            requestLazyHistory(user);
          }
        },
      });
      for (const address of feedStores.keys()) {
        socket.subscribe(address);
      }
    },

    dispose: () => {
      sessionController.abort();
      lazyHistoryQueue.length = 0;
      lazyHistoryRequested.clear();
      inFlightFetches.clear();
      socket?.dispose();
      socket = null;
      for (const feedStore of feedStores.values()) {
        feedStore.getState().setSubscribed(false);
      }
    },

    openWallet: (address) => {
      const feedStore = feedStores.get(address);
      if (feedStore === undefined) {
        return () => {};
      }
      const statusBeforeOpen = feedStore.getState().syncStatus;
      let isOpen = true;
      void loadHistory(address, () => isOpen);
      return () => {
        if (!isOpen) {
          return;
        }
        isOpen = false;
        // Only undo our own "loading"; a lazy load may have finished the wallet meanwhile.
        if (feedStore.getState().syncStatus === 'loading') {
          feedStore.getState().setSyncStatus(statusBeforeOpen);
        }
      };
    },
  };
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
