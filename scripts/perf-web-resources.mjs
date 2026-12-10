// Web resource check and FlashList scroll check, driven through headless Chrome.
//
// Usage:
//   npx expo export -p web --output-dir /tmp/dist-web && npx serve -s /tmp/dist-web -l 5070
//   PLAYWRIGHT_CORE_DIR=/dir/containing/node_modules node scripts/perf-web-resources.mjs [baseUrl]
// playwright-core is intentionally not a project dependency: install it anywhere with
// `npm i playwright-core` and point PLAYWRIGHT_CORE_DIR at that directory. Needs Chrome installed.
// Prints one JSON document: socket/timer/heap before and after 30 open/close cycles, then the
// virtualization result for a long Trader 1 list.
import { createRequire } from 'node:module';

const baseUrl = process.argv[2] ?? 'http://localhost:5070';
const requireFromDir = createRequire(`${process.env.PLAYWRIGHT_CORE_DIR ?? process.cwd()}/`);
const { chromium } = requireFromDir('playwright-core');

const CYCLES = Number(process.env.CYCLES ?? 30);
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const instrumentation = () => {
  const NativeWebSocket = window.WebSocket;
  const sockets = [];
  window.__sockets = sockets;
  window.WebSocket = function TrackedWebSocket(...args) {
    const socket = new NativeWebSocket(...args);
    sockets.push(socket);
    return socket;
  };
  Object.assign(window.WebSocket, NativeWebSocket);
  window.WebSocket.prototype = NativeWebSocket.prototype;

  const fetchedFillKeys = new Set();
  window.__fetchedFillKeys = fetchedFillKeys;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    response
      .clone()
      .json()
      .then((body) => {
        if (!Array.isArray(body)) return;
        for (const fill of body) {
          if (fill && typeof fill.tid === 'number') fetchedFillKeys.add(`${fill.hash}:${fill.tid}`);
        }
      })
      .catch(() => {});
    return response;
  };

  const activeIntervals = new Set();
  const activeTimeouts = new Set();
  window.__timers = { activeIntervals, activeTimeouts };
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setInterval = (fn, ms, ...rest) => {
    const id = nativeSetInterval(fn, ms, ...rest);
    activeIntervals.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    activeIntervals.delete(id);
    nativeClearInterval(id);
  };
  window.setTimeout = (fn, ms, ...rest) => {
    const id = nativeSetTimeout(() => {
      activeTimeouts.delete(id);
      if (typeof fn === 'function') fn(...rest);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    activeTimeouts.delete(id);
    nativeClearTimeout(id);
  };
};

async function snapshot(page, cdp, label) {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const metric = (name) => metrics.find((m) => m.name === name)?.value;
  const counts = await page.evaluate(() => ({
    openSockets: window.__sockets.filter((s) => s.readyState === 0 || s.readyState === 1).length,
    totalSocketsCreated: window.__sockets.length,
    activeIntervals: window.__timers.activeIntervals.size,
    pendingTimeouts: window.__timers.activeTimeouts.size,
    domNodes: document.getElementsByTagName('*').length,
  }));
  return {
    label,
    jsHeapUsedMB: +(metric('JSHeapUsedSize') / 1048576).toFixed(2),
    listeners: metric('JSEventListeners'),
    ...counts,
  };
}

const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
const page = await context.newPage();
await page.addInitScript(instrumentation);
const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable');

await page.goto(baseUrl);
await page.getByText('Demo user A').click();
await page.getByText('Trader 1').first().waitFor();
await page.waitForTimeout(8000);

const result = {
  baseUrl,
  cycles: CYCLES,
  date: new Date().toISOString(),
  browser: browser.version(),
};
result.before = await snapshot(page, cdp, 'watchlist, before cycles');
const samples = [];
for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
  await page.getByText('Trader 1').first().click();
  await page.getByPlaceholder('Filter by symbol').waitFor();
  await page.waitForTimeout(700);
  await page.goBack();
  await page.getByText('Trader 1').first().waitFor();
  await page.waitForTimeout(300);
  if (cycle % 10 === 0) samples.push(await snapshot(page, cdp, `after ${cycle} cycles`));
}
await page.waitForTimeout(3000);
result.after = await snapshot(page, cdp, 'watchlist, after cycles');
result.samples = samples;

