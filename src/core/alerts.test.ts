import { parsedFixture, trader1ChronologicalFills } from '../../test/fixtures';
import {
  MAX_CHECKPOINT_KEYS,
  MAX_THRESHOLD,
  type AlertRule,
  type Checkpoint,
} from '../storage/store';
import { decide, EMPTY_CHECKPOINT, parseThreshold, type AlertContext } from './alerts';
import { parseFills, type Fill } from './fills';

const MINUTE_MS = 60_000;
const liveForeground: AlertContext = { isLive: true, isForeground: true, now: 1_800_000_000_000 };

// Three real fills of trader 1 with distinct notionals and times, newest first as delivered.
const [newest = fail('fixture'), middle = fail('fixture'), oldest = fail('fixture')] = pickFills();

function fail(message: string): never {
  throw new Error(message);
}

function pickFills(): Fill[] {
  const fills = parsedFixture('trader1Full');
  const byNotional = fills.filter((fill) => fill.notional > 100);
  const picked: Fill[] = [];
  for (const fill of byNotional) {
    if (picked.every((other) => other.time !== fill.time && other.notional !== fill.notional)) {
      picked.push(fill);
    }
    if (picked.length === 3) {
      break;
    }
  }
  return picked;
}

function ruleFor(fill: Fill, overrides: Partial<AlertRule> = {}): AlertRule {
  return { enabled: true, threshold: fill.notional, activatedAt: oldest.time, ...overrides };
}

// A real fill moved in time with a fresh trade id, for histories longer than the capture.
function shifted(fill: Fill, timeShiftMs: number, copyIndex: number): Fill {
  const [raw] = trader1ChronologicalFills().filter((candidate) => candidate.tid === fill.tid);
  if (raw === undefined) {
    return fail('fill not found in fixture');
  }
  const [copy] = parseFills([
    { ...raw, time: raw.time + timeShiftMs, tid: raw.tid + copyIndex },
  ]).fills;
  return copy ?? fail('shifted fill did not parse');
}

