import { installFakeInfoApi, type FakeInfoApi } from '../../test/FakeInfoApi';
import { rawUserFillsFixtures, trader1ChronologicalFills, type RawFill } from '../../test/fixtures';
import { isFirstDexPerp } from './fills';
import {
  createRequestQueue,
  fetchRangeForward,
  fetchUserFills,
  type RequestQueue,
} from './history';

const address = '0xf5d81a135f756ca16544e53c20fc20643ec3ad53';
const END_OF_TIME = 9_000_000_000_000;

async function flushPromises(): Promise<void> {
  for (let turn = 0; turn < 1000; turn += 1) {
    await Promise.resolve();
  }
}

function fillKeysOf(fills: readonly { key: string }[]): Set<string> {
  return new Set(fills.map((fill) => fill.key));
}

// A queue stand-in that answers byTime requests from a script, for pages the real API never sent us.
function scriptedQueue(pages: unknown[][]): { queue: RequestQueue; startTimes: number[] } {
  const startTimes: number[] = [];
  let next = 0;
  const queue: RequestQueue = {
    post: (body) => {
      startTimes.push((body as { startTime: number }).startTime);
      const page = pages[next] ?? [];
      next += 1;
      return Promise.resolve(page);
    },
  };
  return { queue, startTimes };
}

function sameMillisecondPage(template: RawFill, time: number, count: number): RawFill[] {
  return Array.from({ length: count }, (_unused, index) => ({
    ...template,
    time,
    tid: template.tid + index,
  }));
}

describe('fetchUserFills', () => {
  const signal = new AbortController().signal;

  it('returns only the parsed in-scope fills of a real response', async () => {
    const api = installFakeInfoApi();
    api.setFills(address, (rawUserFillsFixtures.trader3 ?? []) as RawFill[]);
    const { fills, rawCount } = await fetchUserFills(createRequestQueue(), address, signal, 'user');
    expect(rawCount).toBe((rawUserFillsFixtures.trader3 ?? []).length);
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.length).toBeLessThan(rawCount);
    expect(fills.every((fill) => isFirstDexPerp(fill.coin))).toBe(true);
  });

  it('posts a userFills request for the given address', async () => {
    const api = installFakeInfoApi();
    await fetchUserFills(createRequestQueue(), address, signal, 'user');
    expect(api.requests).toEqual([{ type: 'userFills', user: address }]);
  });

  it.each([
    ['HTTP 429', 'http429'],
    ['HTTP 500', 'http500'],
    ['a 200 response whose body is null', 'nullBody'],
  ] as const)('throws on %s instead of reporting an empty history', async (_label, fault) => {
    const api = installFakeInfoApi();
    api.faults.push(fault);
    await expect(fetchUserFills(createRequestQueue(), address, signal, 'user')).rejects.toThrow();
  });

  it('returns an empty list for a genuinely empty array', async () => {
    installFakeInfoApi();
    await expect(
      fetchUserFills(createRequestQueue(), address, signal, 'user'),
    ).resolves.toMatchObject({ fills: [], rawCount: 0 });
  });
});

