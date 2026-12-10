(() => {
  "use strict";

  const PROVIDERS = {
    keyless: {
      id: "keyless",
      label: "Keyless Cloud Free (Pollinations)",
      endpoint: "https://text.pollinations.ai/openai",
      models: ["openai-fast", "openai"],
      keyless: true
    },
    nvidia: {
      id: "nvidia",
      label: "NVIDIA NIM Free",
      endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
      models: ["google/gemma-3-12b-it", "nvidia/nemotron-3.5-lightning-30b-a3b", "minimaxai/minimax-m3.1-flash"],
      keyless: false
    },
    groq: {
      id: "groq",
      label: "Groq Free",
      endpoint: "https://api.groq.com/openai/v1/chat/completions",
      models: ["llama-3.1-8b-instant", "openai/gpt-oss-120b", "qwen/qwen3-32b"],
      keyless: false
    },
    gemini: {
      id: "gemini",
      label: "Google Gemini Free",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      models: ["gemini-2.5-flash", "gemini-2.0-flash"],
      keyless: false
    },
    openrouter: {
      id: "openrouter",
      label: "OpenRouter :free",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      models: ["openrouter/free", "nvidia/nemotron-3.5-lightning:free", "google/gemma-4-26b-a4b-it:free"],
      keyless: false,
      extraHeaders: {
        "HTTP-Referer": "https://pokecrut.web.id",
        "X-Title": "Pokecrut+AI"
      }
    },
    cerebras: {
      id: "cerebras",
      label: "Cerebras Free",
      endpoint: "https://api.cerebras.ai/v1/chat/completions",
      models: ["llama3.1-8b", "llama-3.3-70b"],
      keyless: false
    },
    ninerouter: {
      id: "ninerouter",
      label: "9Router Proxy",
      endpoint: "http://localhost:20128/v1/chat/completions",
      models: ["auto", "openai/gpt-4o-mini"],
      keyless: false
    },
    custom: {
      id: "custom",
      label: "Custom OpenAI Endpoint",
      endpoint: "",
      models: ["gpt-4o-mini"],
      keyless: false
    }
  };

  const DEFAULT_AI_CONFIG = {
    provider: "auto", // auto | keyless | nvidia | groq | gemini | openrouter | cerebras | ninerouter | custom
    tokensText: "", // newline/comma separated API keys (nvapi-..., gsk_..., AIza..., sk-or-..., csk-...)
    customEndpoint: "",
    customModel: "",
    nineRouterEnabled: false,
    nineRouterEndpoint: "http://localhost:20128/v1/chat/completions",
    nineRouterToken: "",
    nineRouterModel: "",
    fallbackKeyless: true,
    aiAutoPin: true,
    autoWaveConsult: true
  };

  let rrCursor = 0;
  const cooldownMap = new Map(); // routeKey -> timestamp ms
  const coachCache = new Map(); // sig -> { ts, response }
  const discoveredModelCache = new Map(); // providerId -> { ts, model }

  const MODEL_BASE_IQ = {
    "nvidia/nemotron-3-ultra-550b-a55b": 128,
    "nvidia/nemotron-3.5-super-vl-120b-a12b": 124,
    "gemini-2.5-flash": 122,
    "nvidia/nemotron-3.5-lightning-30b-a3b": 120,
    "nvidia/nemotron-3.5-lightning:free": 120,
    "google/gemma-4-31b-it:free": 119,
    "google/gemma-4-26b-a4b-it:free": 117,
    "openai/gpt-oss-120b": 120,
    "qwen/qwen3-32b": 116,
    "google/gemma-3-12b-it": 114,
    "gemini-2.0-flash": 114,
    "gpt-4o-mini": 112,
    "openrouter/free": 112,
    "openai": 110,
    "openai-fast": 106,
    "llama-3.1-8b-instant": 104,
    "llama3.1-8b": 104
  };
  const MAX_MATCH_KNOWLEDGE = 50;

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getBaseIq(model) {
    const m = String(model || "").trim();
    if (!m) return 105;
    if (MODEL_BASE_IQ[m]) return MODEL_BASE_IQ[m];
    const lower = m.toLowerCase();
    for (const [k, v] of Object.entries(MODEL_BASE_IQ)) {
      if (lower.includes(k.toLowerCase())) return v;
    }
    if (lower.includes("70b") || lower.includes("pro") || lower.includes("2.5")) return 116;
    if (lower.includes("8b") || lower.includes("mini") || lower.includes("fast")) return 103;
    return 105;
  }

  function estimateTokens(text) {
    return Math.max(1, Math.ceil(String(text || "").length / 4));
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (res) => resolve(res || {}));
      } catch {
        resolve({});
      }
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(obj, () => resolve(true));
      } catch {
        resolve(false);
      }
    });
  }

  function modelStatKey(providerId, model) {
    return `${providerId || "unknown"}:${model || "default"}`;
  }

  async function recordModelCall({ providerId, model, latencyMs, inTok, outTok }) {
    const key = modelStatKey(providerId, model);
    const data = await storageGet(["pokecrutModelStats"]);
    const map = { ...(data.pokecrutModelStats || {}) };
    const baseIq = getBaseIq(model);
    const prev = map[key] || {
      key,
      providerId,
      model,
      baseIq,
      liveDelta: 0,
      avgIq: baseIq,
      calls: 0,
      totalLatencyMs: 0,
      avgLatencyMs: 0,
      totalInTok: 0,
      avgInTok: 0,
      totalOutTok: 0,
      avgOutTok: 0,
      winWaves: 0,
      lossWaves: 0,
      matchWins: 0,
      matchLosses: 0,
      lastUsedAt: 0
    };
    const calls = (prev.calls || 0) + 1;
    const totalLatencyMs = (prev.totalLatencyMs || 0) + Math.max(0, Number(latencyMs) || 0);
    const totalInTok = (prev.totalInTok || 0) + Math.max(0, Number(inTok) || 0);
    const totalOutTok = (prev.totalOutTok || 0) + Math.max(0, Number(outTok) || 0);
    map[key] = {
      ...prev,
      providerId,
      model,
      baseIq,
      avgIq: prev.avgIq || baseIq,
      calls,
      totalLatencyMs,
      avgLatencyMs: Math.round(totalLatencyMs / calls),
      totalInTok,
      avgInTok: Math.round(totalInTok / calls),
      totalOutTok,
      avgOutTok: Math.round(totalOutTok / calls),
      lastUsedAt: Date.now()
    };
    await storageSet({ pokecrutModelStats: map });
    return map[key];
  }

  async function recordModelOutcome({ providerId, model, kind, win }) {
    if (!providerId || !model) return null;
    const key = modelStatKey(providerId, model);
    const data = await storageGet(["pokecrutModelStats"]);
    const map = { ...(data.pokecrutModelStats || {}) };
    const baseIq = getBaseIq(model);
    const prev = map[key] || {
      key,
      providerId,
      model,
      baseIq,
      liveDelta: 0,
      avgIq: baseIq,
      calls: 0,
      totalLatencyMs: 0,
      avgLatencyMs: 0,
      totalInTok: 0,
      avgInTok: 0,
      totalOutTok: 0,
      avgOutTok: 0,
      winWaves: 0,
      lossWaves: 0,
      matchWins: 0,
      matchLosses: 0,
      lastUsedAt: Date.now()
    };
    const step = kind === "match" ? (win ? 3.5 : -3.0) : win ? 1.2 : -2.0;
    const liveDelta = clamp((prev.liveDelta || 0) * 0.88 + step, -15, 20);
    const avgIq = Math.round(clamp(baseIq + liveDelta, 80, 145) * 10) / 10;
    map[key] = {
      ...prev,
      baseIq,
      liveDelta: Math.round(liveDelta * 100) / 100,
      avgIq,
      winWaves: (prev.winWaves || 0) + (kind === "wave" && win ? 1 : 0),
      lossWaves: (prev.lossWaves || 0) + (kind === "wave" && !win ? 1 : 0),
      matchWins: (prev.matchWins || 0) + (kind === "match" && win ? 1 : 0),
      matchLosses: (prev.matchLosses || 0) + (kind === "match" && !win ? 1 : 0)
    };
    await storageSet({ pokecrutModelStats: map });
    return map[key];
  }

  async function getSortedModelStats() {
    const data = await storageGet(["pokecrutModelStats"]);
    const map = data.pokecrutModelStats || {};
    return Object.values(map).sort((a, b) => (b.avgIq || 0) - (a.avgIq || 0) || (b.calls || 0) - (a.calls || 0));
  }

  function compactMatchSummary(raw) {
    if (!raw || typeof raw !== "object") return null;
    const carries = Array.isArray(raw.carries) ? raw.carries.slice(0, 6).map((c) => String(c).slice(0, 48)) : [];
    const trades = Array.isArray(raw.trades) ? raw.trades.slice(0, 6).map((t) => String(t).slice(0, 48)) : [];
    const leaks = Array.isArray(raw.leaks)
      ? raw.leaks.slice(0, 6).map((l) => ({
          wave: Number(l?.wave) || 0,
          lost: Number(l?.lost) || 0,
          creeps: Array.isArray(l?.creeps) ? l.creeps.slice(0, 3).map((x) => String(x).slice(0, 32)) : []
        }))
      : [];
    return {
      id: String(raw.id || `m_${Date.now()}_${Number(raw.finalWave) || 0}`).slice(0, 48),
      ts: Number(raw.ts) || Date.now(),
      mode: String(raw.mode || "duel").slice(0, 24),
      result: ["win", "loss", "ended"].includes(raw.result) ? raw.result : "ended",
      finalWave: Math.max(0, Number(raw.finalWave) || 0),
      startLives: Number(raw.startLives) || 0,
      endLives: Number(raw.endLives) || 0,
      gold: Math.max(0, Math.round(Number(raw.gold) || 0)),
      aiModel: String(raw.aiModel || "").slice(0, 64),
      carries,
      trades,
      leaks,
      note: String(raw.note || "").slice(0, 220)
    };
  }

  async function saveMatchKnowledge(summaryRaw) {
    const entry = compactMatchSummary(summaryRaw);
    if (!entry) return [];
    const data = await storageGet(["pokecrutMatchKnowledge"]);
    const list = Array.isArray(data.pokecrutMatchKnowledge) ? [...data.pokecrutMatchKnowledge] : [];
    const idx = list.findIndex((m) => m.id === entry.id);
    if (idx >= 0) {
      list[idx] = entry;
    } else {
      list.unshift(entry);
    }
    list.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    if (list.length > MAX_MATCH_KNOWLEDGE) list.length = MAX_MATCH_KNOWLEDGE;
    await storageSet({ pokecrutMatchKnowledge: list });
    return list;
  }

  async function getMatchKnowledge() {
    const data = await storageGet(["pokecrutMatchKnowledge"]);
    return Array.isArray(data.pokecrutMatchKnowledge) ? data.pokecrutMatchKnowledge : [];
  }

  function selectRelevantKnowledge(list, payload) {
    if (!Array.isArray(list) || !list.length) return [];
    const mode = payload?.mode || "";
    const wave = Number(payload?.wave) || 0;
    const scored = list.map((m) => {
      let score = 0;
      if (m.mode === mode) score += 3;
      if (m.result === "win") score += 2;
      if (Array.isArray(m.leaks) && m.leaks.some((l) => Math.abs((l.wave || 0) - wave) <= 4)) score += 3;
      return { m, score };
    });
    scored.sort((a, b) => b.score - a.score || (b.m.ts || 0) - (a.m.ts || 0));
    return scored.slice(0, 4).map(({ m }) => {
      const leakTxt = (m.leaks || [])
        .slice(0, 2)
        .map((l) => `W${l.wave}(-${l.lost}❤:${(l.creeps || []).join("/")})`)
        .join(",");
      return `${m.mode} W${m.finalWave} ${m.result} | carry:[${(m.carries || []).slice(0, 3).join(",")}]${leakTxt ? ` | bocor:${leakTxt}` : ""}`;
    });
  }

  function detectProviderFromToken(token, preferredProvider) {
    const t = String(token || "").trim();
    if (!t) return null;
    if (preferredProvider && preferredProvider !== "auto" && PROVIDERS[preferredProvider] && !PROVIDERS[preferredProvider].keyless) {
      if (preferredProvider === "custom") return "custom";
      // Still respect unambiguous prefixes if user pasted a mixed pool while on nvidia/groq, unless custom
    }
    if (t.startsWith("nvapi-")) return "nvidia";
    if (t.startsWith("gsk_")) return "groq";
    if (t.startsWith("AIza") || t.startsWith("AQ.")) return "gemini";
    if (t.startsWith("sk-or-")) return "openrouter";
    if (t.startsWith("csk-")) return "cerebras";
    if (/^(sk[-_]9r[-_]|9r[-_])/i.test(t)) return "ninerouter";
    if (preferredProvider && preferredProvider !== "auto" && PROVIDERS[preferredProvider] && !PROVIDERS[preferredProvider].keyless) {
      return preferredProvider;
    }
    return "nvidia";
  }

  function maskToken(token) {
    const t = String(token || "").trim();
    if (t.length <= 10) return t ? `${t.slice(0, 3)}***` : "keyless";
    return `${t.slice(0, 6)}…${t.slice(-4)}`;
  }

  function parseTokens(tokensText, preferredProvider) {
    const rawList = String(tokensText || "")
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const entries = [];
    for (const tok of rawList) {
      // Allow optional prefix syntax like "nvidia:xxx", "groq=xxx", or "9router:xxx"
      let explicitProv = null;
      let cleanTok = tok;
      const m = tok.match(/^(nvidia|groq|gemini|openrouter|cerebras|ninerouter|9router|custom)\s*[:=]\s*(.+)$/i);
      if (m) {
        explicitProv = m[1].toLowerCase() === "9router" ? "ninerouter" : m[1].toLowerCase();
        cleanTok = m[2].trim();
      }
      const provId = explicitProv || detectProviderFromToken(cleanTok, preferredProvider);
      if (provId && PROVIDERS[provId]) {
        entries.push({ providerId: provId, token: cleanTok, masked: maskToken(cleanTok) });
      }
    }
    return entries;
  }

  function normalizeChatEndpoint(rawUrl, fallback = "http://localhost:20128/v1/chat/completions") {
    const u = String(rawUrl || "").trim().replace(/\/+$/, "");
    if (!u) return fallback;
    if (/\/chat\/completions$/i.test(u)) return u;
    if (/\/v1$/i.test(u)) return `${u}/chat/completions`;
    return `${u}/v1/chat/completions`;
  }

  function buildCandidateRoutes(cfg, modelStats = {}) {
    const now = Date.now();
    const pref = cfg.provider || "auto";
    const parsed = parseTokens(cfg.tokensText, pref);
    const routes = [];

    if (pref === "keyless") {
      const keylessModels = cfg.customModel?.trim() ? [cfg.customModel.trim()] : PROVIDERS.keyless.models;
      const activeKeyless = [];
      const cooledKeyless = [];
      for (const model of keylessModels) {
        const rKey = `keyless:${model}`;
        const cd = cooldownMap.get(rKey) || 0;
        const st = modelStats[modelStatKey("keyless", model)];
        const iq = st?.avgIq ?? getBaseIq(model);
        const latPenalty = st?.avgLatencyMs ? Math.min(12, st.avgLatencyMs / 600) : 0;
        const routeObj = {
          rKey,
          providerId: "keyless",
          label: PROVIDERS.keyless.label,
          endpoint: PROVIDERS.keyless.endpoint,
          model,
          token: "",
          masked: "free-cloud",
          keyless: true,
          smartScore: iq - latPenalty
        };
        if (cd > now) cooledKeyless.push(routeObj);
        else activeKeyless.push(routeObj);
      }
      activeKeyless.sort((a, b) => (b.smartScore || 0) - (a.smartScore || 0));
      return [...activeKeyless, ...cooledKeyless];
    }

    // Filter tokens if specific non-auto provider selected, else rotate across all tokens
    let usableTokens =
      pref === "auto"
        ? parsed
        : parsed.filter((e) => e.providerId === pref);
    if (pref !== "auto" && usableTokens.length === 0 && parsed.length > 0 && pref !== "custom" && pref !== "ninerouter") {
      usableTokens = parsed;
    }

    if (usableTokens.length > 0) {
      const n = usableTokens.length;
      const start = rrCursor % n;
      rrCursor = (rrCursor + 1) % n;
      const activeRoutes = [];
      const cooledRoutes = [];

      for (let i = 0; i < n; i++) {
        const entry = usableTokens[(start + i) % n];
        const prov = PROVIDERS[entry.providerId];
        if (!prov) continue;
        const endpoint =
          entry.providerId === "custom"
            ? String(cfg.customEndpoint || "").trim()
            : entry.providerId === "ninerouter"
              ? String(cfg.customEndpoint || "").trim() || prov.endpoint
              : prov.endpoint;
        if (!endpoint) continue;
        const models = cfg.customModel?.trim() ? [cfg.customModel.trim()] : prov.models;
        for (const model of models) {
          const rKey = `${entry.providerId}:${entry.masked}:${model}`;
          const cd = cooldownMap.get(rKey) || 0;
          const st = modelStats[modelStatKey(entry.providerId, model)];
          const iq = st?.avgIq ?? getBaseIq(model);
          const latPenalty = st?.avgLatencyMs ? Math.min(12, st.avgLatencyMs / 600) : 0;
          const routeObj = {
            rKey,
            providerId: entry.providerId,
            label: prov.label,
            endpoint,
            model,
            token: entry.token,
            masked: entry.masked,
            extraHeaders: prov.extraHeaders || null,
            keyless: false,
            smartScore: iq - latPenalty
          };
          if (cd > now) cooledRoutes.push(routeObj);
          else activeRoutes.push(routeObj);
        }
      }
      if (pref === "auto" && activeRoutes.length > 1) {
        activeRoutes.sort((a, b) => (b.smartScore || 0) - (a.smartScore || 0));
      }
      routes.push(...activeRoutes, ...cooledRoutes.slice(0, 1));
    }

    // Dedicated 9Router route (works alongside other providers in Auto mode, or standalone)
    const useNineRouter =
      pref === "ninerouter" ||
      (pref === "auto" && !!cfg.nineRouterEnabled && (!!cfg.nineRouterToken?.trim() || !!cfg.nineRouterEndpoint?.trim()));
    if (useNineRouter) {
      const nrEndpoint = normalizeChatEndpoint(
        cfg.nineRouterEndpoint || (pref === "ninerouter" ? cfg.customEndpoint : ""),
        PROVIDERS.ninerouter.endpoint
      );
      const nrToken = String(cfg.nineRouterToken || "").trim();
      const nrModels = cfg.nineRouterModel?.trim()
        ? [cfg.nineRouterModel.trim()]
        : pref === "ninerouter" && cfg.customModel?.trim()
          ? [cfg.customModel.trim()]
          : PROVIDERS.ninerouter.models;
      const nrMasked = nrToken ? maskToken(nrToken) : "local-no-key";
      for (const model of nrModels) {
        const rKey = `ninerouter:${nrMasked}:${model}`;
        const cd = cooldownMap.get(rKey) || 0;
        const st = modelStats[modelStatKey("ninerouter", model)];
        const iq = st?.avgIq ?? getBaseIq(model);
        const latPenalty = st?.avgLatencyMs ? Math.min(12, st.avgLatencyMs / 600) : 0;
        const nrRoute = {
          rKey,
          providerId: "ninerouter",
          label: PROVIDERS.ninerouter.label,
          endpoint: nrEndpoint,
          model,
          token: nrToken,
          masked: nrMasked,
          keyless: !nrToken,
          smartScore: iq - latPenalty
        };
        if (cd <= now) routes.unshift(nrRoute);
        else routes.push(nrRoute);
      }
    } else if (pref === "custom" && cfg.customEndpoint?.trim()) {
      routes.push({
        rKey: "custom:no-key",
        providerId: "custom",
        label: PROVIDERS.custom.label,
        endpoint: normalizeChatEndpoint(cfg.customEndpoint.trim(), cfg.customEndpoint.trim()),
        model: cfg.customModel?.trim() || "gpt-4o-mini",
        token: "",
        masked: "no-key",
        keyless: true
      });
    }

    if (pref === "auto" || cfg.fallbackKeyless !== false || routes.length === 0) {
      for (const model of PROVIDERS.keyless.models) {
        routes.push({
          rKey: `keyless:${model}`,
          providerId: "keyless",
          label: PROVIDERS.keyless.label,
          endpoint: PROVIDERS.keyless.endpoint,
          model,
          token: "",
          masked: "free-cloud",
          keyless: true
        });
      }
    }

    return routes;
  }

  function extractJsonObject(rawText) {
    if (!rawText) return null;
    const noThink = String(rawText).replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const trimmed = noThink || String(rawText).trim();
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
    try {
      return JSON.parse(candidate);
    } catch {
      const start = candidate.indexOf("{");
      const end = candidate.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(candidate.slice(start, end + 1));
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  async function discoverLiveModel(route, excludeModel) {
    if (!route?.endpoint || route.keyless) return null;
    const cached = discoveredModelCache.get(route.providerId);
    if (cached && cached.model !== excludeModel && Date.now() - cached.ts < 30 * 60 * 1000) {
      return cached.model;
    }
    const modelsUrl = route.endpoint.replace(/\/chat\/completions\/?$/, "/models");
    if (!modelsUrl || modelsUrl === route.endpoint) return null;
    try {
      const headers = { ...(route.extraHeaders || {}) };
      if (route.token) headers.Authorization = `Bearer ${route.token}`;
      const r = await fetch(modelsUrl, { headers });
      if (!r.ok) return null;
      const j = await r.json();
      const arr = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
      const badRe = /embed|guard|safety|retriever|whisper|tts|nvclip|video-detector|moderation|audio|image|rerank|translate/i;
      let ids = arr
        .map((m) => (typeof m === "string" ? m : m?.id || m?.name || ""))
        .filter((id) => id && id !== excludeModel && !badRe.test(id));
      if (route.providerId === "openrouter") {
        const freeIds = ids.filter((id) => id === "openrouter/free" || id.endsWith(":free"));
        if (freeIds.length) ids = freeIds;
      }
      if (!ids.length) return null;
      const preferred =
        ids.find((id) => /nemotron-3\.5-lightning|nemotron-3|gemma-4|llama-3\.1-8b-instant|gemini-2\.5-flash|qwen3|gpt-oss-120b(?!-medium)/i.test(id)) ||
        ids.find((id) => !/gpt-oss-120b-medium/i.test(id)) ||
        ids[0];
      discoveredModelCache.set(route.providerId, { ts: Date.now(), model: preferred });
      return preferred;
    } catch {
      return null;
    }
  }

  async function callRoute(route, messages, maxTokens = 420, timeoutMs = 13000, allowDiscover = true) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error(`Timeout ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    const t0 = Date.now();
    try {
      const headers = {
        "Content-Type": "application/json",
        ...(route.extraHeaders || {})
      };
      if (route.token) {
        headers.Authorization = `Bearer ${route.token}`;
      }
      const body = {
        model: route.model,
        messages,
        temperature: 0.15,
        max_tokens: maxTokens
      };
      const res = await fetch(route.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const latencyMs = Date.now() - t0;
      if (!res.ok) {
        const errTxt = (await res.text().catch(() => "")).slice(0, 180);
        if (
          (res.status === 404 ||
            res.status === 410 ||
            (route.providerId === "ninerouter" && (res.status === 400 || res.status === 422 || (res.status === 503 && /404|not found/i.test(errTxt))))) &&
          allowDiscover
        ) {
          const liveModel = await discoverLiveModel(route, route.model);
          if (liveModel && liveModel !== route.model) {
            return await callRoute({ ...route, model: liveModel }, messages, maxTokens, timeoutMs, false);
          }
        }
        if (route.rKey && (res.status === 429 || res.status === 401 || res.status === 402 || res.status === 404 || res.status === 410 || res.status >= 500)) {
          cooldownMap.set(route.rKey, Date.now() + (res.status === 429 ? 60000 : 120000));
        }
        throw new Error(`HTTP ${res.status}${errTxt ? `: ${errTxt}` : ""}`);
      }
      const data = await res.json();
      const msgObj = data?.choices?.[0]?.message;
      const content =
        (msgObj?.content && String(msgObj.content).trim()) ||
        (data?.choices?.[0]?.text && String(data.choices[0].text).trim()) ||
        (data?.output_text && String(data.output_text).trim()) ||
        (msgObj?.reasoning_content && String(msgObj.reasoning_content).trim()) ||
        (msgObj?.reasoning && String(msgObj.reasoning).trim()) ||
        "";
      if (!content) throw new Error("Empty AI response");
      const inTok = Number(data?.usage?.prompt_tokens) || estimateTokens(JSON.stringify(messages));
      const outTok = Number(data?.usage?.completion_tokens) || estimateTokens(content);
      return {
        ok: true,
        content: String(content),
        modelUsed: data?.model || route.model,
        latencyMs,
        inTok,
        outTok
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function getStoredConfig(overrideCfg) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(["pokecrutAiConfig"], (res) => {
          resolve({ ...DEFAULT_AI_CONFIG, ...(res?.pokecrutAiConfig || {}), ...(overrideCfg || {}) });
        });
      } catch {
        resolve({ ...DEFAULT_AI_CONFIG, ...(overrideCfg || {}) });
      }
    });
  }

  function buildCoachMessages(payload, pastKnowledge = []) {
    const sys = [
      "Kamu adalah Pokecrut+AI Grandmaster Coach untuk game tower-defense Pokemon Pokecrut (pokecrut.web.id).",
      "ATURAN MUTLAK S-PRIORITAS & GOLD LOCK:",
      "1. JANGAN PERNAH menyuruh upgrade semua unit merata! Unit B/C filler WAJIB 100% di-skip.",
      "2. Kunci hanya: maksimal 1-2 Hyper-Carry terbaik (ceiling DPS tinggi/Legend/AoE/Pierce vs Divine), 1 Aura terbaik, 1 Main Tank frontline, dan unit jalur Trade menguntungkan (-t slot).",
      "3. Tahan sisa gold (Gold Lock) untuk evolusi berantai Hyper-Carry #1 dan menjaga bracket bunga (interest), KECUALI nyawa bocor / readiness < 95% (DARURAT).",
      "4. PATUHI FAKTA JSON: DILARANG menulis Darurat/nyawa habis jika emergencyMode=false dan lives>8. DILARANG menyuruh trade jika tidak ada item di trades dengan verdict 'TRADE SEKARANG'. Hanya sebut unit yang ada di defenders/topUpgrades/trades/wildTop.",
      pastKnowledge.length ? `5. PELAJARI RIWAYAT MATCH LALU (hindari kebocoran serupa, tiru carry pemenang): ${pastKnowledge.join(" || ")}` : "",
      "Balas HANYA dengan JSON valid tanpa teks lain, skema persis:",
      '{"pinnedUnitIds":[number],"skipUnitIds":[number],"goldLockTarget":number,"urgency":"HOLD|UPGRADE_CARRY|TRADE|CATCH|EMERGENCY","headline":"string singkat Bahasa Indonesia","recommendedAction":"1 aksi paling krusial sekarang","advice":["poin 1","poin 2","poin 3"]}'
    ]
      .filter(Boolean)
      .join("\n");

    const usr = JSON.stringify(payload);
    return [
      { role: "system", content: sys },
      { role: "user", content: usr }
    ];
  }

  function normalizeCoachResult(parsed, payload) {
    const validIds = new Set((payload?.defenders || []).map((d) => Number(d.id)).filter(Number.isInteger));
    const pinned = Array.isArray(parsed?.pinnedUnitIds)
      ? parsed.pinnedUnitIds.map(Number).filter((id) => validIds.has(id)).slice(0, 4)
      : [];
    const pinnedSet = new Set(pinned);
    const skipped = Array.isArray(parsed?.skipUnitIds)
      ? parsed.skipUnitIds.map(Number).filter((id) => validIds.has(id) && !pinnedSet.has(id))
      : [];
    const allowedUrgency = ["HOLD", "UPGRADE_CARRY", "TRADE", "CATCH", "EMERGENCY"];
    let urgency = allowedUrgency.includes(parsed?.urgency) ? parsed.urgency : "HOLD";
    const livesVal = payload?.lives ?? 20;
    const isActuallyEmergency = !!payload?.emergencyMode || livesVal <= 8;
    const readyTrade = (payload?.trades || []).find((t) => t.verdict === "TRADE SEKARANG");
    const topAffUpg = (payload?.topUpgrades || []).find((u) => u.affordable);
    const hasWild = (payload?.wildTop || []).length > 0;

    if (payload?.wave <= 1 && !(payload?.defenders || []).length && hasWild) {
      urgency = "CATCH";
    } else {
      if (urgency === "EMERGENCY" && !isActuallyEmergency) {
        urgency = topAffUpg ? "UPGRADE_CARRY" : "HOLD";
      }
      if (urgency === "TRADE" && !readyTrade) {
        urgency = topAffUpg ? "UPGRADE_CARRY" : "HOLD";
      }
      if (urgency === "CATCH" && !hasWild) {
        urgency = topAffUpg ? "UPGRADE_CARRY" : "HOLD";
      }
    }

    const maxReasonableLock = Math.max(
      payload?.interestFloor || 0,
      payload?.topUpgrades?.[0]?.cost || 0,
      (payload?.gold || 0) + (payload?.income || 0) * 2
    );
    const goldLockTarget = isActuallyEmergency
      ? 0
      : Math.min(maxReasonableLock, Math.max(0, Math.round(Number(parsed?.goldLockTarget) || 0)));

    let headline = String(parsed?.headline || "Fokus S-Prioritas & Jaga Bunga").slice(0, 140);
    let recommendedAction = String(parsed?.recommendedAction || "").slice(0, 180);
    if (livesVal > 8 && /nyawa habis|sekarat/i.test(`${headline} ${recommendedAction}`)) {
      headline = payload?.wave <= 1
        ? `Wave 1 (Lives ${livesVal}) — Tangkap Starter`
        : `Siaga (Readiness ${payload?.readinessPct ?? 100}% · Lives ${livesVal})`;
      recommendedAction = topAffUpg
        ? `Upgrade ${topAffUpg.label} (${topAffUpg.cost}g)`
        : (hasWild ? `Catch ${payload.wildTop[0].species} (${payload.wildTop[0].price}g, ${payload.wildTop[0].chancePct}%)` : `Tahan gold (bunga ${payload?.interestFloor ?? 0}g)`);
    } else if (!isActuallyEmergency && /darurat/i.test(`${headline} ${recommendedAction}`)) {
      headline = `Mode Normal (Readiness ${payload?.readinessPct ?? 100}% · Lives ${livesVal})`;
      recommendedAction = topAffUpg
        ? `Upgrade ${topAffUpg.label} (${topAffUpg.cost}g)`
        : `Tahan gold (bunga ${payload?.interestFloor ?? 0}g) untuk evolusi carry utama`;
    }
    if (!readyTrade && /\btrade\b/i.test(recommendedAction)) {
      recommendedAction = topAffUpg
        ? `Upgrade ${topAffUpg.label} (${topAffUpg.cost}g)`
        : (hasWild ? `Catch ${payload.wildTop[0].species} (${payload.wildTop[0].price}g, ${payload.wildTop[0].chancePct}%)` : `Tahan gold & jaga bunga ${payload?.interestFloor ?? 0}g`);
    }

    const advice = Array.isArray(parsed?.advice)
      ? parsed.advice
          .map((x) => String(x).slice(0, 180))
          .filter((x) => {
            if (!x) return false;
            if (livesVal > 8 && /nyawa habis|sekarat/i.test(x)) return false;
            if (!isActuallyEmergency && /\bdarurat\b/i.test(x)) return false;
            if (!readyTrade && /\btrade\b/i.test(x)) return false;
            return true;
          })
          .slice(0, 4)
      : [];

    return {
      pinnedUnitIds: pinned,
      skipUnitIds: skipped,
      goldLockTarget,
      urgency,
      headline,
      recommendedAction,
      advice
    };
  }

  async function handleAiCoach(msg) {
    const cfg = await getStoredConfig(msg.config);
    const payload = msg.payload || {};
    const sig = msg.signature ? `${cfg.provider || "auto"}:${cfg.customModel || ""}:${msg.signature}` : "";
    if (!msg.force && sig && coachCache.has(sig)) {
      const hit = coachCache.get(sig);
      if (Date.now() - hit.ts < 15000) {
        return { ...hit.response, cached: true };
      }
    }

    const stored = await storageGet(["pokecrutModelStats", "pokecrutMatchKnowledge"]);
    const routes = buildCandidateRoutes(cfg, stored.pokecrutModelStats || {});
    const pastKnowledge = selectRelevantKnowledge(stored.pokecrutMatchKnowledge || [], payload);
    const messages = buildCoachMessages(payload, pastKnowledge);
    const errors = [];

    for (const route of routes.slice(0, 12)) {
      try {
        const res = await callRoute(route, messages, 1200, 22000);
        const parsed = extractJsonObject(res.content);
        if (!parsed) {
          errors.push(`${route.label} (${route.model}): non-JSON output`);
          continue;
        }
        const modelStat = await recordModelCall({
          providerId: route.providerId,
          model: route.model,
          latencyMs: res.latencyMs,
          inTok: res.inTok,
          outTok: res.outTok
        });
        const normalized = normalizeCoachResult(parsed, payload);
        const response = {
          ok: true,
          providerId: route.providerId,
          providerLabel: route.label,
          model: route.model,
          actualModel: res.modelUsed,
          tokenMasked: route.masked,
          keylessUsed: !!route.keyless,
          latencyMs: res.latencyMs,
          inTok: res.inTok,
          outTok: res.outTok,
          modelStat,
          pastKnowledgeUsed: pastKnowledge.length,
          result: normalized
        };
        if (sig) {
          coachCache.set(sig, { ts: Date.now(), response });
          if (coachCache.size > 24) {
            const oldest = coachCache.keys().next().value;
            coachCache.delete(oldest);
          }
        }
        return response;
      } catch (err) {
        errors.push(`${route.label} (${route.masked}): ${err?.message || err}`);
      }
    }

    return {
      ok: false,
      error: errors.join(" | ") || "Semua endpoint AI gagal dihubungi",
      errors
    };
  }

  async function handleAiTest(msg) {
    const cfg = await getStoredConfig(msg.config);
    const parsedTokens = parseTokens(cfg.tokensText, cfg.provider);
    const stored = await storageGet(["pokecrutModelStats"]);
    const routes = buildCandidateRoutes(cfg, stored.pokecrutModelStats || {});
    const messages = [
      { role: "system", content: 'Reply ONLY with JSON: {"ok":true,"motto":"S-Priority Ready"}' },
      { role: "user", content: "Test koneksi Pokecrut+AI" }
    ];
    const errors = [];

    for (const route of routes.slice(0, 12)) {
      try {
        const res = await callRoute(route, messages, 350, 15000);
        const modelStat = await recordModelCall({
          providerId: route.providerId,
          model: route.model,
          latencyMs: res.latencyMs,
          inTok: res.inTok,
          outTok: res.outTok
        });
        return {
          ok: true,
          providerId: route.providerId,
          providerLabel: route.label,
          model: route.model,
          actualModel: res.modelUsed,
          tokenMasked: route.masked,
          keylessUsed: !!route.keyless,
          tokenCount: parsedTokens.length,
          latencyMs: res.latencyMs,
          inTok: res.inTok,
          outTok: res.outTok,
          modelStat,
          sample: res.content.trim().slice(0, 120)
        };
      } catch (err) {
        errors.push(`${route.label} (${route.masked}): ${err?.message || err}`);
      }
    }

    return {
      ok: false,
      tokenCount: parsedTokens.length,
      error: errors.join(" | ") || "Tidak ada rute AI yang merespons"
    };
  }

  async function handleAiTestAll(msg) {
    const cfg = await getStoredConfig(msg.config);
    const parsedTokens = parseTokens(cfg.tokensText, cfg.provider);
    const stored = await storageGet(["pokecrutModelStats"]);
    const messages = [
      { role: "system", content: 'Reply ONLY with JSON: {"ok":true,"motto":"S-Priority Ready"}' },
      { role: "user", content: "Test koneksi Pokecrut+AI" }
    ];
    const testTargets = [];
    for (const entry of parsedTokens) {
      const p = PROVIDERS[entry.providerId];
      if (!p) continue;
      const endpoint =
        entry.providerId === "custom"
          ? cfg.customEndpoint?.trim()
          : entry.providerId === "ninerouter"
            ? cfg.customEndpoint?.trim() || p.endpoint
            : p.endpoint;
      if (!endpoint) continue;
      const model =
        entry.providerId === "custom"
          ? cfg.customModel?.trim() || "gpt-4o-mini"
          : (cfg.customModel?.trim() && cfg.provider === entry.providerId ? cfg.customModel.trim() : p.models[0]);
      testTargets.push({
        rKey: `${entry.providerId}:${entry.masked}`,
        providerId: entry.providerId,
        label: p.label,
        endpoint,
        model,
        token: entry.token,
        masked: entry.masked,
        keyless: false,
        extraHeaders: p.extraHeaders
      });
    }
    if (cfg.nineRouterEnabled || cfg.nineRouterToken?.trim()) {
      const nrEndpoint = normalizeChatEndpoint(cfg.nineRouterEndpoint, PROVIDERS.ninerouter.endpoint);
      const nrToken = String(cfg.nineRouterToken || "").trim();
      const nrModel = cfg.nineRouterModel?.trim() || PROVIDERS.ninerouter.models[0];
      testTargets.push({
        rKey: `ninerouter:${nrToken ? maskToken(nrToken) : "no-key"}`,
        providerId: "ninerouter",
        label: PROVIDERS.ninerouter.label,
        endpoint: nrEndpoint,
        model: nrModel,
        token: nrToken,
        masked: nrToken ? maskToken(nrToken) : "local-no-key",
        keyless: !nrToken
      });
    }
    testTargets.push({
      rKey: "keyless:openai-fast",
      providerId: "keyless",
      label: PROVIDERS.keyless.label,
      endpoint: PROVIDERS.keyless.endpoint,
      model: PROVIDERS.keyless.models[0],
      token: "",
      masked: "free-cloud",
      keyless: true
    });

    const results = await Promise.all(
      testTargets.map(async (route) => {
        // Explicit manual Test Semua clears previous cooldown so edited endpoints/tokens test immediately
        if (route.rKey) cooldownMap.delete(route.rKey);
        try {
          if (route.providerId === "ninerouter" && !cfg.nineRouterModel?.trim()) {
            const live = await discoverLiveModel(route, "");
            if (live) route.model = live;
          }
          const res = await callRoute(route, messages, 350, route.providerId === "ninerouter" ? 20000 : 15000);
          await recordModelCall({
            providerId: route.providerId,
            model: res.modelUsed || route.model,
            latencyMs: res.latencyMs,
            inTok: res.inTok,
            outTok: res.outTok
          });
          return {
            providerId: route.providerId,
            label: route.label,
            masked: route.masked,
            model: res.modelUsed || route.model,
            ok: true,
            status: "ok",
            latencyMs: res.latencyMs,
            inTok: res.inTok,
            outTok: res.outTok
          };
        } catch (err) {
          return {
            providerId: route.providerId,
            label: route.label,
            masked: route.masked,
            model: route.model,
            ok: false,
            status: "error",
            error: String(err?.message || err).slice(0, 140)
          };
        }
      })
    );
    return {
      ok: results.some((r) => r.ok),
      results,
      stats: stored.pokecrutModelStats || {}
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.type === "aiCoach") {
      handleAiCoach(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "aiTest") {
      handleAiTest(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "aiTestAll") {
      handleAiTestAll(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "aiProviders") {
      getStoredConfig().then((cfg) => {
        const tokens = parseTokens(cfg.tokensText, cfg.provider);
        sendResponse({
          ok: true,
          providers: Object.values(PROVIDERS).map((p) => ({
            id: p.id,
            label: p.label,
            models: p.models,
            keyless: p.keyless
          })),
          config: cfg,
          tokenSummary: tokens.map((t) => ({ providerId: t.providerId, masked: t.masked }))
        });
      });
      return true;
    }
    if (msg.type === "getModelStats") {
      getSortedModelStats()
        .then((stats) => sendResponse({ ok: true, stats }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "recordModelOutcome") {
      recordModelOutcome(msg)
        .then((stat) => sendResponse({ ok: true, stat }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "resetModelStats") {
      storageSet({ pokecrutModelStats: {} })
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "getMatchKnowledge") {
      getMatchKnowledge()
        .then((matches) => sendResponse({ ok: true, matches }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "saveMatchKnowledge") {
      saveMatchKnowledge(msg.summary)
        .then((matches) => sendResponse({ ok: true, matches }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "clearMatchKnowledge") {
      storageSet({ pokecrutMatchKnowledge: [] })
        .then(() => sendResponse({ ok: true, matches: [] }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    return false;
  });
})();
