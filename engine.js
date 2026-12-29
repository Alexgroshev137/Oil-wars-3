/* Oil Wars — engine: game state, economy, combat, towers, victory/defeat, save/load.
   Pure logic (no DOM) so it can be unit-tested in Node. */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};
  const C = () => OW.C;

  // Culture is stored as { playerId: percentage }. Oil provinces have no culture.
  OW.ensureCulture = function (cell) {
    if (!cell || cell.oil) { if (cell) cell.culture = null; return null; }
    if (!cell.culture || typeof cell.culture !== "object") {
      cell.culture = cell.owner >= 0 ? { [cell.owner]: 100 } : {};
    }
    let total = Object.values(cell.culture).reduce((n,v) => n + (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0), 0);
    if (total <= 0) { cell.culture = cell.owner >= 0 ? { [cell.owner]: 100 } : { "-1": 100 }; total = 100; }
    if (total > 0 && Math.abs(total - 100) > 0.001) {
      for (const id of Object.keys(cell.culture)) cell.culture[id] = Math.max(0, Number(cell.culture[id]) || 0) * 100 / total;
    }
    return cell.culture;
  };
  OW.cultureShare = function (cell, pid) {
    if (!cell || cell.oil) return 1;
    const culture = OW.ensureCulture(cell);
    return culture ? (Number(culture[pid]) || 0) / 100 : 0;
  };
  OW.provinceIncome = function (cell) {
    if (!cell) return 0;
    return cell.oil ? C().OIL_INCOME : C().NORMAL_INCOME * OW.cultureShare(cell, cell.owner);
  };
  OW.assimilateCell = function (cell) {
    if (!cell || cell.oil || cell.owner < 0) return;
    const culture = OW.ensureCulture(cell);
    const current = Number(culture[cell.owner]) || 0;
    if (current >= 100) return;
    // Five-stage assimilation: cautious settlement, initial growth, rapid
    // assimilation, slow final transition, then a small residual population.
    // Clamp each step to its boundary so a threshold is never skipped.
    let rate, cap;
    if (current < 5) rate = 1;
    else if (current < 30) rate = 3;
    else if (current < 80) rate = 5;
    else if (current < 95) { rate = 3; cap = 95; }
    else rate = 1;
    // The agreed progression allows the +3/+5 stages to cross 30% and 80%
    // naturally; the final +3 stage stops exactly at 95% before residual growth.
    const gain = Math.min(rate, (cap == null ? 100 : cap) - current, 100 - current);
    const foreignTotal = 100 - current;
    culture[cell.owner] = current + gain;
    for (const id of Object.keys(culture)) {
      if (Number(id) === cell.owner) continue;
      culture[id] = Math.max(0, (Number(culture[id]) || 0) * (foreignTotal - gain) / foreignTotal);
      if (culture[id] < 0.0001) delete culture[id];
    }
    // Correct floating-point drift without changing relative foreign shares.
    const sum = Object.values(culture).reduce((a,b) => a + b, 0);
    if (sum > 0) for (const id of Object.keys(culture)) culture[id] *= 100 / sum;
  };

  OW.projectedCultureShare = function (cell) {
    if (!cell || cell.oil) return 1;
    const projected = { ...cell, culture: { ...(OW.ensureCulture(cell) || {}) } };
    OW.assimilateCell(projected);
    return OW.cultureShare(projected, cell.owner);
  };

  /* ---------------- storage (LocalStorage in browser, in-memory in Node) ---------------- */
  const SAVE_KEY = "oilwars.save.v2";
  OW.SAVE_KEY = SAVE_KEY;
  const storage = (function () {
    if (typeof localStorage !== "undefined") return localStorage;
    const m = {};
    return {
      getItem: (k) => (k in m ? m[k] : null),
      setItem: (k, v) => { m[k] = String(v); },
      removeItem: (k) => { delete m[k]; },
    };
  })();

  OW.AUTOSAVE = true; // tests can set false to speed up simulations
  OW.save = function (state) {
    if (OW.AUTOSAVE === false) return true;
    try {
      // Undo snapshots are an in-memory, current-session feature. Persisting the
      // whole snapshot stack made every save grow with every action (and reload
      // serialized every previous map repeatedly).
      const persisted = Object.assign({}, state);
      delete persisted.undoHistory;
      storage.setItem(SAVE_KEY, JSON.stringify(persisted));
      return true;
    } catch (e) { return false; }
  };
  function assignPlayerColors(state) {
    if (!state || !state.players || !state.cellList || !OW.neighbors) return;
    const adjacency = state.players.map(() => new Set());
    for (const key of state.cellList) {
      const cell = state.cells[key]; if (!cell || cell.owner < 0) continue;
      for (const neighborKey of OW.neighbors(state, key)) {
        const neighbor = state.cells[neighborKey];
        if (neighbor && neighbor.owner >= 0 && neighbor.owner !== cell.owner) {
          adjacency[cell.owner].add(neighbor.owner);
          adjacency[neighbor.owner].add(cell.owner);
        }
      }
    }
    const candidates = OW.PLAYERS_DEF.map(player => player.color);
    const assigned = new Set(), usedColors = new Set();
    const order = state.players.map(player => player.id).sort((a,b) => adjacency[b].size-adjacency[a].size);
    const rgb = hex => [parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
    for (const id of order) {
      const neighbors = [...adjacency[id]].filter(other => assigned.has(other));
      let best = null, bestScore = -1;
      for (const color of candidates) {
        if (usedColors.has(color)) continue;
        const [r,g,b] = rgb(color);
        const score = neighbors.length ? Math.min(...neighbors.map(other => {
          const [rr,gg,bb] = rgb(state.players[other].color);
          return Math.hypot(r-rr,g-gg,b-bb);
        })) : 999 - Math.abs(candidates.indexOf(color)-id)*.01;
        if (score > bestScore) { bestScore = score; best = color; }
      }
      if (best) { state.players[id].color = best; assigned.add(id); usedColors.add(best); }
    }
  }

  OW.load = function () {
    try {
      const s = storage.getItem(SAVE_KEY);
      if (!s) return null;
      const st = JSON.parse(s);
      if (!st || !st.cells || !st.players || !st.cellList) return null;
      // Player colors are part of the saved identity of an empire. Never
      // recompute them from current borders on resume: AI expansion can change
      // adjacency while the player is away, but must not recolor every empire.
      st.players.forEach((player, index) => {
        if (!player.color) player.color = OW.PLAYERS_DEF[index] ? OW.PLAYERS_DEF[index].color : "#667085";
        // Repair legacy saves whose faction names no longer match their assigned colors.
        player.name = OW.factionNameForColor(player.color, index);
      });
      ensureCapitalRecords(st);
      return st;
    } catch (e) { return null; }
  };
  OW.hasSave = function () { return storage.getItem(SAVE_KEY) != null; };
  OW.clearSave = function () { try { storage.removeItem(SAVE_KEY); } catch (e) {} };

  /* ---------------- helpers ---------------- */
  OW.log = function (state, type, text) {
    state.log.unshift({ type, text, round: state.round });
    if (state.log.length > 250) state.log.length = 250;
  };

  OW.cell = (state, key) => state.cells[key];
  OW.neighbors = function (state, key) {
    const [q, r] = OW.hex.parseKey(key);
    const out = [];
    for (const n of OW.hex.neighbors(q, r)) if (state.cells[n.key]) out.push(n.key);
    return out;
  };
  OW.adjacent = function (state, a, b) {
    const [q1, r1] = OW.hex.parseKey(a), [q2, r2] = OW.hex.parseKey(b);
    const dq = q2 - q1, dr = r2 - r1;
    return OW.hex.DIRS.some((d) => d[0] === dq && d[1] === dr);
  };

  /* Reachable destinations: at most 3 hex steps. The route may cross only
     empty friendly provinces; neutral/enemy land is a destination, never a route. */
  OW.moveRange = function (state, fromKey, maxSteps) {
    const from = state.cells[fromKey];
    if (!from || !from.army) return [];
    const pid = from.army.owner;
    const distance = new Map([[fromKey, 0]]);
    const queue = [fromKey], out = [];
    for (let head = 0; head < queue.length; head++) {
      const key = queue[head], d = distance.get(key);
      if (d >= maxSteps) continue;
      for (const nk of OW.neighbors(state, key)) {
        if (distance.has(nk)) continue;
        const c = state.cells[nk];
        const nd = d + 1;
        if (c.owner === pid) {
          // Friendly towers may be crossed, but never used as destinations.
          if (c.tower) {
            distance.set(nk, nd);
            queue.push(nk);
            continue;
          }
          // Friendly armies do not block movement: they may be crossed,
          // entered (to merge), or used as intermediate route cells.
          out.push(nk);
          distance.set(nk, nd);
          queue.push(nk);
        } else {
          // Hostile/neutral cells are final destinations only, and only when
          // the moving army can defeat the complete province defense (A > D).
          // Never enqueue hostile cells: they cannot be used as route segments.
          if (from.army.str > OW.defenseOf(state, nk, pid, from.army.str) || OW.isPaladinDuel(from.army.str, c, pid)) out.push(nk);
          distance.set(nk, nd); // seen, but deliberately not queued
        }
      }
    }
    return out;
  };

  /* Connected territories each have an independent treasury. Balances are split
     proportionally to economic power when a component is cut off, and merged when
     components reconnect. */
  OW.syncEconomies = function (state) {
    // Migrate old 3.18 saves: original owner culture is the best available baseline.
    for (const k of state.cellList) OW.ensureCulture(state.cells[k]);
    const oldMap = state.economyMap && typeof state.economyMap === "object" ? state.economyMap : {};
    const oldCaps = Array.isArray(state.capitals) ? state.capitals.map(x => ({...x})) : [];
    const oldFunds = state.economies && typeof state.economies === "object" ? state.economies : {};
    const newMap = {}, newFunds = {};
    for (const player of state.players) {
      const pid = player.id;
      const unseen = new Set(state.cellList.filter(k => state.cells[k] && state.cells[k].owner === pid));
      const components = [];
      while (unseen.size) {
        const first = unseen.values().next().value, stack = [first], keys = [];
        unseen.delete(first);
        while (stack.length) {
          const k = stack.pop(); keys.push(k);
          for (const n of OW.neighbors(state, k)) if (unseen.has(n)) { unseen.delete(n); stack.push(n); }
        }
        const anchor = keys.slice().sort()[0];
        // Economic weight is the exact sum of current provincial income.
        // Do not impose a minimum weight of one coin: that over-allocates
        // treasury to tiny/low-culture enclaves when a state is split.
        const power = keys.reduce((v,k) => v + OW.provinceIncome(state.cells[k]), 0);
        components.push({ anchor, keys, power: Math.max(0, power) });
        for (const k of keys) newMap[k] = anchor;
      }
      if (!components.length) { player.gold = 0; continue; }

      // Rebuild every new component from the old component balances. A split
      // distributes one old balance exactly once, proportionally to economic power.
      const destinationsByOld = new Map();
      for (const comp of components) for (const k of comp.keys) {
        const oldId = oldMap[k];
        if (oldId != null) {
          const set = destinationsByOld.get(String(oldId)) || new Set();
          set.add(comp.anchor); destinationsByOld.set(String(oldId), set);
        }
      }
      const componentBalances = new Map(components.map(c => [c.anchor, 0]));
      let matchedOldBalance = false;
      const allocateWholeCoins = (amount, targets) => {
        // Normally use summed economic income. If every target has zero
        // income, fall back to province count so the treasury is still
        // distributed deterministically and no coins disappear.
        const hasEconomicPower = targets.some(c => c.power > 0);
        const weight = comp => hasEconomicPower ? comp.power : comp.keys.length;
        const totalPower = targets.reduce((sum,c) => sum + weight(c), 0) || 1;
        const shares = targets.map(comp => {
          const exact = amount * weight(comp) / totalPower;
          const base = Math.floor(exact);
          return { comp, base, remainder: exact - base };
        });
        let left = amount - shares.reduce((sum,x) => sum + x.base, 0);
        shares.sort((a,b) => b.remainder - a.remainder || String(a.comp.anchor).localeCompare(String(b.comp.anchor)));
        for (let i = 0; i < shares.length && left > 0; i++, left--) shares[i].base++;
        for (const x of shares) componentBalances.set(x.comp.anchor, componentBalances.get(x.comp.anchor) + x.base);
      };
      for (const [oldId, destinationAnchors] of destinationsByOld.entries()) {
        const raw = oldFunds[pid + ':' + oldId];
        if (raw == null || !Number.isFinite(Number(raw))) continue;
        matchedOldBalance = true;
        const amount = Math.max(0, Math.floor(Number(raw) + 1e-9));
        const targets = components.filter(c => destinationAnchors.has(c.anchor));
        if (targets.length) allocateWholeCoins(amount, targets);
      }
      if (!matchedOldBalance) {
        const fallback = Number(player.gold);
        const seed = Number.isFinite(fallback) && fallback > 0 ? Math.max(0, Math.floor(fallback + 1e-9)) : 0;
        allocateWholeCoins(seed, components);
      }
      for (const comp of components) newFunds[pid + ':' + comp.anchor] = Math.max(0, Math.floor(componentBalances.get(comp.anchor) || 0));
      player.gold = components.reduce((sum,c) => sum + newFunds[pid + ':' + c.anchor], 0);
    }
    state.economyMap = newMap;
    state.economies = newFunds;
    reconcileCapitals(state, oldMap, oldCaps);
    state._logisticsDistanceCache = {};
    state._recruitLogisticsCache = {};
    state._cultureCostCache = {};
  };
  OW.goldAt = function(state, pid, key) {
    OW.syncEconomies(state);
    const anchor = state.economyMap && state.economyMap[key]; const value = anchor ? Number(state.economies && state.economies[pid + ':' + anchor]) : 0; return Number.isFinite(value) ? Math.max(0, value) : 0;
  };
  // Military expenses scale with the average titular-culture share of each
  // connected treasury. Oil provinces have no culture and are excluded.
  OW.cultureCostMultiplier = function(state, pid, key) {
    if (!state.economyMap || state.economyMap[key] == null) OW.syncEconomies(state);
    const anchor=state.economyMap && state.economyMap[key];
    if(anchor==null) return 2;
    if(!state._cultureCostCache) state._cultureCostCache={};
    const cacheKey=pid+':'+anchor;
    if(state._cultureCostCache[cacheKey]!=null) return state._cultureCostCache[cacheKey];
    let total=0,share=0;
    for(const k of state.cellList){
      const c=state.cells[k];
      if(c.owner!==pid || c.oil || state.economyMap[k]!==anchor) continue;
      total++; share+=OW.cultureShare(c,pid);
    }
    const value=total ? 1+(1-share/total) : 1;
    state._cultureCostCache[cacheKey]=value;
    return value;
  };
  OW.militaryCostAt = function(state, pid, key, baseCost) {
    return Math.round(baseCost * OW.cultureCostMultiplier(state, pid, key));
  };
  // Return the capital-distance measured from the capital belonging to the
  // connected treasury that actually funds this purchase. Disconnected
  // components must never borrow a closer capital from another treasury.
  OW.capitalDistanceFromFundingAt = function(state, pid, key, fundingKey) {
    const target = state.cells[key];
    const fund = state.cells[fundingKey];
    if (!target || !fund || fund.owner !== pid) return 0;
    if (!state._logisticsDistanceCache) state._logisticsDistanceCache = {};
    const componentAnchor = state.economyMap && state.economyMap[fundingKey];
    const cacheKey = String(pid) + ':' + String(componentAnchor || fundingKey);
    let field = state._logisticsDistanceCache[cacheKey];
    if (!field) {
      const capital = (state.capitals || []).find(cap => cap.owner === pid && state.cells[cap.key] &&
        state.cells[cap.key].owner === pid && (state.economyMap && state.economyMap[cap.key]) === (componentAnchor || fundingKey));
      field = new Map();
      if (capital) {
        const queue = [capital.key]; field.set(capital.key, 0);
        for (let head=0; head<queue.length; head++) {
          const here=queue[head], d=field.get(here);
          for (const nk of OW.neighbors(state,here)) {
            const c=state.cells[nk];
            if (!c || c.owner !== pid || field.has(nk)) continue;
            field.set(nk,d+1); queue.push(nk);
          }
        }
      }
      state._logisticsDistanceCache[cacheKey]=field;
    }
    if (!field.size) return 0; // partisan component: no capital surcharge
    if (target.owner === pid) return field.has(key) ? field.get(key) : 0;
    let best=Infinity;
    for (const nk of OW.neighbors(state,key)) {
      const c=state.cells[nk];
      if (c && c.owner===pid && field.has(nk)) best=Math.min(best,field.get(nk)+1);
    }
    return Number.isFinite(best) ? best : 0;
  };
  OW.capitalDistanceAt = function(state, pid, key) {
    const target=state.cells[key];
    if (!target) return 0;
    const fundingKeys = target.owner === pid ? [key] : OW.neighbors(state,key).filter(nk => state.cells[nk] && state.cells[nk].owner===pid);
    if (!fundingKeys.length) return 0;
    return Math.min(...fundingKeys.map(fk => OW.capitalDistanceFromFundingAt(state,pid,key,fk)));
  };
  // Simple recruitment logistics: BFS only through the funding component's
  // own territory. A hostile/neutral deployment cell is one final step beyond
  // an adjacent owned cell and is never traversed.
  OW.recruitmentLogisticsFieldFromFunding = function(state,pid,fundingKey) {
    const fund=state.cells[fundingKey];
    if(!fund || fund.owner!==pid) return null;
    const anchor=state.economyMap && state.economyMap[fundingKey];
    if(anchor==null) return null;
    const capital=(state.capitals||[]).find(cap=>cap.owner===pid &&
      state.cells[cap.key] && state.cells[cap.key].owner===pid &&
      state.economyMap[cap.key]===anchor);
    if(!capital) return null;
    if(!state._logisticsDistanceCache) state._logisticsDistanceCache={};
    const cacheKey=pid+':'+anchor;
    if(state._logisticsDistanceCache[cacheKey]) return state._logisticsDistanceCache[cacheKey];
    const distance=new Map([[capital.key,0]]), queue=[capital.key];
    for(let head=0;head<queue.length;head++){
      const here=queue[head], nextDistance=distance.get(here)+1;
      for(const nk of OW.neighbors(state,here)){
        const c=state.cells[nk];
        if(!c || c.owner!==pid || distance.has(nk)) continue;
        distance.set(nk,nextDistance); queue.push(nk);
      }
    }
    state._logisticsDistanceCache[cacheKey]=distance;
    return distance;
  };
  OW.recruitmentLogisticsMultiplierFromFundingAt = function(state,pid,key,fundingKey) {
    const fund=state.cells[fundingKey], target=state.cells[key];
    if(!fund || fund.owner!==pid || !target) return 1;
    const field=OW.recruitmentLogisticsFieldFromFunding(state,pid,fundingKey);
    if(!field) return 1;
    let distance=field.has(key) ? field.get(key) : Infinity;
    if(target.owner!==pid){
      distance=Infinity;
      for(const nk of OW.neighbors(state,key)){
        const c=state.cells[nk];
        if(c && c.owner===pid && field.has(nk)) distance=Math.min(distance,field.get(nk)+1);
      }
    }
    if(!Number.isFinite(distance)) return 1;
    return 1+Math.floor(distance/3)*0.10;
  };
  OW.logisticsMultiplierFromFundingAt = function(state,pid,key,fundingKey) {
    return OW.recruitmentLogisticsMultiplierFromFundingAt(state,pid,key,fundingKey);
  };
  OW.logisticsMultiplierAt = function(state,pid,key,fundingKey) {
    if(fundingKey) return OW.logisticsMultiplierFromFundingAt(state,pid,key,fundingKey);
    const target=state.cells[key];
    if(!target) return 1;
    const fundingKeys=target.owner===pid?[key]:
      OW.neighbors(state,key).filter(nk=>state.cells[nk] && state.cells[nk].owner===pid);
    if(!fundingKeys.length) return 1;
    return Math.min(...fundingKeys.map(fk=>OW.logisticsMultiplierFromFundingAt(state,pid,key,fk)));
  };
  OW.recruitmentCostAt = function(state,pid,key,baseCost,fundingKey) {
    const sourceKey=fundingKey || key;
    const culture=OW.cultureCostMultiplier(state,pid,sourceKey);
    const logistics=OW.logisticsMultiplierFromFundingAt(state,pid,key,sourceKey);
    return Math.round(baseCost*culture*logistics);
  };
  // Tower construction uses the same cultural and capital-distance multipliers as recruitment.
  OW.towerCostAt = function(state,pid,key) {
    const culture=OW.cultureCostMultiplier(state,pid,key);
    const logistics=OW.logisticsMultiplierFromFundingAt(state,pid,key,key);
    return Math.round(C().TOWER_COST*culture*logistics);
  };
  // Exact recruitment quote. For hostile/neutral targets, evaluate each
  // adjacent connected treasury independently and choose the cheapest
  // affordable quote; if none is affordable, return the cheapest quote.
  OW.recruitmentQuoteAt = function(state,pid,key,baseCost) {
    if(!state.economyMap || !state.economies) OW.syncEconomies(state);
    const cell=state.cells[key];
    if(!cell) return null;
    const fundingKeys=cell.owner===pid?[key]:
      OW.neighbors(state,key).filter(nk=>state.cells[nk] && state.cells[nk].owner===pid);
    if(!fundingKeys.length) return {fundingKey:null,base:baseCost,cost:baseCost,surcharge:0};
    const quotes=[];
    for(const fundingKey of fundingKeys){
      const logistics=OW.logisticsMultiplierFromFundingAt(state,pid,key,fundingKey);
      const culture=OW.cultureCostMultiplier(state,pid,fundingKey);
      const total=Math.round(baseCost*culture*logistics);
      const anchor=state.economyMap && state.economyMap[fundingKey];
      const gold=anchor==null?0:Number(state.economies && state.economies[pid+':'+anchor])||0;
      quotes.push({fundingKey,base:baseCost,cost:total,surcharge:Math.max(0,total-baseCost),
        multiplier:culture*logistics,cultureMultiplier:culture,logisticsMultiplier:logistics,
        affordable:gold+1e-7>=total});
    }
    const affordable=quotes.filter(q=>q.affordable).sort((a,b)=>a.cost-b.cost || String(a.fundingKey).localeCompare(String(b.fundingKey)));
    return affordable[0] || quotes.sort((a,b)=>a.cost-b.cost || String(a.fundingKey).localeCompare(String(b.fundingKey)))[0];
  };
  function territoryComponents(state,pid) {
    const unseen=new Set(state.cellList.filter(k=>state.cells[k].owner===pid)), out=[];
    while(unseen.size){ const first=unseen.values().next().value, q=[first], keys=[]; unseen.delete(first);
      while(q.length){ const k=q.pop(); keys.push(k); for(const nk of OW.neighbors(state,k)){ if(unseen.has(nk)){unseen.delete(nk);q.push(nk);} } }
      out.push(keys);
    } return out;
  }
  function geographicCenterKey(state,keys) {
    if(!keys.length) return null;
    // Capitals may only occupy ordinary provinces. Prefer the non-oil cell
    // closest to the component's geographic center; an all-oil component
    // remains capital-less rather than placing a capital on an oil field.
    const candidates=keys.filter(k=>state.cells[k] && !state.cells[k].oil && !state.cells[k].tower);
    if(!candidates.length) return null;
    const center=keys.reduce((a,k)=>({q:a.q+state.cells[k].q,r:a.r+state.cells[k].r}),{q:0,r:0}); center.q/=keys.length; center.r/=keys.length;
    return candidates.reduce((best,k)=>{const c=state.cells[k],d=(c.q-center.q)**2+(c.r-center.r)**2; return !best||d<best.d?{key:k,d}:best;},null).key;
  }
  function reconcileCapitals(state, oldMap, oldCaps) {
    if (!Array.isArray(state.capitals)) state.capitals = [];
    const next = [];
    for (const player of state.players) {
      const pid = player.id;
      const comps = territoryComponents(state,pid);
      const oldPower = new Map();
      for (const k of state.cellList) {
        const c = state.cells[k], oldId = oldMap && oldMap[k];
        if (c && c.owner === pid && oldId != null) oldPower.set(String(oldId),(oldPower.get(String(oldId))||0)+OW.provinceIncome(c));
      }
      for (const keys of comps) {
        const keySet = new Set(keys);
        const candidates = oldCaps.filter(cap => cap.owner === pid && keySet.has(cap.key) && state.cells[cap.key] && !state.cells[cap.key].oil && !state.cells[cap.key].tower);
        let chosen = null;
        if (candidates.length) {
          // A founded capital survives even if its territory later shrinks to
          // one or two provinces. Only a merge may consolidate capitals.
          candidates.sort((a,b) => {
            const pa = oldPower.get(String(oldMap[a.key])) || 0;
            const pb = oldPower.get(String(oldMap[b.key])) || 0;
            return pb-pa || String(a.key).localeCompare(String(b.key));
          });
          chosen = candidates[0].key;
        } else if (keys.length >= 3) {
          // A newly isolated component, or a component whose capital was
          // captured/destroyed, founds a replacement only at 3+ provinces.
          // One- and two-province components remain partisan and capital-less.
          chosen = geographicCenterKey(state,keys);
        }
        if (chosen) next.push({owner:pid,key:chosen});
      }
    }
    state.capitals = next;
  }

  function ensureCapitalRecords(state) {
    if(!Array.isArray(state.capitals)) state.capitals=[];
    reconcileCapitals(state, state.economyMap || {}, state.capitals);

  }
  function relocateLostCapital(state, oldOwner) {
    // Capital reconciliation is performed by syncEconomies after ownership changes.
  }
  OW.canAffordAt = function(state, pid, key, cost) {
    // Small epsilon handles binary floating-point residue at exact prices
    // (for example 9.999999999999998 for a 10-coin peasant).
    return OW.goldAt(state, pid, key) + 1e-7 >= cost;
  };
  OW.changeGoldAt = function(state, pid, key, delta) {
    OW.syncEconomies(state);
    const anchor = state.economyMap[key]; if (!anchor) return;
    const id = pid + ':' + anchor; const current = Number(state.economies[id]); state.economies[id] = Math.max(0, Math.floor((Number.isFinite(current) ? current : 0) + Math.round(delta) + 1e-9));
    state.players[pid].gold = Object.keys(state.economies).filter(k => k.startsWith(pid + ':')).reduce((v,k) => v + state.economies[k], 0);
  };

  OW.countProvinces = function (state, pid) {
    let total = 0, oil = 0, towers = 0, armyPower = 0;
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner === pid) {
        total++;
        if (c.oil) oil++;
        if (c.tower) towers++;
        if (c.army) armyPower += c.army.str;
      }
    }
    return { total, oil, towers, armyPower };
  };

  OW.economyOf = function (state, pid) {
    const p = OW.countProvinces(state, pid);
    return {
      normal: p.total - p.oil,
      oil: p.oil,
      income: state.cellList.reduce((sum,k) => { const c = state.cells[k]; return sum + (c.owner === pid ? OW.provinceIncome(c) : 0); }, 0),
      upkeep: OW.economyForecast(state, pid).upkeep,
    };
  };

  /* A former/foreign culture can create a corridor for its people: when the
     attacker owns at least half of the target province's culture, adjacent
     support from the occupier is ignored. The garrison and tower on the target
     itself always remain effective. */
  OW.hasCulturalPenetration = function (state, key, attackerPid) {
    const cell = state.cells[key];
    return !!cell && cell.owner >= 0 && cell.owner !== attackerPid &&
      !cell.oil && OW.cultureShare(cell, attackerPid) >= 0.5;
  };

  /* Defense of a province: its own tower/garrison and strongest adjacent
     friendly support. Towers and armies support neighboring provinces of
     their owner regardless of the culture on the support cell. Cultural
     penetration is checked on the attacked province and bypasses all adjacent
     support, while a garrison/tower on the target itself remains effective. */
  OW.defenseBreakdown = function (state, key, attackerPid, attackerStrength) {
    const c = state.cells[key];
    if (!c) return { garrison:0, ownTower:0, ownCapital:0, adjacentSupport:0, total:0 };
    const garrison = c.army ? c.army.str : 0;
    const ownTower = c.tower ? C().TOWER_DEFENSE : 0;
    const ownCapital = (state.capitals || []).some(x => x.owner === c.owner && x.key === key) ? 1 : 0;
    let support = 0;
    const culturallyPenetrated = attackerPid != null && OW.hasCulturalPenetration(state, key, attackerPid);
    if (!culturallyPenetrated && c.owner >= 0) for (const nk of OW.neighbors(state, key)) {
      const nc = state.cells[nk];
      if (nc && nc.owner === c.owner) {
        // Each neighboring source contributes only its strongest defense.
        // Across all sources, only the single strongest support is applied:
        // capital (1) + peasant (1) is still 1, never 2.
        if (attackerStrength === C().MAX_ARMY && nc.army &&
            nc.army.str === C().MAX_ARMY && nc.army.owner !== attackerPid) continue;
        const isNeighborCapital = (state.capitals || []).some(cap => cap.owner === c.owner && cap.key === nk);
        const strength = Math.max(
          nc.tower ? C().TOWER_DEFENSE : 0,
          nc.army ? nc.army.str : 0,
          isNeighborCapital ? 1 : 0
        );
        support = Math.max(support, strength);
      }
    }
    return { garrison, ownTower, ownCapital, adjacentSupport:support,
      total:Math.max(garrison, ownTower, ownCapital, support) };
  };
  OW.defenseOf = function (state, key, attackerPid, attackerStrength) {
    return OW.defenseBreakdown(state, key, attackerPid, attackerStrength).total;
  };

  /* A paladin duel is the one deliberate exception to ordinary strength math:
     when a paladin attacks an enemy paladin, the attacker wins the duel. */
  OW.isPaladinDuel = function (attackerStrength, target, attackerOwner) {
    return attackerStrength === C().MAX_ARMY && !!target && target.owner >= 0 &&
      target.owner !== attackerOwner && !!target.army && target.army.str === C().MAX_ARMY;
  };

  /* Battle prediction: normally A > D; in a paladin duel the attacker wins. */
  OW.predict = function (state, fromKey, toKey) {
    const from = state.cells[fromKey], to = state.cells[toKey];
    const A = from && from.army ? from.army.str : 0;
    const D = to ? OW.defenseOf(state, toKey, from && from.army ? from.army.owner : null, A) : 0;
    const paladinDuel = OW.isPaladinDuel(A, to, from && from.army ? from.army.owner : -1);
    return { A, D, win: A > D || paladinDuel, remain: paladinDuel ? A : A - D, paladinDuel };
  };

  /* ---------------- new game ---------------- */
  OW.newGame = function (seed) {
    if (seed == null) seed = (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0;
    seed = seed >>> 0;
    const map = OW.genMap(seed);
    const players = OW.PLAYERS_DEF.map((d, i) => ({
      id: i, name: d.name, color: d.color, isAI: d.isAI, alive: true, aiStyle: d.isAI ? ["aggressor","expansionist","oil-seeker","tactician"][i % 4] : null,
      gold: C().START_GOLD, lastEconomy: null,
    }));
    const state = {
      version: 1, seed, round: 1, phase: "player",
      R: map.R, cells: map.cells, cellList: map.cellList, obstacles: map.obstacles || [],
      players, capitals: [], selected: null, hover: null,
      winner: null, endReason: null, dominationContinued: false, dominationPromptAsked: false, log: [], undoHistory: [],
    };
    // shuffle which empire gets which whole territory
    // (the first generated capital sits near the map center and is naturally weaker)
    const capOrder = OW.shuffle(map.capitals.map((_, i) => i), Math.random);
    const ownerMap = {}; // gen-owner -> player slot
    map.capitals.forEach((cap, idx) => { ownerMap[cap.owner] = capOrder[idx]; });
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (c.owner >= 0) c.owner = ownerMap[c.owner];
      c.culture = c.oil ? null : (c.owner >= 0 ? { [c.owner]: 100 } : { "-1": 100 });
    }
    // Give every empire a unique, high-contrast color; favor separation between neighbors.
    assignPlayerColors(state);
    // Keep faction labels synchronized with the final high-contrast color assignment.
    state.players.forEach(player => { player.name = OW.factionNameForColor(player.color, player.id); });
    for (const cap of map.capitals) {
      const slot = ownerMap[cap.owner];
      const c = map.cells[cap.key];
      c.army = { owner: slot, str: 1, moved: false };
    }
    // Initial territories of 3+ provinces receive a capital. One- and
    // two-province isolated starts are partisan and operate without logistics
    // distance surcharge. A founded capital is retained if its territory shrinks.
    for (const p of players) for (const keys of territoryComponents(state,p.id)) {
      if (keys.length < 3) continue;
      const key = geographicCenterKey(state,keys); if (key) state.capitals.push({owner:p.id,key});
    }
    // one extra peasant somewhere in each realm (not on the capital)
    for (let i = 0; i < players.length; i++) {
      const own = state.cellList.filter((k) => state.cells[k].owner === i && !state.cells[k].army);
      if (own.length) {
        const k = own[Math.floor(Math.random() * own.length)];
        state.cells[k].army = { owner: i, str: 1, moved: false };
      }
    }
    OW.syncEconomies(state);
    OW.log(state, "info", "Новая партия! Захватывайте нейтральные земли, берегите нефть и стройте башни. Удачи!");
    OW.checkEnd(state);
    OW.save(state);
    return state;
  };

  /* ---------------- end of game ---------------- */
  OW.checkEnd = function (state) {
    const n = state.players.length;
    const tot = new Array(n).fill(0), oils = new Array(n).fill(0);
    for (const k of state.cellList) {
      const o = state.cells[k].owner;
      if (o >= 0) { tot[o]++; if (state.cells[k].oil) oils[o]++; }
    }
    for (const p of state.players) {
      p.alive = tot[p.id] > 0;
      p.provinces = tot[p.id];
      p.oils = oils[p.id];
    }
    if (state.phase === "over") return;
    const total = state.cellList.length;
    const mine = tot[0];
    if (mine === 0) {
      state.phase = "over"; state.winner = -1; state.endReason = "eliminated";
      OW.log(state, "warn", "Вы потеряли все провинции — поражение.");
      return;
    }
    const enemiesAlive = state.players.slice(1).some((p) => p.alive);
    if (!enemiesAlive) {
      state.phase = "over"; state.winner = 0; state.endReason = "elimination";
      OW.log(state, "ok", "Все соперники уничтожены. ПОБЕДА!");
      return;
    }
    if (mine / total >= C().DOMINATION && !state.dominationContinued) {
      state.phase = "over"; state.winner = 0; state.endReason = "domination-prompt";
      state.dominationPromptAsked = false;
      OW.log(state, "ok", "Вы контролируете не менее 75% карты (" + mine + "/" + total + "). Можно завершить партию победой или продолжить завоевание.");
      return;
    }
  };

  function afterAction(state) {
    OW.checkEnd(state);
    OW.save(state);
    if (typeof OW.onChange === "function") OW.onChange(state);
  }

  /* ---------------- actions ---------------- */
  OW.actions = {};
  function recordUndo(state) {
    if (state.phase !== "player") return;
    if (!Array.isArray(state.undoHistory)) state.undoHistory = [];
    // Clone only the game state, never the undo stack itself. The old code
    // recursively embedded previous snapshots in each new snapshot.
    const source = Object.assign({}, state);
    delete source.undoHistory;
    const snapshot = typeof structuredClone === "function"
      ? structuredClone(source)
      : JSON.parse(JSON.stringify(source));
    state.undoHistory.push(snapshot);
    // Bound memory use on very long turns while retaining ample undo depth.
    if (state.undoHistory.length > 40) state.undoHistory.shift();
  }
  OW.undo = function(state) {
    if (state.phase !== "player" || !state.undoHistory || !state.undoHistory.length)
      return { ok:false, msg:"Нет действий для отмены в этом ходу" };
    const history = state.undoHistory;
    const previous = history.pop();
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, previous);
    // Keep the remaining undo stack outside snapshots, so repeated undo works
    // without recursively cloning the stack into every saved state.
    state.undoHistory = history;
    // Placement modes, map selection and hover are transient UI state. Never
    // resurrect them from an action snapshot when undoing a game action.
    state.deployMode = null;
    state.selected = null;
    state.hover = null;
    OW.save(state);
    if (typeof OW.onChange === "function") OW.onChange(state);
    return { ok:true };
  };

  /* Hire a peasant (empty own province) or upgrade existing army. pid defaults to human. */
  OW.actions.hire = function (state, key, pid) {
    if (pid == null) pid = 0;
    const c = state.cells[key];
    if (!c) return { ok: false, msg: "Нет такой провинции" };
    if (c.owner !== pid) return { ok: false, msg: "Это не ваша провинция" };
    if (c.tower) return { ok: false, msg: "На провинции с башней нельзя размещать войска" };
    const p = state.players[pid];
    if (c.army) {
      if (c.army.str >= C().MAX_ARMY) return { ok: false, msg: "Армия уже максимального уровня (Рыцарь, сила 4)" };
      const cost = OW.recruitmentCostAt(state, pid, key, OW.costToLevel(c.army.str + 1));
      if (!OW.canAffordAt(state, pid, key, cost)) return { ok: false, msg: "В казне этой территории недостаточно золота: нужно " + cost + " 🪙" };
      recordUndo(state);
      OW.changeGoldAt(state, pid, key, -cost);
      c.army.str++;
      OW.log(state, "ok", p.name + ": армия усилена до «" + OW.UNITS[c.army.str].name + "» (сила " + c.army.str + ", −" + cost + " 🪙)");
    } else {
      const cost = OW.recruitmentCostAt(state, pid, key, OW.costToLevel(1));
      if (!OW.canAffordAt(state, pid, key, cost)) return { ok: false, msg: "В казне этой территории недостаточно золота: нужно " + cost + " 🪙" };
      recordUndo(state);
      OW.changeGoldAt(state, pid, key, -cost);
      c.army = { owner: pid, str: 1, moved: false };
      OW.log(state, "ok", p.name + ": нанят «Крестьянин» (−" + cost + " 🪙)");
    }
    afterAction(state);
    return { ok: true };
  };

  /* Deploy a purchased unit on own land, or attack an adjacent neutral/enemy
     province if its defense is strictly lower than the recruited strength. */
  OW.canDeployAt = function(state, key, pid, strength) {
    const c = state.cells[key];
    if (!c || (c.tower && c.owner === pid)) return false;
    if (c.owner === pid) {
      if (c.army && c.army.str + strength > C().MAX_ARMY) return false;
    } else {
      const adjacentOwn = OW.neighbors(state, key).filter(nk => state.cells[nk].owner === pid);
      if (!adjacentOwn.length || c.army && c.army.owner === pid) return false;
      const paladinDuel = OW.isPaladinDuel(strength, c, pid);
      if (strength <= OW.defenseOf(state, key, pid, strength) && !paladinDuel) return false;
    }
    const quote = OW.recruitmentQuoteAt(state,pid,key,OW.costToLevel(strength));
    return !!quote && !!quote.fundingKey && OW.canAffordAt(state,pid,quote.fundingKey,quote.cost);
  };
  OW.actions.deployUnit = function (state, key, pid, strength) {
    if (pid == null) pid = 0;
    const c = state.cells[key];
    if (!c) return { ok:false, msg:"Нет такой провинции" };
    if (!Number.isInteger(strength) || strength < 1 || strength > C().MAX_ARMY) return { ok:false, msg:"Неизвестный тип войска" };
    const own = c.owner === pid;
    if (c.tower && own) return { ok:false, msg:"На своей провинции с башней нельзя размещать войска" };
    if (own) {
      const total = strength + (c.army ? c.army.str : 0);
      if (total > C().MAX_ARMY) return { ok:false, msg:"Суммарная сила превысит 4" };
    } else {
      const adjacentOwn = OW.neighbors(state, key).some(nk => state.cells[nk].owner === pid);
      if (!adjacentOwn) return { ok:false, msg:"Можно атаковать наймом только соседнюю с вашей территорию" };
      const defense = OW.defenseOf(state, key, pid, strength);
      const paladinDuel = OW.isPaladinDuel(strength, c, pid);
      if (strength <= defense && !paladinDuel) return { ok:false, msg:"Силы недостаточно: сила юнита " + strength + ", оборона " + defense };
    }
    const baseCost = OW.costToLevel(strength);
    // Enemy/neutral capture is funded by an adjacent connected friendly province.
    const quote = OW.recruitmentQuoteAt(state,pid,key,baseCost);
    const fundingKey = quote && quote.fundingKey;
    const cost = quote ? quote.cost : baseCost;
    if (!fundingKey || !OW.canAffordAt(state,pid,fundingKey,cost)) return { ok:false, msg:"В казне соседней территории недостаточно золота: нужно " + cost + " 🪙" };
    recordUndo(state);
    OW.changeGoldAt(state, pid, fundingKey, -cost);
    if (own) {
      if (c.army) {
        c.army.str += strength;
        // Critical anti-exploit: recruitment cannot refresh an army that moved.
        // A previously unmoved army remains unmoved.
        OW.log(state, "ok", state.players[pid].name + ": нанят юнит силы " + strength + " и объединён с армией (итого " + c.army.str + ", −" + cost + " 🪙)");
      } else {
        c.army = { owner:pid, str:strength, moved:false };
        OW.log(state, "ok", state.players[pid].name + ": нанят «" + OW.UNITS[strength].name + "» (сила " + strength + ", −" + cost + " 🪙)");
      }
    } else {
      const defOwner = c.owner;
      const hadArmy = !!c.army, hadTower = !!c.tower;
      const oldName = defOwner >= 0 ? state.players[defOwner].name : "нейтралов";
      c.owner = pid;
      relocateLostCapital(state, defOwner);
      if (defOwner < 0 && !c.oil) c.culture = { [pid]: 100 };
      c.tower = false;
      // A unit deployed directly onto neutral/enemy land has already used
      // its action to capture that province this turn.
      c.army = { owner:pid, str:strength, moved:true };
      OW.log(state, "battle", state.players[pid].name + ": нанятый «" + OW.UNITS[strength].name + "» захватил соседнюю провинцию у " + oldName + " (сила " + strength + ", −" + cost + " 🪙)" + (hadArmy ? (paladinDuel ? " — паладин защитника побеждён в дуэли" : " — защитники уничтожены") : "") + (hadTower ? " — башня разрушена" : ""));
      if (defOwner >= 0 && OW.countProvinces(state, defOwner).total === 0) {
        state.players[defOwner].alive = false;
        OW.log(state, "warn", oldName + " полностью уничтожена!");
      }
    }
    OW.syncEconomies(state);
    OW.checkConnectedTerritorySolvency(state);
    afterAction(state);
    return { ok:true };
  };

  /* Build a defense tower: own province, no tower, no army, 15 gold. */
  OW.actions.buildTower = function (state, key, pid) {
    if (pid == null) pid = 0;
    const c = state.cells[key];
    if (!c) return { ok: false, msg: "Нет такой провинции" };
    if (c.owner !== pid) return { ok: false, msg: "Это не ваша провинция" };
    if (c.oil) return { ok: false, msg: "На нефтяных провинциях строить башни нельзя" };
    if ((state.capitals || []).some(cap => cap.owner === pid && cap.key === key)) return { ok: false, msg: "На месте столицы нельзя строить башню" };
    if (c.tower) return { ok: false, msg: "Башня здесь уже построена" };
    if (c.army) return { ok: false, msg: "Нельзя строить башню на провинции, где стоит армия" };
    const p = state.players[pid];
    const towerCost = OW.towerCostAt(state, pid, key);
    if (!OW.canAffordAt(state, pid, key, towerCost)) return { ok: false, msg: "В казне этой территории недостаточно золота: нужно " + towerCost + " 🪙" };
    recordUndo(state);
    OW.changeGoldAt(state, pid, key, -towerCost);
    c.tower = true;
    OW.log(state, "ok", p.name + ": построена оборонительная башня (−" + towerCost + " 🪙). Она защищает соседние провинции (+" + C().TOWER_DEFENSE + " к обороне)");
    afterAction(state);
    return { ok: true };
  };

  /* Move / merge / attack. from must hold an army that has not moved this round. */
  OW.actions.move = function (state, fromKey, toKey) {
    const from = state.cells[fromKey], to = state.cells[toKey];
    if (!from || !to) return { ok: false, msg: "Неверная клетка" };
    const a = from.army;
    if (!a || a.str <= 0) return { ok: false, msg: "Здесь нет армии" };
    if (a.moved) return { ok: false, msg: "Эта армия уже ходила в этом раунде" };
    const pid = a.owner;
    const p = state.players[pid];
    if (!OW.moveRange(state, fromKey, 3).includes(toKey)) return { ok:false, msg:"Цель недоступна: можно пройти до 3 своих провинций или захватить чужую на конечном шаге" };

    if (to.owner === pid && to.tower) return { ok: false, msg: "На провинции с башней нельзя размещать войска" };
    if (to.owner === pid && to.army && to.army.str + a.str > C().MAX_ARMY) {
      return { ok: false, msg: "Сумма сил (" + (to.army.str + a.str) + ") больше 4 — армии не могут соединиться" };
    }

    // Snapshot before any successful move/merge or battle log mutation.
    recordUndo(state);
    // The action is spent only after the army actually changes position.
    // A failed attack leaves the army in place and keeps its move available.
    if (to.owner === pid) {
      /* friendly province: move or merge */
      if (to.army) {
        const sum = to.army.str + a.str;
        const destinationHadMoved = !!to.army.moved;
        const sourceHadMoved = !!a.moved;
        to.army.str = sum;
        to.army.moved = destinationHadMoved || sourceHadMoved;
        from.army = null;
        OW.log(state, "info", p.name + ": армии соединились, сила " + sum + " («" + OW.UNITS[sum].name + "»)");
      } else {
        to.army = { owner: pid, str: a.str, moved: true };
        from.army = null;
        OW.log(state, "info", p.name + ": армия «" + OW.UNITS[a.str].name + "» перешла на соседнюю провинцию");
      }
    } else {
      /* attack: neutral or enemy */
      const D = OW.defenseOf(state, toKey, pid, a.str);
      const A = a.str;
      const paladinDuel = OW.isPaladinDuel(A, to, pid);
      const defOwner = to.owner;
      const defP = defOwner >= 0 ? state.players[defOwner] : null;
      const who = defP ? defP.name : "нейтралов";
      const what = to.oil ? " нефтяную провинцию" : " провинцию";
      if (A > D || paladinDuel) {
        a.moved = true;
        const hadTower = to.tower;
        const hadArmy = !!to.army;
        const remain = A;
        to.owner = pid;
        relocateLostCapital(state, defOwner);
          if (defOwner < 0 && !to.oil) to.culture = { [pid]: 100 };
        if (hadTower) to.tower = false;          // tower destroyed on capture
        to.army = remain > 0 ? { owner: pid, str: remain, moved: true } : null;
        from.army = null;
        let msg = p.name + ": захватил" + what + " у " + who + (paladinDuel ? " — паладин победил паладина как атакующий" : " (сила " + A + (A === D ? " = оборона " : " > оборона ") + D + ")");
        if (hadArmy) msg += paladinDuel ? " — паладин защитника уничтожен" : " — защитники уничтожены";
        if (hadTower) msg += " — башня разрушена";
        msg += "; атакующая армия сохранила силу: " + remain;
        OW.log(state, "battle", msg);
        if (defOwner >= 0) {
          const left = OW.countProvinces(state, defOwner).total;
          if (left === 0) {
            state.players[defOwner].alive = false;
            OW.log(state, "warn", defP.name + " полностью уничтожена!");
          }
        }
      } else {
        OW.log(state, "battle", p.name + ": атака на" + what + " (" + who + ") невозможна: сила " + A + " не превосходит оборону " + D + ". Обе армии сохраняются.");
      }
    }
    OW.syncEconomies(state);
    OW.checkConnectedTerritorySolvency(state);
    afterAction(state);
    return { ok: true };
  };

  /* ---------------- round / turn processing ---------------- */
  // One shared forecast is used both by the HUD and by actual turn settlement.
  // Forecast projects the next assimilation step; settlement uses that same state without a second projection.
  OW.economyForecast = function (state, pid, projectAssimilation = true) {
    OW.syncEconomies(state);
    const components = {};
    for (const k of state.cellList) if (state.cells[k].owner === pid) {
      const anchor = state.economyMap[k], id = pid + ':' + anchor;
      (components[id] ||= { id, anchor, keys: [], income: 0, upkeep: 0, normal: 0, oil: 0, titularShare: 0 }).keys.push(k);
      const c = state.cells[k];
      if (c.oil) { components[id].income += C().OIL_INCOME; components[id].oil++; }
      else { const share = projectAssimilation ? OW.projectedCultureShare(c) : OW.cultureShare(c, pid); components[id].income += C().NORMAL_INCOME * share; components[id].normal++; components[id].titularShare += share; }
    }
    const towardZero = value => value < 0 ? Math.ceil(value + 1e-9) : Math.floor(value + 1e-9);
    const rows = Object.values(components).map(e => {
      e.cultureMultiplier = e.normal ? 1 + (1 - e.titularShare / e.normal) : 1;
      let towerBase = 0, armyBase = 0;
      for (const k of e.keys) {
        const c = state.cells[k];
        if (c.tower) towerBase += C().TOWER_UPKEEP;
        if (c.army) armyBase += OW.UNITS[c.army.str].upkeep;
      }
      e.towerCost = towerBase * e.cultureMultiplier;
      e.armyCost = armyBase * e.cultureMultiplier;
      e.upkeep = e.towerCost + e.armyCost;
      e.currentGold = Math.max(0, Math.floor(Number(state.economies[e.id]) || 0));
      // Solvency uses the treasury plus this round's actual territory income,
      // compared with the FULL upkeep of the current army and towers. Crucially,
      // it is evaluated before any savings from dissolving the army are applied:
      // an insolvent army cannot make itself appear affordable by dying.
      // If the combined available funds are insufficient, dissolve the whole
      // army, clear this treasury, and let income accumulate next round.
      e.availableForUpkeep = e.currentGold + e.income;
      e.requiredUpkeep = e.towerCost + e.armyCost;
      e.canMaintainArmy = armyBase <= 0 || e.availableForUpkeep + 1e-9 >= e.requiredUpkeep;
      e.effectiveUpkeep = e.canMaintainArmy ? e.upkeep : e.towerCost;
      e.operatingDelta = towardZero(e.income - e.effectiveUpkeep);
      e.resultingGold = Math.max(0, e.currentGold + e.operatingDelta);
      e.delta = e.resultingGold - e.currentGold;
      e.deficit = Math.max(0, e.requiredUpkeep - e.currentGold);
      return e;
    });
    return {
      components: rows,
      income: rows.reduce((n,e) => n + e.income, 0),
      upkeep: rows.reduce((n,e) => n + e.upkeep, 0),
      delta: rows.reduce((n,e) => n + e.delta, 0)
    };
  };

  /* Recheck every connected territory immediately after an action that can
     change ownership/connectivity. This deliberately reuses the same forecast
     and solvency rule as normal round settlement; there is no enclosure-specific
     path. Income is considered for affordability but is NOT credited here. */
  OW.checkConnectedTerritorySolvency = function (state) {
    for (const player of state.players) {
      if (!player || !player.alive) continue;
      const forecast = OW.economyForecast(state, player.id, true);
      for (const e of forecast.components) {
        if (e.canMaintainArmy) continue;
        let lost = 0;
        for (const k of e.keys) {
          const cell = state.cells[k];
          if (cell.army) { lost += cell.army.str; cell.army = null; }
        }
        if (lost) OW.log(state, "warn", player.name + ": армия распущена на отдельной связной территории (" +
          e.keys.length + " пров., казна " + e.currentGold + ", доход " + e.income.toFixed(2) +
          ", содержание " + e.requiredUpkeep.toFixed(2) + "). Башни сохранены.");
        // As in the regular settlement, insolvency clears the component treasury.
        // Do not add the forecast income here: it is only a solvency test.
        state.economies[e.id] = 0;
      }
      player.gold = Object.keys(state.economies).filter(k => k.startsWith(player.id + ':'))
        .reduce((sum, key) => sum + (Number(state.economies[key]) || 0), 0);
    }
  };

  OW.applyRoundEconomy = function (state, pid) {
    const p = state.players[pid], forecast = OW.economyForecast(state, pid, false);
    for (const e of forecast.components) {
      if (!e.canMaintainArmy) {
        let lost = 0;
        for (const k of e.keys) {
          const cell = state.cells[k];
          if (cell.army) { lost += cell.army.str; cell.army = null; }
        }
        if (lost) OW.log(state, "warn", p.name + ": армия распущена на отдельной территории (" +
          e.keys.length + " пров., казна " + e.currentGold + ", доход " + e.income.toFixed(2) +
          ", содержание " + e.requiredUpkeep.toFixed(2) + "). Башни сохранены.");
      }
      // Insolvency is terminal for the current army: do not project a positive
      // balance from the upkeep saved by dissolving it. Clear this treasury;
      // normal income starts accumulating on the following round.
      state.economies[e.id] = e.canMaintainArmy ? e.resultingGold : 0;
    }
    p.gold = Object.keys(state.economies).filter(k => k.startsWith(pid + ':')).reduce((v,k) => v + state.economies[k], 0);
    p.lastEconomy = { income: forecast.income, upkeep: forecast.upkeep };
    return p.lastEconomy;
  };

    /* Independent cultural revolts: each empty foreign province rolls once per round.
     A successful rebel peasant is marked moved so it cannot act until its next turn. */
  OW.REVOLT_BASE_CHANCE = 0.05;
  OW.REVOLT_CULTURE_THRESHOLD = 50;
  OW.REVOLT_RESERVE = 6;
  OW.revoltChance = function (minoritySharePct) {
    const share = Number(minoritySharePct) || 0;
    if (share <= OW.REVOLT_CULTURE_THRESHOLD) return 0;
    return OW.REVOLT_BASE_CHANCE * Math.min(1, (share - OW.REVOLT_CULTURE_THRESHOLD) / 50);
  };
  OW.resolveRevolts = function (state, random = Math.random) {
    const candidates = state.cellList.slice();
    let revolts = 0;
    for (const key of candidates) {
      const cell = state.cells[key];
      if (!cell || cell.owner < 0 || cell.oil || cell.army || cell.tower) continue;
      const cultures = Object.entries(OW.ensureCulture(cell) || {})
        .map(([id, share]) => ({ pid: Number(id), share: Number(share) || 0 }))
        .filter(x => Number.isInteger(x.pid) && x.pid >= 0 && x.pid < state.players.length &&
          x.pid !== cell.owner && x.share > OW.REVOLT_CULTURE_THRESHOLD && state.players[x.pid] && state.players[x.pid].alive)
        .sort((a,b) => a.pid - b.pid);
      for (const minority of cultures) {
        if (random() >= OW.revoltChance(minority.share)) continue;
        const formerOwner = cell.owner;
        cell.owner = minority.pid;
        cell.army = { owner: minority.pid, str: 1, moved: true };
        cell.tower = false; // candidates already exclude towers; keep ownership state explicit.
        OW.syncEconomies(state);
        OW.changeGoldAt(state, minority.pid, key, OW.REVOLT_RESERVE);
        OW.log(state, "warn", state.players[minority.pid].name + ": восстание! Крестьянин захватил провинцию у " + state.players[formerOwner].name + " и получил запас 6 🪙.");
        revolts++;
        break; // only one uprising can occupy a province.
      }
    }
    if (revolts) OW.syncEconomies(state);
    return revolts;
  };

  OW.endTurn = function (state) {
    if (state.phase !== "player") return { ok: false, msg: "Сейчас не ваш ход" };
    // Starting the next turn permanently seals this turn's action history.
    state.undoHistory = [];
    state.phase = "ai";
    if (state.phase !== "over") {
      state.round++;
      // Assimilation belongs to the new round and must precede its income.
      for (const k of state.cellList) OW.assimilateCell(state.cells[k]);
      // Reset movement flags for the new round. Each faction pays upkeep at
      // the start of its own turn, immediately before taking actions.
      for (const k of state.cellList) {
        const c = state.cells[k];
        if (c.army) c.army.moved = false;
      }
      // Each faction receives income and pays upkeep together immediately
      // before its own actions, using the same calculation.
      OW.log(state, "info", "—— Раунд " + state.round + " ——");
      const order = OW.shuffle(state.players.filter((p) => p.isAI && p.alive).map((p) => p.id), Math.random);
      // Settle each AI's economy immediately BEFORE its own turn. An army must
      // not capture territory and then be dissolved by the same round's upkeep;
      // it gets the same sequence as the human: upkeep first, actions second.
      // Re-sync before every AI because earlier AI turns may split/reconnect land.
      for (const pid of order) {
        if (state.phase === "over") break;
        const p = state.players[pid];
        if (p && p.alive) OW.applyRoundEconomy(state, pid);
        if (state.phase !== "over" && p && p.alive) OW.aiTurn(state, pid);
      }
      // The human player's income and upkeep are settled immediately before
      // control is returned, using the same calculation as every AI faction.
      if (state.phase !== "over") {
        for (const p of state.players) {
          if (p.alive && !p.isAI) OW.applyRoundEconomy(state, p.id);
        }
        OW.syncEconomies(state);
      }
      // Revolts happen after settlement; new peasants stand still this turn.
      if (state.phase !== "over") OW.resolveRevolts(state);
      if (state.phase !== "over") state.phase = "player";
    }
    state.selected = null;
    state.hover = null;
    afterAction(state);
    return { ok: true };
  };
})();
