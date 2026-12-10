import { firstRawFill, parsedFixture, rawUserFillsFixtures } from '../../test/fixtures';
import { fillKey, isFirstDexPerp, parseFill, parseFills } from './fills';

describe('parseFill', () => {
  it.each(Object.entries(rawUserFillsFixtures))(
    'accepts every real fill in the %s fixture',
    (_name, raws) => {
      for (const raw of raws) {
        expect(parseFill(raw)).not.toBeNull();
      }
    },
  );

  it('keeps the exchange price and size text and derives a positive notional', () => {
    const raw = firstRawFill('trader2');
    const fill = parseFill(raw);
    expect(fill?.px).toBe(raw.px);
    expect(fill?.sz).toBe(raw.sz);
    expect(fill?.notional).toBeCloseTo(Number(raw.px) * Number(raw.sz));
    expect(fill?.key).toBe(fillKey(String(raw.coin), Number(raw.tid), Number(raw.oid)));
  });

  const malformedOverrides: [string, Record<string, unknown>][] = [
    ['px "abc"', { px: 'abc' }],
    ['px "0"', { px: '0' }],
    ['px "-1"', { px: '-1' }],
    ['px "Infinity"', { px: 'Infinity' }],
    ['px "1e400"', { px: '1e400' }],
    ['px as number', { px: 1.5 }],
    ['sz "0"', { sz: '0' }],
    ['sz "abc"', { sz: 'abc' }],
    ['side "X"', { side: 'X' }],
    ['side lowercase', { side: 'b' }],
    ['fractional time', { time: 1.5 }],
    ['string time', { time: '1796846760010' }],
    ['NaN time', { time: NaN }],
    ['zero time', { time: 0 }],
    ['negative time', { time: -5 }],
    ['fractional tid', { tid: 1.5 }],
    ['missing tid', { tid: undefined }],
    ['missing oid', { oid: undefined }],
    ['coin too long', { coin: 'A'.repeat(200) }],
    ['coin with markup', { coin: '<script>alert(1)</script>' }],
    ['coin with space', { coin: 'BT C' }],
    ['empty coin', { coin: '' }],
    ['non-string coin', { coin: 5 }],
    ['missing px', { px: undefined }],
  ];

  it.each(malformedOverrides)('rejects a fill with %s', (_name, override) => {
    expect(parseFill({ ...firstRawFill('trader1Full'), ...override })).toBeNull();
  });

  it.each([null, undefined, 'fill', 42, [], [firstRawFill('trader1Full')], {}])(
    'rejects the non-fill value %p without throwing',
    (value) => {
      expect(() => parseFill(value)).not.toThrow();
      expect(parseFill(value)).toBeNull();
    },
  );
});

describe('isFirstDexPerp', () => {
  it.each([['BTC'], ['ETH'], ['kPEPE']])('treats %s as a first-dex perp', (coin) => {
    expect(isFirstDexPerp(coin)).toBe(true);
  });

  it.each([['xyz:XYZ100'], ['xyz:BRENTOIL'], ['@107'], ['PURR/USDC']])('excludes %s', (coin) => {
    expect(isFirstDexPerp(coin)).toBe(false);
  });
});

describe('parseFills', () => {
  it('reports raw counts and times from before the scope filter', () => {
    const raw = rawUserFillsFixtures.trader3 ?? [];
    const times = raw.map((entry) => Number((entry as { time: number }).time));
    const parsed = parseFills(raw);
    expect(parsed.rawCount).toBe(raw.length);
    expect(parsed.fills.length).toBeLessThan(raw.length);
    expect(parsed.rawNewestTime).toBe(Math.max(...times));
    expect(parsed.rawOldestTime).toBe(Math.min(...times));
  });

  it('reports no raw times for an empty or non-array body', () => {
    expect(parseFills([])).toMatchObject({ rawCount: 0, rawOldestTime: null, rawNewestTime: null });
    expect(parseFills(null)).toMatchObject({ rawCount: 0, rawNewestTime: null });
  });

  it('keeps only first-dex perps from the mixed hip3/spot fixture', () => {
    const raw = rawUserFillsFixtures.hip3AndSpot ?? [];
    const { fills, droppedCount } = parseFills(raw);
    expect(raw.length).toBeGreaterThan(0);
    expect(droppedCount).toBe(0);
    expect(fills.every((fill) => isFirstDexPerp(fill.coin))).toBe(true);
    const expected = raw.filter(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'coin' in entry &&
        isFirstDexPerp(String(entry.coin)),
    );
    expect(fills).toHaveLength(expected.length);
  });

  it('counts malformed entries as dropped and out-of-scope ones as neither kept nor dropped', () => {
    const good = firstRawFill('trader1Full');
    const spot = { ...good, coin: '@107' };
    const bad = { ...good, px: 'abc' };
    const { fills, droppedCount } = parseFills([good, spot, bad, null, 'x']);
    expect(fills).toHaveLength(1);
    expect(droppedCount).toBe(3);
  });

  it('returns no fills and does not throw when the body is not an array', () => {
    for (const body of [null, {}, 'x', 7]) {
      const result = parseFills(body);
      expect(result.fills).toEqual([]);
    }
  });

  it('parses an entire real trader fixture', () => {
    expect(parsedFixture('trader1Full').length).toBe(
      (rawUserFillsFixtures.trader1Full ?? []).length,
    );
  });
});
