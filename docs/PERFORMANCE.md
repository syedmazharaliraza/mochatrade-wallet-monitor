# Performance measurements

Measured on 2026-12-10. Raw outputs are in `docs/perf-raw/`. Every number below is copied from those files. Values are not rounded beyond what the source gives.

Summary:

- Web first contentful paint (FCP) is about 0.8 s unthrottled and 2.5 s on a Fast 4G profile. The FCP paint is the sign-in screen, not trade data.
- On web, opening a wallet with history shows its first trade row 562 to 902 ms after the click (median 727 ms). About 99% of the median is the history request. Rendering the rows after the response takes 5.8 to 10.4 ms.
- On an Android emulator (software GPU, release build), scrolling a long trade list keeps the 99th percentile frame at 27 to 32 ms. The emulator is slower than a device, so these numbers are relative only.
- Across 200 web open/close cycles, sockets and timers stayed flat, and the JS heap grew by about 3.8 MB with the increments shrinking each 25 cycles. The increments are consistent with warm-up rather than a leak, but a longer run is needed to rule out a slow leak.

## 1. Environment

| Item | Value |
|---|---|
| Host machine | Apple M1 Pro, 16 GB RAM |
| Host OS | macOS 27.0.1 |
| Web browser | Google Chrome 158.0.8127.108, headless, driven by playwright-core |
| Android emulator | AVD `mochatrade`, Android 16 (API 36), `google_apis` arm64-v8a image, 1080x2400 at 420 dpi, 60 Hz, 4 CPU cores, 2 GB RAM |
| Android GPU | `hw.gpu.enabled=no`, software rendering |
| Web build | `npx expo export -p web`, served with `npx serve -s dist -l 5070` (production export, not dev server) |
| Web viewport | 420x900 |
| Android build | `npx expo run:android --variant release` (debug-signed release, Hermes, minified JS bundle), package `com.mochatrade.walletmonitor`, fresh app data (`pm clear`) |
| Android account | Demo user A, alerts off |
| Network, web unthrottled | Live `api.hyperliquid.xyz` over the host's home connection (the raw web output does not record the connection type) |
| Network, web Fast 4G | Chrome DevTools CDP network emulation: 150 ms latency, 1.6 Mbit/s down, 750 kbit/s up, no CPU throttle. Cache disabled and a fresh browser context per run |
| Network, Android | Emulator NAT through the host's home connection, unthrottled, live API |
| Code version | Release build including the User Timing marks in `src/core/loadMarks.ts` |
| Dates | Web runs 2026-12-10 (UTC timestamps in the JSON files, 03:21 to 03:56Z). Android scroll and typing runs 2026-12-10 09:14 to 09:15 IST |

Emulator and browser numbers are not device-representative. The Android emulator has no GPU acceleration, so frame times there are higher and more variable than on a phone.

## 2. Web first contentful paint

**Method.** `scripts/perf-web-load.mjs` opens a fresh context for each run and reads the `first-contentful-paint` entry from a `PerformanceObserver`. Five runs unthrottled and five runs with the Fast 4G CDP profile.

**Result.**

| Condition | Runs | Median (ms) | Range (ms) | All runs (ms) |
|---|---|---|---|---|
| Unthrottled | 5 | 768 | 752 to 828 | 828, 756, 752, 784, 768 |
| Fast 4G (CDP) | 5 | 2540 | 2536 to 2564 | 2536, 2536, 2564, 2544, 2540 |

The FCP paint is the sign-in screen ("Choose a demo profile"), which is the app shell and does not depend on trade data. This number therefore measures shell delivery. The trade-data measurement is in section 3.

## 3. Wallet open to first trade row

**Method.** Each run signs in, waits until no REST request has been in flight for 3 s (background lazy loads finished), clicks Trader 1 (`0xf5d81a…`, the wallet with history), and reads the app's marks with `performance.measure`. A `MutationObserver` also records when the first amount cell appears after the click.

**Mark chain.** The marks are User Timing marks set in `src/core/loadMarks.ts`. The call sites are:

