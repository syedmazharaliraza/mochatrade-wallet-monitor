// API spike against the public Hyperliquid API. Re-run: node scripts/api-spike.mjs
// Prints findings to stdout and (re)writes the raw fixtures in test/fixtures/.
// Request volume is deliberately small (about 30 REST calls, 3 short WS connections).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const WS_URL = 'wss://api.hyperliquid.xyz/ws';
const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');

const WALLETS = [
  ['trader1', '0xf5d81a135f756ca16544e53c20fc20643ec3ad53'],
  ['trader2', '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3'],
  ['trader3', '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00'],
  ['trader4', '0x7b7f72a28fe109fa703eeed7984f2a8a68fedee2'],
  ['trader5', '0xfc667adba8d4837586078f4fdcdc29804337ca06'],
];

mkdirSync(FIXTURE_DIR, { recursive: true });

function saveFixture(name, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  writeFileSync(join(FIXTURE_DIR, name), text);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rateLimitEvents = [];

// Paced and retrying: the API answers HTTP 429 with the body `null` when large responses arrive too fast.
async function postInfo(body) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(700);
    const response = await fetch(INFO_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (response.status === 429) {
      rateLimitEvents.push({
        type: body.type,
        attempt,
        body: text,
        headers: Object.fromEntries(response.headers),
      });
      console.log(`  [429] ${body.type} attempt ${attempt}, body=${text}; backing off 20s`);
      await sleep(20_000);
      continue;
    }
    return { status: response.status, headers: response.headers, text, json: JSON.parse(text) };
  }
  throw new Error('still rate limited');
}

const iso = (ms) => new Date(ms).toISOString();

function orderOf(fills) {
  let descending = true;
  let ascending = true;
  for (let i = 1; i < fills.length; i++) {
    if (fills[i].time > fills[i - 1].time) descending = false;
    if (fills[i].time < fills[i - 1].time) ascending = false;
  }
  if (descending && ascending) return 'all-equal-or-single';
  if (descending) return 'newest-first (non-increasing time)';
  if (ascending) return 'oldest-first (non-decreasing time)';
  return 'unordered';
}

function coinKind(coin) {
  if (coin.startsWith('@') || coin.includes('/')) return 'spot';
  if (coin.includes(':')) return 'hip3';
  return 'first-dex-perp';
}

function describe(label, fills) {
  if (fills.length === 0) return `${label}: 0 fills`;
  const times = fills.map((fill) => fill.time);
  return `${label}: ${fills.length} fills, ${iso(Math.min(...times))} .. ${iso(Math.max(...times))}, first=${times[0]} last=${times.at(-1)}, order=${orderOf(fills)}`;
}

function summarize(fills) {
  const kinds = { 'first-dex-perp': 0, hip3: 0, spot: 0 };
  const fieldCounts = {};
  const sides = {};
  const feeTokens = {};
  const dirs = {};
  const compositeKeys = new Set();
  const tidCounts = new Map();
  let zeroHash = 0;
  let pxFormats = new Set();
  let szFormats = new Set();
  for (const fill of fills) {
    kinds[coinKind(fill.coin)] += 1;
    for (const key of Object.keys(fill)) fieldCounts[key] = (fieldCounts[key] ?? 0) + 1;
    sides[fill.side] = (sides[fill.side] ?? 0) + 1;
    feeTokens[fill.feeToken] = (feeTokens[fill.feeToken] ?? 0) + 1;
    dirs[fill.dir] = (dirs[fill.dir] ?? 0) + 1;
    compositeKeys.add(`${fill.coin}|${fill.tid}|${fill.oid}`);
    tidCounts.set(fill.tid, (tidCounts.get(fill.tid) ?? 0) + 1);
    if (/^0x0+$/.test(fill.hash)) zeroHash += 1;
    pxFormats.add(typeof fill.px);
    szFormats.add(typeof fill.sz);
  }
  const duplicateTids = [...tidCounts.entries()].filter(([, count]) => count > 1);
  return {
    count: fills.length,
    kinds,
    uniqueCompositeKeys: compositeKeys.size,
    uniqueTids: tidCounts.size,
    duplicateTidCount: duplicateTids.length,
    duplicateTidSample: duplicateTids.slice(0, 3),
    zeroHash,
    twapIdNonNull: fills.filter((fill) => fill.twapId !== null).length,
    cloidNonNull: fills.filter((fill) => fill.cloid !== null).length,
    zeroHashWithTwapId: fills.filter((fill) => /^0x0+$/.test(fill.hash) && fill.twapId !== null)
      .length,
    builderFeeCount: fills.filter((fill) => 'builderFee' in fill).length,
    liquidationCount: fills.filter((fill) => 'liquidation' in fill).length,
    sides,
    feeTokens,
    dirTop: Object.entries(dirs)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8),
    fieldCounts,
    pxSzTypes: [...pxFormats, ...szFormats],
  };
}

