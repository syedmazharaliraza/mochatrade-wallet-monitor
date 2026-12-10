import { FakeWebSocket } from '../../test/FakeWebSocket';
import { installFakeInfoApi, type FakeInfoApi } from '../../test/FakeInfoApi';
import {
  rawUserFillsFixtures,
  trader1Address,
  trader1ChronologicalFills,
  type RawFill,
} from '../../test/fixtures';
import { createDefaultRecord, type AlertRule } from '../storage/store';
import { DEFAULT_FILTERS, type FeedStore, type SyncStatus } from './feed';
import { parseFills } from './fills';
import { createRequestQueue } from './history';
import { createSession, type Session } from './session';

const walletA = { label: 'A', address: trader1Address };
const walletB = { label: 'B', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' };

const allHistory = trader1ChronologicalFills();
const recent = allHistory.slice(-2000);
const before = recent.slice(0, 1500);

function fail(message: string): never {
  throw new Error(message);
}

const rawBig = (rawUserFillsFixtures.trader1Full ?? [])[3] ?? fail('fixture');
const [big = fail('fixture')] = parseFills([rawBig]).fills;

function lastTime(fills: readonly RawFill[]): number {
  return (fills.at(-1) ?? fail('empty fixture')).time;
}

async function advance(ms: number): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
}

async function settle(): Promise<void> {
  await advance(0);
  await advance(0);
}

async function advanceUntil(condition: () => boolean, limitMs = 300_000): Promise<void> {
  for (let elapsed = 0; elapsed < limitMs && !condition(); elapsed += 1000) {
    await advance(1000);
  }
}

function feedOf(session: Session, address: string): FeedStore {
  return session.feedStores.get(address) ?? fail('unknown wallet');
}

function recordStatuses(store: FeedStore): SyncStatus[] {
  const statuses: SyncStatus[] = [];
  store.subscribe((state) => statuses.push(state.syncStatus));
  return statuses;
}

function subscriptionResponse(user: string): unknown {
  return {
    channel: 'subscriptionResponse',
    data: { method: 'subscribe', subscription: { type: 'userFills', user } },
  };
}

function snapshotFrame(user: string, fills: readonly RawFill[]): unknown {
  return { channel: 'userFills', data: { isSnapshot: true, user, fills: fills.slice(-30) } };
}

function liveFrame(user: string, fills: readonly unknown[]): unknown {
  return { channel: 'userFills', data: { user, fills } };
}

function goLive(snapshots: Record<string, readonly RawFill[]>): FakeWebSocket {
  const socket = FakeWebSocket.latest();
  socket.open();
  for (const [address, fills] of Object.entries(snapshots)) {
    socket.receive(subscriptionResponse(address));
    socket.receive(snapshotFrame(address, fills));
  }
  return socket;
}

function activeRule(): AlertRule {
  return { enabled: true, threshold: 1000, activatedAt: big.time - 1 };
}

