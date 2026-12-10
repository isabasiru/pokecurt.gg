#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const EXT_DIR = __dirname;
await import(pathToFileURL(path.join(EXT_DIR, "engine.js")).href);
const Engine = globalThis.PokecrutEngine;
const RULES = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "data", "rules.json"), "utf8"));
const FALLBACK_DATA = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "data", "fallback-data.json"), "utf8"));
const CTX = Engine.buildContext(FALLBACK_DATA, RULES);

const VERSION = "2.2.0";

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      flags.json = true;
    } else if (a === "--help" || a === "-h") {
      flags.help = true;
    } else if (a === "--version" || a === "-v") {
      flags.version = true;
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      pos.push(a);
    }
  }
  return { cmd: pos[0] || "", args: pos.slice(1), flags };
}

function findUnit(query) {
  if (!query) return null;
  if (CTX.stages.has(query)) return CTX.stages.get(query);
  const q = String(query).toLowerCase();
  return (
    CTX.units.find((u) => u.id.toLowerCase() === q) ||
    CTX.units.find((u) => `${u.species} lv${u.level}`.toLowerCase() === q) ||
    CTX.units.find((u) => u.species.toLowerCase() === q) ||
    CTX.units.find((u) => u.species.toLowerCase().includes(q)) ||
    null
  );
}

function defaultSnapshot(mode = "duel", wave = 10, gold = 300) {
  const starter = findUnit("Charmander") || CTX.units.find((u) => u.damageMax > 0);
  const aura = findUnit("Eevee") || starter;
  return {
    tick: wave * 600,
    wave,
    phase: "countdown",
    secondsLeft: 12,
    me: 0,
    players: [
      {
        lives: 20,
        gold,
        pending: [],
        trades: []
      }
    ],
    units: [
      { id: 101, player: 0, side: "defender", unitId: starter.id, species: starter.species, hp: starter.hp, x: 200, y: 200, alive: true },
      { id: 102, player: 0, side: "defender", unitId: aura.id, species: aura.species, hp: aura.hp, x: 240, y: 200, alive: true }
    ]
  };
}

function cmdInfo() {
  return {
    ok: true,
    name: "pokecrut-ai",
    version: VERSION,
    standard: "CLI-Anything (https://clianything.cc/)",
    commands: ["info", "audit", "wave-sim", "matchup", "economy", "knowledge", "coach", "repl"],
    unitsLoaded: CTX.units.length,
    modes: Object.keys(RULES.modes || {}).filter((m) => !m.startsWith("_"))
  };
}

function cmdAudit(flags) {
  const mode = String(flags.mode || "duel");
  const wave = Math.max(1, Number(flags.wave) || 10);
  const gold = Math.max(0, Number(flags.gold) || 300);
  const income = flags.income === "bounty" ? "bounty" : Number(flags.income) || 70;
  const strict = flags.strict !== "false";

  let snap = defaultSnapshot(mode, wave, gold);
  if (flags.snapshot) {
    snap = JSON.parse(fs.readFileSync(path.resolve(String(flags.snapshot)), "utf8"));
  }

  const res = Engine.analyzeUpgrades(CTX, snap, snap.me || 0, mode, income, null, null, {
    strictSPriority: strict,
    qualityFocus: true
  });
  return {
    ok: true,
    mode,
    wave: res.wave,
    gold: res.gold,
    strictSPriority: res.strictSPriority,
    emergencyMode: res.emergencyMode,
    readinessPct: Math.round((res.pattern?.readinessRatio ?? 1) * 100),
    goldLock: res.goldLock,
    topRecommendations: (res.sPriorityCandidates || res.candidates || []).slice(0, 5).map((c) => ({
      unitId: c.unitId,
      from: `${c.fromSpecies} lv${c.fromLevel}`,
      to: `${c.toSpecies} lv${c.toLevel}`,
      cost: c.cost,
      deltaDps: Math.round(c.deltaDps),
      role: c.sRole || "CARRY"
    })),
    skippedFillers: (res.skippedFillerCandidates || []).length
  };
}

