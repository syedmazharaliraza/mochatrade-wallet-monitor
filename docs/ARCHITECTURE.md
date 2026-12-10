# Architecture

This document describes the code in this repository. Source files are cited by path, not by line number.

## Module map

| Path | Responsibility |
|---|---|
| `app/_layout.tsx` | Root layout. Builds the wallet config error screen or the session, owns the module-scope request queue, wires AppState and NetInfo to the session lifecycle. |
| `app/(app)/_layout.tsx` | Auth gate for the signed-in stack. Saves a wallet link opened while signed out, redirects to sign-in, sets the back anchor to `index`. |
| `app/sign-in.tsx` | Profile picker. Resumes a pending wallet link after sign-in (`withAnchor`). |
| `app/(app)/index.tsx` | Watchlist: one row per configured wallet. |
| `app/(app)/wallets/[address].tsx` | Wallet screen: feed, filters, pending pill, load older, gaps, alert settings. Focus-driven selection. Records the `firstRow:paint` mark. |
| `app/(app)/inbox.tsx`, `app/(app)/settings.tsx` | Alert inbox and session settings. |
| `app/+native-intent.tsx` | Rewrites every incoming system URL to an internal route or `/link-not-found`. |
| `app/+not-found.tsx` | Shown for unmatched routes ("This link isn't valid"). |
| `src/config/wallets.ts` | The single editable wallet list and its validation (`validateWalletConfig`). |
| `src/config/profiles.ts` | The two local demo profiles. |
| `src/core/fills.ts` | `parseFill` / `parseFills` guards, `fillKey`, `isFirstDexPerp`, page limits (2000 history, 30 snapshot). |
| `src/core/feed.ts` | Per-wallet feed store: fills, pending buffer, rows, covered windows, gaps, possible-loss marks, sync and older status. |
| `src/core/history.ts` | REST `userFills` and forward paging (`fetchRangeForward`), and the request queue with its weight budget and backoff. |
| `src/core/socket.ts` | One WebSocket: subscribe, ping, liveness, reconnect backoff, 120 ms live batching, pause and resume. |
| `src/core/alerts.ts` | Pure `decide()` and checkpoint pruning. `parseThreshold` for rule input. |
| `src/core/session.ts` | `createSession`: the scope that owns the socket, feed stores, selection, sync passes, timers, abort controller and epoch. |
| `src/core/deepLink.ts` | `parseWalletLink` and the pending-destination store. |
| `src/core/loadMarks.ts` | User Timing marks for the first wallet load. |
| `src/storage/store.ts` | Versioned AsyncStorage keys, record parsing, the per-key serialized write queue, active profile key. |
| `src/ui/*` | Presentational components (`FillRow`, `FilterBar`, `GapNotice`, `AlertBanner`, `AlertSettings`, `OlderFooter`, `WalletRow`, `WalletStatus`, `Notice`) and text helpers (`statusText.ts`, `colors.ts`). |
| `test/` | `FakeInfoApi`, `FakeWebSocket`, `fixtures.ts`, and `test/fixtures/*.json` (raw API responses). |
| `src/**/*.test.ts` | Unit and session tests, named after behaviour. |
| `scripts/` | `api-spike.mjs` (captures API fixtures), `check-env.sh`, `deeplink.sh`, and the `perf-*` measurement scripts. |


## State ownership

Each piece of state has one owner. Components read through selectors and never own streaming data.

| State | Owner | Written by | Read by |
|---|---|---|---|
| Auth status and profile | `authStore` (`session.ts`) | `restoreAuth`, `signIn`, `signOut` | `(app)/_layout`, sign-in, settings |
| Pending wallet link | `pendingLinkStore` (`deepLink.ts`) | `setPendingHref`, `clearPendingHref` | sign-in screen |
| Per-wallet feed | One `FeedStore` per configured wallet, in `session.feedStores` | Session, through `feed.ingest` and the feed actions | `useWalletFeed` selectors |
| Connection status and last error | `connectionStore` (session) | Socket callbacks | `useConnectionStatus`, `useConnectionError` |
| Alert records (rule, checkpoint, alerts) | `recordsStore` (session), mirrored to AsyncStorage | `evaluateLiveFills`, rule edits, `markAlertRead`; loaded once by `start` | Inbox, wallet screen, `useUnreadAlertCount` |
| Alert banner | `bannerStore` (session), 5 s timer | `showBanner`, `dismissBanner` | `AlertBanner` |
| Filters | `filtersStore` (session) | `setWalletFilters` | `useWalletFilters` |
| Clock for relative times | `clockStore` (session), 15 s interval | Session timer | `useNow` |
| Selected wallet, its abort controller and retry timer | `selection` (session) | `openWallet`, `closeSelection`, `pause`, `resume` | Session only |
| Open WebSocket | `socket` (session, one per session) | `connect`, `pause`, `resume`, `dispose` | Session only |
| REST request queue and weight budget | Module-scope queue in `app/_layout.tsx`, shared by all sessions | `queue.post` | Session via `fetchLatest` / `fetchRangeForward` |
| Stored alert records | AsyncStorage, one key per profile and wallet | Serialized write queue in `store.ts` | Loaded by `loadRecords` before subscribing |
| Active profile id | AsyncStorage key `mochatrade:v1:active-profile` | `saveActiveProfileId`, `clearActiveProfileId` | `restoreAuth` |
| Load timing marks | Module state in `loadMarks.ts` | Session and wallet screen | `performance` entries (measurement scripts only) |

