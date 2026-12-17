(() => {
  "use strict";

  const MSG_SOURCE = "pokecrut-ext-main";
  const CMD_SOURCE = "pokecrut-ext-ui";
  let cachedData = null;
  let fetchingData = false;
  let lastTickSent = -1;
  let lastPhaseSent = "";
  let lastSelectedKey = "";
  let lastPokeballKey = "";
  let lastGoldSent = -1;
  let lastLivesSent = -1;
  let lastActive = null;
  let lastCam = null;
  let lastCamKey = "";

  // Capture exact world->screen camera transform from drawLive()'s setTransform(k, 0, 0, k, e, f)
  try {
    const origSetTransform = CanvasRenderingContext2D.prototype.setTransform;
    CanvasRenderingContext2D.prototype.setTransform = function (...args) {
      if (args.length === 6) {
        const [a, b, c, d, e, f] = args;
        if (b === 0 && c === 0 && a > 0 && Math.abs(a - d) < 1e-6 && a !== 1) {
          const canvas = this.canvas;
          if (canvas && canvas.clientWidth > 200 && canvas.clientHeight > 200) {
            const dpr = window.devicePixelRatio || 1;
            const rect = canvas.getBoundingClientRect();
            lastCam = { k: a, e, f, dpr, left: rect.left, top: rect.top, w: rect.width, h: rect.height };
          }
        }
      }
      return origSetTransform.apply(this, args);
    };
  } catch {
    // ignore
  }

  // Real-time tick-rate & lockstep telemetry (base sim = 20Hz at 1x, 40Hz at 2x, 80Hz at 4x)
  const syncStats = {
    lastTick: -1,
    lastTickAtMs: 0,
    measuredHz: 20,
    lastTickJump: 0,
    lockstepCatchup: false
  };

  // Live wave + Pokeball Hunt tracker derived from snapshot diffs
  const tracker = {
    matchTick: -1,
    meSlot: 0,
    startLives: null,
    prevWave: -1,
    prevPhase: "",
    prevLives: null,
    prevGold: null,
    prevPokeball: null,
    prevPendingIds: new Set(),
    prevDefenders: new Map(), // id -> { unitId, hp, alive, x, y }
    prevCreeps: new Map(), // id -> { unitId, hp, hpMax, x, y, alive }
    waves: new Map(), // waveNum -> record
    recentLeaks: [], // [{ wave, lives, unitIds }]
    pokeballEvents: [], // [{ tick, wave, kind, detail }]
    recentEvolutions: [] // [{ tick, fromId, toId, toUnitId, x, y }]
  };

  function resetTracker(snap, meSlot) {
    tracker.matchTick = snap.tick;
    tracker.meSlot = meSlot;
    tracker.startLives = snap.players?.[meSlot]?.lives ?? null;
    tracker.prevWave = snap.wave;
    tracker.prevPhase = snap.phase;
    tracker.prevLives = snap.players?.[meSlot]?.lives ?? null;
    tracker.prevGold = snap.players?.[meSlot]?.gold ?? null;
    tracker.prevPokeball = snap.pokeball ? { ...snap.pokeball } : null;
    tracker.prevPendingIds = new Set((snap.players?.[meSlot]?.pending || []).map((p) => p.id));
    tracker.prevDefenders.clear();
    tracker.prevCreeps.clear();
    tracker.waves.clear();
    tracker.recentLeaks = [];
    tracker.pokeballEvents = [];
    tracker.recentEvolutions = [];
  }

  function ensureWaveRec(waveNum) {
    let r = tracker.waves.get(waveNum);
    if (!r) {
      r = {
        wave: waveNum,
        livesLost: 0,
        leaked: {},
        fainted: {},
        creeps: {},
        damageTaken: 0,
        damageDealt: 0
      };
      tracker.waves.set(waveNum, r);
    }
    return r;
  }

  function updateTracker(snap, meSlot) {
    if (!snap || !snap.players?.[meSlot]) return null;
    if (
      snap.tick < tracker.matchTick ||
      tracker.meSlot !== meSlot ||
      (snap.wave === 0 && snap.tick <= 20 && tracker.prevWave > 1)
    ) {
      resetTracker(snap, meSlot);
    }
    tracker.matchTick = snap.tick;
    if (tracker.startLives === null) {
      tracker.startLives = snap.players[meSlot].lives;
    }

    const me = snap.players[meSlot];
    const waveKey = Math.max(1, snap.wave);
    const rec = ensureWaveRec(waveKey);

    const curDefs = new Map();
    const curCreeps = new Map();
    for (const u of snap.units || []) {
      if (u.player !== meSlot) continue;
      if (u.side === "defender") curDefs.set(u.id, u);
      else if (u.side === "creep") curCreeps.set(u.id, u);
    }

    // Detect defender evolutions / trades at same (x, y) so pinned IDs migrate cleanly!
    const vanishedDefs = [];
    for (const [oldId, prevD] of tracker.prevDefenders.entries()) {
      if (!curDefs.has(oldId)) vanishedDefs.push({ id: oldId, ...prevD });
    }
    if (vanishedDefs.length > 0) {
      for (const [newId, curD] of curDefs.entries()) {
        if (tracker.prevDefenders.has(newId)) continue;
        const matchIdx = vanishedDefs.findIndex(
          (vd) => Math.hypot((vd.x || 0) - (curD.x || 0), (vd.y || 0) - (curD.y || 0)) <= 24
        );
        if (matchIdx >= 0) {
          const vd = vanishedDefs.splice(matchIdx, 1)[0];
          tracker.recentEvolutions.unshift({
            tick: snap.tick,
            fromId: vd.id,
            toId: newId,
            fromUnitId: vd.unitId,
            toUnitId: curD.unitId,
            x: curD.x,
            y: curD.y
          });
          if (tracker.recentEvolutions.length > 16) tracker.recentEvolutions.length = 16;
        }
      }
    }

    // Track Pokeball Hunt spawn & claim
    const curBall = snap.pokeball ? { x: snap.pokeball.x, y: snap.pokeball.y } : null;
    if (!tracker.prevPokeball && curBall) {
      tracker.pokeballEvents.unshift({
        tick: snap.tick,
        wave: snap.wave,
        kind: "spawn",
        detail: `Pokeball muncul di (${Math.round(curBall.x)}, ${Math.round(curBall.y)})`
      });
      if (tracker.pokeballEvents.length > 8) tracker.pokeballEvents.length = 8;
    } else if (tracker.prevPokeball && !curBall) {
      const newPending = (me.pending || []).find(
        (w) => !tracker.prevPendingIds.has(w.id) && w.pool === "Pokeball"
      );
      let newBallDef = null;
      if (!newPending) {
        for (const [nid, cd] of curDefs.entries()) {
          if (!tracker.prevDefenders.has(nid)) {
            newBallDef = cd;
            break;
          }
        }
      }
      const goldDelta = tracker.prevGold !== null ? (me.gold || 0) - tracker.prevGold : 0;
      let detail = "Pokeball telah diambil";
      let claimedByMe = false;
      if (newPending) {
        claimedByMe = true;
        detail = `Kamu dapat Pokemon (${newPending.unitId}) dari Pokeball!`;
      } else if (newBallDef && snap.phase === "countdown" && goldDelta >= 0) {
        claimedByMe = true;
        detail = `Kamu dapat ${newBallDef.species || newBallDef.unitId} dari Pokeball!`;
      } else if (goldDelta > 0 && snap.phase === tracker.prevPhase) {
        claimedByMe = true;
        detail = `Kamu dapat +${goldDelta}g dari Pokeball!`;
      }
      tracker.pokeballEvents.unshift({
        tick: snap.tick,
        wave: snap.wave,
        kind: claimedByMe ? "claimed_me" : "claimed",
        detail
      });
      if (tracker.pokeballEvents.length > 8) tracker.pokeballEvents.length = 8;
    }

    // Track damage taken & fainted defenders
    for (const [id, u] of curDefs.entries()) {
      const prev = tracker.prevDefenders.get(id);
      if (prev && snap.phase === "wave") {
        if (u.hp < prev.hp) rec.damageTaken += prev.hp - u.hp;
        if (prev.alive && !u.alive) {
          rec.fainted[u.unitId] = (rec.fainted[u.unitId] || 0) + 1;
        }
      }
    }

    // Track creeps seen & damage dealt to creeps
    const seenThisTick = {};
    for (const [id, u] of curCreeps.entries()) {
      seenThisTick[u.unitId] = (seenThisTick[u.unitId] || 0) + 1;
      const prev = tracker.prevCreeps.get(id);
      if (prev && u.hp < prev.hp) {
        rec.damageDealt += prev.hp - u.hp;
      }
    }
    for (const [uid, cnt] of Object.entries(seenThisTick)) {
      rec.creeps[uid] = Math.max(rec.creeps[uid] || 0, cnt);
    }

    // Track lives lost
    if (tracker.prevLives !== null && me.lives < tracker.prevLives) {
      const lost = tracker.prevLives - me.lives;
      rec.livesLost += lost;
      const vanishedAlive = [];
      for (const [id, prev] of tracker.prevCreeps.entries()) {
        if (prev.alive && !curCreeps.has(id)) {
          vanishedAlive.push(prev.unitId);
        }
      }
      const attributed = vanishedAlive.length
        ? vanishedAlive
        : [...curCreeps.values()].map((c) => c.unitId);
      for (const uid of attributed.slice(0, Math.max(lost, attributed.length))) {
        rec.leaked[uid] = (rec.leaked[uid] || 0) + 1;
      }
      tracker.recentLeaks.unshift({
        wave: waveKey,
        lives: lost,
        unitIds: [...new Set(attributed)]
      });
      if (tracker.recentLeaks.length > 10) tracker.recentLeaks.length = 10;
    }

    tracker.prevWave = snap.wave;
    tracker.prevPhase = snap.phase;
    tracker.prevLives = me.lives;
    tracker.prevGold = me.gold;
    tracker.prevPokeball = curBall;
    tracker.prevPendingIds = new Set((me.pending || []).map((p) => p.id));
    tracker.prevDefenders = new Map(
      [...curDefs.entries()].map(([id, u]) => [
        id,
        { unitId: u.unitId, hp: u.hp, alive: u.alive, x: u.x, y: u.y }
      ])
    );
    tracker.prevCreeps = new Map(
      [...curCreeps.entries()].map(([id, u]) => [
        id,
        { unitId: u.unitId, hp: u.hp, hpMax: u.hpMax, alive: u.alive }
      ])
    );

    const waveList = [...tracker.waves.values()]
      .sort((a, b) => b.wave - a.wave)
      .slice(0, 8);

    return {
      startLives: tracker.startLives,
      currentLives: me.lives,
      totalLivesLost: Math.max(0, (tracker.startLives ?? me.lives) - me.lives),
      recentLeaks: tracker.recentLeaks,
      pokeballEvents: tracker.pokeballEvents,
      recentEvolutions: tracker.recentEvolutions,
      waves: waveList
    };
  }

  function readDomWaveReport() {
    const wr = document.getElementById("wr");
    const body = document.getElementById("wr-body");
    if (!body) return null;
    const text = body.textContent?.trim() || "";
    if (!text || text.startsWith("Nothing yet")) return null;

    const activeTabBtn = wr?.querySelector('.tabs button[aria-selected="true"]');
    const tab = activeTabBtn?.dataset?.tab || "";
    const bars = [];
    body.querySelectorAll(".bar").forEach((b) => {
      const label = b.querySelector(".top span")?.textContent?.trim() || "";
      const val = b.querySelector(".top b")?.textContent?.trim() || "";
      if (label) bars.push({ label, val });
    });
    const tip = body.querySelector(".tip")?.textContent?.trim() || "";
    const head = body.firstElementChild?.textContent?.trim() || "";
    return {
      open: wr ? !wr.hidden : false,
      tab,
      head,
      bars: bars.slice(0, 8),
      tip
    };
  }

  function slimMatchData(raw) {
    if (!raw || !Array.isArray(raw.units)) return null;
    return {
      units: raw.units.map((u) => ({
        id: u.id,
        type: u.type,
        species: u.species,
        level: u.level,
        hp: u.hp,
        damageMin: u.damageMin,
        damageMax: u.damageMax,
        cooldown: u.cooldown,
        range: u.range,
        armor: u.armor,
        movespeed: u.movespeed,
        attackType: u.attackType,
        armorType: u.armorType,
        buyGold: u.buyGold,
        pointValue: u.pointValue,
        nextStage: u.nextStage || null,
        branches: u.branches || null,
        bounty: u.bounty || null,
        food: u.food || 0,
        regen: u.regen || 0,
        passives: u.passives || [],
        weapon: u.weapon || null
      })),
      waveSets: raw.waveSets || [],
      damageTable: raw.damageTable,
      skills: raw.skills || [],
      trades: raw.trades || [],
      wildPools: raw.wildPools || [],
      pokeball: raw.pokeball || null,
      survival: raw.survival || null,
      regions: raw.regions || []
    };
  }

  async function ensureMatchData() {
    if (cachedData || fetchingData) return;
    fetchingData = true;
    try {
      const res = await fetch("/__local/match-data.json", { cache: "force-cache" });
      if (res.ok) {
        const raw = await res.json();
        cachedData = slimMatchData(raw);
        if (cachedData) {
          window.postMessage({ source: MSG_SOURCE, type: "data", data: cachedData }, "*");
        }
      }
    } catch {
      // Bundled fallback data handles offline/fetch failures
    } finally {
      fetchingData = false;
    }
  }

  function parseSeedFromText(txt) {
    if (!txt) return null;
    const m = String(txt).match(/\bseed[:\s=#]*(-?\d+)\b/i) || String(txt).match(/#(\d{5,})\b/);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isInteger(n) ? n : null;
  }

  function readSpeedFactor() {
    const activeBtn = document.querySelector('[data-speed][aria-pressed="true"]');
    const s = Number(activeBtn?.dataset?.speed);
    return s === 2 || s === 4 ? s : 1;
  }

  function readDomMeta(live = null, snap = null) {
    const rows = document.querySelectorAll("#players tr");
    const playerNames = [];
    let meSlot = 0;
    let foundMe = false;
    let otherHumanCount = 0;

    rows.forEach((tr, idx) => {
      const cells = tr.querySelectorAll("td");
      const slotName = cells[0]?.textContent?.trim() || `P${idx + 1}`;
      const ctrl = cells[1]?.textContent?.trim() || "";
      const ctrlLower = ctrl.toLowerCase();
      const isMeRow = ctrlLower === "you" || /\(you\)/i.test(ctrl);
      const isNonHuman = !ctrl || ctrlLower === "bot" || ctrlLower === "empty" || ctrlLower === "closed";
      if (!isMeRow && !isNonHuman) {
        otherHumanCount++;
      }
      playerNames.push(
        ctrl && !isNonHuman
          ? `${slotName} (${ctrl.replace(/\s*\(you\)\s*/i, "")})`
          : slotName
      );
      if (!foundMe && isMeRow) {
        meSlot = idx;
        foundMe = true;
      }
    });
    if (!foundMe) {
      if (Number.isInteger(snap?.me)) meSlot = snap.me;
      else if (Number.isInteger(live?.me)) meSlot = live.me;
      else if (Number.isInteger(live?.seat)) meSlot = live.seat;
    }

    const configText = document.getElementById("config")?.textContent?.trim() || "";
    const rawSeed = snap?.seed ?? live?.seed ?? live?.config?.seed ?? parseSeedFromText(configText);
    const seed =
      rawSeed !== null && rawSeed !== undefined && rawSeed !== "" && Number.isInteger(Number(rawSeed))
        ? Number(rawSeed)
        : null;
    const speed = readSpeedFactor();
    const pauseBtn = document.getElementById("pause");
    const paused = pauseBtn?.getAttribute("aria-pressed") === "true";
    const hasRoomTag = /\broom\s+[a-z0-9_-]+\b/i.test(configText);
    const isMultiplayer = hasRoomTag || otherHumanCount > 0;
    const isSpectating = /\bspectating\b|\bas spectator\b/i.test(configText);
    const attackOrder =
      snap?.attackOrder ??
      live?.config?.attackOrder ??
      (/\bsequence\b/i.test(configText) ? "sequence" : /\brandom\b/i.test(configText) ? "random" : null);

    return {
      meSlot,
      playerNames,
      otherHumanCount,
      isMultiplayer,
      isSpectating,
      attackOrder,
      speed,
      paused,
      tickHz: Math.round(syncStats.measuredHz),
      lockstepCatchup: syncStats.lockstepCatchup,
      configText,
      seed,
      incomeText: document.getElementById("income")?.textContent?.trim() || "",
      search: location.search,
      dark: document.body.classList.contains("dark")
    };
  }

  function dispatchSingleCommand(live, snap, meSlot, cmd, allowAnyCountdownSecond = true) {
    if (!live || typeof live.send !== "function" || !snap || !cmd) return false;
    const player = Number.isInteger(cmd.player) ? cmd.player : meSlot;
    if (player !== meSlot) return false;

    // Actions allowed in BOTH wave & countdown (verified against sim/v2/actions.ts phaseReject)
    if (cmd.type === "catch" && Number.isInteger(cmd.wild)) {
      live.send({ type: "catch", player, wild: cmd.wild });
      return true;
    }
    if (cmd.type === "releaseWild" && Number.isInteger(cmd.wild)) {
      live.send({ type: "releaseWild", player, wild: cmd.wild });
      return true;
    }
    if (cmd.type === "pokeball") {
      if (!snap.pokeball) return false;
      live.send({ type: "pokeball", player });
      return true;
    }

    // Actions requiring countdown phase
    if (snap.phase !== "countdown") return false;
    if (!allowAnyCountdownSecond && snap.wave > 0 && (snap.secondsLeft > 5.2 || snap.secondsLeft <= 0.05)) {
      return false;
    }

    if (cmd.type === "upgrade" && Number.isInteger(cmd.unit)) {
      const payload = { type: "upgrade", player, unit: cmd.unit };
      if (typeof cmd.to === "string" && cmd.to) payload.to = cmd.to;
      live.send(payload);
      return true;
    }
    if (cmd.type === "trade") {
      const payload = { type: "trade", player };
      if (Number.isInteger(cmd.slot)) payload.slot = cmd.slot;
      live.send(payload);
      return true;
    }
    if (cmd.type === "moveUnit" && Number.isInteger(cmd.unit) && Number.isFinite(cmd.x) && Number.isFinite(cmd.y)) {
      live.send({ type: "moveUnit", player, unit: cmd.unit, x: cmd.x, y: cmd.y });
      return true;
    }
    if (cmd.type === "sell" && Number.isInteger(cmd.unit)) {
      live.send({ type: "sell", player, unit: cmd.unit });
      return true;
    }
    return false;
  }

  function poll(force = false) {
    const live = window.__live;
    const snap = live && typeof live.snapshot === "function" ? live.snapshot() : null;
    if (!snap) {
      if (lastActive !== false || force) {
        lastActive = false;
        syncStats.lastTick = -1;
        window.postMessage({ source: MSG_SOURCE, type: "inactive", meta: readDomMeta(live, null) }, "*");
      }
      return;
    }
    lastActive = true;

    const nowMs = performance.now();
    if (syncStats.lastTick >= 0 && snap.tick > syncStats.lastTick) {
      const dtTicks = snap.tick - syncStats.lastTick;
      const dtMs = Math.max(1, nowMs - syncStats.lastTickAtMs);
      const instHz = Math.min(160, (dtTicks * 1000) / dtMs);
      syncStats.measuredHz = syncStats.measuredHz * 0.7 + instHz * 0.3;
      syncStats.lastTickJump = dtTicks;
      syncStats.lockstepCatchup = dtTicks >= 4;
      syncStats.lastTick = snap.tick;
      syncStats.lastTickAtMs = nowMs;
    } else if (syncStats.lastTick < 0 || snap.tick < syncStats.lastTick) {
      syncStats.lastTick = snap.tick;
      syncStats.lastTickAtMs = nowMs;
      syncStats.measuredHz = 20 * readSpeedFactor();
      syncStats.lastTickJump = 0;
      syncStats.lockstepCatchup = false;
    }

    const meta = readDomMeta(live, snap);
    const me = snap.players?.[meta.meSlot];
    const selected = typeof live.selected === "function" ? live.selected() : [];
    const selKey = selected.join(",");
    const pokeballKey = snap.pokeball ? `${Math.round(snap.pokeball.x)}:${Math.round(snap.pokeball.y)}` : "";
    const curGold = me?.gold ?? -1;
    const curLives = me?.lives ?? -1;

    const nothingChanged =
      !force &&
      snap.tick === lastTickSent &&
      snap.phase === lastPhaseSent &&
      selKey === lastSelectedKey &&
      pokeballKey === lastPokeballKey &&
      curGold === lastGoldSent &&
      curLives === lastLivesSent;

    if (nothingChanged) {
      if (lastCam) {
        const camKey = `${lastCam.k.toFixed(4)}|${Math.round(lastCam.e)}|${Math.round(lastCam.f)}|${Math.round(lastCam.w)}|${Math.round(lastCam.h)}`;
        if (camKey !== lastCamKey) {
          lastCamKey = camKey;
          window.postMessage({ source: MSG_SOURCE, type: "camera", camera: lastCam }, "*");
        }
      }
      return;
    }

    const waveTracker = updateTracker(snap, meta.meSlot);
    const domWaveReport = readDomWaveReport();

    lastTickSent = snap.tick;
    lastPhaseSent = snap.phase;
    lastSelectedKey = selKey;
    lastPokeballKey = pokeballKey;
    lastGoldSent = curGold;
    lastLivesSent = curLives;
    if (lastCam) {
      lastCamKey = `${lastCam.k.toFixed(4)}|${Math.round(lastCam.e)}|${Math.round(lastCam.f)}|${Math.round(lastCam.w)}|${Math.round(lastCam.h)}`;
    }

    window.postMessage(
      {
        source: MSG_SOURCE,
        type: "snapshot",
        snapshot: snap,
        selected,
        meta,
        camera: lastCam,
        waveTracker,
        domWaveReport
      },
      "*"
    );
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.data?.source !== CMD_SOURCE) return;
    const d = ev.data;
    if (d.type === "ping") {
      ensureMatchData();
      if (cachedData) {
        window.postMessage({ source: MSG_SOURCE, type: "data", data: cachedData }, "*");
      }
      poll(true);
    } else if (d.type === "focusPlayer" && Number.isInteger(d.slot)) {
      const rows = document.querySelectorAll("#players tr");
      const target = rows[d.slot];
      if (target) target.click();
    } else if (d.type === "openWaveReport") {
      const wr = document.getElementById("wr");
      if (wr && wr.hidden) {
        document.getElementById("wr-open")?.click();
      }
      setTimeout(() => poll(true), 60);
    } else if (d.type === "instantAction" && d.command) {
      // 1-Click HUD actions: works at ANY second of countdown (and catch/releaseWild/pokeball during wave too!)
      const live = window.__live;
      const snap = live?.snapshot?.();
      const meta = readDomMeta(live, snap);
      if (dispatchSingleCommand(live, snap, meta.meSlot, d.command, true)) {
        setTimeout(() => poll(true), 20);
        setTimeout(() => poll(true), 75);
      }
    } else if (d.type === "instantBatch" && Array.isArray(d.commands)) {
      const live = window.__live;
      const snap = live?.snapshot?.();
      const meta = readDomMeta(live, snap);
      let any = false;
      for (const cmd of d.commands) {
        if (dispatchSingleCommand(live, snap, meta.meSlot, cmd, true)) any = true;
      }
      if (any) {
        setTimeout(() => poll(true), 20);
        setTimeout(() => poll(true), 75);
      }
    } else if (d.type === "manualMove" && Array.isArray(d.commands)) {
      const live = window.__live;
      const snap = live?.snapshot?.();
      const meta = readDomMeta(live, snap);
      if (!live || typeof live.send !== "function" || !snap || snap.phase !== "countdown") return;
      for (const cmd of d.commands) {
        dispatchSingleCommand(live, snap, meta.meSlot, cmd, true);
      }
      setTimeout(() => poll(true), 40);
    } else if (d.type === "execCommands" && Array.isArray(d.commands)) {
      // Last-5s automation batch
      const live = window.__live;
      const snap = live?.snapshot?.();
      const meta = readDomMeta(live, snap);
      if (!live || typeof live.send !== "function" || !snap) return;
      let any = false;
      for (const cmd of d.commands) {
        if (dispatchSingleCommand(live, snap, meta.meSlot, cmd, false)) any = true;
      }
      if (any) {
        setTimeout(() => poll(true), 25);
        setTimeout(() => poll(true), 75);
      }
    }
  });

  ensureMatchData();

  // Real-time 20Hz+ rAF loop when tab is visible + background interval fallback when hidden
  let rafActive = false;
  function rafLoop() {
    if (document.visibilityState !== "visible") {
      rafActive = false;
      return;
    }
    try {
      poll(false);
    } catch {
      // Ignore transient frame read errors
    }
    requestAnimationFrame(rafLoop);
  }

  function startSyncLoops() {
    if (!rafActive && document.visibilityState === "visible") {
      rafActive = true;
      requestAnimationFrame(rafLoop);
    }
  }

  document.addEventListener("visibilitychange", startSyncLoops);
  startSyncLoops();

  // Fallback timer ensures background tabs still process Pokeball Hunt & countdown ticks at ~25Hz
  setInterval(() => {
    if (document.visibilityState !== "visible") {
      try {
        poll(false);
      } catch {
        // Ignore transient errors
      }
    }
  }, 40);
})();