describe('fetchRangeForward', () => {
  const signal = new AbortController().signal;
  const history = trader1ChronologicalFills();

  function newApi(): FakeInfoApi {
    return installFakeInfoApi({ [address]: history });
  }

  it('pages forward with an inclusive cursor until a page is not full, losing nothing', async () => {
    const api = newApi();
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      END_OF_TIME,
      signal,
      20,
      'user',
    );
    expect(result.isComplete).toBe(true);
    expect(result.failure).toBeNull();
    expect(result.possibleLossTimes).toEqual([]);
    expect(result.coveredRange).toEqual({ start: 0, end: END_OF_TIME });
    expect(fillKeysOf(result.fills).size).toBe(history.length);
    expect(result.pageCount).toBe(api.requests.length);
    expect(api.requests.length).toBeGreaterThanOrEqual(3);
  });

  it('moves the cursor strictly forward on every page', async () => {
    const api = newApi();
    await fetchRangeForward(createRequestQueue(), address, 0, END_OF_TIME, signal, 20, 'user');
    const starts = api.requests.map((request) => request.startTime ?? -1);
    expect(starts[0]).toBe(0);
    starts.slice(1).forEach((start, index) => {
      expect(start).toBeGreaterThan(starts[index] ?? Infinity);
    });
    expect(api.requests.every((request) => request.endTime === END_OF_TIME)).toBe(true);
  });

  it('starts the next page at the newest time of the previous full page, so a tie at the boundary is kept', async () => {
    const api = newApi();
    await fetchRangeForward(createRequestQueue(), address, 0, END_OF_TIME, signal, 2, 'user');
    const boundaryTime = history[1999]?.time;
    // The real data has fills sharing that millisecond on both sides of the page cut.
    expect(history[2000]?.time).toBe(boundaryTime);
    expect(api.requests[1]?.startTime).toBe(boundaryTime);
  });

  it('does not treat a full page that reaches the end of the range as complete', async () => {
    const api = newApi();
    // Fills at the page boundary millisecond continue past the first 2000, so a full page may hide some.
    const end = history[2000]?.time ?? 0;
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      end,
      signal,
      10,
      'user',
    );
    const expectedCount = history.filter((fill) => fill.time <= end).length;
    expect(expectedCount).toBeGreaterThan(2000);
    expect(fillKeysOf(result.fills).size).toBe(expectedCount);
    expect(result.isComplete).toBe(true);
    expect(api.requests.length).toBeGreaterThan(1);
  });

  it('respects maxPages and reports the part it covered as incomplete', async () => {
    const api = newApi();
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      END_OF_TIME,
      signal,
      2,
      'user',
    );
    expect(api.requests).toHaveLength(2);
    expect(result.pageCount).toBe(2);
    expect(result.isComplete).toBe(false);
    expect(result.failure).toBeNull();
    const newestFetched = Math.max(...result.fills.map((fill) => fill.time));
    // The newest millisecond of a full page may be cut off, so the next page owns it.
    expect(result.coveredRange).toEqual({ start: 0, end: newestFetched - 1 });
  });

  it('returns the progress made so far when a later page fails', async () => {
    const api = newApi();
    api.faults.push(null, 'http500');
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      END_OF_TIME,
      signal,
      20,
      'user',
    );
    expect(result.failure).not.toBeNull();
    expect(result.isComplete).toBe(false);
    expect(result.fills).toHaveLength(2000);
    expect(result.coveredRange?.end).toBe((history[1999]?.time ?? 0) - 1);
  });

  it('reports no coverage when the very first page fails', async () => {
    const api = newApi();
    api.faults.push('nullBody');
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      END_OF_TIME,
      signal,
      20,
      'user',
    );
    expect(result.failure).not.toBeNull();
    expect(result.coveredRange).toBeNull();
    expect(result.fills).toEqual([]);
  });

  it('treats an empty page as a completely covered range', async () => {
    newApi();
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      5,
      100,
      signal,
      3,
      'user',
    );
    expect(result.isComplete).toBe(true);
    expect(result.coveredRange).toEqual({ start: 5, end: 100 });
  });

  it('makes no request for an inverted range', async () => {
    const api = newApi();
    const result = await fetchRangeForward(
      createRequestQueue(),
      address,
      100,
      50,
      signal,
      3,
      'user',
    );
    expect(api.requests).toHaveLength(0);
    expect(result.isComplete).toBe(true);
  });

  it('a full page at one millisecond advances the cursor and records a possible-loss marker', async () => {
    const template = history[0];
    if (template === undefined) throw new Error('fixture is empty');
    const stuckTime = 1_000_000;
    const { queue, startTimes } = scriptedQueue([
      sameMillisecondPage(template, stuckTime, 2000),
      [{ ...template, time: stuckTime + 5, tid: template.tid + 99_999 }],
    ]);
    const result = await fetchRangeForward(
      queue,
      address,
      stuckTime,
      stuckTime + 10,
      signal,
      50,
      'user',
    );
    expect(startTimes).toEqual([stuckTime, stuckTime + 1]);
    expect(result.possibleLossTimes).toEqual([stuckTime]);
    expect(result.isComplete).toBe(true);
    expect(result.coveredRange).toEqual({ start: stuckTime, end: stuckTime + 10 });
  });

  it('never loops forever on pages that keep returning one millisecond', async () => {
    const template = history[0];
    if (template === undefined) throw new Error('fixture is empty');
    const stuckPage = (time: number): RawFill[] => sameMillisecondPage(template, time, 2000);
    const { queue, startTimes } = scriptedQueue([
      stuckPage(500),
      stuckPage(500),
      stuckPage(501),
      stuckPage(502),
      stuckPage(503),
    ]);
    const result = await fetchRangeForward(queue, address, 500, 503, signal, 100, 'user');
    expect(startTimes).toEqual([500, 501, 502, 503]);
    expect(result.possibleLossTimes).toEqual([500, 501, 502, 503]);
    expect(result.pageCount).toBeLessThanOrEqual(5);
  });

  it('rejects when the caller aborts while a page is in flight', async () => {
    const api = newApi();
    api.holdResponses = true;
    const controller = new AbortController();
    const pending = fetchRangeForward(
      createRequestQueue(),
      address,
      0,
      END_OF_TIME,
      controller.signal,
      5,
      'user',
    );
    await flushPromises();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('request queue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_796_846_800_000);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const fullPageHistory = trader1ChronologicalFills().slice(-2000);

  it('serves a user request before queued background requests', async () => {
    const api = installFakeInfoApi();
    api.holdResponses = true;
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    void queue.post({ type: 'userFills', user: 'first-in-flight' }, 'background', signal);
    void queue.post({ type: 'userFills', user: 'background-waiting' }, 'background', signal);
    void queue.post({ type: 'userFills', user: 'user-waiting' }, 'user', signal);
    await flushPromises();
    api.releaseHeld();
    await flushPromises();
    api.releaseHeld();
    await flushPromises();
    expect(api.requests.map((request) => request.user)).toEqual([
      'first-in-flight',
      'user-waiting',
      'background-waiting',
    ]);
  });

  it('treats a request that never answers as a failure after 20 s and backs off before the next', async () => {
    const api = installFakeInfoApi();
    api.holdResponses = true;
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    const stuck = queue.post({ type: 'userFills', user: 'stuck' }, 'user', signal);
    const outcome = stuck.catch((error: Error) => error);
    void queue.post({ type: 'userFills', user: 'next' }, 'user', signal);
    await jest.advanceTimersByTimeAsync(19_999);
    expect(api.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(Error);
    // The timeout counts as an upstream failure, so the next request waits the first backoff step.
    await jest.advanceTimersByTimeAsync(19_999);
    expect(api.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(2);
  });

  it('treats a response whose body is not valid JSON as a failure with backoff', async () => {
    const api = installFakeInfoApi();
    api.faults.push('badJson');
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    await expect(
      queue.post({ type: 'userFills', user: address }, 'user', signal),
    ).rejects.toThrow();
    void queue.post({ type: 'userFills', user: address }, 'user', signal);
    await jest.advanceTimersByTimeAsync(19_999);
    expect(api.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(2);
  });

  it('keeps one request in flight at a time', async () => {
    const api = installFakeInfoApi();
    api.holdResponses = true;
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    void queue.post({ type: 'userFills', user: 'a' }, 'user', signal);
    void queue.post({ type: 'userFills', user: 'b' }, 'user', signal);
    await flushPromises();
    expect(api.requests).toHaveLength(1);
  });

  it('charges 20 + ceil(items / 20) and delays requests beyond 600 per rolling minute', async () => {
    const api = installFakeInfoApi({ [address]: fullPageHistory });
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    // A full page of 2000 items weighs 120, so five fit the budget exactly and the sixth waits.
    for (let index = 0; index < 6; index += 1) {
      void queue.post({ type: 'userFills', user: address }, 'user', signal);
    }
    await flushPromises();
    expect(api.requests).toHaveLength(5);
    await jest.advanceTimersByTimeAsync(59_999);
    await flushPromises();
    expect(api.requests).toHaveLength(5);
    await jest.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(api.requests).toHaveLength(6);
  });

  it('charges small responses by their real size, so many more than 5 fit in a minute', async () => {
    const api = installFakeInfoApi();
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    for (let index = 0; index < 31; index += 1) {
      void queue.post({ type: 'userFills', user: address }, 'user', signal);
    }
    await flushPromises();
    // A full page is reserved before admission, so a few fewer than 30 start at once.
    expect(api.requests.length).toBeGreaterThanOrEqual(25);
    expect(api.requests.length).toBeLessThanOrEqual(30);
    expect(api.requests.length).toBeLessThan(31);
    await jest.advanceTimersByTimeAsync(60_000);
    await flushPromises();
    expect(api.requests).toHaveLength(31);
  });

  it('backs off 20 s, then 40 s, then 80 s after consecutive HTTP 429 answers', async () => {
    const api = installFakeInfoApi();
    api.faults.push('http429', 'http429', 'http429', null);
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    const rejected = queue.post({ type: 'userFills', user: address }, 'user', signal);
    const outcomes = [rejected.catch((error: Error) => error)];
    await flushPromises();
    outcomes.push(
      queue.post({ type: 'userFills', user: address }, 'user', signal).catch((e: Error) => e),
    );
    outcomes.push(
      queue.post({ type: 'userFills', user: address }, 'user', signal).catch((e: Error) => e),
    );
    outcomes.push(
      queue.post({ type: 'userFills', user: address }, 'user', signal).catch((e: Error) => e),
    );

    await jest.advanceTimersByTimeAsync(19_999);
    expect(api.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(2);

    await jest.advanceTimersByTimeAsync(39_999);
    expect(api.requests).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(3);

    await jest.advanceTimersByTimeAsync(79_999);
    expect(api.requests).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(4);
    const results = await Promise.all(outcomes);
    expect(results[0]).toBeInstanceOf(Error);
    expect(results[3]).toEqual([]);
  });

  it('resets the backoff once a request succeeds', async () => {
    const api = installFakeInfoApi();
    api.faults.push('http500', null);
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    await expect(
      queue.post({ type: 'userFills', user: address }, 'user', signal),
    ).rejects.toThrow();
    void queue.post({ type: 'userFills', user: address }, 'user', signal);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(api.requests).toHaveLength(2);
    void queue.post({ type: 'userFills', user: address }, 'user', signal);
    await flushPromises();
    expect(api.requests).toHaveLength(3);
  });

  it('treats a null body as an error and backs off, never as an empty list', async () => {
    const api = installFakeInfoApi();
    api.faults.push('nullBody');
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    await expect(
      queue.post({ type: 'userFills', user: address }, 'user', signal),
    ).rejects.toThrow();
    void queue.post({ type: 'userFills', user: address }, 'user', signal);
    await jest.advanceTimersByTimeAsync(19_999);
    expect(api.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(2);
  });

  it('does not back off after a client error such as HTTP 400', async () => {
    const api = installFakeInfoApi();
    api.faults.push('http400');
    const queue = createRequestQueue();
    const signal = new AbortController().signal;
    await expect(
      queue.post({ type: 'userFills', user: address }, 'user', signal),
    ).rejects.toThrow();
    void queue.post({ type: 'userFills', user: address }, 'user', signal);
    await flushPromises();
    expect(api.requests).toHaveLength(2);
  });

  it('removes an aborted request from the line so it is never sent', async () => {
    const api = installFakeInfoApi();
    api.holdResponses = true;
    const queue = createRequestQueue();
    const inFlight = queue.post(
      { type: 'userFills', user: 'in-flight' },
      'user',
      new AbortController().signal,
    );
    const controller = new AbortController();
    const queued = queue.post({ type: 'userFills', user: 'aborted' }, 'user', controller.signal);
    const survivor = queue.post(
      { type: 'userFills', user: 'survivor' },
      'user',
      new AbortController().signal,
    );
    await flushPromises();
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    api.releaseHeld();
    await inFlight;
    await flushPromises();
    api.releaseHeld();
    await survivor;
    expect(api.requests.map((request) => request.user)).toEqual(['in-flight', 'survivor']);
  });

  it('frees the line at once when the in-flight request is aborted', async () => {
    const api = installFakeInfoApi();
    api.holdResponses = true;
    const queue = createRequestQueue();
    const controller = new AbortController();
    const inFlight = queue.post({ type: 'userFills', user: 'first' }, 'user', controller.signal);
    void queue.post({ type: 'userFills', user: 'second' }, 'user', new AbortController().signal);
    await flushPromises();
    controller.abort();
    await expect(inFlight).rejects.toMatchObject({ name: 'AbortError' });
    await flushPromises();
    expect(api.requests.map((request) => request.user)).toEqual(['first', 'second']);
  });

  it('rejects at once, without a request, when the signal is already aborted', async () => {
    const api = installFakeInfoApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createRequestQueue().post({ type: 'userFills', user: address }, 'user', controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.requests).toHaveLength(0);
  });

  it('leaves no timer behind once every waiting request is aborted', async () => {
    installFakeInfoApi({ [address]: fullPageHistory });
    const queue = createRequestQueue();
    const controller = new AbortController();
    for (let index = 0; index < 5; index += 1) {
      void queue.post({ type: 'userFills', user: address }, 'user', new AbortController().signal);
    }
    await flushPromises();
    // The sixth request is throttled, so the queue holds a wake-up timer for it.
    const throttled = queue.post({ type: 'userFills', user: address }, 'user', controller.signal);
    await flushPromises();
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    controller.abort();
    await expect(throttled).rejects.toMatchObject({ name: 'AbortError' });
    expect(jest.getTimerCount()).toBe(0);
  });
});