Session state is discarded with its scope. The epoch (`session.ts`) is incremented by `dispose()`, and every async continuation checks it before writing state.

## Data flow

### Open a wallet: history fetch, merge, render

```
wallet screen focus
  -> session.openWallet(address)
       selection = { address, controller, retry timer, ... }
       if history not loaded: markLoad('wallet:open')
  -> syncPass(selection)
       setSyncStatus('loading'); markLoad('fetch:start')
  -> fetchLatest -> fetchUserFills (history.ts)
       request queue.post({type:'userFills', user}, 'user', signal)
         -> POST https://api.hyperliquid.xyz/info
  -> parseFills (fills.ts)  raw fields kept; invalid and out-of-scope fills dropped
  -> markLoad('fetch:end')
  -> applyLatestPage: newestFillsCoverage(page, 2000) -> feed.ingest(fills, coverage)
  -> markLoad('ingest:end')
  -> feed: merge by key, insert into sorted rows, update windows and gaps
  -> screen renders rows; markLoad('firstRow:paint') after the first painted frame
```

If a gap exists, `syncPass` continues with `fetchRangeForward` for the missing range, newest first, within `RECOVERY_MAX_PAGES` (10). Each page is ingested with the range it actually completed.

### Live fill: feed, alert decision, checkpoint, banner

```
WebSocket frame {channel:'userFills', data:{user, fills}}  (socket.ts)
  -> parseFills; fills queued for LIVE_BATCH_MS (120 ms) per batch
  -> session onFills(user, parsed, 'live')
  -> evaluateLiveFills(user, fills)               [synchronous]
       for each fill: decide(rule, checkpoint, fill, {isLive, isForeground, now})
       checkpoint updated per fill
       if anything changed:
         commitRecord(address, {...record, checkpoint, alerts})
           -> recordsStore.setState  and  saveWalletRecord (serialized write)
         if a new alert: showBanner(address, newest) for 5 s
  -> feed.ingest(fills)                            (live origin, no coverage claim)
  -> extendLiveCoverage(rawNewestTime) if this wallet's head window is open
  -> trimToLatest if the feed exceeds its retention limit
```

Alert evaluation runs before the feed ingest and in the same synchronous step, so a fill delivered twice produces one alert.

### Background, resume, and gap recovery

```
AppState 'background' (web: hidden for more than 5 s)     (app/_layout.tsx)
  -> session.setForeground(false)   and   session.pause()
       applyForeground: socket.flushPending() delivers queued live batches first,
                        under the foreground flag they were received with
       socket.pause(): close WebSocket, clear ping and liveness timers
                       (subscriptions are kept)
       clock interval cleared; banner dismissed
       sessionController.abort(); in-flight fetches and retry timers cancelled
       selection.controller.abort(); status loading/recovering -> resting status
       pending older load reset to 'idle'

AppState 'active'
  -> session.resume()
       applyForeground(true)
       selection.controller = new AbortController()
       socket.resume(): reconnect, resubscribe every wallet
  -> subscription ack, then isSnapshot frame (last 30 fills)
  -> onFills(user, parsed, 'snapshot'): new head coverage, ingest
  -> afterSnapshot: runSync(selection) for the selected wallet
       -> syncPass: fetch gap ranges forward from the covered window
  -> status returns to synced, or stays stale / partial where a gap remains
```

NetInfo reports a connection again while the socket is in backoff: `session.reconnectNow()` skips the remaining delay.

## Covered windows and gaps

The feed does not trust arrival order. It records the time ranges it knows to be complete.

