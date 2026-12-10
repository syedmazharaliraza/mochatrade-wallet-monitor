import AsyncStorage from '@react-native-async-storage/async-storage';
import { FakeWebSocket } from '../../test/FakeWebSocket';
import { rawSnapshotFrame, rawUserFillsFixtures, trader1Address } from '../../test/fixtures';
import {
  createDefaultRecord,
  flushWrites,
  loadWalletRecord,
  MAX_STORED_ALERTS,
  saveWalletRecord,
  walletRecordKey,
  type AlertRule,
  type StoredAlert,
  type WalletRecord,
} from '../storage/store';
import { createRequestQueue } from './history';
import { parseFills } from './fills';
import { createSession, type Session } from './session';

const walletB = { label: 'B', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' };
const walletA = { label: 'A', address: trader1Address };
const BATCH_WAIT_MS = 200;

// Real fills of trader 1: one well above the threshold used below and one well under it.
const rawFills = rawUserFillsFixtures.trader1Full ?? [];
const rawBig = rawFills[3] ?? fail('fixture');
const rawSmall = rawFills[0] ?? fail('fixture');
const rawOlderBig = rawFills[4] ?? fail('fixture');
const [big = fail('fixture')] = parseFills([rawBig]).fills;
const [small = fail('fixture')] = parseFills([rawSmall]).fills;
const [olderBig = fail('fixture')] = parseFills([rawOlderBig]).fills;
const THRESHOLD = 1000;

function fail(message: string): never {
  throw new Error(message);
}

function activeRule(overrides: Partial<AlertRule> = {}): AlertRule {
  return { enabled: true, threshold: THRESHOLD, activatedAt: olderBig.time - 1, ...overrides };
}

function recordWith(rule: AlertRule | null, overrides: Partial<WalletRecord> = {}): WalletRecord {
  return { ...createDefaultRecord(), rule, ...overrides };
}

function storedAlert(index: number): StoredAlert {
  return {
    id: `old${index}`,
    fillKey: `old${index}`,
    coin: 'BTC',
    side: 'B',
    notional: 5000,
    time: 1_000 + index,
    createdAt: 1_000 + index,
    read: false,
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function waitForBatch(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, BATCH_WAIT_MS));
}

function goLive(): FakeWebSocket {
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.receive({
    channel: 'subscriptionResponse',
    data: { method: 'subscribe', subscription: { type: 'userFills', user: trader1Address } },
  });
  return socket;
}

function liveFrame(fills: unknown[]): unknown {
  return { channel: 'userFills', data: { user: trader1Address, fills } };
}

function stubFetch(body: unknown): void {
  globalThis.fetch = jest.fn(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response),
  ) as unknown as typeof fetch;
}

async function persisted(profileId = 'alice'): Promise<WalletRecord> {
  await flushWrites();
  return loadWalletRecord(profileId, trader1Address);
}

