/* Усиленный ИИ: просчёт связок ходов, захват наймом, оценка ответного удара,
   долгие кампании. Правила и ресурсы те же, что у игрока, без читов. */
(function () {
  const OW = globalThis.OW;
  const oldTurn = OW.aiTurn;
  OW.aiClassicTurn = oldTurn;
  const nb = (s, k) => OW.neighbors(s, k);

  // Личность меняется каждые 4 раунда, чтобы поведение нельзя было выучить.
  function mind(s, pid) {
    const all = s.aiMinds || (s.aiMinds = {});
    let m = all[pid];
    if (!m || s.round >= m.until) {
      m = all[pid] = { until: s.round + 3 + Math.floor(Math.random() * 3),
        greed: .7 + Math.random() * .6, fury: .8 + Math.random() * .8,
        caution: .25 + Math.random() * .6, foe: null };
      // Кампания: выбираем соседа (чаще лидера и слабых), держимся его несколько ходов.
      const border = {};
      for (const k of s.cellList) if (s.cells[k].owner === pid)
        for (const n of nb(s, k)) { const o = s.cells[n].owner; if (o >= 0 && o !== pid) border[o] = (border[o] || 0) + 1; }
      let best = -1;
      for (const id in border) {
        const size = s.players[id].provinces || 1;
        const v = (size * 1.2 + border[id] * 3 + (size < 12 ? 30 : 0)) * (.6 + Math.random() * .8);
        if (v > best) { best = v; m.foe = +id; }
      }
    }
    return m;
  }

  // Что противник может бросить на клетку в свой следующий ход.
  function danger(s, key, pid) {
    let worst = 0;
    const seen = new Set([key]);
    let ring = [key];
    for (let d = 1; d <= 2; d++) {
      const next = [];
      for (const k of ring) for (const n of nb(s, k)) {
        if (seen.has(n)) continue;
        seen.add(n); next.push(n);
        const c = s.cells[n];
        if (c.owner < 0 || c.owner === pid) continue;
        if (c.army && (d === 1 || s.cells[k].owner === c.owner)) worst = Math.max(worst, c.army.str);
        if (d === 1) { // враг может нанять прямо в атаку
          const gold = +s.economies[c.owner + ':' + (s.economyMap || {})[n]] || 0; // без пересчёта: быстро
          for (let str = 4; str > worst; str--) if (gold >= OW.costToLevel(str)) { worst = str; break; }
        }
      }
      ring = next;
    }
    return worst;
  }

  // Доход клетки для нового хозяина в среднем за 10 раундов: нефть сразу даёт
  // полный доход, чужая обычная земля сначала ассимилируется и почти пустая.
  function yieldFor(c, pid) {
    if (c.oil) return OW.C.OIL_INCOME;
    if (c.owner < 0) return OW.C.NORMAL_INCOME;
    const t = { oil: false, owner: pid, culture: { ...(OW.ensureCulture(c) || {}) } };
    let sum = 0;
    for (let i = 0; i < 10; i++) { OW.assimilateCell(t); sum += OW.provinceIncome(t); }
    return sum / 10;
  }

  // Прикрываем свою нефть под угрозой: башней рядом или гарнизоном на ней.
  function guardOil(s, pid) {
    for (const k of s.cellList) {
      const c = s.cells[k];
      if (c.owner !== pid || !c.oil) continue;
      const threat = danger(s, k, pid);
      if (!threat || OW.defenseOf(s, k, -1, 0) >= threat) continue;
      if (threat <= OW.C.TOWER_DEFENSE && nb(s, k).some(n => s.cells[n].owner === pid && OW.actions.buildTower(s, n, pid).ok)) continue;
      const have = c.army ? c.army.str : 0, add = Math.min(threat, OW.C.MAX_ARMY) - have;
      if (add > 0 && affordable(s, pid, k, add, OW.economyForecast(s, pid))) OW.actions.deployUnit(s, k, pid, add);
    }
  }

  function worth(s, key, pid, m, cuts) {
    const c = s.cells[key], o = c.owner;
    let v = 20 + yieldFor(c, pid) * 14 * m.greed; // нефть ≈160, обычная земля ≈25–35
    if (o >= 0) v += OW.provinceIncome(c) * 6; // лишаем врага дохода
    if (c.tower) v += 35;
    if (c.army) v += c.army.str * 22;
    if (!c.oil && OW.cultureShare(c, pid) >= .5) v += 30;
    if (o < 0) return v + 12;
    v += 25 * m.fury;
    if (o === m.foe) v += 30;
    if ((s.capitals || []).some(x => x.owner === o && x.key === key)) v += 80;
    const size = s.players[o].provinces || 1;
    if (size <= 6) v += 50;
    v += Math.min(30, size / Math.max(1, s.players[pid].provinces || 1) * 12); // бьём лидера
    if (!cuts[o]) cuts[o] = OW.aiTerritoryCutScores(s, o);
    return v + (cuts[o].get(key) || 0);
  }

  // Временно «захватывает» клетку, выполняет fn и всё возвращает.
  function simulate(s, a, pid, fn) {
    const to = s.cells[a.to], from = a.from && s.cells[a.from];
    const save = [to.owner, to.army, to.tower, from && from.army];
    to.owner = pid; to.tower = false; to.army = { owner: pid, str: a.str, moved: true };
    if (from) from.army = null;
    const out = fn();
    [to.owner, to.army, to.tower] = save;
    if (from) from.army = save[3];
    return out;
  }

  // Найм не должен привести к банкротству в ближайшие два хода.
  function affordable(s, pid, key, str, forecast) {
    const rich = s.cells[key].oil;
    if (s.players[pid].gold < OW.costToLevel(str)) return false;
    const q = OW.recruitmentQuoteAt(s, pid, key, OW.costToLevel(str));
    if (!q || !q.fundingKey || !OW.canAffordAt(s, pid, q.fundingKey, q.cost)) return false;
    const e = forecast.components.find(x => x.keys.includes(q.fundingKey));
    if (!e) return false;
    // захваченная нефть приносит доход сразу
    const margin = e.income + (rich && s.cells[key].owner !== pid ? OW.C.OIL_INCOME : 0) - e.requiredUpkeep - OW.UNITS[str].upkeep;
    if (!rich && margin < 0) return false;
    return e.currentGold - q.cost + 2 * margin >= 0;
  }

  function attacks(s, pid) {
    const list = [], front = new Set();
    let armies = 0;
    for (const k of s.cellList) {
      const c = s.cells[k];
      if (c.owner !== pid) continue;
      for (const n of nb(s, k)) if (s.cells[n].owner !== pid) front.add(n);
      if (!c.army || c.army.moved) continue;
      armies++;
      for (const n of OW.moveRange(s, k, 3)) if (s.cells[n].owner !== pid) list.push({ from: k, to: n, str: c.army.str });
    }
    const forecast = OW.economyForecast(s, pid);
    for (const n of front) {
      const c = s.cells[n];
      for (let str = 1; str <= 4; str++) {
        if (str <= OW.defenseOf(s, n, pid, str) && !OW.isPaladinDuel(str, c, pid)) continue;
        if (affordable(s, pid, n, str, forecast)) list.push({ to: n, str });
        break; // берём самый дешёвый достаточный юнит
      }
    }
    return list;
  }

  function bestAttack(s, pid, m) {
    const cuts = {};
    const scored = attacks(s, pid).map(a => {
      let v = worth(s, a.to, pid, m, cuts);
      const price = a.from ? 0 : OW.costToLevel(a.str) * .9 + OW.UNITS[a.str].upkeep * 6;
      v -= price;
      v -= simulate(s, a, pid, () => danger(s, a.to, pid) > OW.defenseOf(s, a.to, -1, 0) ? (a.str * 24 + 18) * m.caution : 0);
      return { a, v };
    }).sort((x, y) => y.v - x.v).slice(0, 8);
    // Второй шаг: какие новые цели открывает этот захват.
    for (const c of scored) c.v += simulate(s, c.a, pid, () => {
      let next = 0;
      for (const k of s.cellList) {
        const u = s.cells[k];
        if (u.owner !== pid || !u.army || u.army.moved) continue;
        for (const n of nb(s, c.a.to)) {
          const t = s.cells[n];
          if (t.owner !== pid && u.army.str > OW.defenseOf(s, n, pid, u.army.str) && OW.moveRange(s, k, 3).includes(n))
            next = Math.max(next, worth(s, n, pid, m, cuts));
        }
      }
      return next * .6;
    });
    const top = scored.filter(c => c.v > 0).sort((x, y) => y.v - x.v);
    if (!top.length) return null;
    const near = top.filter(c => c.v >= top[0].v * .85).slice(0, 3); // непредсказуемость без глупостей
    return near[Math.floor(Math.random() * near.length)].a;
  }

  // Марш на несколько ходов вперёд: к столице и нефти выбранного врага.
  function march(s, pid, m) {
    if (m.foe == null) return;
    const dist = new Map(), q = [];
    for (const k of s.cellList) {
      const c = s.cells[k];
      if (c.owner === m.foe && (c.oil || (s.capitals || []).some(x => x.key === k))) { dist.set(k, 0); q.push(k); }
    }
    for (let i = 0; i < q.length; i++) for (const n of nb(s, q[i])) if (!dist.has(n)) { dist.set(n, dist.get(q[i]) + 1); q.push(n); }
    const armies = s.cellList.filter(k => { const c = s.cells[k]; return c.owner === pid && c.army && !c.army.moved; });
    for (const k of armies) {
      const c = s.cells[k];
      if (!c.army || c.army.moved) continue;
      if ((c.oil) && danger(s, k, pid) > 0) continue; // гарнизон нефти не уходит
      let best = null, d = dist.has(k) ? dist.get(k) : 999;
      for (const n of OW.moveRange(s, k, 3)) {
        const t = s.cells[n];
        if (t.owner === pid && !t.army && !t.tower && dist.get(n) < d) { d = dist.get(n); best = n; }
      }
      if (best) OW.actions.move(s, k, best);
    }
  }

  function turn(s, pid) {
    const m = mind(s, pid);
    guardOil(s, pid);
    for (let i = 0; i < 30 && s.phase !== "over"; i++) {
      const a = bestAttack(s, pid, m);
      if (!a) break;
      const r = a.from ? OW.actions.move(s, a.from, a.to) : OW.actions.deployUnit(s, a.to, pid, a.str);
      if (!r || !r.ok) break;
    }
    if (s.phase === "over") return;
    const e = OW.economyOf(s, pid);
    if (e.income > e.upkeep) march(s, pid, m);
    for (let i = 0; i < 40 && s.phase !== "over"; i++) {
      const mv = OW.aiBestMove(s, pid);
      if (!mv) break;
      OW.actions.move(s, mv.from, mv.to);
    }
    if (s.phase !== "over") OW.aiEconomy(s, pid);
  }

  OW.aiTurn = function (s, pid) {
    const p = s.players[pid];
    if (s.phase === "over" || !p || !p.alive) return;
    const auto = OW.AUTOSAVE;
    OW.AUTOSAVE = false;
    try { turn(s, pid); } finally { OW.AUTOSAVE = auto; }
    OW.save(s);
  };
})();
