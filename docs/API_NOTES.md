# Hyperliquid API notes

Measured on 2026-12-09/10 (about 20:00 UTC) against `https://api.hyperliquid.xyz/info` and `wss://api.hyperliquid.xyz/ws`
with `node scripts/api-spike.mjs` (Node 24, no dependencies). Re-running overwrites the fixtures in `test/fixtures/` with newer
data, so tests must not assume the fixture times match "now". All five monitored wallets were busy during the run.

## Wallets at the time of the run

| Wallet | `userFills` count | Span of those 2000 fills | Notes |
|---|---|---|---|
| trader1 `0xf5d8…` | 2000 | about 5 min (about 7 fills/s) | 100% first-dex perps, up to 41 fills in one ms |
| trader2 `0xc926…` | 2000 | about 1.4 h | 100% first-dex perps; 11 fills carry `liquidation` |
| trader3 `0xecb6…` | 2000 | about 7 min | mixed: about 25% perp, 70% HIP-3 (`xyz:*`), 6-14% spot (`@107`...) |
| trader4 `0x7b7f…` | 2000 | about 1 h | mixed: 64% perp, 26% HIP-3, 10% spot |
| trader5 `0xfc66…` | 2000 | about 1.5 h | 3% perp, 97% HIP-3 |

Every wallet had at least 2000 fills, so every `userFills` response was capped. **No wallet was quiet or empty**, so empty
and quiet-wallet states cannot be derived from these wallets and need a synthetic test (a fresh address returns `[]`; not
measured here). The newest fill of every wallet was within seconds of the fetch time.

## (a) Result order

- `userFills`: **newest first** (time non-increasing). Confirmed for all five wallets.
- `userFillsByTime`: **oldest first** (time non-decreasing). Confirmed on every response.
- WS snapshot `fills`: **oldest first**. Live WS messages: one or more fills per message, ascending.
- Equal timestamps are common (trader1 has 41 fills in a single ms), so time alone is not a sort key; use `coin|tid|oid`.

Implication: the two REST endpoints have opposite order. Normalize on ingestion; never rely on array position.

## (b) Which 2000 does `userFillsByTime` return?

**The oldest 2000 in the range**, ascending, not the newest. Evidence (trader1, which has far more than 2000 fills in range):

| Request | Result |
|---|---|
| `startTime=0, endTime=now` | 2000 fills, `19:04:09.261 .. 19:05:57.059`, oldest first |
| `startTime=0` (no `endTime`) | identical to the above |
| `startTime=0, endTime=<time of 1000th newest fill>` | identical again (the oldest reachable fills) |
| `startTime=newest-15min, endTime=now` | 2000 fills starting 317 ms after `startTime`, ending 5.7 min later; the newest fills of the range are not returned |
| `startTime=newest-1d, endTime=now` | same as `startTime=0` |

So `userFillsByTime` is a **forward-paging** endpoint: the first page starts at `startTime`; to get the next page set
`startTime` to the last `time` of the previous page.

- **Bounds are inclusive.** `[t, t]` returned exactly the fills at ms `t` (10, 8, 1 fills on different runs, equal to the count in
  `userFills`); `[t+1, t+1]` returned 0. A range `[lo, hi]` taken inside the top-2000 window matched the filtered `userFills`
  fill-for-fill (401/401, 405/405, 418/418).
- **Paging forward with `startTime = last time of previous page`** produced a 5 to 7 fill overlap per page (the fills at that
  boundary millisecond), and no gaps: `1993/1994/1999/1994 new` of 2000. Dedup by `coin|tid|oid` is required, and the page
  boundary is safe because the bound is inclusive. A page would stall only if more than 2000 fills shared one ms (max seen: 41).
- Paging 8 pages (about 15.9k unique fills) was possible; a run with 4 pages reached about 8k unique. The documented "only the 10,000 most
  recent are reachable" was **not determined / not consistent with these runs**: the first reachable fill (`19:04:09.261`) was
  the same across runs 5 minutes apart while fills accumulated, and paging went beyond 10,000 fills. Possibly a time-based
  window. Treat reachability depth as unknown; the app's history only needs the newest few thousand.
