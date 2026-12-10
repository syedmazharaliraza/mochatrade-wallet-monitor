import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Fill, ParsedFills } from './fills';

export type FillOrigin = 'history' | 'snapshot' | 'live';
export type SyncStatus =
  'idle' | 'loading' | 'synced' | 'recovering' | 'partial' | 'failed' | 'stale';
export type OlderStatus = 'idle' | 'loading' | 'failed' | 'exhausted' | 'limit';

// Inclusive millisecond range.
export interface TimeRange {
  start: number;
  end: number;
}

export interface GapRow extends TimeRange {
  isGap: true;
  key: string;
  isPossibleLoss: boolean;
}

export type FeedRow = Fill | GapRow;

export interface IngestCoverage {
  range?: TimeRange;
  possibleLossTimes?: readonly number[];
}

export interface WalletFilters {
  symbol: string;
  side: 'all' | 'B' | 'A';
}

export const DEFAULT_FILTERS: WalletFilters = { symbol: '', side: 'all' };

export interface FeedState {
  // Newest first. Fills held back while the user is scrolled away are in `pendingFills` instead.
  fills: readonly Fill[];
  pendingFills: readonly Fill[];
  // `fills` interleaved with gap rows; the same array as `fills` while there is no gap.
  rows: readonly FeedRow[];
  // Time ranges known to be complete, oldest first and never touching each other.
  windows: readonly TimeRange[];
  // Holes between consecutive windows, newest first; `start` is the older window's end.
  gaps: readonly TimeRange[];
  // Milliseconds where more fills exist than the API will return, so they cannot be recovered.
  possibleLossTimes: readonly number[];
  // Changes whenever `rows` changes.
  version: number;
  syncStatus: SyncStatus;
  olderStatus: OlderStatus;
  isSubscribed: boolean;
  isFollowingLatest: boolean;
  ingest: (incoming: readonly Fill[], coverage?: IngestCoverage) => void;
  extendLiveCoverage: (time: number) => void;
  freezeLiveCoverage: () => void;
  trimToLatest: (fillCount: number) => void;
  setFollowingLatest: (isFollowing: boolean) => void;
  showPending: () => void;
  setSyncStatus: (syncStatus: SyncStatus) => void;
  setOlderStatus: (olderStatus: OlderStatus) => void;
  setSubscribed: (isSubscribed: boolean) => void;
}

export type FeedStore = StoreApi<FeedState>;

// Beyond this the pending buffer is merged into the rows, which bounds memory without losing fills.
const MAX_PENDING_FILLS = 500;

export function isGapRow(row: FeedRow | undefined): row is GapRow {
  return row !== undefined && 'isGap' in row;
}

// Bounds come from the server's own fill times, never the device clock, which may be skewed. A
// full page can stop partway through its oldest millisecond, so that millisecond is not claimed.
// An empty response means the wallet has no fills at all.
export function newestFillsCoverage(parsed: ParsedFills, limit: number): TimeRange | null {
  if (parsed.rawCount === 0) {
    return { start: 0, end: 0 };
  }
  if (parsed.rawOldestTime === null || parsed.rawNewestTime === null) {
    return null;
  }
  if (parsed.rawCount < limit) {
    return { start: 0, end: parsed.rawNewestTime };
  }
  // A full page inside a single millisecond proves nothing about that millisecond.
  const start = parsed.rawOldestTime + 1;
  return start > parsed.rawNewestTime ? null : { start, end: parsed.rawNewestTime };
}

// Newest first. Fills in the same millisecond are common, so tid and key keep the order stable.
function compareFills(a: Fill, b: Fill): number {
  if (a.time !== b.time) {
    return b.time - a.time;
  }
  if (a.tid !== b.tid) {
    return b.tid - a.tid;
  }
  if (a.key < b.key) {
    return -1;
  }
  return a.key > b.key ? 1 : 0;
}

function mergeSorted(existing: readonly Fill[], added: readonly Fill[]): Fill[] {
  const merged: Fill[] = [];
  let existingIndex = 0;
  let addedIndex = 0;
  while (existingIndex < existing.length && addedIndex < added.length) {
    const existingFill = existing[existingIndex];
    const addedFill = added[addedIndex];
    if (existingFill === undefined || addedFill === undefined) {
      break;
    }
    if (compareFills(existingFill, addedFill) <= 0) {
      merged.push(existingFill);
      existingIndex += 1;
    } else {
      merged.push(addedFill);
      addedIndex += 1;
    }
  }
  return merged.concat(existing.slice(existingIndex), added.slice(addedIndex));
}

