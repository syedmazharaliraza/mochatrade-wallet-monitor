const LOAD_MARKS = [
  'wallet:open',
  'fetch:start',
  'fetch:end',
  'ingest:end',
  'firstRow:paint',
] as const;

type LoadMark = (typeof LOAD_MARKS)[number];

let isMeasuring = false;
let hasIngested = false;

// User Timing marks let a production build be profiled, which a dev-only logger could not. The
// chain covers the first history load of one wallet open and ends at the first painted row, so
// live batches never mark. The fetch span is queue wait + network + JSON parse + fill validation,
// not pure API latency. A row painted before the ingest (for example from the socket snapshot)
// is not the measured row.
export function markLoad(mark: LoadMark): void {
  if (
    typeof performance === 'undefined' ||
    typeof performance.mark !== 'function' ||
    typeof performance.clearMarks !== 'function'
  ) {
    return;
  }
  if (mark === 'wallet:open') {
    LOAD_MARKS.forEach((name) => performance.clearMarks(name));
    isMeasuring = true;
    hasIngested = false;
  }
  if (!isMeasuring || (mark === 'firstRow:paint' && !hasIngested)) {
    return;
  }
  performance.mark(mark);
  if (mark === 'ingest:end') {
    hasIngested = true;
  }
  if (mark === 'firstRow:paint') {
    isMeasuring = false;
  }
}

// A reopened, already-loaded wallet has no fetch to measure, so an unfinished chain must not
// absorb its paint.
export function cancelLoadMeasurement(): void {
  isMeasuring = false;
}