function sampleCoins(fills, kind, limit) {
  return [
    ...new Set(fills.filter((fill) => coinKind(fill.coin) === kind).map((fill) => fill.coin)),
  ].slice(0, limit);
}

async function restSection() {
  console.log('=== REST ===');
  const results = {};
  for (const [name, address] of WALLETS) {
    const response = await postInfo({ type: 'userFills', user: address });
    results[name] = response;
    const fills = response.json;
    console.log(describe(`${name} userFills`, fills));
    console.log('  summary', JSON.stringify(summarize(fills)));
    for (const kind of ['hip3', 'spot']) {
      console.log(`  ${kind} coins:`, sampleCoins(fills, kind, 6));
    }
  }

  const first = results.trader1;
  console.log('--- response headers (trader1 userFills) ---');
  for (const [key, value] of first.headers) console.log(`  ${key}: ${value}`);
  const rateHeaders = [...first.headers.keys()].filter((key) =>
    /rate|limit|weight|retry|quota/i.test(key),
  );
  console.log('  rate-limit-looking headers:', rateHeaders.length === 0 ? 'none' : rateHeaders);

  // Fixtures: one full 2000-fill response, plus trimmed (array only, first N newest) for the others.
  saveFixture('userFills-trader1-full.json', first.text);
  for (const [name] of WALLETS.slice(1)) {
    saveFixture(`userFills-${name}-first200.json`, results[name].json.slice(0, 200));
  }
  const mixed = Object.values(results)
    .flatMap((response) => response.json)
    .filter((fill) => coinKind(fill.coin) !== 'first-dex-perp');
  const seenCoins = new Set();
  const mixedSample = mixed.filter((fill) => {
    if (seenCoins.has(fill.coin)) return false;
    seenCoins.add(fill.coin);
    return true;
  });
  saveFixture('userFills-hip3-and-spot-samples.json', mixedSample.slice(0, 40));
  const liquidations = Object.values(results)
    .flatMap((response) => response.json)
    .filter((fill) => 'liquidation' in fill);
  console.log('liquidation sample:', JSON.stringify(liquidations[0]));
  saveFixture('userFills-liquidation-samples.json', liquidations.slice(0, 5));
  return results;
}