// Two windows are one when they overlap or touch (inclusive milliseconds: end + 1 === start).
function addWindow(windows: readonly TimeRange[], added: TimeRange): TimeRange[] {
  const result: TimeRange[] = [];
  let merged = added;
  let isMergedPlaced = false;
  for (const window of windows) {
    if (window.end + 1 < merged.start) {
      result.push(window);
    } else if (merged.end + 1 < window.start) {
      if (!isMergedPlaced) {
        result.push(merged);
        isMergedPlaced = true;
      }
      result.push(window);
    } else {
      merged = {
        start: Math.min(window.start, merged.start),
        end: Math.max(window.end, merged.end),
      };
    }
  }
  if (!isMergedPlaced) {
    result.push(merged);
  }
  return result;
}

function findGaps(windows: readonly TimeRange[]): TimeRange[] {
  const gaps: TimeRange[] = [];
  for (let index = windows.length - 1; index > 0; index -= 1) {
    const older = windows[index - 1];
    const newer = windows[index];
    if (older !== undefined && newer !== undefined) {
      gaps.push({ start: older.end, end: newer.start });
    }
  }
  return gaps;
}

function isSameRanges(a: readonly TimeRange[], b: readonly TimeRange[]): boolean {
  return (
    a.length === b.length &&
    a.every((range, i) => range.start === b[i]?.start && range.end === b[i]?.end)
  );
}

function clipWindows(windows: readonly TimeRange[], cutTime: number): TimeRange[] {
  return windows
    .filter((window) => window.end >= cutTime)
    .map((window) => ({ start: Math.max(window.start, cutTime), end: window.end }));
}

function toGapRow(range: TimeRange, isPossibleLoss: boolean): GapRow {
  return {
    isGap: true,
    key: `gap|${range.start}|${range.end}|${isPossibleLoss ? 'loss' : 'hole'}`,
    start: range.start,
    end: range.end,
    isPossibleLoss,
  };
}

// A gap sits directly above the first fill that is older than the gap's newer edge.
function buildRows(
  fills: readonly Fill[],
  gaps: readonly TimeRange[],
  possibleLossTimes: readonly number[],
): readonly FeedRow[] {
  if (gaps.length === 0 && possibleLossTimes.length === 0) {
    return fills;
  }
  const markers = [
    ...gaps.map((gap) => toGapRow(gap, false)),
    ...possibleLossTimes.map((time) => toGapRow({ start: time, end: time }, true)),
  ].sort((a, b) => b.end - a.end);
  const rows: FeedRow[] = [];
  let markerIndex = 0;
  for (const fill of fills) {
    let marker = markers[markerIndex];
    while (marker !== undefined && marker.end > fill.time) {
      rows.push(marker);
      markerIndex += 1;
      marker = markers[markerIndex];
    }
    rows.push(fill);
  }
  return rows.concat(markers.slice(markerIndex));
}

export function filterRows(rows: readonly FeedRow[], filters: WalletFilters): readonly FeedRow[] {
  const symbol = filters.symbol.trim().toUpperCase();
  if (symbol === '' && filters.side === 'all') {
    return rows;
  }
  return rows.filter((row) => {
    if (isGapRow(row)) {
      return true;
    }
    return (
      row.coin.toUpperCase().includes(symbol) &&
      (filters.side === 'all' || row.side === filters.side)
    );
  });
}

export function selectLatestFill(state: FeedState): Fill | undefined {
  return state.pendingFills[0] ?? state.fills[0];
}

