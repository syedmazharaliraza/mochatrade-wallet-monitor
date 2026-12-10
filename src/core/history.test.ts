import { rawUserFillsFixtures } from '../../test/fixtures';
import { fetchUserFills } from './history';
import { isFirstDexPerp } from './fills';

function mockFetchOnce(response: { ok: boolean; status: number; body: unknown }): jest.Mock {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status,
    json: () => Promise.resolve(response.body),
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe('fetchUserFills', () => {
  const signal = new AbortController().signal;

  it('returns only the parsed in-scope fills of a real response', async () => {
    mockFetchOnce({ ok: true, status: 200, body: rawUserFillsFixtures.trader3 });
    const { fills, rawCount } = await fetchUserFills('0xabc', signal);
    expect(rawCount).toBe((rawUserFillsFixtures.trader3 ?? []).length);
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.length).toBeLessThan((rawUserFillsFixtures.trader3 ?? []).length);
    expect(fills.every((fill) => isFirstDexPerp(fill.coin))).toBe(true);
  });

  it('posts a userFills request for the given address', async () => {
    const fetchMock = mockFetchOnce({ ok: true, status: 200, body: [] });
    await fetchUserFills('0xabc', signal);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.hyperliquid.xyz/info');
    expect(JSON.parse(String(init.body))).toEqual({ type: 'userFills', user: '0xabc' });
  });

  it('throws on HTTP 429 instead of reporting an empty history', async () => {
    mockFetchOnce({ ok: false, status: 429, body: null });
    await expect(fetchUserFills('0xabc', signal)).rejects.toThrow();
  });

  it('throws on a 200 response whose body is null', async () => {
    mockFetchOnce({ ok: true, status: 200, body: null });
    await expect(fetchUserFills('0xabc', signal)).rejects.toThrow();
  });

  it('throws on a 500 response', async () => {
    mockFetchOnce({ ok: false, status: 500, body: [] });
    await expect(fetchUserFills('0xabc', signal)).rejects.toThrow();
  });

  it('returns an empty list for a genuinely empty array', async () => {
    mockFetchOnce({ ok: true, status: 200, body: [] });
    await expect(fetchUserFills('0xabc', signal)).resolves.toMatchObject({
      fills: [],
      rawCount: 0,
    });
  });
});