async function byTimeSection(trader1Fills) {
  console.log('=== userFillsByTime (trader1, busiest) ===');
  const user = WALLETS[0][1];
  const newest = trader1Fills[0].time;
  const oldestOfRecent = trader1Fills.at(-1).time;
  const now = Date.now();

  // Range far larger than 2000 fills: startTime 0 .. now.
  const wide = await postInfo({ type: 'userFillsByTime', user, startTime: 0, endTime: now });
  console.log(describe('startTime=0,endTime=now', wide.json));
  console.log(
    '  same newest fill as userFills?',
    wide.json[0]?.tid === trader1Fills[0].tid,
    '| same oldest of the 2000?',
    wide.json.at(-1)?.tid === trader1Fills.at(-1).tid,
  );
  saveFixture('userFillsByTime-trader1-wide-range.json', wide.json.slice(0, 200));

  // Same, with endTime omitted.
  const open = await postInfo({ type: 'userFillsByTime', user, startTime: 0 });
  console.log(describe('startTime=0,no endTime', open.json));

  // Window ending in the past (endTime = time of the 1000th newest fill), start 0.
  const midEnd = trader1Fills[1000].time;
  const past = await postInfo({ type: 'userFillsByTime', user, startTime: 0, endTime: midEnd });
  console.log(describe(`startTime=0,endTime=${midEnd} (1000th newest)`, past.json));
  console.log(
    '  first element time === endTime?',
    past.json[0]?.time === midEnd || past.json.at(-1)?.time === midEnd,
  );

  // Same page, narrow lower bound that still holds > 2000 fills (start = oldest of 2000 minus 1 day).
  const narrow = await postInfo({
    type: 'userFillsByTime',
    user,
    startTime: oldestOfRecent - 86_400_000,
    endTime: now,
  });
  console.log(describe('start=(oldest of 2000)-1d,end=now', narrow.json));

  // Range inside the 2000-window: how many does a small range return, and does it match userFills exactly?
  const lo = trader1Fills[500].time;
  const hi = trader1Fills[100].time;
  const inner = await postInfo({ type: 'userFillsByTime', user, startTime: lo, endTime: hi });
  const expectedInner = trader1Fills.filter((fill) => fill.time >= lo && fill.time <= hi);
  console.log(
    describe(`inner range [${lo},${hi}]`, inner.json),
    `expected from userFills: ${expectedInner.length}`,
  );
  saveFixture('userFillsByTime-trader1-inner-range.json', inner.text);

  // Inclusive bounds: query a single known timestamp.
  const knownTime = trader1Fills[300].time;
  const equalTimeCount = trader1Fills.filter((fill) => fill.time === knownTime).length;
  const exact = await postInfo({
    type: 'userFillsByTime',
    user,
    startTime: knownTime,
    endTime: knownTime,
  });
  console.log(
    `exact [t,t] t=${knownTime}: got ${exact.json.length}, userFills has ${equalTimeCount} at that ms`,
  );
  const afterStart = await postInfo({
    type: 'userFillsByTime',
    user,
    startTime: knownTime + 1,
    endTime: knownTime + 1,
  });
  console.log(`[t+1,t+1]: got ${afterStart.json.length}`);
  const startOnly = await postInfo({
    type: 'userFillsByTime',
    user,
    startTime: knownTime,
    endTime: knownTime + 1,
  });
  console.log(
    `[t,t+1] count ${startOnly.json.length}; includes time t: ${startOnly.json.some((fill) => fill.time === knownTime)}`,
  );

  // Equal-timestamp groups (cursor tie risk).
  const byTime = new Map();
  for (const fill of trader1Fills) byTime.set(fill.time, (byTime.get(fill.time) ?? 0) + 1);
  const biggest = [...byTime.entries()].sort((a, b) => b[1] - a[1])[0];
  console.log(`largest same-ms group in trader1's 2000: ${biggest[1]} fills at ${biggest[0]}`);

  // Mid-range start that still holds > 2000 fills: which end of the range is returned?
  const midStart = newest - 15 * 60_000;
  const midRange = await postInfo({
    type: 'userFillsByTime',
    user,
    startTime: midStart,
    endTime: now,
  });
  console.log(
    describe(`start=newest-15min (${midStart}), end=now`, midRange.json),
    `| first.time - startTime = ${midRange.json[0].time - midStart} ms`,
  );

  // Page FORWARD: startTime = last time of previous page (inclusive, so a boundary overlap is expected).
  let startTime = 0;
  const seen = new Set();
  let total = 0;
  console.log(
    '--- paging forward with startTime = newest time of previous page (up to 4 pages) ---',
  );
  for (let page = 1; page <= 4; page++) {
    const response = await postInfo({ type: 'userFillsByTime', user, startTime, endTime: now });
    const fills = response.json;
    if (fills.length === 0) {
      console.log(`  page ${page}: empty`);
      break;
    }
    const keys = fills.map((fill) => `${fill.coin}|${fill.tid}|${fill.oid}`);
    const fresh = keys.filter((key) => !seen.has(key));
    keys.forEach((key) => seen.add(key));
    total += fresh.length;
    console.log(
      `  page ${page}: startTime=${startTime} -> ${fills.length} fills (${fresh.length} new), ${iso(fills[0].time)} .. ${iso(fills.at(-1).time)}, cumulative unique ${total}, order=${orderOf(fills)}`,
    );
    if (page === 2) saveFixture('userFillsByTime-trader1-second-page.json', response.text);
    if (fresh.length === 0 || fills.length < 2000) break;
    startTime = fills.at(-1).time;
  }
  const newestSeen = trader1Fills[0].time;
  console.log(
    `  newest fill seen via userFills: ${newestSeen}; reached total ${total} unique fills`,
  );
}