| Mark | Set in | Set when |
|---|---|---|
| `wallet:open` | `src/core/session.ts` `openWallet`, first-load branch | The wallet is selected and its history has not been loaded yet. A reopened, already-loaded wallet cancels the measurement instead |
| `fetch:start` | `src/core/session.ts` `syncPass` | Just before the latest-page request, only when the address has no loaded history |
| `fetch:end` | `src/core/session.ts` `syncPass` | After the request returns a non-null page. A failed request sets no `fetch:end` |
| `ingest:end` | `src/core/session.ts` `syncPass` | After `applyLatestPage` has written the fills into the feed store |
| `firstRow:paint` | `app/(app)/wallets/[address].tsx` | When the history rows are visible and sync is no longer `loading`. The mark is set in a `requestAnimationFrame` callback followed by a zero-delay `setTimeout`, so it runs after that frame is painted |

Live batches never set these marks. A row painted before `ingest:end`, for example from the WebSocket snapshot, does not end the chain.

**Spans.**

| Span | Covers |
|---|---|
| `openToFetchStart` | `wallet:open` to `fetch:start` (selection and queueing setup) |
| `request` | `fetch:start` to `fetch:end`. This is queue wait + network + JSON parse + fill validation. It is not pure API latency |
| `ingest` | `fetch:end` to `ingest:end` (`applyLatestPage` store write) |
| `ingest → rows painted` | `ingest:end` to `firstRow:paint` (React render and commit, then the paint-timing callbacks) |
| `openToFirstRow` | `wallet:open` to `firstRow:paint`, the total |

**Result (Trader 1, 5 runs, values in ms).**

| Run | openToFetchStart | request | ingest | ingest → rows painted | openToFirstRow |
|---|---|---|---|---|---|
| 1 | 0.2 | 890.6 | 2.4 | 8.5 | 901.7 |
| 2 | 0.3 | 549.5 | 2.1 | 10.4 | 562.3 |
| 3 | 0.2 | 717.3 | 1.5 | 7.5 | 726.5 |
| 4 | 0.4 | 710.0 | 1.2 | 7.2 | 718.8 |
| 5 | 0.4 | 852.6 | 2.6 | 5.8 | 861.4 |

| Span | Median (ms) | Range (ms) |
|---|---|---|
| `request` | 717.3 | 549.5 to 890.6 |
| `ingest → rows painted` | 7.5 | 5.8 to 10.4 |
| `openToFirstRow` | 726.5 | 562.3 to 901.7 |

Snapshot rows were visible 10.2 to 15.8 ms after the open (the `MutationObserver` value in each run, median 15.0 ms). This is the first amount cell, which can come from the WebSocket snapshot before the history response. Each of the five runs had `wallet:open`, `fetch:start`, `fetch:end`, `ingest:end` and `firstRow:paint` set exactly once.

**Interpretation.** The API round trip and response handling dominate. The request span is 717.3 ms of a 726.5 ms median total (about 99%). The render after the response is 7.5 ms median. In this measurement, rendering the rows is a small part of the wait. The request span also includes queue wait in the app's request queue, so the queue is part of what a user waits for, not only the network.

## 4. Mobile scrolling and input responsiveness

**Method.** Android release build on the emulator with the Trader 1 list populated. The list held about 10k rows during live updates, as reported by the run; the raw output does not record the row count. `scripts/perf-android-gfxinfo.sh` runs each case as follows:

1. `dumpsys gfxinfo <package> reset`.
2. The gesture: `scroll` performs 20 swipes down and 20 swipes back up. `typing` types ETH, BTC, SOL, ZEC and HYPE into the symbol filter, deleting each one, with pauses.
3. `dumpsys gfxinfo` prints the frame totals and percentiles.

Three runs per mode.

**Scroll results.**

| Run | Total frames | Janky (modern) | p50 (ms) | p90 (ms) | p95 (ms) | p99 (ms) |
|---|---|---|---|---|---|---|
| 1 | 1049 | 5 (0.48%) | 21 | 25 | 27 | 32 |
| 2 | 1048 | 1 (0.10%) | 21 | 23 | 25 | 28 |
| 3 | 1047 | 1 (0.10%) | 20 | 23 | 24 | 27 |

**Typing results (filter typed during updates).**