describe('session lifecycle', () => {
  let session: Session;
  let api: FakeInfoApi;

  beforeEach(() => {
    jest.useFakeTimers();
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    jest.setSystemTime(lastTime(before) + 1000);
  });

  afterEach(() => {
    session.dispose();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  async function startSynced(wallets: (typeof walletA)[], open: string[]): Promise<FakeWebSocket> {
    api = installFakeInfoApi(Object.fromEntries(wallets.map((w) => [w.address, before])));
    session = createSession(wallets, 'alice', createRequestQueue());
    session.start();
    await settle();
    const socket = goLive(Object.fromEntries(wallets.map((w) => [w.address, before])));
    open.forEach((address) => session.openWallet(address));
    await settle();
    return socket;
  }

  // The wallet traded while the app was in the background.
  async function resumeAfterMissedFills(wallets: (typeof walletA)[]): Promise<FakeWebSocket> {
    jest.setSystemTime(lastTime(recent) + 1000);
    wallets.forEach((wallet) => api.setFills(wallet.address, recent));
    session.resume();
    await settle();
    return goLive(Object.fromEntries(wallets.map((w) => [w.address, recent])));
  }

  it('pause closes the socket and leaves no timers', async () => {
    const socket = await startSynced([walletA], [walletA.address]);
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    session.pause();
    expect(socket.closeCalls).toBe(1);
    expect(session.connectionStore.getState().status).toBe('paused');
    expect(jest.getTimerCount()).toBe(0);
    await advance(600_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  function withActiveRule(): void {
    session.recordsStore.setState({
      isLoaded: true,
      byAddress: { [walletA.address]: { ...createDefaultRecord(), rule: activeRule() } },
    });
  }

  function alertsOf(address: string): readonly unknown[] {
    return session.recordsStore.getState().byAddress[address]?.alerts ?? [];
  }

  it('a batch received while hidden is processed as background and never alerts after resume', async () => {
    const socket = await startSynced([walletA], []);
    withActiveRule();
    session.setForeground(false);
    socket.receive(liveFrame(walletA.address, [rawBig]));
    session.pause();

    const afterPause = session.recordsStore.getState().byAddress[walletA.address];
    expect(afterPause?.alerts).toEqual([]);
    expect(afterPause?.checkpoint?.keys.map((entry) => entry.key)).toEqual([big.key]);
    expect(
      feedOf(session, walletA.address)
        .getState()
        .fills.some((f) => f.key === big.key),
    ).toBe(true);

    session.resume();
    await settle();
    const second = goLive({ [walletA.address]: before });
    second.receive(liveFrame(walletA.address, [rawBig]));
    await advance(500);
    expect(alertsOf(walletA.address)).toEqual([]);
    expect(session.bannerStore.getState().latest).toBeNull();
  });

  it('a batch received while foreground and still queued at pause alerts once', async () => {
    const socket = await startSynced([walletA], []);
    withActiveRule();
    socket.receive(liveFrame(walletA.address, [rawBig]));
    session.pause();
    expect(alertsOf(walletA.address)).toHaveLength(1);

    session.resume();
    await settle();
    const second = goLive({ [walletA.address]: before });
    second.receive(liveFrame(walletA.address, [rawBig]));
    await advance(500);
    expect(alertsOf(walletA.address)).toHaveLength(1);
  });

  it('olderStatus resets to idle on pause so load older works after resume', async () => {
    // A full page leaves older history to ask for.
    api = installFakeInfoApi({ [walletA.address]: recent });
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    goLive({ [walletA.address]: recent });
    session.openWallet(walletA.address);
    await settle();
    const store = feedOf(session, walletA.address);
    expect(store.getState().syncStatus).toBe('synced');
    api.holdResponses = true;
    session.loadOlder(walletA.address);
    await settle();
    expect(store.getState().olderStatus).toBe('loading');

    session.pause();
    api.releaseHeld();
    await settle();
    expect(store.getState().olderStatus).toBe('idle');

    api.holdResponses = false;
    session.resume();
    await settle();
    goLive({ [walletA.address]: recent });
    await advanceUntil(() => store.getState().syncStatus === 'synced');
    const requestCount = api.requests.length;
    session.loadOlder(walletA.address);
    await settle();
    expect(api.requests.length).toBeGreaterThan(requestCount);
    await advanceUntil(() => store.getState().olderStatus !== 'loading', 60_000);
    expect(store.getState().olderStatus).not.toBe('loading');
  });

  it('the initial status is not stuck on paused after a resume that happened before the records loaded', async () => {
    api = installFakeInfoApi({ [walletA.address]: before });
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    session.pause();
    session.resume();
    await settle();
    expect(session.connectionStore.getState().status).not.toBe('paused');
    expect(FakeWebSocket.instances).toHaveLength(1);
    FakeWebSocket.latest().open();
    expect(session.connectionStore.getState().status).toBe('live');
  });

  it('records that finish loading while paused do not open a socket until resume', async () => {
    api = installFakeInfoApi({ [walletA.address]: before });
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    session.pause();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
    session.resume();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('a live fill delivered while not in the foreground is marked processed, no alert', async () => {
    const socket = await startSynced([walletA], []);
    session.recordsStore.setState({
      isLoaded: true,
      byAddress: { [walletA.address]: { ...createDefaultRecord(), rule: activeRule() } },
    });
    session.setForeground(false);
    socket.receive(liveFrame(walletA.address, [rawBig]));
    await advance(500);
    const record = session.recordsStore.getState().byAddress[walletA.address];
    expect(record?.alerts).toEqual([]);
    expect(record?.checkpoint?.keys).toHaveLength(1);

    session.setForeground(true);
    socket.receive(liveFrame(walletA.address, [rawBig]));
    await advance(500);
    expect(session.recordsStore.getState().byAddress[walletA.address]?.alerts).toEqual([]);
  });

  it('resume reconnects and recovers the selected wallet gap, recovering then synced', async () => {
    await startSynced([walletA], [walletA.address]);
    const store = feedOf(session, walletA.address);
    expect(store.getState().syncStatus).toBe('synced');
    const statuses = recordStatuses(store);

    session.pause();
    expect(store.getState().isSubscribed).toBe(false);
    expect(store.getState().syncStatus).toBe('stale');
    await resumeAfterMissedFills([walletA]);
    await advanceUntil(() => store.getState().syncStatus === 'synced');

    expect(session.connectionStore.getState().status).toBe('live');
    expect(statuses).toContain('recovering');
    expect(store.getState().gaps).toEqual([]);
    expect(store.getState().fills).toHaveLength(2000);
    expect(
      statuses.slice(statuses.indexOf('recovering')).filter((status) => status === 'failed'),
    ).toEqual([]);
  });

  it('other wallets become stale after resume until opened', async () => {
    await startSynced([walletA, walletB], [walletB.address]);
    session.openWallet(walletA.address);
    await settle();
    const store = feedOf(session, walletB.address);
    expect(store.getState().syncStatus).toBe('synced');

    session.pause();
    await resumeAfterMissedFills([walletA, walletB]);
    await advanceUntil(() => feedOf(session, walletA.address).getState().syncStatus === 'synced');
    expect(store.getState().syncStatus).toBe('stale');
    expect(
      api.requests.filter((r) => r.type === 'userFillsByTime' && r.user === walletB.address),
    ).toHaveLength(0);

    session.openWallet(walletB.address);
    await advanceUntil(() => store.getState().syncStatus === 'synced');
    expect(store.getState().gaps).toEqual([]);
  });

  it('pause and resume are idempotent', async () => {
    await startSynced([walletA], [walletA.address]);
    session.resume();
    expect(FakeWebSocket.instances).toHaveLength(1);

    session.pause();
    session.pause();
    expect(FakeWebSocket.instances[0]?.closeCalls).toBe(1);
    expect(session.connectionStore.getState().status).toBe('paused');

    session.resume();
    session.resume();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    session.pause();
    expect(FakeWebSocket.instances[1]?.closeCalls).toBe(1);
  });

  it('pause before start and resume before start do nothing', () => {
    api = installFakeInfoApi({ [walletA.address]: before });
    session = createSession([walletA], 'alice', createRequestQueue());
    session.pause();
    session.resume();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('dispose after pause leaves nothing running', async () => {
    await startSynced([walletA], [walletA.address]);
    session.pause();
    session.dispose();
    expect(jest.getTimerCount()).toBe(0);
    session.resume();
    await advance(600_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances.filter((s) => s.readyState === FakeWebSocket.OPEN)).toEqual([]);
  });

  it('a history response aborted by pause does not mark the sync failed after resume', async () => {
    api = installFakeInfoApi({ [walletA.address]: recent });
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    goLive({ [walletA.address]: before });
    api.holdResponses = true;
    session.openWallet(walletA.address);
    await settle();
    const store = feedOf(session, walletA.address);
    const statuses = recordStatuses(store);
    expect(store.getState().syncStatus).toBe('loading');

    session.pause();
    api.releaseHeld();
    await settle();
    expect(store.getState().syncStatus).not.toBe('failed');

    api.holdResponses = false;
    session.resume();
    await settle();
    goLive({ [walletA.address]: recent });
    await advanceUntil(() => store.getState().syncStatus === 'synced');
    expect(statuses).not.toContain('failed');
    expect(store.getState().fills).toHaveLength(2000);
    // No retry timer from the aborted request may survive.
    const requestCount = api.requests.length;
    await advance(40_000);
    expect(api.requests).toHaveLength(requestCount);
    expect(store.getState().syncStatus).toBe('synced');
  });

  it('reconnectNow skips the remaining backoff but is a no-op while paused', async () => {
    const first = await startSynced([walletA], []);
    first.serverClose();
    expect(session.connectionStore.getState().status).toBe('reconnecting');
    expect(FakeWebSocket.instances).toHaveLength(1);
    session.reconnectNow();
    expect(FakeWebSocket.instances).toHaveLength(2);
    session.reconnectNow();
    expect(FakeWebSocket.instances).toHaveLength(2);

    FakeWebSocket.latest().serverClose();
    session.pause();
    session.reconnectNow();
    await advance(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(session.connectionStore.getState().status).toBe('paused');
  });

  it('screen data and filters survive pause and resume', async () => {
    await startSynced([walletA], [walletA.address]);
    const store = feedOf(session, walletA.address);
    const filters = { ...DEFAULT_FILTERS, symbol: 'BTC' };
    session.setWalletFilters(walletA.address, filters);
    const fillsBefore = store.getState().fills;

    session.pause();
    expect(store.getState().fills).toBe(fillsBefore);
    session.resume();
    await settle();
    expect(session.filtersStore.getState().byAddress[walletA.address]).toEqual(filters);
    expect(store.getState().fills).toEqual(fillsBefore);
  });
});
