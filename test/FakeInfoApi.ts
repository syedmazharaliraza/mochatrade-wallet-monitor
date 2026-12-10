import type { RawFill } from './fixtures';

export type Fault = 'http429' | 'http500' | 'http400' | 'nullBody' | 'badJson';

export interface InfoRequestBody {
  type: string;
  user: string;
  startTime?: number;
  endTime?: number;
}

export interface FakeInfoApi {
  requests: InfoRequestBody[];
  // Faults are consumed one per request, in order; `null` lets that request succeed.
  faults: (Fault | null)[];
  // When set, every request waits until `releaseHeld` is called.
  holdResponses: boolean;
  // Answers every userFillsByTime request with an empty list, as an inconsistent upstream would.
  isByTimeEmpty: boolean;
  setFills: (address: string, fills: readonly RawFill[]) => void;
  releaseHeld: () => void;
}

const PAGE_LIMIT = 2000;

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function byTimeThenTid(a: RawFill, b: RawFill): number {
  return a.time - b.time || a.tid - b.tid;
}

// Emulates the measured semantics of the info endpoint (docs/API_NOTES.md): userFills returns the
// newest 2000 newest-first; userFillsByTime returns the OLDEST 2000 of an inclusive range,
// oldest-first. The served fills are real fixture fills.
export function installFakeInfoApi(initial: Record<string, readonly RawFill[]> = {}): FakeInfoApi {
  const fillsByUser = new Map<string, RawFill[]>();
  const held: (() => void)[] = [];
  const api: FakeInfoApi = {
    requests: [],
    faults: [],
    holdResponses: false,
    isByTimeEmpty: false,
    setFills: (address, fills) => fillsByUser.set(address, [...fills].sort(byTimeThenTid)),
    releaseHeld: () => held.splice(0).forEach((release) => release()),
  };
  for (const [address, fills] of Object.entries(initial)) {
    api.setFills(address, fills);
  }

  function answer(body: InfoRequestBody): unknown[] {
    const all = fillsByUser.get(body.user) ?? [];
    if (body.type === 'userFills') {
      return all.slice(-PAGE_LIMIT).reverse();
    }
    if (api.isByTimeEmpty) {
      return [];
    }
    const start = body.startTime ?? 0;
    const end = body.endTime ?? Number.MAX_SAFE_INTEGER;
    return all.filter((fill) => fill.time >= start && fill.time <= end).slice(0, PAGE_LIMIT);
  }

  function respond(body: InfoRequestBody): Response {
    const fault = api.faults.shift();
    if (fault === 'http429') {
      return { ok: false, status: 429, json: () => Promise.resolve(null) } as Response;
    }
    if (fault === 'http400') {
      return { ok: false, status: 400, json: () => Promise.resolve(null) } as Response;
    }
    if (fault === 'http500') {
      return { ok: false, status: 500, json: () => Promise.resolve({}) } as Response;
    }
    if (fault === 'badJson') {
      return {
        ok: true,
        status: 200,
        json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
      } as Response;
    }
    const payload = fault === 'nullBody' ? null : answer(body);
    return { ok: true, status: 200, json: () => Promise.resolve(payload) } as Response;
  }

  globalThis.fetch = jest.fn((_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as InfoRequestBody;
    api.requests.push(body);
    const signal = init.signal;
    return new Promise<Response>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      const deliver = () => resolve(respond(body));
      if (api.holdResponses) {
        held.push(deliver);
      } else {
        deliver();
      }
    });
  }) as unknown as typeof fetch;

  return api;
}
