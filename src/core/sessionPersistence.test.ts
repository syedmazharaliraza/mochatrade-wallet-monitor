import AsyncStorage from '@react-native-async-storage/async-storage';
import { FakeWebSocket } from '../../test/FakeWebSocket';
import { rawUserFillsFixtures } from '../../test/fixtures';
import { findProfile, PROFILES } from '../config/profiles';
import {
  flushWrites,
  loadActiveProfileId,
  saveWalletRecord,
  walletRecordKey,
  type WalletRecord,
} from '../storage/store';
import { createRequestQueue } from './history';
import { authStore, createSession, restoreAuth, signIn, signOut, type Session } from './session';

const walletA = { label: 'A', address: '0xf5d81a135f756ca16544e53c20fc20643ec3ad53' };
const walletB = { label: 'B', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' };
const alice = findProfile('alice');
const bob = findProfile('bob');

function ruleRecord(threshold: number): WalletRecord {
  return {
    schemaVersion: 1,
    rule: { enabled: true, threshold, activatedAt: 1_700_000_000_000 },
    checkpoint: { floor: 1_700_000_000_000, keys: [{ key: 'k', time: 1_700_000_000_000 }] },
    alerts: [
      {
        id: 'a1',
        fillKey: 'k',
        coin: 'ETH',
        side: 'A',
        notional: 12_345,
        time: 1_700_000_000_000,
        createdAt: 1_700_000_000_001,
        read: false,
      },
    ],
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Holds every AsyncStorage read until released, to observe the window before records are loaded.
function holdReads(): () => void {
  const real = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
    await gate;
    return real === undefined ? null : real(key);
  });
  return () => {
    release();
    jest.mocked(AsyncStorage.getItem).mockImplementation(real);
  };
}

function deferredFetch(): { respond: (body: unknown) => void; count: () => number } {
  const responders: ((body: unknown) => void)[] = [];
  globalThis.fetch = jest.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
        responders.push((body) =>
          resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response),
        );
      }),
  ) as unknown as typeof fetch;
  return {
    respond: (body) => responders.forEach((respond) => respond(body)),
    count: () => responders.length,
  };
}

