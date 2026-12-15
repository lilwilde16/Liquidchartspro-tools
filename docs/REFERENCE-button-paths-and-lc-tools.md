# LC Pro Control Center — Reference
## Button paths · LC Pro framework API · QT Sniper bot patterns

> **Purpose:** Durable reference so nothing is lost when we tear down the old code and rebuild.
> Captured from our working GitHub Pages widget (`lilwilde16.github.io/Liquidchartspro-tools`) and the
> purchased **QT AutoBot Sniper** source (`Strategy-Lab\udi\bots\Qt Autobot Sniper\`).
> Keep this file safe — it is the memory of "the button paths to add back later."

---

## 1. The two codebases (don't confuse them)

| | **Autotrader Control Center (OURS)** | **QT AutoBot Sniper (purchased)** |
|---|---|---|
| What it is | GitHub Pages **web-page widget** plugged into LC Pro as a "Web page" widget | A **UDI indicator/script** bought from the vendor |
| Connection | Loads LC Pro's own SDK via `widget-js`, builds `new window.Sway.Framework()` | Auto-provided global `Framework` (UDIs get it for free) |
| Order enum | `window.Liquid.OrderTypes` (raw numbers) | `FXB.OrderTypes` (named constants) |
| Status | Paper mode, our code — we own & edit it | **LIVE forward-test on NAS100 (~to Dec 20). HANDS OFF — never start/stop/modify.** |
| Use here | The app we are rebuilding | A *reference* for proven order-handling patterns only |

**Rule:** We learn *patterns* from the QT bot; we never import its live-trading code into anything that touches his live account.

---

## 2. Button-path map (element IDs, by tab)

These are the DOM ids the UI is wired to. `index.html` defines the static ones; `main.js` also
creates a set of **dynamic** action buttons at runtime (listed under Tools). Total = 128 unique ids.

### Navigation / shell
- `app` (root), `status` (global status line)
- Tabs: `tabHome`/`pageHome`, `tabStrategy`/`pageStrategy`, `tabBacktester`/`pageBacktester`, `tabTools`/`pageTools`

### HOME — live control
- Status/diags: `liveStatus`, `liveExecMode` (paper|live), `livePairs`, `liveMaxPairs`, `liveCycleMs`, `liveStrategySelect`
- Overview: `liveOverview`, `liveRecentTrades`, `liveSessionHistoryRows`, `liveSessionTimer`
- Metrics: `metricWinRate`, `metricWins`, `metricLosses`, `metricOpenTrades`, `metricSessionPnl`, `metricSelectedPairs`
- Equity: `equityCanvas`, `equityMeta`
- Diag mini: `liveDiagMarketMini`, `liveDiagPairStatus`, `liveDiagStatus`
- **Buttons (live):** `btnStartLive`, `btnStopLive`, `btnFlattenLive`, `btnSimulateLiveTrade`

### STRATEGY — live params editor
- `strategySelect`, `strategyInfo`, `strategyQuickControls`, `strategyLiveParams`, `strategyParamsStatus`
- Connection: `strategyConnectionStatus`, `strategyConnectionOutput`
- **Buttons:** `btnSaveStrategyLiveParams`, `btnResetStrategyLiveParams`, `btnTestStrategyConnection`

### BACKTESTER — SMA crossover + optimizer
- Params: `btStrategySelect`, `btSym`, `btTfSec`, `btLookbackOverride`, `btMaxCandidates`, `btTargetWinRate`, `btKeepN`, `btRangePreset`, `btExecMode`
- Info/log: `btInfo`, `btStatus`, `btLog`
- Results: `btResults`, `btSummary`, `btVerification`, `btShowVerification`, `btOptimizerReport`
- **Buttons:** `btnRunStrategyBacktest`, `btnOptimizeBacktest`, `btnTestBacktestConnection`, `btnCheckHarnessConnection`
- Shared SMA preset fields (also surface on Home): `fastLen`, `slowLen`, `tfSec`, `lookback`, `sym`, `px`, `results`, `smaFastPreset`, `smaSlowPreset`, `smaTfPreset`, `smaTpPreset`, `smaSlPreset`

### TOOLS — manual actions, CSV export, GitHub token
- Action panel: `toolActionInstrument`, `toolActionLots`, `toolActionPayload`, `toolActionStatus`, `toolActionButtons` (dynamic container)
- CSV export: `toolCsvInstrument`, `toolCsvTimeframeSec`, `toolCsvFromDate`, `toolCsvToDate`, `toolCsvPreview`, `toolCsvExportStatus`, `toolCsvDownloadLink`
- GitHub token: `toolGithubToken`, `toolGithubTokenStatus`
- Output: `toolsOutput`, `log`
- **Static buttons:** `btnRefreshActionButtons`, `btnExportCsvFromDate`, `btnCopyCsvText`, `btnSaveCsvToRepo`, `btnSetGithubToken`, `btnClearGithubToken`, `btnCopyToolsOutput`, `btnClearLog`, `btnDumpCandle`, `btnClearSessionHistory`
- **DYNAMIC buttons (created by `main.js` into `toolActionButtons`):** `btnTestBuyTpSl`, `btnTestSellTpSl`, `btnTestCalc`, `btnCloseOrderById`, `btnCloseAllPositions`, `btnChangeTpSlSelected`, `btnHealthCheck`, `btnDumpState`, `btnRefreshOrders`
- **DYNAMIC fields (per action button):** `toolSide`, `toolOrderId`, `toolTickSize`, `toolTpTicks`, `toolSlTicks`, `toolInstrument`, `toolLots`

> The dynamic set maps 1:1 to `LCPro.Trading.listActions()` = `["BUY","SELL","CLOSE_SIDE","CLOSE_ALL","CLOSE_ORDER","MARKET_ORDER_TPSL"]`.

---

## 3. LC Pro web-widget framework API (what the page can call)

The page borrows LC Pro's own SDK. In `index.html`:
```html
<link rel="stylesheet" type="text/css" href="https://pro.liquidcharts.com/css/widget-css"/>
<script src="https://pro.liquidcharts.com/scripts/widget-js"></script>
```
`src/core/framework.js` creates **one** handle and caches it:
```js
LCPro.framework = new window.Sway.Framework();   // throws if not embedded in LC Pro
```
`window.Sway` only exists when the page runs **inside** an LC Pro "Web page" widget in the same
account session. In a plain browser tab it's absent → the page renders but cannot trade.

### Framework methods used by our code
| Method | Purpose |
|---|---|
| `Instruments.getOrBlank(id)` | Instrument object (or blank) by id |
| `RequestPrices(ids)` | Subscribe to live bid/ask for ids |
| `Account` / `Accounts.current` / `getCurrent()` | Balance/equity/currency/features |
| `Positions._dict` / `Orders._dict` | Open positions / orders maps |
| `RequestCandles(payload, cb)` | Streaming candles (repeated cb until terminated) |
| `pRequestCandles(payload)` | One-shot (Promise, non-streaming) candles |
| `CreateDialog({type:"dealticket", settings:{instrumentId}})` | Open native deal ticket |
| `SendOrder(payload, cb)` | Place/modify/close orders (async; cb gets MsgResult) |

### `LCPro` module surface (our wrappers)
- `LCPro.Core` — `safeJson(x)`, `ensureFramework()`
- `LCPro.MarketData` — `TF_SECONDS`, `getInstrument`, `requestPrices`, `getBidAsk`, `getPipSize`, `getAccountSnapshot`, `requestCandles`, `candlesToChron`
- `LCPro.Trading` — `openDealTicket`, `sendOrder`, `sendMarketOrder`, `calcTpSlAbsolute`, `sendMarketOrderWithTpSl`, `getOrderDict`, `getPositionDict`, `listOpenOrderIds`, `listOpenOrdersDetailed`, `listOpenPositionsDetailed`, `listActiveTradesDetailed`, `listActiveTradeIds`, `getActiveTradeById`, `getOrder`, `modifyOrderTpSl`, `entryThenModify`, `closeAllOnInstrument`, `closeSideOnInstrument`, `closeAllPositions`, `closeOrderById`, `listActions`, `executeAction`

### Order types (enum)
- Ours: `window.Liquid.OrderTypes` → BUY=1, SELL=2, CLOSETRADE=4, CLOSEPOSLONG=5, CLOSEPOSSHORT=6, CHANGE=101
- QT bot: `FXB.OrderTypes.{BUY, SELL, CLOSEPOSITION, CHANGE}` (named constants — cleaner; prefer by-name over raw ints)
- Also exists: `FLATTEN` (close-all in one call) — see official doc example.
- **Broker quirk:** close-by-id frequently returns code **116** ("trade not specified"); reliable fallback is side-close (`closeSideOnInstrument`).

### Paper / live safety (main.js)
- `liveExecMode` defaults to `"paper"`. Real `SendOrder` fires **only** `if (mode === "live")`.
- Live "Simulate Trade Path" needs a **double-click arm within 10 s** before a real open+close.
- Backtester has its own `btExecMode` / `params.strategy_execution_mode`.

---

## 4. Official LC Pro framework rules (from `udi/docs/api/framework-examples.md`)
Authoritative do/don't for any widget rebuild:
1. **Never reload or navigate** the widget page — it breaks framework comms. Submit via Ajax/JSONP, never a full POST.
2. **Wait for `OnLoad()`** before calling any framework method (widgets). Scripts/UDIXs get `Framework` ready immediately.
3. **No browser modals** (`alert`/`confirm`). Use async `Framework.Ask()` — note its callback fires **twice** (1st: dialog id so you can cancel; 2nd: user's answer).
4. **Async everywhere** — every op has a callback form and a Promise form (`p` prefix). Promises **fulfill** (never reject); success/failure comes in the result value.
5. `RequestCandles` streams **repeatedly** until `TerminateCandleRequest()`; `pRequestCandles` is one-shot.
6. **Permanent widgets** (needed for an autotrader that must keep running off-page/on restart): implement `Framework.OnGetState` returning `{ mustRemain: true, ...state }`.
7. Timeframes are **seconds** (M1=60, H1=3600, H4=14400, W1=604800, MN1=2592000). Times are **UTC ms** since epoch.
8. **Volume = units, not lots** (e.g. 10000, not 0.10) — convert via the instrument's `contractSize`. Candles are **bid-based**.
9. Accounts are either **hedging** or **netting** — check `Framework.Account` features before assuming multi-position behavior.
10. Only **documented** members are guaranteed stable; avoid undocumented `Framework.*` you find in the console.
- `Framework.EndScript()` terminates a script; `CancelDialog()` closes a dialog/panel widget (no-op for page-container widgets).

---

## 5. QT Sniper bot — proven patterns to reuse
Extracted from the live bot (for pattern reference only; NOT to copy live logic):
1. **`pendingOrder` guard** — a flag prevents overlapping `SendOrder` calls (one in-flight at a time).
2. **Global send throttle** — one shared throttle across *every* background-management `SendOrder` (force-closes, TP/SL changes) so bursts never flood the broker or spam confirm dialogs.
3. **Serialize on real confirmation** — wait for each `SendOrder` callback to resolve (success *or* reject); never assume a fixed sleep. This makes batches deterministic.
4. **Per-strategy positions** — each strategy tracks its own position via `Framework.Positions.getOrEmpty(instrumentId)` (bot runs FVG + SD + T2020 concurrently, each independent).
5. **Multi-timeframe candle stores** — one `RequestCandles` per timeframe into separate stores (e.g. M1, H1, H4, plus the trading TF and a pivot TF) for HTF context.
6. **Manual test buttons** — explicit "Test Buy / Test Sell" buttons that *bypass all strategy logic* to prove `SendOrder` is correctly linked to the account (great safety/verification pattern).
7. **"Confirm every order" option** — a setting to pop a confirm dialog per order.
8. **`Liquid.utils.Dictionary()`** — standard hashtable for the managed-orders map.

**Reusable takeaway for our rebuild:** single-flight order guard + shared throttle + wait-for-confirm, per-instrument position tracking, an HTF candle cache, and a dedicated "connection / dry-run test" panel.

---

## 6. Discrepancies to verify before the rebuild ⚠️
Our working widget vs the official docs differ in two places. Ours **works today**, so keep it;
these are the first things to check if a fresh build fails to connect:
| Item | Our widget (working) | Official doc | Action |
|---|---|---|---|
| Framework JS/CSS host | `https://pro.liquidcharts.com/...` | `https://proapi.liquidcharts.io/...` | Keep `pro.liquidcharts.com`; if a rebuild can't connect, try the documented host |
| Framework class | `new window.Sway.Framework()` | `new Liquid.Framework()` | Keep `Sway.Framework`; if undefined in a rebuild, fall back to `Liquid.Framework` |
| Order enum namespace | `window.Liquid.OrderTypes` (ints) | `Liquid.OrderTypes` (incl. `FLATTEN`) | Fine as-is; consider switching to named constants (`BUY`/`SELL`/…) like the QT bot |

---

## 7. Standing constraints (in force during this work)
- **No live trades.** Our widget stays on paper.
- **QT AutoBot Sniper is LIVE on NAS100** — never start/stop/test or change its inputs in the Edge window.
- **DaReal-Trading is frozen** — do not rewrite the V3 engine while the laptop is mid-work.
- **Automatic worker stays paused** — dev sessions start manually.

---
_Captured from live files; re-verify against `index.html`, `src/core/framework.js`, `src/core/trading-actions.js`, `src/app/main.js`, and the QT bot source if anything has drifted._
