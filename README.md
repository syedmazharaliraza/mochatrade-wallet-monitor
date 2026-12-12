<div align="center">

# Mochatrade · Live Hyperliquid Wallet Monitor

**Watch up to five Hyperliquid wallets trade in real time, on web, iOS and Android, from one Expo codebase.**

![Web](https://img.shields.io/badge/Web-supported-2563eb?style=flat-square)
![iOS](https://img.shields.io/badge/iOS-supported-64748b?style=flat-square&logo=apple&logoColor=white)
![Android](https://img.shields.io/badge/Android-supported-16a34a?style=flat-square&logo=android&logoColor=white)
![Expo](https://img.shields.io/badge/Expo-SDK%2058-111827?style=flat-square&logo=expo&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/tests-413%20passing-16a34a?style=flat-square&logo=jest&logoColor=white)

Founding Frontend Engineer take-home assignment · Syed Mazhar Ali Raza

[Demo](#demo) · [Features](#features) · [Quick start](#quick-start) · [Screenshots](#screenshots) · [Architecture](#architecture) · [Performance](#performance)

</div>

---

## Demo

<table align="center">
  <tr>
    <th>Web</th>
    <th>Android</th>
    <th>iOS</th>
  </tr>
  <tr>
    <td><img src="docs/images/web-demo.gif" width="250" alt="Web: live watchlist, opening a wallet, new fills streaming in and an alert banner"></td>
    <td><img src="docs/images/android-demo.gif" width="250" alt="Android: live watchlist, wallet feed with the new-trades pill, then the alert inbox"></td>
    <td><img src="docs/images/ios-demo.gif" width="250" alt="iOS: a deep link opens Trader 1 and live fills arrive at the top of the feed"></td>
  </tr>
</table>

<p align="center"><sub>Real recordings against the live Hyperliquid API. No mocked data.</sub></p>

## Features

<table>
  <tr>
    <td width="33%" valign="top"><b>⚡ Live watchlist</b><br><sub>Latest fill, address and connection health for every wallet, updated over one WebSocket.</sub></td>
    <td width="33%" valign="top"><b>📜 Trade feed</b><br><sub>Newest-first fills, symbol and buy/sell filters, older-history paging, virtualized with FlashList.</sub></td>
    <td width="33%" valign="top"><b>🔁 Recovery</b><br><sub>Reconnects with backoff, back-fills missed ranges over REST, and shows any gap it can't close.</sub></td>
  </tr>
  <tr>
    <td valign="top"><b>🔔 Alerts</b><br><sub>Per-wallet USD threshold, in-app banner, inbox with unread count, and a duplicate-proof checkpoint.</sub></td>
    <td valign="top"><b>👥 Profiles</b><br><sub>Two local demo users with isolated alert state, sign-out and session reset.</sub></td>
    <td valign="top"><b>🔗 Deep links</b><br><sub><code>walletdemo://wallets/&lt;address&gt;</code> works cold, warm and signed out, on every platform.</sub></td>
  </tr>
</table>

> [!NOTE]
> Public, read-only data only: the app talks directly to Hyperliquid's REST and WebSocket APIs. There is no backend, no keys, no wallet connection and no trading.

## Quick start

```bash
git clone https://github.com/syedmazharaliraza/mochatrade-wallet-monitor.git
cd mochatrade-wallet-monitor
npm ci
```

| Platform | Command | You need |
| --- | --- | --- |
| 🌐 Web | `npm run web` | Node 24 + npm 11 |
| 🤖 Android | `npm run android` | Android SDK, JDK 17, an emulator or device |
| 🍎 iOS | `npm run ios` | macOS, Xcode, a simulator runtime, CocoaPods |

Production web build, including direct route loads and refresh:

```bash
npx expo export -p web && npx serve -s dist -l 5070   # then open http://localhost:5070
```

<details>
<summary><b>Configure wallets</b></summary>

<br>

Edit [`src/config/wallets.ts`](src/config/wallets.ts), the single source of truth for the watchlist. Keep one to five unique, valid `0x` addresses with a label each, then restart the app. Any invalid entry shows a configuration error screen that lists every problem. `bash scripts/check-env.sh` reports your toolchain status.

</details>

<details>
<summary><b>Try it in 60 seconds</b></summary>

<br>

1. Pick **Demo user A** or **Demo user B**. No password is needed.
2. Open **Trader 1**. Filter by symbol or side, scroll into older fills, and tap the **new trades ↑** pill to jump back to the top.
3. Turn on an alert with a low threshold (e.g. `1`) and wait for a live fill. A banner appears and the inbox fills up. Historical fills never alert.
4. Switch profiles in **Settings**. Alert rules and the inbox are separate per profile.
5. Go offline or background the app, then come back and watch it reconnect and catch up.

Quiet periods are normal: activity depends on the real wallets.

</details>

<details>
<summary><b>Deep links</b></summary>

<br>

| Where | Link |
| --- | --- |
| Web | `http://localhost:5070/wallets/0xf5d81a135f756ca16544e53c20fc20643ec3ad53` |
| Native | `walletdemo://wallets/<address>` |

```bash
bash scripts/deeplink.sh 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 android   # or ios
```

A link opened while signed out waits until a profile is picked; Cancel discards it. Unknown or malformed links show an error screen and never navigate externally.

</details>

## Screenshots

<table align="center">
  <tr>
    <td align="center"><img src="docs/images/web-signin.jpg" width="190" alt="Web sign-in screen with the two demo profiles"></td>
    <td align="center"><img src="docs/images/web-wallet-feed.jpg" width="190" alt="Web wallet feed with alert settings, filters and fills"></td>
    <td align="center"><img src="docs/images/web-alert-banner.jpg" width="190" alt="Web wallet feed with an alert banner at the bottom"></td>
    <td align="center"><img src="docs/images/web-inbox.jpg" width="190" alt="Web alert inbox with unread alerts"></td>
  </tr>
  <tr>
    <td align="center"><sub>Web · Sign in</sub></td>
    <td align="center"><sub>Web · Wallet feed</sub></td>
    <td align="center"><sub>Web · Alert banner</sub></td>
    <td align="center"><sub>Web · Inbox</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/android-watchlist.jpg" width="190" alt="Android watchlist with five live wallets"></td>
    <td align="center"><img src="docs/images/android-wallet-feed.jpg" width="190" alt="Android wallet feed with alert settings, filters and fills"></td>
    <td align="center"><img src="docs/images/android-alert-banner.jpg" width="190" alt="Android watchlist with an in-app alert banner at the bottom"></td>
    <td align="center"><img src="docs/images/android-inbox.jpg" width="190" alt="Android alert inbox"></td>
  </tr>
  <tr>
    <td align="center"><sub>Android · Watchlist</sub></td>
    <td align="center"><sub>Android · Wallet feed</sub></td>
    <td align="center"><sub>Android · Alert banner</sub></td>
    <td align="center"><sub>Android · Inbox</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/ios-watchlist.jpg" width="190" alt="iOS watchlist with five live wallets"></td>
    <td align="center"><img src="docs/images/ios-wallet-feed.jpg" width="190" alt="iOS wallet feed with the new-trades pill"></td>
    <td align="center" colspan="2"><img src="docs/images/web-settings.jpg" width="190" alt="Web settings screen with profile switching and session reset"></td>
  </tr>
  <tr>
    <td align="center"><sub>iOS · Watchlist</sub></td>
    <td align="center"><sub>iOS · Wallet feed</sub></td>
    <td align="center" colspan="2"><sub>Web · Settings</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/web-desktop-feed.jpg" width="800" alt="Desktop web layout of a wallet feed with a $25,000 alert rule and the Buy filter active"><br>
  <sub>The same app on a desktop browser</sub>
</p>

## Architecture

```mermaid
flowchart LR
    REST["Hyperliquid REST /info"] --> H["History queue<br/>+ recovery"]
    WS["Hyperliquid WebSocket"] --> S["Socket<br/>120 ms live batches"]
    H --> V["Validate + scope fills"]
    S --> V
    V --> C["Session controller"]
    C --> F["Per-wallet feed store"]
    C --> A["Alert decision"]
    A --> P[("Profile-scoped<br/>AsyncStorage")]
    F --> UI["Expo Router + FlashList"]
    A --> UI
```

**Stack:** Expo Router · React Native + React Native Web · FlashList v2 · Zustand · AsyncStorage · Jest

<details>
<summary><b>Key engineering decisions</b></summary>

<br>

- **Correctness.** REST history, socket snapshots and live fills merge on the real fill identity `coin + tid + oid`, with stable newest-first ordering and covered time windows. Gaps that can't be recovered stay visible.
- **Recovery.** Reconnect with backoff, recover missing ranges with forward REST paging, and track connection health separately from last-trade time. A shared queue puts user requests first and keeps to a conservative request budget.
- **Responsiveness.** Live updates are batched every 120 ms, rows are virtualized, history is bounded, and new rows are buffered while the reader is scrolled away from the top.
- **Alerts.** Only foreground live fills that arrive after a rule is enabled can alert. The rule, inbox and a bounded key/time checkpoint are saved together per profile and wallet.
- **Lifecycle and safety.** Sockets, timers and requests pause in the background and resume with a history catch-up. API payloads, thresholds and links are validated. Session epochs and selection guards stop late async work from restoring stale state.

Module map, data flow, state ownership and edge cases: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · API observations: [docs/API_NOTES.md](docs/API_NOTES.md)

</details>

## Testing

```bash
npm run check   # typecheck + ESLint + Prettier + Jest
```

**413 tests across 13 suites**, driven by real API responses captured in [`test/fixtures/`](test/fixtures/) and fake HTTP/WebSocket transports. They cover config validation, fill parsing, dedup and merge, history gaps, transport, session lifecycle and isolation, alerts, persistence and deep-link parsing.

<details>
<summary><b>Platform coverage</b></summary>

<br>

| Platform | Checked on |
| --- | --- |
| 🌐 Web | Production export in Chrome: live feed, filters, alert persistence, direct routes and refresh, back/forward, hidden-tab lifecycle |
| 🤖 Android | Debug and release builds on a Pixel 7 (API 36) emulator: alerts, keyboard and back, profile reset, airplane mode, background/resume, deep links |
| 🍎 iOS | Debug and release builds on the iPhone 18 Pro simulator: live feed, filters, alerts and inbox, profile reset, resume, deep links |

Emulators and simulators only. No physical devices yet.

</details>

## Performance

| Metric | Result |
| --- | --- |
| Web first contentful paint (unthrottled / Fast 4G) | **768 ms** / **2,540 ms** median |
| Wallet open → first history row | **726.5 ms** median |
| Live ingest → row paint | **7.5 ms** median |
| Android scroll, p99 frame time | **27–32 ms** |
| Web virtualization | 8,714 fills → ~300 list DOM nodes |
| 200 web open/close cycles | 1 socket, 2 intervals, flat DOM node count |

<details>
<summary><b>Method and caveats</b></summary>

<br>

Measured on an Apple M1 Pro (16 GB) with a production web export and an Android release build on live data. FCP measures the sign-in shell, not loaded trades. Wallet-open time includes queueing and parsing, not just the network. Android used software GPU rendering on an emulator, and filter typing showed 45.6–47.6% janky frames, so physical-device profiling is still needed. Web heap grew from 6.96 MB to 10.77 MB with shrinking increments, which looks like warm-up but doesn't rule out a slow leak.

Full method and reproduction steps: [docs/PERFORMANCE.md](docs/PERFORMANCE.md) · Raw data: [docs/perf-raw/](docs/perf-raw/)

</details>

<details>
<summary><b>Known limitations</b></summary>

<br>

- Scope is original-venue USDC perpetual fills only. Notional is price × size in USD; buy/sell is the execution side.
- An intermittent cold-start deep-link miss was seen on an early build. Later release checks passed, but the root cause wasn't pinned down.
- On iOS, focusing the threshold input can scroll the alert switch under the header. Older-history paging on iOS isn't fully checked.
- The alert checkpoint keeps at most 500 keys, so extreme same-millisecond pruning could suppress an eligible alert. Thresholds cap at USD 1 trillion, and alerts use the device clock.
- Reopening a wallet can refetch history, which keeps memory bounded.
- Demo profiles isolate local state; they aren't real authentication. There are no push notifications or cross-device sync.

</details>

## Repository guide

| Path | What's inside |
| --- | --- |
| [`app/`](app/) | Screens, profile gate and navigation |
| [`src/core/`](src/core/) | Transport, history, feeds, session, alerts, deep links |
| [`src/config/`](src/config/) | Wallets and demo profiles |
| [`src/storage/`](src/storage/) | Persistent records and serialized writes |
| [`src/ui/`](src/ui/) | Presentational components |
| [`test/`](test/) | API fixtures and fake transports |
| [`scripts/`](scripts/) | Environment, API, deep-link and profiling utilities |
| [`docs/`](docs/) | Architecture, API notes and performance evidence |

---

<p align="center"><sub>Data from the public <a href="https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api">Hyperliquid API</a>.</sub></p>
