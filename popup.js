(() => {
  "use strict";

  const E = window.PokecrutEngine;
  let ctx = null;
  let rules = null;

  const $ = (id) => document.getElementById(id);
  const fmt = (n, d = 1) =>
    Number.isFinite(n)
      ? Number(n).toLocaleString("en-US", { maximumFractionDigits: d })
      : "∞";

  function readAiForm() {
    return {
      provider: $("ai-prov").value || "auto",
      customModel: $("ai-model").value.trim(),
      tokensText: $("ai-tokens").value,
      nineRouterEnabled: !!$("ai-9r-enabled")?.checked,
      nineRouterEndpoint: $("ai-9r-endpoint")?.value?.trim() || "http://localhost:20128/v1/chat/completions",
      nineRouterModel: $("ai-9r-model")?.value?.trim() || "",
      nineRouterToken: $("ai-9r-token")?.value?.trim() || "",
      aiAutoPin: $("ai-autopin").checked,
      fallbackKeyless: true
    };
  }

  function showAiStatus(text) {
    const box = $("ai-status");
    box.hidden = false;
    box.textContent = text;
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderModelStats(statsMap) {
    const box = $("p-model-stats");
    if (!box) return;
    const rows = Object.values(statsMap || {}).sort(
      (a, b) => (b.avgIq || 0) - (a.avgIq || 0) || (b.calls || 0) - (a.calls || 0)
    );
    if (!rows.length) {
      box.innerHTML = `Belum ada data panggilan AI. Klik <b>Test AI</b> atau tanya AI di HUD.`;
      return;
    }
    let html = `<table><thead><tr><th>Model</th><th>IQ</th><th>Avg I/O</th><th>W/L</th></tr></thead><tbody>`;
    for (const s of rows.slice(0, 6)) {
      const shortModel = String(s.model || "").split("/").pop().slice(0, 22);
      const delta = (s.avgIq || s.baseIq) - (s.baseIq || 105);
      const deltaTxt = delta > 0 ? `+${delta.toFixed(1)}` : delta < 0 ? delta.toFixed(1) : "0";
      const wl = `${s.winWaves || 0}W/${s.lossWaves || 0}L`;
      html += `<tr>
        <td title="${esc(s.providerId)}:${esc(s.model)}"><b>${esc(shortModel)}</b></td>
        <td><b>${s.avgIq ?? s.baseIq}</b> <span class="muted">(${deltaTxt})</span></td>
        <td>${s.avgLatencyMs || 0}ms · ${s.avgInTok || 0}/${s.avgOutTok || 0}t</td>
        <td>${wl}</td>
      </tr>`;
    }
    html += `</tbody></table>`;
    box.innerHTML = html;
  }

  function renderKnowledgeList(list) {
    const cnt = $("know-count");
    const box = $("p-know-list");
    const arr = Array.isArray(list) ? list : [];
    if (cnt) cnt.textContent = String(arr.length);
    if (!box) return;
    if (!arr.length) {
      box.innerHTML = `Otomatis menyimpan ringkasan komposisi carry, trade, &amp; wave bocor saat match selesai.`;
      return;
    }
    box.innerHTML = arr
      .slice(0, 3)
      .map((m) => {
        const resColor = m.result === "win" ? "#2e6b2a" : m.result === "loss" ? "#b8431a" : "#6b6558";
        const carries = (m.carries || []).slice(0, 2).join(", ") || "-";
        return `<div style="padding:3px 0; border-bottom:1px solid #e7dec8;">
          <b>${esc(m.mode)} W${m.finalWave}</b> <span style="color:${resColor};font-weight:700;">${esc(String(m.result || "").toUpperCase())}</span>
          · <span class="muted">${esc(carries)}</span>
        </div>`;
      })
      .join("");
  }

  function refreshTelemetry() {
    chrome.storage.local.get(["pokecrutModelStats", "pokecrutMatchKnowledge"], (res) => {
      renderModelStats(res?.pokecrutModelStats || {});
      renderKnowledgeList(res?.pokecrutMatchKnowledge || []);
    });
  }

  function initAiControls() {
    chrome.storage.local.get(["pokecrutAiConfig"], (res) => {
      const cfg = res?.pokecrutAiConfig || {};
      const provVal = cfg.provider === "ninerouter" ? "auto" : cfg.provider || "auto";
      $("ai-prov").value = provVal;
      if (cfg.customModel) $("ai-model").value = cfg.customModel;
      if (cfg.tokensText) $("ai-tokens").value = cfg.tokensText;
      if ($("ai-9r-enabled")) $("ai-9r-enabled").checked = cfg.provider === "ninerouter" ? true : !!cfg.nineRouterEnabled;
      if ($("ai-9r-endpoint")) $("ai-9r-endpoint").value = cfg.nineRouterEndpoint || "http://localhost:20128/v1/chat/completions";
      if ($("ai-9r-model")) $("ai-9r-model").value = cfg.nineRouterModel || "";
      if ($("ai-9r-token")) $("ai-9r-token").value = cfg.nineRouterToken || "";
      $("ai-autopin").checked = cfg.aiAutoPin !== false;
    });
    refreshTelemetry();
    chrome.storage?.onChanged?.addListener?.((changes, area) => {
      if (area !== "local") return;
      if (changes.pokecrutModelStats || changes.pokecrutMatchKnowledge) {
        refreshTelemetry();
      }
    });

    $("stats-reset")?.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "resetModelStats" }, () => refreshTelemetry());
    });

    $("know-clear")?.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "clearMatchKnowledge" }, () => refreshTelemetry());
    });

    $("know-export")?.addEventListener("click", () => {
      chrome.storage.local.get(["pokecrutMatchKnowledge", "pokecrutModelStats"], (res) => {
        const blob = new Blob(
          [
            JSON.stringify(
              {
                exportedAt: new Date().toISOString(),
                matches: res?.pokecrutMatchKnowledge || [],
                modelStats: res?.pokecrutModelStats || {}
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
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    });

    const saveCfg = () => {
      chrome.storage.local.get(["pokecrutAiConfig"], (res) => {
        const merged = { ...(res?.pokecrutAiConfig || {}), ...readAiForm() };
        chrome.storage.local.set({ pokecrutAiConfig: merged }, () => {
          showAiStatus("💾 Konfigurasi Pokecrut+AI tersimpan & tersinkron ke HUD game.");
        });
      });
    };

    $("ai-save").addEventListener("click", saveCfg);
    ["ai-prov", "ai-autopin", "ai-9r-enabled"].forEach((id) => $(id)?.addEventListener("change", saveCfg));

    $("ai-test").addEventListener("click", () => {
      const cfg = readAiForm();
      chrome.storage.local.get(["pokecrutAiConfig"], (res) => {
        const merged = { ...(res?.pokecrutAiConfig || {}), ...cfg };
        chrome.storage.local.set({ pokecrutAiConfig: merged }, () => {
          showAiStatus("⏳ Menguji endpoint AI…");
          chrome.runtime.sendMessage({ type: "aiTest", config: merged }, (resp) => {
            if (chrome.runtime.lastError || !resp?.ok) {
              showAiStatus(`❌ Gagal: ${resp?.error || chrome.runtime.lastError?.message || "Error"}`);
            } else {
              const iqTxt = resp.modelStat?.avgIq ? ` · IQ ${resp.modelStat.avgIq}` : "";
              const ioTxt = resp.inTok ? ` · ${resp.inTok}/${resp.outTok}t` : "";
              showAiStatus(
                `✅ Aktif: ${resp.providerLabel} · ${resp.model} (${resp.latencyMs}ms${ioTxt}${iqTxt} · ${resp.keylessUsed ? "Keyless Free" : resp.tokenMasked})`
              );
              refreshTelemetry();
            }
          });
        });
      });
    });

    $("ai-test-all")?.addEventListener("click", () => {
      const cfg = readAiForm();
      const healthBox = $("ai-token-health");
      chrome.storage.local.get(["pokecrutAiConfig"], (res) => {
        const merged = { ...(res?.pokecrutAiConfig || {}), ...cfg };
        chrome.storage.local.set({ pokecrutAiConfig: merged }, () => {
          showAiStatus("🩺 Menguji semua token + Keyless secara paralel…");
          if (healthBox) {
            healthBox.hidden = false;
            healthBox.innerHTML = "Memeriksa…";
          }
          chrome.runtime.sendMessage({ type: "aiTestAll", config: merged }, (resp) => {
            if (chrome.runtime.lastError || !resp?.results) {
              showAiStatus(`❌ Gagal uji semua token: ${chrome.runtime.lastError?.message || "Error"}`);
              return;
            }
            const okCount = resp.results.filter((r) => r.ok).length;
            showAiStatus(`🩺 Selesai: ${okCount}/${resp.results.length} token/endpoint siap dipakai.`);
            if (healthBox) {
              healthBox.hidden = false;
              healthBox.innerHTML = resp.results
                .map((r) => {
                  const icon = r.ok ? "🟢" : r.status === "cooldown" ? "🟡" : "🔴";
                  const detail = r.ok
                    ? `${r.model} (${r.latencyMs}ms)`
                    : r.status === "cooldown"
                      ? `Cooldown ${r.cooldownSec}s`
                      : r.error;
                  return `<div style="padding:2px 0; border-bottom:1px solid #d9e6f3;">${icon} <b>${esc(r.label)}</b> <span class="mono">(${esc(r.masked)})</span> · ${esc(detail)}</div>`;
                })
                .join("");
            }
            refreshTelemetry();
          });
        });
      });
    });
  }

  function update() {
    if (!ctx || !rules) return;
    const atkSt = ctx.stages.get($("p-atk").value);
    const tgtSt = ctx.stages.get($("p-tgt").value);
    const dmgBonus = (Number($("p-dmgb").value) || 0) / 100;
    const asBonus = (Number($("p-asb").value) || 0) / 100;

    const mc = E.matchupCalc(ctx, atkSt, tgtSt, { damageBonus: dmgBonus, attackSpeedBonus: asBonus });
    if (mc) {
      $("p-combat-out").innerHTML = `
        <b>Base DPS:</b> ${fmt(mc.atkStats.totalDpsEst)} ·
        <b>Effective DPS:</b> ${fmt(mc.effectiveDps)} (${mc.typeMultiplier}×) ·
        <b>TTK:</b> ${fmt(mc.ttkSeconds)}s
      `;
    }

    const modeKey = $("p-mode").value;
    const incRaw = $("p-inc").value.trim();
    const incomeSetting = incRaw === "bounty" ? "bounty" : Number(incRaw) || 0;
    const startWave = Math.max(1, Number($("p-wave").value) || 1);
    const curGold = Math.max(0, Number($("p-gold").value) || 0);
    const spend = Math.max(0, Number($("p-spend").value) || 0);
    const ahead = Math.max(1, Math.min(10, Number($("p-ahead").value) || 4));

    const proj = E.projectEconomy(rules, modeKey, incomeSetting, startWave, curGold, spend, ahead);
    let rows = `<table><thead><tr><th>Wave</th><th>Hold</th><th>Spend</th><th>Rugi Int</th></tr></thead><tbody>`;
    for (const r of proj.timeline) {
      rows += `<tr><td>W${r.wave}</td><td>${fmt(r.holdGold, 0)}g</td><td>${fmt(r.spendGold, 0)}g</td><td>-${r.interestDiff}g</td></tr>`;
    }
    rows += `</tbody></table>`;
    $("p-eco-out").innerHTML = rows;
  }

  async function init() {
    $("open-site").addEventListener("click", () => {
      chrome.tabs.create({ url: "https://pokecrut.web.id/" });
    });
    initAiControls();

    const [rulesRes, dataRes] = await Promise.all([
      fetch(chrome.runtime.getURL("data/rules.json")),
      fetch(chrome.runtime.getURL("data/fallback-data.json"))
    ]);
    rules = await rulesRes.json();
    const data = await dataRes.json();
    ctx = E.buildContext(data, rules);

    const opts = ctx.units
      .filter((u) => u.damageMax > 0 || u.hp > 0)
      .map((u) => `<option value="${u.id}">${u.species} lv${u.level} (${u.type})</option>`)
      .join("");
    $("p-atk").innerHTML = opts;
    $("p-tgt").innerHTML = opts;
    $("p-atk").value = ctx.units.find((u) => u.species === "Charizard" && u.level === 70)?.id || ctx.units[0]?.id;
    $("p-tgt").value = ctx.units.find((u) => u.species.includes("Trainer") && u.level === 80)?.id || ctx.units[0]?.id;

    $("p-mode").innerHTML = Object.keys(rules.modes || {})
      .map((m) => `<option value="${m}">${m}</option>`)
      .join("");

    ["p-atk", "p-tgt", "p-dmgb", "p-asb", "p-mode", "p-inc", "p-wave", "p-gold", "p-spend", "p-ahead"].forEach((id) => {
      $(id).addEventListener("input", update);
      $(id).addEventListener("change", update);
    });
    update();
  }

  init().catch(console.error);
})();
