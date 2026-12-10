import type { TimeRange } from './feed';
import { FILLS_PAGE_LIMIT, parseFills, type Fill, type ParsedFills } from './fills';

export type RequestPriority = 'user' | 'background';

export interface RequestQueue {
  post: (body: object, priority: RequestPriority, signal: AbortSignal) => Promise<unknown[]>;
}

export interface RangeFetchResult {
  fills: Fill[];
  // The part of the range that was completely fetched, from the start up to the last good page.
  coveredRange: TimeRange | null;
  possibleLossTimes: number[];
  isComplete: boolean;
  pageCount: number;
  rawCount: number;
  failure: Error | null;
}

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const WEIGHT_BUDGET_PER_MINUTE = 600;
const BUDGET_WINDOW_MS = 60_000;
const BASE_REQUEST_WEIGHT = 20;
const ITEMS_PER_EXTRA_WEIGHT = 20;
// Any fills request may return a full page, so that is what is reserved until the size is known.
const RESERVED_REQUEST_WEIGHT = BASE_REQUEST_WEIGHT + FILLS_PAGE_LIMIT / ITEMS_PER_EXTRA_WEIGHT;
const REQUEST_TIMEOUT_MS = 20_000;
const BACKOFF_STEPS_MS = [20_000, 40_000, 80_000];

class UpstreamFailure extends Error {
  constructor(
    message: string,
    readonly shouldBackOff: boolean,
  ) {
    super(message);
  }
}

interface QueuedRequest {
  body: object;
  signal: AbortSignal;
  resolve: (items: unknown[]) => void;
  reject: (error: Error) => void;
  attempt: AbortController;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  onAbort: () => void;
}

interface WeightCharge {
  at: number;
  weight: number;
}

function clearRequestTimeout(request: QueuedRequest): void {
  if (request.timeoutTimer !== null) {
    clearTimeout(request.timeoutTimer);
    request.timeoutTimer = null;
  }
}

function abortError(): Error {
  const error = new Error('Request aborted');
  error.name = 'AbortError';
  return error;
}

// Requests run one at a time within a rolling weight budget, user-initiated ones first. A failed
// upstream (429, 5xx, or a body that is not a list) pauses the whole queue with growing delays.
export function createRequestQueue(): RequestQueue {
  const waiting: Record<RequestPriority, QueuedRequest[]> = { user: [], background: [] };
  const charges: WeightCharge[] = [];
  let inFlight: QueuedRequest | null = null;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffUntil = 0;
  let consecutiveFailures = 0;

  function msUntilBudgetAllows(now: number): number {
    while (charges.length > 0 && (charges[0]?.at ?? now) + BUDGET_WINDOW_MS <= now) {
      charges.shift();
    }
    let used = charges.reduce((total, charge) => total + charge.weight, 0);
    for (const charge of charges) {
      if (used + RESERVED_REQUEST_WEIGHT <= WEIGHT_BUDGET_PER_MINUTE) {
        return 0;
      }
      used -= charge.weight;
      if (used + RESERVED_REQUEST_WEIGHT <= WEIGHT_BUDGET_PER_MINUTE) {
        return charge.at + BUDGET_WINDOW_MS - now;
      }
    }
    return 0;
  }

  function clearWakeTimer(): void {
    if (wakeTimer !== null) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
    }
  }

  function pump(): void {
    clearWakeTimer();
    if (inFlight !== null) {
      return;
    }
    const next = waiting.user[0] ?? waiting.background[0];
    if (next === undefined) {
      return;
    }
    const now = Date.now();
    const delay = Math.max(backoffUntil - now, msUntilBudgetAllows(now));
    if (delay > 0) {
      wakeTimer = setTimeout(pump, delay);
      return;
    }
    const queue = waiting.user[0] === next ? waiting.user : waiting.background;
    queue.shift();
    void send(next);
  }

  function startBackoff(): void {
    const step = Math.min(consecutiveFailures, BACKOFF_STEPS_MS.length - 1);
    backoffUntil = Date.now() + (BACKOFF_STEPS_MS[step] ?? 0);
    consecutiveFailures += 1;
  }

  async function fetchItems(request: QueuedRequest, charge: WeightCharge): Promise<unknown[]> {
    const response = await fetch(INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
      signal: request.attempt.signal,
    });
    if (!response.ok) {
      const shouldBackOff = response.status === 429 || response.status >= 500;
      throw new UpstreamFailure(`Info request failed with HTTP ${response.status}`, shouldBackOff);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (request.attempt.signal.aborted) {
        throw error;
      }
      throw new UpstreamFailure('Info request returned a body that is not JSON', true);
    }
    // A rate-limited answer can be a 200 with the body `null`; it must never read as "no fills".
    if (!Array.isArray(body)) {
      throw new UpstreamFailure('Info request returned a body that is not an array', true);
    }
    charge.weight = BASE_REQUEST_WEIGHT + Math.ceil(body.length / ITEMS_PER_EXTRA_WEIGHT);
    return body;
  }

  async function send(request: QueuedRequest): Promise<void> {
    inFlight = request;
    // A full page is reserved up front and corrected once the real size is known.
    const charge: WeightCharge = { at: Date.now(), weight: RESERVED_REQUEST_WEIGHT };
    charges.push(charge);
    let didTimeOut = false;
    request.timeoutTimer = setTimeout(() => {
      didTimeOut = true;
      request.attempt.abort();
    }, REQUEST_TIMEOUT_MS);
    try {
      const items = await fetchItems(request, charge);
      consecutiveFailures = 0;
      if (inFlight === request) {
        request.resolve(items);
      }
    } catch (error) {
      const failure = didTimeOut ? new UpstreamFailure('Info request timed out', true) : error;
      if (failure instanceof UpstreamFailure && failure.shouldBackOff) {
        startBackoff();
      }
      if (inFlight === request) {
        request.reject(failure instanceof Error ? failure : new Error('Info request failed'));
      }
    } finally {
      clearRequestTimeout(request);
      request.signal.removeEventListener('abort', request.onAbort);
      if (inFlight === request) {
        inFlight = null;
        pump();
      }
    }
  }

  return {
    post: (body, priority, signal) =>
      new Promise<unknown[]>((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const request: QueuedRequest = {
          body,
          signal,
          resolve,
          reject,
          attempt: new AbortController(),
          timeoutTimer: null,
          // An aborted request frees its place at once, even if the response never arrives.
          onAbort: () => {
            const queue = waiting[priority];
            const index = queue.indexOf(request);
            if (index >= 0) {
              queue.splice(index, 1);
            }
            const wasInFlight = inFlight === request;
            if (wasInFlight) {
              inFlight = null;
            }
            clearRequestTimeout(request);
            request.attempt.abort();
            reject(abortError());
            pump();
          },
        };
        signal.addEventListener('abort', request.onAbort, { once: true });
        waiting[priority].push(request);
        pump();
      }),
  };
}

