import hip3AndSpot from './fixtures/userFills-hip3-and-spot-samples.json';
import liquidations from './fixtures/userFills-liquidation-samples.json';
import trader1Full from './fixtures/userFills-trader1-full.json';
import trader2 from './fixtures/userFills-trader2-first200.json';
import trader3 from './fixtures/userFills-trader3-first200.json';
import trader4 from './fixtures/userFills-trader4-first200.json';
import trader5 from './fixtures/userFills-trader5-first200.json';
import secondPageByTime from './fixtures/userFillsByTime-trader1-second-page.json';
import wideRangeByTime from './fixtures/userFillsByTime-trader1-wide-range.json';
import liveFrame from './fixtures/ws-userFills-live-frame.json';
import snapshotFrame from './fixtures/ws-userFills-snapshot-frame.json';
import { parseFills, type Fill } from '../src/core/fills';

export const rawUserFillsFixtures: Record<string, unknown[]> = {
  hip3AndSpot,
  liquidations,
  trader1Full,
  trader2,
  trader3,
  trader4,
  trader5,
};

export const rawSnapshotFrame: unknown = snapshotFrame;
export const rawLiveFrame: unknown = liveFrame;

export const trader1Address = '0xf5d81a135f756ca16544e53c20fc20643ec3ad53';

export function parsedFixture(name: string): Fill[] {
  const raw = rawUserFillsFixtures[name];
  return parseFills(raw).fills;
}

export function firstRawFill(name: string): Record<string, unknown> {
  const first = rawUserFillsFixtures[name]?.[0];
  if (typeof first !== 'object' || first === null) {
    throw new Error(`fixture ${name} is empty`);
  }
  return { ...first };
}

export interface RawFill extends Record<string, unknown> {
  coin: string;
  time: number;
  tid: number;
  oid: number;
}

function isRawFill(value: unknown): value is RawFill {
  return (
    typeof value === 'object' &&
    value !== null &&
    'coin' in value &&
    'time' in value &&
    typeof value.time === 'number' &&
    'tid' in value &&
    typeof value.tid === 'number' &&
    'oid' in value &&
    typeof value.oid === 'number'
  );
}

// Three real, disjoint stretches of trader 1's activity (4200 distinct fills over about an hour
// with two quiet stretches), oldest first, as the byTime endpoint would hold them.
export function trader1ChronologicalFills(): RawFill[] {
  const byKey = new Map<string, RawFill>();
  const sources = [trader1Full, secondPageByTime, wideRangeByTime];
  for (const source of sources) {
    for (const fill of source) {
      if (isRawFill(fill)) {
        byKey.set(`${fill.coin}|${fill.tid}|${fill.oid}`, fill);
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.time - b.time || a.tid - b.tid);
}

// Real fills moved in time (with fresh trade ids) to build histories that are longer, or start
// closer to the epoch, than anything the live API let us capture.
export function shiftedCopy(
  fills: readonly RawFill[],
  timeShiftMs: number,
  copyIndex: number,
): RawFill[] {
  return fills.map((fill) => ({
    ...fill,
    time: fill.time + timeShiftMs,
    tid: fill.tid + copyIndex * 1_000_000_000_000_000,
  }));
}