- **Bounds come from server fill times only.** The device clock is never used, because it can be skewed. `newestFillsCoverage` (`feed.ts`) defines the range a response covers. An empty response means the wallet has no fills at all. A full page (`rawCount` equal to the 2000 limit) cannot claim its oldest millisecond, because more fills may share it.
- **Complete means below the limit.** A range is complete only when the response has fewer than 2000 items.
- **Windows merge when they overlap or touch.** Times are inclusive, so `end + 1 === start` is a merge (`addWindow`). Windows never touch each other in the stored list.
- **A gap** is the space between consecutive windows. It is shown as a gap row above the first fill older than the gap's newer edge.
- **Live head window.** The newest window may grow with live frames only while the socket is subscribed. Only the window created by the current subscription's snapshot is extended (`liveHeadAddresses` in `session.ts`). On socket loss the head freezes at the newest fill received minus one millisecond, so a fill that was never received cannot make a gap look covered.
- **Snapshot coverage.** The snapshot holds the last 30 fills. Its window starts at the oldest snapshot fill and does not claim older history. A snapshot with fewer than 30 fills is treated as full history, because it then contains every fill the wallet has.
- **Possible loss.** More than 2000 fills in one millisecond cannot be paged. Such a millisecond is recorded in `possibleLossTimes` and shown as a partial marker, not as a covered range.

Sync status values: `idle`, `loading`, `recovering`, `synced`, `partial`, `failed`, `stale`. `partial` means a possible loss is recorded. `stale` means a gap or a dropped subscription remains. Neither is shown as synced.

## Dedup key

`fillKey(coin, tid, oid)` returns `"<coin>|<tid>|<oid>"` (`fills.ts`).

- The API `hash` field is not used. In the captured responses it was `0x000...0` on 11 to 130 fills per wallet, including fills that were not TWAP fills (`twapId` was `null` on all of them). A zero hash therefore cannot identify a TWAP fill or serve as a dedup key.
- `tid` was unique within each captured wallet. `oid` stays in the key because a self-trade case was not tested.
- Feed rows are ordered newest first by time, then `tid`, then key, so the order is stable within a millisecond.

Paged responses overlap by the fills at the page boundary millisecond. Deduplication by key handles that overlap. The API returns `userFillsByTime` oldest first and `userFills` newest first; the code never depends on array position.

## Request queue and 429

The queue in `history.ts` is one instance for the whole app (created in `app/_layout.tsx`), not one per session. The Hyperliquid rate limit is per IP, so a per-session queue would reset its budget on every profile switch.

- Requests run one at a time, with user-initiated requests ahead of background ones.
- Each request reserves the weight of a full page before its size is known (`20 + 2000 / 20 = 120`). The actual cost after the response is `20 + ceil(items / 20)`.
- The budget is 600 weight per minute over a rolling 60 s window. This is the app's own budget. The public rate limit was not confirmed.
- A 20 s request timeout applies to each request.
- An HTTP 429 or 5xx, or a body that is not a list (for example `null`), is an upstream failure. It is never treated as an empty history. The whole queue pauses with delays of 20 s, 40 s and then 80 s. The weight model and the 429 behaviour were inferred from observed responses. They are not a documented limit.

Recovery of a failed range is retried up to 3 times (`MAX_AUTO_RETRIES`, base 2 s), then the wallet shows `failed` until the user retries.

## Alert checkpoint

Persisted per profile and wallet, in the record `{schemaVersion: 1, rule, checkpoint, alerts}` (`store.ts`):

- `rule`: `{enabled, threshold, activatedAt}`. `activatedAt` is set when the rule is enabled or its threshold changes. It is the device-clock time.
- `checkpoint`: `{floor, keys: [{key, time}]}`, ordered oldest to newest. Keys are kept up to 500.
- `alerts`: up to 50 entries. An alert's id is its fill key, so it is unique per wallet.

`decide()` in `alerts.ts` is pure. A fill is evaluated only when all of these hold:

1. It is live (`isLive`). History, snapshots and recovery never reach `decide`.
2. The rule is enabled.
3. `fill.time >= rule.activatedAt`, `fill.time > floor`, and its key is not already in `keys`.

When all three hold, the key is added to the checkpoint, **whether or not** it alerts. An alert is created only when the app is in the foreground (`isForeground`) and `notional >= threshold`. So a fill received while backgrounded, or while the web tab is hidden, is marked processed and never alerts later.

Pruning keeps keys newer than the newest key's time minus 10 minutes, and at most 500. When keys are pruned, `floor` rises to the newest pruned time. A fill that arrives later than that point counts as processed. This avoids duplicates and accepts a possible missed very late fill (`pruneCheckpoint`). Load keeps the newest 500 entries.

Outcomes:

