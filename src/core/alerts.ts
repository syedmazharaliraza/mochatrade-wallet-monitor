import {
  MAX_CHECKPOINT_KEYS,
  MAX_THRESHOLD,
  type AlertRule,
  type Checkpoint,
  type StoredAlert,
} from '../storage/store';
import type { Fill } from './fills';

const PROCESSED_KEY_WINDOW_MS = 10 * 60 * 1000;
const THRESHOLD_PATTERN = /^\d+(\.\d+)?$/;

export type ThresholdResult = { isValid: true; value: number } | { isValid: false; error: string };

export interface AlertContext {
  isLive: boolean;
  isForeground: boolean;
  now: number;
}

export interface AlertDecision {
  checkpoint: Checkpoint;
  alert: StoredAlert | null;
}

export const EMPTY_CHECKPOINT: Checkpoint = { floor: 0, keys: [] };

export function parseThreshold(text: string): ThresholdResult {
  const trimmed = text.trim();
  if (!THRESHOLD_PATTERN.test(trimmed)) {
    return { isValid: false, error: 'Enter a positive number, for example 10000.' };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value > MAX_THRESHOLD) {
    return { isValid: false, error: 'The threshold is too large.' };
  }
  if (value <= 0) {
    return { isValid: false, error: 'The threshold must be greater than zero.' };
  }
  return { isValid: true, value };
}

// Keys older than the window are forgotten and the floor rises to the newest forgotten time, so
// a fill that arrives later than the window counts as processed: no duplicate, at the cost of a
// possibly missed very late fill. Keys stay ordered oldest to newest.
function pruneCheckpoint(checkpoint: Checkpoint): Checkpoint {
  const newestTime = checkpoint.keys.reduce((newest, entry) => Math.max(newest, entry.time), 0);
  const cutoff = newestTime - PROCESSED_KEY_WINDOW_MS;
  const ordered = [...checkpoint.keys].sort((a, b) => a.time - b.time);
  const firstKept = Math.max(
    ordered.findIndex((entry) => entry.time > cutoff),
    ordered.length - MAX_CHECKPOINT_KEYS,
    0,
  );
  const pruned = ordered.slice(0, firstKept);
  const prunedNewest = pruned.reduce((newest, entry) => Math.max(newest, entry.time), 0);
  return {
    floor: Math.max(checkpoint.floor, prunedNewest),
    keys: ordered.slice(firstKept),
  };
}

// Only live fills of an enabled rule are evaluated; history, snapshots and recovery never reach
// here. A fill is marked processed even when it is below the threshold or the app is in the
// background, so it can never alert later. The caller keeps the checkpoint it passed in when
// nothing changed (the returned checkpoint is then the same object).
export function decide(
  rule: AlertRule,
  checkpoint: Checkpoint,
  fill: Fill,
  context: AlertContext,
): AlertDecision {
  const isEvaluable = context.isLive && rule.enabled;
  const isNew =
    fill.time >= rule.activatedAt &&
    fill.time > checkpoint.floor &&
    !checkpoint.keys.some((entry) => entry.key === fill.key);
  if (!isEvaluable || !isNew) {
    return { checkpoint, alert: null };
  }
  const marked = pruneCheckpoint({
    floor: checkpoint.floor,
    keys: [...checkpoint.keys, { key: fill.key, time: fill.time }],
  });
  const shouldAlert = context.isForeground && fill.notional >= rule.threshold;
  if (!shouldAlert) {
    return { checkpoint: marked, alert: null };
  }
  return {
    checkpoint: marked,
    alert: {
      id: fill.key,
      fillKey: fill.key,
      coin: fill.coin,
      side: fill.side,
      notional: fill.notional,
      time: fill.time,
      createdAt: context.now,
      read: false,
    },
  };
}
