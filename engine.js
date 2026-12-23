(function (root) {
  "use strict";

  const TYPE_ICON = {
    Fire: "🔥",
    Water: "💧",
    Grass: "🌿",
    Lightning: "⚡",
    Fighter: "👊",
    Psychic: "🔮",
    Normal: "⭐"
  };

  const TYPE_CYCLE = ["Normal", "Lightning", "Water", "Fire", "Grass", "Psychic", "Fighter"];
  const ATTACK_SPEED_LIMITS = { min: -0.8, max: 4 };

  function powSame(b, n) {
    const whole = Math.floor(n);
    let r = 1;
    for (let i = 0; i < whole; i++) r *= b;
    return n === whole ? r : r * Math.pow(b, n - whole);
  }

  function armorReduction(table, armor) {
    const k = table?.armor?.reductionPerPoint ?? 0.06;
    if (!Number.isFinite(armor)) return 0;
    return armor >= 0 ? (armor * k) / (1 + armor * k) : powSame(1 - k, -armor) - 1;
  }

  function damageMultiplier(table, attackType, armorType) {
    const m = table?.multipliers?.[attackType]?.[armorType];
    return typeof m === "number" ? m : 1;
  }

  function elementOf(stages, key) {
    const counts = new Map();
    for (const s of stages) {
      if (!TYPE_ICON[s.type]) continue;
      let m = counts.get(s[key]);
      if (!m) {
        m = new Map();
        counts.set(s[key], m);
      }
      m.set(s.type, (m.get(s.type) ?? 0) + 1);
    }
    const result = new Map();
    for (const [k, m] of counts.entries()) {
      const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top) result.set(k, top[0]);
    }
    return result;
  }

  function buildContext(data, rules) {
    const units = data?.units ?? [];
    const stages = new Map(units.map((u) => [u.id, u]));
    const attackElement = elementOf(units, "attackType");
    const armorElement = elementOf(units, "armorType");
    const skillsByStage = new Map();
    for (const sk of data?.skills ?? []) {
      for (const lvl of sk.levels ?? []) {
        for (const id of lvl.stages ?? []) {
          if (!skillsByStage.has(id)) skillsByStage.set(id, []);
          skillsByStage.get(id).push({
            name: sk.name,
            on: sk.on,
            chance: lvl.chance ?? 1,
            cooldown: lvl.cooldown ?? 0,
            effect: lvl.effect,
            then: lvl.then ?? []
          });
        }
      }
    }
    const wildMeta = new Map();
    for (const r of data?.wildPools ?? []) {
      if (!r.pokemonId) continue;
      const prev = wildMeta.get(r.pokemonId) || { pools: [], rare: false };
      prev.pools.push(r.pool);
      if (r.slotFrom >= 41 && r.slotFrom <= 43) prev.rare = true;
      wildMeta.set(r.pokemonId, prev);
    }
    return {
      data,
      rules,
      units,
      stages,
      table: data.damageTable,
      attackElement,
      armorElement,
      skillsByStage,
      wildMeta
    };
  }

  function attackSpeedFactor(bonus) {
    return 1 + Math.min(ATTACK_SPEED_LIMITS.max, Math.max(ATTACK_SPEED_LIMITS.min, bonus || 0));
  }

  function expectedCritBonus(passives, baseRoll) {
    const crits = (passives || []).filter((p) => p.kind === "crit");
    if (!crits.length) return baseRoll;
    let remaining = 1;
    let expected = 0;
    for (const p of crits) {
      const c = Math.min(1, Math.max(0, p.chance || 0));
      expected += remaining * c * (baseRoll * (p.multiplier || 1) + (p.bonus || 0));
      remaining *= 1 - c;
    }
    expected += remaining * baseRoll;
    return expected;
  }

  function expectedBashBonus(passives) {
    const bashes = (passives || []).filter((p) => p.kind === "bash");
    if (!bashes.length) return 0;
    let remaining = 1;
    let expected = 0;
    for (const p of bashes) {
      const c = Math.min(1, Math.max(0, p.chance || 0));
      expected += remaining * c * (p.bonus || 0);
      remaining *= 1 - c;
    }
    return expected;
  }

  function maxEvasion(passives) {
    let m = 0;
    for (const p of passives || []) {
      if (p.kind === "evasion" && p.chance > m) m = p.chance;
    }
    return Math.min(1, Math.max(0, m));
  }

  function trueStrikeFactor(attackerPassives, targetPassives) {
    const ev = maxEvasion(targetPassives);
    if (ev <= 0) return 1;
    const alwaysTrue = (attackerPassives || []).some(
      (p) => (p.kind === "trueStrike" && p.chance >= 1) || (p.kind === "bash" && p.trueStrike && p.chance >= 1)
    );
    if (alwaysTrue) return 1;
    let missThroughTrue = 1;
    for (const p of attackerPassives || []) {
      if (p.kind === "trueStrike" && p.chance > 0) missThroughTrue *= 1 - Math.min(1, p.chance);
    }
    return 1 - ev * missThroughTrue;
  }

  function unitCombatStats(ctx, stage, buffs = {}) {
    if (!stage) return null;
    const avgRoll = ((stage.damageMin || 0) + (stage.damageMax || 0)) / 2;
    const dmgScale = 1 + (buffs.damageBonus || 0);
    const scaledRoll = Math.max(0, avgRoll * dmgScale);
    const asFactor = attackSpeedFactor(buffs.attackSpeedBonus || 0);
    const cooldown = stage.cooldown > 0 ? stage.cooldown / asFactor : 1;
    const avgHitWithCrit = expectedCritBonus(stage.passives, scaledRoll) + expectedBashBonus(stage.passives);
    const singleDps = cooldown > 0 ? avgHitWithCrit / cooldown : 0;

    let extraNotes = [];
    let aoeFactor = 1;
    const w = stage.weapon;
    if (w) {
      if (w.kind === "barrage") {
        aoeFactor += (w.targets || 0) * 0.65;
        extraNotes.push(`Barrage +${w.targets} (${w.radius}r)`);
      } else if (w.kind === "bounce" && w.targets > 1) {
        let sum = 1;
        let cur = 1;
        for (let i = 1; i < w.targets; i++) {
          cur *= 1 - (w.loss || 0);
          sum += cur;
        }
        aoeFactor = sum;
        extraNotes.push(`Bounce ×${w.targets}`);
      } else if (w.kind === "splash" && (w.full > 0 || w.mediumFactor > 0 || w.smallFactor > 0)) {
        const splashMult = Math.min(
          2.8,
          (w.full || 0) / 140 + ((w.medium || 0) / 340) * (w.mediumFactor || 0) + ((w.small || 0) / 560) * (w.smallFactor || 0)
        );
        aoeFactor += Math.max(0.45, splashMult);
        extraNotes.push(`Splash (${w.full || w.medium || w.small}r)`);
      }
    }

    let burnDps = 0;
    let aoeBurnDps = 0;
    for (const p of stage.passives || []) {
      if (p.kind === "cleave") {
        aoeFactor += (p.fraction || 0) * 1.8;
        extraNotes.push(`Cleave ${Math.round(p.fraction * 100)}%`);
      }
      if (p.kind === "immolation") {
        const d = p.damagePerSecond || 0;
        burnDps += d;
        aoeBurnDps += d * Math.min(6, Math.max(1.5, (p.radius || 220) / 140));
        extraNotes.push(`Burn ${p.damagePerSecond}/s (${p.radius || 220}r)`);
      }
      if (p.kind === "pulse" && p.interval > 0) {
        const d = (p.damage || 0) / p.interval;
        burnDps += d;
        aoeBurnDps += d * Math.min(5, Math.max(1.5, (p.radius || 220) / 160));
        extraNotes.push(`Pulse ${p.damage}/${p.interval}s`);
      }
      if (p.kind === "pulverize") {
        const pDps = ((p.chance || 0) * (p.damage || 0)) / Math.max(0.1, cooldown);
        burnDps += pDps;
        aoeBurnDps += pDps * 2.2;
        extraNotes.push(`Pulv ${Math.round(p.chance * 100)}%`);
      }
      if (p.kind === "poison" && p.dps > 0) {
        burnDps += p.dps;
        aoeBurnDps += p.dps;
        extraNotes.push(`Poison ${p.dps}/s`);
      }
      if (p.kind === "aura") extraNotes.push(`Aura ${p.stat}`);
      if (p.kind === "reincarnate") extraNotes.push("Relife");
    }

    const skills = ctx.skillsByStage.get(stage.id) || [];
    let skillDps = 0;
    let skillMultiDps = 0;
    for (const s of skills) {
      extraNotes.push(`Skill: ${s.name}`);
      const eff = s.effect;
      if (!eff) continue;
      const ch = Math.min(1, Math.max(0, s.chance ?? 1));
      const effCd = Math.max(cooldown, s.cooldown || 0);
      if (s.on === "attack") {
        if (eff.kind === "forked") {
          aoeFactor += (eff.targets || 1) * ch;
        } else if (eff.kind === "bonusDamage") {
          const avgB = ((eff.min || 0) + (eff.max || 0)) / 2;
          const d = (ch * avgB) / Math.max(0.1, effCd);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "chain") {
          let sum = 0;
          let cur = eff.amount || 0;
          const tgs = Math.max(1, eff.targets || 1);
          for (let i = 0; i < tgs; i++) {
            sum += cur;
            cur *= eff.falloff ?? 0.5;
          }
          skillDps += (ch * (eff.amount || 0)) / Math.max(0.1, effCd);
          skillMultiDps += (ch * sum) / Math.max(0.1, effCd);
        } else if (eff.kind === "aoeDamage") {
          const d = (ch * (eff.amount || 0)) / Math.max(0.1, effCd);
          skillDps += d;
          skillMultiDps += d * Math.min(3.5, 1 + (eff.radius || 200) / 220);
        } else if (eff.kind === "dot") {
          const d = (ch * (eff.dps || 0) * Math.min(3, eff.seconds || 1)) / Math.max(1, effCd);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "armorDown") {
          const d = (eff.amount || 0) * 140;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "halveHp") {
          const d = ch * 4500;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "percentDamage") {
          const d = ch * (eff.fraction || 0.1) * 7500;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "cloneAllies") {
          const d = ch * (eff.seconds || 2) * 4500;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "attackSpeedBuff") {
          const cappedBonus = Math.min(ATTACK_SPEED_LIMITS.max, Math.max(0, eff.bonus || 0.5));
          const uptime = Math.min(0.9, ch * Math.max(1, eff.seconds || 3) / Math.max(1, effCd * 1.5));
          const d = eff.to === "self" ? singleDps * cappedBonus * uptime : 600 + cappedBonus * 250;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "damageBuff" || eff.kind === "armorBuff") {
          skillDps += 600;
          skillMultiDps += 600;
        } else if (eff.kind === "aoeStun" || eff.kind === "root" || eff.kind === "slow" || eff.kind === "taunt") {
          skillDps += 400;
          skillMultiDps += 400;
        } else if (eff.kind === "summon") {
          const d = Math.max(450, singleDps * Math.min(0.65, ch * 1.4));
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "aoeHeal" || eff.kind === "heal") {
          const d = Math.max(350, ch * ((eff.amount || 500) * 0.6));
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "pointGapDamage") {
          const d = Math.max(400, (stage.pointValue || 1000) * 0.25 * ch);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "mutualDamage") {
          const d = Math.max(350, (stage.hp || 5000) * (eff.otherMaxFraction || 0.05) * ch);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "curse" || eff.kind === "areaDebuff") {
          const d = 550 * Math.max(0.5, ch * 2);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "transform") {
          skillDps += 900;
          skillMultiDps += 900;
        }
      } else if (s.on === "attacked") {
        if (eff.kind === "awaken") {
          const d = Math.max(700, singleDps * 0.25);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "heal" || eff.kind === "healByValue" || eff.kind === "aoeHeal") {
          const d = Math.max(400, (stage.hp || 5000) * 0.04 * ch);
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "areaDebuff" || eff.kind === "slow" || eff.kind === "root") {
          skillDps += 450;
          skillMultiDps += 450;
        } else if (eff.kind === "dot") {
          const d = Math.max(300, ch * (eff.dps || 200));
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "blink") {
          skillDps += 350;
          skillMultiDps += 350;
        }
      } else if (s.on === "kill") {
        if (eff.kind === "healByOtherMax" || eff.kind === "heal") {
          skillDps += 350;
          skillMultiDps += 350;
        }
      } else if (s.on === "second") {
        if (eff.kind === "aoeHeal" || eff.kind === "heal") {
          skillDps += (eff.amount || 0) * 0.8;
          skillMultiDps += (eff.amount || 0) * 0.8;
        }
      } else if (s.on === "death" || s.on === "allyDeath") {
        if (eff.kind === "aoeDamage") {
          const d = Math.min(1800, (eff.amount || 0) * 0.12);
          skillDps += d * 0.5;
          skillMultiDps += d;
        } else if (eff.kind === "aoeStun") {
          const d = (eff.seconds || 2) * 200;
          skillDps += d;
          skillMultiDps += d;
        } else if (eff.kind === "aoeHealMax" || eff.kind === "summon" || eff.kind === "awaken") {
          skillDps += 650;
          skillMultiDps += 650;
        }
      }
    }

    const totalArmor = (stage.armor || 0) + (buffs.armorBonus || 0);
    const ar = armorReduction(ctx.table, totalArmor);
    const ehp = stage.hp > 0 ? stage.hp / Math.max(0.05, 1 - ar) : 0;

    return {
      id: stage.id,
      species: stage.species,
      level: stage.level,
      type: stage.type,
      attackType: stage.attackType,
      armorType: stage.armorType,
      attackElem: ctx.attackElement.get(stage.attackType) || stage.type,
      armorElem: ctx.armorElement.get(stage.armorType) || stage.type,
      avgRoll: scaledRoll,
      avgHitWithCrit,
      cooldown,
      singleDps,
      burnDps,
      skillDps,
      aoeFactor,
      totalDpsEst: singleDps + burnDps + skillDps,
      multiTargetDpsEst: singleDps * aoeFactor + aoeBurnDps + skillMultiDps,
      hp: stage.hp,
      armor: totalArmor,
      armorReduction: ar,
      ehp,
      range: stage.range,
      pointValue: stage.pointValue || 0,
      buyGold: stage.buyGold || 0,
      sellRefund: Math.floor((ctx.rules?.sell?.refundFraction ?? 0.85) * (stage.pointValue || 0)),
      extraNotes
    };
  }

  function matchupCalc(ctx, attackerStage, targetStage, buffs = {}) {
    const atkStats = unitCombatStats(ctx, attackerStage, buffs);
    if (!atkStats || !targetStage) return null;
    const mult = damageMultiplier(ctx.table, attackerStage.attackType, targetStage.armorType);
    const targetArmor = (targetStage.armor || 0) + (buffs.targetArmorBonus || 0);
    const ar = armorReduction(ctx.table, targetArmor);
    const hitRate = trueStrikeFactor(attackerStage.passives, targetStage.passives);

    let rawPerHit = atkStats.avgHitWithCrit * mult * (1 - ar);
    // Hardened skin average deduction
    for (const p of targetStage.passives || []) {
      if (p.kind === "hardenedSkin" && p.chance > 0) {
        const reduced = Math.min(rawPerHit, Math.max(p.minDamage || 0, rawPerHit - (p.ignore || 0)));
        rawPerHit = rawPerHit * (1 - p.chance) + reduced * p.chance;
      }
    }

    const effSingleDps = (rawPerHit / Math.max(0.05, atkStats.cooldown)) * hitRate;
    const effTotalDps = effSingleDps + atkStats.burnDps;
    const ttk = effTotalDps > 0 ? targetStage.hp / effTotalDps : Infinity;

    return {
      atkStats,
      typeMultiplier: mult,
      targetArmor,
      targetArmorReduction: ar,
      hitRate,
      effectiveHit: rawPerHit,
      effectiveDps: effTotalDps,
      ttkSeconds: ttk
    };
  }

  function upgradeOptionsOf(stage) {
    if (!stage) return [];
    if (Array.isArray(stage.branches) && stage.branches.length) return stage.branches;
    return stage.nextStage ? [stage.nextStage] : [];
  }

  function evolutionLine(ctx, startId) {
    const visited = new Set();
    const rows = [];
    let curId = startId;
    // Walk backwards to root if possible
    const prevMap = new Map();
    for (const u of ctx.units) {
      for (const n of upgradeOptionsOf(u)) {
        if (!prevMap.has(n)) prevMap.set(n, u.id);
      }
    }
    while (prevMap.has(curId) && !visited.has(curId)) {
      visited.add(curId);
      curId = prevMap.get(curId);
    }

    const queue = [{ id: curId, depth: 0, branchLabel: "" }];
    const seen = new Set();
    while (queue.length) {
      const item = queue.shift();
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const st = ctx.stages.get(item.id);
      if (!st) continue;
      const stats = unitCombatStats(ctx, st);
      rows.push({
        ...stats,
        depth: item.depth,
        branchLabel: item.branchLabel,
        nextIds: upgradeOptionsOf(st)
      });
      const nexts = upgradeOptionsOf(st);
      nexts.forEach((nid, idx) => {
        const nst = ctx.stages.get(nid);
        queue.push({
          id: nid,
          depth: item.depth + 1,
          branchLabel: nexts.length > 1 ? `Branch ${idx + 1}: ${nst?.species || nid}` : ""
        });
      });
    }
    return rows;
  }

  function calcWaveEndGold(rules, modeKey, incomeSetting, wave, currentGold) {
    const eco = rules?.economy;
    const mode = eco?.modes?.[modeKey];
    if (!eco || !mode) return { income: 0, interest: 0, total: currentGold, percent: 0, bracketStep: 0 };
    const duel = mode.incomeOptions && mode.incomeOptions.length > 0;
    let pay = 0;
    if (duel && incomeSetting !== "bounty") {
      const inc = Number(incomeSetting) || mode.incomeOptions[0];
      pay = wave <= mode.earlyFlat.untilWave ? mode.earlyFlat.gold : wave <= mode.waveLimit ? inc * wave : 0;
    } else {
      if (mode.lateBonus && wave >= mode.lateBonus.fromWave && wave <= mode.lateBonus.toWave) {
        pay = mode.lateBonus.gold;
      }
      if (incomeSetting === "bounty" && wave <= eco.bounty.incomeUntilWave) {
        pay += eco.bounty.income * wave;
      }
    }
    const percent =
      incomeSetting === "bounty"
        ? 0
        : duel && wave > mode.waveLimit
          ? eco.afterLimitInterestPercent
          : mode.interestPercent;
    const afterIncome = Math.max(0, currentGold + pay);
    const interest = Math.floor((afterIncome * percent) / 100);
    const bracketStep = percent > 0 ? Math.ceil(100 / percent) : 0;
    const rem = percent > 0 ? (afterIncome * percent) % 100 : 0;
    const goldToNextInterest = percent > 0 ? Math.ceil((100 - rem) / percent) : 0;

    return {
      income: pay,
      interest,
      percent,
      afterIncome,
      total: afterIncome + interest,
      bracketStep,
      goldToNextInterest
    };
  }

  function projectEconomy(rules, modeKey, incomeSetting, startWave, currentGold, spendNow, wavesAhead) {
    let gHold = currentGold;
    let gSpend = Math.max(0, currentGold - spendNow);
    const timeline = [];
    for (let i = 1; i <= wavesAhead; i++) {
      const w = startWave + i - 1;
      const rHold = calcWaveEndGold(rules, modeKey, incomeSetting, w, gHold);
      const rSpend = calcWaveEndGold(rules, modeKey, incomeSetting, w, gSpend);
      gHold = rHold.total;
      gSpend = rSpend.total;
      timeline.push({
        wave: w,
        holdGold: gHold,
        holdInterest: rHold.interest,
        spendGold: gSpend,
        spendInterest: rSpend.interest,
        interestDiff: rHold.interest - rSpend.interest,
        cumulativeDiff: gHold - gSpend - spendNow
      });
    }
    return {
      firstWaveInterestLoss: timeline[0]?.interestDiff ?? 0,
      finalOpportunityCost: timeline[timeline.length - 1]?.cumulativeDiff ?? 0,
      timeline
    };
  }

  function computeAuraModsForUnits(ctx, units) {
    const out = new Map();
    const sources = units.filter((u) => {
      if (!u.alive) return false;
      const st = ctx.stages.get(u.unitId);
      return st?.passives?.some((p) => p.kind === "aura");
    });
    if (!sources.length) return out;
    for (const u of units) {
      if (!u.alive) continue;
      const strongest = new Map();
      for (const s of sources) {
        const st = ctx.stages.get(s.unitId);
        const d2 = (s.x - u.x) * (s.x - u.x) + (s.y - u.y) * (s.y - u.y);
        for (const p of st?.passives || []) {
          if (p.kind !== "aura" || p.enemies === (s.side === u.side) || d2 > p.radius * p.radius) continue;
          const key = `${p.stat}|${p.buff}`;
          const had = strongest.get(key);
          if (!had || Math.abs(p.value) > Math.abs(had.value)) {
            strongest.set(key, { stat: p.stat, value: p.value });
          }
        }
      }
      if (!strongest.size) continue;
      const m = { armor: 0, attackSpeed: 0, moveSpeed: 0, damage: 0, thorns: 0, regen: 0 };
      for (const { stat, value } of strongest.values()) m[stat] += value;
      out.set(u.id, m);
    }
    return out;
  }

  function computeArmySummary(ctx, units) {
    const auras = computeAuraModsForUnits(ctx, units);
    let totalValue = 0;
    let totalSell = 0;
    let totalDps = 0;
    let totalHp = 0;
    let totalEhp = 0;
    const typeCounts = {};
    const armorCounts = {};
    const attackCounts = {};
    const grouped = new Map();
    const passivesSet = new Set();
    let hasLegend = false;
    let auraCount = 0;

    for (const u of units) {
      const st = ctx.stages.get(u.unitId);
      if (!st) continue;
      const mod = auras.get(u.id);
      const buffs = mod
        ? { damageBonus: mod.damage, attackSpeedBonus: mod.attackSpeed, armorBonus: mod.armor }
        : {};
      const stats = unitCombatStats(ctx, st, buffs);
      totalValue += stats.pointValue;
      totalSell += stats.sellRefund;
      totalDps += stats.totalDpsEst;
      totalHp += stats.hp;
      totalEhp += stats.ehp;
      typeCounts[st.type] = (typeCounts[st.type] || 0) + 1;
      armorCounts[st.armorType] = (armorCounts[st.armorType] || 0) + 1;
      attackCounts[st.attackType] = (attackCounts[st.attackType] || 0) + 1;
      if ((st.food || 0) > 0 || st.pointValue >= 200) hasLegend = true;
      if ((st.passives || []).some((p) => p.kind === "aura")) auraCount++;
      for (const p of st.passives || []) passivesSet.add(p.kind);

      const g = grouped.get(st.id) || {
        unitId: st.id,
        species: st.species,
        level: st.level,
        type: st.type,
        attackType: st.attackType,
        armorType: st.armorType,
        count: 0,
        pointValue: stats.pointValue,
        dpsEach: stats.totalDpsEst,
        hpEach: stats.hp,
        passives: (st.passives || []).map((p) => p.kind),
        hasAura: (st.passives || []).some((p) => p.kind === "aura"),
        isLegend: (st.food || 0) > 0 || st.pointValue >= 200
      };
      g.count += 1;
      grouped.set(st.id, g);
    }

    const items = [...grouped.values()].sort((a, b) => b.pointValue * b.count - a.pointValue * a.count);
    return {
      count: units.length,
      totalValue,
      totalSell,
      totalDps,
      totalHp,
      totalEhp,
      typeCounts,
      armorCounts,
      attackCounts,
      passives: [...passivesSet],
      hasLegend,
      auraCount,
      items
    };
  }

  function createRng(seed) {
    let s = seed >>> 0;
    const next = () => {
      s = (s + 1831565813) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      next,
      nextInt: (min, max) => min + Math.floor(next() * (max - min + 1))
    };
  }

  function getResolvedWaveSet(ctx, modeKey, seed) {
    const mode = ctx.rules?.modes?.[modeKey];
    if (!mode || !mode.waveSet) return null;
    const listed = (ctx.data.waveSets || []).find((s) => s.func === mode.waveSet);
    if (!listed) return null;
    if (!mode.unitList || !ctx.data.survival || seed === null || seed === undefined || !Number.isInteger(Number(seed))) {
      return listed;
    }
    const cacheKey = `${modeKey}:${Number(seed)}`;
    if (!ctx._rolledCache) ctx._rolledCache = new Map();
    if (ctx._rolledCache.has(cacheKey)) return ctx._rolledCache.get(cacheKey);

    const rng = createRng(Number(seed));
    const list = ctx.data.survival;
    const picks = new Map((list.waves || []).map((w) => [w.wave, w.pick]));
    const resolved = {
      ...listed,
      waves: listed.waves.map((row) => {
        const pick = picks.get(row.wave);
        if (!pick) return row;
        const o = pick.length === 2 && rng.next() >= pick[0].chance ? pick[1] : pick[0];
        const unitId = "unit" in o ? o.unit : list.pool[rng.nextInt(o.from, o.to) - 1];
        const st = ctx.stages.get(unitId);
        return { ...row, unit: st ? `${st.species} level ${st.level}` : unitId, unitId };
      })
    };
    ctx._rolledCache.set(cacheKey, resolved);
    return resolved;
  }

  function predictUpcomingWaveGroups(ctx, modeKey, targetWave, seed = null) {
    const mode = ctx.rules?.modes?.[modeKey];
    if (!mode) return [];
    const groups = [];
    const eco = ctx.rules?.economy?.modes?.[modeKey];

    // 1. Mode waveSet (Survival W2/Y2/Z2/U2 with overlappingWaves = 3)
    const resolvedSet = getResolvedWaveSet(ctx, modeKey, seed);
    if (resolvedSet) {
      const overlap = mode.overlappingWaves || 1;
      for (let from = targetWave; from > targetWave - overlap && from >= 1; from--) {
        const row = resolvedSet.waves.find((r) => r.wave === from);
        if (!row || !row.count) continue;
        if (row.unitId && ctx.stages.has(row.unitId)) {
          groups.push({ unitId: row.unitId, count: row.count, fromWave: from, scale: 1, source: `wave${from}` });
        } else {
          // Random pool without known seed
          const pick = ctx.data.survival?.waves?.find((w) => w.wave === from)?.pick;
          groups.push({
            unitId: null,
            poolPick: pick || null,
            count: row.count,
            fromWave: from,
            scale: 1,
            source: `pool${from}`
          });
        }
      }
    }

    // 2. Survival Endgame (waves 51..99 repeating e3 bosses with +5%/wave scaling, wave 100 = 2x self copy)
    if (mode.endgame) {
      const e = mode.endgame;
      const listEnd = eco?.waveLimit ?? 50;
      if (targetWave > listEnd && targetWave < e.finalWave) {
        const bosses = (ctx.data.waveSets || []).find((s) => s.func === e.bossWaveSet);
        const rows = (bosses?.waves || []).filter(
          (r) => r.wave >= e.bossFrom && r.wave <= e.bossTo && r.bossId && r.count && ctx.stages.has(r.bossId)
        );
        if (rows.length) {
          const r = rows[(targetWave - listEnd - 1) % rows.length];
          groups.push({
            unitId: r.bossId,
            count: r.count,
            fromWave: targetWave,
            scale: 1 + e.growthPerWave * (targetWave - listEnd),
            source: "endgameBoss"
          });
        }
      } else if (targetWave === e.finalWave) {
        groups.push({
          unitId: null,
          count: 1,
          fromWave: targetWave,
          scale: e.finalCopyMultiplier || 2,
          source: "finalCopy"
        });
      }
    }

    // 3. Trainer waves (Duel 30-50)
    if (mode.trainerWaves && targetWave >= mode.trainerWaves.from && targetWave <= mode.trainerWaves.to) {
      const t = mode.trainerWaves;
      const i = targetWave - t.from;
      const level = t.levels.filter((l) => l.fromWave <= targetWave).at(-1)?.level;
      const species = `${t.types[i % t.types.length]} Trainer`;
      const trainer = ctx.units.find((u) => u.species === species && u.level === level);
      if (trainer) groups.push({ unitId: trainer.id, count: 1, fromWave: targetWave, scale: 1, source: "trainer" });
      const bosses = (ctx.data.waveSets || []).find((s) => s.func === t.bossWaveSet);
      const r = bosses?.waves?.find((w) => w.wave === Math.min(t.bossTo, t.bossFrom + i));
      if (r?.bossId && r.count) {
        groups.push({ unitId: r.bossId, count: r.count, fromWave: targetWave, scale: 1, source: "trainerBoss" });
      }
    }

    // 4. Duel / Fast Duel post-limit boss waves
    if (mode.bossWaveSet && eco && targetWave > eco.waveLimit) {
      const bosses = (ctx.data.waveSets || []).find((s) => s.func === mode.bossWaveSet);
      const r = bosses?.waves?.find((w) => w.wave === targetWave);
      if (r?.bossId && r.count) groups.push({ unitId: r.bossId, count: r.count, fromWave: targetWave, scale: 1, source: "boss" });
    }
    return groups;
  }

  function playerAttacksSlot(p, targetSlot) {
    if (!p) return false;
    return Array.isArray(p.attacks) ? p.attacks.includes(targetSlot) : p.attacks === targetSlot;
  }

  function isTeamBattleRival(snapshot, meSlot, otherSlot, attackOrder) {
    if (otherSlot === meSlot) return false;
    const order = attackOrder || snapshot?.attackOrder;
    if (order !== "teams") return true;
    const half = Math.max(1, Math.floor((snapshot?.players?.length || 10) / 2));
    return (meSlot < half) !== (otherSlot < half);
  }

  function analyzePattern(ctx, snapshot, meSlot, modeKey, waveTracker = null, seed = null, attackOrder = null) {
    const me = snapshot.players?.[meSlot];
    if (!me) return null;

    let attackers =
      snapshot.phase === "wave"
        ? me.attackedBy || []
        : (snapshot.players || [])
            .map((p, idx) => (p && !p.closed && !p.eliminated && (playerAttacksSlot(p, meSlot) || (me.attackedBy || []).includes(idx)) ? idx : -1))
            .filter((idx) => idx >= 0);

    const incomingUnits = [];
    const incomingSources = [];

    // 1) Official nextWave creeps / trainers / bosses (or live creeps on our lane during wave!)
    const nextWaveNumber = snapshot.phase === "wave" ? snapshot.wave : snapshot.wave + 1;
    const liveCreepsOnLane =
      snapshot.phase === "wave"
        ? (snapshot.units || []).filter((u) => u.player === meSlot && u.side === "creep" && u.alive)
        : [];

    if (snapshot.phase === "wave" && liveCreepsOnLane.length > 0) {
      const groupedLive = new Map();
      for (const c of liveCreepsOnLane) {
        incomingUnits.push({ ...c, alive: true, side: "creep" });
        groupedLive.set(c.unitId, (groupedLive.get(c.unitId) || 0) + 1);
      }
      for (const [uid, cnt] of groupedLive.entries()) {
        const st = ctx.stages.get(uid);
        if (!st) continue;
        incomingSources.push({
          label: `Live W${snapshot.wave}`,
          unitId: uid,
          species: st.species,
          level: st.level,
          count: cnt,
          stage: st
        });
      }
    } else {
      const waveGroups =
        snapshot.nextWave && snapshot.nextWave.length
          ? snapshot.nextWave
          : predictUpcomingWaveGroups(ctx, modeKey, nextWaveNumber, seed);

      for (const g of waveGroups) {
        if (!g.unitId) continue;
        const st = ctx.stages.get(g.unitId);
        if (!st) continue;
        incomingSources.push({
          label: `Wave ${g.fromWave || nextWaveNumber}`,
          unitId: g.unitId,
          species: st.species,
          level: st.level,
          count: g.count,
          scale: g.scale || 1,
          stage: st
        });
        for (let i = 0; i < g.count; i++) {
          incomingUnits.push({ id: -(incomingUnits.length + 1), unitId: g.unitId, x: 0, y: 0, alive: true, side: "creep" });
        }
      }

      // 2) Copy of attacking player(s)' defenders
      for (const attSlot of attackers) {
        const attDefs = (snapshot.units || []).filter(
          (u) => u.player === attSlot && u.side === "defender"
        );
        for (const u of attDefs) {
          incomingUnits.push({ ...u, alive: true, side: "creep" });
        }
        if (attDefs.length) {
          const sum = computeArmySummary(ctx, attDefs.map((u) => ({ ...u, alive: true })));
          for (const it of sum.items) {
            incomingSources.push({
              label: `P${attSlot + 1} Copy`,
              unitId: it.unitId,
              species: it.species,
              level: it.level,
              count: it.count,
              stage: ctx.stages.get(it.unitId)
            });
          }
        }
      }
      // 2b) Duel fallback when random pairing hasn't assigned p.attacks yet during countdown:
      // simulate against the strongest living active opponent in the lobby so Duel never reads 0 enemies ("150% Aman" blind spot)
      if (!modeKey.startsWith("survival") && attackers.length === 0) {
        const oppSlots = (snapshot.players || [])
          .map((p, idx) => (isTeamBattleRival(snapshot, meSlot, idx, attackOrder) && p && !p.closed && !p.eliminated ? idx : -1))
          .filter((idx) => idx >= 0);
        let bestOpp = -1;
        let bestScore = -1;
        for (const s of oppSlots) {
          const defs = (snapshot.units || []).filter((u) => u.player === s && u.side === "defender");
          if (!defs.length) continue;
          const sum = computeArmySummary(ctx, defs.map((u) => ({ ...u, alive: true })));
          const sc = (sum.totalValue || 0) + (sum.totalDps || 0);
          if (sc > bestScore) {
            bestScore = sc;
            bestOpp = s;
          }
        }
        if (bestOpp >= 0) {
          const attDefs = (snapshot.units || []).filter((u) => u.player === bestOpp && u.side === "defender");
          for (const u of attDefs) {
            incomingUnits.push({ ...u, alive: true, side: "creep" });
          }
          const sum = computeArmySummary(ctx, attDefs.map((u) => ({ ...u, alive: true })));
          for (const it of sum.items) {
            incomingSources.push({
              label: `Lobby P${bestOpp + 1} (Sim)`,
              unitId: it.unitId,
              species: it.species,
              level: it.level,
              count: it.count,
              stage: ctx.stages.get(it.unitId)
            });
          }
        }
      }
    }

    // If still empty (e.g. Survival random wave before spawn), use recently leaked/seen creeps from waveTracker
    const latestWaveRec = waveTracker?.waves?.[0] || null;
    if (incomingUnits.length === 0 && latestWaveRec) {
      const fallbackEntries = Object.entries(latestWaveRec.leaked || {});
      const sourceEntries = fallbackEntries.length ? fallbackEntries : Object.entries(latestWaveRec.creeps || {});
      for (const [uid, cnt] of sourceEntries) {
        const st = ctx.stages.get(uid);
        if (!st) continue;
        incomingSources.push({
          label: `Wave ${latestWaveRec.wave} Report`,
          unitId: uid,
          species: st.species,
          level: st.level,
          count: cnt,
          stage: st
        });
        for (let i = 0; i < cnt; i++) {
          incomingUnits.push({ id: -(incomingUnits.length + 1), unitId: uid, x: 0, y: 0, alive: true, side: "creep" });
        }
      }
    }

    const incomingSummary = computeArmySummary(ctx, incomingUnits);
    const myDefs = (snapshot.units || []).filter((u) => u.player === meSlot && u.side === "defender");
    const activeDefs = snapshot.phase === "wave" ? myDefs.filter((u) => u.alive) : myDefs.map((u) => ({ ...u, alive: true }));
    const mySummary = computeArmySummary(ctx, activeDefs);
    const faintedNow = snapshot.phase === "wave" ? myDefs.filter((u) => !u.alive).length : 0;

    // Rank attack types against incoming armor distribution
    const armorEntries = Object.entries(incomingSummary.armorCounts);
    const attackTypes = Object.keys(ctx.table?.multipliers || {});
    const typeCounters = attackTypes
      .map((atkType) => {
        let weightedMult = 0;
        let totalUnits = 0;
        for (const [armType, count] of armorEntries) {
          weightedMult += damageMultiplier(ctx.table, atkType, armType) * count;
          totalUnits += count;
        }
        const avgMult = totalUnits > 0 ? weightedMult / totalUnits : 1;
        const elem = ctx.attackElement.get(atkType) || atkType;
        return {
          attackType: atkType,
          element: elem,
          icon: TYPE_ICON[elem] || "",
          avgMultiplier: avgMult
        };
      })
      .sort((a, b) => b.avgMultiplier - a.avgMultiplier);

    // Best defensive armor against incoming attackers
    const incomingAttackEntries = Object.entries(incomingSummary.attackCounts);
    const allArmorTypes = Object.keys(Object.values(ctx.table?.multipliers || {})[0] || {});
    const armorCounters = allArmorTypes
      .map((armType) => {
        let weightedMult = 0;
        let totalUnits = 0;
        for (const [atkType, count] of incomingAttackEntries) {
          weightedMult += damageMultiplier(ctx.table, atkType, armType) * count;
          totalUnits += count;
        }
        const avgTaken = totalUnits > 0 ? weightedMult / totalUnits : 1;
        const elem = ctx.armorElement.get(armType) || armType;
        return { armorType: armType, element: elem, icon: TYPE_ICON[elem] || "", avgTaken };
      })
      .sort((a, b) => a.avgTaken - b.avgTaken);

    // Two-sided battle calculation:
    // 1) My effective DPS vs incoming EHP
    // 2) Incoming effective DPS vs my EHP
    const myAuras = computeAuraModsForUnits(ctx, activeDefs);
    const waveAoeBlend = Math.min(0.65, Math.max(0, (incomingUnits.length - 1) * 0.1));
    let myEffectiveDpsVsIncoming = 0;
    if (incomingUnits.length > 0 && activeDefs.length > 0) {
      for (const d of activeDefs) {
        const st = ctx.stages.get(d.unitId);
        if (!st) continue;
        const mod = myAuras.get(d.id);
        const buffs = mod ? { damageBonus: mod.damage, attackSpeedBonus: mod.attackSpeed } : {};
        const stats = unitCombatStats(ctx, st, buffs);
        let sumMult = 0;
        let sumHitRate = 0;
        let sumArmorFactor = 0;
        for (const inc of incomingUnits) {
          const ist = ctx.stages.get(inc.unitId);
          if (!ist) continue;
          sumMult += damageMultiplier(ctx.table, st.attackType, ist.armorType);
          sumHitRate += trueStrikeFactor(st.passives, ist.passives);
          sumArmorFactor += 1 - armorReduction(ctx.table, ist.armor || 0);
        }
        const n = incomingUnits.length;
        const blendedRawDps = stats.singleDps * (1 - waveAoeBlend) + (stats.multiTargetDpsEst - stats.burnDps) * waveAoeBlend;
        myEffectiveDpsVsIncoming += blendedRawDps * (sumMult / n) * (sumHitRate / n) * (sumArmorFactor / n) + stats.burnDps * (1 + waveAoeBlend * 0.8);
      }
    } else {
      myEffectiveDpsVsIncoming = mySummary.totalDps;
    }

    let incomingEffectiveDpsVsMe = 0;
    if (incomingUnits.length > 0 && activeDefs.length > 0) {
      for (const inc of incomingUnits) {
        const ist = ctx.stages.get(inc.unitId);
        if (!ist) continue;
        const istStats = unitCombatStats(ctx, ist);
        let sumMult = 0;
        let sumArmorFactor = 0;
        for (const d of activeDefs) {
          const dst = ctx.stages.get(d.unitId);
          if (!dst) continue;
          const mod = myAuras.get(d.id);
          sumMult += damageMultiplier(ctx.table, ist.attackType, dst.armorType);
          sumArmorFactor += 1 - armorReduction(ctx.table, (dst.armor || 0) + (mod?.armor || 0));
        }
        const n = activeDefs.length;
        incomingEffectiveDpsVsMe += istStats.singleDps * (sumMult / n) * (sumArmorFactor / n) + istStats.burnDps;
      }
    } else {
      incomingEffectiveDpsVsMe = incomingSummary.totalDps;
    }

    const totalIncomingHp =
      snapshot.phase === "wave" && liveCreepsOnLane.length > 0
        ? liveCreepsOnLane.reduce((s, u) => s + Math.max(0, u.hp || 0), 0)
        : incomingSummary.totalHp;
    const myRemainingHp =
      snapshot.phase === "wave"
        ? activeDefs.reduce((s, u) => s + Math.max(0, u.hp || 0), 0)
        : mySummary.totalHp;

    const estClearTimeSec =
      myEffectiveDpsVsIncoming > 0 && totalIncomingHp > 0 ? totalIncomingHp / myEffectiveDpsVsIncoming : 0;
    const estSurviveTimeSec =
      incomingEffectiveDpsVsMe > 0 && myRemainingHp > 0 ? myRemainingHp / incomingEffectiveDpsVsMe : Infinity;
    const waveDuration = ctx.rules?.wave?.durationSeconds ?? 120;

    let battleMargin = 1.5;
    if (totalIncomingHp > 0) {
      if (myEffectiveDpsVsIncoming <= 0 || activeDefs.length === 0) battleMargin = 0;
      else battleMargin = Math.min(3, estSurviveTimeSec / Math.max(0.5, estClearTimeSec));
    }
    const timeMargin = estClearTimeSec > 0 ? Math.min(2, waveDuration / estClearTimeSec) : 2;
    const recentLivesLost = (latestWaveRec?.livesLost || 0) > 0;
    let readinessRatio =
      totalIncomingHp > 0 ? Math.min(battleMargin, timeMargin) : recentLivesLost ? 0.65 : 1.5;
    if ((latestWaveRec?.livesLost || 0) > 0 && latestWaveRec.wave >= snapshot.wave) {
      readinessRatio = Math.min(readinessRatio, 0.65);
    } else if (recentLivesLost && totalIncomingHp === 0) {
      readinessRatio = Math.min(readinessRatio, 0.75);
    }

    // Wave report diagnostics
    const recentFaintedCount = Object.values(latestWaveRec?.fainted || {}).reduce((a, b) => a + b, 0) + faintedNow;

    // Pattern Threats & Tactical Counters
    const threats = [];
    if ((waveTracker?.totalLivesLost || 0) > 0) {
      const leakList = (waveTracker.recentLeaks || [])
        .slice(0, 2)
        .map((l) => `W${l.wave} (-${l.lives}❤: ${l.unitIds.map((id) => ctx.stages.get(id)?.species || id).join(", ") || "creeps"})`)
        .join(" · ");
      threats.push(`Nyawa berkurang total -${waveTracker.totalLivesLost}❤${leakList ? ` (${leakList})` : ""}.`);
    }
    if (totalIncomingHp > 0 && battleMargin < 1.05) {
      threats.push(
        `Defender rawan tumbang duluan! Est. bertahan ${estSurviveTimeSec.toFixed(1)}s vs butuh ${estClearTimeSec.toFixed(1)}s untuk clear.`
      );
    }
    if (recentFaintedCount > 0) {
      threats.push(`${recentFaintedCount} defender fainted — pertahanan butuh frontline/armor atau burst lebih cepat.`);
    }
    if (incomingSummary.passives.includes("evasion")) {
      threats.push("Musuh punya Evasion — prioritaskan unit True Strike atau Bash (never-miss).");
    }
    if (incomingSummary.passives.includes("reincarnate")) {
      threats.push("Musuh punya Relife (hidup lagi full HP) — siapkan sustained DPS.");
    }
    if (incomingSummary.passives.includes("heal") || incomingSummary.passives.includes("lifesteal")) {
      threats.push("Musuh punya Heal/Lifesteal — fokus burst DPS supaya tidak stall.");
    }
    if (incomingSummary.passives.includes("hardenedSkin")) {
      threats.push("Musuh punya Hardened Skin — damage per hit besar lebih efektif daripada hit kecil cepat.");
    }
    if (incomingSummary.passives.includes("immolation")) {
      threats.push("Ada Burn/Immolation — jaga jarak unit melee tipis atau pakai ranged.");
    }
    if (nextWaveNumber >= 28 && nextWaveNumber <= 50 && modeKey === "duel") {
      threats.push("Fase Trainer Wave (W30–W50): Trainer lv80–100 + Boss! Kumpulkan pasukan di sekitar Aura.");
    }
    if (typeCounters[0] && typeCounters[0].avgMultiplier >= 1.25) {
      threats.push(
        `Counter serangan terbaik: ${typeCounters[0].icon} ${typeCounters[0].element} (${typeCounters[0].attackType}) ${typeCounters[0].avgMultiplier.toFixed(2)}× dmg.`
      );
    }
    if (armorCounters[0] && armorCounters[0].avgTaken <= 0.75) {
      threats.push(
        `Armor terbaik untuk tahan serangan: ${armorCounters[0].icon} ${armorCounters[0].element} (${armorCounters[0].armorType}, hanya ${Math.round(armorCounters[0].avgTaken * 100)}% dmg masuk).`
      );
    }

    return {
      waveNumber: nextWaveNumber,
      attackers,
      incomingSources,
      incomingSummary,
      mySummary,
      typeCounters,
      armorCounters,
      myEffectiveDpsVsIncoming,
      incomingEffectiveDpsVsMe,
      estClearTimeSec,
      estSurviveTimeSec,
      battleMargin,
      readinessRatio,
      recentFaintedCount,
      threats
    };
  }

  function stageEvolutionPathTo(ctx, startId, targetId) {
    const queue = [{ id: startId, cost: 0 }];
    const visited = new Set([startId]);
    while (queue.length) {
      const cur = queue.shift();
      if (cur.id === targetId) return cur.cost;
      const st = ctx.stages.get(cur.id);
      if (!st) continue;
      for (const nid of upgradeOptionsOf(st)) {
        if (visited.has(nid)) continue;
        visited.add(nid);
        const nst = ctx.stages.get(nid);
        queue.push({ id: nid, cost: cur.cost + (nst?.buyGold || 0) });
      }
    }
    return null;
  }

  function maxStageOf(ctx, startId, depth = 0, visited = new Set()) {
    const cur = ctx.stages.get(startId);
    if (!cur || depth >= 12 || visited.has(startId)) return { stage: cur, costToMax: 0 };
    const nexts = upgradeOptionsOf(cur).filter((nid) => ctx.stages.has(nid));
    if (!nexts.length) return { stage: cur, costToMax: 0 };
    const nextVisited = new Set(visited);
    nextVisited.add(startId);
    if (nexts.length === 1) {
      const nst = ctx.stages.get(nexts[0]);
      const sub = maxStageOf(ctx, nexts[0], depth + 1, nextVisited);
      return { stage: sub.stage, costToMax: (nst?.buyGold || 0) + sub.costToMax };
    }
    let best = null;
    let bestDps = -1;
    for (const nid of nexts) {
      const nst = ctx.stages.get(nid);
      const sub = maxStageOf(ctx, nid, depth + 1, nextVisited);
      const subStats = sub.stage ? unitCombatStats(ctx, sub.stage) : null;
      const dps = subStats?.multiTargetDpsEst || 0;
      if (!best || dps > bestDps) {
        bestDps = dps;
        best = { stage: sub.stage, costToMax: (nst?.buyGold || 0) + sub.costToMax };
      }
    }
    return best || { stage: cur, costToMax: 0 };
  }

  function getFamilyRoot(ctx, stageId) {
    if (!ctx || !stageId) return stageId || "";
    if (!ctx._familyRootCache) {
      const prevMap = new Map();
      for (const u of ctx.stages.values()) {
        for (const n of upgradeOptionsOf(u)) {
          if (!prevMap.has(n)) prevMap.set(n, u.id);
        }
      }
      ctx._familyRootCache = new Map();
      for (const st of ctx.stages.values()) {
        let cur = st.id;
        const seen = new Set();
        while (prevMap.has(cur) && !seen.has(cur)) {
          seen.add(cur);
          cur = prevMap.get(cur);
        }
        ctx._familyRootCache.set(st.id, cur);
      }
    }
    return ctx._familyRootCache.get(stageId) || stageId;
  }

  function stageUtilityScore(ctx, st, avgMultFn, teamBaseDps = 4000) {
    if (!st) return 0;
    const stats = unitCombatStats(ctx, st);
    const mult = avgMultFn ? avgMultFn(st.attackType) : 1;
    const nonSingleDps = Math.max(0, stats.multiTargetDpsEst - stats.singleDps);
    let score = stats.singleDps * mult + nonSingleDps * Math.max(0.9, mult * 0.85) + stats.ehp * 0.05;
    for (const p of st.passives || []) {
      if (p.kind === "aura" && !p.enemies) {
        const auraRatio = (p.damageBonus || 0) + (p.attackSpeedBonus || 0) * 0.7 + (p.armorBonus || 0) * 0.03;
        const effRatio = auraRatio > 0 ? auraRatio : 0.2;
        score += Math.max(1400, effRatio * Math.max(4000, teamBaseDps * 0.85));
      } else if (p.kind === "aura" && p.enemies) {
        score += 1200;
      }
      if (p.kind === "reincarnate") score += 900;
      if (p.kind === "hardenedSkin") score += 750;
      if (p.kind === "heal") score += 700;
      if (p.kind === "evasion") score += 400;
    }
    const skills = ctx.skillsByStage.get(st.id) || [];
    score += skills.length * 350;
    return score;
  }

  function analyzeTrades(ctx, snapshot, meSlot, pattern) {
    const offers = snapshot?.tradeOffers;
    if (!Array.isArray(offers) || !ctx.data?.trades?.length) return [];
    const me = snapshot.players?.[meSlot];
    const myDefs = (snapshot.units || []).filter((u) => u.player === meSlot && u.side === "defender");
    const teamBaseDps = myDefs.reduce((s, u) => {
      const st = ctx.stages.get(u.unitId);
      const cs = st ? unitCombatStats(ctx, st) : null;
      return s + (cs?.multiTargetDpsEst || 0);
    }, 0);
    const myHasAura = myDefs.some((u) => (ctx.stages.get(u.unitId)?.passives || []).some((p) => p.kind === "aura"));
    const myHasHeavyTank = myDefs.some((u) => {
      const st = ctx.stages.get(u.unitId);
      return (st?.hp || 0) >= 40000 || (st?.passives || []).some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate");
    });
    const myHasPierce = myDefs.some((u) => ctx.stages.get(u.unitId)?.attackType === "pierce");
    const myHasHeal = myDefs.some((u) => (ctx.stages.get(u.unitId)?.passives || []).some((p) => p.kind === "heal"));
    const slots = [...new Set(ctx.data.trades.map((p) => p.slot))].sort((a, b) => a - b);
    const armorEntries = Object.entries(pattern?.incomingSummary?.armorCounts || {});
    const avgMult = (atkType) => {
      if (!armorEntries.length) return 1;
      let sum = 0, cnt = 0;
      for (const [arm, c] of armorEntries) {
        sum += damageMultiplier(ctx.table, atkType, arm) * c;
        cnt += c;
      }
      return cnt > 0 ? sum / cnt : 1;
    };

    const results = [];
    slots.forEach((slotNum, idx) => {
      const offerId = offers[idx];
      if (!offerId) return;
      const pair = ctx.data.trades.find((p) => p.offer === offerId && p.slot === slotNum) || ctx.data.trades.find((p) => p.offer === offerId);
      if (!pair) return;
      const giveSt = ctx.stages.get(pair.give);
      const offerSt = ctx.stages.get(pair.offer);
      if (!giveSt || !offerSt) return;

      const { stage: offerMaxSt, costToMax } = maxStageOf(ctx, offerSt.id);
      const giveStats = unitCombatStats(ctx, giveSt);
      const offerStats = unitCombatStats(ctx, offerSt);
      const offerMaxStats = unitCombatStats(ctx, offerMaxSt);

      const giveScore = stageUtilityScore(ctx, giveSt, avgMult, teamBaseDps);
      const offerScore = stageUtilityScore(ctx, offerSt, avgMult, teamBaseDps);
      const offerMaxScore = stageUtilityScore(ctx, offerMaxSt, avgMult, teamBaseDps);

      const offerPs = [...(offerSt.passives || []), ...(offerMaxSt?.passives || [])];
      const fillsMissingKeyRole =
        (!myHasAura && offerPs.some((p) => p.kind === "aura")) ||
        (!myHasHeavyTank && ((offerMaxSt?.hp || 0) >= 40000 || offerPs.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate"))) ||
        (!myHasPierce && (offerSt.attackType === "pierce" || offerMaxSt?.attackType === "pierce")) ||
        (!myHasHeal && offerPs.some((p) => p.kind === "heal"));

      const ownedCount = myDefs.filter((u) => u.unitId === giveSt.id).length;

      let minEvolveCost = Infinity;
      let evolvingCount = 0;
      for (const u of myDefs) {
        if (u.unitId === giveSt.id) continue;
        const c = stageEvolutionPathTo(ctx, u.unitId, giveSt.id);
        if (c !== null) {
          evolvingCount++;
          if (c < minEvolveCost) minEvolveCost = c;
        }
      }

      let wildBest = null;
      for (const w of me?.wild || []) {
        const c = stageEvolutionPathTo(ctx, w.unitId, giveSt.id);
        if (c !== null) {
          const wst = ctx.stages.get(w.unitId);
          const totalCost = (wst?.pointValue || 0) + c;
          if (!wildBest || totalCost < wildBest.totalCost) {
            wildBest = { wildId: w.id, unitId: w.unitId, species: wst?.species, totalCost };
          }
        }
      }

      const deltaDpsNow = offerStats.totalDpsEst - giveStats.totalDpsEst;
      const deltaHpNow = offerStats.hp - giveStats.hp;
      const profitable = offerMaxScore >= giveScore * 0.95 || offerScore >= giveScore * 0.95 || fillsMissingKeyRole;

      let verdict = "TERSEDIA";
      if (ownedCount > 0) {
        verdict = profitable ? "TRADE SEKARANG" : "TRADE RUGI";
      } else if (evolvingCount > 0 && profitable) {
        verdict = "EVOLVE → TRADE";
      } else if (wildBest && profitable) {
        verdict = "CATCH → TRADE";
      } else if (!profitable) {
        verdict = "LEMAH";
      }

      results.push({
        slot: slotNum,
        giveId: giveSt.id,
        giveSpecies: giveSt.species,
        giveLevel: giveSt.level,
        giveDps: giveStats.totalDpsEst,
        giveHp: giveStats.hp,
        offerId: offerSt.id,
        offerSpecies: offerSt.species,
        offerLevel: offerSt.level,
        offerType: offerSt.type,
        offerDps: offerStats.totalDpsEst,
        offerHp: offerStats.hp,
        offerMaxSpecies: offerMaxSt.species,
        offerMaxLevel: offerMaxSt.level,
        offerMaxDps: offerMaxStats.totalDpsEst,
        offerMaxHp: offerMaxStats.hp,
        costToMax,
        deltaDpsNow,
        deltaHpNow,
        profitable,
        ownedCount,
        evolvingCount,
        minEvolveCost: Number.isFinite(minEvolveCost) ? minEvolveCost : null,
        wildBest,
        verdict
      });
    });

    return results.sort((a, b) => {
      const rank = (v) => (v === "TRADE SEKARANG" ? 4 : v === "EVOLVE → TRADE" ? 3 : v === "CATCH → TRADE" ? 2 : v === "TERSEDIA" ? 1 : 0);
      return rank(b.verdict) - rank(a.verdict) || b.offerMaxDps - a.offerMaxDps;
    });
  }

  function locatePokeball(ctx, snapshot) {
    const ball = snapshot?.pokeball;
    if (!ball || !Number.isFinite(ball.x) || !Number.isFinite(ball.y)) {
      return { active: false, x: null, y: null, nearestSlot: null, zoneLabel: "" };
    }
    const regions = ctx?.data?.regions || [];
    const inBox = (r, x, y) => r && x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY;
    let nearestSlot = null;
    let bestDist = Infinity;
    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      if (!reg) continue;
      if (inBox(reg.baseLane, ball.x, ball.y)) {
        return { active: true, x: Math.round(ball.x), y: Math.round(ball.y), nearestSlot: i, zoneLabel: `Base P${i + 1}` };
      }
      if (inBox(reg.wildArea || reg.wild, ball.x, ball.y)) {
        return { active: true, x: Math.round(ball.x), y: Math.round(ball.y), nearestSlot: i, zoneLabel: `Wild P${i + 1}` };
      }
      if (reg.baseLane) {
        const cx = (reg.baseLane.minX + reg.baseLane.maxX) / 2;
        const cy = (reg.baseLane.minY + reg.baseLane.maxY) / 2;
        const d = Math.hypot(ball.x - cx, ball.y - cy);
        if (d < bestDist) {
          bestDist = d;
          nearestSlot = i;
        }
      }
    }
    return {
      active: true,
      x: Math.round(ball.x),
      y: Math.round(ball.y),
      nearestSlot,
      zoneLabel: nearestSlot !== null ? `Dekat Arena P${nearestSlot + 1}` : `Map (${Math.round(ball.x)}, ${Math.round(ball.y)})`
    };
  }

  function classifySquadPriorities(ctx, defenderSnapshots, profitableTradeByGive, wave, modeKey, pinOpts = {}) {
    const manualPinned = pinOpts.manualPinnedIds instanceof Set ? pinOpts.manualPinnedIds : new Set(pinOpts.manualPinnedIds || []);
    const manualSkip = pinOpts.manualSkipIds instanceof Set ? pinOpts.manualSkipIds : new Set(pinOpts.manualSkipIds || []);
    const aiAutoPin = pinOpts.aiAutoPin !== false;
    const aiPinned = aiAutoPin
      ? (pinOpts.aiPinnedIds instanceof Set ? pinOpts.aiPinnedIds : new Set(pinOpts.aiPinnedIds || []))
      : new Set();
    const aiSkip = aiAutoPin
      ? (pinOpts.aiSkipIds instanceof Set ? pinOpts.aiSkipIds : new Set(pinOpts.aiSkipIds || []))
      : new Set();

    const minLegendCost = ctx.rules?.catch?.legend?.minCost ?? 200;
    const enriched = defenderSnapshots.map((d) => {
      const { stage: maxSt, costToMax } = maxStageOf(ctx, d.st.id);
      const maxStats = unitCombatStats(ctx, maxSt);
      const maxCeilingDps = Math.max(
        maxStats?.multiTargetDpsEst || 0,
        maxStats?.totalDpsEst || 0,
        d.stats?.multiTargetDpsEst || 0,
        d.stats?.totalDpsEst || 0
      );
      const allPassives = [...(d.st.passives || []), ...(maxSt?.passives || [])];
      const hasFriendlyAura = allPassives.some((p) => p.kind === "aura" && !p.enemies);
      const hasTankPassive = allPassives.some(
        (p) => p.kind === "hardenedSkin" || p.kind === "reincarnate" || p.kind === "immolation" || p.kind === "lifesteal"
      );
      const hasTaunt = /taunt/i.test(d.st.tooltip || "") || /taunt/i.test(maxSt?.tooltip || "");
      const isDedicatedTank =
        hasTankPassive ||
        hasTaunt ||
        ((maxSt?.hp || 0) >= 30000 && maxCeilingDps < 4000 && (maxSt?.range || 0) <= 220);
      const isFrontlineTank =
        isDedicatedTank ||
        ((maxSt?.hp || 0) >= 22000 && (maxSt?.range || 0) <= 250) ||
        ((d.st.hp || 0) >= 12000 && (d.st.range || 0) <= 250);
      const isLegend =
        (d.st.food || 0) > 0 ||
        (d.st.pointValue || 0) >= minLegendCost && (maxSt?.pointValue || 0) >= 1200 ||
        (maxSt?.food || 0) > 0;
      const isTradeFeeder =
        profitableTradeByGive.has(d.st.id) ||
        [...profitableTradeByGive.keys()].some((gid) => stageEvolutionPathTo(ctx, d.st.id, gid) !== null);
      const hasUpgradeLeft = upgradeOptionsOf(d.st).length > 0;
      const tankScore =
        (maxStats?.ehp || d.stats?.ehp || 0) +
        (hasTankPassive ? 90000 : 0) +
        (d.st.pointValue || 0) * 60 +
        (aiPinned.has(d.u.id) ? 80000 : 0);
      const auraScore =
        maxCeilingDps * 0.6 +
        (d.st.pointValue || 0) * 4 +
        (maxSt?.hp || 0) * 0.03 +
        (aiPinned.has(d.u.id) ? 3500 : 0);
      const carryScore =
        (maxCeilingDps + (d.st.pointValue || 0) * 3.2 + (isLegend ? 2500 : 0)) *
        (aiPinned.has(d.u.id) ? 1.65 : 1.0) *
        (aiSkip.has(d.u.id) ? 0.35 : 1.0);

      return {
        ...d,
        id: d.u.id,
        maxSt,
        maxStats,
        costToMax,
        maxCeilingDps,
        hasFriendlyAura,
        isDedicatedTank,
        isFrontlineTank,
        isLegend,
        isTradeFeeder,
        hasUpgradeLeft,
        tankScore,
        auraScore,
        carryScore,
        isAiPinned: aiPinned.has(d.u.id),
        isAiSkipped: aiSkip.has(d.u.id),
        isManualPinned: manualPinned.has(d.u.id),
        isManualSkipped: manualSkip.has(d.u.id)
      };
    });

    const map = new Map();
    const boardBestCeiling = enriched.reduce((mx, e) => Math.max(mx, e.maxCeilingDps), 0);

    // 1. Manual Skip & Manual Pin & Profitable Trade Feeders
    for (const e of enriched) {
      if (e.isManualSkipped) {
        map.set(e.id, { sTier: "SKIP", sRole: "SKIP-USER", sBadge: "🚫 Skip Manual", sRank: 99, maxCeilingDps: e.maxCeilingDps });
      } else if (e.isManualPinned) {
        map.set(e.id, { sTier: "S", sRole: "S-PIN", sBadge: "📌 Pin Prioritas", sRank: 1, maxCeilingDps: e.maxCeilingDps });
      } else if (e.isTradeFeeder) {
        map.set(e.id, { sTier: "S", sRole: "S-TRADE", sBadge: "🔄 S-Trade", sRank: 2, maxCeilingDps: e.maxCeilingDps });
      }
    }

    // 2. 1-2x Hyper-Carry (strictly capped; low-ceiling B/C fillers rejected once a real carry >= 2600 exists)
    const carryPool = enriched
      .filter((e) => !map.has(e.id) && !(e.isAiSkipped && enriched.length > 1))
      .sort((a, b) => b.carryScore - a.carryScore);

    let carryAssigned = 0;
    let carry1HasUpgrade = false;
    const isHighEcoDuel = !modeKey.startsWith("survival") && (wave >= 8 || enriched.length >= 4 || modeKey === "fastDuel");
    for (const e of carryPool) {
      const allowSecond =
        !carry1HasUpgrade ||
        wave >= 8 ||
        enriched.length >= 5 ||
        modeKey === "fastDuel" ||
        isHighEcoDuel ||
        e.isAiPinned;
      const allowThird =
        (isHighEcoDuel || wave >= 10 || modeKey === "fastDuel") &&
        e.maxCeilingDps >= 3000;
      const maxSlots = carryAssigned === 0 ? 1 : allowThird ? 3 : allowSecond ? 2 : 1;
      if (carryAssigned >= maxSlots) break;

      // Reject weak filler from S-CARRY if board already owns a real Hyper-Carry
      const minCeilingNeeded = carryAssigned === 0 ? (boardBestCeiling >= 2600 ? 2400 : 0) : 2600;
      if (e.maxCeilingDps < minCeilingNeeded && !e.isLegend && !e.isAiPinned) continue;

      carryAssigned++;
      if (carryAssigned === 1) {
        carry1HasUpgrade = e.hasUpgradeLeft;
        map.set(e.id, {
          sTier: "S",
          sRole: "S-CARRY-1",
          sBadge: e.isAiPinned ? "📌👑 S-Carry #1" : "👑 S-Carry #1",
          sRank: 2,
          maxCeilingDps: e.maxCeilingDps
        });
      } else {
        map.set(e.id, {
          sTier: "S",
          sRole: carryAssigned === 2 ? "S-CARRY-2" : "S-CARRY-3",
          sBadge: e.isAiPinned ? `📌⚔️ S-Carry #${carryAssigned}` : `⚔️ S-Carry #${carryAssigned}`,
          sRank: carryAssigned === 2 ? 3 : 4,
          maxCeilingDps: e.maxCeilingDps
        });
      }
    }

    // 3. Strictly max 1 S-AURA (if board doesn't already have an S-assigned friendly aura unit)
    const alreadyHasSAura = enriched.some((e) => e.hasFriendlyAura && map.get(e.id)?.sTier === "S");
    if (!alreadyHasSAura) {
      const bestAura = enriched
        .filter((e) => !map.has(e.id) && e.hasFriendlyAura && !e.isAiSkipped)
        .sort((a, b) => b.auraScore - a.auraScore)[0];
      if (bestAura) {
        map.set(bestAura.id, {
          sTier: "S",
          sRole: "S-AURA",
          sBadge: bestAura.isAiPinned ? "📌✦ S-Aura" : "✦ S-Aura",
          sRank: 4,
          maxCeilingDps: bestAura.maxCeilingDps
        });
      }
    }

    // 4. Strictly max 1 S-TANK (Main Frontline Tank; Melee Carries with high DPS do NOT block pure Tanks)
    const alreadyHasDedicatedSTank = enriched.some(
      (e) => (e.isDedicatedTank || (e.isFrontlineTank && e.maxCeilingDps < 4000)) && (e.st.range || 0) <= 220 && map.get(e.id)?.sTier === "S"
    );
    if (!alreadyHasDedicatedSTank) {
      const bestTank = enriched
        .filter((e) => !map.has(e.id) && e.isFrontlineTank && !e.isAiSkipped)
        .sort((a, b) => b.tankScore - a.tankScore)[0];
      if (bestTank) {
        map.set(bestTank.id, {
          sTier: "S",
          sRole: "S-TANK",
          sBadge: bestTank.isAiPinned ? "📌🛡️ S-Tank" : "🛡️ S-Tank",
          sRank: 5,
          maxCeilingDps: bestTank.maxCeilingDps
        });
      }
    }

    // 4b. Protect 1 Healer (Chansey -> Blissey) at wave >= 10 (or wave >= 8 in survivalOld) when team has >= 4 units
    if ((wave >= 10 || (modeKey === "survivalOld" && wave >= 8)) && enriched.length >= 4) {
      const hasSHeal = enriched.some(
        (e) => (e.st.passives || []).some((p) => p.kind === "heal") && map.get(e.id)?.sTier === "S"
      );
      if (!hasSHeal) {
        const bestHeal = enriched.find(
          (e) =>
            !map.has(e.id) &&
            !e.isAiSkipped &&
            ((e.st.passives || []).some((p) => p.kind === "heal") ||
              (maxStageOf(ctx, e.st.id).stage?.passives || []).some((p) => p.kind === "heal"))
        );
        if (bestHeal) {
          map.set(bestHeal.id, {
            sTier: "S",
            sRole: "S-HEAL",
            sBadge: "💚 S-Heal",
            sRank: 5,
            maxCeilingDps: bestHeal.maxCeilingDps
          });
        }
      }
    }

    // 5. Optional 1 AI-Pinned specialist counter (e.g. Pierce vs Divine) if AI explicitly locked it
    const extraAiPin = enriched.find(
      (e) => !map.has(e.id) && e.isAiPinned && !e.isAiSkipped && e.maxCeilingDps >= 1800
    );
    if (extraAiPin) {
      map.set(extraAiPin.id, {
        sTier: "S",
        sRole: "S-AI-PIN",
        sBadge: "📌 AI Lock",
        sRank: 3,
        maxCeilingDps: extraAiPin.maxCeilingDps
      });
    }

    // 6. 100% of remaining B/C/Filler units are strictly SKIPPED
    for (const e of enriched) {
      if (!map.has(e.id)) {
        map.set(e.id, {
          sTier: "SKIP",
          sRole: "SKIP-FILLER",
          sBadge: e.isAiSkipped ? "🤖🚫 AI Skip" : "🚫 Filler (Skip)",
          sRank: 99,
          maxCeilingDps: e.maxCeilingDps
        });
      }
    }

    return map;
  }

  function analyzeUpgrades(ctx, snapshot, meSlot, modeKey, incomeSetting, waveTracker = null, seed = null, opts = {}) {
    const me = snapshot.players?.[meSlot];
    if (!me) return null;
    const qualityFocus = opts.qualityFocus !== false;
    const strictSPriority = opts.strictSPriority !== false;
    const gold = me.gold || 0;
    const wave = Math.max(1, snapshot.wave + (snapshot.phase === "countdown" ? 1 : 0));
    const ecoHold = calcWaveEndGold(ctx.rules, modeKey, incomeSetting, wave, gold);
    const pattern = analyzePattern(ctx, snapshot, meSlot, modeKey, waveTracker, seed, opts.attackOrder || null);
    const trades = analyzeTrades(ctx, snapshot, meSlot, pattern);
    const profitableTradeByGive = new Map(
      trades.filter((t) => t.profitable).map((t) => [t.giveId, t])
    );
    // Secondary utility trades: DPS upgrade, OR fills a missing Tank/Aura role (never downgrade a carry when Tank/Aura already covered)
    const allTradeByGive = new Map(profitableTradeByGive);
    for (const t of trades) {
      if (allTradeByGive.has(t.giveId)) continue;
      const dpsUp = (t.offerMaxDps || 0) >= (t.giveDps || 0) * 1.05;
      const neededTankOrAura = (t.offerIsTank || t.offerIsAura) && t.tradeFillsMissingRole;
      if (dpsUp || neededTankOrAura) {
        allTradeByGive.set(t.giveId, t);
      }
    }

    const myDefs = (snapshot.units || []).filter((u) => u.player === meSlot && u.side === "defender");
    const isSurvival = modeKey.startsWith("survival");
    const myAuras = computeAuraModsForUnits(ctx, myDefs.map((u) => ({ ...u, alive: true })));
    const incomingArmorEntries = Object.entries(pattern?.incomingSummary?.armorCounts || {});
    const incomingAtkEntries = Object.entries(pattern?.incomingSummary?.attackCounts || {});

    // Look ahead W+1..W+4 in Survival & Duel NPC/Trainer/Boss waves, plus 60/40 Duel hybrid (60% current attacker + 40% active rival lobby/rotation)
    const incomingArmTotal = incomingArmorEntries.reduce((s, [, v]) => s + (Number(v) || 0), 0);
    const incomingAtkTotal = incomingAtkEntries.reduce((s, [, v]) => s + (Number(v) || 0), 0);
    const incScale = !isSurvival && incomingArmTotal > 0 ? 0.6 / incomingArmTotal : 1;
    const incAtkScale = !isSurvival && incomingAtkTotal > 0 ? 0.6 / incomingAtkTotal : 1;
    const lookaheadArmorMap = new Map(incomingArmorEntries.map(([k, v]) => [k, (Number(v) || 0) * incScale]));
    const lookaheadAtkMap = new Map(incomingAtkEntries.map(([k, v]) => [k, (Number(v) || 0) * incAtkScale]));
    const lookaheadPassives = new Set(pattern?.incomingSummary?.passives || []);
    const weights = [0.55, 0.35, 0.2, 0.1];
    weights.forEach((wt, idx) => {
      const fw = (pattern?.waveNumber || wave) + idx + 1;
      for (const g of predictUpcomingWaveGroups(ctx, modeKey, fw, seed)) {
        if (!g.unitId) continue;
        const st = ctx.stages.get(g.unitId);
        if (!st) continue;
        lookaheadArmorMap.set(st.armorType, (lookaheadArmorMap.get(st.armorType) || 0) + (g.count || 1) * wt);
        lookaheadAtkMap.set(st.attackType, (lookaheadAtkMap.get(st.attackType) || 0) + (g.count || 1) * wt);
        for (const p of st.passives || []) {
          if (p.kind) lookaheadPassives.add(p.kind);
        }
      }
    });
    const sequenceNextMap = new Map();
    if (!isSurvival) {
      const playersArr = snapshot.players || [];
      const activeRing = playersArr
        .map((p, idx) => (p && !p.closed && !p.eliminated ? idx : -1))
        .filter((idx) => idx >= 0);
      if (opts.attackOrder === "sequence" && activeRing.length >= 2) {
        const curAttSlot = playersArr.findIndex((p, idx) => idx !== meSlot && p && !p.closed && !p.eliminated && playerAttacksSlot(p, meSlot));
        const startIdx = curAttSlot >= 0 ? activeRing.indexOf(curAttSlot) : activeRing.indexOf(meSlot);
        const seqWeights = [0.55, 0.35, 0.2];
        for (let step = 1; step <= Math.min(3, activeRing.length - 1); step++) {
          const nextSlot = activeRing[(startIdx - step + activeRing.length * 4) % activeRing.length];
          if (nextSlot !== meSlot && nextSlot !== curAttSlot) {
            sequenceNextMap.set(nextSlot, { step: step + 1, weight: seqWeights[step - 1] || 0.2 });
          }
        }
      }
      const activeOppSlots = playersArr
        .map((p, idx) => (isTeamBattleRival(snapshot, meSlot, idx, opts.attackOrder) && p && !p.closed && !p.eliminated && !playerAttacksSlot(p, meSlot) ? idx : -1))
        .filter((idx) => idx >= 0);
      if (activeOppSlots.length > 0) {
        const oppSlotSet = new Set(activeOppSlots);
        const oppUnits = (snapshot.units || []).filter((u) => oppSlotSet.has(u.player) && u.side === "defender");
        let rawOppTotal = 0;
        const oppArmTmp = new Map();
        const oppAtkTmp = new Map();
        for (const u of oppUnits) {
          const st = ctx.stages.get(u.unitId);
          if (!st) continue;
          const oppWt = sequenceNextMap.get(u.player)?.weight ?? (sequenceNextMap.size > 0 ? 0.15 : 1 / activeOppSlots.length);
          rawOppTotal += oppWt;
          oppArmTmp.set(st.armorType, (oppArmTmp.get(st.armorType) || 0) + oppWt);
          oppAtkTmp.set(st.attackType, (oppAtkTmp.get(st.attackType) || 0) + oppWt);
          for (const p of st.passives || []) {
            if (p.kind) lookaheadPassives.add(p.kind);
          }
        }
        const oppNorm = rawOppTotal > 0 ? 0.4 / rawOppTotal : 0;
        for (const [k, v] of oppArmTmp.entries()) lookaheadArmorMap.set(k, (lookaheadArmorMap.get(k) || 0) + v * oppNorm);
        for (const [k, v] of oppAtkTmp.entries()) lookaheadAtkMap.set(k, (lookaheadAtkMap.get(k) || 0) + v * oppNorm);
      }
    }
    const weightedArmorEntries = [...lookaheadArmorMap.entries()];
    const weightedAtkEntries = [...lookaheadAtkMap.entries()];
    const incomingUnitCount = pattern?.incomingSummary?.count || 1;
    const aoeBlend = Math.min(0.6, Math.max(0, (incomingUnitCount - 1) * 0.12));

    const latestWaveRec = waveTracker?.waves?.[0] || null;
    // Adaptive Safety Margin: each leak in the last 3 waves raises safe target (+0.15x, max 1.45x); relaxes back to 1.15x after 3 clean waves
    const curSnapWave = snapshot.wave || 0;
    const recentLeakWaves = (waveTracker?.waves || []).filter(
      (w) => w && (w.livesLost || 0) > 0 && curSnapWave - (w.wave || 0) <= 3
    ).length;
    const isSurvOld = modeKey === "survivalOld";
    const baseSafetyTarget = isSurvOld && wave >= 48 ? 1.28 : 1.15;
    const safeMarginTarget = Math.round(Math.min(1.55, baseSafetyTarget + recentLeakWaves * 0.15) * 100) / 100;
    const emergencyReasons = [];
    if ((latestWaveRec?.livesLost || 0) > 0) emergencyReasons.push(`Wave lalu bocor -${latestWaveRec.livesLost}❤`);
    if ((me.lives ?? 20) <= 8) emergencyReasons.push(`Lives kritis (${me.lives})`);
    if ((pattern?.readinessRatio ?? 1) < 0.95) emergencyReasons.push(`Readiness ${Math.round((pattern?.readinessRatio ?? 1) * 100)}% < 95%`);
    else if (safeMarginTarget > 1.15 && (pattern?.readinessRatio ?? 1) < safeMarginTarget - 0.1) {
      emergencyReasons.push(`Safety Margin Adaptif ${safeMarginTarget.toFixed(2)}× (bocor ${recentLeakWaves}× baru-baru ini)`);
    }
    const emergencyMode = emergencyReasons.length > 0;
    const modeState = emergencyMode ? "DARURAT" : "NORMAL";

    function avgMultAgainstIncoming(attackType) {
      if (!weightedArmorEntries.length) return 1;
      let sum = 0;
      let cnt = 0;
      for (const [arm, c] of weightedArmorEntries) {
        sum += damageMultiplier(ctx.table, attackType, arm) * c;
        cnt += c;
      }
      return cnt > 0 ? sum / cnt : 1;
    }

    function avgTakenAgainstIncoming(armorType) {
      if (!weightedAtkEntries.length) return 1;
      let sum = 0;
      let cnt = 0;
      for (const [atk, c] of weightedAtkEntries) {
        sum += damageMultiplier(ctx.table, atk, armorType) * c;
        cnt += c;
      }
      return cnt > 0 ? sum / cnt : 1;
    }

    function patternFitBonus(st, stats, checkArmor = true) {
      let mult = 1.0;
      const ps = st?.passives || [];
      if (lookaheadPassives.has("evasion") && ps.some((p) => p.kind === "trueStrike" || p.kind === "bash")) {
        mult *= 1.3;
      }
      if (lookaheadPassives.has("hardenedSkin") && (stats?.avgHitWithCrit || 0) >= 600) {
        mult *= 1.2;
      }
      if ((lookaheadPassives.has("heal") || lookaheadPassives.has("lifesteal")) && (stats?.singleDps || 0) >= 1500) {
        mult *= 1.2;
      }
      if (checkArmor && (st?.range || 0) <= 250) {
        const taken = avgTakenAgainstIncoming(st.armorType);
        if (taken <= 0.75) mult *= 1.25;
        else if (taken >= 1.5) mult *= 0.75;
      }
      return mult;
    }

    function effectiveCombatDps(stats, mult) {
      const baseAtk = stats.singleDps * (1 - aoeBlend) + (stats.multiTargetDpsEst - stats.burnDps) * aoeBlend;
      return baseAtk * mult + stats.burnDps * (1 + aoeBlend * 0.8);
    }

    const candidates = [];
    const defenderSnapshots = [];
    for (const u of myDefs) {
      const curSt = ctx.stages.get(u.unitId);
      if (!curSt) continue;
      const mod = myAuras.get(u.id);
      const buffs = mod ? { damageBonus: mod.damage, attackSpeedBonus: mod.attackSpeed, armorBonus: mod.armor } : {};
      const curStats = unitCombatStats(ctx, curSt, buffs);
      const curMult = avgMultAgainstIncoming(curSt.attackType);
      const curPatternDps = effectiveCombatDps(curStats, curMult);
      defenderSnapshots.push({ u, st: curSt, stats: curStats, patternDps: curPatternDps });

      for (const nextId of upgradeOptionsOf(curSt)) {
        const nextSt = ctx.stages.get(nextId);
        if (!nextSt) continue;
        const nextStats = unitCombatStats(ctx, nextSt, buffs);
        const nextMult = avgMultAgainstIncoming(nextSt.attackType);
        const nextPatternDps = effectiveCombatDps(nextStats, nextMult);
        const cost = nextSt.buyGold || 0;
        const deltaDps = nextPatternDps - curPatternDps;
        const deltaBaseDps = nextStats.totalDpsEst - curStats.totalDpsEst;
        const deltaHp = nextSt.hp - curSt.hp;
        const deltaEhp = Math.max(0, (nextStats.ehp || nextSt.hp || 0) - (curStats.ehp || curSt.hp || 0));
        const dpsPerGold = cost > 0 ? deltaDps / cost : deltaDps;
        const baseDpsPerGold = cost > 0 ? deltaBaseDps / cost : deltaBaseDps;

        const { stage: carryMaxSt, costToMax: carryRemCost } = maxStageOf(ctx, nextSt.id);
        const carryMaxStats = unitCombatStats(ctx, carryMaxSt, buffs);
        const pathMultiGain = Math.max(0, (carryMaxStats.multiTargetDpsEst || 0) * nextMult - curStats.totalDpsEst * curMult);
        const isAoeTransition = carryMaxStats.multiTargetDpsEst >= 4000 && pathMultiGain > 0 && (deltaDps <= 0 || carryMaxStats.multiTargetDpsEst > nextStats.totalDpsEst * 1.3);
        const pathRoi = isAoeTransition ? (pathMultiGain / Math.max(1, cost + carryRemCost)) * 0.95 : 0;
        const baseEffDpsPerGold = Math.max(dpsPerGold, pathRoi);
        const ceilingBonus = isSurvival && wave >= 12 && carryMaxStats.multiTargetDpsEst >= 3500 ? 1.25 : 1.0;
        const patFit = patternFitBonus(nextSt, nextStats, true);

        const ecoAfter = calcWaveEndGold(ctx.rules, modeKey, incomeSetting, wave, Math.max(0, gold - cost));
        const interestLost = ecoHold.interest - ecoAfter.interest;
        const affordable = gold >= cost;
        const goldNeeded = Math.max(0, cost - gold);

        // Check if this evolution path feeds into an active profitable Trade offer
        let tradeTarget = null;
        for (const [giveId, t] of profitableTradeByGive.entries()) {
          const remCost = stageEvolutionPathTo(ctx, nextSt.id, giveId);
          if (remCost !== null) {
            tradeTarget = {
              slot: t.slot,
              offerLabel: `${t.offerSpecies} lv${t.offerLevel}`,
              offerMaxDps: t.offerMaxDps,
              remCost
            };
            break;
          }
        }
        const effectiveDpsPerGold = tradeTarget
          ? Math.max(baseEffDpsPerGold, (tradeTarget.offerMaxDps - curStats.totalDpsEst) / Math.max(1, cost + tradeTarget.remCost + (profitableTradeByGive.get(nextSt.id)?.costToMax || 0)))
          : baseEffDpsPerGold;

        // Tactical verdict
        const needDefenseNow = emergencyMode || (me.lives <= 15 && (pattern?.readinessRatio ?? 1) < 1.35);
        let verdict = "SAVE";
        let reason = `Kurang +${goldNeeded}g`;
        if (affordable) {
          if (snapshot.phase === "wave") {
            verdict = "WAIT BREAK";
            reason = "Upgrade terkunci saat wave — lakukan langsung saat jeda!";
          } else if (needDefenseNow) {
            verdict = "UPGRADE NOW";
            reason =
              (waveTracker?.totalLivesLost || 0) > 0
                ? `Darurat (-${waveTracker.totalLivesLost}❤): naikkan power (+${Math.round(deltaDps)} DPS, +${deltaHp} HP)`
                : `Ancaman tinggi (Margin ${(pattern.battleMargin * 100).toFixed(0)}%)`;
          } else if (interestLost === 0) {
            verdict = "UPGRADE NOW";
            reason = "Tidak mengurangi bunga wave ini";
          } else if (effectiveDpsPerGold >= 1.2) {
            verdict = "UPGRADE NOW";
            reason = tradeTarget
              ? `Menuju Trade ${tradeTarget.offerLabel} (${effectiveDpsPerGold.toFixed(2)} DPS/g)`
              : `ROI tinggi (${dpsPerGold.toFixed(2)} DPS/g > rugi -${interestLost}g bunga)`;
          } else {
            verdict = "HOLD INTEREST";
            reason = `Tahan gold hemat +${interestLost}g bunga (pertahanan aman)`;
          }
        }

        candidates.push({
          kind: "upgrade",
          unitId: u.id,
          fromId: curSt.id,
          fromSpecies: curSt.species,
          fromLevel: curSt.level || 1,
          fromValue: curSt.pointValue || 0,
          toId: nextSt.id,
          toSpecies: nextSt.species,
          toLevel: nextSt.level || 1,
          carryRemCost,
          maxSpecies: carryMaxSt?.species || nextSt.species,
          maxLevel: carryMaxSt?.level || nextSt.level || 1,
          maxLineDps: carryMaxStats.multiTargetDpsEst || nextStats.totalDpsEst || 0,
          label: `${curSt.species} lv${curSt.level} → ${nextSt.species} lv${nextSt.level}`,
          type: nextSt.type,
          cost,
          affordable,
          goldNeeded,
          deltaDps,
          deltaBaseDps,
          deltaHp,
          deltaEhp,
          dpsPerGold,
          effectiveDpsPerGold: effectiveDpsPerGold * ceilingBonus * patFit,
          baseDpsPerGold,
          typeMultVsIncoming: nextMult,
          patternFit: patFit,
          interestLost,
          tradeTarget,
          verdict,
          reason
        });
      }
    }

    const maxTeamValue = defenderSnapshots.reduce((mx, d) => Math.max(mx, d.st.pointValue || 0), 0);
    const totalTeamPatternDps = defenderSnapshots.reduce((s, d) => s + (d.patternDps || 0), 0);

    // Super Ketat S-PRIORITAS + Gold Lock + AI Auto-Pin Classification
    const squadPriorityMap = classifySquadPriorities(
      ctx,
      defenderSnapshots,
      profitableTradeByGive,
      wave,
      modeKey,
      opts
    );

    const pctHold = ecoHold.percent || 0;
    const curInterestHold = ecoHold.interest || 0;
    const interestFloorGold =
      pctHold > 0 && curInterestHold > 0
        ? Math.max(0, Math.ceil((curInterestHold * 100) / pctHold) - ecoHold.income)
        : 0;
    const aiGoldLockTarget = Math.max(0, Number(opts.aiGoldLockTarget) || 0);

    const tradeBranchUnitIds = new Set(candidates.filter((c) => c.tradeTarget).map((c) => c.unitId));
    for (const c of candidates) {
      const prio = squadPriorityMap.get(c.unitId) || {
        sTier: "SKIP",
        sRole: "SKIP-FILLER",
        sBadge: "🚫 Filler (Skip)",
        sRank: 99
      };
      // For branching evolutions (e.g. Poliwhirl -> Politoed vs Poliwrath), if one branch feeds a Trade, skip non-trade branches
      if (tradeBranchUnitIds.has(c.unitId) && !c.tradeTarget && prio.sRole === "S-TRADE") {
        c.sTier = "SKIP";
        c.sRole = "SKIP-FILLER";
        c.sBadge = "🚫 Non-Trade Branch";
        c.sRank = 98;
      } else {
        c.sTier = prio.sTier;
        c.sRole = prio.sRole;
        c.sBadge = prio.sBadge;
        c.sRank = prio.sRank;
      }
    }

    const carryPriorityMult = (c) => {
      if (!qualityFocus) return 1;
      const sMult =
        c.sRole === "S-PIN" ? 3.2 :
        c.sRole === "S-TRADE" ? 2.8 :
        c.sRole === "S-CARRY-1" ? 2.6 :
        c.sRole === "S-AI-PIN" ? 2.2 :
        c.sRole === "S-CARRY-2" ? 1.85 :
        c.sRole === "S-AURA" ? 1.5 :
        c.sRole === "S-TANK" ? 1.4 : 0.08;
      const valMult = 1 + Math.min(2.0, (c.fromValue || 0) / 350);
      const lvlMult = (c.fromLevel || 0) >= 40 ? 1.3 : (c.fromLevel || 0) >= 25 ? 1.15 : 1.0;
      return sMult * valMult * lvlMult;
    };

    // Sort: S-Tier ALWAYS above SKIP-FILLER; within S-Tier, rank & ROI
    candidates.sort((a, b) => {
      if (strictSPriority && (a.sTier === "S") !== (b.sTier === "S")) {
        return a.sTier === "S" ? -1 : 1;
      }
      if (a.affordable !== b.affordable) return a.affordable ? -1 : 1;
      return (b.effectiveDpsPerGold ?? b.dpsPerGold) * carryPriorityMult(b) - (a.effectiveDpsPerGold ?? a.dpsPerGold) * carryPriorityMult(a);
    });

    // Primary Carry Gold Lock Calculation
    const primaryCarryCand =
      candidates.find((c) => c.sTier === "S" && (c.sRole === "S-PIN" || c.sRole === "S-CARRY-1" || c.sRole === "S-TRADE") && (c.deltaDps > 0 || c.deltaHp > 0)) ||
      candidates.find((c) => c.sTier === "S" && (c.deltaDps > 0 || c.deltaHp > 0)) ||
      null;

    const nextWaveGain = (ecoHold.income || 0) + (ecoHold.interest || 0);
    const savingForPrimaryCarry = !!(
      strictSPriority &&
      !emergencyMode &&
      primaryCarryCand &&
      !primaryCarryCand.affordable &&
      primaryCarryCand.cost <= gold + Math.max(450, nextWaveGain * 3)
    );
    const effectiveGoldLockFloor = Math.max(interestFloorGold, aiGoldLockTarget);

    const goldLock = {
      active: !!(strictSPriority && (savingForPrimaryCarry || effectiveGoldLockFloor > 0)),
      savingForPrimaryCarry,
      primaryUnitId: primaryCarryCand?.unitId ?? null,
      primaryLabel: primaryCarryCand ? `${primaryCarryCand.label} (${primaryCarryCand.sBadge})` : null,
      primaryNextCost: primaryCarryCand?.cost ?? 0,
      primaryChainCost: primaryCarryCand ? primaryCarryCand.cost + (primaryCarryCand.carryRemCost || 0) : 0,
      goldShortfall: primaryCarryCand ? Math.max(0, primaryCarryCand.cost - gold) : 0,
      interestFloorGold,
      aiGoldLockTarget,
      effectiveGoldLockFloor
    };

    // Refine candidate verdicts under Super Ketat S-PRIORITAS + Gold Lock
    for (const c of candidates) {
      if (strictSPriority && c.sTier === "SKIP") {
        c.verdict = "SKIP (FILLER)";
        c.reason = `Unit B/Filler 100% di-skip — fokus gold ke S-Carry (${maxStageOf(ctx, c.fromId).stage?.species || c.toSpecies} bukan prioritas)`;
        continue;
      }
      if (!c.affordable) {
        c.verdict = c.unitId === goldLock.primaryUnitId ? "GOLD LOCK TARGET" : "SAVE";
        c.reason =
          c.unitId === goldLock.primaryUnitId
            ? `🔒 Target Utama! Kurang +${c.goldNeeded}g (tahan belanja unit lain)`
            : `Kurang +${c.goldNeeded}g`;
        continue;
      }
      if (snapshot.phase === "wave") {
        c.verdict = "WAIT BREAK";
        c.reason = `${c.sBadge} siap — klik [⚡ Antri Jeda] agar otomatis upgrade saat wave selesai!`;
        continue;
      }
      // Affordable during countdown: check Gold Lock against secondary S units
      if (!emergencyMode && strictSPriority && c.unitId !== goldLock.primaryUnitId && c.sRole !== "S-TRADE") {
        const delaysPrimaryNextWave =
          savingForPrimaryCarry &&
          gold + nextWaveGain >= goldLock.primaryNextCost &&
          gold - c.cost + nextWaveGain < goldLock.primaryNextCost;
        const breaksAiLock = aiGoldLockTarget > 0 && gold - c.cost < aiGoldLockTarget;
        if (delaysPrimaryNextWave || breaksAiLock) {
          c.verdict = "GOLD LOCK";
          c.reason = delaysPrimaryNextWave
            ? `🔒 Tahan ${c.cost}g agar ${primaryCarryCand.fromSpecies} tembus ${goldLock.primaryNextCost}g wave depan`
            : `🔒 Dikunci AI Gold Lock (${aiGoldLockTarget}g)`;
          continue;
        }
      }
      if (!emergencyMode && (c.sRole === "S-PIN" || c.sRole === "S-CARRY-1" || c.sRole === "S-TRADE")) {
        if (c.interestLost === 0 || (c.effectiveDpsPerGold ?? c.dpsPerGold) >= 0.85 || pctHold <= 3) {
          c.verdict = "UPGRADE NOW";
          c.reason = `${c.sBadge}: Prioritas #1 evolusi berantai (+${Math.round(c.deltaDps)} DPS)`;
        } else {
          c.verdict = "HOLD INTEREST";
          c.reason = `${c.sBadge}: Tahan sebentar demi +${c.interestLost}g bunga (pertahanan aman)`;
        }
      }
    }

    const sPriorityCandidates = candidates.filter((c) => c.sTier === "S");
    const skippedFillerCandidates = candidates.filter((c) => c.sTier === "SKIP");
    const pokeballInfo = locatePokeball(ctx, snapshot);

    const hasPendingUpgrade = (strictSPriority ? sPriorityCandidates : candidates).some((c) => c.deltaDps > 0 || c.deltaHp > 0);
    const hasAffordableUpgrade = (strictSPriority ? sPriorityCandidates : candidates).some(
      (c) => c.affordable && c.verdict !== "GOLD LOCK" && (c.deltaDps > 0 || c.deltaHp > 0)
    );
    const frontlineCount = defenderSnapshots.filter((d) => {
      const ps = d.st.passives || [];
      return (
        (d.st.range || 0) <= 200 ||
        ps.some((p) => p.kind === "reincarnate" || p.kind === "hardenedSkin" || p.kind === "immolation" || p.kind === "lifesteal") ||
        (d.st.hp || 0) >= 6000
      );
    }).length;
    const meleeCount = defenderSnapshots.filter((d) => (d.st.range || 0) <= 200).length;
    const rangedCount = defenderSnapshots.filter((d) => (d.st.range || 0) >= 350).length;
    const heavyTankCount = defenderSnapshots.filter((d) => {
      const { stage: mx } = maxStageOf(ctx, d.st.id);
      const ps = d.st.passives || [];
      const mps = mx?.passives || [];
      return (
        (d.st.hp || 0) >= 40000 ||
        (mx?.hp || 0) >= 40000 ||
        ps.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate") ||
        mps.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate")
      );
    }).length;
    const auraCount = defenderSnapshots.filter((d) => (d.st.passives || []).some((p) => p.kind === "aura")).length;
    const healCount = defenderSnapshots.filter((d) => (d.st.passives || []).some((p) => p.kind === "heal")).length;
    const pierceCarryCount = defenderSnapshots.filter((d) => {
      const { stage: mx } = maxStageOf(ctx, d.st.id);
      const ms = unitCombatStats(ctx, mx);
      return (mx?.attackType === "pierce" || d.st.attackType === "pierce") && (ms.multiTargetDpsEst || 0) >= 2000;
    }).length;
    const aoeCount = defenderSnapshots.filter((d) => {
      const { stage: mx } = maxStageOf(ctx, d.st.id);
      return ["splash", "barrage", "bounce"].includes(d.st.weapon?.kind) || ["splash", "barrage", "bounce"].includes(mx?.weapon?.kind) || (d.st.passives || []).some((p) => p.kind === "cleave" || p.kind === "immolation");
    }).length;
    const targetCoreCount =
      modeKey === "fastDuel"
        ? (wave <= 1 ? 2 : wave <= 3 ? 3 : wave <= 6 ? 5 : wave <= 10 ? 7 : 9)
        : modeKey === "duel"
          ? (wave <= 2 ? 2 : wave <= 5 ? 3 : wave <= 9 ? 4 : wave <= 14 ? 6 : 8)
          : (wave <= 2 ? 1 : wave <= 5 ? 2 : wave <= 9 ? 3 : wave <= 14 ? 4 : wave <= 24 ? 5 : wave <= 34 ? 7 : 9);
    const needsCoreSlot = myDefs.length < targetCoreCount;
    const missingFrontline = wave >= 3 && frontlineCount === 0;
    const qualityHoldActive =
      qualityFocus &&
      myDefs.length >= 1 &&
      !needsCoreSlot &&
      !missingFrontline &&
      hasPendingUpgrade &&
      (!emergencyMode || hasAffordableUpgrade);

    // Build protected set & weak filler candidates for optional Auto Sell (never sells Aura/Heal/Legend/Trade feeder/top carries)
    const rankedDefsByVal = [...defenderSnapshots].sort(
      (a, b) => (b.st.pointValue || 0) - (a.st.pointValue || 0) || (b.patternDps || 0) - (a.patternDps || 0)
    );
    const topCarryIds = new Set(
      [
        ...rankedDefsByVal.slice(0, qualityFocus ? 2 : 3).map((d) => d.u.id),
        ...[...squadPriorityMap.entries()].filter(([, v]) => v.sTier === "S").map(([id]) => id)
      ]
    );
    const sellCandidates = defenderSnapshots
      .filter((d) => {
        const ps = d.st.passives || [];
        const hasSupport = ps.some((p) => p.kind === "aura" || p.kind === "heal");
        const isLegend = (d.st.pointValue || 0) >= (ctx.rules?.catch?.legend?.minCost ?? 200) || (d.st.food || 0) > 0;
        const isTradeFeeder = profitableTradeByGive.has(d.u.id) || [...profitableTradeByGive.keys()].some((gid) => stageEvolutionPathTo(ctx, d.st.id, gid) !== null);
        const isCoreCarry = topCarryIds.has(d.u.id) || (d.st.level || 0) >= 40 || (d.st.pointValue || 0) >= 350;
        return !hasSupport && !isLegend && !isTradeFeeder && !isCoreCarry && (d.stats.sellRefund || 0) > 0;
      })
      .map((d) => ({
        unitId: d.u.id,
        species: d.st.species,
        level: d.st.level || 1,
        pointValue: d.st.pointValue || 0,
        sellRefund: d.stats.sellRefund,
        patternDps: d.patternDps || 0,
        dpsShare: totalTeamPatternDps > 0 ? (d.patternDps || 0) / totalTeamPatternDps : 0
      }))
      .sort((a, b) => a.dpsShare - b.dpsShare || a.pointValue - b.pointValue);

    // Sell + Upgrade combo calculator (when short on gold for a major upgrade during countdown)
    const sellCombos = [];
    if (snapshot.phase !== "wave" && defenderSnapshots.length >= 2) {
      const sortedWeak = [...defenderSnapshots].sort((a, b) => a.patternDps - b.patternDps);
      for (const cand of candidates.filter((c) => !c.affordable && c.deltaDps > 0).slice(0, 4)) {
        const sac = sortedWeak.find((d) => d.u.id !== cand.unitId && d.stats.sellRefund > 0);
        if (!sac) continue;
        if (gold + sac.stats.sellRefund >= cand.cost && cand.deltaDps > sac.patternDps * 1.15) {
          sellCombos.push({
            sellLabel: `${sac.st.species} lv${sac.st.level}`,
            sellRefund: sac.stats.sellRefund,
            upgradeLabel: cand.label,
            upgradeCost: cand.cost,
            netDpsGain: cand.deltaDps - sac.patternDps,
            netGoldLeft: gold + sac.stats.sellRefund - cand.cost
          });
        }
      }
    }

    // Wild catch efficiency (WORKS EVEN DURING WAVE!)
    const catchRules = ctx.rules?.catch;
    const wildOptions = (me.wild || []).map((w) => {
      const st = ctx.stages.get(w.unitId);
      if (!st) return null;
      const price = st.pointValue || 0;
      let chance = catchRules?.chanceByCost?.[String(price)] ?? 0.7;
      if (price >= (catchRules?.legend?.minCost ?? 200)) chance = catchRules?.legend?.chance ?? 0.12;
      else if (w.rare) chance = catchRules?.rare?.chance ?? 0.18;
      const stats = unitCombatStats(ctx, st);
      const expectedCost = chance > 0 ? price / chance : Infinity;
      const mult = avgMultAgainstIncoming(st.attackType);
      const effDps = stats.singleDps * mult + stats.burnDps;
      // Simulate immediate reachable stage within current gold (catch + affordable Wave-1/instant upgrades)
      let reachSt = st;
      let reachCost = price;
      let reachGuard = 0;
      while (upgradeOptionsOf(reachSt).length && reachGuard++ < 12) {
        const nxt = ctx.stages.get(upgradeOptionsOf(reachSt)[0]);
        if (!nxt || reachCost + (nxt.buyGold || 0) > gold) break;
        reachCost += nxt.buyGold || 0;
        reachSt = nxt;
      }
      const reachStats = unitCombatStats(ctx, reachSt);
      const reachableDps = reachStats.singleDps * avgMultAgainstIncoming(reachSt.attackType) + reachStats.burnDps;
      const reachableCost = Math.max(1, reachCost);
      const { stage: resolvedMaxSt, costToMax: evoCostToMax } = maxStageOf(ctx, st.id);
      const maxSt = resolvedMaxSt || st;
      const totalUpgradeCost = price + (evoCostToMax || 0);
      const maxStats = unitCombatStats(ctx, maxSt);
      let tradeTarget = null;
      let effectiveMaxSpecies = maxSt.species;
      let effectiveMaxLevel = maxSt.level;
      let effectiveMaxDps = Math.max(maxStats.totalDpsEst, maxStats.multiTargetDpsEst * aoeBlend + maxStats.totalDpsEst * (1 - aoeBlend));
      let effectiveFullCost = totalUpgradeCost;
      for (const [giveId, t] of allTradeByGive.entries()) {
        const evoCostToGive = stageEvolutionPathTo(ctx, st.id, giveId);
        if (evoCostToGive === null) continue;
        const tradeFeederCount = defenderSnapshots.filter(
          (d) => d.st.id === giveId || stageEvolutionPathTo(ctx, d.st.id, giveId) !== null
        ).length;
        // Mass-Trade: allow 1 feeder anytime, or up to 2 active feeders when defense & gold are healthy (earlier W5+ in survivalOld)
        const minMassWave = modeKey === "survivalOld" ? 5 : 6;
        const minMassBuf = modeKey === "survivalOld" ? 150 : 200;
        const canMassTrade = tradeFeederCount === 0 || (tradeFeederCount === 1 && !emergencyMode && wave >= minMassWave && gold >= price + minMassBuf);
        if (canMassTrade) {
          tradeTarget = {
            slot: t.slot,
            offerId: t.offerId,
            offerLabel: `${t.offerSpecies} lv${t.offerLevel}`,
            offerMaxDps: t.offerMaxDps,
            profitable: !!t.profitable
          };
          effectiveMaxSpecies = `${t.offerMaxSpecies} (via Trade -t${t.slot})`;
          effectiveMaxLevel = t.offerMaxLevel;
          effectiveMaxDps = Math.max(effectiveMaxDps, t.offerMaxDps);
          effectiveFullCost = price + evoCostToGive + t.costToMax;
          break;
        }
      }
      const fullLineDpsPerGold = effectiveFullCost > 0 ? effectiveMaxDps / effectiveFullCost : 0;
      const stPassives = st.passives || [];
      const maxPassives = maxSt.passives || [];
      const hasStTankPassive = stPassives.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate" || p.kind === "immolation" || p.kind === "lifesteal");
      const hasMaxTankPassive = maxPassives.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate" || p.kind === "immolation" || p.kind === "lifesteal");
      const isTankRole =
        hasStTankPassive ||
        hasMaxTankPassive ||
        ((maxSt.hp || 0) >= 20000 && (maxSt.range || 0) <= 250) ||
        ((st.hp || 0) >= 800 && (st.range || 0) <= 250);
      const isAoeOrAura =
        stPassives.some((p) => p.kind === "aura" || p.kind === "cleave" || p.kind === "immolation") ||
        ["splash", "barrage", "bounce"].includes(st.weapon?.kind) ||
        maxPassives.some((p) => p.kind === "aura" || p.kind === "cleave" || p.kind === "immolation") ||
        ["splash", "barrage", "bounce"].includes(maxSt.weapon?.kind);
      const isHealSupport =
        (stPassives.some((p) => p.kind === "heal") || maxPassives.some((p) => p.kind === "heal")) &&
        !stPassives.some((p) => p.kind === "aura") &&
        !maxPassives.some((p) => p.kind === "aura");
      const isRangedCarry = (maxSt.range || 0) >= 350 && Math.max(effectiveMaxDps, maxStats.multiTargetDpsEst) >= 3500;
      const isHeavyTank = (maxSt.hp || 0) >= 40000 || hasMaxTankPassive;
      const hasAuraPassive = stPassives.some((p) => p.kind === "aura") || maxPassives.some((p) => p.kind === "aura");
      const isPierceCarry = (maxSt.attackType === "pierce" || st.attackType === "pierce") && Math.max(effectiveMaxDps, maxStats.multiTargetDpsEst) >= 2000;
      const isMeleeLine = (maxSt.range || 0) <= 200;
      const isLegendOrRareWild = price >= (catchRules?.legend?.minCost ?? 200) || !!w.rare;
      const stRoot = getFamilyRoot(ctx, st.id);
      const duplicateCount = defenderSnapshots.filter((d) => {
        const dRoot = getFamilyRoot(ctx, d.st.id);
        if (dRoot && stRoot && dRoot === stRoot) return true;
        const { stage: dMax } = maxStageOf(ctx, d.st.id);
        return dMax?.id === maxSt.id || d.st.species === maxSt.species || d.st.species === st.species;
      }).length;
      const duplicateOwned = duplicateCount > 0;
      const wildPatFit = patternFitBonus(maxSt, maxStats, isTankRole || isMeleeLine);
      const armorTakenVsIncoming = avgTakenAgainstIncoming(maxSt.armorType);
      const affordable = gold >= price;
      const allowLateInvestDup =
        duplicateCount < 2 &&
        wave >= 8 &&
        !emergencyMode &&
        !hasAuraPassive &&
        !isLegendOrRareWild &&
        (effectiveMaxDps >= 4000 || isHeavyTank || isHealSupport);
      const allowEarlyEmergencyDup = wave <= 3 && emergencyMode && !hasAffordableUpgrade;
      let wildVerdict = "OPSI";
      if (!affordable) {
        wildVerdict = "KURANG GOLD";
      } else if (myDefs.length === 0 && chance >= 0.7) {
        wildVerdict = "CATCH STARTER";
      } else if (duplicateOwned && qualityFocus && !tradeTarget && !isLegendOrRareWild && !allowLateInvestDup && !allowEarlyEmergencyDup) {
        wildVerdict = "TAHAN (DUPLIKAT)";
      } else if (qualityHoldActive && !tradeTarget) {
        wildVerdict = "TAHAN (QUALITY)";
      } else if (qualityFocus && hasAffordableUpgrade && !needsCoreSlot && !missingFrontline && !emergencyMode && !tradeTarget && mult < 1.5) {
        wildVerdict = "TAHAN (QUALITY)";
      } else if ((needsCoreSlot || missingFrontline) && (isTankRole || isAoeOrAura || effectiveMaxDps >= 1500 || tradeTarget) && chance >= 0.7) {
        wildVerdict = missingFrontline && isTankRole ? "CATCH TANK" : "CATCH CORE";
      } else if (emergencyMode && mult >= 1.0 && chance >= 0.7) {
        wildVerdict = "CATCH NOW";
      } else if (tradeTarget || (chance >= 0.8 && (!qualityFocus ? (myDefs.length < 4 || mult >= 1.5) : (!hasPendingUpgrade || mult >= 1.5)))) {
        wildVerdict = "CATCH NOW";
      }

      const offerSt = tradeTarget ? ctx.stages.get(tradeTarget.offerId) : null;
      const offerMax = offerSt ? maxStageOf(ctx, offerSt.id).stage : null;
      const offerPs = [...(offerSt?.passives || []), ...(offerMax?.passives || [])];
      const tradeFillsMissingRole = !!(
        tradeTarget &&
        ((heavyTankCount === 0 && ((offerMax?.hp || 0) >= 40000 || offerPs.some((p) => p.kind === "hardenedSkin" || p.kind === "reincarnate"))) ||
          (auraCount === 0 && offerPs.some((p) => p.kind === "aura")) ||
          (pierceCarryCount === 0 && (offerSt?.attackType === "pierce" || offerMax?.attackType === "pierce")) ||
          (rangedCount === 0 && aoeCount === 0 && ((offerMax?.range || 0) >= 350 || ["splash", "barrage", "bounce"].includes(offerMax?.weapon?.kind))) ||
          (healCount === 0 && offerPs.some((p) => p.kind === "heal")))
      );
      return {
        wildId: w.id,
        unitId: st.id,
        species: st.species,
        level: st.level,
        type: st.type,
        rare: !!w.rare,
        price,
        chance,
        expectedCost,
        dpsNow: effDps,
        reachableDps,
        reachableCost,
        isTankRole,
        isAoeOrAura,
        isHealSupport,
        isRangedCarry,
        isHeavyTank,
        hasAuraPassive,
        isPierceCarry,
        tradeFillsMissingRole,
        isMeleeLine,
        duplicateOwned,
        duplicateCount,
        typeMultVsIncoming: mult,
        armorTakenVsIncoming,
        patternFit: wildPatFit,
        dpsPerExpectedGold: expectedCost > 0 ? effDps / expectedCost : 0,
        maxSpecies: effectiveMaxSpecies,
        maxLevel: effectiveMaxLevel,
        maxDps: effectiveMaxDps,
        fullLineCost: effectiveFullCost,
        fullLineDpsPerGold,
        tradeTarget,
        affordable,
        wildVerdict
      };
    }).filter(Boolean).sort((a, b) => {
      if (a.affordable !== b.affordable) return a.affordable ? -1 : 1;
      const minLeg = ctx.rules?.catch?.legend?.minCost ?? 200;
      const legOwned = hasLegendOwned(ctx, snapshot, meSlot);
      const aTier = a.price >= minLeg && !legOwned ? 2 : a.rare || a.tradeTarget ? 1 : 0;
      const bTier = b.price >= minLeg && !legOwned ? 2 : b.rare || b.tradeTarget ? 1 : 0;
      if (aTier !== bTier) return bTier - aTier;
      const envScore = (w) => {
        const typeB = w.typeMultVsIncoming >= 1.5 ? 1.6 : w.typeMultVsIncoming >= 1.2 ? 1.25 : 1.0;
        const divB = lookaheadArmorMap.has("divine") && pierceCarryCount === 0 && w.isPierceCarry ? 1.65 : 1.0;
        const tankB = heavyTankCount === 0 && w.isHeavyTank ? 1.6 : 1.0;
        const auraB = auraCount === 0 && w.hasAuraPassive ? 1.55 : 1.0;
        const tradeB = w.tradeFillsMissingRole ? 1.85 : w.tradeTarget ? 1.45 : 1.0;
        return Math.max(w.dpsPerExpectedGold, w.fullLineDpsPerGold * 0.65) * (w.patternFit || 1) * typeB * divB * tankB * auraB * tradeB;
      };
      return envScore(b) - envScore(a);
    });

    // Aura positioning check
    const auraTips = [];
    for (const u of myDefs) {
      const st = ctx.stages.get(u.unitId);
      const auras = (st?.passives || []).filter((p) => p.kind === "aura" && !p.enemies);
      if (!auras.length) continue;
      const maxR = Math.max(...auras.map((a) => a.radius || 0));
      let covered = 0;
      for (const ally of myDefs) {
        if (ally.id === u.id) continue;
        const d2 = (ally.x - u.x) ** 2 + (ally.y - u.y) ** 2;
        if (d2 <= maxR * maxR) covered++;
      }
      if (myDefs.length > 2 && covered < Math.floor((myDefs.length - 1) * 0.6)) {
        auraTips.push(`${st.species} lv${st.level} aura hanya menjangkau ${covered}/${myDefs.length - 1} unit — pindahkan ke tengah formasi.`);
      }
    }

    // Build concrete Urgent Action Plan whenever emergencyMode or lives dropped
    const urgentActions = [];
    const readyTrades = trades.filter((t) => t.verdict === "TRADE SEKARANG");
    if (readyTrades.length && snapshot.phase !== "wave") {
      for (const t of readyTrades.slice(0, 2)) {
        urgentActions.push(
          `TRADE GRATIS (-t${t.slot}): Tukar ${t.giveSpecies} lv${t.giveLevel} → ${t.offerSpecies} lv${t.offerLevel} (0g · max ${Math.round(t.offerMaxDps)} DPS)!`
        );
      }
    }
    if (emergencyMode) {
      const activeCands = strictSPriority && sPriorityCandidates.length ? sPriorityCandidates : candidates;
      const bestAffUpg = activeCands.find((c) => c.affordable && c.deltaDps > 0);
      const bestCatch = wildOptions.find((w) => w.affordable);
      if (snapshot.phase === "wave") {
        if (bestCatch) {
          urgentActions.push(
            `Saat wave berjalan, upgrade terkunci — TANGKAP ${bestCatch.species} (${bestCatch.price}g, ${Math.round(bestCatch.chance * 100)}%, Mult ${bestCatch.typeMultVsIncoming.toFixed(1)}×) untuk bantu wave berikutnya!`
          );
        }
        if (bestAffUpg) {
          urgentActions.push(
            `Begitu jeda wave dimulai, langsung UPGRADE ${bestAffUpg.label} (${bestAffUpg.cost}g → +${Math.round(bestAffUpg.deltaDps)} DPS, +${bestAffUpg.deltaHp} HP).`
          );
        }
      } else {
        if (bestAffUpg) {
          urgentActions.push(
            `Langsung UPGRADE ${bestAffUpg.label} (${bestAffUpg.cost}g → +${Math.round(bestAffUpg.deltaDps)} DPS, +${bestAffUpg.deltaHp} HP).`
          );
        } else if (sellCombos[0]) {
          const sc = sellCombos[0];
          urgentActions.push(
            `Gold kurang — JUAL ${sc.sellLabel} (+${sc.sellRefund}g) lalu UPGRADE ${sc.upgradeLabel} (${sc.upgradeCost}g) untuk net +${Math.round(sc.netDpsGain)} DPS!`
          );
        } else if (bestCatch) {
          urgentActions.push(
            `TANGKAP ${bestCatch.species} (${bestCatch.price}g, ${Math.round(bestCatch.chance * 100)}%, +${Math.round(bestCatch.dpsNow)} eff DPS) untuk tambah jumlah pasukan/counter.`
          );
        }
      }
      if (pattern?.typeCounters?.[0] && pattern.typeCounters[0].avgMultiplier >= 1.25) {
        const tc = pattern.typeCounters[0];
        urgentActions.push(`Prioritaskan unit ${tc.icon} ${tc.element} (${tc.attackType}) — ${tc.avgMultiplier.toFixed(2)}× damage ke wave/musuh!`);
      }
      if (pattern?.armorCounters?.[0] && pattern.battleMargin < 1.0) {
        const ac = pattern.armorCounters[0];
        urgentActions.push(`Frontline butuh tank ber-armor ${ac.icon} ${ac.element} (${ac.armorType}, hanya ${Math.round(ac.avgTaken * 100)}% dmg masuk).`);
      }
      if (!urgentActions.length) {
        urgentActions.push(
          `Gold saat ini ${gold}g (est. akhir wave +${ecoHold.income + ecoHold.interest}g). Cek tab Pattern & Wave Report untuk lihat unit musuh yang bikin bocor.`
        );
      }
    }

    // Wave Anticipation & Role Readiness Checklist (dynamically scans W..W+5 NPC/Trainer/Boss + live Duel opponents)
    const anticipationAlerts = [];
    let upcomingDivine = null;
    let upcomingHeal = null;
    let upcomingEvasion = null;
    let upcomingHardened = null;
    let upcomingHighHp = null;
    let upcomingHeavySiege = null;
    let oppDivine = null;
    let oppHeal = null;
    let oppHardenedOrTank = null;
    let oppEvasion = null;

    const scanEnd = Math.min(50, wave + 5);
    for (let fw = wave; fw <= scanEnd; fw++) {
      for (const g of predictUpcomingWaveGroups(ctx, modeKey, fw, seed)) {
        if (!g.unitId) continue;
        const st = ctx.stages.get(g.unitId);
        if (!st) continue;
        const scale = g.scale || 1;
        const effHp = (st.hp || 0) * scale;
        const effDps = (st.dps || 0) * scale;
        const sp = st.species || st.id;
        if (!upcomingDivine && st.armorType === "divine") {
          upcomingDivine = { wave: fw, species: sp };
        }
        if (!upcomingHighHp && effHp >= 100000) {
          upcomingHighHp = { wave: fw, species: sp, hp: Math.round(effHp) };
        }
        if (!upcomingHeavySiege && (st.attackType === "siege" || effDps >= 4000) && fw >= 18) {
          upcomingHeavySiege = { wave: fw, species: sp };
        }
        for (const p of st.passives || []) {
          if (!upcomingHeal && (p.kind === "heal" || p.kind === "lifesteal")) {
            upcomingHeal = { wave: fw, species: sp, kind: p.kind };
          }
          if (!upcomingEvasion && p.kind === "evasion") {
            upcomingEvasion = { wave: fw, species: sp };
          }
          if (!upcomingHardened && p.kind === "hardenedSkin") {
            upcomingHardened = { wave: fw, species: sp };
          }
        }
      }
    }

    if (isSurvival) {
      if (upcomingDivine && pierceCarryCount === 0) {
        anticipationAlerts.push(`Antisipasi W${upcomingDivine.wave} ${upcomingDivine.species} (Divine): Belum ada Pierce DPS (2× ke Divine) — cari Magnemite/Lanturn/Elekid/Raikou.`);
      }
      const tankThreat = upcomingHeavySiege || upcomingHighHp || upcomingHardened;
      if (tankThreat && heavyTankCount === 0 && wave >= 14) {
        anticipationAlerts.push(`Antisipasi W${tankThreat.wave} ${tankThreat.species}: Belum ada Heavy Tank (≥40k HP / HardenedSkin, mis. Aerodactyl/Lanturn/Venusaur) — melee tipis mudah tumbang.`);
      }
      const burstThreat = upcomingHighHp || upcomingHardened;
      if (burstThreat && rangedCount === 0 && aoeCount === 0) {
        anticipationAlerts.push(`Antisipasi W${burstThreat.wave} ${burstThreat.species} (${burstThreat.hp ? `${Math.round(burstThreat.hp / 1000)}k HP` : "HardenedSkin"}): Butuh Ranged/AoE + Magic/Hero burst agar tidak macet di frontline.`);
      }
      if (upcomingHeal && auraCount === 0 && wave >= 14) {
        anticipationAlerts.push(`Antisipasi W${upcomingHeal.wave} ${upcomingHeal.species} (${upcomingHeal.kind}): Belum ada Aura (Houndoom/Lanturn/Entei/Suicune/Raikou/Machamp) untuk mendongkrak DPS tim.`);
      }
      if (upcomingHeal && healCount === 0 && wave >= 25) {
        anticipationAlerts.push(`Antisipasi W${upcomingHeal.wave} ${upcomingHeal.species}: Pertimbangkan Blissey (Heal) atau Tank Lifesteal agar frontline bertahan.`);
      }
      if (upcomingEvasion && aoeCount === 0 && auraCount === 0 && wave >= 14) {
        anticipationAlerts.push(`Antisipasi W${upcomingEvasion.wave} ${upcomingEvasion.species} (Evasion): Siapkan AoE/Aura agar damage tim tetap stabil.`);
      }
    } else {
      // Duel (Random & Sequence): scan all active opponents in lobby so we prepare counters BEFORE pairing
      const oppPlayers = snapshot.players || [];
      const activeOppSet = new Set(
        oppPlayers
          .map((p, idx) => (idx !== meSlot && p && !p.closed && !p.eliminated ? idx : -1))
          .filter((idx) => idx >= 0)
      );
      for (const u of snapshot.units || []) {
        if (!activeOppSet.has(u.player) || u.side !== "defender") continue;
        const st = ctx.stages.get(u.unitId);
        if (!st) continue;
        const seqInfo = sequenceNextMap.get(u.player);
        const pTag =
          playerAttacksSlot(oppPlayers[u.player], meSlot)
            ? `Lawan P${u.player + 1} (Sekarang)`
            : seqInfo
              ? `Rotasi W+${seqInfo.step} P${u.player + 1}`
              : `Lobby P${u.player + 1}`;
        const sp = st.species || st.id;
        if (!oppDivine && st.armorType === "divine") {
          oppDivine = { tag: pTag, species: sp };
        }
        const ps = st.passives || [];
        if (!oppHardenedOrTank && ((st.hp || 0) >= 40000 || ps.some((p) => p.kind === "hardenedSkin"))) {
          oppHardenedOrTank = { tag: pTag, species: sp, hp: Math.round(st.hp || 0) };
        }
        for (const p of ps) {
          if (!oppHeal && (p.kind === "heal" || p.kind === "lifesteal")) {
            oppHeal = { tag: pTag, species: sp, kind: p.kind };
          }
          if (!oppEvasion && p.kind === "evasion") {
            oppEvasion = { tag: pTag, species: sp };
          }
        }
      }

      const duelDivine = oppDivine || upcomingDivine;
      if (duelDivine && pierceCarryCount === 0) {
        const src = duelDivine.tag ? `${duelDivine.tag}: ${duelDivine.species}` : `W${duelDivine.wave} ${duelDivine.species}`;
        anticipationAlerts.push(`Antisipasi ${src} (Divine): Belum ada Pierce DPS (2× ke Divine) — cari Magnemite/Lanturn/Elekid/Raikou.`);
      }
      const duelTank = oppHardenedOrTank || upcomingHighHp || upcomingHardened;
      if (duelTank && rangedCount === 0 && aoeCount === 0) {
        const src = duelTank.tag ? `${duelTank.tag}: ${duelTank.species}` : `W${duelTank.wave} ${duelTank.species}`;
        anticipationAlerts.push(`Antisipasi ${src}: Lawan punya frontline tebal — butuh Ranged/AoE + Magic/Hero burst agar tidak macet.`);
      }
      const duelHeal = oppHeal || upcomingHeal;
      if (duelHeal && auraCount === 0 && wave >= 8) {
        const src = duelHeal.tag ? `${duelHeal.tag}: ${duelHeal.species}` : `W${duelHeal.wave} ${duelHeal.species}`;
        anticipationAlerts.push(`Antisipasi ${src} (${duelHeal.kind}): Belum ada Aura untuk burst melewati heal/regen lawan.`);
      }
      if (oppEvasion && aoeCount === 0 && auraCount === 0 && wave >= 8) {
        anticipationAlerts.push(`Antisipasi ${oppEvasion.tag}: ${oppEvasion.species} (Evasion) — siapkan AoE/Aura agar damage tetap masuk.`);
      }
      if (wave >= 22 && wave <= 35 && auraCount === 0) {
        anticipationAlerts.push("Antisipasi Duel W30+ (Trainer Waves lv80–100): Belum ada Aura tim — kumpulkan pasukan di sekitar Aura.");
      }
      if (heavyTankCount === 0 && wave >= 12) {
        anticipationAlerts.push("Duel Mid-Late: Belum ada Tank ≥40k HP / HardenedSkin untuk menahan burst lawan.");
      }
    }
    if (meleeCount >= 5 && rangedCount <= 1) {
      anticipationAlerts.push(`Pasukan terlalu padat di melee (${meleeCount} melee vs ${rangedCount} ranged) — tambah Ranged/AoE ≥350 range agar tidak macet.`);
    }
    if (readyTrades.length > 0) {
      anticipationAlerts.unshift(`Ada ${readyTrades.length} Trade GRATIS siap pakai (-t${readyTrades[0].slot}: ${readyTrades[0].giveSpecies} → ${readyTrades[0].offerSpecies} lv${readyTrades[0].offerLevel})!`);
    }
    const scanItems = [];
    if (upcomingDivine) scanItems.push(`W${upcomingDivine.wave} ${upcomingDivine.species} (Divine)`);
    if (upcomingHighHp) scanItems.push(`W${upcomingHighHp.wave} ${upcomingHighHp.species} (${Math.round(upcomingHighHp.hp / 1000)}k HP)`);
    if (upcomingHeal) scanItems.push(`W${upcomingHeal.wave} ${upcomingHeal.species} (${upcomingHeal.kind})`);
    if (upcomingEvasion) scanItems.push(`W${upcomingEvasion.wave} ${upcomingEvasion.species} (Evasion)`);
    if (oppDivine) scanItems.push(`${oppDivine.tag}: ${oppDivine.species} (Divine)`);
    if (oppHardenedOrTank) scanItems.push(`${oppHardenedOrTank.tag}: ${oppHardenedOrTank.species} (Tank)`);
    if (oppHeal) scanItems.push(`${oppHeal.tag}: ${oppHeal.species} (${oppHeal.kind})`);
    if (!scanItems.length) {
      const nextPreview = (pattern?.incomingSummary?.speciesList || []).slice(0, 2);
      if (nextPreview.length) {
        scanItems.push(`W${pattern?.waveNumber || wave}: ${nextPreview.join(", ")}`);
      }
    }
    const imminentPierce =
      pierceCarryCount === 0 &&
      ((upcomingDivine && upcomingDivine.wave - wave <= 3) || !!oppDivine);
    const imminentTank =
      heavyTankCount === 0 &&
      ((upcomingHighHp && upcomingHighHp.wave - wave <= 3) ||
        (upcomingHeavySiege && upcomingHeavySiege.wave - wave <= 3) ||
        (upcomingHardened && upcomingHardened.wave - wave <= 3) ||
        !!oppHardenedOrTank);
    const imminentAura =
      auraCount === 0 &&
      ((upcomingHeal && upcomingHeal.wave - wave <= 3) ||
        (upcomingEvasion && upcomingEvasion.wave - wave <= 3) ||
        !!oppHeal ||
        !!oppEvasion);
    const imminentRangedAoe =
      rangedCount === 0 &&
      aoeCount === 0 &&
      ((upcomingHighHp && upcomingHighHp.wave - wave <= 3) ||
        (upcomingHardened && upcomingHardened.wave - wave <= 3) ||
        !!oppHardenedOrTank);
    const imminentHeal =
      healCount === 0 &&
      wave >= 25 &&
      ((upcomingHeal && upcomingHeal.wave - wave <= 3) || !!oppHeal);
    const urgentKnowledgeNeeds = {
      pierce: imminentPierce,
      tank: imminentTank,
      aura: imminentAura,
      rangedAoe: imminentRangedAoe,
      heal: imminentHeal,
      hasImminentNeed: imminentPierce || imminentTank || imminentAura || imminentRangedAoe || imminentHeal
    };

    const waveAnticipation = {
      checklist: [
        { label: "Tank ≥40k", ok: heavyTankCount > 0 },
        { label: "Aura", ok: auraCount > 0 },
        { label: "Ranged/AoE", ok: rangedCount > 0 || aoeCount > 0 },
        { label: "Pierce (Divine)", ok: pierceCarryCount > 0 },
        { label: "Healer", ok: healCount > 0 }
      ],
      scanSummary: scanItems.slice(0, 3).join(" · ") || (isSurvival && seed == null ? "Seed belum terbaca (wave random belum terprediksi)" : `Aman untuk W${wave}..W${Math.min(50, wave + 5)}`),
      alerts: anticipationAlerts.slice(0, 3)
    };

    return {
      gold,
      wave,
      ecoHold,
      pattern,
      trades,
      qualityFocus,
      qualityHoldActive,
      needsCoreSlot,
      missingFrontline,
      targetCoreCount,
      frontlineCount,
      meleeCount,
      rangedCount,
      heavyTankCount,
      auraCount,
      healCount,
      pierceCarryCount,
      aoeCount,
      lookaheadDivine: lookaheadArmorMap.has("divine") || !!upcomingDivine || !!oppDivine,
      lookaheadHeal: lookaheadPassives.has("heal") || lookaheadPassives.has("lifesteal") || !!upcomingHeal || !!oppHeal,
      lookaheadEvasion: lookaheadPassives.has("evasion") || !!upcomingEvasion || !!oppEvasion,
      lookaheadHardened: lookaheadPassives.has("hardenedSkin") || !!upcomingHardened || !!oppHardenedOrTank,
      safeMarginTarget,
      recentLeakWaves,
      urgentKnowledgeNeeds,
      waveAnticipation,
      hasPendingUpgrade,
      hasAffordableUpgrade,
      defenderCount: myDefs.length,
      ownedTypeCounts: defenderSnapshots.reduce((acc, d) => {
        const t = d.st.type;
        if (t) acc[t] = (acc[t] || 0) + 1;
        return acc;
      }, {}),
      emergencyMode,
      emergencyReasons,
      modeState,
      urgentActions,
      sellCombos,
      candidates,
      sPriorityCandidates,
      skippedFillerCandidates,
      squadPrioritySummary: [...squadPriorityMap.entries()].map(([unitId, info]) => {
        const d = defenderSnapshots.find((x) => x.u.id === unitId);
        return {
          unitId,
          species: d?.st?.species || "",
          level: d?.st?.level || 1,
          pointValue: d?.st?.pointValue || 0,
          ...info
        };
      }),
      strictSPriority,
      goldLock,
      pokeballInfo,
      wildOptions,
      sellCandidates,
      maxTeamValue,
      auraTips
    };
  }

  function inspectPlayers(ctx, snapshot, meSlot, modeKey, playerNames = []) {
    const me = snapshot.players?.[meSlot];
    const results = [];
    for (let i = 0; i < (snapshot.players?.length || 0); i++) {
      const p = snapshot.players[i];
      if (!p || p.closed) continue;
      const defs = (snapshot.units || []).filter((u) => u.player === i && u.side === "defender");
      const summary = computeArmySummary(ctx, defs.map((u) => ({ ...u, alive: true })));
      const eco = calcWaveEndGold(
        ctx.rules,
        modeKey,
        p.income ?? 0,
        Math.max(1, snapshot.wave + (snapshot.phase === "countdown" ? 1 : 0)),
        p.gold || 0
      );
      results.push({
        slot: i,
        name: playerNames[i] || `P${i + 1}`,
        isMe: i === meSlot,
        lives: p.lives,
        gold: p.gold,
        pendingCount: (p.pending || []).length,
        wildCount: (p.wild || []).length,
        finders: p.finders || [],
        eliminated: !!p.eliminated,
        outWave: p.outWave,
        attacks: Array.isArray(p.attacks) ? p.attacks[0] ?? null : p.attacks,
        attackedBy: p.attackedBy || [],
        attacksMe: playerAttacksSlot(p, meSlot) || (me?.attackedBy || []).includes(i),
        iAttack: playerAttacksSlot(me, i),
        estNextIncome: eco.income,
        estNextInterest: eco.interest,
        summary
      });
    }
    return results;
  }

  function hasLegendOwned(ctx, snapshot, meSlot) {
    const me = snapshot.players?.[meSlot];
    const maxFood = ctx.rules?.catch?.legend?.maxFoodUsed ?? 0;
    let foodUsed = 0;
    for (const u of snapshot.units || []) {
      if (u.player !== meSlot || u.side !== "defender") continue;
      const st = ctx.stages.get(u.unitId);
      if (st && (st.food || 0) > 0) {
        foodUsed += st.food;
      }
    }
    for (const w of me?.pending || []) {
      const st = ctx.stages.get(w.unitId);
      if (st && (st.food || 0) > 0) {
        foodUsed += st.food;
      }
    }
    return foodUsed > maxFood;
  }

  function planLast5sAutomation(ctx, snapshot, meSlot, modeKey, incomeSetting, waveTracker, opts = {}) {
    const autoUpgrade = !!opts.autoUpgrade;
    const autoCatch = !!opts.autoCatch;
    const autoTrade = !!opts.autoTrade;
    const autoPosition = !!opts.autoPosition;
    const autoSell = !!opts.autoSell;
    const minGoldReserve = Math.max(0, Number(opts.minGoldReserve) || 0);
    const catchesAlreadySent = Math.max(0, Number(opts.catchesAlreadySent) || 0);
    const sellsAlreadySent = Math.max(0, Number(opts.sellsAlreadySent) || 0);
    const skipUnitIds = opts.skipUnitIds || new Set();
    const skipWildIds = opts.skipWildIds || new Set();
    const skipTradeSlots = opts.skipTradeSlots || new Set();
    const skipMoveIds = opts.skipMoveIds || new Set();
    const skipSellIds = opts.skipSellIds || new Set();
    const recentUnitIds = opts.recentUnitIds || new Set();

    if (!autoUpgrade && !autoCatch && !autoTrade && !autoPosition && !autoSell) {
      return { shouldRun: false, commands: [], reason: "Auto Upgrade, Catch, Trade, Posisi & Sell OFF" };
    }
    if (!snapshot || snapshot.phase !== "countdown") {
      return { shouldRun: false, commands: [], reason: "Menunggu fase jeda (countdown)" };
    }
    const secLeft = Number(snapshot.secondsLeft || 0);
    const curWaveNum = Math.max(1, (snapshot.wave || 0) + (snapshot.phase === "countdown" ? 1 : 0));
    const spd = Number(opts.speed || snapshot.speed || 1);
    const isSurv = String(modeKey || "").startsWith("survival");
    const execCutoff = curWaveNum <= 1 ? 999 : isSurv ? 4.8 : spd >= 3 ? 4.8 : 2.5;
    const isPreCheckWindow = curWaveNum > 1 && secLeft >= execCutoff && secLeft <= 6.5;
    if (secLeft > Math.max(6.5, execCutoff) || secLeft <= 0.1) {
      return {
        shouldRun: false,
        commands: [],
        reason: `Menunggu detik ke-6 / <${execCutoff}s (sisa ${secLeft.toFixed(1)}s)`
      };
    }

    const me = snapshot.players?.[meSlot];
    if (!me || me.eliminated || me.closed) {
      return { shouldRun: false, commands: [], reason: "Player tidak aktif" };
    }

    const analysis = analyzeUpgrades(ctx, snapshot, meSlot, modeKey, incomeSetting, waveTracker, opts.seed ?? null, {
      qualityFocus: opts.qualityFocus !== false,
      strictSPriority: opts.strictSPriority !== false,
      aiAutoPin: opts.aiAutoPin !== false,
      manualPinnedIds: opts.manualPinnedIds,
      manualSkipIds: opts.manualSkipIds,
      aiPinnedIds: opts.aiPinnedIds,
      aiSkipIds: opts.aiSkipIds,
      aiGoldLockTarget: opts.aiGoldLockTarget
    });
    if (!analysis) return { shouldRun: false, commands: [], reason: "Data match belum siap" };

    const qualityFocus = opts.qualityFocus !== false;
    const strictSPriority = opts.strictSPriority !== false;
    const { pattern, ecoHold, goldLock } = analysis;
    const needDefense = analysis.emergencyMode;
      const wildList = Array.isArray(analysis.wildOptions) ? analysis.wildOptions : [];
      const hasSnipeLegendInWild = wildList.some((w) => w.isLegend && w.canAfford && w.verdict !== "SKIP");
      const hasTradeFeederInWild = wildList.some((w) => w.tradeTarget && w.canAfford);
      const snipeReserveGold = hasSnipeLegendInWild ? (ctx.rules?.catch?.legend?.minCost ?? 200) : hasTradeFeederInWild ? 30 : 0;
      const effectiveReserve = Math.max(
        minGoldReserve,
        !needDefense ? Number(goldLock?.aiGoldLockTarget || 0) : 0,
        snipeReserveGold
      );
      const pendingGoldSpent = Math.max(0, Number(opts.pendingGoldSpent) || 0);
      let availableGold = Math.max(0, (me.gold || 0) - pendingGoldSpent - effectiveReserve);

    // Current interest slack: max gold spendable without dropping interest bracket
    const pct = ecoHold.percent || 0;
    const currentAfterInc = ecoHold.afterIncome || 0;
    const currentInterest = ecoHold.interest || 0;
    let interestFloor = 0;
    if (pct > 0 && currentInterest > 0) {
      // Smallest total (gold + pay) that still yields currentInterest
      const minAfterIncForBracket = Math.ceil((currentInterest * 100) / pct);
      interestFloor = Math.max(0, minAfterIncForBracket - ecoHold.income);
    }

    let legendBlocked = hasLegendOwned(ctx, snapshot, meSlot);
    const minLegendCost = ctx.rules?.catch?.legend?.minCost ?? 200;

    // Unified scored pool combining Trade (0g), Positioning (0g), Upgrade & Catch candidates
    const commands = [];
    if (autoTrade) {
      for (const t of analysis.trades || []) {
        if (t.verdict !== "TRADE SEKARANG" || skipTradeSlots.has(t.slot)) continue;
        commands.push({
          type: "trade",
          player: meSlot,
          slot: t.slot,
          cost: 0,
          label: `Trade -t${t.slot}: ${t.giveSpecies} → ${t.offerSpecies} lv${t.offerLevel}`
        });
      }
    }
    if (autoPosition) {
      const form = planFormation(ctx, snapshot, meSlot, { occupiedIds: skipMoveIds, pattern, formationPreset: opts.formationPreset });
      for (const mv of form.moves) {
        if (skipMoveIds.has(mv.unit)) continue;
        commands.push({
          type: "moveUnit",
          player: meSlot,
          unit: mv.unit,
          x: mv.x,
          y: mv.y,
          cost: 0,
          label: `Posisi ${mv.species} (${mv.role})`
        });
      }
    }

    const soldUnitIds = new Set();
    if (autoSell && sellsAlreadySent < 2 && analysis.defenderCount >= 2 && (analysis.sellCandidates || []).length) {
      const topBlockedUpg = analysis.candidates.find(
        (c) => (!strictSPriority || c.sTier === "S") && !c.affordable && c.deltaDps > 0 && !skipUnitIds.has(c.unitId)
      );
      const junkFloor = Math.max(8, (analysis.targetCoreCount || 4) + 1);
      for (const sc of analysis.sellCandidates) {
        if (sellsAlreadySent + soldUnitIds.size >= 2) break;
        if (skipSellIds.has(sc.unitId) || soldUnitIds.has(sc.unitId)) continue;
        // NEVER sell freshly caught/spawned/upgraded units in current/recent wave (prevents 15% gold-burn catch->sell loop)
        if (recentUnitIds.has(sc.unitId)) continue;
        const unlocksTopUpgrade =
          topBlockedUpg &&
          availableGold + sc.sellRefund >= topBlockedUpg.cost &&
          (analysis.emergencyMode ? topBlockedUpg.deltaDps > sc.patternDps * 2.0 : sc.pointValue <= 80 && sc.level <= 15 && topBlockedUpg.deltaDps > sc.patternDps * 1.5);
        const isLateJunk =
          analysis.wave >= 12 &&
          analysis.defenderCount - soldUnitIds.size > junkFloor &&
          sc.pointValue <= 100 &&
          sc.level <= 20 &&
          sc.dpsShare < 0.025;
        if (!unlocksTopUpgrade && !isLateJunk) continue;
        if (isLateJunk && !unlocksTopUpgrade && sellsAlreadySent + soldUnitIds.size >= 1) continue;
        soldUnitIds.add(sc.unitId);
        availableGold += sc.sellRefund;
        commands.push({
          type: "sell",
          player: meSlot,
          unit: sc.unitId,
          cost: -sc.sellRefund,
          label: `Sell ${sc.species} lv${sc.level} (+${sc.sellRefund}g)`
        });
        if (unlocksTopUpgrade && availableGold >= topBlockedUpg.cost) break;
      }
    }

    const passiveCounterMult = (stageId) => {
      const { stage: mx } = maxStageOf(ctx, stageId);
      const st = mx || ctx.stages.get(stageId);
      if (!st) return 1.0;
      const ps = st.passives || [];
      const cs = unitCombatStats(ctx, st);
      let m = 1.0;
      if (analysis.lookaheadEvasion) {
        const hasAntiEv =
          ps.some((p) => p.kind === "trueStrike" || p.kind === "bash" || p.kind === "immolation" || p.kind === "pulse") ||
          ["splash", "barrage", "bounce"].includes(st.weapon?.kind);
        if (hasAntiEv) m *= 1.35;
      }
      if (analysis.lookaheadHardened) {
        const isBurst =
          (cs?.avgHitWithCrit || 0) >= 380 ||
          st.attackType === "spells" ||
          st.attackType === "hero" ||
          st.attackType === "chaos";
        const isTinyFast =
          (st.cooldown || 1) <= 0.4 &&
          (cs?.avgHitWithCrit || 0) < 150 &&
          st.attackType !== "spells" &&
          st.attackType !== "hero" &&
          !ps.some((p) => p.kind === "immolation");
        if (isBurst) m *= 1.35;
        else if (isTinyFast) m *= 0.75;
      }
      return m;
    };

    const pool = [];
    const estClearBase = pattern?.estClearTimeSec ?? 0;
    const estSurviveBase = pattern?.estSurviveTimeSec ?? Infinity;
    const frontlineFragile =
      Number.isFinite(estSurviveBase) &&
      (estSurviveBase < Math.max(12, estClearBase * 1.5) || estSurviveBase < 18);
    const carryLevelRef =
      analysis.candidates.find((x) => x.sRole === "S-CARRY-1" || x.sRole === "S-PIN")?.fromLevel || 0;
    const tankCandRef = analysis.candidates.find((x) => x.sRole === "S-TANK");
    const tankLevelBehind = !!(tankCandRef && carryLevelRef > 0 && (tankCandRef.fromLevel || 0) + 15 <= carryLevelRef);
    const hasAffordableSPrioUpg = (analysis.sPriorityCandidates || []).some(
      (c) => c.affordable && !skipUnitIds.has(c.unitId) && !soldUnitIds.has(c.unitId)
    );
    if (autoUpgrade) {
      for (const c of analysis.candidates) {
        if (skipUnitIds.has(c.unitId) || soldUnitIds.has(c.unitId)) continue;
        if (c.deltaDps <= 0 && c.deltaHp <= 0) continue;
        // Super Ketat S-PRIORITAS: skip B/C filler units, EXCEPT during DARURAT when S-Tier upgrades are unaffordable (even in Duel 40 lives!)
        const emergencyFillerFallback =
          needDefense &&
          !hasAffordableSPrioUpg &&
          (me.lives <= 12 || c.typeMultVsIncoming >= 1.0 || (c.maxLineDps || 0) >= 2400);
        if (strictSPriority && c.sTier === "SKIP" && !emergencyFillerFallback) continue;
        if (!needDefense && strictSPriority && c.verdict === "GOLD LOCK") continue;
        const typeBoost = c.typeMultVsIncoming >= 1.5 ? 1.35 : c.typeMultVsIncoming >= 1.2 ? 1.15 : 1.0;
        const reliability = 1.0;
        const tankEhpRoi =
          c.sRole === "S-TANK" && (frontlineFragile || tankLevelBehind || needDefense)
            ? ((c.deltaEhp || 0) / Math.max(1, c.cost)) * 0.035
            : 0;
        const roi = (c.effectiveDpsPerGold ?? c.dpsPerGold) + tankEhpRoi;
        const sRoleBoost =
          c.sRole === "S-PIN" ? 2.8 :
          c.sRole === "S-TRADE" ? 2.5 :
          c.sRole === "S-CARRY-1" ? 2.3 :
          c.sRole === "S-AI-PIN" ? 1.9 :
          c.sRole === "S-CARRY-2" ? 1.65 :
          c.sRole === "S-TANK" ? (frontlineFragile ? 2.6 : tankLevelBehind ? 2.0 : 1.45) :
          c.sRole === "S-HEAL" ? (modeKey === "survivalOld" && analysis.wave >= 18 ? 1.65 : 1.25) :
          c.sRole === "S-AURA" ? 1.35 : 1.0;
        const valMult = qualityFocus && analysis.defenderCount >= 1 ? 1 + Math.min(2.2, (c.fromValue || 0) / 300) : 1.0;
        const lvlMult = qualityFocus ? ((c.fromLevel || 0) >= 40 ? 1.35 : (c.fromLevel || 0) >= 25 ? 1.15 : 1.0) : 1.0;
        const score = Math.max(0.01, roi) * typeBoost * reliability * sRoleBoost * valMult * lvlMult * passiveCounterMult(c.toId) * (c.tradeTarget ? 1.25 : 1);
        pool.push({
          kind: "upgrade",
          id: c.unitId,
          toId: c.toId,
          sRole: c.sRole,
          sBadge: c.sBadge,
          cost: c.cost,
          fromValue: c.fromValue || 0,
          maxLineDps: c.maxLineDps || 0,
          deltaDps: c.deltaDps,
          deltaEhp: c.deltaEhp || 0,
          dpsPerGold: roi,
          typeMult: c.typeMultVsIncoming,
          chance: 1,
          isLegend: false,
          score,
          label: `Upgrade [${c.sBadge}] ${c.label}${c.tradeTarget ? ` (→ ${c.tradeTarget.offerLabel})` : ""}`
        });
      }
    }

    if (autoCatch && soldUnitIds.size === 0) {
      // Across ALL waves when Quality > Qty is ON: hold spam catches once core role count is met & existing units still have upgrades,
      // but NEVER solo-suicide when needsCoreSlot or missingFrontline (e.g. a lone ranged carry at Wave 4-12 with no tank).
      const bestPendingUpg =
        analysis.candidates.find(
          (c) => (!strictSPriority || c.sTier === "S") && c.deltaDps > 0 && !skipUnitIds.has(c.unitId)
        ) || null;
      const earlySurvNeedDefense = modeKey.startsWith("survival") && analysis.wave <= 7 && needDefense && !analysis.hasAffordableUpgrade;
      const bestReachableSoon =
        bestPendingUpg &&
        bestPendingUpg.cost <= availableGold + ecoHold.income + ecoHold.interest + (analysis.wave <= (modeKey.startsWith("survival") ? 7 : 4) ? 0 : 250);
      const needRoleFill = !!(analysis.needsCoreSlot || analysis.missingFrontline);
      const holdCatchForQuality =
        qualityFocus &&
        analysis.defenderCount >= 1 &&
        !(analysis.wave <= 4 && !analysis.hasAffordableUpgrade) &&
        !earlySurvNeedDefense &&
        !(analysis.wave <= 1 && analysis.defenderCount < 2 && !analysis.hasAffordableUpgrade) &&
        !needRoleFill &&
        analysis.hasPendingUpgrade &&
        (!needDefense || analysis.hasAffordableUpgrade || bestReachableSoon);

      const urgentK = analysis.urgentKnowledgeNeeds || {};
      for (const w of analysis.wildOptions) {
        if (skipWildIds.has(w.wildId)) continue;
        const wMatchesUrgent =
          (urgentK.pierce && w.isPierceCarry) ||
          (urgentK.tank && (w.isHeavyTank || w.isTankRole)) ||
          (urgentK.aura && w.hasAuraPassive) ||
          (urgentK.rangedAoe && (w.isRangedCarry || w.isAoeOrAura)) ||
          (urgentK.heal && w.isHealSupport) ||
          w.tradeFillsMissingRole;
        const isLegendOrRare = w.price >= minLegendCost || !!w.rare;
        if (holdCatchForQuality && !w.tradeTarget && !wMatchesUrgent && !isLegendOrRare && (w.maxValue || 0) < 5000) {
          continue;
        }
        // Avoid DARURAT poverty trap: at wave >= 4 with >= 3 defenders, never burn scarce gold on a weak lv1 (<80 reachable DPS) non-trade wild
        if (
          qualityFocus &&
          needDefense &&
          analysis.wave >= 4 &&
          analysis.defenderCount >= 3 &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          (w.reachableDps || w.dpsNow) < 80
        ) {
          continue;
        }
        // Even when filling a needed core role/tank slot, refuse weak low-ceiling junk (<1500 maxDps with no tank/AoE/trade)
        if (
          qualityFocus &&
          analysis.defenderCount >= 1 &&
          needRoleFill &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          !w.isTankRole &&
          !w.isAoeOrAura &&
          (w.maxDps || 0) < 1500
        ) {
          continue;
        }
        // Block duplicate non-trade/non-aura/non-legend wilds, EXCEPT:
        // (1) Early W1-W3 DARURAT with no affordable upgrade, or
        // (2) Late-game investment (W8+, !needDefense) on high-ceiling >= 4000 DPS / HeavyTank / Heal (never duplicate Aura/Rotom or low-ceiling junk)
        const allowLateInvestDup =
          (w.duplicateCount || 0) < 2 &&
          analysis.wave >= 8 &&
          !needDefense &&
          !w.hasAuraPassive &&
          !isLegendOrRare &&
          ((w.maxDps || 0) >= 4000 || w.isHeavyTank || w.isHealSupport);
        const allowEarlyEmergencyDup =
          analysis.wave <= 3 && needDefense && !analysis.hasAffordableUpgrade;
        if (
          qualityFocus &&
          analysis.defenderCount >= 1 &&
          w.duplicateOwned &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          !allowLateInvestDup &&
          !allowEarlyEmergencyDup &&
          !(w.hasAuraPassive && (analysis.auraCount || 0) === 0)
        ) {
          continue;
        }
        // Late-game (W25+): refuse catching low-ceiling (<3500 maxDps) filler like Zubat/Spoink unless Trade/Rare/Legend/HeavyTank/Aura/Heal/needed Pierce
        if (
          qualityFocus &&
          analysis.wave >= 25 &&
          analysis.defenderCount >= 3 &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          !w.isHeavyTank &&
          !(w.hasAuraPassive && (analysis.auraCount || 0) === 0) &&
          !w.isHealSupport &&
          !(urgentK.pierce && w.isPierceCarry) &&
          (w.maxDps || 0) < 3500
        ) {
          continue;
        }
        if (
          qualityFocus &&
          analysis.wave >= 5 &&
          analysis.defenderCount >= 1 &&
          !needRoleFill &&
          analysis.hasPendingUpgrade &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          (w.reachableDps || w.dpsNow) < Math.max(85, (bestPendingUpg?.deltaDps || 0) * 0.35)
        ) {
          continue;
        }
        if (
          qualityFocus &&
          analysis.defenderCount >= 1 &&
          !needRoleFill &&
          analysis.hasAffordableUpgrade &&
          !w.tradeTarget &&
          !isLegendOrRare &&
          w.typeMultVsIncoming < 1.5 &&
          !needDefense
        ) {
          continue;
        }
        const isLegend = w.price >= minLegendCost;
        const typeBoost = w.typeMultVsIncoming >= 1.5 ? 1.35 : w.typeMultVsIncoming >= 1.2 ? 1.15 : 1.0;
        const reachRoi = (w.reachableDps || w.dpsNow) / Math.max(1, (w.reachableCost || w.price) / Math.max(0.1, w.chance));
        const baseRoi =
          analysis.defenderCount === 0 || analysis.wave <= 3
            ? (availableGold >= 35 ? reachRoi * 0.55 + w.fullLineDpsPerGold * 0.45 : reachRoi * 0.8 + w.fullLineDpsPerGold * 0.2)
            : needDefense || needRoleFill
              ? w.fullLineDpsPerGold * 0.45 + reachRoi * 0.35 + w.dpsPerExpectedGold * 0.25
              : w.fullLineDpsPerGold * 0.6 + reachRoi * 0.25 + w.dpsPerExpectedGold * 0.2;
        const starterViabilityMult =
          analysis.defenderCount === 0 && !w.tradeTarget
            ? ((w.reachableDps || w.dpsNow) >= 80 ? 1.5 : (w.reachableDps || w.dpsNow) < 35 ? 0.3 : 1.0)
            : 1.0;
        const earlyCoreCeilingMult =
          analysis.wave <= 5 && availableGold >= w.price + 10 && (w.maxDps >= 3500 || w.isAoeOrAura || w.isTankRole)
            ? 1.35
            : 1.0;
        const ownedOfType = analysis.ownedTypeCounts?.[w.type] || 0;
        const varietyMult =
          analysis.defenderCount >= 1 && !w.tradeTarget && !isLegend
            ? (ownedOfType === 0 ? (w.typeMultVsIncoming >= 1.5 ? 1.45 : 1.3) : ownedOfType >= 2 ? 0.68 : 1.0)
            : 1.0;
        const roleNeedMult =
          (w.patternFit || 1) *
          earlyCoreCeilingMult *
          varietyMult *
          (analysis.missingFrontline && w.isTankRole ? 1.85 : 1.0) *
          (analysis.wave >= 14 && (analysis.heavyTankCount || 0) === 0 && w.isHeavyTank ? 1.75 : 1.0) *
          (analysis.wave >= 14 && (analysis.auraCount || 0) === 0 && w.hasAuraPassive ? 1.55 : 1.0) *
          ((analysis.lookaheadDivine || (modeKey.startsWith("survival") && analysis.wave >= 20 && analysis.wave <= 34)) && (analysis.pierceCarryCount || 0) === 0 && w.isPierceCarry ? 1.45 : 1.0) *
          ((pattern?.incomingSummary?.count || 1) >= 8 && w.isAoeOrAura ? 1.35 : 1.0) *
          (analysis.wave < 12 && w.isHealSupport && !w.tradeTarget ? 0.4 : (analysis.wave >= 16 && w.isHealSupport ? 1.25 : 1.0)) *
          (analysis.meleeCount >= 4 && w.isRangedCarry ? 1.45 : 1.0) *
          (analysis.meleeCount >= 4 && analysis.rangedCount < analysis.meleeCount && w.isMeleeLine && !w.isAoeOrAura && !isLegend && !w.tradeTarget ? 0.65 : 1.0) *
          (isLegend && !legendBlocked && availableGold >= w.price ? 2.6 : 1.0) *
          (w.rare && availableGold >= w.price ? 1.85 : 1.0) *
          (w.duplicateOwned && (w.maxDps || 0) < 5000 && !w.isAoeOrAura && !isLegend && !w.tradeTarget ? 0.45 : 1.0) *
          (analysis.wave >= 10 && (w.maxDps || 0) < 3500 && !w.isAoeOrAura && !w.isTankRole && !w.tradeTarget ? 0.35 : 1.0) *
          (qualityFocus && analysis.defenderCount >= 1 && (w.maxDps || 0) < 1500 && !w.isTankRole && !w.isAoeOrAura && !w.tradeTarget ? 0.3 : 1.0);
        const reliability = needDefense || analysis.defenderCount === 0 ? 0.45 + 0.55 * w.chance : 0.75 + 0.25 * w.chance;
        const tradeBonus = w.tradeFillsMissingRole ? 2.0 : w.tradeTarget ? 1.5 : 1.0;
        const score = Math.max(0.01, baseRoi) * typeBoost * reliability * starterViabilityMult * roleNeedMult * passiveCounterMult(w.unitId) * tradeBonus;
        pool.push({
          kind: "catch",
          id: w.wildId,
          unitId: w.unitId,
          cost: w.price,
          deltaDps: w.dpsNow,
          dpsPerGold: baseRoi,
          typeMult: w.typeMultVsIncoming,
          chance: w.chance,
          isLegend,
          isRare: !!w.rare,
          isTankRole: !!w.isTankRole,
          isHeavyTank: !!w.isHeavyTank,
          isAoeOrAura: !!w.isAoeOrAura,
          hasAuraPassive: !!w.hasAuraPassive,
          isPierceCarry: !!w.isPierceCarry,
          isRangedCarry: !!w.isRangedCarry,
          isHealSupport: !!w.isHealSupport,
          tradeTarget: w.tradeTarget || null,
          tradeFillsMissingRole: !!w.tradeFillsMissingRole,
          score,
          label: `Catch ${w.species}${w.rare ? " (Rare)" : ""} (${Math.round(w.chance * 100)}%)${w.tradeTarget ? ` → ${w.tradeTarget.offerLabel}` : ""}`
        });
      }
    }

    // In DARURAT: strictly run Step 2 (Upgrades) BEFORE Step 3 (Catch) so Upgrades can reach >= 1.15x first without needless catches
    // Among catches: affordable Legend (main Pokemon) & Rare always outrank normal non-trade wilds
    pool.sort((a, b) => {
      if (needDefense && a.kind !== b.kind) return a.kind === "upgrade" ? -1 : 1;
      if (a.kind === "catch" && b.kind === "catch") {
        const aTier = a.isLegend && !legendBlocked && a.cost <= availableGold ? 2 : a.isRare && a.cost <= availableGold ? 1 : a.tradeTarget ? 1 : 0;
        const bTier = b.isLegend && !legendBlocked && b.cost <= availableGold ? 2 : b.isRare && b.cost <= availableGold ? 1 : b.tradeTarget ? 1 : 0;
        if (aTier !== bTier) return bTier - aTier;
      }
      return b.score - a.score;
    });

    const usedIds = new Set();
    let catchesQueued = 0;
    let projMyDps = pattern?.myEffectiveDpsVsIncoming || 0;
    let projTankEhp = pattern?.tankEhp || 0;
    const incomingHp = pattern?.incomingSummary?.totalHp || 0;
    const incomingDps = pattern?.incomingSummary?.totalDps || 0;
    const estSurvive = pattern?.estSurviveTimeSec ?? Infinity;
    let stillNeedDefense = needDefense;

    // Under Quality > Qty in NORMAL mode: if our primary/invested carry upgrade is slightly beyond current gold,
    // reserve gold for it instead of draining gold on paid low-tier filler upgrades ("death by a thousand cuts").
    const topCarryUpgrade = qualityFocus
      ? pool.find((p) => p.kind === "upgrade" && (p.sRole === "S-PIN" || p.sRole === "S-CARRY-1" || p.sRole === "S-TRADE")) ||
        pool.find((p) => p.kind === "upgrade" && ((p.maxLineDps || 0) >= 4500 || p.fromValue >= 500)) ||
        pool.find((p) => p.kind === "upgrade" && p.fromValue >= 200) ||
        pool.find((p) => p.kind === "upgrade" && p.cost > 0)
      : null;
    const carrySaveHorizon =
      (topCarryUpgrade?.maxLineDps || 0) >= 4500
        ? Math.max(400, (ecoHold.income + ecoHold.interest) * 2 + 200)
        : ecoHold.income + ecoHold.interest + 300;
    const savingForTopCarry =
      !stillNeedDefense &&
      topCarryUpgrade &&
      topCarryUpgrade.cost > availableGold &&
      topCarryUpgrade.cost <= availableGold + carrySaveHorizon;

    const hasReliableEmergencyCatch = pool.some((p) => p.kind === "catch" && p.chance >= 0.7 && p.cost <= availableGold);
    const needRoleFill = !!(analysis.needsCoreSlot || analysis.missingFrontline);
    const urgent = analysis.urgentKnowledgeNeeds || {};

    const safeTarget = analysis.safeMarginTarget || 1.15;
    for (const item of pool) {
      const key = `${item.kind}:${item.id}`;
      if (usedIds.has(key)) continue;
      const matchesUrgentKnowledge =
        item.kind === "catch" &&
        ((urgent.pierce && item.isPierceCarry) ||
          (urgent.tank && (item.isHeavyTank || item.isTankRole)) ||
          (urgent.aura && item.hasAuraPassive) ||
          (urgent.rangedAoe && (item.isRangedCarry || item.isAoeOrAura)) ||
          (urgent.heal && item.isHealSupport) ||
          item.tradeFillsMissingRole);
      if (
        item.kind === "catch" &&
        !needDefense &&
        !needRoleFill &&
        !urgent.hasImminentNeed &&
        (pattern?.readinessRatio ?? 1) >= safeTarget &&
        !item.isRare &&
        !item.isLegend &&
        !item.tradeTarget &&
        analysis.defenderCount >= 2
      ) {
        // Decision 3: Stop catching filler wilds once >= safeTarget ready and upcoming knowledge roles are satisfied
        continue;
      }
      if (item.kind === "catch" && needDefense && !stillNeedDefense && qualityFocus && !needRoleFill && !matchesUrgentKnowledge && analysis.hasPendingUpgrade) {
        // Step 4 stop: Step 2 upgrades already lifted survival >= 1.15x; skip emergency catch
        continue;
      }
      if (item.kind === "catch" && stillNeedDefense && hasReliableEmergencyCatch && item.chance < 0.7 && !item.isLegend && !item.isRare) {
        // Step 3 rule: in DARURAT, pick reliable >= 70% Tank/Counter instead of gambling low odds (except Legend/Rare main Pokemon)
        continue;
      }
      const earlySurvivalMultiCatch =
        modeKey.startsWith("survival") &&
        analysis.wave <= 7 &&
        stillNeedDefense &&
        !analysis.hasAffordableUpgrade &&
        analysis.defenderCount < 4;
      const maxCatchesPerTick =
        analysis.defenderCount === 0 || earlySurvivalMultiCatch
          ? 2
          : qualityFocus
            ? (modeKey === "fastDuel" && !analysis.hasPendingUpgrade && availableGold >= 600 && catchesQueued === 0 ? 2 : 1)
            : 3;
      const maxCatchesThisCountdown =
        analysis.defenderCount === 0 ? 4 : maxCatchesPerTick;
      if (item.kind === "catch" && (catchesQueued >= maxCatchesPerTick || catchesAlreadySent + catchesQueued >= maxCatchesThisCountdown)) {
        // Cap catches per countdown (2 per batch on empty W1 or early Survival W1-W7 DARURAT; up to 4 retries if defenderCount === 0 after miss)
        continue;
      }
      if (
        savingForTopCarry &&
        item.cost > 0 &&
        item !== topCarryUpgrade &&
        !(item.kind === "upgrade" && item.sRole === "S-TANK" && (frontlineFragile || tankLevelBehind || needDefense)) &&
        !matchesUrgentKnowledge &&
        !item.tradeTarget &&
        !item.isLegend &&
        !item.isRare &&
        !(item.kind === "catch" && ((analysis.wave <= 4 && !analysis.hasAffordableUpgrade) || (analysis.wave <= 1 && analysis.defenderCount < 2) || analysis.needsCoreSlot || analysis.missingFrontline) && item.cost <= 120) &&
        (item.score < topCarryUpgrade.score * 0.85 || (item.fromValue || 0) < 150 || ((item.maxLineDps || 0) < 3500 && (topCarryUpgrade.maxLineDps || 0) >= 4500))
      ) {
        continue;
      }
      if (item.isLegend && legendBlocked) continue;
      if (item.cost > availableGold) continue;

      const goldAfter = availableGold + effectiveReserve - item.cost;
      const breaksInterest = pct > 0 && goldAfter < interestFloor;
      const isPrimaryChainCarry =
        item.kind === "upgrade" && (item.sRole === "S-PIN" || item.sRole === "S-CARRY-1" || item.sRole === "S-TRADE");
      const ultraHighRoi = item.dpsPerGold >= 1.5 || item.typeMult >= 1.8 || (isPrimaryChainCarry && item.dpsPerGold >= 0.9);
      const lowInterestSpending =
        pct <= 3 && (item.kind === "upgrade" || analysis.needsCoreSlot || !analysis.hasPendingUpgrade);
      const coreRoleCatchOverride =
        item.kind === "catch" &&
        ((analysis.wave <= 1 && analysis.defenderCount < 2) ||
          (analysis.missingFrontline && item.isTankRole) ||
          (analysis.needsCoreSlot && (item.cost <= 120 || modeKey === "fastDuel")));

      const knowledgeInterestOverride =
        matchesUrgentKnowledge || (item.kind === "upgrade" && !!item.tradeTarget) || ((item.isLegend || item.isRare) && item.cost <= availableGold);
      const bankThreshold = modeKey === "survivalOld" ? (analysis.wave >= 28 ? 1200 : 2600) : 1200;
      const lifeThreshold = modeKey === "survivalOld" ? 16 : 12;
      const midLateBankSpend =
        item.kind === "upgrade" &&
        item.sRole !== "SKIP-FILLER" &&
        analysis.wave >= 12 &&
        availableGold >= item.cost + 400 &&
        (availableGold >= bankThreshold || (modeKey === "survivalOld" && analysis.wave >= 41) || (me.lives ?? 20) <= lifeThreshold);

      if (!stillNeedDefense && breaksInterest && !ultraHighRoi && !coreRoleCatchOverride && !lowInterestSpending && !knowledgeInterestOverride && !midLateBankSpend) {
        continue;
      }

      usedIds.add(key);
      availableGold -= item.cost;
      if (item.isLegend) legendBlocked = true;
      if (item.kind === "catch") catchesQueued++;

      if (item.kind === "upgrade") {
        commands.push({
          type: "upgrade",
          player: meSlot,
          unit: item.id,
          to: item.toId,
          cost: item.cost,
          label: item.label
        });
      } else {
        commands.push({
          type: "catch",
          player: meSlot,
          wild: item.id,
          cost: item.cost,
          label: item.label
        });
      }

      // Step 4 Stop: Re-estimate if newly added DPS & Tank EHP satisfy >= safeTarget safety margin so remaining interest stays intact
      projMyDps += Math.max(0, item.deltaDps * item.chance);
      if (item.deltaEhp > 0) projTankEhp += item.deltaEhp;
      const projSurvive = incomingDps > 0 && projTankEhp > 0 ? projTankEhp / incomingDps : estSurvive;
      if (stillNeedDefense && incomingHp > 0 && projMyDps > 0) {
        const newClear = incomingHp / projMyDps;
        if (projSurvive / Math.max(0.5, newClear) >= safeTarget && 120 / newClear >= safeTarget) {
          stillNeedDefense = false;
        }
      }
    }

    if (isPreCheckWindow) {
      return {
        shouldRun: false,
        commands: [],
        previewCommands: commands,
        modeState: analysis.modeState,
        needDefense,
        interestFloor,
        reason: commands.length
          ? `🔍 Cek ${secLeft.toFixed(1)}s (siap eksekusi <${execCutoff}s): ${commands.map((c) => c.label).slice(0, 2).join(" · ")}`
          : `[Cek ${secLeft.toFixed(1)}s] ${needDefense ? "Siaga DARURAT — gold/opsi belum cukup" : "Aman — tahan gold & bunga"}`
      };
    }

    return {
      shouldRun: commands.length > 0,
      commands,
      modeState: analysis.modeState,
      needDefense,
      interestFloor,
      reason: commands.length
        ? `[${analysis.modeState}] Eksekusi ${commands.length} aksi (sisa ~${secLeft.toFixed(1)}s)`
        : needDefense
          ? "[DARURAT] Pertahanan butuh power, tapi gold/opsi tidak cukup"
          : "[NORMAL] Pertahanan aman — tahan gold untuk carry & bunga"
    };
  }

  function simulateArmyVsArmy(ctx, defenders, attackers) {
    const defAuras = computeAuraModsForUnits(ctx, defenders);
    const atkAuras = computeAuraModsForUnits(ctx, attackers);
    let defDpsVsAtk = 0;
    let atkDpsVsDef = 0;

    if (defenders.length && attackers.length) {
      for (const d of defenders) {
        const st = ctx.stages.get(d.unitId);
        if (!st) continue;
        const mod = defAuras.get(d.id);
        const stats = unitCombatStats(ctx, st, mod ? { damageBonus: mod.damage, attackSpeedBonus: mod.attackSpeed } : {});
        let sMult = 0, sHit = 0, sArm = 0;
        for (const a of attackers) {
          const ast = ctx.stages.get(a.unitId);
          if (!ast) continue;
          sMult += damageMultiplier(ctx.table, st.attackType, ast.armorType);
          sHit += trueStrikeFactor(st.passives, ast.passives);
          sArm += 1 - armorReduction(ctx.table, ast.armor || 0);
        }
        const n = attackers.length;
        defDpsVsAtk += stats.singleDps * (sMult / n) * (sHit / n) * (sArm / n) + stats.burnDps;
      }

      for (const a of attackers) {
        const ast = ctx.stages.get(a.unitId);
        if (!ast) continue;
        const mod = atkAuras.get(a.id);
        const stats = unitCombatStats(ctx, ast, mod ? { damageBonus: mod.damage, attackSpeedBonus: mod.attackSpeed } : {});
        let sMult = 0, sHit = 0, sArm = 0;
        for (const d of defenders) {
          const dst = ctx.stages.get(d.unitId);
          if (!dst) continue;
          const dmod = defAuras.get(d.id);
          sMult += damageMultiplier(ctx.table, ast.attackType, dst.armorType);
          sHit += trueStrikeFactor(ast.passives, dst.passives);
          sArm += 1 - armorReduction(ctx.table, (dst.armor || 0) + (dmod?.armor || 0));
        }
        const n = defenders.length;
        atkDpsVsDef += stats.singleDps * (sMult / n) * (sHit / n) * (sArm / n) + stats.burnDps;
      }
    }

    const defHp = defenders.reduce((s, u) => s + (ctx.stages.get(u.unitId)?.hp || 0), 0);
    const atkHp = attackers.reduce((s, u) => s + (ctx.stages.get(u.unitId)?.hp || 0), 0);
    const clearSec = defDpsVsAtk > 0 ? atkHp / defDpsVsAtk : Infinity;
    const surviveSec = atkDpsVsDef > 0 ? defHp / atkDpsVsDef : Infinity;
    const margin = clearSec > 0 ? Math.min(3, surviveSec / Math.max(0.5, clearSec)) : 2;
    return { defDpsVsAtk, atkDpsVsDef, clearSec, surviveSec, margin };
  }

  function buildDuelMatchupMatrix(ctx, snapshot, meSlot, modeKey, playerNames = [], attackOrder = null) {
    if (!snapshot?.players) return [];
    const me = snapshot.players[meSlot];
    const myDefs = (snapshot.units || [])
      .filter((u) => u.player === meSlot && u.side === "defender")
      .map((u) => ({ ...u, alive: true }));

    const rows = [];
    for (let i = 0; i < snapshot.players.length; i++) {
      if (!isTeamBattleRival(snapshot, meSlot, i, attackOrder)) continue;
      const p = snapshot.players[i];
      if (!p || p.closed || p.eliminated) continue;
      const theirDefs = (snapshot.units || [])
        .filter((u) => u.player === i && u.side === "defender")
        .map((u) => ({ ...u, alive: true }));
      const sum = computeArmySummary(ctx, theirDefs);

      // 1. If they attack you (Their Army -> Your Base)
      const defendSim = simulateArmyVsArmy(ctx, myDefs, theirDefs);
      // 2. If you attack them (Your Army -> Their Base)
      const attackSim = simulateArmyVsArmy(ctx, theirDefs, myDefs);

      // Best counter attackType against their armor mix
      const armorEntries = Object.entries(sum.armorCounts);
      const counters = Object.keys(ctx.table?.multipliers || {})
        .map((atkType) => {
          let w = 0, c = 0;
          for (const [arm, cnt] of armorEntries) {
            w += damageMultiplier(ctx.table, atkType, arm) * cnt;
            c += cnt;
          }
          const elem = ctx.attackElement.get(atkType) || atkType;
          return { atkType, element: elem, icon: TYPE_ICON[elem] || "", mult: c > 0 ? w / c : 1 };
        })
        .sort((a, b) => b.mult - a.mult);

      rows.push({
        slot: i,
        name: playerNames[i] || `P${i + 1}`,
        lives: p.lives,
        gold: p.gold,
        attacks: Array.isArray(p.attacks) ? p.attacks[0] ?? null : p.attacks,
        attacksMe: playerAttacksSlot(p, meSlot) || (me?.attackedBy || []).includes(i),
        iAttack: playerAttacksSlot(me, i),
        summary: sum,
        defendMargin: defendSim.margin,
        defendClearSec: defendSim.clearSec,
        defendSurviveSec: defendSim.surviveSec,
        attackBreakMargin: attackSim.margin, // < 1 means YOUR army breaks THEM!
        bestCounter: counters[0] || null
      });
    }
    return rows.sort((a, b) => (b.attacksMe ? 1 : 0) - (a.attacksMe ? 1 : 0) || a.defendMargin - b.defendMargin);
  }

  function buildSurvivalSchedule(ctx, modeKey, fromWave = 1, count = 6, seed = null, snapshot = null) {
    const mode = ctx.rules?.modes?.[modeKey];
    if (!mode) return [];
    const out = [];
    const startW = Math.max(1, fromWave);
    const liveNextWave = snapshot?.wave !== undefined ? snapshot.wave + 1 : null;

    for (let w = startW; w < startW + count && w <= 100; w++) {
      let groups;
      if (snapshot && w === liveNextWave && Array.isArray(snapshot.nextWave) && snapshot.nextWave.length) {
        groups = snapshot.nextWave.map((g) => ({ ...g, fromWave: w, scale: 1, source: "liveNext" }));
      } else {
        groups = predictUpcomingWaveGroups(ctx, modeKey, w, seed);
      }

      let totalHp = 0;
      const armorCounts = {};
      const entries = [];

      for (const g of groups) {
        if (g.unitId && ctx.stages.has(g.unitId)) {
          const st = ctx.stages.get(g.unitId);
          const scale = g.scale || 1;
          const hpEach = Math.round(st.hp * scale);
          totalHp += hpEach * g.count;
          armorCounts[st.armorType] = (armorCounts[st.armorType] || 0) + g.count;
          entries.push({
            fromWave: g.fromWave || w,
            unitId: g.unitId,
            species: st.species,
            level: st.level,
            type: st.type,
            armorType: st.armorType,
            count: g.count,
            hpEach,
            scale
          });
        } else if (g.source === "finalCopy") {
          entries.push({
            fromWave: w,
            unitId: null,
            species: "Copy Pasukan Sendiri (×2 HP & Dmg)",
            level: 100,
            type: "Normal",
            armorType: "-",
            count: 1,
            hpEach: 0,
            scale: g.scale || 2
          });
        } else {
          const pick = g.poolPick?.[0];
          const rangeTxt = pick
            ? pick.unit
              ? ctx.stages.get(pick.unit)?.species || pick.unit
              : `Pool #${pick.from}..${pick.to}`
            : "Random Pool";
          entries.push({
            fromWave: g.fromWave || w,
            unitId: null,
            species: rangeTxt,
            level: "?",
            type: "Normal",
            armorType: "?",
            count: g.count,
            hpEach: 0,
            scale: 1
          });
        }
      }

      const armorEntries = Object.entries(armorCounts);
      const counters = Object.keys(ctx.table?.multipliers || {})
        .map((atkType) => {
          let sum = 0, cnt = 0;
          for (const [arm, c] of armorEntries) {
            sum += damageMultiplier(ctx.table, atkType, arm) * c;
            cnt += c;
          }
          const elem = ctx.attackElement.get(atkType) || atkType;
          return { atkType, element: elem, icon: TYPE_ICON[elem] || "", mult: cnt > 0 ? sum / cnt : 1 };
        })
        .sort((a, b) => b.mult - a.mult);

      out.push({
        wave: w,
        entries,
        totalCount: entries.reduce((s, e) => s + e.count, 0),
        totalHp,
        bestCounter: armorEntries.length ? counters[0] : null
      });
    }
    return out;
  }

  function getDamageMatrix(ctx) {
    const mults = ctx.table?.multipliers || {};
    const attackTypes = Object.keys(mults);
    const armorTypes = Object.keys(Object.values(mults)[0] || {});
    const rows = attackTypes.map((atk) => ({
      attackType: atk,
      element: ctx.attackElement.get(atk) || atk,
      icon: TYPE_ICON[ctx.attackElement.get(atk) || atk] || "",
      cells: armorTypes.map((arm) => ({
        armorType: arm,
        armorElement: ctx.armorElement.get(arm) || arm,
        mult: mults[atk]?.[arm] ?? 1
      }))
    }));
    return { attackTypes, armorTypes, rows };
  }

  function planFormation(ctx, snapshot, meSlot, opts = {}) {
    const myDefs = (snapshot?.units || []).filter((u) => u.player === meSlot && u.side === "defender");
    if (!myDefs.length) return { moves: [], summary: "Belum ada unit", coverageBefore: 0, coverageAfter: 0 };
    const occupiedIds = opts.occupiedIds instanceof Set ? opts.occupiedIds : null;

    // Knowledge input: incoming attack types + AoE detection (spread formation if opponent/wave has splash/bounce/cleave)
    const pat =
      opts.pattern ||
      (opts.modeKey ? analyzePattern(ctx, snapshot, meSlot, opts.modeKey, null, opts.seed ?? null) : null);
    const atkEntries = Object.entries(pat?.incomingSummary?.attackCounts || {});
    const totalAtkWeight = atkEntries.reduce((s, [, c]) => s + (Number(c) || 0), 0);
    const enemyPassives = new Set(pat?.incomingSummary?.passives || []);
    let enemyHasAoe = enemyPassives.has("cleave") || enemyPassives.has("immolation");
    if (!enemyHasAoe && Array.isArray(pat?.incomingSources)) {
      enemyHasAoe = pat.incomingSources.some((src) => ["splash", "barrage", "bounce"].includes(src?.stage?.weapon?.kind));
    }

    const avgArmorTaken = (armorType) => {
      if (!totalAtkWeight) return 1;
      let sum = 0;
      for (const [atk, cnt] of atkEntries) {
        sum += damageMultiplier(ctx.table, atk, armorType) * (Number(cnt) || 0);
      }
      return Math.max(0.25, sum / totalAtkWeight);
    };

    // Evolution family root key so identical units & same-line evolutions stand adjacent
    const familyKeyOf = (st) => getFamilyRoot(ctx, st?.id) || st?.species || st?.id || "";

    const reg = ctx.data?.regions?.[meSlot];
    let base = reg?.baseLane;
    let spawnC, endC;
    if (base && reg?.waveSpawn && reg?.laneEnd) {
      spawnC = { x: (reg.waveSpawn.minX + reg.waveSpawn.maxX) / 2, y: (reg.waveSpawn.minY + reg.waveSpawn.maxY) / 2 };
      endC = { x: (reg.laneEnd.minX + reg.laneEnd.maxX) / 2, y: (reg.laneEnd.minY + reg.laneEnd.maxY) / 2 };
    } else {
      const xs = myDefs.map((u) => u.x);
      const ys = myDefs.map((u) => u.y);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      base = { minX: cx - 600, maxX: cx + 600, minY: cy - 700, maxY: cy + 700 };
      spawnC = { x: cx, y: cy - 450 };
      endC = { x: cx, y: cy + 450 };
    }

    const dx = endC.x - spawnC.x;
    const dy = endC.y - spawnC.y;
    const len = Math.hypot(dx, dy) || 1;
    const fwd = { x: dx / len, y: dy / len };
    const lat = { x: -fwd.y, y: fwd.x };
    const midX = (base.minX + base.maxX) / 2;
    const midY = (base.minY + base.maxY) / 2;
    const baseW = Math.abs(base.maxX - base.minX);
    const halfSpan = Math.min(630, baseW * (enemyHasAoe ? 0.46 : 0.43));

    // Dynamic Duel positioning: inspect opponent defenders (next wave attackers) & live attackers on our lane
    const isDuelMode = !String(opts.modeKey || "").startsWith("survival");
    let duelTactic = { active: false, threatSide: "Tengah", latBias: 0, hint: "" };
    if (isDuelMode && Array.isArray(snapshot?.units)) {
      let wSum = 0;
      let wLat = 0;
      let aoeLatSum = 0;
      let aoeWeight = 0;

      // 1) Live attackers currently in/approaching our lane
      const liveAttackers = snapshot.units.filter(
        (u) => u.side === "attacker" && u.alive !== false && (u.player === meSlot || (u.x >= base.minX - 180 && u.x <= base.maxX + 180 && u.y >= base.minY - 500 && u.y <= base.maxY + 250))
      );
      if (liveAttackers.length > 0) {
        for (const a of liveAttackers) {
          const st = ctx.stages.get(a.unitId);
          const stats = unitCombatStats(ctx, st);
          const w = Math.max(50, (stats?.multiTargetDpsEst || 100) + (a.hp || st?.hp || 100) * 0.05);
          const latProj = ((a.x - midX) * lat.x + (a.y - midY) * lat.y) / Math.max(120, halfSpan);
          const norm = Math.max(-1, Math.min(1, latProj));
          wSum += w;
          wLat += norm * w;
          if (["splash", "barrage", "bounce"].includes(st?.weapon?.kind)) {
            aoeWeight += w;
            aoeLatSum += norm * w;
          }
        }
      } else {
        // 2) Opponent defenders during countdown (they become our incoming Duel wave)
        const oppDefs = snapshot.units.filter((u) => u.player !== meSlot && u.side === "defender" && u.alive !== false);
        for (const od of oppDefs) {
          const oppReg = ctx.data?.regions?.[od.player]?.baseLane;
          const oppMidX = oppReg ? (oppReg.minX + oppReg.maxX) / 2 : null;
          const oppHalf = oppReg ? Math.max(120, Math.abs(oppReg.maxX - oppReg.minX) * 0.42) : 450;
          if (oppMidX === null) continue;
          const st = ctx.stages.get(od.unitId);
          const stats = unitCombatStats(ctx, st);
          const w = Math.max(50, (stats?.multiTargetDpsEst || 100) + ((st?.range || 0) <= 220 ? 350 : 0));
          const norm = Math.max(-1, Math.min(1, (od.x - oppMidX) / oppHalf));
          wSum += w;
          wLat += norm * w;
          if (["splash", "barrage", "bounce"].includes(st?.weapon?.kind) || (st?.range || 0) >= 450) {
            aoeWeight += w;
            aoeLatSum += norm * w;
          }
        }
      }

      if (wSum > 0) {
        const latBias = Math.max(-1, Math.min(1, wLat / wSum));
        const aoeBias = aoeWeight > 0 ? Math.max(-1, Math.min(1, aoeLatSum / aoeWeight)) : latBias;
        const sideLabel = latBias <= -0.18 ? "Kiri" : latBias >= 0.18 ? "Kanan" : "Tengah";
        duelTactic = {
          active: true,
          threatSide: sideLabel,
          latBias,
          aoeBias,
          hint:
            sideLabel === "Tengah"
              ? `⚔️ Duel: Ancaman seimbang (Tengah) · Formasi ${enemyHasAoe ? "sebar anti-splash" : "fokus tengah"}`
              : `⚔️ Duel: Ancaman dominan ${sideLabel} — Tank geser ${sideLabel}, Carry ${enemyHasAoe ? "sebar jaga sudut" : "fokus tembak ke " + sideLabel}`
        };
      }
    }

    // Classify into 5 adaptive layers:
    // 1. vanguardUnits: Heavy Tanks & best armor vs incoming attacks (front-center)
    // 2. meleeUnits: Melee DPS / Off-tank (flanks / row 2)
    // 3. auraUnits: Aura & Heal support (center hub)
    // 4. midRangeUnits: Range 201..449 carries (mid-back)
    // 5. sniperUnits: Range >= 450 long-range artillery (safest backline)
    const vanguardUnits = [];
    const meleeUnits = [];
    const healUnits = [];
    const auraUnits = [];
    const midRangeUnits = [];
    const sniperUnits = [];

    for (const u of myDefs) {
      const st = ctx.stages.get(u.unitId);
      const passives = st?.passives || [];
      const range = st?.range || 0;
      const hasAura = passives.some((p) => p.kind === "aura" && !p.enemies);
      const hasHeal = passives.some((p) => p.kind === "heal");
      const hasAuraOrHeal = hasAura || hasHeal;
      const hasHardTankPassive = passives.some((p) => p.kind === "reincarnate" || p.kind === "hardenedSkin" || p.kind === "immolation");
      const armorResilience = ((st?.hp || 100) * (1 + (st?.armor || 0) * 0.06)) / avgArmorTaken(st?.armorType || "none");
      const isDedicatedTank =
        hasHardTankPassive ||
        (st?.hp || 0) >= 40000 ||
        ((st?.hp || 0) >= 12000 && range <= 350);
      const isMelee = range <= 200 || passives.some((p) => p.kind === "lifesteal" || p.kind === "cleave");
      const stats = unitCombatStats(ctx, st);
      const familyKey = familyKeyOf(st);

      if (hasHeal && !hasAura && !hasHardTankPassive) {
        healUnits.push({ u, st, familyKey, priority: (st?.pointValue || 0) + (st?.hp || 0) * 0.05 });
      } else if (hasAuraOrHeal && !hasHardTankPassive && !(range <= 200 && (st?.hp || 0) >= 50000)) {
        auraUnits.push({ u, st, familyKey, priority: (st?.pointValue || 0) + (stats?.multiTargetDpsEst || 0) * 0.05 });
      } else if (isDedicatedTank) {
        vanguardUnits.push({
          u,
          st,
          familyKey,
          priority: armorResilience + (hasHardTankPassive ? 80000 : 0) + (hasAuraOrHeal ? 30000 : 0)
        });
      } else if (isMelee) {
        meleeUnits.push({
          u,
          st,
          familyKey,
          priority: armorResilience * 0.4 + (stats?.multiTargetDpsEst || 0)
        });
      } else if (range >= 450) {
        sniperUnits.push({ u, st, familyKey, priority: (stats?.multiTargetDpsEst || 0) + range * 2 });
      } else {
        midRangeUnits.push({ u, st, familyKey, priority: (stats?.multiTargetDpsEst || 0) + range });
      }
    }

    // Group same/family units adjacent to each other, ordered by highest family priority
    const sortByFamilyAndPriority = (arr) => {
      const famMax = new Map();
      for (const item of arr) {
        famMax.set(item.familyKey, Math.max(famMax.get(item.familyKey) || -Infinity, item.priority));
      }
      arr.sort(
        (a, b) =>
          (famMax.get(b.familyKey) - famMax.get(a.familyKey)) ||
          String(a.familyKey).localeCompare(String(b.familyKey)) ||
          b.priority - a.priority ||
          (a.u.id || 0) - (b.u.id || 0)
      );
    };
    sortByFamilyAndPriority(healUnits);
    sortByFamilyAndPriority(auraUnits);
    sortByFamilyAndPriority(vanguardUnits);
    sortByFamilyAndPriority(meleeUnits);
    sortByFamilyAndPriority(midRangeUnits);
    sortByFamilyAndPriority(sniperUnits);

    // 6th Layer ("Ujung Depan"): when army >= 6, place 2-4 on-death bombers (Electrode/Golem/Claydol) & secondary frontline/decent-DPS fillers at the very front edge
    const edgeVanguardUnits = [];
    if (myDefs.length >= 6) {
      const hasDeathSkill = (st) =>
        (ctx.skillsByStage.get(st?.id) || []).some((s) => s.on === "death" || s.on === "allyDeath");
      const maxEdge = Math.min(4, Math.max(2, Math.floor(myDefs.length / 4)));
      const mainTankId = vanguardUnits[0]?.u?.id;
      const edgePicked = new Set();

      const tryPickEdge = (arr, predicate) => {
        for (let i = 0; i < arr.length && edgeVanguardUnits.length < maxEdge; i++) {
          const it = arr[i];
          if (!it || edgePicked.has(it.u.id) || it.u.id === mainTankId) continue;
          if (!predicate(it)) continue;
          edgePicked.add(it.u.id);
          edgeVanguardUnits.push(it);
        }
      };

      // Pass 1: all on-death AoE/stun units (except main tank #1)
      tryPickEdge(meleeUnits, (it) => hasDeathSkill(it.st));
      tryPickEdge(vanguardUnits, (it) => hasDeathSkill(it.st));
      // Pass 2: secondary tanks & decent-attack melee fillers
      tryPickEdge(vanguardUnits, (it) => (it.st?.pointValue || 0) <= 3000 || (it.st?.hp || 0) < (vanguardUnits[0]?.st?.hp || 0));
      tryPickEdge(meleeUnits, (it) => (it.st?.hp || 0) >= 2000 || (unitCombatStats(ctx, it.st)?.multiTargetDpsEst || 0) >= 250);

      if (edgePicked.size > 0) {
        for (let i = vanguardUnits.length - 1; i >= 0; i--) {
          if (edgePicked.has(vanguardUnits[i].u.id)) vanguardUnits.splice(i, 1);
        }
        for (let i = meleeUnits.length - 1; i >= 0; i--) {
          if (edgePicked.has(meleeUnits[i].u.id)) meleeUnits.splice(i, 1);
        }
        sortByFamilyAndPriority(edgeVanguardUnits);
      }
    }

    const clampBase = (p) => ({
      x: Math.round(Math.max(base.minX + 36, Math.min(base.maxX - 36, p.x))),
      y: Math.round(Math.max(base.minY + 36, Math.min(base.maxY - 36, p.y)))
    });

    const placed = [];
    if (occupiedIds && occupiedIds.size > 0) {
      for (const u of myDefs) {
        if (occupiedIds.has(u.id)) {
          placed.push({ x: Math.round(u.x || 0), y: Math.round(u.y || 0) });
        }
      }
    }
    const minGap = enemyHasAoe ? 156 : 132;
    const ensureFree = (target) => {
      let cand = clampBase(target);
      if (placed.every((q) => Math.hypot(q.x - cand.x, q.y - cand.y) >= minGap)) {
        placed.push(cand);
        return cand;
      }
      for (let r = minGap; r <= 850; r += 60) {
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2;
          const p = clampBase({ x: cand.x + r * Math.cos(ang), y: cand.y + r * Math.sin(ang) });
          if (placed.every((q) => Math.hypot(q.x - p.x, q.y - p.y) >= minGap)) {
            placed.push(p);
            return p;
          }
        }
      }
      placed.push(cand);
      return cand;
    };

    const rowOffsets = (n, step = 120) => {
      const arr = [];
      for (let i = 0; i < n; i++) {
        const sign = i % 2 === 0 ? 1 : -1;
        const mag = Math.ceil(i / 2);
        arr.push(Math.max(-halfSpan, Math.min(halfSpan, sign * mag * step)));
      }
      return arr;
    };

    const assignments = [];
    const latStep = enemyHasAoe ? 190 : 160;
    const rowStep = enemyHasAoe ? 154 : 134;
    const perRow = Math.max(4, Math.min(8, Math.floor((halfSpan * 2) / latStep)));
    const maxFwdDepth = Math.max(240, Math.abs(base.maxY - base.minY) * 0.46);
    const hasFront = vanguardUnits.length + meleeUnits.length > 0;
    const noFrontlineCenterShift = hasFront ? 0 : -110;
    const presetKey =
      opts.formationPreset === "defensive" || opts.formationPreset === "aggressive" ? opts.formationPreset : "balanced";
    const PRESET_OFFSETS = {
      balanced: { edge: -260, vanguard: -110, melee: -10, aura: 90, mid: 200, sniper: 320, label: "Seimbang" },
      defensive: { edge: -140, vanguard: 20, melee: 110, aura: 200, mid: 300, sniper: 410, label: "Defensif Dalam" },
      aggressive: { edge: -330, vanguard: -180, melee: -80, aura: 30, mid: 140, sniper: 250, label: "Agresif" }
    };
    const fOff = PRESET_OFFSETS[presetKey];

    const duelTankShift = duelTactic.active ? Math.round(duelTactic.latBias * halfSpan * 0.42) : 0;
    const duelCarryShift = duelTactic.active
      ? enemyHasAoe
        ? Math.round(-duelTactic.aoeBias * halfSpan * 0.25)
        : Math.round(duelTactic.latBias * halfSpan * 0.18)
      : 0;

    const placeTier = (list, roleLabel, baseFwdOff, fwdDir, step, tierLatShift = 0) => {
      list.forEach((item, idx) => {
        if (occupiedIds && occupiedIds.has(item.u.id)) {
          assignments.push({ ...item, x: Math.round(item.u.x || 0), y: Math.round(item.u.y || 0), role: roleLabel });
          return;
        }
        const row = Math.floor(idx / perRow);
        const colIdx = idx % perRow;
        const rowCount = Math.min(perRow, list.length - row * perRow);
        const dynamicStep = rowCount > 1 ? Math.min(230, Math.max(step, Math.floor((halfSpan * 1.85) / rowCount))) : step;
        const latOffs = rowOffsets(rowCount, dynamicStep);
        const latOff = Math.max(-halfSpan, Math.min(halfSpan, (latOffs[colIdx] || 0) + tierLatShift));
        const rawFwd = baseFwdOff + fwdDir * row * rowStep;
        const fwdOff = Math.max(-maxFwdDepth, Math.min(maxFwdDepth, rawFwd));
        const pt = ensureFree({
          x: midX + fwd.x * fwdOff + lat.x * latOff,
          y: midY + fwd.y * fwdOff + lat.y * latOff
        });
        assignments.push({ ...item, ...pt, role: roleLabel });
      });
    };

    // Place Aura at hub, Edge at spawn exit, Vanguard/Melee behind Edge, Healer right behind Vanguard, Mid-Range within shooting reach, Snipers back
    const minMidRange = midRangeUnits.length ? Math.min(...midRangeUnits.map((m) => m.st?.range || 300)) : 300;
    const midFwd = Math.min(fOff.mid + noFrontlineCenterShift, fOff.vanguard + Math.max(200, Math.round(minMidRange * 0.85)));
    placeTier(auraUnits, "Aura Hub", fOff.aura, 1, latStep, Math.round(duelTankShift * 0.35));
    placeTier(edgeVanguardUnits, "Ujung Depan", Math.max(-maxFwdDepth + 24, fOff.edge), 1, latStep, duelTankShift);
    placeTier(vanguardUnits, "Vanguard Tank", fOff.vanguard, 1, latStep, duelTankShift);
    placeTier(healUnits, "Healer", fOff.vanguard + 95, 1, latStep, Math.round(duelTankShift * 0.6));
    placeTier(meleeUnits, "Melee DPS", vanguardUnits.length ? fOff.melee : Math.round((fOff.vanguard + fOff.melee) / 2), 1, latStep, Math.round(duelTankShift * 0.85));
    placeTier(midRangeUnits, "Mid-Range", midFwd, 1, latStep, duelCarryShift);
    placeTier(sniperUnits, "Sniper ≥450", (midRangeUnits.length ? fOff.sniper : midFwd + 30) + (midRangeUnits.length ? noFrontlineCenterShift : 0), 1, latStep, duelCarryShift);

    const moves = [];
    for (const a of assignments) {
      const distMoved = Math.hypot((a.u.x || 0) - a.x, (a.u.y || 0) - a.y);
      if (distMoved > 60) {
        moves.push({
          type: "moveUnit",
          player: meSlot,
          unit: a.u.id,
          species: a.st?.species || a.u.species || "Unit",
          role: a.role,
          x: a.x,
          y: a.y,
          distMoved: Math.round(distMoved)
        });
      }
    }

    // Aura coverage check before & after
    const countCovered = (unitPositions) => {
      const auras = unitPositions.filter((p) => (p.st?.passives || []).some((x) => x.kind === "aura" && !x.enemies));
      if (!auras.length) return 100;
      let cov = 0;
      for (const u of unitPositions) {
        if (auras.some((a) => Math.hypot(a.x - u.x, a.y - u.y) <= Math.max(...a.st.passives.filter((p) => p.kind === "aura").map((p) => p.radius)))) {
          cov++;
        }
      }
      return Math.round((cov / unitPositions.length) * 100);
    };

    return {
      moves,
      assignments,
      enemyHasAoe,
      duelTactic,
      coverageBefore: countCovered(myDefs.map((u) => ({ x: u.x, y: u.y, st: ctx.stages.get(u.unitId) }))),
      coverageAfter: countCovered(assignments),
      summary: moves.length
        ? `${moves.length} unit dirapikan (Ujung:${edgeVanguardUnits.length} · Tank:${vanguardUnits.length} · Melee:${meleeUnits.length} · Aura:${auraUnits.length} · Mid:${midRangeUnits.length} · Sniper:${sniperUnits.length}${enemyHasAoe ? " · Anti-AoE" : ""}${duelTactic.active ? ` · Duel:${duelTactic.threatSide}` : ""})`
        : `Formasi optimal (${assignments.length} unit · Aura ${countCovered(assignments)}%${enemyHasAoe ? " · Anti-AoE" : ""}${duelTactic.active ? ` · Duel:${duelTactic.threatSide}` : ""})`
    };
  }

  function analyzeDuelOpponent(ctx, snapshot, meSlot, modeKey, playerNames = [], analysis = null, attackOrder = null) {
    if (!ctx || !snapshot || String(modeKey || "").startsWith("survival")) {
      return { active: false };
    }
    const me = snapshot.players?.[meSlot];
    if (!me) return { active: false };
    const candidates = (snapshot.players || [])
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => isTeamBattleRival(snapshot, meSlot, i, attackOrder) && p && !p.closed && !p.eliminated);
    if (!candidates.length) return { active: false };
    // Prefer the player who attacks me, else who I attack, else highest army value
    candidates.sort((a, b) => {
      const aAtkMe = playerAttacksSlot(a.p, meSlot) || (me.attackedBy || []).includes(a.i) ? 1 : 0;
      const bAtkMe = playerAttacksSlot(b.p, meSlot) || (me.attackedBy || []).includes(b.i) ? 1 : 0;
      if (aAtkMe !== bAtkMe) return bAtkMe - aAtkMe;
      const aIAtk = playerAttacksSlot(me, a.i) ? 1 : 0;
      const bIAtk = playerAttacksSlot(me, b.i) ? 1 : 0;
      return bIAtk - aIAtk;
    });
    const opp = candidates[0];
    const oppDefs = (snapshot.units || []).filter((u) => u.player === opp.i && u.side === "defender" && u.alive !== false);
    if (!oppDefs.length) {
      return { active: true, opponentSlot: opp.i, opponentName: playerNames[opp.i] || `P${opp.i + 1}`, threatTags: [], summary: "Lawan belum menempatkan unit.", commands: [] };
    }

    const oppSummary = computeArmySummary(ctx, oppDefs);
    const armorCounts = new Map();
    const atkCounts = new Map();
    const threatTags = [];
    let hasDivine = false;
    let hasAoe = false;
    let hasHeal = false;
    for (const u of oppDefs) {
      const st = ctx.stages.get(u.unitId);
      if (!st) continue;
      armorCounts.set(st.armorType || "medium", (armorCounts.get(st.armorType || "medium") || 0) + (st.hp || 100));
      atkCounts.set(st.attackType || "normal", (atkCounts.get(st.attackType || "normal") || 0) + Math.max(10, st.damageMax || 10));
      if (st.armorType === "divine") hasDivine = true;
      if (["splash", "barrage", "bounce"].includes(st.weapon?.kind) || (st.passives || []).some((p) => p.kind === "cleave")) hasAoe = true;
      if ((st.passives || []).some((p) => p.kind === "heal" || p.kind === "lifesteal")) hasHeal = true;
    }
    if (hasDivine) threatTags.push("Divine Armor (Butuh Pierce)");
    if (hasAoe) threatTags.push("AoE/Splash (Sebar Formasi)");
    if (hasHeal) threatTags.push("Heal/Sustain (Butuh Burst)");

    const atkCandidates = ["pierce", "magic", "siege", "normal", "chaos", "hero"];
    const bestAtk = atkCandidates
      .map((atk) => {
        let w = 0;
        let tot = 0;
        for (const [arm, hpW] of armorCounts.entries()) {
          w += damageMultiplier(ctx.table, atk, arm) * hpW;
          tot += hpW;
        }
        return { atk, mult: tot > 0 ? w / tot : 1 };
      })
      .sort((a, b) => b.mult - a.mult)[0];

    const armCandidates = ["unarmored", "light", "medium", "large", "fortified", "hero"];
    const bestArm = armCandidates
      .map((arm) => {
        let w = 0;
        let tot = 0;
        for (const [atk, dW] of atkCounts.entries()) {
          w += damageMultiplier(ctx.table, atk, arm) * dW;
          tot += dW;
        }
        return { arm, taken: tot > 0 ? w / tot : 1 };
      })
      .sort((a, b) => a.taken - b.taken)[0];

    // Match best wild catch & board upgrade against this opponent
    const wildList = analysis?.wildOptions || [];
    const recWild = wildList.find((w) => {
      const st = ctx.stages.get(w.unitId);
      if (!st || !w.canAfford) return false;
      if (hasDivine && st.attackType === "pierce") return true;
      return st.attackType === bestAtk?.atk || st.armorType === bestArm?.arm;
    });
    const candList = analysis?.candidates || [];
    const recUpg = candList.find((c) => {
      if (!c.affordable) return false;
      const st = ctx.stages.get(c.toId);
      if (!st) return false;
      if (hasDivine && st.attackType === "pierce") return true;
      return st.attackType === bestAtk?.atk || st.armorType === bestArm?.arm;
    });

    const commands = [];
    if (recWild) commands.push({ type: "catch", player: meSlot, wild: recWild.wildId, label: `Catch Counter: ${recWild.species}` });
    if (recUpg && snapshot.phase === "countdown") commands.push({ type: "upgrade", player: meSlot, unit: recUpg.unitId, to: recUpg.toId, label: `Upgrade Counter: ${recUpg.label}` });

    return {
      active: true,
      opponentSlot: opp.i,
      opponentName: playerNames[opp.i] || `P${opp.i + 1}`,
      opponentValue: oppSummary?.totalValue || 0,
      opponentDps: Math.round(oppSummary?.totalDps || 0),
      threatTags,
      bestAttackCounter: bestAtk,
      bestArmorCounter: bestArm,
      recommendedWild: recWild ? `${recWild.species} (${recWild.price}g)` : null,
      recommendedUpgrade: recUpg ? recUpg.label : null,
      commands,
      summary: `VS ${playerNames[opp.i] || `P${opp.i + 1}`}: Counter serang terbaik ${bestAtk?.atk} (${bestAtk?.mult.toFixed(2)}×), armor terbaik ${bestArm?.arm} (${bestArm?.taken.toFixed(2)}×)`
    };
  }

  function analyzeBossTtk(ctx, snapshot, meSlot, modeKey, seed = null) {
    if (!ctx || !snapshot) return { active: false };
    const wave = Math.max(1, snapshot.wave + (snapshot.phase === "countdown" ? 1 : 0));
    const myDefs = (snapshot.units || []).filter((u) => u.player === meSlot && u.side === "defender" && u.alive !== false);
    if (!myDefs.length) return { active: false };

    const reg = ctx.data?.regions?.[meSlot];
    const laneDist =
      reg?.waveSpawn && reg?.laneEnd
        ? Math.hypot(
            (reg.laneEnd.minX + reg.laneEnd.maxX) / 2 - (reg.waveSpawn.minX + reg.waveSpawn.maxX) / 2,
            (reg.laneEnd.minY + reg.laneEnd.maxY) / 2 - (reg.waveSpawn.minY + reg.waveSpawn.maxY) / 2
          )
        : 2400;

    // Scan next 1..4 waves for heaviest Boss / Divine wave
    let worstBoss = null;
    for (let w = wave; w <= Math.min(100, wave + 3); w++) {
      const groups = predictUpcomingWaveGroups(ctx, modeKey, w, seed) || [];
      for (const g of groups) {
        const st = g.unitId ? ctx.stages.get(g.unitId) : null;
        if (!st) continue;
        const hpTotal = (st.hp || 100) * (g.scale || 1) * (g.count || 1);
        const isBossLike = st.armorType === "divine" || (st.hp || 0) >= 4000 || w % 10 === 0 || g.count === 1;
        if (isBossLike && (!worstBoss || hpTotal > worstBoss.hpTotal)) {
          worstBoss = { wave: w, st, count: g.count || 1, scale: g.scale || 1, hpTotal };
        }
      }
    }
    if (!worstBoss) return { active: false };

    let teamDpsVsBoss = 0;
    let hasPierce = false;
    let hasAntiArmorOrHalve = false;
    for (const u of myDefs) {
      const st = ctx.stages.get(u.unitId);
      if (!st) continue;
      if (st.attackType === "pierce") hasPierce = true;
      if ((ctx.skillsByStage.get(st.id) || []).some((sk) => ["armorDown", "halveHp"].includes(sk.effect?.kind))) {
        hasAntiArmorOrHalve = true;
      }
      const stats = unitCombatStats(ctx, st);
      const mult = damageMultiplier(ctx.table, st.attackType, worstBoss.st.armorType);
      const ar = armorReduction(worstBoss.st.armor || 0);
      teamDpsVsBoss += stats.singleDps * mult * (1 - ar) + stats.burnDps;
    }

    const walkSec = Math.max(8, laneDist / Math.max(120, worstBoss.st.movespeed || 220));
    const effDps = Math.max(1, teamDpsVsBoss * (hasAntiArmorOrHalve ? 1.25 : 1));
    const ttkSeconds = worstBoss.hpTotal / effDps;
    const ratio = ttkSeconds / walkSec;
    const risk = ratio >= 1.05 ? "BAHAYA BOCOR" : ratio >= 0.8 ? "WASPADA" : "AMAN";

    return {
      active: true,
      wave: worstBoss.wave,
      bossSpecies: worstBoss.st.species,
      bossArmor: worstBoss.st.armorType,
      bossTotalHp: Math.round(worstBoss.hpTotal),
      teamDpsVsBoss: Math.round(effDps),
      ttkSeconds: Math.round(ttkSeconds * 10) / 10,
      walkSeconds: Math.round(walkSec * 10) / 10,
      hasPierce,
      hasAntiArmorOrHalve,
      risk,
      summary: `W${worstBoss.wave} ${worstBoss.st.species} (${worstBoss.st.armorType}, ${Math.round(worstBoss.hpTotal / 1000)}k HP): TTK ${ttkSeconds.toFixed(1)}s vs Jalan ${walkSec.toFixed(1)}s → ${risk}`
    };
  }

  const api = {
    TYPE_ICON,
    TYPE_CYCLE,
    armorReduction,
    damageMultiplier,
    buildContext,
    unitCombatStats,
    matchupCalc,
    upgradeOptionsOf,
    evolutionLine,
    calcWaveEndGold,
    projectEconomy,
    computeArmySummary,
    predictUpcomingWaveGroups,
    analyzePattern,
    analyzeTrades,
    analyzeUpgrades,
    classifySquadPriorities,
    locatePokeball,
    inspectPlayers,
    analyzeDuelOpponent,
    analyzeBossTtk,
    planFormation,
    planLast5sAutomation,
    buildDuelMatchupMatrix,
    buildSurvivalSchedule,
    getDamageMatrix
  };

  root.PokecrutEngine = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
