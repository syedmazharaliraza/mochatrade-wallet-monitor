export interface Fill {
  key: string;
  coin: string;
  side: 'B' | 'A';
  px: string;
  sz: string;
  notional: number;
  time: number;
  tid: number;
  oid: number;
  notionalText: string;
  timeText: string;
}

// The raw fields describe the whole response before malformed and out-of-scope entries are
// removed, because page completeness and paging cursors depend on the raw data.
export interface ParsedFills {
  fills: Fill[];
  droppedCount: number;
  rawCount: number;
  rawOldestTime: number | null;
  rawNewestTime: number | null;
}

// Page sizes of the API: a response that reaches its limit may be cut off.
export const FILLS_PAGE_LIMIT = 2000;
export const SNAPSHOT_FILL_LIMIT = 30;

const MAX_COIN_LENGTH = 32;
const COIN_PATTERN = /^[A-Za-z0-9:@/._-]+$/;
const DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

const usdFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatFillTime(time: number): string {
  return timeFormatter.format(time);
}

export function formatUsd(amount: number): string {
  return usdFormatter.format(amount);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePositiveDecimal(value: unknown): number | null {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function fillKey(coin: string, tid: number, oid: number): string {
  return `${coin}|${tid}|${oid}`;
}

// Spot coins look like "@107" or "PURR/USDC"; HIP-3 perps from other dexes look like "xyz:ARM".
export function isFirstDexPerp(coin: string): boolean {
  return !coin.startsWith('@') && !coin.includes('/') && !coin.includes(':');
}

export function parseFill(raw: unknown): Fill | null {
  if (!isRecord(raw)) {
    return null;
  }
  const { coin, px, sz, side, time, tid, oid } = raw;

  if (typeof coin !== 'string' || coin.length > MAX_COIN_LENGTH || !COIN_PATTERN.test(coin)) {
    return null;
  }
  if (side !== 'B' && side !== 'A') {
    return null;
  }
  const price = parsePositiveDecimal(px);
  const size = parsePositiveDecimal(sz);
  if (price === null || size === null || typeof px !== 'string' || typeof sz !== 'string') {
    return null;
  }
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0) {
    return null;
  }
  if (typeof tid !== 'number' || !Number.isSafeInteger(tid)) {
    return null;
  }
  if (typeof oid !== 'number' || !Number.isSafeInteger(oid)) {
    return null;
  }

  const notional = price * size;
  return {
    key: fillKey(coin, tid, oid),
    coin,
    side,
    px,
    sz,
    notional,
    time,
    tid,
    oid,
    notionalText: formatUsd(notional),
    timeText: formatFillTime(time),
  };
}

export function parseFills(raw: unknown): ParsedFills {
  const parsed: ParsedFills = {
    fills: [],
    droppedCount: 0,
    rawCount: 0,
    rawOldestTime: null,
    rawNewestTime: null,
  };
  if (!Array.isArray(raw)) {
    return parsed;
  }
  parsed.rawCount = raw.length;
  for (const entry of raw) {
    if (isRecord(entry) && typeof entry.time === 'number' && Number.isFinite(entry.time)) {
      parsed.rawOldestTime = Math.min(parsed.rawOldestTime ?? entry.time, entry.time);
      parsed.rawNewestTime = Math.max(parsed.rawNewestTime ?? entry.time, entry.time);
    }
    const fill = parseFill(entry);
    if (fill === null) {
      parsed.droppedCount += 1;
    } else if (isFirstDexPerp(fill.coin)) {
      parsed.fills.push(fill);
    }
  }
  return parsed;
}
