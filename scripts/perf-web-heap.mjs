// Long open/close heap check on web: JS heap after GC every 25 cycles, plus two heap snapshots
// (after cycle 50 and after the last cycle) compared by constructor.
//
// Usage:
//   npx expo export -p web --output-dir /tmp/dist-web && npx serve -s /tmp/dist-web -l 5070
//   PLAYWRIGHT_CORE_DIR=/dir/containing/node_modules CYCLES=200 node scripts/perf-web-heap.mjs [baseUrl]
// Needs playwright-core (not a project dependency) and Google Chrome. Prints one JSON document.
import { createRequire } from 'node:module';

const baseUrl = process.argv[2] ?? 'http://localhost:5070';
const cycles = Number(process.env.CYCLES ?? 200);
const requireFromDir = createRequire(`${process.env.PLAYWRIGHT_CORE_DIR ?? process.cwd()}/`);
const { chromium } = requireFromDir('playwright-core');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FIRST_SNAPSHOT_CYCLE = 50;
const SAMPLE_EVERY = 25;
const TOP_COUNT = 25;

async function collectGarbage(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
}

async function sample(page, cdp, label) {
  await collectGarbage(cdp);
  const { metrics } = await cdp.send('Performance.getMetrics');
  const metric = (name) => metrics.find((entry) => entry.name === name)?.value;
  const counts = await page.evaluate(() => ({
    openSockets: window.__sockets.filter((socket) => socket.readyState <= 1).length,
    pendingTimeouts: window.__pendingTimeouts.size,
    activeIntervals: window.__activeIntervals.size,
  }));
  return {
    label,
    jsHeapUsedMB: +(metric('JSHeapUsedSize') / 1048576).toFixed(2),
    listeners: metric('JSEventListeners'),
    documents: metric('Documents'),
    nodes: metric('Nodes'),
    ...counts,
  };
}

async function takeSnapshot(cdp) {
  await collectGarbage(cdp);
  const chunks = [];
  const onChunk = ({ chunk }) => chunks.push(chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  const snapshot = JSON.parse(chunks.join(''));
  const { node_fields: fields, node_types: types } = snapshot.snapshot.meta;
  const typeIndex = fields.indexOf('type');
  const nameIndex = fields.indexOf('name');
  const sizeIndex = fields.indexOf('self_size');
  const typeNames = types[typeIndex];
  const byConstructor = new Map();
  const bytesByType = {};
  for (let offset = 0; offset < snapshot.nodes.length; offset += fields.length) {
    const type = typeNames[snapshot.nodes[offset + typeIndex]];
    bytesByType[type] = (bytesByType[type] ?? 0) + snapshot.nodes[offset + sizeIndex];
    if (type !== 'object' && type !== 'closure' && type !== 'array') continue;
    const name = `${type}:${snapshot.strings[snapshot.nodes[offset + nameIndex]]}`;
    const entry = byConstructor.get(name) ?? { count: 0, bytes: 0 };
    entry.count += 1;
    entry.bytes += snapshot.nodes[offset + sizeIndex];
    byConstructor.set(name, entry);
  }
  return { byConstructor, bytesByType };
}

function topDeltas(before, after) {
  const byType = {};
  for (const [type, bytes] of Object.entries(after.bytesByType)) {
    byType[type] = bytes - (before.bytesByType[type] ?? 0);
  }
  const rows = [];
  for (const [name, entry] of after.byConstructor) {
    const previous = before.byConstructor.get(name) ?? { count: 0, bytes: 0 };
    rows.push({
      constructor: name,
      countBefore: previous.count,
      countAfter: entry.count,
      countDelta: entry.count - previous.count,
      bytesDelta: entry.bytes - previous.bytes,
    });
  }
  return {
    bytesDeltaByNodeType: byType,
    top: rows.sort((a, b) => b.bytesDelta - a.bytesDelta).slice(0, TOP_COUNT),
  };
}

const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
const page = await context.newPage();
await page.addInitScript(() => {
  const NativeWebSocket = window.WebSocket;
  window.__sockets = [];
  window.WebSocket = function TrackedWebSocket(...args) {
    const socket = new NativeWebSocket(...args);
    window.__sockets.push(socket);
    return socket;
  };
  Object.assign(window.WebSocket, NativeWebSocket);
  window.WebSocket.prototype = NativeWebSocket.prototype;
  window.__pendingTimeouts = new Set();
  window.__activeIntervals = new Set();
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  window.setTimeout = (callback, delay, ...rest) => {
    const id = nativeSetTimeout(() => {
      window.__pendingTimeouts.delete(id);
      if (typeof callback === 'function') callback(...rest);
    }, delay);
    window.__pendingTimeouts.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    window.__pendingTimeouts.delete(id);
    nativeClearTimeout(id);
  };
  window.setInterval = (callback, delay, ...rest) => {
    const id = nativeSetInterval(callback, delay, ...rest);
    window.__activeIntervals.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    window.__activeIntervals.delete(id);
    nativeClearInterval(id);
  };
});
const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable');
await cdp.send('HeapProfiler.enable');

await page.goto(baseUrl);
await page.getByText('Demo user A').click();
await page.getByText('Trader 1').first().waitFor();
await page.waitForTimeout(8000);

const result = { baseUrl, cycles, date: new Date().toISOString(), browser: browser.version() };
result.samples = [await sample(page, cdp, 'cycle 0')];
let firstSnapshot = null;
for (let cycle = 1; cycle <= cycles; cycle += 1) {
  await page.getByText('Trader 1').first().click();
  await page.getByPlaceholder('Filter by symbol').waitFor();
  await page.waitForTimeout(700);
  await page.goBack();
  await page.getByText('Trader 1').first().waitFor();
  await page.waitForTimeout(300);
  if (cycle === FIRST_SNAPSHOT_CYCLE) firstSnapshot = await takeSnapshot(cdp);
  if (cycle % SAMPLE_EVERY === 0) result.samples.push(await sample(page, cdp, `cycle ${cycle}`));
}
if (firstSnapshot !== null) {
  const lastSnapshot = await takeSnapshot(cdp);
  result.topGrowthByConstructor = topDeltas(firstSnapshot, lastSnapshot);
}
console.log(JSON.stringify(result, null, 2));
await browser.close();
