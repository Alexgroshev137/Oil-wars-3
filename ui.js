/* Oil Wars — UI: panels, overlays, input wiring, boot, PWA registration */
(function () {
  const OW = globalThis.OW = globalThis.OW || {};

  // Prevent browser/page zoom on iPad and desktop. The map canvas handles its
  // own pinch and wheel zoom; other UI surfaces remain fixed-size.
  const blockPageZoom = (event) => {
    if (event.cancelable) event.preventDefault();
  };
  document.addEventListener("gesturestart", blockPageZoom, { passive: false, capture: true });
  document.addEventListener("gesturechange", blockPageZoom, { passive: false, capture: true });
  document.addEventListener("gestureend", blockPageZoom, { passive: false, capture: true });
  // Safari double-tap smart zoom is separate from pinch gestures.
  // Suppress it globally; the map keeps its own pointer-based pinch zoom.
  document.addEventListener("dblclick", blockPageZoom, { passive: false, capture: true });
  document.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey) blockPageZoom(event);
  }, { passive: false, capture: true });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && ["+", "=", "-", "_", "0"].includes(event.key)) blockPageZoom(event);
  }, true);
  const $ = (id) => document.getElementById(id);
  let els = {};
  let updateScheduled = false;
  let overShownFor = null;
  let lastLogLen = -1;
  let deployMode = null;
  let deployStrength = 1;

  // A tiny timestamp (not another game save) lets a recently backgrounded PWA
  // reopen straight into its existing autosave if iOS reloads the page.
  const RECENT_GAME_KEY = "oilwars.recent-game.v1";
  const RECENT_GAME_TTL = 20 * 60 * 1000; // 20 minutes
  function markRecentGame() {
    try {
      const now = Date.now();
      const previous = Number(localStorage.getItem(RECENT_GAME_KEY));
      // visibilitychange + pagehide may fire together; avoid duplicate writes.
      if (previous && now - previous < 5000) return;
      localStorage.setItem(RECENT_GAME_KEY, String(now));
    } catch (e) {}
  }
  function clearRecentGame() {
    try { localStorage.removeItem(RECENT_GAME_KEY); } catch (e) {}
  }
  function hasRecentGame() {
    try {
      const stamp = Number(localStorage.getItem(RECENT_GAME_KEY));
      if (!stamp || Date.now() - stamp > RECENT_GAME_TTL || stamp > Date.now() + 60000) {
        clearRecentGame();
        return false;
      }
      return true;
    } catch (e) { return false; }
  }

  function toast(msg, ms) {
    const t = els.toast;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._h);
    toast._h = setTimeout(() => t.classList.remove("show"), ms || 2200);
  }

  function scheduleUpdate() {
    if (updateScheduled) return;
    updateScheduled = true;
    requestAnimationFrame(() => {
      updateScheduled = false;
      if (OW.state) update(OW.state);
    });
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

  /* ---------------- panels ---------------- */
  function update(state) {
    const p0 = state.players[0];
    els.roundLabel.textContent = "Раунд " + state.round;
    if (els.saveNote) els.saveNote.textContent = "Автосохранение ✓";
    if (state.phase === "over") clearRecentGame();

    // Compact economy indicator follows the connected territory containing the selected cell.
    renderMapEconomy(state);
    renderTitularCulture(state);
    const pc = OW.countProvinces(state, 0);

    // players
    const rows = state.players.slice().sort((a, b) => (a.id === 0 ? -1 : b.id === 0 ? 1 : (b.provinces || 0) - (a.provinces || 0)));
    els.playersList.innerHTML = rows.map((p) => {
      const prov = OW.countProvinces(state, p.id);
      let economicPower = 0, titularCulture = 0, culturalProvinces = 0;
      for (const k of state.cellList) {
        const c = state.cells[k];
        if (c.owner !== p.id) continue;
        economicPower += OW.provinceIncome(c); // gross income from ordinary + oil provinces
        if (!c.oil) {
          titularCulture += OW.cultureShare(c, p.id) * 100;
          culturalProvinces++;
        }
      }
      const culturePct = culturalProvinces ? Math.round(titularCulture / culturalProvinces) : null;
      const mapPct = state.cellList.length ? (prov.total / state.cellList.length * 100) : 0;
      const status = p.alive ? (p.isAI ? "🤖" : "🧑") : "💀 уничтожена";
      const cls = p.alive ? "" : "dead";
      return '<div class="prow ' + cls + '" data-player-id="' + p.id + '" role="button" tabindex="0" aria-label="Переместить карту к державе ' + esc(p.name) + '">' +
        '<span class="dot" style="background:' + p.color + '"></span>' +
        '<span class="pname">' + esc(p.name) + (p.id === 0 ? " (вы)" : "") + "</span>" +
        '<span class="pstat">' + Math.floor(p.gold + 1e-7) + "🪙</span>" +
        '<span class="pstat pstatus">' + status + "</span>" +
        '<div class="pmetrics"><span>Мощь <b>+' + Math.round(economicPower) + '</b></span>' +
        '<span>Пров. <b>' + prov.total + (prov.oil ? ' · 🛢' + prov.oil : '') + '</b></span>' +
        '<span>Титульная культура <b>' + (culturePct == null ? '—' : culturePct + '%') + '</b></span>' +
        '<span>Карта <b>' + mapPct.toFixed(1).replace('.', ',') + '%</b></span>' +
        '<span>Армия <b>⚔' + prov.armyPower + '</b></span></div>' +
        '</div>';
    }).join("");

    // goals
    const total = state.cellList.length;
    const mine = pc.total;
    const pct = ((mine / total) * 100).toFixed(1);
    els.goalsProgress.innerHTML =
      'Ваши провинции: <b>' + mine + " / " + total + " (" + pct + "%)</b> — победа при ≥75% карты<br>" +
      'Соперники живы: <b>' + state.players.slice(1).filter((p) => p.alive).length + " / 23</b> — победа при уничтожении всех";

    renderProvince(state);
    renderHover(state);
    renderLog(state);

    // end turn
    els.endTurn.disabled = state.phase !== "player";
    if (els.nextUnit) els.nextUnit.disabled = state.phase !== "player" || !state.cellList.some(k => { const c = state.cells[k]; return c.owner === 0 && c.army && !c.army.moved; });
    els.endTurn.title = state.phase === "over" ? "Игра окончена" : "Завершить ход";
    if (els.undo) els.undo.disabled = state.phase !== "player" || !state.undoHistory || state.undoHistory.length === 0;

    // game over overlay
    if (state.phase === "over" && state.endReason === "domination-prompt" && !state.dominationPromptAsked) {
      state.dominationPromptAsked = true;
      OW.save(state);
      const keepPlaying = window.confirm("Вы контролируете не менее 75% карты. Хотите продолжить играть?\n\nОК — продолжить завоевание. Отмена — завершить партию победой.");
      if (keepPlaying) {
        state.dominationContinued = true;
        state.phase = "player"; state.winner = null; state.endReason = null;
        markRecentGame(); OW.save(state); update(state); return;
      }
      state.endReason = "domination";
      OW.save(state);
    }
    if (state.phase === "over" && overShownFor !== state.seed + ":" + state.round) {
      overShownFor = state.seed + ":" + state.round;
      showOver(state);
    }
    if (OW.render && OW.render.redraw) OW.render.redraw();
  }

  function selectedPlayerComponent(state, pid) {
    OW.syncEconomies(state);
    let key = state.selected && state.cells[state.selected] && state.cells[state.selected].owner === pid ? state.selected : null;
    if (!key) key = state.cellList.find(k => state.cells[k].owner === pid) || null;
    if (!key) return null;
    const anchor = state.economyMap[key];
    const forecast = OW.economyForecast(state, pid);
    return { key, anchor, component: forecast.components.find(e => e.anchor === anchor) || null };
  }

  function renderTitularCulture(state) {
    const el = els.titularCulture;
    if (!el) return;
    const selected = selectedPlayerComponent(state, 0);
    const component = selected && selected.component;
    const pct = component && component.normal ? Math.round(component.titularShare / component.normal * 100) : null;
    el.textContent = "👍 " + (pct == null ? "—" : pct + "%");
    el.title = "Уровень титульной культуры выбранной связной части: средняя доля вашей культуры в обычных провинциях этой части (нефть не учитывается)";
  }

  function renderMapEconomy(state) {
    const selected = selectedPlayerComponent(state, 0);
    const goldEl = els.mapEcoGold, netEl = els.mapEcoNet;
    if (!selected) { goldEl.textContent = "0 🪙"; netEl.textContent = "нет территории"; netEl.className = ""; return; }
    const key = selected.key;
    const component = selected.component;
    // Keep treasury, forecast and culture tied to the exact same component.
    goldEl.textContent = Math.floor(OW.goldAt(state, 0, key) + 1e-7) + " 🪙";
    // Show whole coins and reconcile the displayed change with the next
    // displayed treasury balance exactly.
    // Show the real operating result (income minus upkeep), even when an
    // unaffordable army will be dissolved before the next turn begins.
    const shownDelta = component ? component.delta : 0;
    netEl.textContent = (shownDelta >= 0 ? "+" : "") + shownDelta;
    netEl.className = shownDelta >= 0 ? "pos" : "neg";
  }

  function renderProvince(state) {
    const body = els.provBody, act = els.provActions;
    act.innerHTML = "";
    const key = state.selected;
    if (!key || !state.cells[key]) {
      body.innerHTML = '<p class="muted">Кликните по любой провинции на карте — здесь появится подробная информация. Если выбрана ваша армия, клик по соседней клетке — это ход или атака.</p>';
      return;
    }
    const c = state.cells[key];
    const owner = c.owner >= 0 ? state.players[c.owner] : null;
    const selectedArmy = state.selected && state.cells[state.selected] && state.cells[state.selected].army;
    const def = OW.defenseOf(state, key, 0, selectedArmy ? selectedArmy.str : 0);
    let content;
    const isCapital = (state.capitals || []).some(x => x.owner === c.owner && x.key === key);
    if (isCapital) content = '🏰 <b>Столица</b> (собственная оборона: сила 1)';
    else if (c.tower) content = '🗼 <b>Оборонительная башня</b> (защищает соседние ваши провинции: сила ' + OW.C.TOWER_DEFENSE + ', базовое содержание 1 🪙/раунд; с культурным коэффициентом — ' + OW.militaryCostAt(state, c.owner, c.key, OW.C.TOWER_UPKEEP) + ' 🪙)';
    else if (c.army) content = '⚔ <b>' + OW.UNITS[c.army.str].name + "</b> — сила " + c.army.str + (c.army.moved ? " (уже ходила)" : "");
    else content = "Пусто";
    body.innerHTML =
      '<div class="prow2"><span>Координаты</span><b>гекс (' + c.q + "; " + c.r + ")</b></div>" +
      '<div class="prow2"><span>Владелец</span><b>' + (owner ? '<span class="dot" style="background:' + owner.color + '"></span>' + esc(owner.name) : "Нейтральная территория") + "</b></div>" +
      '<div class="prow2"><span>Тип</span><b>' + (c.oil ? "🛢 Нефтяная провинция — доход " + OW.C.OIL_INCOME + " 🪙/раунд" : "Обычная провинция — доход " + OW.C.NORMAL_INCOME + " 🪙/раунд") + "</b></div>" +
      '<div class="prow2"><span>Содержимое</span><b>' + content + "</b></div>" +
      (c.oil ? '<div class="prow2"><span>Культура</span><b>Не применяется — нефтяная провинция</b></div>' : '<div class="culture-info"><b>Культурный состав</b>' + Object.entries(OW.ensureCulture(c) || {}).sort((a,b)=>b[1]-a[1]).map(([id,value]) => '<div class="prow2"><span><i class="dot" style="background:' + (state.players[Number(id)] ? state.players[Number(id)].color : '#999') + '"></i>' + esc(state.players[Number(id)] ? state.players[Number(id)].name : 'Неизвестная культура') + '</span><b>' + Number(value).toFixed(1).replace('.', ',') + '%</b></div>').join('') + '<div class="prow2"><span>Доход владельца с провинции</span><b>' + Number(OW.provinceIncome(c)).toFixed(2).replace('.', ',') + ' 🪙/ход</b></div></div>') +
      '<div class="prow2"><span>Оборона</span><b>' + def + "</b></div>" +
      (owner && owner.id === 0 ? '<div class="prow2"><span>Казна этой связной территории</span><b>' + Math.floor(OW.goldAt(state, 0, key) + 1e-7) + ' 🪙</b></div>' : '');

    if (owner && owner.id === 0 && state.phase === "player") {
      let hintHtml = "";
      if (c.tower) hintHtml = '<p class="muted">На башне нельзя размещать войска. Башня не приносит дохода; базовое содержание — 1 🪙/раунд до культурного коэффициента.</p>';
      else if (c.army && !c.army.moved) hintHtml = '<p class="muted">Выберите армию и нажмите на доступную клетку для перемещения или атаки. Для найма используйте панель над картой.</p>';
      if (hintHtml) { const p = document.createElement("p"); p.className = "muted"; p.innerHTML = hintHtml; act.appendChild(p); }
    }
  }

  function renderHover(state) {
    const el = els.provHover;
    const sel = state.selected && state.cells[state.selected];
    const hov = state.hover && state.cells[state.hover];
    el.innerHTML = "";
    if (!sel || !hov || !sel.army || sel.owner !== 0 || sel.army.moved) return;
    if (!OW.moveRange(state, sel.key, 3).includes(hov.key)) return;
    if (hov.owner === 0) {
      let txt;
      if (hov.tower) txt = "Сюда нельзя: на башне нельзя размещать войска";
      else if (hov.army) {
        const sum = hov.army.str + sel.army.str;
        txt = sum <= OW.C.MAX_ARMY
          ? "Соединить армии: сила " + hov.army.str + " + " + sel.army.str + " = " + sum
          : "Нельзя соединить: сумма сил " + sum + " > 4";
      } else txt = "Переместить армию «" + OW.UNITS[sel.army.str].name + "» сюда";
      el.innerHTML = '<div class="hoverbox move">' + esc(txt) + '</div>';
      if (hov.owner === 0 && !hov.tower && !(hov.army && hov.army.str + sel.army.str > OW.C.MAX_ARMY)) {
        const b = document.createElement("button");
        b.className = "btn";
        b.textContent = "➜ Переместить сюда";
        b.onclick = () => { const r = OW.actions.move(state, sel.key, hov.key); if (!r.ok) toast(r.msg); else state.selected = hov.key; scheduleUpdate(); };
        el.appendChild(b);
      }
    } else {
      const pr = OW.predict(state, sel.key, hov.key);
      const who = hov.owner >= 0 ? state.players[hov.owner].name : "нейтральную провинцию";
      el.innerHTML =
        '<div class="hoverbox atk">Атака ' + esc(who) + (hov.oil ? " 🛢" : "") + ": сила <b>" + pr.A + "</b> против обороны <b>" + pr.D + "</b> → " +
        (pr.win
          ? '<b class="pos">ПОБЕДА</b>, сила сохранится: ' + pr.remain
          : (pr.A === pr.D ? '<b class="neg">РАВНАЯ СИЛА</b> — захват невозможен, обе армии сохраняются' : '<b class="neg">ПОРАЖЕНИЕ</b> — оборона сильнее')) + "</div>";
      const b = document.createElement("button");
      b.className = "btn danger";
      b.textContent = "⚔ Атаковать";
      b.onclick = () => { const r = OW.actions.move(state, sel.key, hov.key); if (!r.ok) toast(r.msg); else state.selected = hov.key; scheduleUpdate(); };
      el.appendChild(b);
    }
  }

  function renderLog(state) {
    if (state.log.length === lastLogLen) return;
    lastLogLen = state.log.length;
    els.logList.innerHTML = state.log.slice(0, 60).map((l) =>
      '<div class="logitem ' + l.type + '"><span class="lr">[' + l.round + "]</span> " + esc(l.text) + "</div>"
    ).join("");
  }

  /* ---------------- overlays ---------------- */
  function showOver(state) {
    const win = state.winner === 0;
    els.overTitle.textContent = win ? "🏆 ПОБЕДА!" : "💀 ПОРАЖЕНИЕ";
    els.overTitle.className = win ? "win" : "lose";
    const pc = OW.countProvinces(state, 0);
    const reason = state.endReason === "domination"
      ? "Вы контролируете не менее 75% карты. Вы победили."
      : state.endReason === "elimination"
        ? "Все соперники уничтожены."
        : "Вы потеряли все свои провинции.";
    els.overText.textContent = reason;
    els.overStats.innerHTML =
      "Раундов: <b>" + state.round + "</b> · Ваши провинции: <b>" + pc.total + "</b> (нефтяных: <b>" + pc.oil + "</b>) · Золото: <b>" + Math.floor(state.players[0].gold + 1e-7) + "</b>";
    els.overOverlay.classList.add("show");
  }

  function startNewGame() {
    markRecentGame();
    deployMode = null;
    const s = OW.newGame();
    s.deployMode = null;
    OW.state = s;
    OW.syncEconomies(s); // migrate older saves to component treasuries
    overShownFor = null;
    lastLogLen = -1;
    OW.render.setState();
    els.startOverlay.classList.remove("show");
    els.overOverlay.classList.remove("show");
    update(s);
    toast("Новая партия началась! Раунд 1");
  }

  function continueGame() {
    markRecentGame();
    deployMode = null;
    const s = OW.load();
    s.deployMode = null;
    if (!s) { toast("Сохранение не найдено"); return; }
    OW.state = s;
    OW.syncEconomies(s); // migrate older saves to component treasuries
    overShownFor = null;
    lastLogLen = -1;
    OW.render.setState();
    els.startOverlay.classList.remove("show");
    els.overOverlay.classList.remove("show");
    update(s);
    toast("Партия загружена. Раунд " + s.round);
  }

  /* ---------------- boot ---------------- */
  window.addEventListener("DOMContentLoaded", () => {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && OW.state && OW.state.phase !== "over" && !els.startOverlay.classList.contains("show")) {
        // One tiny timestamp write on backgrounding; the game snapshot is untouched.
        markRecentGame();
      } else if (!document.hidden && OW.state && OW.state.phase !== "over") {
        if (hasRecentGame()) {
          // Refresh the timestamp only on return, so another short absence resumes cleanly.
          markRecentGame();
          els.startOverlay.classList.remove("show");
        } else {
          deployMode = null;
          OW.state.deployMode = null;
          refreshDeployControl();
          els.startOverlay.classList.add("show");
        }
      }
    });
    window.addEventListener("pagehide", () => {
      if (OW.state && OW.state.phase !== "over" && !els.startOverlay.classList.contains("show")) markRecentGame();
    });

    els = {
      map: $("map"), toast: $("toast"), saveNote: $("save-note"),
      roundLabel: $("round-label"),
      endTurn: $("btn-end-turn"), undo: $("btn-undo"), newGame: $("btn-new"),
      deployToolbar: $("deploy-toolbar"), nextUnit: $("next-unit"),
      deployUnit: $("deploy-unit"), deployUnitImg: $("deploy-unit-img"), deployUnitName: $("deploy-unit-cost"), deployTower: $("deploy-tower"), deployTowerCost: $("deploy-tower-cost"),
      mapEcoGold: $("map-eco-gold"), mapEcoNet: $("map-eco-net"), titularCulture: $("titular-culture"),
      provBody: $("prov-body"), provActions: $("prov-actions"), provHover: $("prov-hover"),
      playersList: $("players-list"), goalsProgress: $("goals-progress"), logList: $("log-list"),
      startOverlay: $("start-overlay"), btnContinue: $("btn-continue"), btnNewGame: $("btn-new-game"),
      overOverlay: $("over-overlay"), overTitle: $("over-title"), overText: $("over-text"),
      overStats: $("over-stats"), btnAgain: $("btn-again"),
    };

    function focusPlayer(playerId) {
      const s = OW.state;
      if (!s) return;
      const owned = s.cellList.map(k => s.cells[k]).filter(c => c && c.owner === playerId);
      if (!owned.length) { toast("У этой державы больше нет провинций"); return; }
      // Focus the visual center of the empire, then choose its nearest actual province.
      const center = owned.reduce((a,c) => ({q:a.q+c.q, r:a.r+c.r}), {q:0,r:0});
      center.q /= owned.length; center.r /= owned.length;
      let target = owned[0], best = Infinity;
      for (const c of owned) {
        const d = OW.hex.dist(c.q, c.r, center.q, center.r);
        if (d < best) { best = d; target = c; }
      }
      OW.render.focusCell(target.key);
      toast("Карта перемещена к державе: " + s.players[playerId].name, 1400);
    }
    els.playersList.addEventListener("click", (event) => {
      const row = event.target.closest(".prow[data-player-id]");
      if (row) focusPlayer(Number(row.dataset.playerId));
    });
    els.playersList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const row = event.target.closest(".prow[data-player-id]");
      if (row) { event.preventDefault(); focusPlayer(Number(row.dataset.playerId)); }
    });

    const unitFiles = {1:"peasant.png",2:"spearman.png",3:"knight.png",4:"paladin.png"};
    const unitNames = {1:"Крестьянин",2:"Копейщик",3:"Рыцарь",4:"Паладин"};
    function pricingKey() {
      const state = OW.state;
      if (!state) return null;
      const selected = state.selected && state.cells[state.selected];
      if (selected && selected.owner === 0) return state.selected;
      if (selected) {
        const adjacent = OW.neighbors(state, state.selected).find(k => state.cells[k].owner === 0);
        if (adjacent) return adjacent;
      }
      return state.cellList.find(k => state.cells[k].owner === 0) || null;
    }
    function clearDeployMode(state) {
      deployMode = null;
      deployStrength = 1;
      if (state) state.deployMode = null;
      if (OW.render && OW.render.deployCache) {
        OW.render.deployCache.state = null;
        OW.render.deployCache.mode = null;
        OW.render.deployCache.targets = [];
      }
      refreshDeployControl();
    }
    function refreshDeployControl() {
      els.deployUnitImg.src = "./" + unitFiles[deployStrength];
      els.deployUnitImg.alt = unitNames[deployStrength];
      const state = OW.state, key = pricingKey();
      const unitBase = OW.costToLevel(deployStrength);
      const unitCost = state && key ? OW.recruitmentCostAt(state, 0, key, unitBase) : unitBase;
      const towerCost = state && key ? OW.recruitmentCostAt(state, 0, key, OW.C.TOWER_COST) : OW.C.TOWER_COST;
      els.deployUnitName.textContent = unitCost + " 🪙";
      els.deployUnit.classList.toggle("active", deployMode !== null && deployMode !== "tower");
      els.deployTower.classList.toggle("active", deployMode === "tower");
      if (els.deployTowerCost) els.deployTowerCost.textContent = towerCost + " 🪙";
    }
    els.nextUnit.addEventListener("click", () => {
      const s = OW.state;
      if (!s || s.phase !== "player") return;
      const ready = s.cellList.filter(k => { const c = s.cells[k]; return c.owner === 0 && c.army && !c.army.moved; });
      if (!ready.length) { toast("Все ваши юниты уже походили"); update(s); return; }
      const currentIndex = s.selected ? s.cellList.indexOf(s.selected) : -1;
      let nextKey = null;
      for (let step = 1; step <= s.cellList.length; step++) {
        const key = s.cellList[(currentIndex + step + s.cellList.length) % s.cellList.length];
        if (ready.includes(key)) { nextKey = key; break; }
      }
      if (!nextKey) nextKey = ready[0];
      deployMode = null;
      deployStrength = 1;
      s.deployMode = null;
      s.selected = nextKey;
      s.hover = null;
      refreshDeployControl();
      OW.render.focusCell(nextKey);
      update(s);
    });

    els.deployUnit.addEventListener("click", () => {
      if (!OW.state || OW.state.phase !== "player") return;
      deployStrength = deployMode === null || deployMode === "tower" ? 1 : (deployStrength % 4) + 1;
      deployMode = deployStrength;
      OW.state.deployMode = deployMode;
      refreshDeployControl();
      
      OW.render.redraw();
    });
    els.deployTower.addEventListener("click", () => {
      if (!OW.state || OW.state.phase !== "player") return;
      // A second tap on the active tower control cancels tower placement.
      deployMode = deployMode === "tower" ? null : "tower";
      OW.state.deployMode = deployMode;
      refreshDeployControl();
      OW.render.redraw();
    });

    OW.render.init(els.map, {
      onCellClick(key) {
        const s = OW.state;
        if (!s || s.phase !== "player") return;
        if (!key) {
          // Tapping empty map space cancels either placement mode.
          if (deployMode !== null) {
            clearDeployMode(s);
          }
          s.selected = null;
          s.hover = null;
          update(s);
          return;
        }
        if (deployMode !== null) {
          const activeMode = deployMode;
          const r = activeMode === "tower" ? OW.actions.buildTower(s, key, 0) : OW.actions.deployUnit(s, key, 0, activeMode);
          if (!r.ok) toast(r.msg);
          else toast("Действие выполнено");

          // Placement is a one-shot interaction for BOTH hiring and towers.
          // Any province tap consumes the placement attempt, even if invalid,
          // so the player can never become trapped in a placement menu.
          clearDeployMode(s);
          s.selected = key;
          update(s);
          // iOS can deliver pointer-capture release before the canvas has
          // painted the new state. Queue a fresh paint after layout settles.
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (OW.state === s && OW.render && OW.render.redraw) OW.render.redraw();
          }));
          return;
        }
        const sel = s.selected ? s.cells[s.selected] : null;
        if (sel && sel.owner === 0 && sel.army && !sel.army.moved) {
          // Tapping the selected unit again cancels selection.
          if (key === sel.key) { s.selected = null; update(s); return; }
          if (OW.moveRange(s, sel.key, 3).includes(key)) {
            const r = OW.actions.move(s, sel.key, key);
            if (!r.ok) { toast(r.msg); update(s); return; }
            s.selected = key;
            update(s);
            return;
          }
          // Another friendly army can be selected. Any other invalid
          // destination cancels selection without spending the move.
          const clicked = s.cells[key];
          s.selected = clicked && clicked.owner === 0 && clicked.army ? key : null;
          update(s);
          return;
        }
        s.selected = key;
        refreshDeployControl();
        update(s);
      },
      onCellHover(key) {
        if (!OW.state) return;
        OW.state.hover = key;
        renderHover(OW.state);
      },
    });

    OW.onChange = (s) => { OW.state = s; scheduleUpdate(); };

    els.undo.onclick = () => {
      const s = OW.state;
      if (!s || s.phase !== "player") return;
      const r = OW.undo(s);
      if (!r.ok) toast(r.msg);
      else {
        // Selection and placement modes are UI state, not part of an undone
        // game action. Always return to the neutral map view after undo.
        deployMode = null;
        deployStrength = 1;
        s.deployMode = null;
        s.selected = null;
        s.hover = null;
        refreshDeployControl();
        toast("Последнее действие отменено");
      }
      update(s);
    };

    els.endTurn.onclick = () => {
      const s = OW.state;
      if (!s || s.phase !== "player") return;
      els.endTurn.disabled = true;
      toast("Противники делают ходы…", 1200);
      setTimeout(() => {
        OW.endTurn(s);
        els.endTurn.disabled = s.phase !== "player";
        update(s);
      }, 450);
    };

    els.newGame.onclick = () => {
      if (OW.hasSave() && OW.state && OW.state.phase !== "over" && !confirm("Начать новую партию? Текущее сохранение будет заменено.")) return;
      startNewGame();
    };
    els.btnNewGame.onclick = () => {
      if (OW.hasSave() && !confirm("Начать новую партию? Текущее сохранение будет заменено.")) return;
      startNewGame();
    };
    els.btnContinue.onclick = continueGame;
    els.btnAgain.onclick = () => {
      if (OW.hasSave() && !confirm("Начать новую партию? Текущее сохранение будет заменено.")) return;
      startNewGame();
    };

    if (OW.hasSave()) els.btnContinue.disabled = false;

    // PWA service worker
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js?v=1.6.11", { updateViaCache: "none" }).then((reg) => reg.update()).catch(() => {});
      });
    }

    // Preload the existing autosave. If the app was backgrounded recently,
    // resume it directly instead of showing the start screen after an iOS reload.
    const saved = OW.load();
    if (saved) {
      OW.state = saved;
      OW.syncEconomies(saved);
      OW.render.setState();
      if (hasRecentGame() && saved.phase !== "over") {
        deployMode = null;
        deployStrength = 1;
        saved.deployMode = null;
        refreshDeployControl();
        markRecentGame();
        els.startOverlay.classList.remove("show");
        lastLogLen = -1;
        update(saved);
      } else {
        els.startOverlay.classList.add("show");
      }
    } else {
      clearRecentGame();
      els.startOverlay.classList.add("show");
    }
  });
})();