- `endTime` omitted works (equals `now`).

Implications for the design:

1. **Initial load / backfill of the newest fills: use `userFills`** (newest 2000, newest first).
2. **Catching up from a checkpoint (gap recovery): `userFillsByTime{startTime: checkpoint}` forward-paging**, ascending, until a
   page returns fewer than 2000 fills. If a page is full and its last `time` equals its first `time`, the cursor cannot advance
   (not seen in practice).
3. **Paging older history ("load more") cannot use `userFillsByTime` with a descending cursor.** `endTime` alone selects the
   *oldest* 2000 at or before it, not the newest. To fetch the 2000 fills just older than the oldest known fill `T`, you cannot
   pass `endTime = T` and expect the newest 2000 before `T`; you would get the oldest 2000 in `[0, T]`. Either walk forward from a
   `startTime` estimate (e.g. choose `startTime = T - window` and shrink the window until the page holds fewer than 2000 fills
   and its last time reaches `T`), or accept that "older" history means a forward walk from a chosen start. The app uses a forward walk
   (see ARCHITECTURE.md).

## (c) WebSocket `userFills` snapshot, resubscribe, shape

- Subscription message: `{"method":"subscribe","subscription":{"type":"userFills","user":"0x…"}}`.
- **Snapshot is only the last 30 fills**, not 2000, for all five wallets (5 wallets, one connection, 30 each).
  Time span varied from 7 s (trader3) to 7.5 min (trader2). Fills are oldest first.
- **Resent every time**: on unsubscribe+subscribe on the same connection a new `isSnapshot:true` frame with the 30 latest
  fills arrived; a brand-new connection also received one. The snapshot is therefore not a delta: it repeats fills already seen
  (dedup by `coin|tid|oid` required) and does not cover gaps longer than 30 fills. **A reconnect after a gap needs REST
  recovery (`userFillsByTime` from the checkpoint)**, the snapshot cannot be relied on to fill it for busy wallets.
- Frame shape: `{"channel":"userFills","data":{"isSnapshot":true,"user":"0x…","fills":[…]}}`.
  - **`user` is present** in both snapshot and live frames.
  - **Live frames have no `isSnapshot` key at all** (not `false`): `{"channel":"userFills","data":{"user":"0x…","fills":[…]}}`.
    Treat missing as `false`.
  - Live frames carry 1 to 17 fills each (batching is common, several fills with the same ms).
- Fill objects have exactly the same keys as REST fills (verified by key-set comparison): `coin, px, sz, side, time,
  startPosition, dir, closedPnl, hash, oid, crossed, fee, tid, cloid, feeToken, twapId`.
- Subscribing twice to the same subscription on one connection returns `{"channel":"error","data":"Already subscribed: {…}"}`
  and no second snapshot. Subscribing with an invalid address returns
  `{"channel":"error","data":"Error parsing JSON into valid websocket request: …"}`. Note `error.data` is a string.
- The ack echoes the subscription and adds `"aggregateByTime":false` to it.

## (d) Ack vs snapshot ordering

`subscriptionResponse` arrives **first, then the `isSnapshot:true` frame**, both within the same ms (index 0 and 1) on all
connections tested (resubscribe, new connection, 5 users on one connection: 5 acks). Live frames follow. Unsubscribe also
returns a `subscriptionResponse` with `"method":"unsubscribe"`. Do not depend on the ordering across different users on one
connection; match by `data.user` and `data.subscription`.

## (e) Rate limiting

- Normal responses expose **no rate-limit headers** (headers seen: `content-type`, `content-length`, `server: nginx`,
  `via` CloudFront, `x-cache`, `x-amz-cf-*`, CORS). No `Retry-After`, no weight info.
- Limit was hit by accident while paging large responses (about 730 KB each, 2000 fills): **HTTP 429 with body `null`**
  (`content-length: 4`, `x-cache: Error from cloudfront`). It occurred after about 10 full-size requests within roughly a minute and
  cleared after waiting about 20 s to 40 s. That matches the documented 1200 weight/min if a full 2000-item page costs
  about 120 weight (20 + 2000/20); this is an **inference, not confirmed**. Smaller ranges were not measured for cost.
