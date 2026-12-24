/* Oil Wars — AI for the computer empires.
   Uses only public game state (same info the player sees). */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};

  /* Best guaranteed-win attack: neutrals first, then valuable/weak enemies, oil prioritized. */
  OW.aiBestAttack = function (state, pid) {
    let best = null, bestScore = -1e9;
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid || !c.army || c.army.moved) continue;
      const A = c.army.str;
      for (const nk of OW.moveRange(state, k, 3)) {
        const n = state.cells[nk];
        if (!n || n.owner === pid) continue;
        const D = OW.defenseOf(state, nk);
        if (A <= D) continue; // only strictly stronger armies can capture
        let score = 0;
        if (n.oil) score += 120;                       // oil is the key strategic resource
        if (n.owner === -1) score += 55;                // expand into neutral land
        else score += 75 - D * 8;                      // hunt weak enemies
        score += (A - D) * 3;       // prefer efficient attacks over bare ties
        score += Math.random() * 6;
        if (score > bestScore) { bestScore = score; best = { from: k, to: nk }; }
      }
    }
    return best;
  };

  /* Reposition: move interior armies toward the frontier / toward oil, merge armies (sum <= 4). */
  OW.aiBestMove = function (state, pid) {
    // BFS distance fields over own cells
    const dFront = {}, dOil = {};
    let q = [];
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid) continue;
      const border = OW.neighbors(state, k).some((nk) => state.cells[nk].owner !== pid);
      if (border) { dFront[k] = 0; q.push(k); }
      const nearOil = OW.neighbors(state, k).some((nk) => { const n = state.cells[nk]; return n.oil && n.owner !== pid; });
      if (nearOil) { if (!(k in dOil)) { dOil[k] = 0; } }
    }
    const bfs = (src, field) => {
      const qq = Object.keys(src).map((k) => k);
      for (const k of qq) field[k] = src[k];
      while (qq.length) {
        const k = qq.shift();
        for (const nk of OW.neighbors(state, k)) {
          const nc = state.cells[nk];
          if (nc.owner === pid && !(nk in field)) { field[nk] = field[k] + 1; qq.push(nk); }
        }
      }
    };
    bfs(dFront, dFront);
    // oil sources: own cells adjacent to unowned/enemy oil
    const oilSrc = {};
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid) continue;
      if (OW.neighbors(state, k).some((nk) => { const n = state.cells[nk]; return n.oil && n.owner !== pid; })) oilSrc[k] = 0;
    }
    bfs(oilSrc, dOil);

    let best = null, bestScore = -1;
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid || !c.army || c.army.moved) continue;
      const A = c.army.str;
      const curF = k in dFront ? dFront[k] : 999;
      const curO = k in dOil ? dOil[k] : 999;
      for (const nk of OW.moveRange(state, k, 3)) {
        const n = state.cells[nk];
        if (n.owner !== pid || n.tower) continue;
        if (n.army && n.army.str + A > OW.C.MAX_ARMY) continue; // cannot merge > 4
        let score = -1;
        if (n.army) {
          // merge with neighbor, prefer positions closer to the front
          score = 25 - (nk in dFront ? dFront[nk] : 999) * 2 + Math.random() * 2;
        } else {
          const nf = nk in dFront ? dFront[nk] : 999;
          const no = nk in dOil ? dOil[nk] : 999;
          if (no < curO) score = 60 - no * 3 - nf * 0.5 + Math.random() * 2;       // advance toward oil
          else if (curO < 999 && no === curO && nf < curF) score = 15 - nf + Math.random(); // close in on front
        }
        if (score > bestScore) { bestScore = score; best = { from: k, to: nk }; }
      }
    }
    return bestScore > 0 ? best : null;
  };

  /* Economy: towers on border (oil first) when rich; hire/upgrade while affordable. */
  OW.aiEconomy = function (state, pid) {
    const p = state.players[pid];
    if (!p.alive) return;
    const cells = state.cellList.map((k) => state.cells[k]).filter((c) => c.owner === pid);
    const isBorder = (c) => OW.neighbors(state, c.key).some((nk) => state.cells[nk].owner !== pid);
    const isSafe = (c) => !isBorder(c);
    const eco = OW.economyOf(state, pid);

    // towers: border provinces, oil first, keep a gold reserve
    const towerCount = cells.filter((c) => c.tower).length;
    if (towerCount < 3) {
      const cands = cells
        .filter((c) => !c.tower && !c.army && isBorder(c))
        .sort((a, b) => (b.oil ? 1 : 0) - (a.oil ? 1 : 0));
      for (const c of cands) {
        if (OW.goldAt(state, pid, c.key) >= OW.C.TOWER_COST + 20) { OW.actions.buildTower(state, c.key, pid); break; }
      }
    }

    // hire / upgrade: oil provinces first, then border, keep reserve, stay within upkeep budget
    const ordered = cells
      .filter((c) => !c.tower)
      .sort((a, b) => (b.oil ? 1 : 0) - (a.oil ? 1 : 0) || (isBorder(b) ? 1 : 0) - (isBorder(a) ? 1 : 0));
    for (const c of ordered) {
      if (state.phase === "over") break;
      const e = OW.economyOf(state, pid);
      if (c.army) {
        if (c.army.str < OW.C.MAX_ARMY && isSafe(c)) {
          const cost = OW.costToLevel(c.army.str + 1);
          if (OW.goldAt(state, pid, c.key) >= cost + 6 && e.upkeep + 1 <= e.income) OW.actions.hire(state, c.key, pid);
        }
      } else {
        const cost = OW.costToLevel(1);
        if (OW.goldAt(state, pid, c.key) >= cost + 8 && e.upkeep + 1 <= e.income) OW.actions.hire(state, c.key, pid);
      }
    }
  };

  /* One full AI turn for empire pid. */
  OW.aiTurn = function (state, pid) {
    if (state.phase === "over") return;
    const p = state.players[pid];
    if (!p || !p.alive) return;
    let guard = 0;
    while (guard++ < 10 && state.phase !== "over") {   // limited aggression per turn
      const atk = OW.aiBestAttack(state, pid);
      if (!atk) break;
      OW.actions.move(state, atk.from, atk.to);
    }
    guard = 0;
    while (guard++ < 80 && state.phase !== "over") {
      const mv = OW.aiBestMove(state, pid);
      if (!mv) break;
      OW.actions.move(state, mv.from, mv.to);
    }
    if (state.phase !== "over") OW.aiEconomy(state, pid);
  };
})();
