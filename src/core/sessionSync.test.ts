import { FakeWebSocket } from '../../test/FakeWebSocket';
import { installFakeInfoApi, type FakeInfoApi } from '../../test/FakeInfoApi';
import {
  shiftedCopy,
  trader1Address,
  trader1ChronologicalFills,
  type RawFill,
} from '../../test/fixtures';
import type { FeedStore, SyncStatus } from './feed';
import { createRequestQueue } from './history';
import { createSession, type Session } from './session';

const walletA = { label: 'A', address: trader1Address };
const walletB = { label: 'B', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' };

const allHistory = trader1ChronologicalFills();
// The newest 2000 real fills, oldest first: what a `userFills` page holds for this wallet.
const recent = allHistory.slice(-2000);

function timeOf(fills: readonly RawFill[], index: number): number {
  const fill = fills.at(index);
  if (fill === undefined) throw new Error(`no fill at ${index}`);
  return fill.time;
}

async function advance(ms: number): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
}

// Lets chained promises and zero-delay timers run without moving the clock meaningfully.
async function settle(): Promise<void> {
  await advance(0);
  await advance(0);
}

async function advanceUntil(condition: () => boolean, limitMs = 600_000): Promise<void> {
  for (let elapsed = 0; elapsed < limitMs && !condition(); elapsed += 1000) {
    await advance(1000);
  }
}

function feedOf(session: Session, address: string): FeedStore {
  const store = session.feedStores.get(address);
  if (store === undefined) throw new Error('unknown wallet');
  return store;
}

interface StatusLogEntry {
  status: SyncStatus;
  gapCount: number;
}

// Every state the store passes through, so an invariant can be checked at each step and not only
// at the end of a scenario.
function recordStates(store: FeedStore): StatusLogEntry[] {
  const log: StatusLogEntry[] = [];
  store.subscribe((state) => log.push({ status: state.syncStatus, gapCount: state.gaps.length }));
  return log;
}

function expectNeverSyncedWithHole(log: readonly StatusLogEntry[]): void {
  expect(log.filter((entry) => entry.status === 'synced' && entry.gapCount > 0)).toEqual([]);
}

function snapshotFrame(user: string, fills: readonly RawFill[]): unknown {
  return { channel: 'userFills', data: { isSnapshot: true, user, fills: fills.slice(-30) } };
}

function liveFrame(user: string, fills: readonly RawFill[]): unknown {
  return { channel: 'userFills', data: { user, fills } };
}

function subscriptionResponse(user: string): unknown {
  return {
    channel: 'subscriptionResponse',
    data: { method: 'subscribe', subscription: { type: 'userFills', user } },
  };
}

// Opens the newest fake socket and acknowledges every wallet, like the real server does.
function connect(
  session: Session,
  history: Record<string, readonly RawFill[] | null>,
): FakeWebSocket {
  const socket = FakeWebSocket.latest();
  socket.open();
  for (const [address, fills] of Object.entries(history)) {
    socket.receive(subscriptionResponse(address));
    if (fills !== null) {
      socket.receive(snapshotFrame(address, fills));
    }
  }
  expect(session.connectionStore.getState().status).toBe('live');
  return socket;
}

// Answers pings so a long scenario is not cut short by the liveness check.
async function advanceWithPongs(totalMs: number): Promise<void> {
  for (let elapsed = 0; elapsed < totalMs; elapsed += 5000) {
    await advance(5000);
    const socket = FakeWebSocket.instances.at(-1);
    if (socket !== undefined && socket.readyState === FakeWebSocket.OPEN) {
      socket.receive({ channel: 'pong' });
    }
  }
}