describe('session persistence', () => {
  let session: Session | null = null;

  beforeEach(() => {
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    authStore.setState({ status: 'restoring', profile: null });
  });

  afterEach(async () => {
    session?.dispose();
    session = null;
    await flushWrites();
  });

  it('subscribes only after the stored records are loaded', async () => {
    saveWalletRecord('alice', walletA.address, ruleRecord(5000));
    await flushWrites();
    const release = holdReads();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(session.recordsStore.getState().isLoaded).toBe(false);

    release();
    await settle();
    expect(session.recordsStore.getState().isLoaded).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(session.recordsStore.getState().byAddress[walletA.address]?.rule?.threshold).toBe(5000);
  });

  it('loads the record of every wallet for the signed-in profile', async () => {
    saveWalletRecord('alice', walletA.address, ruleRecord(1));
    saveWalletRecord('alice', walletB.address, ruleRecord(2));
    await flushWrites();
    session = createSession([walletA, walletB], 'alice', createRequestQueue());
    session.start();
    await settle();
    const { byAddress } = session.recordsStore.getState();
    expect(byAddress[walletA.address]?.rule?.threshold).toBe(1);
    expect(byAddress[walletB.address]?.rule?.threshold).toBe(2);
  });

  it("never exposes one profile's rule or alerts to a session for another profile", async () => {
    saveWalletRecord('alice', walletA.address, ruleRecord(5000));
    await flushWrites();
    session = createSession([walletA], 'bob', createRequestQueue());
    session.start();
    await settle();
    const record = session.recordsStore.getState().byAddress[walletA.address];
    expect(record?.rule).toBeNull();
    expect(record?.checkpoint).toBeNull();
    expect(record?.alerts).toEqual([]);
  });

  it('starts with the default record when the stored one is corrupt', async () => {
    await AsyncStorage.setItem(walletRecordKey('alice', walletA.address), '{oops');
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    expect(session.recordsStore.getState().isLoaded).toBe(true);
    expect(session.recordsStore.getState().byAddress[walletA.address]?.rule).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('does not start a socket when the storage load resolves after dispose', async () => {
    const release = holdReads();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    session.dispose();
    release();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(session.recordsStore.getState().isLoaded).toBe(false);
  });

  it('ignores the load of a disposed run when the session was started again', async () => {
    const release = holdReads();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    session.dispose();
    session.start();
    release();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('does not touch state when a history response arrives after dispose', async () => {
    const fetches = deferredFetch();
    session = createSession([walletA], 'alice', createRequestQueue());
    session.start();
    await settle();
    session.openWallet(walletA.address);
    expect(fetches.count()).toBeGreaterThan(0);
    session.dispose();
    fetches.respond(rawUserFillsFixtures.trader1Full);
    await settle();
    expect(session.feedStores.get(walletA.address)?.getState().fills).toHaveLength(0);
  });

  it('leaves no timers behind and closes the socket on dispose', async () => {
    jest.useFakeTimers();
    try {
      deferredFetch();
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      await jest.advanceTimersByTimeAsync(0);
      FakeWebSocket.latest().open();
      session.openWallet(walletA.address);
      session.dispose();
      expect(jest.getTimerCount()).toBe(0);
      expect(FakeWebSocket.latest().closeCalls).toBeGreaterThan(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves no timers behind when disposed before the records finished loading', async () => {
    jest.useFakeTimers();
    try {
      session = createSession([walletA], 'alice', createRequestQueue());
      session.start();
      session.dispose();
      await jest.advanceTimersByTimeAsync(0);
      expect(jest.getTimerCount()).toBe(0);
      expect(FakeWebSocket.instances).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('active profile and sign-out', () => {
  beforeEach(() => {
    authStore.setState({ status: 'restoring', profile: null });
  });

  afterEach(async () => {
    await flushWrites();
  });

  it('offers two distinct demo profiles', () => {
    expect(PROFILES.length).toBeGreaterThanOrEqual(2);
    expect(new Set(PROFILES.map((profile) => profile.id)).size).toBe(PROFILES.length);
  });

  it('restores a stored profile after a restart', async () => {
    if (alice === undefined) throw new Error('missing profile');
    signIn(alice);
    await flushWrites();
    authStore.setState({ status: 'restoring', profile: null });
    await restoreAuth();
    expect(authStore.getState()).toEqual({ status: 'signedIn', profile: alice });
  });

  it('is signed out when nothing is stored', async () => {
    await restoreAuth();
    expect(authStore.getState()).toEqual({ status: 'signedOut', profile: null });
  });

  it('is signed out when the stored profile id is unknown', async () => {
    await AsyncStorage.setItem('mochatrade:v1:active-profile', 'mallory');
    await restoreAuth();
    expect(authStore.getState().status).toBe('signedOut');
  });

  it('clears the stored active profile on sign-out but keeps its records', async () => {
    if (bob === undefined) throw new Error('missing profile');
    signIn(bob);
    saveWalletRecord(bob.id, walletA.address, ruleRecord(9));
    await flushWrites();
    signOut();
    await flushWrites();
    expect(authStore.getState()).toEqual({ status: 'signedOut', profile: null });
    expect(await loadActiveProfileId()).toBeNull();
    expect(await AsyncStorage.getItem(walletRecordKey(bob.id, walletA.address))).not.toBeNull();
  });

  it('a restore that finishes after the user signed in does not overwrite the sign-in', async () => {
    if (alice === undefined || bob === undefined) throw new Error('missing profile');
    await AsyncStorage.setItem('mochatrade:v1:active-profile', alice.id);
    const restoring = restoreAuth();
    signIn(bob);
    await restoring;
    expect(authStore.getState().profile).toEqual(bob);
  });
});

describe('request queue across sessions', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('429 backoff and the weight budget survive a profile switch', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 429, json: () => Promise.resolve(null) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const sharedQueue = createRequestQueue();
    const first = createSession([walletA], 'alice', sharedQueue);
    first.start();
    await jest.advanceTimersByTimeAsync(0);
    first.openWallet(walletA.address);
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.dispose();

    const second = createSession([walletA], 'bob', sharedQueue);
    second.start();
    await jest.advanceTimersByTimeAsync(0);
    second.openWallet(walletA.address);
    await jest.advanceTimersByTimeAsync(100);
    // The rate-limit backoff started by the first session still applies to the second one.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    second.dispose();
  });
});
