/* Процедурная природа: горы, озёра, лес. Только отрисовка, правила не меняются. */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};
  const TILT = 0.93;
  const rnd = (a, b) => { const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return v - Math.floor(v); };
  const poly = (ctx, pts, fill) => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } };

  // Внешний контур группы гексов: рёбра, встречающиеся один раз.
  function outline(group) {
    const B = OW.C.BASE_HEX, edges = new Map(), id = v => Math.round(v.x) + "," + Math.round(v.y);
    for (const o of group) {
      const p = OW.hex.pixel(o.q, o.r, B), c = OW.hex.corners(p.x, p.y, B);
      for (let i = 0; i < 6; i++) {
        const a = c[i], b = c[(i + 1) % 6], k = [id(a), id(b)].sort().join("|");
        if (edges.has(k)) edges.delete(k); else edges.set(k, [a, b]);
      }
    }
    const left = [...edges.values()], loops = [];
    while (left.length) {
      const [a, b] = left.pop(), loop = [a, b];
      for (;;) {
        const end = id(loop[loop.length - 1]);
        const i = left.findIndex(e => id(e[0]) === end || id(e[1]) === end);
        if (i < 0) break;
        const e = left.splice(i, 1)[0];
        loop.push(id(e[0]) === end ? e[1] : e[0]);
      }
      loop.pop(); loops.push(loop);
    }
    return loops;
  }

  // Плавный неровный берег. grow > 0 расширяет, < 0 сужает.
  function shore(ctx, loops, toScreen, s, grow) {
    const B = OW.C.BASE_HEX;
    ctx.beginPath();
    for (const loop of loops) {
      const pts = [];
      loop.forEach((a, i) => {
        const b = loop[(i + 1) % loop.length];
        for (const t of [0, .5]) {
          const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
          const p = toScreen(x, y), k = Math.round(x) * .37, m = Math.round(y) * .53;
          pts.push({ x: p.x + (rnd(k, m) - .5) * s * .26, y: p.y + (rnd(m, k) - .5) * s * .22 });
        }
      });
      const mid = (i) => { const a = pts[i % pts.length], b = pts[(i + 1) % pts.length]; return [(a.x + b.x) / 2, (a.y + b.y) / 2]; };
      ctx.moveTo(...mid(0));
      for (let i = 1; i <= pts.length; i++) { const c = pts[i % pts.length]; ctx.quadraticCurveTo(c.x, c.y, ...mid(i)); }
      ctx.closePath();
    }
    if (grow) { ctx.lineWidth = Math.abs(grow) * s; ctx.lineJoin = "round"; ctx.stroke(); }
  }

  function lake(ctx, group, toScreen, s) {
    const loops = outline(group);
    ctx.save();
    for (const [w, color] of [[.34, "#6f8f4c"], [.22, "#d8c58c"], [.08, "#8a7a55"]]) {
      ctx.strokeStyle = color; shore(ctx, loops, toScreen, s, w);
    }
    shore(ctx, loops, toScreen, s, 0); ctx.fillStyle = "#2b8ca8"; ctx.fill("evenodd");
    ctx.clip("evenodd");
    // мелководье, тень берега и глубина
    ctx.strokeStyle = "rgba(130,220,205,.55)"; shore(ctx, loops, toScreen, s, .42);
    const B = OW.C.BASE_HEX;
    for (const o of group) {
      const p = OW.hex.pixel(o.q, o.r, B), c = toScreen(p.x, p.y);
      const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, s);
      g.addColorStop(0, "rgba(8,55,95,.6)"); g.addColorStop(1, "rgba(8,55,95,0)");
      ctx.fillStyle = g; ctx.fillRect(c.x - s, c.y - s, s * 2, s * 2);
      ctx.strokeStyle = "rgba(225,250,255,.55)"; ctx.lineWidth = Math.max(1, s * .025); ctx.lineCap = "round";
      for (let i = 0; i < 4; i++) {
        const x = c.x + (rnd(o.q + i, o.r) - .5) * s * 1.2, y = c.y + (rnd(o.r, o.q + i) - .5) * s;
        const w = s * (.08 + rnd(i, o.q) * .1);
        ctx.beginPath(); ctx.moveTo(x - w, y); ctx.quadraticCurveTo(x, y - s * .05, x + w, y); ctx.stroke();
      }
    }
    ctx.restore();
  }

  function peak(ctx, x, y, w, h, seed, s) {
    const ax = x + (rnd(seed, 1) - .5) * w * .35, ay = y - h;
    const L = [x - w, y], R = [x + w, y], A = [ax, ay];
    const along = (from, t, j) => [from[0] + (A[0] - from[0]) * t + (rnd(seed, j) - .5) * w * .16, from[1] + (A[1] - from[1]) * t];
    const ridge = [ax + w * .16, y + s * .1];
    const l1 = along(L, .35, 2), l2 = along(L, .7, 3), r1 = along(R, .4, 4), r2 = along(R, .72, 5);
    ctx.fillStyle = "rgba(25,35,30,.28)";
    ctx.beginPath(); ctx.ellipse(x + w * .25, y, w * 1.05, s * .2, 0, 0, Math.PI * 2); ctx.fill();
    const lit = ctx.createLinearGradient(0, ay, 0, y);
    lit.addColorStop(0, "#c9c4b8"); lit.addColorStop(.6, "#8f8a80"); lit.addColorStop(1, "#6d7356");
    poly(ctx, [L, l1, l2, A, ridge], lit);
    const dark = ctx.createLinearGradient(0, ay, 0, y);
    dark.addColorStop(0, "#6b6f7a"); dark.addColorStop(.65, "#4a515a"); dark.addColorStop(1, "#444d3f");
    poly(ctx, [A, r2, r1, R, ridge], dark);
    // расщелины
    ctx.strokeStyle = "rgba(55,52,50,.45)"; ctx.lineWidth = Math.max(.7, s * .02);
    ctx.beginPath(); ctx.moveTo(l2[0], l2[1]); ctx.lineTo(x - w * .25, y - h * .25); ctx.lineTo(x - w * .32, y - h * .05); ctx.stroke();
    // снег с рваным краем
    const mix = (p, t) => [ax + (p[0] - ax) * t, ay + (p[1] - ay) * t];
    const sl = mix(l2, 1.15), sr = mix(r2, 1.15), m = [ax + w * .05, ay + h * .34];
    poly(ctx, [A, sl, [ax - w * .12, ay + h * .24], [ax - w * .04, ay + h * .42], m], "#fbfcf8");
    poly(ctx, [A, m, [ax + w * .14, ay + h * .25], sr], "#bfcde0");
  }

  function mountains(ctx, group, toScreen, s) {
    const loops = outline(group), B = OW.C.BASE_HEX;
    ctx.save();
    ctx.strokeStyle = "rgba(105,115,75,.9)"; shore(ctx, loops, toScreen, s, .24);
    shore(ctx, loops, toScreen, s, 0); ctx.fillStyle = "#77765f"; ctx.fill("evenodd");
    ctx.restore();
    const peaks = [];
    for (const o of group) {
      const p = OW.hex.pixel(o.q, o.r, B), c = toScreen(p.x, p.y), k = o.q * 7 + o.r * 13;
      peaks.push([c.x + s * (rnd(k, 8) - .5) * .2, c.y + s * .38, s * .72, s * (.95 + rnd(k, 9) * .55), k]);
      peaks.push([c.x - s * .46, c.y + s * .52, s * .38, s * (.4 + rnd(k, 10) * .25), k + 3]);
      peaks.push([c.x + s * .44, c.y + s * .58, s * .34, s * (.32 + rnd(k, 11) * .25), k + 5]);
    }
    peaks.sort((a, b) => a[1] - b[1]).forEach(p => peak(ctx, ...p, s));
  }

  function fir(ctx, x, y, h, light) {
    ctx.fillStyle = "rgba(20,40,25,.3)";
    ctx.beginPath(); ctx.ellipse(x + h * .18, y, h * .34, h * .11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#5b432c"; ctx.fillRect(x - h * .04, y - h * .2, h * .08, h * .2);
    for (let i = 0; i < 3; i++) {
      const top = y - h * (.55 + i * .23), base = y - h * (.12 + i * .22), w = h * (.32 - i * .07);
      poly(ctx, [[x, top], [x - w, base], [x, base]], light ? "#5f9a4c" : "#457f48");
      poly(ctx, [[x, top], [x, base], [x + w, base]], light ? "#3d7040" : "#285a3b");
    }
  }

  // Ели по краям клетки, чтобы центр оставался свободным для юнитов.
  function forest(ctx, c, x, y, s) {
    const spots = [[-.42, -.18], [-.16, -.4], [.18, -.42], [.44, -.16], [-.46, .22], [.45, .24], [-.18, .46], [.2, .48]];
    spots.forEach(([dx, dy], i) => {
      const h = s * (.34 + rnd(c.q + i, c.r) * .16);
      fir(ctx, x + dx * s + (rnd(c.r + i, c.q) - .5) * s * .1, y + dy * s * TILT + h * .25, h, rnd(i, c.q - c.r) > .5);
    });
  }

  OW.nature = {
    forest,
    draw(ctx, state, toScreen, s) {
      const all = state.obstacles || [], by = new Map(all.map(o => [OW.hex.key(o.q, o.r), o])), seen = new Set(), groups = [];
      for (const first of all) {
        if (seen.has(OW.hex.key(first.q, first.r))) continue;
        const group = [first]; seen.add(OW.hex.key(first.q, first.r));
        for (let i = 0; i < group.length; i++) for (const n of OW.hex.neighbors(group[i].q, group[i].r)) {
          const o = by.get(n.key);
          if (o && o.type === first.type && !seen.has(n.key)) { seen.add(n.key); group.push(o); }
        }
        groups.push(group);
      }
      groups.filter(g => g[0].type === "water").forEach(g => lake(ctx, g, toScreen, s));
      groups.filter(g => g[0].type !== "water").sort((a, b) => Math.min(...a.map(o => o.r)) - Math.min(...b.map(o => o.r))).forEach(g => mountains(ctx, g, toScreen, s));
    }
  };
})();