| Run | Total frames | Janky (modern) | p50 (ms) | p90 (ms) | p95 (ms) | p99 (ms) | High input latency | Frame deadline missed |
|---|---|---|---|---|---|---|---|---|
| 1 | 79 | 37 (46.84%) | 17 | 20 | 32 | 34 | 44 | 37 |
| 2 | 82 | 39 (47.56%) | 17 | 19 | 19 | 32 | 42 | 39 |
| 3 | 79 | 36 (45.57%) | 17 | 19 | 20 | 34 | 43 | 36 |

**Stock Settings baseline.** Three runs of the stock Android Settings app, same device and build conditions:

| Run | Total frames | Janky (modern) | p50 (ms) | p90 (ms) | p95 (ms) | p99 (ms) |
|---|---|---|---|---|---|---|
| 1 | 318 | 1 (0.31%) | 20 | 23 | 24 | 26 |
| 2 | 319 | 0 (0.00%) | 17 | 18 | 19 | 21 |
| 3 | 315 | 1 (0.32%) | 17 | 18 | 18 | 21 |

The raw file does not record how the Settings gestures were performed. The gfxinfo script has no Settings mode, so the baseline method is not documented.

**Reading the results.**

- Scroll: the list's p50 is 20 to 21 ms and p99 is 27 to 32 ms, against 17 to 20 ms and 21 to 26 ms for Settings. The list is slower than Settings on this emulator, but the janky rate is 0.1 to 0.5%.
- Typing: the p50 is 17 ms and the p99 is 32 to 34 ms. The modern janky rate is 45.6 to 47.6%. These frames are dominated by the software GPU and the emulator, so the rate is not a device result.

These are relative numbers for comparing screens on the same emulator. They are not device-representative and do not establish a frame budget.

## 5. Resource use

### 5.1 Open/close cycles on web

**Method.** `scripts/perf-web-resources.mjs` (30 cycles by default, `CYCLES` env) and `scripts/perf-web-heap.mjs` (200 cycles) open and close a wallet repeatedly. A script wrapper counts WebSockets, `setInterval`/`setTimeout` calls, and `fetch` responses. The heap script runs a garbage collection before each sample and takes two heap snapshots, after cycle 50 and after the last cycle, and compares them by constructor.

**Before and after.**

| Run | Cycles | JS heap before to after (MB) | Event listeners before to after | Open sockets | Sockets created | Active intervals | Pending timeouts before to after | DOM nodes before to after |
|---|---|---|---|---|---|---|---|---|
| Resource check | 30 | 6.98 to 9.72 | 215 to 220 | 1 to 1 | 1 | 2 to 2 | 2 to 1 | 76 to 76 |
| Resource check | 60 | 6.95 to 10.37 | 215 to 220 | 1 to 1 | 1 | 2 to 2 | 1 to 1 | 76 to 76 |
| Heap check | 200 | 6.96 to 10.77 | 215 to 220 | 1 to 1 | not recorded | 2 to 2 | 1 to 1 | 124 to 124 (`Nodes` metric) |

The heap check's node count uses the CDP `Nodes` metric, while the resource check uses a DOM count, so the 124 and 76 values are not comparable.

**Heap trend, 200-cycle run.** Heap after GC, MB, sampled every 25 cycles:

| Cycle | 0 | 25 | 50 | 75 | 100 | 125 | 150 | 175 | 200 |
|---|---|---|---|---|---|---|---|---|---|
| JS heap used (MB) | 6.96 | 9.56 | 10.04 | 10.31 | 10.45 | 10.52 | 10.66 | 10.73 | 10.77 |
| Change over the interval (MB) | | +2.60 | +0.48 | +0.27 | +0.14 | +0.07 | +0.14 | +0.07 | +0.04 |

Listeners rose from 215 to 220 between cycle 0 and cycle 25 and then stayed at 220. Sockets, intervals and DOM nodes did not change across the run.

**Snapshot comparison (cycle 50 to cycle 200).** The increase by node type, in bytes: code +665,036, native +303,016, string +22,376, array +6,648, object +5,864, number +4,836, concatenated string +220, closure −132, and no change for synthetic, symbol, regexp and sliced string. The largest constructor entry is `object:Object` at +107 objects and +5,656 bytes. The other listed constructors are generic arrays, closures and V8 scope objects. No feed or fill record type appears in the listed entries. The growth is consistent with compiled code and native allocation during warm-up, with no growth in feed or fill data. The heap increments decay from +2.60 MB in the first 25 cycles to +0.04 MB over the last 25. This is consistent with bounded warm-up. A longer run would be needed to rule out a slow leak.