function cmdWaveSim(flags) {
  const mode = String(flags.mode || "duel");
  const wave = Math.max(1, Number(flags.wave) || 10);
  const count = Math.max(1, Math.min(10, Number(flags.count) || 4));
  const seed = flags.seed !== undefined ? Number(flags.seed) : null;

  if (mode.startsWith("survival")) {
    const sched = Engine.buildSurvivalSchedule(CTX, mode, wave, count, seed, null);
    return { ok: true, mode, startWave: wave, schedule: sched };
  }
  const waves = [];
  for (let w = wave; w < wave + count; w++) {
    const groups = Engine.predictUpcomingWaveGroups(CTX, mode, w, seed);
    waves.push({
      wave: w,
      groups: groups.map((g) => ({
        unitId: g.unitId || null,
        species: g.unitId ? CTX.stages.get(g.unitId)?.species || g.unitId : g.source || "pool",
        count: g.count,
        scale: g.scale || 1
      }))
    });
  }
  return { ok: true, mode, startWave: wave, waves };
}

function cmdMatchup(flags) {
  const atk = findUnit(flags.atk || "Charizard");
  const tgt = findUnit(flags.tgt || "Trainer");
  if (!atk || !tgt) {
    const err = new Error(`Unit tidak ditemukan (atk=${flags.atk}, tgt=${flags.tgt})`);
    err.exitCode = 2;
    throw err;
  }
  const dmgBonus = (Number(flags["dmg-bonus"]) || 0) / 100;
  const asBonus = (Number(flags["as-bonus"]) || 0) / 100;
  const mc = Engine.matchupCalc(CTX, atk, tgt, { damageBonus: dmgBonus, attackSpeedBonus: asBonus });
  return {
    ok: true,
    attacker: `${atk.species} lv${atk.level} (${atk.type})`,
    target: `${tgt.species} lv${tgt.level} (${tgt.type})`,
    baseDps: Math.round(mc.atkStats.totalDpsEst * 10) / 10,
    effectiveDps: Math.round(mc.effectiveDps * 10) / 10,
    typeMultiplier: mc.typeMultiplier,
    armorReductionPct: Math.round(mc.targetArmorReduction * 100),
    hitRatePct: Math.round(mc.hitRate * 100),
    ttkSeconds: Number.isFinite(mc.ttkSeconds) ? Math.round(mc.ttkSeconds * 100) / 100 : null
  };
}

function cmdEconomy(flags) {
  const mode = String(flags.mode || "duel");
  const incRaw = String(flags.income || "70");
  const income = incRaw === "bounty" ? "bounty" : Number(incRaw) || 70;
  const wave = Math.max(1, Number(flags.wave) || 10);
  const gold = Math.max(0, Number(flags.gold) || 300);
  const spend = Math.max(0, Number(flags.spend) || 100);
  const ahead = Math.max(1, Math.min(10, Number(flags.ahead) || 4));
  const proj = Engine.projectEconomy(RULES, mode, income, wave, gold, spend, ahead);
  return { ok: true, mode, ...proj };
}

