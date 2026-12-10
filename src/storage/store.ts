import AsyncStorage from '@react-native-async-storage/async-storage';

export const MAX_STORED_ALERTS = 50;
export const MAX_CHECKPOINT_KEYS = 500;
export const MAX_THRESHOLD = 1e12;

export interface AlertRule {
  enabled: boolean;
  threshold: number;
  activatedAt: number;
}

export interface CheckpointEntry {
  key: string;
  time: number;
}

// Entries are ordered oldest to newest.
export interface Checkpoint {
  floor: number;
  keys: CheckpointEntry[];
}

export interface StoredAlert {
  id: string;
  fillKey: string;
  coin: string;
  side: 'B' | 'A';
  notional: number;
  time: number;
  createdAt: number;
  read: boolean;
}

export interface WalletRecord {
  schemaVersion: 1;
  rule: AlertRule | null;
  checkpoint: Checkpoint | null;
  alerts: StoredAlert[];
}

const ACTIVE_PROFILE_KEY = 'mochatrade:v1:active-profile';

export function walletRecordKey(profileId: string, address: string): string {
  return `mochatrade:v1:profile:${profileId}:wallet:${address}`;
}

export function createDefaultRecord(): WalletRecord {
  return { schemaVersion: 1, rule: null, checkpoint: null, alerts: [] };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRule(value: unknown): AlertRule | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isObject(value)) {
    return undefined;
  }
  const { enabled, threshold, activatedAt } = value;
  if (
    typeof enabled !== 'boolean' ||
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold <= 0 ||
    threshold > MAX_THRESHOLD ||
    typeof activatedAt !== 'number' ||
    !Number.isFinite(activatedAt)
  ) {
    return undefined;
  }
  return { enabled, threshold, activatedAt };
}

function parseCheckpoint(value: unknown): Checkpoint | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isObject(value)) {
    return undefined;
  }
  const { floor, keys } = value;
  if (typeof floor !== 'number' || !Number.isFinite(floor) || !Array.isArray(keys)) {
    return undefined;
  }
  const validKeys: CheckpointEntry[] = [];
  for (const entry of keys) {
    if (
      !isObject(entry) ||
      typeof entry.key !== 'string' ||
      typeof entry.time !== 'number' ||
      !Number.isFinite(entry.time)
    ) {
      return undefined;
    }
    validKeys.push({ key: entry.key, time: entry.time });
  }
  return { floor, keys: validKeys.slice(-MAX_CHECKPOINT_KEYS) };
}

function parseAlert(value: unknown): StoredAlert | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { id, fillKey, coin, side, notional, time, createdAt, read } = value;
  if (
    typeof id !== 'string' ||
    typeof fillKey !== 'string' ||
    typeof coin !== 'string' ||
    (side !== 'B' && side !== 'A') ||
    typeof notional !== 'number' ||
    !Number.isFinite(notional) ||
    typeof time !== 'number' ||
    !Number.isFinite(time) ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    typeof read !== 'boolean'
  ) {
    return undefined;
  }
  return { id, fillKey, coin, side, notional, time, createdAt, read };
}

function parseAlerts(value: unknown): StoredAlert[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const alerts: StoredAlert[] = [];
  for (const entry of value) {
    const alert = parseAlert(entry);
    if (alert === undefined) {
      return undefined;
    }
    alerts.push(alert);
  }
  return alerts.slice(0, MAX_STORED_ALERTS);
}

export function parseWalletRecord(value: unknown): WalletRecord | undefined {
  if (!isObject(value) || value.schemaVersion !== 1) {
    return undefined;
  }
  const rule = parseRule(value.rule);
  const checkpoint = parseCheckpoint(value.checkpoint);
  const alerts = parseAlerts(value.alerts);
  if (rule === undefined || checkpoint === undefined || alerts === undefined) {
    return undefined;
  }
  return { schemaVersion: 1, rule, checkpoint, alerts };
}

// A missing, unreadable or invalid record is the default record; an invalid one is also removed
// so it does not fail again on every launch.
export async function loadWalletRecord(profileId: string, address: string): Promise<WalletRecord> {
  const key = walletRecordKey(profileId, address);
  // A write queued by an earlier session must land first, or this load would read an older state.
  await writeLoops.get(key);
  const writesBeforeRead = writeCounts.get(key) ?? 0;
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw === null) {
      return createDefaultRecord();
    }
    const record = parseWalletRecord(JSON.parse(raw));
    if (record !== undefined) {
      return record;
    }
  } catch {
    // Unparseable JSON or an unavailable storage backend is handled like an invalid record.
  }
  // A write queued while this read was in progress, even one that has already finished, is newer
  // than the corrupt value, so it must win.
  if ((writeCounts.get(key) ?? 0) === writesBeforeRead) {
    enqueueWrite(key, null);
  }
  return createDefaultRecord();
}

// Per key: one write in flight, and states queued meanwhile collapse to the newest one. A null
// value removes the key. The key is fixed when the write is queued, so a session that was
// replaced still writes into its own profile's record.
const pendingValues = new Map<string, string | null>();
const writeLoops = new Map<string, Promise<void>>();
const writeCounts = new Map<string, number>();

async function runWrites(key: string): Promise<void> {
  while (pendingValues.has(key)) {
    const value = pendingValues.get(key) ?? null;
    pendingValues.delete(key);
    try {
      if (value === null) {
        await AsyncStorage.removeItem(key);
      } else {
        await AsyncStorage.setItem(key, value);
      }
    } catch {
      // A failed write is superseded by the next state that is queued for this key.
    }
  }
  writeLoops.delete(key);
}

function enqueueWrite(key: string, value: string | null): void {
  pendingValues.set(key, value);
  writeCounts.set(key, (writeCounts.get(key) ?? 0) + 1);
  if (!writeLoops.has(key)) {
    writeLoops.set(key, runWrites(key));
  }
}

export function saveWalletRecord(profileId: string, address: string, record: WalletRecord): void {
  enqueueWrite(walletRecordKey(profileId, address), JSON.stringify(record));
}

export async function flushWrites(): Promise<void> {
  while (writeLoops.size > 0) {
    await Promise.all(writeLoops.values());
  }
}

export async function loadActiveProfileId(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveProfileId(profileId: string): void {
  enqueueWrite(ACTIVE_PROFILE_KEY, profileId);
}

export function clearActiveProfileId(): void {
  enqueueWrite(ACTIVE_PROFILE_KEY, null);
}