// Virtualization: load a long Trader 1 list, then scroll to the bottom and back.
await page.getByText('Trader 1').first().click();
await page.getByPlaceholder('Filter by symbol').waitFor();
await page.waitForTimeout(3000);
for (let i = 0; i < 6; i += 1) {
  const button = page.getByText('Load older', { exact: true });
  if ((await button.count()) === 0) break;
  // The list re-measures while scrolling, so a plain click can land on the page root; retry from the bottom.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.evaluate(() => {
      const scrollers = [...document.querySelectorAll('div')].filter(
        (el) => el.scrollHeight > el.clientHeight + 200,
      );
      scrollers.forEach((el) => {
        el.scrollTop = el.scrollHeight;
      });
    });
    await page.waitForTimeout(500);
    try {
      await button.first().click({ timeout: 3000 });
      break;
    } catch {
      // try again after the next scroll
    }
  }
  await page.waitForTimeout(4000);
}
const scrollerInfo = await page.evaluate(() => {
  window.scrollTo(0, 0);
  const candidates = [...document.querySelectorAll('div')].filter(
    (el) => el.scrollHeight > el.clientHeight + 200 && getComputedStyle(el).overflowY !== 'visible',
  );
  candidates.sort((a, b) => b.scrollHeight - a.scrollHeight);
  const scroller = candidates[0];
  if (!scroller) return null;
  scroller.setAttribute('data-perf-scroller', '1');
  scroller.scrollTop = 0;
  return { scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight };
});
const probe = () =>
  page.evaluate(() => {
    const scroller = document.querySelector('[data-perf-scroller]');
    const rows = scroller ? scroller.querySelectorAll('[data-testid], div[dir="auto"]').length : -1;
    const text = scroller ? scroller.innerText : '';
    const rect = scroller.getBoundingClientRect();
    // Count text blocks whose box is inside the viewport of the scroller; zero means a blank area.
    const visibleTextBlocks = [...scroller.querySelectorAll('div[dir="auto"]')].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.bottom > rect.top && box.top < rect.bottom && el.innerText.trim() !== '';
    }).length;
    return {
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: scroller.scrollHeight,
      domNodesInList: scroller.getElementsByTagName('*').length,
      textElementsInList: rows,
      visibleTextBlocks,
      sampleText: text.slice(0, 80).replace(/\n/g, ' | '),
    };
  });
await page.waitForTimeout(1500);
result.virtualization = {
  scrollerInfo,
  uniqueFillsFetchedOverRest: await page.evaluate(() => window.__fetchedFillKeys.size),
  probes: [],
};
if (scrollerInfo) {
  result.virtualization.probes.push({ at: 'top', ...(await probe()) });
  for (let step = 0; step < 400; step += 1) {
    const moved = await page.evaluate(() => {
      const scroller = document.querySelector('[data-perf-scroller]');
      const before = scroller.scrollTop;
      scroller.scrollTop += scroller.clientHeight * 0.9;
      return scroller.scrollTop - before;
    });
    await page.waitForTimeout(40);
    if (step % 40 === 0) {
      // Fast programmatic scrolling may blank briefly; the settled probe is what must be non-empty.
      const during = await probe();
      await page.waitForTimeout(800);
      const settled = await probe();
      result.virtualization.probes.push({
        at: `step ${step}`,
        blankWhileScrolling: during.visibleTextBlocks === 0,
        ...settled,
      });
    }
    if (moved < 1) break;
  }
  await page.waitForTimeout(1000);
  result.virtualization.probes.push({ at: 'bottom (settled 1s)', ...(await probe()) });
  await page.evaluate(() => {
    document.querySelector('[data-perf-scroller]').scrollTop = 0;
  });
  await page.waitForTimeout(1000);
  result.virtualization.probes.push({ at: 'back at top (settled 1s)', ...(await probe()) });
}
console.log(JSON.stringify(result, null, 2));
await browser.close();