function collectFrames(socket, frames, startedAt) {
  socket.addEventListener('message', (event) => {
    frames.push({ at: Date.now() - startedAt, raw: String(event.data) });
  });
}

function openSocket() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(WS_URL);
    socket.addEventListener('open', () => resolve(socket), { once: true });
    socket.addEventListener('error', () => reject(new Error('ws error')), { once: true });
  });
}

function frameSummary(frames) {
  return frames.map((frame, index) => {
    let parsed;
    try {
      parsed = JSON.parse(frame.raw);
    } catch {
      return `  #${index} +${frame.at}ms (unparseable ${frame.raw.length} bytes)`;
    }
    const data = parsed.data;
    const detail =
      parsed.channel === 'userFills'
        ? `isSnapshot=${data.isSnapshot} user=${data.user} fills=${data.fills.length} fillKeys=${data.fills[0] ? Object.keys(data.fills[0]).join(',') : '-'} first=${data.fills[0]?.time} last=${data.fills.at(-1)?.time} order=${orderOf(data.fills)}`
        : String(JSON.stringify(data) ?? frame.raw).slice(0, 160);
    return `  #${index} +${frame.at}ms channel=${parsed.channel} topKeys=${Object.keys(parsed).join(',')} dataKeys=${data ? Object.keys(data).join(',') : '-'} ${detail}`;
  });
}

