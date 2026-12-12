# Mochatrade | Live Hyperliquid Wallet Monitor

**Real-time wallet activity, recoverable trade history and configurable alerts.**

![Web](https://img.shields.io/badge/Web-supported-2563eb) ![iOS](https://img.shields.io/badge/iOS-supported-64748b) ![Android](https://img.shields.io/badge/Android-supported-16a34a) ![Expo](https://img.shields.io/badge/Expo-SDK%2058-111827) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)

Founding Frontend Engineer take-home assignment · Syed Mazhar Ali Raza

[Quick start](#quick-start) · [Try the app](#try-the-app) · [Architecture](#architecture) · [Testing](#testing) · [Performance](#performance) · [Known limitations](#known-limitations)

---

## Overview

A single Expo / React Native application for web, iOS and Android that monitors up to five configured Hyperliquid wallets using public REST and WebSocket APIs directly. No backend, credentials, wallet connection, signing or trading is involved.

| Capability | Behaviour |
| --- | --- |
| Watchlist | Latest available fill, wallet label/address and connection health |
| Trade activity | Newest-first fills, symbol and side filters, paginated history, virtualized list |
| Live updates | Automatic updates, scroll preservation and new-trades indicator |
| Recovery | Reconnect, merge overlapping history and snapshots, expose unresolved gaps |
| Alerts | Per-wallet USD threshold, foreground alerts, inbox, unread count and persistent checkpoints |
| Profiles | Two local demo identities, isolated alert state, sign-out and session reset |
| Mobile | Background/resume, connectivity recovery and external wallet links |

Scope: original-venue USDC perpetual fills only. Notional is execution price × quantity in USD; buy/sell is the execution side, not necessarily opening a long/short.

## Quick start

### 1. Install

Prerequisites: Git, Node.js and npm (development environment used Node 24.14 and npm 11.9), and internet access to Hyperliquid. Android requires Android Studio/SDK, an emulator or connected device, and JDK 17. iOS requires macOS, Xcode, an installed simulator runtime and CocoaPods.

```bash
git clone https://github.com/syedmazharaliraza/mochatrade-wallet-monitor.git
cd mochatrade-wallet-monitor
npm ci
bash scripts/check-env.sh
```

No API keys, app-specific environment variables or paid developer accounts are required. Configure native SDK environment variables if necessary. Native project folders are generated locally by Expo.

### 2. Run on your platform

| Platform | Command | Notes |
| --- | --- | --- |
| Web | `npm run web` | Open the URL printed by Expo |
| Android | `npm run android` | Boot an Android emulator or connect a test device first |
| iOS | `npm run ios` | Select an installed iOS simulator on a Mac |

For an optimized web build (including direct route loads and refresh):

```bash
npx expo export -p web
npx serve -s dist -l 5070
```

Open http://localhost:5070. For Android release profiling, run `npx expo run:android --variant release`.

### 3. Configure wallets

Edit [src/config/wallets.ts](src/config/wallets.ts), the single source of truth for the watchlist. The five assignment wallets are preconfigured. Replace any entry with a real address and label, keeping one to five unique valid addresses. Restart/rebuild the app after changing configuration.

## Try the app

1. Select **Demo user A** or **Demo user B**. No password is required.
2. Open Trader 1 to view live activity. Filter by symbol or side, scroll through older fills and use the new-trades indicator to return to the top.
3. Enable an alert with a low positive threshold (e.g. USD 1) and wait for a qualifying live fill. Open the banner or inbox entry to navigate to its wallet. Historical fills do not generate alerts.
4. Switch profiles in Settings and confirm that the alert settings and inbox are separate.
5. Disconnect the network or background the app, then return and observe reconnection and catch-up status.

Live activity depends on the actual wallets and API availability. Quiet periods are normal.

### External links

Example web route: `http://localhost:5070/wallets/0xf5d81a135f756ca16544e53c20fc20643ec3ad53`

Native scheme: `walletdemo://wallets/<address>`

With the app installed and simulator/emulator running:

```bash
bash scripts/deeplink.sh 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 android
bash scripts/deeplink.sh 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 ios
```

Try a cold start, a backgrounded app, an already-open screen and a signed-out session. Signed-out links retain the destination until profile selection; cancel discards it. Unknown or malformed destinations show an error rather than navigating externally.

## Architecture

```mermaid
flowchart TD
    REST["Hyperliquid REST /info"] --> H["History queue + recovery"]
    WS["Hyperliquid WebSocket"] --> S["Socket / live batches"]
    H --> V["Validate + scope fills"]
    S --> V
    V --> C["Session controller"]
    C --> F["Per-wallet feed store"]
    C --> A["Foreground alert decision"]
    A --> P["Profile-scoped AsyncStorage"]
    F --> UI["Expo Router + FlashList"]
    A --> UI
```

| Area | Implementation |
| --- | --- |
| UI and routing | Expo Router, React Native, React Native Web, FlashList v2 |
| State | Zustand stores with explicit ownership and selectors |
| Transport | One WebSocket per active session; shared REST queue |
| Persistence | Versioned AsyncStorage records, serialized writes per key |
| Testing | Jest, captured API fixtures, fake HTTP and WebSocket transports |

### Engineering decisions

- **Correctness:** merge REST history, subscription snapshots and live fills using the actual fill identity `coin + tid + oid`, stable newest-first ordering and covered time windows. Unrecoverable gaps remain visible.
- **Recovery:** reconnect with backoff, recover missing ranges using forward REST pagination, and keep connection health separate from last-trade time. A shared queue prioritizes user requests and enforces a conservative request budget.
- **Responsiveness:** batch live updates over 120 ms, virtualize rows, retain bounded history and buffer new rows while the reader is scrolled away from the top.
- **Alerts:** evaluate only eligible foreground live fills after rule activation. Save rule, alert inbox and a bounded key/time checkpoint together per profile and wallet.
- **Lifecycle and security:** pause sockets, timers and requests on background; resume with history recovery. Validate API payloads, thresholds and links. Session epochs and selection guards prevent late asynchronous work from restoring previous state.

Detailed module map, data flow, state ownership and edge cases: [Architecture](docs/ARCHITECTURE.md). API observations and assumptions: [API notes](docs/API_NOTES.md).

## Testing

```bash
npm run check
```

This runs TypeScript checks, ESLint, Prettier checks and Jest. Individual commands: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test -- --runInBand`.

The development handover recorded **413 passing tests across 13 suites** on December 10, 2026, including a clean-clone check of the development tree. These are recorded results, not a new test execution against this published snapshot.

| Platform | Development verification |
| --- | --- |
| Web | Production export, live watchlist/feed, filters, alert persistence, direct routes and refresh, browser navigation, hidden-tab lifecycle and final banner/scroll regression checks |
| Android | Debug and release builds on Pixel 7 API 36 AVD; live activity, filters, alerts, keyboard/back, profile reset, airplane mode, background/resume, relaunch persistence and external links |
| iOS | Debug and release builds on iPhone 18 Pro simulator; live activity, filters, scroll indicator, alerts/inbox, profile reset, resume, external links and Settings/Inbox safe-area fix verified with Maestro |

Android final release cold-link recheck: 12/12 plus one after session reset. iOS release cold-link run: 8/8. Earlier intermittent cold-start failures remain a known risk (see below).

Automated suites cover configuration, fill parsing, deduplication, history/gaps, transport, session lifecycle and isolation, alerts, persistence and deep-link validation. Platform testing was on emulators/simulators, not physical devices.

## Performance

Recorded December 10, 2026, on an Apple M1 Pro (16 GB), using a production web export and an Android release build with live Hyperliquid data.

| Measurement | Recorded result |
| --- | --- |
| Web FCP, unthrottled | 768 ms median |
| Web FCP, Fast 4G emulation | 2,540 ms median |
| Wallet open to first history row | 726.5 ms median |
| Request/queue/parse component | 717.3 ms median |
| Ingest to row paint | 7.5 ms median |
| Android scrolling, p99 frame time | 27–32 ms |
| Android filter typing, p99 frame time | 32–34 ms |
| Web virtualization | 8,714 fetched fills; 303 list DOM nodes across scroll probes |
| 200 web open/close cycles | 1 socket, 2 intervals, unchanged DOM node count |

FCP measures the sign-in shell, not loaded trade data. The wallet-load measurement includes queueing and response parsing, not just network latency. Android used software GPU rendering on an emulator; typing showed 45.6–47.6% janky frames, so physical-device profiling is still needed. Web heap increased from 6.96 MB to 10.77 MB with diminishing increments; consistent with warm-up, but not proof that no slow leak exists.

[Full methodology, environment, reproduction commands and caveats](docs/PERFORMANCE.md) · [Raw measurements](docs/perf-raw/)

## Known limitations

- Intermittent cold-start link routing was observed earlier; subsequent release checks passed but the underlying cause was not conclusively established.
- iOS threshold input focus can scroll the alert switch beneath the header. iOS older-history loading and rule persistence after relaunch were not fully verified.
- Android final-round banner/footer overlap, refocus while scrolled and same-wallet banner navigation were not reverified on Android after the fixes (web checks passed).
- Replacement wallet addresses and a zero-fill wallet have not been exercised end to end; configuration validation is unit-tested.
- No iOS performance profiling or physical-device verification. Android measurements are emulator-specific.
- History is bounded by upstream API limits and the local retention budget. Reopening a wallet can fetch history again; an unresolved gap is surfaced rather than silently marked synchronized.
- The checkpoint retains at most 500 keys; extreme same-millisecond pruning can suppress an otherwise eligible alert. Thresholds are capped at USD 1 trillion. Alerts use the device clock.
- Demo profiles are local state isolation, not production authentication. No background alerts, push notifications, cross-device synchronization or crash-proof delivery.

## Repository guide

| Path | Purpose |
| --- | --- |
| [app/](app/) | Screens, profile gate and navigation |
| [src/config/](src/config/) | Wallets and demo profiles |
| [src/core/](src/core/) | Transport, history, feeds, session, alerts and links |
| [src/storage/](src/storage/) | Persistent records and serialized writes |
| [src/ui/](src/ui/) | Presentational components |
| [test/](test/) | Fixtures and test transports |
| [scripts/](scripts/) | Environment, API, deep-link and profiling utilities |
| [docs/](docs/) | Architecture, API observations and performance evidence |

---

Public data source: [Hyperliquid API documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api).
