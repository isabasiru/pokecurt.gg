(() => {
  "use strict";

  const E = window.PokecrutEngine;
  if (!E) return;

  const MSG_SOURCE = "pokecrut-ext-main";
  const CMD_SOURCE = "pokecrut-ext-ui";

  const state = {
    ctx: null,
    rules: null,
    data: null,
    snapshot: null,
    selected: [],
    camera: null,
    waveTracker: null,
    domWaveReport: null,
    meta: {
      meSlot: 0,
      playerNames: [],
      otherHumanCount: 0,
      isMultiplayer: false,
      isSpectating: false,
      speed: 1,
      paused: false,
      tickHz: 20,
      lockstepCatchup: false,
      configText: "",
      incomeText: "",
      search: "",
      dark: false
    },
    activeTab: "eff",
    collapsed: true,
    calcInit: false,
    previewWave: 30,
    pos: { left: 12, top: 52 },
    autoOpts: {
      autoUpgrade: false,
      autoCatch: false,
      autoTrade: false,
      autoPosition: false,
      formationPreset: "balanced",
      autoSell: false,
      qualityFocus: true,
      strictSPriority: true,
      ballAutoSolo: true,
      ballAutoMulti: false,
      arenaOverlay: true,
      minGoldReserve: 0
    },
    aiConfig: {
      provider: "auto",
      tokensText: "",
      customEndpoint: "",
      customModel: "",
      nineRouterEnabled: false,
      nineRouterEndpoint: "http://localhost:20128/v1/chat/completions",
      nineRouterToken: "",
      nineRouterModel: "",
      fallbackKeyless: true,
      aiAutoPin: true,
      autoWaveConsult: true
    },
    aiState: {
      loading: false,
      testing: false,
      lastWaveConsulted: -1,
      lastSignature: "",
      providerId: "",
      providerLabel: "Keyless Cloud Free",
      model: "",
      tokenMasked: "",
      latencyMs: 0,
      inTok: 0,
      outTok: 0,
      modelStat: null,
      pastKnowledgeUsed: 0,
      error: "",
      testStatus: "",
      headline: "",
      recommendedAction: "",
      urgency: "HOLD",
      advice: [],
      goldLockTarget: 0,
      pinnedIds: new Set(),
      skipIds: new Set()
    },
    modelStats: {},
    matchKnowledge: [],
    matchSession: null,
    manualPinnedIds: new Set(),
    manualSkipIds: new Set(),
    migratedEvoKeys: new Set(),
    queuedBreakActions: new Map(), // key -> { type, unit, to, slot, label }
    lastClaimedBallKey: "",
    fillerDetailsOpen: false,
    autoExec: {
      countdownKey: "",
      catchesSentInCountdown: 0,
      sellsSentInCountdown: 0,
      lastCatchAtMs: 0,
      pendingGoldSpent: 0,
      pendingGoldExpireAt: 0,
      lastGoldSeen: null,
      skipUnits: new Set(),
      skipWilds: new Set(),
      skipTrades: new Set(),
      skipMoves: new Set(),
      skipSells: new Set(),
      seenUnitWave: new Map(),
      status: "OFF",
      log: []
    }
  };

  function pushLog(msg) {
    state.autoExec.log.unshift(msg);
    if (state.autoExec.log.length > 7) state.autoExec.log.length = 7;
  }

  function loadStoredSettings() {
    try {
      chrome.storage?.local?.get?.(
        ["pokecrutAutoOpts", "pokecrutAiConfig", "pokecrutModelStats", "pokecrutMatchKnowledge"],
        (res) => {
          if (res?.pokecrutAutoOpts) {
            state.autoOpts = { ...state.autoOpts, ...res.pokecrutAutoOpts };
          }
          if (res?.pokecrutAiConfig) {
            state.aiConfig = { ...state.aiConfig, ...res.pokecrutAiConfig };
          }
          if (res?.pokecrutModelStats) {
            state.modelStats = res.pokecrutModelStats;
          }
          if (Array.isArray(res?.pokecrutMatchKnowledge)) {
            state.matchKnowledge = res.pokecrutMatchKnowledge;
          }
          syncAutoUi();
          maybeRunLast5sAuto();
          scheduleRender(true);
        }
      );
      chrome.storage?.onChanged?.addListener?.((changes, area) => {
        if (area !== "local") return;
        if (changes.pokecrutAiConfig?.newValue) {
          state.aiConfig = { ...state.aiConfig, ...changes.pokecrutAiConfig.newValue };
          scheduleRender(true);
        }
        if (changes.pokecrutAutoOpts?.newValue) {
          state.autoOpts = { ...state.autoOpts, ...changes.pokecrutAutoOpts.newValue };
          syncAutoUi();
          maybeRunLast5sAuto();
          scheduleRender(true);
        }
        if (changes.pokecrutModelStats?.newValue) {
          state.modelStats = changes.pokecrutModelStats.newValue;
          if (state.activeTab === "ai") scheduleRender(true);
        }
        if (changes.pokecrutMatchKnowledge?.newValue) {
          state.matchKnowledge = changes.pokecrutMatchKnowledge.newValue;
          if (state.activeTab === "ai") scheduleRender(true);
        }
      });
    } catch {
      // Ignore storage errors outside extension context
    }
  }

  function saveAutoOpts() {
    try {
      chrome.storage?.local?.set?.({ pokecrutAutoOpts: state.autoOpts });
    } catch {
      // Ignore storage errors
    }
  }

  function saveAiConfig() {
    try {
      chrome.storage?.local?.set?.({ pokecrutAiConfig: state.aiConfig });
    } catch {
      // Ignore storage errors
    }
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmt(n, digits = 1) {
    if (!Number.isFinite(n)) return "∞";
    return Number(n).toLocaleString("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits
    });
  }

  function detectModeAndIncome() {
    const q = new URLSearchParams(state.meta.search || "");
    const modes = Object.keys(state.rules?.modes || {});
    let modeKey = q.get("mode");
    if (!modeKey || !modes.includes(modeKey)) {
      const cfg = (state.meta.configText || "").toLowerCase();
      if (cfg.includes("fast duel")) modeKey = "fastDuel";
      else if (cfg.includes("survival easy")) modeKey = "survivalEasy";
      else if (cfg.includes("survival normal")) modeKey = "survivalNormal";
      else if (cfg.includes("survival hard")) modeKey = "survivalHard";
      else if (cfg.includes("survival old")) modeKey = "survivalOld";
      else modeKey = "duel";
    }
    const me = state.snapshot?.players?.[state.meta.meSlot];
    let income = me?.income ?? q.get("income") ?? state.rules?.economy?.modes?.[modeKey]?.incomeOptions?.[0] ?? 0;
    if (income !== "bounty" && !Number.isFinite(Number(income))) income = 0;
    let seed = null;
    const rawSeed = q.get("seed") ?? state.meta.seed ?? state.snapshot?.seed;
    if (rawSeed !== null && rawSeed !== undefined && rawSeed !== "" && Number.isInteger(Number(rawSeed))) {
      seed = Number(rawSeed);
    } else if (state.meta.configText) {
      const m =
        String(state.meta.configText).match(/\bseed[:\s=#]*(-?\d+)\b/i) ||
        String(state.meta.configText).match(/#(\d{5,})\b/);
      if (m && Number.isInteger(Number(m[1]))) seed = Number(m[1]);
    }
    const attackOrder =
      q.get("attackOrder") ??
      state.meta.attackOrder ??
      (/\bsequence\b/i.test(state.meta.configText || "") ? "sequence" : /\brandom\b/i.test(state.meta.configText || "") ? "random" : null);
    return { modeKey, income, seed, attackOrder };
  }

  function currentAnalysisOpts() {
    const { attackOrder } = detectModeAndIncome();
    return {
      qualityFocus: state.autoOpts.qualityFocus !== false,
      strictSPriority: state.autoOpts.strictSPriority !== false,
      aiAutoPin: state.aiConfig.aiAutoPin !== false,
      attackOrder,
      manualPinnedIds: state.manualPinnedIds,
      manualSkipIds: state.manualSkipIds,
      aiPinnedIds: state.aiState.pinnedIds,
      aiSkipIds: state.aiState.skipIds,
      aiGoldLockTarget: state.aiConfig.aiAutoPin !== false ? state.aiState.goldLockTarget : 0
    };
  }

  async function loadInitialData() {
    try {
      const [rulesRes, dataRes] = await Promise.all([
        fetch(chrome.runtime.getURL("data/rules.json")),
        fetch(chrome.runtime.getURL("data/fallback-data.json"))
      ]);
      state.rules = await rulesRes.json();
      state.data = await dataRes.json();
      state.ctx = E.buildContext(state.data, state.rules);
      scheduleRender(true);
    } catch (err) {
      console.error("[Pokecrut+AI] Failed loading extension data:", err);
    }
  }

  // Host + Shadow DOM
  const host = document.createElement("div");
  host.id = "pokecrut-tac-host";
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host { all: initial; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 12px; color: #2b2b2b; }
      .wrap {
        width: 425px; max-width: calc(100vw - 20px); max-height: 85vh;
        display: flex; flex-direction: column;
        background: #F3EBDD; color: #2b2b2b;
        border: 1.5px solid #2b2b2b; border-radius: 10px;
        box-shadow: 0 8px 26px rgba(0,0,0,0.38);
        overflow: hidden;
      }
      .wrap.dark { background: #1E2422; color: #E8E1D2; border-color: #6B7872; }
      .wrap.collapsed { width: auto; }
      .hdr {
        display: flex; align-items: center; gap: 4px; padding: 6px 9px; flex-wrap: wrap;
        background: #232826; color: #F3EBDD; cursor: grab; user-select: none;
      }
      .hdr:active { cursor: grabbing; }
      .hdr b { font-size: 12px; letter-spacing: 0.2px; white-space: nowrap; flex-shrink: 0; }
      .ai-tag { color: #7EE787; font-weight: 800; }
      .pill {
        background: #3B8FD9; color: #fff; font-weight: 700; font-size: 10.5px;
        padding: 1px 6px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
      }
      .pill.warn { background: #E0714A; }
      .pill.ok { background: #2E6B2A; }
      .pill.auto { background: #6A3BD9; max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
      .pill.sync { background: #36454F; font-family: ui-monospace, Consolas, monospace; font-size: 10px; }
      .pill.ball {
        background: #D62828; color: #fff; cursor: pointer; border: 1px solid #FFD166;
        animation: ballPulse 0.85s infinite alternate;
      }
      @keyframes ballPulse {
        from { transform: scale(1); box-shadow: 0 0 0 rgba(214,40,40,0.4); }
        to { transform: scale(1.06); box-shadow: 0 0 10px rgba(255,209,102,0.85); }
      }
      .hdr .sp { flex: 1; min-width: 4px; }
      .hbtn {
        background: rgba(255,255,255,0.14); color: #F3EBDD; border: 1px solid rgba(255,255,255,0.28);
        border-radius: 5px; padding: 2px 7px; font-size: 11px; cursor: pointer; flex-shrink: 0;
      }
      .hbtn:hover { background: rgba(255,255,255,0.25); }
      .tabs {
        display: flex; border-bottom: 1px solid #D9CDB0; background: #E6DDC6;
      }
      .wrap.dark .tabs { background: #252C29; border-bottom-color: #3A4440; }
      .tab {
        flex: 1; border: none; background: transparent; color: inherit;
        padding: 6px 3px; font-size: 11px; font-weight: 600; cursor: pointer;
        border-bottom: 2.5px solid transparent; white-space: nowrap;
      }
      .tab.on { border-bottom-color: #3B8FD9; color: #1d5d96; background: rgba(59,143,217,0.1); }
      .wrap.dark .tab.on { color: #8AC4FF; }
      .body { overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
      .card {
        background: #FBF7EE; border: 1px solid #D9CDB0; border-radius: 7px; padding: 7px 8px;
      }
      .wrap.dark .card { background: #252C29; border-color: #3A4440; }
      .card.ball-card {
        border: 1.5px solid #D62828; background: rgba(214,40,40,0.1);
      }
      .card.lock-card {
        border: 1.5px solid #D99B26; background: rgba(217,155,38,0.11);
      }
      .card.ai-card {
        border: 1.5px solid #3B8FD9; background: rgba(59,143,217,0.08);
      }
      .card h4 { margin: 0 0 5px; font-size: 11px; text-transform: uppercase; color: #6B6558; letter-spacing: 0.4px; }
      .wrap.dark .card h4 { color: #A39D8F; }
      .row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
      .stat { display: flex; flex-direction: column; }
      .stat small { font-size: 10px; color: #6B6558; }
      .wrap.dark .stat small { color: #A39D8F; }
      .stat b { font-size: 13px; }
      .badge {
        display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 700;
      }
      .b-now { background: #2E6B2A; color: #fff; }
      .b-hold { background: #D99B26; color: #1b1b1b; }
      .pbar { height: 6px; border-radius: 99px; background: rgba(128,128,128,0.22); overflow: hidden; margin-top: 3px; }
      .pfill { height: 100%; border-radius: 99px; transition: width 0.2s ease; }
      .b-wait { background: #6B6558; color: #fff; }
      .b-save { background: #3B8FD9; color: #fff; }
      .b-atk { background: #B8431A; color: #fff; }
      .b-tgt { background: #6A3BD9; color: #fff; }
      .b-stier { background: #1E5631; color: #B7F7C2; border: 1px solid #3FA34D; }
      .b-skip { background: rgba(120,120,120,0.22); color: #888; }
      .item {
        border-bottom: 1px dashed #D9CDB0; padding: 5px 0;
      }
      .wrap.dark .item { border-bottom-color: #3A4440; }
      .item:last-child { border-bottom: none; padding-bottom: 0; }
      .muted { color: #6B6558; font-size: 11px; }
      .wrap.dark .muted { color: #A39D8F; }
      .alert {
        background: rgba(184,67,26,0.12); border-left: 3px solid #B8431A;
        padding: 4px 7px; border-radius: 4px; font-size: 11px; margin-bottom: 4px;
      }
      .tip {
        background: rgba(59,143,217,0.12); border-left: 3px solid #3B8FD9;
        padding: 4px 7px; border-radius: 4px; font-size: 11px; margin-bottom: 4px;
      }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th, td { text-align: right; padding: 3px 4px; border-bottom: 1px solid #D9CDB0; }
      .wrap.dark th, .wrap.dark td { border-bottom-color: #3A4440; }
      th:first-child, td:first-child { text-align: left; }
      input, select, textarea, button.btn {
        font: inherit; padding: 3px 6px; border-radius: 5px;
        border: 1px solid #8A8170; background: #fff; color: #2b2b2b;
      }
      .wrap.dark input, .wrap.dark select, .wrap.dark textarea, .wrap.dark button.btn {
        background: #1B201E; color: #E8E1D2; border-color: #4D5954;
      }
      textarea { resize: vertical; min-height: 48px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
      button.btn { cursor: pointer; font-weight: 600; font-size: 11px; }
      button.btn:hover:not(:disabled) { filter: brightness(1.08); }
      button.btn:disabled { opacity: 0.48; cursor: not-allowed; }
      button.btn.act-go {
        background: #2E6B2A; color: #fff; border-color: #2E6B2A;
      }
      button.btn.act-queue {
        background: #6A3BD9; color: #fff; border-color: #6A3BD9;
      }
      button.btn.act-ball {
        background: #D62828; color: #fff; border-color: #FFD166; font-weight: 700;
      }
      button.btn.mini {
        padding: 1px 5px; font-size: 10px; border-radius: 4px;
      }
      button.btn.pin-on {
        background: #D99B26; color: #1b1b1b; border-color: #D99B26;
      }
      button.btn.skip-on {
        background: #B8431A; color: #fff; border-color: #B8431A;
      }
      .scroll-box { max-height: 170px; overflow-y: auto; }
      .mono { font-family: ui-monospace, Consolas, monospace; }
      label.fld { display: flex; flex-direction: column; gap: 2px; font-size: 11px; }
      .switch { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; cursor: pointer; }
      .switch input { margin: 0; accent-color: #2E6B2A; }
      [hidden] { display: none !important; }
    </style>
    <div class="wrap collapsed" id="wrap">
      <div class="hdr" id="drag-hdr" title="Drag to move · Alt+X to toggle">
        <b>Pokecrut<span class="ai-tag">+AI</span></b>
        <span class="badge b-stier" id="hdr-ver" title="Versi terbaru v2.2: Arena Overlay + Smart Trade/Snipe + Duel Counter + Boss TTK">v2.2</span>
        <span class="pill" id="hdr-pill">Loading</span>
        <span class="pill sync" id="hdr-sync" hidden>20Hz</span>
        <button class="pill ball" id="hdr-ball" type="button" hidden title="Klik untuk langsung klaim Pokeball Hunt!">🔴 BALL!</button>
        <span class="pill auto" id="hdr-auto" hidden></span>
        <span class="sp"></span>
        <button class="hbtn" id="btn-toggle" type="button">Open</button>
      </div>
      <div class="tabs" id="tabs" hidden>
        <button class="tab on" data-tab="eff" type="button">⚡ S-Prio</button>
        <button class="tab" data-tab="meta" type="button">📐 Formasi</button>
        <button class="tab" data-tab="ai" type="button">🤖 AI</button>
        <button class="tab" data-tab="pat" type="button">🎯 Pattern</button>
        <button class="tab" data-tab="ply" type="button">👥 Player</button>
        <button class="tab" data-tab="calc" type="button">🧮 Manual</button>
      </div>
      <div class="body" id="body" hidden>
        <div id="pane-eff">
          <div class="card" id="auto-card" style="margin-bottom:8px;">
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <h4 style="margin:0;">🤖 S-PRIORITAS + Gold Lock + Real-Time Control</h4>
              <span class="badge b-stier" id="sprio-chip">S-PRIO AKTIF</span>
            </div>
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <label class="switch"><input type="checkbox" id="opt-auto-upg" /> Auto Upg</label>
              <label class="switch"><input type="checkbox" id="opt-auto-catch" /> Auto Catch</label>
              <label class="switch"><input type="checkbox" id="opt-auto-trade" /> Auto Trade</label>
              <label class="switch"><input type="checkbox" id="opt-auto-pos" /> Auto Posisi</label>
              <label class="switch" title="Jual unit filler lemah untuk percepat upgrade S-Carry"><input type="checkbox" id="opt-auto-sell" /> Auto Sell</label>
            </div>
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <label class="switch" title="Tampilkan tanda prioritas unit & panah DuelPos langsung di arena"><input type="checkbox" id="opt-overlay" checked /> 🗺️ Overlay</label>
              <label class="switch" title="Hanya upgrade 1-2 Hyper-Carry, 1 Aura, 1 Main Tank & jalur Trade; unit B/Filler 100% di-skip!"><input type="checkbox" id="opt-sprio" /> Super Ketat S-Prioritas</label>
              <label class="switch" title="AI ikut mengunci unit S-Prioritas & Gold Lock otomatis"><input type="checkbox" id="opt-ai-pin" /> 📌 AI Auto-Pin</label>
            </div>
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <label class="switch" title="Auto-klaim Pokeball Hunt saat main Solo / lawan Bot (default aktif)"><input type="checkbox" id="opt-ball-solo" /> 🔴 Ball Solo</label>
              <label class="switch" title="Opsional: Auto-klaim Pokeball Hunt di Multiplayer room"><input type="checkbox" id="opt-ball-mp" /> 🔴 Ball Multi</label>
              <label class="switch" title="Utamakan kualitas unit inti daripada kuantitas"><input type="checkbox" id="opt-quality" /> Quality&gt;Qty</label>
              <label class="row" style="gap:3px; margin:0;">
                <span class="muted">Res</span>
                <input id="opt-reserve" type="number" min="0" step="10" value="0" style="width:46px;" title="Minimal gold yang disisakan" />
              </label>
            </div>
            <div id="auto-status" class="muted">Siap — tombol 1-klik [⚡] aktif kapan saja.</div>
            <div id="auto-log" class="muted" style="margin-top:3px; font-size:10px;"></div>
          </div>
          <div id="eff-dyn"></div>
        </div>
        <div id="pane-meta" hidden></div>
        <div id="pane-ai" hidden></div>
        <div id="pane-pat" hidden></div>
        <div id="pane-ply" hidden></div>
        <div id="pane-calc" hidden></div>
      </div>
    </div>
  `;

  document.body.appendChild(host);

  const $wrap = shadow.getElementById("wrap");
  const $tabs = shadow.getElementById("tabs");
  const $body = shadow.getElementById("body");
  const $pill = shadow.getElementById("hdr-pill");
  const $hdrSync = shadow.getElementById("hdr-sync");
  const $hdrBall = shadow.getElementById("hdr-ball");
  const $hdrAuto = shadow.getElementById("hdr-auto");
  const $toggle = shadow.getElementById("btn-toggle");
  const $effDyn = shadow.getElementById("eff-dyn");
  const $sprioChip = shadow.getElementById("sprio-chip");
  const $optAutoUpg = shadow.getElementById("opt-auto-upg");
  const $optAutoCatch = shadow.getElementById("opt-auto-catch");
  const $optAutoTrade = shadow.getElementById("opt-auto-trade");
  const $optAutoPos = shadow.getElementById("opt-auto-pos");
  const $optAutoSell = shadow.getElementById("opt-auto-sell");
  const $optSPrio = shadow.getElementById("opt-sprio");
  const $optAiPin = shadow.getElementById("opt-ai-pin");
  const $optBallSolo = shadow.getElementById("opt-ball-solo");
  const $optBallMp = shadow.getElementById("opt-ball-mp");
  const $optOverlay = shadow.getElementById("opt-overlay");

  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.id = "pokecrut-arena-overlay";
  overlayCanvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483000;";
  document.documentElement.appendChild(overlayCanvas);
  const overlayCtx = overlayCanvas.getContext("2d");

  function drawArenaOverlay() {
    if (!overlayCtx) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
      overlayCanvas.width = w;
      overlayCanvas.height = h;
    }
    overlayCtx.clearRect(0, 0, w, h);
    if (state.autoOpts.arenaOverlay === false || !state.ctx || !state.snapshot || !state.camera) return;

    const cam = state.camera;
    const toScreen = (wx, wy) => ({
      x: cam.left + (wx * cam.k + cam.e) / cam.dpr,
      y: cam.top + (wy * cam.k + cam.f) / cam.dpr
    });

    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const res = E.analyzeUpgrades(state.ctx, state.snapshot, state.meta.meSlot, modeKey, income, state.waveTracker, seed, currentAnalysisOpts());
    const prioMap = new Map((res?.squadPrioritySummary || []).map((s) => [s.unitId, s]));
    const myDefs = (state.snapshot.units || []).filter((u) => u.player === state.meta.meSlot && u.side === "defender" && u.alive !== false);

    overlayCtx.save();
    overlayCtx.font = "bold 11px system-ui, Segoe UI, sans-serif";
    overlayCtx.textAlign = "center";
    for (const u of myDefs) {
      const sp = toScreen(u.x, u.y);
      if (sp.x < -40 || sp.x > w + 40 || sp.y < -40 || sp.y > h + 40) continue;
      const p = prioMap.get(u.id);
      const role = p?.sRole || "SKIP-FILLER";
      let color = "rgba(184, 67, 26, 0.55)";
      let tag = "SKIP";
      if (role === "S-PIN" || role === "S-CARRY-1" || role === "S-CARRY-2" || role === "S-AI-PIN") {
        color = "#D99B26";
        tag = "👑 CARRY";
      } else if (role === "S-TRADE") {
        color = "#8B5CF6";
        tag = "🔄 TRADE";
      } else if (role === "S-AURA") {
        color = "#2563EB";
        tag = "🔵 AURA";
      } else if (role === "S-TANK") {
        color = "#10B981";
        tag = "🛡️ TANK";
      }
      const rad = Math.max(12, Math.min(26, 28 * (cam.k / cam.dpr)));
      overlayCtx.beginPath();
      overlayCtx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
      overlayCtx.strokeStyle = color;
      overlayCtx.lineWidth = role.startsWith("S-") ? 2.5 : 1.2;
      overlayCtx.stroke();

      const pillW = overlayCtx.measureText(tag).width + 8;
      overlayCtx.fillStyle = "rgba(17, 24, 39, 0.78)";
      overlayCtx.fillRect(sp.x - pillW / 2, sp.y - rad - 16, pillW, 14);
      overlayCtx.fillStyle = "#fff";
      overlayCtx.fillText(tag, sp.x, sp.y - rad - 5);
    }

    if (state.snapshot.phase === "countdown") {
      const form = E.planFormation(state.ctx, state.snapshot, state.meta.meSlot, { modeKey, seed, formationPreset: state.autoOpts.formationPreset });
      overlayCtx.strokeStyle = "rgba(16, 185, 129, 0.85)";
      overlayCtx.lineWidth = 2;
      overlayCtx.setLineDash([5, 4]);
      for (const mv of form.moves || []) {
        const u = myDefs.find((d) => d.id === mv.unit);
        if (!u) continue;
        const p1 = toScreen(u.x, u.y);
        const p2 = toScreen(mv.x, mv.y);
        overlayCtx.beginPath();
        overlayCtx.moveTo(p1.x, p1.y);
        overlayCtx.lineTo(p2.x, p2.y);
        overlayCtx.stroke();
        overlayCtx.beginPath();
        overlayCtx.arc(p2.x, p2.y, 4, 0, Math.PI * 2);
        overlayCtx.fillStyle = "#10B981";
        overlayCtx.fill();
      }
    }
    overlayCtx.restore();
  }
  const $optQuality = shadow.getElementById("opt-quality");
  const $optReserve = shadow.getElementById("opt-reserve");
  const $autoStatus = shadow.getElementById("auto-status");
  const $autoLog = shadow.getElementById("auto-log");
  const panes = {
    eff: shadow.getElementById("pane-eff"),
    meta: shadow.getElementById("pane-meta"),
    ai: shadow.getElementById("pane-ai"),
    pat: shadow.getElementById("pane-pat"),
    ply: shadow.getElementById("pane-ply"),
    calc: shadow.getElementById("pane-calc")
  };

  // Click-safe DOM render coalescing so 20Hz-80Hz ticks never swallow button clicks or form typing
  let pointerDownInside = false;
  let renderTimer = null;
  let lastDomRenderMs = 0;

  $body.addEventListener("pointerdown", () => {
    pointerDownInside = true;
  });
  window.addEventListener("pointerup", () => {
    if (pointerDownInside) {
      pointerDownInside = false;
      // Defer re-render until after click event finishes dispatching on the target button
      setTimeout(() => {
        if (!pointerDownInside) scheduleRender(false);
      }, 40);
    }
  });

  function isEditingInput() {
    const ae = shadow.activeElement;
    if (!ae) return false;
    const tag = ae.tagName;
    return (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && ae !== $optReserve;
  }

  function scheduleRender(immediate = false) {
    updateHeaderBar();
    if (state.collapsed) return;
    if (pointerDownInside || (isEditingInput() && !immediate)) {
      return;
    }
    const now = performance.now();
    const minInterval = 110;
    if (immediate || now - lastDomRenderMs >= minInterval) {
      if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
      }
      lastDomRenderMs = now;
      renderOpenPane();
      return;
    }
    if (!renderTimer) {
      renderTimer = setTimeout(() => {
        renderTimer = null;
        if (!pointerDownInside) {
          lastDomRenderMs = performance.now();
          renderOpenPane();
        }
      }, minInterval - (now - lastDomRenderMs));
    }
  }

  function syncAutoUi() {
    $optAutoUpg.checked = !!state.autoOpts.autoUpgrade;
    $optAutoCatch.checked = !!state.autoOpts.autoCatch;
    $optAutoTrade.checked = !!state.autoOpts.autoTrade;
    $optAutoPos.checked = !!state.autoOpts.autoPosition;
    $optAutoSell.checked = !!state.autoOpts.autoSell;
    $optSPrio.checked = state.autoOpts.strictSPriority !== false;
    $optAiPin.checked = state.aiConfig.aiAutoPin !== false;
    $optBallSolo.checked = state.autoOpts.ballAutoSolo !== false;
    $optBallMp.checked = !!state.autoOpts.ballAutoMulti;
    if ($optOverlay) $optOverlay.checked = state.autoOpts.arenaOverlay !== false;
    $optQuality.checked = state.autoOpts.qualityFocus !== false;
    if (shadow.activeElement !== $optReserve) {
      $optReserve.value = String(state.autoOpts.minGoldReserve || 0);
    }
    $sprioChip.textContent =
      state.autoOpts.strictSPriority !== false
        ? state.aiConfig.aiAutoPin !== false && state.aiState.pinnedIds.size > 0
          ? `📌 S-PRIO + AI (${state.aiState.pinnedIds.size})`
          : "👑 S-PRIO + LOCK"
        : "STANDAR";
    $sprioChip.className = state.autoOpts.strictSPriority !== false ? "badge b-stier" : "badge b-wait";

    const parts = [];
    if (state.autoOpts.autoUpgrade) parts.push("UPG");
    if (state.autoOpts.autoCatch) parts.push("CATCH");
    if (state.autoOpts.autoTrade) parts.push("TRADE");
    if (state.autoOpts.autoPosition) parts.push("POS");
    if (state.autoOpts.autoSell) parts.push("SELL");
    $hdrAuto.hidden = parts.length === 0;
    $hdrAuto.textContent = parts.length > 2 ? `AUTO:${parts.length}` : parts.length ? `AUTO:${parts.join("+")}` : "";
    $hdrAuto.title = parts.length ? `Auto aktif: ${parts.join(" + ")}` : "";
    $autoStatus.textContent = state.autoExec.status;
    $autoLog.innerHTML = state.autoExec.log.length
      ? state.autoExec.log.map((l) => `<div>• ${esc(l)}</div>`).join("")
      : "";
  }

  $optAutoUpg.addEventListener("change", () => {
    state.autoOpts.autoUpgrade = $optAutoUpg.checked;
    saveAutoOpts();
    syncAutoUi();
  });
  $optAutoCatch.addEventListener("change", () => {
    state.autoOpts.autoCatch = $optAutoCatch.checked;
    saveAutoOpts();
    syncAutoUi();
  });
  $optAutoTrade.addEventListener("change", () => {
    state.autoOpts.autoTrade = $optAutoTrade.checked;
    saveAutoOpts();
    syncAutoUi();
  });
  $optAutoPos.addEventListener("change", () => {
    state.autoOpts.autoPosition = $optAutoPos.checked;
    saveAutoOpts();
    syncAutoUi();
  });
  $optAutoSell.addEventListener("change", () => {
    state.autoOpts.autoSell = $optAutoSell.checked;
    saveAutoOpts();
    syncAutoUi();
  });
  $optSPrio.addEventListener("change", () => {
    state.autoOpts.strictSPriority = $optSPrio.checked;
    saveAutoOpts();
    syncAutoUi();
    scheduleRender(true);
  });
  $optAiPin.addEventListener("change", () => {
    state.aiConfig.aiAutoPin = $optAiPin.checked;
    saveAiConfig();
    syncAutoUi();
    scheduleRender(true);
  });
  $optBallSolo.addEventListener("change", () => {
    state.autoOpts.ballAutoSolo = $optBallSolo.checked;
    saveAutoOpts();
    if (state.autoOpts.ballAutoSolo) handleRealtimePokeball();
    syncAutoUi();
    scheduleRender(true);
  });
  $optBallMp.addEventListener("change", () => {
    state.autoOpts.ballAutoMulti = $optBallMp.checked;
    saveAutoOpts();
    if (state.autoOpts.ballAutoMulti) handleRealtimePokeball();
    syncAutoUi();
    scheduleRender(true);
  });
  $optOverlay?.addEventListener("change", () => {
    state.autoOpts.arenaOverlay = $optOverlay.checked;
    saveAutoOpts();
    drawArenaOverlay();
  });
  $optQuality.addEventListener("change", () => {
    state.autoOpts.qualityFocus = $optQuality.checked;
    saveAutoOpts();
    scheduleRender(true);
  });
  $optReserve.addEventListener("input", () => {
    state.autoOpts.minGoldReserve = Math.max(0, Number($optReserve.value) || 0);
    saveAutoOpts();
  });

  $hdrBall.addEventListener("click", (e) => {
    e.stopPropagation();
    claimPokeballNow("Klik Header");
  });

  function setCollapsed(val) {
    state.collapsed = val;
    $wrap.classList.toggle("collapsed", val);
    $tabs.hidden = val;
    $body.hidden = val;
    $toggle.textContent = val ? "Open" : "Min";
    if (!val) scheduleRender(true);
  }

  $toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    setCollapsed(!state.collapsed);
  });

  shadow.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      shadow.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b === btn));
      for (const [k, el] of Object.entries(panes)) el.hidden = k !== state.activeTab;
      scheduleRender(true);
    });
  });

  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.key.toLowerCase() === "x") {
      e.preventDefault();
      setCollapsed(!state.collapsed);
    }
  });

  // Dragging
  let drag = null;
  shadow.getElementById("drag-hdr").addEventListener("pointerdown", (e) => {
    if (e.target === $toggle || e.target === $hdrBall) return;
    drag = { sx: e.clientX, sy: e.clientY, left: state.pos.left, top: state.pos.top };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  shadow.getElementById("drag-hdr").addEventListener("pointermove", (e) => {
    if (!drag) return;
    state.pos.left = Math.max(4, Math.min(window.innerWidth - 140, drag.left + (e.clientX - drag.sx)));
    state.pos.top = Math.max(4, Math.min(window.innerHeight - 40, drag.top + (e.clientY - drag.sy)));
    host.style.left = `${state.pos.left}px`;
    host.style.top = `${state.pos.top}px`;
  });
  shadow.getElementById("drag-hdr").addEventListener("pointerup", () => {
    drag = null;
  });

  function sendInstantCommand(cmd, logMsg) {
    window.postMessage(
      {
        source: CMD_SOURCE,
        type: "instantAction",
        command: { ...cmd, player: state.meta.meSlot }
      },
      "*"
    );
    if (cmd?.type === "trade" && state.matchSession && logMsg) {
      state.matchSession.trades.push(String(logMsg).slice(0, 48));
      if (state.matchSession.trades.length > 8) state.matchSession.trades.shift();
    }
    if (logMsg) {
      pushLog(logMsg);
      syncAutoUi();
    }
  }

  function claimPokeballNow(reasonLabel = "Manual") {
    if (!state.snapshot?.pokeball) return;
    const bKey = `${state.snapshot.wave}:${Math.round(state.snapshot.pokeball.x)}:${Math.round(state.snapshot.pokeball.y)}`;
    state.lastClaimedBallKey = bKey;
    sendInstantCommand({ type: "pokeball" }, `[🔴 Ball · ${reasonLabel}] Klaim Pokeball Hunt!`);
  }

  function handleRealtimePokeball() {
    const ball = state.snapshot?.pokeball;
    if (!ball) return;
    if (state.meta.isSpectating) return;
    const bKey = `${state.snapshot.wave}:${Math.round(ball.x)}:${Math.round(ball.y)}`;
    if (state.lastClaimedBallKey === bKey) return;

    const shouldAutoClaim = state.meta.isMultiplayer
      ? !!state.autoOpts.ballAutoMulti
      : state.autoOpts.ballAutoSolo !== false;

    if (shouldAutoClaim) {
      state.lastClaimedBallKey = bKey;
      sendInstantCommand(
        { type: "pokeball" },
        `[🔴 Auto-Ball ${state.meta.isMultiplayer ? "MP" : "Solo"}] Klaim Pokeball (${Math.round(ball.x)}, ${Math.round(ball.y)})`
      );
    }
  }

  function migrateEvolutionIds() {
    const evos = state.waveTracker?.recentEvolutions;
    if (!Array.isArray(evos) || !evos.length) return;
    for (const ev of evos) {
      const mKey = `${ev.tick}:${ev.fromId}:${ev.toId}`;
      if (state.migratedEvoKeys.has(mKey)) continue;
      state.migratedEvoKeys.add(mKey);
      if (state.migratedEvoKeys.size > 80) {
        const first = state.migratedEvoKeys.values().next().value;
        state.migratedEvoKeys.delete(first);
      }
      if (state.manualPinnedIds.has(ev.fromId)) {
        state.manualPinnedIds.delete(ev.fromId);
        state.manualPinnedIds.add(ev.toId);
      }
      if (state.manualSkipIds.has(ev.fromId)) {
        state.manualSkipIds.delete(ev.fromId);
        state.manualSkipIds.add(ev.toId);
      }
      if (state.aiState.pinnedIds.has(ev.fromId)) {
        state.aiState.pinnedIds.delete(ev.fromId);
        state.aiState.pinnedIds.add(ev.toId);
      }
      if (state.aiState.skipIds.has(ev.fromId)) {
        state.aiState.skipIds.delete(ev.fromId);
        state.aiState.skipIds.add(ev.toId);
      }
      if (state.autoExec.seenUnitWave.has(ev.fromId)) {
        state.autoExec.seenUnitWave.set(ev.toId, state.autoExec.seenUnitWave.get(ev.fromId));
      }
      // Migrate queued wave-break upgrade if unit evolved
      const oldQKey = `upg:${ev.fromId}`;
      if (state.queuedBreakActions.has(oldQKey)) {
        state.queuedBreakActions.delete(oldQKey);
      }
    }
  }

  function flushQueuedBreakActions() {
    if (!state.snapshot || state.snapshot.phase !== "countdown") return;
    if (state.queuedBreakActions.size === 0) return;
    const cmds = [];
    for (const [, act] of state.queuedBreakActions.entries()) {
      cmds.push({ ...act, player: state.meta.meSlot });
      pushLog(`[⚡ Antri Jeda] Eksekusi ${act.label}`);
    }
    state.queuedBreakActions.clear();
    if (cmds.length) {
      window.postMessage({ source: CMD_SOURCE, type: "instantBatch", commands: cmds }, "*");
      syncAutoUi();
    }
  }

  $body.addEventListener("focusout", () => {
    setTimeout(() => {
      if (!isEditingInput() && !pointerDownInside) scheduleRender(false);
    }, 20);
  });

  // Delegated 1-click actions across all HUD panes
  shadow.addEventListener("change", (e) => {
    const presetSel = e.target.closest("#opt-pos-preset");
    if (presetSel) {
      state.autoOpts.formationPreset = presetSel.value || "balanced";
      presetSel.blur();
      saveAutoOpts();
      drawArenaOverlay();
      scheduleRender(true);
    }
  });

  shadow.addEventListener("click", (e) => {
    const focusBtn = e.target.closest("[data-focus-slot]");
    if (focusBtn) {
      window.postMessage({ source: CMD_SOURCE, type: "focusPlayer", slot: Number(focusBtn.dataset.focusSlot) }, "*");
      return;
    }
    if (e.target.closest("[data-open-wr]")) {
      window.postMessage({ source: CMD_SOURCE, type: "openWaveReport" }, "*");
      return;
    }
    if (e.target.closest("[data-claim-ball]")) {
      claimPokeballNow("1-Klik HUD");
      scheduleRender(true);
      return;
    }
    const upgBtn = e.target.closest("[data-act-upg]");
    if (upgBtn) {
      const unitId = Number(upgBtn.dataset.actUpg);
      const toId = upgBtn.dataset.toId || "";
      const label = upgBtn.dataset.label || `Unit #${unitId}`;
      if (!Number.isInteger(unitId) || !state.snapshot) return;
      if (state.snapshot.phase === "countdown") {
        sendInstantCommand({ type: "upgrade", unit: unitId, to: toId }, `[⚡ 1-Klik] Upgrade ${label}`);
      } else {
        const qKey = `upg:${unitId}`;
        if (state.queuedBreakActions.has(qKey)) {
          state.queuedBreakActions.delete(qKey);
          pushLog(`[Batal Antri] ${label}`);
        } else {
          state.queuedBreakActions.set(qKey, { type: "upgrade", unit: unitId, to: toId, label });
          pushLog(`[⏳ Antri Jeda] Upgrade ${label} akan jalan otomatis begitu wave selesai`);
        }
        syncAutoUi();
        scheduleRender(true);
      }
      return;
    }
    const catchBtn = e.target.closest("[data-act-catch]");
    if (catchBtn) {
      const wildId = Number(catchBtn.dataset.actCatch);
      const label = catchBtn.dataset.label || `Wild #${wildId}`;
      if (!Number.isInteger(wildId)) return;
      sendInstantCommand({ type: "catch", wild: wildId }, `[⚡ 1-Klik] Catch ${label}`);
      return;
    }
    const rockBtn = e.target.closest("[data-act-rock]");
    if (rockBtn) {
      const wildId = Number(rockBtn.dataset.actRock);
      const label = rockBtn.dataset.label || `Wild #${wildId}`;
      if (!Number.isInteger(wildId)) return;
      sendInstantCommand({ type: "releaseWild", wild: wildId }, `[🪨 Usir] ${label} (0g)`);
      return;
    }
    const tradeBtn = e.target.closest("[data-act-trade]");
    if (tradeBtn) {
      const slot = Number(tradeBtn.dataset.actTrade);
      const label = tradeBtn.dataset.label || `-t${slot}`;
      if (!Number.isInteger(slot) || !state.snapshot) return;
      if (state.snapshot.phase === "countdown") {
        sendInstantCommand({ type: "trade", slot }, `[⚡ 1-Klik] Trade ${label}`);
      } else {
        const qKey = `trade:${slot}`;
        if (state.queuedBreakActions.has(qKey)) {
          state.queuedBreakActions.delete(qKey);
        } else {
          state.queuedBreakActions.set(qKey, { type: "trade", slot, label: `Trade ${label}` });
          pushLog(`[⏳ Antri Jeda] Trade ${label} akan dieksekusi saat jeda`);
        }
        syncAutoUi();
        scheduleRender(true);
      }
      return;
    }
    const pinBtn = e.target.closest("[data-pin-unit]");
    if (pinBtn) {
      const uid = Number(pinBtn.dataset.pinUnit);
      if (!Number.isInteger(uid)) return;
      if (state.manualPinnedIds.has(uid)) {
        state.manualPinnedIds.delete(uid);
      } else {
        state.manualPinnedIds.add(uid);
        state.manualSkipIds.delete(uid);
      }
      syncAutoUi();
      scheduleRender(true);
      return;
    }
    const skipBtn = e.target.closest("[data-skip-unit]");
    if (skipBtn) {
      const uid = Number(skipBtn.dataset.skipUnit);
      if (!Number.isInteger(uid)) return;
      if (state.manualSkipIds.has(uid)) {
        state.manualSkipIds.delete(uid);
      } else {
        state.manualSkipIds.add(uid);
        state.manualPinnedIds.delete(uid);
      }
      syncAutoUi();
      scheduleRender(true);
      return;
    }
    if (e.target.closest("[data-duel-counter]")) {
      if (!state.ctx || !state.snapshot) return;
      const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
      const curA = E.analyzeUpgrades(state.ctx, state.snapshot, state.meta.meSlot, modeKey, income, state.waveTracker, seed, currentAnalysisOpts());
      const dc = E.analyzeDuelOpponent(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.meta.playerNames, curA, attackOrder);
      if (dc?.commands?.length) {
        window.postMessage({ source: CMD_SOURCE, type: "instantBatch", commands: dc.commands }, "*");
        pushLog(`[Duel Counter] ${dc.commands.map((c) => c.label).join(" + ")}`);
        syncAutoUi();
      }
      return;
    }
    if (e.target.closest("[data-apply-pos]")) {
      if (!state.ctx || !state.snapshot || state.snapshot.phase !== "countdown") return;
      const { modeKey, seed, attackOrder } = detectModeAndIncome();
      const form = E.planFormation(state.ctx, state.snapshot, state.meta.meSlot, { modeKey, seed, formationPreset: state.autoOpts.formationPreset });
      if (form.moves.length) {
        window.postMessage({ source: CMD_SOURCE, type: "manualMove", commands: form.moves }, "*");
        pushLog(`[Manual] Rapikan ${form.moves.length} posisi unit`);
        syncAutoUi();
      }
      return;
    }
    if (e.target.closest("[data-ask-ai]")) {
      requestAiCoach(true);
      return;
    }
    if (e.target.closest("[data-test-ai]")) {
      testAiConnection();
      return;
    }
    if (e.target.closest("[data-clear-pins]")) {
      state.manualPinnedIds.clear();
      state.manualSkipIds.clear();
      state.aiState.pinnedIds.clear();
      state.aiState.skipIds.clear();
      state.aiState.goldLockTarget = 0;
      pushLog("[Pin] Reset semua Pin & Skip prioritas");
      syncAutoUi();
      scheduleRender(true);
    }
  });

  function buildAiPayload() {
    if (!state.ctx || !state.snapshot) return null;
    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const res = E.analyzeUpgrades(
      state.ctx,
      state.snapshot,
      state.meta.meSlot,
      modeKey,
      income,
      state.waveTracker,
      seed,
      currentAnalysisOpts()
    );
    if (!res) return null;
    const me = state.snapshot.players?.[state.meta.meSlot];
    const myDefs = (state.snapshot.units || []).filter(
      (u) => u.player === state.meta.meSlot && u.side === "defender"
    );
    const defenders = myDefs.map((u) => {
      const st = state.ctx.stages.get(u.unitId);
      const prio = (res.squadPrioritySummary || []).find((s) => s.unitId === u.id);
      const cand = res.candidates.find((c) => c.unitId === u.id);
      return {
        id: u.id,
        species: st?.species || u.species,
        level: st?.level || 1,
        type: st?.type || "",
        value: st?.pointValue || 0,
        role: prio?.sRole || "SKIP-FILLER",
        maxCeilingDps: Math.round(prio?.maxCeilingDps || 0),
        nextUpgrade: cand ? `${cand.toSpecies} lv${cand.toLevel} (${cand.cost}g, +${Math.round(cand.deltaDps)} DPS)` : "MAX"
      };
    });
    return {
      mode: modeKey,
      wave: res.wave,
      phase: state.snapshot.phase,
      gold: res.gold,
      lives: me?.lives ?? 0,
      income: res.ecoHold.income,
      interest: res.ecoHold.interest,
      interestFloor: res.goldLock?.interestFloorGold ?? 0,
      readinessPct: Math.round((res.pattern?.readinessRatio ?? 1) * 100),
      emergencyMode: res.emergencyMode,
      radar: res.waveAnticipation?.scanSummary || "",
      threats: (res.pattern?.threats || []).slice(0, 3),
      topUpgrades: (res.sPriorityCandidates?.length ? res.sPriorityCandidates : res.candidates || []).slice(0, 3).map((c) => ({
        unitId: c.unitId,
        label: c.label,
        cost: c.cost,
        affordable: !!c.affordable,
        deltaDps: Math.round(c.deltaDps || 0)
      })),
      trades: (res.trades || [])
        .filter((t) => t.verdict === "TRADE SEKARANG" || t.verdict === "EVOLVE → TRADE" || t.verdict === "CATCH → TRADE")
        .slice(0, 3)
        .map((t) => ({
          slot: t.slot,
          give: `${t.giveSpecies} lv${t.giveLevel}`,
          offer: `${t.offerSpecies} lv${t.offerLevel}`,
          verdict: t.verdict,
          maxDps: Math.round(t.offerMaxDps)
        })),
      wildTop: (res.wildOptions || []).slice(0, 3).map((w) => ({
        species: w.species,
        price: w.price,
        chancePct: Math.round((w.chance || 0) * 100),
        verdict: w.wildVerdict || "OPSI"
      })),
      defenders
    };
  }

  function syncAiConfigFromDom() {
    const el = panes.ai;
    if (!el || !el.querySelector("#ai-prov")) return;
    state.aiConfig.provider = el.querySelector("#ai-prov")?.value || "auto";
    state.aiConfig.customModel = el.querySelector("#ai-model")?.value?.trim() || "";
    const ep = el.querySelector("#ai-endpoint");
    if (ep) state.aiConfig.customEndpoint = ep.value.trim();
    state.aiConfig.tokensText = el.querySelector("#ai-tokens")?.value || "";
    state.aiConfig.nineRouterEnabled = !!el.querySelector("#ai-9r-enabled")?.checked;
    state.aiConfig.nineRouterEndpoint = el.querySelector("#ai-9r-endpoint")?.value?.trim() || "http://localhost:20128/v1/chat/completions";
    state.aiConfig.nineRouterToken = el.querySelector("#ai-9r-token")?.value?.trim() || "";
    state.aiConfig.nineRouterModel = el.querySelector("#ai-9r-model")?.value?.trim() || "";
    state.aiConfig.aiAutoPin = !!el.querySelector("#ai-autopin")?.checked;
    state.aiConfig.autoWaveConsult = !!el.querySelector("#ai-autowave")?.checked;
    state.aiConfig.fallbackKeyless = !!el.querySelector("#ai-fallback")?.checked;
  }

  function requestAiCoach(force = false) {
    if (state.aiState.loading) return;
    syncAiConfigFromDom();
    const payload = buildAiPayload();
    if (!payload) {
      state.aiState.error = "Masuk ke match terlebih dahulu untuk analisis AI Coach.";
      scheduleRender(true);
      return;
    }
    const sig = `${payload.mode}:W${payload.wave}:${payload.defenders.map((d) => `${d.id}-${d.level}`).join(",")}:${Math.floor(payload.gold / 100)}`;
    if (!force && sig === state.aiState.lastSignature) return;

    state.aiState.loading = true;
    state.aiState.error = "";
    scheduleRender(true);

    try {
      chrome.runtime.sendMessage(
        {
          type: "aiCoach",
          force,
          signature: sig,
          config: state.aiConfig,
          payload
        },
        (resp) => {
          state.aiState.loading = false;
          if (chrome.runtime.lastError || !resp?.ok) {
            state.aiState.error =
              resp?.error || chrome.runtime.lastError?.message || "Gagal menghubungi AI — memakai S-Prioritas Lokal.";
            scheduleRender(true);
            return;
          }
          state.aiState.lastSignature = sig;
          state.aiState.lastWaveConsulted = payload.wave;
          state.aiState.providerId = resp.providerId || "";
          state.aiState.providerLabel = resp.providerLabel || "Cloud AI";
          state.aiState.model = resp.model || "";
          state.aiState.tokenMasked = resp.tokenMasked || "";
          state.aiState.latencyMs = resp.latencyMs || 0;
          state.aiState.inTok = resp.inTok || 0;
          state.aiState.outTok = resp.outTok || 0;
          state.aiState.modelStat = resp.modelStat || null;
          state.aiState.pastKnowledgeUsed = resp.pastKnowledgeUsed || 0;
          const r = resp.result || {};
          state.aiState.headline = r.headline || "";
          state.aiState.recommendedAction = r.recommendedAction || "";
          state.aiState.urgency = r.urgency || "HOLD";
          state.aiState.advice = Array.isArray(r.advice) ? r.advice : [];
          state.aiState.goldLockTarget = Number(r.goldLockTarget) || 0;
          state.aiState.pinnedIds = new Set(r.pinnedUnitIds || []);
          state.aiState.skipIds = new Set(r.skipUnitIds || []);
          pushLog(
            `[🤖 AI ${resp.providerLabel}] Pin ${state.aiState.pinnedIds.size} unit · ${state.aiState.urgency}`
          );
          syncAutoUi();
          maybeRunLast5sAuto();
          scheduleRender(true);
        }
      );
    } catch (err) {
      state.aiState.loading = false;
      state.aiState.error = err?.message || "Runtime extension belum siap";
      scheduleRender(true);
    }
  }

  function testAiConnection() {
    if (state.aiState.testing) return;
    syncAiConfigFromDom();
    state.aiState.testing = true;
    state.aiState.testStatus = "Menguji koneksi AI…";
    scheduleRender(true);
    try {
      chrome.runtime.sendMessage({ type: "aiTest", config: state.aiConfig }, (resp) => {
        state.aiState.testing = false;
        if (chrome.runtime.lastError || !resp?.ok) {
          state.aiState.testStatus = `❌ Gagal: ${resp?.error || chrome.runtime.lastError?.message || "Error"}`;
        } else {
          const iqTxt = resp.modelStat?.avgIq ? ` · IQ ${resp.modelStat.avgIq}` : "";
          const ioTxt = resp.inTok ? ` · ${resp.inTok}/${resp.outTok}t` : "";
          state.aiState.testStatus = `✅ Aktif: ${resp.providerLabel} · ${resp.model} (${resp.latencyMs}ms${ioTxt}${iqTxt} · ${resp.keylessUsed ? "Keyless Free" : `Token ${resp.tokenMasked}`})`;
        }
        scheduleRender(true);
      });
    } catch (err) {
      state.aiState.testing = false;
      state.aiState.testStatus = `❌ ${err?.message || err}`;
      scheduleRender(true);
    }
  }

  function renderPokeballBanner(pokeballInfo) {
    const recentEvt = state.waveTracker?.pokeballEvents?.[0];
    if (!pokeballInfo?.active) {
      if (recentEvt && recentEvt.kind === "claimed_me") {
        return `<div class="tip">🔴 <b>Pokeball Hunt:</b> ${esc(recentEvt.detail)}</div>`;
      }
      return "";
    }
    const modeLabel = state.meta.isMultiplayer ? "Multiplayer" : "Solo/Bot";
    const autoOn = state.meta.isMultiplayer ? !!state.autoOpts.ballAutoMulti : state.autoOpts.ballAutoSolo !== false;
    return `
      <div class="card ball-card">
        <div class="row" style="justify-content:space-between; margin-bottom:4px;">
          <b style="color:#D62828;">🔴 POKEBALL HUNT MUNCUL! (${esc(pokeballInfo.zoneLabel)})</b>
          <div class="row" style="gap:4px;">
            ${pokeballInfo.nearestSlot !== null ? `<button class="btn mini" data-focus-slot="${pokeballInfo.nearestSlot}" type="button" title="Arahkan kamera ke arena terdekat">👁 Fokus</button>` : ""}
            <button class="btn mini act-ball" data-claim-ball="1" type="button">⚡ Klaim Sekarang</button>
          </div>
        </div>
        <div class="muted">Koordinat (${pokeballInfo.x}, ${pokeballInfo.y}) · Mode ${modeLabel}: Auto-Claim <b>${autoOn ? "AKTIF" : "MANUAL (Opsional)"}</b></div>
      </div>
    `;
  }

  function renderGoldLockCard(res) {
    const gl = res.goldLock;
    if (!gl || !res.strictSPriority) return "";
    const aiNote =
      state.aiConfig.aiAutoPin !== false && state.aiState.headline
        ? `<div class="muted" style="margin-top:3px;">🤖 <b>AI (${esc(state.aiState.providerLabel)}):</b> ${esc(state.aiState.headline)}${state.aiState.recommendedAction ? ` — <b>${esc(state.aiState.recommendedAction)}</b>` : ""}</div>`
        : "";

    if (gl.savingForPrimaryCarry && gl.primaryLabel) {
      return `
        <div class="card lock-card">
          <div class="row" style="justify-content:space-between;">
            <h4 style="margin:0; color:#9E6B00;">🔒 GOLD LOCK AKTIF · Tahan Belanja Filler</h4>
            <button class="btn mini" data-ask-ai="1" type="button">${state.aiState.loading ? "⏳ AI…" : "🧠 AI Pin"}</button>
          </div>
          <div>Target #1: <b>${esc(gl.primaryLabel)}</b> · Butuh <b>+${fmt(gl.goldShortfall, 0)}g</b> (${fmt(res.gold, 0)}/${fmt(gl.primaryNextCost, 0)}g · Full Line ${fmt(gl.primaryChainCost, 0)}g)</div>
          <div class="muted">Batas aman bunga: <b>${fmt(gl.interestFloorGold, 0)}g</b> · Skip otomatis: <b>${res.skippedFillerCandidates?.length || 0} unit B/Filler</b></div>
          ${aiNote}
        </div>
      `;
    }

    return `
      <div class="card ai-card">
        <div class="row" style="justify-content:space-between;">
          <h4 style="margin:0;">👑 S-PRIORITAS · Fokus Hyper-Carry &amp; Bunga</h4>
          <button class="btn mini" data-ask-ai="1" type="button">${state.aiState.loading ? "⏳ AI…" : "🧠 Tanya AI"}</button>
        </div>
        <div class="muted">Target Aktif: <b>${res.sPriorityCandidates?.length || 0} opsi S-Tier</b> · Di-skip 100%: <b>${res.skippedFillerCandidates?.length || 0} unit B/Filler</b> · Lantai Bunga: <b>${fmt(gl.interestFloorGold, 0)}g</b></div>
        ${aiNote}
      </div>
    `;
  }

  function renderWaveReportCard() {
    const wt = state.waveTracker;
    const dwr = state.domWaveReport;
    if (!wt && !dwr) return "";
    const lostTotal = wt?.totalLivesLost || 0;
    const wavesWithIssues = (wt?.waves || []).filter(
      (w) => w.livesLost > 0 || Object.keys(w.fainted || {}).length > 0 || w.damageTaken > 0
    );
    const waveRows = (wavesWithIssues.length ? wavesWithIssues : wt?.waves || []).slice(0, 3);

    let body = "";
    if (lostTotal > 0) {
      body += `<div class="alert"><b>Total Nyawa Berkurang: -${lostTotal}❤</b> (${wt.startLives} → ${wt.currentLives})</div>`;
    }
    if (waveRows.length) {
      body += waveRows
        .map((w) => {
          const leakedTxt = Object.entries(w.leaked || {})
            .map(([id, n]) => `${state.ctx?.stages.get(id)?.species || id} ×${n}`)
            .join(", ");
          const faintedTxt = Object.entries(w.fainted || {})
            .map(([id, n]) => `${state.ctx?.stages.get(id)?.species || id} ×${n}`)
            .join(", ");
          return `<div class="item">
            <div class="row" style="justify-content:space-between">
              <b>Wave ${w.wave}</b>
              <span class="muted">${w.livesLost > 0 ? `<b style="color:#B8431A">-${w.livesLost}❤</b> · ` : ""}Dmg In ~${fmt(w.damageTaken, 0)} · Out ~${fmt(w.damageDealt, 0)}</span>
            </div>
            ${leakedTxt ? `<div class="muted">Bocor: <b>${esc(leakedTxt)}</b></div>` : ""}
            ${faintedTxt ? `<div class="muted">Pingsan: <b>${esc(faintedTxt)}</b></div>` : ""}
          </div>`;
        })
        .join("");
    }
    if (dwr?.head) {
      body += `<div class="item">
        <div class="muted"><b>Wave Report (${esc(dwr.tab || "native")}):</b> ${esc(dwr.head)}</div>
        ${dwr.bars?.slice(0, 4).map((b) => `<div class="muted">• ${esc(b.label)}: <b>${esc(b.val)}</b></div>`).join("") || ""}
        ${dwr.tip ? `<div class="tip" style="margin-top:4px;">${esc(dwr.tip)}</div>` : ""}
      </div>`;
    }
    if (!body) {
      body = `<div class="muted">Belum ada kebocoran nyawa atau unit pingsan di wave ini.</div>`;
    }
    return `<div class="card">
      <div class="row" style="justify-content:space-between; margin-bottom:4px;">
        <h4 style="margin:0;">📊 Wave Report &amp; Kebocoran</h4>
        <button class="btn mini" data-open-wr="1" type="button" title="Buka jendela Wave Report game (R)">Buka WR</button>
      </div>
      ${body}
    </div>`;
  }

  function renderUpgradeRow(c) {
    const isWave = state.snapshot?.phase === "wave";
    const isQueued = state.queuedBreakActions.has(`upg:${c.unitId}`);
    const isPinned = state.manualPinnedIds.has(c.unitId);
    const isSkipped = state.manualSkipIds.has(c.unitId);
    const cls =
      c.verdict === "UPGRADE NOW"
        ? "b-now"
        : c.verdict === "HOLD INTEREST" || c.verdict === "GOLD LOCK" || c.verdict === "GOLD LOCK TARGET"
          ? "b-hold"
          : c.verdict === "SKIP (FILLER)"
            ? "b-skip"
            : c.verdict === "WAIT BREAK"
              ? "b-wait"
              : "b-save";

    let actionBtn = "";
    if (isWave) {
      actionBtn = `<button class="btn mini ${isQueued ? "act-queue" : ""}" data-act-upg="${c.unitId}" data-to-id="${esc(c.toId)}" data-label="${esc(c.label)}" ${!c.affordable && !isQueued ? "disabled" : ""} type="button" title="Antrikan agar otomatis dieksekusi tepat saat jeda wave dimulai">${isQueued ? "⏳ Terantri (Batal)" : `⚡ Antri (${c.cost}g)`}</button>`;
    } else {
      actionBtn = `<button class="btn mini ${c.affordable ? "act-go" : ""}" data-act-upg="${c.unitId}" data-to-id="${esc(c.toId)}" data-label="${esc(c.label)}" ${!c.affordable ? "disabled" : ""} type="button" title="Upgrade 1-klik sekarang juga!">${c.affordable ? `⚡ Upgrade (${c.cost}g)` : `Kurang +${c.goldNeeded}g`}</button>`;
    }

    return `
      <div class="item">
        <div class="row" style="justify-content:space-between;">
          <span>
            <span class="badge ${c.sTier === "S" ? "b-stier" : "b-skip"}">${esc(c.sBadge || c.sRole)}</span>
            <b>${E.TYPE_ICON[c.type] || ""} ${esc(c.label)}</b>
            ${c.tradeTarget ? `<span class="badge b-save">🔄 -t${c.tradeTarget.slot}</span>` : ""}
          </span>
          <span class="badge ${cls}">${esc(c.verdict)}</span>
        </div>
        <div class="row muted" style="justify-content:space-between; margin-top:3px;">
          <span>+${fmt(c.deltaDps)} DPS (${fmt(c.dpsPerGold, 2)}/g) · Mult ${c.typeMultVsIncoming.toFixed(2)}× · Ceiling ${fmt(c.maxLineDps, 0)} · Int -${c.interestLost}g</span>
          <div class="row" style="gap:3px;">
            <button class="btn mini ${isPinned ? "pin-on" : ""}" data-pin-unit="${c.unitId}" type="button" title="Kunci unit ini sebagai S-Prioritas">📌</button>
            <button class="btn mini ${isSkipped ? "skip-on" : ""}" data-skip-unit="${c.unitId}" type="button" title="Skip paksa unit ini (jangan pernah upgrade)">🚫</button>
            ${actionBtn}
          </div>
        </div>
        <div class="muted">${esc(c.reason)}</div>
      </div>
    `;
  }

  function renderEfficiency() {
    const el = $effDyn;
    if (!state.ctx || !state.snapshot) {
      el.innerHTML = `<div class="card"><h4>Menunggu Match Real-Time (20Hz)</h4><div class="muted">Mulai Solo / Multiplayer / Replay di Pokecrut untuk mengaktifkan Tick-Sync 20Hz, S-Prioritas + Gold Lock, 1-Klik Action, &amp; Pokeball Hunt Radar. Buka tab <b>🤖 AI Coach</b> untuk konfigurasi token gratis.</div></div>`;
      return;
    }

    // Preserve filler <details> open state across live ticks
    const prevDetails = el.querySelector("#filler-details");
    if (prevDetails) state.fillerDetailsOpen = prevDetails.open;

    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const res = E.analyzeUpgrades(
      state.ctx,
      state.snapshot,
      state.meta.meSlot,
      modeKey,
      income,
      state.waveTracker,
      seed,
      currentAnalysisOpts()
    );
    if (!res) return;

    const p = res.pattern;
    const readyPct = Math.round((p?.readinessRatio ?? 1) * 100);
    const readyBadge =
      readyPct >= 115
        ? `<span class="badge b-now">${readyPct}% Aman</span>`
        : readyPct >= 85
          ? `<span class="badge b-hold">${readyPct}% Tipis</span>`
          : `<span class="badge b-atk">${readyPct}% Bahaya</span>`;

    let html = "";
    html += renderPokeballBanner(res.pokeballInfo);
    html += renderGoldLockCard(res);

    if (state.queuedBreakActions.size > 0) {
      const qList = [...state.queuedBreakActions.values()].map((a) => esc(a.label)).join(", ");
      html += `<div class="tip">⏳ <b>Antrian Jeda Aktif (${state.queuedBreakActions.size}):</b> ${qList} — otomatis dieksekusi di tick pertama jeda!</div>`;
    }

    if (res.emergencyMode) {
      html += `<div class="card">
        <h4>🚨 MODE DARURAT (${esc((res.emergencyReasons || []).join(" · "))})</h4>
        <div class="muted" style="margin-bottom:4px;">Prioritas penyelamatan: 1) Trade Gratis → 2) Upgrade S-Carry / S-Tank → 3) Catch Counter ≥70% jika readiness &lt;${Math.round((res.safeMarginTarget || 1.15) * 100)}%.</div>
        ${res.urgentActions.map((a) => `<div class="alert">${esc(a)}</div>`).join("")}
      </div>`;
    }

    html += `
      <div class="card">
        <h4>Ekonomi &amp; Real-Time Tick (${esc(modeKey)} · ${state.meta.speed}x · ${state.meta.tickHz}Hz${state.meta.isMultiplayer ? " · Lockstep" : ""})</h4>
        <div class="grid2">
          <div class="stat"><small>Gold Saat Ini</small><b>${fmt(res.gold, 0)}g</b></div>
          <div class="stat"><small>Est. Akhir Wave ${res.wave}</small><b>+${fmt(res.ecoHold.income, 0)} inc + ${fmt(res.ecoHold.interest, 0)} int (${res.ecoHold.percent}%)</b></div>
          <div class="stat"><small>+1 Interest Berikutnya</small><b>${res.ecoHold.percent > 0 ? `Butuh +${fmt(res.ecoHold.goldToNextInterest, 0)}g` : "N/A (0%)"}</b></div>
          <div class="stat"><small>Kesiapan Wave ${p?.waveNumber ?? res.wave}</small><div>${readyBadge}</div></div>
        </div>
      </div>
    `;

    // Trade analysis with 1-Click [⚡ Trade -tX]
    if (res.trades?.length) {
      html += `<div class="card"><h4>🔄 Trade Aktif (${res.trades.length} slot · 0g Swap)</h4>`;
      html += res.trades
        .map((t) => {
          const vCls =
            t.verdict === "TRADE SEKARANG"
              ? "b-now"
              : t.verdict === "EVOLVE → TRADE" || t.verdict === "CATCH → TRADE"
                ? "b-save"
                : t.verdict === "TRADE RUGI"
                  ? "b-atk"
                  : "b-wait";
          const isWave = state.snapshot.phase === "wave";
          const isQueued = state.queuedBreakActions.has(`trade:${t.slot}`);
          const canTrade = t.ownedCount > 0;
          const tradeBtn = canTrade
            ? `<button class="btn mini ${isQueued ? "act-queue" : t.profitable ? "act-go" : ""}" data-act-trade="${t.slot}" data-label="-t${t.slot} (${t.offerSpecies})" type="button">${isWave ? (isQueued ? "⏳ Terantri" : `⚡ Antri -t${t.slot}`) : `⚡ Trade -t${t.slot}`}</button>`
            : "";
          const note =
            t.verdict === "TRADE SEKARANG"
              ? `Punya ${t.ownedCount}× di base! Klik [⚡ Trade -t${t.slot}] langsung.`
              : t.verdict === "EVOLVE → TRADE"
                ? `${t.evolvingCount}× unit di base otomatis masuk S-Trade (${t.minEvolveCost}g ke ${t.giveSpecies}).`
                : t.verdict === "CATCH → TRADE"
                  ? `Ada ${t.wildBest?.species} di Wild (~${t.wildBest?.totalCost}g catch+evo ke ${t.giveSpecies}).`
                  : t.verdict === "TRADE RUGI"
                    ? `Punya di base tapi DPS/potensi turun jika ditukar.`
                    : `Butuh ${t.giveSpecies} lv${t.giveLevel}.`;
          return `<div class="item">
            <div class="row" style="justify-content:space-between;">
              <span><b>-t${t.slot}:</b> ${esc(t.giveSpecies)} → ${E.TYPE_ICON[t.offerType] || ""}<b>${esc(t.offerSpecies)} lv${t.offerLevel}</b></span>
              <div class="row" style="gap:4px;">
                <span class="badge ${vCls}">${esc(t.verdict)}</span>
                ${tradeBtn}
              </div>
            </div>
            <div class="muted">Now ${t.deltaDpsNow >= 0 ? "+" : ""}${fmt(t.deltaDpsNow, 0)} DPS · Max ${esc(t.offerMaxSpecies)} lv${t.offerMaxLevel}: ${fmt(t.offerMaxDps, 0)} DPS</div>
            <div class="muted">${esc(note)}</div>
          </div>`;
        })
        .join("");
      html += `</div>`;
    }

    // S-PRIORITY Upgrade Candidates (strictly separated from skipped B/Filler!)
    const sList = res.strictSPriority ? res.sPriorityCandidates : res.candidates;
    const skipList = res.strictSPriority ? res.skippedFillerCandidates : [];
    html += `<div class="card">
      <div class="row" style="justify-content:space-between; margin-bottom:4px;">
        <h4 style="margin:0;">👑 Target Upgrade S-PRIORITAS (${sList.length} inti)</h4>
        ${state.manualPinnedIds.size || state.manualSkipIds.size || state.aiState.pinnedIds.size ? `<button class="btn mini" data-clear-pins="1" type="button">Reset Pin</button>` : ""}
      </div>`;
    if (!sList.length) {
      html += `<div class="muted">${res.candidates.length ? "Semua unit S-Prioritas sudah MAX! Tahan gold atau tangkap Hyper-Carry / Legend baru." : "Belum ada defender yang bisa di-upgrade."}</div>`;
    } else {
      html += sList.slice(0, 6).map(renderUpgradeRow).join("");
    }
    if (skipList.length > 0) {
      html += `
        <details id="filler-details" style="margin-top:6px;" ${state.fillerDetailsOpen ? "open" : ""}>
          <summary style="cursor:pointer; font-size:11px; color:#8A8170; font-weight:600;">
            🚫 ${skipList.length} Unit B/Filler Di-skip 100% (Klik untuk lihat / 📌 Pin paksa)
          </summary>
          <div style="margin-top:4px;">${skipList.map(renderUpgradeRow).join("")}</div>
        </details>
      `;
    }
    html += `</div>`;

    // Wild Catch options with 1-Click [⚡ Catch] (works even mid-wave!) & [🪨]
    const topWild = res.wildOptions.slice(0, 6);
    html += `<div class="card"><h4>🌿 Wild Area 1-Klik Catch (Aktif Saat Wave &amp; Jeda!)</h4>`;
    if (!topWild.length) {
      html += `<div class="muted">Wild area kosong.</div>`;
    } else {
      html += topWild
        .map((w) => {
          const wCls =
            w.wildVerdict === "CATCH NOW" || w.wildVerdict === "CATCH STARTER" || w.wildVerdict === "CATCH TANK" || w.wildVerdict === "CATCH CORE"
              ? "b-now"
              : w.wildVerdict === "TAHAN (QUALITY)"
                ? "b-hold"
                : w.wildVerdict === "OPSI"
                  ? "b-save"
                  : "b-wait";
          return `
          <div class="item">
            <div class="row" style="justify-content:space-between;">
              <span>${E.TYPE_ICON[w.type] || ""} <b>${esc(w.species)}</b>${w.rare ? " ★Rare" : ""} <span class="badge ${wCls}">${esc(w.wildVerdict)}</span></span>
              <div class="row" style="gap:3px;">
                <span class="muted">${w.price}g · ${Math.round(w.chance * 100)}%</span>
                <button class="btn mini ${w.affordable ? "act-go" : ""}" data-act-catch="${w.wildId}" data-label="${esc(w.species)} (${w.price}g)" ${!w.affordable ? "disabled" : ""} type="button">⚡ Catch</button>
                <button class="btn mini" data-act-rock="${w.wildId}" data-label="${esc(w.species)}" type="button" title="Throw a Rock (usir gratis 0g)">🪨</button>
              </div>
            </div>
            <div class="muted">Now ${fmt(w.dpsNow)} eff DPS (${w.typeMultVsIncoming.toFixed(2)}×) → Max ${esc(w.maxSpecies)} lv${w.maxLevel}: ${fmt(w.maxDps, 0)} DPS (${fmt(w.fullLineDpsPerGold, 2)}/g)</div>
          </div>
        `;
        })
        .join("");
    }
    html += `</div>`;

    const formPlan = E.planFormation(state.ctx, state.snapshot, state.meta.meSlot, { pattern: res.pattern, modeKey, seed, formationPreset: state.autoOpts.formationPreset });
    const duelHintHtml = formPlan.duelTactic?.active && formPlan.duelTactic.hint
      ? `<div class="tip" style="margin-top:4px;">${esc(formPlan.duelTactic.hint)}</div>`
      : "";
    const curPreset = state.autoOpts.formationPreset || "balanced";
    html += `<div class="card">
      <div class="row" style="justify-content:space-between; margin-bottom:4px; gap:4px;">
        <h4 style="margin:0;">📐 Formasi &amp; Positioning</h4>
        <div class="row" style="gap:4px;">
          <select id="opt-pos-preset" style="font-size:11px; padding:2px 4px;">
            <option value="balanced" ${curPreset === "balanced" ? "selected" : ""}>Seimbang (Agak Belakang)</option>
            <option value="defensive" ${curPreset === "defensive" ? "selected" : ""}>Defensif Dalam (Pocket)</option>
            <option value="aggressive" ${curPreset === "aggressive" ? "selected" : ""}>Agresif (Intercept)</option>
          </select>
          <button class="btn mini" data-apply-pos="1" type="button" ${state.snapshot.phase !== "countdown" || !formPlan.moves.length ? "disabled" : ""}>${formPlan.moves.length ? `⚡ Rapikan (${formPlan.moves.length})` : "Sudah Rapi"}</button>
        </div>
      </div>
      <div class="muted">${esc(formPlan.summary)} · Aura: ${formPlan.coverageBefore}% → <b>${formPlan.coverageAfter}%</b></div>
      ${duelHintHtml}
    </div>`;

    if (res.waveAnticipation) {
      const pills = res.waveAnticipation.checklist
        .map((c) => `<span class="badge ${c.ok ? "b-now" : "b-save"}" style="margin-right:3px;margin-bottom:3px;">${c.ok ? "✅" : "❌"} ${esc(c.label)}</span>`)
        .join("");
      const alertsHtml = res.waveAnticipation.alerts.length
        ? res.waveAnticipation.alerts.map((a) => `<div class="tip" style="margin-top:4px;">${esc(a)}</div>`).join("")
        : `<div class="muted" style="margin-top:4px;">Komposisi peran siap menghadapi wave mendatang.</div>`;
      html += `<div class="card"><h4>🔭 Radar Antisipasi Wave</h4><div class="row">${pills}</div>${alertsHtml}</div>`;
    }

    const bossTtk = typeof E.analyzeBossTtk === "function" ? E.analyzeBossTtk(state.ctx, state.snapshot, state.meta.meSlot, modeKey, seed) : null;
    if (bossTtk?.active) {
      const bCls = bossTtk.risk === "BAHAYA BOCOR" ? "b-skip" : bossTtk.risk === "WASPADA" ? "b-wait" : "b-now";
      html += `<div class="card">
        <div class="row" style="justify-content:space-between; margin-bottom:3px;">
          <h4 style="margin:0;">⏱️ Boss TTK Simulator</h4>
          <span class="badge ${bCls}">${esc(bossTtk.risk)}</span>
        </div>
        <div class="muted">${esc(bossTtk.summary)}</div>
      </div>`;
    }

    html += renderWaveReportCard();
    el.innerHTML = html;
  }

  function renderAiTab() {
    const el = panes.ai;
    const cfg = state.aiConfig;
    const st = state.aiState;
    const tokenLines = String(cfg.tokensText || "")
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!el.querySelector("#ai-config-card")) {
      el.innerHTML = `
        <div class="card ai-card" id="ai-config-card">
          <div class="row" style="justify-content:space-between; margin-bottom:4px;">
            <h4 style="margin:0;">🤖 Pokecrut+AI · Free Cloud &amp; Multi-Token Router</h4>
            <span class="badge b-stier" id="ai-token-badge"></span>
          </div>
          <div class="muted" style="margin-bottom:6px;">
            Langsung jalan <b>tanpa API key</b> via Keyless Cloud Free, atau masukkan 1–3+ token gratis (<b>NVIDIA NIM <code>nvapi-...</code></b>, <b>Groq <code>gsk_...</code></b>, <b>Gemini <code>AIza...</code></b>, <b>OpenRouter <code>sk-or-...</code></b>) dengan rotasi otomatis anti-limit!
          </div>
          <div class="grid2" style="margin-bottom:6px;">
            <label class="fld">Mode Provider AI
              <select id="ai-prov">
                <option value="auto">Auto (Smart Rotate + Keyless Free)</option>
                <option value="keyless">Keyless Cloud Free (Tanpa Key)</option>
                <option value="nvidia">NVIDIA NIM Free (nvapi-...)</option>
                <option value="groq">Groq Free (gsk_...)</option>
                <option value="gemini">Google Gemini Free (AIza...)</option>
                <option value="openrouter">OpenRouter :free (sk-or-...)</option>
                <option value="cerebras">Cerebras Free (csk-...)</option>
                <option value="custom">Custom OpenAI Endpoint</option>
              </select>
            </label>
            <label class="fld">Model Override (Opsional)
              <input id="ai-model" type="text" placeholder="Kosong = terbaik otomatis" />
            </label>
          </div>
          <label class="fld" id="ai-endpoint-wrap" style="margin-bottom:6px; display:none;">Endpoint URL (9Router default: http://localhost:20128/v1/chat/completions)
            <input id="ai-endpoint" type="text" placeholder="http://localhost:20128/v1/chat/completions" />
          </label>
          <label class="fld" style="margin-bottom:6px;">Slot Token AI Gratis (Bisa beberapa key, pisahkan baris/koma — deteksi prefix otomatis)
            <textarea id="ai-tokens" placeholder="Contoh (opsional):&#10;nvapi-xxxxxxxxxxxxxxxxxxxx&#10;gsk_xxxxxxxxxxxxxxxxxxxx&#10;AIzaSyxxxxxxxxxxxxxxxxxx"></textarea>
          </label>
          <div style="border:1px solid rgba(110,168,254,0.28); border-radius:6px; padding:6px; margin-bottom:6px; background:rgba(110,168,254,0.06);">
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <b>🔀 Form Khusus 9Router (Multi-Provider Proxy)</b>
              <label class="switch"><input type="checkbox" id="ai-9r-enabled" /> Aktifkan 9Router</label>
            </div>
            <div class="grid2" style="margin-bottom:4px;">
              <label class="fld">Endpoint URL 9Router
                <input id="ai-9r-endpoint" type="text" placeholder="http://localhost:20128/v1/chat/completions" />
              </label>
              <label class="fld">Model / Combo 9Router (Opsional)
                <input id="ai-9r-model" type="text" placeholder="Kosong = auto /v1/models" />
              </label>
            </div>
            <label class="fld">Token 9Router (sk-... / API Key 9Router)
              <input id="ai-9r-token" type="password" placeholder="Tempel token 9Router di sini (mis. sk-916...)" />
            </label>
          </div>
          <div class="row" style="justify-content:space-between; margin-bottom:6px;">
            <label class="switch"><input type="checkbox" id="ai-autopin" /> 📌 AI Auto-Pin S-Prioritas</label>
            <label class="switch"><input type="checkbox" id="ai-autowave" /> 🔄 Auto Tiap Wave</label>
            <label class="switch"><input type="checkbox" id="ai-fallback" /> ☁️ Keyless Fallback</label>
          </div>
          <div class="row" style="gap:6px;">
            <button class="btn act-go" id="ai-ask-btn" data-ask-ai="1" type="button"></button>
            <button class="btn" id="ai-test-btn" data-test-ai="1" type="button"></button>
            <button class="btn" id="ai-save-btn" type="button">💾 Simpan</button>
          </div>
          <div class="tip" id="ai-test-status" style="margin-top:6px; display:none;"></div>
          <div class="alert" id="ai-error" style="margin-top:6px; display:none;"></div>
        </div>
        <div id="ai-dynamic-cards"></div>
      `;

      const bind = (persist = true) => {
        syncAiConfigFromDom();
        const epWrap = el.querySelector("#ai-endpoint-wrap");
        if (epWrap) epWrap.style.display = state.aiConfig.provider === "custom" || state.aiConfig.provider === "ninerouter" ? "" : "none";
        const badge = el.querySelector("#ai-token-badge");
        if (badge) {
          const cnt = String(state.aiConfig.tokensText || "").split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean).length;
          badge.textContent = cnt ? `${cnt} Token + Keyless` : "Zero-Setup Keyless";
        }
        if (persist) {
          saveAiConfig();
          syncAutoUi();
        }
      };

      el.querySelector("#ai-prov")?.addEventListener("change", () => bind(true));
      ["#ai-autopin", "#ai-autowave", "#ai-fallback", "#ai-9r-enabled"].forEach((sel) => {
        el.querySelector(sel)?.addEventListener("change", () => bind(true));
      });
      ["#ai-model", "#ai-endpoint", "#ai-tokens", "#ai-9r-endpoint", "#ai-9r-model", "#ai-9r-token"].forEach((sel) => {
        el.querySelector(sel)?.addEventListener("input", () => bind(false));
        el.querySelector(sel)?.addEventListener("change", () => bind(true));
      });
      el.querySelector("#ai-save-btn")?.addEventListener("click", () => {
        bind(true);
        state.aiState.testStatus = "💾 Konfigurasi AI tersimpan.";
        state.aiState.error = "";
        renderAiTab();
      });
    }

    // Sync form controls only when user isn't actively editing them
    const ae = shadow.activeElement;
    const provEl = el.querySelector("#ai-prov");
    const modelEl = el.querySelector("#ai-model");
    const epWrap = el.querySelector("#ai-endpoint-wrap");
    const epEl = el.querySelector("#ai-endpoint");
    const tokensEl = el.querySelector("#ai-tokens");
    const nrEnabledEl = el.querySelector("#ai-9r-enabled");
    const nrEpEl = el.querySelector("#ai-9r-endpoint");
    const nrModelEl = el.querySelector("#ai-9r-model");
    const nrTokenEl = el.querySelector("#ai-9r-token");
    const pinEl = el.querySelector("#ai-autopin");
    const waveEl = el.querySelector("#ai-autowave");
    const fbEl = el.querySelector("#ai-fallback");

    if (provEl && ae !== provEl) provEl.value = cfg.provider || "auto";
    if (modelEl && ae !== modelEl) modelEl.value = cfg.customModel || "";
    if (epWrap) epWrap.style.display = (provEl?.value || cfg.provider) === "custom" ? "" : "none";
    if (epEl && ae !== epEl) epEl.value = cfg.customEndpoint || "";
    if (tokensEl && ae !== tokensEl) tokensEl.value = cfg.tokensText || "";
    if (nrEnabledEl && ae !== nrEnabledEl) nrEnabledEl.checked = !!cfg.nineRouterEnabled;
    if (nrEpEl && ae !== nrEpEl) nrEpEl.value = cfg.nineRouterEndpoint || "http://localhost:20128/v1/chat/completions";
    if (nrModelEl && ae !== nrModelEl) nrModelEl.value = cfg.nineRouterModel || "";
    if (nrTokenEl && ae !== nrTokenEl) nrTokenEl.value = cfg.nineRouterToken || "";
    if (pinEl && ae !== pinEl) pinEl.checked = cfg.aiAutoPin !== false;
    if (waveEl && ae !== waveEl) waveEl.checked = !!cfg.autoWaveConsult;
    if (fbEl && ae !== fbEl) fbEl.checked = cfg.fallbackKeyless !== false;

    const badgeEl = el.querySelector("#ai-token-badge");
    if (badgeEl) badgeEl.textContent = tokenLines.length ? `${tokenLines.length} Token + Keyless` : "Zero-Setup Keyless";
    const askBtn = el.querySelector("#ai-ask-btn");
    if (askBtn) {
      askBtn.textContent = st.loading ? "⏳ Menganalisis Board…" : "🧠 Analisis & Kunci S-Prioritas";
      askBtn.disabled = !!st.loading;
    }
    const testBtn = el.querySelector("#ai-test-btn");
    if (testBtn) {
      testBtn.textContent = st.testing ? "⏳ Menguji…" : "🧪 Test Token / Cloud";
      testBtn.disabled = !!st.testing;
    }
    const statusEl = el.querySelector("#ai-test-status");
    if (statusEl) {
      statusEl.textContent = st.testStatus || "";
      statusEl.style.display = st.testStatus ? "" : "none";
    }
    const errEl = el.querySelector("#ai-error");
    if (errEl) {
      errEl.textContent = st.error || "";
      errEl.style.display = st.error ? "" : "none";
    }

    const dynEl = el.querySelector("#ai-dynamic-cards");
    if (!dynEl) return;
    dynEl.innerHTML = `
      <div class="card">
        <h4>📋 Keputusan AI Coach Terakhir</h4>
        ${st.headline ? `
          <div class="row" style="justify-content:space-between; margin-bottom:4px;">
            <b>${esc(st.headline)}</b>
            <span class="badge b-save">${esc(st.urgency)} · ${st.latencyMs}ms${st.inTok ? ` · ${st.inTok}/${st.outTok}t` : ""}${st.modelStat?.avgIq ? ` · IQ ${st.modelStat.avgIq}` : ""}</span>
          </div>
          <div class="muted" style="margin-bottom:4px;">Rute: <b>${esc(st.providerLabel)}</b> (${esc(st.model)}) · Pin: <b>${st.pinnedIds.size} unit</b> · Skip: <b>${st.skipIds.size} filler</b> · Gold Lock: <b>${st.goldLockTarget}g</b>${st.pastKnowledgeUsed ? ` · 📚 ${st.pastKnowledgeUsed} match` : ""}</div>
          ${st.recommendedAction ? `<div class="tip">⚡ <b>Aksi Utama:</b> ${esc(st.recommendedAction)}</div>` : ""}
          ${st.advice.map((a) => `<div class="muted">• ${esc(a)}</div>`).join("")}
        ` : `<div class="muted">Klik <b>🧠 Analisis &amp; Kunci S-Prioritas</b> saat match berlangsung untuk meminta AI menilai board kamu dan mengunci Hyper-Carry terbaik otomatis.</div>`}
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between; margin-bottom:4px;">
          <h4 style="margin:0;">🧠 Per-Model IQ &amp; Simple I/O</h4>
          <button class="btn mini" id="hud-stats-reset" type="button">Reset</button>
        </div>
        ${(() => {
          const rows = Object.values(state.modelStats || {}).sort(
            (a, b) => (b.avgIq || 0) - (a.avgIq || 0) || (b.calls || 0) - (a.calls || 0)
          );
          if (!rows.length) {
            return `<div class="muted">Belum ada statistik model. Statistik IQ &amp; I/O terisi otomatis saat AI dipanggil.</div>`;
          }
          return `<table><thead><tr><th>Model</th><th>IQ</th><th>Avg I/O</th><th>W/L</th></tr></thead><tbody>${rows
            .slice(0, 6)
            .map((s) => {
              const shortModel = String(s.model || "").split("/").pop().slice(0, 22);
              const delta = (s.avgIq || s.baseIq) - (s.baseIq || 105);
              const deltaTxt = delta > 0 ? `+${delta.toFixed(1)}` : delta < 0 ? delta.toFixed(1) : "0";
              return `<tr>
                <td title="${esc(s.providerId)}:${esc(s.model)}"><b>${esc(shortModel)}</b></td>
                <td><b>${s.avgIq ?? s.baseIq}</b> <span class="muted">(${deltaTxt})</span></td>
                <td>${s.avgLatencyMs || 0}ms · ${s.avgInTok || 0}/${s.avgOutTok || 0}t</td>
                <td>${s.winWaves || 0}W/${s.lossWaves || 0}L</td>
              </tr>`;
            })
            .join("")}</tbody></table>`;
        })()}
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between; margin-bottom:4px;">
          <h4 style="margin:0;">📚 Auto-Save Match Knowledge (${(state.matchKnowledge || []).length}/50)</h4>
          <div class="row" style="gap:4px;">
            ${state.snapshot ? `<button class="btn mini" id="hud-know-save" type="button">💾 Simpan</button>` : ""}
            <button class="btn mini" id="hud-know-export" type="button">📥 Export</button>
            <button class="btn mini" id="hud-know-clear" type="button">🗑 Clear</button>
          </div>
        </div>
        ${(() => {
          const list = state.matchKnowledge || [];
          if (!list.length) {
            return `<div class="muted">Otomatis menyimpan ringkasan carry, trade, &amp; wave bocor (~1KB/match, maks 50) saat match berakhir untuk konteks AI Coach.</div>`;
          }
          return list
            .slice(0, 5)
            .map((m) => {
              const bCls = m.result === "win" ? "b-save" : m.result === "loss" ? "b-atk" : "b-wait";
              const leakTxt = (m.leaks || []).slice(0, 2).map((l) => `W${l.wave}(-${l.lost}❤)`).join(", ");
              return `<div class="item">
                <div class="row" style="justify-content:space-between;">
                  <span><b>${esc(m.mode)} W${m.finalWave}</b> <span class="badge ${bCls}">${esc(String(m.result || "").toUpperCase())}</span></span>
                  <span class="muted">❤${m.endLives} · 💰${m.gold}g</span>
                </div>
                <div class="muted">Carry: ${esc((m.carries || []).slice(0, 3).join(", ") || "-")}${leakTxt ? ` · Bocor: ${esc(leakTxt)}` : ""}</div>
              </div>`;
            })
            .join("");
        })()}
      </div>
    `;

    dynEl.querySelector("#hud-stats-reset")?.addEventListener("click", () => {
      try {
        chrome.runtime.sendMessage({ type: "resetModelStats" }, () => {
          state.modelStats = {};
          state.aiState.testStatus = "🔄 Statistik Model IQ direset.";
          renderAiTab();
        });
      } catch {}
    });
    dynEl.querySelector("#hud-know-save")?.addEventListener("click", () => {
      if (!state.matchSession && state.snapshot) trackSessionAndKnowledge();
      if (!state.matchSession) {
        state.aiState.testStatus = "⚠️ Masuk ke match terlebih dahulu untuk menyimpan ringkasan.";
        renderAiTab();
        return;
      }
      flushMatchKnowledge(true);
      state.aiState.testStatus = "📚 Ringkasan match saat ini disimpan ke Match Knowledge.";
      pushLog("[📚 Knowledge] Ringkasan match saat ini disimpan.");
      renderAiTab();
    });
    dynEl.querySelector("#hud-know-clear")?.addEventListener("click", () => {
      try {
        chrome.runtime.sendMessage({ type: "clearMatchKnowledge" }, () => {
          state.matchKnowledge = [];
          state.aiState.testStatus = "🗑 Match Knowledge dibersihkan.";
          renderAiTab();
        });
      } catch {}
    });
    dynEl.querySelector("#hud-know-export")?.addEventListener("click", () => {
      const blob = new Blob(
        [
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              matches: state.matchKnowledge || [],
              modelStats: state.modelStats || {}
            },
            null,
            2
          )
        ],
        { type: "application/json" }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pokecrut-knowledge-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function renderDamageMatrixCard() {
    const dm = E.getDamageMatrix(state.ctx);
    const shortArm = (a) => a.slice(0, 3).toUpperCase();
    let tbl = `<table><thead><tr><th>Atk \\ Arm</th>${dm.armorTypes.map((a) => `<th title="${esc(a)}">${esc(shortArm(a))}</th>`).join("")}</tr></thead><tbody>`;
    for (const r of dm.rows) {
      tbl += `<tr><td>${r.icon} <span class="muted">${esc(r.attackType)}</span></td>`;
      for (const c of r.cells) {
        const style =
          c.mult >= 2
            ? `color:#2E6B2A;font-weight:700;`
            : c.mult <= 0.5
              ? `color:#B8431A;`
              : `opacity:0.65;`;
        tbl += `<td style="${style}">${c.mult}×</td>`;
      }
      tbl += `</tr>`;
    }
    tbl += `</tbody></table>`;
    return `<div class="card">
      <details>
        <summary style="cursor:pointer;font-size:11px;font-weight:700;text-transform:uppercase;color:#6B6558;">📐 Matriks Pattern Tipe (Attack × Armor &amp; Siklus)</summary>
        <div class="muted" style="margin:4px 0;">Siklus: ⭐ Normal &gt; ⚡ Lightning &gt; 💧 Water &gt; 🔥 Fire &gt; 🌿 Grass &gt; 🔮 Psychic &gt; 👊 Fighter &gt; ⭐</div>
        <div style="overflow-x:auto;">${tbl}</div>
      </details>
    </div>`;
  }

  function renderPattern() {
    const el = panes.pat;
    if (!state.ctx) {
      el.innerHTML = `<div class="card">Loading data…</div>`;
      return;
    }
    const { modeKey, seed, attackOrder } = detectModeAndIncome();
    const isDuel = modeKey === "duel" || modeKey === "fastDuel";
    const isSurvival = modeKey.startsWith("survival");
    let html = "";

    if (state.snapshot) {
      const p = E.analyzePattern(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.waveTracker, seed, attackOrder);
      if (p) {
        const clrPct = p.estClearTimeSec > 0 ? Math.min(100, Math.round((p.estClearTimeSec / 120) * 100)) : 0;
        const survCap = Math.max(30, (p.estClearTimeSec || 20) * 1.5);
        const survPct = Number.isFinite(p.estSurviveTimeSec) ? Math.min(100, Math.round((p.estSurviveTimeSec / survCap) * 100)) : 100;
        const clrColor = p.estClearTimeSec <= 90 ? "#2E6B2A" : p.estClearTimeSec <= 115 ? "#D99B26" : "#C93B2B";
        const survColor = !Number.isFinite(p.estSurviveTimeSec) || p.battleMargin >= 1.15 ? "#2E6B2A" : p.battleMargin >= 0.9 ? "#D99B26" : "#C93B2B";
        const topAtk = p.typeCounters?.[0];
        const topArm = p.armorCounters?.[0];
        html += renderWaveReportCard();
        html += `
          <div class="card">
            <h4>Wave ${p.waveNumber} &amp; Serangan Masuk ke Lane Kamu</h4>
            <div class="grid2">
              <div class="stat"><small>Total Incoming HP</small><b>${fmt(p.incomingSummary.totalHp, 0)} HP</b></div>
              <div class="stat"><small>Efektif DPS Kamu vs Musuh</small><b>${fmt(p.myEffectiveDpsVsIncoming)} DPS</b></div>
              <div class="stat">
                <small>Est. Clear Time</small>
                <b>${p.estClearTimeSec > 0 ? `${fmt(p.estClearTimeSec)}s / 120s` : "–"}</b>
                <div class="pbar"><div class="pfill" style="width:${clrPct}%;background:${clrColor};"></div></div>
              </div>
              <div class="stat">
                <small>Est. Defender Bertahan</small>
                <b>${Number.isFinite(p.estSurviveTimeSec) ? `${fmt(p.estSurviveTimeSec)}s (Margin ${Math.round(p.battleMargin * 100)}%)` : "Aman"}</b>
                <div class="pbar"><div class="pfill" style="width:${survPct}%;background:${survColor};"></div></div>
              </div>
            </div>
            ${topAtk || topArm ? `<div class="tip" style="margin-top:6px;">${topAtk ? `🎯 Counter Serang: <b>${topAtk.icon} ${esc(topAtk.element)}</b> (${topAtk.avgMultiplier.toFixed(2)}×)` : ""}${topAtk && topArm ? " · " : ""}${topArm ? `🛡️ Armor Tahan: <b>${topArm.icon} ${esc(topArm.element)}</b> (${Math.round(topArm.avgTaken * 100)}% dmg)` : ""}</div>` : ""}
          </div>
        `;

        if (p.threats.length) {
          html += `<div class="card"><h4>Alert &amp; Cara Mengalahkan Pattern</h4>${p.threats
            .map((t) => `<div class="alert">${esc(t)}</div>`)
            .join("")}</div>`;
        }

        if (isDuel) {
          const duelRows = E.buildDuelMatchupMatrix(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.meta.playerNames, attackOrder);
          const teamTitle = attackOrder === "teams" ? `Team Battle (${state.meta.meSlot < 5 ? "Team Ash" : "Team Rocket"})` : "Mode Duel";
          html += `<div class="card"><h4>⚔️ Matriks Lawan ${teamTitle} (${duelRows.length} lawan aktif)</h4>`;
          if (!duelRows.length) {
            html += `<div class="muted">Tidak ada lawan aktif.</div>`;
          } else {
            html += duelRows
              .map((d) => {
                const defPct = Math.round(d.defendMargin * 100);
                const defCls = defPct >= 115 ? "b-now" : defPct >= 85 ? "b-hold" : "b-atk";
                const brkBadge =
                  d.summary.count > 0 && d.attackBreakMargin < 1.0
                    ? `<span class="badge b-now">TEMBUS (${Math.round(d.attackBreakMargin * 100)}%)</span>`
                    : `<span class="badge b-wait">Lawan Tahan</span>`;
                const tags = [
                  d.attacksMe ? `<span class="badge b-atk">SERANG KAMU</span>` : "",
                  d.iAttack ? `<span class="badge b-tgt">TARGET KAMU</span>` : ""
                ].filter(Boolean).join(" ");
                const unitList = d.summary.items
                  .slice(0, 6)
                  .map((it) => `${E.TYPE_ICON[it.type] || ""}${esc(it.species)} lv${it.level} ×${it.count}`)
                  .join(", ");
                return `<div class="item">
                  <div class="row" style="justify-content:space-between;">
                    <span><b>${esc(d.name)}</b> ${tags}</span>
                    <button class="btn mini" data-focus-slot="${d.slot}" type="button">👁</button>
                  </div>
                  <div class="row muted" style="justify-content:space-between; margin:2px 0;">
                    <span>Tahan: <span class="badge ${defCls}">${defPct}%</span> · Serang: ${brkBadge}</span>
                    <span>${d.bestCounter ? `Counter: ${d.bestCounter.icon} ${esc(d.bestCounter.element)} (${d.bestCounter.mult.toFixed(1)}×)` : ""}</span>
                  </div>
                  <div class="muted">${unitList || "Belum ada unit"}</div>
                </div>`;
              })
              .join("");
          }
          html += `</div>`;
        }

        if (isSurvival) {
          const sched = E.buildSurvivalSchedule(state.ctx, modeKey, Math.max(1, p.waveNumber), 6, seed, state.snapshot);
          html += `<div class="card"><h4>🌊 Matriks Wave Survival (3-Wave Overlap${seed !== null ? ` · Seed ${seed}` : ""})</h4>`;
          html += sched
            .map((row) => {
              const parts = row.entries
                .map((e) => `${E.TYPE_ICON[e.type] || ""}${esc(e.species)}${e.level !== "?" ? ` lv${e.level}` : ""} ×${e.count}${e.scale > 1 ? ` (×${e.scale.toFixed(2)})` : ""}`)
                .join(" + ");
              return `<div class="item">
                <div class="row" style="justify-content:space-between;">
                  <b>Wave ${row.wave} (${row.totalCount} unit)</b>
                  <span class="muted">${row.totalHp > 0 ? `Total HP ${fmt(row.totalHp, 0)}` : ""}${row.bestCounter ? ` · Counter: ${row.bestCounter.icon} ${esc(row.bestCounter.element)} (${row.bestCounter.mult.toFixed(1)}×)` : ""}</span>
                </div>
                <div class="muted">${parts}</div>
              </div>`;
            })
            .join("");
          html += `</div>`;
        }

        html += `<div class="card"><h4>Type Counter Matrix (Multiplier ke Musuh)</h4><table><thead><tr><th>Tipe Serang</th><th>Avg Mult</th><th>Keterangan</th></tr></thead><tbody>`;
        for (const c of p.typeCounters) {
          const note = c.avgMultiplier >= 1.5 ? "Sangat Efektif" : c.avgMultiplier >= 1.15 ? "Unggul" : c.avgMultiplier <= 0.75 ? "Lemah" : "Netral";
          html += `<tr><td>${c.icon} ${esc(c.element)} <span class="muted">(${esc(c.attackType)})</span></td><td><b>${c.avgMultiplier.toFixed(2)}×</b></td><td>${note}</td></tr>`;
        }
        html += `</tbody></table></div>`;
      }
    } else {
      html += `<div class="card"><h4>Live Pattern</h4><div class="muted">Masuk ke match untuk melihat matriks lawan Duel &amp; jadwal wave Survival live.</div></div>`;
    }

    html += renderDamageMatrixCard();
    html += `
      <div class="card">
        <h4>Cek Pattern Wave Resmi (Duel &amp; Survival)</h4>
        <div class="row" style="margin-bottom:6px;">
          <label class="fld" style="flex:1">Mode
            <select id="pat-mode">
              ${Object.keys(state.rules?.modes || {})
                .map((m) => `<option value="${esc(m)}" ${m === modeKey ? "selected" : ""}>${esc(m)}</option>`)
                .join("")}
            </select>
          </label>
          <label class="fld" style="width:90px">Wave
            <input id="pat-wave" type="number" min="1" max="100" value="${state.previewWave}" />
          </label>
          <button class="btn" id="pat-go" type="button" style="align-self:flex-end">Cek</button>
        </div>
        <div id="pat-preview"></div>
      </div>
    `;

    const prevMode = el.querySelector("#pat-mode")?.value;
    const prevWave = el.querySelector("#pat-wave")?.value;
    if (!el.querySelector("#pat-mode")) {
      el.innerHTML = html;
      el.querySelector("#pat-go").addEventListener("click", renderPatternPreview);
      el.querySelector("#pat-wave").addEventListener("change", renderPatternPreview);
      el.querySelector("#pat-mode").addEventListener("change", renderPatternPreview);
    } else {
      const temp = document.createElement("div");
      temp.innerHTML = html;
      const newTop = [...temp.children].slice(0, -1);
      const keepCard = el.lastElementChild;
      el.replaceChildren(...newTop, keepCard);
      if (prevMode) el.querySelector("#pat-mode").value = prevMode;
      if (prevWave) el.querySelector("#pat-wave").value = prevWave;
    }
    renderPatternPreview();
  }

  function renderPatternPreview() {
    const box = panes.pat.querySelector("#pat-preview");
    if (!box || !state.ctx) return;
    const modeKey = panes.pat.querySelector("#pat-mode")?.value || "duel";
    const w = Math.max(1, Math.min(100, Number(panes.pat.querySelector("#pat-wave")?.value) || 30));
    state.previewWave = w;
    const { seed } = detectModeAndIncome();
    const groups = E.predictUpcomingWaveGroups(state.ctx, modeKey, w, seed);

    if (!groups.length) {
      box.innerHTML = `<div class="muted">Wave ${w} di mode ${esc(modeKey)} mengirim salinan pasukan pemain lawan (Army Copy).</div>`;
      return;
    }

    box.innerHTML = groups
      .map((g) => {
        if (!g.unitId || !state.ctx.stages.has(g.unitId)) {
          const pick = g.poolPick?.[0];
          const label =
            g.source === "finalCopy"
              ? "Copy Pasukan Sendiri (×2 HP & Dmg)"
              : pick?.unit
                ? state.ctx.stages.get(pick.unit)?.species || pick.unit
                : pick
                  ? `Random Pool #${pick.from}..${pick.to}`
                  : "Random Survival Pool";
          return `<div class="item"><span class="badge b-wait">W${g.fromWave || w}</span> ${esc(label)} ×${g.count}</div>`;
        }
        const st = state.ctx.stages.get(g.unitId);
        const armorElem = state.ctx.armorElement.get(st.armorType) || st.type;
        const weakIdx = (E.TYPE_CYCLE.indexOf(armorElem) + 6) % 7;
        const weakType = E.TYPE_CYCLE[weakIdx];
        const tag = g.source === "trainer" ? "Trainer" : g.source === "boss" || g.source === "trainerBoss" || g.source === "endgameBoss" ? "Boss" : `W${g.fromWave || w}`;
        const hpScaled = Math.round(st.hp * (g.scale || 1));
        return `
          <div class="item">
            <div class="row" style="justify-content:space-between">
              <span><span class="badge b-atk">${esc(tag)}</span> ${E.TYPE_ICON[st.type] || ""} <b>${esc(st.species)}</b> lv${st.level} ×${g.count}${g.scale > 1 ? ` (×${g.scale.toFixed(2)})` : ""}</span>
              <span>HP ${fmt(hpScaled, 0)} · Arm ${st.armor}</span>
            </div>
            <div class="muted">Armor: ${esc(st.armorType)} (${esc(armorElem)}) → Counter: ${E.TYPE_ICON[weakType] || ""} <b>${esc(weakType)}</b> (2.0×)</div>
          </div>
        `;
      })
      .join("");
  }

  function renderPlayers() {
    const el = panes.ply;
    if (!state.ctx || !state.snapshot) {
      el.innerHTML = `<div class="card"><h4>Data Player Lain</h4><div class="muted">Mulai match untuk membaca unit, gold, lives, estimasi income/interest, dan arah serangan semua player di arena.</div></div>`;
      return;
    }
    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const list = E.inspectPlayers(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.meta.playerNames);
    const curAnalysis = E.analyzeUpgrades(state.ctx, state.snapshot, state.meta.meSlot, modeKey, income, state.waveTracker, seed, {
      qualityFocus: state.autoOpts.qualityFocus,
      strictSPriority: state.autoOpts.strictSPriority
    });
    const duelCounter = typeof E.analyzeDuelOpponent === "function"
      ? E.analyzeDuelOpponent(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.meta.playerNames, curAnalysis, attackOrder)
      : null;

    let duelHtml = "";
    if (duelCounter?.active) {
      const tagsHtml = (duelCounter.threatTags || []).map((t) => `<span class="badge b-wait" style="margin-right:3px;">${esc(t)}</span>`).join("");
      const recLine = [
        duelCounter.recommendedWild ? `Catch: <b>${esc(duelCounter.recommendedWild)}</b>` : "",
        duelCounter.recommendedUpgrade ? `Upgrade: <b>${esc(duelCounter.recommendedUpgrade)}</b>` : ""
      ].filter(Boolean).join(" · ");
      duelHtml = `<div class="card" style="margin-bottom:8px;">
        <div class="row" style="justify-content:space-between; margin-bottom:4px;">
          <h4 style="margin:0;">⚔️ Duel Counter-Analyzer</h4>
          ${duelCounter.commands?.length ? `<button class="btn mini" data-duel-counter="1" type="button">⚡ Eksekusi Counter</button>` : ""}
        </div>
        <div class="muted">${esc(duelCounter.summary)}</div>
        ${tagsHtml ? `<div class="row" style="margin-top:4px;">${tagsHtml}</div>` : ""}
        ${recLine ? `<div class="tip" style="margin-top:4px;">${recLine}</div>` : ""}
      </div>`;
    }

    const maxLobbyDps = Math.max(100, ...list.map((x) => x.summary?.totalDps || 0));
    el.innerHTML = duelHtml + list
      .map((p) => {
        const teamBadge =
          attackOrder === "teams"
            ? `<span class="badge ${p.slot < 5 ? "b-tgt" : "b-atk"}">${p.slot < 5 ? "ASH" : "ROCKET"}</span>`
            : "";
        const badges = [
          p.isMe ? `<span class="badge b-save">KAMU</span>` : "",
          teamBadge,
          p.attacksMe ? `<span class="badge b-atk">SERANG KAMU</span>` : "",
          p.iAttack ? `<span class="badge b-tgt">TARGET KAMU</span>` : "",
          p.eliminated ? `<span class="badge b-wait">OUT</span>` : ""
        ]
          .filter(Boolean)
          .join(" ");
        const pwrPct = Math.min(100, Math.round(((p.summary?.totalDps || 0) / maxLobbyDps) * 100));
        const pwrColor = p.isMe ? "#2E6B2A" : p.attacksMe ? "#C93B2B" : "#3B8FD9";

        const roster = p.summary.items
          .map(
            (it) =>
              `<span style="display:inline-block;margin:1px 4px 1px 0;padding:1px 5px;border:1px solid rgba(128,128,128,0.35);border-radius:4px;">${E.TYPE_ICON[it.type] || ""}${esc(it.species)} lv${it.level} ×${it.count}${it.hasAura ? " ✦" : ""}${it.isLegend ? " ★" : ""}</span>`
          )
          .join("");

        return `
          <div class="card">
            <div class="row" style="justify-content:space-between; margin-bottom:4px;">
              <div><b>${esc(p.name)}</b> ${badges}</div>
              <button class="btn mini" data-focus-slot="${p.slot}" type="button">👁 Fokus</button>
            </div>
            <div class="row muted" style="justify-content:space-between;">
              <span>❤ <b>${p.lives}</b> · 💰 <b>${p.gold}g</b> (+${p.estNextIncome}+${p.estNextInterest}) · Wait: ${p.pendingCount}</span>
              <span>${p.attacks !== null ? `→ P${p.attacks + 1}` : ""}</span>
            </div>
            <div class="row muted" style="justify-content:space-between; margin:3px 0;">
              <span>Army Value: <b>${fmt(p.summary.totalValue, 0)}g</b></span>
              <span>Total DPS: <b>${fmt(p.summary.totalDps)}</b> · HP: <b>${fmt(p.summary.totalHp, 0)}</b></span>
            </div>
            <div class="pbar"><div class="pfill" style="width:${pwrPct}%;background:${pwrColor};"></div></div>
            <div style="font-size:11px; margin-top:4px;">${roster || `<span class="muted">Belum punya unit</span>`}</div>
          </div>
        `;
      })
      .join("");
  }

  function renderMetaTab() {
    const el = panes.meta;
    if (!state.ctx || !state.snapshot) {
      el.innerHTML = `<div class="card"><h4>📐 Formasi &amp; Meta</h4><div class="muted">Mulai match untuk melihat peta formasi 2D, sinergi komposisi tim, dan counter meta cepat.</div></div>`;
      return;
    }
    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const res = E.analyzeUpgrades(state.ctx, state.snapshot, state.meta.meSlot, modeKey, income, state.waveTracker, seed, currentAnalysisOpts());
    if (!res) return;
    const curPreset = state.autoOpts.formationPreset || "balanced";
    const formPlan = E.planFormation(state.ctx, state.snapshot, state.meta.meSlot, {
      pattern: res.pattern,
      modeKey,
      seed,
      formationPreset: curPreset
    });
    const reg = state.ctx.data?.regions?.[state.meta.meSlot];
    const base = reg?.baseLane;
    const myDefs = (state.snapshot.units || []).filter((u) => u.player === state.meta.meSlot && u.side === "defender");

    let svgHtml = "";
    if (base) {
      const W = 280, H = 190, PAD = 10;
      const bw = Math.max(1, base.maxX - base.minX);
      const bh = Math.max(1, base.maxY - base.minY);
      const sx = (x) => Math.round(PAD + ((x - base.minX) / bw) * (W - PAD * 2));
      const sy = (y) => Math.round(PAD + ((y - base.minY) / bh) * (H - PAD * 2));
      const ws = reg.waveSpawn;
      const le = reg.laneEnd;
      const wsRect = ws ? `<rect x="${sx(ws.minX)}" y="${sy(ws.minY)}" width="${Math.max(4, sx(ws.maxX) - sx(ws.minX))}" height="${Math.max(4, sy(ws.maxY) - sy(ws.minY))}" fill="rgba(214,40,40,0.14)" stroke="#D62828" stroke-dasharray="3 2" stroke-width="1"/>` : "";
      const leRect = le ? `<rect x="${sx(le.minX)}" y="${sy(le.minY)}" width="${Math.max(4, sx(le.maxX) - sx(le.minX))}" height="${Math.max(4, sy(le.maxY) - sy(le.minY))}" fill="rgba(217,155,38,0.14)" stroke="#D99B26" stroke-dasharray="3 2" stroke-width="1"/>` : "";
      const moveById = new Map((formPlan.moves || []).map((m) => [m.unit, m]));
      const roleColor = (role) =>
        /Tank/i.test(role) ? "#10B981" :
        /Ujung/i.test(role) ? "#F97316" :
        /Heal/i.test(role) ? "#EC4899" :
        /Aura/i.test(role) ? "#3B82F6" :
        /Sniper/i.test(role) ? "#8B5CF6" : "#EAB308";

      const dots = myDefs.map((u) => {
        const mv = moveById.get(u.id);
        const tx = mv ? mv.x : u.x;
        const ty = mv ? mv.y : u.y;
        const col = roleColor(mv?.role || "");
        const st = state.ctx.stages.get(u.unitId);
        const title = `${st?.species || "Unit"} (${mv?.role || "Posisi"})`;
        const line = mv ? `<line x1="${sx(u.x)}" y1="${sy(u.y)}" x2="${sx(tx)}" y2="${sy(ty)}" stroke="rgba(16,185,129,0.5)" stroke-width="1" stroke-dasharray="2 2"/>` : "";
        return `${line}<circle cx="${sx(tx)}" cy="${sy(ty)}" r="4.5" fill="${col}" stroke="#111" stroke-width="0.8"><title>${esc(title)}</title></circle>`;
      }).join("");

      svgHtml = `
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;max-height:175px;border-radius:6px;background:rgba(0,0,0,0.16);border:1px solid rgba(128,128,128,0.25);">
          ${wsRect}${leRect}
          <text x="${PAD + 4}" y="${PAD + 11}" font-size="8" fill="#D62828" font-weight="700">SPAWN WAVE</text>
          <text x="${PAD + 4}" y="${H - PAD - 3}" font-size="8" fill="#D99B26" font-weight="700">LANE END</text>
          ${dots}
        </svg>
        <div class="row muted" style="font-size:10px; margin-top:4px;">
          <span>🟢 Tank</span><span>🟠 Ujung</span><span>🩷 Heal</span><span>🔵 Aura</span><span>🟡 Melee/Mid</span><span>🟣 Sniper</span>
        </div>
      `;
    }

    const typeBadges = E.TYPE_CYCLE.map((t) => {
      const cnt = res.ownedTypeCounts?.[t] || 0;
      const cls = cnt === 0 ? "b-wait" : cnt >= 2 ? "b-hold" : "b-now";
      return `<span class="badge ${cls}">${E.TYPE_ICON[t] || ""} ${t}: ${cnt}</span>`;
    }).join(" ");

    const checklistHtml = (res.waveAnticipation?.checklist || [])
      .map((c) => `<span class="badge ${c.ok ? "b-now" : "b-atk"}">${c.ok ? "✅" : "❌"} ${esc(c.label)}</span>`)
      .join(" ");

    const topCtrs = (res.pattern?.typeCounters || []).slice(0, 3)
      .map((c) => `<span class="badge ${c.avgMultiplier >= 1.5 ? "b-now" : "b-hold"}">${c.icon} ${esc(c.element)} ${c.avgMultiplier.toFixed(2)}×</span>`)
      .join(" ");

    const bestWilds = (res.wildOptions || []).filter((w) => w.wildVerdict !== "TAHAN (DUPLIKAT)").slice(0, 3);
    const wildHtml = bestWilds.length
      ? bestWilds.map((w) => `<div class="item row" style="justify-content:space-between;">
          <span>${E.TYPE_ICON[w.type] || ""} <b>${esc(w.species)}</b> (${w.price}g · ${Math.round(w.chance * 100)}%) · <span class="muted">${esc(w.wildVerdict)}</span></span>
          <button class="btn mini" data-act-catch="${w.wildId}" data-label="${esc(w.species)}" type="button">⚡ Catch</button>
        </div>`).join("")
      : `<div class="muted">Belum ada wild counter unggulan.</div>`;

    el.innerHTML = `
      <div class="card">
        <div class="row" style="justify-content:space-between; margin-bottom:4px; gap:4px;">
          <h4 style="margin:0;">📐 Peta Formasi 2D</h4>
          <div class="row" style="gap:4px;">
            <select id="opt-pos-preset" style="font-size:11px; padding:2px 4px;">
              <option value="balanced" ${curPreset === "balanced" ? "selected" : ""}>Seimbang (Agak Belakang)</option>
              <option value="defensive" ${curPreset === "defensive" ? "selected" : ""}>Defensif Dalam (Pocket)</option>
              <option value="aggressive" ${curPreset === "aggressive" ? "selected" : ""}>Agresif (Intercept)</option>
            </select>
            <button class="btn mini" data-apply-pos="1" type="button" ${state.snapshot.phase !== "countdown" || !formPlan.moves.length ? "disabled" : ""}>${formPlan.moves.length ? `⚡ Rapikan (${formPlan.moves.length})` : "Rapi"}</button>
          </div>
        </div>
        ${svgHtml}
        <div class="muted" style="margin-top:4px;">${esc(formPlan.summary)} · Aura: ${formPlan.coverageBefore}% → <b>${formPlan.coverageAfter}%</b></div>
      </div>

      <div class="card">
        <h4>🧩 Sinergi Peran &amp; Variasi Elemen</h4>
        <div class="row" style="margin-bottom:5px;">${checklistHtml}</div>
        <div class="row">${typeBadges}</div>
      </div>

      <div class="card">
        <h4>🎯 Meta Counter Cepat (${esc(attackOrder === "teams" ? "Team Battle" : modeKey)})</h4>
        <div class="row" style="margin-bottom:5px;">${topCtrs || `<span class="muted">Belum ada target lawan.</span>`}</div>
        ${wildHtml}
      </div>
    `;
  }

  function initCalculatorDom() {
    if (state.calcInit || !state.ctx) return;
    state.calcInit = true;
    const el = panes.calc;

    const unitOpts = state.ctx.units
      .filter((u) => u.damageMax > 0 || u.hp > 0)
      .map((u) => `<option value="${esc(u.id)}">${esc(u.species)} lv${u.level} (${esc(u.type)} · ${u.pointValue}g)</option>`)
      .join("");

    const defaultAtk = state.ctx.units.find((u) => u.species === "Charizard" && u.level === 70)?.id || state.ctx.units[0]?.id || "";
    const defaultTgt = state.ctx.units.find((u) => u.species.includes("Trainer") && u.level === 80)?.id || state.ctx.units[0]?.id || "";
    const modeOpts = Object.keys(state.rules?.modes || {})
      .map((m) => `<option value="${esc(m)}">${esc(m)}</option>`)
      .join("");

    el.innerHTML = `
      <div class="card">
        <h4>Kalkulator Combat &amp; Upgrade Line</h4>
        <div class="row" style="margin-bottom:4px;">
          <label class="fld" style="flex:1">Attacker (Unit Kamu)
            <select id="c-atk">${unitOpts}</select>
          </label>
          <button class="btn" id="c-use-sel" type="button" style="align-self:flex-end" title="Ambil dari unit yang sedang dipilih di map">Pilih</button>
        </div>
        <div class="row" style="margin-bottom:4px;">
          <label class="fld" style="flex:1">Target (Musuh / Trainer / Boss)
            <select id="c-tgt">${unitOpts}</select>
          </label>
        </div>
        <div class="grid2" style="margin-bottom:6px;">
          <label class="fld">Aura +Damage (%) <input id="c-dmgb" type="number" value="0" step="5" min="0" max="300" /></label>
          <label class="fld">Aura +Atk Speed (%) <input id="c-asb" type="number" value="0" step="5" min="-80" max="400" /></label>
        </div>
        <div id="c-combat-out"></div>
        <div id="c-evo-out" class="scroll-box" style="margin-top:6px;"></div>
      </div>

      <div class="card">
        <h4>Kalkulator Manual Bunga &amp; Efisiensi Gold</h4>
        <div class="grid2" style="margin-bottom:6px;">
          <label class="fld">Mode <select id="e-mode">${modeOpts}</select></label>
          <label class="fld">Income/wave <input id="e-inc" type="text" value="70" placeholder="40/70/100/bounty" /></label>
          <label class="fld">Wave Sekarang <input id="e-wave" type="number" min="1" max="100" value="10" /></label>
          <label class="fld">Gold Sekarang <input id="e-gold" type="number" min="0" value="300" /></label>
          <label class="fld">Rencana Belanja <input id="e-spend" type="number" min="0" value="100" /></label>
          <label class="fld">Proyeksi (Wave) <input id="e-ahead" type="number" min="1" max="10" value="5" /></label>
        </div>
        <div id="e-out"></div>
      </div>
    `;

    el.querySelector("#c-atk").value = defaultAtk;
    el.querySelector("#c-tgt").value = defaultTgt;

    const recalc = () => updateCalculatorOutputs();
    ["#c-atk", "#c-tgt", "#c-dmgb", "#c-asb", "#e-mode", "#e-inc", "#e-wave", "#e-gold", "#e-spend", "#e-ahead"].forEach((id) => {
      el.querySelector(id).addEventListener("input", recalc);
      el.querySelector(id).addEventListener("change", recalc);
    });
    el.querySelector("#c-use-sel").addEventListener("click", () => {
      if (!state.snapshot || !state.selected.length) return;
      const u = (state.snapshot.units || []).find((x) => x.id === state.selected[0]);
      if (u) {
        el.querySelector("#c-atk").value = u.unitId;
        updateCalculatorOutputs();
      }
    });
    updateCalculatorOutputs();
  }

  function updateCalculatorOutputs() {
    if (!state.ctx || !state.calcInit) return;
    const el = panes.calc;
    const atkSt = state.ctx.stages.get(el.querySelector("#c-atk").value);
    const tgtSt = state.ctx.stages.get(el.querySelector("#c-tgt").value);
    const dmgBonus = (Number(el.querySelector("#c-dmgb").value) || 0) / 100;
    const asBonus = (Number(el.querySelector("#c-asb").value) || 0) / 100;

    const mc = E.matchupCalc(state.ctx, atkSt, tgtSt, { damageBonus: dmgBonus, attackSpeedBonus: asBonus });
    const combatOut = el.querySelector("#c-combat-out");
    if (mc) {
      combatOut.innerHTML = `
        <div class="grid2">
          <div class="stat"><small>Base DPS (${esc(atkSt.species)})</small><b>${fmt(mc.atkStats.totalDpsEst)}</b></div>
          <div class="stat"><small>Effective DPS vs Target</small><b>${fmt(mc.effectiveDps)} (${mc.typeMultiplier}×)</b></div>
          <div class="stat"><small>Armor Red / Hit Rate</small><b>${Math.round(mc.targetArmorReduction * 100)}% / ${Math.round(mc.hitRate * 100)}%</b></div>
          <div class="stat"><small>Time to Kill (TTK)</small><b>${fmt(mc.ttkSeconds)} detik</b></div>
        </div>
        ${mc.atkStats.extraNotes.length ? `<div class="muted" style="margin-top:3px;">Extra: ${esc(mc.atkStats.extraNotes.join(" · "))}</div>` : ""}
      `;
    }

    const evo = E.evolutionLine(state.ctx, atkSt?.id);
    const evoOut = el.querySelector("#c-evo-out");
    if (evo.length) {
      let rows = `<table><thead><tr><th>Stage</th><th>Buy</th><th>Sell</th><th>DPS</th><th>ΔDPS/g</th></tr></thead><tbody>`;
      for (let i = 0; i < evo.length; i++) {
        const cur = evo[i];
        const prev = i > 0 ? evo[i - 1] : null;
        const ddps = prev ? cur.totalDpsEst - prev.totalDpsEst : cur.totalDpsEst;
        const cost = cur.buyGold || cur.pointValue;
        const roi = cost > 0 ? ddps / cost : 0;
        rows += `<tr>
          <td>${esc(cur.species)} lv${cur.level}</td>
          <td>${cur.buyGold || cur.pointValue}g</td>
          <td>${cur.sellRefund}g</td>
          <td><b>${fmt(cur.totalDpsEst)}</b></td>
          <td>${fmt(roi, 2)}</td>
        </tr>`;
      }
      rows += `</tbody></table>`;
      evoOut.innerHTML = rows;
    }

    const modeKey = el.querySelector("#e-mode").value;
    const incRaw = el.querySelector("#e-inc").value.trim();
    const incomeSetting = incRaw === "bounty" ? "bounty" : Number(incRaw) || 0;
    const startWave = Math.max(1, Number(el.querySelector("#e-wave").value) || 1);
    const curGold = Math.max(0, Number(el.querySelector("#e-gold").value) || 0);
    const spend = Math.max(0, Number(el.querySelector("#e-spend").value) || 0);
    const ahead = Math.max(1, Math.min(10, Number(el.querySelector("#e-ahead").value) || 5));

    const proj = E.projectEconomy(state.rules, modeKey, incomeSetting, startWave, curGold, spend, ahead);
    const eOut = el.querySelector("#e-out");
    let eHtml = `<div class="tip">Jika belanja <b>${spend}g</b> sekarang: kehilangan <b>${proj.firstWaveInterestLoss}g</b> bunga di wave ini, total selisih bunga dalam ${ahead} wave = <b>${proj.finalOpportunityCost}g</b>.</div>`;
    eHtml += `<table><thead><tr><th>Wave</th><th>Hold Gold</th><th>Spend Gold</th><th>Selisih Bunga</th></tr></thead><tbody>`;
    for (const r of proj.timeline) {
      eHtml += `<tr><td>W${r.wave}</td><td>${fmt(r.holdGold, 0)}g (+${r.holdInterest})</td><td>${fmt(r.spendGold, 0)}g (+${r.spendInterest})</td><td>-${r.interestDiff}g</td></tr>`;
    }
    eHtml += `</tbody></table>`;
    eOut.innerHTML = eHtml;
  }

  function maybeRunLast5sAuto() {
    if (
      !state.autoOpts.autoUpgrade &&
      !state.autoOpts.autoCatch &&
      !state.autoOpts.autoTrade &&
      !state.autoOpts.autoPosition &&
      !state.autoOpts.autoSell
    ) {
      state.autoExec.status = "Manual 1-Klik aktif — nyalakan Auto Upg/Catch/Trade jika ingin otomatis di 5s akhir.";
      return;
    }
    if (!state.ctx || !state.snapshot) {
      state.autoExec.status = "Aktif — menunggu match berjalan.";
      return;
    }
    const key = `${state.snapshot.wave}:${state.snapshot.phase}`;
    const curGold = state.snapshot.players?.[state.meta.meSlot]?.gold ?? 0;
    if (state.autoExec.countdownKey !== key) {
      state.autoExec.countdownKey = key;
      state.autoExec.catchesSentInCountdown = 0;
      state.autoExec.sellsSentInCountdown = 0;
      state.autoExec.lastCatchAtMs = 0;
      state.autoExec.pendingGoldSpent = 0;
      state.autoExec.pendingGoldExpireAt = 0;
      state.autoExec.lastGoldSeen = curGold;
      state.autoExec.skipUnits.clear();
      state.autoExec.skipWilds.clear();
      state.autoExec.skipTrades.clear();
      state.autoExec.skipMoves.clear();
      state.autoExec.skipSells.clear();
    } else {
      if (state.autoExec.lastGoldSeen !== null && curGold < state.autoExec.lastGoldSeen) {
        state.autoExec.pendingGoldSpent = Math.max(
          0,
          state.autoExec.pendingGoldSpent - (state.autoExec.lastGoldSeen - curGold)
        );
      }
      if (Date.now() > (state.autoExec.pendingGoldExpireAt || 0)) {
        state.autoExec.pendingGoldSpent = 0;
      }
      state.autoExec.lastGoldSeen = curGold;
    }
    const { modeKey, income, seed, attackOrder } = detectModeAndIncome();
    const curWave = state.snapshot.wave || 0;
    const myCurDefs = (state.snapshot.units || []).filter(
      (u) => u.player === state.meta.meSlot && u.side === "defender"
    );
    const isInitialWaveSync = state.autoExec.seenUnitWave.size === 0;
    for (const u of myCurDefs) {
      if (!state.autoExec.seenUnitWave.has(u.id)) {
        state.autoExec.seenUnitWave.set(u.id, isInitialWaveSync ? curWave - 2 : curWave);
      }
    }
    const recentUnitIds = new Set();
    for (const [uid, sw] of state.autoExec.seenUnitWave.entries()) {
      if (curWave - sw < 2) recentUnitIds.add(uid);
    }

    const catchRetryPending =
      state.autoExec.catchesSentInCountdown > 0 &&
      myCurDefs.length === 0 &&
      Date.now() - (state.autoExec.lastCatchAtMs || 0) < 350;
    const plan = E.planLast5sAutomation(
      state.ctx,
      state.snapshot,
      state.meta.meSlot,
      modeKey,
      income,
      state.waveTracker,
      {
        autoUpgrade: state.autoOpts.autoUpgrade,
        autoCatch: state.autoOpts.autoCatch && !catchRetryPending,
        autoTrade: state.autoOpts.autoTrade,
        autoPosition: state.autoOpts.autoPosition,
        formationPreset: state.autoOpts.formationPreset || "balanced",
        autoSell: state.autoOpts.autoSell,
        qualityFocus: state.autoOpts.qualityFocus !== false,
        strictSPriority: state.autoOpts.strictSPriority !== false,
        aiAutoPin: state.aiConfig.aiAutoPin !== false,
        manualPinnedIds: state.manualPinnedIds,
        manualSkipIds: state.manualSkipIds,
        aiPinnedIds: state.aiState.pinnedIds,
        aiSkipIds: state.aiState.skipIds,
        aiGoldLockTarget: state.aiConfig.aiAutoPin !== false ? state.aiState.goldLockTarget : 0,
        minGoldReserve: state.autoOpts.minGoldReserve,
        pendingGoldSpent: state.autoExec.pendingGoldSpent || 0,
        catchesAlreadySent: state.autoExec.catchesSentInCountdown,
        sellsAlreadySent: state.autoExec.sellsSentInCountdown,
        seed,
        attackOrder,
        speed: state.meta.speed || 1,
        skipUnitIds: state.autoExec.skipUnits,
        skipWildIds: state.autoExec.skipWilds,
        skipTradeSlots: state.autoExec.skipTrades,
        skipMoveIds: state.autoExec.skipMoves,
        skipSellIds: state.autoExec.skipSells,
        recentUnitIds
      }
    );
    state.autoExec.status = plan.reason;
    if (plan.shouldRun && plan.commands.length) {
      let didMove = false;
      for (const c of plan.commands) {
        if (c.type === "upgrade") {
          // Note: upgraded unit spawns with a NEW unit.id on the next 20Hz tick, enabling instant chain evolution!
          state.autoExec.skipUnits.add(c.unit);
          state.autoExec.skipSells.add(c.unit);
          state.autoExec.seenUnitWave.set(c.unit, curWave);
        }
        if (c.type === "catch") {
          state.autoExec.skipWilds.add(c.wild);
          state.autoExec.catchesSentInCountdown++;
          state.autoExec.lastCatchAtMs = Date.now();
        }
        if (c.type === "trade") {
          state.autoExec.skipTrades.add(c.slot);
          if (state.matchSession && c.label) {
            state.matchSession.trades.push(String(c.label).slice(0, 48));
            if (state.matchSession.trades.length > 8) state.matchSession.trades.shift();
          }
        }
        if (c.type === "moveUnit") {
          state.autoExec.skipMoves.add(c.unit);
          didMove = true;
        }
        if (c.type === "sell") {
          state.autoExec.sellsSentInCountdown++;
          state.autoExec.skipSells.add(c.unit);
          state.autoExec.skipUnits.add(c.unit);
          state.autoExec.skipMoves.add(c.unit);
        }
        if (c.cost > 0) {
          state.autoExec.pendingGoldSpent = (state.autoExec.pendingGoldSpent || 0) + c.cost;
          state.autoExec.pendingGoldExpireAt = Date.now() + 400;
        }
        const costTxt = c.cost < 0 ? `+${Math.abs(c.cost)}g` : c.cost > 0 ? `-${c.cost}g` : "0g";
        pushLog(`[W${state.snapshot.wave + 1} · ${Number(state.snapshot.secondsLeft).toFixed(1)}s] ${c.label} (${costTxt})`);
      }
      if (didMove) {
        for (const u of state.snapshot.units || []) {
          if (u.player === state.meta.meSlot && u.side === "defender") {
            state.autoExec.skipMoves.add(u.id);
          }
        }
      }
      window.postMessage({ source: CMD_SOURCE, type: "execCommands", commands: plan.commands }, "*");
    }
  }

  function maybeAutoWaveConsult() {
    if (!state.aiConfig.autoWaveConsult || !state.aiConfig.aiAutoPin) return;
    if (!state.snapshot || state.snapshot.phase !== "countdown") return;
    const w = state.snapshot.wave || 0;
    if (w === state.aiState.lastWaveConsulted || state.aiState.loading) return;
    if ((state.snapshot.secondsLeft || 0) < 6) return;
    requestAiCoach(false);
  }

  function flushMatchKnowledge(forceManual = false, forcedResult = null) {
    const sess = state.matchSession;
    if (!sess) return;
    if (!forceManual && sess.lastWave < 2) return;
    const result =
      forcedResult ||
      (sess.lastLives <= 0
        ? "loss"
        : sess.isEnded
          ? "win"
          : "ended");
    const summary = {
      id: sess.id,
      ts: sess.startedAt,
      mode: sess.mode || "duel",
      result,
      finalWave: sess.lastWave || 0,
      startLives: sess.startLives ?? 20,
      endLives: sess.lastLives ?? 0,
      gold: sess.lastGold ?? 0,
      aiModel: state.aiState.model ? `${state.aiState.providerId}:${state.aiState.model}` : "",
      carries: sess.carries || [],
      trades: sess.trades || [],
      leaks: sess.leaks || [],
      note: `${sess.mode} W${sess.lastWave} ${result} · carry: ${(sess.carries || []).slice(0, 3).join(", ") || "-"}`
    };
    sess.savedFinal = true;
    try {
      chrome.runtime.sendMessage({ type: "saveMatchKnowledge", summary }, (resp) => {
        if (resp?.ok && Array.isArray(resp.matches)) {
          state.matchKnowledge = resp.matches;
          if (state.activeTab === "ai") scheduleRender(true);
        }
      });
    } catch {
      // Ignore outside extension context
    }
  }

  function trackSessionAndKnowledge() {
    const snap = state.snapshot;
    if (!snap || !state.ctx) return;
    const me = snap.players?.[state.meta.meSlot];
    if (!me) return;
    const { modeKey } = detectModeAndIncome();
    const curWave = Number(snap.wave) || 0;

    if (
      !state.matchSession ||
      (curWave <= 1 && state.matchSession.lastWave >= 3)
    ) {
      if (state.matchSession && !state.matchSession.savedFinal && state.matchSession.lastWave >= 3) {
        flushMatchKnowledge(false);
      }
      state.aiState.lastWaveConsulted = -1;
      state.aiState.lastSignature = "";
      state.matchSession = {
        id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        startedAt: Date.now(),
        mode: modeKey,
        startLives: state.waveTracker?.startLives ?? me.lives ?? 20,
        lastWave: curWave,
        lastLives: me.lives ?? 0,
        lastGold: me.gold ?? 0,
        carries: [],
        trades: [],
        leaks: [],
        evaluatedWaves: new Set(),
        isEnded: false,
        savedFinal: false
      };
    }

    const sess = state.matchSession;
    const prevWave = sess.lastWave;
    sess.mode = modeKey;
    sess.lastWave = curWave;
    sess.lastLives = me.lives ?? 0;
    sess.lastGold = me.gold ?? 0;

    // Update carry snapshot (top 4 defenders by pointValue)
    const myDefs = (snap.units || [])
      .filter((u) => u.player === state.meta.meSlot && u.side === "defender")
      .map((u) => {
        const st = state.ctx.stages.get(u.unitId);
        return {
          label: `${st?.species || u.species} lv${st?.level || 1}`,
          val: st?.pointValue || 0
        };
      })
      .sort((a, b) => b.val - a.val);
    if (myDefs.length) {
      sess.carries = myDefs.slice(0, 4).map((d) => d.label);
    }

    // Record wave leaks from waveTracker
    if (Array.isArray(state.waveTracker?.recentLeaks)) {
      sess.leaks = state.waveTracker.recentLeaks.slice(0, 6).map((l) => ({
        wave: l.wave,
        lost: l.lives,
        creeps: (l.unitIds || []).slice(0, 3).map((id) => state.ctx.stages.get(id)?.species || id)
      }));
    }

    // Evaluate completed wave for live model IQ update
    if (curWave > prevWave && prevWave >= 1 && !sess.evaluatedWaves.has(prevWave)) {
      sess.evaluatedWaves.add(prevWave);
      if (
        state.aiState.providerId &&
        state.aiState.model &&
        state.aiState.lastWaveConsulted >= 0 &&
        prevWave >= state.aiState.lastWaveConsulted &&
        prevWave - state.aiState.lastWaveConsulted <= 3
      ) {
        const wRec = (state.waveTracker?.waves || []).find((w) => w.wave === prevWave);
        const cleanWave = !wRec || (wRec.livesLost || 0) === 0;
        try {
          chrome.runtime.sendMessage(
            {
              type: "recordModelOutcome",
              providerId: state.aiState.providerId,
              model: state.aiState.model,
              kind: "wave",
              win: cleanWave
            },
            (resp) => {
              if (resp?.ok && resp.stat) {
                state.aiState.modelStat = resp.stat;
              }
            }
          );
        } catch {}
      }
    }

    // Detect match end (lives <= 0 or phase ended)
    const maxWave = state.rules?.modes?.[modeKey]?.maxWave || 100;
    const endedNow =
      (me.lives ?? 0) <= 0 ||
      snap.phase === "ended" ||
      snap.winner !== undefined ||
      (curWave >= maxWave && snap.phase === "countdown" && (me.lives ?? 0) > 0);
    if (endedNow && !sess.savedFinal && curWave >= 2) {
      const won = (me.lives ?? 0) > 0 && snap.winner !== undefined ? snap.winner === state.meta.meSlot : (me.lives ?? 0) > 0;
      sess.isEnded = won;
      if (state.aiState.providerId && state.aiState.model) {
        try {
          chrome.runtime.sendMessage({
            type: "recordModelOutcome",
            providerId: state.aiState.providerId,
            model: state.aiState.model,
            kind: "match",
            win: won
          });
        } catch {}
      }
      flushMatchKnowledge(false, won ? "win" : "loss");
    }
  }

  function updateHeaderBar() {
    $wrap.classList.toggle("dark", !!state.meta.dark);
    syncAutoUi();
    if (!state.ctx) {
      $pill.textContent = "Loading…";
      $pill.className = "pill";
      $hdrSync.hidden = true;
      $hdrBall.hidden = true;
      return;
    }
    if (state.snapshot) {
      const me = state.snapshot.players?.[state.meta.meSlot];
      const lost = state.waveTracker?.totalLivesLost || 0;
      const { modeKey, seed, attackOrder } = detectModeAndIncome();
      const pat = E.analyzePattern(state.ctx, state.snapshot, state.meta.meSlot, modeKey, state.waveTracker, seed);
      const danger = lost > 0 || (pat?.readinessRatio ?? 1) < 0.95;
      const secTxt = Number.isFinite(state.snapshot.secondsLeft) ? ` · ${Math.ceil(state.snapshot.secondsLeft)}s` : "";
      $pill.textContent = danger
        ? `⚠ W${state.snapshot.wave}${secTxt} · ${me?.gold ?? 0}g`
        : `W${state.snapshot.wave}${secTxt} · ${me?.gold ?? 0}g`;
      $pill.className = danger ? "pill warn" : "pill ok";

      $hdrSync.hidden = false;
      $hdrSync.textContent = `${state.meta.speed || 1}x·${state.meta.tickHz || 20}Hz${state.meta.isMultiplayer ? "·MP" : ""}`;
      $hdrBall.hidden = !state.snapshot.pokeball;
    } else {
      $pill.textContent = "Lobby / Ready";
      $pill.className = "pill";
      $hdrSync.hidden = true;
      $hdrBall.hidden = true;
    }
  }

  function renderOpenPane() {
    if (state.collapsed) return;
    if (state.activeTab === "eff") renderEfficiency();
    else if (state.activeTab === "meta") renderMetaTab();
    else if (state.activeTab === "ai") renderAiTab();
    else if (state.activeTab === "pat") renderPattern();
    else if (state.activeTab === "ply") renderPlayers();
    else if (state.activeTab === "calc") {
      initCalculatorDom();
      updateCalculatorOutputs();
    }
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.data?.source !== MSG_SOURCE) return;
    if (ev.data.type === "data" && ev.data.data && state.rules) {
      state.data = ev.data.data;
      state.ctx = E.buildContext(state.data, state.rules);
      state.calcInit = false;
      scheduleRender(true);
    } else if (ev.data.type === "snapshot") {
      state.snapshot = ev.data.snapshot;
      state.selected = ev.data.selected || [];
      if (ev.data.camera) state.camera = ev.data.camera;
      if (ev.data.waveTracker) state.waveTracker = ev.data.waveTracker;
      if (ev.data.domWaveReport !== undefined) state.domWaveReport = ev.data.domWaveReport;
      if (ev.data.meta) state.meta = { ...state.meta, ...ev.data.meta };

      // Zero-latency real-time tick pipelines
      migrateEvolutionIds();
      handleRealtimePokeball();
      flushQueuedBreakActions();
      maybeRunLast5sAuto();
      maybeAutoWaveConsult();
      trackSessionAndKnowledge();
      drawArenaOverlay();
      scheduleRender(false);
    } else if (ev.data.type === "camera" && ev.data.camera) {
      state.camera = ev.data.camera;
      drawArenaOverlay();
    } else if (ev.data.type === "inactive") {
      if (state.matchSession && !state.matchSession.savedFinal && state.matchSession.lastWave >= 3) {
        flushMatchKnowledge(false);
      }
      state.matchSession = null;
      state.aiState.lastWaveConsulted = -1;
      state.aiState.lastSignature = "";
      state.snapshot = null;
      state.selected = [];
      state.waveTracker = null;
      state.domWaveReport = null;
      state.queuedBreakActions.clear();
      state.lastClaimedBallKey = "";
      state.autoExec.countdownKey = "";
      state.autoExec.catchesSentInCountdown = 0;
      state.autoExec.sellsSentInCountdown = 0;
      state.autoExec.skipUnits.clear();
      state.autoExec.skipWilds.clear();
      state.autoExec.skipTrades.clear();
      state.autoExec.skipMoves.clear();
      state.autoExec.skipSells.clear();
      state.autoExec.seenUnitWave.clear();
      if (ev.data.meta) state.meta = { ...state.meta, ...ev.data.meta };
      maybeRunLast5sAuto();
      scheduleRender(true);
    }
  });

  loadStoredSettings();
  loadInitialData().then(() => {
    window.postMessage({ source: CMD_SOURCE, type: "ping" }, "*");
  });
})();
