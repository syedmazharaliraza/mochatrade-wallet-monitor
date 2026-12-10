import { FakeWebSocket } from '../../test/FakeWebSocket';
import { rawUserFillsFixtures } from '../../test/fixtures';
import { createRequestQueue } from './history';
import { createSession } from './session';

const walletA = { label: 'A', address: '0xf5d81a135f756ca16544e53c20fc20643ec3ad53' };
const walletB = { label: 'B', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' };

interface PendingRequest {
  user: string;
  signal: AbortSignal | null | undefined;
  respond: (body: unknown) => void;
}

function deferredFetch(): PendingRequest[] {
  const requests: PendingRequest[] = [];
  globalThis.fetch = jest.fn((_url: string, init: RequestInit) => {
    const user = (JSON.parse(String(init.body)) as { user: string }).user;
    return new Promise<Response>((resolve, reject) => {
      // A real fetch rejects once its signal aborts.
      init.signal?.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      );
      requests.push({
        user,
        signal: init.signal,
        respond: (body) =>
          resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response),
      });
    });
  }) as unknown as typeof fetch;
  return requests;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function goLive(address: string): void {
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.receive({
    channel: 'subscriptionResponse',
    data: { method: 'subscribe', subscription: { type: 'userFills', user: address } },
  });
}

function stateOf(session: ReturnType<typeof createSession>, address: string) {
  const store = session.feedStores.get(address);
  if (store === undefined) throw new Error('unknown wallet');
  return store.getState();
}

describe('session', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });

  it('ignores a late history response for a wallet that is no longer selected', async () => {
    const pending = deferredFetch();
    const session = createSession([walletA, walletB], 'alice', createRequestQueue());
    const closeA = session.openWallet(walletA.address);
    closeA();
    session.openWallet(walletB.address);
    pending
      .find((request) => request.user === walletA.address)
      ?.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(stateOf(session, walletA.address).fills).toHaveLength(0);
    session.dispose();
  });

  it("drops a closed wallet's late response and restores its pre-open status", async () => {
    const pending = deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    expect(stateOf(session, walletA.address).syncStatus).toBe('idle');
    const close = session.openWallet(walletA.address);
    expect(stateOf(session, walletA.address).syncStatus).toBe('loading');
    close();
    expect(stateOf(session, walletA.address).syncStatus).toBe('idle');
    pending[0]?.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(stateOf(session, walletA.address).fills).toHaveLength(0);
    expect(stateOf(session, walletA.address).syncStatus).toBe('idle');
    session.dispose();
  });

  it('ingests the history response of the wallet that is still selected', async () => {
    const pending = deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    goLive(walletA.address);
    session.openWallet(walletA.address);
    pending[0]?.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(stateOf(session, walletA.address).fills.length).toBeGreaterThan(0);
    expect(stateOf(session, walletA.address).syncStatus).toBe('synced');
    session.dispose();
  });

  it('marks history failed, not empty, when the request fails', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 429, json: () => Promise.resolve(null) });
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.openWallet(walletA.address);
    await settle();
    expect(stateOf(session, walletA.address).syncStatus).toBe('failed');
    expect(stateOf(session, walletA.address).fills).toHaveLength(0);
    session.dispose();
  });

  it('lazy and open share one in-flight request', async () => {
    const pending = deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    const socket = FakeWebSocket.latest();
    socket.open();
    socket.receive({
      channel: 'subscriptionResponse',
      data: { method: 'subscribe', subscription: { type: 'userFills', user: walletA.address } },
    });
    // A snapshot of only spot fills (real fills with the coin changed) leaves the feed empty.
    const spotOnly = (rawUserFillsFixtures.trader1Full ?? [])
      .slice(0, 30)
      .reverse()
      .map((fill) => ({ ...(fill as object), coin: '@107' }));
    socket.receive({
      channel: 'userFills',
      data: { isSnapshot: true, user: walletA.address, fills: spotOnly },
    });
    session.openWallet(walletA.address);
    await settle();
    expect(pending).toHaveLength(1);
    pending[0]?.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(stateOf(session, walletA.address).syncStatus).toBe('synced');
    expect(stateOf(session, walletA.address).fills.length).toBeGreaterThan(0);
    session.dispose();
  });

  it('a restarted session (dispose then start) can open a wallet and load history', async () => {
    const pending = deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    session.openWallet(walletA.address);
    session.dispose();
    session.start();
    await settle();
    goLive(walletA.address);
    session.openWallet(walletA.address);
    // Answer every request that was made, as a real server would.
    for (const request of pending) {
      request.respond(rawUserFillsFixtures.trader1Full);
    }
    await settle();
    expect(stateOf(session, walletA.address).syncStatus).toBe('synced');
    expect(stateOf(session, walletA.address).fills.length).toBeGreaterThan(0);
    session.dispose();
  });

  it('connection error text is cleared after the socket goes live again', async () => {
    jest.useFakeTimers();
    deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await jest.advanceTimersByTimeAsync(0);
    const first = FakeWebSocket.latest();
    first.open();
    first.receive({ channel: 'error', data: 'Already subscribed' });
    expect(session.connectionStore.getState().lastError).toBe('Already subscribed');
    first.serverClose();
    jest.advanceTimersByTime(1000);
    const second = FakeWebSocket.latest();
    expect(second).not.toBe(first);
    second.open();
    expect(session.connectionStore.getState().status).toBe('live');
    expect(session.connectionStore.getState().lastError).toBeNull();
    session.dispose();
    jest.useRealTimers();
  });

  it('closes the socket and leaves the store untouched after dispose', async () => {
    const pending = deferredFetch();
    const session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    session.openWallet(walletA.address);
    session.dispose();
    pending[0]?.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(stateOf(session, walletA.address).fills).toHaveLength(0);
    expect(FakeWebSocket.latest().closeCalls).toBeGreaterThan(0);
  });
});