describe('session sync', () => {
  let session: Session;
  let api: FakeInfoApi;

  beforeEach(() => {
    jest.useFakeTimers();
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    jest.setSystemTime(timeOf(recent, -1) + 1000);
  });

  afterEach(() => {
    session.dispose();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe('merging history, snapshot and live fills', () => {
    it('live fill arriving before the history response is shown once', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      api.holdResponses = true;
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: null });
      session.openWallet(walletA.address);
      await settle();
      const newest = recent.at(-1);
      if (newest === undefined) throw new Error('fixture is empty');
      FakeWebSocket.latest().receive(liveFrame(walletA.address, [newest]));
      await advance(200);
      expect(feedOf(session, walletA.address).getState().fills).toHaveLength(1);

      api.releaseHeld();
      await settle();
      const { fills, syncStatus } = feedOf(session, walletA.address).getState();
      expect(fills).toHaveLength(2000);
      expect(
        fills.filter((fill) => fill.time === newest.time && fill.tid === newest.tid),
      ).toHaveLength(1);
      expect(syncStatus).toBe('synced');
    });

    it('overlapping snapshot and history produce no duplicates and one window', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: recent });
      session.openWallet(walletA.address);
      await settle();
      const state = feedOf(session, walletA.address).getState();
      expect(state.fills).toHaveLength(2000);
      expect(new Set(state.fills.map((fill) => fill.key)).size).toBe(2000);
      expect(state.windows).toHaveLength(1);
      expect(state.gaps).toEqual([]);
      expect(state.syncStatus).toBe('synced');
    });

    it('a snapshot that arrives after the history response overlaps it without duplicates', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: null });
      session.openWallet(walletA.address);
      await settle();
      FakeWebSocket.latest().receive(snapshotFrame(walletA.address, recent));
      await settle();
      const state = feedOf(session, walletA.address).getState();
      expect(state.fills).toHaveLength(2000);
      expect(state.windows).toHaveLength(1);
      expect(state.syncStatus).toBe('synced');
    });
  });

  describe('recovery after a reconnect', () => {
    const before = recent.slice(0, 1500);

    async function openAndDisconnect(
      wallets: (typeof walletA)[],
      open: string[],
    ): Promise<FakeWebSocket> {
      api = installFakeInfoApi(Object.fromEntries(wallets.map((w) => [w.address, before])));
      jest.setSystemTime(timeOf(before, -1) + 1000);
      session = createSession(wallets, 'alice', createRequestQueue());
      session.start();
      await settle();
      const snapshots = Object.fromEntries(wallets.map((w) => [w.address, before]));
      const socket = connect(session, snapshots);
      open.forEach((address) => session.openWallet(address));
      await settle();
      return socket;
    }

    // The wallet traded for another stretch while the socket was down; the new snapshot only shows
    // the last 30 of it, leaving a hole between what was known and the snapshot.
    async function reconnectAfterMissingFills(
      first: FakeWebSocket,
      wallets: (typeof walletA)[],
    ): Promise<void> {
      first.serverClose();
      jest.setSystemTime(timeOf(recent, -1) + 1000);
      wallets.forEach((w) => api.setFills(w.address, recent));
      await advance(1500);
      const snapshots = Object.fromEntries(wallets.map((w) => [w.address, recent]));
      connect(session, snapshots);
    }

    it('fills the hole of the selected wallet through recovering and ends synced with no gap', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      expect(store.getState().syncStatus).toBe('synced');
      const log = recordStates(store);

      await reconnectAfterMissingFills(first, [walletA]);
      await advanceUntil(() => store.getState().syncStatus === 'synced');

      const state = store.getState();
      expect(log.some((entry) => entry.status === 'recovering')).toBe(true);
      expect(state.syncStatus).toBe('synced');
      expect(state.gaps).toEqual([]);
      expect(state.fills).toHaveLength(2000);
      expect(api.requests.some((request) => request.type === 'userFillsByTime')).toBe(true);
      expectNeverSyncedWithHole(log);
    });

    it('never reports synced while a hole remains, even when recovery is delayed', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      const log = recordStates(store);
      api.holdResponses = true;
      await reconnectAfterMissingFills(first, [walletA]);
      await advance(30_000);
      expect(store.getState().gaps.length).toBeGreaterThan(0);
      expect(store.getState().syncStatus).not.toBe('synced');
      api.holdResponses = false;
      api.releaseHeld();
      await advanceUntil(() => store.getState().syncStatus === 'synced');
      expect(store.getState().gaps).toEqual([]);
      expectNeverSyncedWithHole(log);
    });

    it('goes failed on an upstream error, retries three times on its own, then waits for a manual retry', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      const log = recordStates(store);
      api.faults.push('http500', 'http500', 'http500', 'http500');

      await reconnectAfterMissingFills(first, [walletA]);
      await advanceUntil(() => store.getState().syncStatus === 'failed');
      expect(store.getState().syncStatus).toBe('failed');

      await advanceWithPongs(600_000);
      const recoveryRequests = () =>
        api.requests.filter((request) => request.type === 'userFillsByTime').length;
      expect(recoveryRequests()).toBe(4);
      expect(store.getState().syncStatus).toBe('failed');
      expect(store.getState().gaps.length).toBeGreaterThan(0);

      session.retrySync(walletA.address);
      await advanceUntil(() => store.getState().syncStatus === 'synced', 300_000);
      expect(store.getState().syncStatus).toBe('synced');
      expect(store.getState().gaps).toEqual([]);
      expect(store.getState().fills).toHaveLength(2000);
      expectNeverSyncedWithHole(log);
    });

    it('recovers by itself when a retry succeeds before the limit', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      api.faults.push('http429');
      await reconnectAfterMissingFills(first, [walletA]);
      await advanceUntil(() => store.getState().syncStatus === 'synced');
      expect(store.getState().gaps).toEqual([]);
      expect(store.getState().fills).toHaveLength(2000);
    });

    it('treats an unparsable response body as an upstream failure, not as an empty range', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      api.faults.push('badJson');
      await reconnectAfterMissingFills(first, [walletA]);
      await advanceUntil(() => store.getState().syncStatus === 'failed', 60_000);
      expect(store.getState().syncStatus).toBe('failed');
      expect(store.getState().gaps.length).toBeGreaterThan(0);
    });

    it('marks a wallet that is not open stale and recovers it when it is opened', async () => {
      const first = await openAndDisconnect([walletA, walletB], [walletB.address]);
      const store = feedOf(session, walletB.address);
      expect(store.getState().syncStatus).toBe('synced');
      // Leaving the wallet is what makes it a "not selected" wallet.
      const stopOpen = session.openWallet(walletA.address);
      await settle();
      const log = recordStates(store);

      await reconnectAfterMissingFills(first, [walletA, walletB]);
      await advanceUntil(() => feedOf(session, walletA.address).getState().syncStatus === 'synced');
      expect(store.getState().syncStatus).toBe('stale');
      expect(store.getState().gaps.length).toBeGreaterThan(0);
      expect(
        api.requests.filter(
          (request) => request.type === 'userFillsByTime' && request.user === walletB.address,
        ),
      ).toHaveLength(0);

      stopOpen();
      session.openWallet(walletB.address);
      await advanceUntil(() => store.getState().syncStatus === 'synced');
      expect(store.getState().gaps).toEqual([]);
      expect(log.some((entry) => entry.status === 'recovering')).toBe(true);
      expectNeverSyncedWithHole(log);
    });

    it('declares a possible loss and ends partial when a range that must hold a known fill comes back empty', async () => {
      const first = await openAndDisconnect([walletA], [walletA.address]);
      const store = feedOf(session, walletA.address);
      const log = recordStates(store);
      api.isByTimeEmpty = true;
      await reconnectAfterMissingFills(first, [walletA]);
      await advanceUntil(() => store.getState().syncStatus === 'partial', 120_000);
      expect(store.getState().syncStatus).toBe('partial');
      expect(store.getState().possibleLossTimes.length).toBeGreaterThan(0);
      expectNeverSyncedWithHole(log);
    });

    it('does not take the device clock as coverage, so a fast clock cannot hide a hole', async () => {
      api = installFakeInfoApi({ [walletA.address]: before });
      jest.setSystemTime(timeOf(before, -1) + 3_600_000);
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: before });
      session.openWallet(walletA.address);
      await settle();
      const deviceNow = Date.now();
      const { windows } = feedOf(session, walletA.address).getState();
      expect(windows.every((window) => window.end !== deviceNow)).toBe(true);
    });
  });

  describe('coverage regressions', () => {
    it('a live batch queued at disconnect does not re-extend the frozen coverage', async () => {
      const known = recent.slice(0, 1500);
      const lateFill = recent[1500];
      if (lateFill === undefined) throw new Error('fixture is too small');
      api = installFakeInfoApi({ [walletA.address]: known });
      jest.setSystemTime(timeOf(known, -1) + 1000);
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      const socket = connect(session, { [walletA.address]: known });
      session.openWallet(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);

      // The frame is batched for 120 ms; the connection drops before the batch is delivered.
      socket.receive(liveFrame(walletA.address, [lateFill]));
      socket.serverClose();
      const frozenEnd = store.getState().windows.at(-1)?.end;
      expect(frozenEnd).toBe(timeOf(known, -1) - 1);
      await advance(200);

      expect(store.getState().fills.some((fill) => fill.tid === lateFill.tid)).toBe(true);
      expect(store.getState().windows.at(-1)?.end).toBe(frozenEnd);
    });

    it('[0, C] older request fetches at most one page', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.openWallet(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      let probeRequestCount: number | null = null;
      for (let call = 0; call < 20 && probeRequestCount === null; call += 1) {
        const requestsBefore = api.requests.length;
        session.loadOlder(walletA.address);
        await advance(0);
        await advanceUntil(() => store.getState().olderStatus !== 'loading', 300_000);
        const made = api.requests.slice(requestsBefore);
        if (made[0]?.startTime === 0) {
          probeRequestCount = made.length;
        }
      }
      expect(probeRequestCount).toBe(1);
    });

    it('a full snapshot within one millisecond claims only the millisecond after it', async () => {
      const template = recent.at(-1);
      if (template === undefined) throw new Error('fixture is empty');
      const sameMillisecond = Array.from({ length: 30 }, (_unused, index) => ({
        ...template,
        tid: template.tid + 1 + index,
      }));
      api = installFakeInfoApi({ [walletA.address]: [] });
      jest.setSystemTime(template.time + 1000);
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: sameMillisecond });
      const state = feedOf(session, walletA.address).getState();
      expect(state.fills).toHaveLength(30);
      // Millisecond t may hold more fills than the 30 shown, so it stays uncovered.
      expect(state.windows).toEqual([{ start: template.time + 1, end: template.time + 1 }]);
    });

    it('a coverage-less snapshot after reconnect cannot hide the disconnect gap', async () => {
      const known = recent.slice(0, 1500);
      const knownNewestTime = timeOf(known, -1);
      const template = recent.at(-1);
      if (template === undefined) throw new Error('fixture is empty');
      const reconnectTime = knownNewestTime + 600_000;
      const sameMillisecond = Array.from({ length: 30 }, (_unused, index) => ({
        ...template,
        time: reconnectTime,
        tid: template.tid + 1 + index,
      }));
      api = installFakeInfoApi({ [walletA.address]: known });
      jest.setSystemTime(knownNewestTime + 1000);
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      const first = connect(session, { [walletA.address]: known });
      session.openWallet(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      const log = recordStates(store);
      expect(store.getState().syncStatus).toBe('synced');

      first.serverClose();
      jest.setSystemTime(reconnectTime + 1000);
      api.setFills(walletA.address, [...known, ...sameMillisecond]);
      api.holdResponses = true;
      await advance(1500);
      connect(session, { [walletA.address]: sameMillisecond });
      const liveFill = { ...template, time: reconnectTime + 5, tid: template.tid + 500 };
      FakeWebSocket.latest().receive(liveFrame(walletA.address, [liveFill]));
      await advance(300);

      expect(store.getState().gaps.length).toBeGreaterThan(0);
      expect(store.getState().syncStatus).not.toBe('synced');

      api.holdResponses = false;
      api.releaseHeld();
      await advanceUntil(() => store.getState().syncStatus === 'synced');
      const byTimeRequests = api.requests.filter((request) => request.type === 'userFillsByTime');
      // The newest known millisecond is fetched again, inclusively, up to the same-millisecond snapshot.
      expect(
        byTimeRequests.some(
          (request) =>
            (request.startTime ?? Infinity) <= knownNewestTime &&
            (request.endTime ?? 0) >= reconnectTime,
        ),
      ).toBe(true);
      expect(store.getState().gaps).toEqual([]);
      expectNeverSyncedWithHole(log);
    });
  });

  describe('request timeout', () => {
    it('treats a request that never answers as an upstream failure', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      api.holdResponses = true;
      session = createSession([walletA], 'alice', createRequestQueue());
      session.openWallet(walletA.address);
      await advance(20_500);
      expect(feedOf(session, walletA.address).getState().syncStatus).toBe('failed');
    });
  });

  describe('load older', () => {
    function openSelected(address: string): () => void {
      return session.openWallet(address);
    }

    async function loadOlderOnce(address: string): Promise<void> {
      session.loadOlder(address);
      const store = feedOf(session, address);
      await advance(0);
      await advanceUntil(() => store.getState().olderStatus !== 'loading', 300_000);
    }

    it('extends the loaded history backward, closes any hole a probe leaves, and never duplicates', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      const oldestStarts: number[] = [];
      let calls = 0;
      while (store.getState().olderStatus !== 'exhausted' && calls < 20) {
        const gapBefore = store.getState().gaps[0];
        const requestsBefore = api.requests.length;
        await loadOlderOnce(walletA.address);
        calls += 1;
        oldestStarts.push(store.getState().windows[0]?.start ?? -1);
        if (gapBefore !== undefined) {
          // A hole is finished before anything older is requested.
          const firstRequest = api.requests[requestsBefore];
          expect(firstRequest?.startTime).toBe(gapBefore.start);
          expect(firstRequest?.endTime).toBe(gapBefore.end);
        }
      }
      oldestStarts.slice(1).forEach((start, index) => {
        expect(start).toBeLessThanOrEqual(oldestStarts[index] ?? -1);
      });
      expect(store.getState().olderStatus).toBe('exhausted');
      expect(store.getState().windows).toHaveLength(1);
      expect(store.getState().gaps).toEqual([]);
      const keys = store.getState().fills.map((fill) => fill.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toHaveLength(allHistory.length);
    });

    it('reaches the start of history, loads all of it and then stops asking', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      let calls = 0;
      while (store.getState().olderStatus !== 'exhausted' && calls < 30) {
        await loadOlderOnce(walletA.address);
        calls += 1;
      }
      expect(store.getState().olderStatus).toBe('exhausted');
      expect(store.getState().fills).toHaveLength(allHistory.length);
      expect(store.getState().windows[0]?.start).toBe(0);
      const requestsBefore = api.requests.length;
      await loadOlderOnce(walletA.address);
      expect(api.requests).toHaveLength(requestsBefore);
    });

    it('an empty older window grows geometrically instead of jumping to the start of history', async () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const template = recent.at(-1);
      if (template === undefined) throw new Error('fixture is empty');
      const ancientFill = {
        ...template,
        time: timeOf(recent, 0) - 400 * dayMs,
        tid: template.tid + 777_777,
      };
      api = installFakeInfoApi({ [walletA.address]: [ancientFill, ...recent] });
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      const widths: number[] = [];
      let probeStartedAtWidth: number | null = null;
      for (let call = 0; call < 40 && store.getState().olderStatus !== 'exhausted'; call += 1) {
        const requestsBefore = api.requests.length;
        await loadOlderOnce(walletA.address);
        const first = api.requests[requestsBefore];
        if (first?.startTime === undefined || first.endTime === undefined) continue;
        if (first.startTime === 0) {
          probeStartedAtWidth ??= widths.at(-1) ?? 0;
          continue;
        }
        widths.push(first.endTime - first.startTime);
      }
      // The first request re-reads the boundary millisecond, which is already loaded, so it is not
      // empty and only doubles. Every later empty window is 8 times wider until the 30-day cap.
      const emptyGrowth = widths
        .slice(1)
        .slice(0, widths.slice(1).findIndex((width) => width >= 30 * dayMs) + 1);
      emptyGrowth.slice(1).forEach((width, index) => {
        const previous = emptyGrowth[index] ?? 0;
        expect(width).toBe(Math.min(30 * dayMs, previous * 8));
      });
      expect(emptyGrowth.length).toBeGreaterThan(2);
      // The start-of-history probe only follows an empty window at the cap.
      expect(probeStartedAtWidth).toBe(30 * dayMs);
      expect(store.getState().fills.some((fill) => fill.tid === ancientFill.tid)).toBe(true);
    });

    it('reaches the start of a history that begins soon after the epoch', async () => {
      const shift = -(timeOf(allHistory, 0) - 600_000);
      const early = shiftedCopy(allHistory, shift, 0);
      api = installFakeInfoApi({ [walletA.address]: early });
      jest.setSystemTime(timeOf(early, -1) + 1000);
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      let calls = 0;
      while (store.getState().olderStatus !== 'exhausted' && calls < 30) {
        await loadOlderOnce(walletA.address);
        calls += 1;
      }
      expect(store.getState().olderStatus).toBe('exhausted');
      expect(store.getState().fills).toHaveLength(early.length);
    });

    it('stops at 10,000 rows and reports the limit', async () => {
      const copies = [0, 1, 2].map((index) => shiftedCopy(allHistory, -index * 7_200_000, index));
      api = installFakeInfoApi({ [walletA.address]: copies.flat() });
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      let calls = 0;
      while (store.getState().olderStatus !== 'limit' && calls < 40) {
        await loadOlderOnce(walletA.address);
        calls += 1;
      }
      expect(store.getState().olderStatus).toBe('limit');
      // A tie at the cut is never split, so a few extra rows are allowed.
      expect(store.getState().fills.length).toBeGreaterThanOrEqual(10_000);
      expect(store.getState().fills.length).toBeLessThan(10_050);
      const requestsBefore = api.requests.length;
      await loadOlderOnce(walletA.address);
      expect(api.requests).toHaveLength(requestsBefore);
    });

    it('marks load older failed on an upstream error and works again on the next try', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      api.faults.push('http500');
      await loadOlderOnce(walletA.address);
      expect(store.getState().olderStatus).toBe('failed');
      expect(store.getState().fills).toHaveLength(2000);
      await loadOlderOnce(walletA.address);
      expect(store.getState().olderStatus).not.toBe('failed');
    });

    it('drops a load-older response that arrives after the wallet was closed', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      const close = openSelected(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      // Make the first window hold something so the response would visibly change the list.
      api.holdResponses = true;
      session.loadOlder(walletA.address);
      await settle();
      expect(store.getState().olderStatus).toBe('loading');
      close();
      const countAfterClose = store.getState().fills.length;
      api.releaseHeld();
      await settle();
      expect(store.getState().fills).toHaveLength(countAfterClose);
      expect(store.getState().olderStatus).toBe('idle');
    });

    it('does not leave an unhandled rejection when a wallet is closed during load older', async () => {
      jest.useRealTimers();
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on('unhandledRejection', onRejection);
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      const close = openSelected(walletA.address);
      await new Promise((resolve) => setTimeout(resolve, 20));
      api.holdResponses = true;
      session.loadOlder(walletA.address);
      await new Promise((resolve) => setTimeout(resolve, 20));
      close();
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.off('unhandledRejection', onRejection);
      expect(rejections).toEqual([]);
    });
  });

  describe('retention when a wallet is closed', () => {
    it('trims to the latest 200 fills, keeps a tie at the cut together and moves the window start', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      const close = session.openWallet(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);
      expect(store.getState().fills).toHaveLength(2000);
      close();
      const { fills, windows, olderStatus } = store.getState();
      expect(fills.length).toBeGreaterThanOrEqual(200);
      expect(fills.length).toBeLessThan(250);
      const cutTime = fills.at(-1)?.time ?? 0;
      const tiedAtCut = recent.filter((fill) => fill.time === cutTime).length;
      expect(fills.filter((fill) => fill.time === cutTime)).toHaveLength(tiedAtCut);
      expect(windows[0]?.start).toBe(cutTime);
      expect(olderStatus).toBe('idle');
    });

    it('recovery trims the selected wallet to the retention limit', async () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const known = recent.slice(0, 100);
      const bulk = [0, 1, 2, 3, 4, 5].flatMap((copy) =>
        recent.map((fill) => ({
          ...fill,
          time: fill.time + (copy + 1) * dayMs,
          tid: fill.tid + (copy + 1) * 10_000_000,
        })),
      );
      api = installFakeInfoApi({ [walletA.address]: known });
      jest.setSystemTime(timeOf(known, -1) + 1000);
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      const first = connect(session, { [walletA.address]: known });
      session.openWallet(walletA.address);
      await settle();
      const store = feedOf(session, walletA.address);

      first.serverClose();
      api.setFills(walletA.address, [...known, ...bulk]);
      jest.setSystemTime(timeOf(bulk, -1) + 1000);
      await advance(1500);
      connect(session, { [walletA.address]: bulk });
      await advanceUntil(() => store.getState().syncStatus !== 'recovering', 300_000);
      await advanceUntil(() => store.getState().gaps.length === 0, 300_000);

      const fillCount = store.getState().fills.length;
      expect(fillCount).toBeLessThanOrEqual(10_000 + 50);
      expect(fillCount).toBeGreaterThan(0);
      const keys = store.getState().fills.map((fill) => fill.key);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('repeatedly opening and closing a wallet does not accumulate timers', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      for (let cycle = 0; cycle < 30; cycle += 1) {
        session.openWallet(walletA.address)();
        await settle();
      }
      // At most the request queue's single wake-up timer may be waiting on its rate budget.
      expect(jest.getTimerCount()).toBeLessThanOrEqual(1);
      expect(feedOf(session, walletA.address).getState().syncStatus).not.toBe('loading');
    });
  });

  describe('connection', () => {
    it('a quiet wallet stays live while pongs arrive and no fills do', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      const socket = connect(session, { [walletA.address]: recent });
      session.openWallet(walletA.address);
      await settle();
      await advanceWithPongs(10 * 60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(socket.closeCalls).toBe(0);
      expect(session.connectionStore.getState().status).toBe('live');
      const state = feedOf(session, walletA.address).getState();
      expect(state.isSubscribed).toBe(true);
      expect(state.syncStatus).toBe('synced');
    });

    it('goes reconnecting when the server stops answering pings', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: recent });
      await advance(70_000);
      expect(session.connectionStore.getState().status).toBe('reconnecting');
    });
  });

  describe('dispose', () => {
    it('leaves no timers and a closed socket, even mid-recovery with a retry scheduled', async () => {
      api = installFakeInfoApi({ [walletA.address]: recent.slice(0, 1500) });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      const first = connect(session, { [walletA.address]: recent.slice(0, 1500) });
      session.openWallet(walletA.address);
      await settle();
      session.setWalletFilters(walletA.address, { symbol: 'btc', side: 'B' });
      first.serverClose();
      api.setFills(walletA.address, recent);
      api.faults.push('http500');
      await advance(1500);
      const second = connect(session, { [walletA.address]: recent });
      await advanceUntil(
        () => feedOf(session, walletA.address).getState().syncStatus === 'failed',
        60_000,
      );
      expect(jest.getTimerCount()).toBeGreaterThan(0);

      session.dispose();
      expect(jest.getTimerCount()).toBe(0);
      expect(second.closeCalls).toBeGreaterThan(0);
    });

    it('leaves no timers while a load-older request is in flight', async () => {
      api = installFakeInfoApi({ [walletA.address]: allHistory });
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await settle();
      connect(session, { [walletA.address]: recent });
      session.openWallet(walletA.address);
      await settle();
      api.holdResponses = true;
      session.loadOlder(walletA.address);
      await settle();
      session.dispose();
      await settle();
      expect(jest.getTimerCount()).toBe(0);
      api.releaseHeld();
      await settle();
      expect(feedOf(session, walletA.address).getState().fills.length).toBeLessThanOrEqual(250);
    });
  });
});
