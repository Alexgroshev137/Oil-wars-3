/* Oil Wars — canvas renderer + camera + pointer input (mouse/touch/pinch) */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};
  const BG = "#284d5b";
  const TERRAIN = {
    plain: "#719B61", desert: "#B7A16F", mountain: "#85827B",
    forest: "#71958D", special: "#A28B80"
  };
  // Oblique 2.5D board projection: compress depth and shear the far axis.
  // Upright sprites remain vertical while hex tiles themselves are tilted.
  const PROJ_X = 0, PROJ_Y = 0.93;
  function hash2(q, r) {
    const v = Math.sin(q * 127.1 + r * 311.7 + q * r * 17.13) * 43758.5453;
    return v - Math.floor(v);
  }
  function terrainAt(q, r) {
    // Smooth deterministic bands create broad biome patches without changing gameplay cells.
    const n = Math.sin(q * .31 + r * .17) * .28 + Math.cos(r * .27 - q * .13) * .24 + hash2(q, r) * .48;
    if (n > .69) return "mountain";
    if (n > .48) return "forest";
    if (n < -.36) return "desert";
    if (n < -.18) return "special";
    return "plain";
  }
  function rgb(hex) { return [parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)]; }

  const R = {
    canvas: null, ctx: null, hooks: {},
    W: 0, H: 0, dpr: 1,
    view: { scale: 1, ox: 0, oy: 0, fitScale: 1 },
    pointers: new Map(), pinchDist: 0, dragStart: null, dragMoved: false,
    bounds: null, sprites: {}, deployCache: { state: null, mode: null, targets: [] },
  };

  // One world-aligned meadow texture is shared by every plain hex. This avoids
  // the old "picture pasted into each cell" look and keeps texture continuous
  // across political boundaries and at every zoom level.
  let meadowPattern = null, meadowPatternScale = 0;
  function getMeadowPattern(ctx, size) {
    const img = R.sprites.meadow;
    if (!img || !img.complete || !img.naturalWidth) return null;
    const scale = Math.max(.12, Math.min(.72, size * 2.15 / img.naturalWidth));
    if (!meadowPattern) meadowPattern = ctx.createPattern(img, 'repeat');
    if (meadowPattern && meadowPattern.setTransform && typeof DOMMatrix !== 'undefined' && Math.abs(scale-meadowPatternScale)>.001) {
      meadowPattern.setTransform(new DOMMatrix().scale(scale)); meadowPatternScale = scale;
    }
    return meadowPattern;
  }

  // Tilt the board away from the player: compress only the far/near axis.
  // No horizontal shear, so columns remain vertical on screen.
  function projectWorld(x, y) { return { x, y: y * PROJ_Y }; }
  function computeBounds(state) {
    const s = OW.C.BASE_HEX;
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    const include = (x,y) => { const p=projectWorld(x,y); minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y); };
    for (const k of state.cellList) {
      const c = state.cells[k], p = OW.hex.pixel(c.q, c.r, s);
      for (const v of OW.hex.corners(p.x,p.y,s*1.1)) include(v.x,v.y);
    }
    for (const o of (state.obstacles || [])) { const p=OW.hex.pixel(o.q,o.r,s); for(const v of OW.hex.corners(p.x,p.y,s*1.5)) include(v.x,v.y); }
    return { minX, maxX, minY, maxY };
  }

  function fit() {
    const state = OW.state;
    if (!state || !R.W) return;
    if (!R.bounds) R.bounds = computeBounds(state);
    const b = R.bounds;
    const s = OW.C.BASE_HEX;
    const bw = (b.maxX - b.minX) + s * Math.sqrt(3) * 2;
    const bh = (b.maxY - b.minY) + s * 2 * 2;
    const sc = Math.min(R.W / bw, R.H / bh) * 0.96;
    R.view.fitScale = OW.clamp(sc, 0.2, 2.5);
    R.view.scale = R.view.fitScale;
    R.view.ox = R.W / 2 - ((b.minX + b.maxX) / 2) * R.view.scale;
    R.view.oy = R.H / 2 - ((b.minY + b.maxY) / 2) * R.view.scale;
    clampCamera();
  }

  function resize() {
    const parent = R.canvas.parentElement;
    const rect = parent.getBoundingClientRect();
    const hadSize = R.W > 0 && R.H > 0;
    // Preserve the world point at the center of the viewport when the map
    // container changes size (for example, when the deploy hint wraps on iOS).
    const centerWorld = hadSize ? {
      x: (R.W / 2 - R.view.ox) / R.view.scale,
      y: (R.H / 2 - R.view.oy) / R.view.scale,
    } : null;
    R.W = Math.max(50, rect.width); R.H = Math.max(50, rect.height);
    R.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    R.canvas.width = Math.round(R.W * R.dpr);
    R.canvas.height = Math.round(R.H * R.dpr);
    R.canvas.style.width = R.W + "px";
    R.canvas.style.height = R.H + "px";
    if (!hadSize) {
      fit();
    } else {
      // Keep the user's zoom level and camera position; only recenter the
      // same world point in the resized viewport.
      if (OW.state) {
        if (!R.bounds) R.bounds = computeBounds(OW.state);
        const b = R.bounds, s = OW.C.BASE_HEX;
        const bw = (b.maxX - b.minX) + s * Math.sqrt(3) * 2;
        const bh = (b.maxY - b.minY) + s * 2 * 2;
        R.view.fitScale = OW.clamp(Math.min(R.W / bw, R.H / bh) * 0.96, 0.2, 2.5);
      }
      R.view.ox = R.W / 2 - centerWorld.x * R.view.scale;
      R.view.oy = R.H / 2 - centerWorld.y * R.view.scale;
      clampCamera();
    }
    requestDraw();
  }

  function toWorld(sx, sy) {
    const px=(sx-R.view.ox)/R.view.scale, py=(sy-R.view.oy)/R.view.scale;
    const y=py/PROJ_Y; return { x:px, y };
  }
  function toScreen(wx, wy) {
    const p=projectWorld(wx,wy);
    return { x:p.x*R.view.scale+R.view.ox, y:p.y*R.view.scale+R.view.oy };
  }
  function screenHexCorners(cx, cy, size) {
    return OW.hex.corners(0,0,size).map(v=>({x:cx+v.x,y:cy+v.y*PROJ_Y}));
  }
  function hexAt(sx, sy) {
    const state = OW.state;
    if (!state) return null;
    const w = toWorld(sx, sy);
    const h = OW.hex.pixelToHex(w.x, w.y, OW.C.BASE_HEX);
    const key = OW.hex.key(h.q, h.r);
    return state.cells[key] ? key : null;
  }

  function clampCamera() {
    if (!R.bounds || !R.W || !R.H) return;
    const b = R.bounds, s = OW.C.BASE_HEX * R.view.scale;
    const marginX = s * Math.sqrt(3), marginY = s;
    // Keep at least a sliver of the board (one cell radius) in the viewport.
    R.view.ox = OW.clamp(R.view.ox, -b.maxX * R.view.scale - marginX,
      R.W - b.minX * R.view.scale + marginX);
    R.view.oy = OW.clamp(R.view.oy, -b.maxY * R.view.scale - marginY,
      R.H - b.minY * R.view.scale + marginY);
  }

  function zoomAt(sx, sy, factor) {
    const v = R.view;
    const minS = v.fitScale * 0.55, maxS = 4;
    const ns = OW.clamp(v.scale * factor, minS, maxS);
    const projected = {
      x: (sx - v.ox) / v.scale,
      y: (sy - v.oy) / v.scale
    };
    v.scale = ns;
    v.ox = sx - projected.x * ns;
    v.oy = sy - projected.y * ns;
    clampCamera();
    requestDraw();
  }

  /* ---------------- drawing ---------------- */
  function hexPath(ctx, cx, cy, s) {
    const pts = screenHexCorners(cx, cy, s);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 6; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
  }

  function drawDerrick(ctx, x, y, s, ownerColor) {
    ctx.save();
    const base = ownerColor || "#8b9299";
    // Wide owner-coloured industrial pad: readable at small zoom levels.
    ctx.beginPath(); ctx.ellipse(x, y + s*.23, s*.43, s*.20, 0, 0, Math.PI*2);
    ctx.fillStyle = base; ctx.globalAlpha = .96; ctx.fill();
    ctx.lineWidth = Math.max(1.5,s*.035); ctx.strokeStyle = "rgba(18,25,29,.9)"; ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x, y+s*.18, s*.34, s*.13, 0, 0, Math.PI*2);
    ctx.fillStyle = "rgba(20,25,27,.45)"; ctx.fill();
    // Taller derrick: increase only its vertical silhouette by 25%; keep the pad unchanged.
    ctx.translate(0, y);
    ctx.scale(1, 1.50);
    const top=-s*.48, bot=s*.18, half=s*.29;
    ctx.lineCap="round"; ctx.lineJoin="round";
    ctx.strokeStyle="#171b1d"; ctx.lineWidth=Math.max(3,s*.075);
    ctx.beginPath();
    ctx.moveTo(x-half,bot); ctx.lineTo(x,top); ctx.lineTo(x+half,bot);
    ctx.moveTo(x-half*.72,-s*.02);ctx.lineTo(x+half*.72,-s*.02);
    ctx.moveTo(x-half*.48,-s*.22);ctx.lineTo(x+half*.48,-s*.22);
    ctx.moveTo(x-half,bot);ctx.lineTo(x+half,bot);
    ctx.moveTo(x-half*.68,s*.02);ctx.lineTo(x+half*.56,-s*.28);
    ctx.moveTo(x+half*.68,s*.02);ctx.lineTo(x-half*.56,-s*.28);
    ctx.stroke();
    ctx.strokeStyle="#687176";ctx.lineWidth=Math.max(1.2,s*.022);
    ctx.beginPath();ctx.moveTo(x-half*.72,-s*.02);ctx.lineTo(x+half*.72,-s*.02);ctx.moveTo(x-half*.48,-s*.22);ctx.lineTo(x+half*.48,-s*.22);ctx.stroke();
    // top beam and counterweight
    ctx.strokeStyle="#171b1d";ctx.lineWidth=Math.max(4,s*.085);
    ctx.beginPath();ctx.moveTo(x-s*.31,-s*.43);ctx.lineTo(x+s*.29,-s*.33);ctx.stroke();
    ctx.fillStyle="#d2a23b";ctx.beginPath();ctx.arc(x-s*.31,-s*.43,s*.055,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#252b2e";ctx.fillRect(x+s*.12,-s*.12,s*.13,s*.28);
    ctx.strokeStyle="#9aa2a3";ctx.lineWidth=Math.max(1,s*.02);ctx.strokeRect(x+s*.12,-s*.12,s*.13,s*.28);
    ctx.restore();
  }

  function drawTower(ctx, x, y, s, ownerColor) {
    ctx.save();
    const w=s*.23,h=s*.43, faction=ownerColor||"#d7dce2";
    ctx.fillStyle="rgba(10,18,24,.25)";ctx.beginPath();ctx.ellipse(x,y+s*.25,s*.28,s*.11,0,0,Math.PI*2);ctx.fill();
    // Double the visible tower height while keeping its footprint anchored
    // to the same province center. The shadow/base remain at their old size.
    const baseY = y + s*.25;
    ctx.translate(0, baseY); ctx.scale(1, 2); ctx.translate(0, -baseY);
    ctx.fillStyle="#b9c0c3";ctx.strokeStyle="#535d60";ctx.lineWidth=Math.max(1.2,s*.03);
    ctx.fillRect(x-w,y-h*.35,w*2,h*.95);ctx.strokeRect(x-w,y-h*.35,w*2,h*.95);
    ctx.fillStyle="#d9ddda";ctx.fillRect(x-w*1.12,y-h*.55,w*2.24,h*.22);ctx.strokeRect(x-w*1.12,y-h*.55,w*2.24,h*.22);
    for(let i=-1;i<=1;i++){ctx.fillStyle="#707a7d";ctx.fillRect(x+i*w*.62-w*.14,y-h*.66,w*.28,h*.16);}
    ctx.fillStyle="#465155";ctx.fillRect(x-s*.045,y+h*.08,s*.09,h*.5);
    // small faction pennant
    ctx.strokeStyle="#30393c";ctx.lineWidth=Math.max(1,s*.018);ctx.beginPath();ctx.moveTo(x+w*.82,y-h*.58);ctx.lineTo(x+w*.82,y-h*1.02);ctx.stroke();
    ctx.fillStyle=faction;ctx.beginPath();ctx.moveTo(x+w*.84,y-h*1.0);ctx.lineTo(x+w*1.48,y-h*.86);ctx.lineTo(x+w*.84,y-h*.7);ctx.closePath();ctx.fill();
    ctx.restore();
  }


  function drawCapital(ctx, x, y, s, ownerColor) {
    ctx.save();
    const faction = ownerColor || "#d7dce2";
    const sprite = R.sprites.capital;
    if (sprite && sprite.complete && sprite.naturalWidth) {
      // The new capital artwork is tall and already centered on its transparent canvas.
      // Anchor it slightly above the hex center, but keep its horizontal center exact.
      const w = s * 1.34, h = s * 1.50;
      const top = y - s * 1.10;
      ctx.shadowColor = "rgba(0,0,0,.32)"; ctx.shadowBlur = s*.10; ctx.shadowOffsetY = s*.04;
      ctx.drawImage(sprite,x-w/2,top,w,h);
      ctx.shadowColor="transparent"; ctx.shadowBlur=0; ctx.shadowOffsetY=0;
      // A small owner-coloured pennant keeps the capital identifiable by faction.
      ctx.strokeStyle="#30393c"; ctx.lineWidth=Math.max(1,s*.025);
      ctx.beginPath(); ctx.moveTo(x+w*.28,top+h*.31); ctx.lineTo(x+w*.28,top+h*.08); ctx.stroke();
      ctx.fillStyle=faction; ctx.strokeStyle="#f1e4bf"; ctx.lineWidth=Math.max(.7,s*.012);
      ctx.beginPath(); ctx.moveTo(x+w*.29,top+h*.09); ctx.lineTo(x+w*.53,top+h*.14); ctx.lineTo(x+w*.29,top+h*.20); ctx.closePath(); ctx.fill(); ctx.stroke();
    } else {
      ctx.fillStyle="rgba(8,15,20,.28)"; ctx.beginPath(); ctx.ellipse(x,y+s*.23,s*.34,s*.13,0,0,Math.PI*2); ctx.fill();
      const w=s*.19,h=s*.31; ctx.fillStyle="#c5c9c4"; ctx.strokeStyle="#3d494b"; ctx.lineWidth=Math.max(1.2,s*.028);
      ctx.fillRect(x-w,y-h*.15,w*2,h*.95); ctx.strokeRect(x-w,y-h*.15,w*2,h*.95);
      for(let i=-1;i<=1;i++){ctx.fillStyle="#e0e1d8";ctx.fillRect(x+i*w*.72-w*.25,y-h*.48,w*.5,h*.38);ctx.strokeRect(x+i*w*.72-w*.25,y-h*.48,w*.5,h*.38);}
      ctx.fillStyle="#4b5555";ctx.fillRect(x-s*.045,y+s*.05,s*.09,s*.2);
      ctx.strokeStyle="#30393c";ctx.beginPath();ctx.moveTo(x+w*.8,y-h*.5);ctx.lineTo(x+w*.8,y-h*.98);ctx.stroke();
      ctx.fillStyle=faction;ctx.beginPath();ctx.moveTo(x+w*.82,y-h*.96);ctx.lineTo(x+w*1.65,y-h*.78);ctx.lineTo(x+w*.82,y-h*.62);ctx.closePath();ctx.fill();
    }
    ctx.restore();
  }

  function drawUnitIcon(ctx, str, x, y, r) {
    ctx.save();
    ctx.strokeStyle = "#0b1020";
    ctx.fillStyle = "#0b1020";
    ctx.lineWidth = Math.max(1.6, r * 0.16);
    ctx.lineCap = "round";
    if (str === 1) {
      // peasant: pitchfork
      ctx.beginPath();
      ctx.moveTo(x, y + r * 0.7); ctx.lineTo(x, y - r * 0.1);
      ctx.moveTo(x - r * 0.45, y - r * 0.55); ctx.lineTo(x - r * 0.45, y - r * 0.1);
      ctx.moveTo(x, y - r * 0.75); ctx.lineTo(x, y - r * 0.1);
      ctx.moveTo(x + r * 0.45, y - r * 0.55); ctx.lineTo(x + r * 0.45, y - r * 0.1);
      ctx.moveTo(x - r * 0.45, y - r * 0.55); ctx.quadraticCurveTo(x, y - r * 0.85, x + r * 0.45, y - r * 0.55);
      ctx.stroke();
    } else if (str === 2) {
      // spearman: spear
      ctx.beginPath();
      ctx.moveTo(x - r * 0.65, y + r * 0.65); ctx.lineTo(x + r * 0.35, y - r * 0.35);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + r * 0.15, y - r * 0.75);
      ctx.lineTo(x + r * 0.75, y - r * 0.15);
      ctx.lineTo(x + r * 0.35, y - r * 0.35);
      ctx.closePath(); ctx.fill();
    } else if (str === 3) {
      // baron: crown
      const w = r * 0.8, h = r * 0.55, yb = y + r * 0.45;
      ctx.beginPath();
      ctx.moveTo(x - w, yb);
      ctx.lineTo(x - w, y - h * 0.4);
      ctx.lineTo(x - w * 0.5, y + r * 0.05);
      ctx.lineTo(x, y - h);
      ctx.lineTo(x + w * 0.5, y + r * 0.05);
      ctx.lineTo(x + w, y - h * 0.4);
      ctx.lineTo(x + w, yb);
      ctx.closePath(); ctx.fill();
    } else {
      // knight: shield with cross
      const w = r * 0.75, h = r * 0.9;
      ctx.beginPath();
      ctx.moveTo(x - w, y - h * 0.5);
      ctx.lineTo(x + w, y - h * 0.5);
      ctx.lineTo(x + w, y + h * 0.1);
      ctx.quadraticCurveTo(x + w, y + h * 0.75, x, y + h * 0.85);
      ctx.quadraticCurveTo(x - w, y + h * 0.75, x - w, y + h * 0.1);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = Math.max(1.4, r * 0.14);
      ctx.beginPath();
      ctx.moveTo(x, y - h * 0.35); ctx.lineTo(x, y + h * 0.45);
      ctx.moveTo(x - w * 0.55, y - h * 0.05); ctx.lineTo(x + w * 0.55, y - h * 0.05);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawArmy(ctx, x, y, s, army, ownerColor, t) {
    // Static unit placement avoids forcing a full-map redraw every animation frame.

    const r = s * 0.37;
    const bounce = army.owner === 0 && !army.moved ? Math.max(0, Math.sin(t / 145)) * s * 0.16 : 0;
    y -= bounce;
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = ownerColor;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, s * 0.05);
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.stroke();
    const sprite = R.sprites[army.str];
    if (sprite && sprite.complete && sprite.naturalWidth) {
      const iw = s * 1.06, ih = s * 1.22;
      ctx.drawImage(sprite, x-iw/2, y-ih*0.62, iw, ih);
    } else drawUnitIcon(ctx, army.str, x, y, r * 0.92);
    // strength pips under the badge
    const n = army.str;
    const pr = Math.max(1.6, s * 0.045);
    const gap = pr * 2.6;
    const totalW = gap * (n - 1);
    ctx.fillStyle = "#f8fafc";
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.arc(x - totalW / 2 + i * gap, y + r + s * 0.13, pr, 0, Math.PI * 2);
      ctx.fill();
    }
    if (army.moved) {
      ctx.globalAlpha = 0.35;
      ctx.beginPath(); ctx.arc(x, y, r + s * 0.07, 0, Math.PI * 2);
      ctx.strokeStyle = "#0b1020"; ctx.lineWidth = Math.max(2, s * 0.06); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    r = Math.round(r * f); g = Math.round(g * f); b = Math.round(b * f);
    return "rgb(" + r + "," + g + "," + b + ")";
  }


  // One edge for every owned-territory boundary. Internal edges between cells
  // of the same state are deliberately omitted; disconnected components simply
  // produce separate outlines through their own exposed edges.
  function getTerritoryEdges(state) {
    const edgeCorners = [[0,1],[5,0],[4,5],[3,4],[2,3],[1,2]];
    const edges = [];
    for (const key of state.cellList) {
      const cell = state.cells[key];
      if (!cell || cell.owner < 0) continue;
      const center = OW.hex.pixel(cell.q, cell.r, OW.C.BASE_HEX);
      const corners = OW.hex.corners(center.x, center.y, OW.C.BASE_HEX * 0.96);
      const neighbors = OW.hex.neighbors(cell.q, cell.r);
      for (let d = 0; d < 6; d++) {
        const nk = neighbors[d].key;
        const neighbor = state.cells[nk];
        if (neighbor && neighbor.owner === cell.owner) continue;
        // Between two player states, draw the shared edge only once.
        if (neighbor && neighbor.owner >= 0 && key > nk) continue;
        const pair = edgeCorners[d];
        edges.push({
          key, neighborKey: neighbor ? nk : null,
          owner: cell.owner,
          neighborOwner: neighbor && neighbor.owner >= 0 ? neighbor.owner : null,
          a: corners[pair[0]], b: corners[pair[1]],
        });
      }
    }
    return edges;
  }

  // Oil provinces receive a matte petroleum-black perimeter. Where an oil
  // hex touches another player's territory, leave that shared edge to the
  // brighter silver political border drawn immediately afterwards.
  function drawOilCellBorders(ctx, state, size) {
    const edgeCorners = [[0,1],[5,0],[4,5],[3,4],[2,3],[1,2]];
    ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const key of state.cellList) {
      const cell = state.cells[key];
      if (!cell || !cell.oil) continue;
      const center = OW.hex.pixel(cell.q, cell.r, OW.C.BASE_HEX);
      const corners = OW.hex.corners(center.x, center.y, OW.C.BASE_HEX * 0.96);
      const neighbors = OW.hex.neighbors(cell.q, cell.r);
      for (let d = 0; d < 6; d++) {
        const neighbor = state.cells[neighbors[d].key];
        // Political borders between two different owners stay silver.
        if (neighbor && cell.owner >= 0 && neighbor.owner >= 0 && cell.owner !== neighbor.owner) continue;
        const pair = edgeCorners[d];
        const a = toScreen(corners[pair[0]].x, corners[pair[0]].y);
        const b = toScreen(corners[pair[1]].x, corners[pair[1]].y);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = "rgba(8,10,11,0.96)";
        ctx.lineWidth = Math.max(3.4, size * 0.105); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = "rgba(49,56,59,0.98)";
        ctx.lineWidth = Math.max(2.2, size * 0.067); ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawTerritoryBorders(ctx, state, size) {
    const edges = getTerritoryEdges(state);
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const edge of edges) {
      const a = toScreen(edge.a.x, edge.a.y);
      const b = toScreen(edge.b.x, edge.b.y);
      // Metallic silver territory edge: dark bevel underneath, bright steel centre,
      // and a narrow highlight. Shared player borders are drawn once by getTerritoryEdges.
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = "rgba(12,19,25,0.88)";
      ctx.lineWidth = Math.max(3.6, size * 0.107);
      ctx.stroke();
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      const gradient = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      gradient.addColorStop(0, "#aebbc3");
      gradient.addColorStop(0.22, "#ffffff");
      gradient.addColorStop(0.5, "#dce4e9");
      gradient.addColorStop(0.78, "#ffffff");
      gradient.addColorStop(1, "#b7c4cc");
      ctx.strokeStyle = gradient;
      ctx.globalAlpha = 1;
      ctx.lineWidth = Math.max(2.5, size * 0.068);
      ctx.stroke();
    }
    ctx.restore();
  }


  // Paint connected obstacle groups as one continuous landform. Political cell
  // borders are drawn later, so the terrain artwork itself never repeats per hex.

  // Raised perimeter of the hex-board: the map reads as a physical tabletop
  // diorama instead of a flat canvas. Side faces are painted before the tops.
  function drawBoardSides(ctx, state, size) {
    const dirs = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];
    const edgePairs = [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0]];
    const faces = [];
    for (const key of state.cellList) {
      const cell = state.cells[key];
      const p = OW.hex.pixel(cell.q, cell.r, OW.C.BASE_HEX);
      const sp = toScreen(p.x, p.y);
      const corners = screenHexCorners(sp.x, sp.y, size * .96);
      const neighbours = OW.hex.neighbors(cell.q, cell.r);
      for (let d=0; d<6; d++) {
        if (state.cells[neighbours[d].key]) continue;
        const [ia,ib] = edgePairs[d], a=corners[ia], b=corners[ib];
        const drop = Math.max(5, size * .34);
        const owner = cell.owner >= 0 ? state.players[cell.owner] : null;
        const base = owner ? owner.color : (cell.oil ? '#9a7040' : '#81745d');
        faces.push({ depth:(a.y+b.y)*.5, a,b,drop,base });
      }
    }
    faces.sort((a,b)=>a.depth-b.depth);
    ctx.save(); ctx.lineJoin='round';
    for (const f of faces) {
      const dark = shade(f.base, .58);
      ctx.beginPath();
      ctx.moveTo(f.a.x,f.a.y); ctx.lineTo(f.b.x,f.b.y);
      ctx.lineTo(f.b.x,f.b.y+f.drop); ctx.lineTo(f.a.x,f.a.y+f.drop);
      ctx.closePath();
      ctx.fillStyle=dark; ctx.fill();
      ctx.strokeStyle='rgba(28,35,31,.62)';
      ctx.lineWidth=Math.max(1,size*.025); ctx.stroke();
      // Narrow sunlit bevel along the upper rim.
      ctx.beginPath(); ctx.moveTo(f.a.x,f.a.y); ctx.lineTo(f.b.x,f.b.y);
      ctx.strokeStyle='rgba(255,244,198,.42)'; ctx.lineWidth=Math.max(1,size*.035); ctx.stroke();
    }
    ctx.restore();
  }

  function drawObstacleGroups(ctx, state, size) {
    const obstacles = state.obstacles || [];
    const byKey = new Map(obstacles.map(o => [OW.hex.key(o.q,o.r), o]));
    const seen = new Set();
    const dirs = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];
    for (const first of obstacles) {
      const firstKey = OW.hex.key(first.q,first.r);
      if (seen.has(firstKey)) continue;
      const type = first.type;
      const group = [], stack = [first]; seen.add(firstKey);
      while (stack.length) {
        const o = stack.pop(); group.push(o);
        for (const [dq,dr] of dirs) {
          const k = OW.hex.key(o.q+dq,o.r+dr), n = byKey.get(k);
          if (n && n.type === type && !seen.has(k)) { seen.add(k); stack.push(n); }
        }
      }
      const points = group.map(o => { const p=OW.hex.pixel(o.q,o.r,OW.C.BASE_HEX); return toScreen(p.x,p.y); });
      const minX=Math.min(...points.map(p=>p.x))-size*1.1, maxX=Math.max(...points.map(p=>p.x))+size*1.1;
      const minY=Math.min(...points.map(p=>p.y))-size*1.1, maxY=Math.max(...points.map(p=>p.y))+size*1.1;
      // 2.5D relief: extrude the exposed hex edges before painting the top
      // surface. Mountains rise above the board; lakes are recessed below it.
      // The logical hex coordinates and all gameplay rules remain untouched.
      const edgePairs=[[0,1],[1,2],[2,3],[3,4],[4,5],[5,0]];
      const relief=type==='mountain' ? size*.72 : size*.24;
      const wallColor=type==='mountain' ? ['#596267','#414b50','#303a40'] : ['#174d63','#123e52','#0c3042'];
      ctx.save(); ctx.lineJoin='round';
      for(const o of group){
        const p=OW.hex.pixel(o.q,o.r,OW.C.BASE_HEX),sp=toScreen(p.x,p.y),corners=screenHexCorners(sp.x,sp.y,size*.96),ns=OW.hex.neighbors(o.q,o.r);
        for(let d=0;d<6;d++){
          const neighbour=byKey.get(ns[d].key);
          if(neighbour && neighbour.type===type) continue;
          const pair=edgePairs[d],a=corners[pair[0]],b=corners[pair[1]];
          const lowerA={x:a.x,y:a.y+relief},lowerB={x:b.x,y:b.y+relief};
          ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.lineTo(lowerB.x,lowerB.y);ctx.lineTo(lowerA.x,lowerA.y);ctx.closePath();
          const shade=(d===1||d===2)?0:(d===4||d===5)?2:1;
          ctx.fillStyle=wallColor[shade];ctx.fill();
          ctx.strokeStyle=type==='mountain'?'rgba(20,29,33,.58)':'rgba(5,35,48,.65)';ctx.lineWidth=Math.max(1,size*.025);ctx.stroke();
        }
      }
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      for (const p of points) { const corners=screenHexCorners(p.x,p.y,size*.96); ctx.moveTo(corners[0].x,corners[0].y); for(let i=1;i<6;i++)ctx.lineTo(corners[i].x,corners[i].y);ctx.closePath(); }
      ctx.clip();
      if (type === 'water') {
        const g=ctx.createLinearGradient(minX,minY,maxX,maxY);
        g.addColorStop(0,'#2c718e'); g.addColorStop(.48,'#247f9c'); g.addColorStop(1,'#16566f');
        ctx.fillStyle=g;ctx.fillRect(minX,minY,maxX-minX,maxY-minY);
        // Illustrated lake artwork adds a miniature shoreline and depth while
        // remaining clipped to the actual connected water cells.
        const lakeSprites=R.sprites.lakes || [];
        const lakeSprite=lakeSprites.length ? lakeSprites[Math.floor(hash2(group[0].q,group[0].r)*lakeSprites.length)] : R.sprites.lake;
        if(lakeSprite && lakeSprite.complete && lakeSprite.naturalWidth){
          const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
          const iw=Math.max(size*2.4,(maxX-minX)+size*.65), ih=iw*lakeSprite.naturalHeight/lakeSprite.naturalWidth;
          ctx.globalAlpha=.78;ctx.drawImage(lakeSprite,cx-iw/2,cy-ih/2,iw,ih);ctx.globalAlpha=1;
        }
        // Broad, continuous current lines share the same world-space phase.
        for(let y=minY-size;y<maxY+size;y+=size*.34){
          ctx.beginPath();
          for(let x=minX-size;x<=maxX+size;x+=size*.12){
            const yy=y+Math.sin(x/size*.72+y/size*.31)*size*.035;
            if(x===minX-size)ctx.moveTo(x,yy);else ctx.lineTo(x,yy);
          }
          ctx.strokeStyle='rgba(151,224,231,.24)';ctx.lineWidth=Math.max(1,size*.035);ctx.stroke();
        }
        for(let i=0;i<group.length*2;i++){
          const x=minX+hash2(i+group[0].q,group[0].r)*Math.max(1,maxX-minX), y=minY+hash2(i+group[0].r,group[0].q+7)*Math.max(1,maxY-minY);
          ctx.beginPath();ctx.ellipse(x,y,size*(.045+hash2(i,3)*.035),size*.012,0,0,Math.PI*2);
          ctx.fillStyle='rgba(204,244,238,.36)';ctx.fill();
        }
        // Natural rocky shoreline is drawn only along the outside edge of the group.
        ctx.restore(); ctx.save();
        ctx.lineJoin='round';ctx.lineCap='round';
        for(const o of group){
          const p=OW.hex.pixel(o.q,o.r,OW.C.BASE_HEX),sp=toScreen(p.x,p.y),corners=screenHexCorners(sp.x,sp.y,size*.96),ns=OW.hex.neighbors(o.q,o.r);
          for(let d=0;d<6;d++)if(!byKey.has(ns[d].key)||byKey.get(ns[d].key).type!=='water'){
            const pair=[[0,1],[5,0],[4,5],[3,4],[2,3],[1,2]][d],a=corners[pair[0]],b=corners[pair[1]];
            // Layered soft shoreline: dark wet edge, broad sandy transition and foam highlight.
            ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle='rgba(15,57,62,.72)';ctx.lineWidth=Math.max(3,size*.16);ctx.stroke();
            ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle='rgba(205,190,143,.88)';ctx.lineWidth=Math.max(2,size*.105);ctx.stroke();
            ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle='rgba(225,219,181,.72)';ctx.lineWidth=Math.max(1,size*.035);ctx.stroke();
          }
        }
        ctx.restore();
      } else {
        const g=ctx.createLinearGradient(minX,minY,maxX,maxY);g.addColorStop(0,'#a9b0ad');g.addColorStop(.5,'#777f80');g.addColorStop(1,'#505b60');
        ctx.fillStyle=g;ctx.fillRect(minX,minY,maxX-minX,maxY-minY);
        // One illustrated massif per connected obstacle group. The procedural
        // map generation is unchanged; only the rendering varies by group seed.
        const mountainSprites=R.sprites.mountains || [];
        const mountainSprite=mountainSprites.length ? mountainSprites[Math.floor(hash2(group[0].q,group[0].r)*mountainSprites.length)] : null;
        if(mountainSprite && mountainSprite.complete && mountainSprite.naturalWidth){
          const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
          const iw=Math.max(size*2.7,(maxX-minX)+size*1.25), ih=iw*mountainSprite.naturalHeight/mountainSprite.naturalWidth;
          ctx.globalAlpha=.96;ctx.drawImage(mountainSprite,cx-iw/2,cy-ih*.62,iw,ih);ctx.globalAlpha=1;
        } else {
          const step=size*.72,ridge=[];
          for(let x=minX-size;x<=maxX+size;x+=step){const h=size*(.35+hash2(Math.round(x/step),group[0].q+group[0].r)*.62);ridge.push({x,y:minY+size*.95-h});}
          ctx.beginPath();ctx.moveTo(ridge[0].x,maxY+size);ctx.lineTo(ridge[0].x,ridge[0].y);
          for(let i=1;i<ridge.length;i++)ctx.lineTo(ridge[i].x,ridge[i].y);
          ctx.lineTo(ridge[ridge.length-1].x,maxY+size);ctx.closePath();
          const rock=ctx.createLinearGradient(minX,minY,maxX,maxY);rock.addColorStop(0,'#d0d0c8');rock.addColorStop(.35,'#858d8d');rock.addColorStop(1,'#465158');ctx.fillStyle=rock;ctx.fill();
        }
      }
      ctx.restore();
    }
  }


  // Foreground rock lips are drawn after armies: low relief mountains should
  // occlude the lower part of pieces standing on/behind the near edge.
  // This is a shallow cliff, not a tall mountain wall.
  function drawMountainForeground(ctx, state, size) {
    // Repaint the lower foreground of each mountain massif after units.
    // The upper peaks stay behind the board; only the near slopes/ridge base
    // overlap cells and the lower legs of units behind the massif.
    const obstacles = (state.obstacles || []).filter(o => o.type === 'mountain');
    if (!obstacles.length) return;
    const byKey = new Map(obstacles.map(o => [OW.hex.key(o.q,o.r), o]));
    const seen = new Set();
    const dirs = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];
    const edgePairs = [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0]];
    const groups = [];
    for (const first of obstacles) {
      const firstKey=OW.hex.key(first.q,first.r);
      if (seen.has(firstKey)) continue;
      const group=[], stack=[first]; seen.add(firstKey);
      while(stack.length) {
        const o=stack.pop(); group.push(o);
        for(const [dq,dr] of dirs) {
          const n=byKey.get(OW.hex.key(o.q+dq,o.r+dr));
          if(n && !seen.has(OW.hex.key(n.q,n.r))) {
            seen.add(OW.hex.key(n.q,n.r)); stack.push(n);
          }
        }
      }
      groups.push(group);
    }
    ctx.save();
    for (const group of groups) {
      const points=group.map(o=>{const p=OW.hex.pixel(o.q,o.r,OW.C.BASE_HEX);return toScreen(p.x,p.y);});
      const minX=Math.min(...points.map(p=>p.x))-size*1.1;
      const maxX=Math.max(...points.map(p=>p.x))+size*1.1;
      const minY=Math.min(...points.map(p=>p.y))-size*1.1;
      const maxY=Math.max(...points.map(p=>p.y))+size*1.1;
      const mountainSprites=R.sprites.mountains || [];
      const sprite=mountainSprites.length
        ? mountainSprites[Math.floor(hash2(group[0].q,group[0].r)*mountainSprites.length)]
        : null;
      if (sprite && sprite.complete && sprite.naturalWidth) {
        const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
        const iw=Math.max(size*2.7,(maxX-minX)+size*1.25);
        const ih=iw*sprite.naturalHeight/sprite.naturalWidth;
        const dx=cx-iw/2, dy=cy-ih*.62;
        // Keep only the near foothills: this is the visual occluder.
        // It intentionally hides the feet/lower legs, not the whole unit.
        const cutY=dy+ih*.57;
        ctx.save();
        ctx.beginPath();
        ctx.rect(dx-size*.08,cutY,iw+size*.16,dy+ih-cutY+size*.12);
        ctx.clip();
        ctx.globalAlpha=.98;
        ctx.drawImage(sprite,dx,dy,iw,ih);
        ctx.restore();
      } else {
        // Fallback: a shallow shaded near-side rock ledge.
        for(const o of group) {
          const p=OW.hex.pixel(o.q,o.r,OW.C.BASE_HEX),sp=toScreen(p.x,p.y);
          const corners=screenHexCorners(sp.x,sp.y,size*.96);
          for(let d=0;d<6;d++) {
            const a=corners[d],b=corners[(d+1)%6];
            if((a.y+b.y)*.5 < sp.y+size*.12) continue;
            ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
            ctx.lineTo(b.x,b.y+size*.22);ctx.lineTo(a.x,a.y+size*.22);ctx.closePath();
            const g=ctx.createLinearGradient(0,a.y,0,a.y+size*.22);
            g.addColorStop(0,'#7c8585');g.addColorStop(1,'#343f44');
            ctx.fillStyle=g;ctx.fill();
          }
        }
      }
    }
    ctx.restore();
  }

  function logisticsBand(distance) { return Math.floor(Math.max(0,distance) / 3); }
  function logisticsColor(band) {
    const hue = Math.max(0, 120 - band * 17);
    const light = band >= 8 ? Math.max(12, 42 - (band - 8) * 2) : 48;
    return "hsl(" + hue + ", 62%, " + light + "%)";
  }
  function drawLogisticsZones(ctx, state, capitals, s) {
    const owner = capitals[0] && capitals[0].owner;
    if (owner == null) return;
    const distAt = cell => {
      if (cell.owner === owner) return OW.capitalDistanceAt(state, owner, cell.key);
      if (OW.neighbors(state,cell.key).some(nk => state.cells[nk] && state.cells[nk].owner === owner)) return OW.capitalDistanceAt(state, owner, cell.key);
      return Infinity;
    };
    const edgePairs = [[0,1],[5,0],[4,5],[3,4],[2,3],[1,2]];
    const dirs = OW.hex.DIRS;
    ctx.save(); ctx.lineWidth=Math.max(1,s*.018); ctx.strokeStyle="rgba(24,30,35,.48)";
    for (const key of state.cellList) {
      const cell=state.cells[key], d=distAt(cell);
      if (!Number.isFinite(d)) continue;
      const band=logisticsBand(d);
      if (band===0 || d%5!==0) continue;
      const p=OW.hex.pixel(cell.q,cell.r,OW.C.BASE_HEX), sp=toScreen(p.x,p.y), corners=screenHexCorners(sp.x,sp.y,s);
      for(let i=0;i<6;i++) {
        const dir=dirs[i], nk=OW.hex.key(cell.q+dir[0],cell.r+dir[1]), other=state.cells[nk];
        const od=other?distAt(other):Infinity, ob=Number.isFinite(od)?logisticsBand(od):Infinity;
        if(ob>=band) continue;
        const pair=edgePairs[i];
        ctx.beginPath();ctx.moveTo(corners[pair[0]].x,corners[pair[0]].y);ctx.lineTo(corners[pair[1]].x,corners[pair[1]].y);ctx.stroke();
      }
    }
    ctx.restore();
  }

  function draw(t) {
    const ctx = R.ctx;
    const state = OW.state;
    ctx.setTransform(R.dpr, 0, 0, R.dpr, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, R.W, R.H);
    if (!state) return;
    if (!state.deployMode) { R.deployCache.state = state; R.deployCache.mode = null; R.deployCache.targets = []; }
    const s = OW.C.BASE_HEX * R.view.scale;
    const sel = state.selected ? state.cells[state.selected] : null;
    const selArmy = sel && sel.owner === 0 && sel.army && !sel.army.moved ? sel.army : null;

    // Physical cliff edge first, then elevated/recessed terrain formations.
    drawBoardSides(ctx, state, s);
    // Connected mountains and lakes are painted as continuous landforms.
    drawObstacleGroups(ctx, state, s);
    for (const k of state.cellList) {
      const c = state.cells[k];
      const p = OW.hex.pixel(c.q, c.r, OW.C.BASE_HEX);
      const sp = toScreen(p.x, p.y);
      const owner = c.owner >= 0 ? state.players[c.owner] : null;
      // Illustrated terrain first; the political tint is layered above it at 55%.
      const biome = terrainAt(c.q, c.r);
      hexPath(ctx, sp.x, sp.y, s * 0.96);
      ctx.fillStyle = TERRAIN[biome]; ctx.fill();
      ctx.save(); hexPath(ctx,sp.x,sp.y,s*.96);ctx.clip();
      const seed=hash2(c.q,c.r);
      // Plains use a shared, world-aligned painted texture instead of a separate
      // miniature per hex. The same pattern phase continues across cell edges.
      if (biome === 'plain') {
        const pattern = getMeadowPattern(ctx, s);
        if (pattern) { ctx.globalAlpha = .86; ctx.fillStyle = pattern; ctx.fill(); ctx.globalAlpha = 1; }
        // Sparse local tufts add variation without creating isolated illustrations.
        for (let i=0;i<2;i++) {
          const dx=(hash2(c.q+i+11,c.r+3)*.64-.32)*s;
          const dy=(hash2(c.q+5,c.r+i+17)*.40-.20)*s;
          ctx.strokeStyle='rgba(220,220,150,.30)'; ctx.lineWidth=Math.max(.7,s*.014);
          ctx.beginPath(); ctx.moveTo(sp.x+dx-s*.035,sp.y+dy+s*.025);
          ctx.quadraticCurveTo(sp.x+dx,sp.y+dy-s*.035,sp.x+dx+s*.04,sp.y+dy-s*.012); ctx.stroke();
        }
      } else if (biome === 'forest') {
        // Forest ground is continuous; canopy groups are suggested by overlapping
        // foliage marks rather than one centered picture repeated in every hex.
        for(let i=0;i<4;i++){
          const dx=(hash2(c.q+i+2,c.r)*.72-.36)*s,dy=(hash2(c.q,c.r+i+5)*.48-.24)*s;
          const rr=s*(.10+hash2(i,c.q+c.r)*.035);
          ctx.fillStyle='rgba(37,82,57,.58)';ctx.beginPath();ctx.ellipse(sp.x+dx+rr*.12,sp.y+dy+rr*.28,rr*1.08,rr*.56,0,0,Math.PI*2);ctx.fill();
          ctx.fillStyle=i%2?'rgba(75,132,78,.72)':'rgba(107,151,82,.72)';ctx.beginPath();ctx.arc(sp.x+dx,sp.y+dy,rr,0,Math.PI*2);ctx.fill();
          ctx.fillStyle='rgba(188,203,128,.48)';ctx.beginPath();ctx.arc(sp.x+dx-rr*.25,sp.y+dy-rr*.28,rr*.30,0,Math.PI*2);ctx.fill();
        }
      } else if (biome === 'mountain') {
        ctx.fillStyle='rgba(73,79,77,.36)';ctx.beginPath();ctx.ellipse(sp.x+s*.04,sp.y+s*.22,s*.32,s*.11,-.08,0,Math.PI*2);ctx.fill();
        ctx.fillStyle='#777a78';ctx.beginPath();ctx.moveTo(sp.x-s*.42,sp.y+s*.22);ctx.lineTo(sp.x-s*.08,sp.y-s*.34);ctx.lineTo(sp.x+s*.28,sp.y+s*.22);ctx.closePath();ctx.fill();
        ctx.fillStyle='#d9d8ce';ctx.beginPath();ctx.moveTo(sp.x-s*.08,sp.y-s*.34);ctx.lineTo(sp.x+s*.04,sp.y-s*.13);ctx.lineTo(sp.x-s*.02,sp.y-s*.16);ctx.lineTo(sp.x-s*.13,sp.y-s*.08);ctx.closePath();ctx.fill();
      } else if (biome === 'desert') {
        ctx.strokeStyle='rgba(112,82,45,.28)';ctx.lineWidth=Math.max(1,s*.018);ctx.beginPath();ctx.moveTo(sp.x-s*.35,sp.y+s*.08);ctx.quadraticCurveTo(sp.x,sp.y-s*.08,sp.x+s*.36,sp.y+s*.02);ctx.stroke();
        if(seed>.55){ctx.strokeStyle='#55784a';ctx.lineWidth=Math.max(1,s*.025);ctx.beginPath();ctx.moveTo(sp.x+s*.18,sp.y+s*.2);ctx.lineTo(sp.x+s*.18,sp.y-s*.12);ctx.moveTo(sp.x+s*.18,sp.y);ctx.lineTo(sp.x+s*.08,sp.y-s*.07);ctx.stroke();}
      } else {
        ctx.fillStyle='rgba(245,231,173,.16)';ctx.beginPath();ctx.arc(sp.x-s*.2,sp.y-s*.18,s*.07,0,Math.PI*2);ctx.fill();
        ctx.strokeStyle='rgba(55,91,55,.24)';ctx.lineWidth=Math.max(1,s*.018);ctx.beginPath();ctx.moveTo(sp.x-s*.3,sp.y+s*.18);ctx.lineTo(sp.x+s*.26,sp.y-s*.14);ctx.stroke();
      }
      ctx.restore();
      if (!owner && !c.oil) {
        // Neutral land uses a distinct pale stone treatment, separate from faction colors.
        hexPath(ctx, sp.x, sp.y, s * .96);
        ctx.fillStyle = "rgba(224, 214, 190, .82)"; ctx.fill();
        ctx.save(); hexPath(ctx, sp.x, sp.y, s * .96); ctx.clip();
        ctx.strokeStyle = "rgba(105, 91, 70, .34)"; ctx.lineWidth = Math.max(1, s * .018);
        ctx.beginPath(); ctx.moveTo(sp.x-s*.34,sp.y-s*.18); ctx.lineTo(sp.x+s*.29,sp.y+s*.20);
        ctx.moveTo(sp.x-s*.28,sp.y+s*.25); ctx.lineTo(sp.x+s*.31,sp.y-s*.22); ctx.stroke();
        // Small cairn/stone mark makes neutral provinces recognizable even at low zoom.
        ctx.fillStyle = "#8d877b"; ctx.strokeStyle = "#5e594f"; ctx.lineWidth = Math.max(1,s*.018);
        ctx.beginPath(); ctx.ellipse(sp.x,sp.y+s*.10,s*.17,s*.075,0,0,Math.PI*2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(sp.x-s*.12,sp.y+s*.02); ctx.lineTo(sp.x-s*.04,sp.y-s*.09); ctx.lineTo(sp.x+s*.04,sp.y-s*.02); ctx.lineTo(sp.x+s*.12,sp.y+s*.02); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      if (owner) { hexPath(ctx,sp.x,sp.y,s*.96);ctx.fillStyle=owner.color;ctx.globalAlpha=.55;ctx.fill();ctx.globalAlpha=1; }
      // Subtle cell grid, stronger only on the edge of the playable tile.
      hexPath(ctx, sp.x, sp.y, s * 0.96);
      ctx.strokeStyle = "rgba(31,43,38,.22)"; ctx.lineWidth = Math.max(.7,s*.018); ctx.stroke();
    }

    // Oil-cell perimeter first; silver political borders take precedence on shared edges.
    drawOilCellBorders(ctx, state, s);
    // Draw only the outer borders of each connected state component.
    drawTerritoryBorders(ctx, state, s);

    // Place symbols above the border layer so outlines never obscure units or structures.
    for (const k of state.cellList) {
      const c = state.cells[k];
      const p = OW.hex.pixel(c.q, c.r, OW.C.BASE_HEX);
      const sp = toScreen(p.x, p.y);
      const owner = c.owner >= 0 ? state.players[c.owner] : null;
      if (c.oil) drawDerrick(ctx, sp.x, sp.y, s, owner ? owner.color : null);
      if (c.tower && owner) drawTower(ctx, sp.x, sp.y, s, owner.color);
      if (owner && (state.capitals || []).some(cap => cap.owner === c.owner && cap.key === k)) drawCapital(ctx, sp.x, sp.y+s*.02, s, owner.color);
      if (c.army && state.players[c.army.owner]) drawArmy(ctx, sp.x, sp.y, s, c.army, state.players[c.army.owner].color, t);
    }


    // Low mountain front faces occlude the lower part of nearby units,
    // creating the requested terrain-over-unit depth without increasing peak height.
    drawMountainForeground(ctx, state, s);

    // Culture markers are drawn last, in front of capitals and other large pieces.
    // Culture markers: segmented by foreign cultures; size follows total foreign share.
    for (const k of state.cellList) {
      const c = state.cells[k];
      if (!c || c.oil || c.owner < 0) continue;
      const culture = OW.ensureCulture(c);
      const foreign = Object.entries(culture || {}).filter(([id,v]) => Number(id) !== c.owner && Number(v) > 0.5).sort((a,b)=>Number(b[1])-Number(a[1]));
      const foreignTotal = foreign.reduce((sum,entry)=>sum+Number(entry[1]),0);
      if (foreignTotal < 0.8) continue;
      const p = OW.hex.pixel(c.q,c.r,OW.C.BASE_HEX), sp = toScreen(p.x,p.y);
      const radius = s * (0.045 + 0.12 * Math.sqrt(foreignTotal / 100));
      const x = sp.x + s * 0.34, y = sp.y - s * 0.30;
      let angle = -Math.PI/2;
      ctx.save(); ctx.beginPath(); ctx.arc(x,y,radius+Math.max(1,s*.012),0,Math.PI*2); ctx.fillStyle='rgba(12,16,22,.9)'; ctx.fill();
      for (const [id,value] of foreign) {
        const sweep = Math.PI*2*Number(value)/foreignTotal;
        ctx.beginPath(); ctx.moveTo(x,y); ctx.arc(x,y,radius,angle,angle+sweep); ctx.closePath();
        ctx.fillStyle = state.players[Number(id)] ? state.players[Number(id)].color : '#999'; ctx.fill(); angle += sweep;
      }
      ctx.restore();
    }

    // Tower placement: show the same capital-distance bands and a coin badge
    // for the logistics surcharge only. Cultural pricing remains in towerCostAt.
    if (state.deployMode === "tower" && state.phase === "player") {
      const cache = R.deployCache;
      if (cache.state !== state || cache.mode !== "tower") {
        cache.state = state; cache.mode = "tower"; cache.targets = state.cellList.filter(k => {
          const c = state.cells[k]; return c.owner === 0 && !c.oil && !c.tower && !c.army;
        });
      }
      const capitals=(state.capitals||[]).filter(cap=>cap.owner===0 && state.cells[cap.key] && state.cells[cap.key].owner===0);
      drawLogisticsZones(ctx,state,capitals,s);
      for (const k of cache.targets) {
        const c = state.cells[k], p = OW.hex.pixel(c.q,c.r,OW.C.BASE_HEX), sp=toScreen(p.x,p.y);
        const distance=OW.capitalDistanceFromFundingAt(state,0,k,k);
        const band=logisticsBand(distance);
        const logistics=OW.logisticsMultiplierFromFundingAt(state,0,k,k);
        const surcharge=Math.max(0,Math.round(OW.C.TOWER_COST*(logistics-1)));
        const label="+"+surcharge;
        ctx.beginPath(); ctx.arc(sp.x,sp.y,s*0.43,0,Math.PI*2);
        ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = Math.max(2.2,s*0.075); ctx.globalAlpha = 0.95; ctx.stroke(); ctx.globalAlpha = 1;
        ctx.beginPath();ctx.arc(sp.x,sp.y,s*.31,0,Math.PI*2);
        ctx.fillStyle=logisticsColor(band);ctx.globalAlpha=.96;ctx.fill();
        ctx.strokeStyle="rgba(255,255,255,.92)";ctx.lineWidth=Math.max(1.2,s*.035);ctx.stroke();ctx.globalAlpha=1;
        ctx.fillStyle="#ffffff";ctx.textAlign="center";ctx.textBaseline="middle";
        ctx.font="800 "+Math.max(7,Math.min(s*.22,s*.58/Math.max(2,label.length)))+"px system-ui, sans-serif";
        ctx.shadowColor="rgba(0,0,0,.65)";ctx.shadowBlur=Math.max(1,s*.025);
        ctx.fillText(label,sp.x,sp.y+s*.01);ctx.shadowBlur=0;
      }
    }

    // Recruitment placement highlights. Zone boundaries are visible only
    // while choosing a unit; each target badge shows the real rounded coin
    // surcharge after cultural pricing, not a percentage the player must work out.
    if (state.deployMode && state.deployMode !== "tower" && state.phase === "player") {
      const capitals=(state.capitals||[]).filter(cap=>cap.owner===0 && state.cells[cap.key] && state.cells[cap.key].owner===0);
      drawLogisticsZones(ctx,state,capitals,s);
      const cache = R.deployCache;
      if (cache.state !== state || cache.mode !== state.deployMode) {
        cache.state = state; cache.mode = state.deployMode;
        cache.targets = state.cellList.filter(k => OW.canDeployAt(state, k, 0, state.deployMode));
      }
      const baseCost=OW.costToLevel(state.deployMode);
      for (const k of cache.targets) {
        const c = state.cells[k], p = OW.hex.pixel(c.q,c.r,OW.C.BASE_HEX), sp=toScreen(p.x,p.y);
        const quote=OW.recruitmentQuoteAt(state,0,k,baseCost);
        const logistics=quote && Number.isFinite(quote.logisticsMultiplier) ? quote.logisticsMultiplier : 1;
        const band=Math.round((logistics-1)*10);
        const radius=s*.39;
        ctx.beginPath();ctx.arc(sp.x,sp.y,radius,0,Math.PI*2);
        ctx.fillStyle=logisticsColor(band);ctx.globalAlpha=.96;ctx.fill();
        ctx.strokeStyle="rgba(255,255,255,.92)";ctx.lineWidth=Math.max(1.2,s*.035);ctx.stroke();ctx.globalAlpha=1;
        const logisticsSurcharge=Math.max(0,Math.round(baseCost*(logistics-1)));
        const label="+"+logisticsSurcharge;
        ctx.fillStyle="#ffffff";ctx.textAlign="center";ctx.textBaseline="middle";
        ctx.font="800 "+Math.max(7,Math.min(s*.24,s*.64/Math.max(2,label.length)))+"px system-ui, sans-serif";
        ctx.shadowColor="rgba(0,0,0,.65)";ctx.shadowBlur=Math.max(1,s*.025);
        ctx.fillText(label,sp.x,sp.y+s*.01);ctx.shadowBlur=0;
      }
    }

    // Friendly movement range and reachable final-step attack targets.
    if (selArmy && sel) {
      const reachable = new Set(OW.moveRange(state, sel.key, 3));
      for (const nk of reachable) {
        const n = state.cells[nk], p = OW.hex.pixel(n.q,n.r,OW.C.BASE_HEX), sp=toScreen(p.x,p.y);
        if (n.owner !== 0) {
          const pr=OW.predict(state,sel.key,nk);
          ctx.beginPath();ctx.arc(sp.x,sp.y,s*0.42,0,Math.PI*2);
          ctx.strokeStyle=pr.win?"#f87171":"#7f1d1d";ctx.lineWidth=Math.max(2,s*0.07);ctx.stroke();
        }
      }
      for (const nk of reachable) {
        const n=state.cells[nk], p=OW.hex.pixel(n.q,n.r,OW.C.BASE_HEX), sp=toScreen(p.x,p.y);
        ctx.beginPath();ctx.arc(sp.x,sp.y,s*0.37,0,Math.PI*2);
        ctx.strokeStyle="#4ade80";ctx.globalAlpha=0.9;ctx.lineWidth=Math.max(2,s*0.07);ctx.stroke();ctx.globalAlpha=1;
      }
    }

    // hover
    if (state.hover && state.cells[state.hover]) {
      const c = state.cells[state.hover];
      const p = OW.hex.pixel(c.q, c.r, OW.C.BASE_HEX);
      const sp = toScreen(p.x, p.y);
      hexPath(ctx, sp.x, sp.y, s * 0.96);
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = Math.max(1.4, s * 0.04);
      ctx.stroke();
    }

    // selection pulse
    if (sel) {
      const p = OW.hex.pixel(sel.q, sel.r, OW.C.BASE_HEX);
      const sp = toScreen(p.x, p.y);
      const pulse = 0.65 + 0.35 * Math.sin(t / 240);
      hexPath(ctx, sp.x, sp.y, s * 1.02);
      ctx.strokeStyle = "rgba(255,255,255," + pulse.toFixed(3) + ")";
      ctx.lineWidth = Math.max(2.5, s * 0.09);
      ctx.shadowColor = "#ffffff";
      ctx.shadowBlur = 12 * pulse;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
  }

  let drawPending = false;
  function hasReadyPlayerUnits() {
    const st = OW.state;
    return !!(st && st.phase === "player" && st.cellList.some(k => {
      const c = st.cells[k]; return c.owner === 0 && c.army && !c.army.moved;
    }));
  }
  let animationTimer = null;
  function requestDraw() {
    if (drawPending || !R.ctx) return;
    drawPending = true;
    requestAnimationFrame((t) => {
      drawPending = false;
      draw(t || 0);
      if (hasReadyPlayerUnits() && animationTimer === null) {
        animationTimer = setTimeout(() => { animationTimer = null; requestDraw(); }, 1000 / 15);
      }
    });
  }

  /* ---------------- input ---------------- */
  function bind() {
    const cv = R.canvas;
    cv.style.touchAction = "none";
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      const r = cv.getBoundingClientRect();
      R.pointers.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
      if (R.pointers.size === 2) {
        const pts = [...R.pointers.values()];
        R.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
      if (R.pointers.size === 1) {
        R.dragStart = { x: e.clientX - r.left, y: e.clientY - r.top };
        R.dragMoved = false;
      }
    });
    cv.addEventListener("pointermove", (e) => {
      if (!R.pointers.has(e.pointerId)) {
        // hover (mouse only)
        if (e.pointerType === "mouse") {
          const r = cv.getBoundingClientRect();
          const key = hexAt(e.clientX - r.left, e.clientY - r.top);
          if (OW.state && key !== OW.state.hover) {
            OW.state.hover = key;
            if (R.hooks.onCellHover) R.hooks.onCellHover(key);
            requestDraw();
          }
        }
        return;
      }
      const r = cv.getBoundingClientRect();
      const prev = R.pointers.get(e.pointerId);
      const cur = { x: e.clientX - r.left, y: e.clientY - r.top };
      R.pointers.set(e.pointerId, cur);
      if (R.pointers.size === 1) {
        const dx = cur.x - prev.x, dy = cur.y - prev.y;
        if (R.dragStart && Math.hypot(cur.x - R.dragStart.x, cur.y - R.dragStart.y) > 7) R.dragMoved = true;
        if (R.dragMoved) {
          R.view.ox += dx;
          R.view.oy += dy;
          clampCamera();
          requestDraw();
        }
      } else if (R.pointers.size === 2) {
        const pts = [...R.pointers.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (R.pinchDist > 0 && d > 0) {
          const mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2;
          zoomAt(mx, my, d / R.pinchDist);
          R.dragMoved = true;
        }
        R.pinchDist = d;
      }
    });
    const up = (e) => {
      const wasSingle = R.pointers.size === 1;
      const wasMoved = R.dragMoved;
      R.pointers.delete(e.pointerId);
      if (R.pointers.size < 2) R.pinchDist = 0;
      if (wasSingle && !wasMoved && e.type === "pointerup") {
        const r = cv.getBoundingClientRect();
        const key = hexAt(e.clientX - r.left, e.clientY - r.top);
        if (R.hooks.onCellClick) R.hooks.onCellClick(key);
      }
      if (R.pointers.size === 0) R.dragStart = null;
      requestDraw();
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
    cv.addEventListener("pointerleave", () => {
      if (OW.state && OW.state.hover) { OW.state.hover = null; if (R.hooks.onCellHover) R.hooks.onCellHover(null); requestDraw(); }
    });
  }

  OW.render = {
    init(canvas, hooks) {
      R.canvas = canvas;
      R.ctx = canvas.getContext("2d");
      if (typeof Image !== "undefined") {
        ["peasant","spearman","knight","paladin"].forEach((name,i)=>{ const im=new Image(); im.onload=requestDraw; im.src="./"+name+".png"; R.sprites[i+1]=im; });
        const capitalImage=new Image(); capitalImage.onload=requestDraw; capitalImage.src="./capital.png"; R.sprites.capital=capitalImage;
        [["mountain","terrain-mountain.png"],["lake","terrain-lake.png"],["field","terrain-field.png"],["forest","terrain-forest.png"]].forEach(([key,file])=>{const im=new Image();im.onload=requestDraw;im.src="./"+file;R.sprites[key]=im;});
        const meadowImage=new Image();meadowImage.onload=()=>{meadowPattern=null;requestDraw();};meadowImage.src="./terrain-meadow.png";R.sprites.meadow=meadowImage;
        R.sprites.mountains=[];R.sprites.lakes=[];
        for(let i=1;i<=4;i++){const m=new Image();m.onload=requestDraw;m.src="./terrain-mountain-"+i+".png";R.sprites.mountains.push(m);const l=new Image();l.onload=requestDraw;l.src="./terrain-lake-"+i+".png";R.sprites.lakes.push(l);}
      }
      R.hooks = hooks || {};
      bind();
      resize();
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => resize()).observe(canvas.parentElement);
      } else {
        window.addEventListener("resize", resize);
      }
      window.addEventListener("orientationchange", () => setTimeout(resize, 200));
      requestDraw();
    },
    resize,
    fit,
    focusCell(key) {
      const cell = OW.state && OW.state.cells[key];
      if (!cell || !R.W || !R.H) return false;
      const point = OW.hex.pixel(cell.q, cell.r, OW.C.BASE_HEX);
      const projected=projectWorld(point.x,point.y);
      R.view.ox = R.W / 2 - projected.x * R.view.scale;
      R.view.oy = R.H / 2 - projected.y * R.view.scale;
      clampCamera();
      requestDraw();
      return true;
    },
    setState() { R.bounds = null; fit(); requestDraw(); },
    // Redraw on demand; a lightweight 15 fps loop runs only while player units can move.
    redraw() { requestDraw(); },
    hexAt,
    getTerritoryEdges,
  };
})();
