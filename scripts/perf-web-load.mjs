// Web load measurements: First Contentful Paint and wallet-open -> first trade row.
//
// Usage:
//   npx expo export -p web --output-dir /tmp/dist-web && npx serve -s /tmp/dist-web -l 5070
//   PLAYWRIGHT_CORE_DIR=/dir/containing/node_modules node scripts/perf-web-load.mjs [baseUrl] [runs]
// Do not use ports 5060/5061: Chrome blocks them (ERR_UNSAFE_PORT).
// playwright-core is intentionally not a project dependency: `npm i playwright-core` anywhere and point
// PLAYWRIGHT_CORE_DIR at that directory. Needs Google Chrome installed.
//
// Every run uses a fresh browser context (empty storage, cache disabled).
//   FCP:  PerformanceObserver 'paint' entry, unthrottled and with CDP network throttling equal to
//         DevTools/Lighthouse "Fast 4G": 150 ms latency, 1.6 Mbit/s down, 750 kbit/s up. No CPU throttling.
//   Open: sign in, wait until no REST request is in flight for 3 s (background lazy loads finished),
//         click Trader 1, read the app's marks with performance.measure. "request" is
//         fetch:start -> fetch:end (queue + network + parse); "ingest -> painted" is ingest:end -> firstRow:paint.
//         A MutationObserver also records when the first "$" amount cell of a fill row appears after the
//         click, which may come from the websocket snapshot before the history response.
// Prints one JSON document.
import { createRequire } from 'node:module';

const baseUrl = process.argv[2] ?? 'http://localhost:5070';
const runs = Number(process.argv[3] ?? 5);
const requireFromDir = createRequire(`${process.env.PLAYWRIGHT_CORE_DIR ?? process.cwd()}/`);
const { chromium } = requireFromDir('playwright-core');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FAST_4G = {
  offline: false,
  latency: 150,
  downloadThroughput: (1.6 * 1024 * 1024) / 8,
  uploadThroughput: (750 * 1024) / 8,
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const summarize = (values) => ({
  runs: values.length,
  median: +median(values).toFixed(1),
  min: +Math.min(...values).toFixed(1),
  max: +Math.max(...values).toFixed(1),
  all: values.map((value) => +value.toFixed(1)),
});

async function freshPage(browser, throttle) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (throttle) await cdp.send('Network.emulateNetworkConditions', FAST_4G);
  return { context, page };
}

async function measureFcp(browser, throttle) {
  const { context, page } = await freshPage(browser, throttle);
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.waitForFunction(
    () => performance.getEntriesByName('first-contentful-paint').length > 0,
  );
  const result = await page.evaluate(() => {
    const [fcp] = performance.getEntriesByName('first-contentful-paint');
    const [navigation] = performance.getEntriesByType('navigation');
    return {
      fcp: fcp.startTime,
      responseStart: navigation.responseStart,
      loadEventEnd: navigation.loadEventEnd,
      bodyText: document.body.innerText.slice(0, 40).replace(/\n/g, ' | '),
    };
  });
  await context.close();
  return result;
}

async function waitForRestIdle(page) {
  let inFlight = 0;
  let lastActivity = Date.now();
  page.on('request', (request) => {
    if (request.url().includes('hyperliquid')) {
      inFlight += 1;
      lastActivity = Date.now();
    }
  });
  const settle = (request) => {
    if (request.url().includes('hyperliquid')) {
      inFlight -= 1;
      lastActivity = Date.now();
    }
  };
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  return async () => {
    while (inFlight > 0 || Date.now() - lastActivity < 3000) await page.waitForTimeout(250);
  };
}

async function measureOpen(browser) {
  const { context, page } = await freshPage(browser, false);
  await page.addInitScript(() => {
    window.__firstRowSeen = [];
    const observer = new MutationObserver(() => {
      if (window.__firstRowSeen.length > 0 || !location.pathname.startsWith('/wallets/')) return;
      const amountCells = [...document.querySelectorAll('div[dir="auto"]')].filter((el) =>
        /^\$[\d,]+\.\d\d$/.test(el.textContent ?? ''),
      );
      if (amountCells.length > 0) window.__firstRowSeen.push(performance.now());
    });
    document.addEventListener('DOMContentLoaded', () =>
      observer.observe(document.body, { childList: true, subtree: true, characterData: true }),
    );
  });
  const waitIdle = await waitForRestIdle(page);
  await page.goto(baseUrl);
  await page.getByText('Demo user A').click();
  await page.getByText('Trader 1').first().waitFor();
  await waitIdle();
  await page.getByText('Trader 1').first().click();
  await page.waitForFunction(
    () => performance.getEntriesByName('firstRow:paint').length > 0,
    null,
    {
      timeout: 60000,
    },
  );
  const marks = await page.evaluate(() => {
    const at = (name) => {
      const entries = performance.getEntriesByName(name);
      return entries.length === 0 ? null : entries[entries.length - 1].startTime;
    };
    const span = (name, start, end) => {
      const startEntries = performance.getEntriesByName(start);
      const endEntries = performance.getEntriesByName(end);
      if (startEntries.length === 0 || endEntries.length === 0) return null;
      return performance.measure(name, start, end).duration;
    };
    const opened = at('wallet:open');
    return {
      markCounts: Object.fromEntries(
        ['wallet:open', 'fetch:start', 'fetch:end', 'ingest:end', 'firstRow:paint'].map((name) => [
          name,
          performance.getEntriesByName(name).length,
        ]),
      ),
      requestMs: span('request', 'fetch:start', 'fetch:end'),
      ingestMs: span('ingest', 'fetch:end', 'ingest:end'),
      ingestToPaintMs: span('paint', 'ingest:end', 'firstRow:paint'),
      openToFetchStartMs: span('queue', 'wallet:open', 'fetch:start'),
      openToFirstRowMs: span('total', 'wallet:open', 'firstRow:paint'),
      firstSnapshotOrHistoryRowSeenMs:
        window.__firstRowSeen.length === 0 || opened === null
          ? null
          : window.__firstRowSeen[0] - opened,
    };
  });
  await context.close();
  return marks;
}

const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
const output = {
  baseUrl,
  date: new Date().toISOString(),
  browser: browser.version(),
  fast4g: FAST_4G,
};
for (const [label, throttle] of [
  ['unthrottled', false],
  ['fast4g', true],
]) {
  const samples = [];
  for (let run = 0; run < runs; run += 1) samples.push(await measureFcp(browser, throttle));
  output[`fcp_${label}`] = { ...summarize(samples.map((sample) => sample.fcp)), samples };
}
const opens = [];
for (let run = 0; run < runs; run += 1) opens.push(await measureOpen(browser));
output.walletOpen = {
  opens,
  request: summarize(opens.map((open) => open.requestMs).filter((value) => value !== null)),
  ingestToPainted: summarize(
    opens.map((open) => open.ingestToPaintMs).filter((value) => value !== null),
  ),
  openToFirstRow: summarize(
    opens.map((open) => open.openToFirstRowMs).filter((value) => value !== null),
  ),
};
console.log(JSON.stringify(output, null, 2));
await browser.close();
