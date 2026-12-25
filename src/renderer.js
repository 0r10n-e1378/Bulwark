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

  function ensureAssets() {
    if (!floorAtlas) floorAtlas = buildFloorAtlas();
    if (!wallCapAtlas) wallCapAtlas = buildWallCapAtlas();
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
      // Hunched crimson-rust carapace hound with sweeping pincer blades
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
        ctx.fillStyle = flash ? '#fff6e8' : '#ebe1d0';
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
      ctx.fillStyle = flash ? '#fff4e4' : '#c93c31';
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
        ctx.fillStyle = flash ? '#fff6e8' : '#262b31';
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
      ctx.fillStyle = flash ? '#fff4e4' : '#353b42';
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
        ctx.fillStyle = flash ? '#ffffff' : '#4a5159';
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
      ctx.fillStyle = flash ? '#fff6e8' : '#d6c294';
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
      ctx.fillStyle = flash ? '#fff6e8' : '#b8761c';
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
          ctx.fillStyle = flash ? '#fff6e8' : '#2a2724';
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
      ctx.fillStyle = flash ? '#fff4e4' : '#9c5228';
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
      ctx.fillStyle = flash ? '#fff6e8' : '#23201e';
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

        ctx.strokeStyle = flash ? '#fff6e8' : '#4a3530';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (r * 0.48), Math.sin(a) * (r * 0.48));
        ctx.lineTo(fx, fy);
        ctx.stroke();

        // Bolted anchor footpad rivet
        ctx.fillStyle = flash ? '#ffffff' : '#9c7344';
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
      ctx.fillStyle = flash ? '#fff4e4' : '#2e2523';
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
      ctx.fillStyle = flash ? '#fff6e8' : '#e86a4a';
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
    if (frozen) {
      // Encased in a translucent jagged hexagonal ice prism
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate((e.id || 0) * 0.45);
      const ir = r * 1.32;
      const ig = ctx.createRadialGradient(-ir * 0.25, -ir * 0.25, 2, 0, 0, ir * 1.1);
      ig.addColorStop(0, 'rgba(232, 248, 255, 0.52)');
      ig.addColorStop(0.55, 'rgba(126, 184, 232, 0.36)');
      ig.addColorStop(1, 'rgba(72, 134, 186, 0.48)');
      ctx.fillStyle = ig;
      ctx.strokeStyle = 'rgba(220, 244, 255, 0.92)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const rad = ir * (k % 2 === 0 ? 1.06 : 0.88);
        const ix = Math.cos(a) * rad;
        const iy = Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(ix, iy);
        else ctx.lineTo(ix, iy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner crystal facet glare lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-ir * 0.45, -ir * 0.32);
      ctx.lineTo(ir * 0.1, -ir * 0.72);
      ctx.lineTo(ir * 0.4, -ir * 0.1);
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

  function drawPlayer(player, time) {
    const classId = player.classId || 'laser';
    const classDef = CLASSES[classId] || CLASSES.laser;
    const r = player.radius || classDef.radius || 15;
    const weapon = player.weapon || {};
    const flash = (player.hurtFlash || 0) > 0;
    const dashing = (player.dashTimer || 0) > 0;
    const phaseDashing = classId === 'sword' && !!weapon.specialActive;
    const invulnBlink = !dashing && !phaseDashing && (player.invulnTimer || 0) > 0 && Math.floor(time * 20) % 2 === 0;
    const speedMag = Math.hypot(player.vx || 0, player.vy || 0);
    const moveFactor = clamp(speedMag / 160, 0, 1);
    const stride = Math.sin(player.stepPhase || 0) * 6.5 * moveFactor;

    // Contact shadow ellipse
    ctx.fillStyle = 'rgba(8, 10, 12, 0.52)';
    ctx.beginPath();
    ctx.ellipse(player.x + 2, player.y + 6, r * 1.05, r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sword Phase-Dash blazing gold-ivory aura halo
    if (phaseDashing) {
      const pdx = Math.cos(player.angle || 0);
      const pdy = Math.sin(player.angle || 0);
      ctx.save();
      const pGrad = ctx.createRadialGradient(player.x, player.y, r * 0.3, player.x, player.y, r + 24);
      pGrad.addColorStop(0, 'rgba(255, 250, 224, 0.38)');
      pGrad.addColorStop(0.55, 'rgba(240, 201, 110, 0.36)');
      pGrad.addColorStop(1, 'rgba(240, 201, 110, 0)');
      ctx.fillStyle = pGrad;
      ctx.beginPath();
      ctx.arc(player.x, player.y, r + 24, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 248, 220, 0.94)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(player.x, player.y, r + 8, 0, Math.PI * 2);
      ctx.stroke();

      // Forward spear-tip blade flare
      ctx.fillStyle = 'rgba(255, 247, 212, 0.92)';
      ctx.beginPath();
      ctx.moveTo(player.x + pdx * (r + 30), player.y + pdy * (r + 30));
      ctx.lineTo(player.x - pdy * 12, player.y + pdx * 12);
      ctx.lineTo(player.x - pdx * 10, player.y - pdy * 10);
      ctx.lineTo(player.x + pdy * 12, player.y - pdx * 12);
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

    // Diegetic Laser Charge Arc hugging the back side of the player!
    if (classId === 'laser') {
      const maxCharge = weapon.maxCharge || 100;
      const chargeRatio = clamp((weapon.charge !== undefined ? weapon.charge : maxCharge) / maxCharge, 0, 1);
      const backAngle = player.angle + Math.PI;
      const span = Math.PI * 0.68;
      const arcR = r + 11;

      ctx.save();
      ctx.lineCap = 'round';
      // Backing track
      ctx.strokeStyle = 'rgba(14, 18, 20, 0.72)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(player.x, player.y, arcR, backAngle - span / 2, backAngle + span / 2);
      ctx.stroke();

      // Filled charge gauge
      const overheated = !!weapon.overheated;
      const fillCol = overheated
        ? (Math.sin(time * 18) > 0 ? '#ff6a45' : '#b84228')
        : (chargeRatio < 0.25 ? '#f0a63b' : '#58e2f5');
      if (chargeRatio > 0.01) {
        ctx.strokeStyle = fillCol;
        ctx.lineWidth = 3;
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
      // Ivory-steel magnetic disc-dock harness on back (2x3 slots for up to 6 blades!)
      const maxB = weapon.maxBlades || CLASSES.glaive?.maxBlades || 6;
      const docked = weapon.bladesDocked !== undefined ? weapon.bladesDocked : maxB;
      ctx.fillStyle = flash ? '#fff6e8' : '#323638';
      ctx.strokeStyle = '#121516';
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
          ctx.fillStyle = k < docked ? '#ebe6d8' : '#1b1f20';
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
      // Broad steel blade
      ctx.fillStyle = flash ? '#ffffff' : '#e6e1d3';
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
        ctx.fillStyle = '#e6b85a';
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

  function drawProjectiles(projectiles, time) {
    if (!projectiles || !projectiles.length) return;
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      const isEnemy = p.owner === 'enemy' || p.fromEnemy || p.isEnemy || p.team === 'enemy';
      const r = p.radius || (isEnemy ? 6 : 5);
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
        // Razor-sharp armor-piercing Blaster ricochet needle lance + multi-segment vertex trail
        const trail = p.trail && p.trail.length > 0 ? p.trail : null;
        const bounced = (p.bounces || 0) > 0;
        const perpX = -ny;
        const perpY = nx;
        const tipX = p.x + nx * (r * 2.15);
        const tipY = p.y + ny * (r * 2.15);
        const shoulderX = p.x - nx * (r * 0.18);
        const shoulderY = p.y - ny * (r * 0.18);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // 1) Multi-segment ricochet trail through recent bounce vertices
        if (trail && trail.length >= 1) {
          const count = trail.length;
          for (let v = 0; v < count; v++) {
            const p0 = trail[v];
            const p1 = v + 1 < count ? trail[v + 1] : { x: p.x, y: p.y };
            const f = (v + 1) / count; // 0..1 older -> newer
            // Outer copper-amber streak scaled cleanly to bolt radius
            ctx.strokeStyle = hexToRgba(C.blasterTrail, 0.12 + f * 0.44);
            ctx.lineWidth = (Math.max(1.2, r * 0.2) + f * (r * 0.44)) * (bounced ? 1.12 : 1);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();

            // Crisp bright inner core ribbon
            ctx.strokeStyle = hexToRgba(bounced ? '#ffe49e' : C.blasterBody, 0.22 + f * 0.7);
            ctx.lineWidth = Math.max(0.8, r * 0.12) + f * (r * 0.22);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();

            // Electric glint star ONLY at actual wall ricochet direction-change corners
            if (v > 0 && v < count) {
              const prev = trail[v - 1];
              const d0x = p0.x - prev.x;
              const d0y = p0.y - prev.y;
              const d1x = p1.x - p0.x;
              const d1y = p1.y - p0.y;
              const l0 = Math.hypot(d0x, d0y);
              const l1 = Math.hypot(d1x, d1y);
              if (l0 > 0.5 && l1 > 0.5 && (d0x * d1x + d0y * d1y) / (l0 * l1) < 0.92) {
                ctx.fillStyle = `rgba(255, 246, 210, ${(0.42 + f * 0.54).toFixed(3)})`;
                const g = 3.8 + f * (r * 0.45);
                ctx.beginPath();
                ctx.moveTo(p0.x, p0.y - g); ctx.lineTo(p0.x + 1.3, p0.y - 1.3);
                ctx.lineTo(p0.x + g, p0.y); ctx.lineTo(p0.x + 1.3, p0.y + 1.3);
                ctx.lineTo(p0.x, p0.y + g); ctx.lineTo(p0.x - 1.3, p0.y + 1.3);
                ctx.lineTo(p0.x - g, p0.y); ctx.lineTo(p0.x - 1.3, p0.y - 1.3);
                ctx.closePath();
                ctx.fill();
              }
            }
          }
        } else {
          // Fallback sleek linear-gradient tail if no vertex array supplied
          const tx = p.x - nx * (r * 6);
          const ty = p.y - ny * (r * 6);
          const grad = ctx.createLinearGradient(tx, ty, tipX, tipY);
          grad.addColorStop(0, hexToRgba(C.blasterTrail, 0));
          grad.addColorStop(0.55, hexToRgba(C.blasterBody, 0.65));
          grad.addColorStop(1, C.blasterCore);
          ctx.strokeStyle = grad;
          ctx.lineWidth = r * 0.72;
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }

        // 2) Tight piercing heat halo (brightens after ricochet bank shot!)
        const glowR = r * (bounced ? 2.15 : 1.75);
        const headGlow = ctx.createRadialGradient(p.x, p.y, 0.4, p.x, p.y, glowR);
        headGlow.addColorStop(0, bounced ? 'rgba(255, 252, 232, 0.85)' : 'rgba(255, 244, 207, 0.68)');
        headGlow.addColorStop(0.48, 'rgba(242, 159, 61, 0.34)');
        headGlow.addColorStop(1, 'rgba(201, 93, 34, 0)');
        ctx.fillStyle = headGlow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
        ctx.fill();

        // 3) Slender meaty armor-piercing copper-amber chevron sleeve
        const sleeveTailX = p.x - nx * (r * 3.3);
        const sleeveTailY = p.y - ny * (r * 3.3);
        const sleeveW = r * 0.56;
        ctx.fillStyle = bounced ? '#ffcf6e' : C.blasterBody;
        ctx.beginPath();
        ctx.moveTo(sleeveTailX, sleeveTailY);
        ctx.lineTo(shoulderX + perpX * sleeveW, shoulderY + perpY * sleeveW);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(shoulderX - perpX * sleeveW, shoulderY - perpY * sleeveW);
        ctx.closePath();
        ctx.fill();

        // 4) Razor-sharp ivory needle core
        const coreTailX = p.x - nx * (r * 2.6);
        const coreTailY = p.y - ny * (r * 2.6);
        const coreW = r * 0.25;
        ctx.fillStyle = '#fff9e6';
        ctx.beginPath();
        ctx.moveTo(coreTailX, coreTailY);
        ctx.lineTo(shoulderX + perpX * coreW, shoulderY + perpY * coreW);
        ctx.lineTo(tipX + nx * (r * 0.36), tipY + ny * (r * 0.36));
        ctx.lineTo(shoulderX - perpX * coreW, shoulderY - perpY * coreW);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
    }
  }

  function drawSlashes(slashes) {
    if (!slashes || !slashes.length) return;
    for (let i = 0; i < slashes.length; i++) {
      const s = slashes[i];
      const maxLife = s.maxLife || s.duration || 0.16;
      const life = s.age !== undefined
        ? Math.max(0, maxLife - s.age)
        : (s.life !== undefined ? s.life : (s.timer !== undefined ? s.timer : maxLife));
      const t = clamp(life / maxLife, 0, 1);
      if (t <= 0) continue;

      const angle = s.angle || 0;
      const arc = s.arcAngle || s.arc || Math.PI * 0.95;
      const outerR = s.radius || s.range || 112;
      const dir = s.dir || 1;
      const progress = 1 - t;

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

      // Soft outer amber smear halo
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
        const thick = (36 + 18 * t) * Math.pow(f, 0.72);
        const rr = Math.max(16, outerR - thick);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(240, 180, 78, ${(t * 0.34).toFixed(3)})`;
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
        const thick = (24 + 10 * t) * Math.pow(f, 0.85);
        const rr = Math.max(20, outerR - thick);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(240, 211, 140, ${(t * 0.72).toFixed(3)})`;
      ctx.fill();

      // Dark dramatic speed-lines inside smear
      ctx.strokeStyle = `rgba(24, 20, 16, ${(t * 0.35).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, outerR - 14, Math.min(tailA, headA) + 0.08, Math.max(tailA, headA) - 0.14);
      ctx.stroke();

      // Crisp ivory-white leading edge razor arc
      ctx.strokeStyle = `rgba(255, 249, 228, ${(t * 0.96).toFixed(3)})`;
      ctx.lineWidth = 3 + t * 3.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      const leadTail = headA - (headA - tailA) * 0.78;
      ctx.arc(0, 0, outerR - 1, Math.min(leadTail, headA), Math.max(leadTail, headA));
      ctx.stroke();

      // Sharp tip glint star
      const gx = Math.cos(headA) * outerR;
      const gy = Math.sin(headA) * outerR;
      ctx.fillStyle = `rgba(255, 250, 232, ${t.toFixed(3)})`;
      const gl = 6 + t * 10;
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

  function drawParticles(particles) {
    if (!particles || !particles.length) return;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const maxLife = p.maxLife || 0.4;
      const t = clamp((p.life !== undefined ? p.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const sz = p.size || p.radius || 3;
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

  function drawLaserBeam(state, time) {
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

    // 1) Wide soft cyan atmospheric bloom (DRAWN ON TOP OF WALLS!)
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(36, 166, 194, ${(0.16 + widthRatio * 0.14).toFixed(3)})`;
    ctx.lineWidth = widthBase * 3.4;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // 2) Secondary cyan halo
    ctx.strokeStyle = `rgba(71, 213, 232, ${(0.30 + widthRatio * 0.18).toFixed(3)})`;
    ctx.lineWidth = widthBase * 2.05;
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

    // 5) Crisp #ffffff hot core (swells cleanly from razor line to blazing cannon core)
    ctx.strokeStyle = C.laserCore;
    ctx.lineWidth = Math.max(2.2, widthBase * 0.56);
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // 6) Wall-pierce refraction halos where the beam literally slices straight over solid basalt walls!
    if (map && map.grid) {
      const ts = map.tileSize || TILE_SIZE;
      const sampleStep = 14;
      let prevWall = false;
      for (let d = 12; d <= len - 4; d += sampleStep) {
        const sx = mx + dx * d;
        const sy = my + dy * d;
        const inWall = isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts));
        if (inWall !== prevWall) {
          // Entry / exit pierce diamond ring across wall edge scaled to beam width
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(angle);
          ctx.strokeStyle = `rgba(215, 254, 255, ${(0.82 + widthRatio * 0.16).toFixed(3)})`;
          ctx.lineWidth = 1.6 + widthRatio * 1.4;
          const haloRy = Math.max(6, widthBase * 0.95 + Math.sin(time * 28 + d) * (1.8 + widthRatio * 2.4));
          ctx.beginPath();
          ctx.ellipse(0, 0, 3 + widthRatio * 3.5, haloRy, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
          prevWall = inWall;
        } else if (inWall && (Math.floor(d / sampleStep) % 3 === 0)) {
          // Subtle glowing burn stripe inside wall body
          const burnR = 10 + widthBase * 1.15;
          const wg = ctx.createRadialGradient(sx, sy, 1, sx, sy, burnR);
          wg.addColorStop(0, `rgba(195, 252, 255, ${(0.34 + widthRatio * 0.22).toFixed(3)})`);
          wg.addColorStop(1, 'rgba(36, 166, 194, 0)');
          ctx.fillStyle = wg;
          ctx.beginPath();
          ctx.arc(sx, sy, burnR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 7) Rotating emitter muzzle flare (scales dramatically with width)
    ctx.save();
    ctx.translate(mx, my);
    const muzzleR = 14 + widthBase * 1.15;
    const mg = ctx.createRadialGradient(0, 0, 1, 0, 0, muzzleR);
    mg.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    mg.addColorStop(0.35, `rgba(107, 232, 245, ${(0.58 + widthRatio * 0.24).toFixed(3)})`);
    mg.addColorStop(1, 'rgba(36, 166, 194, 0)');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(0, 0, muzzleR, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate(time * 7);
    ctx.fillStyle = '#ffffff';
    const ms = 5.5 + widthBase * 0.48 + Math.sin(time * 38) * (1.2 + widthRatio * 1.6);
    const mInner = 1.6 + widthRatio * 2.2;
    ctx.beginPath();
    ctx.moveTo(0, -ms); ctx.lineTo(mInner, -mInner);
    ctx.lineTo(ms, 0); ctx.lineTo(mInner, mInner);
    ctx.lineTo(0, ms); ctx.lineTo(-mInner, mInner);
    ctx.lineTo(-ms, 0); ctx.lineTo(-mInner, -mInner);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 8) Growing tip diamond flare (scales with length AND width)
    ctx.save();
    ctx.translate(tx, ty);
    const lenRatio = clamp((len - (weapon.laserMinLen || 110)) / Math.max(1, (weapon.laserMaxLen || 900) - (weapon.laserMinLen || 110)), 0, 1);
    const tipR = 10 + lenRatio * 8 + widthBase * 1.15 + Math.sin(time * 32) * (1.8 + widthRatio * 2.2);
    const tg = ctx.createRadialGradient(0, 0, 1, 0, 0, tipR);
    tg.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    tg.addColorStop(0.35, `rgba(107, 232, 245, ${(0.56 + widthRatio * 0.24).toFixed(3)})`);
    tg.addColorStop(1, 'rgba(36, 166, 194, 0)');
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.arc(0, 0, tipR, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(Math.PI * 0.25 - time * 5.5);
    const ts2 = 4.5 + lenRatio * 2.5 + widthBase * 0.42;
    const tInner = 1.4 + widthRatio * 2.0;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -ts2); ctx.lineTo(tInner, -tInner);
    ctx.lineTo(ts2, 0); ctx.lineTo(tInner, tInner);
    ctx.lineTo(0, ts2); ctx.lineTo(-tInner, tInner);
    ctx.lineTo(-ts2, 0); ctx.lineTo(-tInner, -tInner);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 9) Enemy contact sparks at every hit point in weapon.laserHitPoints (only visible ones)
    const hits = weapon.laserHitPoints;
    if (hits && hits.length) {
      const hitGlowR = 12 + widthBase * 0.72;
      const hitCross = 7 + widthBase * 0.36;
      const cam = state.cam || { x: 0, y: 0 };
      const minX = (cam.x || 0) - 40;
      const maxX = (cam.x || 0) + viewW + 40;
      const minY = (cam.y || 0) - 40;
      const maxY = (cam.y || 0) + viewH + 40;
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        if (h.x < minX || h.x > maxX || h.y < minY || h.y > maxY) continue;
        ctx.save();
        ctx.translate(h.x, h.y);
        const hg = ctx.createRadialGradient(0, 0, 1, 0, 0, hitGlowR);
        hg.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
        hg.addColorStop(0.4, 'rgba(107, 232, 245, 0.72)');
        hg.addColorStop(1, 'rgba(36, 166, 194, 0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(0, 0, hitGlowR, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(time * 14 + i * 1.1);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6 + widthRatio * 1.1;
        ctx.beginPath();
        ctx.moveTo(-hitCross, 0); ctx.lineTo(hitCross, 0);
        ctx.moveTo(0, -hitCross); ctx.lineTo(0, hitCross);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // ---- Floating Damage Popups ----

  function drawPopups(popups, camX, camY) {
    if (!popups || !popups.length) return;
    const minX = camX - 24;
    const maxX = camX + viewW + 24;
    const minY = camY - 24;
    const maxY = camY + viewH + 24;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < popups.length; i++) {
      const p = popups[i];
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      const maxLife = p.maxLife || 0.65;
      const life = p.life !== undefined ? p.life : maxLife;
      const t = clamp(life / maxLife, 0, 1);
      if (t <= 0) continue;

      const age = 1 - t;
      const popScale = age < 0.16 ? 0.7 + (age / 0.16) * 0.55 : Math.max(0.85, 1.25 - (age - 0.16) * 0.5);
      const isCrit = !!p.crit || (typeof p.value === 'number' && p.value >= 75) || (p.scale && p.scale > 1.05);
      const userScale = p.scale || 1;
      const fontSize = Math.round((isCrit ? 15 : 13) * userScale * popScale);
      ctx.font = `700 ${fontSize}px "IBM Plex Mono", "JetBrains Mono", ui-monospace, monospace`;
      ctx.globalAlpha = t < 0.35 ? t / 0.35 : 1;

      const txt = p.text !== undefined ? String(p.text) : String(Math.round(p.value || 0));
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(12, 14, 15, 0.92)';
      ctx.strokeText(txt, p.x, p.y);
      ctx.fillStyle = p.color || (isCrit ? '#ffe18c' : '#ebe6d8');
      ctx.fillText(txt, p.x, p.y);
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
    const minX = camX - 48;
    const maxX = camX + viewW + 48;
    const minY = camY - 48;
    const maxY = camY + viewH + 48;

    for (let i = 0; i < afterimages.length; i++) {
      const a = afterimages[i];
      if (a.x < minX || a.x > maxX || a.y < minY || a.y > maxY) continue;
      const maxLife = a.maxLife || 0.22;
      const t = clamp((a.life !== undefined ? a.life : maxLife) / Math.max(0.01, maxLife), 0, 1);
      if (t <= 0) continue;

      const classDef = CLASSES[a.classId] || CLASSES.laser;
      const accent = classDef.accent || C.amber;
      const r = classDef.radius || 15;
      const shoulderH = a.classId === 'sword' ? 28 : 24;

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
      const isCryo = kind === 'cryo_snap' || kind === 'cryo_shatter';
      const isStorm = kind === 'storm_hit';
      const isTeslaZap = kind === 'tesla_zap';
      const isMine = kind === 'mine' || kind === 'scrap';

      ctx.save();
      ctx.translate(sw.x, sw.y);

      if (isRepulse) {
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
      } else if (isCryo) {
        // Crystalline frosted steel-ice sonic snap / shatter ring
        const spikes = kind === 'cryo_snap' ? 12 : 6;
        ctx.strokeStyle = `rgba(126, 184, 232, ${(t * 0.88).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.4, (kind === 'cryo_snap' ? 7 : 4.5) * t);
        ctx.beginPath();
        for (let k = 0; k <= spikes * 2; k++) {
          const a = (k / (spikes * 2)) * Math.PI * 2 + prog * 0.15;
          const rr = k % 2 === 0 ? currR * 1.07 : currR * 0.9;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.strokeStyle = `rgba(232, 248, 255, ${(t * 0.95).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.2 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.82, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isTeslaZap) {
        // Compact electric volt-lime jagged AoE zap mini-ring on chained enemies
        if (prog < 0.45) {
          const fa = (1 - prog / 0.45) * 0.34;
          const zg = ctx.createRadialGradient(0, 0, 1, 0, 0, currR);
          zg.addColorStop(0, `rgba(244, 255, 208, ${fa.toFixed(3)})`);
          zg.addColorStop(0.65, `rgba(166, 204, 69, ${(fa * 0.55).toFixed(3)})`);
          zg.addColorStop(1, 'rgba(166, 204, 69, 0)');
          ctx.fillStyle = zg;
          ctx.beginPath();
          ctx.arc(0, 0, currR, 0, Math.PI * 2);
          ctx.fill();
        }
        const pts = 16;
        ctx.strokeStyle = `rgba(166, 204, 69, ${(t * 0.94).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.2, 4.2 * t);
        ctx.beginPath();
        for (let k = 0; k < pts; k++) {
          const a = (k / pts) * Math.PI * 2 + prog * 0.4;
          const rr = currR * (k % 2 === 0 ? 1.09 : 0.88);
          if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
          else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.strokeStyle = `rgba(248, 255, 224, ${(t * 0.98).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.9, 1.8 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.72, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isStorm) {
        // Volt-lime crackling EMP discharge ring (Tesla Storm Call impact)
        ctx.strokeStyle = `rgba(166, 204, 69, ${(t * 0.92).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, 6 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(242, 255, 202, ${(t * 0.96).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 2.2 * t);
        ctx.beginPath();
        ctx.arc(0, 0, currR * 0.72, 0, Math.PI * 2);
        ctx.stroke();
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
    const pad = 48;
    const minX = camX - pad;
    const maxX = camX + viewW + pad;
    const minY = camY - pad;
    const maxY = camY + viewH + pad;
    const ts = (map && map.tileSize) || TILE_SIZE;

    for (let i = 0; i < phaseTrails.length; i++) {
      const tr = phaseTrails[i];
      // Fast segment AABB cull against viewport
      const segMinX = Math.min(tr.x0, tr.x1);
      const segMaxX = Math.max(tr.x0, tr.x1);
      const segMinY = Math.min(tr.y0, tr.y1);
      const segMaxY = Math.max(tr.y0, tr.y1);
      if (segMaxX < minX || segMinX > maxX || segMaxY < minY || segMinY > maxY) continue;

      const maxLife = Math.max(0.01, tr.maxLife || 0.34);
      const t = clamp((tr.life !== undefined ? tr.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const dx = tr.x1 - tr.x0;
      const dy = tr.y1 - tr.y0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const px = -ny;
      const py = nx;
      const angle = Math.atan2(dy, dx);
      const baseCol = tr.color || C.swordBlade;

      ctx.save();
      ctx.lineCap = 'round';

      // Wide warm golden ambient haze (DRAWN ABOVE WALLS!)
      ctx.strokeStyle = hexToRgba(baseCol, t * 0.34);
      ctx.lineWidth = Math.max(4, 34 * t);
      ctx.beginPath();
      ctx.moveTo(tr.x0, tr.y0);
      ctx.lineTo(tr.x1, tr.y1);
      ctx.stroke();

      // Mid tapered gold slice ribbon
      const midW = Math.max(2, 16 * t);
      ctx.fillStyle = hexToRgba(baseCol, t * 0.78);
      ctx.beginPath();
      ctx.moveTo(tr.x0, tr.y0);
      ctx.lineTo(tr.x0 + nx * (len * 0.86) + px * midW, tr.y0 + ny * (len * 0.86) + py * midW);
      ctx.lineTo(tr.x1, tr.y1);
      ctx.lineTo(tr.x0 + nx * (len * 0.86) - px * midW, tr.y0 + ny * (len * 0.86) - py * midW);
      ctx.closePath();
      ctx.fill();

      // Parallel dark/bright speed-cut echo streaks
      ctx.strokeStyle = `rgba(255, 250, 224, ${(t * 0.65).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, 2.2 * t);
      for (const side of [-1, 1]) {
        const off = side * (9 + (1 - t) * 8);
        ctx.beginPath();
        ctx.moveTo(tr.x0 + px * off, tr.y0 + py * off);
        ctx.lineTo(tr.x1 + px * (off * 0.5), tr.y1 + py * (off * 0.5));
        ctx.stroke();
      }

      // Razor-white core cut
      ctx.strokeStyle = `rgba(255, 250, 232, ${(t * 0.98).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, 5.5 * t);
      ctx.beginPath();
      ctx.moveTo(tr.x0, tr.y0);
      ctx.lineTo(tr.x1, tr.y1);
      ctx.stroke();

      // Wall-entry & exit fracture sparks where the slice cuts straight through solid basalt walls!
      if (map && map.grid) {
        const step = 12;
        let prevWall = isWallTile(map, Math.floor(tr.x0 / ts), Math.floor(tr.y0 / ts));
        for (let d = step; d <= len; d += step) {
          const sx = tr.x0 + nx * d;
          const sy = tr.y0 + ny * d;
          const inWall = isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts));
          if (inWall !== prevWall) {
            if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
              ctx.save();
              ctx.translate(sx, sy);
              ctx.rotate(angle);
              // Fracture glow + diamond crack sparks on wall edge
              const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, 18 * t + 6);
              fg.addColorStop(0, `rgba(255, 252, 230, ${(t * 0.9).toFixed(3)})`);
              fg.addColorStop(0.45, `rgba(240, 201, 110, ${(t * 0.58).toFixed(3)})`);
              fg.addColorStop(1, 'rgba(240, 201, 110, 0)');
              ctx.fillStyle = fg;
              ctx.beginPath();
              ctx.arc(0, 0, 18 * t + 6, 0, Math.PI * 2);
              ctx.fill();

              ctx.strokeStyle = `rgba(255, 250, 224, ${(t * 0.96).toFixed(3)})`;
              ctx.lineWidth = Math.max(1.2, 2.4 * t);
              const fh = 12 + t * 10 + Math.sin(time * 30 + d) * 2;
              ctx.beginPath();
              ctx.moveTo(0, -fh); ctx.lineTo(0, fh);
              ctx.moveTo(-6, -fh * 0.55); ctx.lineTo(6, fh * 0.55);
              ctx.moveTo(-6, fh * 0.55); ctx.lineTo(6, -fh * 0.55);
              ctx.stroke();
              ctx.restore();
            }
            prevWall = inWall;
          }
        }
      }

      ctx.restore();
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

  function drawBlades(blades, player, camX, camY, time) {
    if (!blades || !blades.length) return;
    for (let i = 0; i < blades.length; i++) {
      const b = blades[i];
      if (b.x < camX - 48 || b.x > camX + viewW + 48 ||
          b.y < camY - 48 || b.y > camY + viewH + 48) {
        continue;
      }
      const mode = b.state || 'orbit';
      const isStorm = mode === 'storm';
      const isReturning = mode === 'return';
      const isHover = mode === 'hover';
      const r = isStorm ? 17 : 13.5;

      // Glowing magnetic recall tether back to player during 'return'
      if (isReturning && player) {
        ctx.save();
        ctx.strokeStyle = 'rgba(235, 230, 216, 0.34)';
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

      // Motion blur aura ring
      const spinGlow = isStorm ? 0.42 : (isHover || isReturning ? 0.34 : 0.18);
      const rg = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.45);
      rg.addColorStop(0, `rgba(255, 250, 238, ${spinGlow.toFixed(3)})`);
      rg.addColorStop(1, 'rgba(216, 212, 200, 0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // Rotate rapidly
      ctx.rotate((b.angle || 0) + time * (isStorm ? 22 : (isHover ? 18 : 13)));

      // Curved-tooth ivory-steel razor chakram disc (6 swept sawteeth)
      const teeth = 6;
      ctx.fillStyle = isReturning ? '#fff9eb' : '#dcd8cc';
      ctx.strokeStyle = '#181a1b';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let k = 0; k < teeth; k++) {
        const a0 = (k / teeth) * Math.PI * 2;
        const aTip = a0 + 0.32;
        const aVal = a0 + (Math.PI * 2) / teeth;
        const tx = Math.cos(aTip) * (r + 4.2);
        const ty = Math.sin(aTip) * (r + 4.2);
        const vx = Math.cos(aVal) * (r - 2.8);
        const vy = Math.sin(aVal) * (r - 2.8);
        if (k === 0) ctx.moveTo(Math.cos(a0) * (r - 2.8), Math.sin(a0) * (r - 2.8));
        ctx.quadraticCurveTo(Math.cos(a0 + 0.12) * (r + 1.5), Math.sin(a0 + 0.12) * (r + 1.5), tx, ty);
        ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Recessed dark steel center ring & glowing brass core
      ctx.fillStyle = '#2c3032';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isStorm ? '#ffe28c' : (isReturning ? '#6be8f5' : '#d89b44');
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
      ctx.fill();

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

      // Bounding-box viewport cull
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        if (pts[k].x < bx0) bx0 = pts[k].x;
        if (pts[k].x > bx1) bx1 = pts[k].x;
        if (pts[k].y < by0) by0 = pts[k].y;
        if (pts[k].y > by1) by1 = pts[k].y;
      }
      if (bx1 < minX || bx0 > maxX || by1 < minY || by0 > maxY) continue;

      const maxLife = Math.max(0.01, arc.maxLife || 0.22);
      const t = clamp((arc.life !== undefined ? arc.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const color = arc.color || '#a6cc45';
      const coreColor = arc.coreColor || '#f4ffd0';
      const w = arc.width || 3;

      // Build deterministic-flicker jagged vertex path
      const jagged = [];
      for (let k = 0; k < pts.length - 1; k++) {
        const p0 = pts[k];
        const p1 = pts[k + 1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const dist = Math.hypot(dx, dy) || 1;
        const perpX = -dy / dist;
        const perpY = dx / dist;
        const segs = Math.max(2, Math.min(8, Math.floor(dist / 26)));
        jagged.push({ x: p0.x, y: p0.y });
        for (let s = 1; s < segs; s++) {
          const f = s / segs;
          const jitter = Math.sin(time * 75 + i * 3.1 + k * 7.7 + s * 4.3) * Math.min(16, dist * 0.14);
          jagged.push({
            x: p0.x + dx * f + perpX * jitter,
            y: p0.y + dy * f + perpY * jitter,
          });
        }
      }
      jagged.push(pts[pts.length - 1]);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer lime atmospheric glow
      ctx.strokeStyle = hexToRgba(color, t * 0.42);
      ctx.lineWidth = w * 3.4 * t + 2;
      ctx.beginPath();
      ctx.moveTo(jagged[0].x, jagged[0].y);
      for (let k = 1; k < jagged.length; k++) ctx.lineTo(jagged[k].x, jagged[k].y);
      ctx.stroke();

      // Mid crackling volt ribbon
      ctx.strokeStyle = hexToRgba(color, t * 0.94);
      ctx.lineWidth = w * 1.4 * t + 1;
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

      // Spark star at every hit node vertex (skip sky top point)
      for (let k = 1; k < pts.length; k++) {
        const vx = pts[k].x;
        const vy = pts[k].y;
        if (vx < minX || vx > maxX || vy < minY || vy > maxY) continue;
        const ng = ctx.createRadialGradient(vx, vy, 1, vx, vy, 12 * t + 4);
        ng.addColorStop(0, hexToRgba(coreColor, t * 0.9));
        ng.addColorStop(1, hexToRgba(color, 0));
        ctx.fillStyle = ng;
        ctx.beginPath();
        ctx.arc(vx, vy, 12 * t + 4, 0, Math.PI * 2);
        ctx.fill();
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
    const ox = player.x + Math.cos(baseAngle) * ((player.radius || 15) + 10);
    const oy = player.y + Math.sin(baseAngle) * ((player.radius || 15) + 10);
    const rays = 14;

    // March each cone ray so frost breath visibly stops against solid basalt walls!
    const rimPts = [];
    for (let i = 0; i <= rays; i++) {
      const f = i / rays;
      const a = baseAngle - halfAngle + f * halfAngle * 2;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      let d = 12;
      if (map && map.grid) {
        while (d < maxRange) {
          const sx = ox + dx * d;
          const sy = oy + dy * d;
          if (isWallTile(map, Math.floor(sx / ts), Math.floor(sy / ts))) break;
          d += 10;
        }
      } else {
        d = maxRange;
      }
      rimPts.push({ x: ox + dx * Math.min(maxRange, d), y: oy + dy * Math.min(maxRange, d), dist: Math.min(maxRange, d), a });
    }

    ctx.save();
    // Translucent steel-ice mist body gradient clipped tightly by walls
    const coneGrad = ctx.createRadialGradient(ox, oy, 8, ox, oy, maxRange);
    coneGrad.addColorStop(0, 'rgba(232, 248, 255, 0.56)');
    coneGrad.addColorStop(0.35, 'rgba(148, 206, 246, 0.34)');
    coneGrad.addColorStop(0.78, 'rgba(102, 168, 218, 0.18)');
    coneGrad.addColorStop(1, 'rgba(102, 168, 218, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    for (let i = 0; i < rimPts.length; i++) ctx.lineTo(rimPts[i].x, rimPts[i].y);
    ctx.closePath();
    ctx.fill();

    // Animated drifting frost streaks & ice flecks racing outward inside clipped cone
    for (let k = 0; k < 22; k++) {
      const phase = ((time * 2.8 + k * 0.17) % 1);
      const idx = (k * 3) % (rimPts.length);
      const ray = rimPts[idx];
      const dist = 12 + phase * Math.max(10, ray.dist - 14);
      const fx = ox + Math.cos(ray.a) * dist;
      const fy = oy + Math.sin(ray.a) * dist;
      const alpha = (1 - phase) * 0.68;
      ctx.fillStyle = k % 2 === 0
        ? `rgba(232, 248, 255, ${alpha.toFixed(3)})`
        : `rgba(126, 184, 232, ${(alpha * 0.9).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(fx, fy, 1.8 + phase * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawFireTrails(fireTrails, camX, camY, time) {
    if (!fireTrails || !fireTrails.length) return;
    for (let i = 0; i < fireTrails.length; i++) {
      const f = fireTrails[i];
      const r = f.radius || 19;
      if (f.x < camX - r - 18 || f.x > camX + viewW + r + 18 ||
          f.y < camY - r - 18 || f.y > camY + viewH + r + 18) {
        continue;
      }
      const maxLife = Math.max(0.01, f.maxLife || 1.85);
      const t = clamp((f.life !== undefined ? f.life : maxLife) / maxLife, 0, 1);
      if (t <= 0) continue;

      const fade = t < 0.3 ? (t / 0.3) : 1;
      const seed = f.x * 0.13 + f.y * 0.17 + i * 0.9;
      const flicker = 0.86 + 0.14 * Math.sin(time * 16 + seed);
      const wobX = Math.sin(time * 11 + seed * 1.3) * 2.2;
      const wobY = Math.cos(time * 13 + seed) * 2.0;

      ctx.save();
      ctx.translate(f.x, f.y);

      // Warm dark-charred ash rim grounding the flame on basalt
      ctx.fillStyle = `rgba(22, 14, 12, ${(0.42 * fade).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      // Flickering orange-crimson flame body
      const flameR = r * (0.82 + 0.24 * Math.min(1, t * 1.3)) * flicker;
      const fg = ctx.createRadialGradient(wobX * 0.5, wobY * 0.5, 1, 0, 0, flameR * 1.25);
      fg.addColorStop(0, `rgba(255, 241, 184, ${(0.88 * fade).toFixed(3)})`);
      fg.addColorStop(0.32, `rgba(255, 198, 86, ${(0.78 * fade).toFixed(3)})`);
      fg.addColorStop(0.68, `rgba(232, 83, 34, ${(0.56 * fade).toFixed(3)})`);
      fg.addColorStop(1, 'rgba(182, 42, 16, 0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(wobX * 0.4, wobY * 0.4, flameR * 1.25, 0, Math.PI * 2);
      ctx.fill();

      // Crisp inner amber-gold molten tongue
      if (t > 0.22) {
        ctx.fillStyle = `rgba(255, 224, 130, ${(0.62 * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(wobX * 0.8, wobY * 0.8 - 2, r * 0.42 * flicker, r * 0.34, Math.sin(time * 9 + seed) * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Tiny leaping ember fleck on fresh patches
      if (t > 0.45 && (i & 1) === 0) {
        const ey = -((time * 28 + seed * 7) % 14);
        ctx.fillStyle = `rgba(255, 232, 152, ${(0.75 * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(Math.sin(time * 7 + seed) * r * 0.5, ey, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  // ---- Main Render Entrypoint ----

  function render(state, time = 0) {
    if (!state || !state.map) return;
    ensureAssets();

    const map = state.map;
    const ts = map.tileSize || TILE_SIZE;
    const cam = state.cam || { x: 0, y: 0, viewW, viewH, shakeX: 0, shakeY: 0 };
    const isTitle = state.mode === GAME_STATES.TITLE;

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

    // 3.5) Glaive Sawstorm Fire Trails (over floor/decals, under shadows & entities)
    drawFireTrails(state.fireTrails, camX, camY, time);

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

    // 6) Sword Crescent Smears (ground-hugging sweep behind/around player)
    drawSlashes(state.slashes);

    // 6.5) Player Dash Afterimages (ghost trail behind player)
    if (!isTitle) {
      drawAfterimages(state.afterimages, camX, camY);
    }

    // 6.8) Engineer Autonomous LOS Sentries
    drawTurrets(state.turrets, camX, camY, time);

    // 7) Enemies (with freeze prism, chill sheen, stun ticks & micro HP bars)
    const enemies = state.enemies;
    if (enemies) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.x < camX - 60 || e.x > camX + viewW + 60 || e.y < camY - 60 || e.y > camY + viewH + 60) continue;
        drawEnemy(e, time);
      }
    }

    // 8) Player (8 class-distinct silhouettes + blaster reload / dash arcs)
    if (state.player && !isTitle) {
      drawPlayer(state.player, time);
    }

    // 9) Projectiles (ricochet bolts, shards, turret rivets, spitter orbs)
    drawProjectiles(state.projectiles, time);

    // 10) Particles (sparks, stone chips, puffs, blood)
    drawParticles(state.particles);

    // 10.5) Detonation Shockwave Rings (all classes, readable on walls)
    drawShockwaves(state.shockwaves, camX, camY);

    // 11) ABOVE-WALL Signature Laser Beam (clearly pierces basalt walls!)
    if (state.player && !isTitle) {
      drawLaserBeam(state, time);
    }

    // 11.2) ABOVE-WALL Sword Phase-Dash Slice Trails (clearly cuts through walls!)
    drawPhaseTrails(state.phaseTrails, map, camX, camY, time);

    // 11.3) ABOVE-WALL Glaive Spinning & Returning Razor Blades (recall slices through walls!)
    drawBlades(state.blades, state.player, camX, camY, time);

    // 11.4) ABOVE-WALL Tesla Chain Lightning Arcs & Storm Call Sky Strikes
    drawArcs(state.arcs, camX, camY, time);

    // 11.5) ABOVE-WALL Mortar Shells (parabolic arcs clearly soaring over solid walls!)
    drawLobShells(state.lobs, camX, camY, time);

    // 12) Floating Damage Numbers (above walls, culled to visible viewport)
    drawPopups(state.popups, camX, camY);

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