- **Out-of-order delivery:** the key set is checked, not a time high-water mark. A late fill older than the newest seen fill is still evaluated once.
- **Duplicate delivery:** check and mark happen in one synchronous pass over the batch, so the second copy is already in `keys`.
- **Relaunch or reconnect:** the checkpoint is persisted with the alert in one write, and the session loads records before it subscribes, so a stored key is never re-evaluated.
- **History and backfill:** they never mark keys. A live fill that REST returned first still alerts once when it arrives live.

## Persistence

- **Keys.** `mochatrade:v1:profile:<profileId>:wallet:<address>` for each record, and `mochatrade:v1:active-profile` for the signed-in profile. Each profile's records are separate, which is what keeps sessions isolated.
- **Atomic record.** A new alert and its checkpoint are saved as one record, so they can never be stored apart.
- **Serialized write queue.** `store.ts` keeps one write in flight per key. States queued while a write is running collapse into the newest one. A `null` value removes the key. The key is fixed when the write is queued, so a session that has been replaced still writes into its own profile's record.
- **Validation on load.** A missing record becomes the default record. An unreadable or invalid record is reset to the default and removed, so it does not fail on each launch. Checkpoint keys are cut to the newest 500.
- **Load before evaluate.** Subscriptions start only after all of the profile's records are loaded (`recordsStore.isLoaded`).
- **Sign-out** clears the active profile key only. The profile's records remain.

`flushWrites()` exists for tests. The lifecycle does not await it: writes are already queued, and awaiting them in a synchronous lifecycle callback changes nothing.

## Deep-link handling

1. The OS URL (`walletdemo://wallets/<addr>`, or the web path) reaches `app/+native-intent.tsx`, which calls `redirectSystemPath`.
2. `parseWalletLink` (`src/core/deepLink.ts`) removes the scheme, if present, and reads the rest as a path. Only `wallets/<40 hex>` is accepted, and the address is lower-cased. The query and fragment are dropped. Anything else returns `invalid` or `home`.
3. The rewritten path is an internal route (`/wallets/<address>`), `/`, or `/link-not-found`. Nothing external is ever returned, and no URL is opened from data.
4. If the user is signed out, `(app)/_layout` saves the wallet route as the pending destination (`setPendingHref`, validated again). Sign-in navigates there with `withAnchor`, and Cancel clears it.
5. `unstable_settings = { anchor: 'index' }` in `(app)/_layout.tsx` puts the watchlist beneath a deep-linked wallet, so Back and the header back button work without custom handlers.
6. A wallet address that is not configured shows "Unknown wallet", not a crash.

## Key tradeoffs

| Tradeoff | Why |
|---|---|
| History is read forward from a start time, not backwards with an end cursor. | `userFillsByTime` returns the oldest page of a range, so a descending cursor would return the same page again. |
| The live snapshot is 30 fills, so reconnection after a long gap needs REST recovery. | The snapshot repeats its last 30 fills on every subscription and cannot fill a longer gap. |
| Coverage uses server fill times only, never the device clock. | Device clocks can be skewed, and in-flight live frames could otherwise claim fills that were not received, causing a false `synced`. |
| The alert clock is the device clock. | It is the only clock the app has without a server estimate. Server skew correction was left out. |
| Alerts are not sent while the app is closed or backgrounded. | The app has no push notification service. A fill received in the background is marked processed and does not alert later. |
| A pruned checkpoint raises the floor, which can drop a very late fill. | Avoiding duplicates was preferred over catching every very late fill. The case needs more than 500 evaluated fills in 10 minutes plus a boundary tie. |
| The request queue is shared by all sessions. | Hyperliquid limits per IP, so a per-session queue would reset the budget on each profile switch. |
| Reopening a wallet re-fetches history, because a closed wallet keeps only 200 rows. | This keeps memory bounded. The cost is about 120 weight per reopen, inside the 600/min budget. A cache of closed wallets was not built. |
| Loaded older pages are dropped when the user navigates away from a wallet. | Selection follows focus (`useFocusEffect`), so a stacked screen such as the inbox or the banner trims the wallet. This bounds memory once the user leaves the wallet. |
| FlashList's `maintainVisibleContentPosition` is disabled on the feed; live rows go to a pending buffer instead. | With it on, prepended rows landed above the viewport on Android and iOS. The pending buffer and the "N new trades" pill keep scroll position the same on every platform. |
| Web uses the same code as native, with a 5 s grace period before a hidden tab pauses. | Switching tabs should not close the socket. Native pauses on `background` and clears only the foreground flag on `inactive`. |

## See also

- Measured timings and the Android frame data are in [PERFORMANCE.md](PERFORMANCE.md).