function cmdKnowledge(flags) {
  const filePath = flags.file ? path.resolve(String(flags.file)) : "";
  if (!filePath) {
    return {
      ok: true,
      loaded: false,
      hint: "Gunakan --file <pokecrut-knowledge-*.json> untuk membaca hasil export dari Pokecrut+AI Popup/HUD.",
      matches: [],
      modelStats: []
    };
  }
  if (!fs.existsSync(filePath)) {
    const err = new Error(`File knowledge tidak ditemukan: ${filePath}`);
    err.exitCode = 2;
    throw err;
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const matches = Array.isArray(raw.matches) ? raw.matches : Array.isArray(raw) ? raw : [];
  const modelStats = raw.modelStats && typeof raw.modelStats === "object" ? Object.values(raw.modelStats) : [];
  const limit = Math.max(1, Math.min(50, Number(flags.limit) || 10));
  const wins = matches.filter((m) => m.result === "win").length;
  const losses = matches.filter((m) => m.result === "loss").length;
  return {
    ok: true,
    loaded: true,
    totalMatches: matches.length,
    wins,
    losses,
    modelStats: modelStats.sort((a, b) => (b.avgIq || 0) - (a.avgIq || 0)),
    recentMatches: matches.slice(0, limit)
  };
}

async function cmdCoach(flags) {
  const provider = String(flags.provider || "keyless");
  const audit = cmdAudit(flags);
  let knowledgeNotes = [];
  if (flags.knowledge && fs.existsSync(path.resolve(String(flags.knowledge)))) {
    const k = cmdKnowledge({ file: flags.knowledge, limit: 3 });
    knowledgeNotes = k.recentMatches.map((m) => `${m.mode} W${m.finalWave} ${m.result} (${(m.carries || []).slice(0, 2).join(",")})`);
  }

  const endpointMap = {
    keyless: { url: "https://text.pollinations.ai/openai", model: "openai-fast", token: "" },
    nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", model: "google/gemma-3-12b-it", token: flags.token || process.env.NVIDIA_API_KEY || "" },
    groq: { url: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.1-8b-instant", token: flags.token || process.env.GROQ_API_KEY || "" },
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-2.5-flash", token: flags.token || process.env.GEMINI_API_KEY || "" },
    openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", model: "openrouter/free", token: flags.token || process.env.OPENROUTER_API_KEY || "" },
    cerebras: { url: "https://api.cerebras.ai/v1/chat/completions", model: "llama3.1-8b", token: flags.token || process.env.CEREBRAS_API_KEY || "" },
    custom: { url: String(flags.endpoint || process.env.OPENAI_BASE_URL || ""), model: String(flags.model || "gpt-4o-mini"), token: flags.token || process.env.OPENAI_API_KEY || "" }
  };
  const route = endpointMap[provider] || endpointMap.keyless;
  if (!route.url) {
    const err = new Error("Custom provider membutuhkan --endpoint <url> atau OPENAI_BASE_URL.");
    err.exitCode = 2;
    throw err;
  }
  const model = flags.model ? String(flags.model) : route.model;
  const messages = [
    {
      role: "system",
      content: 'Kamu adalah Pokecrut+AI Coach (S-Prioritas + Gold Lock). Balas JSON: {"urgency":"HOLD|UPGRADE_CARRY","headline":"string","recommendedAction":"string"}'
    },
    {
      role: "user",
      content: JSON.stringify({ audit, knowledgeNotes })
    }
  ];

  const t0 = Date.now();
  const headers = { "Content-Type": "application/json" };
  if (route.token) headers.Authorization = `Bearer ${route.token}`;
  const res = await fetch(route.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages, temperature: 0.15, max_tokens: 900 })
  });
  const latencyMs = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`AI HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 140)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || "";
  const inTok = Number(data?.usage?.prompt_tokens) || Math.ceil(JSON.stringify(messages).length / 4);
  const outTok = Number(data?.usage?.completion_tokens) || Math.ceil(content.length / 4);
  return {
    ok: true,
    provider,
    model: data?.model || model,
    latencyMs,
    inTok,
    outTok,
    advice: content
  };
}

async function runCommand(cmd, flags) {
  if (flags.version) return { ok: true, name: "pokecrut-ai", version: VERSION };
  if (flags.help || cmd === "help") return cmdInfo();
  switch (cmd) {
    case "info":
      return cmdInfo();
    case "audit":
      return cmdAudit(flags);
    case "wave-sim":
      return cmdWaveSim(flags);
    case "matchup":
      return cmdMatchup(flags);
    case "economy":
      return cmdEconomy(flags);
    case "knowledge":
      return cmdKnowledge(flags);
    case "coach":
      return await cmdCoach(flags);
    default: {
      const err = new Error(`Command tidak dikenal: "${cmd}". Jalankan dengan --help untuk daftar perintah.`);
      err.exitCode = 2;
      throw err;
    }
  }
}

async function runRepl() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "pokecrut-ai> " });
  console.log(`Pokecrut+AI CLI v${VERSION} (CLI-Anything). Ketik 'info', 'audit', 'wave-sim', 'matchup', 'economy', 'knowledge', atau 'exit'.`);
  rl.prompt();
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }
    if (trimmed === "exit" || trimmed === "quit") {
      rl.close();
      return;
    }
    const parts = trimmed.split(/\s+/);
    const parsed = parseArgs(parts);
    try {
      const out = await runCommand(parsed.cmd || "info", parsed.flags);
      console.log(JSON.stringify(out, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ ok: false, error: err.message }));
    }
    rl.prompt();
  });
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.cmd && !parsed.flags.help && !parsed.flags.version && !parsed.flags.json) {
    await runRepl();
    return;
  }
  if (parsed.cmd === "repl") {
    await runRepl();
    return;
  }
  try {
    const out = await runCommand(parsed.cmd || "info", parsed.flags);
    if (parsed.flags.json) {
      console.log(JSON.stringify(out));
    } else {
      console.log(JSON.stringify(out, null, 2));
    }
  } catch (err) {
    const code = err.exitCode || 1;
    if (parsed.flags.json) {
      console.error(JSON.stringify({ ok: false, error: err.message, exitCode: code }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exit(code);
  }
}

main();