- Implication: the client must treat a non-2xx status or a `null` body as a failure (not as "no fills"), back off, and not
  parse `null` as an empty history. Full pages should be sequential, never parallel across five wallets at start-up.

## (f) Coin mix, fields, formats

- Coin kinds (counts above): first-dex perps (`"BTC"`, `"ZEC"`, `"VVV"`), HIP-3 (`"xyz:ARM"`, `"xyz:XYZ100"`, `"xyz:SILVER"`), spot
  (`"@107"`, `"@272"`, ...). `PURR/USDC` was not observed. All HIP-3 coins seen use the `xyz:` dex prefix.
- Spot fills: `dir` is `"Buy"`/`"Sell"` and `startPosition` is a spot balance. `feeToken` is not always `USDC` on trader3/trader4
  (`UBTC, UZEC, UXPL, USOL, UETH, HYPE, NVDAX, QQQX`). Perp fills: `dir` in `Open Long, Open Short, Close Long, Close Short,
  Long > Short, Short > Long`.
- `px`, `sz`, `fee`, `closedPnl`, `startPosition` are **strings**; `side` is `"B"` or `"A"`; `time` is a number in ms.
- `fee` can be negative (maker rebate), e.g. `"-0.00808882"`; `closedPnl` can be `"0.0"` or negative.
- Always present: all 16 keys listed above, with `cloid` (a hex string in all 10,000 fills here, never null) and
  `twapId` (always `null` here; no TWAP fills in these wallets, so a TWAP shape is **not determined**).
- Optional keys: `liquidation` object `{liquidatedUser, markPx, method}` (11 fills of trader2, see
  `userFills-liquidation-samples.json`); **`builderFee` never appeared** (0 of 10,000).
- **Zero hash is not TWAP-only.** `hash` was `0x000…0` on 11 to 130 fills per wallet while `twapId` was `null` for all of them
  (0 fills with both). Do not use a zero hash to identify TWAP fills or to dedupe.
- **Key uniqueness:** within each wallet's 2000 fills, `coin|tid|oid` was unique 2000/2000 and `tid` alone was also unique
  2000/2000 (no duplicate tid). Across paging pages, the only repeats were boundary-ms overlaps, all with identical keys.
  Self-trade collisions (same `tid` on both sides) did not occur, so that justification for including `oid` is untested.

## (g) Ping/pong

Sent `{"method":"ping"}`; reply `{"channel":"pong"}` (no `data`), on the same connection, within 1.5 s. Fixture:
`test/fixtures/ws-pong-frame.json`. The pong has no `data` key, so a generic parser must not read `message.data` unconditionally.

## Fixtures (`test/fixtures/`, all unaltered API JSON unless noted)

| File | Contents |
|---|---|
| `userFills-trader1-full.json` | Full raw REST `userFills` response (2000 fills, newest first) |
| `userFills-trader{2..5}-first200.json` | Same endpoint; **array trimmed to the first (newest) 200 fills** |
| `userFills-hip3-and-spot-samples.json` | **Hand-selected array**: up to 40 fills with distinct HIP-3/spot coins taken from the five wallets |
| `userFills-liquidation-samples.json` | Up to 5 real fills that carry a `liquidation` object (array of fills selected, each unaltered) |
| `userFillsByTime-trader1-wide-range.json` | `startTime=0` page 1, **trimmed to the first 200 (oldest) fills** |
| `userFillsByTime-trader1-second-page.json` | Full raw page 2 of forward paging (2000 fills, oldest first; its first fills overlap page 1) |
| `userFillsByTime-trader1-inner-range.json` | Full raw response of an inner range (about 400 fills, equal to the filtered `userFills` window) |
| `ws-subscriptionResponse-frame.json` | Raw ack frame |
| `ws-userFills-snapshot-frame.json` | Raw snapshot frame (30 fills, `isSnapshot:true`) |
| `ws-userFills-live-frame.json` | Raw live frame (no `isSnapshot` key) |
| `ws-pong-frame.json` | Raw pong frame |

Total about 2.0 MB.