async function wsSection(restFills) {
  console.log('=== WebSocket ===');
  const user = WALLETS[0][1];
  const subscribe = { method: 'subscribe', subscription: { type: 'userFills', user } };
  const unsubscribe = { method: 'unsubscribe', subscription: { type: 'userFills', user } };

  // Connection A: subscribe, wait, unsubscribe, resubscribe, ping.
  const startA = Date.now();
  const framesA = [];
  const socketA = await openSocket();
  collectFrames(socketA, framesA, startA);
  socketA.send(JSON.stringify(subscribe));
  await sleep(4000);
  const afterFirstSubscribe = framesA.length;
  socketA.send(JSON.stringify(unsubscribe));
  await sleep(1500);
  const afterUnsubscribe = framesA.length;
  socketA.send(JSON.stringify(subscribe));
  await sleep(4000);
  const afterResubscribe = framesA.length;
  socketA.send(JSON.stringify({ method: 'ping' }));
  await sleep(1500);
  console.log('Connection A frames (subscribe, unsubscribe, resubscribe, ping):');
  console.log(frameSummary(framesA).join('\n'));
  console.log(
    `  frame counts: after subscribe=${afterFirstSubscribe}, after unsubscribe=${afterUnsubscribe}, after resubscribe=${afterResubscribe}, total=${framesA.length}`,
  );
  const pongFrame = framesA.slice(afterResubscribe).find((frame) => frame.raw.includes('pong'));
  console.log('  pong reply raw:', pongFrame ? pongFrame.raw : 'none seen');
  const duplicateSubscribe = framesA.length;
  socketA.send(JSON.stringify(subscribe));
  await sleep(2500);
  console.log(
    `  subscribing twice without unsubscribing: ${framesA.length - duplicateSubscribe} new frames:`,
    frameSummary(framesA.slice(duplicateSubscribe)).join(' | '),
  );
  socketA.close();

  // Connection B: brand new connection, same user.
  const startB = Date.now();
  const framesB = [];
  const socketB = await openSocket();
  collectFrames(socketB, framesB, startB);
  socketB.send(JSON.stringify(subscribe));
  await sleep(4000);
  console.log('Connection B frames (fresh connection):');
  console.log(frameSummary(framesB).join('\n'));
  socketB.close();

  // Connection C: a malformed subscription, to see how errors are reported.
  const framesC = [];
  const socketC = await openSocket();
  collectFrames(socketC, framesC, Date.now());
  socketC.send(
    JSON.stringify({
      method: 'subscribe',
      subscription: { type: 'userFills', user: 'not-an-address' },
    }),
  );
  await sleep(1500);
  console.log(
    'Connection C (malformed user) raw frames:',
    framesC.map((frame) => frame.raw.slice(0, 200)),
  );
  socketC.close();

  // Compare WS fill shape with REST fill shape and the snapshot with REST window.
  const snapshotFrame = framesA.find((frame) => frame.raw.includes('"isSnapshot":true'));
  const snapshot = snapshotFrame ? JSON.parse(snapshotFrame.raw).data : undefined;
  if (snapshot) {
    const restKeys = Object.keys(restFills[0]).sort().join(',');
    const wsKeys = Object.keys(snapshot.fills[0]).sort().join(',');
    console.log('WS fill keys === REST fill keys?', restKeys === wsKeys);
    const restKeysSet = new Set(restFills.map((fill) => `${fill.coin}|${fill.tid}|${fill.oid}`));
    const overlap = snapshot.fills.filter((fill) =>
      restKeysSet.has(`${fill.coin}|${fill.tid}|${fill.oid}`),
    ).length;
    console.log(
      `snapshot fills also in the REST top-2000 captured moments earlier: ${overlap}/${snapshot.fills.length}`,
    );
    saveFixture('ws-userFills-snapshot-frame.json', snapshotFrame.raw);
  }
  const ackFrame = framesA.find((frame) => frame.raw.includes('subscriptionResponse'));
  if (ackFrame) saveFixture('ws-subscriptionResponse-frame.json', ackFrame.raw);
  const ackIndex = framesA.findIndex((frame) => frame.raw.includes('subscriptionResponse'));
  const snapshotIndex = framesA.findIndex((frame) => frame.raw.includes('"isSnapshot":true'));
  console.log(`first connection: ack index=${ackIndex}, snapshot index=${snapshotIndex}`);
  const liveFrame = framesA.find(
    (frame) => frame.raw.includes('"channel":"userFills"') && !frame.raw.includes('isSnapshot'),
  );
  if (liveFrame) saveFixture('ws-userFills-live-frame.json', liveFrame.raw);
  if (pongFrame) saveFixture('ws-pong-frame.json', pongFrame.raw);
}

async function snapshotSizesSection(restResults) {
  console.log('=== WS snapshot per wallet (one connection, 5 subscriptions) ===');
  const frames = [];
  const socket = await openSocket();
  collectFrames(socket, frames, Date.now());
  for (const [, user] of WALLETS) {
    socket.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'userFills', user } }));
  }
  await sleep(3000);
  socket.close();
  for (const [name, user] of WALLETS) {
    const parsed = frames.map((frame) => JSON.parse(frame.raw));
    const snapshot = parsed.find(
      (message) =>
        message.channel === 'userFills' &&
        message.data.user === user &&
        message.data.isSnapshot === true,
    );
    if (!snapshot) {
      console.log(`${name}: no snapshot received`);
      continue;
    }
    const restKeys = new Set(
      restResults[name].json.map((fill) => `${fill.coin}|${fill.tid}|${fill.oid}`),
    );
    const inRest = snapshot.data.fills.filter((fill) =>
      restKeys.has(`${fill.coin}|${fill.tid}|${fill.oid}`),
    ).length;
    console.log(
      `${name}: snapshot ${describe('fills', snapshot.data.fills)}; also in REST-at-start-of-run: ${inRest}`,
    );
  }
  const ackCount = frames.filter((frame) => frame.raw.includes('subscriptionResponse')).length;
  console.log(`acks received: ${ackCount}`);
}

const restResults = await restSection();
await byTimeSection(restResults.trader1.json);
await wsSection(restResults.trader1.json);
await snapshotSizesSection(restResults);
console.log('=== rate limit events ===');
console.log(rateLimitEvents.length === 0 ? 'none' : JSON.stringify(rateLimitEvents, null, 1));
console.log('done');
