import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearActiveProfileId,
  createDefaultRecord,
  flushWrites,
  loadActiveProfileId,
  loadWalletRecord,
  MAX_CHECKPOINT_KEYS,
  MAX_STORED_ALERTS,
  saveActiveProfileId,
  saveWalletRecord,
  walletRecordKey,
  type StoredAlert,
  type WalletRecord,
} from './store';

const address = '0xf5d81a135f756ca16544e53c20fc20643ec3ad53';

function recordWithThreshold(threshold: number): WalletRecord {
  return {
    schemaVersion: 1,
    rule: { enabled: true, threshold, activatedAt: 1_700_000_000_000 },
    checkpoint: { floor: 1_700_000_000_000, keys: [{ key: 'k1', time: 1_700_000_000_000 }] },
    alerts: [],
  };
}

function alertNumber(index: number): StoredAlert {
  return {
    id: `a${index}`,
    fillKey: `k${index}`,
    coin: 'BTC',
    side: 'B',
    notional: 1000 + index,
    time: 1_700_000_000_000 + index,
    createdAt: 1_700_000_000_000 + index,
    read: false,
  };
}

async function storeRaw(profileId: string, value: unknown): Promise<void> {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  await AsyncStorage.setItem(walletRecordKey(profileId, address), raw);
}

