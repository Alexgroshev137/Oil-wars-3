/* Oil Wars — AI for the computer empires.
   Uses only public game state (same info the player sees). */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};

  /* Find articulation provinces in an enemy empire. Capturing one can split
     its connected territory and leave enemy armies in separate components. */
  OW.aiTerritoryCutScores = function (state, enemyPid) {
    const keys = state.cellList.filter(k => state.cells[k].owner === enemyPid);
    const allowed = new Set(keys), disc = new Map(), low = new Map();
    const parent = new Map(), subtreeSize = new Map(), subtreeArmy = new Map();
    const scores = new Map();
    let clock = 0;
    function dfs(key) {
      disc.set(key, ++clock); low.set(key, disc.get(key));
      const cell = state.cells[key];
      let size = 1, armyPower = cell.army && cell.army.owner === enemyPid ? cell.army.str : 0;
      let separatedBranches = 0, separatedArmy = 0, separatedSize = 0;
      let children = 0;
      for (const nk of OW.neighbors(state, key)) {
        if (!allowed.has(nk)) continue;
        if (!disc.has(nk)) {
          parent.set(nk, key); children++;
          const child = dfs(nk);
          size += child.size; armyPower += child.armyPower;
          low.set(key, Math.min(low.get(key), low.get(nk)));
          if (low.get(nk) >= disc.get(key)) {
            separatedBranches++;
            separatedArmy += child.armyPower;
            separatedSize += child.size;
          }
        } else if (parent.get(key) !== nk) {
          low.set(key, Math.min(low.get(key), disc.get(nk)));
        }
      }
      subtreeSize.set(key, size); subtreeArmy.set(key, armyPower);
      const isArticulation = parent.has(key) ? separatedBranches > 0 : children > 1;
      if (isArticulation) {
        const remainingArmy = Math.max(0, armyPower - (cell.army ? cell.army.str : 0) - separatedArmy);
        const armySides = (separatedArmy > 0 ? 1 : 0) + (remainingArmy > 0 ? 1 : 0);
        const smallIsolated = separatedSize <= Math.max(8, Math.floor(keys.length * .35));
        scores.set(key, separatedBranches * 38 + armySides * 18 + separatedArmy * (smallIsolated ? 5 : 2) + remainingArmy * 2);
      }
      return { size, armyPower };
    }
    for (const key of keys) if (!disc.has(key)) dfs(key);
    return scores;
  };

  /* Best guaranteed-win attack: oil, cultural liberation and strategic cuts. */
  OW.aiBestAttack = function (state, pid) {
    let best = null, bestScore = -1e9;
    const cutScores = new Map();
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid || !c.army || c.army.moved) continue;
      const A = c.army.str;
      for (const nk of OW.moveRange(state, k, 3)) {
        const n = state.cells[nk];
        if (!n || n.owner === pid) continue;
        const D = OW.defenseOf(state, nk, pid, A);
        const culturalShare = n.oil ? 0 : OW.cultureShare(n, pid);
        const paladinDuel = OW.isPaladinDuel(A, n, pid);
        if (A <= D && !paladinDuel) continue; // paladin-vs-paladin duel is the explicit exception
        let score = 0;
        if (n.oil) score += 120;                       // oil is the key strategic resource
        if (n.owner === -1) score += 55;                // expand into neutral land
        else score += 75 - D * 8;                      // hunt weak enemies
        if (culturalShare >= 0.5) score += 55 + culturalShare * 25; // liberate culturally related land
        if (n.owner >= 0) {
          if (!cutScores.has(n.owner)) cutScores.set(n.owner, OW.aiTerritoryCutScores(state, n.owner));
          score += cutScores.get(n.owner).get(nk) || 0; // sever enemy connections and strand armies
          const enemy = state.players[n.owner];
          const enemyProv = enemy.provinces || state.cellList.filter(k=>state.cells[k].owner===n.owner).length;
          const myProv = state.players[pid].provinces || 1;
          // Press the strongest rival, but finish off a weakened neighbour when possible.
          score += Math.min(24, enemyProv / Math.max(1,myProv) * 12);
          if (enemyProv <= 8) score += 24;
          if (enemy.gold > state.players[pid].gold * 1.5) score += 8;
        }
        const style = state.players[pid].aiStyle || "tactician";
        if (style === "aggressor" && n.owner >= 0) score += 24;
        if (style === "expansionist" && n.owner === -1) score += 20;
        if (style === "oil-seeker" && n.oil) score += 35;
        if (style === "tactician" && n.owner >= 0 && (D === 0 || A-D >= 2)) score += 14;
        score += (paladinDuel ? 8 : (A - D) * 4); // paladin duel is a guaranteed capture
        score += Math.random() * 6;
        if (score > bestScore) { bestScore = score; best = { from: k, to: nk }; }
      }
    }
    return best;
  };

  const armyUpkeep = (strength) => OW.UNITS[strength] ? OW.UNITS[strength].upkeep : 0;
  const upkeepDeltaForMerge = (a, b) => armyUpkeep(a + b) - armyUpkeep(a) - armyUpkeep(b);
  OW.aiMergeUpkeepDelta = upkeepDeltaForMerge;

  /* Reposition: move interior armies toward the frontier / toward oil. Merging
     is treated as an expensive commitment because a combined elite army can
     cost much more upkeep than the two separate formations. */
  OW.aiBestMove = function (state, pid) {
    // BFS distance fields over own cells
    const dFront = {}, dOil = {}, dCultureFront = {};
    let q = [];
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner !== pid) continue;
      const border = OW.neighbors(state, k).some((nk) => state.cells[nk].owner !== pid);
      if (border) { dFront[k] = 0; q.push(k); }
      const nearCulture = OW.neighbors(state, k).some((nk) => { const n = state.cells[nk]; return n.owner >= 0 && n.owner !== pid && !n.oil && OW.cultureShare(n, pid) >= 0.5; });
      if (nearCulture) dCultureFront[k] = 0;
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
    bfs(dCultureFront, dCultureFront);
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
      const curC = k in dCultureFront ? dCultureFront[k] : 999;
      for (const nk of OW.moveRange(state, k, 3)) {
        const n = state.cells[nk];
        if (n.owner !== pid || n.tower) continue;
        if (n.army && n.army.str + A > OW.C.MAX_ARMY) continue; // cannot merge > 4
        let score = -1;
        if (n.army) {
          const sum = A + n.army.str;
          const upkeepDelta = upkeepDeltaForMerge(A, n.army.str) * OW.cultureCostMultiplier(state, pid, nk);
          const economy = OW.economyOf(state, pid);
          const margin = economy.income - economy.upkeep;
          const targetFront = OW.neighbors(state, nk).some((ek) => {
            const enemy = state.cells[ek];
            return enemy && enemy.owner !== pid && sum > OW.defenseOf(state, ek, pid, sum);
          });
          // A merge is worthwhile when it creates a real attack option or
          // when its extra recurring upkeep is comfortably affordable.
          const affordable = upkeepDelta <= Math.max(0, margin - 2);
          if (targetFront || affordable) {
            const distance = nk in dFront ? dFront[nk] : 999;
            score = 27 - distance * 2 - Math.max(0, upkeepDelta) * (affordable ? 1.1 : 2.8);
            if (targetFront) score += 24;
            if (!affordable && targetFront) score -= Math.max(0, upkeepDelta - margin) * 1.5;
            score += Math.random() * 1.5;
          }
        } else {
          const nf = nk in dFront ? dFront[nk] : 999;
          const no = nk in dOil ? dOil[nk] : 999;
          const nc = nk in dCultureFront ? dCultureFront[nk] : 999;
          if (nc < curC) score = 48 - nc * 2 - nf * 0.5 + Math.random() * 2; // prepare a cultural liberation corridor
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
    const oilNear = (c) => OW.neighbors(state, c.key).filter((nk) => { const n = state.cells[nk]; return n.oil && n.owner === pid; }).length;
    const towerCount = cells.filter((c) => c.tower).length;
    if (towerCount < 5) {
      const cands = cells
        .filter((c) => !c.tower && !c.army && !c.oil && isBorder(c) && !(state.capitals || []).some((x) => x.key === c.key))
        .sort((a, b) => oilNear(b) - oilNear(a));
      for (const c of cands) {
        const towerCost = OW.towerCostAt(state, pid, c.key);
        if (OW.goldAt(state, pid, c.key) >= towerCost + 20) { OW.actions.buildTower(state, c.key, pid); break; }
      }
    }

    // Hire and upgrade with a real upkeep budget. High-level armies are
    // expensive investments: do not create them merely because the treasury
    // can pay the one-time recruitment price.
    const ordered = cells
      .filter((c) => !c.tower)
      .sort((a, b) => (b.oil ? 1 : 0) - (a.oil ? 1 : 0) || (isBorder(b) ? 1 : 0) - (isBorder(a) ? 1 : 0));
    for (const c of ordered) {
      if (state.phase === "over") break;
      const e = OW.economyOf(state, pid);
      const localGold = OW.goldAt(state, pid, c.key);
      const margin = e.income - e.upkeep;
      const reserve = Math.max(8, Math.ceil(e.income * 1.25));
      if (c.army) {
        if (c.army.str >= OW.C.MAX_ARMY || !isSafe(c)) continue;
        const next = c.army.str + 1;
        const cost = OW.recruitmentCostAt(state, pid, c.key, OW.costToLevel(1));
        const upkeepDelta = (armyUpkeep(next) - armyUpkeep(c.army.str)) * OW.cultureCostMultiplier(state, pid, c.key);
        const nearbyThreat = OW.neighbors(state, c.key).some((nk) => {
          const enemy = state.cells[nk];
          return enemy && enemy.owner >= 0 && enemy.owner !== pid && OW.defenseOf(state, nk, pid, c.army.str) >= c.army.str;
        });
        const elite = next >= 3;
        const upkeepAffordable = margin >= upkeepDelta + (elite ? 3 : 1);
        const treasurySafe = localGold >= cost + reserve;
        // Knights/paladins are only commissioned when there is a concrete
        // military reason nearby and the empire can sustain their upkeep.
        const strategicallyNeeded = !elite || nearbyThreat || (next === 4 && cells.filter(x => x.army && x.army.str >= 3).length < 1);
        if (treasurySafe && upkeepAffordable && strategicallyNeeded) {
          OW.actions.hire(state, c.key, pid);
        }
      } else {
        const cost = OW.recruitmentCostAt(state, pid, c.key, OW.costToLevel(1));
        // Peasants are the economical default; preserve enough income to pay
        // for existing armies before expanding the standing force.
        if (localGold >= cost + 5 && margin >= OW.UNITS[1].upkeep * OW.cultureCostMultiplier(state, pid, c.key) + 1) {
          OW.actions.hire(state, c.key, pid);
        }
      }
    }
  };

  /* One full AI turn for empire pid. */
  OW.aiTurn = function (state, pid) {
    if (state.phase === "over") return;
    const p = state.players[pid];
    if (!p || !p.alive) return;
    let guard = 0;
    while (guard++ < 24 && state.phase !== "over") {   // limited aggression per turn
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