describe('decide', () => {
  it('fires when the notional equals the threshold', () => {
    const decision = decide(ruleFor(newest), EMPTY_CHECKPOINT, newest, liveForeground);
    expect(decision.alert).toMatchObject({
      id: newest.key,
      fillKey: newest.key,
      coin: newest.coin,
      side: newest.side,
      notional: newest.notional,
      time: newest.time,
      createdAt: liveForeground.now,
      read: false,
    });
  });

  it('does not fire just below the threshold but still marks the fill processed', () => {
    const rule = ruleFor(newest, { threshold: newest.notional * (1 + 1e-9) });
    const decision = decide(rule, EMPTY_CHECKPOINT, newest, liveForeground);
    expect(decision.alert).toBeNull();
    expect(decision.checkpoint.keys).toEqual([{ key: newest.key, time: newest.time }]);
  });

  it.each(['snapshot', 'history', 'backfill', 'recovery'])(
    'never alerts or marks keys for a fill that is not live (%s)',
    () => {
      const decision = decide(ruleFor(newest), EMPTY_CHECKPOINT, newest, {
        ...liveForeground,
        isLive: false,
      });
      expect(decision.alert).toBeNull();
      expect(decision.checkpoint).toBe(EMPTY_CHECKPOINT);
    },
  );

  it('ignores a fill from before the rule was activated and does not mark it', () => {
    const rule = ruleFor(middle, { threshold: 1, activatedAt: middle.time + 1 });
    const decision = decide(rule, EMPTY_CHECKPOINT, middle, liveForeground);
    expect(decision.alert).toBeNull();
    expect(decision.checkpoint).toBe(EMPTY_CHECKPOINT);
  });

  it('fires for a fill at exactly the activation time', () => {
    const rule = ruleFor(middle, { threshold: 1, activatedAt: middle.time });
    expect(decide(rule, EMPTY_CHECKPOINT, middle, liveForeground).alert).not.toBeNull();
  });

  it('does nothing for a disabled rule', () => {
    const rule = ruleFor(newest, { enabled: false, threshold: 1 });
    const decision = decide(rule, EMPTY_CHECKPOINT, newest, liveForeground);
    expect(decision.alert).toBeNull();
    expect(decision.checkpoint).toBe(EMPTY_CHECKPOINT);
  });

  it('evaluates each of two out-of-order live fills exactly once', () => {
    const rule = ruleFor(oldest, { threshold: 1 });
    const first = decide(rule, EMPTY_CHECKPOINT, newest, liveForeground);
    const second = decide(rule, first.checkpoint, oldest, liveForeground);
    expect(first.alert?.id).toBe(newest.key);
    expect(second.alert?.id).toBe(oldest.key);
    const again = decide(rule, second.checkpoint, newest, liveForeground);
    const againOlder = decide(rule, second.checkpoint, oldest, liveForeground);
    expect(again.alert).toBeNull();
    expect(againOlder.alert).toBeNull();
  });

  it('yields one alert when the same fill is delivered twice in a row', () => {
    const rule = ruleFor(newest, { threshold: 1 });
    const first = decide(rule, EMPTY_CHECKPOINT, newest, liveForeground);
    const second = decide(rule, first.checkpoint, newest, liveForeground);
    expect(first.alert).not.toBeNull();
    expect(second.alert).toBeNull();
    expect(second.checkpoint).toBe(first.checkpoint);
  });

  it('does not alert for a fill whose key is already in a reloaded checkpoint', () => {
    const reloaded: Checkpoint = { floor: 0, keys: [{ key: newest.key, time: newest.time }] };
    const decision = decide(ruleFor(newest, { threshold: 1 }), reloaded, newest, liveForeground);
    expect(decision.alert).toBeNull();
    expect(decision.checkpoint).toBe(reloaded);
  });

  it('marks a background fill processed without alerting, and stays silent after resume', () => {
    const rule = ruleFor(newest, { threshold: 1 });
    const background = decide(rule, EMPTY_CHECKPOINT, newest, {
      ...liveForeground,
      isForeground: false,
    });
    expect(background.alert).toBeNull();
    expect(background.checkpoint.keys).toHaveLength(1);
    const resumed = decide(rule, background.checkpoint, newest, liveForeground);
    expect(resumed.alert).toBeNull();
  });

  describe('pruning', () => {
    function markAll(fills: Fill[], rule: AlertRule): Checkpoint {
      return fills.reduce(
        (checkpoint, fill) => decide(rule, checkpoint, fill, liveForeground).checkpoint,
        EMPTY_CHECKPOINT,
      );
    }

    it('forgets keys older than ten minutes before the newest and raises the floor to them', () => {
      const rule = ruleFor(oldest, { threshold: 1 });
      const later = shifted(newest, 11 * MINUTE_MS, 1);
      const checkpoint = markAll([oldest, middle, later], rule);
      // oldest and middle are older than later - 10 min, so both are pruned.
      expect(checkpoint.keys).toEqual([{ key: later.key, time: later.time }]);
      expect(checkpoint.floor).toBe(middle.time);
    });

    it('treats a fill at or below the floor as processed even though its key was forgotten', () => {
      const rule = ruleFor(oldest, { threshold: 1 });
      const later = shifted(newest, 11 * MINUTE_MS, 1);
      const checkpoint = markAll([oldest, middle, later], rule);
      const forgotten = decide(rule, checkpoint, oldest, liveForeground);
      const atFloor = decide(rule, checkpoint, middle, liveForeground);
      expect(forgotten.alert).toBeNull();
      expect(atFloor.alert).toBeNull();
      expect(atFloor.checkpoint).toBe(checkpoint);
    });

    it('still evaluates a fill newer than the floor that was never seen', () => {
      const rule = ruleFor(oldest, { threshold: 1 });
      const later = shifted(newest, 11 * MINUTE_MS, 1);
      const checkpoint = markAll([oldest, later], rule);
      const unseen = shifted(middle, 5 * MINUTE_MS, 2);
      expect(unseen.time).toBeGreaterThan(checkpoint.floor);
      expect(decide(rule, checkpoint, unseen, liveForeground).alert?.id).toBe(unseen.key);
    });

    it('never re-alerts a fill that is exactly ten minutes older than the newest', () => {
      const rule = ruleFor(oldest, { threshold: 1 });
      const later = shifted(oldest, 10 * MINUTE_MS, 1);
      const checkpoint = markAll([oldest, later], rule);
      expect(decide(rule, checkpoint, oldest, liveForeground).alert).toBeNull();
    });

    it('caps the processed keys at the newest MAX_CHECKPOINT_KEYS', () => {
      const rule = ruleFor(oldest, { threshold: 1 });
      const copies = Array.from({ length: MAX_CHECKPOINT_KEYS + 20 }, (_, index) =>
        shifted(oldest, index + 1, index + 1),
      );
      const checkpoint = markAll(copies, rule);
      expect(checkpoint.keys).toHaveLength(MAX_CHECKPOINT_KEYS);
      expect(checkpoint.keys[0]?.key).toBe(copies[20]?.key);
      expect(checkpoint.floor).toBe(copies[19]?.time);
      expect(checkpoint.keys[MAX_CHECKPOINT_KEYS - 1]?.key).toBe(copies[copies.length - 1]?.key);
    });
  });
});

describe('parseThreshold', () => {
  it.each(['0', '-1', 'NaN', 'Infinity', '1e400', '', 'abc', '  ', '1,000', '1e3', '.5', '-0'])(
    'rejects %j',
    (text) => {
      expect(parseThreshold(text).isValid).toBe(false);
    },
  );

  it.each([
    ['10000', 10_000],
    ['0.5', 0.5],
    [' 25 ', 25],
    ['1000000000000', MAX_THRESHOLD],
  ])('accepts %j as %d', (text, value) => {
    expect(parseThreshold(text)).toEqual({ isValid: true, value });
  });

  it('rejects a threshold above MAX_THRESHOLD', () => {
    expect(parseThreshold('1000000000001').isValid).toBe(false);
  });

  it('rejects a long digit string that is not finite', () => {
    expect(parseThreshold('9'.repeat(400)).isValid).toBe(false);
  });

  it.each(['9'.repeat(400), '1000000000001'])('explains that %s is too large', (text) => {
    const result = parseThreshold(text);
    expect(result.isValid).toBe(false);
    expect(!result.isValid && result.error).toMatch(/too large/i);
  });
});