describe('wallet record storage', () => {
  // The mock's functions are plain jest.fn()s, so restoreAllMocks would strip their behaviour.
  const realGetItem = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  const realSetItem = jest.mocked(AsyncStorage.setItem).getMockImplementation();

  afterEach(async () => {
    jest.mocked(AsyncStorage.getItem).mockReset().mockImplementation(realGetItem);
    jest.mocked(AsyncStorage.setItem).mockReset().mockImplementation(realSetItem);
    await flushWrites();
  });

  it('round-trips a saved record', async () => {
    const record = recordWithThreshold(25_000);
    saveWalletRecord('alice', address, record);
    await flushWrites();
    expect(await loadWalletRecord('alice', address)).toEqual(record);
  });

  it('returns the default record when nothing is stored', async () => {
    expect(await loadWalletRecord('alice', address)).toEqual(createDefaultRecord());
  });

  it('keeps profiles isolated so one profile never loads another profile rule or alerts', async () => {
    saveWalletRecord('alice', address, { ...recordWithThreshold(5000), alerts: [alertNumber(1)] });
    await flushWrites();
    expect(await loadWalletRecord('bob', address)).toEqual(createDefaultRecord());
    saveWalletRecord('bob', address, recordWithThreshold(99));
    await flushWrites();
    const alice = await loadWalletRecord('alice', address);
    expect(alice.rule?.threshold).toBe(5000);
    expect(alice.alerts).toHaveLength(1);
    expect((await loadWalletRecord('bob', address)).rule?.threshold).toBe(99);
  });

  it('keeps wallets isolated within one profile', async () => {
    const other = '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3';
    saveWalletRecord('alice', address, recordWithThreshold(1));
    await flushWrites();
    expect(await loadWalletRecord('alice', other)).toEqual(createDefaultRecord());
  });

  describe('a corrupt or invalid record is reset and does not crash loading', () => {
    const valid = recordWithThreshold(1000);
    const cases: [string, unknown][] = [
      ['non-JSON text', '{not json'],
      ['a JSON array', []],
      ['a JSON string', '"hello"'],
      ['null JSON', 'null'],
      ['an unknown schemaVersion', { ...valid, schemaVersion: 2 }],
      ['a missing schemaVersion', { rule: null, checkpoint: null, alerts: [] }],
      ['a string threshold', { ...valid, rule: { ...valid.rule, threshold: '1000' } }],
      ['a non-boolean enabled flag', { ...valid, rule: { ...valid.rule, enabled: 'yes' } }],
      ['alerts that are not an array', { ...valid, alerts: {} }],
      ['an alert with a bad side', { ...valid, alerts: [{ ...alertNumber(1), side: 'X' }] }],
      ['a checkpoint with bare string keys', { ...valid, checkpoint: { floor: 1, keys: ['k1'] } }],
      [
        'a checkpoint entry without a time',
        { ...valid, checkpoint: { floor: 1, keys: [{ key: 'k1' }] } },
      ],
      ['a checkpoint with a string floor', { ...valid, checkpoint: { floor: '1', keys: [] } }],
    ];

    it.each(cases)('resets %s', async (_name, stored) => {
      await storeRaw('alice', stored);
      expect(await loadWalletRecord('alice', address)).toEqual(createDefaultRecord());
      expect(await AsyncStorage.getItem(walletRecordKey('alice', address))).toBeNull();
    });

    it('does not crash when the storage backend throws', async () => {
      jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
      expect(await loadWalletRecord('alice', address)).toEqual(createDefaultRecord());
    });

    it('does not let a corrupt record of one wallet affect another profile', async () => {
      saveWalletRecord('bob', address, recordWithThreshold(7));
      await flushWrites();
      await storeRaw('alice', '{broken');
      await loadWalletRecord('alice', address);
      expect((await loadWalletRecord('bob', address)).rule?.threshold).toBe(7);
    });
  });

  describe('a stored threshold that is not a usable number', () => {
    // Thresholds must be validated; NaN/Infinity serialise to null in JSON, and
    // zero or negative values can never be a notional threshold.
    const badThresholds: [string, unknown][] = [
      ['null (what NaN or Infinity serialise to)', null],
      ['zero', 0],
      ['a negative number', -5],
    ];

    it.each(badThresholds)(
      'does not load a rule with %s as an active threshold',
      async (_n, threshold) => {
        await storeRaw('alice', {
          ...recordWithThreshold(1),
          rule: { enabled: true, threshold, activatedAt: 1 },
        });
        const record = await loadWalletRecord('alice', address);
        const rule = record.rule;
        expect(rule === null || (Number.isFinite(rule.threshold) && rule.threshold > 0)).toBe(true);
      },
    );
  });

  it(`keeps at most ${MAX_STORED_ALERTS} alerts when a record holds more`, async () => {
    const alerts = Array.from({ length: MAX_STORED_ALERTS + 20 }, (_, index) => alertNumber(index));
    await storeRaw('alice', { ...recordWithThreshold(1), alerts });
    const loaded = await loadWalletRecord('alice', address);
    expect(loaded.alerts).toHaveLength(MAX_STORED_ALERTS);
    expect(loaded.alerts[0]?.id).toBe('a0');
  });

  it('caps checkpoint keys at MAX_CHECKPOINT_KEYS on load', async () => {
    const keys = Array.from({ length: MAX_CHECKPOINT_KEYS + 500 }, (_, index) => ({
      key: `k${index}`,
      time: index,
    }));
    await storeRaw('alice', { ...recordWithThreshold(1), checkpoint: { floor: 1, keys } });
    const loaded = await loadWalletRecord('alice', address);
    expect(loaded.checkpoint?.keys).toHaveLength(MAX_CHECKPOINT_KEYS);
  });

  describe('threshold upper bound', () => {
    it.each([1e13, Number.MAX_VALUE])(
      'does not load a rule with threshold %s',
      async (threshold) => {
        await storeRaw('alice', {
          ...recordWithThreshold(1),
          rule: { enabled: true, threshold, activatedAt: 1 },
        });
        const { rule } = await loadWalletRecord('alice', address);
        expect(rule === null || rule.threshold < 1e13).toBe(true);
      },
    );

    it('still loads an ordinary large threshold', async () => {
      await storeRaw('alice', recordWithThreshold(50_000_000));
      expect((await loadWalletRecord('alice', address)).rule?.threshold).toBe(50_000_000);
    });
  });

  it('a load issued while a write for the same key is queued returns the queued value', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = jest.mocked(AsyncStorage.setItem).getMockImplementation();
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      await gate;
      return real?.(key, value);
    });
    saveWalletRecord('alice', address, recordWithThreshold(1));
    saveWalletRecord('alice', address, recordWithThreshold(2));
    // A load may either read the queued value directly or wait for the write to land.
    const releaseSoon = setTimeout(release, 20);
    try {
      const loaded = await loadWalletRecord('alice', address);
      expect(loaded.rule?.threshold).toBe(2);
    } finally {
      clearTimeout(releaseSoon);
      release();
      await flushWrites();
    }
  });

  it('a corrupt-record reset does not race a queued valid write', async () => {
    await storeRaw('alice', '{corrupt');
    const real = jest.mocked(AsyncStorage.getItem).getMockImplementation();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
      const raw = real === undefined ? null : await real(key);
      await gate;
      return raw;
    });
    const loading = loadWalletRecord('alice', address);
    await new Promise((resolve) => setTimeout(resolve, 0));
    saveWalletRecord('alice', address, recordWithThreshold(77));
    release();
    await loading;
    await flushWrites();
    jest.mocked(AsyncStorage.getItem).mockImplementation(real);
    expect((await loadWalletRecord('alice', address)).rule?.threshold).toBe(77);
  });

  describe('write queue', () => {
    function holdWrites(): { release: () => void; setCalls: string[] } {
      const setCalls: string[] = [];
      let release = (): void => {};
      let gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      jest.spyOn(AsyncStorage, 'setItem').mockImplementation(async (_key, value) => {
        setCalls.push(value);
        await gate;
      });
      return {
        setCalls,
        release: () => {
          release();
          gate = Promise.resolve();
        },
      };
    }

    it('serializes writes to one key and coalesces queued states to the last one', async () => {
      const held = holdWrites();
      saveWalletRecord('alice', address, recordWithThreshold(1));
      saveWalletRecord('alice', address, recordWithThreshold(2));
      saveWalletRecord('alice', address, recordWithThreshold(3));
      saveWalletRecord('alice', address, recordWithThreshold(4));
      await Promise.resolve();
      expect(held.setCalls).toHaveLength(1);
      held.release();
      await flushWrites();
      expect(held.setCalls.map((raw) => JSON.parse(raw).rule.threshold)).toEqual([1, 4]);
    });

    it('lets different keys write without waiting for each other', async () => {
      const held = holdWrites();
      saveWalletRecord('alice', address, recordWithThreshold(1));
      saveWalletRecord('bob', address, recordWithThreshold(2));
      await Promise.resolve();
      expect(held.setCalls).toHaveLength(2);
      held.release();
      await flushWrites();
    });

    it('flush resolves only after all queued writes completed', async () => {
      const held = holdWrites();
      saveWalletRecord('alice', address, recordWithThreshold(1));
      saveWalletRecord('bob', address, recordWithThreshold(2));
      let flushed = false;
      const flushing = flushWrites().then(() => {
        flushed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(flushed).toBe(false);
      held.release();
      await flushing;
      expect(flushed).toBe(true);
    });

    it('flush also waits for a write queued while it is waiting', async () => {
      const held = holdWrites();
      saveWalletRecord('alice', address, recordWithThreshold(1));
      const flushing = flushWrites();
      saveWalletRecord('alice', address, recordWithThreshold(2));
      held.release();
      await flushing;
      expect(held.setCalls.map((raw) => JSON.parse(raw).rule.threshold)).toEqual([1, 2]);
    });

    it('flush resolves immediately when nothing is queued', async () => {
      await expect(flushWrites()).resolves.toBeUndefined();
    });

    it('a write queued before a profile switch lands under the old profile key', async () => {
      saveWalletRecord('alice', address, recordWithThreshold(11));
      // The app switches profile before the write has reached storage.
      saveWalletRecord('bob', address, recordWithThreshold(22));
      await flushWrites();
      expect(
        JSON.parse((await AsyncStorage.getItem(walletRecordKey('alice', address))) ?? '').rule
          .threshold,
      ).toBe(11);
      expect(
        JSON.parse((await AsyncStorage.getItem(walletRecordKey('bob', address))) ?? '').rule
          .threshold,
      ).toBe(22);
    });

    it('a failed write does not stop later writes for the key', async () => {
      jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('quota'));
      saveWalletRecord('alice', address, recordWithThreshold(1));
      await flushWrites();
      saveWalletRecord('alice', address, recordWithThreshold(2));
      await flushWrites();
      expect((await loadWalletRecord('alice', address)).rule?.threshold).toBe(2);
    });
  });

  describe('active profile', () => {
    it('is null before anyone signed in', async () => {
      expect(await loadActiveProfileId()).toBeNull();
    });

    it('persists and is cleared on sign-out', async () => {
      saveActiveProfileId('alice');
      await flushWrites();
      expect(await loadActiveProfileId()).toBe('alice');
      clearActiveProfileId();
      await flushWrites();
      expect(await loadActiveProfileId()).toBeNull();
    });

    it('clearing the active profile leaves the profile wallet records in place', async () => {
      saveWalletRecord('alice', address, recordWithThreshold(5));
      saveActiveProfileId('alice');
      clearActiveProfileId();
      await flushWrites();
      expect((await loadWalletRecord('alice', address)).rule?.threshold).toBe(5);
    });

    it('returns null when storage throws', async () => {
      jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
      expect(await loadActiveProfileId()).toBeNull();
    });
  });
});