export async function fetchUserFills(
  queue: RequestQueue,
  address: string,
  signal: AbortSignal,
  priority: RequestPriority,
): Promise<ParsedFills> {
  const items = await queue.post({ type: 'userFills', user: address }, priority, signal);
  return parseFills(items);
}

export async function fetchUserFillsByTime(
  queue: RequestQueue,
  address: string,
  startTime: number,
  endTime: number,
  signal: AbortSignal,
  priority: RequestPriority,
): Promise<ParsedFills> {
  const items = await queue.post(
    { type: 'userFillsByTime', user: address, startTime, endTime },
    priority,
    signal,
  );
  return parseFills(items);
}

// The endpoint returns the OLDEST fills of a range first, so a range is walked forward: each full
// page continues from its newest time (inclusive, so the next page overlaps and callers dedupe).
// Failures after some pages return the progress made instead of throwing it away.
export async function fetchRangeForward(
  queue: RequestQueue,
  address: string,
  start: number,
  end: number,
  signal: AbortSignal,
  maxPages: number,
  priority: RequestPriority,
): Promise<RangeFetchResult> {
  const result: RangeFetchResult = {
    fills: [],
    coveredRange: null,
    possibleLossTimes: [],
    isComplete: start > end,
    pageCount: 0,
    rawCount: 0,
    failure: null,
  };
  let cursor = start;
  let completedThrough: number | null = null;

  while (!result.isComplete && result.pageCount < maxPages) {
    result.pageCount += 1;
    let page: ParsedFills;
    try {
      page = await fetchUserFillsByTime(queue, address, cursor, end, signal, priority);
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      result.failure = error instanceof Error ? error : new Error('Range request failed');
      break;
    }
    result.fills.push(...page.fills);
    result.rawCount += page.rawCount;

    // Only a short page proves the range is exhausted; a full one may stop partway through its
    // newest millisecond, so that millisecond is fetched again by the next page.
    if (page.rawCount < FILLS_PAGE_LIMIT) {
      completedThrough = end;
      result.isComplete = true;
    } else if (page.rawNewestTime === null) {
      result.failure = new Error('A full page carried no usable times');
    } else if (page.rawNewestTime > cursor) {
      completedThrough = page.rawNewestTime - 1;
      cursor = page.rawNewestTime;
    } else {
      // More than a page of fills share one millisecond: the cursor can only step past it.
      result.possibleLossTimes.push(cursor);
      completedThrough = cursor;
      cursor += 1;
      result.isComplete = cursor > end;
    }
    if (result.failure !== null) {
      break;
    }
  }

  if (completedThrough !== null) {
    result.coveredRange = { start, end: completedThrough };
  }
  return result;
}