The 30-cycle file also has a virtualization probe with a non-zero `scrollTop` at its "top" step. That probe is not used in this document.

### 5.2 FlashList on web (virtualization)

**Method.** The 60-cycle resource run scrolls the Trader 1 list from top to bottom and back, and records the DOM count at each step.

| Item | Value |
|---|---|
| Unique fills fetched over REST | 8,714 |
| Scroller height | 317,820 px (client height 836 px) |
| DOM nodes in the list, every probe | 303 |
| Visible text blocks | 53 to 67 |
| `blankWhileScrolling` | `false` at every scroll step |

Probes ran at the top, at scroll steps 0 to 360, at the bottom after 1 s settle, and back at the top after 1 s settle. The DOM count stayed at 303 across all 13 probes. The list is virtualized on web: the DOM does not grow with the 8,714 fills.

`FlashList` v2 is used on web as well as native. Its web rendering was also checked with a headless render of 2,000 rows, which rendered 44 rows into the DOM.

## 6. How to reproduce

### Prerequisites

- Node and npm, with the project's dependencies installed (`npm ci`).
- Google Chrome installed at `/Applications/Google Chrome.app`.
- `playwright-core` is not a project dependency. Install it outside the repo and point `PLAYWRIGHT_CORE_DIR` at the directory that contains its `node_modules`:

```bash
mkdir -p "$HOME/perf-tools" && cd "$HOME/perf-tools" && npm init -y >/dev/null && npm i playwright-core
```

Use a directory outside the repository. The scripts import `playwright-core` from `PLAYWRIGHT_CORE_DIR`.

### Web build and server

Use ports other than 5060 and 5061, which Chrome blocks (`ERR_UNSAFE_PORT`).

```bash
cd /path/to/mochatrade-wallet-monitor
npx expo export -p web
npx serve -s dist -l 5070
```

### Scripts

Run each script in a second terminal while the server is up. The base URL defaults to `http://localhost:5070`.

```bash
# FCP (unthrottled and Fast 4G) and wallet open to first trade row. Argument: runs per condition.
PLAYWRIGHT_CORE_DIR="$HOME/perf-tools" node scripts/perf-web-load.mjs http://localhost:5070 5

# Open/close resource check and FlashList virtualization. CYCLES defaults to 30.
PLAYWRIGHT_CORE_DIR="$HOME/perf-tools" CYCLES=60 node scripts/perf-web-resources.mjs http://localhost:5070

# Long heap check with snapshots. CYCLES defaults to 200.
PLAYWRIGHT_CORE_DIR="$HOME/perf-tools" CYCLES=200 node scripts/perf-web-heap.mjs http://localhost:5070
```

Each script prints one JSON document to stdout. Redirect it to a file to keep it.

### Android

```bash
npx expo run:android --variant release
```

Sign in as Demo user A and open the Trader 1 trade list, then run the scripts with the list on screen:

```bash
OUT="$HOME/perf-tools/gfxinfo-scroll.txt" scripts/perf-android-gfxinfo.sh scroll 3
OUT="$HOME/perf-tools/gfxinfo-typing.txt" scripts/perf-android-gfxinfo.sh typing 3
```

`adb` is taken from `$ANDROID_HOME/platform-tools` (default `$HOME/Library/Android/sdk`). The default `OUT` is under `/tmp`, so set `OUT` to a path you control.

## 7. Not measured

- iOS: no Instruments or frame-timing run. An iOS development build was launched, but no performance measurement was taken on iOS.
- Physical devices: none used. All Android numbers are from an emulator with a software GPU.
- Web throttling beyond Fast 4G: no CPU throttling was applied. Only the Fast 4G profile was measured. The resource and heap runs were unthrottled.
- Other wallets: only Trader 1 was measured for the open/first-row timing and the scroll test. Wallets with more or fewer fills were not measured.
- Live update rate: the Android scroll test ran during live updates, but the update rate was not recorded in the raw output.
- Settings baseline method: the Settings gesture was not recorded in the sources, so the baseline is not reproducible from this document.
- Frame budgets, targets, and device-class comparisons: none. The sources make only relative comparisons.
- Anything not listed in `docs/perf-raw/` is not part of these results.
