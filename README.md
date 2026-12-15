# LiquidChartsPro Tools

Modular foundation for LiquidCharts widget development with clear separation between:
- market/framework functions
- trading actions
- backtest logic
- strategy hooks
- debug helpers

## Structure

- `index.html`: UI markup and style, loads all JS modules.
- `src/core/framework.js`: framework bootstrapping and safety helpers.
- `src/core/market-data.js`: prices, instruments, and candle requests.
- `src/core/trading-actions.js`: order placement, modify (`CHANGE=101`), close, and entry-then-modify flow.
- `src/backtest/sma-crossover.js`: closed-candle SMA crossover scanner.
- `src/strategy/actions.js`: strategy registry surface.
- `src/debug/logger.js`: log/status, health check, snapshot dump helpers.
- `src/csvrg/*.js`: CS-VRG Engine modules (currency strength + volatility reversion bounded grid).
- `src/app/main.js`: UI wiring and runtime orchestration.
- `docs/TRADING_FUNCTIONS_CHEAT_SHEET.md`: verified working patterns.
- `docs/AI_REFERENCE.md`: AI-friendly quick map for future debugging/fixes.

## CS-VRG Engine

`CS-VRG` (Currency Strength + Volatility Reversion Grid) is now available under `window.LCPro.CSVRG`.

Implemented modules:
- market data module
- currency strength module
- pair selection module
- regime filter module
- volatility reversion module
- scoring module
- bounded grid execution module
- counter-scalp module
- risk management module
- session manager module
- trade manager module
- logger / analytics module

### Quickstart

```js
const engine = window.LCPro.CSVRG.Engine.createEngine({
	execution_mode: "paper",
	min_trade_score: 7
});

// Run one full cycle
await engine.run_cycle();

// Inspect state and analytics
engine.state.selected_pairs;
engine.state.currency_ranks;
engine.state.analytics.events.slice(-20);
```

### Core guarantees

- no martingale
- no loss-doubling logic
- bounded max grid levels
- pair and portfolio drawdown enforcement
- spread and margin safety checks
- Friday shutdown flattening

## Core rules (verified)

- Candle fetch path: `pRequestCandles` first, `RequestCandles` fallback.
- Candles are newest-first from framework; reverse before indicator math.
- Use closed candles only for signal detection.
- TP/SL are absolute prices.
- BUY TP/SL base uses ASK; SELL TP/SL base uses BID.
- Modify TP/SL with `tradingAction=101` (`Liquid.OrderTypes.CHANGE`) using `orderId + tp + sl`.

## Embedded diagnostics bridge (v1.3.1)

When embedded in the LC Pro widget (cross-origin iframe), the control center
speaks `postMessage` with its **top** window (no-op when standalone). The host
page can send `{lcproCC:true, cmd:"ping"|"status"|"diag"|"selftest", nonce}` to
`iframe.contentWindow`; the widget replies with `{lcproCC:true, kind:"pong"|"status"|"diag"|"hello"|"selftest-step"|"selftest", ...}`.
- `diag` — read-only handshake probe: reports readyState/InlineWidget/opener inside the
  embedded document, checks the `Sway.Framework` instance state (`sentHello`, `inboundPort`),
  builds an `FXB.Message` hello and re-sends it once so the host side can observe whether the SDK hello arrives.
- `status` — version, standalone/connected/execMode, account snapshot, NAS100 bid/ask + pip, last events.
- `selftest` — read-only: fetches 300 real 5-minute NAS100 candles and runs the momentum scalper backtest on them (reports trades/win rate/PnL). **Never places or closes orders.**
The widget announces `hello` on boot and a `status` heartbeat every 15 s.
Script tags carry `?v=<build>` so a widget reload always fetches fresh JS.

## Debug quickstart

- `LCPro.Debug.healthCheck()`
- `LCPro.Debug.dumpOrderPositionState()`
- `LCPro.MarketData.requestCandles("NAS100", 900, 300)`
- `LCPro.Trading.entryThenModify(...)`

## Repo CSV Export Server

To save CSV exports directly into the workspace repo, run:

```bash
node repo-export-server.js
```

Then open the app through the server at:

```text
http://localhost:8787
```

The Tools tab `Save CSV To Repo` button writes files into:

```text
exports/
```

## Fast Extra Data For Backtests

If you want more chart history quickly without manual export, use:

```bash
node scripts/fetch-yahoo-chart.js --symbol ^NDX --interval 5m --range 1mo
```

This writes a CSV into `exports/` with the same format used by existing backtests:

```text
time_iso,time_ms,open,high,low,close,volume
```

Useful examples:

```bash
# More intraday bars
node scripts/fetch-yahoo-chart.js --symbol ^NDX --interval 1m --range 5d

# Broader history (daily)
node scripts/fetch-yahoo-chart.js --symbol ^NDX --interval 1d --range 1y

# Custom output file
node scripts/fetch-yahoo-chart.js --symbol ^NDX --interval 15m --range 3mo --out exports/NDX_15m_3mo.csv
```

Notes:
- Yahoo intraday depth varies by interval (for example, `1m` is limited).
- For final realism, still prefer broker-native exports when available.
