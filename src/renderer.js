import { TILE_SIZE, TILE_WALL, PALETTE, CLASSES, ENEMY_TYPES, GAME_STATES } from './config.js';

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });

  let viewW = 1280;
  let viewH = 720;
  let dpr = 1;

  // Off-screen procedural caches
  let floorAtlas = null;
  let wallCapAtlas = null;
  let shadowCanvas = null;
  let shadowCtx = null;
  let minimapCanvas = null;
  let minimapSeed = null;
  let dustMotes = null;
  let scorchSprite = null;
  let fireGlowSprite = null;
  let frostWispSprite = null;
  let emberBedSprite = null;
  let flameSprite = null;
  let smokeSprite = null;

  // View-space Laser & Blaster refund flash tracking (zero simulation mutation / zero RNG)
  let lastLaserCharge = null;
  let laserRefundTimer = 0;
  let lastBlasterAmmo = null;
  let lastBlasterSpecialCd = null;
  let blasterRefundTimer = 0;
  let lastRenderTime = 0;
  const LASER_REFUND_FLASH_DUR = 0.28;
  const BLASTER_REFUND_FLASH_DUR = 0.26;

  // Title camera orbit anchor
  let titlePanX = 0;
  let titlePanY = 0;

  // Palette helpers with tactile weathered basalt & foundry amber fallbacks
  const C = {
    void: '#141718',
    floorBase: PALETTE?.floorBase || '#343839',
    floorAlt: PALETTE?.floorAlt || '#3b4041',
    floorSeam: PALETTE?.floorSeam || '#26292a',
    floorDust: PALETTE?.floorDust || '#4c4d47',
    wallTop: PALETTE?.wallTop || '#666b66',
    wallRim: PALETTE?.wallTopRim || '#7d827a',
    wallFront: PALETTE?.wallFront || '#1f2324',
    wallSide: PALETTE?.wallSide || '#303536',
    shadow: PALETTE?.wallShadow || 'rgba(10, 12, 14, 0.45)',
    amber: PALETTE?.amber || '#e89c3a',
    ochre: PALETTE?.ochre || '#b8762c',
    ivory: PALETTE?.ivory || '#ebe6d8',
    sand: PALETTE?.sand || '#a8a293',
    laserCore: PALETTE?.laserCore || '#ffffff',
    laserMid: PALETTE?.laserMid || '#6be8f5',
    laserOuter: PALETTE?.laserOuter || '#24a6c2',
    swordCore: PALETTE?.swordCore || '#fff7e0',
    swordBlade: PALETTE?.swordBlade || '#f0d38c',
    swordSpark: PALETTE?.swordSpark || '#ff9f43',
    blasterCore: PALETTE?.blasterCore || '#fff4cf',
    blasterBody: PALETTE?.blasterBody || '#f29f3d',
    blasterTrail: PALETTE?.blasterTrail || '#c95d22',
  };

  const ATLAS_COLS = 4;
  const ATLAS_ROWS = 4;
  const WALL_FACE_H = 12;
  const SHADOW_DX = 12;
  const SHADOW_DY = 14;
  const MINIMAP_SIZE = 138;
  const MINIMAP_MARGIN = 18;

  // Deterministic local hash PRNG for procedural textures
  function hash2(a, b, s = 1337) {
    let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b ^ s, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return (h ^ (h >>> 16)) >>> 0;
  }

  function makeRand(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hexToRgba(hex, alpha) {
    if (!hex || typeof hex !== 'string' || hex[0] !== '#') return `rgba(235,230,216,${alpha})`;
    const clean = hex.slice(1);
    const full = clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
    const n = parseInt(full, 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerpRgb(r0, g0, b0, r1, g1, b1, t, a = 1) {
    const r = Math.round(r0 + (r1 - r0) * t);
    const g = Math.round(g0 + (g1 - g0) * t);
    const b = Math.round(b0 + (b1 - b0) * t);
    return a < 1 ? `rgba(${r},${g},${b},${a.toFixed(3)})` : `rgb(${r},${g},${b})`;
  }

  function buildFloorAtlas() {
    const ts = TILE_SIZE;
    const c = document.createElement('canvas');
    c.width = ts * ATLAS_COLS;
    c.height = ts * ATLAS_ROWS;
    const g = c.getContext('2d');

    const basePalette = [
      '#343839', '#373b3c', '#3b4041', '#323637',
      '#363a3a', '#393d3e', '#333738', '#3c403f',
    ];

    for (let idx = 0; idx < ATLAS_COLS * ATLAS_ROWS; idx++) {
      const ox = (idx % ATLAS_COLS) * ts;
      const oy = Math.floor(idx / ATLAS_COLS) * ts;
      const rand = makeRand(0x51a7b3 ^ (idx * 7919));

      // Slab base fill
      const base = basePalette[idx % basePalette.length];
      g.fillStyle = base;
      g.fillRect(ox, oy, ts, ts);

      // Subtle directional stone gradient (warm NW sunlight -> cool SE shade)
      const grad = g.createLinearGradient(ox, oy, ox + ts, oy + ts);
      grad.addColorStop(0, 'rgba(135, 134, 120, 0.065)');
      grad.addColorStop(0.55, 'rgba(0, 0, 0, 0)');
      grad.addColorStop(1, 'rgba(16, 18, 20, 0.11)');
      g.fillStyle = grad;
      g.fillRect(ox, oy, ts, ts);

      // Subtle industrial oil / warm dust patina blotches
      const patinaCount = 2 + (idx % 3);
      for (let p = 0; p < patinaCount; p++) {
        const px = ox + 6 + rand() * (ts - 12);
        const py = oy + 6 + rand() * (ts - 12);
        const pr = 5 + rand() * 11;
        const pGrad = g.createRadialGradient(px, py, 0.5, px, py, pr);
        if (rand() < 0.55) {
          pGrad.addColorStop(0, `rgba(92, 83, 66, ${(0.07 + rand() * 0.07).toFixed(3)})`);
        } else {
          pGrad.addColorStop(0, `rgba(18, 20, 22, ${(0.08 + rand() * 0.08).toFixed(3)})`);
        }
        pGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        g.fillStyle = pGrad;
        g.beginPath();
        g.arc(px, py, pr, 0, Math.PI * 2);
        g.fill();
      }

      // Fine mineral basalt grain speckles
      for (let s = 0; s < 58; s++) {
        const sx = ox + Math.floor(rand() * ts);
        const sy = oy + Math.floor(rand() * ts);
        const sz = rand() < 0.18 ? 2 : 1;
        const bright = rand();
        if (bright > 0.68) {
          g.fillStyle = `rgba(128, 126, 114, ${(0.08 + rand() * 0.1).toFixed(3)})`;
        } else if (bright > 0.35) {
          g.fillStyle = `rgba(22, 25, 26, ${(0.12 + rand() * 0.12).toFixed(3)})`;
        } else {
          g.fillStyle = `rgba(82, 77, 65, ${(0.08 + rand() * 0.09).toFixed(3)})`;
        }
        g.fillRect(sx, sy, sz, sz);
      }

      // Alternate ashlar split seam for architectural variety
      if (idx % 4 === 1) {
        g.fillStyle = 'rgba(28, 31, 32, 0.55)';
        g.fillRect(ox + 2, oy + 23, ts - 4, 1);
        g.fillStyle = 'rgba(155, 154, 142, 0.05)';
        g.fillRect(ox + 2, oy + 24, ts - 4, 1);
      } else if (idx % 4 === 2) {
        g.fillStyle = 'rgba(28, 31, 32, 0.55)';
        g.fillRect(ox + 23, oy + 2, 1, ts - 4);
        g.fillStyle = 'rgba(155, 154, 142, 0.05)';
        g.fillRect(ox + 24, oy + 2, 1, ts - 4);
      }

      // Occasional crisp stone hairline crack
      if (idx === 3 || idx === 6 || idx === 11 || idx === 14) {
        let cx = ox + 8 + rand() * 24;
        let cy = oy + 6 + rand() * 20;
        g.strokeStyle = 'rgba(22, 24, 25, 0.58)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(cx, cy);
        const segs = 3 + Math.floor(rand() * 2);
        for (let k = 0; k < segs; k++) {
          cx += (rand() - 0.38) * 14;
          cy += (rand() - 0.32) * 14;
          g.lineTo(clamp(cx, ox + 3, ox + ts - 3), clamp(cy, oy + 3, oy + ts - 3));
        }
        g.stroke();
        g.strokeStyle = 'rgba(165, 162, 148, 0.08)';
        g.beginPath();
        g.moveTo(cx + 0.8, cy + 0.8);
        g.lineTo(clamp(cx - 5, ox + 3, ox + ts - 3), clamp(cy - 3, oy + 3, oy + ts - 3));
        g.stroke();
      }

      // Outer recessed mortar seam
      g.fillStyle = 'rgba(22, 24, 25, 0.72)';
      g.fillRect(ox, oy + ts - 1, ts, 1);
      g.fillRect(ox + ts - 1, oy, 1, ts);
      g.fillStyle = 'rgba(26, 29, 30, 0.45)';
      g.fillRect(ox, oy, ts, 1);
      g.fillRect(ox, oy, 1, ts);

      // Subtle inner bevel highlight on NW slab edge
      g.fillStyle = 'rgba(182, 180, 166, 0.085)';
      g.fillRect(ox + 1, oy + 1, ts - 2, 1);
      g.fillRect(ox + 1, oy + 1, 1, ts - 2);

      // Subtle chamfered corner rivets on alternate industrial slabs
      if (idx % 3 === 0 || idx === 13) {
        const off = 5;
        const corners = [
          [ox + off, oy + off],
          [ox + ts - off - 1, oy + off],
          [ox + off, oy + ts - off - 1],
          [ox + ts - off - 1, oy + ts - off - 1],
        ];
        for (const [rx, ry] of corners) {
          g.fillStyle = 'rgba(18, 20, 22, 0.55)';
          g.fillRect(rx - 1, ry - 1, 3, 3);
          g.fillStyle = idx === 13 ? 'rgba(184, 134, 62, 0.36)' : 'rgba(120, 124, 118, 0.34)';
          g.fillRect(rx, ry, 1.5, 1.5);
        }
      }

      // Faint inset foundry plate seam on rare tiles
      if (idx === 7 || idx === 15) {
        g.strokeStyle = 'rgba(22, 24, 25, 0.38)';
        g.lineWidth = 1;
        g.strokeRect(ox + 7.5, oy + 7.5, ts - 15, ts - 15);
        if (idx === 15) {
          g.fillStyle = 'rgba(184, 118, 44, 0.14)';
          g.fillRect(ox + 9, oy + 9, 8, 2);
          g.fillRect(ox + ts - 17, oy + ts - 11, 8, 2);
        }
      }
    }

    return c;
  }

  function buildWallCapAtlas() {
    const ts = TILE_SIZE;
    const c = document.createElement('canvas');
    c.width = ts * 4;
    c.height = ts * 2;
    const g = c.getContext('2d');

    const capTones = ['#636863', '#676c66', '#606561', '#6a6e67', '#5f6460', '#666b65', '#646962', '#686d68'];

    for (let idx = 0; idx < 8; idx++) {
      const ox = (idx % 4) * ts;
      const oy = Math.floor(idx / 4) * ts;
      const rand = makeRand(0x9a1c3f ^ (idx * 6173));

      g.fillStyle = capTones[idx];
      g.fillRect(ox, oy, ts, ts);

      // Sunlit NW to shaded SE surface wash
      const grad = g.createLinearGradient(ox, oy, ox + ts, oy + ts);
      grad.addColorStop(0, 'rgba(225, 224, 206, 0.09)');
      grad.addColorStop(1, 'rgba(20, 24, 24, 0.13)');
      g.fillStyle = grad;
      g.fillRect(ox, oy, ts, ts);

      // Carved concrete / brutalist stone speckles
      for (let s = 0; s < 64; s++) {
        const sx = ox + Math.floor(rand() * ts);
        const sy = oy + Math.floor(rand() * ts);
        const sz = rand() < 0.25 ? 2 : 1;
        if (rand() < 0.48) {
          g.fillStyle = `rgba(38, 42, 41, ${(0.09 + rand() * 0.14).toFixed(3)})`;
        } else {
          g.fillStyle = `rgba(182, 186, 172, ${(0.07 + rand() * 0.11).toFixed(3)})`;
        }
        g.fillRect(sx, sy, sz, sz);
      }

      // Subtle stone pitting / chisel streaks
      for (let k = 0; k < 4; k++) {
        const px = ox + 5 + rand() * (ts - 14);
        const py = oy + 5 + rand() * (ts - 14);
        g.fillStyle = 'rgba(34, 38, 38, 0.16)';
        g.fillRect(px, py, 3 + rand() * 6, 1);
      }

      // Occasional cast-concrete tie-rod holes
      if (idx === 1 || idx === 5) {
        g.fillStyle = 'rgba(30, 34, 34, 0.38)';
        g.fillRect(ox + 10, oy + 10, 2, 2);
        g.fillRect(ox + ts - 12, oy + 10, 2, 2);
      }
      if (idx === 3) {
        g.strokeStyle = 'rgba(30, 34, 34, 0.34)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(ox + 11, oy + 8);
        g.lineTo(ox + 18, oy + 16);
        g.lineTo(ox + 26, oy + 19);
        g.stroke();
      }
      if (idx === 6) {
        // Subtle weathered ochre stencil stripe corner
        g.fillStyle = 'rgba(184, 118, 44, 0.24)';
        g.fillRect(ox + 6, oy + 6, 10, 2);
        g.fillRect(ox + 6, oy + 10, 6, 2);
      }
    }
    return c;
  }

  function initDustMotes() {
    const rand = makeRand(0x2f7d19);
    dustMotes = [];
    for (let i = 0; i < 42; i++) {
      dustMotes.push({
        x: rand(),
        y: rand(),
        vx: 0.008 + rand() * 0.016,
        vy: -0.004 + (rand() - 0.5) * 0.01,
        size: 1.0 + rand() * 2.0,
        alpha: 0.12 + rand() * 0.34,
        phase: rand() * Math.PI * 2,
        warm: rand() < 0.72,
      });
    }
  }

  function buildScorchSprite() {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d');
    const rg = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    rg.addColorStop(0, 'rgba(14, 11, 10, 0.80)');
    rg.addColorStop(0.45, 'rgba(20, 15, 13, 0.44)');
    rg.addColorStop(0.78, 'rgba(24, 17, 14, 0.14)');
    rg.addColorStop(1, 'rgba(24, 17, 14, 0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, 64, 64);
    return c;
  }

  function buildFireGlowSprite() {
    // Warm crimson -> burnt orange -> transparent (no white center, avoids bead clipping)
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d');
    const rg = g.createRadialGradient(32, 32, 1, 32, 32, 31);
    rg.addColorStop(0, 'rgba(245, 159, 46, 0.92)');
    rg.addColorStop(0.32, 'rgba(232, 102, 28, 0.70)');
    rg.addColorStop(0.62, 'rgba(184, 50, 20, 0.34)');
    rg.addColorStop(0.86, 'rgba(140, 32, 14, 0.10)');
    rg.addColorStop(1, 'rgba(120, 24, 10, 0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, 64, 64);
    return c;
  }

  function buildFrostWispSprite() {
    // Multi-lobe soft vapor puff (no hard polka-dot rim)
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d');
    const lobes = [
      [32, 32, 27, 0.56],
      [22, 29, 17, 0.34],
      [42, 34, 18, 0.32],
      [33, 21, 15, 0.24],
    ];
    for (let i = 0; i < lobes.length; i++) {
      const [lx, ly, lr, a] = lobes[i];
      const rg = g.createRadialGradient(lx, ly, 1, lx, ly, lr);
      rg.addColorStop(0, `rgba(222, 246, 255, ${a})`);
      rg.addColorStop(0.48, `rgba(136, 198, 242, ${(a * 0.54).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(92, 160, 214, 0)');
      g.fillStyle = rg;
      g.beginPath();
      g.arc(lx, ly, lr, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  }

  function buildCubicSprite(size, stops) {
    // Pixel-exact cubic falloff (1 - d)^3 guarantees zero hard outer edge or banding
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    const img = g.createImageData(size, size);
    const data = img.data;
    const half = (size - 1) * 0.5;
    const maxR = half - 1.5;
    for (let y = 0; y < size; y++) {
      const dy = (y - half) / maxR;
      for (let x = 0; x < size; x++) {
        const dx = (x - half) / maxR;
        const dist = Math.hypot(dx, dy);
        if (dist >= 1) continue;
        // Interpolate RGB along stops sorted by t in [0..1]
        let s0 = stops[0];
        let s1 = stops[stops.length - 1];
        for (let k = 0; k < stops.length - 1; k++) {
          if (dist >= stops[k][0] && dist <= stops[k + 1][0]) {
            s0 = stops[k];
            s1 = stops[k + 1];
            break;
          }
        }
        const span = Math.max(0.0001, s1[0] - s0[0]);
        const f = (dist - s0[0]) / span;
        const inv = 1 - dist;
        const falloff = inv * inv * inv; // cubic feather -> 0 smoothly at rim
        const rawA = s0[4] + (s1[4] - s0[4]) * f;
        const a = Math.max(0, Math.min(1, rawA * (0.35 + 0.65 * falloff) * (inv < 0.25 ? inv * 4 : 1)));
        const idx = (y * size + x) * 4;
        data[idx] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
        data[idx + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
        data[idx + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
        data[idx + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  function buildEmberBedSprite() {
    // Smooth velvety dark crimson-rust -> burnt orange -> zero
    return buildCubicSprite(96, [
      [0.0, 224, 82, 22, 0.90],
      [0.34, 178, 44, 14, 0.72],
      [0.68, 140, 28, 10, 0.30],
      [1.0, 108, 20, 8, 0.0],
    ]);
  }

  function buildFlameSprite() {
    // Blazing incandescent gold heart -> vibrant tangerine -> crimson edge -> smooth zero
    return buildCubicSprite(96, [
      [0.0, 255, 248, 200, 1.00],
      [0.28, 255, 190, 56, 0.92],
      [0.58, 242, 92, 18, 0.56],
      [0.84, 188, 40, 8, 0.16],
      [1.0, 140, 24, 6, 0.0],
    ]);
  }

  function buildSmokeSprite() {
    // Soft dusty charcoal cooling smoke puff
    return buildCubicSprite(96, [
      [0.0, 26, 22, 20, 0.56],
      [0.45, 38, 34, 30, 0.24],
      [0.80, 38, 34, 30, 0.07],
      [1.0, 38, 34, 30, 0.0],
    ]);
  }

  function ensureAssets() {
    if (!floorAtlas) floorAtlas = buildFloorAtlas();
    if (!wallCapAtlas) wallCapAtlas = buildWallCapAtlas();
    if (!scorchSprite) scorchSprite = buildScorchSprite();
    if (!fireGlowSprite) fireGlowSprite = buildFireGlowSprite();
    if (!frostWispSprite) frostWispSprite = buildFrostWispSprite();
    if (!emberBedSprite) emberBedSprite = buildEmberBedSprite();
    if (!flameSprite) flameSprite = buildFlameSprite();
    if (!smokeSprite) smokeSprite = buildSmokeSprite();
    if (!dustMotes) initDustMotes();
    if (!shadowCanvas) {
      shadowCanvas = document.createElement('canvas');
      shadowCtx = shadowCanvas.getContext('2d');
    }
    if (shadowCanvas.width !== Math.max(1, Math.ceil(viewW)) || shadowCanvas.height !== Math.max(1, Math.ceil(viewH))) {
      shadowCanvas.width = Math.max(1, Math.ceil(viewW));
      shadowCanvas.height = Math.max(1, Math.ceil(viewH));
    }
  }

  function ensureMinimapCache(map) {
    if (minimapCanvas && minimapSeed === map.seed) return;
    minimapSeed = map.seed;
    const c = document.createElement('canvas');
    c.width = map.cols;
    c.height = map.rows;
    const g = c.getContext('2d');
    const img = g.createImageData(map.cols, map.rows);
    const d = img.data;
    const grid = map.grid;

    for (let r = 0; r < map.rows; r++) {
      for (let col = 0; col < map.cols; col++) {
        const i = r * map.cols + col;
        const p = i * 4;
        if (grid[i] === TILE_WALL) {
          const southFloor = r + 1 < map.rows && grid[i + map.cols] !== TILE_WALL;
          if (southFloor) {
            d[p] = 74; d[p + 1] = 80; d[p + 2] = 76; d[p + 3] = 255;
          } else {
            d[p] = 104; d[p + 1] = 109; d[p + 2] = 103; d[p + 3] = 255;
          }
        } else {
          const checker = (r + col) & 1;
          d[p] = checker ? 33 : 37;
          d[p + 1] = checker ? 37 : 41;
          d[p + 2] = checker ? 38 : 42;
          d[p + 3] = 255;
        }
      }
    }
    g.putImageData(img, 0, 0);
    minimapCanvas = c;
  }

  function isWallTile(map, col, row) {
    if (col < 0 || row < 0 || col >= map.cols || row >= map.rows) return true;
    return map.grid[row * map.cols + col] === TILE_WALL;
  }

  function resize(width, height, nextDpr = 1) {
    viewW = Math.max(1, Math.round(width));
    viewH = Math.max(1, Math.round(height));
    dpr = Math.max(1, Math.min(2.5, nextDpr || 1));
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.style.width = `${viewW}px`;
    canvas.style.height = `${viewH}px`;
    ensureAssets();
  }

  // ---- World Visual Passes ----

  function drawSpawnPlaza(map) {
    const sx = map.spawn ? map.spawn.x : map.width * 0.5;
    const sy = map.spawn ? map.spawn.y : map.height * 0.5;

    ctx.save();
    ctx.translate(sx, sy);

    // Subtle worn dark foundry ring inlay
    ctx.strokeStyle = 'rgba(20, 22, 23, 0.5)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(0, 0, 128, 0, Math.PI * 2);
    ctx.stroke();

    // Weathered brass inlay circle
    ctx.strokeStyle = 'rgba(184, 118, 44, 0.24)';
    ctx.lineWidth = 2;
    ctx.setLineDash([18, 12]);
    ctx.beginPath();
    ctx.arc(0, 0, 128, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Inner compass circle
    ctx.strokeStyle = 'rgba(235, 230, 216, 0.08)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.stroke();

    // Cardinal brass notches
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.rotate(i * (Math.PI / 2));
      ctx.fillStyle = 'rgba(232, 156, 58, 0.24)';
      ctx.fillRect(-3, -138, 6, 16);
      ctx.fillStyle = 'rgba(235, 230, 216, 0.1)';
      ctx.fillRect(-1, -76, 2, 18);
      ctx.restore();
    }

    // Center diamond stencil
    ctx.strokeStyle = 'rgba(232, 156, 58, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(18, 0);
    ctx.lineTo(0, 18);
    ctx.lineTo(-18, 0);
    ctx.closePath();
    ctx.stroke();

    ctx.restore();
  }

  function drawProps(map, camX, camY, time) {
    const props = map.props;
    if (!props || !props.length) return;
    const pad = 64;
    const minX = camX - pad;
    const maxX = camX + viewW + pad;
    const minY = camY - pad;
    const maxY = camY + viewH + pad;

    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      const sc = p.scale || 1;
      const kind = p.kind || 'pebble';

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot || 0);
      ctx.scale(sc, sc);

      if (kind === 'grate' || kind === 'drain' || kind === 'vent') {
        const w = 26;
        const h = 26;
        // Recessed pit
        ctx.fillStyle = '#181b1c';
        ctx.fillRect(-w / 2, -h / 2, w, h);
        // Subtle warm under-foundry glow inside deep grate
        const glow = 0.08 + Math.sin(time * 1.4 + i) * 0.03;
        ctx.fillStyle = `rgba(210, 118, 38, ${glow.toFixed(3)})`;
        ctx.fillRect(-w / 2 + 2, -h / 2 + 2, w - 4, h - 4);
        // Iron slats
        ctx.fillStyle = '#3d4243';
        for (let b = -9; b <= 9; b += 6) {
          ctx.fillRect(-w / 2 + 2, b - 1.2, w - 4, 2.4);
        }
        // Frame bezel
        ctx.strokeStyle = '#4e5454';
        ctx.lineWidth = 2;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.fillStyle = '#a87d40';
        ctx.fillRect(-w / 2 + 1, -h / 2 + 1, 2, 2);
        ctx.fillRect(w / 2 - 3, -h / 2 + 1, 2, 2);
        ctx.fillRect(-w / 2 + 1, h / 2 - 3, 2, 2);
        ctx.fillRect(w / 2 - 3, h / 2 - 3, 2, 2);
      } else if (kind === 'crack' || kind === 'fissure') {
        ctx.strokeStyle = 'rgba(18, 20, 21, 0.72)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(-12, -3);
        ctx.lineTo(-3, 2);
        ctx.lineTo(5, -2);
        ctx.lineTo(13, 4);
        ctx.moveTo(-3, 2);
        ctx.lineTo(-7, 9);
        ctx.moveTo(5, -2);
        ctx.lineTo(9, -8);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(155, 152, 140, 0.14)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(-11, -2);
        ctx.lineTo(-2, 3);
        ctx.lineTo(6, -1);
        ctx.stroke();
      } else if (kind === 'marker' || kind === 'brass' || kind === 'chevron' || kind === 'plate') {
        ctx.strokeStyle = 'rgba(202, 142, 58, 0.34)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-9, -9); ctx.lineTo(-3, -9);
        ctx.moveTo(-9, -9); ctx.lineTo(-9, -3);
        ctx.moveTo(9, 9); ctx.lineTo(3, 9);
        ctx.moveTo(9, 9); ctx.lineTo(9, 3);
        ctx.stroke();
        ctx.fillStyle = 'rgba(184, 118, 44, 0.24)';
        ctx.beginPath();
        ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 'oil' || kind === 'stain' || kind === 'scorch') {
        const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 15);
        g.addColorStop(0, 'rgba(16, 18, 20, 0.44)');
        g.addColorStop(0.6, 'rgba(30, 26, 22, 0.22)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 10, 0.3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Rubble / pebble cluster
        const rocks = [
          [-5, -2, 3.6, 2.6],
          [3, -4, 2.8, 2.2],
          [2, 4, 4.2, 2.8],
          [-6, 5, 2.2, 1.8],
        ];
        for (const [rx, ry, rw, rh] of rocks) {
          ctx.fillStyle = 'rgba(10, 12, 14, 0.42)';
          ctx.beginPath();
          ctx.ellipse(rx + 1.5, ry + 1.8, rw, rh, 0.3, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#4e5350';
          ctx.beginPath();
          ctx.ellipse(rx, ry, rw, rh, -0.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(170, 172, 158, 0.22)';
          ctx.fillRect(rx - rw * 0.4, ry - rh * 0.4, rw * 0.5, 1);
        }
      }

      ctx.restore();
    }
  }

  function drawDecals(decals, camX, camY) {
    if (!decals || !decals.length) return;
    const pad = 48;
    const minX = camX - pad;
    const maxX = camX + viewW + pad;
    const minY = camY - pad;
    const maxY = camY + viewH + pad;

    for (let i = 0; i < decals.length; i++) {
      const d = decals[i];
      if (d.x < minX || d.x > maxX || d.y < minY || d.y > maxY) continue;
      const lifeRatio = d.life !== undefined && d.maxLife ? clamp(d.life / d.maxLife, 0, 1) : 1;
      const baseAlpha = (d.alpha !== undefined ? d.alpha : 0.85) * Math.min(1, lifeRatio * 1.6);
      if (baseAlpha <= 0.01) continue;

      const kind = d.kind || d.type || 'scorch';
      const r = d.radius || d.size || 10;

      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.angle || d.rot || 0);
      ctx.globalAlpha = baseAlpha;

      if (kind === 'blood' || kind === 'splatter' || kind === 'gore' || kind === 'rust' || kind === 'ichor') {
        const col = d.color || '#631d19';
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 0.95, r * 0.62, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#3b110f';
        ctx.beginPath();
        ctx.ellipse(-r * 0.18, r * 0.12, r * 0.45, r * 0.34, 0.3, 0, Math.PI * 2);
        ctx.fill();
        // Satellite streak droplets
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(r * 0.88, -r * 0.16, r * 0.32, r * 0.16, -0.2, 0, Math.PI * 2);
        ctx.ellipse(r * 0.56, r * 0.55, r * 0.22, r * 0.14, 0.5, 0, Math.PI * 2);
        ctx.ellipse(-r * 0.72, -r * 0.42, r * 0.18, r * 0.14, -0.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 'slash' || kind === 'gouge' || kind === 'cleave') {
        ctx.strokeStyle = 'rgba(18, 20, 22, 0.72)';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(8, r), -0.55, 0.55);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(205, 198, 178, 0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0.8, 0.8, Math.max(8, r), -0.48, 0.48);
        ctx.stroke();
      } else if (kind === 'crater' || kind === 'impact' || kind === 'wall_hit') {
        const g = ctx.createRadialGradient(0, 0, 1, 0, 0, r);
        g.addColorStop(0, 'rgba(14, 16, 17, 0.88)');
        g.addColorStop(0.55, 'rgba(32, 34, 34, 0.52)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(140, 138, 128, 0.34)';
        ctx.lineWidth = 1;
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2 + 0.3;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r * 0.22, Math.sin(a) * r * 0.22);
          ctx.lineTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
          ctx.stroke();
        }
      } else {
        // Scorched ash mark (laser / blaster)
        const g = ctx.createRadialGradient(0, 0, 0.5, 0, 0, r * 1.15);
        g.addColorStop(0, 'rgba(12, 14, 16, 0.78)');
        g.addColorStop(0.55, 'rgba(36, 38, 36, 0.38)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.15, r * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function drawWallShadows(map, startCol, endCol, startRow, endRow, camX, camY) {
    // Seamless single-alpha shadow composite so overlapping wall projections never double-darken
    const ts = map.tileSize || TILE_SIZE;
    shadowCtx.clearRect(0, 0, shadowCanvas.width, shadowCanvas.height);
    shadowCtx.fillStyle = '#090b0d';

    for (let row = startRow; row <= endRow; row++) {
      const sy = row * ts - camY;
      for (let col = startCol; col <= endCol; col++) {
        if (map.grid[row * map.cols + col] !== TILE_WALL) continue;
        const sx = col * ts - camX;
        const eastOpen = !isWallTile(map, col + 1, row);
        const southOpen = !isWallTile(map, col, row + 1);
        const seOpen = !isWallTile(map, col + 1, row + 1);
        if (!eastOpen && !southOpen && !seOpen) continue;

        // Cast box footprint shifted SE
        shadowCtx.fillRect(sx + SHADOW_DX, sy + SHADOW_DY, ts, ts);

        // Fill diagonal wedge triangles so NW-to-SE extruded corners connect smoothly without notches
        if (eastOpen && !isWallTile(map, col, row - 1)) {
          shadowCtx.beginPath();
          shadowCtx.moveTo(sx + ts, sy);
          shadowCtx.lineTo(sx + ts + SHADOW_DX, sy + SHADOW_DY);
          shadowCtx.lineTo(sx + ts, sy + SHADOW_DY);
          shadowCtx.closePath();
          shadowCtx.fill();
        }
        if (southOpen && !isWallTile(map, col - 1, row)) {
          shadowCtx.beginPath();
          shadowCtx.moveTo(sx, sy + ts);
          shadowCtx.lineTo(sx + SHADOW_DX, sy + ts + SHADOW_DY);
          shadowCtx.lineTo(sx + SHADOW_DX, sy + ts);
          shadowCtx.closePath();
          shadowCtx.fill();
        }
      }
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 0.45;
    ctx.drawImage(shadowCanvas, 0, 0);
    ctx.restore();
  }

  function drawWalls(map, startCol, endCol, startRow, endRow) {
    const ts = map.tileSize || TILE_SIZE;
    const grid = map.grid;
    const cols = map.cols;
    const variant = map.variant;

    for (let row = startRow; row <= endRow; row++) {
      const y = row * ts;
      for (let col = startCol; col <= endCol; col++) {
        const idx = row * cols + col;
        if (grid[idx] !== TILE_WALL) continue;
        const x = col * ts;

        const nWall = isWallTile(map, col, row - 1);
        const sWall = isWallTile(map, col, row + 1);
        const wWall = isWallTile(map, col - 1, row);
        const eWall = isWallTile(map, col + 1, row);

        const capH = sWall ? ts : ts - WALL_FACE_H;
        const v = variant ? (variant[idx] & 7) : (hash2(col, row, map.seed || 7) & 7);
        const ax = (v % 4) * ts;
        const ay = Math.floor(v / 4) * ts;

        // Top brutalist carved basalt cap
        ctx.drawImage(wallCapAtlas, ax, ay, ts, capH, x, y, ts, capH);

        // Deep interior architectural recess so thick walls read crafted rather than flat
        if (nWall && sWall && wWall && eWall) {
          ctx.fillStyle = 'rgba(20, 24, 24, 0.24)';
          ctx.fillRect(x, y, ts, ts);
          if (((col + row) & 3) === 0) {
            ctx.fillStyle = 'rgba(26, 30, 31, 0.38)';
            ctx.fillRect(x + 8, y + 8, ts - 16, ts - 16);
            ctx.strokeStyle = 'rgba(130, 134, 124, 0.14)';
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 8.5, y + 8.5, ts - 17, ts - 17);
          }
          continue;
        }

        // Subtle joint line between neighboring connected wall caps
        if (eWall) {
          ctx.fillStyle = 'rgba(28, 32, 32, 0.18)';
          ctx.fillRect(x + ts - 1, y, 1, capH);
        }
        if (sWall) {
          ctx.fillStyle = 'rgba(28, 32, 32, 0.18)';
          ctx.fillRect(x, y + ts - 1, ts, 1);
        }

        // NW sunlit exposed edges
        if (!nWall) {
          ctx.fillStyle = '#202424';
          ctx.fillRect(x, y, ts, 1);
          ctx.fillStyle = '#8b9187';
          ctx.fillRect(x + (wWall ? 0 : 1), y + 1, ts - (wWall ? 0 : 1) - (eWall ? 0 : 1), 2);
        }
        if (!wWall) {
          ctx.fillStyle = '#202424';
          ctx.fillRect(x, y, 1, capH);
          ctx.fillStyle = '#7e847b';
          ctx.fillRect(x + 1, y + (nWall ? 0 : 1), 2, capH - (nWall ? 0 : 1));
        }

        // SE shaded exposed right edge
        if (!eWall) {
          ctx.fillStyle = '#474c4a';
          ctx.fillRect(x + ts - 3, y + (nWall ? 0 : 1), 2, capH - (nWall ? 0 : 1));
          ctx.fillStyle = '#242929';
          ctx.fillRect(x + ts - 1, y, 1, capH);
        }

        // Subtle industrial hazard amber bar on isolated pillars / protruding corners
        if (!nWall && !sWall && !wWall && !eWall) {
          ctx.fillStyle = 'rgba(184, 118, 44, 0.35)';
          ctx.fillRect(x + 7, y + 6, ts - 14, 3);
        } else if (!wWall && !eWall && ((col + row) % 5 === 0) && capH >= 32) {
          ctx.fillStyle = 'rgba(184, 118, 44, 0.25)';
          ctx.fillRect(x + 8, y + capH - 7, ts - 16, 2);
        }

        // Dark vertical extruded south face when tile south is open floor
        if (!sWall) {
          const fy = y + ts - WALL_FACE_H;
          // Crisp cap bottom overhang edge
          ctx.fillStyle = '#2c3131';
          ctx.fillRect(x, fy - 2, ts, 2);
          ctx.fillStyle = 'rgba(220, 224, 210, 0.16)';
          ctx.fillRect(x + (wWall ? 0 : 1), fy - 3, ts - (wWall ? 0 : 1) - (eWall ? 0 : 1), 1);

          // Main masonry face gradient
          const fGrad = ctx.createLinearGradient(0, fy, 0, fy + WALL_FACE_H);
          fGrad.addColorStop(0, '#181b1c');
          fGrad.addColorStop(0.25, '#202526');
          fGrad.addColorStop(0.85, '#1d2122');
          fGrad.addColorStop(1, '#2b2824'); // faint bounced floor amber dust at base
          ctx.fillStyle = fGrad;
          ctx.fillRect(x, fy, ts, WALL_FACE_H);

          // Horizontal masonry course line & vertical formwork joint
          ctx.fillStyle = '#2e3335';
          ctx.fillRect(x, fy + 5, ts, 1);
          const seamX = (col & 1) ? 16 : 30;
          ctx.fillStyle = 'rgba(12, 14, 15, 0.7)';
          ctx.fillRect(x + seamX, fy, 1, 5);
          ctx.fillRect(x + ((seamX + 24) % ts), fy + 6, 1, WALL_FACE_H - 6);

          // Side shading on wall face ends
          if (!wWall) {
            ctx.fillStyle = 'rgba(125, 130, 122, 0.16)';
            ctx.fillRect(x + 1, fy, 1, WALL_FACE_H - 1);
          }
          if (!eWall) {
            ctx.fillStyle = 'rgba(10, 12, 14, 0.6)';
            ctx.fillRect(x + ts - 2, fy, 2, WALL_FACE_H);
          }

          // Base contact line against floor
          ctx.fillStyle = '#111314';
          ctx.fillRect(x, y + ts - 1, ts, 1);
        }

        // Exposed corner cap brackets on outward NW/NE corners
        if (!nWall && !wWall) {
          ctx.fillStyle = '#a0a69b';
          ctx.fillRect(x + 2, y + 2, 2, 2);
        }
        if (!nWall && !eWall) {
          ctx.fillStyle = '#5a5f5b';
          ctx.fillRect(x + ts - 4, y + 2, 2, 2);
        }
      }
    }
  }

  // ---- Entities ----

  function drawEnemy(e, time) {
    const typeId = e.typeId || e.type || 'runner';
    const def = ENEMY_TYPES[typeId] || ENEMY_TYPES.runner;
    const r = e.radius || def.radius || 14;
    const angle = e.angle !== undefined ? e.angle : 0;
    const phase = e.walkPhase !== undefined ? e.walkPhase : (e.stepPhase !== undefined ? e.stepPhase : time * 8 + (e.id || 0));
    const stuck = !!e.stuck;
    const flash = (e.hurtFlash || 0) > 0;
    const hitW = String(e.lastHitWeapon || '');
    const isCryoHit = hitW.startsWith('cryo');
    const isWarmBladeHit = hitW.startsWith('glaive') || hitW.startsWith('fire');
    const flashHi = isCryoHit ? '#c8eeff' : (isWarmBladeHit ? '#ffe4bd' : '#fff4df');
    const flashMid = isCryoHit ? '#b0e2fc' : (isWarmBladeHit ? '#ffd69e' : '#ffecd0');
    const flashCore = isCryoHit ? '#dcf6ff' : (isWarmBladeHit ? '#ffefd4' : '#fff7e6');

    // Strain jitter when furiously charging straight into a wall!
    let jx = 0;
    let jy = 0;
    if (stuck) {
      const seed = (e.id || 0) * 1.73 + e.x * 0.05;
      const shake = Math.sin(time * 52 + seed) * 1.55;
      const fwd = Math.abs(Math.sin(time * 15 + seed)) * 1.7;
      jx = -Math.sin(angle) * shake + Math.cos(angle) * fwd;
      jy = Math.cos(angle) * shake + Math.sin(angle) * fwd;
    }

    const ex = e.x + jx;
    const ey = e.y + jy;

    // Contact shadow ellipse
    ctx.fillStyle = 'rgba(8, 10, 12, 0.48)';
    ctx.beginPath();
    ctx.ellipse(ex + 2, ey + r * 0.36 + 3, r * 0.98, r * 0.64, 0, 0, Math.PI * 2);
    ctx.fill();

    // Stuck nose-against-wall dust puff & strain sparks!
    if (stuck) {
      const noseX = e.x + Math.cos(angle) * (r + 1);
      const noseY = e.y + Math.sin(angle) * (r + 1);
      const puffCycle = (time * 5.2 + (e.id || 0) * 0.37) % 1;
      const perpX = -Math.sin(angle);
      const perpY = Math.cos(angle);

      ctx.save();
      ctx.globalAlpha = (1 - puffCycle) * 0.72;
      ctx.fillStyle = '#c8bfb0';
      for (const side of [-1, 1]) {
        const dist = 3 + puffCycle * 11;
        const px = noseX + perpX * side * dist - Math.cos(angle) * (puffCycle * 3);
        const py = noseY + perpY * side * dist - Math.sin(angle) * (puffCycle * 3);
        ctx.beginPath();
        ctx.arc(px, py, 1.5 + puffCycle * 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      // Little comedic strain ticks at crown
      const strainAlpha = 0.5 + 0.5 * Math.sin(time * 24 + (e.id || 0));
      ctx.strokeStyle = `rgba(255, 224, 150, ${(strainAlpha * 0.65).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      for (const sa of [-0.7, 0.7]) {
        const ta = angle + Math.PI + sa;
        ctx.beginPath();
        ctx.moveTo(ex + Math.cos(ta) * (r + 3), ey + Math.sin(ta) * (r + 3));
        ctx.lineTo(ex + Math.cos(ta) * (r + 7.5), ey + Math.sin(ta) * (r + 7.5));
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.translate(ex, ey);
    ctx.rotate(angle);

    const legSwing = Math.sin(phase * (stuck ? 2.4 : 1.0));

    if (typeId === 'runner') {
      // Hunched crimson-rust carapace hound with sweeping pincer blades (Charger)
      if (e.isMinion) {
        // Subtle pulsing pale-amber brood ring marking disposable hive-spawned minion
        const mPulse = 0.34 + 0.24 * Math.sin(time * 9 + (e.id || 0));
        ctx.strokeStyle = `rgba(240, 138, 75, ${mPulse.toFixed(3)})`;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 4.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = '#181414';
      ctx.lineWidth = 2.6;
      // Scuttling legs
      for (const side of [-1, 1]) {
        const s = side * legSwing;
        ctx.strokeStyle = '#6d1d17';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(2, side * 7);
        ctx.lineTo(4 + s * 4, side * 14);
        ctx.moveTo(-6, side * 6);
        ctx.lineTo(-9 - s * 4, side * 13);
        ctx.stroke();
      }
      // Sweeping mandibles / pincers
      const jaw = stuck ? 0.12 + Math.abs(Math.sin(time * 28)) * 0.15 : 0.08 * Math.sin(phase);
      for (const side of [-1, 1]) {
        ctx.fillStyle = flash ? flashHi : '#ebe1d0';
        ctx.strokeStyle = '#1a1514';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(r * 0.35, side * 5);
        ctx.quadraticCurveTo(r * 1.15, side * (11 + jaw * 8), r * 1.22, side * (3 + jaw * 6));
        ctx.quadraticCurveTo(r * 0.85, side * 5, r * 0.38, side * 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      // Main carapace body
      ctx.fillStyle = flash ? flashMid : '#c93c31';
      ctx.strokeStyle = '#181414';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(r * 0.9, 0);
      ctx.lineTo(r * 0.25, -r * 0.78);
      ctx.lineTo(-r * 0.85, -r * 0.52);
      ctx.lineTo(-r * 0.65, 0);
      ctx.lineTo(-r * 0.85, r * 0.52);
      ctx.lineTo(r * 0.25, r * 0.78);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Armored dorsal ridge
      if (!flash) {
        ctx.fillStyle = '#e86855';
        ctx.beginPath();
        ctx.moveTo(r * 0.62, 0);
        ctx.lineTo(-r * 0.15, -r * 0.38);
        ctx.lineTo(-r * 0.56, 0);
        ctx.lineTo(-r * 0.15, r * 0.38);
        ctx.closePath();
        ctx.fill();
        // Spine notch
        ctx.fillStyle = '#731b16';
        ctx.fillRect(-r * 0.45, -1.6, r * 0.85, 3.2);
        if (e.isMinion) {
          ctx.fillStyle = '#ffbe7d';
          ctx.beginPath();
          ctx.arc(-2.5, 0, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Pale slit eyes
      ctx.fillStyle = '#fff5cf';
      ctx.fillRect(r * 0.32, -5.2, 4, 2.6);
      ctx.fillRect(r * 0.32, 2.6, 4, 2.6);

    } else if (typeId === 'brute') {
      // Wide heavy obsidian-iron juggernaut with notched pauldrons & furnace core
      const piston = legSwing * 4.2;
      // Heavy iron piston fists
      for (const side of [-1, 1]) {
        const off = side === 1 ? piston : -piston;
        ctx.fillStyle = flash ? flashHi : '#262b31';
        ctx.strokeStyle = '#111316';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(r * 0.15 + off, side * (r * 0.55) - 6, 16, 12, 3);
        ctx.fill();
        ctx.stroke();
        if (!flash) {
          ctx.fillStyle = '#e05a47';
          ctx.fillRect(r * 0.55 + off, side * (r * 0.55) - 3.5, 4, 7);
        }
      }
      // Wide hull torso
      ctx.fillStyle = flash ? flashMid : '#353b42';
      ctx.strokeStyle = '#121518';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(r * 0.72, -r * 0.55);
      ctx.lineTo(r * 0.85, 0);
      ctx.lineTo(r * 0.72, r * 0.55);
      ctx.lineTo(-r * 0.58, r * 0.78);
      ctx.lineTo(-r * 0.88, r * 0.36);
      ctx.lineTo(-r * 0.88, -r * 0.36);
      ctx.lineTo(-r * 0.58, -r * 0.78);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Notched heavy shoulder pauldrons
      for (const side of [-1, 1]) {
        ctx.fillStyle = flash ? flashCore : '#4a5159';
        ctx.strokeStyle = '#14171a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(r * 0.45, side * (r * 0.35));
        ctx.lineTo(r * 0.22, side * (r * 1.05));
        ctx.lineTo(-r * 0.48, side * (r * 0.94));
        ctx.lineTo(-r * 0.52, side * (r * 0.4));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (!flash) {
          ctx.fillStyle = '#e05a47';
          ctx.fillRect(-r * 0.28, side * (r * 0.72) - 1.5, 10, 3);
        }
      }

      if (!flash) {
        // Pulsing red furnace core vent on back/center
        const pulse = 0.68 + 0.32 * Math.sin(time * 7 + (e.id || 0));
        ctx.fillStyle = '#17191c';
        ctx.beginPath();
        ctx.arc(-2, 0, 7.5, 0, Math.PI * 2);
        ctx.fill();
        const cg = ctx.createRadialGradient(-2, 0, 1, -2, 0, 8);
        cg.addColorStop(0, '#ffd4b8');
        cg.addColorStop(0.45, `rgba(232, 82, 58, ${(0.85 * pulse).toFixed(3)})`);
        cg.addColorStop(1, 'rgba(180, 40, 26, 0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(-2, 0, 8.5, 0, Math.PI * 2);
        ctx.fill();
        // Grill bar over furnace core
        ctx.fillStyle = '#2a2f35';
        ctx.fillRect(-9, -1.3, 14, 2.6);

        // Blast visor slit
        ctx.fillStyle = '#ff927a';
        ctx.fillRect(r * 0.48, -6.5, 4, 13);
      }

    } else if (typeId === 'spitter') {
      // Ochre-bone tripod/mantis turret with glowing molten sac
      const cd = e.shootTimer !== undefined ? clamp(1 - e.shootTimer / (ENEMY_TYPES.spitter.shootCooldown || 2.1), 0, 1) : 0.4;
      const sacPulse = 1 + Math.sin(time * (4 + cd * 14) + (e.id || 0)) * (0.07 + cd * 0.12);

      // 3 articulated tripod legs
      const legAngles = [Math.PI * 0.68, -Math.PI * 0.68, Math.PI];
      for (let k = 0; k < 3; k++) {
        const a = legAngles[k] + (k < 2 ? legSwing * 0.14 : 0);
        ctx.strokeStyle = '#1d1711';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 4, Math.sin(a) * 4);
        ctx.lineTo(Math.cos(a) * (r + 5), Math.sin(a) * (r + 5));
        ctx.stroke();
        ctx.strokeStyle = '#8b6a2c';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 4, Math.sin(a) * 4);
        ctx.lineTo(Math.cos(a) * (r + 4), Math.sin(a) * (r + 4));
        ctx.stroke();
      }

      // Forward bone nozzle
      ctx.fillStyle = flash ? flashHi : '#d6c294';
      ctx.strokeStyle = '#1d1711';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(r * 0.1, -4.5);
      ctx.lineTo(r * 1.18, -3);
      ctx.lineTo(r * 1.18, 3);
      ctx.lineTo(r * 0.1, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Glowing muzzle tip charging before shot
      if (!flash && cd > 0.55) {
        ctx.fillStyle = `rgba(255, 224, 125, ${((cd - 0.55) * 2.1).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(r * 1.18, 0, 2.5 + (cd - 0.55) * 5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Pulsing molten sac abdomen
      ctx.save();
      ctx.translate(-3.5, 0);
      ctx.scale(sacPulse, sacPulse);
      ctx.fillStyle = flash ? flashHi : '#b8761c';
      ctx.strokeStyle = '#1e160d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.72, r * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        const sg = ctx.createRadialGradient(2, 0, 1, 0, 0, r * 0.68);
        sg.addColorStop(0, '#fff2b2');
        sg.addColorStop(0.5, '#f0a629');
        sg.addColorStop(1, 'rgba(138, 78, 12, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.65, 0, Math.PI * 2);
        ctx.fill();
        // Ribbed chitin bands across sac
        ctx.strokeStyle = 'rgba(72, 46, 12, 0.7)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(-4, 0, 7, -1.1, 1.1);
        ctx.stroke();
      }
      ctx.restore();

      // Eyes on front ridge
      if (!flash) {
        ctx.fillStyle = '#fff5cf';
        ctx.fillRect(r * 0.28, -4.5, 2.8, 2.2);
        ctx.fillRect(r * 0.28, 2.3, 2.8, 2.2);
      }

    } else if (typeId === 'mortar') {
      // Slag Mortar: heavy armored copper/bronze hex walker with elevated angled mortar tube
      const cd = e.lobTimer !== undefined
        ? clamp(1 - e.lobTimer / (ENEMY_TYPES.mortar?.lobCooldown || 2.8), 0, 1)
        : (e.shootTimer !== undefined ? clamp(1 - e.shootTimer / (ENEMY_TYPES.mortar?.lobCooldown || 2.8), 0, 1) : 0.45);
      const borePulse = 0.65 + 0.35 * Math.sin(time * (4 + cd * 18) + (e.id || 0));

      // 4 chunky side stabilizer treads / legs
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const swing = Math.sin(phase * 0.9 + (sx === sy ? 0 : Math.PI)) * 2.4;
          ctx.fillStyle = flash ? flashHi : '#2a2724';
          ctx.strokeStyle = '#141211';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.roundRect(sx * 7.5 - 5 + swing * 0.4, sy * (r * 0.72) - 3.8, 10, 7.6, 2);
          ctx.fill();
          ctx.stroke();
          if (!flash) {
            ctx.fillStyle = '#c2713a';
            ctx.fillRect(sx * 7.5 - 2 + swing * 0.4, sy * (r * 0.72) - 1.5, 4, 3);
          }
        }
      }

      // Heavy octagonal copper-bronze armored chassis
      ctx.fillStyle = flash ? flashMid : '#9c5228';
      ctx.strokeStyle = '#1a1512';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * r * 0.96;
        const py = Math.sin(a) * r * 0.88;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      if (!flash) {
        // Chamfered inner iron deck plate
        ctx.fillStyle = '#332c28';
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
          const px = Math.cos(a) * r * 0.66;
          const py = Math.sin(a) * r * 0.6;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        // Corner bronze hazard rivets
        ctx.fillStyle = '#ffb347';
        for (const [rx, ry] of [[-8, -7], [8, -7], [-8, 7], [8, 7]]) {
          ctx.fillRect(rx - 1.3, ry - 1.3, 2.6, 2.6);
        }

        // Front armored slit eyes
        ctx.fillStyle = '#ffd584';
        ctx.fillRect(r * 0.56, -4.5, 3, 2.5);
        ctx.fillRect(r * 0.56, 2.0, 3, 2.5);
      }

      // Elevated circular angled mortar tube centered on back (offset slightly forward along aim angle)
      const recoil = cd < 0.1 ? (0.1 - cd) * 18 : 0;
      const tubeX = 1.5 - recoil * 0.3;
      ctx.fillStyle = flash ? flashHi : '#23201e';
      ctx.strokeStyle = '#12100f';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tubeX, 0, r * 0.48, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (!flash) {
        // Outer bronze collar ring
        ctx.strokeStyle = '#d4823b';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(tubeX, 0, r * 0.41, 0, Math.PI * 2);
        ctx.stroke();

        // Deep glowing molten orange bore (brightens cleanly as launch approaches!)
        const boreR = r * (0.28 + cd * 0.08);
        const bg = ctx.createRadialGradient(tubeX, 0, 0.5, tubeX, 0, boreR * 1.35);
        bg.addColorStop(0, cd > 0.65 ? '#fff2b0' : '#ffd07a');
        bg.addColorStop(0.45, `rgba(255, 132, 40, ${(0.55 + 0.45 * cd * borePulse).toFixed(3)})`);
        bg.addColorStop(1, 'rgba(30, 16, 8, 0.92)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(tubeX, 0, boreR * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }

    } else if (typeId === 'spawner') {
      // Brood Hive: immobile industrial-chitin spawner anchored into basalt floor
      const maxMinions = e.maxMinions || ENEMY_TYPES.spawner?.maxMinions || 4;
      const liveMinions = e.liveMinions || 0;
      const capped = liveMinions >= maxMinions;
      const charge = e.spawnCharge !== undefined
        ? clamp(e.spawnCharge, 0, 1)
        : (e.spawnTimer !== undefined && e.spawnInterval ? clamp(1 - e.spawnTimer / e.spawnInterval, 0, 1) : 0);
      const heart = 0.65 + 0.35 * Math.sin(time * (capped ? 2.5 : 4.5 + charge * 10) + (e.id || 0));

      // Cancel rotation so anchor struts & pip rim stay grounded/readable!
      ctx.rotate(-angle);

      // 6 bolted iron-rust anchor struts radiating onto floor
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
        const fx = Math.cos(a) * (r + 5);
        const fy = Math.sin(a) * (r + 5);
        ctx.strokeStyle = '#161312';
        ctx.lineWidth = 6.5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (r * 0.48), Math.sin(a) * (r * 0.48));
        ctx.lineTo(fx, fy);
        ctx.stroke();

        ctx.strokeStyle = flash ? flashHi : '#4a3530';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (r * 0.48), Math.sin(a) * (r * 0.48));
        ctx.lineTo(fx, fy);
        ctx.stroke();

        // Bolted anchor footpad rivet
        ctx.fillStyle = flash ? flashCore : '#9c7344';
        ctx.beginPath();
        ctx.arc(fx, fy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Circular charging arc around the hull (dim steady ring when capped!)
      const arcR = r + 8;
      ctx.strokeStyle = 'rgba(18, 16, 15, 0.78)';
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.arc(0, 0, arcR, 0, Math.PI * 2);
      ctx.stroke();

      if (capped) {
        ctx.strokeStyle = 'rgba(150, 96, 62, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, arcR, 0, Math.PI * 2);
        ctx.stroke();
      } else if (charge > 0.01) {
        ctx.strokeStyle = charge > 0.78 ? '#ffd082' : '#f08a4b';
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, arcR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * charge);
        ctx.stroke();

        const leadA = -Math.PI * 0.5 + Math.PI * 2 * charge;
        ctx.fillStyle = '#fff3cf';
        ctx.beginPath();
        ctx.arc(Math.cos(leadA) * arcR, Math.sin(leadA) * arcR, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }

      // Heavy octagonal iron base plate
      ctx.fillStyle = flash ? flashMid : '#2e2523';
      ctx.strokeStyle = '#141110';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * (r * 0.96);
        const py = Math.sin(a) * (r * 0.96);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      if (!flash) {
        // Inner chamfered chitin collar
        ctx.strokeStyle = '#623a30';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
        ctx.stroke();

        // Pulsing dark-rust / amber brood sac core
        const sacScale = 0.92 + (capped ? 0.04 : charge * 0.14) * heart;
        ctx.save();
        ctx.scale(sacScale, sacScale);
        const sg = ctx.createRadialGradient(-2, -2, 2, 0, 0, r * 0.68);
        sg.addColorStop(0, capped ? '#b86842' : '#ffe2a6');
        sg.addColorStop(0.45, capped ? '#7a3e2e' : '#f08a4b');
        sg.addColorStop(1, '#5a3028');
        ctx.fillStyle = sg;
        ctx.strokeStyle = '#1c1210';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Ribbed brood membrane cross-slits
        ctx.strokeStyle = 'rgba(42, 20, 16, 0.72)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-r * 0.44, 0); ctx.lineTo(r * 0.44, 0);
        ctx.moveTo(0, -r * 0.44); ctx.lineTo(0, r * 0.44);
        ctx.stroke();
        ctx.restore();

        // 4 live minion pip slots tucked cleanly on the lower rim
        const pipGap = 6.2;
        const pipStartX = -((maxMinions - 1) * pipGap) * 0.5;
        const pipY = r * 0.74;
        ctx.fillStyle = '#141110';
        ctx.beginPath();
        ctx.roundRect(pipStartX - 4.5, pipY - 3.6, (maxMinions - 1) * pipGap + 9, 7.2, 2);
        ctx.fill();
        for (let k = 0; k < maxMinions; k++) {
          const filled = k < liveMinions;
          ctx.fillStyle = filled ? '#f08a4b' : '#3a2c29';
          ctx.beginPath();
          ctx.arc(pipStartX + k * pipGap, pipY, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

    } else {
      // swarm (Skitter): small darting bright-coral segmented insect
      if (e.isMinion) {
        // Subtle pulsing pale-amber brood ring marking disposable hive-spawned minion
        const mPulse = 0.34 + 0.24 * Math.sin(time * 9 + (e.id || 0));
        ctx.strokeStyle = `rgba(240, 138, 75, ${mPulse.toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 3.8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const side of [-1, 1]) {
        ctx.strokeStyle = '#6c2516';
        ctx.lineWidth = 1.8;
        for (let k = -1; k <= 1; k++) {
          const swing = Math.sin(phase * 1.4 + k * 1.9) * side * 2.8;
          ctx.beginPath();
          ctx.moveTo(k * 4, side * 4);
          ctx.lineTo(k * 4 + swing, side * (r + 3.2));
          ctx.stroke();
        }
      }
      // Segmented teardrop carapace
      ctx.fillStyle = flash ? flashHi : '#e86a4a';
      ctx.strokeStyle = '#1b1312';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(-2, 0, r * 0.92, r * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        ctx.fillStyle = '#9e321d';
        ctx.fillRect(-5, -r * 0.56, 2.2, r * 1.12);
        ctx.fillRect(0, -r * 0.48, 2.2, r * 0.96);
        // Subtle amber brood dorsal dot on hive-spawned minions
        if (e.isMinion) {
          ctx.fillStyle = '#ffbe7d';
          ctx.beginPath();
          ctx.arc(-2.5, 0, 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ffc9ad';
        ctx.beginPath();
        ctx.arc(r * 0.45, -3.2, 1.8, 0, Math.PI * 2);
        ctx.arc(r * 0.45, 3.2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    // Frosted chill sheen when slowed by Cryo
    const chill = e.chill || 0;
    const frozen = (e.freezeTimer || 0) > 0;
    const primedThresh = CLASSES.cryo?.specialPrimedThreshold ?? 0.45;
    const isPrimed = !frozen && chill >= primedThresh;
    if (frozen) {
      // Cracked frosted ice base disc grounding the frozen solid prism (always visible over hit-flash!)
      ctx.save();
      ctx.fillStyle = 'rgba(104, 188, 242, 0.34)';
      ctx.strokeStyle = 'rgba(208, 242, 255, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(ex, ey + r * 0.42, r * 1.48, r * 0.74, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Cracked ice radial lines on base disc
      ctx.strokeStyle = 'rgba(232, 250, 255, 0.58)';
      ctx.lineWidth = 1;
      for (let c = 0; c < 5; c++) {
        const ca = (c / 5) * Math.PI * 2 + (e.id || 0) * 0.7;
        ctx.beginPath();
        ctx.moveTo(ex + Math.cos(ca) * r * 0.35, ey + r * 0.42 + Math.sin(ca) * r * 0.18);
        ctx.lineTo(ex + Math.cos(ca) * r * 1.38, ey + r * 0.42 + Math.sin(ca) * r * 0.68);
        ctx.stroke();
      }

      // Translucent cyan-ice faceted crystal encasement
      ctx.translate(ex, ey);
      ctx.rotate((e.id || 0) * 0.45);
      const ir = r * 1.36;
      const ig = ctx.createRadialGradient(-ir * 0.28, -ir * 0.28, 2, 0, 0, ir * 1.15);
      ig.addColorStop(0, 'rgba(218, 248, 255, 0.68)');
      ig.addColorStop(0.45, 'rgba(98, 186, 242, 0.56)');
      ig.addColorStop(1, 'rgba(42, 118, 182, 0.70)');
      ctx.fillStyle = ig;
      ctx.strokeStyle = 'rgba(220, 248, 255, 0.96)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const rad = ir * (k % 2 === 0 ? 1.10 : 0.90);
        const ix = Math.cos(a) * rad;
        const iy = Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(ix, iy);
        else ctx.lineTo(ix, iy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Faceted internal crystal ridge lines + bright specular glint
      ctx.strokeStyle = 'rgba(230, 250, 255, 0.64)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -ir * 0.88);
      ctx.lineTo(ir * 0.14, -ir * 0.12);
      ctx.lineTo(ir * 0.92, ir * 0.24);
      ctx.moveTo(ir * 0.14, -ir * 0.12);
      ctx.lineTo(-ir * 0.82, ir * 0.34);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-ir * 0.50, -ir * 0.36);
      ctx.lineTo(ir * 0.08, -ir * 0.74);
      ctx.lineTo(ir * 0.38, -ir * 0.16);
      ctx.stroke();
      ctx.restore();
    } else if (chill > 0.05) {
      const ca = clamp(chill, 0, 1) * 0.42;
      ctx.save();
      ctx.fillStyle = `rgba(148, 206, 246, ${ca.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(ex, ey, r * 1.04, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(218, 242, 255, ${(ca * 1.35).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(ex, ey, r * 1.04, 0, Math.PI * 2);
      ctx.stroke();

      // 4 delicate crystalline rime corner ticks when Shatter-ready (chill >= 0.45)
      if (isPrimed) {
        const pulse = 0.78 + 0.22 * Math.sin(time * 9 + (e.id || 0));
        const tr = r * 1.22;
        const spur = 5.2;
        ctx.strokeStyle = `rgba(226, 248, 255, ${(0.88 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.translate(ex, ey);
        for (let k = 0; k < 4; k++) {
          const a = Math.PI * 0.25 + k * Math.PI * 0.5;
          const cx = Math.cos(a) * tr;
          const cy = Math.sin(a) * tr;
          const tx = Math.cos(a) * spur;
          const ty = Math.sin(a) * spur;
          const px = -Math.sin(a) * 2.8;
          const py = Math.cos(a) * 2.8;
          ctx.beginPath();
          ctx.moveTo(cx + px - tx * 0.35, cy + py - ty * 0.35);
          ctx.lineTo(cx + tx * 0.45, cy + ty * 0.45);
          ctx.lineTo(cx - px - tx * 0.35, cy - py - ty * 0.35);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Brief orbiting stagger ticks when stunned
    if ((e.stunTimer || 0) > 0 && !frozen) {
      ctx.save();
      ctx.translate(ex, ey - r * 0.45);
      ctx.strokeStyle = 'rgba(255, 244, 198, 0.88)';
      ctx.lineWidth = 1.5;
      for (let k = 0; k < 3; k++) {
        const a = time * 9 + (k / 3) * Math.PI * 2;
        const sx = Math.cos(a) * (r * 0.75);
        const sy = Math.sin(a) * (r * 0.28) - 5;
        ctx.beginPath();
        ctx.moveTo(sx - 2.2, sy); ctx.lineTo(sx + 2.2, sy);
        ctx.moveTo(sx, sy - 2.2); ctx.lineTo(sx, sy + 2.2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Diegetic micro HP bar (only when damaged)
    if (e.hp < e.maxHp && e.hp > 0) {
      const ratio = clamp(e.hp / e.maxHp, 0, 1);
      const bw = Math.max(22, r * 1.85);
      const bh = 3.5;
      const bx = ex - bw / 2;
      const by = ey - r - (typeId === 'spawner' ? 16 : 11);
      ctx.fillStyle = 'rgba(14, 16, 17, 0.85)';
      ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
      ctx.fillStyle = frozen ? '#8ed0ff' : (ratio > 0.5 ? '#e89c3a' : '#e8523d');
      ctx.fillRect(bx, by, bw * ratio, bh);
    }
  }

  function drawPlayer(player, time, blades = null, laserRefundT = 0, blasterRefundT = 0) {
    const classId = player.classId || 'laser';
    const classDef = CLASSES[classId] || CLASSES.laser;
    const r = player.radius || classDef.radius || 15;
    const weapon = player.weapon || {};
    const flash = (player.hurtFlash || 0) > 0;
    const dashing = (player.dashTimer || 0) > 0;
    const swordBuffed = classId === 'sword' && Boolean(weapon.specialActive || weapon.swordBuffActive);
    const phaseDashing = classId === 'sword' && dashing;
    const invulnBlink = !dashing && (player.invulnTimer || 0) > 0 && Math.floor(time * 20) % 2 === 0;
    const speedMag = Math.hypot(player.vx || 0, player.vy || 0);
    const moveFactor = clamp(speedMag / 160, 0, 1);
    const stride = Math.sin(player.stepPhase || 0) * 6.5 * moveFactor;

    // Contact shadow ellipse
    ctx.fillStyle = 'rgba(8, 10, 12, 0.52)';
    ctx.beginPath();
    ctx.ellipse(player.x + 2, player.y + 6, r * 1.05, r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sword Overdrive Q buff: golden-amber pulsing ground aura ring + warm rim glow + rising speed streaks
    if (swordBuffed) {
      const pulse = 0.78 + 0.22 * Math.sin(time * 11);
      const auraR = r + 15 + Math.sin(time * 9) * 2.5;
      ctx.save();
      const bGrad = ctx.createRadialGradient(player.x, player.y, r * 0.35, player.x, player.y, auraR + 14);
      bGrad.addColorStop(0, `rgba(255, 240, 168, ${(0.22 * pulse).toFixed(3)})`);
      bGrad.addColorStop(0.55, `rgba(240, 188, 66, ${(0.26 * pulse).toFixed(3)})`);
      bGrad.addColorStop(0.84, `rgba(218, 148, 38, ${(0.12 * pulse).toFixed(3)})`);
      bGrad.addColorStop(1, 'rgba(218, 148, 38, 0)');
      ctx.fillStyle = bGrad;
      ctx.beginPath();
      ctx.arc(player.x, player.y, auraR + 14, 0, Math.PI * 2);
      ctx.fill();

      // Pulsing golden ground aura ring (distinct from red hurt flash, crisp on #343839 basalt!)
      ctx.strokeStyle = `rgba(248, 206, 88, ${(0.62 * pulse).toFixed(3)})`;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(player.x, player.y, auraR, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating segmented brass-gold Overdrive speed arcs + rising rim ticks
      ctx.lineCap = 'round';
      const spin = time * 4.2;
      for (let k = 0; k < 3; k++) {
        const a0 = spin + (k * Math.PI * 2) / 3;
        ctx.strokeStyle = `rgba(255, 244, 198, ${(0.84 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(player.x, player.y, r + 9.5, a0, a0 + 0.85);
        ctx.stroke();
      }

      // Subtle rising warm ivory-gold wind/afterimage streaks orbiting up off the hero
      for (let k = 0; k < 5; k++) {
        const cyc = (time * 1.9 + k * 0.21) % 1;
        const ang = (k / 5) * Math.PI * 2 + 0.4;
        const sx = player.x + Math.cos(ang) * (r + 7 + Math.sin(cyc * Math.PI) * 5);
        const sy = player.y + Math.sin(ang) * (r + 5) + 8 - cyc * 24;
        const sa = Math.sin(cyc * Math.PI) * 0.72;
        ctx.strokeStyle = k % 2 === 0
          ? `rgba(255, 244, 198, ${sa.toFixed(3)})`
          : `rgba(242, 184, 64, ${sa.toFixed(3)})`;
        ctx.lineWidth = k % 2 === 0 ? 1.8 : 1.4;
        ctx.beginPath();
        ctx.moveTo(sx, sy + 7);
        ctx.lineTo(sx, sy - 4);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Sword Space wide wall-phasing slash dash: subtle wind-shear wake & dark contrast rim (keeps hero silhouette razor-clear!)
    if (phaseDashing) {
      const pdx = player.dashDirX || Math.cos(player.angle || 0);
      const pdy = player.dashDirY || Math.sin(player.angle || 0);
      const dLen = Math.hypot(pdx, pdy) || 1;
      const nx = pdx / dLen;
      const ny = pdy / dLen;
      const lAng = Math.atan2(ny, nx);
      ctx.save();
      ctx.translate(player.x, player.y);
      ctx.rotate(lAng);

      // Subtle dark contrast backing halo so the hero reads crisply above bright ivory-gold slash & basalt walls
      const dGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, r + 15);
      dGrad.addColorStop(0, 'rgba(12, 10, 9, 0.42)');
      dGrad.addColorStop(0.65, 'rgba(16, 13, 10, 0.24)');
      dGrad.addColorStop(1, 'rgba(16, 13, 10, 0)');
      ctx.fillStyle = dGrad;
      ctx.beginPath();
      ctx.arc(0, 0, r + 15, 0, Math.PI * 2);
      ctx.fill();

      // Delicate swept-back golden slipstream shoulder curves
      ctx.strokeStyle = 'rgba(255, 224, 138, 0.54)';
      ctx.lineWidth = 1.9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(r + 3, -8);
      ctx.quadraticCurveTo(-5, -18, -28, -19);
      ctx.moveTo(r + 3, 8);
      ctx.quadraticCurveTo(-5, 18, -28, 19);
      ctx.stroke();

      // Subtle thin crisp ivory sheen directly at nose ahead of helmet (does NOT swallow body!)
      ctx.fillStyle = 'rgba(255, 250, 224, 0.72)';
      ctx.beginPath();
      ctx.moveTo(r + 22, 0);
      ctx.lineTo(r + 5, -2.8);
      ctx.lineTo(r + 2, 0);
      ctx.lineTo(r + 5, 2.8);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (dashing) {
      // Invincible Shift-dash halo & trailing speed streaks
      const ddx = player.dashDirX || Math.cos(player.angle || 0);
      const ddy = player.dashDirY || Math.sin(player.angle || 0);
      const dLen = Math.hypot(ddx, ddy) || 1;
      const nx = ddx / dLen;
      const ny = ddy / dLen;
      const perpX = -ny;
      const perpY = nx;
      const accent = classDef.accent || C.amber;

      ctx.save();
      // Luminous invulnerability ring halo
      const haloGrad = ctx.createRadialGradient(player.x, player.y, r * 0.4, player.x, player.y, r + 17);
      haloGrad.addColorStop(0, hexToRgba(C.ivory, 0.14));
      haloGrad.addColorStop(0.68, hexToRgba(accent, 0.34));
      haloGrad.addColorStop(1, hexToRgba(accent, 0));
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(player.x, player.y, r + 17, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hexToRgba(C.ivory, 0.88);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(player.x, player.y, r + 6.5, 0, Math.PI * 2);
      ctx.stroke();

      // Brief crisp wind/speed streaks behind dash direction
      ctx.lineCap = 'round';
      for (const side of [-10, -4, 4, 10]) {
        const len = Math.abs(side) > 6 ? 26 : 38;
        const ox = player.x + perpX * side - nx * (r * 0.35);
        const oy = player.y + perpY * side - ny * (r * 0.35);
        ctx.strokeStyle = Math.abs(side) > 6 ? hexToRgba(accent, 0.56) : hexToRgba(C.ivory, 0.68);
        ctx.lineWidth = Math.abs(side) > 6 ? 1.4 : 2.1;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox - nx * len, oy - ny * len);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Diegetic Laser Charge Arc hugging the back side of the player (wider & thinner so silhouette pops!)
    if (classId === 'laser') {
      const maxCharge = weapon.maxCharge || 100;
      const chargeRatio = clamp((weapon.charge !== undefined ? weapon.charge : maxCharge) / maxCharge, 0, 1);
      const backAngle = player.angle + Math.PI;
      const span = Math.PI * 0.66;
      const arcR = r + 13.5;
      const refundT = clamp(laserRefundT, 0, 1);

      ctx.save();
      ctx.lineCap = 'round';
      // Backing track
      ctx.strokeStyle = refundT > 0.01
        ? `rgba(107, 232, 245, ${(0.28 + refundT * 0.42).toFixed(3)})`
        : 'rgba(14, 18, 20, 0.68)';
      ctx.lineWidth = 3.8 + refundT * 2.2;
      ctx.beginPath();
      ctx.arc(player.x, player.y, arcR, backAngle - span / 2, backAngle + span / 2);
      ctx.stroke();

      // Filled charge gauge
      const overheated = !!weapon.overheated;
      const fillCol = refundT > 0.15
        ? lerpRgb(88, 226, 245, 238, 255, 255, clamp(refundT * 1.15, 0, 1))
        : (overheated
          ? (Math.sin(time * 18) > 0 ? '#ff6a45' : '#b84228')
          : (chargeRatio < 0.25 ? '#f0a63b' : '#58e2f5'));
      if (chargeRatio > 0.01) {
        if (refundT > 0.02) {
          ctx.strokeStyle = `rgba(195, 252, 255, ${(refundT * 0.46).toFixed(3)})`;
          ctx.lineWidth = 5.4 + refundT * 3.0;
          ctx.beginPath();
          ctx.arc(
            player.x,
            player.y,
            arcR,
            backAngle - span * 0.5 * chargeRatio,
            backAngle + span * 0.5 * chargeRatio
          );
          ctx.stroke();
        }
        ctx.strokeStyle = fillCol;
        ctx.lineWidth = 2.4 + refundT * 1.8;
        ctx.beginPath();
        ctx.arc(
          player.x,
          player.y,
          arcR,
          backAngle - span * 0.5 * chargeRatio,
          backAngle + span * 0.5 * chargeRatio
        );
        ctx.stroke();
      }
      ctx.restore();
    }

    // Diegetic Blaster ammo/CD refund pulse halo (brief golden ring + muzzle flash!)
    if (classId === 'blaster' && blasterRefundT > 0.02) {
      const bt = clamp(blasterRefundT, 0, 1);
      const pulseR = r + 8 + (1 - bt) * 14;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 208, 92, ${(bt * 0.78).toFixed(3)})`;
      ctx.lineWidth = 1.8 + bt * 2.2;
      ctx.beginPath();
      ctx.arc(player.x, player.y, pulseR, 0, Math.PI * 2);
      ctx.stroke();

      const gx = player.x + Math.cos(player.angle || 0) * (r + 12);
      const gy = player.y + Math.sin(player.angle || 0) * (r + 12);
      const bg = ctx.createRadialGradient(gx, gy, 1, gx, gy, 11 + bt * 8);
      bg.addColorStop(0, `rgba(255, 250, 224, ${(bt * 0.85).toFixed(3)})`);
      bg.addColorStop(0.45, `rgba(242, 178, 62, ${(bt * 0.52).toFixed(3)})`);
      bg.addColorStop(1, 'rgba(242, 159, 61, 0)');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(gx, gy, 11 + bt * 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Diegetic Blaster Reload Arc orbiting behind player when reloading
    if (classId === 'blaster' && weapon.reloading) {
      const reloadTime = weapon.reloadTime || CLASSES.blaster?.reloadTime || 1.25;
      const reloadTimer = weapon.reloadTimer !== undefined ? weapon.reloadTimer : reloadTime;
      const prog = clamp(1 - reloadTimer / Math.max(0.01, reloadTime), 0, 1);
      const backAngle = player.angle + Math.PI;
      const span = Math.PI * 0.78;
      const arcR = r + 11;
      const startA = backAngle - span * 0.5;
      const endA = startA + span * prog;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(14, 18, 20, 0.78)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(player.x, player.y, arcR, startA, backAngle + span * 0.5);
      ctx.stroke();

      if (prog > 0.01) {
        const glow = 0.8 + 0.2 * Math.sin(time * 16);
        ctx.strokeStyle = `rgba(242, 159, 61, ${glow.toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(player.x, player.y, arcR, startA, endA);
        ctx.stroke();

        const tipX = player.x + Math.cos(endA) * arcR;
        const tipY = player.y + Math.sin(endA) * arcR;
        ctx.fillStyle = '#fff9eb';
        ctx.beginPath();
        ctx.arc(tipX, tipY, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Subtle hairline dash cooldown arc (offset cleanly outside weapon arcs)
    if (!dashing && (player.dashCooldown || 0) > 0) {
      const maxCd = player.dashMaxCooldown || 1.35;
      const prog = clamp(1 - player.dashCooldown / Math.max(0.01, maxCd), 0, 1);
      const backAngle = player.angle + Math.PI;
      const span = Math.PI * 0.44;
      const arcR = r + 18;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(14, 18, 20, 0.36)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(player.x, player.y, arcR, backAngle - span * 0.5, backAngle + span * 0.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(235, 230, 216, 0.48)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(player.x, player.y, arcR, backAngle - span * 0.5, backAngle - span * 0.5 + span * prog);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(player.angle || 0);
    if (invulnBlink) ctx.globalAlpha = 0.62;

    // Animated tactical boots (alternating stride)
    ctx.fillStyle = '#222628';
    ctx.strokeStyle = '#111415';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(stride - 4, -r * 0.68, 9, 6, 2);
    ctx.roundRect(-stride - 4, r * 0.68 - 6, 9, 6, 2);
    ctx.fill();
    ctx.stroke();

    // Sword flowing cloak tail (behind player)
    if (classId === 'sword') {
      const sway = Math.sin(time * 7 + (player.stepPhase || 0)) * (2.5 + moveFactor * 4);
      ctx.fillStyle = flash ? '#fff6e8' : '#7d3a2c';
      ctx.strokeStyle = '#1c1412';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-4, -9);
      ctx.quadraticCurveTo(-18, -11 + sway * 0.6, -24, -6 + sway);
      ctx.lineTo(-20, 0 + sway * 0.8);
      ctx.lineTo(-24, 7 + sway);
      ctx.quadraticCurveTo(-17, 10 + sway * 0.6, -4, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Gold cloak trim
      if (!flash) {
        ctx.strokeStyle = '#e6bd6b';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-23, -5 + sway);
        ctx.lineTo(-19, sway * 0.8);
        ctx.lineTo(-23, 6 + sway);
        ctx.stroke();
      }
    }

    // Laser twin-cell dorsal capacitor pack
    if (classId === 'laser') {
      const maxCharge = weapon.maxCharge || 100;
      const chargeRatio = clamp((weapon.charge !== undefined ? weapon.charge : maxCharge) / maxCharge, 0, 1);
      const cellCol = weapon.overheated ? '#e0583c' : '#58e2f5';
      ctx.fillStyle = flash ? '#fff6e8' : '#2f383b';
      ctx.strokeStyle = '#121618';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-15, -10.5, 11, 8.5, 2);
      ctx.roundRect(-15, 2, 11, 8.5, 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        ctx.fillStyle = hexToRgba(cellCol, 0.28 + chargeRatio * 0.72);
        ctx.fillRect(-13, -8.2, Math.max(1.5, 7 * chargeRatio), 3.8);
        ctx.fillRect(-13, 4.2, Math.max(1.5, 7 * chargeRatio), 3.8);
      }
    } else if (classId === 'glaive') {
      // Ivory-steel magnetic disc-dock harness on back (2x3 slots for up to 6 docked orbit blades!)
      const maxB = weapon.maxBlades || CLASSES.glaive?.maxBlades || 6;
      let docked = weapon.bladesDocked !== undefined ? weapon.bladesDocked : maxB;
      if (blades && blades.length >= 0) {
        let oCount = 0;
        for (let bi = 0; bi < blades.length; bi++) {
          if ((blades[bi].state || 'orbit') === 'orbit') oCount += 1;
        }
        docked = Math.min(maxB, oCount);
      }
      const isIgnitedDock = Boolean(weapon.specialActive || weapon.glaiveFireActive);

      if (isIgnitedDock && !flash) {
        const sg = 0.24 + 0.14 * Math.sin(time * 15);
        ctx.fillStyle = `rgba(242, 138, 48, ${sg.toFixed(3)})`;
        ctx.beginPath();
        ctx.roundRect(-18.5, -13.5, 16, 27, 5);
        ctx.fill();
      }
      ctx.fillStyle = flash ? '#fff6e8' : '#323638';
      ctx.strokeStyle = isIgnitedDock && !flash ? '#f2a148' : '#121516';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(-15.5, -10.5, 10, 21, 3);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        const cols = maxB > 2 ? 2 : 1;
        const rows = Math.ceil(maxB / cols);
        for (let k = 0; k < maxB; k++) {
          const c = k % cols;
          const row = Math.floor(k / cols);
          const bx = cols === 2 ? (-12.5 + c * 4.2) : -10.5;
          const by = rows === 1 ? 0 : (-6.2 + (row / (rows - 1)) * 12.4);
          if (k < docked) {
            ctx.fillStyle = isIgnitedDock
              ? (Math.sin(time * 18 + k * 1.1) > -0.1 ? '#fff1b8' : '#f28a36')
              : '#ebe6d8';
          } else {
            ctx.fillStyle = '#1b1f20';
          }
          ctx.beginPath();
          ctx.arc(bx, by, maxB > 2 ? 1.8 : 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (classId === 'mortar') {
      // Dual brass siege shell-carrier drums
      ctx.fillStyle = flash ? '#fff6e8' : '#3a2d27';
      ctx.strokeStyle = '#141110';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(-15, -11, 10, 9.5, 3);
      ctx.roundRect(-15, 1.5, 10, 9.5, 3);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        ctx.fillStyle = '#e05a47';
        ctx.fillRect(-13.5, -8.5, 7, 4.5);
        ctx.fillRect(-13.5, 4, 7, 4.5);
      }
    } else if (classId === 'tesla') {
      // Copper-insulated dynamo coil backpack
      ctx.fillStyle = flash ? '#fff6e8' : '#2c3329';
      ctx.strokeStyle = '#121512';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(-15, -9, 10, 18, 3);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        const pulse = 0.65 + 0.35 * Math.sin(time * 16);
        ctx.fillStyle = `rgba(166, 204, 69, ${pulse.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(-10, -4.5, 3, 0, Math.PI * 2);
        ctx.arc(-10, 4.5, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#c98838';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-13, 0); ctx.lineTo(-7, 0);
        ctx.stroke();
      }
    } else if (classId === 'cryo') {
      // Insulated twin-bottle frost condenser backpack (unlimited mist — always iced!)
      ctx.fillStyle = flash ? '#fff6e8' : '#2a3c4a';
      ctx.strokeStyle = '#12181d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-15.5, -10.5, 11, 9, 3.5);
      ctx.roundRect(-15.5, 1.5, 11, 9, 3.5);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        const frostPulse = 0.72 + 0.28 * Math.sin(time * 5);
        ctx.fillStyle = `rgba(148, 208, 248, ${frostPulse.toFixed(3)})`;
        ctx.fillRect(-13.5, -8.5, 7, 5);
        ctx.fillRect(-13.5, 3.5, 7, 5);
        ctx.fillStyle = '#dceef9';
        ctx.fillRect(-15.5, -6.5, 11, 1.2);
        ctx.fillRect(-15.5, 5.5, 11, 1.2);
      }
    } else if (classId === 'engineer') {
      // Utility rig satchel with live turret count diodes (0..3)
      const active = weapon.turretsActive || 0;
      ctx.fillStyle = flash ? '#fff6e8' : '#283833';
      ctx.strokeStyle = '#101715';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(-14.5, -10, 9.5, 20, 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        for (let k = 0; k < 3; k++) {
          ctx.fillStyle = k < active ? '#45c496' : '#18221f';
          ctx.fillRect(-12, -7.2 + k * 5.6, 4.5, 3.2);
        }
      }
    }

    // Tactical armored shoulders / pauldrons
    const shoulderW = (classId === 'sword' || classId === 'mortar') ? 12 : 10;
    const shoulderH = (classId === 'sword' || classId === 'mortar') ? 28 : 24;
    ctx.fillStyle = flash ? '#fff7e8' : (classId === 'sword' ? '#585c57' : (classId === 'mortar' ? '#52443e' : '#464f52'));
    ctx.strokeStyle = '#121516';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.roundRect(-shoulderW * 0.55, -shoulderH / 2, shoulderW, shoulderH, 5);
    ctx.fill();
    ctx.stroke();

    // Brass / class-accented pauldron trim
    if (!flash) {
      const accent = classDef.accent || C.amber;
      ctx.fillStyle = accent;
      ctx.fillRect(-3.5, -shoulderH / 2 + 1.5, 7, 2.5);
      ctx.fillRect(-3.5, shoulderH / 2 - 4, 7, 2.5);
    }

    // Weapon hardware per class
    if (classId === 'laser') {
      // Forward brass & cyan emitter barrel
      const firing = !!weapon.firing;
      ctx.fillStyle = flash ? '#fff6e8' : '#3a4245';
      ctx.strokeStyle = '#121617';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(4, -4.5, r + 5, 9, 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        ctx.fillStyle = '#c28d40';
        ctx.fillRect(r - 1, -5.5, 4, 11);
        ctx.fillStyle = firing ? '#ffffff' : '#47d5e8';
        ctx.fillRect(8, -1.6, r - 2, 3.2);
      }
    } else if (classId === 'sword') {
      // Drawn broad steel-gold blade resting across shoulder, flipping side with swordDir!
      const dir = weapon.swordDir || 1;
      const swinging = (weapon.swordActiveTimer || 0) > 0;
      const swingProg = swinging ? clamp(1 - (weapon.swordActiveTimer / 0.16), 0, 1) : 0;
      ctx.save();
      if (swinging) {
        const arc = weapon.swordArcAngle || Math.PI * 0.95;
        ctx.rotate(dir * (-arc * 0.52 + arc * swingProg * 1.04));
      } else {
        ctx.translate(2, dir * 10);
        ctx.rotate(dir * -0.58);
      }
      // Hilt & crossguard
      ctx.fillStyle = '#b88838';
      ctx.strokeStyle = '#141718';
      ctx.lineWidth = 1.2;
      ctx.fillRect(0, -6.5, 4, 13);
      ctx.strokeRect(0, -6.5, 4, 13);
      // Broad steel blade (hotter golden-ivory edge while Overdrive buff is active!)
      const bladeBuffed = Boolean(weapon.specialActive || weapon.swordBuffActive);
      if (bladeBuffed && !flash) {
        ctx.strokeStyle = 'rgba(255, 206, 86, 0.58)';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(4, -4.2);
        ctx.lineTo(28, -2.5);
        ctx.lineTo(35, 0);
        ctx.lineTo(28, 2.5);
        ctx.lineTo(4, 4.2);
        ctx.closePath();
        ctx.stroke();
      }
      ctx.fillStyle = flash ? '#ffffff' : (bladeBuffed ? '#fff5d4' : '#e6e1d3');
      ctx.strokeStyle = bladeBuffed && !flash ? '#6e4312' : '#141718';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(4, -4.2);
      ctx.lineTo(28, -2.5);
      ctx.lineTo(35, 0);
      ctx.lineTo(28, 2.5);
      ctx.lineTo(4, 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Gold fuller groove
      if (!flash) {
        ctx.fillStyle = bladeBuffed ? '#ffbe3d' : '#e6b85a';
        ctx.fillRect(6, -1, 19, 2);
      }
      ctx.restore();
    } else if (classId === 'glaive') {
      // Ivory-steel magnetic disc-sling gauntlet (zero gun!)
      ctx.save();
      ctx.translate(2, 7.5);
      ctx.fillStyle = flash ? '#fff6e8' : '#3d4245';
      ctx.strokeStyle = '#121516';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(-2, -4.2, 16, 8.4, 2.5);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        // Magnetic crescent launch claws
        ctx.strokeStyle = '#ebe6d8';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(15, 0, 5.5, -1.1, 1.1);
        ctx.stroke();
        ctx.fillStyle = '#d8d4c8';
        ctx.fillRect(6, -2.5, 5, 5);
      }
      ctx.restore();
    } else if (classId === 'mortar') {
      // Stubby wide-bore crimson siege launch tube
      const kick = (weapon.recoil || 0) * 6;
      ctx.save();
      ctx.translate(-kick, 8);
      ctx.fillStyle = flash ? '#fff6e8' : '#2e2624';
      ctx.strokeStyle = '#120f0e';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(-3, -6.2, r + 3, 12.4, 2.5);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        ctx.fillStyle = '#e05a47';
        ctx.fillRect(2, -6.6, 4.5, 13.2);
        ctx.fillStyle = '#d49a48';
        ctx.fillRect(r - 4, -7.2, 4, 14.4);
        ctx.fillStyle = '#191311';
        ctx.beginPath();
        ctx.arc(r + 0.5, 0, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (classId === 'tesla') {
      // Twin-prong volt-lime arc fork emitter
      ctx.save();
      ctx.fillStyle = flash ? '#fff6e8' : '#323831';
      ctx.strokeStyle = '#121512';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(4, -5, 11, 10, 2);
      ctx.fill();
      ctx.stroke();
      // Fork prongs
      ctx.fillStyle = flash ? '#fff6e8' : '#c98a38';
      ctx.fillRect(14, -6.8, 12, 3.2);
      ctx.fillRect(14, 3.6, 12, 3.2);
      if (!flash) {
        ctx.fillStyle = '#a6cc45';
        ctx.fillRect(23, -6.4, 3.5, 2.4);
        ctx.fillRect(23, 4.0, 3.5, 2.4);
        // Tiny crackling lime spark between prongs
        if (Math.sin(time * 28) > -0.15) {
          ctx.strokeStyle = '#eaffaa';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(24.5, -4);
          ctx.lineTo(22 + Math.sin(time * 60) * 3.5, 0);
          ctx.lineTo(24.5, 4);
          ctx.stroke();
        }
      }
      ctx.restore();
    } else if (classId === 'cryo') {
      // Wide flared frosted steel-ice diffuser nozzle
      const firing = !!(weapon.cryoFiring || weapon.firing);
      ctx.save();
      ctx.fillStyle = flash ? '#fff6e8' : '#324049';
      ctx.strokeStyle = '#12171b';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(4, -4.6, r + 2, 9.2, 2);
      ctx.fill();
      ctx.stroke();
      // Flared cone nozzle
      ctx.fillStyle = flash ? '#ffffff' : '#96c8e8';
      ctx.beginPath();
      ctx.moveTo(r + 4, -4.5);
      ctx.lineTo(r + 12, -8);
      ctx.lineTo(r + 12, 8);
      ctx.lineTo(r + 4, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      if (!flash && firing) {
        ctx.fillStyle = 'rgba(220, 246, 255, 0.85)';
        ctx.fillRect(r + 10, -6.5, 2.5, 13);
      }
      ctx.restore();
    } else if (classId === 'engineer') {
      // Compact verdigris mine-tosser cradle (zero gun!)
      const kick = (weapon.recoil || 0) * 4.5;
      ctx.save();
      ctx.translate(-kick, 7);
      ctx.fillStyle = flash ? '#fff6e8' : '#283833';
      ctx.strokeStyle = '#101614';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(0, -4.5, 13, 9, 2);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        // Ready proximity mine disc clamped in front claw
        ctx.fillStyle = '#45c496';
        ctx.beginPath();
        ctx.arc(14.5, 0, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#101614';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.fillStyle = '#fff0b8';
        ctx.beginPath();
        ctx.arc(14.5, 0, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else {
      // Blaster compact industrial rail-carbine with glowing amber heat vents & recoil kick
      const kick = (weapon.recoil || 0) * 6;
      ctx.save();
      ctx.translate(-kick, 7);
      ctx.fillStyle = flash ? '#fff6e8' : '#2e3437';
      ctx.strokeStyle = '#121516';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(0, -4, r + 9, 8, 1.5);
      ctx.fill();
      ctx.stroke();
      if (!flash) {
        // Amber heat vents (dim & recharge during reload)
        let ventAlpha = clamp(0.45 + (weapon.recoil || 0) * 1.8, 0, 1);
        if (weapon.reloading) {
          const rt = weapon.reloadTime || CLASSES.blaster?.reloadTime || 1.25;
          const prog = clamp(1 - (weapon.reloadTimer || 0) / Math.max(0.01, rt), 0, 1);
          ventAlpha = 0.16 + prog * 0.72;
        }
        ctx.fillStyle = `rgba(242, 159, 61, ${ventAlpha.toFixed(3)})`;
        ctx.fillRect(7, -2.2, 4, 1.8);
        ctx.fillRect(13, -2.2, 4, 1.8);
        ctx.fillRect(7, 0.5, 4, 1.8);
        ctx.fillRect(13, 0.5, 4, 1.8);
        // Brass collar
        ctx.fillStyle = '#c98834';
        ctx.fillRect(r + 3, -4.5, 3, 9);
      }
      ctx.restore();
    }

    // Armored helmet & glowing visor facing forward
    ctx.fillStyle = flash ? '#ffffff' : '#d6d1c3';
    ctx.strokeStyle = '#121516';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, 9.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (!flash) {
      // Helmet crest shadow
      ctx.fillStyle = '#626867';
      ctx.beginPath();
      ctx.arc(-2, 0, 5.8, Math.PI * 0.45, Math.PI * 1.55);
      ctx.fill();

      // Visor slit (matched to class accent across all 8 classes)
      const visorCol = classDef.accent || '#ffad4d';
      ctx.fillStyle = '#191d1e';
      ctx.beginPath();
      ctx.roundRect(2.6, -5.8, 6.2, 11.6, 2);
      ctx.fill();
      ctx.fillStyle = visorCol;
      ctx.fillRect(4.4, -4.6, 3.2, 9.2);
    }

    ctx.restore();
  }

  // ---- Projectiles, Slashes, Particles ----

  function drawProjectiles(projectiles, map = null, camX = 0, camY = 0, time = 0) {
    if (!projectiles || !projectiles.length) return;
    const minX = camX - 48;
    const maxX = camX + viewW + 48;
    const minY = camY - 48;
    const maxY = camY + viewH + 48;
    const ts = (map && map.tileSize) || TILE_SIZE;
    const hasGrid = Boolean(map && map.grid);
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      const isEnemy = p.owner === 'enemy' || p.fromEnemy || p.isEnemy || p.team === 'enemy';
      const r = p.radius || (isEnemy ? 6 : 5);
      // Viewport cull (include trail vertices for long blaster bank shots)
      let visible = p.x >= minX - r && p.x <= maxX + r && p.y >= minY - r && p.y <= maxY + r;
      if (!visible && p.trail && p.trail.length) {
        for (let v = 0; v < p.trail.length; v++) {
          const tp = p.trail[v];
          if (tp.x >= minX && tp.x <= maxX && tp.y >= minY && tp.y <= maxY) {
            visible = true;
            break;
          }
        }
      }
      if (!visible) continue;
      const vx = p.vx || 0;
      const vy = p.vy || 0;
      const speed = Math.hypot(vx, vy) || 1;
      const nx = vx / speed;
      const ny = vy / speed;

      if (isEnemy) {
        // Bubbling molten spitter slag orb
        const pulse = 1 + Math.sin(time * 22 + i * 1.3) * 0.14;
        // Trail
        const tx = p.x - nx * 16;
        const ty = p.y - ny * 16;
        ctx.strokeStyle = 'rgba(209, 108, 22, 0.48)';
        ctx.lineWidth = r * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();

        // Outer amber-red rim
        ctx.fillStyle = 'rgba(218, 92, 28, 0.35)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 2.1 * pulse, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#d96920';
        ctx.strokeStyle = '#261408';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 1.1 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffe68c';
        ctx.beginPath();
        ctx.arc(p.x + nx * 1.2, p.y + ny * 1.2, r * 0.55 * pulse, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shard || p.kind === 'shard') {
        // Cryo steel-ice crystal dart
        const a = Math.atan2(ny, nx);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(a);
        ctx.strokeStyle = 'rgba(126, 184, 232, 0.45)';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(0, 0);
        ctx.stroke();
        ctx.fillStyle = '#9cd2f7';
        ctx.strokeStyle = '#e8f7ff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(9, 0);
        ctx.lineTo(0, -3.6);
        ctx.lineTo(-7, 0);
        ctx.lineTo(0, 3.6);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      } else if (p.source === 'turret' || p.kind === 'rivet') {
        // Engineer sentry verdigris-emerald rivet slug
        const a = Math.atan2(ny, nx);
        ctx.save();
        ctx.strokeStyle = 'rgba(69, 196, 150, 0.48)';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x - nx * 18, p.y - ny * 18);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.translate(p.x, p.y);
        ctx.rotate(a);
        ctx.fillStyle = '#45c496';
        ctx.beginPath();
        ctx.roundRect(-5, -2.2, 10, 4.4, 2);
        ctx.fill();
        ctx.fillStyle = '#ebfff6';
        ctx.fillRect(0, -1.2, 4, 2.4);
        ctx.restore();
      } else {
        // Heavy armor-piercing r=8 Blaster plasma slug + continuous bounce-heated ricochet trail
        const trail = p.trail && p.trail.length > 0 ? p.trail : null;
        const bounces = p.bounces || 0;
        const bounced = bounces > 0;
        // Immediate unmistakable heat-shift after even 1 wall bounce!
        const heat = bounced ? Math.max(0.55, clamp(bounces / 3.5, 0, 1)) : 0;
        const bodyCol = lerpRgb(236, 146, 48, 255, 206, 82, heat);
        const coreCol = lerpRgb(255, 240, 196, 255, 254, 244, heat);
        const trailBaseA = 0.09;
        const perpX = -ny;
        const perpY = nx;
        const tipX = p.x + nx * (r * 1.9);
        const tipY = p.y + ny * (r * 1.9);
        const shoulderX = p.x - nx * (r * 0.08);
        const shoulderY = p.y - ny * (r * 0.08);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // 1) Multi-segment continuous ricochet trail meeting cleanly at bounce apexes
        if (trail && trail.length >= 1) {
          const count = trail.length;
          for (let v = 0; v < count; v++) {
            const p0 = trail[v];
            const p1 = v + 1 < count ? trail[v + 1] : { x: p.x, y: p.y };
            const f = (v + 1) / count; // 0..1 older -> newer
            // Fuller outer copper-amber wake scaled to r=8 slug
            ctx.strokeStyle = lerpRgb(196, 86, 28, 244, 152, 54, heat, trailBaseA + f * (bounced ? 0.44 : 0.36));
            ctx.lineWidth = (Math.max(1.8, r * 0.32) + f * (r * 0.62)) * (bounced ? 1.12 : 1);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();

            // Bright inner core ribbon (noticeably hotter on bounced shots!)
            ctx.strokeStyle = lerpRgb(242, 159, 61, 255, 252, 224, Math.min(1, heat * 0.8 + (bounced ? 0.2 : 0)), 0.12 + f * (bounced ? 0.72 : 0.56));
            ctx.lineWidth = Math.max(1.0, r * 0.16) + f * (r * 0.34);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();

            // Upgraded bounce flare halo + floor bounce wash + diagonal sparks clamped to visible floor seam
            if (v > 0 && v < count) {
              const prev = trail[v - 1];
              const d0x = p0.x - prev.x;
              const d0y = p0.y - prev.y;
              const d1x = p1.x - p0.x;
              const d1y = p1.y - p0.y;
              const l0 = Math.hypot(d0x, d0y);
              const l1 = Math.hypot(d1x, d1y);
              if (l0 > 0.5 && l1 > 0.5 && (d0x * d1x + d0y * d1y) / (l0 * l1) < 0.92) {
                let sx = p0.x;
                let sy = p0.y;
                if (hasGrid && isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts))) {
                  // Bisector of incoming reversed (-d0/l0) + outgoing (+d1/l1) points strictly into open floor!
                  const bx = d1x / l1 - d0x / l0;
                  const by = d1y / l1 - d0y / l0;
                  const bLen = Math.hypot(bx, by) || 1;
                  const bnx = bx / bLen;
                  const bny = by / bLen;
                  for (let step = 2; step <= 10; step += 2) {
                    const tx = p0.x + bnx * step;
                    const ty = p0.y + bny * step;
                    sx = tx;
                    sy = ty;
                    if (!isWallTile(map, Math.floor(tx / ts), Math.floor(ty / ts))) break;
                  }
                }
                // Floor bounce light wash
                const haloR = 10 + f * 12;
                const rg = ctx.createRadialGradient(sx, sy, 0.5, sx, sy, haloR);
                rg.addColorStop(0, `rgba(255, 244, 198, ${(0.56 * f).toFixed(3)})`);
                rg.addColorStop(0.42, `rgba(242, 168, 56, ${(0.34 * f).toFixed(3)})`);
                rg.addColorStop(1, 'rgba(201, 93, 34, 0)');
                ctx.fillStyle = rg;
                ctx.beginPath();
                ctx.arc(sx, sy, haloR, 0, Math.PI * 2);
                ctx.fill();

                if (v === count - 1) {
                  ctx.strokeStyle = `rgba(255, 214, 118, ${(0.45 * f).toFixed(3)})`;
                  ctx.lineWidth = 1.4;
                  ctx.beginPath();
                  ctx.arc(sx, sy, 7 + f * 6, 0, Math.PI * 2);
                  ctx.stroke();
                }

                // Sharp diagonal micro-sparks radiating back off the seam
                const sp = 5.0 + f * 5.8;
                ctx.strokeStyle = `rgba(255, 232, 152, ${(0.52 + f * 0.44).toFixed(3)})`;
                ctx.lineWidth = 1.3;
                ctx.beginPath();
                ctx.moveTo(sx - sp, sy - sp); ctx.lineTo(sx - sp * 0.32, sy - sp * 0.32);
                ctx.moveTo(sx + sp, sy - sp); ctx.lineTo(sx + sp * 0.32, sy - sp * 0.32);
                ctx.moveTo(sx - sp, sy + sp); ctx.lineTo(sx - sp * 0.32, sy + sp * 0.32);
                ctx.moveTo(sx + sp, sy + sp); ctx.lineTo(sx + sp * 0.32, sy + sp * 0.32);
                ctx.stroke();

                // Crisp 4-point white-gold impact star
                ctx.fillStyle = `rgba(255, 252, 232, ${(0.56 + f * 0.42).toFixed(3)})`;
                const g = 5.2 + f * (r * 0.62);
                ctx.beginPath();
                ctx.moveTo(sx, sy - g); ctx.lineTo(sx + 1.6, sy - 1.6);
                ctx.lineTo(sx + g, sy); ctx.lineTo(sx + 1.6, sy + 1.6);
                ctx.lineTo(sx, sy + g); ctx.lineTo(sx - 1.6, sy + 1.6);
                ctx.lineTo(sx - g, sy); ctx.lineTo(sx - 1.6, sy - 1.6);
                ctx.closePath();
                ctx.fill();
              }
            }
          }
        } else {
          // Fallback sleek linear-gradient tail if no vertex array supplied
          const tx = p.x - nx * (r * 5.4);
          const ty = p.y - ny * (r * 5.4);
          const grad = ctx.createLinearGradient(tx, ty, tipX, tipY);
          grad.addColorStop(0, hexToRgba(C.blasterTrail, 0));
          grad.addColorStop(0.55, lerpRgb(242, 159, 61, 255, 207, 92, heat, 0.58));
          grad.addColorStop(1, coreCol);
          ctx.strokeStyle = grad;
          ctx.lineWidth = r * 0.90;
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }

        // 2) Heavy plasma heat halo (true r=8 heft + hotter after bounce!)
        const glowR = r * (bounced ? 2.65 : 2.15);
        const headGlow = ctx.createRadialGradient(p.x, p.y, 0.8, p.x, p.y, glowR);
        headGlow.addColorStop(0, lerpRgb(255, 240, 198, 255, 254, 244, heat, bounced ? 0.94 : 0.78));
        headGlow.addColorStop(0.45, lerpRgb(236, 146, 48, 255, 202, 86, heat, bounced ? 0.48 : 0.36));
        headGlow.addColorStop(1, 'rgba(201, 93, 34, 0)');
        ctx.fillStyle = headGlow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
        ctx.fill();

        // 3) Heavy tapered plasma slug body (sleeveW = r * 0.92 reads true to r=8!)
        const sleeveTailX = p.x - nx * (r * 3.1);
        const sleeveTailY = p.y - ny * (r * 3.1);
        const sleeveW = r * 0.92;
        ctx.fillStyle = bodyCol;
        ctx.beginPath();
        ctx.moveTo(sleeveTailX, sleeveTailY);
        ctx.quadraticCurveTo(
          p.x - nx * (r * 1.1) + perpX * (sleeveW * 0.96),
          p.y - ny * (r * 1.1) + perpY * (sleeveW * 0.96),
          shoulderX + perpX * (sleeveW * 0.82),
          shoulderY + perpY * (sleeveW * 0.82)
        );
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(shoulderX - perpX * (sleeveW * 0.82), shoulderY - perpY * (sleeveW * 0.82));
        ctx.quadraticCurveTo(
          p.x - nx * (r * 1.1) - perpX * (sleeveW * 0.96),
          p.y - ny * (r * 1.1) - perpY * (sleeveW * 0.96),
          sleeveTailX,
          sleeveTailY
        );
        ctx.closePath();
        ctx.fill();

        // 4) Hot ivory-white plasma slug core (coreW = r * 0.44)
        const coreTailX = p.x - nx * (r * 2.4);
        const coreTailY = p.y - ny * (r * 2.4);
        const coreW = r * 0.44;
        ctx.fillStyle = coreCol;
        ctx.beginPath();
        ctx.moveTo(coreTailX, coreTailY);
        ctx.lineTo(shoulderX + perpX * coreW, shoulderY + perpY * coreW);
        ctx.lineTo(tipX + nx * (r * 0.25), tipY + ny * (r * 0.25));
        ctx.lineTo(shoulderX - perpX * coreW, shoulderY - perpY * coreW);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
    }
  }

  function drawSlashes(slashes, camX = 0, camY = 0, swordBuffed = false) {
    if (!slashes || !slashes.length) return;
    for (let i = 0; i < slashes.length; i++) {
      const s = slashes[i];
      const outerR = s.radius || s.range || 112;
      const cullPad = outerR + 36;
      if (s.x < camX - cullPad || s.x > camX + viewW + cullPad ||
          s.y < camY - cullPad || s.y > camY + viewH + cullPad) {
        continue;
      }
      const maxLife = s.maxLife || s.duration || 0.16;
      const life = s.age !== undefined
        ? Math.max(0, maxLife - s.age)
        : (s.life !== undefined ? s.life : (s.timer !== undefined ? s.timer : maxLife));
      const t = clamp(life / maxLife, 0, 1);
      if (t <= 0) continue;

      const angle = s.angle || 0;
      const arc = s.arcAngle || s.arc || Math.PI * 0.95;
      const dir = s.dir || 1;
      const progress = 1 - t;
      const buffed = Boolean(swordBuffed || s.buffed || s.overdrive);

      // Sweeping arc range grows slightly and tapers sharply
      const aStart = angle - arc * 0.5;
      const aEnd = angle + arc * 0.5;
      const headA = dir > 0 ? aEnd : aStart;
      const tailA = dir > 0
        ? aStart + arc * 0.42 * progress
        : aEnd - arc * 0.42 * progress;
      const steps = 18;

      ctx.save();
      ctx.translate(s.x, s.y);

      // Soft outer amber smear halo (hotter & richer ivory-gold while buffed!)
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const f = k / steps;
        const a = tailA + (headA - tailA) * f;
        const rr = outerR * (0.97 + 0.05 * Math.sin(f * Math.PI));
        if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      for (let k = steps; k >= 0; k--) {
        const f = k / steps;
        const a = tailA + (headA - tailA) * f;
        const thick = ((buffed ? 42 : 36) + (buffed ? 22 : 18) * t) * Math.pow(f, 0.72);
        const rr = Math.max(16, outerR - thick);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = buffed
        ? `rgba(255, 178, 56, ${(t * 0.46).toFixed(3)})`
        : `rgba(240, 180, 78, ${(t * 0.34).toFixed(3)})`;
      ctx.fill();

      // Bold golden tapered crescent ribbon
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const f = k / steps;
        const a = tailA + (headA - tailA) * f;
        const rr = outerR;
        if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      for (let k = steps; k >= 0; k--) {
        const f = k / steps;
        const a = tailA + (headA - tailA) * f;
        const thick = ((buffed ? 29 : 24) + (buffed ? 12 : 10) * t) * Math.pow(f, 0.85);
        const rr = Math.max(20, outerR - thick);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = buffed
        ? `rgba(255, 228, 146, ${(t * 0.88).toFixed(3)})`
        : `rgba(240, 211, 140, ${(t * 0.72).toFixed(3)})`;
      ctx.fill();

      // Dark dramatic speed-lines inside smear
      ctx.strokeStyle = buffed
        ? `rgba(120, 62, 16, ${(t * 0.32).toFixed(3)})`
        : `rgba(24, 20, 16, ${(t * 0.35).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, outerR - 14, Math.min(tailA, headA) + 0.08, Math.max(tailA, headA) - 0.14);
      ctx.stroke();

      // Crisp ivory-white leading edge razor arc
      if (buffed) {
        ctx.strokeStyle = `rgba(255, 210, 96, ${(t * 0.76).toFixed(3)})`;
        ctx.lineWidth = 6.5 + t * 5.0;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const outerLeadTail = headA - (headA - tailA) * 0.86;
        ctx.arc(0, 0, outerR, Math.min(outerLeadTail, headA), Math.max(outerLeadTail, headA));
        ctx.stroke();
      }
      ctx.strokeStyle = `rgba(255, 252, 236, ${(t * (buffed ? 1.0 : 0.96)).toFixed(3)})`;
      ctx.lineWidth = (buffed ? 4.0 : 3.0) + t * (buffed ? 4.2 : 3.5);
      ctx.lineCap = 'round';
      ctx.beginPath();
      const leadTail = headA - (headA - tailA) * 0.78;
      ctx.arc(0, 0, outerR - 1, Math.min(leadTail, headA), Math.max(leadTail, headA));
      ctx.stroke();

      // Sharp tip glint star
      const gx = Math.cos(headA) * outerR;
      const gy = Math.sin(headA) * outerR;
      ctx.fillStyle = `rgba(255, 252, 236, ${t.toFixed(3)})`;
      const gl = (buffed ? 8 : 6) + t * (buffed ? 14 : 10);
      ctx.beginPath();
      ctx.moveTo(gx, gy - gl); ctx.lineTo(gx + 2.4, gy - 2.4);
      ctx.lineTo(gx + gl, gy); ctx.lineTo(gx + 2.4, gy + 2.4);
      ctx.lineTo(gx, gy + gl); ctx.lineTo(gx - 2.4, gy + 2.4);
      ctx.lineTo(gx - gl, gy); ctx.lineTo(gx - 2.4, gy - 2.4);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
    }
  }

  function drawParticles(particles, camX = 0, camY = 0) {
    if (!particles || !particles.length) return;
    const baseMinX = camX - 36;
    const baseMaxX = camX + viewW + 36;
    const baseMinY = camY - 36;
    const baseMaxY = camY + viewH + 36;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const sz = p.size || p.radius || 3;
      const extra = (p.expand || 0) + sz * 2;
      if (p.x < baseMinX - extra || p.x > baseMaxX + extra ||
          p.y < baseMinY - extra || p.y > baseMaxY + extra) {
        continue;
      }
      const maxLife = p.maxLife || 0.4;
      const t = clamp((p.life !== undefined ? p.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const kind = p.kind || p.type || 'spark';
      ctx.save();
      ctx.globalAlpha = t * (p.alpha !== undefined ? p.alpha : 1);

      if (kind === 'ring' || kind === 'shock') {
        const rr = sz + (1 - t) * (p.expand || 18);
        ctx.strokeStyle = p.color || '#ebe6d8';
        ctx.lineWidth = Math.max(1, 3 * t);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
        ctx.stroke();
      } else if (kind === 'smoke' || kind === 'dust' || kind === 'puff') {
        ctx.fillStyle = p.color || '#7a756c';
        ctx.beginPath();
        ctx.arc(p.x, p.y, sz * (1.5 - t * 0.5), 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 'chip' || kind === 'debris') {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot || (t * 8 + i));
        ctx.fillStyle = p.color || '#767a72';
        ctx.fillRect(-sz * 0.6, -sz * 0.5, sz * 1.2, sz);
      } else if (kind === 'blood') {
        ctx.fillStyle = p.color || '#a12e24';
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1.1, sz * (0.45 + 0.55 * t)), 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Spark / ember streak aligned to velocity
        const vx = p.vx || 0;
        const vy = p.vy || 0;
        const speed = Math.hypot(vx, vy);
        ctx.fillStyle = p.color || '#ffbe55';
        if (speed > 25) {
          const len = Math.min(14, 3 + speed * 0.025);
          const nx = vx / speed;
          const ny = vy / speed;
          ctx.strokeStyle = p.color || '#ffbe55';
          ctx.lineWidth = Math.max(1.2, sz * 0.75);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(p.x - nx * len, p.y - ny * len);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, sz * t + 0.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  // ---- ABOVE-WALL Signature Laser Beam ----

  function drawLaserBeam(state, time, laserRefundT = 0) {
    const player = state.player;
    if (!player || player.classId !== 'laser') return;
    const weapon = player.weapon || {};
    const angle = player.angle || 0;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const r = player.radius || 15;
    const mx = weapon.laserMuzzleX !== undefined ? weapon.laserMuzzleX : (player.x + dx * (r + 4));
    const my = weapon.laserMuzzleY !== undefined ? weapon.laserMuzzleY : (player.y + dy * (r + 4));

    // Subtle targeting sightline stub when idle (helps aim through walls!)
    if (!weapon.firing) {
      if (state.mode === GAME_STATES.PLAYING) {
        ctx.save();
        ctx.strokeStyle = weapon.overheated
          ? 'rgba(224, 90, 71, 0.24)'
          : 'rgba(107, 232, 245, 0.22)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + dx * 68, my + dy * 68);
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    const len = weapon.laserLength || weapon.laserMinLen || 110;
    const tx = weapon.laserTipX !== undefined ? weapon.laserTipX : (mx + dx * len);
    const ty = weapon.laserTipY !== undefined ? weapon.laserTipY : (my + dy * len);
    const minW = weapon.laserMinWidth !== undefined ? weapon.laserMinWidth : (CLASSES.laser?.laserMinWidth || 5);
    const maxW = weapon.laserMaxWidth !== undefined ? weapon.laserMaxWidth : (CLASSES.laser?.laserMaxWidth || 24);
    const rawW = weapon.laserWidth !== undefined ? weapon.laserWidth : 10;
    const widthRatio = clamp((rawW - minW) / Math.max(1, maxW - minW), 0, 1);
    const pulse = 1 + Math.sin(time * 42) * (0.08 + widthRatio * 0.07);
    const widthBase = Math.max(2, rawW * pulse);
    const map = state.map;

    ctx.save();

    // 1) Wide soft feathered cyan atmospheric bloom (DRAWN ON TOP OF WALLS!)
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(36, 166, 194, ${(0.12 + widthRatio * 0.11).toFixed(3)})`;
    ctx.lineWidth = widthBase * 3.6;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // 2) Secondary cyan halo
    ctx.strokeStyle = `rgba(71, 213, 232, ${(0.24 + widthRatio * 0.15).toFixed(3)})`;
    ctx.lineWidth = widthBase * 2.15;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // 3) Mid #6be8f5 plasma ribbon
    ctx.strokeStyle = C.laserMid;
    ctx.lineWidth = widthBase * 1.45;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // 4) Animated longitudinal pulse ripples scaled to beam width
    const segs = Math.max(8, Math.floor(len / 22));
    const px = -dy;
    const py = dx;
    const rippleAmp = Math.max(1.8, widthBase * 0.42);
    ctx.strokeStyle = `rgba(210, 252, 255, ${(0.62 + widthRatio * 0.26).toFixed(3)})`;
    ctx.lineWidth = 1.2 + widthRatio * 2.6;
    ctx.beginPath();
    for (let k = 0; k <= segs; k++) {
      const f = k / segs;
      const dist = f * len;
      const wave = Math.sin(dist * 0.08 - time * 36) * (rippleAmp * (0.4 + 0.6 * f));
      const wx = mx + dx * dist + px * wave;
      const wy = my + dy * dist + py * wave;
      if (k === 0) ctx.moveTo(wx, wy);
      else ctx.lineTo(wx, wy);
    }
    ctx.stroke();

    // Secondary counter-phase helical filament as beam swells toward cannon width
    if (widthRatio > 0.3) {
      ctx.strokeStyle = `rgba(180, 250, 255, ${((widthRatio - 0.3) * 0.72).toFixed(3)})`;
      ctx.lineWidth = 1 + widthRatio * 1.8;
      ctx.beginPath();
      for (let k = 0; k <= segs; k++) {
        const f = k / segs;
        const dist = f * len;
        const wave = -Math.sin(dist * 0.095 - time * 44) * (rippleAmp * 0.72 * (0.4 + 0.6 * f));
        const wx = mx + dx * dist + px * wave;
        const wy = my + dy * dist + py * wave;
        if (k === 0) ctx.moveTo(wx, wy);
        else ctx.lineTo(wx, wy);
      }
      ctx.stroke();
    }

    // 5) Luminous layered core (no flat uniform white rectangle — animated internal plasma flow streaks!)
    const coreGrad = ctx.createLinearGradient(mx, my, tx, ty);
    coreGrad.addColorStop(0, '#dcffff');
    coreGrad.addColorStop(0.16, '#f4ffff');
    coreGrad.addColorStop(0.84, '#eaffff');
    coreGrad.addColorStop(1, '#dcfcff');
    ctx.strokeStyle = coreGrad;
    ctx.lineWidth = Math.max(2.4, widthBase * 0.50);
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // Animated traveling energy flow surges moving down the beam
    const coreLineW = Math.max(1.8, widthBase * 0.34);
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const sp = ((time * 2.2 + sIdx * 0.333) % 1);
      const d0 = sp * Math.max(0, len - 64);
      const d1 = Math.min(len, d0 + Math.min(92, len * 0.22));
      const sg = ctx.createLinearGradient(mx + dx * d0, my + dy * d0, mx + dx * d1, my + dy * d1);
      sg.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sg.addColorStop(0.5, 'rgba(255, 255, 255, 0.94)');
      sg.addColorStop(1, 'rgba(180, 252, 255, 0)');
      ctx.strokeStyle = sg;
      ctx.lineWidth = coreLineW * 1.45;
      ctx.beginPath();
      ctx.moveTo(mx + dx * d0, my + dy * d0);
      ctx.lineTo(mx + dx * d1, my + dy * d1);
      ctx.stroke();
    }

    // Subtle internal cyan-to-white longitudinal striations for plasma depth
    const striaOff = widthBase * 0.22;
    ctx.strokeStyle = `rgba(116, 240, 255, ${(0.38 + widthRatio * 0.16).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.0, widthBase * 0.14);
    ctx.beginPath();
    for (let k = 0; k <= segs; k++) {
      const f = k / segs;
      const dist = f * len;
      const off = Math.sin(dist * 0.055 - time * 26) * striaOff;
      const wx = mx + dx * dist + px * off;
      const wy = my + dy * dist + py * off;
      if (k === 0) ctx.moveTo(wx, wy);
      else ctx.lineTo(wx, wy);
    }
    ctx.stroke();

    // 6) Wall-pierce refraction halos (binary-search refined, softened alpha 0.72 + vertical seam contact flare!)
    let tipHitsWall = false;
    if (map && map.grid) {
      const ts = map.tileSize || TILE_SIZE;
      tipHitsWall = isWallTile(map, Math.floor(tx / ts), Math.floor(ty / ts));
      const sampleStep = 12;
      let prevWall = isWallTile(map, Math.floor((mx + dx * 6) / ts), Math.floor((my + dy * 6) / ts));
      for (let d = 12; d <= len - 4; d += sampleStep) {
        const sx = mx + dx * d;
        const sy = my + dy * d;
        const inWall = isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts));
        if (inWall !== prevWall) {
          // Refine exact seam with 3 binary steps
          let lo = d - sampleStep;
          let hi = d;
          for (let b = 0; b < 3; b++) {
            const mid = (lo + hi) * 0.5;
            const mWall = isWallTile(map, Math.floor((mx + dx * mid) / ts), Math.floor((my + dy * mid) / ts));
            if (mWall === prevWall) lo = mid;
            else hi = mid;
          }
          const rx = mx + dx * ((lo + hi) * 0.5);
          const ry = my + dy * ((lo + hi) * 0.5);
          const haloRy = Math.max(7, widthBase * 1.06 + Math.sin(time * 28 + d) * (1.6 + widthRatio * 2.0));
          ctx.save();
          ctx.translate(rx, ry);
          ctx.rotate(angle);
          // Soft molten-cyan wall contact glow fusing ring right into basalt seam!
          const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, haloRy * 1.15);
          fg.addColorStop(0, 'rgba(234, 255, 255, 0.72)');
          fg.addColorStop(0.45, 'rgba(107, 232, 245, 0.34)');
          fg.addColorStop(1, 'rgba(36, 166, 194, 0)');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.ellipse(0, 0, 7 + widthRatio * 4, haloRy * 1.18, 0, 0, Math.PI * 2);
          ctx.fill();

          // Softened outer refraction ring (0.72 alpha instead of hard wire ellipse)
          ctx.strokeStyle = `rgba(218, 254, 255, ${(0.64 + widthRatio * 0.08).toFixed(3)})`;
          ctx.lineWidth = 1.6 + widthRatio * 1.2;
          ctx.beginPath();
          ctx.ellipse(0, 0, 3.4 + widthRatio * 3.2, haloRy, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Hot vertical contact streak right on the wall face
          ctx.strokeStyle = 'rgba(244, 255, 255, 0.88)';
          ctx.lineWidth = 2.0;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(0, -haloRy * 0.82);
          ctx.lineTo(0, haloRy * 0.82);
          ctx.stroke();
          ctx.restore();
          prevWall = inWall;
        } else if (inWall && (Math.floor(d / sampleStep) % 2 === 0)) {
          // Glowing plasma refraction glow through solid basalt body
          const burnR = 11 + widthBase * 1.1;
          const wg = ctx.createRadialGradient(sx, sy, 1, sx, sy, burnR);
          wg.addColorStop(0, `rgba(195, 252, 255, ${(0.38 + widthRatio * 0.22).toFixed(3)})`);
          wg.addColorStop(1, 'rgba(36, 166, 194, 0)');
          ctx.fillStyle = wg;
          ctx.beginPath();
          ctx.arc(sx, sy, burnR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 7) Compact emitter muzzle flare (keeps player silhouette crisp!) + refund intake ring
    const refundT = clamp(laserRefundT, 0, 1);
    ctx.save();
    ctx.translate(mx, my);
    const muzzleR = 11 + widthBase * 0.85 + refundT * 8;
    const mg = ctx.createRadialGradient(0, 0, 1, 0, 0, muzzleR);
    mg.addColorStop(0, 'rgba(255, 255, 255, 0.94)');
    mg.addColorStop(0.38, `rgba(107, 232, 245, ${(Math.min(0.95, 0.56 + widthRatio * 0.22 + refundT * 0.28)).toFixed(3)})`);
    mg.addColorStop(1, 'rgba(36, 166, 194, 0)');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(0, 0, muzzleR, 0, Math.PI * 2);
    ctx.fill();

    if (refundT > 0.04) {
      // Crisp cyan intake ring contracting into muzzle on kill refund
      ctx.strokeStyle = `rgba(218, 254, 255, ${(refundT * 0.90).toFixed(3)})`;
      ctx.lineWidth = 1.8 + refundT * 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, 6 + refundT * 16, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.rotate(time * 7);
    ctx.fillStyle = '#ffffff';
    const ms = 4.6 + widthBase * 0.38 + refundT * 3.0 + Math.sin(time * 38) * (0.9 + widthRatio * 1.2);
    const mInner = 1.4 + widthRatio * 1.6;
    ctx.beginPath();
    ctx.moveTo(0, -ms); ctx.lineTo(mInner, -mInner);
    ctx.lineTo(ms, 0); ctx.lineTo(mInner, mInner);
    ctx.lineTo(0, ms); ctx.lineTo(-mInner, mInner);
    ctx.lineTo(-ms, 0); ctx.lineTo(-mInner, -mInner);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 8) Open-air feathered plasma taper OR impact diamond flare if tip strikes wall/enemy
    const hits = weapon.laserHitPoints;
    let tipHitsEnemy = false;
    if (hits && hits.length) {
      for (let i = 0; i < hits.length; i++) {
        if (Math.hypot(hits[i].x - tx, hits[i].y - ty) < 28) {
          tipHitsEnemy = true;
          break;
        }
      }
    }
    ctx.save();
    ctx.translate(tx, ty);
    if (tipHitsWall || tipHitsEnemy) {
      const lenRatio = clamp((len - (weapon.laserMinLen || 110)) / Math.max(1, (weapon.laserMaxLen || 900) - (weapon.laserMinLen || 110)), 0, 1);
      const tipR = 10 + lenRatio * 8 + widthBase * 1.0 + Math.sin(time * 32) * (1.5 + widthRatio * 2.0);
      const tg = ctx.createRadialGradient(0, 0, 1, 0, 0, tipR);
      tg.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
      tg.addColorStop(0.35, `rgba(107, 232, 245, ${(0.56 + widthRatio * 0.24).toFixed(3)})`);
      tg.addColorStop(1, 'rgba(36, 166, 194, 0)');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.arc(0, 0, tipR, 0, Math.PI * 2);
      ctx.fill();
      ctx.rotate(Math.PI * 0.25 - time * 5.5);
      const ts2 = 4.2 + lenRatio * 2.2 + widthBase * 0.36;
      const tInner = 1.4 + widthRatio * 1.8;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(0, -ts2); ctx.lineTo(tInner, -tInner);
      ctx.lineTo(ts2, 0); ctx.lineTo(tInner, tInner);
      ctx.lineTo(0, ts2); ctx.lineTo(-tInner, tInner);
      ctx.lineTo(-ts2, 0); ctx.lineTo(-tInner, -tInner);
      ctx.closePath();
      ctx.fill();
    } else {
      // Smooth feathered plasma needle taper extending forward into open air (no harsh star!)
      ctx.rotate(angle);
      const taperLen = 34 + widthBase * 1.8;
      const tg = ctx.createLinearGradient(-4, 0, taperLen, 0);
      tg.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
      tg.addColorStop(0.35, 'rgba(107, 232, 245, 0.56)');
      tg.addColorStop(0.75, 'rgba(36, 166, 194, 0.20)');
      tg.addColorStop(1, 'rgba(36, 166, 194, 0)');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.moveTo(-4, -widthBase * 0.65);
      ctx.quadraticCurveTo(taperLen * 0.45, -widthBase * 0.28, taperLen, 0);
      ctx.quadraticCurveTo(taperLen * 0.45, widthBase * 0.28, -4, widthBase * 0.65);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // 9) Enemy contact sparks at every hit point in weapon.laserHitPoints (only visible ones)
    const cam = state.cam || { x: 0, y: 0 };
    const minX = (cam.x || 0) - 40;
    const maxX = (cam.x || 0) + viewW + 40;
    const minY = (cam.y || 0) - 40;
    const maxY = (cam.y || 0) + viewH + 40;
    if (hits && hits.length) {
      const hitGlowR = 11 + widthBase * 0.68;
      const hitCross = 6 + widthBase * 0.34;
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        if (h.x < minX || h.x > maxX || h.y < minY || h.y > maxY) continue;
        ctx.save();
        ctx.translate(h.x, h.y);
        const hg = ctx.createRadialGradient(0, 0, 1, 0, 0, hitGlowR);
        hg.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
        hg.addColorStop(0.4, 'rgba(107, 232, 245, 0.68)');
        hg.addColorStop(1, 'rgba(36, 166, 194, 0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(0, 0, hitGlowR, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(time * 14 + i * 1.1);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5 + widthRatio * 1.0;
        ctx.beginPath();
        ctx.moveTo(-hitCross, 0); ctx.lineTo(hitCross, 0);
        ctx.moveTo(0, -hitCross); ctx.lineTo(0, hitCross);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 10) Unmistakable elongated cyan-white siphon comet racing back from kill site to muzzle!
    if (refundT > 0.04) {
      const rx = weapon.lastRefundX !== undefined ? weapon.lastRefundX : tx;
      const ry = weapon.lastRefundY !== undefined ? weapon.lastRefundY : ty;
      const proj = clamp((rx - mx) * dx + (ry - my) * dy, 28, len);
      const siphonProg = clamp((1 - refundT) * (LASER_REFUND_FLASH_DUR / 0.24), 0, 1);
      if (siphonProg < 1) {
        const distNow = proj * (1 - siphonProg);
        const sx = mx + dx * distNow;
        const sy = my + dy * distNow;
        if (sx >= minX - 40 && sx <= maxX + 40 && sy >= minY - 40 && sy <= maxY + 40) {
          const sa = Math.min(1, refundT * 1.45);
          const tailDist = Math.min(len, distNow + 76);
          const tx2 = mx + dx * tailDist;
          const ty2 = my + dy * tailDist;
          ctx.save();
          // Outer comet glow wake
          const cg = ctx.createLinearGradient(tx2, ty2, sx, sy);
          cg.addColorStop(0, 'rgba(71, 213, 232, 0)');
          cg.addColorStop(0.55, `rgba(107, 232, 245, ${(sa * 0.72).toFixed(3)})`);
          cg.addColorStop(1, `rgba(255, 255, 255, ${sa.toFixed(3)})`);
          ctx.strokeStyle = cg;
          ctx.lineWidth = Math.max(4.5, widthBase * 0.78);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx2, ty2);
          ctx.lineTo(sx, sy);
          ctx.stroke();

          // Soft halo around comet head (clearly visible above beam core!)
          const chR = 16 + widthRatio * 8;
          const hg2 = ctx.createRadialGradient(sx, sy, 1, sx, sy, chR);
          hg2.addColorStop(0, `rgba(255, 255, 255, ${sa.toFixed(3)})`);
          hg2.addColorStop(0.42, `rgba(71, 213, 232, ${(sa * 0.82).toFixed(3)})`);
          hg2.addColorStop(1, 'rgba(36, 166, 194, 0)');
          ctx.fillStyle = hg2;
          ctx.beginPath();
          ctx.arc(sx, sy, chR, 0, Math.PI * 2);
          ctx.fill();

          // Crisp cyan-edged diamond comet head
          ctx.translate(sx, sy);
          ctx.rotate(angle);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#24a6c2';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(-11, 0);
          ctx.lineTo(0, -6.5);
          ctx.lineTo(10, 0);
          ctx.lineTo(0, 6.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  // ---- Floating Damage Popups ----

  function drawPopups(popups, camX, camY, state = null) {
    if (!popups || !popups.length) return;
    const minX = camX - 28;
    const maxX = camX + viewW + 28;
    const minY = camY - 28;
    const maxY = camY + viewH + 28;

    // Collect visible entries purely in view space (never mutate state.popups!)
    const items = [];
    for (let i = 0; i < popups.length; i++) {
      const p = popups[i];
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      const maxLife = p.maxLife || 0.65;
      const life = p.life !== undefined ? p.life : maxLife;
      const t = clamp(life / maxLife, 0, 1);
      if (t <= 0) continue;

      const age = 1 - t;
      const popScale = age < 0.16 ? 0.72 + (age / 0.16) * 0.44 : Math.max(0.88, 1.16 - (age - 0.16) * 0.36);
      const userScale = p.scale || 1;
      const txt = p.text !== undefined ? String(p.text) : String(Math.round(p.value || 0));
      const kind = p.kind || '';
      const isBonus = kind === 'bonus' || (txt.startsWith('+') && !p.crit);
      const isCrit = !isBonus && (!!p.crit || (typeof p.value === 'number' && p.value >= 75) || userScale > 1.05);
      const isSecondary = !isBonus && !isCrit && (kind === 'secondary' || kind === 'dot' || userScale < 0.85);
      const baseSize = isBonus ? 12.5 : (isSecondary ? 10.5 : (isCrit ? 16 : 14.5));
      const fontSize = Math.max(10, Math.round(baseSize * ((isSecondary || isBonus) ? 1 : Math.min(1.4, Math.max(0.95, userScale))) * popScale));
      const boxW = txt.length * fontSize * 0.64 + 6;
      const boxH = fontSize + 3;

      let color = p.color;
      if (isBonus) {
        color = p.color || (state?.player?.classId === 'tesla' ? '#f0ff9e' : '#e6feff');
      } else if (isSecondary) {
        if (p.color) {
          color = p.color;
        } else if (kind === 'dot' || state?.player?.classId === 'glaive') {
          color = '#e0985c';
        } else if (state?.player?.classId === 'tesla') {
          color = '#b5d665';
        } else if (state?.player?.classId === 'cryo') {
          color = '#a8dcff';
        } else {
          color = '#c8ccb8';
        }
      } else {
        color = p.color || (isCrit ? '#ffe18c' : '#ebe6d8');
      }

      items.push({
        x: p.x,
        y: p.y,
        w: boxW,
        h: boxH,
        t,
        fontSize,
        txt,
        isBonus,
        isCrit,
        isSecondary,
        color,
        strokeW: isBonus ? 2.6 : (isSecondary ? 2.2 : 3.4),
        idx: i,
      });
    }
    if (!items.length) return;

    // Place bonus & primary/crit hits first; secondary/dot ticks yield and push outward
    items.sort((a, b) => {
      if (a.isBonus !== b.isBonus) return a.isBonus ? -1 : 1;
      if (a.isSecondary !== b.isSecondary) return a.isSecondary ? 1 : -1;
      if (a.isCrit !== b.isCrit) return a.isCrit ? -1 : 1;
      if (b.y !== a.y) return b.y - a.y;
      if (a.x !== b.x) return a.x - b.x;
      return a.idx - b.idx;
    });

    // Seed gentle exclusion boxes for visible enemies/HP bars, Sawstorm blades, and active Laser beam
    const placed = [];
    let beamLine = null;
    if (state) {
      const enemies = state.enemies;
      if (enemies && enemies.length) {
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (e.x < minX - 24 || e.x > maxX + 24 || e.y < minY - 24 || e.y > maxY + 24) continue;
          const r = e.radius || 14;
          const bw = Math.max(22, r * 1.85);
          const hpTop = e.y - r - ((e.typeId || e.type) === 'spawner' ? 20 : 16);
          if (e.hp < e.maxHp && e.hp > 0) {
            placed.push({ l: e.x - bw * 0.56, r: e.x + bw * 0.56, t: hpTop, b: hpTop + 10 });
          }
          // Soft center exclusion only on Sawstorm/heavy clusters to keep enemies readable
          if (state.player && state.player.classId === 'glaive') {
            placed.push({ l: e.x - r * 0.72, r: e.x + r * 0.72, t: e.y - r * 0.72, b: e.y + r * 0.72 });
          }
        }
      }
      const blades = state.blades;
      if (blades && blades.length) {
        for (let i = 0; i < blades.length; i++) {
          const b = blades[i];
          if (b.x < minX - 24 || b.x > maxX + 24 || b.y < minY - 24 || b.y > maxY + 24) continue;
          const br = b.state === 'storm' ? 18 : 14;
          placed.push({ l: b.x - br, r: b.x + br, t: b.y - br, b: b.y + br });
        }
      }
      const p = state.player;
      if (p && p.classId === 'laser' && p.weapon && p.weapon.firing) {
        const w = p.weapon;
        const ang = p.angle || 0;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const mx = w.laserMuzzleX !== undefined ? w.laserMuzzleX : p.x;
        const my = w.laserMuzzleY !== undefined ? w.laserMuzzleY : p.y;
        const len = w.laserLength || w.laserMinLen || 110;
        const halfW = (w.laserWidth || 10) * 0.85 + 8;
        beamLine = { mx, my, dx, dy, px: -dy, py: dx, len, halfW };
      }
    }

    function overlaps(ax, ay, aw, ah) {
      const al = ax - aw * 0.5;
      const ar = ax + aw * 0.5;
      const at = ay - ah * 0.5;
      const ab = ay + ah * 0.5;
      if (beamLine) {
        const proj = (ax - beamLine.mx) * beamLine.dx + (ay - beamLine.my) * beamLine.dy;
        if (proj >= -10 && proj <= beamLine.len + 10) {
          const perp = Math.abs((ax - beamLine.mx) * beamLine.px + (ay - beamLine.my) * beamLine.py);
          if (perp < beamLine.halfW + ah * 0.5) return true;
        }
      }
      for (let j = 0; j < placed.length; j++) {
        const b = placed[j];
        if (al < b.r && ar > b.l && at < b.b && ab > b.t) return true;
      }
      return false;
    }

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let dx = it.x;
      let dy = it.y;
      for (let n = 0; n < 6; n++) {
        if (!overlaps(dx, dy, it.w, it.h)) break;
        if (beamLine && n === 0) {
          // Push cleanly perpendicular off the Laser beam core
          const perpSigned = (dx - beamLine.mx) * beamLine.px + (dy - beamLine.my) * beamLine.py;
          const side = perpSigned >= 0 ? 1 : -1;
          const push = beamLine.halfW + it.h * 0.65 + 4;
          dx = it.x + beamLine.px * side * push;
          dy = it.y + beamLine.py * side * push;
        } else if (it.isSecondary) {
          const sign = ((it.idx + n) & 1) === 0 ? 1 : -1;
          if (n === 1 || n === 3 || n === 5) {
            dx = it.x + sign * (14 + n * 4);
          } else {
            dy -= it.h + 3;
          }
        } else {
          dy -= it.h + 3;
        }
      }
      placed.push({
        l: dx - it.w * 0.5,
        r: dx + it.w * 0.5,
        t: dy - it.h * 0.5,
        b: dy + it.h * 0.5,
      });

      ctx.font = `700 ${it.fontSize}px "IBM Plex Mono", "JetBrains Mono", ui-monospace, monospace`;
      const baseAlpha = it.t < 0.35 ? it.t / 0.35 : 1;
      ctx.globalAlpha = it.isSecondary ? baseAlpha * 0.86 : baseAlpha;
      ctx.lineWidth = it.strokeW;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(12, 14, 15, 0.90)';
      ctx.strokeText(it.txt, dx, dy);
      ctx.fillStyle = it.color;
      ctx.fillText(it.txt, dx, dy);
    }
    ctx.restore();
  }

  // ---- Screen-Space Atmosphere & Tactical HUD Overlays ----

  function drawAtmosphere(state, time) {
    // Drifting golden dust / ash motes across courtyard
    const isTitle = state.mode === GAME_STATES.TITLE;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (let i = 0; i < dustMotes.length; i++) {
      const m = dustMotes[i];
      const x = ((m.x + time * m.vx) % 1) * viewW;
      const y = ((m.y + time * m.vy + Math.sin(time * 0.8 + m.phase) * 0.012 + 1) % 1) * viewH;
      const twinkle = 0.6 + 0.4 * Math.sin(time * 1.9 + m.phase);
      const alpha = m.alpha * twinkle * (isTitle ? 1.45 : 0.72);
      ctx.fillStyle = m.warm
        ? `rgba(232, 178, 96, ${alpha.toFixed(3)})`
        : `rgba(205, 202, 190, ${(alpha * 0.75).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, m.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle NW warm foundry sunlight wash
    const sun = ctx.createRadialGradient(0, 0, 20, 0, 0, Math.max(viewW, viewH) * 0.72);
    sun.addColorStop(0, 'rgba(232, 168, 84, 0.08)');
    sun.addColorStop(0.55, 'rgba(232, 168, 84, 0.015)');
    sun.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, viewW, viewH);

    // Subtle focal vignette
    const vig = ctx.createRadialGradient(
      viewW * 0.5, viewH * 0.5, Math.min(viewW, viewH) * 0.34,
      viewW * 0.5, viewH * 0.5, Math.max(viewW, viewH) * 0.78
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, isTitle ? 'rgba(10, 12, 13, 0.58)' : 'rgba(10, 12, 13, 0.40)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, viewW, viewH);

    // Low-HP peripheral crimson vignette
    const player = state.player;
    if (player && state.mode !== GAME_STATES.TITLE) {
      const hpRatio = player.maxHp > 0 ? clamp(player.hp / player.maxHp, 0, 1) : 1;
      if (hpRatio < 0.35) {
        const urgency = (0.35 - hpRatio) / 0.35;
        const pulse = 0.72 + 0.28 * Math.sin(time * (4.5 + urgency * 5));
        const a = (0.28 + urgency * 0.36) * pulse;
        const lowGrad = ctx.createRadialGradient(
          viewW * 0.5, viewH * 0.5, Math.min(viewW, viewH) * 0.24,
          viewW * 0.5, viewH * 0.5, Math.max(viewW, viewH) * 0.68
        );
        lowGrad.addColorStop(0, 'rgba(176, 26, 20, 0)');
        lowGrad.addColorStop(0.58, `rgba(182, 28, 20, ${(a * 0.34).toFixed(3)})`);
        lowGrad.addColorStop(1, `rgba(216, 36, 26, ${a.toFixed(3)})`);
        ctx.fillStyle = lowGrad;
        ctx.fillRect(0, 0, viewW, viewH);

        // Subtle crisp danger frame tint hugging the viewport border
        ctx.strokeStyle = `rgba(224, 52, 38, ${(a * 0.52).toFixed(3)})`;
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, viewW - 4, viewH - 4);
      }

      // Brief white-amber hit flash when player takes damage
      if ((player.hurtFlash || 0) > 0) {
        const fa = clamp(player.hurtFlash * 2.2, 0, 0.28);
        ctx.fillStyle = `rgba(255, 196, 148, ${fa.toFixed(3)})`;
        ctx.fillRect(0, 0, viewW, viewH);
      }
    }

    ctx.restore();
  }

  function drawSpawnerBeacons(state, camX, camY, time) {
    const enemies = state.enemies;
    if (!enemies || !enemies.length) return;

    const compact = viewW <= 660;
    const mmSize = compact ? 96 : MINIMAP_SIZE;
    const mmRight = compact ? 12 : 16;
    const mmBottom = compact ? 82 : 16;
    const mmLeft = viewW - mmSize - mmRight - 18;
    const mmTop = viewH - mmSize - mmBottom - 18;

    const padL = 30;
    const padR = 30;
    const padT = compact ? 64 : 74; // clear top HUD wave/score bars
    const padB = compact ? 84 : 82; // clear bottom HUD dock
    const cx = viewW * 0.5;
    const cy = viewH * 0.5;
    const minX = padL;
    const maxX = viewW - padR;
    const minY = padT;
    const maxY = viewH - padB;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if ((e.type || e.typeId) !== 'spawner') continue;
      if (e.orphaned || (e.hp !== undefined && e.hp <= 0)) continue;

      const sx = e.x - camX;
      const sy = e.y - camY;
      // Skip spawners already visible inside camera viewport
      if (sx >= 12 && sx <= viewW - 12 && sy >= 12 && sy <= viewH - 12) continue;

      const dx = sx - cx;
      const dy = sy - cy;
      const angle = Math.atan2(dy, dx);
      const tX = dx > 0.001 ? (maxX - cx) / dx : (dx < -0.001 ? (minX - cx) / dx : Infinity);
      const tY = dy > 0.001 ? (maxY - cy) / dy : (dy < -0.001 ? (minY - cy) / dy : Infinity);
      const s = Math.min(tX, tY);
      let bx = clamp(cx + dx * s, minX, maxX);
      let by = clamp(cy + dy * s, minY, maxY);

      // Keep clear of the bottom-right minimap box
      if (bx > mmLeft && by > mmTop) {
        if (Math.abs(bx - mmLeft) < Math.abs(by - mmTop)) {
          bx = Math.max(minX, mmLeft);
        } else {
          by = Math.max(minY, mmTop);
        }
      }

      const pulse = 0.72 + 0.28 * Math.sin(time * 6.5 + (e.id || i));
      const sz = compact ? 10 : 12;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.translate(bx, by);
      ctx.rotate(angle);

      // Soft pulsing amber halo behind beacon
      const hg = ctx.createRadialGradient(0, 0, 2, 0, 0, sz * 1.9);
      hg.addColorStop(0, `rgba(240, 138, 75, ${(0.42 * pulse).toFixed(3)})`);
      hg.addColorStop(1, 'rgba(240, 138, 75, 0)');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(0, 0, sz * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // Directional chevron arrow pointing straight toward off-screen Brood Hive
      ctx.fillStyle = `rgba(240, 138, 75, ${(0.88 * pulse).toFixed(3)})`;
      ctx.strokeStyle = 'rgba(14, 12, 11, 0.92)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sz + 3, 0);
      ctx.lineTo(-sz * 0.45, -sz * 0.76);
      ctx.lineTo(-sz * 0.1, 0);
      ctx.lineTo(-sz * 0.45, sz * 0.76);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tiny hollow hive diamond nested just behind the chevron
      const dx0 = -sz * 0.92;
      const dr = compact ? 4.2 : 4.8;
      ctx.fillStyle = '#2e1d18';
      ctx.strokeStyle = '#f08a4b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(dx0, -dr);
      ctx.lineTo(dx0 + dr, 0);
      ctx.lineTo(dx0, dr);
      ctx.lineTo(dx0 - dr, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = C.ivory;
      ctx.beginPath();
      ctx.arc(dx0, 0, 1.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawMinimap(state, camX, camY, time = 0) {
    const map = state.map;
    if (!map) return;
    ensureMinimapCache(map);

    const compact = viewW <= 660;
    const size = compact ? 96 : MINIMAP_SIZE;
    const rightPad = compact ? 12 : 16;
    const bottomPad = compact ? 82 : 16;
    const x0 = viewW - size - rightPad;
    const y0 = viewH - size - bottomPad;
    const ch = compact ? 6 : 8; // chamfer cut

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 0.86;

    // Chamfered basalt bezel backing
    ctx.beginPath();
    ctx.moveTo(x0 + ch, y0);
    ctx.lineTo(x0 + size, y0);
    ctx.lineTo(x0 + size, y0 + size - ch);
    ctx.lineTo(x0 + size - ch, y0 + size);
    ctx.lineTo(x0, y0 + size);
    ctx.lineTo(x0, y0 + ch);
    ctx.closePath();
    ctx.fillStyle = '#191d1e';
    ctx.fill();

    // Clip to inner map frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 3, y0 + 3, size - 6, size - 6);
    ctx.clip();

    const innerX = x0 + 3;
    const innerY = y0 + 3;
    const innerW = size - 6;
    const innerH = size - 6;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(minimapCanvas, innerX, innerY, innerW, innerH);
    ctx.imageSmoothingEnabled = true;

    const sx = innerW / map.width;
    const sy = innerH / map.height;

    // Faint camera viewport rectangle
    ctx.strokeStyle = 'rgba(235, 230, 216, 0.34)';
    ctx.lineWidth = 1;
    ctx.strokeRect(innerX + camX * sx, innerY + camY * sy, viewW * sx, viewH * sy);

    // Spawner-ONLY hive markers (ZERO dots for any other enemy or minion!)
    const enemies = state.enemies;
    if (enemies) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if ((e.type || e.typeId) !== 'spawner') continue;
        if (e.orphaned || (e.hp !== undefined && e.hp <= 0)) continue;
        const hx = innerX + e.x * sx;
        const hy = innerY + e.y * sy;
        const pulse = 0.6 + 0.4 * Math.sin(time * 6 + (e.id || i));

        // Pulsing hollow amber ring
        ctx.strokeStyle = `rgba(240, 138, 75, ${(0.5 + 0.45 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(hx, hy, (compact ? 4.2 : 5.2) + pulse * 1.6, 0, Math.PI * 2);
        ctx.stroke();

        // Crisp diamond hive glyph + ivory core
        const dr = compact ? 3.2 : 3.8;
        ctx.fillStyle = '#5a3028';
        ctx.strokeStyle = '#f08a4b';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(hx, hy - dr);
        ctx.lineTo(hx + dr, hy);
        ctx.lineTo(hx, hy + dr);
        ctx.lineTo(hx - dr, hy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = C.ivory;
        ctx.beginPath();
        ctx.arc(hx, hy, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Player ivory dot + aim direction tick
    if (state.player) {
      const px = innerX + state.player.x * sx;
      const py = innerY + state.player.y * sy;
      const accent = (CLASSES[state.player.classId] || CLASSES.laser).accent || C.amber;
      const aimLen = compact ? 6 : 7.5;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(state.player.angle || 0) * aimLen, py + Math.sin(state.player.angle || 0) * aimLen);
      ctx.stroke();

      ctx.fillStyle = '#121516';
      ctx.beginPath();
      ctx.arc(px, py, compact ? 3.2 : 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = C.ivory;
      ctx.beginPath();
      ctx.arc(px, py, compact ? 2.1 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Crisp outer 1px chamfered border + amber corner ticks
    ctx.beginPath();
    ctx.moveTo(x0 + ch, y0);
    ctx.lineTo(x0 + size, y0);
    ctx.lineTo(x0 + size, y0 + size - ch);
    ctx.lineTo(x0 + size - ch, y0 + size);
    ctx.lineTo(x0, y0 + size);
    ctx.lineTo(x0, y0 + ch);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(235, 230, 216, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const tick = compact ? 8 : 10;
    ctx.fillStyle = C.amber;
    ctx.fillRect(x0 + size - tick, y0, tick, 2);
    ctx.fillRect(x0 + size - 2, y0, 2, tick);
    ctx.fillRect(x0, y0 + size - 2, tick, 2);
    ctx.fillRect(x0, y0 + size - tick, 2, tick);

    ctx.restore();
  }

  // ---- Wave 3 VFX: Dash Afterimages, Mortar Lobs, Explosive Shockwaves ----

  function drawAfterimages(afterimages, camX, camY) {
    if (!afterimages || !afterimages.length) return;
    const minX = camX - 64;
    const maxX = camX + viewW + 64;
    const minY = camY - 64;
    const maxY = camY + viewH + 64;

    // Collect Sword ghosts newest->oldest: max 3 widely spaced (>= 52px), steep fade (kills <><><><> spine chain!)
    const swordSelected = new Map();
    let lastSX = Infinity;
    let lastSY = Infinity;
    let sCount = 0;
    for (let i = afterimages.length - 1; i >= 0; i--) {
      const a = afterimages[i];
      if (a.classId !== 'sword') continue;
      if (a.x < minX || a.x > maxX || a.y < minY || a.y > maxY) continue;
      if (sCount < 3 && (sCount === 0 || Math.hypot(a.x - lastSX, a.y - lastSY) >= 52)) {
        swordSelected.set(i, sCount);
        lastSX = a.x;
        lastSY = a.y;
        sCount += 1;
      }
    }

    for (let i = 0; i < afterimages.length; i++) {
      const a = afterimages[i];
      if (a.x < minX || a.x > maxX || a.y < minY || a.y > maxY) continue;
      const maxLife = a.maxLife || 0.22;
      const t = clamp((a.life !== undefined ? a.life : maxLife) / Math.max(0.01, maxLife), 0, 1);
      if (t <= 0) continue;

      if (a.classId === 'sword') {
        if (!swordSelected.has(i)) continue;
        const rank = swordSelected.get(i); // 0=newest, 1=mid, 2=oldest
        const rankAlpha = rank === 0 ? 0.42 : (rank === 1 ? 0.22 : 0.10);
        const alpha = rankAlpha * Math.min(1, t * 1.25);
        let lungeAng = a.angle || 0;
        for (let j = i + 1; j < afterimages.length; j++) {
          if (afterimages[j].classId !== 'sword') continue;
          const ddx = afterimages[j].x - a.x;
          const ddy = afterimages[j].y - a.y;
          if (Math.hypot(ddx, ddy) > 8) {
            lungeAng = Math.atan2(ddy, ddx);
            break;
          }
        }
        // Subtle crimson-cloak body tint + crisp gold rim stroke so blistering speed reads unmistakably!
        const cloakFill = rank === 0
          ? `rgba(176, 86, 54, ${alpha.toFixed(3)})`
          : (rank === 1
            ? `rgba(148, 72, 42, ${alpha.toFixed(3)})`
            : `rgba(104, 58, 34, ${alpha.toFixed(3)})`);
        const rimCol = rank === 0
          ? `rgba(255, 224, 134, ${(alpha * 1.25).toFixed(3)})`
          : `rgba(235, 178, 72, ${(alpha * 1.1).toFixed(3)})`;

        ctx.save();
        ctx.translate(a.x, a.y);
        ctx.rotate(lungeAng);

        // Soft rounded-shoulder hooded cloak phantom silhouette (NO sharp diamond wedge tip!)
        ctx.fillStyle = cloakFill;
        ctx.strokeStyle = rimCol;
        ctx.lineWidth = rank === 0 ? 1.5 : 1.1;
        ctx.beginPath();
        ctx.moveTo(9, -9);
        ctx.quadraticCurveTo(14, 0, 9, 9);
        ctx.quadraticCurveTo(-9, 12, -26 - rank * 4, 6);
        ctx.quadraticCurveTo(-19, 0, -26 - rank * 4, -6);
        ctx.quadraticCurveTo(-9, -12, 9, -9);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Subtle head crest curve
        ctx.fillStyle = rank === 0
          ? `rgba(252, 228, 162, ${(alpha * 0.92).toFixed(3)})`
          : rimCol;
        ctx.beginPath();
        ctx.arc(4, 0, 6.6, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
        continue;
      }

      const classDef = CLASSES[a.classId] || CLASSES.laser;
      const accent = classDef.accent || C.amber;
      const r = classDef.radius || 15;
      const shoulderH = 24;

      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.angle || 0);
      ctx.globalAlpha = t * 0.48;

      // Stylized fading silhouette ghost
      ctx.fillStyle = hexToRgba(C.ivory, 0.72);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(-5.5, -shoulderH / 2, 10, shoulderH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Faint weapon direction echo
      ctx.strokeStyle = hexToRgba(accent, 0.85);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(4, a.classId === 'blaster' ? 6 : 0);
      ctx.lineTo(r + 8, a.classId === 'blaster' ? 6 : 0);
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawLobTelegraphs(lobs, camX, camY, time) {
    if (!lobs || !lobs.length) return;
    for (let i = 0; i < lobs.length; i++) {
      const lob = lobs[i];
      const rad = lob.radius || 68;
      const tx = lob.targetX;
      const ty = lob.targetY;
      const onTarget = tx >= camX - rad - 16 && tx <= camX + viewW + rad + 16 &&
                       ty >= camY - rad - 16 && ty <= camY + viewH + rad + 16;
      const dur = Math.max(0.05, lob.duration || 1.05);
      const prog = clamp((lob.elapsed || 0) / dur, 0, 1);
      const isPlayer = lob.owner === 'player';
      const urgent = prog > 0.72;
      const pulse = urgent ? (0.72 + 0.28 * Math.sin(time * 28 + i)) : 1;

      // Ground warning target ring & expanding fill disc
      if (onTarget) {
        ctx.save();
        ctx.translate(tx, ty);

        if (isPlayer) {
          // Friendly Mortar / Cluster ivory-brass ring (unmistakably safe for player!)
          ctx.fillStyle = `rgba(235, 230, 216, ${(0.06 + prog * 0.10).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(0, 0, rad, 0, Math.PI * 2);
          ctx.fill();

          const innerR = Math.max(3, rad * prog);
          const fillGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, innerR);
          fillGrad.addColorStop(0, 'rgba(235, 230, 216, 0.08)');
          fillGrad.addColorStop(0.7, 'rgba(224, 90, 71, 0.16)');
          fillGrad.addColorStop(1, `rgba(235, 230, 216, ${(0.34 + prog * 0.26).toFixed(3)})`);
          ctx.fillStyle = fillGrad;
          ctx.beginPath();
          ctx.arc(0, 0, innerR, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = 'rgba(235, 230, 216, 0.72)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(0, 0, innerR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.rotate(time * 0.55 + (lob.id || 0));
          ctx.setLineDash([8, 6]);
          ctx.strokeStyle = urgent ? 'rgba(235, 230, 216, 0.94)' : 'rgba(235, 230, 216, 0.68)';
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          ctx.arc(0, 0, rad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.rotate(-(time * 0.55 + (lob.id || 0)));
          ctx.strokeStyle = '#e05a47';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(-7, 0); ctx.lineTo(7, 0);
          ctx.moveTo(0, -7); ctx.lineTo(0, 7);
          ctx.stroke();
        } else {
          // Enemy Slag Mortar danger ring (warning crimson-orange)
          ctx.fillStyle = `rgba(38, 14, 10, ${(0.16 + prog * 0.16).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(0, 0, rad, 0, Math.PI * 2);
          ctx.fill();

          const innerR = Math.max(3, rad * prog);
          const fillGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, innerR);
          if (urgent) {
            fillGrad.addColorStop(0, `rgba(255, 198, 96, ${(0.42 * pulse).toFixed(3)})`);
            fillGrad.addColorStop(0.65, `rgba(232, 74, 34, ${(0.32 * pulse).toFixed(3)})`);
            fillGrad.addColorStop(1, `rgba(255, 115, 56, ${(0.56 * pulse).toFixed(3)})`);
          } else {
            fillGrad.addColorStop(0, `rgba(255, 148, 66, ${(0.08 + prog * 0.18).toFixed(3)})`);
            fillGrad.addColorStop(1, `rgba(255, 102, 46, ${(0.20 + prog * 0.24).toFixed(3)})`);
          }
          ctx.fillStyle = fillGrad;
          ctx.beginPath();
          ctx.arc(0, 0, innerR, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = urgent
            ? `rgba(255, 224, 140, ${(0.92 * pulse).toFixed(3)})`
            : `rgba(255, 150, 72, ${(0.48 + prog * 0.42).toFixed(3)})`;
          ctx.lineWidth = urgent ? 2.2 : 1.5;
          ctx.beginPath();
          ctx.arc(0, 0, innerR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.rotate(time * 0.65 + (lob.id || 0));
          ctx.setLineDash([10, 7]);
          ctx.strokeStyle = urgent
            ? `rgba(255, 92, 48, ${(0.95 * pulse).toFixed(3)})`
            : 'rgba(255, 115, 56, 0.82)';
          ctx.lineWidth = urgent ? 2.6 : 2.0;
          ctx.beginPath();
          ctx.arc(0, 0, rad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.rotate(-(time * 0.65 + (lob.id || 0)));
          ctx.strokeStyle = urgent ? 'rgba(255, 240, 190, 0.92)' : 'rgba(255, 196, 128, 0.62)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(-7, 0); ctx.lineTo(7, 0);
          ctx.moveTo(0, -7); ctx.lineTo(0, 7);
          ctx.stroke();
        }

        ctx.restore();
      }

      // Ground contact shadow directly beneath the airborne shell
      const sx = lob.x;
      const sy = lob.y;
      if (sx >= camX - 40 && sx <= camX + viewW + 40 && sy >= camY - 40 && sy <= camY + viewH + 40) {
        const z = lob.z || 0;
        const heightNorm = clamp(z / 165, 0, 1);
        const shR = 11 * (1 - heightNorm * 0.52) + (1 - Math.abs(prog - 1)) * 2;
        ctx.save();
        ctx.fillStyle = `rgba(10, 12, 14, ${(0.56 - heightNorm * 0.28).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(sx, sy, shR, shR * 0.65, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawLobShells(lobs, camX, camY, time) {
    if (!lobs || !lobs.length) return;
    const minX = camX - 60;
    const maxX = camX + viewW + 60;
    const minY = camY - 180;
    const maxY = camY + viewH + 80;

    for (let i = 0; i < lobs.length; i++) {
      const lob = lobs[i];
      const z = lob.z || 0;
      const airX = lob.x;
      const airY = lob.y - z;
      if (airX < minX || airX > maxX || airY < minY || airY > maxY) continue;

      const dur = Math.max(0.05, lob.duration || 1.05);
      const prog = clamp((lob.elapsed || 0) / dur, 0, 1);
      const arcH = lob.arcHeight || 120;
      const scale = 1 + z / 260;

      ctx.save();

      const isPlayer = lob.owner === 'player';

      // Fading parabolic ember streak behind the airborne mortar shell
      if (lob.startX !== undefined && lob.targetX !== undefined) {
        const steps = 6;
        for (let k = steps; k >= 1; k--) {
          const tk = clamp(prog - k * 0.036, 0, 1);
          if (tk <= 0) continue;
          const tx = lob.startX + (lob.targetX - lob.startX) * tk;
          const ty = lob.startY + (lob.targetY - lob.startY) * tk;
          const tz = 4 * arcH * tk * (1 - tk);
          const f = 1 - k / (steps + 1);
          ctx.fillStyle = isPlayer
            ? `rgba(235, 224, 198, ${(f * 0.56).toFixed(3)})`
            : `rgba(255, ${Math.round(115 + f * 95)}, 42, ${(f * 0.56).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(tx, ty - tz, (3 + f * 5.0) * (1 + tz / 340), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Shell outer fiery halo (drawn above walls so parabolic arc is unmistakable!)
      const glowR = 19 * scale;
      const sg = ctx.createRadialGradient(airX, airY, 1, airX, airY, glowR);
      if (isPlayer) {
        sg.addColorStop(0, 'rgba(255, 250, 236, 0.94)');
        sg.addColorStop(0.4, 'rgba(224, 90, 71, 0.62)');
        sg.addColorStop(1, 'rgba(184, 52, 36, 0)');
      } else {
        sg.addColorStop(0, 'rgba(255, 240, 178, 0.92)');
        sg.addColorStop(0.38, 'rgba(255, 134, 42, 0.62)');
        sg.addColorStop(1, 'rgba(204, 62, 20, 0)');
      }
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(airX, airY, glowR, 0, Math.PI * 2);
      ctx.fill();

      // Molten slag bomb casing
      const sr = (isPlayer ? 8.2 : 7.5) * scale;
      ctx.fillStyle = isPlayer ? '#382a26' : '#30211a';
      ctx.strokeStyle = '#140f0c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(airX, airY, sr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Incandescent molten bands spinning in flight
      ctx.translate(airX, airY);
      ctx.rotate(time * 9 + (lob.id || 0));
      ctx.fillStyle = isPlayer ? '#e05a47' : '#ff8c2c';
      ctx.beginPath();
      ctx.arc(0, 0, sr * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isPlayer ? '#ebe6d8' : '#fff0b2';
      ctx.beginPath();
      ctx.arc(sr * 0.16, -sr * 0.16, sr * 0.36, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawShockwaves(shockwaves, camX, camY) {
    if (!shockwaves || !shockwaves.length) return;
    for (let i = 0; i < shockwaves.length; i++) {
      const sw = shockwaves[i];
      const maxR = sw.maxRadius || sw.radius || 64;
      if (sw.x < camX - maxR - 24 || sw.x > camX + viewW + maxR + 24 ||
          sw.y < camY - maxR - 24 || sw.y > camY + viewH + maxR + 24) {
        continue;
      }
      const maxLife = Math.max(0.01, sw.maxLife || 0.28);
      const t = clamp((sw.life !== undefined ? sw.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;
      const prog = 1 - t;
      const ease = 1 - Math.pow(1 - prog, 2.2);
      const currR = Math.max(4, sw.radius !== undefined ? sw.radius : maxR * ease);
      const kind = sw.kind || 'blaster';
      const isMortar = kind === 'mortar';
      const isPlayerMortar = kind === 'player_mortar';
      const isRepulse = kind === 'repulse';
      const isSwordBuff = kind === 'sword_buff';
      const isCryoSnap = kind === 'cryo_snap';
      const isCryoShatter = kind === 'cryo_shatter';
      const isStorm = kind === 'storm_hit' || kind === 'tesla_storm';
      const isTeslaZap = kind === 'tesla_zap';
      const isMine = kind === 'mine' || kind === 'scrap';

      ctx.save();
      ctx.translate(sw.x, sw.y);

      if (isSwordBuff) {
        // Crisp expanding golden-amber Sword Overdrive activation shockwave ring
        const washGrad = ctx.createRadialGradient(0, 0, Math.max(1, currR * 0.35), 0, 0, Math.max(4, currR));
        washGrad.addColorStop(0, 'rgba(240, 185, 68, 0)');
        washGrad.addColorStop(0.72, `rgba(245, 194, 76, ${(t * 0.22).toFixed(3)})`);
        washGrad.addColorStop(1, `rgba(255, 246, 204, ${(t * 0.42).toFixed(3)})`);
        ctx.fillStyle = washGrad;
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(232, 156, 58, ${(t * 0.62).toFixed(3)})`;
        ctx.lineWidth = Math.max(2, 13 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 232, 142, ${(t * 0.94).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.6, 5 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 252, 232, ${(t * 0.98).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.2 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR + 1.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(240, 198, 92, ${(t * 0.56).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.0 * t);
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.72, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // 8 outward golden wind-flare ticks
        const flareR = currR + 4;
        const flareLen = 9 + t * 11;
        ctx.strokeStyle = `rgba(255, 248, 212, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.3, 2.4 * t);
        ctx.lineCap = 'round';
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 + prog * 0.35;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (flareR - flareLen * 0.35), Math.sin(a) * (flareR - flareLen * 0.35));
          ctx.lineTo(Math.cos(a) * (flareR + flareLen * 0.65), Math.sin(a) * (flareR + flareLen * 0.65));
          ctx.stroke();
        }
      } else if (isRepulse) {
        // Vivid cyan-white pressurized force wave with 8 outward directional chevron arcs
        const washGrad = ctx.createRadialGradient(0, 0, Math.max(1, currR * 0.45), 0, 0, Math.max(4, currR));
        washGrad.addColorStop(0, 'rgba(36, 166, 194, 0)');
        washGrad.addColorStop(0.75, `rgba(92, 226, 245, ${(t * 0.20).toFixed(3)})`);
        washGrad.addColorStop(1, `rgba(220, 254, 255, ${(t * 0.44).toFixed(3)})`);
        ctx.fillStyle = washGrad;
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(36, 166, 194, ${(t * 0.56).toFixed(3)})`;
        ctx.lineWidth = Math.max(2, 16 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(107, 232, 245, ${(t * 0.94).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.6, 5.5 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(244, 255, 255, ${(t * 0.98).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.4 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR + 2, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(107, 232, 245, ${(t * 0.45).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.0 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.72, 0, Math.PI * 2);
        ctx.stroke();

        const chevR = currR + 5;
        const chevSpan = 10 + t * 8;
        ctx.strokeStyle = `rgba(235, 254, 255, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.4, 2.6 * t);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 + prog * 0.28;
          ctx.save();
          ctx.rotate(a);
          ctx.beginPath();
          ctx.moveTo(chevR - chevSpan * 0.55, -chevSpan * 0.6);
          ctx.lineTo(chevR + chevSpan * 0.35, 0);
          ctx.lineTo(chevR - chevSpan * 0.55, chevSpan * 0.6);
          ctx.stroke();
          ctx.restore();
        }
      } else if (isCryoSnap) {
        // 340px translucent cyan direct-damage Shatter pulse sweep + crisp leading frost edge
        const sweepGrad = ctx.createRadialGradient(0, 0, Math.max(1, currR * 0.42), 0, 0, Math.max(4, currR));
        sweepGrad.addColorStop(0, 'rgba(116, 192, 240, 0)');
        sweepGrad.addColorStop(0.76, `rgba(116, 192, 240, ${(t * 0.14).toFixed(3)})`);
        sweepGrad.addColorStop(1, `rgba(218, 246, 255, ${(t * 0.36).toFixed(3)})`);
        ctx.fillStyle = sweepGrad;
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.fill();

        // Subtle outer reach indicator at full maxR (~340px)
        if (t > 0.25) {
          ctx.strokeStyle = `rgba(148, 212, 248, ${((t - 0.25) * 0.34).toFixed(3)})`;
          ctx.lineWidth = 1.4;
          ctx.setLineDash([12, 10]);
          ctx.beginPath();
          ctx.arc(0, 0, maxR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Crisp 12-faceted crystalline sonic leading rim
        const spikes = 12;
        ctx.strokeStyle = `rgba(126, 192, 240, ${(t * 0.88).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.6, 7.5 * t);
        ctx.beginPath();
        for (let k = 0; k <= spikes * 2; k++) {
          const a = (k / (spikes * 2)) * Math.PI * 2 + prog * 0.12;
          const rr = k % 2 === 0 ? currR * 1.03 : currR * 0.96;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();

        ctx.strokeStyle = `rgba(234, 250, 255, ${(t * 0.96).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.2, 2.8 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(190, 232, 255, ${(t * 0.56).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.9, 1.8 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.78, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isCryoShatter) {
        // Crisp crystalline snap flash on visible detonated enemies
        if (prog < 0.48) {
          const fa = (1 - prog / 0.48) * 0.42;
          const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, Math.max(8, currR * 0.88));
          fg.addColorStop(0, `rgba(242, 252, 255, ${fa.toFixed(3)})`);
          fg.addColorStop(0.55, `rgba(132, 204, 248, ${(fa * 0.58).toFixed(3)})`);
          fg.addColorStop(1, 'rgba(98, 174, 232, 0)');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(0, 0, Math.max(8, currR * 0.88), 0, Math.PI * 2);
          ctx.fill();
        }
        const spikes = 6;
        ctx.strokeStyle = `rgba(126, 184, 232, ${(t * 0.88).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.3, 4.4 * t);
        ctx.beginPath();
        for (let k = 0; k <= spikes * 2; k++) {
          const a = (k / (spikes * 2)) * Math.PI * 2 + prog * 0.22;
          const rr = k % 2 === 0 ? currR * 1.08 : currR * 0.84;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();

        // Crisp radiating frost needle ticks
        ctx.strokeStyle = `rgba(238, 251, 255, ${(t * 0.94).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.9, 1.8 * t);
        ctx.lineCap = 'round';
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + prog * 0.16;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (currR * 0.62), Math.sin(a) * (currR * 0.62));
          ctx.lineTo(Math.cos(a) * (currR * 1.18), Math.sin(a) * (currR * 1.18));
          ctx.stroke();
        }

        ctx.strokeStyle = `rgba(238, 252, 255, ${(t * 0.96).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.0 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.78, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isTeslaZap) {
        // Seed-varied organic EMP shockwave disc & broken ionized arcs (uses sw.seed if provided)
        const seed = sw.seed !== undefined
          ? (sw.seed >>> 0)
          : hash2(Math.round(sw.x), Math.round(sw.y), Math.round(maxR) + i * 31);
        const h1 = hash2(seed, 1, 0x7a21);
        const h2 = hash2(seed, 2, 0x4b93);
        const opacityScale = 0.72 + ((h1 & 255) / 255) * 0.44;
        const rPulse = 0.88 + ((h2 & 255) / 255) * 0.22;
        const ringR = Math.max(4, currR * rPulse);

        // Soft inner ionized flash burst
        if (prog < 0.58) {
          const fa = (1 - prog / 0.58) * 0.34 * opacityScale;
          const fGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, ringR * 0.72);
          fGrad.addColorStop(0, `rgba(244, 255, 208, ${fa.toFixed(3)})`);
          fGrad.addColorStop(0.55, `rgba(166, 204, 69, ${(fa * 0.45).toFixed(3)})`);
          fGrad.addColorStop(1, 'rgba(166, 204, 69, 0)');
          ctx.fillStyle = fGrad;
          ctx.beginPath();
          ctx.arc(0, 0, ringR * 0.72, 0, Math.PI * 2);
          ctx.fill();
        }

        // Translucent EMP floor field out to full maxR
        const discGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, maxR);
        discGrad.addColorStop(0, `rgba(166, 204, 69, ${(0.18 * t * opacityScale).toFixed(3)})`);
        discGrad.addColorStop(0.65, `rgba(166, 204, 69, ${(0.07 * t * opacityScale).toFixed(3)})`);
        discGrad.addColorStop(1, 'rgba(109, 145, 34, 0)');
        ctx.fillStyle = discGrad;
        ctx.beginPath();
        ctx.arc(0, 0, maxR, 0, Math.PI * 2);
        ctx.fill();

        // Subtle broken plasma ring wash (varied per seed so rings never look cookie-cutter!)
        ctx.lineCap = 'round';
        const arcCount = 2 + (seed & 1);
        const rotBase = ((seed >>> 4) & 255) * 0.025 + prog * (1.1 + ((h1 >>> 8) & 15) * 0.06);
        for (let k = 0; k < arcCount; k++) {
          const ah = hash2(seed, k + 10, 0x33c1);
          const aStart = rotBase + (k / arcCount) * Math.PI * 2 + (((ah & 31) / 31) - 0.5) * 0.55;
          const aSpan = 0.68 + ((ah >>> 5) & 31) / 31 * 0.82;
          const radVar = ringR * (0.90 + ((ah >>> 10) & 15) / 15 * 0.16);
          ctx.strokeStyle = `rgba(166, 204, 69, ${(0.32 * t * opacityScale).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, (4.2 + (k & 1) * 1.4) * t);
          ctx.beginPath();
          ctx.arc(0, 0, radVar, aStart, aStart + aSpan);
          ctx.stroke();

          ctx.strokeStyle = `rgba(244, 255, 208, ${(0.88 * t * opacityScale).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, 1.65 * t);
          ctx.beginPath();
          ctx.arc(0, 0, radVar, aStart + 0.08, aStart + aSpan - 0.06);
          ctx.stroke();
        }

        // 3–5 deterministic hash-jittered radial micro-lightning tendrils from varied rim points
        const tendrilCount = 3 + ((h2 >>> 8) % 3);
        ctx.lineJoin = 'round';
        for (let k = 0; k < tendrilCount; k++) {
          const th = hash2(seed, k, 0x91e7);
          const baseA = ((k + ((th & 255) / 255) * 0.78) / tendrilCount) * Math.PI * 2 + prog * 0.35;
          const rStart = ringR * (0.78 + ((th >>> 14) & 7) * 0.025);
          const rEnd = Math.min(maxR * 1.12, ringR * (1.10 + ((th >>> 8) & 15) * 0.018));
          const steps = 3;
          const perpX = -Math.sin(baseA);
          const perpY = Math.cos(baseA);
          const cosA = Math.cos(baseA);
          const sinA = Math.sin(baseA);
          const pts = [];
          for (let s = 0; s <= steps; s++) {
            const f = s / steps;
            const rr = rStart + (rEnd - rStart) * f;
            const jitter = (s === 0 || s === steps)
              ? 0
              : ((((th >>> (s * 4)) & 15) / 15) - 0.5) * 11.0;
            pts.push({ x: cosA * rr + perpX * jitter, y: sinA * rr + perpY * jitter });
          }
          ctx.strokeStyle = `rgba(166, 204, 69, ${(0.68 * t * opacityScale).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.1, 2.0 * t);
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.stroke();

          ctx.strokeStyle = `rgba(238, 252, 184, ${(0.92 * t * opacityScale).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.7, 0.95 * t);
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.stroke();
        }
      } else if (isStorm) {
        // Dramatic Tesla Storm Call EMP blast disc (maxR ~112px), crackling ring, ionized flash & 5-6 ground tendrils
        const seed = sw.seed !== undefined
          ? (sw.seed >>> 0)
          : hash2(Math.round(sw.x), Math.round(sw.y), Math.round(maxR) + i * 47);

        // 1) Crisp translucent lime-ivory EMP blast floor disc out to full maxR
        const discGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, maxR);
        discGrad.addColorStop(0, `rgba(236, 255, 188, ${(0.34 * t).toFixed(3)})`);
        discGrad.addColorStop(0.45, `rgba(166, 204, 69, ${(0.22 * t).toFixed(3)})`);
        discGrad.addColorStop(0.84, `rgba(166, 204, 69, ${(0.12 * t).toFixed(3)})`);
        discGrad.addColorStop(1, 'rgba(130, 174, 42, 0)');
        ctx.fillStyle = discGrad;
        ctx.beginPath();
        ctx.arc(0, 0, maxR, 0, Math.PI * 2);
        ctx.fill();

        // Subtle crisp perimeter boundary ring out at maxR
        ctx.strokeStyle = `rgba(196, 232, 92, ${(t * 0.42).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, maxR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // 2) Bright ionized center flash on strike
        if (prog < 0.56) {
          const fa = (1 - prog / 0.56);
          const fGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, maxR * 0.52);
          fGrad.addColorStop(0, `rgba(255, 255, 240, ${(fa * 0.78).toFixed(3)})`);
          fGrad.addColorStop(0.42, `rgba(218, 252, 130, ${(fa * 0.44).toFixed(3)})`);
          fGrad.addColorStop(1, 'rgba(166, 204, 69, 0)');
          ctx.fillStyle = fGrad;
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 0.52, 0, Math.PI * 2);
          ctx.fill();

          const spike = fa * Math.min(34, maxR * 0.34);
          ctx.strokeStyle = `rgba(252, 255, 232, ${(fa * 0.96).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, 2.8 * fa);
          ctx.beginPath();
          ctx.moveTo(-spike, 0); ctx.lineTo(spike, 0);
          ctx.moveTo(0, -spike * 0.85); ctx.lineTo(0, spike * 0.85);
          ctx.stroke();
        }

        // 3) Expanding crackling outer shockwave ring + razor white-lime rim + echo ring
        ctx.lineJoin = 'round';
        const segs = 20;
        ctx.strokeStyle = `rgba(166, 204, 69, ${(t * 0.88).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.8, 7.5 * t);
        ctx.beginPath();
        for (let k = 0; k <= segs; k++) {
          const a = (k / segs) * Math.PI * 2;
          const jh = hash2(seed, k % segs, 0x5d11);
          const jitter = (((jh & 15) / 15) - 0.5) * (8 * t + 2);
          const rr = Math.max(6, currR + jitter);
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();

        ctx.strokeStyle = `rgba(244, 255, 208, ${(t * 0.96).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.1, 2.5 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(210, 244, 118, ${(t * 0.62).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.9, 1.8 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.70, 0, Math.PI * 2);
        ctx.stroke();

        // 4) 5–6 radial ground-discharge lightning tendrils radiating out across blast disc
        const tendrilCount = 5 + (seed & 1);
        ctx.lineCap = 'round';
        for (let k = 0; k < tendrilCount; k++) {
          const th = hash2(seed, k, 0x7c39);
          const baseA = ((k + (((th & 255) / 255) - 0.5) * 0.34) / tendrilCount) * Math.PI * 2 + prog * 0.14;
          const rStart = Math.max(8, currR * 0.18);
          const rEnd = Math.max(rStart + 18, Math.min(maxR * 1.04, currR * (0.94 + ((th >>> 8) & 7) * 0.024)));
          const steps = 4;
          const cosA = Math.cos(baseA);
          const sinA = Math.sin(baseA);
          const perpX = -sinA;
          const perpY = cosA;
          const pts = [];
          for (let s = 0; s <= steps; s++) {
            const f = s / steps;
            const rr = rStart + (rEnd - rStart) * f;
            const jit = (s === 0 || s === steps)
              ? 0
              : ((((th >>> (s * 4)) & 15) / 15) - 0.5) * 14.0;
            pts.push({ x: cosA * rr + perpX * jit, y: sinA * rr + perpY * jit });
          }
          ctx.strokeStyle = `rgba(166, 204, 69, ${(0.76 * t).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, 2.8 * t);
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.stroke();

          ctx.strokeStyle = `rgba(246, 255, 214, ${(0.96 * t).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, 1.2 * t);
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.stroke();
        }
      } else if (isMine) {
        // Engineer verdigris-brass mine / scrap blast ring
        const col = kind === 'scrap' ? '232, 168, 72' : '69, 196, 150';
        if (prog < 0.34) {
          const flashA = (1 - prog / 0.34) * 0.48;
          const fg = ctx.createRadialGradient(0, 0, 2, 0, 0, maxR * 0.86);
          fg.addColorStop(0, `rgba(235, 255, 246, ${flashA.toFixed(3)})`);
          fg.addColorStop(0.55, `rgba(${col}, ${(flashA * 0.65).toFixed(3)})`);
          fg.addColorStop(1, `rgba(${col}, 0)`);
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 0.86, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = `rgba(${col}, ${(t * 0.94).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, 7 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(235, 252, 240, ${(t * 0.88).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.4 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.76, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isPlayerMortar) {
        // Friendly player Mortar / Cluster burst ring (ivory-brass & forge-crimson)
        if (prog < 0.36) {
          const flashA = (1 - prog / 0.36) * 0.56;
          const fg = ctx.createRadialGradient(0, 0, 2, 0, 0, maxR * 0.92);
          fg.addColorStop(0, `rgba(255, 250, 236, ${flashA.toFixed(3)})`);
          fg.addColorStop(0.5, `rgba(224, 90, 71, ${(flashA * 0.72).toFixed(3)})`);
          fg.addColorStop(1, 'rgba(180, 48, 32, 0)');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 0.92, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = `rgba(224, 90, 71, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, 8 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(235, 230, 216, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 3.2 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.78, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isMortar) {
        // Heavy crimson-orange double artillery blast ring
        if (prog < 0.36) {
          const flashA = (1 - prog / 0.36) * 0.56;
          const fg = ctx.createRadialGradient(0, 0, 2, 0, 0, maxR * 0.92);
          fg.addColorStop(0, `rgba(255, 240, 180, ${flashA.toFixed(3)})`);
          fg.addColorStop(0.5, `rgba(255, 114, 38, ${(flashA * 0.72).toFixed(3)})`);
          fg.addColorStop(1, 'rgba(182, 38, 18, 0)');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 0.92, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = `rgba(255, 102, 42, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, 8.5 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 232, 162, ${(t * 0.85).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 3.6 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.74, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Crisp Blaster / generic burst ring (ivory-amber)
        if (prog < 0.32) {
          const flashA = (1 - prog / 0.32) * 0.48;
          const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, maxR * 0.82);
          fg.addColorStop(0, `rgba(255, 248, 214, ${flashA.toFixed(3)})`);
          fg.addColorStop(0.55, `rgba(242, 159, 61, ${(flashA * 0.62).toFixed(3)})`);
          fg.addColorStop(1, 'rgba(201, 93, 34, 0)');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 0.82, 0, Math.PI * 2);
          ctx.fill();

          // Quick 4-point cross flash at impact origin
          const spike = (1 - prog / 0.32) * (maxR * 0.46);
          ctx.strokeStyle = `rgba(255, 248, 224, ${(flashA * 1.4).toFixed(3)})`;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(-spike, 0); ctx.lineTo(spike, 0);
          ctx.moveTo(0, -spike); ctx.lineTo(0, spike);
          ctx.stroke();
        }
        ctx.strokeStyle = `rgba(255, 200, 108, ${(t * 0.9).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.2, 5.5 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 246, 214, ${(t * 0.72).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 2.2 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.92, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  function drawPhaseTrails(phaseTrails, map, camX, camY, time) {
    if (!phaseTrails || !phaseTrails.length) return;
    const ts = (map && map.tileSize) || TILE_SIZE;
    const hasGrid = Boolean(map && map.grid);

    // Group consecutive trail segments into unified dash chains so each dash draws ONE sweeping crescent slash!
    const chains = [];
    for (let i = 0; i < phaseTrails.length; i++) {
      const tr = phaseTrails[i];
      const maxLife = Math.max(0.01, tr.maxLife || 0.34);
      const t = clamp((tr.life !== undefined ? tr.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;
      const lastChain = chains.length ? chains[chains.length - 1] : null;
      const prev = lastChain ? lastChain.segs[lastChain.segs.length - 1] : null;
      const segDx = tr.x1 - tr.x0;
      const segDy = tr.y1 - tr.y0;
      const segLen = Math.hypot(segDx, segDy);
      if (prev && Math.hypot(tr.x0 - prev.x1, tr.y0 - prev.y1) <= 46 && (tr.width || 40) === (prev.width || 40)) {
        lastChain.segs.push(tr);
        lastChain.head = tr;
        lastChain.tHead = Math.max(lastChain.tHead, t);
        if (tr.buffed || tr.overdrive) lastChain.buffed = true;
        lastChain.totalLen += segLen;
      } else {
        chains.push({
          segs: [tr],
          tail: tr,
          head: tr,
          tHead: t,
          width: Math.max(12, tr.width || 40),
          buffed: Boolean(tr.buffed || tr.overdrive),
          totalLen: segLen,
          seedIdx: i,
        });
      }
    }

    for (let ci = 0; ci < chains.length; ci++) {
      const ch = chains[ci];
      const halfW = ch.width * 0.5;
      const isWide = halfW > 28;
      const sx = ch.tail.x0;
      const sy = ch.tail.y0;
      const hx = ch.head.x1;
      const hy = ch.head.y1;
      const pad = Math.max(72, halfW + 96);

      // Strict viewport AABB cull across the full dash chain (100% blind off-screen!)
      const minCX = Math.min(sx, hx) - pad;
      const maxCX = Math.max(sx, hx) + pad;
      const minCY = Math.min(sy, hy) - pad;
      const maxCY = Math.max(sy, hy) + pad;
      if (maxCX < camX || minCX > camX + viewW || maxCY < camY || minCY > camY + viewH) continue;

      const t = ch.tHead;
      const dx = hx - sx;
      const dy = hy - sy;
      let chainLen = Math.hypot(dx, dy);
      if (chainLen < 1) {
        chainLen = 1;
      }
      const nx = chainLen > 1 ? dx / chainLen : 1;
      const ny = chainLen > 1 ? dy / chainLen : 0;
      const angle = Math.atan2(ny, nx);
      const isBuffed = ch.buffed;
      const chainSeed = hash2(Math.round(sx), Math.round(sy), Math.round(ch.width) + ci * 13);

      // Legacy narrow fallback (~40px)
      if (!isWide) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = hexToRgba(C.swordBlade, t * 0.36);
        ctx.lineWidth = Math.max(3, ch.width * 0.8 * t);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255, 250, 232, ${(t * 0.96).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.4, 4.8 * t);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Lifecycle curves: fierce wide sweep at launch, swift razor dissolution during post-dash fade
      const launchProg = clamp(chainLen / 72, 0, 1);
      const flareW = 0.74 + 0.26 * (1 - Math.pow(1 - launchProg, 2.2));
      const spanY = halfW * flareW;
      const activeFade = t > 0.68 ? 1.0 : clamp(t / 0.68, 0, 1);
      // Both body AND white leading edge dissolve smoothly post-dash so aftermath never leaves a stiff white ')' bracket!
      const bodyLife = clamp((t - 0.14) / 0.86, 0, 1);
      const bladeBodyAlpha = Math.pow(bodyLife, 1.30);
      const edgeAlpha = clamp(Math.pow(bodyLife, 1.24) * 1.02, 0, 1);
      const fadeAlpha = clamp(Math.pow(t, 0.88), 0, 1);
      const wakeLen = Math.min(240, Math.max(48, chainLen + 10));
      const asymSign = (chainSeed & 1) === 0 ? 1 : -1;
      const asym = asymSign * 0.09;
      const noseFwd = 28 + 8 * launchProg + (isBuffed ? 4 : 0);
      // Smooth wide-swept samurai moon covering full ~223px width with fuller asymmetric katana ribbon
      const hornSweep = (52 + 14 * flareW + (isBuffed ? 7 : 0)) * (0.86 + 0.14 * activeFade);
      const bladeThick = (isBuffed ? 44 : 37) * (0.24 + 0.76 * Math.pow(activeFade, 0.86));
      const edgeThick = (isBuffed ? 5.6 : 4.6) * (0.32 + 0.68 * activeFade);
      const haloThick = (isBuffed ? 12 : 9) * (0.35 + 0.65 * activeFade);

      // Exact osculating circle center behind the crescent so radial gradients follow the curved blade to BOTH needle horns!
      const arcR = (spanY * spanY + hornSweep * hornSweep) / Math.max(20, 2 * hornSweep);
      const arcCX = noseFwd - arcR;

      // Build smooth asymmetric curved crescent geometry in local lunge space (+x forward, y lateral)
      const steps = 40;
      const outerPts = [];
      const innerPts = [];
      const edgeInPts = [];
      const haloOutPts = [];
      const haloInPts = [];
      const harmOutPts = [];
      const harmInPts = [];
      const shadowOutPts = [];
      const shadowInPts = [];
      for (let k = 0; k <= steps; k++) {
        const u = -1 + (2 * k) / steps;
        const au = Math.abs(u);
        const y = u * spanY;
        const skew = asym * u * 19;
        const ox = noseFwd - hornSweep * Math.pow(au, 2.0) + skew;
        const taper = Math.pow(Math.max(0, 1 - u * u), 0.72);
        const thickBias = 1 + asymSign * u * 0.22;
        const th = bladeThick * taper * thickBias;
        const edgeW = edgeThick * Math.pow(Math.max(0, 1 - u * u), 0.58);
        const haloT = haloThick * Math.pow(Math.max(0, 1 - u * u), 0.68);
        const harmW = (isBuffed ? 4.2 : 2.8) * Math.pow(Math.max(0, 1 - u * u), 0.82);
        const harmMid = ox - th * 0.34;
        outerPts.push({ x: ox, y });
        innerPts.push({ x: ox - th, y });
        edgeInPts.push({ x: ox - edgeW, y });
        haloOutPts.push({ x: ox + haloT * 0.42, y });
        haloInPts.push({ x: ox - haloT * 0.78, y });
        harmOutPts.push({ x: harmMid + harmW * 0.5, y });
        harmInPts.push({ x: harmMid - harmW * 0.5, y });
        shadowOutPts.push({ x: ox - 1.5, y });
        shadowInPts.push({ x: ox - th - (7 + 7 * activeFade) * taper, y });
      }

      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(angle);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // 1) Balanced soft arc-hugging slipstream wash trailing behind BOTH wings (never pinches into a cone spoke!)
      if (bladeBodyAlpha > 0.02) {
        const mistGrad = ctx.createRadialGradient(
          arcCX, 0, Math.max(4, arcR - bladeThick * 2.55),
          arcCX, 0, arcR + 2
        );
        mistGrad.addColorStop(0, 'rgba(232, 152, 48, 0)');
        mistGrad.addColorStop(0.56, isBuffed
          ? `rgba(255, 168, 42, ${(bladeBodyAlpha * 0.09).toFixed(3)})`
          : `rgba(218, 146, 48, ${(bladeBodyAlpha * 0.065).toFixed(3)})`);
        mistGrad.addColorStop(1, isBuffed
          ? `rgba(255, 224, 128, ${(bladeBodyAlpha * 0.16).toFixed(3)})`
          : `rgba(240, 200, 108, ${(bladeBodyAlpha * 0.11).toFixed(3)})`);
        ctx.fillStyle = mistGrad;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const p = outerPts[k];
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        for (let k = steps; k >= 0; k--) {
          const u = -1 + (2 * k) / steps;
          const taper = Math.pow(Math.max(0, 1 - u * u), 0.72);
          ctx.lineTo(outerPts[k].x - (bladeThick + 46) * taper, outerPts[k].y);
        }
        ctx.closePath();
        ctx.fill();
      }

      // 2) Balanced arc-swept curved wind-shear ribbons trailing BOTH upper & lower wings along slash tangent!
      //    (ZERO harp-string spokes radiating from a single point, ZERO lopsided empty half!)
      const wingFracs = [0.24, 0.50, 0.76];
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const side = sideIdx === 0 ? -1 : 1;
        for (let wi = 0; wi < wingFracs.length; wi++) {
          const wh = hash2(chainSeed, sideIdx * 17 + wi + 5, 0x6f19);
          const latF = (wingFracs[wi] + (((wh & 31) / 31) - 0.5) * 0.08) * side;
          const auL = Math.abs(latF);
          const tipX = (noseFwd - hornSweep * Math.pow(auL, 2.0) + asym * latF * 19) - (10 + ((wh >>> 5) & 7) * 2.5);
          const tipY = latF * spanY * 0.96;
          const ribbonLen = Math.min(wakeLen * 0.92, 46 + (((wh >>> 8) & 15) / 15) * 66);
          const tailX = tipX - ribbonLen;
          // Gentle slight sweep toward center along rear tangent — natural blade-wake flow, NEVER taut origin chords!
          const driftIn = side * (6 + ribbonLen * 0.14);
          const tailY = tipY - driftIn;
          const ctrlX = tipX - ribbonLen * 0.48;
          const ctrlY = tipY - driftIn * 0.24;
          const hw = (wi === 1 ? 1.85 : 1.3) * (0.45 + 0.55 * fadeAlpha);
          const wAlpha = (wi === 2 ? 0.36 : 0.48) * fadeAlpha * (isBuffed ? 1.18 : 1.0);
          ctx.fillStyle = (wi + sideIdx) % 2 === 0
            ? `rgba(255, 244, 198, ${(wAlpha * 0.9).toFixed(3)})`
            : `rgba(242, 174, 54, ${(wAlpha * 0.9).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(tailX, tailY);
          ctx.quadraticCurveTo(ctrlX, ctrlY - hw, tipX, tipY);
          ctx.quadraticCurveTo(ctrlX, ctrlY + hw, tailX, tailY);
          ctx.closePath();
          ctx.fill();
        }
      }

      // 3) Soft broken whisper-thin rear slipstream arcs (avoids rigid bowstring silhouette!)
      if (bladeBodyAlpha > 0.04) {
        const segDefs = [
          [2, 16, 17, 0.24],
          [24, 38, 17, 0.22],
          [5, 15, 31, 0.14],
          [25, 35, 31, 0.13],
        ];
        for (let si = 0; si < segDefs.length; si++) {
          const [k0, k1, backOff, baseA] = segDefs[si];
          const a = baseA * bladeBodyAlpha * (isBuffed ? 1.18 : 1.0);
          ctx.fillStyle = si < 2
            ? `rgba(255, 214, 118, ${a.toFixed(3)})`
            : `rgba(232, 154, 48, ${a.toFixed(3)})`;
          ctx.beginPath();
          for (let k = k0; k <= k1; k++) {
            const localF = (k - k0) / Math.max(1, k1 - k0);
            const tW = Math.sin(localF * Math.PI) * (si < 2 ? 2.1 : 1.3);
            const x = innerPts[k].x - backOff + asymSign * (-1 + (2 * k) / steps) * 4;
            const y = innerPts[k].y * (si < 2 ? 0.94 : 0.87);
            if (k === k0) ctx.moveTo(x, y);
            else ctx.lineTo(x + tW * 0.5, y);
          }
          for (let k = k1; k >= k0; k--) {
            const localF = (k - k0) / Math.max(1, k1 - k0);
            const tW = Math.sin(localF * Math.PI) * (si < 2 ? 2.1 : 1.3);
            const x = innerPts[k].x - backOff + asymSign * (-1 + (2 * k) / steps) * 4;
            const y = innerPts[k].y * (si < 2 ? 0.94 : 0.87);
            ctx.lineTo(x - tW * 0.5, y);
          }
          ctx.closePath();
          ctx.fill();
        }
      }

      // 4) Arc-following soft dark forged-steel contrast shadow (makes gold scream off #666b66 wall caps!)
      if (bladeBodyAlpha > 0.02) {
        const shGrad = ctx.createRadialGradient(
          arcCX, 0, Math.max(4, arcR - bladeThick - 18),
          arcCX, 0, arcR + 1
        );
        shGrad.addColorStop(0, 'rgba(14, 11, 9, 0)');
        shGrad.addColorStop(0.55, `rgba(14, 11, 9, ${(bladeBodyAlpha * 0.38).toFixed(3)})`);
        shGrad.addColorStop(1, `rgba(14, 11, 9, ${(bladeBodyAlpha * 0.24).toFixed(3)})`);
        ctx.fillStyle = shGrad;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const p = shadowOutPts[k];
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        for (let k = steps; k >= 0; k--) {
          const p = shadowInPts[k];
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fill();
      }

      // 5) Tapered amber outer halo sliver (ZERO blunt round-cap double-bar horn tips!)
      if (bladeBodyAlpha > 0.02) {
        ctx.fillStyle = isBuffed
          ? `rgba(255, 166, 36, ${(bladeBodyAlpha * 0.34).toFixed(3)})`
          : `rgba(232, 148, 38, ${(bladeBodyAlpha * 0.24).toFixed(3)})`;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const p = haloOutPts[k];
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        for (let k = steps; k >= 0; k--) {
          const p = haloInPts[k];
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fill();
      }

      // 6) Arc-following RADIAL molten-gold crescent body (rich bronze->gold->ivory ALL THE WAY to both needle horns!)
      if (bladeBodyAlpha > 0.02) {
        const bladeGrad = ctx.createRadialGradient(
          arcCX, 0, Math.max(4, arcR - bladeThick * 1.16),
          arcCX, 0, arcR + 1.5
        );
        if (isBuffed) {
          bladeGrad.addColorStop(0, 'rgba(204, 88, 16, 0)');
          bladeGrad.addColorStop(0.24, `rgba(238, 142, 30, ${(bladeBodyAlpha * 0.48).toFixed(3)})`);
          bladeGrad.addColorStop(0.64, `rgba(255, 218, 102, ${(bladeBodyAlpha * 0.90).toFixed(3)})`);
          bladeGrad.addColorStop(1, `rgba(255, 252, 232, ${(bladeBodyAlpha * 0.98).toFixed(3)})`);
        } else {
          bladeGrad.addColorStop(0, 'rgba(176, 94, 24, 0)');
          bladeGrad.addColorStop(0.26, `rgba(226, 148, 42, ${(bladeBodyAlpha * 0.44).toFixed(3)})`);
          bladeGrad.addColorStop(0.66, `rgba(246, 216, 132, ${(bladeBodyAlpha * 0.86).toFixed(3)})`);
          bladeGrad.addColorStop(1, `rgba(255, 250, 228, ${(bladeBodyAlpha * 0.96).toFixed(3)})`);
        }
        ctx.fillStyle = bladeGrad;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const p = outerPts[k];
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        for (let k = steps; k >= 0; k--) {
          const p = innerPts[k];
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fill();

        // Tapered Overdrive / forged inner harmonic ivory-gold highlight sliver (0px at both horn tips!)
        if (isBuffed) {
          ctx.fillStyle = `rgba(255, 248, 206, ${(bladeBodyAlpha * 0.68).toFixed(3)})`;
          ctx.beginPath();
          for (let k = 0; k <= steps; k++) {
            const p = harmOutPts[k];
            if (k === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          for (let k = steps; k >= 0; k--) {
            const p = harmInPts[k];
            ctx.lineTo(p.x, p.y);
          }
          ctx.closePath();
          ctx.fill();
        }
      }

      // 7) Needle-fine blazing white-hot cutting edge sliver (dissolves cleanly with bladeBodyAlpha!)
      if (edgeAlpha > 0.02) {
        ctx.fillStyle = `rgba(255, 253, 246, ${edgeAlpha.toFixed(3)})`;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const p = outerPts[k];
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        for (let k = steps; k >= 0; k--) {
          const p = edgeInPts[k];
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fill();
      }

      // 8) Compact razor-fine lunge gleam (collapses swiftly when t < 0.72 so no arrow shaft / aftermath glare over hero!)
      const iaiAlpha = t > 0.72 ? fadeAlpha : fadeAlpha * Math.pow(clamp((t - 0.28) / 0.44, 0, 1), 1.6);
      if (iaiAlpha > 0.03) {
        const iaiBack = Math.min(wakeLen * 0.56, 108);
        const iaiFwd = noseFwd + (isBuffed ? 15 : 11);
        const iaiH = (isBuffed ? 2.0 : 1.55) * (0.4 + 0.6 * activeFade);
        ctx.fillStyle = `rgba(255, 206, 98, ${(iaiAlpha * 0.34).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(-iaiBack, 0);
        ctx.lineTo(0, -iaiH * 2.1);
        ctx.lineTo(iaiFwd + 4, 0);
        ctx.lineTo(0, iaiH * 2.1);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = `rgba(255, 253, 244, ${(iaiAlpha * 0.78).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(-iaiBack * 0.9, 0);
        ctx.lineTo(noseFwd - 4, -iaiH);
        ctx.lineTo(iaiFwd, 0);
        ctx.lineTo(noseFwd - 4, iaiH);
        ctx.closePath();
        ctx.fill();

        // Crisp delicate apex glint (single star at cutting center only)
        const gx = noseFwd + 2;
        const gy = asymSign * 1.5;
        const gH = (isBuffed ? 14 : 10) * (0.45 + 0.55 * activeFade);
        const gW = (isBuffed ? 20 : 14) * (0.45 + 0.55 * activeFade);
        ctx.fillStyle = `rgba(255, 253, 244, ${(iaiAlpha * 0.88).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(gx - gW * 0.35, gy);
        ctx.lineTo(gx, gy - 1.2);
        ctx.lineTo(gx + gW * 0.65, gy);
        ctx.lineTo(gx, gy + 1.2);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(gx - 1.3, gy - gH * 0.8);
        ctx.lineTo(gx + 1.0, gy);
        ctx.lineTo(gx + 1.3, gy + gH * 0.8);
        ctx.lineTo(gx - 1.0, gy);
        ctx.closePath();
        ctx.fill();
      }

      // 9) Cooling diagonal ember needle flecks carrying the aftermath (extra rich as crescent dissolves!)
      const moteCount = t < 0.78 ? 18 : 8;
      for (let mi = 0; mi < moteCount; mi++) {
        const mh = hash2(chainSeed, mi + 91, 0x2d4b);
        const age = 1 - t;
        const u = -0.94 + (((mh & 255) / 255) * 1.88);
        const baseOx = noseFwd - hornSweep * Math.pow(Math.abs(u), 2.02) + asym * u * 18;
        const mx = baseOx - (8 + (((mh >>> 8) & 63) / 63) * (66 + age * 92));
        const my = u * spanY * (0.94 + (((mh >>> 14) & 7) - 3.5) * 0.025);
        const ml = 5 + (((mh >>> 17) & 15) / 15) * 11;
        const ma = fadeAlpha * (0.48 + (((mh >>> 21) & 7) / 7) * 0.45);
        ctx.fillStyle = mi % 3 === 0
          ? `rgba(255, 250, 218, ${ma.toFixed(3)})`
          : `rgba(255, 178, 56, ${(ma * 0.88).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(mx - ml, my);
        ctx.lineTo(mx, my - 1.1);
        ctx.lineTo(mx + ml * 0.42, my);
        ctx.lineTo(mx, my + 1.1);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();

      // 10) REAL directional molten wall-cleave sparks ONLY where the curved arc crosses solid basalt wall seams!
      if (hasGrid) {
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const sparkHits = [];
        const addHit = (wx, wy, seedSalt) => {
          if (sparkHits.length >= 9) return;
          if (wx < camX - 40 || wx > camX + viewW + 40 || wy < camY - 40 || wy > camY + viewH + 40) return;
          for (let j = 0; j < sparkHits.length; j++) {
            if (Math.hypot(sparkHits[j].x - wx, sparkHits[j].y - wy) < 18) return;
          }
          sparkHits.push({ x: wx, y: wy, s: seedSalt });
        };

        // Sample actual curved crescent edge in world space for real wall intersections / edge seams
        for (let k = 0; k <= steps; k++) {
          const lx = outerPts[k].x - 2;
          const ly = outerPts[k].y;
          const wx = hx + lx * cosA - ly * sinA;
          const wy = hy + lx * sinA + ly * cosA;
          const inWall = isWallTile(map, Math.floor(wx / ts), Math.floor(wy / ts));
          if (!inWall) continue;
          const bx = hx + (lx - 11) * cosA - ly * sinA;
          const by = hy + (lx - 11) * sinA + ly * cosA;
          const fx = hx + (lx + 11) * cosA - ly * sinA;
          const fy = hy + (lx + 11) * sinA + ly * cosA;
          const entrySeam = !isWallTile(map, Math.floor(bx / ts), Math.floor(by / ts));
          const exitSeam = !isWallTile(map, Math.floor(fx / ts), Math.floor(fy / ts));
          if (entrySeam || exitSeam || k % 6 === 0) {
            addHit(wx, wy, k * 19 + 7);
          }
        }
        // Also check center dash axis for wall-entry / wall-exit seams
        let prevAxisWall = isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts));
        const axisStep = 14;
        for (let d = axisStep; d <= chainLen; d += axisStep) {
          const wx = sx + nx * d;
          const wy = sy + ny * d;
          const inW = isWallTile(map, Math.floor(wx / ts), Math.floor(wy / ts));
          if (inW !== prevAxisWall) {
            addHit(wx, wy, d * 3 + 101);
            prevAxisWall = inW;
          }
        }

        // Draw explosive wider-fan backward-spraying directional needle sparks with varied lengths
        for (let hi = 0; hi < sparkHits.length; hi++) {
          const hit = sparkHits[hi];
          const hh = hash2(chainSeed, hit.s, 0x9b31);
          ctx.save();
          ctx.translate(hit.x, hit.y);
          ctx.rotate(angle);

          // Tight molten slit glow hugging the basalt cut
          const sg = ctx.createRadialGradient(0, 0, 1, 0, 0, 16 * fadeAlpha + 4);
          sg.addColorStop(0, `rgba(255, 248, 214, ${(fadeAlpha * 0.84).toFixed(3)})`);
          sg.addColorStop(0.45, `rgba(240, 152, 42, ${(fadeAlpha * 0.44).toFixed(3)})`);
          sg.addColorStop(1, 'rgba(218, 92, 22, 0)');
          ctx.fillStyle = sg;
          ctx.beginPath();
          ctx.ellipse(0, 0, 10 * fadeAlpha + 3, 18 * fadeAlpha + 4, 0, 0, Math.PI * 2);
          ctx.fill();

          const nSparks = 6 + (hh % 3);
          for (let sp = 0; sp < nSparks; sp++) {
            const sh = hash2(hh, sp + Math.floor(time * 22), 0x4e77);
            const side = (sp & 1) === 0 ? 1 : -1;
            // Wider varied fan spraying backward-and-outward from sheared stone seam
            const sAng = Math.PI + side * (0.18 + (((sh & 63) / 63) * 1.12));
            const lenBase = sp % 3 === 0 ? 18 : 8;
            const lenSp = (lenBase + (((sh >>> 6) & 15) / 15) * (isBuffed ? 18 : 14)) * (0.50 + 0.50 * activeFade);
            const d0 = 1.5 + (((sh >>> 10) & 7) * 1.1);
            const ex = Math.cos(sAng) * (d0 + lenSp);
            const ey = Math.sin(sAng) * (d0 + lenSp);
            const bx = Math.cos(sAng) * d0;
            const by = Math.sin(sAng) * d0;
            const px = -Math.sin(sAng);
            const py = Math.cos(sAng);
            const hw = (sp % 2 === 0 ? 1.7 : 1.05) * (0.5 + 0.5 * activeFade);

            ctx.strokeStyle = `rgba(148, 48, 12, ${(fadeAlpha * 0.72).toFixed(3)})`;
            ctx.lineWidth = hw * 2.1;
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            ctx.fillStyle = sp % 2 === 0
              ? `rgba(255, 252, 224, ${(fadeAlpha * 0.98).toFixed(3)})`
              : `rgba(255, 186, 62, ${(fadeAlpha * 0.94).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + (ex - bx) * 0.24 + px * hw, by + (ey - by) * 0.24 + py * hw);
            ctx.lineTo(ex, ey);
            ctx.lineTo(bx + (ex - bx) * 0.24 - px * hw, by + (ey - by) * 0.24 - py * hw);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }
  }

  // ---- Wave 4 Part B Class VFX: Mines, Turrets, Blades, Arcs, Cryo Cone ----

  function drawMines(mines, camX, camY, time) {
    if (!mines || !mines.length) return;
    for (let i = 0; i < mines.length; i++) {
      const m = mines[i];
      const tr = m.triggerRadius || 48;
      if (m.x < camX - tr - 24 || m.x > camX + viewW + tr + 24 ||
          m.y < camY - tr - 24 || m.y > camY + viewH + tr + 24) {
        continue;
      }
      const z = m.z || 0;
      const armed = !!m.armed;
      const empowered = !!m.empowered;
      const pulse = 0.55 + 0.45 * Math.sin(time * (armed ? 7.5 : 16) + (m.pulsePhase || i));

      // Ground contact shadow
      ctx.save();
      ctx.fillStyle = `rgba(10, 12, 14, ${(0.48 - clamp(z / 100, 0, 0.25)).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(m.x, m.y + 3, 10, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle dashed armed proximity ring
      if (armed) {
        ctx.strokeStyle = empowered
          ? `rgba(232, 198, 92, ${(0.22 + pulse * 0.24).toFixed(3)})`
          : `rgba(69, 196, 150, ${(0.18 + pulse * 0.20).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(m.x, m.y, tr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Mine chassis (lifted slightly while hopping!)
      ctx.translate(m.x, m.y - z);
      ctx.fillStyle = '#263430';
      ctx.strokeStyle = '#101514';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 3 tripod stabilizer fins
      ctx.strokeStyle = empowered ? '#e8c264' : '#3a544c';
      ctx.lineWidth = 2.4;
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + 0.4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        ctx.lineTo(Math.cos(a) * 10.5, Math.sin(a) * 10.5);
        ctx.stroke();
      }

      // Center sensor beacon diode
      const diodeCol = !armed
        ? '#f0b84b'
        : (empowered ? '#ffe17d' : '#45c496');
      ctx.fillStyle = hexToRgba(diodeCol, 0.4 + pulse * 0.6);
      ctx.beginPath();
      ctx.arc(0, 0, armed ? 3.8 : 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5fff9';
      ctx.beginPath();
      ctx.arc(0, 0, 1.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawTurrets(turrets, camX, camY, time) {
    if (!turrets || !turrets.length) return;
    for (let i = 0; i < turrets.length; i++) {
      const tr = turrets[i];
      if (tr.x < camX - 48 || tr.x > camX + viewW + 48 ||
          tr.y < camY - 48 || tr.y > camY + viewH + 48) {
        continue;
      }
      const lifeRatio = clamp((tr.life !== undefined ? tr.life : 22) / Math.max(0.01, tr.maxLife || 22), 0, 1);
      const angle = tr.angle || 0;

      ctx.save();
      ctx.translate(tr.x, tr.y);

      // Contact shadow
      ctx.fillStyle = 'rgba(8, 10, 12, 0.5)';
      ctx.beginPath();
      ctx.ellipse(2, 6, 17, 11, 0, 0, Math.PI * 2);
      ctx.fill();

      // Radial lifetime ring around turret base
      ctx.strokeStyle = 'rgba(14, 20, 18, 0.68)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(0, 0, 19, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = lifeRatio < 0.25 ? '#f0a642' : '#45c496';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, 19, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * lifeRatio);
      ctx.stroke();

      // 3 riveted dark-iron tripod legs
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
        ctx.strokeStyle = '#121816';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        ctx.lineTo(Math.cos(a) * 16.5, Math.sin(a) * 16.5);
        ctx.stroke();
        ctx.strokeStyle = '#364943';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        ctx.lineTo(Math.cos(a) * 15.5, Math.sin(a) * 15.5);
        ctx.stroke();
      }

      // Rotating twin-barrel turret head
      ctx.rotate(angle);

      // Subtle emerald targeting laser stub
      ctx.strokeStyle = 'rgba(69, 196, 150, 0.22)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(52, 0);
      ctx.stroke();
      ctx.setLineDash([]);

      // Twin barrels
      ctx.fillStyle = '#25312d';
      ctx.strokeStyle = '#101614';
      ctx.lineWidth = 1.3;
      ctx.fillRect(6, -5.8, 14, 3.8);
      ctx.strokeRect(6, -5.8, 14, 3.8);
      ctx.fillRect(6, 2.0, 14, 3.8);
      ctx.strokeRect(6, 2.0, 14, 3.8);

      // Octagonal verdigris housing
      ctx.fillStyle = '#2d4a41';
      ctx.strokeStyle = '#0e1412';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * 11.5;
        const py = Math.sin(a) * 11.5;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Active emerald lens / sensor
      ctx.fillStyle = '#45c496';
      ctx.beginPath();
      ctx.arc(3.5, 0, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8fff5';
      ctx.beginPath();
      ctx.arc(4.2, -0.5, 1.3, 0, Math.PI * 2);
      ctx.fill();

      // Crisp muzzle flash flare when firing
      if ((tr.muzzleFlash || 0) > 0) {
        const fa = clamp(tr.muzzleFlash * 10, 0, 1);
        ctx.fillStyle = `rgba(235, 255, 245, ${fa.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(21, Math.sin(time * 80) > 0 ? -3.9 : 3.9, 5.5 * fa + 2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function drawBlades(blades, player, camX, camY, time, map = null, specialActive = false) {
    if (!blades || !blades.length) return;
    const ts = (map && map.tileSize) || TILE_SIZE;
    const hasGrid = Boolean(map && map.grid);
    const globalFire = Boolean(
      specialActive ||
      (player && player.classId === 'glaive' && (player.weapon?.specialActive || player.weapon?.glaiveFireActive))
    );
    for (let i = 0; i < blades.length; i++) {
      const b = blades[i];
      if (b.x < camX - 64 || b.x > camX + viewW + 64 ||
          b.y < camY - 64 || b.y > camY + viewH + 64) {
        continue;
      }
      const mode = b.state || 'orbit';
      const isLegacyStorm = mode === 'storm';
      const isOrbit = mode === 'orbit' || isLegacyStorm;
      const isOut = mode === 'out';
      const isReturning = mode === 'return';
      const isHover = mode === 'hover';
      const isIgnited = globalFire || isLegacyStorm || Boolean(b.ignited || b.onFire);
      const r = isLegacyStorm ? 15.5 : 13.5;

      // Magnetic recall tether back to player during 'return' (molten amber when ignited!)
      if (isReturning && player) {
        ctx.save();
        if (isIgnited) {
          ctx.strokeStyle = 'rgba(220, 82, 24, 0.28)';
          ctx.lineWidth = 4.5;
          ctx.beginPath();
          ctx.moveTo(player.x, player.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.strokeStyle = isIgnited ? 'rgba(255, 224, 152, 0.62)' : 'rgba(235, 230, 216, 0.34)';
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 7]);
        ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      ctx.save();
      ctx.translate(b.x, b.y);

      // Motion-aligned fiery wake & calibrated warm amber halo when ignited (orbit, out, hover, return!)
      if (isIgnited) {
        if (isOrbit && player) {
          const rx = b.x - player.x;
          const ry = b.y - player.y;
          const orbitA = Math.atan2(ry, rx);
          const orbitR = Math.hypot(rx, ry);
          if (orbitR > 18 && orbitR < 240) {
            const cross = (b.vx !== undefined && b.vy !== undefined) ? (rx * b.vy - ry * b.vx) : 1;
            const dir = cross < -1 ? -1 : 1;
            const spanOuter = orbitR < 80 ? 0.54 : 0.46;
            const spanMid = orbitR < 80 ? 0.36 : 0.34;
            const spanCore = orbitR < 80 ? 0.20 : 0.20;
            const a0 = orbitA - dir * spanOuter;
            const a1 = orbitA - dir * 0.04;
            const m0 = orbitA - dir * spanMid;
            const m1 = orbitA - dir * 0.02;
            const c0 = orbitA - dir * spanCore;
            const c1 = orbitA - dir * 0.01;
            ctx.save();
            ctx.translate(player.x - b.x, player.y - b.y);
            ctx.lineCap = 'round';
            // Outer crimson-orange fiery wake (kept slender on tight 52px orbit!)
            ctx.strokeStyle = 'rgba(217, 72, 26, 0.34)';
            ctx.lineWidth = orbitR < 80 ? 5.6 : 7.0;
            ctx.beginPath();
            ctx.arc(0, 0, orbitR, Math.min(a0, a1), Math.max(a0, a1));
            ctx.stroke();
            // Mid blazing amber wake
            ctx.strokeStyle = 'rgba(255, 148, 38, 0.54)';
            ctx.lineWidth = orbitR < 80 ? 2.9 : 3.6;
            ctx.beginPath();
            ctx.arc(0, 0, orbitR, Math.min(m0, m1), Math.max(m0, m1));
            ctx.stroke();
            // Hot ivory-gold leading streak
            ctx.strokeStyle = 'rgba(255, 236, 174, 0.72)';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(0, 0, orbitR, Math.min(c0, c1), Math.max(c0, c1));
            ctx.stroke();
            ctx.restore();
          }
        } else if ((isOut || isReturning)) {
          // Velocity-aligned fiery comet wake trailing opposite throw/recall direction
          let vx = b.vx || 0;
          let vy = b.vy || 0;
          let spd = Math.hypot(vx, vy);
          if (spd < 10 && player) {
            vx = isReturning ? (player.x - b.x) : (b.x - player.x);
            vy = isReturning ? (player.y - b.y) : (b.y - player.y);
            spd = Math.hypot(vx, vy);
          }
          if (spd >= 1) {
            const bx = -vx / spd;
            const by = -vy / spd;
            const tailLen = 36;
            ctx.save();
            ctx.lineCap = 'round';
            const og = ctx.createLinearGradient(0, 0, bx * tailLen, by * tailLen);
            og.addColorStop(0, 'rgba(245, 122, 26, 0.62)');
            og.addColorStop(0.55, 'rgba(212, 62, 18, 0.36)');
            og.addColorStop(1, 'rgba(160, 32, 12, 0)');
            ctx.strokeStyle = og;
            ctx.lineWidth = 13;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(bx * tailLen, by * tailLen);
            ctx.stroke();

            const mg = ctx.createLinearGradient(0, 0, bx * (tailLen * 0.8), by * (tailLen * 0.8));
            mg.addColorStop(0, 'rgba(255, 214, 112, 0.86)');
            mg.addColorStop(0.65, 'rgba(255, 134, 34, 0.52)');
            mg.addColorStop(1, 'rgba(220, 68, 18, 0)');
            ctx.strokeStyle = mg;
            ctx.lineWidth = 6.4;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(bx * (tailLen * 0.8), by * (tailLen * 0.8));
            ctx.stroke();

            ctx.strokeStyle = 'rgba(255, 246, 204, 0.88)';
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(bx * (tailLen * 0.42), by * (tailLen * 0.42));
            ctx.stroke();
            ctx.restore();
          }
        } else if (isHover) {
          // Swirling fiery ember arcs hugging stationary hovering sawblade
          const hAng = time * 14 + i * 1.9;
          ctx.save();
          ctx.lineCap = 'round';
          for (let k = 0; k < 2; k++) {
            const sa = hAng + k * Math.PI;
            ctx.strokeStyle = 'rgba(232, 92, 24, 0.46)';
            ctx.lineWidth = 4.4;
            ctx.beginPath();
            ctx.arc(0, 0, r + 4.8, sa, sa + 1.25);
            ctx.stroke();
            ctx.strokeStyle = 'rgba(255, 224, 146, 0.78)';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(0, 0, r + 4.8, sa + 0.35, sa + 1.22);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Calibrated warm amber halo (gentler on tight orbit so 6 blades stay molten orange-gold, never whiteout!)
        const haloMult = isOrbit ? 1.54 : 1.66;
        const haloA0 = isOrbit ? 0.38 : 0.48;
        const haloA1 = isOrbit ? 0.28 : 0.36;
        const haloA2 = isOrbit ? 0.14 : 0.18;
        const rg = ctx.createRadialGradient(0, 0, r * 0.3, 0, 0, r * haloMult);
        rg.addColorStop(0, `rgba(255, 226, 152, ${haloA0})`);
        rg.addColorStop(0.45, `rgba(245, 136, 34, ${haloA1})`);
        rg.addColorStop(0.78, `rgba(204, 62, 20, ${haloA2})`);
        rg.addColorStop(1, 'rgba(184, 48, 16, 0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(0, 0, r * haloMult, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const spinGlow = isHover || isReturning ? 0.34 : 0.18;
        const rg = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.45);
        rg.addColorStop(0, `rgba(255, 250, 238, ${spinGlow.toFixed(3)})`);
        rg.addColorStop(1, 'rgba(216, 212, 200, 0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2);
        ctx.fill();
      }

      // Rotate rapidly
      ctx.save();
      ctx.rotate((b.angle || 0) + time * (isIgnited ? 22 : (isHover ? 18 : 13)));

      // Curved-tooth ivory-steel razor chakram disc (6 swept sawteeth)
      const teeth = 6;
      ctx.fillStyle = isIgnited ? '#f5cf93' : (isReturning ? '#fff9eb' : '#dcd8cc');
      ctx.strokeStyle = isIgnited ? '#3b1b0a' : '#181a1b';
      ctx.lineWidth = isIgnited ? 1.55 : 1.4;
      ctx.beginPath();
      for (let k = 0; k < teeth; k++) {
        const a0 = (k / teeth) * Math.PI * 2;
        const aTip = a0 + 0.32;
        const aVal = a0 + (Math.PI * 2) / teeth;
        const tx = Math.cos(aTip) * (r + 4.4);
        const ty = Math.sin(aTip) * (r + 4.4);
        const vx = Math.cos(aVal) * (r - 2.8);
        const vy = Math.sin(aVal) * (r - 2.8);
        if (k === 0) ctx.moveTo(Math.cos(a0) * (r - 2.8), Math.sin(a0) * (r - 2.8));
        ctx.quadraticCurveTo(Math.cos(a0 + 0.12) * (r + 1.5), Math.sin(a0 + 0.12) * (r + 1.5), tx, ty);
        ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      if (isIgnited) {
        // Heated molten amber-gold tooth rim & inner glowing forge band
        ctx.strokeStyle = '#ff982e';
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#ffd988';
        ctx.lineWidth = 1.45;
        for (let k = 0; k < teeth; k++) {
          const a0 = (k / teeth) * Math.PI * 2;
          const aTip = a0 + 0.32;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a0 + 0.06) * (r + 0.2), Math.sin(a0 + 0.06) * (r + 0.2));
          ctx.quadraticCurveTo(
            Math.cos(a0 + 0.16) * (r + 2.1),
            Math.sin(a0 + 0.16) * (r + 2.1),
            Math.cos(aTip) * (r + 4.0),
            Math.sin(aTip) * (r + 4.0)
          );
          ctx.stroke();
        }
      } else {
        // Machined steel inner bevel ring + subtle spin-blur notches on normal/docked blades
        ctx.strokeStyle = 'rgba(72, 76, 78, 0.55)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.70, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 252, 244, 0.62)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.63, -0.6, 0.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.63, Math.PI - 0.6, Math.PI + 0.9);
        ctx.stroke();
        // Faint curved spin-blur notches inside disc
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
        ctx.lineWidth = 1.0;
        for (let k = 0; k < 3; k++) {
          const na = k * ((Math.PI * 2) / 3);
          ctx.beginPath();
          ctx.arc(0, 0, r + 1.5, na, na + 0.45);
          ctx.stroke();
        }
      }

      // Recessed dark forged hub & glowing core
      ctx.fillStyle = isIgnited ? '#29170f' : '#2c3032';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.44, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isIgnited ? '#ffcf6e' : (isReturning ? '#6be8f5' : '#d89b44');
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Wall-grind spark bursts whenever any ignited/thrown/hovering/returning blade overlaps or grazes solid basalt wall!
      if (hasGrid && (isIgnited || isHover || isReturning || isOut)) {
        const grinding = isWallTile(map, Math.floor(b.x / ts), Math.floor(b.y / ts)) ||
          isWallTile(map, Math.floor((b.x + r) / ts), Math.floor(b.y / ts)) ||
          isWallTile(map, Math.floor((b.x - r) / ts), Math.floor(b.y / ts)) ||
          isWallTile(map, Math.floor(b.x / ts), Math.floor((b.y + r) / ts)) ||
          isWallTile(map, Math.floor(b.x / ts), Math.floor((b.y - r) / ts));
        if (grinding) {
          ctx.lineCap = 'round';
          const spBase = time * 19 + i * 2.1;
          for (let sp = 0; sp < 8; sp++) {
            const sh = hash2(i * 13 + sp, Math.floor(time * 24), 0x82b1);
            const sa = spBase + (sp / 8) * Math.PI * 2 + (((sh & 31) / 31) - 0.5) * 0.45;
            const d0 = r * 0.88;
            const d1 = r + 11 + ((sh >>> 5) & 15) * 1.05;
            // Warm charred amber under-stroke so sparks pop crisply over light gray basalt wall caps!
            ctx.strokeStyle = 'rgba(204, 72, 18, 0.72)';
            ctx.lineWidth = sp % 2 === 0 ? 3.2 : 2.2;
            ctx.beginPath();
            ctx.moveTo(Math.cos(sa) * d0, Math.sin(sa) * d0);
            ctx.lineTo(Math.cos(sa) * d1, Math.sin(sa) * d1);
            ctx.stroke();

            ctx.strokeStyle = sp % 2 === 0 ? 'rgba(255, 248, 206, 0.98)' : 'rgba(255, 188, 62, 0.95)';
            ctx.lineWidth = sp % 2 === 0 ? 1.7 : 1.3;
            ctx.beginPath();
            ctx.moveTo(Math.cos(sa) * d0, Math.sin(sa) * d0);
            ctx.lineTo(Math.cos(sa) * d1, Math.sin(sa) * d1);
            ctx.stroke();
          }
        }
      }

      ctx.restore();
    }
  }

  function drawArcs(arcs, camX, camY, time) {
    if (!arcs || !arcs.length) return;
    const pad = 48;
    const minX = camX - pad;
    const maxX = camX + viewW + pad;
    const minY = camY - pad;
    const maxY = camY + viewH + pad;

    for (let i = 0; i < arcs.length; i++) {
      const arc = arcs[i];
      const pts = arc.points;
      if (!pts || pts.length < 2) continue;

      // Detect Storm Call sky-strike bolts (defensive against engine field names)
      const pStart = pts[0];
      const pEnd = pts[pts.length - 1];
      const isSkyBolt = Boolean(
        arc.isSkyBolt ||
        arc.sky ||
        arc.kind === 'sky_bolt' ||
        ((arc.width || 0) >= 3.8 && Math.abs(pEnd.y - pStart.y) > 180 && Math.abs(pEnd.x - pStart.x) < 96)
      );

      // Build render points (for sky bolts, extend top anchor up to viewport top so it strikes cleanly from the sky!)
      const renderPts = isSkyBolt && pStart.y > camY - 24
        ? [{
          x: pStart.x + ((pEnd.x - pStart.x) / Math.max(1, pEnd.y - pStart.y)) * (camY - 28 - pStart.y),
          y: camY - 28,
        }, ...pts]
        : pts;

      // Bounding-box viewport cull
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let k = 0; k < renderPts.length; k++) {
        if (renderPts[k].x < bx0) bx0 = renderPts[k].x;
        if (renderPts[k].x > bx1) bx1 = renderPts[k].x;
        if (renderPts[k].y < by0) by0 = renderPts[k].y;
        if (renderPts[k].y > by1) by1 = renderPts[k].y;
      }
      if (bx1 < minX || bx0 > maxX || by1 < minY || by0 > maxY) continue;

      const maxLife = Math.max(0.01, arc.maxLife || 0.22);
      const t = clamp((arc.life !== undefined ? arc.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const color = arc.color || '#a6cc45';
      const coreColor = arc.coreColor || (isSkyBolt ? '#f8ffe0' : '#f4ffd0');
      const w = arc.width || 3;

      // Build organic jagged lightning path (asymmetric drift, never symmetric zipper spikes!)
      const jagged = [];
      const forks = [];
      for (let k = 0; k < renderPts.length - 1; k++) {
        const p0 = renderPts[k];
        const p1 = renderPts[k + 1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const dist = Math.hypot(dx, dy) || 1;
        const perpX = -dy / dist;
        const perpY = dx / dist;
        const segs = Math.max(2, Math.min(isSkyBolt ? 8 : 7, Math.floor(dist / (isSkyBolt ? 46 : 34))));
        const segPts = [];
        jagged.push({ x: p0.x, y: p0.y });
        for (let s = 1; s < segs; s++) {
          const f = s / segs;
          const jHash = hash2(i * 23 + k, s * 17, Math.round(p0.x + p1.y));
          const env = Math.sin(f * Math.PI);
          const sign = ((jHash & 1) === 0 ? 1 : -1) * Math.sin(time * 58 + (jHash & 15));
          const amp = (0.4 + ((jHash >>> 4) & 7) / 7 * 0.85) * Math.min(isSkyBolt ? 16 : 18, dist * 0.14) * env;
          const jp = {
            x: p0.x + dx * f + perpX * (sign * amp),
            y: p0.y + dy * f + perpY * (sign * amp),
          };
          jagged.push(jp);
          segPts.push(jp);
        }

        // 1–2 asymmetric forward-angled organic lightning forks on segments > 88px
        if (dist > 88 && segPts.length >= 1) {
          const forkCount = dist > 180 ? 2 : 1;
          const baseDir = Math.atan2(dy, dx);
          for (let fk = 0; fk < forkCount; fk++) {
            const fh = hash2(i * 19 + fk, k * 37 + Math.round(p0.x), Math.round(p1.y));
            const pickIdx = fk === 0
              ? Math.floor(segPts.length * (0.28 + ((fh >>> 1) & 7) * 0.04))
              : Math.min(segPts.length - 1, Math.floor(segPts.length * (0.62 + ((fh >>> 4) & 3) * 0.06)));
            const pick = segPts[Math.max(0, Math.min(segPts.length - 1, pickIdx))];
            const side = (fh & 1) === 0 ? 1 : -1;
            const spread = 0.36 + ((fh >>> 2) & 15) * 0.028; // ~21-46 deg biased forward!
            const fAng = baseDir + side * spread;
            const fLen = Math.min(isSkyBolt ? 56 : 42, dist * (0.16 + ((fh >>> 7) & 7) * 0.018));
            const fdx = Math.cos(fAng);
            const fdy = Math.sin(fAng);
            const midJitter = (((fh >>> 10) & 15) / 15 - 0.5) * 9 + Math.sin(time * 62 + fh) * 2.2;
            forks.push([
              { x: pick.x, y: pick.y },
              { x: pick.x + fdx * (fLen * 0.48) - fdy * midJitter, y: pick.y + fdy * (fLen * 0.48) + fdx * midJitter },
              { x: pick.x + fdx * fLen, y: pick.y + fdy * fLen },
            ]);
          }
        }
      }
      jagged.push(renderPts[renderPts.length - 1]);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Faint secondary forward-angled ghost forks (#d8f27c)
      if (forks.length) {
        ctx.strokeStyle = hexToRgba('#d8f27c', t * (isSkyBolt ? 0.72 : 0.56));
        ctx.lineWidth = isSkyBolt ? 1.7 : 1.1;
        for (let fIdx = 0; fIdx < forks.length; fIdx++) {
          const fp = forks[fIdx];
          ctx.beginPath();
          ctx.moveTo(fp[0].x, fp[0].y);
          ctx.lineTo(fp[1].x, fp[1].y);
          ctx.lineTo(fp[2].x, fp[2].y);
          ctx.stroke();
        }
      }

      if (isSkyBolt) {
        // Punchy dramatic sky-strike ionization column descending from above viewport
        ctx.strokeStyle = hexToRgba(color, t * 0.24);
        ctx.lineWidth = w * 5.2 * t + 7;
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        ctx.strokeStyle = hexToRgba('#c8ee68', t * 0.72);
        ctx.lineWidth = w * 2.25 * t + 2.8;
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        ctx.strokeStyle = hexToRgba('#ffffff', Math.min(1, t * 1.1));
        ctx.lineWidth = Math.max(2.2, w * 1.12 * t + 1.4);
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        // Ionized ground impact bloom & crisp 4-point cross flash at strike point
        const gx = pEnd.x;
        const gy = pEnd.y;
        if (gx >= minX && gx <= maxX && gy >= minY && gy <= maxY) {
          const br = 24 + t * 28;
          const bg = ctx.createRadialGradient(gx, gy, 2, gx, gy, br);
          bg.addColorStop(0, `rgba(255, 255, 240, ${(t * 0.96).toFixed(3)})`);
          bg.addColorStop(0.32, `rgba(218, 252, 130, ${(t * 0.62).toFixed(3)})`);
          bg.addColorStop(0.7, `rgba(166, 204, 69, ${(t * 0.24).toFixed(3)})`);
          bg.addColorStop(1, 'rgba(166, 204, 69, 0)');
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.arc(gx, gy, br, 0, Math.PI * 2);
          ctx.fill();

          const arm = 10 + t * 18;
          ctx.strokeStyle = `rgba(252, 255, 230, ${(t * 0.95).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.4, 2.8 * t);
          ctx.beginPath();
          ctx.moveTo(gx - arm, gy); ctx.lineTo(gx + arm, gy);
          ctx.moveTo(gx, gy - arm * 0.72); ctx.lineTo(gx, gy + arm * 0.72);
          ctx.stroke();
        }
      } else {
        // Outer lime atmospheric glow (tightened for crisp readability)
        ctx.strokeStyle = hexToRgba(color, t * 0.36);
        ctx.lineWidth = w * 2.8 * t + 1.8;
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        // Mid crackling volt ribbon
        ctx.strokeStyle = hexToRgba(color, t * 0.94);
        ctx.lineWidth = w * 1.35 * t + 1;
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        // Razor white-lime core
        ctx.strokeStyle = hexToRgba(coreColor, t);
        ctx.lineWidth = Math.max(1, w * 0.55 * t);
        ctx.beginPath();
        ctx.moveTo(jagged[0].x, jagged[0].y);
        for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
        ctx.stroke();

        // Spark glow + compact crisp 4-point spark cross at linked nodes (k >= 1)
        for (let k = 1; k < pts.length; k++) {
          const vx = pts[k].x;
          const vy = pts[k].y;
          if (vx < minX || vx > maxX || vy < minY || vy > maxY) continue;
          const ng = ctx.createRadialGradient(vx, vy, 1, vx, vy, 10 * t + 3);
          ng.addColorStop(0, hexToRgba(coreColor, t * 0.88));
          ng.addColorStop(1, hexToRgba(color, 0));
          ctx.fillStyle = ng;
          ctx.beginPath();
          ctx.arc(vx, vy, 10 * t + 3, 0, Math.PI * 2);
          ctx.fill();

          const arm = 3.6 * t + 1.8;
          const rot = time * 6.5 + i * 0.7 + k * 1.1;
          const cx = Math.cos(rot) * arm;
          const sy = Math.sin(rot) * arm;
          ctx.strokeStyle = hexToRgba('#f4ffd0', t * 0.94);
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.moveTo(vx - cx, vy - sy); ctx.lineTo(vx + cx, vy + sy);
          ctx.moveTo(vx + sy, vy - cx); ctx.lineTo(vx - sy, vy + cx);
          ctx.stroke();
        }
      }

      ctx.restore();
    }
  }

  function drawCryoCone(state, time) {
    const player = state.player;
    if (!player || player.classId !== 'cryo') return;
    const weapon = player.weapon || {};
    if (!weapon.cryoFiring && !weapon.firing) return;

    const map = state.map;
    const ts = (map && map.tileSize) || TILE_SIZE;
    const def = CLASSES.cryo || {};
    const maxRange = weapon.cryoRange || def.range || 340;
    const halfAngle = weapon.cryoHalfAngle || def.halfAngle || 0.36;
    const baseAngle = player.angle || 0;
    const aimDx = Math.cos(baseAngle);
    const aimDy = Math.sin(baseAngle);
    const pr = player.radius || 15;

    // Pull spawn back toward player center if nozzle pokes into a wall tile (matches LOS check)
    let startOff = pr + 10;
    if (map && map.grid) {
      while (startOff > 2 && isWallTile(map, Math.floor((player.x + aimDx * startOff) / ts), Math.floor((player.y + aimDy * startOff) / ts))) {
        startOff -= 4;
      }
    }
    const ox = player.x + aimDx * Math.max(0, startOff);
    const oy = player.y + aimDy * Math.max(0, startOff);
    const rays = 28;

    // March 28 rays in 8px steps + 3 binary-search refinement steps (< 1px wall seam!)
    const rimPts = [];
    for (let i = 0; i <= rays; i++) {
      const f = i / rays;
      const a = baseAngle - halfAngle + f * halfAngle * 2;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      let hitWall = false;
      let dist = maxRange;
      if (map && map.grid) {
        let prevD = 0;
        let d = 8;
        while (d < maxRange) {
          if (isWallTile(map, Math.floor((ox + dx * d) / ts), Math.floor((oy + dy * d) / ts))) {
            hitWall = true;
            break;
          }
          prevD = d;
          d += 8;
        }
        if (!hitWall && isWallTile(map, Math.floor((ox + dx * maxRange) / ts), Math.floor((oy + dy * maxRange) / ts))) {
          hitWall = true;
          d = maxRange;
        }
        if (hitWall) {
          let lo = prevD;
          let hi = Math.min(maxRange, d);
          for (let b = 0; b < 3; b++) {
            const mid = (lo + hi) * 0.5;
            if (isWallTile(map, Math.floor((ox + dx * mid) / ts), Math.floor((oy + dy * mid) / ts))) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
          dist = lo;
        }
      }
      rimPts.push({ x: ox + dx * dist, y: oy + dy * dist, dist, a, dx, dy, hitWall });
    }

    ctx.save();
    // Build wall-occluded cone polygon once
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    for (let i = 0; i < rimPts.length; i++) ctx.lineTo(rimPts[i].x, rimPts[i].y);
    ctx.closePath();

    // Base cold floor frost wash (softer opacity, zero harsh edge feel)
    const coneGrad = ctx.createRadialGradient(ox, oy, 4, ox, oy, maxRange);
    coneGrad.addColorStop(0, 'rgba(218, 246, 255, 0.36)');
    coneGrad.addColorStop(0.24, 'rgba(148, 206, 246, 0.24)');
    coneGrad.addColorStop(0.65, 'rgba(116, 182, 228, 0.14)');
    coneGrad.addColorStop(1, 'rgba(92, 158, 212, 0.03)');
    ctx.fillStyle = coneGrad;
    ctx.fill();

    // Clip all pressurized mist, plumes, and streaks strictly to basalt walls
    ctx.save();
    ctx.clip();

    // Smooth pressurized widening frost jet exiting nozzle seamlessly (NO chunky white circles/bubbles!)
    const jetLen = Math.min(115, maxRange * 0.36);
    const jetGrad = ctx.createLinearGradient(ox, oy, ox + aimDx * jetLen, oy + aimDy * jetLen);
    jetGrad.addColorStop(0, 'rgba(232, 250, 255, 0.62)');
    jetGrad.addColorStop(0.45, 'rgba(168, 220, 250, 0.34)');
    jetGrad.addColorStop(1, 'rgba(126, 184, 232, 0)');
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(baseAngle);
    ctx.fillStyle = jetGrad;
    ctx.beginPath();
    ctx.moveTo(-4, -5.5);
    ctx.quadraticCurveTo(jetLen * 0.48, -14, jetLen, -jetLen * 0.34);
    ctx.lineTo(jetLen, jetLen * 0.34);
    ctx.quadraticCurveTo(jetLen * 0.48, 14, -4, 5.5);
    ctx.closePath();
    ctx.fill();

    // Fine pressurized nozzle core stream
    const coreJet = ctx.createLinearGradient(0, 0, jetLen * 0.72, 0);
    coreJet.addColorStop(0, 'rgba(246, 253, 255, 0.72)');
    coreJet.addColorStop(1, 'rgba(196, 236, 255, 0)');
    ctx.fillStyle = coreJet;
    ctx.beginPath();
    ctx.moveTo(-2, -3);
    ctx.lineTo(jetLen * 0.72, -8);
    ctx.lineTo(jetLen * 0.72, 8);
    ctx.lineTo(-2, 3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Organic irregular drifting cold vapor plumes (replaces rigid Wi-Fi radar arcs!)
    if (frostWispSprite) {
      for (let k = 0; k < 22; k++) {
        const kh = hash2(k, 17, 0x3f1b);
        const speed = 0.78 + ((kh & 15) / 15) * 0.62;
        const phase = (time * speed + ((kh >>> 4) & 255) / 255) % 1;
        const rayIdx = 2 + (k * 7 + (kh & 3)) % Math.max(1, rimPts.length - 4);
        const ray = rimPts[Math.min(rimPts.length - 1, rayIdx)];
        const span = Math.max(0, ray.dist - 44);
        if (span < 18) continue;
        const dist = 42 + phase * span;
        const swirl = Math.sin(time * 2.8 + k * 1.7 + phase * 3.5) * (8 + phase * 14);
        const px = ox + ray.dx * dist - ray.dy * swirl;
        const py = oy + ray.dy * dist + ray.dx * swirl;
        const w = (30 + phase * 56) * (0.78 + ((kh >>> 12) & 7) / 7 * 0.56);
        const h = w * (0.62 + ((kh >>> 15) & 7) / 7 * 0.35);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ray.a + (((kh >>> 8) & 15) / 15 - 0.5) * 0.9);
        ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.23;
        ctx.drawImage(frostWispSprite, -w * 0.5, -h * 0.5, w, h);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    // Subtle wispy curling vapor tendrils (staggered irregular arcs, never concentric stripes)
    ctx.lineCap = 'round';
    for (let m = 0; m < 6; m++) {
      const mh = hash2(m, 91, 0x62a9);
      const phase = (time * (0.7 + (m & 1) * 0.25) + m * 0.19) % 1;
      const dist = 48 + phase * (maxRange - 62);
      const a0 = baseAngle + (((mh & 63) / 63) - 0.5) * halfAngle * 1.45;
      const aSpan = (0.14 + ((mh >>> 6) & 15) / 15 * 0.22) * (m % 2 === 0 ? 1 : -1);
      const midA = a0 + aSpan * 0.5;
      const curl = (((mh >>> 10) & 15) / 15 - 0.5) * 26;
      const alpha = Math.sin(phase * Math.PI) * 0.19;
      ctx.strokeStyle = `rgba(218, 246, 255, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 2.6 + phase * 4.5;
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a0) * dist, oy + Math.sin(a0) * dist);
      ctx.quadraticCurveTo(
        ox + Math.cos(midA) * (dist + curl),
        oy + Math.sin(midA) * (dist + curl),
        ox + Math.cos(a0 + aSpan) * (dist + 10),
        oy + Math.sin(a0 + aSpan) * (dist + 10)
      );
      ctx.stroke();
    }

    // Velocity-aligned slender diamond frost streaks racing outward
    for (let k = 0; k < 24; k++) {
      const phase = (time * 2.85 + k * 0.173) % 1;
      const idx = (k * 5 + 1) % rimPts.length;
      const ray = rimPts[idx];
      const maxD = ray.dist - 10;
      if (maxD <= 18) continue;
      const dist = 16 + phase * (maxD - 16);
      const fx = ox + ray.dx * dist;
      const fy = oy + ray.dy * dist;
      const len = 7 + ((k * 3) % 11);
      const halfW = 1.0 + (k & 1) * 0.55;
      const alpha = (1 - phase * 0.7) * Math.min(1, phase * 4.5) * 0.62;
      const px = -ray.dy * halfW;
      const py = ray.dx * halfW;
      ctx.fillStyle = k % 2 === 0
        ? `rgba(232, 248, 255, ${alpha.toFixed(3)})`
        : `rgba(148, 206, 246, ${(alpha * 0.85).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(fx + ray.dx * len * 0.65, fy + ray.dy * len * 0.65);
      ctx.lineTo(fx + px, fy + py);
      ctx.lineTo(fx - ray.dx * len * 0.35, fy - ray.dy * len * 0.35);
      ctx.lineTo(fx - px, fy - py);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore(); // unclip

    // Feather the two straight outer lateral boundary edges subtly (while wall stops stay sharp!)
    ctx.lineCap = 'round';
    for (const sideIdx of [0, rimPts.length - 1]) {
      const rp = rimPts[sideIdx];
      const eGrad = ctx.createLinearGradient(ox, oy, rp.x, rp.y);
      eGrad.addColorStop(0, 'rgba(196, 236, 255, 0.22)');
      eGrad.addColorStop(0.55, 'rgba(148, 206, 246, 0.10)');
      eGrad.addColorStop(1, 'rgba(116, 182, 228, 0)');
      ctx.strokeStyle = eGrad;
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(rp.x, rp.y);
      ctx.stroke();
    }

    // Shimmering icy leading-edge arc lip ONLY across contiguous !hitWall segments
    const pulse = 0.82 + 0.18 * Math.sin(time * 11);
    ctx.strokeStyle = `rgba(218, 244, 255, ${(0.30 * pulse).toFixed(3)})`;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    let inOpenSeg = false;
    ctx.beginPath();
    for (let i = 0; i < rimPts.length; i++) {
      const rp = rimPts[i];
      if (!rp.hitWall) {
        if (!inOpenSeg) {
          ctx.moveTo(rp.x, rp.y);
          inOpenSeg = true;
        } else {
          ctx.lineTo(rp.x, rp.y);
        }
      } else {
        inOpenSeg = false;
      }
    }
    ctx.stroke();

    // Continuous overlapping feathered frost pillows along hitWall seams (NO zebra barcode ticks!)
    if (frostWispSprite) {
      ctx.save();
      for (let i = 0; i < rimPts.length; i++) {
        const rp = rimPts[i];
        if (!rp.hitWall) continue;
        const cSize = 36 + 10 * Math.sin(time * 4.5 + i * 0.7);
        ctx.globalAlpha = 0.24;
        ctx.drawImage(frostWispSprite, rp.x - cSize * 0.5, rp.y - cSize * 0.5, cSize, cSize);
      }
      ctx.globalAlpha = 1;
      // Soft continuous feathered frost rim line along contiguous wall hits (zero dots/notches!)
      ctx.strokeStyle = 'rgba(218, 246, 255, 0.36)';
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      let inWallRun = false;
      ctx.beginPath();
      for (let i = 0; i < rimPts.length; i++) {
        const rp = rimPts[i];
        if (rp.hitWall) {
          if (!inWallRun) {
            ctx.moveTo(rp.x, rp.y);
            inWallRun = true;
          } else {
            ctx.lineTo(rp.x, rp.y);
          }
        } else {
          inWallRun = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  function drawFireTrails(fireTrails, map, camX, camY, time) {
    if (!fireTrails || !fireTrails.length) return;
    const ts = (map && map.tileSize) || TILE_SIZE;
    const hasGrid = Boolean(map && map.grid);

    // Build uniform floor-only feathered stamps (zero ctx.stroke capsules, zero triangles!)
    const stamps = [];
    const patches = [];
    for (let i = 0; i < fireTrails.length; i++) {
      const f = fireTrails[i];
      const r = f.radius || 19;
      if (f.x < camX - r - 64 || f.x > camX + viewW + r + 64 ||
          f.y < camY - r - 64 || f.y > camY + viewH + r + 64) {
        continue;
      }
      if (hasGrid && isWallTile(map, Math.floor(f.x / ts), Math.floor(f.y / ts))) {
        continue;
      }
      const maxLife = Math.max(0.01, f.maxLife || 1.85);
      const t = clamp((f.life !== undefined ? f.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const fade = t < 0.30 ? (t / 0.30) : 1;
      const seed = f.seed !== undefined
        ? f.seed
        : ((hash2(Math.floor(f.x * 0.5), Math.floor(f.y * 0.5), 0x41f7) & 0xffff) * 0.017);

      const canLink = !f.chainBreak &&
        f.prevX !== undefined &&
        f.prevY !== undefined &&
        (!hasGrid || !isWallTile(map, Math.floor(f.prevX / ts), Math.floor(f.prevY / ts)));

      if (canLink) {
        const dx = f.x - f.prevX;
        const dy = f.y - f.prevY;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.5 && dist <= 48) {
          const steps = Math.max(1, Math.min(5, Math.ceil(dist / 10)));
          // Skip s=0 to avoid double-stamping joints already covered by previous patch end
          for (let s = 1; s <= steps; s++) {
            const frac = s / steps;
            const sx = f.prevX + dx * frac;
            const sy = f.prevY + dy * frac;
            if (hasGrid && isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts))) continue;
            stamps.push({ x: sx, y: sy, r, t, fade, seed: seed + frac * 3.7, steps });
          }
        } else {
          stamps.push({ x: f.x, y: f.y, r, t, fade, seed, steps: 1 });
        }
      } else {
        stamps.push({ x: f.x, y: f.y, r, t, fade, seed, steps: 1 });
      }
      patches.push({ x: f.x, y: f.y, r, t, fade, seed });
    }
    if (!stamps.length) return;

    // Local spatial density grid (24px cells, 3x3 smoothed) prevents additive white blowout on tight 52px 6-blade orbit rings
    const cellSz = 24;
    const cellCounts = new Map();
    for (let i = 0; i < stamps.length; i++) {
      const st = stamps[i];
      const cx = Math.floor(st.x / cellSz) + 4096;
      const cy = Math.floor(st.y / cellSz) + 4096;
      const key = cx * 8192 + cy;
      cellCounts.set(key, (cellCounts.get(key) || 0) + 1);
    }
    for (let i = 0; i < stamps.length; i++) {
      const st = stamps[i];
      const cx = Math.floor(st.x / cellSz) + 4096;
      const cy = Math.floor(st.y / cellSz) + 4096;
      let sum = 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const w = (ox === 0 && oy === 0) ? 1.0 : 0.42;
          sum += (cellCounts.get((cx + ox) * 8192 + (cy + oy)) || 0) * w;
        }
      }
      const effDensity = sum / 2.2;
      st.dens = clamp(1 / Math.pow(Math.max(1, effDensity * 0.72), 0.76), 0.20, 1.0);
    }

    ctx.save();

    // Pass 1: Soft char/soot bed (scorchSprite, normal blend, zero hard rims)
    if (scorchSprite) {
      for (let i = 0; i < stamps.length; i++) {
        const st = stamps[i];
        const inv = st.steps > 1 ? 1 / Math.sqrt(st.steps) : 1;
        const sz = st.r * 2.45;
        ctx.globalAlpha = 0.15 * st.fade * inv * Math.max(0.45, st.dens);
        ctx.drawImage(scorchSprite, st.x - sz * 0.5, st.y - sz * 0.5 + 1.5, sz, sz);
      }
    }

    // Pass 2: Velvety ember carpet (96x96 cubic-falloff emberBedSprite, normal blend -> unbroken crimson-orange floor glow!)
    if (emberBedSprite) {
      for (let i = 0; i < stamps.length; i++) {
        const st = stamps[i];
        const wobble = Math.sin(time * 8.5 + st.seed * 11) * 0.5 + 0.5;
        const sz = st.r * (2.35 + wobble * 0.22) * (0.65 + 0.35 * st.t);
        const norm = st.steps > 1 ? 0.70 : 1.0;
        ctx.globalAlpha = 0.22 * st.fade * norm * Math.max(0.36, st.dens);
        ctx.drawImage(emberBedSprite, st.x - sz * 0.5, st.y - sz * 0.48, sz, sz);
      }
    }

    // Pass 3: Roaring flickering flame body + Pass 3b fresh molten ignition heart (density-calibrated additive cubic flameSprite!)
    if (flameSprite) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < stamps.length; i++) {
        const st = stamps[i];
        const hotBoost = st.t > 0.45
          ? 0.40 * Math.pow(st.t, 1.08)
          : 0.13 * Math.pow(st.t / 0.45, 1.8);
        if (hotBoost < 0.01) continue;
        const flick = 0.78 + 0.22 * Math.sin(time * 14 + st.seed * 17);
        const swayX = Math.sin(time * 12 + st.seed * 15) * (2.2 + 1.8 * st.dens);
        const liftY = (2.8 + 7.2 * st.t * flick) * (0.72 + 0.28 * st.dens);
        const stretchX = 0.76 + (Math.sin(st.seed * 9.3) * 0.5 + 0.5) * 0.16;
        const stretchY = 1.08 + (Math.cos(st.seed * 7.1) * 0.5 + 0.5) * 0.26;
        const w = st.r * 2.25 * stretchX * (0.65 + 0.35 * flick);
        const h = st.r * 2.25 * stretchY * (0.68 + 0.32 * flick);
        const inv = st.steps > 1 ? 1 / Math.sqrt(st.steps) : 1;
        ctx.globalAlpha = hotBoost * st.fade * inv * st.dens;
        ctx.drawImage(flameSprite, st.x + swayX - w * 0.5, st.y - liftY - h * 0.52, w, h);

        // Pass 3b: Tighter molten gold ignition heart right behind freshly spinning blades (never white-outs!)
        if (st.t > 0.62) {
          const coreAmt = (st.t - 0.62) / 0.38;
          const cw = st.r * 1.18;
          const ch = st.r * 1.28;
          ctx.globalAlpha = 0.26 * coreAmt * st.fade * inv * st.dens;
          ctx.drawImage(flameSprite, st.x + swayX * 0.6 - cw * 0.5, st.y - liftY * 0.65 - ch * 0.52, cw, ch);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    // Pass 4: Soft drifting cooling smoke puffs (smokeSprite, t < 0.50, sparse every 2nd patch)
    if (smokeSprite) {
      for (let i = 0; i < patches.length; i += 2) {
        const p = patches[i];
        if (p.t >= 0.50) continue;
        const cool = 1 - p.t / 0.50;
        const drift = (time * 0.42 + Math.abs(p.seed) * 0.7) % 1;
        const sx = p.x + Math.sin(time * 2.4 + p.seed * 5) * 5;
        const sy = p.y - 4 - drift * 18;
        const sz = p.r * (1.85 + drift * 0.95);
        ctx.globalAlpha = 0.16 * cool * p.fade * (1 - drift * 0.55);
        ctx.drawImage(smokeSprite, sx - sz * 0.5, sy - sz * 0.5, sz, sz);
      }
    }

    // Pass 5: Crisp hot ember sparks (sparse tiny diamond cinders above hot patches t > 0.40)
    ctx.globalAlpha = 1;
    for (let i = 0; i < patches.length; i++) {
      const p = patches[i];
      if (p.t <= 0.40) continue;
      const s = p.seed;
      if ((Math.floor(Math.abs(s) * 13) & 1) !== 0) continue;
      const lifeC = (time * (1.28 + (Math.abs(s) % 0.6)) + s * 3.1) % 1;
      const ex = p.x + Math.sin(time * 5 + s * 2.1 + lifeC * 4) * p.r * 0.48;
      const ey = p.y - 4 - lifeC * 24;
      const ea = (1 - lifeC) * p.fade * 0.88;
      ctx.fillStyle = lifeC < 0.42
        ? `rgba(255, 242, 189, ${ea.toFixed(3)})`
        : `rgba(255, 170, 59, ${(ea * 0.84).toFixed(3)})`;
      const cs = 1.2 + (1 - lifeC) * 1.0;
      ctx.beginPath();
      ctx.moveTo(ex, ey - cs);
      ctx.lineTo(ex + cs * 0.72, ey);
      ctx.lineTo(ex, ey + cs);
      ctx.lineTo(ex - cs * 0.72, ey);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }

  // ---- Main Render Entrypoint ----

  function render(state, time = 0) {
    if (!state || !state.map) return;
    ensureAssets();

    const map = state.map;
    const ts = map.tileSize || TILE_SIZE;
    const cam = state.cam || { x: 0, y: 0, viewW, viewH, shakeX: 0, shakeY: 0 };
    const isTitle = state.mode === GAME_STATES.TITLE;

    // Pure view-space Laser & Blaster refund flash tracking
    const rdt = (lastRenderTime > 0 && time >= lastRenderTime) ? clamp(time - lastRenderTime, 0, 0.1) : 0;
    lastRenderTime = time;
    let laserRefundT = 0;
    let blasterRefundT = 0;
    if (!isTitle && state.mode === GAME_STATES.PLAYING && state.player) {
      const cid = state.player.classId;
      const pw = state.player.weapon || {};
      if (cid === 'laser') {
        lastBlasterAmmo = null;
        lastBlasterSpecialCd = null;
        blasterRefundTimer = 0;
        const currCharge = pw.charge !== undefined ? pw.charge : (pw.maxCharge || 100);
        if (lastLaserCharge !== null && pw.firing && (currCharge - lastLaserCharge) > 4) {
          laserRefundTimer = LASER_REFUND_FLASH_DUR;
        }
        lastLaserCharge = currCharge;
        if (laserRefundTimer > 0) laserRefundTimer = Math.max(0, laserRefundTimer - rdt);
        laserRefundT = clamp(Math.max(pw.laserRefundFlash || 0, laserRefundTimer) / LASER_REFUND_FLASH_DUR, 0, 1);
      } else if (cid === 'blaster') {
        lastLaserCharge = null;
        laserRefundTimer = 0;
        const currAmmo = pw.ammo ?? 0;
        const currSCd = pw.specialCooldown ?? 0;
        if (!pw.reloading && lastBlasterAmmo !== null && currAmmo > lastBlasterAmmo) {
          blasterRefundTimer = BLASTER_REFUND_FLASH_DUR;
        }
        if (lastBlasterSpecialCd !== null && (lastBlasterSpecialCd - currSCd) > Math.max(0.05, rdt + 0.03)) {
          blasterRefundTimer = BLASTER_REFUND_FLASH_DUR;
        }
        lastBlasterAmmo = currAmmo;
        lastBlasterSpecialCd = currSCd;
        if (blasterRefundTimer > 0) blasterRefundTimer = Math.max(0, blasterRefundTimer - rdt);
        blasterRefundT = clamp(Math.max(pw.blasterRefundFlash || 0, blasterRefundTimer) / BLASTER_REFUND_FLASH_DUR, 0, 1);
      } else {
        lastLaserCharge = null;
        laserRefundTimer = 0;
        lastBlasterAmmo = null;
        lastBlasterSpecialCd = null;
        blasterRefundTimer = 0;
      }
    } else {
      lastLaserCharge = null;
      laserRefundTimer = 0;
      lastBlasterAmmo = null;
      lastBlasterSpecialCd = null;
      blasterRefundTimer = 0;
    }

    // Gentle cinematic pan over the procedural courtyard on the Title screen
    let camX = cam.x || 0;
    let camY = cam.y || 0;
    if (isTitle) {
      const centerX = (map.spawn ? map.spawn.x : map.width * 0.5) - viewW * 0.5;
      const centerY = (map.spawn ? map.spawn.y : map.height * 0.5) - viewH * 0.5;
      const maxX = Math.max(0, map.width - viewW);
      const maxY = Math.max(0, map.height - viewH);
      const panAmpX = Math.min(220, maxX * 0.35);
      const panAmpY = Math.min(130, maxY * 0.35);
      titlePanX = clamp(centerX + Math.sin(time * 0.21) * panAmpX, 0, maxX);
      titlePanY = clamp(centerY + Math.cos(time * 0.16) * panAmpY, 0, maxY);
      camX = Math.round(titlePanX);
      camY = Math.round(titlePanY);
    } else {
      camX = Math.round(camX + (cam.shakeX || 0));
      camY = Math.round(camY + (cam.shakeY || 0));
    }

    // Clear viewport in DPR space
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.void;
    ctx.fillRect(0, 0, viewW, viewH);

    // Visible tile range (padded to catch casting shadows from walls slightly outside edges)
    const startCol = Math.max(0, Math.floor((camX - 28) / ts));
    const endCol = Math.min(map.cols - 1, Math.ceil((camX + viewW + 28) / ts));
    const startRow = Math.max(0, Math.floor((camY - 28) / ts));
    const endRow = Math.min(map.rows - 1, Math.ceil((camY + viewH + 28) / ts));

    // World space transform
    ctx.save();
    ctx.translate(-camX, -camY);

    // 1) Textured Basalt Floor Slabs
    const grid = map.grid;
    const variant = map.variant;
    const cols = map.cols;
    for (let row = startRow; row <= endRow; row++) {
      const y = row * ts;
      for (let col = startCol; col <= endCol; col++) {
        const idx = row * cols + col;
        const x = col * ts;
        if (grid[idx] === TILE_WALL) continue;
        const v = variant ? (variant[idx] & 15) : (hash2(col, row, map.seed || 1) & 15);
        const ax = (v % ATLAS_COLS) * ts;
        const ay = Math.floor(v / ATLAS_COLS) * ts;
        ctx.drawImage(floorAtlas, ax, ay, ts, ts, x, y, ts, ts);
      }
    }

    // 2) Spawn Plaza Brass Inlay & Procedural Floor Props
    drawSpawnPlaza(map);
    drawProps(map, camX, camY, time);

    // 3) Persistent Combat Decals (under shadows & entities)
    drawDecals(state.decals, camX, camY);

    // 3.5) Glaive Ignited Fire Trails (5-layer continuous molten ribbons, floor-only, under wall shadows & extruded wall tops)
    drawFireTrails(state.fireTrails, map, camX, camY, time);

    // 4) Wall Cast Shadows (SE directional, seamless composite)
    ctx.restore();
    drawWallShadows(map, startCol, endCol, startRow, endRow, camX, camY);
    ctx.save();
    ctx.translate(-camX, -camY);

    // 5) 2.5D Extruded Brutalist Walls
    drawWalls(map, startCol, endCol, startRow, endRow);

    // 5.5) Mortar Ground Telegraphs & Airborne Shell Ground Shadows (under entities, visible at wall edges)
    drawLobTelegraphs(state.lobs, camX, camY, time);

    // 5.7) Engineer Proximity Mines (on floor, under entities)
    drawMines(state.mines, camX, camY, time);

    // 5.8) Cryo Frost Mist Cone (wall-occluded mist under entities)
    if (state.player && !isTitle) {
      drawCryoCone(state, time);
    }

    // 6) Sword Crescent Smears (ground-hugging sweep behind/around player, culled strictly to viewport)
    const swordBuffed = Boolean(
      state.player &&
      state.player.classId === 'sword' &&
      (state.player.weapon?.specialActive || state.player.weapon?.swordBuffActive)
    );
    const glaiveIgnited = Boolean(
      state.player &&
      state.player.classId === 'glaive' &&
      (state.player.weapon?.specialActive || state.player.weapon?.glaiveFireActive)
    );
    drawSlashes(state.slashes, camX, camY, swordBuffed);

    // 6.5) Player Dash Afterimages (ghost trail behind player)
    if (!isTitle) {
      drawAfterimages(state.afterimages, camX, camY);
    }

    // 6.8) Engineer Autonomous LOS Sentries
    drawTurrets(state.turrets, camX, camY, time);

    // 7) Enemies (with weapon-tinted hit-flash, cyan crystal encasement, chill rime ticks & micro HP bars)
    const enemies = state.enemies;
    if (enemies) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.x < camX - 60 || e.x > camX + viewW + 60 || e.y < camY - 60 || e.y > camY + viewH + 60) continue;
        drawEnemy(e, time);
      }
    }

    // 8) Player (8 class-distinct silhouettes + reload / dash / Overdrive / ignited dock / laser & blaster refund pulses)
    const swordPhaseDashing = Boolean(
      state.player &&
      !isTitle &&
      state.player.classId === 'sword' &&
      ((state.player.dashTimer || 0) > 0 || (state.phaseTrails && state.phaseTrails.some((pt) => (pt.life || 0) > 0.08)))
    );
    if (state.player && !isTitle && !swordPhaseDashing) {
      drawPlayer(state.player, time, state.blades, laserRefundT, blasterRefundT);
    }

    // 9) Projectiles (ricochet bolts w/ seam-clamped flares, shards, turret rivets, spitter orbs)
    drawProjectiles(state.projectiles, map, camX, camY, time);

    // 10) Particles (sparks, stone chips, puffs, blood — strictly viewport-culled!)
    drawParticles(state.particles, camX, camY);

    // 10.5) Detonation Shockwave Rings (all classes, readable on walls)
    drawShockwaves(state.shockwaves, camX, camY);

    // 11) ABOVE-WALL Signature Laser Beam (clearly pierces basalt walls!)
    if (state.player && !isTitle) {
      drawLaserBeam(state, time, laserRefundT);
    }

    // 11.2) ABOVE-WALL Sword Wide Wall-Phasing Slash-Dash Trails (clearly cuts through walls!)
    drawPhaseTrails(state.phaseTrails, map, camX, camY, time);

    // 11.25) Sword Hero rendered crisply on top during Space wall-phasing lunge & aftermath fade
    if (swordPhaseDashing) {
      drawPlayer(state.player, time, state.blades, laserRefundT, blasterRefundT);
    }

    // 11.3) ABOVE-WALL Glaive Spinning, Ignited & Returning Razor Blades (recall slices through walls + wall-grind sparks!)
    drawBlades(state.blades, state.player, camX, camY, time, map, glaiveIgnited);

    // 11.4) ABOVE-WALL Tesla Chain Lightning Arcs & Storm Call Sky Strikes
    drawArcs(state.arcs, camX, camY, time);

    // 11.5) ABOVE-WALL Mortar Shells (parabolic arcs clearly soaring over solid walls!)
    drawLobShells(state.lobs, camX, camY, time);

    // 12) Floating Damage Numbers (above walls, culled to visible viewport, anti-overlap + exclusions)
    drawPopups(state.popups, camX, camY, state);

    ctx.restore();

    // 13) Ambient Courtyard Atmosphere (dust motes, sunlight wash, vignette, low-HP glow)
    drawAtmosphere(state, time);

    // 14) Spawner-ONLY Off-Screen Beacons & Tactical Minimap Overlay (hidden on Title screen)
    if (!isTitle) {
      drawSpawnerBeacons(state, camX, camY, time);
      drawMinimap(state, camX, camY, time);
    }
  }

  return { resize, render };
}
