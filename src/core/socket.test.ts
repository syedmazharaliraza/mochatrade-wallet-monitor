import { FakeWebSocket } from '../../test/FakeWebSocket';
import { rawLiveFrame, rawSnapshotFrame, trader1Address } from '../../test/fixtures';
import { createFeedSocket, type SocketCallbacks } from './socket';

function makeCallbacks() {
  return {
    onStatusChange: jest.fn<void, Parameters<SocketCallbacks['onStatusChange']>>(),
    onSubscriptionChange: jest.fn<void, Parameters<SocketCallbacks['onSubscriptionChange']>>(),
    onFills: jest.fn<void, Parameters<SocketCallbacks['onFills']>>(),
    onError: jest.fn<void, Parameters<SocketCallbacks['onError']>>(),
  };
}

function frameWith(base: unknown, patch: Record<string, unknown>): unknown {
  const frame = base as { channel: string; data: Record<string, unknown> };
  return { ...frame, data: { ...frame.data, ...patch } };
}

describe('feed socket', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('subscribes every wallet once the connection opens and reports live', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    feedSocket.subscribe('0xC926DDBA8B7617DBC65712F20CF8E1B58B8598D3');
    FakeWebSocket.latest().open();
    expect(callbacks.onStatusChange).toHaveBeenLastCalledWith('live');
    const subscriptions = FakeWebSocket.latest().sentMessages();
    expect(subscriptions).toContainEqual({
      method: 'subscribe',
      subscription: { type: 'userFills', user: trader1Address },
    });
    expect(subscriptions).toContainEqual({
      method: 'subscribe',
      subscription: { type: 'userFills', user: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' },
    });
    feedSocket.dispose();
  });

  it('routes a snapshot frame by data.user as origin snapshot', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive(rawSnapshotFrame);
    expect(callbacks.onFills).toHaveBeenCalledTimes(1);
    const [user, parsed, origin] = callbacks.onFills.mock.calls[0] ?? [];
    expect(user).toBe(trader1Address);
    expect(origin).toBe('snapshot');
    expect(parsed?.rawCount).toBe(30);
    feedSocket.dispose();
  });

  it('treats a frame without isSnapshot as live and delivers it batched', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive(rawLiveFrame);
    jest.advanceTimersByTime(1000);
    expect(callbacks.onFills).toHaveBeenCalledTimes(1);
    expect(callbacks.onFills.mock.calls[0]?.[2]).toBe('live');
    feedSocket.dispose();
  });

  it('delivers fills for a user only to that user', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    const other = '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3';
    feedSocket.subscribe(trader1Address);
    feedSocket.subscribe(other);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive(frameWith(rawLiveFrame, { user: other }));
    jest.advanceTimersByTime(1000);
    expect(callbacks.onFills.mock.calls.map((call) => call[0])).toEqual([other]);
    feedSocket.dispose();
  });

  it('ignores frames for users that were never subscribed', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive(
      frameWith(rawLiveFrame, { user: '0x0000000000000000000000000000000000000009' }),
    );
    jest.advanceTimersByTime(1000);
    expect(callbacks.onFills).not.toHaveBeenCalled();
    feedSocket.dispose();
  });

  it('marks a wallet subscribed on its subscriptionResponse', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive({
      channel: 'subscriptionResponse',
      data: { method: 'subscribe', subscription: { type: 'userFills', user: trader1Address } },
    });
    expect(callbacks.onSubscriptionChange).toHaveBeenCalledWith(trader1Address, true);
    feedSocket.dispose();
  });

  it.each([
    ['invalid JSON', '{not json'],
    ['a JSON null', 'null'],
    ['a JSON array', '[1,2]'],
    ['a number', '5'],
    ['an unknown channel', JSON.stringify({ channel: 'wat', data: 1 })],
    ['userFills with no data', JSON.stringify({ channel: 'userFills' })],
    [
      'userFills with fills not an array',
      JSON.stringify({ channel: 'userFills', data: { user: trader1Address, fills: 'x' } }),
    ],
    [
      'userFills with a numeric user',
      JSON.stringify({ channel: 'userFills', data: { user: 5, fills: [] } }),
    ],
    ['a pong', JSON.stringify({ channel: 'pong' })],
  ])('survives a malformed frame: %s', (_name, payload) => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    expect(() => {
      FakeWebSocket.latest().receive(payload);
      jest.advanceTimersByTime(1000);
    }).not.toThrow();
    expect(callbacks.onFills).not.toHaveBeenCalled();
    feedSocket.dispose();
  });

  it('delivers no usable fills when a live frame holds only garbage entries', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive({
      channel: 'userFills',
      data: { user: trader1Address, fills: [null, 1, {}] },
    });
    jest.advanceTimersByTime(1000);
    for (const call of callbacks.onFills.mock.calls) {
      expect(call[1].fills).toEqual([]);
    }
    feedSocket.dispose();
  });

  it('surfaces a server error frame without throwing', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().receive({ channel: 'error', data: 'Already subscribed' });
    expect(callbacks.onError).toHaveBeenCalledWith('Already subscribed');
    feedSocket.dispose();
  });

  it('abandons and replaces a connection that never opens', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    jest.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
    expect(FakeWebSocket.instances[0]?.closeCalls).toBeGreaterThan(0);
    feedSocket.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ignores non-string message payloads', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    expect(() => FakeWebSocket.latest().onmessage?.({ data: new ArrayBuffer(4) })).not.toThrow();
    feedSocket.dispose();
  });

  it('reconnects with growing backoff after a close and resubscribes', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    const first = FakeWebSocket.latest();
    first.open();
    first.serverClose();
    expect(callbacks.onSubscriptionChange).toHaveBeenCalledWith(trader1Address, false);
    expect(callbacks.onStatusChange).toHaveBeenLastCalledWith('reconnecting');
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Jittered backoff: the first retry waits between 500 and 1000 ms.
    jest.advanceTimersByTime(499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(501);
    expect(FakeWebSocket.instances).toHaveLength(2);

    const second = FakeWebSocket.latest();
    second.open();
    expect(callbacks.onStatusChange).toHaveBeenLastCalledWith('live');
    expect(second.sentMessages()).toContainEqual({
      method: 'subscribe',
      subscription: { type: 'userFills', user: trader1Address },
    });
    feedSocket.dispose();
  });

  it('keeps retrying while the network is down and reports offline', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    jest.advanceTimersByTime(10 * 60_000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(5);
    expect(callbacks.onStatusChange).toHaveBeenCalledWith('offline');
    feedSocket.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a socket silent for 10 s after a ping reconnects', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    const first = FakeWebSocket.latest();
    first.open();
    first.receive({ channel: 'pong' });
    jest.advanceTimersByTime(50_000);
    expect(first.sentMessages()).toContainEqual({ method: 'ping' });
    expect(FakeWebSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(10_000);
    expect(first.closeCalls).toBeGreaterThan(0);
    expect(callbacks.onSubscriptionChange).toHaveBeenCalledWith(trader1Address, false);
    jest.advanceTimersByTime(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    feedSocket.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a pong within 10 s keeps the connection', () => {
    const feedSocket = createFeedSocket(makeCallbacks());
    feedSocket.subscribe(trader1Address);
    const first = FakeWebSocket.latest();
    first.open();
    first.receive({ channel: 'pong' });
    jest.advanceTimersByTime(50_000);
    first.receive({ channel: 'pong' });
    jest.advanceTimersByTime(30_000);
    expect(first.closeCalls).toBe(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    feedSocket.dispose();
  });

  it('accept-then-close server backs off and reaches offline', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    const times: number[] = [];
    let elapsed = 0;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const socket = FakeWebSocket.latest();
      socket.open();
      socket.serverClose();
      const count = FakeWebSocket.instances.length;
      let waited = 0;
      while (FakeWebSocket.instances.length === count && waited < 60_000) {
        jest.advanceTimersByTime(100);
        waited += 100;
      }
      elapsed += waited;
      times.push(waited);
    }
    expect(callbacks.onStatusChange).toHaveBeenCalledWith('offline');
    // The delay ceiling doubles per failed attempt, so the later waits exceed the first.
    expect(times[3] ?? 0).toBeGreaterThan(times[0] ?? Infinity);
    expect(elapsed).toBeGreaterThan(0);
    feedSocket.dispose();
  });

  it('resets the backoff only after a subscription is accepted', () => {
    const feedSocket = createFeedSocket(makeCallbacks());
    feedSocket.subscribe(trader1Address);
    // Opening without any accepted subscription must not reset the growing delay.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const socket = FakeWebSocket.latest();
      socket.open();
      socket.serverClose();
      const count = FakeWebSocket.instances.length;
      while (FakeWebSocket.instances.length === count) {
        jest.advanceTimersByTime(100);
      }
    }
    // The newest socket was just created, so it is the live one.
    const healthy = FakeWebSocket.latest();
    healthy.open();
    healthy.receive({
      channel: 'subscriptionResponse',
      data: { method: 'subscribe', subscription: { type: 'userFills', user: trader1Address } },
    });
    healthy.serverClose();
    const count = FakeWebSocket.instances.length;
    jest.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(count + 1);
    feedSocket.dispose();
  });

  it('leaves no timers and closes the socket on dispose', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    const socket = FakeWebSocket.latest();
    socket.open();
    socket.receive(rawLiveFrame);
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    feedSocket.dispose();
    expect(jest.getTimerCount()).toBe(0);
    expect(socket.closeCalls).toBeGreaterThan(0);
    jest.advanceTimersByTime(120_000);
    expect(callbacks.onFills).not.toHaveBeenCalled();
  });

  it('leaves no timers when disposed while a reconnect is pending, and never reconnects', () => {
    const feedSocket = createFeedSocket(makeCallbacks());
    feedSocket.subscribe(trader1Address);
    FakeWebSocket.latest().open();
    FakeWebSocket.latest().serverClose();
    feedSocket.dispose();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(120_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('ignores late events from a socket that was already disposed', () => {
    const callbacks = makeCallbacks();
    const feedSocket = createFeedSocket(callbacks);
    feedSocket.subscribe(trader1Address);
    const socket = FakeWebSocket.latest();
    socket.open();
    feedSocket.dispose();
    socket.receive(rawSnapshotFrame);
    socket.serverClose();
    expect(callbacks.onFills).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
