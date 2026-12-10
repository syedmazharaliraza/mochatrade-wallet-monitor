import hip3AndSpot from './fixtures/userFills-hip3-and-spot-samples.json';
import liquidations from './fixtures/userFills-liquidation-samples.json';
import trader1Full from './fixtures/userFills-trader1-full.json';
import trader2 from './fixtures/userFills-trader2-first200.json';
import trader3 from './fixtures/userFills-trader3-first200.json';
import trader4 from './fixtures/userFills-trader4-first200.json';
import trader5 from './fixtures/userFills-trader5-first200.json';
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
