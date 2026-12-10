import {
  firstRawFill,
  parsedFixture,
  rawSnapshotFrame,
  rawUserFillsFixtures,
} from '../../test/fixtures';
import {
  createFeedStore,
  filterRows,
  isGapRow,
  newestFillsCoverage,
  selectLatestFill,
  type FeedStore,
} from './feed';
import { parseFill, parseFills, type Fill } from './fills';

function fillWith(overrides: Record<string, unknown>): Fill {
  const fill = parseFill({ ...firstRawFill('trader1Full'), ...overrides });
  if (fill === null) {
    throw new Error('test fill did not parse');
  }
  return fill;
}

function isNewestFirst(fills: readonly Fill[]): boolean {
  return fills.every((fill, index) => index === 0 || (fills[index - 1]?.time ?? 0) >= fill.time);
}

describe('feed store ingest', () => {
  it('holds one copy of a fill that is ingested twice', () => {
    const store = createFeedStore();
    const fills = parsedFixture('trader2');
    store.getState().ingest(fills);
    store.getState().ingest(fills);
    expect(store.getState().fills).toHaveLength(fills.length);
  });

  it('does not duplicate fills when a snapshot overlaps the REST history', () => {
    const store = createFeedStore();
    const history = parsedFixture('trader1Full');
    store.getState().ingest(history);
    const frame = rawSnapshotFrame as { data: { fills: unknown } };
    const snapshotFills = parseFills(frame.data.fills).fills;
    const overlap = snapshotFills.filter((fill) => history.some((h) => h.key === fill.key));
    store.getState().ingest(snapshotFills);
    const keys = store.getState().fills.map((fill) => fill.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(store.getState().fills).toHaveLength(
      history.length + snapshotFills.length - overlap.length,
    );
  });

  it('keeps fills newest first after ingesting an oldest-first batch', () => {
    const store = createFeedStore();
    const oldestFirst = [...parsedFixture('trader2')].reverse();
    store.getState().ingest(oldestFirst);
    expect(isNewestFirst(store.getState().fills)).toBe(true);
  });

  it('merges a late older batch and a newer batch into one ordered list', () => {
    const store = createFeedStore();
    const all = parsedFixture('trader2');
    const newer = all.slice(0, 50);
    const older = all.slice(100, 150);
    store.getState().ingest(newer);
    store.getState().ingest(older);
    store.getState().ingest(all.slice(50, 100));
    expect(isNewestFirst(store.getState().fills)).toBe(true);
    expect(store.getState().fills).toHaveLength(150);
  });

  it('orders fills with the same millisecond identically regardless of ingest order', () => {
    const sameMs = [1, 2, 3, 4, 5].map((n) =>
      fillWith({ time: 1796846760000, tid: 1000 + n, oid: n }),
    );
    const forward = createFeedStore();
    const backward = createFeedStore();
    forward.getState().ingest(sameMs);
    backward.getState().ingest([...sameMs].reverse());
    const shuffled = createFeedStore();
    for (const fill of [sameMs[2], sameMs[0], sameMs[4], sameMs[1], sameMs[3]]) {
      if (fill) shuffled.getState().ingest([fill]);
    }
    const keysOf = (store: typeof forward) => store.getState().fills.map((f) => f.key);
    expect(keysOf(backward)).toEqual(keysOf(forward));
    expect(keysOf(shuffled)).toEqual(keysOf(forward));
  });

  it('does not change version or the fills array on a no-op ingest', () => {
    const store = createFeedStore();
    const fills = parsedFixture('trader2').slice(0, 10);
    store.getState().ingest(fills);
    const before = store.getState();
    store.getState().ingest(fills);
    expect(store.getState().version).toBe(before.version);
    expect(store.getState().fills).toBe(before.fills);
  });

  it('increments version when something new arrives', () => {
    const store = createFeedStore();
    const [first, second] = parsedFixture('trader2');
    if (!first || !second) throw new Error('fixture too small');
    store.getState().ingest([first]);
    const versionBefore = store.getState().version;
    store.getState().ingest([second]);
    expect(store.getState().version).toBeGreaterThan(versionBefore);
  });

  it('treats the same tid with a different oid as a different fill', () => {
    const store = createFeedStore();
    store.getState().ingest([fillWith({ tid: 7, oid: 1 }), fillWith({ tid: 7, oid: 2 })]);
    expect(store.getState().fills).toHaveLength(2);
  });
});

// trader1Full, newest first: about 7 fills a second, with many fills sharing a millisecond.
const trader1 = parsedFixture('trader1Full');

function timeOf(fills: readonly Fill[], index: number): number {
  const fill = fills[index];
  if (fill === undefined) throw new Error(`no fill at ${index}`);
  return fill.time;
}

describe('feed coverage windows and gaps', () => {
  it('merges two windows that touch at end + 1 into one', () => {
    const store = createFeedStore();
    store.getState().ingest([], { range: { start: 0, end: 99 } });
    store.getState().ingest([], { range: { start: 100, end: 200 } });
    expect(store.getState().windows).toEqual([{ start: 0, end: 200 }]);
    expect(store.getState().gaps).toEqual([]);
  });

  it('keeps two windows apart when one millisecond lies between them', () => {
    const store = createFeedStore();
    store.getState().ingest([], { range: { start: 0, end: 99 } });
    store.getState().ingest([], { range: { start: 101, end: 200 } });
    expect(store.getState().windows).toEqual([
      { start: 0, end: 99 },
      { start: 101, end: 200 },
    ]);
    expect(store.getState().gaps).toEqual([{ start: 99, end: 101 }]);
  });

  it('merges overlapping windows and one that bridges two others', () => {
    const store = createFeedStore();
    store.getState().ingest([], { range: { start: 0, end: 50 } });
    store.getState().ingest([], { range: { start: 100, end: 150 } });
    store.getState().ingest([], { range: { start: 200, end: 250 } });
    expect(store.getState().gaps).toHaveLength(2);
    store.getState().ingest([], { range: { start: 40, end: 210 } });
    expect(store.getState().windows).toEqual([{ start: 0, end: 250 }]);
    expect(store.getState().gaps).toEqual([]);
  });

  it('is independent of the order in which windows arrive', () => {
    const ranges = [
      { start: 300, end: 400 },
      { start: 0, end: 100 },
      { start: 101, end: 150 },
      { start: 200, end: 299 },
    ];
    const forward = createFeedStore();
    const reversed = createFeedStore();
    ranges.forEach((range) => forward.getState().ingest([], { range }));
    [...ranges].reverse().forEach((range) => reversed.getState().ingest([], { range }));
    expect(forward.getState().windows).toEqual([
      { start: 0, end: 150 },
      { start: 200, end: 400 },
    ]);
    expect(reversed.getState().windows).toEqual(forward.getState().windows);
  });

  function storeWithHole(): {
    store: FeedStore;
    missing: Fill[];
    holeStart: number;
    holeEnd: number;
  } {
    const newer = trader1.slice(0, 1000);
    const missing = trader1.slice(1000, 1200);
    const older = trader1.slice(1200);
    const holeStart = timeOf(trader1, 1200);
    const holeEnd = timeOf(trader1, 999);
    const store = createFeedStore();
    store.getState().ingest(older, {
      range: { start: timeOf(older, older.length - 1), end: holeStart },
    });
    store.getState().ingest(newer, { range: { start: holeEnd, end: timeOf(newer, 0) + 1000 } });
    return { store, missing, holeStart, holeEnd };
  }

  it('shows a hole between two windows as one gap row between the fills around it', () => {
    const { store, holeStart, holeEnd } = storeWithHole();
    const rows = store.getState().rows;
    const gapIndexes = rows.flatMap((row, index) => (isGapRow(row) ? [index] : []));
    expect(gapIndexes).toEqual([1000]);
    const gapRow = rows[1000];
    expect(gapRow && isGapRow(gapRow) && [gapRow.start, gapRow.end]).toEqual([holeStart, holeEnd]);
    expect(gapRow && isGapRow(gapRow) && gapRow.isPossibleLoss).toBe(false);
    expect(store.getState().fills).toHaveLength(1800);
    expect(rows).toHaveLength(1801);
  });

  it('removes the gap row once the missing range is ingested', () => {
    const { store, missing, holeStart, holeEnd } = storeWithHole();
    const versionBefore = store.getState().version;
    store.getState().ingest(missing, { range: { start: holeStart, end: holeEnd } });
    expect(store.getState().gaps).toEqual([]);
    expect(store.getState().windows).toHaveLength(1);
    expect(store.getState().rows).toBe(store.getState().fills);
    expect(store.getState().rows.some(isGapRow)).toBe(false);
    expect(store.getState().fills).toHaveLength(2000 - 0);
    expect(store.getState().version).toBeGreaterThan(versionBefore);
  });

  it('keeps the gap row when the recovery page covers only part of the hole', () => {
    const { store, missing, holeStart, holeEnd } = storeWithHole();
    const halfWay = Math.floor((holeStart + holeEnd) / 2);
    store.getState().ingest(missing.slice(100), { range: { start: holeStart, end: halfWay } });
    expect(store.getState().gaps).toEqual([{ start: halfWay, end: holeEnd }]);
    expect(store.getState().rows.filter(isGapRow)).toHaveLength(1);
  });

  it('puts a possible-loss marker among the rows without opening a gap', () => {
    const store = createFeedStore();
    const stuckTime = timeOf(trader1, 500);
    store.getState().ingest(trader1, {
      range: { start: timeOf(trader1, 1999), end: timeOf(trader1, 0) },
      possibleLossTimes: [stuckTime],
    });
    expect(store.getState().gaps).toEqual([]);
    expect(store.getState().possibleLossTimes).toEqual([stuckTime]);
    const markers = store.getState().rows.filter(isGapRow);
    expect(markers).toHaveLength(1);
    expect(markers[0]?.isPossibleLoss).toBe(true);
    // The same marker reported by a later page is not stacked.
    store.getState().ingest([], { possibleLossTimes: [stuckTime] });
    expect(store.getState().rows.filter(isGapRow)).toHaveLength(1);
  });

  it('freezes the newest window one millisecond early and never below its start', () => {
    const store = createFeedStore();
    store.getState().ingest([], { range: { start: 100, end: 200 } });
    store.getState().freezeLiveCoverage();
    expect(store.getState().windows).toEqual([{ start: 100, end: 199 }]);
    store.getState().ingest([], { range: { start: 500, end: 500 } });
    store.getState().freezeLiveCoverage();
    expect(store.getState().windows.at(-1)).toEqual({ start: 500, end: 500 });
  });

  it('extends only the newest window with live coverage and never shrinks it', () => {
    const store = createFeedStore();
    store.getState().extendLiveCoverage(500);
    expect(store.getState().windows).toEqual([]);
    store.getState().ingest([], { range: { start: 0, end: 100 } });
    store.getState().ingest([], { range: { start: 200, end: 300 } });
    store.getState().extendLiveCoverage(250);
    store.getState().extendLiveCoverage(400);
    expect(store.getState().windows).toEqual([
      { start: 0, end: 100 },
      { start: 200, end: 400 },
    ]);
  });
});

describe('newestFillsCoverage', () => {
  it('covers back to the beginning of time when the response is shorter than its limit', () => {
    const parsed = parseFills(rawUserFillsFixtures.trader2 ?? []);
    expect(newestFillsCoverage(parsed, 2000)).toEqual({ start: 0, end: parsed.rawNewestTime });
  });

  it('does not claim the oldest millisecond of a full response, including out-of-scope fills', () => {
    const raw = rawUserFillsFixtures.trader3 ?? [];
    const parsed = parseFills(raw);
    const coverage = newestFillsCoverage(parsed, raw.length);
    const oldestPerp = Math.min(...parsed.fills.map((fill) => fill.time));
    expect(parsed.rawOldestTime).not.toBeNull();
    expect(coverage?.start).toBe((parsed.rawOldestTime ?? 0) + 1);
    expect(parsed.rawOldestTime ?? Infinity).toBeLessThanOrEqual(oldestPerp);
  });

  it('bases coverage on the response, never on the device clock', () => {
    const parsed = parseFills(rawUserFillsFixtures.trader2 ?? []);
    jest.useFakeTimers();
    jest.setSystemTime(1_000);
    expect(newestFillsCoverage(parsed, 2000)?.end).toBe(parsed.rawNewestTime);
    jest.useRealTimers();
  });

  it('gives no coverage for a full response that lies within one millisecond', () => {
    const template = parsedFixture('trader1Full')[0];
    if (template === undefined) throw new Error('fixture is empty');
    const sameMillisecond = Array.from({ length: 30 }, (_unused, index) => ({
      ...firstRawFill('trader1Full'),
      time: template.time,
      tid: template.tid + 1 + index,
    }));
    expect(newestFillsCoverage(parseFills(sameMillisecond), 30)).toBeNull();
  });

  it('gives no coverage for a full response without usable times', () => {
    const noTimes = {
      fills: [],
      droppedCount: 0,
      rawCount: 5,
      rawOldestTime: null,
      rawNewestTime: null,
    };
    expect(newestFillsCoverage(noTimes, 5)).toBeNull();
  });
});

describe('feed pending buffer', () => {
  const displayed = trader1.slice(100, 200);

  function scrolledAwayStore(): FeedStore {
    const store = createFeedStore();
    store.getState().ingest(displayed);
    store.getState().setFollowingLatest(false);
    return store;
  }

  it('holds new live fills back from the rows while the user is scrolled away', () => {
    const store = scrolledAwayStore();
    const rowsBefore = store.getState().rows;
    const versionBefore = store.getState().version;
    store.getState().ingest(trader1.slice(0, 5));
    expect(store.getState().rows).toBe(rowsBefore);
    expect(store.getState().fills).toHaveLength(100);
    expect(store.getState().pendingFills).toHaveLength(5);
    expect(store.getState().version).toBe(versionBefore);
    expect(selectLatestFill(store.getState())?.key).toBe(trader1[0]?.key);
  });

  it('merges pending fills into the rows in order when asked to show them', () => {
    const store = scrolledAwayStore();
    store.getState().ingest(trader1.slice(0, 5));
    store.getState().showPending();
    expect(store.getState().pendingFills).toEqual([]);
    expect(store.getState().isFollowingLatest).toBe(true);
    expect(store.getState().fills).toHaveLength(105);
    expect(isNewestFirst(store.getState().fills)).toBe(true);
    expect(store.getState().fills[0]?.key).toBe(trader1[0]?.key);
  });

  it('merges pending fills when following the latest is switched back on', () => {
    const store = scrolledAwayStore();
    store.getState().ingest(trader1.slice(0, 5));
    store.getState().setFollowingLatest(true);
    expect(store.getState().pendingFills).toEqual([]);
    expect(store.getState().fills).toHaveLength(105);
  });

  it('still inserts older history and backfill into the rows while scrolled away', () => {
    const store = scrolledAwayStore();
    store.getState().ingest(trader1.slice(200, 300));
    expect(store.getState().pendingFills).toEqual([]);
    expect(store.getState().fills).toHaveLength(200);
    expect(store.getState().fills[100]?.key).toBe(trader1[200]?.key);
  });

  it('puts a late fill that sorts below the displayed top straight into the rows', () => {
    const store = scrolledAwayStore();
    const lateButOlder = trader1[150]?.key === undefined ? [] : trader1.slice(300, 301);
    store.getState().ingest(lateButOlder);
    expect(store.getState().pendingFills).toEqual([]);
    expect(store.getState().fills).toHaveLength(101);
  });

  it('does not buffer the same live fill twice', () => {
    const store = scrolledAwayStore();
    store.getState().ingest(trader1.slice(0, 3));
    store.getState().ingest(trader1.slice(0, 3));
    expect(store.getState().pendingFills).toHaveLength(3);
  });

  it('bounds the pending buffer by merging it into the rows without losing a fill', () => {
    const store = createFeedStore();
    store.getState().ingest(trader1.slice(1000, 1010));
    store.getState().setFollowingLatest(false);
    for (let start = 0; start < 900; start += 100) {
      store.getState().ingest(trader1.slice(start, start + 100));
      expect(store.getState().pendingFills.length).toBeLessThanOrEqual(500);
    }
    const state = store.getState();
    expect(state.fills.length + state.pendingFills.length).toBe(910);
    expect(isNewestFirst(state.fills)).toBe(true);
  });

  it('shows pending fills in the latest-fill selector before they are in the rows', () => {
    const store = scrolledAwayStore();
    expect(selectLatestFill(store.getState())?.key).toBe(store.getState().fills[0]?.key);
    store.getState().ingest(trader1.slice(0, 1));
    expect(selectLatestFill(store.getState())?.key).toBe(trader1[0]?.key);
  });

  it('follows the latest again after showPending with nothing pending', () => {
    const store = scrolledAwayStore();
    store.getState().showPending();
    expect(store.getState().isFollowingLatest).toBe(true);
  });
});

describe('feed retention', () => {
  it('trims to the latest fills but keeps every fill at the cut millisecond', () => {
    const store = createFeedStore();
    store.getState().ingest(trader1, {
      range: { start: timeOf(trader1, 1999), end: timeOf(trader1, 0) },
    });
    // Find a millisecond shared by fills on both sides of a cut so a naive slice would split it.
    let cutIndex = 100;
    while (timeOf(trader1, cutIndex - 1) !== timeOf(trader1, cutIndex)) {
      cutIndex += 1;
    }
    store.getState().trimToLatest(cutIndex);
    const cutTime = timeOf(trader1, cutIndex - 1);
    const expectedKept = trader1.filter((fill) => fill.time >= cutTime);
    expect(expectedKept.length).toBeGreaterThan(cutIndex);
    expect(new Set(store.getState().fills.map((fill) => fill.key))).toEqual(
      new Set(expectedKept.map((fill) => fill.key)),
    );
    expect(store.getState().fills).toHaveLength(expectedKept.length);
  });

  it('moves the window start to the cut so older fills are no longer claimed as covered', () => {
    const store = createFeedStore();
    store.getState().ingest(trader1, {
      range: { start: timeOf(trader1, 1999), end: timeOf(trader1, 0) + 50 },
    });
    store.getState().trimToLatest(200);
    const cutTime = store.getState().fills.at(-1)?.time;
    expect(store.getState().windows).toEqual([{ start: cutTime, end: timeOf(trader1, 0) + 50 }]);
    expect(store.getState().gaps).toEqual([]);
  });

  it('forgets trimmed fills so they can be loaded again', () => {
    const store = createFeedStore();
    store.getState().ingest(trader1);
    store.getState().trimToLatest(200);
    const afterTrim = store.getState().fills.length;
    store.getState().ingest(trader1);
    expect(afterTrim).toBeLessThan(2000);
    expect(store.getState().fills).toHaveLength(2000);
  });

  it('drops windows and loss markers that lie entirely below the cut', () => {
    const store = createFeedStore();
    const oldLoss = timeOf(trader1, 1900);
    store.getState().ingest(trader1, {
      range: { start: timeOf(trader1, 1999), end: timeOf(trader1, 1500) },
      possibleLossTimes: [oldLoss],
    });
    store.getState().ingest([], {
      range: { start: timeOf(trader1, 300), end: timeOf(trader1, 0) },
    });
    store.getState().trimToLatest(200);
    expect(store.getState().possibleLossTimes).toEqual([]);
    expect(store.getState().windows).toHaveLength(1);
    expect(store.getState().gaps).toEqual([]);
  });

  it('does nothing when there are fewer fills than the limit', () => {
    const store = createFeedStore();
    store.getState().ingest(trader1.slice(0, 50));
    const before = store.getState();
    store.getState().trimToLatest(200);
    expect(store.getState().fills).toBe(before.fills);
    expect(store.getState().version).toBe(before.version);
  });
});

describe('list row helpers', () => {
  it('list row helpers tolerate an undefined item', () => {
    expect(isGapRow(undefined)).toBe(false);
    expect(isGapRow(trader1[0])).toBe(false);
  });
});

describe('filterRows', () => {
  const fills = parsedFixture('trader2');
  const gapMarkerStore = createFeedStore();
  gapMarkerStore.getState().ingest(fills.slice(0, 20), {
    range: { start: 5, end: 10 },
    possibleLossTimes: [timeOf(fills, 10)],
  });
  const rows = gapMarkerStore.getState().rows;

  it('returns the very same rows when no filter is set', () => {
    expect(filterRows(rows, { symbol: '', side: 'all' })).toBe(rows);
    expect(filterRows(rows, { symbol: '   ', side: 'all' })).toBe(rows);
  });

  it('matches the symbol regardless of case', () => {
    const coin = fills[0]?.coin ?? '';
    const lower = filterRows(rows, { symbol: coin.toLowerCase(), side: 'all' });
    const fillRows = lower.filter((row) => !isGapRow(row));
    expect(fillRows.length).toBeGreaterThan(0);
    expect(fillRows.every((row) => !isGapRow(row) && row.coin === coin)).toBe(true);
    expect(filterRows(rows, { symbol: coin.toUpperCase(), side: 'all' })).toEqual(lower);
  });

  it('ignores spaces around the symbol', () => {
    const coin = fills[0]?.coin ?? '';
    expect(filterRows(rows, { symbol: `  ${coin} `, side: 'all' })).toEqual(
      filterRows(rows, { symbol: coin, side: 'all' }),
    );
  });

  it('keeps only buys or only sells', () => {
    const buys = filterRows(rows, { symbol: '', side: 'B' }).filter((row) => !isGapRow(row));
    const sells = filterRows(rows, { symbol: '', side: 'A' }).filter((row) => !isGapRow(row));
    expect(buys.length).toBeGreaterThan(0);
    expect(sells.length).toBeGreaterThan(0);
    expect(buys.every((row) => !isGapRow(row) && row.side === 'B')).toBe(true);
    expect(buys.length + sells.length).toBe(rows.filter((row) => !isGapRow(row)).length);
  });

  it('combines symbol and side', () => {
    const target = fills.find((fill) => fill.side === 'A');
    const coin = target?.coin ?? '';
    const result = filterRows(rows, { symbol: coin, side: 'A' }).filter((row) => !isGapRow(row));
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((row) => !isGapRow(row) && row.coin === coin && row.side === 'A')).toBe(
      true,
    );
  });

  it('keeps gap rows visible so a filter cannot hide missing activity', () => {
    const filtered = filterRows(rows, { symbol: 'zzz-no-such-coin', side: 'B' });
    expect(filtered.length).toBe(rows.filter(isGapRow).length);
    expect(filtered.length).toBeGreaterThan(0);
  });

  it('does not treat regular-expression characters in the symbol as a pattern', () => {
    expect(filterRows(rows, { symbol: '.*', side: 'all' }).filter((row) => !isGapRow(row))).toEqual(
      [],
    );
  });
});
