/* Реальное время: приказы, бои по вероятности, стрельба башен, ИИ с ограниченной скоростью. */
(function () {
  const OW = globalThis.OW;
  const T = OW.RT = { march: 2.5, strike: 1.5, towerStr: 2, round: 15, think: 4 };
  const chance = (a, d) => 1 - Math.pow(.5, a / d);
  const nb = (s, k) => OW.neighbors(s, k);
  const deploy = OW.actions.deployUnit;
  let paused = false, roundClock = 0, game = null, shots = [], fights = [];
  const think = {}, towers = {};

  // Атаковать можно любого соседа: исход решает бой, а не старшинство.
  OW.moveRange = function (s, from, range = 3) {
    const c = s.cells[from], out = new Set();
    if (!c || !c.army) return [];
    const pid = c.army.owner, seen = new Set([from]);
    let ring = [from];
    for (let d = 1; d <= range; d++) {
      const next = [];
      for (const k of ring) for (const n of nb(s, k)) {
        if (seen.has(n)) continue;
        seen.add(n); out.add(n);
        if (s.cells[n].owner === pid) next.push(n);
      }
      ring = next;
    }
    return [...out];
  };

  // Ход заменён приказом: юнит сам идёт к цели по клетке за раз.
  OW.actions.move = function (s, from, to) {
    const u = s.cells[from] && s.cells[from].army;
    if (u && u.locked) return { ok: false, msg: "Юнит в бою: отступить нельзя" };
    if (!u || !s.cells[to] || from === to) return { ok: false, msg: "Приказ невозможен" };
    u.order = to; u.wait = T.march;
    return { ok: true };
  };
  OW.actions.deployUnit = function (s, key, pid, str) {
    if (s.cells[key].owner !== pid) return { ok: false, msg: "Нанимайте на своей клетке, затем отправляйте в атаку" };
    if (s.cells[key].army && s.cells[key].army.locked) return { ok: false, msg: "Юнит в бою: усилить нельзя" };
    return deploy.apply(this, arguments);
  };

  function firstStep(s, from, to, pid) {
    const prev = new Map([[from, null]]), q = [from];
    for (let i = 0; i < q.length && !prev.has(to); i++) for (const n of nb(s, q[i])) {
      if (prev.has(n) || (n !== to && s.cells[n].owner !== pid)) continue;
      prev.set(n, q[i]); q.push(n);
    }
    // если по своей земле не пройти, идём кратчайшим путём с боями
    if (!prev.has(to)) for (let i = 0; i < q.length && !prev.has(to); i++)
      for (const n of nb(s, q[i])) if (!prev.has(n)) { prev.set(n, q[i]); q.push(n); }
    let k = to;
    while (prev.get(k) && prev.get(k) !== from) k = prev.get(k);
    return prev.get(k) === from ? k : null;
  }

  function enter(s, from, to) {
    const a = s.cells[from], b = s.cells[to], u = a.army;
    if (b.owner === u.owner) {
      if (b.tower || (b.army && b.army.str + u.str > OW.C.MAX_ARMY)) { u.order = null; return; }
      if (b.army && b.army.locked) return; // к дерущемуся не присоединиться: ждём исхода
      if (b.army) { b.army.str += u.str; a.army = null; OW.magic.step(s, from, to); return; }
    } else {
      if (b.owner < 0 && !b.oil) b.culture = { [u.owner]: 100 };
      b.owner = u.owner; b.tower = false;
    }
    b.army = u; a.army = null;
    if (u.order === to) u.order = null;
    u.wait = T.march;
    OW.magic.step(s, from, to);
    OW.syncEconomies(s); OW.checkEnd(s);
  }

  // Простой быстрый ИИ: одно действие за раз.
  function act(s, pid) {
    const mine = s.cellList.filter(k => s.cells[k].owner === pid);
    const prize = k => { const c = s.cells[k]; return (c.oil ? 6 : 1) + (c.owner >= 0 ? 1 : 0) - (c.army ? c.army.str * .8 : 0) - (c.tower ? 2 : 0) + Math.random() * 2; };
    let best = null, v = -1e9;
    const border = [];
    for (const k of mine) {
      const out = nb(s, k).filter(n => s.cells[n].owner !== pid);
      if (out.length) border.push(k);
      const u = s.cells[k].army;
      if (!u || u.order) continue;
      for (const n of out) {
        const d = s.cells[n].army;
        if (d && d.str > u.str && Math.random() < .8) continue; // невыгодный бой
        if (prize(n) > v) { v = prize(n); best = [k, n]; }
      }
    }
    if (best) return OW.actions.move(s, ...best);
    const e = OW.economyOf(s, pid);
    if (border.length && e.income - e.upkeep >= 2) {
      const free = border.filter(k => !s.cells[k].army && !s.cells[k].tower);
      const k = free[Math.floor(Math.random() * free.length)];
      if (k) {
        if (Math.random() < .15 && !s.cells[k].oil && OW.actions.buildTower(s, k, pid).ok) return;
        if (deploy(s, k, pid, 1).ok) return;
      }
    }
    // подтягиваем свободную армию из тыла к границе
    const idle = mine.find(k => s.cells[k].army && !s.cells[k].army.order && !border.includes(k));
    if (idle && border.length) OW.actions.move(s, idle, border[Math.floor(Math.random() * border.length)]);
  }

  function fight(s, dt) {
    const attackers = new Map(); // клетка защитника -> клетки нападающих
    const march = [];
    for (const k of s.cellList) {
      const u = s.cells[k].army;
      if (!u) continue;
      u.moved = false; u.locked = false;
      if (!u.order) continue;
      const n = firstStep(s, k, u.order, u.owner);
      if (!n) { u.order = null; continue; }
      const t = s.cells[n];
      if (t.owner !== u.owner && (t.tower || (t.army && t.army.owner !== u.owner))) {
        if (!attackers.has(n)) attackers.set(n, []);
        attackers.get(n).push(k);
      } else march.push([k, n, u]);
    }
    // бой связывает обоих: никто из участников не уходит, пока противник жив
    for (const [d, list] of attackers) for (const k of [d, ...list]) if (s.cells[k].army) s.cells[k].army.locked = true;
    for (const [k, n, u] of march) if (s.cells[k].army === u && !u.locked && (u.wait -= dt) <= 0) enter(s, k, n);
    fights = [];
    // Один удар за интервал у каждого: окружённый отвечает обоим по очереди.
    const strikes = (k, targets) => {
      const u = s.cells[k].army;
      if (!u) return;
      if ((u.cool = (u.cool == null ? Math.random() * T.strike : u.cool) - dt) > 0) return;
      u.cool = T.strike;
      const alive = targets.filter(x => s.cells[x].army || s.cells[x].tower);
      if (!alive.length) return;
      u.turn = (u.turn || 0) + 1;
      const x = alive[u.turn % alive.length], c = s.cells[x];
      if (Math.random() >= chance(u.str, c.army ? c.army.str : T.towerStr)) return;
      if (c.army) c.army = null; else c.tower = false;
    };
    const foes = new Map();
    const link = (a, b) => { if (!foes.has(a)) foes.set(a, new Set()); foes.get(a).add(b); };
    for (const [d, list] of attackers) for (const a of list) { fights.push([a, d]); link(a, d); link(d, a); }
    for (const k of [...foes.keys()].sort(() => Math.random() - .5)) strikes(k, [...foes.get(k)]);
  }

  function shoot(s, dt) {
    for (const k of s.cellList) {
      const c = s.cells[k];
      if (!c.tower || c.owner < 0 || (towers[k] = (towers[k] || 0) + dt) < T.strike) continue;
      const targets = nb(s, k).filter(n => s.cells[n].army && s.cells[n].army.owner !== c.owner);
      if (!targets.length) continue;
      towers[k] = 0;
      const n = targets[Math.floor(Math.random() * targets.length)], hit = Math.random() < chance(T.towerStr, s.cells[n].army.str);
      shots.push({ from: k, to: n, t: performance.now(), hit });
      if (hit) s.cells[n].army = null;
    }
  }

  function tick(dt) {
    const s = OW.state;
    if (!s || paused || document.hidden || s.phase !== "player") return;
    if (s !== game) { game = s; roundClock = 0; shots = []; }
    s.undoHistory = [];
    fight(s, dt); shoot(s, dt);
    for (const p of s.players) {
      if (!p.isAI || !p.alive) continue;
      think[p.id] = (think[p.id] == null ? Math.random() * T.think : think[p.id]) - dt;
      if (think[p.id] <= 0) { think[p.id] = T.think; act(s, p.id); }
    }
    if ((roundClock += dt) >= T.round) { // «раунд» теперь каждые 15 секунд: доход и содержание
      roundClock = 0; s.round++;
      for (const k of s.cellList) OW.assimilateCell(s.cells[k]);
      for (const p of s.players) if (p.alive) OW.settlePlayerTurnEconomy(s, p.id);
      OW.resolveRevolts(s); OW.save(s);
    }
    OW.checkEnd(s);
    if (OW.uiRefresh) OW.uiRefresh(s);
    OW.render.redraw();
  }

  T.draw = function (ctx, toScreen, s) {
    const st = OW.state, pt = k => { const [q, r] = OW.hex.parseKey(k), p = OW.hex.pixel(q, r, OW.C.BASE_HEX); return toScreen(p.x, p.y); };
    ctx.save(); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = Math.round(s * .7) + "px sans-serif";
    for (const [a, d] of fights) { const p = pt(a), q = pt(d); ctx.fillText("⚔️", (p.x + q.x) / 2, (p.y + q.y) / 2); }
    shots = shots.filter(x => performance.now() - x.t < 500);
    for (const x of shots) {
      const p = pt(x.from), q = pt(x.to), f = Math.min(1, (performance.now() - x.t) / 400);
      const ax = p.x + (q.x - p.x) * f, ay = p.y - s + (q.y - p.y + s) * f - Math.sin(f * Math.PI) * s;
      ctx.strokeStyle = "#3b2a18"; ctx.lineWidth = Math.max(2, s * .07);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax - (q.x - p.x) * .15, ay - (q.y - p.y) * .15); ctx.stroke();
    }
    ctx.restore();
  };

  addEventListener("load", () => setTimeout(() => {
    const b = document.getElementById("btn-end-turn");
    const label = () => { b.textContent = paused ? "▶" : "⏸"; b.title = paused ? "Продолжить" : "Пауза"; };
    b.onclick = () => { paused = !paused; label(); };
    label();
    let last = performance.now();
    setInterval(() => { const n = performance.now(), dt = Math.min(.5, (n - last) / 1000); last = n; tick(dt); label(); }, 200);
  }, 0));
})();
