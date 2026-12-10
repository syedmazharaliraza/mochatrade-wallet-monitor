import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Fill } from './fills';

export type FillOrigin = 'history' | 'snapshot' | 'live';
export type SyncStatus = 'idle' | 'loading' | 'synced' | 'failed';

export interface FeedState {
  fills: readonly Fill[];
  version: number;
  syncStatus: SyncStatus;
  isSubscribed: boolean;
  ingest: (incoming: readonly Fill[], origin: FillOrigin) => void;
  setSyncStatus: (syncStatus: SyncStatus) => void;
  setSubscribed: (isSubscribed: boolean) => void;
}

export type FeedStore = StoreApi<FeedState>;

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

export function createFeedStore(): FeedStore {
  // Mutated in place so a live batch does not copy thousands of entries; `version` signals changes.
  const fillsByKey = new Map<string, Fill>();

  return createStore<FeedState>((set, get) => ({
    fills: [],
    version: 0,
    syncStatus: 'idle',
    isSubscribed: false,

    ingest: (incoming, _origin) => {
      const added: Fill[] = [];
      for (const fill of incoming) {
        if (!fillsByKey.has(fill.key)) {
          fillsByKey.set(fill.key, fill);
          added.push(fill);
        }
      }
      if (added.length === 0) {
        return;
      }
      added.sort(compareFills);
      const { fills, version } = get();
      set({ fills: mergeSorted(fills, added), version: version + 1 });
    },

    setSyncStatus: (syncStatus) => set({ syncStatus }),
    setSubscribed: (isSubscribed) => set({ isSubscribed }),
  }));
}
