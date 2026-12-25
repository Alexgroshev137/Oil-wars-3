/* Oil Wars — util: namespace, RNG, hex math (axial coordinates, pointy-top) */
(function () {
  const OW = (globalThis.OW = globalThis.OW || {});

  /* Deterministic PRNG (mulberry32) */
  OW.mulberry32 = function (seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  OW.shuffle = function (arr, rand) {
    rand = rand || Math.random;
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  };

  OW.clamp = function (v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; };

  /* ---------------- Hex math (axial coords, pointy-top) ---------------- */
  const SQRT3 = Math.sqrt(3);
  OW.hex = {
    DIRS: [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]],
    key: (q, r) => q + "," + r,
    parseKey: (k) => { const p = k.split(","); return [Number(p[0]), Number(p[1])]; },
    dist: function (q1, r1, q2, r2) {
      return (Math.abs(q1 - q2) + Math.abs(r1 - r2) + Math.abs(q1 + r1 - q2 - r2)) / 2;
    },
    cellsInRadius: function (R) {
      const out = [];
      for (let q = -R; q <= R; q++) {
        const r1 = Math.max(-R, -q - R), r2 = Math.min(R, -q + R);
        for (let r = r1; r <= r2; r++) out.push({ q, r });
      }
      return out;
    },
    neighbors: function (q, r) {
      return OW.hex.DIRS.map((d) => ({ q: q + d[0], r: r + d[1], key: OW.hex.key(q + d[0], r + d[1]) }));
    },
    /* pointy-top pixel position of hex center */
    pixel: function (q, r, size) {
      return { x: size * SQRT3 * (q + r / 2), y: size * 1.5 * r };
    },
    corners: function (cx, cy, size) {
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 180) * (60 * i - 30);
        pts.push({ x: cx + size * Math.cos(ang), y: cy + size * Math.sin(ang) });
      }
      return pts;
    },
    pixelToHex: function (px, py, size) {
      const q = (SQRT3 / 3 * px - 1 / 3 * py) / size;
      const r = (2 / 3 * py) / size;
      let x = q, z = r, y = -x - z;
      let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
      const dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
      if (dx > dy && dx > dz) rx = -ry - rz;
      else if (dy > dz) ry = -rx - rz;
      else rz = -rx - ry;
      return { q: rx, r: rz };
    },
  };

  /* ---------------- Game constants ---------------- */
  OW.C = {
    MAP_RADIUS: 18,         // expanded irregular map, about 1,000+ playable land cells
    PLAYER_COUNT: 24,        // 1 human + 23 AI
    START_GOLD: 36,
    NORMAL_INCOME: 1,
    OIL_INCOME: 10,
    TOWER_COST: 15,
    TOWER_UPKEEP: 1,
    TOWER_DEFENSE: 2,        // same as a spearman; never stacks with garrison
    MAX_ARMY: 4,
    DOMINATION: 0.75,        // win by holding at least 75% of playable land
    NEUTRAL_SHARE: 0.16,     // ~16% of map stays neutral at start
    OIL_MIN_DIST: 2,        // denser oil fields
    BASE_HEX: 36,           // base hex size in px (before zoom)
  };

  /* Unit levels 1..4. Strength of an army == its level (merge sums, cap 4). */
  OW.UNITS = {
    1: { name: "Крестьянин", upkeep: 2, desc: "Лёгкое ополчение" },
    2: { name: "Копейщик", upkeep: 6, desc: "Пехота с копьём и щитом" },
    3: { name: "Рыцарь", upkeep: 17, desc: "Тяжёлая конница" },
    4: { name: "Паладин", upkeep: 40, desc: "Элитный тяжёлый воин" },
  };
  /* Recruitment price: unit level multiplied by 10. Upkeep remains unchanged. */
  OW.costToLevel = function (n) { return n * 10; };

  const palette = ["#00A650","#E60026","#0066FF","#A000C8","#FF8C00","#00B8D9","#FF1493","#8B4513","#B5D900","#0047AB","#C00050","#6A00FF","#008B72","#FFC400","#667085","#D000A8","#4D8C00","#00A3FF","#8A001A","#5B2C83","#007C91","#B8860B","#374151","#C2410C"];
  const names = ["Вы","Алый престол","Лазурная империя","Фиолетовое королевство","Янтарный союз","Бирюзовая орда","Розовый легион","Каменный дом","Изумрудный край","Северный союз","Багряная марка","Сиреневый двор","Морская держава","Золотая лига","Стальной бастион","Аметистовый трон","Зелёные холмы","Сапфировый берег","Красная корона","Пурпурный союз","Тихая гавань","Солнечное княжество","Серые горы","Медный удел"];
  OW.PLAYERS_DEF = names.slice(0, OW.C.PLAYER_COUNT).map((name, i) => ({ name, color: palette[i], isAI: i !== 0 }));
  // Faction identity is derived from its permanent color, not its player slot.
  const factionColorNames = [
    "Зелёное государство", "Красное государство", "Синее государство", "Фиолетовое государство",
    "Оранжевое государство", "Бирюзовое государство", "Розовое государство", "Коричневое государство",
    "Лаймовое государство", "Тёмно-синее государство", "Бордовая держава", "Пурпурное государство",
    "Изумрудное государство", "Жёлтое государство", "Серое государство", "Малиновое государство",
    "Оливковое государство", "Голубое государство", "Тёмно-красное государство", "Сливовое государство",
    "Морское государство", "Золотое государство", "Графитовое государство", "Медное государство"
  ];
  OW.factionNameForColor = function (color, fallbackId) {
    const normalized = String(color || "").toUpperCase();
    const index = palette.findIndex(c => c.toUpperCase() === normalized);
    return index >= 0 ? factionColorNames[index] : (names[fallbackId] || "Неизвестное государство");
  };
})();
