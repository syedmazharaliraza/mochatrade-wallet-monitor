import { firstRawFill, parsedFixture, rawSnapshotFrame } from '../../test/fixtures';
import { createFeedStore } from './feed';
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
    store.getState().ingest(fills, 'history');
    store.getState().ingest(fills, 'history');
    expect(store.getState().fills).toHaveLength(fills.length);
  });

  it('does not duplicate fills when a snapshot overlaps the REST history', () => {
    const store = createFeedStore();
    const history = parsedFixture('trader1Full');
    store.getState().ingest(history, 'history');
    const frame = rawSnapshotFrame as { data: { fills: unknown } };
    const snapshotFills = parseFills(frame.data.fills).fills;
    const overlap = snapshotFills.filter((fill) => history.some((h) => h.key === fill.key));
    store.getState().ingest(snapshotFills, 'snapshot');
    const keys = store.getState().fills.map((fill) => fill.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(store.getState().fills).toHaveLength(
      history.length + snapshotFills.length - overlap.length,
    );
  });

  it('keeps fills newest first after ingesting an oldest-first batch', () => {
    const store = createFeedStore();
    const oldestFirst = [...parsedFixture('trader2')].reverse();
    store.getState().ingest(oldestFirst, 'history');
    expect(isNewestFirst(store.getState().fills)).toBe(true);
  });

  it('merges a late older batch and a newer batch into one ordered list', () => {
    const store = createFeedStore();
    const all = parsedFixture('trader2');
    const newer = all.slice(0, 50);
    const older = all.slice(100, 150);
    store.getState().ingest(newer, 'history');
    store.getState().ingest(older, 'history');
    store.getState().ingest(all.slice(50, 100), 'history');
    expect(isNewestFirst(store.getState().fills)).toBe(true);
    expect(store.getState().fills).toHaveLength(150);
  });

  it('orders fills with the same millisecond identically regardless of ingest order', () => {
    const sameMs = [1, 2, 3, 4, 5].map((n) =>
      fillWith({ time: 1796846760000, tid: 1000 + n, oid: n }),
    );
    const forward = createFeedStore();
    const backward = createFeedStore();
    forward.getState().ingest(sameMs, 'live');
    backward.getState().ingest([...sameMs].reverse(), 'live');
    const shuffled = createFeedStore();
    for (const fill of [sameMs[2], sameMs[0], sameMs[4], sameMs[1], sameMs[3]]) {
      if (fill) shuffled.getState().ingest([fill], 'live');
    }
    const keysOf = (store: typeof forward) => store.getState().fills.map((f) => f.key);
    expect(keysOf(backward)).toEqual(keysOf(forward));
    expect(keysOf(shuffled)).toEqual(keysOf(forward));
  });

  it('does not change version or the fills array on a no-op ingest', () => {
    const store = createFeedStore();
    const fills = parsedFixture('trader2').slice(0, 10);
    store.getState().ingest(fills, 'history');
    const before = store.getState();
    store.getState().ingest(fills, 'snapshot');
    expect(store.getState().version).toBe(before.version);
    expect(store.getState().fills).toBe(before.fills);
  });

  it('increments version when something new arrives', () => {
    const store = createFeedStore();
    const [first, second] = parsedFixture('trader2');
    if (!first || !second) throw new Error('fixture too small');
    store.getState().ingest([first], 'history');
    const versionBefore = store.getState().version;
    store.getState().ingest([second], 'live');
    expect(store.getState().version).toBeGreaterThan(versionBefore);
  });

  it('treats the same tid with a different oid as a different fill', () => {
    const store = createFeedStore();
    store.getState().ingest([fillWith({ tid: 7, oid: 1 }), fillWith({ tid: 7, oid: 2 })], 'live');
    expect(store.getState().fills).toHaveLength(2);
  });
});
