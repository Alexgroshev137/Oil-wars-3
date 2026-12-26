/* Oil Wars — map generation: big hex map, 8 capitals, connected territories, neutral land, oil fields */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};

  function pickCapitals(rand, R, cells) {
    const list = Object.values(cells).filter((c) => OW.hex.dist(c.q, c.r, 0, 0) <= R - 2);
    for (let attempt = 0; attempt < 3000; attempt++) {
      const picks = [];
      // one capital near the center, others spread out
      const center = list.filter((c) => OW.hex.dist(c.q, c.r, 0, 0) <= 2);
      picks.push(center[Math.floor(rand() * center.length)]);
      let tries = 0;
      while (picks.length < OW.C.PLAYER_COUNT && tries++ < 400) {
        const cand = list[Math.floor(rand() * list.length)];
        if (OW.hex.dist(cand.q, cand.r, 0, 0) < 3) continue;
        let ok = true;
        for (const p of picks) {
          if (OW.hex.dist(cand.q, cand.r, p.q, p.r) < 3) { ok = false; break; }
        }
        if (ok) picks.push(cand);
      }
      if (picks.length < OW.C.PLAYER_COUNT) continue;
      let ok = true;
      for (let i = 0; i < picks.length && ok; i++)
        for (let j = i + 1; j < picks.length && ok; j++)
          if (OW.hex.dist(picks[i].q, picks[i].r, picks[j].q, picks[j].r) < 3) ok = false;
      if (ok) return picks.map((p, i) => ({ q: p.q, r: p.r, key: OW.hex.key(p.q, p.r), owner: i }));
    }
    // Deterministic farthest-point fallback for large player counts.
    const picks = [];
    const candidates = list.slice();
    while (picks.length < OW.C.PLAYER_COUNT && candidates.length) {
      let best = null, bestScore = -1;
      for (const cand of candidates) {
        const score = picks.length ? Math.min(...picks.map(p => OW.hex.dist(cand.q,cand.r,p.q,p.r))) : OW.hex.dist(cand.q,cand.r,0,0);
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      if (!best) break;
      picks.push(best);
      candidates.splice(candidates.indexOf(best),1);
    }
    return picks.map((p, i) => ({ q:p.q, r:p.r, key:OW.hex.key(p.q,p.r), owner:i }));
  }

  /* Territory growth: Dijkstra from capitals with random edge weights.
     Every cell is claimed by the first frontier that reaches it, so each
     empire's territory is guaranteed connected to its capital. */
  function assignTerritories(rand, cells, cellList, capitals) {
    const heap = capitals.map((c) => ({ key: c.key, d: rand() * 0.5, owner: c.owner }));
    const claimed = {};
    while (heap.length) {
      let mi = 0;
      for (let i = 1; i < heap.length; i++) if (heap[i].d < heap[mi].d) mi = i;
      const cur = heap.splice(mi, 1)[0];
      if (claimed[cur.key]) continue;
      claimed[cur.key] = true;
      cells[cur.key].owner = cur.owner;
      const [q, r] = OW.hex.parseKey(cur.key);
      for (const n of OW.hex.neighbors(q, r)) {
        if (!cells[n.key] || claimed[n.key]) continue;
        heap.push({ key: n.key, d: cur.d + 1 + rand() * 2.2, owner: cur.owner });
      }
    }
    // safety: any unassigned cell becomes neutral
    for (const k of cellList) if (cells[k].owner === undefined || cells[k].owner === null) cells[k].owner = -1;
  }

  function countOwner(cells, pid) {
    let n = 0;
    for (const k in cells) if (cells[k].owner === pid) n++;
    return n;
  }

  function isConnected(cells, capitalKey, pid) {
    const seen = {};
    const q = [capitalKey];
    seen[capitalKey] = true;
    let cnt = 0;
    while (q.length) {
      const k = q.pop();
      cnt++;
      const [cq, cr] = OW.hex.parseKey(k);
      for (const n of OW.hex.neighbors(cq, cr)) {
        const c = cells[n.key];
        if (c && c.owner === pid && !seen[n.key]) { seen[n.key] = true; q.push(n.key); }
      }
    }
    return cnt === countOwner(cells, pid);
  }

  /* Carve neutral provinces out of empires, never breaking connectivity. */
  function carveNeutrals(rand, cells, cellList, capitals) {
    const total = cellList.length;
    const target = Math.round(total * OW.C.NEUTRAL_SHARE);
    const capKeys = {};
    for (const c of capitals) capKeys[c.key] = true;
    const cand = OW.shuffle(
      cellList.filter((k) => cells[k].owner >= 0 && !capKeys[k]),
      rand
    );
    let neutral = 0;
    for (const k of cand) {
      if (neutral >= target) break;
      const c = cells[k];
      const owner = c.owner;
      // Preserve a small viable starting core for every empire.
      if (countOwner(cells, owner) <= 7) continue;
      const cap = capitals.find((cp) => cp.owner === owner);
      c.owner = -1;
      if (!isConnected(cells, cap.key, owner)) c.owner = owner;
      else neutral++;
    }
  }

  function placeOil(rand, cells, cellList, capitals) {
    const oilTarget = Math.round((10 + Math.floor(rand() * 4)) * 1.15); // about 15% more oil provinces
    const placed = [];
    const cand = OW.shuffle(cellList.slice(), rand);
    for (const k of cand) {
      if (placed.length >= oilTarget) break;
      const [q, r] = OW.hex.parseKey(k);
      let ok = true;
      for (const p of placed) {
        const [pq, pr] = OW.hex.parseKey(p);
        if (OW.hex.dist(q, r, pq, pr) < OW.C.OIL_MIN_DIST) { ok = false; break; }
      }
      if (ok) { cells[k].oil = true; placed.push(k); }
    }
    return placed;
  }


  // Carve a few connected lakes and mountain ridges out of the landmass.
  // Every removal is accepted only while the remaining playable land stays connected.
  function carveObstacles(rand, cells, cellList, capitals, R) {
    const capKeys = new Set(capitals.map(c => c.key));
    const obstacles = [];
    const obstacleKeys = new Set();
    const ownerCounts = new Map();
    for (const k of cellList) { const owner = cells[k] && cells[k].owner; if (owner >= 0) ownerCounts.set(owner, (ownerCounts.get(owner) || 0) + 1); }
    function remainsConnected(removeKey) {
      const remainingCount = cellList.length - obstacles.length - 1;
      if (remainingCount <= 0) return false;
      let first = null;
      for (const k of cellList) if (k !== removeKey && cells[k]) { first = k; break; }
      if (!first) return false;
      const seen = new Set([first]), queue = [first];
      for (let h=0; h<queue.length; h++) {
        const [q,r] = OW.hex.parseKey(queue[h]);
        for (const n of OW.hex.neighbors(q,r)) {
          if (n.key === removeKey || !cells[n.key] || seen.has(n.key)) continue;
          seen.add(n.key); queue.push(n.key);
        }
      }
      return seen.size === remainingCount;
    }
    function carve(type, clusterCount, maxSize, elongated) {
      for (let cluster=0; cluster<clusterCount; cluster++) {
        const available = cellList.filter(k => cells[k] && !capKeys.has(k) && !obstacleKeys.has(k));
        if (!available.length) break;
        const seedKey = available[Math.floor(rand()*available.length)];
        const seed = cells[seedKey];
        const angle = rand() * Math.PI * 2;
        const dx = Math.cos(angle), dy = Math.sin(angle);
        let frontier = [seedKey], added = 0;
        const target = 4 + Math.floor(rand() * (maxSize-3));
        while (frontier.length && added < target) {
          // Directional growth creates narrow, winding lakes and mountain chains
          // instead of only round obstacle blobs.
          let bestIndex = 0, bestScore = -Infinity;
          for (let i=0; i<frontier.length; i++) {
            const c = cells[frontier[i]];
            if (!c) continue;
            const vx = c.q - seed.q, vy = c.r - seed.r;
            const along = vx*dx + vy*dy;
            const across = Math.abs(-vx*dy + vy*dx);
            const score = elongated ? along - across*0.42 + rand()*1.25 : -Math.abs(along)*0.12 - across*0.12 + rand()*1.5;
            if (score > bestScore) { bestScore = score; bestIndex = i; }
          }
          const key = frontier.splice(bestIndex,1)[0];
          if (!cells[key] || capKeys.has(key) || obstacleKeys.has(key)) continue;
          const c = cells[key];
          if (c.owner >= 0 && (ownerCounts.get(c.owner) || 0) <= 6) continue;
          if (!remainsConnected(key)) continue;
          obstacles.push({key,q:c.q,r:c.r,type});
          if (c.owner >= 0) ownerCounts.set(c.owner, ownerCounts.get(c.owner) - 1);
          obstacleKeys.add(key);
          delete cells[key];
          for (const n of OW.hex.neighbors(c.q,c.r)) {
            if (cells[n.key] && !capKeys.has(n.key) && !obstacleKeys.has(n.key) && !frontier.includes(n.key)) frontier.push(n.key);
          }
          added++;
        }
      }
    }
    // Use shorter, more fragmented obstacle groups. The gaps between clusters
    // create more traversable corridors and reduce enclosed valley pockets.
    // Keep obstacles visually connected but less likely to form a dominant
    // natural fortress: fewer clusters, shorter ridges, and more intervening
    // land bridges. The existing connectivity guard still protects the map.
    carve("water", 8, 6, true);
    carve("cliff", 8, 6, true);
    carve("water", 4, 4, false);
    carve("cliff", 4, 4, false);
    return obstacles;
  }

  function countStartExitRoutes(cells, capital, maxDistance) {
    let routes = 0;
    for (const first of OW.hex.neighbors(capital.q, capital.r)) {
      if (!cells[first.key]) continue;
      const seen = new Set([first.key]), queue = [first.key];
      let reachesOtherRegion = false;
      for (let i = 0; i < queue.length && !reachesOtherRegion; i++) {
        const key = queue[i], cell = cells[key];
        if (cell.owner !== capital.owner) { reachesOtherRegion = true; break; }
        const [q, r] = OW.hex.parseKey(key);
        if (OW.hex.dist(q, r, capital.q, capital.r) >= maxDistance) continue;
        for (const n of OW.hex.neighbors(q, r)) {
          if (cells[n.key] && !seen.has(n.key) && OW.hex.dist(n.q, n.r, capital.q, capital.r) <= maxDistance) {
            seen.add(n.key); queue.push(n.key);
          }
        }
      }
      if (reachesOtherRegion) routes++;
    }
    return routes;
  }

  OW.genMap = function (seed, attempt) {
    attempt = attempt || 0;
    const rand = OW.mulberry32(seed);
    const R = OW.C.MAP_RADIUS;
    const cells = {};
    const cellList = [];
    for (const { q, r } of OW.hex.cellsInRadius(R)) {
      const dist = OW.hex.dist(q, r, 0, 0);
      const angle = Math.atan2(r, q + r / 2);
      // Fjord-like inlets and long peninsulas: angular lobes plus narrow inward cuts.
      // A radial boundary keeps every coastal land sector connected to the interior.
      const fjords = [
        { a: -2.92, w: 0.16, d: 4.5 }, { a: -2.48, w: 0.12, d: 2.8 },
        { a: -2.02, w: 0.15, d: 3.6 }, { a: -1.48, w: 0.19, d: 4.1 },
        { a: -1.02, w: 0.12, d: 2.9 }, { a: -0.58, w: 0.14, d: 3.8 },
        { a: -0.12, w: 0.16, d: 4.2 }, { a: 0.42, w: 0.12, d: 3.0 },
        { a: 0.88, w: 0.15, d: 3.7 }, { a: 1.38, w: 0.18, d: 4.0 },
        { a: 1.92, w: 0.12, d: 2.9 }, { a: 2.42, w: 0.15, d: 3.8 }
      ];
      const headlands = [
        { a: -2.68, w: 0.17, d: 2.3 }, { a: -2.20, w: 0.14, d: 1.8 },
        { a: -1.70, w: 0.16, d: 2.1 }, { a: -1.12, w: 0.16, d: 2.2 },
        { a: -0.82, w: 0.13, d: 1.8 }, { a: -0.30, w: 0.15, d: 2.4 },
        { a: 0.18, w: 0.13, d: 1.9 }, { a: 0.62, w: 0.18, d: 2.3 },
        { a: 1.08, w: 0.14, d: 2.0 }, { a: 1.62, w: 0.16, d: 2.4 },
        { a: 2.12, w: 0.13, d: 1.9 }, { a: 2.72, w: 0.17, d: 2.2 }
      ];
      let inlet = 0, peninsula = 0;
      for (const f of fjords) {
        const delta = Math.atan2(Math.sin(angle - f.a), Math.cos(angle - f.a));
        inlet += f.d * Math.exp(-(delta * delta) / (2 * f.w * f.w));
      }
      for (const h of headlands) {
        const delta = Math.atan2(Math.sin(angle - h.a), Math.cos(angle - h.a));
        peninsula += h.d * Math.exp(-(delta * delta) / (2 * h.w * h.w));
      }
      const edge = R - 1 + 1.55 * Math.sin(angle * 3 + 0.7) + 1.20 * Math.sin(angle * 5 - 1.1) + 0.90 * Math.sin(angle * 9 + 0.4) + 0.52 * Math.sin(angle * 13 - 0.8) + peninsula - inlet;
      if (dist > edge) continue;
      const key = OW.hex.key(q, r);
      cells[key] = { key, q, r, owner: -1, oil: false, tower: false, army: null };
      cellList.push(key);
    }
    const capitals = pickCapitals(rand, R, cells);
    assignTerritories(rand, cells, cellList, capitals);
    carveNeutrals(rand, cells, cellList, capitals);
    const obstacles = carveObstacles(rand, cells, cellList, capitals, R);
    // Evaluate each capital's local access before accepting the map. A start
    // must have at least two distinct first-step land routes to another
    // region within a short radius; otherwise regenerate the obstacle layout
    // and territorial assignment from a deterministic alternate seed.
    const weakStart = capitals.some(cap => countStartExitRoutes(cells, cap, 8) < 2);
    if (weakStart && attempt < 8) {
      const nextSeed = (seed + 0x9e3779b9) >>> 0;
      return OW.genMap(nextSeed, attempt + 1);
    }
    const playable = cellList.filter(k => !!cells[k]);
    const oils = placeOil(rand, cells, playable, capitals);
    return { R, cells, cellList: playable, capitals, oils, obstacles, seedUsed: seed, startAccessValidated: !weakStart };
  };
})();
