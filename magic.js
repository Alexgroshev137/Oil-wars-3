/* Сказочный вид: шагающие юниты, живое море и мягкий свет. Только отрисовка. */
(function () {
  const OW = globalThis.OW, walks = new Map(), STEP = 190;
  const now = () => performance.now();

  function path(s, from, to) {
    const prev = new Map([[from, null]]), q = [from];
    for (let i = 0; i < q.length && !prev.has(to); i++)
      for (const n of OW.neighbors(s, q[i])) if (!prev.has(n)) { prev.set(n, q[i]); q.push(n); }
    const out = [];
    for (let k = prev.has(to) ? to : null; k; k = prev.get(k)) out.unshift(k);
    return out;
  }
  function start(s, from, to) {
    const before = walks.get(from); walks.delete(from);
    const p = path(s, from, to);
    if (p.length < 2) return;
    // если юнит ещё идёт, новый отрезок продолжает старый путь
    walks.set(to, before ? { path: before.path.concat(p.slice(1)), t0: before.t0 } : { path: p, t0: now() });
    if (OW.render && OW.render.redraw) OW.render.redraw();
  }

  const move = OW.actions.move;
  OW.actions.move = function (s, from, to) {
    const r = move.apply(this, arguments);
    if (r && r.ok) start(s, from, to);
    return r;
  };
  const deploy = OW.actions.deployUnit;
  OW.actions.deployUnit = function (s, key, pid) { // нанятый в атаку выходит из соседней своей клетки
    const c = s.cells[key], attack = c && c.owner !== pid;
    const r = deploy.apply(this, arguments);
    if (r && r.ok && attack) {
      const home = OW.neighbors(s, key).find(n => s.cells[n].owner === pid);
      if (home) start(s, home, key);
    }
    return r;
  };

  OW.magic = {
    busy: () => walks.size > 0,
    // Где сейчас рисовать юнита, стоящего в клетке key.
    walk(key, end, toScreen, s) {
      const w = walks.get(key);
      if (!w) return end;
      const at = (now() - w.t0) / STEP, i = Math.floor(at);
      if (i >= w.path.length - 1) { walks.delete(key); return end; }
      const pt = k => { const [q, r] = OW.hex.parseKey(k), p = OW.hex.pixel(q, r, OW.C.BASE_HEX); return toScreen(p.x, p.y); };
      const a = pt(w.path[i]), b = pt(w.path[i + 1]), f = at - i;
      return { x: a.x + (b.x - a.x) * f + Math.sin(at * Math.PI * 2) * s * .05,
               y: a.y + (b.y - a.y) * f - Math.abs(Math.sin(at * Math.PI * 2)) * s * .22 };
    },
    sea(ctx, W, H, view) {
      const g = ctx.createLinearGradient(0, 0, W * .4, H);
      g.addColorStop(0, "#7fd0d8"); g.addColorStop(.5, "#3f9fc0"); g.addColorStop(1, "#2a5f9a");
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "rgba(255,255,255,.28)"; ctx.lineWidth = 1.5; ctx.lineCap = "round";
      const gap = 54, ox = ((view.x || 0) % gap + gap) % gap, oy = ((view.y || 0) % gap + gap) % gap;
      for (let y = oy - gap, row = 0; y < H + gap; y += gap, row++)
        for (let x = ox - gap + (row % 2) * gap / 2; x < W + gap; x += gap) {
          ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.quadraticCurveTo(x - 4, y - 5, x, y); ctx.quadraticCurveTo(x + 4, y - 5, x + 8, y); ctx.stroke();
        }
    },
    light(ctx, W, H) {
      const g = ctx.createRadialGradient(W * .3, H * .2, 0, W * .5, H * .5, Math.max(W, H) * .75);
      g.addColorStop(0, "rgba(255,226,140,.16)"); g.addColorStop(.55, "rgba(255,226,140,0)"); g.addColorStop(1, "rgba(50,20,90,.24)");
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
  };
})();
