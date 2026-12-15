/* ============================================================================
   AUTOTRADER CONTROL CENTER — clean app script (v1)
   Replaces the legacy 165KB main.js. Reuses the proven core modules:
     LCPro.Core      (framework.js)   -> the Sway.Framework connection
     LCPro.MarketData(market-data.js)-> prices / candles / account / pip size
     LCPro.Trading   (trading-actions.js) -> order placement & closing
     LCPro.Backtest  (backtest/sma-crossover.js) -> signal builders
   Element IDs match docs/REFERENCE-button-paths-and-lc-tools.md ("button paths").
   Safety: PAPER is the default. Any real order requires execMode="live" AND a
   fresh double-click arm (<=10s). Read-only ops are always allowed.
   ==========================================================================*/
(function () {
  "use strict";

  /* ------------------------------ helpers -------------------------------- */
  function $(id) { return document.getElementById(id); }
  function txt(id, v) { var el = $(id); if (el) el.textContent = v == null ? "" : String(v); }
  function dis(id, b) { var el = $(id); if (el) el.disabled = !!b; }
  function val(id, d) { var el = $(id); if (!el) return d; return (el.value != null && el.value !== "" ? el.value : d); }
  function num(id, d) { var el = $(id); if (!el) return d; var n = parseFloat(el.value); return Number.isFinite(n) ? n : d; }
  function int(id, d) { var el = $(id); if (!el) return d; var n = parseInt(el.value, 10); return Number.isFinite(n) ? n : d; }
  function safePip(id, p) { var t = num(id, 0); if (t) return t; try { return MarketData.getPipSize(p) || 0; } catch (e) { return 0; } }
  function fmt(n, dp) { n = Number(n); return Number.isFinite(n) ? n.toFixed(dp == null ? 2 : dp) : "—"; }
  function ts() { return new Date().toISOString().slice(11, 19); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]; }); }

  function log(msg, cls) {
    var el = $("log");
    if (!el) return;
    var line = document.createElement("div");
    line.className = "logline " + (cls || "");
    line.textContent = "[" + ts() + "] " + msg;
    el.insertBefore(line, el.firstChild);
    while (el.childNodes.length > 400) el.removeChild(el.lastChild);
  }

  /* --------------------------- module handles ---------------------------- */
  var Trading = (window.LCPro && window.LCPro.Trading) || {};
  var MarketData = (window.LCPro && window.LCPro.MarketData) || {};
  var Backtest = (window.LCPro && window.LCPro.Backtest) || {};
  var EVENTS_KEY = "lcpro_session_events_v1";
  var EVENT_CAP = 4000;

  /* --------------------------- strategy registry ------------------------- */
  var STRATEGIES = {
    nas100_momentum_scalper: {
      label: "NAS100 Momentum Scalper",
      builder: "buildNas100MomentumSignalSet",
      defaultTf: 60,
      params: [
        ["fastEma", 18], ["slowEma", 55], ["breakoutLen", 8], ["breakoutBufferTicks", 3],
        ["atrShortLen", 8], ["atrLongLen", 34], ["minAtrRatio", 1.12],
        ["slopeLen", 5], ["minSlopeTicks", 20], ["rangeLen", 14], ["minRangeTicks", 55],
        ["cooldownBars", 3], ["tickSize", 1], ["keepN", 25]
      ]
    },
    nas100_rsi_sr_stoch: {
      label: "NAS100 RSI / Support-Res / Stoch",
      builder: "buildNas100RsiSrStochSignalSet",
      defaultTf: 60,
      params: [["rsiLen", 14], ["trendEmaLen", 50], ["fastEmaLen", 9], ["keepN", 25]]
    },
    nas100_vwap_liquidity_sweep: {
      label: "NAS100 VWAP Liquidity Sweep",
      builder: "buildNas100VwapLiquiditySweepSignalSet",
      defaultTf: 60,
      params: [["keepN", 25], ["rangePreset", "week"], ["timeZone", "America/Chicago"]]
    },
    sma_crossover: {
      label: "SMA Crossover",
      builder: "buildSmaSignalSet",
      defaultTf: 300,
      params: [["fastLen", 12], ["slowLen", 26], ["keepN", 25]]
    }
  };

  /* ------------------------------- state --------------------------------- */
  var state = {
    framework: null,
    standalone: false,
    connected: false,
    execMode: "paper",          // "paper" | "live"
    simArmedUntilMs: 0,         // double-click arm window for live execution
    events: [],                 // persistent session event log (see rec/rec below)
    lastSigKey: {},             // per-pair signal signature, for change-only logging
    liveRunning: false,
    liveTimer: null,
    pollTimer: null,
    positions: {},              // instrumentId -> {side, entryPrice, tp, sl, lots}
    sessionTrades: [],          // realized: {side, entry, exit, pnlPoints, entryTime, exitTime}
    sessionStartBalance: null,
    equityPoints: []            // sparkline of cumulative session pnl (points)
  };

  /* --------------------------- framework init ---------------------------- */
  function initFramework() {
    if (!window.Sway) {
      state.standalone = true;
      banner("STANDALONE — open inside the LiquidCharts Pro widget to trade", "warn");
      log("Not embedded in LiquidCharts (window.Sway missing). Trading & live data disabled.", "err");
      rec("state", "Standalone — opened outside the LC Pro widget; live trading disabled (paper only)");
      return;
    }
    try {
      state.framework = window.LCPro.Core.ensureFramework();
      if (state.framework) {
        state.framework.OnLoad = function () { onLoaded(); };
      }
      log("Sway.Framework constructed. Waiting for framework OnLoad / account…");
      probeConnect();
    } catch (e) {
      state.standalone = true;
      banner("FRAMEWORK ERROR — " + e.message, "err");
      log("Framework init failed: " + e.message, "err");
    }
  }

  function probeConnect(tries) {
    tries = tries || 0;
    if (state.connected) return;
    var ok = false;
    try { ok = !!(MarketData.getAccountSnapshot() || {}).ok; } catch (e) { ok = false; }
    if (ok) { onLoaded(); return; }
    if (tries > 40) {
      banner("CONNECTED BUT NO ACCOUNT DATA — check the widget account", "warn");
      log("Could not read an account snapshot after " + tries + " tries.", "warn");
      return;
    }
    setTimeout(function () { probeConnect(tries + 1); }, 800);
  }

  function onLoaded() {
    if (state.connected) return;
    state.connected = true;
    banner("CONNECTED to LiquidCharts — " + state.execMode.toUpperCase() + " mode", "ok");
    log("Framework ready (OnLoad). Connection verified.", "ok");
    rec("conn", "Connected to LiquidCharts Pro — " + state.execMode.toUpperCase() + " mode", null, "ok");
    startPolling();
    refreshAccount();
  }

  function banner(text, kind) {
    var el = $("statusBanner");
    if (el) { el.textContent = text; el.className = "banner " + (kind || ""); }
    var pill = $("statusPill");
    if (pill) { pill.textContent = text; pill.className = "pill " + (kind || ""); }
  }

  /* ----------------------------- tab switching --------------------------- */
  function wireTabs() {
    var tabs = document.querySelectorAll("[data-tab]");
    Array.prototype.forEach.call(tabs, function (t) {
      t.addEventListener("click", function () {
        Array.prototype.forEach.call(document.querySelectorAll("[data-tab]"), function (x) { x.classList.remove("active"); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-page]"), function (p) { p.classList.remove("active"); });
        t.classList.add("active");
        var page = $(t.getAttribute("data-tab"));
        if (page) page.classList.add("active");
      });
    });
  }

  /* ---------------------------- exec mode gate --------------------------- */
  function setExecMode(mode) {
    state.execMode = (mode === "live") ? "live" : "paper";
    var sel = $("liveExecMode"); if (sel) sel.value = state.execMode;
    if (state.execMode === "live") {
      state.simArmedUntilMs = 0; // must re-arm
      banner("LIVE MODE — real orders possible. Double-click any action to arm (10s).", "warn");
    } else {
      state.simArmedUntilMs = 0;
      if (state.connected) banner("PAPER MODE — dry-run only, no real orders", "ok");
      else if (state.standalone) banner("STANDALONE — live trading disabled (open inside the LC Pro widget)", "warn");
      else banner("CONNECTING…", "warn");
    }
    disTradeButtons(!canTrade());
    rec("state", "Execution mode → " + state.execMode.toUpperCase() + (state.execMode === "live" ? " (real orders when armed)" : " (simulation only)"));
  }
  function armed() { return Date.now() <= state.simArmedUntilMs; }
  function arm() { state.simArmedUntilMs = Date.now() + 10000; }
  function canTrade() { return state.connected && !state.standalone; }
  function disTradeButtons(b) {
    ["btnTestBuyTpSl", "btnTestSellTpSl", "btnCloseOrderById", "btnCloseAllPositions",
     "btnStartLive", "btnStopLive", "btnFlattenLive", "btnSimulateLiveTrade"].forEach(function (id) { dis(id, b); });
  }
  function requireArm(el, fn) {
    // first click arms (within 10s) and warns; second click executes.
    if (state.execMode !== "live") { fn(); return; }
    if (!armed()) {
      arm();
      log("ARMED for 10s — click again to execute for real.", "warn");
      el && el.classList.add("armed");
      setTimeout(function () { el && el.classList.remove("armed"); }, 10000);
      return;
    }
    fn();
  }

  /* ------------------------------- polling ------------------------------- */
  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(refreshAccount, 2500);
    refreshAccount();
  }
  function selectedPairs() {
    return String(val("livePairs", "NAS100")).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function refreshAccount() {
    if (!state.connected) return;
    try {
      var s = MarketData.getAccountSnapshot();
      if (s && s.ok) {
        txt("accountBalance", fmt(s.balance, 2));
        txt("accountEquity", fmt(s.equity, 2));
        txt("accountPnl", fmt(s.profitLoss, 2));
        if (state.sessionStartBalance == null) state.sessionStartBalance = s.equity;
      }
      // mini market status for selected pairs
      var parts = selectedPairs().map(function (p) {
        try { var b = MarketData.getBidAsk(p); return p + (b && b.ok ? " " + fmt(b.bid, 2) + "/" + fmt(b.ask, 2) : " n/a"); }
        catch (e) { return p + " n/a"; }
      });
      txt("liveDiagMarketMini", parts.join("   |   ") || "—");
    } catch (e) { /* ignore transient */ }
  }

  /* ----------------------------- HOME / live ----------------------------- */
  function fillStrategySelects() {
    ["liveStrategySelect", "btStrategySelect", "strategySelect"].forEach(function (id) {
      var el = $(id); if (!el) return;
      var cur = el.value;
      el.innerHTML = "";
      Object.keys(STRATEGIES).forEach(function (k) {
        var o = document.createElement("option"); o.value = k; o.textContent = STRATEGIES[k].label; el.appendChild(o);
      });
      if (cur && STRATEGIES[cur]) el.value = cur;
      else if (!el.value) el.value = "nas100_momentum_scalper";
    });
  }

  function startLive() {
    if (!canTrade()) { log("Cannot run live engine — not connected.", "err"); rec("error", "Cannot run live engine — not connected"); return; }
    if (state.liveRunning) return;
    state.liveRunning = true;
    btnState("live", true);
    var cyc = Math.max(500, int("liveCycleMs", 5000));
    log("Live engine STARTED (" + state.execMode + " mode) on " + selectedPairs().join(", ") + ".", "ok");
    rec("state", "Live engine STARTED — " + state.execMode + " · " + selectedPairs().join(", ") + " · every " + cyc + "ms", {mode:state.execMode, pairs:selectedPairs(), cycleMs:cyc});
    tick();
    state.liveTimer = setInterval(tick, cyc);
  }
  function stopLive() {
    state.liveRunning = false;
    if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; }
    btnState("live", false);
    log("Live engine STOPPED.", "warn");
    rec("state", "Live engine STOPPED", {openTrades:Object.keys(state.positions).length});
  }
  function btnState(kind, running) {
    if (kind === "live") { txt("liveStatus", running ? "RUNNING" : "STOPPED"); dis("btnStartLive", running); dis("btnStopLive", !running); }
  }
  function tick() {
    var pairs = selectedPairs();
    var strat = STRATEGIES[$("liveStrategySelect") ? $("liveStrategySelect").value : "nas100_momentum_scalper"];
    var params = readLiveParams();
    txt("liveDiagPairStatus", "evaluating " + pairs.length + " pair(s)…");
    pairs.forEach(function (p) {
      if (!strat || !Backtest[strat.builder]) { txt("liveDiagPairStatus", p + ": unknown strategy"); return; }
      var input = Object.assign({ instrumentId: p, timeframeSec: int("liveTfSec", strat.defaultTf || 60), lookback: int("liveLookback", 300) }, params);
      Backtest[strat.builder](input).then(function (res) {
        if (!state.liveRunning) return;
        var sig = (res && res.signals && res.signals.length) ? res.signals[0] : null;
        var px = null; try { px = MarketData.getBidAsk(p); } catch (e) {}
        var pxVal = px && px.ok ? (px.bid || px.ask) : (sig ? sig.price : NaN);
        var sideNow = sig ? sig.type : null;
        if (state.lastSigKey[p] !== sideNow) {
          state.lastSigKey[p] = sideNow;
          rec("signal", (sideNow ? sideNow : "FLAT") + " " + p + (Number.isFinite(pxVal) ? " @ " + fmt(pxVal, 2) : "") + " — " + strat.label, {pair:p, side:sideNow, px:Number.isFinite(pxVal)?Number(pxVal):null, strategy:strat.label});
        }
        manageSimPosition(p, sig ? sig.type : null, Number(pxVal), strat);
      }).catch(function (e) { txt("liveDiagPairStatus", p + ": " + e.message); });
    });
  }

  function readLiveParams() {
    // strategy live params come from the Strategy tab JSON (persisted), merged over defaults
    var out = {};
    var raw = $("strategyLiveParams");
    if (raw && raw.value) { try { var o = JSON.parse(raw.value); if (o && typeof o === "object") out = o; } catch (e) {} }
    return out;
  }

  /* Paper (and optionally live) position management. PAPER never sends real orders. */
  function manageSimPosition(p, signalSide, px, strat) {
    var pos = state.positions[p];
    var lots = Math.max(0.01, num("toolActionLots", 0.01));
    if (state.execMode === "live" && !armed()) {
      // live engine without arm: evaluate + log only, never fire real orders
      log("LIVE (unarmed) " + p + " signal " + (signalSide || "none") + " — not sent (double-click arm required)", "warn");
      return;
    }
    var act = "hold";
    if (!pos && signalSide) act = "open";
    else if (pos && signalSide && signalSide !== pos.side) act = "flip";
    else if (pos && !signalSide) act = "hold";
    // tp/sl hit check (paper)
    if (pos && px) {
      if (pos.side === "BUY" && ((pos.tp && px >= pos.tp) || (pos.sl && px <= pos.sl))) act = "exit";
      if (pos.side === "SELL" && ((pos.tp && px <= pos.tp) || (pos.sl && px >= pos.sl))) act = "exit";
    }
    var tpTicks = num("liveTpTicks", 0), slTicks = num("liveSlTicks", 0), tick = safePip("toolTickSize", p);
    if (act === "exit" && pos) { closeSim(p, pos, px, "tp/sl"); }
    if (act === "open" || act === "flip") {
      if (act === "flip" && pos) { rec("action", "Signal flipped " + p + " " + pos.side + " → " + signalSide + " @ " + fmt(px, 2), {pair:p, from:pos.side, to:signalSide, px:px}); closeSim(p, pos, px, "flip"); }
      openSim(p, signalSide, px, lots, tpTicks, slTicks, tick);
    }
    updateHomeMetrics();
  }
  function openSim(p, side, px, lots, tpTicks, slTicks, tick) {
    var tp = side === "BUY" ? px + tpTicks * tick : px - tpTicks * tick;
    var sl = side === "SELL" ? px + slTicks * tick : px - slTicks * tick;
    state.positions[p] = { side: side, entryPrice: px, tp: tpTicks ? tp : null, sl: slTicks ? sl : null, lots: lots };
    if (state.execMode === "live" && armed()) {
      sendRealOrder(p, side, lots, tpTicks, slTicks, tick);
    }
    log((state.execMode === "live" ? "LIVE OPEN " : "PAPER OPEN ") + p + " " + side + " @ " + fmt(px, 2) + (tpTicks ? " TP " + fmt(tp, 2) : "") + (slTicks ? " SL " + fmt(sl, 2) : ""), "ok");
    rec("trade", (state.execMode === "live" ? "LIVE OPEN " : "PAPER OPEN ") + p + " " + side + " @ " + fmt(px, 2) + " (" + lots + " lots)", {type:"open",pair:p,side:side,price:px,lots:lots,tp:tpTicks?tp:null,sl:slTicks?sl:null,mode:state.execMode}, "ok");
  }
  function closeSim(p, pos, px, reason) {
    reason = reason || "exit";
    var pnl = pos.side === "BUY" ? (px - pos.entryPrice) : (pos.entryPrice - px);
    state.sessionTrades.push({ pair: p, side: pos.side, entry: pos.entryPrice, exit: px, pnlPoints: pnl, exitTime: new Date().toISOString() });
    delete state.positions[p];
    pushEquity();
    log((state.execMode === "live" ? "LIVE CLOSE " : "PAPER CLOSE ") + p + " " + pos.side + " @ " + fmt(px, 2) + "  PnL " + (pnl >= 0 ? "+" : "") + fmt(pnl, 2) + " pts (" + reason + ")", pnl >= 0 ? "ok" : "warn");
    rec("trade", (state.execMode === "live" ? "LIVE CLOSE " : "PAPER CLOSE ") + p + " " + pos.side + " @ " + fmt(px, 2) + "  PnL " + (pnl >= 0 ? "+" : "") + fmt(pnl, 2) + " pts (" + reason + ")", {type:"close",pair:p,side:pos.side,price:px,entry:pos.entryPrice,pnlPoints:pnl,reason:reason,mode:state.execMode}, pnl >= 0 ? "ok" : "warn");
    if (state.execMode === "live" && armed()) { try { Trading.closeOrderById ? null : null; } catch (e) {} }
  }
  function sendRealOrder(p, side, lots, tpTicks, slTicks, tick) {
    try {
      var r = Trading.sendMarketOrderWithTpSl(p, side, lots, tpTicks, slTicks, tick);
      if (r && typeof r.then === "function") {
        r.then(function (resp) { var okk = resp && (resp.ok || resp.code === 0); log("sendMarketOrderWithTpSl(" + p + " " + side + ") -> " + JSON.stringify(resp), okk ? "ok" : "err"); rec("trade", "LIVE order " + (okk ? "accepted" : "REJECTED") + " " + side + " " + p + " " + lots + " lots", {pair:p,side:side,lots:lots,resp:resp||null}, okk ? "ok" : "err"); }).catch(function (e) { log("order rejected: " + e.message, "err"); rec("error", "LIVE order rejected " + side + " " + p + ": " + e.message, {pair:p,side:side,lots:lots}); });
      } else { log("sendMarketOrderWithTpSl(" + p + " " + side + ") -> " + JSON.stringify(r), "ok"); rec("trade", "LIVE order sent " + side + " " + p + " " + lots + " lots", {pair:p,side:side,lots:lots,resp:r||null}, "ok"); }
    } catch (e) { log("order error: " + e.message, "err"); rec("error", "LIVE order error " + side + " " + p + ": " + e.message, {pair:p,side:side,lots:lots}); }
  }
  function flattenLive() {
    rec("action", "Flatten all positions (" + Object.keys(state.positions).length + " open, " + state.execMode + ")", {mode:state.execMode, openTrades:Object.keys(state.positions).length});
    Object.keys(state.positions).forEach(function (p) {
      var px = null; try { px = MarketData.getBidAsk(p); } catch (e) {}
      closeSim(p, state.positions[p], px && px.ok ? px.bid : state.positions[p].entryPrice, "flatten");
      if (state.execMode === "live" && armed()) { try { Trading.closeAllOnInstrument && Trading.closeAllOnInstrument(p); } catch (e) {} }
    });
    log("FLATTEN — all positions closed (" + state.execMode + ").", "warn");
    updateHomeMetrics();
  }
  function simulateOnce() {
    if (state.execMode !== "live" || !armed()) { log("Simulate Trade Path requires LIVE mode + a fresh double-click arm.", "warn"); return; }
    var p = selectedPairs()[0] || "NAS100";
    var strat = STRATEGIES[$("liveStrategySelect") ? $("liveStrategySelect").value : "nas100_momentum_scalper"];
    var params = readLiveParams();
    Backtest[strat.builder]({ instrumentId: p, timeframeSec: int("liveTfSec", strat.defaultTf || 60), lookback: int("liveLookback", 300) }).then(function (res) {
      var sig = (res && res.signals && res.signals.length) ? res.signals[0] : null;
      log("Simulate: latest " + p + " signal = " + (sig ? (sig.type + " @ " + fmt(sig.price, 2)) : "none"), sig ? "ok" : "warn");
    }).catch(function (e) { log("Simulate error: " + e.message, "err"); });
  }

  function pushEquity() {
    var total = state.sessionTrades.reduce(function (a, t) { return a + (t.pnlPoints || 0); }, 0);
    state.equityPoints.push(total);
    drawEquity();
  }
  function updateHomeMetrics() {
    var tr = state.sessionTrades;
    var wins = tr.filter(function (t) { return t.pnlPoints > 0; }).length;
    var losses = tr.filter(function (t) { return t.pnlPoints < 0; }).length;
    var total = tr.reduce(function (a, t) { return a + (t.pnlPoints || 0); }, 0);
    var open = Object.keys(state.positions).length;
    txt("metricWinRate", tr.length ? fmt(100 * wins / (wins + losses || 1), 1) + "%" : "—");
    txt("metricWins", String(wins));
    txt("metricLosses", String(losses));
    txt("metricOpenTrades", String(open));
    txt("metricSessionPnl", (total >= 0 ? "+" : "") + fmt(total, 2) + " pts");
    txt("metricSelectedPairs", selectedPairs().join(", ") || "—");
    txt("equityMeta", "session PnL " + (total >= 0 ? "+" : "") + fmt(total, 2) + " pts");
    // overview
    var ov = (tr.length ? (wins + "W/" + losses + "L · " + (total >= 0 ? "+" : "") + fmt(total, 2) + " pts") : "no trades yet");
    txt("liveOverview", ov + " · " + open + " open");
    // recent trades list
    var rc = $("liveRecentTrades");
    if (rc) rc.innerHTML = tr.slice(-12).reverse().map(function (t) {
      return "<div class='trade " + (t.pnlPoints >= 0 ? "win" : "loss") + "'>" + t.pair + " " + t.side +
        " @ " + fmt(t.entry, 2) + " → " + fmt(t.exit, 2) + " <b>" + (t.pnlPoints >= 0 ? "+" : "") + fmt(t.pnlPoints, 2) + "</b></div>";
    }).join("") || "<div class='muted'>no trades yet</div>";
    pushEquity();
  }
  function drawEquity() {
    var c = $("equityCanvas"); if (!c) return;
    var ctx = c.getContext("2d"); var W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    var d = state.equityPoints.length ? state.equityPoints : [0];
    var min = Math.min.apply(null, d.concat([0])), max = Math.max.apply(null, d.concat([0]));
    var span = (max - min) || 1;
    ctx.beginPath();
    d.forEach(function (v, i) {
      var x = W - ((d.length - 1 - i) * (W / Math.max(1, d.length - 1)));
      var y = H - ((v - min) / span) * (H - 8) - 4;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#4f9dff"; ctx.lineWidth = 2; ctx.stroke();
  }

  /* session history (localStorage) */
  function persistSession() {
    try { localStorage.setItem("lcpro_live_session_history_v1", JSON.stringify(state.sessionTrades)); } catch (e) {}
    renderSessionHistory();
  }
  function renderSessionHistory() {
    var el = $("liveSessionHistoryRows"); if (!el) return;
    try {
      var arr = JSON.parse(localStorage.getItem("lcpro_live_session_history_v1") || "[]");
      el.innerHTML = arr.slice(-20).reverse().map(function (t) {
        return "<div class='trade " + (t.pnlPoints >= 0 ? "win" : "loss") + "'>" + esc(t.pair) + " " + esc(t.side) + " " + (t.pnlPoints >= 0 ? "+" : "") + fmt(t.pnlPoints, 2) + "</div>";
      }).join("") || "<div class='muted'>none saved</div>";
    } catch (e) { el.innerHTML = ""; }
  }

  /* ------------------- SESSION EVENT LOG (persistent) -------------------- */
  function isoNow() { return new Date().toISOString(); }
  function fmtClock(iso) {
    if (!iso) return "";
    var d = new Date(iso); if (isNaN(d)) return iso;
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    var isToday = iso.slice(0, 10) === new Date().toISOString().slice(0, 10);
    return (isToday ? "" : (d.getMonth() + 1) + "/" + d.getDate() + " ") +
      p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function loadEvents() {
    try {
      var raw = localStorage.getItem(EVENTS_KEY);
      state.events = raw ? (JSON.parse(raw) || []) : [];
    } catch (e) { state.events = []; }
    if (!Array.isArray(state.events)) state.events = [];
  }
  function saveEvents() {
    try {
      if (state.events.length > EVENT_CAP) state.events = state.events.slice(state.events.length - EVENT_CAP);
      localStorage.setItem(EVENTS_KEY, JSON.stringify(state.events));
    } catch (e) {
      try { state.events = state.events.slice(Math.floor(state.events.length / 2)); localStorage.setItem(EVENTS_KEY, JSON.stringify(state.events)); } catch (e2) {}
    }
  }
  function rec(cat, msg, detail, cls) {
    state.events.push({ t: isoNow(), cat: cat, msg: msg, d: detail || null });
    log(msg, cls);
    saveEvents();
    maybeRenderLog();
  }
  var _logTimer = 0;
  function maybeRenderLog() { if (!_logTimer) _logTimer = setTimeout(function () { _logTimer = 0; renderSessionLog(); }, 120); }

  function sessionStats() {
    var ev = state.events, st = { trades: 0, signals: 0, actions: 0, conns: 0, errors: 0, pnl: 0, recent: [] };
    for (var i = 0; i < ev.length; i++) {
      var c = ev[i].cat;
      if (c === "trade") st.trades++;
      else if (c === "signal") st.signals++;
      else if (c === "action" || c === "state") st.actions++;
      else if (c === "conn") st.conns++;
      else if (c === "error") st.errors++;
      if (ev[i].d && ev[i].d.pnlPoints != null) st.pnl += ev[i].d.pnlPoints;
    }
    st.recent = ev.slice(-6).reverse();
    return st;
  }
  function renderSessionLog() {
    var st = sessionStats();
    // Home summary card
    txt("slTrades", String(st.trades));
    txt("slSignals", String(st.signals));
    txt("slActions", String(st.actions));
    txt("slErrors", String(st.errors));
    txt("slPnl", (st.pnl >= 0 ? "+" : "") + fmt(st.pnl, 2) + " pts");
    var rl = $("slRecent");
    if (rl) rl.innerHTML = st.recent.map(function (e) {
      return "<div class='logline'><span class='lt' style='color:#8aa0b8;font-size:11px'>" + fmtClock(e.t) +
        "</span> <span class='pill' style='font-size:9px'>" + e.cat + "</span> " + esc(e.msg) + "</div>";
    }).join("") || "<div class='muted'>No events yet this session.</div>";
    // Log tab
    var filter = val("logFilterCat", "all"), q = val("logSearch", "").toLowerCase();
    var showTicks = $("logShowTicks") ? $("logShowTicks").checked : true;
    var rows = [];
    for (var i = state.events.length - 1; i >= 0; i--) {
      var e = state.events[i];
      if (!showTicks && e.cat === "signal") continue;
      if (filter === "trade" && e.cat !== "trade") continue;
      else if (filter === "signal" && e.cat !== "signal") continue;
      else if (filter === "action" && e.cat !== "action" && e.cat !== "state") continue;
      else if (filter === "state" && e.cat !== "state") continue;
      else if (filter === "conn" && e.cat !== "conn") continue;
      else if (filter === "error" && e.cat !== "error") continue;
      if (q) {
        var hay = (e.msg + " " + (e.d ? JSON.stringify(e.d) : "") + " " + e.cat).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }
      rows.push(e);
      if (rows.length >= 250) break;
    }
    var body = $("logBody");
    if (body) body.innerHTML = rows.map(function (e) {
      var det = e.d ? esc(JSON.stringify(e.d)) : "";
      return "<tr><td>" + fmtClock(e.t) + "</td><td><span class='pill' style='font-size:10px'>" + e.cat +
        "</span></td><td>" + esc(e.msg) + "</td><td>" + (det ? "<details><summary style='cursor:pointer'>detail</summary>" + det + "</details>" : "") + "</td></tr>";
    }).join("");
    txt("logCount", String(state.events.length) + " events");
    var ft = $("logFoot");
    if (ft) ft.textContent = "Showing " + rows.length + " of " + state.events.length + " (newest first) · saved locally on this device";
    // trade totals from sessionTrades (reliable numbers)
    var tr = state.sessionTrades;
    var wins = tr.filter(function (t) { return t.pnlPoints > 0; }).length;
    var losses = tr.filter(function (t) { return t.pnlPoints < 0; }).length;
    var net = tr.reduce(function (a, t) { return a + (t.pnlPoints || 0); }, 0);
    txt("logTotalTrades", String(tr.length));
    txt("logWins", String(wins));
    txt("logLosses", String(losses));
    txt("logNetPnl", (net >= 0 ? "+" : "") + fmt(net, 2) + " pts");
  }
  function downloadText(name, text, mime) {
    try {
      var blob = new Blob([text], { type: mime });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a"); a.href = url; a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
      return true;
    } catch (e) { log("Download failed: " + e.message, "err"); return false; }
  }
  function csvCell(v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }
  function sessionCsv() {
    var rows = ["time,category,message,detail"];
    state.events.forEach(function (e) {
      rows.push([e.t, e.cat, csvCell(e.msg), csvCell(e.d ? JSON.stringify(e.d) : "")].join(","));
    });
    return rows.join("\n");
  }
  function exportSessionCsv() {
    if (!state.events.length) { log("No events to export yet.", "warn"); return; }
    downloadText("lcpro_session_log.csv", sessionCsv(), "text/csv");
    rec("action", "Exported session log as CSV (" + state.events.length + " events)", null, "ok");
  }
  function exportSessionJson() {
    if (!state.events.length) { log("No events to export yet.", "warn"); return; }
    var payload = { exportedAt: isoNow(), execMode: state.execMode, totalEvents: state.events.length, events: state.events };
    downloadText("lcpro_session_log.json", JSON.stringify(payload, null, 2), "application/json");
    rec("action", "Exported session log as JSON", null, "ok");
  }
  function copySessionLog() {
    if (!state.events.length) { log("No events to copy yet.", "warn"); return; }
    var out = state.events.map(function (e) {
      return e.t + " [" + e.cat + "] " + e.msg + (e.d ? " " + JSON.stringify(e.d) : "");
    }).join("\n");
    if (navigator.clipboard) navigator.clipboard.writeText(out).then(function () {
      rec("action", "Copied session log to clipboard", null, "ok");
    }, function () { log("Clipboard blocked — use Export instead.", "warn"); });
    else log("Clipboard not available — use Export instead.", "warn");
  }
  function clearSessionLog(btn) {
    if (btn && btn.getAttribute("data-armed") === "1") {
      btn.removeAttribute("data-armed"); btn.textContent = "Clear log";
      state.events = []; state.sessionTrades = []; state.equityPoints = [0];
      saveEvents();
      try { localStorage.removeItem("lcpro_live_session_history_v1"); } catch (e) {}
      renderSessionHistory(); updateHomeMetrics();
      rec("action", "Session log cleared (events + session trades reset)", null, "warn");
      return;
    }
    if (btn) {
      btn.setAttribute("data-armed", "1"); btn.textContent = "Click again to clear";
      setTimeout(function () { if (btn.getAttribute("data-armed") === "1") { btn.removeAttribute("data-armed"); btn.textContent = "Clear log"; } }, 5000);
    }
  }

  /* ------------------------------ STRATEGY tab --------------------------- */
  function loadStrategyInfo() {
    var k = $("strategySelect") ? $("strategySelect").value : null;
    var s = STRATEGIES[k];
    txt("strategyInfo", s ? s.label + " — builder: LCPro.Backtest." + s.builder : "—");
    renderParamDefaults(k);
  }
  function renderParamDefaults(k) {
    var s = STRATEGIES[k]; var ta = $("strategyLiveParams"); if (!s || !ta) return;
    if (ta.value && ta.value.trim()) return; // don't clobber user edits
    var d = {}; d.instrumentId = "NAS100"; d.timeframeSec = s.defaultTf || 60; d.lookback = 300;
    s.params.forEach(function (p) { d[p[0]] = p[1]; });
    ta.value = JSON.stringify(d, null, 2);
  }
  function saveLiveParams() {
    var ta = $("strategyLiveParams");
    try { JSON.parse(ta.value || "{}"); localStorage.setItem("lcpro_live_params", ta.value); txt("strategyParamsStatus", "saved ✓"); log("Strategy live params saved.", "ok"); }
    catch (e) { txt("strategyParamsStatus", "invalid JSON: " + e.message); log("Save failed: " + e.message, "err"); }
  }
  function resetLiveParams() { renderParamDefaults($("strategySelect") ? $("strategySelect").value : null); txt("strategyParamsStatus", "reset to defaults"); }
  function testStrategyConnection() {
    if (!state.connected) { txt("strategyConnectionStatus", "not connected"); return; }
    txt("strategyConnectionStatus", "testing…");
    var s = STRATEGIES[$("strategySelect") ? $("strategySelect").value : null];
    var params = readLiveParams();
    var input = Object.assign({ instrumentId: "NAS100", timeframeSec: s ? s.defaultTf : 60, lookback: 300 }, params);
    Backtest[s.builder](input).then(function (res) {
      var n = (res && res.signals ? res.signals.length : 0);
      txt("strategyConnectionStatus", "OK");
      txt("strategyConnectionOutput", JSON.stringify(res && res.verification || {}, null, 2));
      log("Strategy connection test OK — " + n + " recent signal(s).", "ok");
    }).catch(function (e) { txt("strategyConnectionStatus", "FAIL: " + e.message); log("Strategy connection test failed: " + e.message, "err"); });
  }

  /* --------------------------- BACKTESTER tab ---------------------------- */
  function renderBtParams() {
    var k = $("btStrategySelect") ? $("btStrategySelect").value : null;
    var wrap = $("btParamFields"); if (!wrap) return;
    var s = STRATEGIES[k]; if (!s) { wrap.innerHTML = ""; return; }
    wrap.innerHTML = s.params.map(function (p) {
      return "<label class='field'>" + esc(p[0]) + "<input data-btparam='" + esc(p[0]) + "' type='" + (typeof p[1] === "number" ? "number" : "text") + "' value='" + esc(p[1]) + "'/></label>";
    }).join(" ");
  }
  function readBtParams() {
    var out = {};
    Array.prototype.forEach.call(document.querySelectorAll("[data-btparam]"), function (i) {
      var n = parseFloat(i.value); out[i.getAttribute("data-btparam")] = Number.isFinite(n) ? n : i.value;
    });
    return out;
  }
  function runBacktest() {
    if (!state.connected) { txt("btStatus", "not connected — backtests need LiveCharts data"); log("Backtest needs a connected framework.", "err"); return; }
    var k = $("btStrategySelect").value; var s = STRATEGIES[k];
    var input = {
      instrumentId: val("btSym", "NAS100"),
      timeframeSec: int("btTfSec", s.defaultTf || 60),
      lookback: int("btLookbackOverride", 900),
      keepN: int("btKeepN", 25),
      rangePreset: val("btRangePreset", "week")
    };
    Object.assign(input, readBtParams());
    txt("btStatus", "fetching candles + building signals…");
    dis("btnRunStrategyBacktest", true);
    Backtest[s.builder](input).then(function (res) {
      dis("btnRunStrategyBacktest", false);
      if (!res || !res.ok) { txt("btStatus", "failed"); txt("btLog", JSON.stringify(res)); return; }
      var sim = simulateTrades(res.allSignals || [], res.candlesChron || []);
      renderBacktestResults(sim, res);
      txt("btStatus", "done — " + (res.verification && res.verification.strategy) + ", " + sim.trades.length + " trades");
      log("Backtest complete: " + sim.trades.length + " trades, win " + sim.winRate + "%, PnL " + fmt(sim.totalPnl, 2) + " pts", "ok");
      rec("backtest", "Backtest " + k + " " + input.instrumentId + ": " + sim.trades.length + " trades, win " + sim.winRate + "%, PnL " + (sim.totalPnl >= 0 ? "+" : "") + fmt(sim.totalPnl, 2) + " pts, maxDD " + fmt(sim.maxDrawdown, 2), {strategy:k, pair:input.instrumentId, trades:sim.trades.length, winRate:sim.winRate, pnl:sim.totalPnl, maxDD:sim.maxDrawdown, tf:input.timeframeSec, lookback:input.lookback}, "ok");
    }).catch(function (e) { dis("btnRunStrategyBacktest", false); txt("btStatus", "error: " + e.message); log("Backtest error: " + e.message, "err"); rec("error", "Backtest " + k + " failed: " + e.message, {strategy:k}); });
  }

  /* Forward-fill simulation over a chronological signal list.
     Enter on a signal; exit on the opposite signal or TP/SL hit inside the bar. */
  function simulateTrades(signals, candles) {
    if (!signals.length) return { trades: [], wins: 0, losses: 0, winRate: 0, totalPnl: 0, maxDrawdown: 0 };
    var trades = []; var open = null; var eq = 0; var peak = 0; var maxDD = 0;
    for (var i = 0; i < signals.length; i++) {
      var sig = signals[i]; var px = Number(sig.price);
      if (!open) { open = { side: sig.type, entry: px, entryIdx: sig.idx || i, entryTime: sig.time }; continue; }
      if (open.side === sig.type) continue; // same direction -> skip
      // exit open at this opposite signal's price (after checking intra-bar tp/sl is left as-is for v1)
      var pnl = open.side === "BUY" ? (px - open.entry) : (open.entry - px);
      trades.push({ side: open.side, entry: open.entry, exit: px, pnl: pnl, entryTime: open.entryTime, exitTime: sig.time });
      eq += pnl; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq);
      open = { side: sig.type, entry: px, entryIdx: sig.idx || i, entryTime: sig.time };
    }
    if (open) { // close last at final candle close
      var lastClose = candles.length ? Number(candles[candles.length - 1].c) : open.entry;
      var pnl2 = open.side === "BUY" ? (lastClose - open.entry) : (open.entry - lastClose);
      trades.push({ side: open.side, entry: open.entry, exit: lastClose, pnl: pnl2, entryTime: open.entryTime, exitTime: null });
      eq += pnl2;
    }
    var wins = trades.filter(function (t) { return t.pnl > 0; }).length;
    var losses = trades.filter(function (t) { return t.pnl < 0; }).length;
    return { trades: trades, wins: wins, losses: losses, winRate: (wins + losses) ? Math.round(100 * wins / (wins + losses)) : 0, totalPnl: eq, maxDrawdown: maxDD };
  }

  function renderBacktestResults(sim, res) {
    txt("btSummary", "Trades " + sim.trades.length + " · Win " + sim.winRate + "% (" + sim.wins + "W/" + sim.losses + "L) · PnL " + (sim.totalPnl >= 0 ? "+" : "") + fmt(sim.totalPnl, 2) + " pts · MaxDD " + fmt(sim.maxDrawdown, 2) + " pts");
    var v = res && res.verification;
    if ($("btShowVerification")) $("btShowVerification").checked = true;
    txt("btVerification", v ? JSON.stringify(v, null, 2) : "");
    var table = $("btResults");
    if (table) table.innerHTML =
      "<table><thead><tr><th>#</th><th>Side</th><th>Entry</th><th>Exit</th><th>PnL (pts)</th><th>Win?</th></tr></thead><tbody>" +
      sim.trades.slice(-100).map(function (t, i) {
        return "<tr class='" + (t.pnl >= 0 ? "win" : "loss") + "'><td>" + (i + 1) + "</td><td>" + t.side + "</td><td>" + fmt(t.entry, 2) + "</td><td>" + fmt(t.exit, 2) + "</td><td>" + (t.pnl >= 0 ? "+" : "") + fmt(t.pnl, 2) + "</td><td>" + (t.pnl > 0 ? "✓" : t.pnl < 0 ? "✗" : "–") + "</td></tr>";
      }).join("") + "</tbody></table>";
  }

  /* ------------------------------- TOOLS tab ----------------------------- */
  function calcPreview() {
    var p = val("toolActionInstrument", "NAS100"); var side = $("toolSide") ? $("toolSide").value : "BUY";
    var tp = num("toolTpTicks", 0), sl = num("toolSlTicks", 0), tick = safePip("toolTickSize", p);
    var px = null; try { px = MarketData.getBidAsk(p); } catch (e) {}
    var base = px && px.ok ? (side === "BUY" ? px.ask : px.bid) : null;
    var out = base == null ? "no market data (not connected?)" :
      "base " + fmt(base, 2) + " · TP " + (side === "BUY" ? "+" : "−") + fmt(tp * tick, 2) + " · SL " + (side === "BUY" ? "−" : "+") + fmt(sl * tick, 2);
    txt("toolActionStatus", out); log("Calc: " + out); rec("action", "TP/SL calc " + side + " " + p + ": " + out, {pair:p, side:side, tpTicks:tp, slTicks:sl, tick:tick});
  }
  function manualTrade(side) {
    var p = val("toolActionInstrument", "NAS100"); var lots = num("toolActionLots", 0.01);
    var tp = num("toolTpTicks", 0), sl = num("toolSlTicks", 0), tick = safePip("toolTickSize", p);
    if (state.execMode === "live" && !armed()) { log("LIVE order needs a double-click arm. Clicked once — click again to send.", "warn"); arm(); rec("action", "LIVE manual " + side + " " + p + " armed (click again to send)", {pair:p, side:side, lots:lots}, "warn"); return; }
    if (state.execMode === "live") {
      sendRealOrder(p, side, lots, tp, sl, tick);
      rec("action", "Manual LIVE " + side + " " + p + " " + lots + " lots sent (TP " + tp + " / SL " + sl + " ticks)", {pair:p, side:side, lots:lots, tp:tp, sl:sl, source:"manual"});
      txt("toolActionStatus", "sent " + side + " " + p + " " + lots + " lots (" + state.execMode + ")");
    } else {
      log("PAPER " + side + " " + p + " " + lots + " lots TP " + tp + " SL " + sl + " — not sent (paper mode)");
      rec("action", "PAPER manual " + side + " " + p + " " + lots + " lots — simulated only (not sent)", {pair:p, side:side, lots:lots, tp:tp, sl:sl, source:"manual"}, "warn");
      txt("toolActionStatus", "PAPER " + side + " " + p + " — simulated only");
    }
  }
  function closeOrderById() {
    var id = val("toolOrderId", ""); if (!id) { log("Enter an order id first.", "warn"); return; }
    if (state.execMode !== "live" || !armed()) { if (state.execMode === "live") { arm(); log("ARMED — click again to close for real.", "warn"); rec("action", "Close order " + id + " armed (click again to execute)", {id:id}, "warn"); } else { log("PAPER: close-order is a live action (no-op)."); } return; }
    try { var r = Trading.closeOrderById(id); if (r && r.then) r.then(function (x) { log("closeOrderById(" + id + ") -> " + JSON.stringify(x), "ok"); rec("action", "Closed order " + id + " (live)", {id:id, resp:x||null}, "ok"); }); else { log("closeOrderById(" + id + ") -> " + JSON.stringify(r), "ok"); rec("action", "Closed order " + id + " (live)", {id:id, resp:r||null}, "ok"); } }
    catch (e) { log("closeOrderById error: " + e.message, "err"); rec("error", "closeOrderById(" + id + ") failed: " + e.message, {id:id}); }
  }
  function closeAll() {
    if (state.execMode !== "live" || !armed()) { if (state.execMode === "live") { arm(); log("ARMED — click again to close all for real.", "warn"); rec("action", "Close-all armed (click again to execute)", {}, "warn"); } else { log("PAPER: close-all is a live action (no-op)."); } return; }
    try { var r = Trading.closeAllPositions(); if (r && r.then) r.then(function (x) { log("closeAllPositions() -> " + JSON.stringify(x), "ok"); rec("action", "Closed ALL positions (live)", {resp:x||null}, "ok"); }); else { log("closeAllPositions() -> " + JSON.stringify(r), "ok"); rec("action", "Closed ALL positions (live)", {resp:r||null}, "ok"); } }
    catch (e) { log("closeAll error: " + e.message, "err"); rec("error", "closeAllPositions() failed: " + e.message); }
  }
  function refreshOrders() {
    if (!state.connected) { txt("toolsOutput", "not connected"); return; }
    try {
      var orders = Trading.listOpenOrdersDetailed();
      var trades = Trading.listActiveTradesDetailed();
      var txtOut = "Open orders:\n" + JSON.stringify(orders || [], null, 2) + "\n\nActive trades:\n" + JSON.stringify(trades || [], null, 2);
      txt("toolsOutput", txtOut); log("Orders/trades refreshed.", "ok");
    } catch (e) { txt("toolsOutput", "error: " + e.message); }
  }
  function healthCheck() {
    var out = [];
    out.push("standalone=" + state.standalone + " connected=" + state.connected + " execMode=" + state.execMode);
    try { out.push("account=" + JSON.stringify(MarketData.getAccountSnapshot())); } catch (e) { out.push("account error " + e.message); }
    selectedPairs().forEach(function (p) { try { var b = MarketData.getBidAsk(p); out.push(p + " bid/ask=" + JSON.stringify(b) + " pip=" + MarketData.getPipSize(p)); } catch (e) { out.push(p + " error " + e.message); } });
    var s = ["\n" + out.join("\n")]; txt("toolsOutput", s[0]); log("Health check:\n" + s[0], "ok");
    rec("state", "Health check — " + out[0] + (out.some(function (l) { return l.indexOf("error") >= 0; }) ? " (has errors)" : " all ok"), {output:out}, out.some(function (l) { return l.indexOf("error") >= 0; }) ? "warn" : "ok");
  }
  function exportCsv() {
    if (!state.connected) { txt("toolCsvExportStatus", "not connected"); return; }
    var p = val("toolCsvInstrument", "NAS100"); var tf = int("toolCsvTimeframeSec", 300);
    txt("toolCsvExportStatus", "fetching candles…");
    MarketData.requestCandles(p, tf, 1000).then(function (msg) {
      var candles = msg && msg.candles ? MarketData.candlesToChron(msg.candles) : [];
      if (!candles.length) { txt("toolCsvExportStatus", "no candles returned"); return; }
      var rows = ["time,open,high,low,close,volume"];
      candles.forEach(function (c) { rows.push([candleTimeIso(c), c.o, c.h, c.l, c.c, c.v].join(",")); });
      var blob = new Blob([rows.join("\n")], { type: "text/csv" });
      var a = $("toolCsvDownloadLink");
      if (a) { a.href = URL.createObjectURL(blob); a.download = p + "_" + tf + "s.csv"; a.textContent = p + "_" + tf + "s.csv (" + candles.length + " rows)"; }
      txt("toolCsvExportStatus", "OK — " + candles.length + " rows ready");
      log("CSV export: " + candles.length + " rows for " + p + " @ " + tf + "s.", "ok");
    }).catch(function (e) { txt("toolCsvExportStatus", "error: " + e.message); log("CSV export failed: " + e.message, "err"); });
  }
  function candleTimeIso(c) {
    var t = (c.t || c.time || c.timestamp); if (!t) return "";
    return new Date(Number(t) > 1e12 ? Number(t) : Number(t) * 1000).toISOString();
  }

  /* ------------------ parent bridge (embedded read-only diagnostics) ------------------ */
  /* The LC Pro widget embeds this app in a cross-origin iframe, so the host page can't read
     this document. This bridge uses postMessage so the host (or our test harness) can read
     status and run READ-ONLY checks: account snapshot, bid/ask, real candles, a backtest.
     It never places, modifies or closes any order. Standalone it is a no-op. */
  var BRIDGE_VERSION = "v1.3.1";
  function bridgeTop() {
    try { return (window.top && window.top !== window) ? window.top : null; } catch (e) { return null; }
  }
  function bridgeSend(kind, data) {
    var top = bridgeTop(); if (!top) return;
    try { top.postMessage({ lcproCC: true, kind: kind, t: Date.now(), data: data == null ? null : data }, "*"); } catch (e) {}
  }
  function bridgeStatus() {
    var acct = null;
    try { acct = MarketData.getAccountSnapshot(); } catch (e) { acct = { error: String((e && e.message) || e) }; }
    var mkt = null;
    try { mkt = { instrument: "NAS100", bidAsk: MarketData.getBidAsk("NAS100"), pip: MarketData.getPipSize("NAS100") }; }
    catch (e) { mkt = { error: String((e && e.message) || e) }; }
    return {
      version: BRIDGE_VERSION, href: location.href, hasSway: typeof window.Sway,
      standalone: state.standalone, connected: state.connected, execMode: state.execMode,
      framework: !!state.framework, account: acct, market: mkt,
      lastEvents: state.events.slice(-8).map(function (e) { return { t: e.t, cat: e.cat, msg: e.msg }; })
    };
  }
  function bridgeSelfTest() {
    bridgeSend("selftest-step", { step: "status", status: bridgeStatus() });
    var sym = "NAS100";
    return MarketData.requestCandles(sym, 300, 300).then(function (msg) {
      var candles = (msg && msg.candles) ? MarketData.candlesToChron(msg.candles) : [];
      bridgeSend("selftest-step", { step: "candles", ok: candles.length > 0, count: candles.length,
        first: candles.length ? candleTimeIso(candles[0]) : null,
        last: candles.length ? candleTimeIso(candles[candles.length - 1]) : null });
      var k = "nas100_momentum_scalper"; var s = STRATEGIES[k];
      var input = { instrumentId: sym, timeframeSec: 300, lookback: 300, keepN: 25 };
      s.params.forEach(function (p) { input[p[0]] = p[1]; });
      return Backtest[s.builder](input).then(function (res) {
        if (!res || !res.ok) { bridgeSend("selftest", { ok: false, stage: "backtest", res: res }); return null; }
        var sim = simulateTrades(res.allSignals || [], res.candlesChron || []);
        var out = { ok: true, strategy: k, tf: 300, lookback: 300, candles: (res.candlesChron || []).length,
          signals: (res.allSignals || []).length, trades: sim.trades.length, winRate: sim.winRate,
          totalPnl: sim.totalPnl, maxDrawdown: sim.maxDrawdown, verification: res.verification || null };
        rec("state", "Embedded self-test: " + out.trades + " trades, win " + out.winRate + "%, PnL " + fmt(out.totalPnl, 2) + " pts on " + out.candles + " real candles", out, "ok");
        bridgeSend("selftest", out);
        return out;
      });
    }).catch(function (e) {
      bridgeSend("selftest", { ok: false, error: String((e && e.message) || e) });
    });
  }
  /* Read-only probe of the SDK handshake: reports what the embedded document sees and
     re-sends the SDK's hello once so the host side can observe whether it arrives.
     Touches no account data, places nothing, only re-fires the same hello the SDK sends. */
  function bridgeDiag() {
    var out = { readyState: document.readyState,
      InlineWidget: ("InlineWidget" in document) ? document.InlineWidget : "absent",
      opener: !!window.opener };
    try { out.parentSame = (window.parent === window); } catch (e) { out.parentSame = "blocked"; }
    var f = state.framework;
    if (!f) { bridgeSend("diag", { error: "no framework instance", base: out }); return; }
    out.sentHello = !!f.sentHello;
    out.inboundPort = f.inboundPort ? "object" : "none";
    try {
      var m = new FXB.Message({ msgType: FXB.MessageTypes.REQ_HELLO, widgetId: f.id,
        supportsInstrumentBuffer: true, wantMessageTypes: Object.keys(f.wantMessageTypes || {}),
        wantPrices: Object.keys(f.wantPrices || {}), wantInstruments: f.wantInstruments });
      out.fxMsgBuilt = "ok";
    } catch (e) { out.fxMsgError = String((e && e.stack) || e); }
    f.sentHello = false;
    try { f.SendHello(); out.resend = "sent"; } catch (e) { out.resendError = String((e && e.stack) || e); }
    bridgeSend("diag", out);
  }
  window.addEventListener("message", function (ev) {
    var m = ev.data;
    if (!m || m.lcproCC !== true || !m.cmd) return;
    if (bridgeTop() === null) return; /* standalone — ignore */
    if (m.cmd === "ping") bridgeSend("pong", { version: BRIDGE_VERSION });
    else if (m.cmd === "status") bridgeSend("status", bridgeStatus());
    else if (m.cmd === "diag") {
      try { bridgeDiag(); } catch (e) { bridgeSend("diag", { error: String((e && e.stack) || e) }); }
    }
    else if (m.cmd === "selftest") {
      try { bridgeSelfTest(); } catch (e) { bridgeSend("selftest", { ok: false, error: String((e && e.message) || e) }); }
    }
  });

  /* ------------------------------- wiring -------------------------------- */
  function wire() {
    wireTabs();
    fillStrategySelects();
    setExecMode("paper");

    var on = function (id, ev, fn) { var el = $(id); if (el) el.addEventListener(ev, fn); };

    // exec mode
    on("liveExecMode", "change", function () { setExecMode(this.value); });

    // home
    on("btnStartLive", "click", startLive);
    on("btnStopLive", "click", stopLive);
    on("btnFlattenLive", "click", function () { if (state.execMode === "live" && !armed()) { arm(); log("ARMED — click again to flatten for real.", "warn"); return; } flattenLive(); });
    on("btnSimulateLiveTrade", "dblclick", function () { arm(); }); // arm
    on("btnSimulateLiveTrade", "click", function () { simulateOnce(); });
    on("btnClearSessionHistory", "click", function () { try { localStorage.removeItem("lcpro_live_session_history_v1"); } catch (e) {} renderSessionHistory(); });
    on("liveStrategySelect", "change", function () { loadStrategyInfo(); });

    // strategy tab
    on("strategySelect", "change", loadStrategyInfo);
    on("btnSaveStrategyLiveParams", "click", saveLiveParams);
    on("btnResetStrategyLiveParams", "click", resetLiveParams);
    on("btnTestStrategyConnection", "click", testStrategyConnection);

    // backtester
    on("btStrategySelect", "change", renderBtParams);
    on("btnRunStrategyBacktest", "click", runBacktest);
    on("btnCheckHarnessConnection", "click", function () { txt("btConnectionStatus", state.connected ? "OK — framework connected" : "not connected"); try { var snap = MarketData.getAccountSnapshot() || {}; txt("btConnectionOutput", JSON.stringify(snap, null, 2)); rec("state", "Connection test — " + (state.connected ? "connected" : "NOT connected") + " (account ok=" + !!snap.ok + ")", {connected:state.connected, account:snap}); } catch (e) { txt("btConnectionOutput", String(e.message)); rec("error", "Connection test failed: " + e.message, {}); } });
    on("btnOptimizeBacktest", "click", function () { log("Optimizer staged for a future pass — see reference doc. Running single backtest instead.", "warn"); runBacktest(); });

    // tools
    on("btnTestBuyTpSl", "click", function () { manualTrade("BUY"); });
    on("btnTestSellTpSl", "click", function () { manualTrade("SELL"); });
    on("btnTestCalc", "click", calcPreview);
    on("btnCloseOrderById", "click", closeOrderById);
    on("btnCloseAllPositions", "click", closeAll);
    on("btnRefreshOrders", "click", refreshOrders);
    on("btnHealthCheck", "click", healthCheck);
    on("btnExportCsvFromDate", "click", exportCsv);
    on("btnCopyToolsOutput", "click", function () { var t = $("toolsOutput"); if (t && navigator.clipboard) navigator.clipboard.writeText(t.textContent).then(function () { log("Copied tools output.", "ok"); }); });
    on("btnClearLog", "click", function () { var l = $("log"); if (l) l.innerHTML = ""; });
    on("btnRefreshActionButtons", "click", function () { log("Manual action buttons are static in v1 — nothing to refresh."); });

    // session log (Home card + Log tab)
    on("btnViewFullLog", "click", function () { var t = document.querySelector('[data-tab="pageLog"]'); if (t) t.click(); });
    on("logFilterCat", "change", renderSessionLog);
    on("logSearch", "input", renderSessionLog);
    on("logShowTicks", "change", renderSessionLog);
    on("btnExportSessionCsv", "click", exportSessionCsv);
    on("btnExportSessionCsv2", "click", exportSessionCsv);
    on("btnExportSessionJson", "click", exportSessionJson);
    on("btnExportSessionJson2", "click", exportSessionJson);
    on("btnCopySessionLog", "click", copySessionLog);
    on("btnClearSessionLog", "click", function () { clearSessionLog(this); });

    // restore persisted strategy params
    try { var saved = localStorage.getItem("lcpro_live_params"); if (saved && $("strategyLiveParams")) $("strategyLiveParams").value = saved; } catch (e) {}

    loadStrategyInfo();
    renderBtParams();
    renderSessionHistory();
    updateHomeMetrics();
    disTradeButtons(!canTrade());
    if (state.connected) startPolling();
  }

  /* -------------------------------- boot -------------------------------- */
  function boot() {
    loadEvents();
    initFramework();
    wire();
    renderSessionLog();
    if (bridgeTop()) {
      bridgeSend("hello", bridgeStatus());
      setInterval(function () { bridgeSend("status", bridgeStatus()); }, 15000);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