export function createFeedStore(): FeedStore {
  // Mutated in place so a live batch does not copy thousands of entries; `version` signals changes.
  const fillsByKey = new Map<string, Fill>();

  return createStore<FeedState>((set, get) => {
    // Every change to what the list shows goes through here so rows and version stay in step.
    function commitList(change: Partial<FeedState>): void {
      const next = { ...get(), ...change };
      const gaps = findGaps(next.windows);
      set({
        ...change,
        gaps,
        rows: buildRows(next.fills, gaps, next.possibleLossTimes),
        version: next.version + 1,
      });
    }

    return {
      fills: [],
      pendingFills: [],
      rows: [],
      windows: [],
      gaps: [],
      possibleLossTimes: [],
      version: 0,
      syncStatus: 'idle',
      olderStatus: 'idle',
      isSubscribed: false,
      isFollowingLatest: true,

      ingest: (incoming, coverage = {}) => {
        const state = get();
        const added: Fill[] = [];
        for (const fill of incoming) {
          if (!fillsByKey.has(fill.key)) {
            fillsByKey.set(fill.key, fill);
            added.push(fill);
          }
        }
        added.sort(compareFills);

        // While the user is scrolled away, anything newer than the displayed top waits in the
        // pending buffer so the visible rows do not shift.
        const top = state.fills[0];
        const isHoldingBack = !state.isFollowingLatest && top !== undefined;
        const heldBack: Fill[] = [];
        const forRows: Fill[] = [];
        for (const fill of added) {
          if (isHoldingBack && compareFills(fill, top) < 0) {
            heldBack.push(fill);
          } else {
            forRows.push(fill);
          }
        }

        let windows = state.windows;
        if (coverage.range !== undefined) {
          windows = addWindow(windows, coverage.range);
        }
        const lossTimes = (coverage.possibleLossTimes ?? []).filter(
          (time) => !state.possibleLossTimes.includes(time),
        );
        const possibleLossTimes =
          lossTimes.length === 0
            ? state.possibleLossTimes
            : [...state.possibleLossTimes, ...lossTimes].sort((a, b) => b - a);

        let pendingFills = state.pendingFills;
        let fills = state.fills;
        if (heldBack.length > 0) {
          pendingFills = mergeSorted(pendingFills, heldBack);
          if (pendingFills.length > MAX_PENDING_FILLS) {
            forRows.push(...pendingFills);
            forRows.sort(compareFills);
            pendingFills = [];
          }
        }
        if (forRows.length > 0) {
          fills = mergeSorted(fills, forRows);
        }

        const isRowsChanged =
          fills !== state.fills ||
          possibleLossTimes !== state.possibleLossTimes ||
          !isSameRanges(findGaps(windows), state.gaps);
        if (isRowsChanged) {
          commitList({ fills, pendingFills, windows, possibleLossTimes });
        } else if (pendingFills !== state.pendingFills || windows !== state.windows) {
          set({ pendingFills, windows });
        }
      },

      // Only the newest window grows: a live frame can only arrive while the subscription that
      // produced that window's snapshot is still acknowledged.
      extendLiveCoverage: (time) => {
        const { windows } = get();
        const newest = windows[windows.length - 1];
        if (newest === undefined || newest.end >= time) {
          return;
        }
        set({ windows: [...windows.slice(0, -1), { start: newest.start, end: time }] });
      },

      // The newest millisecond may have been cut off mid-batch when the connection dropped, so the
      // window stops one millisecond earlier; recovery refetches from there.
      freezeLiveCoverage: () => {
        const { windows } = get();
        const newest = windows[windows.length - 1];
        if (newest === undefined || newest.end <= newest.start) {
          return;
        }
        set({ windows: [...windows.slice(0, -1), { start: newest.start, end: newest.end - 1 }] });
      },

      // Keeps every fill that shares the millisecond of the last one kept, so a tie is never split.
      trimToLatest: (fillCount) => {
        const { fills, windows, possibleLossTimes } = get();
        const cutFill = fills[fillCount - 1];
        if (cutFill === undefined || fills.length <= fillCount) {
          return;
        }
        const cutTime = cutFill.time;
        const kept = fills.filter((fill) => fill.time >= cutTime);
        for (const fill of fills) {
          if (fill.time < cutTime) {
            fillsByKey.delete(fill.key);
          }
        }
        commitList({
          fills: kept,
          windows: clipWindows(windows, cutTime),
          possibleLossTimes: possibleLossTimes.filter((time) => time >= cutTime),
        });
      },

      setFollowingLatest: (isFollowing) => {
        if (isFollowing) {
          get().showPending();
        } else {
          set({ isFollowingLatest: false });
        }
      },

      showPending: () => {
        const { pendingFills, fills } = get();
        if (pendingFills.length === 0) {
          set({ isFollowingLatest: true });
          return;
        }
        commitList({
          fills: mergeSorted(fills, pendingFills),
          pendingFills: [],
          isFollowingLatest: true,
        });
      },

      setSyncStatus: (syncStatus) => set({ syncStatus }),
      setOlderStatus: (olderStatus) => set({ olderStatus }),
      setSubscribed: (isSubscribed) => set({ isSubscribed }),
    };
  });
}