describe('session alerts', () => {
  let session: Session | null = null;

  async function startSession(profileId = 'alice'): Promise<FakeWebSocket> {
    session = createSession([walletA], profileId, createRequestQueue());
    session.start();
    await settle();
    return goLive();
  }

  function recordInSession(): WalletRecord {
    return session?.recordsStore.getState().byAddress[trader1Address] ?? fail('no record');
  }

  beforeEach(() => {
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    stubFetch([]);
  });

  afterEach(async () => {
    session?.dispose();
    session = null;
    jest.restoreAllMocks();
    jest.useRealTimers();
    await flushWrites();
  });

  it('ignores a snapshot frame that contains a fill above the threshold', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive({
      channel: 'userFills',
      data: { user: trader1Address, isSnapshot: true, fills: [rawBig, rawOlderBig] },
    });
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint).toBeNull();
    expect((await persisted()).alerts).toEqual([]);
  });

  it('ignores the real snapshot frame capture', async () => {
    saveWalletRecord(
      'alice',
      trader1Address,
      recordWith(activeRule({ threshold: 1, activatedAt: 1 })),
    );
    await flushWrites();
    const socket = await startSession();
    socket.receive(rawSnapshotFrame);
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint).toBeNull();
  });

  it('creates no alert and no checkpoint change from an opened wallet history response', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    stubFetch(rawUserFillsFixtures.trader1Full);
    await startSession();
    session?.openWallet(trader1Address);
    await waitForBatch();
    expect(session?.feedStores.get(trader1Address)?.getState().fills.length).toBeGreaterThan(0);
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint).toBeNull();
  });

  it('creates an alert and a banner for a live fill above the threshold', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts.map((alert) => alert.id)).toEqual([big.key]);
    expect(session?.bannerStore.getState().latest?.alert.id).toBe(big.key);
    expect(recordInSession().checkpoint?.keys).toEqual([{ key: big.key, time: big.time }]);
  });

  it('marks a below-threshold live fill processed without an alert', async () => {
    saveWalletRecord(
      'alice',
      trader1Address,
      recordWith(activeRule({ activatedAt: small.time - 1, threshold: small.notional + 1 })),
    );
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawSmall]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint?.keys).toHaveLength(1);
    expect(session?.bannerStore.getState().latest).toBeNull();
  });

  it('writes the alert and its checkpoint in a single storage write', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    const setItem = jest.mocked(AsyncStorage.setItem);
    setItem.mockClear();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    await flushWrites();
    const recordWrites = setItem.mock.calls.filter(
      ([key]) => key === walletRecordKey('alice', trader1Address),
    );
    expect(recordWrites).toHaveLength(1);
    const written = JSON.parse(recordWrites[0]?.[1] ?? 'null') as WalletRecord;
    expect(written.alerts.map((alert) => alert.id)).toEqual([big.key]);
    expect(written.checkpoint?.keys.map((entry) => entry.key)).toEqual([big.key]);
  });

  it('yields one alert when the same fill arrives twice in one batch', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toHaveLength(1);
  });

  it('yields one alert when the same fill arrives again in a later batch', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toHaveLength(1);
  });

  it('evaluates out-of-order live fills once each, the later-raised alert first', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    socket.receive(liveFrame([rawOlderBig, rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts.map((alert) => alert.id)).toEqual([olderBig.key, big.key]);
  });

  it('orders alerts raised in one batch by fill time, newest first', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawOlderBig, rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts.map((alert) => alert.id)).toEqual([big.key, olderBig.key]);
    expect(session?.bannerStore.getState().latest?.alert.id).toBe(big.key);
  });

  it('does not alert for a live fill from before the rule was activated', async () => {
    saveWalletRecord(
      'alice',
      trader1Address,
      recordWith(activeRule({ activatedAt: big.time + 1 })),
    );
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint).toBeNull();
  });

  it('does not alert twice for a fill redelivered after a relaunch', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    session?.dispose();
    await flushWrites();
    FakeWebSocket.reset();

    const relaunched = await startSession();
    expect(recordInSession().alerts).toHaveLength(1);
    relaunched.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toHaveLength(1);
    expect(session?.bannerStore.getState().latest).toBeNull();
  });

  it('marks fills delivered in the background without alerting and stays silent after resume', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession();
    session?.setForeground(false);
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint?.keys).toHaveLength(1);

    session?.setForeground(true);
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
  });

  it('keeps the alerts array identity when a live batch only changes the checkpoint', async () => {
    saveWalletRecord(
      'alice',
      trader1Address,
      recordWith(activeRule({ activatedAt: small.time - 1, threshold: small.notional + 1 }), {
        alerts: [storedAlert(0)],
      }),
    );
    await flushWrites();
    const socket = await startSession();
    const alertsBefore = recordInSession().alerts;
    socket.receive(liveFrame([rawSmall]));
    await waitForBatch();
    expect(recordInSession().checkpoint?.keys).toHaveLength(1);
    expect(recordInSession().alerts).toBe(alertsBefore);
  });

  it('does nothing for a disabled rule, not even marking the fill', async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule({ enabled: false })));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect(recordInSession().checkpoint).toBeNull();
  });

  it('does nothing when the wallet has no rule', async () => {
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
  });

  it("does not alert from another profile's rule and writes only to the active profile", async () => {
    saveWalletRecord('bob', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession('alice');
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect(recordInSession().alerts).toEqual([]);
    expect((await persisted('bob')).alerts).toEqual([]);
    expect((await persisted('bob')).checkpoint).toBeNull();
    expect((await persisted('alice')).checkpoint).toBeNull();
  });

  it("stores an alert only under the active profile's record", async () => {
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    saveWalletRecord('bob', trader1Address, recordWith(activeRule()));
    await flushWrites();
    const socket = await startSession('bob');
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    expect((await persisted('bob')).alerts).toHaveLength(1);
    expect((await persisted('alice')).alerts).toEqual([]);
    expect((await persisted('alice')).checkpoint).toBeNull();
  });

  it('keeps at most 50 alerts per wallet, dropping the oldest', async () => {
    const existing = Array.from({ length: MAX_STORED_ALERTS }, (_, index) => storedAlert(index));
    saveWalletRecord('alice', trader1Address, recordWith(activeRule(), { alerts: existing }));
    await flushWrites();
    const socket = await startSession();
    socket.receive(liveFrame([rawBig]));
    await waitForBatch();
    const { alerts } = recordInSession();
    expect(alerts).toHaveLength(MAX_STORED_ALERTS);
    expect(alerts[0]?.id).toBe(big.key);
    expect(alerts[MAX_STORED_ALERTS - 1]?.id).toBe(`old${MAX_STORED_ALERTS - 2}`);
    expect((await persisted()).alerts).toHaveLength(MAX_STORED_ALERTS);
  });

  describe('reading alerts', () => {
    const unread = (record: WalletRecord): number => record.alerts.filter((a) => !a.read).length;

    async function startWithAlerts(): Promise<void> {
      const alerts = [storedAlert(0), storedAlert(1), storedAlert(2)];
      saveWalletRecord('alice', trader1Address, recordWith(activeRule(), { alerts }));
      await flushWrites();
      await startSession();
    }

    it('marks one alert read and persists it', async () => {
      await startWithAlerts();
      session?.markAlertRead(trader1Address, 'old1');
      expect(unread(recordInSession())).toBe(2);
      const stored = await persisted();
      expect(stored.alerts.find((alert) => alert.id === 'old1')?.read).toBe(true);
      expect(unread(stored)).toBe(2);
    });

    it('marks every alert read and persists it', async () => {
      await startWithAlerts();
      session?.markAllAlertsRead();
      expect(unread(recordInSession())).toBe(0);
      expect(unread(await persisted())).toBe(0);
    });

    it('notifies the records store once when every alert is marked read', async () => {
      const second = { ...recordWith(activeRule(), { alerts: [storedAlert(7)] }) };
      saveWalletRecord(
        'alice',
        walletA.address,
        recordWith(activeRule(), { alerts: [storedAlert(0)] }),
      );
      saveWalletRecord('alice', walletB.address, second);
      await flushWrites();
      session = createSession([walletA, walletB], 'alice', createRequestQueue());
      session.start();
      await settle();
      const listener = jest.fn();
      const unsubscribe = session.recordsStore.subscribe(listener);
      session.markAllAlertsRead();
      unsubscribe();
      expect(listener).toHaveBeenCalledTimes(1);
      const { byAddress } = session.recordsStore.getState();
      expect(byAddress[walletA.address]?.alerts.every((alert) => alert.read)).toBe(true);
      expect(byAddress[walletB.address]?.alerts.every((alert) => alert.read)).toBe(true);
    });

    it('does not notify the records store when nothing is unread', async () => {
      await startWithAlerts();
      session?.markAllAlertsRead();
      const listener = jest.fn();
      const unsubscribe = session?.recordsStore.subscribe(listener);
      session?.markAllAlertsRead();
      unsubscribe?.();
      expect(listener).not.toHaveBeenCalled();
    });

    it('leaves the record alone for an unknown alert id', async () => {
      await startWithAlerts();
      const before = recordInSession();
      session?.markAlertRead(trader1Address, 'missing');
      expect(recordInSession()).toBe(before);
    });
  });

  describe('saving a rule', () => {
    const NOW = 1_900_000_000_000;

    async function startWithRule(rule: AlertRule | null): Promise<void> {
      if (rule !== null) {
        saveWalletRecord('alice', trader1Address, recordWith(rule));
        await flushWrites();
      }
      await startSession();
    }

    function atTime(now: number): void {
      jest.spyOn(Date, 'now').mockReturnValue(now);
    }

    it('sets activatedAt when a rule is enabled for the first time', async () => {
      await startWithRule(null);
      atTime(NOW);
      const result = session?.saveAlertRule(trader1Address, { enabled: true, threshold: '2500' });
      expect(result).toEqual({ isValid: true, value: 2500 });
      expect(recordInSession().rule).toEqual({ enabled: true, threshold: 2500, activatedAt: NOW });
      expect((await persisted()).rule?.activatedAt).toBe(NOW);
    });

    it('moves activatedAt when the threshold changes while enabled', async () => {
      await startWithRule(activeRule({ threshold: 100, activatedAt: 5 }));
      atTime(NOW);
      session?.saveAlertRule(trader1Address, { enabled: true, threshold: '200' });
      expect(recordInSession().rule?.activatedAt).toBe(NOW);
    });

    it('moves activatedAt when a disabled rule is enabled again', async () => {
      await startWithRule(activeRule({ enabled: false, threshold: 100, activatedAt: 5 }));
      atTime(NOW);
      session?.saveAlertRule(trader1Address, { enabled: true, threshold: '100' });
      expect(recordInSession().rule?.activatedAt).toBe(NOW);
    });

    it('keeps activatedAt when the same values are saved again', async () => {
      await startWithRule(activeRule({ threshold: 100, activatedAt: 5 }));
      atTime(NOW);
      session?.saveAlertRule(trader1Address, { enabled: true, threshold: ' 100 ' });
      expect(recordInSession().rule?.activatedAt).toBe(5);
    });

    it('keeps activatedAt when an enabled rule is disabled', async () => {
      await startWithRule(activeRule({ threshold: 100, activatedAt: 5 }));
      atTime(NOW);
      session?.saveAlertRule(trader1Address, { enabled: false, threshold: '100' });
      expect(recordInSession().rule).toEqual({ enabled: false, threshold: 100, activatedAt: 5 });
    });

    it('rejects an invalid threshold without changing the stored rule', async () => {
      await startWithRule(activeRule({ threshold: 100, activatedAt: 5 }));
      const before = recordInSession();
      for (const text of ['0', '-1', 'abc', '', '1e400', '1,000']) {
        const result = session?.saveAlertRule(trader1Address, { enabled: true, threshold: text });
        expect(result?.isValid).toBe(false);
      }
      expect(recordInSession()).toBe(before);
    });

    it('does not alert for a fill that arrived before the rule was re-enabled', async () => {
      await startWithRule(activeRule({ enabled: false, activatedAt: 5 }));
      atTime(big.time + 1);
      session?.saveAlertRule(trader1Address, { enabled: true, threshold: String(THRESHOLD) });
      FakeWebSocket.latest().receive(liveFrame([rawBig]));
      await waitForBatch();
      expect(recordInSession().alerts).toEqual([]);
    });
  });

  it('leaves no timers behind after dispose while a banner is showing', async () => {
    jest.useFakeTimers();
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await jest.advanceTimersByTimeAsync(0);
    await flushWrites();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await jest.advanceTimersByTimeAsync(0);
    const socket = goLive();
    socket.receive(liveFrame([rawBig]));
    await jest.advanceTimersByTimeAsync(BATCH_WAIT_MS);
    expect(session.bannerStore.getState().latest).not.toBeNull();
    session.dispose();
    expect(session.bannerStore.getState().latest).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('dismisses the banner by itself after a few seconds', async () => {
    jest.useFakeTimers();
    saveWalletRecord('alice', trader1Address, recordWith(activeRule()));
    await jest.advanceTimersByTimeAsync(0);
    await flushWrites();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await jest.advanceTimersByTimeAsync(0);
    goLive().receive(liveFrame([rawBig]));
    await jest.advanceTimersByTimeAsync(BATCH_WAIT_MS);
    expect(session.bannerStore.getState().latest).not.toBeNull();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(session.bannerStore.getState().latest).toBeNull();
  });
});
