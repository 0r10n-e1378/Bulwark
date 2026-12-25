/**
 * Pure simulation engine for BULWARK (no DOM/window dependency except
 * optional guarded localStorage for bestScore).
 *
 * Wave 4 v2 Zero-Overlap 8-Class Roster:
 * 1. Laser     — growing wall-piercing beam + charge tank | Special: Repulse
 * 2. Sword     — wide crescent melee cleave               | Special: Phase Dash (through walls)
 * 3. Blaster   — 12-rd mag piercing ricochet bolts        | Special: Fan Barrage
 * 4. Mortar    — over-wall parabolic artillery shell      | Special: Cluster Strike (5 shells)
 * 5. Tesla     — corner-jumping hitscan chain lightning   | Special: Storm Call (5 sky strikes)
 * 6. Cryo      — free no-tank frost cone (chill/freeze)   | Special: Shatter (execute & burst)
 * 7. Engineer  — tossed proximity mines (max 6)           | Special: Deploy Sentry (max 3 LOS turrets)
 * 8. Glaive    — 6 orbiting throw/recall buzzsaws         | Special: Sawstorm (6 fire-trail, bolt-parrying blades)
 */

import {
  TILE_SIZE,
  MAP_COLS,
  MAP_ROWS,
  TILE_WALL,
  GAME_STATES,
  CLASSES,
  ENEMY_TYPES,
  DASH_CONFIG,
  WAVE_CONFIG,
  PALETTE,
} from './config.js';
import {
  createRng,
  generateMap,
  circleHitsWall,
  resolveCircleWalls,
  raycastWalls,
  hasLineOfSight,
  hasCircleLineOfSight,
  buildFlowField,
  sampleFlowDir,
  findOffscreenSpawn,
  findSafeFloorNear,
} from './world.js';

const ENG_BEST_SCORE_KEY = 'bulwark_best_score_v1';
const ENG_MAX_DT = 0.05;
const ENG_MAX_DECALS = 260;
const ENG_MAX_PARTICLES = 420;
const ENG_MAX_POPUPS = 60;
const ENG_MAX_SPAWN_LOG = 250;
const ENG_MAX_AFTERIMAGES = 22;
const ENG_MAX_LOBS = 40;
const ENG_MAX_SHOCKWAVES = 64;
const ENG_MAX_PHASE_TRAILS = 24;
const ENG_MAX_ARCS = 140;
const ENG_MAX_FIRE_TRAILS = 480;
const ENG_TESLA_MAX_ZAP_SHOCKWAVES = 12;
const ENG_FIRE_POPUP_INTERVAL = 0.26;
const ENG_PLAYER_INVULN_DURATION = 0.55;
const ENG_LASER_POPUP_INTERVAL = 0.18;

function engClamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function engLerp(a, b, t) {
  return a + (b - a) * t;
}

function engAngleDiff(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function engUnitNormal(hit, fallbackX, fallbackY) {
  const hasNormal = hit && (hit.normalX !== 0 || hit.normalY !== 0);
  const rx = hasNormal ? hit.normalX : fallbackX;
  const ry = hasNormal ? hit.normalY : fallbackY;
  const len = Math.hypot(rx, ry);
  if (len <= 1e-8) return { nx: 0, ny: 1 };
  return { nx: rx / len, ny: ry / len };
}

function engClosestPointOnSeg(x0, y0, x1, y1, cx, cy) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-8) {
    const dx = cx - x0;
    const dy = cy - y0;
    return { t: 0, x: x0, y: y0, distSq: dx * dx + dy * dy };
  }
  const t = engClamp(((cx - x0) * vx + (cy - y0) * vy) / lenSq, 0, 1);
  const px = x0 + vx * t;
  const py = y0 + vy * t;
  const dx = cx - px;
  const dy = cy - py;
  return { t, x: px, y: py, distSq: dx * dx + dy * dy };
}

function engRandomSeed() {
  const s = (Date.now() ^ ((Math.random() * 0xffffffff) >>> 0)) >>> 0;
  return s === 0 ? 1337 : s;
}

function engResolveSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    const s = Math.floor(seed) >>> 0;
    return s === 0 ? 1 : s;
  }
  return engRandomSeed();
}

function engLoadBestScore() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return 0;
    const raw = localStorage.getItem(ENG_BEST_SCORE_KEY);
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function engSaveBestScore(score) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(ENG_BEST_SCORE_KEY, String(Math.floor(score)));
  } catch {
    // Ignore storage quota/security errors.
  }
}

function engCreateWeaponState(classId) {
  const validId = CLASSES[classId] ? classId : 'laser';
  const def = CLASSES[validId];
  const laserDef = CLASSES.laser;
  const swordDef = CLASSES.sword;
  const blasterDef = CLASSES.blaster;
  const cryoDef = CLASSES.cryo;
  const laserMinWidth = laserDef.laserMinWidth ?? laserDef.laserWidth ?? 5;
  const laserMaxWidth = laserDef.laserMaxWidth ?? 24;
  const laserMinDps = laserDef.laserMinDps ?? laserDef.laserDps ?? 120;
  const laserMaxDps = laserDef.laserMaxDps ?? Math.max(laserMinDps, 310);
  const magSize = def.magSize ?? blasterDef.magSize ?? 12;
  const reloadTime = def.reloadTime ?? blasterDef.reloadTime ?? 1.25;

  return {
    firing: false,
    activeClassId: validId,
    // Universal Special state
    specialName: def.specialName ?? 'Special',
    specialCooldown: 0,
    specialMaxCooldown: def.specialCooldown ?? 4.0,
    specialTimer: 0,
    specialActive: false,
    // Laser state
    charge: laserDef.maxCharge,
    maxCharge: laserDef.maxCharge,
    overheated: false,
    regenDelayTimer: 0,
    laserLength: laserDef.laserMinLen,
    laserMinLen: laserDef.laserMinLen,
    laserMaxLen: laserDef.laserMaxLen,
    laserWidth: laserMinWidth,
    laserMinWidth,
    laserMaxWidth,
    laserMinDps,
    laserMaxDps,
    laserCurrentDps: laserMinDps,
    laserMuzzleX: 0,
    laserMuzzleY: 0,
    laserTipX: 0,
    laserTipY: 0,
    laserHitPoints: [],
    laserRefundFlash: 0,
    lastRefundX: 0,
    lastRefundY: 0,
    lastRefundAmt: 0,
    // Sword state
    swordTimer: 0,
    swordCooldown: swordDef.cooldown,
    swordActiveTimer: 0,
    swordArcAngle: swordDef.arcAngle,
    swordRadius: swordDef.radiusRange,
    swordDir: 1,
    phaseDirX: 1,
    phaseDirY: 0,
    phaseHitIds: null,
    // Blaster state
    blasterTimer: 0,
    blasterCooldown: blasterDef.cooldown,
    blasterRefundEventTimer: 0,
    blasterRefundFlash: 0,
    lastBlasterRefundX: 0,
    lastBlasterRefundY: 0,
    lastBlasterRefundAmmo: 0,
    lastBlasterRefundCd: 0,
    ammo: magSize,
    magSize,
    reloading: false,
    reloadTimer: 0,
    reloadTime,
    barrageVolleysLeft: 0,
    barrageTimer: 0,
    barrageIndex: 0,
    // Mortar state
    mortarTimer: 0,
    pendingClusters: [],
    // Tesla state
    teslaTimer: 0,
    pendingStrikes: [],
    lastStormTargetId: -1,
    // Cryo state
    cryoFiring: false,
    cryoRange: cryoDef.range,
    cryoHalfAngle: cryoDef.halfAngle,
    // Engineer state
    mineTimer: 0,
    // Glaive state
    glaiveThrowTimer: 0,
    glaiveOrbitAngle: 0,
    recoil: 0,
  };
}

function engSpawnInitialBlades(state) {
  state.blades = [];
  const def = CLASSES.glaive;
  const count = def.maxBlades ?? 6;
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2;
    state.blades.push({
      id: state.nextEntityId++,
      x: state.player.x + Math.cos(ang) * (def.orbitRadius ?? 52),
      y: state.player.y + Math.sin(ang) * (def.orbitRadius ?? 52),
      vx: 0,
      vy: 0,
      angle: ang,
      state: 'orbit',
      orbitIndex: i,
      hoverTimer: 0,
      life: 0,
      maxOutDist: def.maxOutDist ?? 380,
      startX: state.player.x,
      startY: state.player.y,
      hitCooldowns: new Map(),
    });
  }
}

function engClearClassEntities(state) {
  state.arcs = [];
  state.blades = [];
  state.turrets = [];
  state.mines = [];
  state.phaseTrails = [];
  state.fireTrails = [];
  if (state.player && state.player.classId === 'glaive') {
    engSpawnInitialBlades(state);
  }
}

function engApplyClassToPlayer(state, classId) {
  const player = state.player;
  const validId = CLASSES[classId] ? classId : 'laser';
  const def = CLASSES[validId];
  player.classId = validId;
  player.radius = def.radius;
  player.maxHp = def.maxHp;
  player.hp = def.maxHp;
  player.dashTimer = 0;
  player.isPhaseDash = false;
  player.phaseHitIds = null;
  player.weapon = engCreateWeaponState(validId);
  engClearClassEntities(state);
}

function engResetDashState(player) {
  player.dashTimer = 0;
  player.dashDuration = DASH_CONFIG.duration;
  player.dashCooldown = 0;
  player.dashMaxCooldown = DASH_CONFIG.cooldown;
  player.dashDirX = 0;
  player.dashDirY = 0;
  player.afterimageTimer = 0;
  player.isPhaseDash = false;
  player.phaseHitIds = null;
}

function engRebuildFlowField(state, force = false) {
  if (!state.map || !state.player) return;
  const ts = state.map.tileSize;
  const pCol = Math.floor(state.player.x / ts);
  const pRow = Math.floor(state.player.y / ts);
  if (
    force ||
    !state.flowField ||
    state.flowPlayerCol !== pCol ||
    state.flowPlayerRow !== pRow
  ) {
    state.flowField = buildFlowField(state.map, state.player.x, state.player.y);
    state.flowPlayerCol = pCol;
    state.flowPlayerRow = pRow;
  }
}

function engFindLowerFlowNeighborCenter(flow, x, y) {
  if (!flow || !flow.dist) return null;
  const ts = flow.tileSize;
  const cols = flow.cols;
  const rows = flow.rows;
  const col = engClamp(Math.floor(x / ts), 0, cols - 1);
  const row = engClamp(Math.floor(y / ts), 0, rows - 1);
  const curDist = flow.dist[row * cols + col];
  let bestDist = curDist;
  let bestX = null;
  let bestY = null;

  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dc === 0 && dr === 0) continue;
      const nc = col + dc;
      const nr = row + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const nd = flow.dist[nr * cols + nc];
      if (nd < 0) continue;
      if (dc !== 0 && dr !== 0) {
        if (flow.dist[row * cols + nc] < 0 || flow.dist[nr * cols + col] < 0) {
          continue;
        }
      }
      if (bestDist < 0 || nd < bestDist) {
        bestDist = nd;
        bestX = (nc + 0.5) * ts;
        bestY = (nr + 0.5) * ts;
      }
    }
  }
  return bestX !== null ? { x: bestX, y: bestY } : null;
}

function engAddShake(state, amount) {
  if (!state.cam) return;
  state.cam.shakeMag = Math.min(18, Math.max(state.cam.shakeMag, amount));
}

function engPushParticle(state, p) {
  if (state.particles.length >= ENG_MAX_PARTICLES) {
    state.particles.shift();
  }
  state.particles.push(p);
}

function engPushDecal(state, d) {
  if (state.decals.length >= ENG_MAX_DECALS) {
    state.decals.shift();
  }
  state.decals.push(d);
}

function engPushPopup(state, p) {
  if (state.popups.length >= ENG_MAX_POPUPS) {
    state.popups.shift();
  }
  state.popups.push(p);
}

function engPushAfterimage(state, img) {
  if (state.afterimages.length >= ENG_MAX_AFTERIMAGES) {
    state.afterimages.shift();
  }
  state.afterimages.push(img);
}

function engPushShockwave(state, sw) {
  if (state.shockwaves.length >= ENG_MAX_SHOCKWAVES) {
    state.shockwaves.shift();
  }
  state.shockwaves.push(sw);
}

function engPushPhaseTrail(state, tr) {
  if (state.phaseTrails.length >= ENG_MAX_PHASE_TRAILS) {
    state.phaseTrails.shift();
  }
  state.phaseTrails.push(tr);
}

function engPushArc(state, arc) {
  if (state.arcs.length >= ENG_MAX_ARCS) {
    state.arcs.shift();
  }
  state.arcs.push(arc);
}

function engBuildJaggedPoints(state, x0, y0, x1, y1, segments = 5, jitter = 12) {
  const pts = [{ x: x0, y: y0 }];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 1; i < segments; i++) {
    const t = i / segments;
    const off = state.rng.range(-jitter, jitter);
    pts.push({
      x: x0 + dx * t + nx * off,
      y: y0 + dy * t + ny * off,
    });
  }
  pts.push({ x: x1, y: y1 });
  return pts;
}

function engSpawnBurst(state, x, y, count, opts = {}) {
  const {
    color = PALETTE.amber,
    altColor = null,
    speedMin = 60,
    speedMax = 210,
    lifeMin = 0.16,
    lifeMax = 0.36,
    sizeMin = 2,
    sizeMax = 4.2,
    angle = 0,
    spread = Math.PI * 2,
    drag = 6.5,
    kind = 'spark',
  } = opts;
  const rng = state.rng;
  for (let i = 0; i < count; i++) {
    const a = angle + rng.range(-spread * 0.5, spread * 0.5);
    const spd = rng.range(speedMin, speedMax);
    const life = rng.range(lifeMin, lifeMax);
    const c = altColor && rng.chance(0.45) ? altColor : color;
    engPushParticle(state, {
      x,
      y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      size: rng.range(sizeMin, sizeMax),
      life,
      maxLife: life,
      color: c,
      drag,
      kind,
    });
  }
}

function engSpawnDamagePopup(state, x, y, amount, color = PALETTE.ivory, scale = 1, kind = undefined) {
  const rounded = Math.max(1, Math.round(amount));
  const pop = {
    x: x + state.rng.range(-8, 8),
    y: y - 10 + state.rng.range(-4, 4),
    vy: -56 - state.rng.range(0, 18),
    text: String(rounded),
    color,
    life: 0.55,
    maxLife: 0.55,
    scale,
  };
  if (kind) pop.kind = kind;
  engPushPopup(state, pop);
}

function engClampCameraToMap(state) {
  const { cam, map } = state;
  if (map.width <= cam.viewW) {
    cam.x = (map.width - cam.viewW) * 0.5;
  } else {
    cam.x = engClamp(cam.x, 0, map.width - cam.viewW);
  }
  if (map.height <= cam.viewH) {
    cam.y = (map.height - cam.viewH) * 0.5;
  } else {
    cam.y = engClamp(cam.y, 0, map.height - cam.viewH);
  }
}

function engSnapCameraToPlayer(state) {
  state.cam.x = state.player.x - state.cam.viewW * 0.5;
  state.cam.y = state.player.y - state.cam.viewH * 0.5;
  engClampCameraToMap(state);
}

function engComputeWaveQueue(wave, rng) {
  const queue = [];
  if (wave === 1) {
    for (let i = 0; i < 8; i++) queue.push('runner');
    for (let i = 0; i < 2; i++) queue.push('swarm');
  } else if (wave === 2) {
    for (let i = 0; i < 7; i++) queue.push('runner');
    for (let i = 0; i < 3; i++) queue.push('swarm');
    for (let i = 0; i < 3; i++) queue.push('spitter');
    for (let i = 0; i < 2; i++) queue.push('mortar');
    queue.push('spawner');
  } else if (wave === 3) {
    for (let i = 0; i < 8; i++) queue.push('runner');
    for (let i = 0; i < 5; i++) queue.push('swarm');
    for (let i = 0; i < 4; i++) queue.push('spitter');
    for (let i = 0; i < 3; i++) queue.push('mortar');
    for (let i = 0; i < 3; i++) queue.push('brute');
    queue.push('spawner');
  } else {
    const total = Math.min(
      WAVE_CONFIG.maxEnemiesPerWave,
      Math.round(10 + wave * 5.2 + Math.min(wave * wave * 0.45, 70)),
    );
    const spawners = Math.min(4, 1 + Math.floor((wave - 2) / 2));
    const mortars = Math.max(2, Math.min(Math.floor(total * 0.16), Math.floor(wave * 1.1)));
    const brutes = Math.max(2, Math.min(Math.floor(total * 0.15), Math.floor((wave - 1) * 0.85)));
    const spitters = Math.max(2, Math.min(Math.floor(total * 0.18), Math.floor(wave * 1.05)));
    const swarms = Math.max(4, Math.min(Math.floor(total * 0.24), Math.round(total * 0.22)));
    const runners = Math.max(2, total - spawners - mortars - brutes - spitters - swarms);

    for (let i = 0; i < runners; i++) queue.push('runner');
    for (let i = 0; i < swarms; i++) queue.push('swarm');
    for (let i = 0; i < spitters; i++) queue.push('spitter');
    for (let i = 0; i < mortars; i++) queue.push('mortar');
    for (let i = 0; i < brutes; i++) queue.push('brute');
    for (let i = 0; i < spawners; i++) queue.push('spawner');

    while (queue.length > WAVE_CONFIG.maxEnemiesPerWave) {
      queue.shift();
    }
  }

  for (let i = queue.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = queue[i];
    queue[i] = queue[j];
    queue[j] = tmp;
  }
  return queue;
}

function engSetupWave(state, waveNumber) {
  state.wave = waveNumber;
  state.waveState = 'active';
  state.waveTimer = 0;
  state.waveBannerTimer = 1.9;
  state.spawnQueue = engComputeWaveQueue(waveNumber, state.rng);
  state.waveTotalEnemies = state.spawnQueue.length;
  state.enemiesToSpawn = state.spawnQueue.length;
  state.spawnCooldown = 0;
}

function engSpawnFullWave(state) {
  if (!state.spawnQueue || state.spawnQueue.length === 0) {
    state.enemiesToSpawn = 0;
    return;
  }

  const queue = state.spawnQueue;
  state.spawnQueue = [];
  state.enemiesToSpawn = 0;

  const batchPoints = [];
  for (let i = 0; i < queue.length; i++) {
    const typeId = queue[i];
    const def = ENEMY_TYPES[typeId] || ENEMY_TYPES.runner;
    const spacings = [def.radius * 2.6 + 10, def.radius * 1.6, 0];
    let created = null;
    for (let s = 0; s < spacings.length; s++) {
      created = spawnWaveEnemy(state, typeId, batchPoints, spacings[s]);
      if (created) break;
    }
    if (created) {
      batchPoints.push({ x: created.x, y: created.y, radius: created.radius });
    }
  }

  state.waveTotalEnemies = Math.max(state.enemies.length, queue.length);
  state.enemiesToSpawn = 0;
  state.spawnCooldown = 0;
}

function engStartWaveNow(state, waveNumber) {
  engSetupWave(state, waveNumber);
  engRebuildFlowField(state, true);
  engSpawnFullWave(state);
}

function engApplyChill(state, e, amount, events) {
  const cryoDef = CLASSES.cryo;
  const mult = e.type === 'brute' ? (cryoDef.bruteChillMult ?? 0.65) : 1.0;
  e.chill = engClamp((e.chill || 0) + amount * mult, 0, 1);
  e.chillGrace = cryoDef.chillGrace ?? 0.8;

  if (e.chill >= 1.0 && !(e.freezeTimer > 0)) {
    const fMult = e.type === 'brute' ? (cryoDef.bruteFreezeMult ?? 0.68) : 1.0;
    e.freezeTimer = (cryoDef.freezeDuration ?? 2.2) * fMult;
    engSpawnBurst(state, e.x, e.y, 7, {
      color: '#dff4ff',
      altColor: cryoDef.accent,
      speedMin: 40,
      speedMax: 130,
      lifeMin: 0.16,
      lifeMax: 0.3,
      sizeMin: 2.0,
      sizeMax: 3.8,
      kind: 'spark',
    });
    events.push({ type: 'cryo_freeze', x: e.x, y: e.y, enemyId: e.id });
  }
}

function engSpawnCryoShards(state, x, y, count, damage, shatterDepth) {
  const cryoDef = CLASSES.cryo;
  const spd = cryoDef.shardSpeed ?? 600;
  const life = cryoDef.shardLife ?? 0.25;
  const radius = cryoDef.shardRadius ?? 4;
  const baseAng = state.rng.range(0, Math.PI * 2);

  for (let i = 0; i < count; i++) {
    const a = baseAng + (i / count) * Math.PI * 2;
    state.projectiles.push({
      id: state.nextEntityId++,
      owner: 'player',
      source: 'player',
      kind: 'shard',
      shard: true,
      shatterDepth,
      x,
      y,
      prevX: x,
      prevY: y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      radius,
      damage,
      life,
      maxLife: life,
      color: cryoDef.accent,
      trail: [{ x, y }],
    });
  }
}

function engTriggerCryoShatter(state, x, y, depth, events, opts = {}) {
  const cryoDef = CLASSES.cryo;
  if (depth > (cryoDef.shatterMaxDepth ?? 3)) return;

  const radius = opts.radius ?? cryoDef.shatterRadius ?? 56;
  const damage = opts.damage ?? cryoDef.shatterDamage ?? 24;
  const chillAmt = opts.chill ?? cryoDef.shatterChill ?? 0.4;
  const shardCount = opts.shardCount ?? cryoDef.shardCount ?? 4;
  const shardDamage = opts.shardDamage ?? cryoDef.shardDamage ?? 20;

  engPushShockwave(state, {
    x,
    y,
    radius: 8,
    maxRadius: radius,
    life: 0.26,
    maxLife: 0.26,
    color: cryoDef.accent,
    kind: 'cryo_shatter',
  });
  engSpawnBurst(state, x, y, 11, {
    color: '#e6f6ff',
    altColor: cryoDef.accent,
    speedMin: 80,
    speedMax: 240,
    lifeMin: 0.16,
    lifeMax: 0.34,
    sizeMin: 2.0,
    sizeMax: 4.4,
    kind: 'spark',
  });
  engSpawnCryoShards(state, x, y, shardCount, shardDamage, depth);
  events.push({ type: 'cryo_shatter', x, y, radius });

  // Snapshot IDs so chain-kills never corrupt iteration
  const targets = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    const d = Math.hypot(e.x - x, e.y - y);
    if (d <= radius + e.radius) {
      targets.push(e.id);
    }
  }
  for (let t = 0; t < targets.length; t++) {
    const idx = state.enemies.findIndex(e => e.id === targets[t]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    if (chillAmt > 0) engApplyChill(state, e, chillAmt, events);
    engDamageEnemy(state, idx, damage, 'cryo_shatter', events, {
      color: '#bfe4ff',
      scale: 0.9,
      shatterDepth: depth,
    });
  }
}

function engIsStationary(e) {
  return Boolean(e && (e.stationary || e.type === 'spawner'));
}

function engCountWaveEnemies(state) {
  let count = 0;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (!e.isMinion && !e.orphaned) count += 1;
  }
  return count;
}

function engCountSpawnerMinions(state, spawnerId) {
  let count = 0;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.spawnerId === spawnerId && !e.orphaned && e.hp > 0) count += 1;
  }
  return count;
}

function engSpawnHiveMinion(state, spawner, events) {
  const hiveDef = ENEMY_TYPES.spawner;
  if (!hiveDef) return null;
  const minionType = hiveDef.minionType || 'runner';
  const mDef = ENEMY_TYPES[minionType] || ENEMY_TYPES.runner;
  const r = mDef.radius;
  const minR = hiveDef.spawnRadiusMin ?? 34;
  const maxR = hiveDef.spawnRadiusMax ?? 52;
  const innerMin = 2 * TILE_SIZE + r + 2;
  const maxX = state.map.width - innerMin;
  const maxY = state.map.height - innerMin;

  let spawnX = null;
  let spawnY = null;
  const baseAng = state.rng.range(0, Math.PI * 2);

  const radii = [minR, (minR + maxR) * 0.5, maxR, 64, 80];
  for (let ri = 0; ri < radii.length && spawnX === null; ri++) {
    const rad = radii[ri];
    for (let ai = 0; ai < 12; ai++) {
      const a = baseAng + (ai / 12) * Math.PI * 2;
      const px = engClamp(spawner.x + Math.cos(a) * rad, innerMin, maxX);
      const py = engClamp(spawner.y + Math.sin(a) * rad, innerMin, maxY);
      if (!circleHitsWall(state.map, px, py, r + 2)) {
        spawnX = px;
        spawnY = py;
        break;
      }
    }
  }
  if (spawnX === null) return null;

  const wave = state.wave || 1;
  const hpMult = 1 + (wave - 1) * WAVE_CONFIG.hpScalePerWave;
  const speedMult = Math.min(WAVE_CONFIG.maxSpeedScale, 1 + (wave - 1) * WAVE_CONFIG.speedScalePerWave);
  const maxHp = Math.round(mDef.hp * hpMult);
  const angle = Math.atan2(state.player.y - spawnY, state.player.x - spawnX);

  const minion = {
    id: state.nextEntityId++,
    type: mDef.id,
    x: spawnX,
    y: spawnY,
    angle,
    moveDirX: Math.cos(angle),
    moveDirY: Math.sin(angle),
    radius: r,
    hp: maxHp,
    maxHp,
    speed: mDef.speed * speedMult,
    damage: mDef.damage,
    score: 0,
    color: mDef.color,
    accent: mDef.accent,
    stationary: false,
    isMinion: true,
    spawnerId: spawner.id,
    orphaned: false,
    stuck: false,
    stuckTime: 0,
    stunTimer: 0,
    chill: 0,
    chillGrace: 0,
    freezeTimer: 0,
    hitNormalX: 0,
    hitNormalY: 0,
    hurtFlash: 0,
    walkPhase: state.rng.range(0, Math.PI * 2),
    shootTimer: 0,
    knockVx: 0,
    knockVy: 0,
    laserDmgAccum: 0,
    laserPopupTimer: 0,
  };

  state.enemies.push(minion);
  engSpawnBurst(state, spawnX, spawnY, 6, {
    color: hiveDef.accent,
    altColor: PALETTE.ivory,
    speedMin: 40,
    speedMax: 120,
    lifeMin: 0.14,
    lifeMax: 0.28,
    sizeMin: 1.8,
    sizeMax: 3.4,
    kind: 'spark',
  });
  events.push({ type: 'spawner_spawn', spawnerId: spawner.id, minionId: minion.id, x: spawnX, y: spawnY });
  return minion;
}

function engPurgeOrphanedMinions(state, events) {
  for (let i = state.enemies.length - 1; i >= 0; i--) {
    const e = state.enemies[i];
    if (!e.orphaned) continue;
    state.enemies.splice(i, 1);
    engSpawnBurst(state, e.x, e.y, 9, {
      color: ENEMY_TYPES.spawner ? ENEMY_TYPES.spawner.accent : PALETTE.amber,
      altColor: '#4c4d47',
      speedMin: 55,
      speedMax: 165,
      lifeMin: 0.16,
      lifeMax: 0.34,
      sizeMin: 2.0,
      sizeMax: 4.0,
      drag: 5.5,
      kind: 'spark',
    });
    events.push({ type: 'minion_despawn', x: e.x, y: e.y, spawnerId: e.spawnerId });
  }
}

function engKillEnemy(state, index, events, sourceWeapon, shatterDepth = 0) {
  const e = state.enemies[index];
  if (!e || e.orphaned) return;

  const wasFrozen = (e.freezeTimer || 0) > 0;
  const ex = e.x;
  const ey = e.y;
  const isHive = e.type === 'spawner';

  if (e.laserDmgAccum >= 1) {
    engSpawnDamagePopup(state, e.x, e.y, e.laserDmgAccum, PALETTE.laserMid, 0.95);
    e.laserDmgAccum = 0;
  }
  if ((e.fireDmgAccum || 0) >= 1) {
    engSpawnDamagePopup(state, e.x, e.y, e.fireDmgAccum, '#f2a452', 0.76, 'dot');
    e.fireDmgAccum = 0;
  }

  state.enemies.splice(index, 1);

  // Minions never count toward score, bestScore, or kills!
  if (!e.isMinion) {
    state.kills += 1;
    state.score += e.score;
    if (state.score > state.bestScore) {
      state.bestScore = state.score;
      engSaveBestScore(state.bestScore);
    }
  }

  // Synchronously orphan all minions belonging to a slain Brood Hive
  if (isHive) {
    for (let m = 0; m < state.enemies.length; m++) {
      const cand = state.enemies[m];
      if (cand.spawnerId === e.id) {
        cand.orphaned = true;
        cand.hp = 0;
      }
    }
    engPushShockwave(state, {
      x: ex,
      y: ey,
      radius: 14,
      maxRadius: 88,
      life: 0.34,
      maxLife: 0.34,
      color: ENEMY_TYPES.spawner ? ENEMY_TYPES.spawner.accent : '#f08a4b',
      kind: 'mortar',
    });
    events.push({ type: 'spawner_die', spawnerId: e.id, x: ex, y: ey });
  }

  const splatterCount = isHive || e.type === 'brute' || e.type === 'mortar' ? 3 : 2;
  for (let i = 0; i < splatterCount; i++) {
    engPushDecal(state, {
      kind: 'blood',
      x: e.x + state.rng.range(-e.radius * 0.6, e.radius * 0.6),
      y: e.y + state.rng.range(-e.radius * 0.6, e.radius * 0.6),
      radius: e.radius * state.rng.range(0.55, 1.05),
      angle: state.rng.range(0, Math.PI * 2),
      alpha: state.rng.range(0.32, 0.55),
      color: wasFrozen
        ? '#395569'
        : isHive || e.type === 'spitter' || e.type === 'mortar'
          ? '#6d441b'
          : '#571e1b',
    });
  }

  engSpawnBurst(state, e.x, e.y, isHive || e.type === 'brute' || e.type === 'mortar' ? 20 : 11, {
    color: wasFrozen ? CLASSES.cryo.accent : e.color,
    altColor: wasFrozen ? '#e6f6ff' : e.accent,
    speedMin: 70,
    speedMax: isHive || e.type === 'brute' ? 280 : 220,
    lifeMin: 0.2,
    lifeMax: 0.45,
    sizeMin: 2.2,
    sizeMax: isHive || e.type === 'brute' ? 5.8 : 4.2,
    drag: 5.5,
    kind: 'blood',
  });

  if (sourceWeapon === 'laser') {
    engPushDecal(state, {
      kind: 'scorch',
      x: e.x,
      y: e.y,
      radius: e.radius * 0.9,
      angle: state.rng.range(0, Math.PI * 2),
      alpha: 0.45,
      color: '#171b1c',
    });
    const w = state.player && state.player.weapon;
    const lDef = CLASSES.laser;
    if (w && lDef && state.player.classId === 'laser') {
      const refund = e.isMinion ? (lDef.chargeRefundOnMinionKill ?? 8) : (lDef.chargeRefundOnKill ?? 16);
      w.charge = Math.min(w.maxCharge, w.charge + refund);
      w.laserRefundFlash = 0.32;
      w.lastRefundX = ex;
      w.lastRefundY = ey;
      w.lastRefundAmt = refund;
      engPushPopup(state, {
        x: ex,
        y: ey - 24,
        vy: -60,
        text: `+${refund}%`,
        color: '#9cf5ff',
        life: 0.62,
        maxLife: 0.62,
        scale: 0.86,
        kind: 'bonus',
      });
      events.push({
        type: 'laser_refund',
        x: ex,
        y: ey,
        amount: refund,
        charge: w.charge,
        isMinion: Boolean(e.isMinion),
      });
      if (w.overheated && w.charge >= (lDef.overheatResume ?? 18)) {
        w.overheated = false;
        events.push({ type: 'laser_ready', x: state.player.x, y: state.player.y });
      }
    }
  }

  engAddShake(state, isHive ? 7.5 : e.type === 'brute' || e.type === 'mortar' ? 6.5 : sourceWeapon === 'sword' ? 3.5 : 2.2);
  events.push({
    type: 'enemy_kill',
    enemyType: e.type,
    isMinion: Boolean(e.isMinion),
    x: ex,
    y: ey,
    score: e.isMinion ? 0 : e.score,
    weapon: sourceWeapon,
  });

  // Frozen enemies dying naturally burst into a mini-shatter!
  if (wasFrozen && shatterDepth < (CLASSES.cryo.shatterMaxDepth ?? 3) && sourceWeapon !== 'cryo_snap_exec') {
    engTriggerCryoShatter(state, ex, ey, shatterDepth + 1, events);
  }
}

function engDamageEnemy(state, index, rawDmg, sourceWeapon, events, opts = {}) {
  const e = state.enemies[index];
  if (!e || e.orphaned || e.hp <= 0) return false;
  const isFrozen = (e.freezeTimer || 0) > 0;
  const dmg = !opts.skipFreezeMult && isFrozen
    ? rawDmg * (CLASSES.cryo.frozenDamageMult ?? 1.45)
    : rawDmg;

  e.hp -= dmg;
  e.hurtFlash = Math.max(e.hurtFlash || 0, opts.hurtFlash ?? 0.12);
  e.lastHitWeapon = sourceWeapon || '';
  if (!opts.noPopup) {
    engSpawnDamagePopup(
      state,
      e.x,
      e.y,
      dmg,
      isFrozen ? '#dff4ff' : (opts.color ?? PALETTE.ivory),
      opts.scale ?? 0.96,
      opts.kind,
    );
  }

  if (e.hp <= 0) {
    engKillEnemy(state, index, events, sourceWeapon, opts.shatterDepth || 0);
    return true;
  }
  return false;
}

function engDetonatePlayerAoE(state, x, y, radius, centerDmg, minDmg, knockback, kind, color, events, opts = {}) {
  const map = state.map;

  // Friendly-safe linear-falloff AoE blast (never damages player!)
  const targetIds = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    const d = Math.hypot(e.x - x, e.y - y);
    if (d <= radius + e.radius) {
      if (opts.checkLos && !hasLineOfSight(map, x, y, e.x, e.y)) continue;
      targetIds.push(e.id);
    }
  }

  for (let t = 0; t < targetIds.length; t++) {
    const idx = state.enemies.findIndex(e => e.id === targetIds[t]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    const dx = e.x - x;
    const dy = e.y - y;
    const d = Math.hypot(dx, dy);
    const edgeFrac = engClamp(Math.max(0, d - e.radius) / Math.max(1, radius), 0, 1);
    const dmg = Math.round(engLerp(centerDmg, minDmg, edgeFrac));
    const nx = d > 0.001 ? dx / d : Math.cos(state.player.angle);
    const ny = d > 0.001 ? dy / d : Math.sin(state.player.angle);
    const kb = knockback * (0.55 + 0.45 * (1 - edgeFrac));

    if (!engIsStationary(e)) {
      e.knockVx += nx * kb;
      e.knockVy += ny * kb;
      const shoved = resolveCircleWalls(map, e.x + nx * 8, e.y + ny * 8, e.radius);
      e.x = shoved.x;
      e.y = shoved.y;
    }

    engDamageEnemy(state, idx, dmg, kind, events, { color: opts.popupColor ?? color, scale: 1.08 });
  }

  engPushShockwave(state, {
    x,
    y,
    radius: 10,
    maxRadius: radius,
    life: 0.34,
    maxLife: 0.34,
    color,
    kind,
  });
  engSpawnBurst(state, x, y, 15, {
    color,
    altColor: PALETTE.ivory,
    speedMin: 65,
    speedMax: 245,
    lifeMin: 0.16,
    lifeMax: 0.38,
    sizeMin: 2.2,
    sizeMax: 5.0,
    drag: 5.2,
    kind: 'spark',
  });
  engSpawnBurst(state, x, y, 7, {
    color: '#342c28',
    altColor: color,
    speedMin: 30,
    speedMax: 110,
    lifeMin: 0.24,
    lifeMax: 0.46,
    sizeMin: 3.5,
    sizeMax: 7.0,
    drag: 4.2,
    kind: 'dust',
  });
  engPushDecal(state, {
    kind: 'scorch',
    x,
    y,
    radius: radius * 0.52,
    angle: state.rng.range(0, Math.PI * 2),
    alpha: 0.44,
    color: '#181412',
  });
  engPushDecal(state, {
    kind: 'crater',
    x,
    y,
    radius: radius * 0.26,
    angle: state.rng.range(0, Math.PI * 2),
    alpha: 0.55,
    color: '#121314',
  });
  engAddShake(state, opts.shake ?? 4.8);
}

function engIsPlayerInvulnerable(player) {
  return player.dashTimer > 0 || player.invulnTimer > 0;
}

function engHurtPlayer(state, damage, sourceX, sourceY, events) {
  const player = state.player;
  if (engIsPlayerInvulnerable(player) || state.mode !== GAME_STATES.PLAYING) return;

  player.hp = Math.max(0, player.hp - damage);
  player.invulnTimer = ENG_PLAYER_INVULN_DURATION;
  player.hurtFlash = 0.26;

  const dx = player.x - sourceX;
  const dy = player.y - sourceY;
  const dist = Math.hypot(dx, dy);
  const nx = dist > 0.001 ? dx / dist : 1;
  const ny = dist > 0.001 ? dy / dist : 0;
  player.vx += nx * 210;
  player.vy += ny * 210;

  const pushed = resolveCircleWalls(
    state.map,
    player.x + nx * 6,
    player.y + ny * 6,
    player.radius,
  );
  player.x = pushed.x;
  player.y = pushed.y;

  engSpawnBurst(state, player.x, player.y, 10, {
    color: '#d9483b',
    altColor: PALETTE.ivory,
    speedMin: 80,
    speedMax: 230,
    lifeMin: 0.16,
    lifeMax: 0.34,
    sizeMin: 2.2,
    sizeMax: 4.5,
    kind: 'spark',
  });
  engSpawnDamagePopup(state, player.x, player.y - 6, damage, '#ff7362', 1.15);
  engAddShake(state, 9.0);

  events.push({
    type: 'player_hurt',
    x: player.x,
    y: player.y,
    damage,
    hp: player.hp,
  });

  if (player.hp <= 0) {
    state.mode = GAME_STATES.GAME_OVER;
    player.weapon.firing = false;
    player.weapon.specialActive = false;
    player.weapon.specialTimer = 0;
    player.weapon.cryoFiring = false;
    player.weapon.laserHitPoints = [];
    if (state.score > state.bestScore) {
      state.bestScore = state.score;
      engSaveBestScore(state.bestScore);
    }
    events.push({
      type: 'game_over',
      wave: state.wave,
      score: state.score,
      kills: state.kills,
    });
  }
}

function engUpdateAim(state, input) {
  const player = state.player;
  if (!input) {
    return {
      aimX: player.x + Math.cos(player.angle) * 200,
      aimY: player.y + Math.sin(player.angle) * 200,
      hasCursor: false,
    };
  }

  if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
    player.angle = input.aimAngle;
    return {
      aimX: player.x + Math.cos(player.angle) * 240,
      aimY: player.y + Math.sin(player.angle) * 240,
      hasCursor: false,
    };
  }

  let aimX = null;
  let aimY = null;
  if (
    typeof input.mouseWorldX === 'number' && Number.isFinite(input.mouseWorldX) &&
    typeof input.mouseWorldY === 'number' && Number.isFinite(input.mouseWorldY)
  ) {
    aimX = input.mouseWorldX;
    aimY = input.mouseWorldY;
  } else if (
    typeof input.mouseScreenX === 'number' && Number.isFinite(input.mouseScreenX) &&
    typeof input.mouseScreenY === 'number' && Number.isFinite(input.mouseScreenY)
  ) {
    aimX = state.cam.x + input.mouseScreenX;
    aimY = state.cam.y + input.mouseScreenY;
  } else if (
    typeof input.mouseX === 'number' && Number.isFinite(input.mouseX) &&
    typeof input.mouseY === 'number' && Number.isFinite(input.mouseY)
  ) {
    aimX = state.cam.x + input.mouseX;
    aimY = state.cam.y + input.mouseY;
  }

  if (aimX !== null && aimY !== null) {
    const dx = aimX - player.x;
    const dy = aimY - player.y;
    if (dx * dx + dy * dy > 1) {
      player.angle = Math.atan2(dy, dx);
    }
    return { aimX, aimY, hasCursor: true };
  }

  return {
    aimX: player.x + Math.cos(player.angle) * 200,
    aimY: player.y + Math.sin(player.angle) * 200,
    hasCursor: false,
  };
}

// =========================================================================
// CLASS 1: LASER — Growing wall-piercing beam + Repulse shockwave
// =========================================================================

function engUpdateLaserWeapon(state, dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.laser;
  const widthGrowRate = def.laserWidthGrowRate ?? 13.5;
  const widthShrinkRate = def.laserWidthShrinkRate ?? 34;
  const wantsFire = Boolean(input && input.mouseDown) && !w.overheated && w.charge > 0;

  w.laserRefundFlash = Math.max(0, (w.laserRefundFlash || 0) - dt);
  w.laserHitPoints = [];

  if (wantsFire) {
    w.firing = true;
    w.regenDelayTimer = def.chargeRegenDelay;

    w.charge = Math.max(0, w.charge - def.chargeDrainRate * dt);
    w.laserLength = Math.min(w.laserMaxLen, w.laserLength + def.laserGrowRate * dt);
    w.laserWidth = Math.min(w.laserMaxWidth, w.laserWidth + widthGrowRate * dt);

    const lenRatio = (w.laserLength - w.laserMinLen) / Math.max(1, w.laserMaxLen - w.laserMinLen);
    const widthRatio = (w.laserWidth - w.laserMinWidth) / Math.max(1, w.laserMaxWidth - w.laserMinWidth);
    const rampRatio = Math.max(0, Math.min(1, 0.5 * (lenRatio + widthRatio)));
    const minDps = w.laserMinDps ?? def.laserMinDps ?? def.laserDps ?? 120;
    const maxDps = w.laserMaxDps ?? def.laserMaxDps ?? minDps;
    const currentDps = minDps + (maxDps - minDps) * rampRatio;
    w.laserCurrentDps = currentDps;

    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    const mx = player.x + cos * (player.radius + 4);
    const my = player.y + sin * (player.radius + 4);
    const tx = mx + cos * w.laserLength;
    const ty = my + sin * w.laserLength;

    w.laserMuzzleX = mx;
    w.laserMuzzleY = my;
    w.laserTipX = tx;
    w.laserTipY = ty;

    const beamHalfW = w.laserWidth * 0.5;
    const baseDmg = currentDps * dt;
    const popupScale = 0.9 + rampRatio * 0.28;
    const popupColor = rampRatio >= 0.72 ? '#d6fcff' : PALETTE.laserMid;
    let hitAny = false;

    for (let i = state.enemies.length - 1; i >= 0; i--) {
      const e = state.enemies[i];
      if (e.orphaned || e.hp <= 0) continue;
      const hitRadius = e.radius + beamHalfW;
      const closest = engClosestPointOnSeg(mx, my, tx, ty, e.x, e.y);
      if (closest.distSq <= hitRadius * hitRadius) {
        hitAny = true;
        const mult = e.freezeTimer > 0 ? (CLASSES.cryo.frozenDamageMult ?? 1.45) : 1;
        const dmg = baseDmg * mult;
        e.hp -= dmg;
        e.hurtFlash = 0.08;
        e.lastHitWeapon = 'laser';
        e.laserDmgAccum = (e.laserDmgAccum || 0) + dmg;
        e.laserPopupTimer = (e.laserPopupTimer || 0) - dt;

        w.laserHitPoints.push({ x: closest.x, y: closest.y, enemyId: e.id });

        if (state.rng.chance(Math.min(1, dt * 26))) {
          engSpawnBurst(state, closest.x, closest.y, 1, {
            color: PALETTE.laserCore,
            altColor: PALETTE.laserMid,
            speedMin: 60,
            speedMax: 185,
            lifeMin: 0.1,
            lifeMax: 0.22,
            sizeMin: 1.6,
            sizeMax: 3.1 + (w.laserWidth / w.laserMaxWidth) * 1.4,
            angle: player.angle + Math.PI,
            spread: 2.1,
            drag: 7,
            kind: 'spark',
          });
        }

        if (e.laserPopupTimer <= 0 && e.laserDmgAccum >= 1) {
          engSpawnDamagePopup(state, e.x, e.y, e.laserDmgAccum, popupColor, popupScale);
          e.laserDmgAccum = 0;
          e.laserPopupTimer = ENG_LASER_POPUP_INTERVAL;
        }

        if (e.hp <= 0) {
          engKillEnemy(state, i, events, 'laser');
        }
      } else if (e.laserDmgAccum >= 1) {
        e.laserPopupTimer = (e.laserPopupTimer || 0) - dt;
        if (e.laserPopupTimer <= 0) {
          engSpawnDamagePopup(state, e.x, e.y, e.laserDmgAccum, popupColor, popupScale);
          e.laserDmgAccum = 0;
          e.laserPopupTimer = ENG_LASER_POPUP_INTERVAL;
        }
      }
    }

    if (state.rng.chance(Math.min(1, dt * 20))) {
      engPushParticle(state, {
        x: tx,
        y: ty,
        vx: state.rng.range(-45, 45),
        vy: state.rng.range(-45, 45),
        size: state.rng.range(1.6, 3.0 + (w.laserWidth / w.laserMaxWidth) * 1.5),
        life: 0.14,
        maxLife: 0.14,
        color: PALETTE.laserMid,
        drag: 5,
        kind: 'spark',
      });
    }

    const widthFrac = widthRatio;
    engAddShake(state, (hitAny ? 1.8 : 0.85) + widthFrac * 1.15);

    if (w.charge <= 0) {
      w.charge = 0;
      w.overheated = true;
      w.firing = false;
      events.push({ type: 'laser_empty', x: mx, y: my });
      engSpawnBurst(state, mx, my, 8, {
        color: PALETTE.amber,
        altColor: PALETTE.laserMid,
        speedMin: 40,
        speedMax: 120,
        lifeMin: 0.18,
        lifeMax: 0.32,
        sizeMin: 2,
        sizeMax: 3.5,
        angle: player.angle,
        spread: 1.6,
        kind: 'dust',
      });
    }
  } else {
    w.firing = false;
    w.laserLength = Math.max(w.laserMinLen, w.laserLength - def.laserShrinkRate * dt);
    w.laserWidth = Math.max(w.laserMinWidth, w.laserWidth - widthShrinkRate * dt);
    const lenRatio = (w.laserLength - w.laserMinLen) / Math.max(1, w.laserMaxLen - w.laserMinLen);
    const widthRatio = (w.laserWidth - w.laserMinWidth) / Math.max(1, w.laserMaxWidth - w.laserMinWidth);
    const rampRatio = Math.max(0, Math.min(1, 0.5 * (lenRatio + widthRatio)));
    const minDps = w.laserMinDps ?? def.laserMinDps ?? def.laserDps ?? 120;
    const maxDps = w.laserMaxDps ?? def.laserMaxDps ?? minDps;
    w.laserCurrentDps = minDps + (maxDps - minDps) * rampRatio;

    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    w.laserMuzzleX = player.x + cos * (player.radius + 4);
    w.laserMuzzleY = player.y + sin * (player.radius + 4);
    w.laserTipX = w.laserMuzzleX + cos * w.laserLength;
    w.laserTipY = w.laserMuzzleY + sin * w.laserLength;

    if (w.regenDelayTimer > 0) {
      w.regenDelayTimer = Math.max(0, w.regenDelayTimer - dt);
    } else if (w.charge < w.maxCharge) {
      w.charge = Math.min(w.maxCharge, w.charge + def.chargeRegenRate * dt);
    }

    if (w.overheated && w.charge >= def.overheatResume) {
      w.overheated = false;
      events.push({ type: 'laser_ready', x: player.x, y: player.y });
    }

    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      if (e.laserDmgAccum >= 1) {
        engSpawnDamagePopup(state, e.x, e.y, e.laserDmgAccum, PALETTE.laserMid, 0.94);
        e.laserDmgAccum = 0;
        e.laserPopupTimer = 0;
      }
    }
  }
}

function engTriggerLaserSpecial(state, _aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.laser;
  const radius = def.specialRadius ?? 215;
  const kbForce = def.specialKnockback ?? 640;
  const dmg = def.specialDamage ?? 22;
  const stun = def.specialStun ?? 0.42;

  w.specialCooldown = def.specialCooldown ?? 4.2;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialActive = false;

  const targets = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (Math.hypot(e.x - player.x, e.y - player.y) <= radius + e.radius) {
      targets.push(e.id);
    }
  }
  for (let t = 0; t < targets.length; t++) {
    const idx = state.enemies.findIndex(e => e.id === targets[t]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    const dx = e.x - player.x;
    const dy = e.y - player.y;
    const dist = Math.hypot(dx, dy);
    const nx = dist > 0.001 ? dx / dist : Math.cos(player.angle);
    const ny = dist > 0.001 ? dy / dist : Math.sin(player.angle);

    if (!engIsStationary(e)) {
      e.stunTimer = Math.max(e.stunTimer || 0, stun);
      e.knockVx += nx * kbForce;
      e.knockVy += ny * kbForce;
      const shoved = resolveCircleWalls(state.map, e.x + nx * 16, e.y + ny * 16, e.radius);
      e.x = shoved.x;
      e.y = shoved.y;
    }

    engDamageEnemy(state, idx, dmg, 'laser_repulse', events, { color: PALETTE.laserMid, scale: 0.98 });
  }

  engPushShockwave(state, {
    x: player.x,
    y: player.y,
    radius: 18,
    maxRadius: radius,
    life: 0.34,
    maxLife: 0.34,
    color: PALETTE.laserMid,
    kind: 'repulse',
  });
  engSpawnBurst(state, player.x, player.y, 18, {
    color: PALETTE.laserCore,
    altColor: PALETTE.laserMid,
    speedMin: 160,
    speedMax: 340,
    lifeMin: 0.16,
    lifeMax: 0.32,
    sizeMin: 2.0,
    sizeMax: 4.2,
    drag: 5.5,
    kind: 'spark',
  });
  engAddShake(state, 4.2);
  events.push({ type: 'laser_repulse', x: player.x, y: player.y, radius });
}

// =========================================================================
// CLASS 2: SWORD — Crescent cleave + Space Phase Dash + Overdrive special
// =========================================================================

function engSwordPhaseDashWidth(def = CLASSES.sword) {
  if (def && def.radiusRange && def.arcAngle) {
    return 2 * def.radiusRange * Math.sin(def.arcAngle * 0.5);
  }
  return (def && def.phaseDashWidth) || 223;
}

function engUpdateSwordWeapon(state, _dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.sword;

  if (player.isPhaseDash && player.dashTimer > 0) {
    w.firing = false;
    return;
  }

  const wantsSwing = Boolean(input && (input.mouseDown || input.mousePressed));

  if (wantsSwing && w.swordTimer <= 0) {
    const buffed = Boolean(w.specialActive);
    const atkSpdMult = buffed ? (def.specialAttackSpeedMult ?? 1.55) : 1;
    const dmgMult = buffed ? (def.specialDamageMult ?? 1.50) : 1;
    const effCooldown = def.cooldown / atkSpdMult;
    const effSwingDur = buffed ? def.swingDuration / 1.28 : def.swingDuration;
    const effDamage = buffed ? Math.round(def.damage * dmgMult) : def.damage;

    w.swordTimer = effCooldown;
    w.swordActiveTimer = effSwingDur;
    w.recoil = 0.6;

    const swingDir = w.swordDir;
    w.swordDir = -w.swordDir;

    state.slashes.push({
      x: player.x,
      y: player.y,
      angle: player.angle,
      arcAngle: def.arcAngle,
      radius: def.radiusRange,
      dir: swingDir,
      buffed,
      age: 0,
      duration: effSwingDur + 0.05,
    });
    events.push({ type: 'sword_swing', x: player.x, y: player.y, angle: player.angle, dir: swingDir, buffed });

    engPushDecal(state, {
      kind: 'slash',
      x: player.x + Math.cos(player.angle) * (def.radiusRange * 0.45),
      y: player.y + Math.sin(player.angle) * (def.radiusRange * 0.45),
      radius: def.radiusRange * 0.52,
      angle: player.angle,
      alpha: 0.24,
      color: '#1b1d1e',
    });

    const halfArc = def.arcAngle * 0.5;
    const hitTargets = [];
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      const dx = e.x - player.x;
      const dy = e.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > def.radiusRange + e.radius) continue;
      const veryClose = dist <= player.radius + e.radius + 14;
      const diff = Math.abs(engAngleDiff(Math.atan2(dy, dx), player.angle));
      if (!veryClose && diff > halfArc) continue;
      if (dist > 44 && !hasLineOfSight(state.map, player.x, player.y, e.x, e.y)) continue;
      hitTargets.push(e.id);
    }

    for (let t = 0; t < hitTargets.length; t++) {
      const idx = state.enemies.findIndex(e => e.id === hitTargets[t]);
      if (idx < 0) continue;
      const e = state.enemies[idx];
      const dx = e.x - player.x;
      const dy = e.y - player.y;
      const dist = Math.hypot(dx, dy);
      const kx = dist > 0.001 ? dx / dist : Math.cos(player.angle);
      const ky = dist > 0.001 ? dy / dist : Math.sin(player.angle);
      if (!engIsStationary(e)) {
        e.knockVx += kx * def.knockback;
        e.knockVy += ky * def.knockback;
        const shove = resolveCircleWalls(state.map, e.x + kx * 12, e.y + ky * 12, e.radius);
        e.x = shove.x;
        e.y = shove.y;
      }

      engSpawnBurst(state, e.x, e.y, buffed ? 11 : 9, {
        color: PALETTE.swordCore,
        altColor: buffed ? '#ffe89c' : PALETTE.swordSpark,
        speedMin: 110,
        speedMax: 300,
        lifeMin: 0.14,
        lifeMax: 0.3,
        sizeMin: 2,
        sizeMax: buffed ? 4.6 : 4.2,
        angle: Math.atan2(ky, kx),
        spread: 1.5,
        drag: 6,
        kind: 'spark',
      });
      events.push({ type: 'sword_hit', x: e.x, y: e.y, damage: effDamage });
      engDamageEnemy(state, idx, effDamage, 'sword', events, {
        color: buffed ? PALETTE.swordCore : PALETTE.swordBlade,
        scale: buffed ? 1.24 : 1.12,
        hurtFlash: 0.16,
      });
    }

    if (hitTargets.length > 0) {
      state.hitstop = Math.max(state.hitstop, 0.032);
      engAddShake(state, hitTargets.length >= 2 ? 7.8 : 5.5);
    } else {
      engAddShake(state, 1.6);
    }
  }

  w.firing = w.swordActiveTimer > 0;
}

function engTriggerSwordSpecial(state, _aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.sword;
  const dur = def.specialDuration ?? 4.0;

  w.specialCooldown = def.specialCooldown ?? 8.0;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialTimer = dur;
  w.specialActive = true;

  engPushShockwave(state, {
    x: player.x,
    y: player.y,
    radius: 14,
    maxRadius: 76,
    life: 0.3,
    maxLife: 0.3,
    color: def.accent,
    kind: 'sword_buff',
  });
  engAddShake(state, 2.8);
  events.push({ type: 'sword_buff', x: player.x, y: player.y, duration: dur });
}

function engTickSwordSpecial(state, dt, _events) {
  const w = state.player.weapon;
  if (!w.specialActive) return;
  w.specialTimer = Math.max(0, w.specialTimer - dt);
  if (w.specialTimer <= 0) {
    w.specialActive = false;
    w.specialTimer = 0;
  }
}

function engTickSwordPhaseDash(state, dt, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.sword;
  const speed = def.specialDashSpeed ?? 1380;
  const buffed = Boolean(w.specialActive);
  const baseDmg = def.specialDashDamage ?? 135;
  const dmg = buffed ? Math.round(baseDmg * (def.specialDamageMult ?? 1.50)) : baseDmg;
  const phaseW = engSwordPhaseDashWidth(def);
  const halfW = phaseW * 0.5;
  const kbForce = def.specialDashKnockback ?? 260;

  const prevX = player.x;
  const prevY = player.y;
  const stepDt = Math.min(dt, player.dashTimer);
  player.dashTimer = Math.max(0, player.dashTimer - dt);

  const minBound = 2 * TILE_SIZE + player.radius;
  const maxBoundX = state.map.width - 2 * TILE_SIZE - player.radius;
  const maxBoundY = state.map.height - 2 * TILE_SIZE - player.radius;
  player.x = engClamp(prevX + player.dashDirX * speed * stepDt, minBound, maxBoundX);
  player.y = engClamp(prevY + player.dashDirY * speed * stepDt, minBound, maxBoundY);
  const effMoveSpeed = buffed ? def.speed * (def.specialSpeedMult ?? 1.35) : def.speed;
  player.vx = player.dashDirX * effMoveSpeed;
  player.vy = player.dashDirY * effMoveSpeed;

  engPushPhaseTrail(state, {
    x0: prevX,
    y0: prevY,
    x1: player.x,
    y1: player.y,
    width: phaseW,
    buffed,
    life: 0.34,
    maxLife: 0.34,
    color: buffed ? '#ffe89c' : PALETTE.swordBlade,
  });
  engPushAfterimage(state, {
    x: prevX,
    y: prevY,
    angle: player.angle,
    classId: player.classId,
    life: 0.24,
    maxLife: 0.24,
  });

  if (!player.phaseHitIds) player.phaseHitIds = new Set();
  const hits = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0 || player.phaseHitIds.has(e.id)) continue;
    const hitR = halfW + e.radius;
    const c = engClosestPointOnSeg(prevX, prevY, player.x, player.y, e.x, e.y);
    if (c.distSq <= hitR * hitR) {
      player.phaseHitIds.add(e.id);
      hits.push(e.id);
    }
  }

  for (let h = 0; h < hits.length; h++) {
    const idx = state.enemies.findIndex(e => e.id === hits[h]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    if (!engIsStationary(e)) {
      e.knockVx += player.dashDirX * kbForce;
      e.knockVy += player.dashDirY * kbForce;
      const shoved = resolveCircleWalls(state.map, e.x + player.dashDirX * 14, e.y + player.dashDirY * 14, e.radius);
      e.x = shoved.x;
      e.y = shoved.y;
    }
    engSpawnBurst(state, e.x, e.y, 10, {
      color: PALETTE.swordCore,
      altColor: buffed ? '#ffe89c' : PALETTE.swordSpark,
      speedMin: 120,
      speedMax: 310,
      lifeMin: 0.16,
      lifeMax: 0.32,
      sizeMin: 2.2,
      sizeMax: 4.5,
      angle: Math.atan2(player.dashDirY, player.dashDirX),
      spread: 1.5,
      drag: 6,
      kind: 'spark',
    });
    events.push({ type: 'sword_hit', x: e.x, y: e.y, damage: dmg });
    engDamageEnemy(state, idx, dmg, 'sword_phase', events, {
      color: PALETTE.swordCore,
      scale: buffed ? 1.32 : 1.24,
      hurtFlash: 0.18,
    });
  }

  if (hits.length > 0) {
    state.hitstop = Math.max(state.hitstop, 0.03);
    engAddShake(state, 6.8);
  }

  if (player.dashTimer <= 0) {
    player.isPhaseDash = false;
    player.phaseHitIds = null;

    if (circleHitsWall(state.map, player.x, player.y, player.radius)) {
      const safe = findSafeFloorNear(state.map, player.x, player.y, player.radius, player.dashDirX, player.dashDirY, 180);
      if (safe) {
        player.x = safe.x;
        player.y = safe.y;
      } else {
        const fallback = resolveCircleWalls(state.map, player.x, player.y, player.radius);
        player.x = fallback.x;
        player.y = fallback.y;
      }
    }

    engSpawnBurst(state, player.x, player.y, 10, {
      color: PALETTE.swordBlade,
      altColor: PALETTE.ivory,
      speedMin: 60,
      speedMax: 165,
      lifeMin: 0.14,
      lifeMax: 0.28,
      sizeMin: 2.0,
      sizeMax: 3.8,
      drag: 6,
      kind: 'spark',
    });
  }
}

// =========================================================================
// CLASS 3: BLASTER — Piercing ricochet bolts + 3-volley Fan Barrage
// =========================================================================

function engSpawnBlasterBolt(state, angle, opts = {}) {
  const player = state.player;
  const def = CLASSES.blaster;
  const speed = opts.speed ?? def.boltSpeed ?? 820;
  const radius = opts.radius ?? def.boltRadius ?? 8;
  const damage = opts.damage ?? def.damage ?? 34;
  const maxBounces = opts.maxBounces ?? def.maxBounces ?? 0;
  const unlimitedBounces = opts.unlimitedBounces ?? Boolean(def.unlimitedBounces);
  const maxDist = opts.maxDist ?? def.maxDist ?? 1840;
  const life = opts.life ?? def.boltLife ?? 3.0;
  const bouncePush = Math.max(2.5, radius * 0.75);

  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let mx = player.x + cos * (player.radius + 8);
  let my = player.y + sin * (player.radius + 8);
  let vx = cos * speed;
  let vy = sin * speed;
  let bounces = 0;

  const muzzleCheck = raycastWalls(state.map, player.x, player.y, mx, my, 2);
  if (muzzleCheck.hit) {
    const { nx, ny } = engUnitNormal(muzzleCheck, -cos, -sin);
    let candX = muzzleCheck.x + nx * bouncePush;
    let candY = muzzleCheck.y + ny * bouncePush;
    if (circleHitsWall(state.map, candX, candY, 0.5)) {
      const midX = muzzleCheck.x + nx * 1.5;
      const midY = muzzleCheck.y + ny * 1.5;
      if (!circleHitsWall(state.map, midX, midY, 0.5)) {
        candX = midX;
        candY = midY;
      } else {
        candX = player.x;
        candY = player.y;
      }
    }
    mx = candX;
    my = candY;
    const dot = vx * nx + vy * ny;
    vx -= 2 * dot * nx;
    vy -= 2 * dot * ny;
    bounces = 1;
  }

  state.projectiles.push({
    id: state.nextEntityId++,
    owner: 'player',
    source: 'player',
    kind: 'blaster',
    isBarrage: Boolean(opts.isBarrage),
    x: mx,
    y: my,
    prevX: mx,
    prevY: my,
    vx,
    vy,
    radius,
    damage,
    bounces,
    maxBounces,
    unlimitedBounces,
    distTraveled: 0,
    maxDist,
    hitIds: new Set(),
    ricochet: true,
    pierce: true,
    life,
    maxLife: life,
    color: PALETTE.blasterBody,
    trail: [{ x: mx, y: my }],
  });

  engSpawnBurst(state, mx, my, 3, {
    color: PALETTE.blasterCore,
    altColor: PALETTE.blasterBody,
    speedMin: 60,
    speedMax: 150,
    lifeMin: 0.07,
    lifeMax: 0.13,
    sizeMin: 1.5,
    sizeMax: 3.0,
    angle,
    spread: 0.85,
    drag: 8,
    kind: 'spark',
  });
  return { mx, my };
}

function engStartBlasterReload(state, manual, events) {
  const w = state.player.weapon;
  w.reloading = true;
  w.reloadTimer = w.reloadTime;
  w.firing = false;
  events.push({ type: 'blaster_reload_start', x: state.player.x, y: state.player.y, manual: Boolean(manual) });
}

function engFireBlasterBarrageVolley(state, volleyIdx, events) {
  const player = state.player;
  const def = CLASSES.blaster;
  const count = def.specialBoltsPerVolley ?? 5;
  const spread = def.specialSpreadAngle ?? 0.96;
  const dmg = def.specialDamage ?? 26;
  const maxBounces = def.specialMaxBounces ?? 0;
  const maxDist = def.specialMaxDist ?? 1560;
  const offset = volleyIdx === 1 ? -0.045 : volleyIdx === 2 ? 0.045 : 0;

  for (let i = 0; i < count; i++) {
    const frac = count > 1 ? i / (count - 1) - 0.5 : 0;
    engSpawnBlasterBolt(state, player.angle + offset + frac * spread, {
      damage: dmg,
      maxBounces,
      unlimitedBounces: Boolean(def.unlimitedBounces),
      maxDist,
      isBarrage: true,
    });
  }
  engAddShake(state, 3.0);
  events.push({ type: 'blaster_barrage', x: player.x, y: player.y, volley: volleyIdx + 1 });
}

function engTriggerBlasterSpecial(state, _aimInfo, events) {
  const w = state.player.weapon;
  const def = CLASSES.blaster;
  const volleys = def.specialVolleys ?? 3;

  w.specialCooldown = def.specialCooldown ?? 3.8;
  w.specialMaxCooldown = w.specialCooldown;
  w.barrageVolleysLeft = volleys;
  w.barrageIndex = 0;
  w.specialActive = true;

  engFireBlasterBarrageVolley(state, 0, events);
  w.barrageVolleysLeft -= 1;
  w.barrageIndex = 1;
  w.barrageTimer = def.specialVolleyInterval ?? 0.08;
  if (w.barrageVolleysLeft <= 0) w.specialActive = false;
}

function engTickBlasterSpecial(state, dt, events) {
  const w = state.player.weapon;
  if (w.barrageVolleysLeft <= 0) {
    w.specialActive = false;
    return;
  }
  const def = CLASSES.blaster;
  w.barrageTimer -= dt;
  if (w.barrageTimer <= 0) {
    engFireBlasterBarrageVolley(state, w.barrageIndex, events);
    w.barrageVolleysLeft -= 1;
    w.barrageIndex += 1;
    w.barrageTimer += def.specialVolleyInterval ?? 0.08;
    if (w.barrageVolleysLeft <= 0) w.specialActive = false;
  }
}

function engUpdateBlasterWeapon(state, dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.blaster;

  if (w.reloading) {
    w.firing = false;
    w.reloadTimer = Math.max(0, w.reloadTimer - dt);
    if (w.reloadTimer <= 0) {
      w.reloading = false;
      w.reloadTimer = 0;
      w.ammo = w.magSize;
      events.push({ type: 'blaster_reload_done', x: player.x, y: player.y });
    }
    return;
  }

  if (input && input.reload && w.ammo < w.magSize) {
    engStartBlasterReload(state, true, events);
    return;
  }

  const wantsFire = Boolean(input && (input.mouseDown || input.mousePressed));
  if (wantsFire && w.blasterTimer <= 0 && w.ammo > 0) {
    w.blasterTimer = def.cooldown;
    w.firing = true;
    w.recoil = 1.0;
    w.ammo = Math.max(0, w.ammo - 1);

    const spread = state.rng.range(-def.spread * 0.5, def.spread * 0.5);
    const shotAngle = player.angle + spread;
    const { mx, my } = engSpawnBlasterBolt(state, shotAngle);
    engAddShake(state, 1.8);
    events.push({ type: 'blaster_fire', x: mx, y: my, angle: shotAngle, ammo: w.ammo });

    if (w.ammo <= 0) engStartBlasterReload(state, false, events);
  } else {
    w.firing = wantsFire && w.ammo > 0;
  }
}

// =========================================================================
// CLASS 4: MORTAR — Over-wall artillery shell + 5-shell Cluster Strike
// =========================================================================

function engLaunchPlayerLob(state, targetX, targetY, opts) {
  const player = state.player;
  const def = CLASSES.mortar;
  let dx = targetX - player.x;
  let dy = targetY - player.y;
  const rawDist = Math.hypot(dx, dy);
  const minR = def.minRange ?? 55;
  const maxR = def.maxRange ?? 500;
  const dist = engClamp(rawDist, minR, maxR);
  const ang = rawDist > 0.5 ? Math.atan2(dy, dx) : player.angle;
  let tx = player.x + Math.cos(ang) * dist;
  let ty = player.y + Math.sin(ang) * dist;

  // Snap target out of walls cleanly so explosions always land on walkable courtyard
  const innerMin = 2 * TILE_SIZE + 12;
  tx = engClamp(tx, innerMin, state.map.width - innerMin);
  ty = engClamp(ty, innerMin, state.map.height - innerMin);
  if (circleHitsWall(state.map, tx, ty, 12)) {
    const safe = findSafeFloorNear(state.map, tx, ty, 12, Math.cos(ang), Math.sin(ang), def.wallSnapSearch ?? 96);
    if (safe) {
      tx = safe.x;
      ty = safe.y;
    }
  }

  const finalDist = Math.hypot(tx - player.x, ty - player.y);
  const arcHeight = (def.arcBaseHeight ?? 82) + finalDist * (def.arcDistFactor ?? 0.14);

  if (state.lobs.length >= ENG_MAX_LOBS) {
    state.lobs.shift();
  }
  state.lobs.push({
    id: state.nextEntityId++,
    owner: 'player',
    kind: opts.kind ?? 'player_mortar',
    x: player.x,
    y: player.y,
    startX: player.x,
    startY: player.y,
    targetX: tx,
    targetY: ty,
    z: 0,
    elapsed: 0,
    duration: opts.duration ?? def.flightTime ?? 0.56,
    arcHeight,
    radius: opts.radius ?? def.blastRadius ?? 88,
    damage: opts.damage ?? def.damage ?? 72,
    falloffMinDmg: opts.falloffMinDmg ?? def.falloffMinDmg ?? 38,
    knockback: opts.knockback ?? def.knockback ?? 290,
    color: def.accent,
  });
}

function engUpdateMortarWeapon(state, _dt, input, events, aimInfo) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.mortar;
  const wantsFire = Boolean(input && (input.mouseDown || input.mousePressed));

  if (wantsFire && w.mortarTimer <= 0) {
    w.mortarTimer = def.cooldown ?? 0.68;
    w.firing = true;
    w.recoil = 0.85;
    const tx = aimInfo ? aimInfo.aimX : player.x + Math.cos(player.angle) * 260;
    const ty = aimInfo ? aimInfo.aimY : player.y + Math.sin(player.angle) * 260;
    engLaunchPlayerLob(state, tx, ty, {
      kind: 'player_mortar',
      duration: def.flightTime,
      radius: def.blastRadius,
      damage: def.damage,
      falloffMinDmg: def.falloffMinDmg,
      knockback: def.knockback,
    });
    engAddShake(state, 2.4);
    events.push({ type: 'player_mortar_fire', x: player.x, y: player.y });
  } else {
    w.firing = false;
  }
}

function engTriggerMortarSpecial(state, aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.mortar;
  w.specialCooldown = def.specialCooldown ?? 4.8;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialActive = true;

  const baseX = aimInfo ? aimInfo.aimX : player.x + Math.cos(player.angle) * 260;
  const baseY = aimInfo ? aimInfo.aimY : player.y + Math.sin(player.angle) * 260;
  const ringR = def.specialRingRadius ?? 74;
  const stagger = def.specialStagger ?? 0.08;

  const offsets = [{ x: 0, y: 0 }];
  const ringCount = (def.specialShells ?? 5) - 1;
  for (let i = 0; i < ringCount; i++) {
    const a = player.angle + (i / ringCount) * Math.PI * 2;
    offsets.push({ x: Math.cos(a) * ringR, y: Math.sin(a) * ringR });
  }

  w.pendingClusters = offsets.map((off, idx) => ({
    tx: baseX + off.x,
    ty: baseY + off.y,
    timer: idx * stagger,
  }));

  // Fire first center shell immediately
  const first = w.pendingClusters.shift();
  if (first) {
    engLaunchPlayerLob(state, first.tx, first.ty, {
      kind: 'cluster',
      duration: def.specialFlightTime,
      radius: def.specialBlastRadius,
      damage: def.specialDamage,
      falloffMinDmg: def.specialFalloffMinDmg,
      knockback: def.specialKnockback,
    });
    engAddShake(state, 3.0);
    events.push({ type: 'player_mortar_fire', x: player.x, y: player.y, cluster: true });
  }
  if (w.pendingClusters.length === 0) w.specialActive = false;
}

function engTickMortarSpecial(state, dt, events) {
  const w = state.player.weapon;
  if (!w.pendingClusters || w.pendingClusters.length === 0) {
    w.specialActive = false;
    return;
  }
  const def = CLASSES.mortar;
  for (let i = w.pendingClusters.length - 1; i >= 0; i--) {
    const c = w.pendingClusters[i];
    c.timer -= dt;
    if (c.timer <= 0) {
      w.pendingClusters.splice(i, 1);
      engLaunchPlayerLob(state, c.tx, c.ty, {
        kind: 'cluster',
        duration: def.specialFlightTime,
        radius: def.specialBlastRadius,
        damage: def.specialDamage,
        falloffMinDmg: def.specialFalloffMinDmg,
        knockback: def.specialKnockback,
      });
      events.push({ type: 'player_mortar_fire', x: state.player.x, y: state.player.y, cluster: true });
    }
  }
  w.specialActive = w.pendingClusters.length > 0;
}

// =========================================================================
// CLASS 5: TESLA — Corner-jumping chain arcs + Storm Call sky strikes
// =========================================================================

function engTriggerTeslaChainZap(state, cx, cy, excludeEnemyId, events, opts = {}) {
  const def = CLASSES.tesla;
  const radius = def.chainZapRadius ?? 68;
  const dmg = def.chainZapDamage ?? 18;
  const stun = def.chainZapStun ?? 0.06;

  if (opts.emitShockwave !== false) {
    engPushShockwave(state, {
      x: cx,
      y: cy,
      radius: 8,
      maxRadius: radius,
      life: 0.2,
      maxLife: 0.2,
      color: def.accent,
      kind: 'tesla_zap',
      seed: engFireTrailSeed(cx, cy, excludeEnemyId || 0),
    });
  }
  events.push({ type: 'tesla_zap', x: cx, y: cy, radius });

  const targets = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0 || e.id === excludeEnemyId) continue;
    if (Math.hypot(e.x - cx, e.y - cy) <= radius + e.radius) {
      targets.push(e.id);
    }
  }

  let zapKills = 0;
  for (let t = 0; t < targets.length; t++) {
    const idx = state.enemies.findIndex(e => e.id === targets[t]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    if (e.orphaned || e.hp <= 0) continue;
    if (!engIsStationary(e)) {
      e.stunTimer = Math.max(e.stunTimer || 0, stun);
    }
    const killed = engDamageEnemy(state, idx, dmg, 'tesla', events, {
      color: '#b5d665',
      scale: 0.72,
      kind: 'secondary',
    });
    if (killed) zapKills += 1;
  }
  return zapKills;
}

function engChainLightningFrom(state, originX, originY, firstEnemyId, baseDmg, decay, maxChains, chainRange, stunDur, events, initialWidth = 3.2) {
  const def = CLASSES.tesla;
  const hitIds = new Set();
  const killBonus = def.killBonusChains ?? 2;
  const maxTotal = def.maxTotalChainHits ?? 28;

  let curX = originX;
  let curY = originY;
  let curEnemyId = firstEnemyId;
  let curDmg = baseDmg;
  let remainingJumps = maxChains;
  let totalHits = 0;
  let zapShockwaves = 0;

  while (totalHits < maxTotal) {
    const idx = state.enemies.findIndex(e => e.id === curEnemyId);
    if (idx < 0) break;
    const e = state.enemies[idx];
    if (e.orphaned || e.hp <= 0) break;

    const ex = e.x;
    const ey = e.y;
    const hop = totalHits;
    totalHits += 1;
    hitIds.add(e.id);

    engPushArc(state, {
      points: engBuildJaggedPoints(state, curX, curY, ex, ey, hop === 0 ? 6 : 4, hop === 0 ? 15 : 11),
      life: 0.22,
      maxLife: 0.22,
      color: def.accent,
      coreColor: '#f6ffd6',
      width: Math.max(1.4, initialWidth - Math.min(6, hop) * 0.25),
    });

    if (!engIsStationary(e)) {
      e.stunTimer = Math.max(e.stunTimer || 0, stunDur);
    }
    engSpawnBurst(state, ex, ey, 4, {
      color: '#f6ffd6',
      altColor: def.accent,
      speedMin: 60,
      speedMax: 165,
      lifeMin: 0.1,
      lifeMax: 0.22,
      sizeMin: 1.6,
      sizeMax: 3.0,
      kind: 'spark',
    });

    const killed = engDamageEnemy(state, idx, Math.round(curDmg), 'tesla', events, {
      color: def.accent,
      scale: hop === 0 ? 1.08 : 0.92,
    });
    if (killed) {
      remainingJumps += killBonus;
      engPushPopup(state, {
        x: ex,
        y: ey - 24,
        vy: -62,
        text: `+${killBonus}`,
        color: '#eaff9c',
        life: 0.62,
        maxLife: 0.62,
        scale: 0.90,
        kind: 'bonus',
      });
    }

    // Chain AoE zap on every chained enemy (hop >= 1)
    if (hop >= 1) {
      const emitShockwave = zapShockwaves < ENG_TESLA_MAX_ZAP_SHOCKWAVES;
      if (emitShockwave) zapShockwaves += 1;
      const zapKills = engTriggerTeslaChainZap(state, ex, ey, e.id, events, { emitShockwave });
      if (zapKills > 0) {
        remainingJumps += zapKills * killBonus;
        engPushPopup(state, {
          x: ex + (killed ? 18 : 0),
          y: ey - 24,
          vy: -62,
          text: `+${zapKills * killBonus}`,
          color: '#eaff9c',
          life: 0.62,
          maxLife: 0.62,
          scale: 0.90,
          kind: 'bonus',
        });
      }
    }

    if (remainingJumps <= 0 || totalHits >= maxTotal) break;

    // Secondary jumps IGNORE wall LOS so doorway strikes jump around corners!
    let bestId = -1;
    let bestDist = Infinity;
    for (let j = 0; j < state.enemies.length; j++) {
      const cand = state.enemies[j];
      if (cand.orphaned || cand.hp <= 0 || hitIds.has(cand.id)) continue;
      const d = Math.hypot(cand.x - ex, cand.y - ey);
      if (d <= chainRange + cand.radius * 0.5 && d < bestDist) {
        bestDist = d;
        bestId = cand.id;
      }
    }
    if (bestId < 0) break;

    remainingJumps -= 1;
    curX = ex;
    curY = ey;
    curEnemyId = bestId;
    curDmg = Math.max(12, curDmg * decay);
  }
}

function engUpdateTeslaWeapon(state, _dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.tesla;
  const wantsFire = Boolean(input && (input.mouseDown || input.mousePressed));

  if (wantsFire && w.teslaTimer <= 0) {
    w.teslaTimer = def.cooldown ?? 0.34;
    w.firing = true;
    w.recoil = 0.5;

    const range = def.range ?? 580;
    const assistR = def.aimAssistRadius ?? 48;
    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    const mx = player.x + cos * (player.radius + 6);
    const my = player.y + sin * (player.radius + 6);
    const targetX = mx + cos * range;
    const targetY = my + sin * range;
    const wallHit = raycastWalls(state.map, mx, my, targetX, targetY, 3);
    const endX = wallHit.hit ? wallHit.x : targetX;
    const endY = wallHit.hit ? wallHit.y : targetY;

    // Corridor pick along LOS-clipped primary ray
    let bestId = -1;
    let bestT = 2;
    let bestDistSq = Infinity;
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      if (e.orphaned || e.hp <= 0) continue;
      const c = engClosestPointOnSeg(mx, my, endX, endY, e.x, e.y);
      const maxR = e.radius + assistR;
      if (c.distSq <= maxR * maxR) {
        if (c.t < bestT - 0.08 || (Math.abs(c.t - bestT) <= 0.08 && c.distSq < bestDistSq)) {
          bestT = c.t;
          bestDistSq = c.distSq;
          bestId = e.id;
        }
      }
    }

    if (bestId >= 0) {
      engChainLightningFrom(
        state,
        mx,
        my,
        bestId,
        def.damage ?? 38,
        def.chainDecay ?? 0.84,
        def.maxChains ?? 5,
        def.chainRange ?? 225,
        def.stunDuration ?? 0.1,
        events,
      );
      engAddShake(state, 2.4);
    } else {
      engPushArc(state, {
        points: engBuildJaggedPoints(state, mx, my, endX, endY, 6, 13),
        life: 0.16,
        maxLife: 0.16,
        color: def.accent,
        coreColor: '#f6ffd6',
        width: 2.2,
      });
    }
    events.push({ type: 'tesla_arc', x: mx, y: my, hit: bestId >= 0 });
  } else {
    w.firing = false;
  }
}

function engFireStormCallStrike(state, fallbackX, fallbackY, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.tesla;
  const cam = state.cam;
  const strikeR = def.specialStrikeRadius ?? 112;
  const strikeDmg = def.specialDamage ?? 84;
  const skyOff = def.specialSkyOffsetY ?? -340;
  const killBonus = def.killBonusChains ?? 2;
  const maxTotal = def.maxTotalChainHits ?? 28;
  const stunDur = def.specialStun ?? 0.35;

  const vx0 = cam.x;
  const vy0 = cam.y;
  const vx1 = cam.x + cam.viewW;
  const vy1 = cam.y + cam.viewH;

  // Strictly on-screen live enemies only (blind off-screen invariant!)
  const onScreen = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;
    if (e.x >= vx0 && e.x <= vx1 && e.y >= vy0 && e.y <= vy1) {
      onScreen.push(e);
    }
  }

  let targetEnemy = null;
  if (onScreen.length === 1) {
    targetEnemy = onScreen[0];
  } else if (onScreen.length > 1) {
    const lastId = w.lastStormTargetId ?? -1;
    const pool = onScreen.filter(e => e.id !== lastId);
    const chooseFrom = pool.length > 0 ? pool : onScreen;
    targetEnemy = chooseFrom[state.rng.int(0, chooseFrom.length - 1)];
  }

  let sx;
  let sy;
  if (targetEnemy) {
    sx = targetEnemy.x;
    sy = targetEnemy.y;
    w.lastStormTargetId = targetEnemy.id;
  } else {
    w.lastStormTargetId = -1;
    const minX = Math.max(2 * TILE_SIZE, vx0);
    const maxX = Math.min(state.map.width - 2 * TILE_SIZE, vx1);
    const minY = Math.max(2 * TILE_SIZE, vy0);
    const maxY = Math.min(state.map.height - 2 * TILE_SIZE, vy1);
    const baseX = minX <= maxX ? engClamp(fallbackX ?? player.x, minX, maxX) : engClamp(player.x, 2 * TILE_SIZE, state.map.width - 2 * TILE_SIZE);
    const baseY = minY <= maxY ? engClamp(fallbackY ?? player.y, minY, maxY) : engClamp(player.y, 2 * TILE_SIZE, state.map.height - 2 * TILE_SIZE);
    const a = state.rng.range(0, Math.PI * 2);
    const r = state.rng.range(0, def.specialJitterRadius ?? 90);
    sx = minX <= maxX ? engClamp(baseX + Math.cos(a) * r, minX, maxX) : engClamp(baseX + Math.cos(a) * r, 2 * TILE_SIZE, state.map.width - 2 * TILE_SIZE);
    sy = minY <= maxY ? engClamp(baseY + Math.sin(a) * r, minY, maxY) : engClamp(baseY + Math.sin(a) * r, 2 * TILE_SIZE, state.map.height - 2 * TILE_SIZE);
  }

  engPushShockwave(state, {
    x: sx,
    y: sy,
    radius: 10,
    maxRadius: strikeR,
    life: 0.3,
    maxLife: 0.3,
    color: def.accent,
    kind: 'tesla_storm',
    seed: engFireTrailSeed(sx, sy, targetEnemy ? targetEnemy.id : 0),
  });
  engPushArc(state, {
    points: engBuildJaggedPoints(state, sx + state.rng.range(-18, 18), sy + skyOff, sx, sy, 7, 18),
    life: 0.3,
    maxLife: 0.3,
    color: def.accent,
    coreColor: '#ffffff',
    width: 5.4,
  });
  engSpawnBurst(state, sx, sy, 14, {
    color: '#f6ffd6',
    altColor: def.accent,
    speedMin: 95,
    speedMax: 260,
    lifeMin: 0.16,
    lifeMax: 0.32,
    sizeMin: 2.2,
    sizeMax: 4.4,
    kind: 'spark',
  });
  engAddShake(state, 4.8);
  events.push({ type: 'tesla_storm', x: sx, y: sy, radius: strikeR, targetId: targetEnemy ? targetEnemy.id : null });

  // True AoE sky strike blast hitting ALL live enemies inside strikeR + e.radius
  const aoeIds = [];
  let closestId = null;
  let closestDist = Infinity;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;
    const d = Math.hypot(e.x - sx, e.y - sy);
    if (d <= strikeR + e.radius) {
      aoeIds.push(e.id);
      if (d < closestDist) {
        closestDist = d;
        closestId = e.id;
      }
    }
  }

  const primaryId = targetEnemy ? targetEnemy.id : closestId;
  let remainingJumps = def.specialChainCount ?? 3;
  let aoeKills = 0;

  for (let t = 0; t < aoeIds.length; t++) {
    const eid = aoeIds[t];
    const idx = state.enemies.findIndex(e => e.id === eid);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    if (e.orphaned || e.hp <= 0) continue;
    if (!engIsStationary(e)) {
      e.stunTimer = Math.max(e.stunTimer || 0, stunDur);
    }
    const isPrimary = eid === primaryId;
    const killed = engDamageEnemy(state, idx, strikeDmg, 'tesla_storm', events, {
      color: isPrimary ? '#f6ffd6' : def.accent,
      scale: isPrimary ? 1.2 : 1.02,
    });
    if (killed) aoeKills += 1;
  }

  if (aoeKills > 0) {
    remainingJumps += aoeKills * killBonus;
    engPushPopup(state, {
      x: sx,
      y: sy - 26,
      vy: -62,
      text: `+${aoeKills * killBonus}`,
      color: '#eaff9c',
      life: 0.62,
      maxLife: 0.62,
      scale: 0.92,
      kind: 'bonus',
    });
  }

  // Follow-up chain lightning starting from primary struck position (never double-hit primary on hop 0)
  if (primaryId !== null && remainingJumps > 0) {
    const hitIds = new Set([primaryId]);
    let cx = sx;
    let cy = sy;
    let dmg = def.specialChainDamage ?? 30;
    let chainHits = 0;
    let zapShockwaves = 0;
    const maxChainR = def.specialChainRange ?? def.chainRange ?? 195;

    while (remainingJumps > 0 && chainHits + 1 < maxTotal) {
      let nextE = null;
      let nd = Infinity;
      for (let j = 0; j < state.enemies.length; j++) {
        const cand = state.enemies[j];
        if (cand.orphaned || cand.hp <= 0 || hitIds.has(cand.id)) continue;
        const d = Math.hypot(cand.x - cx, cand.y - cy);
        if (d <= maxChainR + cand.radius * 0.5 && d < nd) {
          nd = d;
          nextE = cand;
        }
      }
      if (!nextE) break;

      remainingJumps -= 1;
      chainHits += 1;
      hitIds.add(nextE.id);
      engPushArc(state, {
        points: engBuildJaggedPoints(state, cx, cy, nextE.x, nextE.y, 4, 11),
        life: 0.22,
        maxLife: 0.22,
        color: def.accent,
        coreColor: '#f6ffd6',
        width: Math.max(1.6, 2.8 - Math.min(4, chainHits - 1) * 0.3),
      });
      if (!engIsStationary(nextE)) {
        nextE.stunTimer = Math.max(nextE.stunTimer || 0, stunDur * 0.7);
      }
      const nx = nextE.x;
      const ny = nextE.y;
      const ni = state.enemies.findIndex(e => e.id === nextE.id);
      let ck = false;
      if (ni >= 0) {
        ck = engDamageEnemy(state, ni, Math.round(dmg), 'tesla_storm', events, { color: def.accent, scale: 0.96 });
        if (ck) {
          remainingJumps += killBonus;
          engPushPopup(state, {
            x: nx,
            y: ny - 24,
            vy: -62,
            text: `+${killBonus}`,
            color: '#eaff9c',
            life: 0.62,
            maxLife: 0.62,
            scale: 0.90,
            kind: 'bonus',
          });
        }
      }
      const emitShockwave = zapShockwaves < ENG_TESLA_MAX_ZAP_SHOCKWAVES;
      if (emitShockwave) zapShockwaves += 1;
      const zapKills = engTriggerTeslaChainZap(state, nx, ny, nextE.id, events, { emitShockwave });
      if (zapKills > 0) {
        remainingJumps += zapKills * killBonus;
        engPushPopup(state, {
          x: nx + (ck ? 18 : 0),
          y: ny - 24,
          vy: -62,
          text: `+${zapKills * killBonus}`,
          color: '#eaff9c',
          life: 0.62,
          maxLife: 0.62,
          scale: 0.90,
          kind: 'bonus',
        });
      }

      cx = nx;
      cy = ny;
      dmg = Math.max(12, dmg * (def.specialChainDecay ?? 0.8));
    }
  }
}

function engTriggerTeslaSpecial(state, aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.tesla;
  w.specialCooldown = def.specialCooldown ?? 4.5;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialActive = true;
  w.lastStormTargetId = -1;

  // Empty-screen fallback coordinates only; live on-screen enemies always auto-target anywhere in viewport.
  const fallbackX = aimInfo ? aimInfo.aimX : player.x + Math.cos(player.angle) * 160;
  const fallbackY = aimInfo ? aimInfo.aimY : player.y + Math.sin(player.angle) * 160;

  const count = def.specialStrikes ?? 5;
  const interval = def.specialStrikeInterval ?? 0.24;
  w.pendingStrikes = [];
  for (let i = 1; i < count; i++) {
    w.pendingStrikes.push({ fallbackX, fallbackY, timer: i * interval });
  }
  engFireStormCallStrike(state, fallbackX, fallbackY, events);
  if (w.pendingStrikes.length === 0) w.specialActive = false;
}

function engTickTeslaSpecial(state, dt, events) {
  const w = state.player.weapon;
  if (!w.pendingStrikes || w.pendingStrikes.length === 0) {
    w.specialActive = false;
    return;
  }
  for (let i = w.pendingStrikes.length - 1; i >= 0; i--) {
    const s = w.pendingStrikes[i];
    s.timer -= dt;
    if (s.timer <= 0) {
      w.pendingStrikes.splice(i, 1);
      engFireStormCallStrike(state, s.fallbackX, s.fallbackY, events);
    }
  }
  w.specialActive = w.pendingStrikes.length > 0;
}

// =========================================================================
// CLASS 6: CRYO — Free continuous frost cone + Shatter execute/detonate
// =========================================================================

function engUpdateCryoWeapon(state, dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.cryo;
  const wantsFire = Boolean(input && input.mouseDown);

  w.cryoRange = def.range ?? 340;
  w.cryoHalfAngle = def.halfAngle ?? 0.36;
  w.cryoFiring = wantsFire;
  w.firing = wantsFire;

  if (!wantsFire) return;

  const range = def.range ?? 340;
  const halfAng = def.halfAngle ?? 0.36;
  const dps = def.dps ?? 78;
  const chillRate = def.chillRate ?? 1.05;

  // Mist visual particles
  if (state.rng.chance(Math.min(1, dt * 42))) {
    const a = player.angle + state.rng.range(-halfAng * 0.85, halfAng * 0.85);
    const spd = state.rng.range(240, 420);
    engPushParticle(state, {
      x: player.x + Math.cos(a) * (player.radius + 8),
      y: player.y + Math.sin(a) * (player.radius + 8),
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      size: state.rng.range(2.6, 5.2),
      life: 0.38,
      maxLife: 0.38,
      color: state.rng.chance(0.45) ? '#e6f6ff' : def.accent,
      drag: 3.4,
      kind: 'dust',
    });
  }

  for (let i = state.enemies.length - 1; i >= 0; i--) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;
    const dx = e.x - player.x;
    const dy = e.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > range + e.radius) continue;
    const diff = Math.abs(engAngleDiff(Math.atan2(dy, dx), player.angle));
    if (diff > halfAng && dist > player.radius + e.radius + 10) continue;
    if (!hasLineOfSight(state.map, player.x, player.y, e.x, e.y)) continue;

    engApplyChill(state, e, chillRate * dt, events);
    const mult = e.freezeTimer > 0 ? (def.frozenDamageMult ?? 1.45) : 1;
    const distFalloff = dist <= 160 ? 1 : 1 - 0.15 * engClamp((dist - 160) / Math.max(1, range - 160), 0, 1);
    const dmg = dps * distFalloff * dt * mult;
    e.hp -= dmg;
    e.hurtFlash = 0.08;
    e.lastHitWeapon = 'cryo';
    e.laserDmgAccum = (e.laserDmgAccum || 0) + dmg;
    e.laserPopupTimer = (e.laserPopupTimer || 0) - dt;
    if (e.laserPopupTimer <= 0 && e.laserDmgAccum >= 1) {
      engSpawnDamagePopup(state, e.x, e.y, e.laserDmgAccum, '#a8dcff', 0.76, 'dot');
      e.laserDmgAccum = 0;
      e.laserPopupTimer = 0.2;
    }
    if (e.hp <= 0) {
      engKillEnemy(state, i, events, 'cryo', 0);
    }
  }
}

function engCountCryoPrimed(state) {
  const def = CLASSES.cryo;
  const thresh = def.specialPrimedThreshold ?? 0.45;
  let count = 0;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;
    if ((e.freezeTimer || 0) > 0 || (e.chill || 0) >= thresh) {
      count += 1;
    }
  }
  return count;
}

function engTriggerCryoSpecial(state, _aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.cryo;
  w.specialCooldown = def.specialCooldown ?? 2.6;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialActive = false;

  const radius = def.specialRadius ?? 340;
  const nearR = def.specialNearRadius ?? 340;
  const thresh = def.specialPrimedThreshold ?? 0.45;
  const execFrac = def.specialExecuteThreshold ?? 0.28;

  // Snapshot ALL frozen and primed enemies across the entire map BEFORE applying near pulse
  const frozenIds = [];
  const chilledIds = [];
  const primedSet = new Set();
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;
    if ((e.freezeTimer || 0) > 0) {
      frozenIds.push(e.id);
      primedSet.add(e.id);
    } else if ((e.chill || 0) >= thresh) {
      chilledIds.push(e.id);
      primedSet.add(e.id);
    }
  }

  engPushShockwave(state, {
    x: player.x,
    y: player.y,
    radius: 16,
    maxRadius: radius,
    life: 0.34,
    maxLife: 0.34,
    color: def.accent,
    kind: 'cryo_snap',
  });
  events.push({ type: 'cryo_snap', x: player.x, y: player.y, radius });

  // Near pulse: direct damage + chill ONLY to un-primed enemies within specialNearRadius + e.radius
  const nearTargets = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0 || primedSet.has(e.id)) continue;
    if (Math.hypot(e.x - player.x, e.y - player.y) <= nearR + e.radius) {
      nearTargets.push(e.id);
    }
  }
  for (let t = 0; t < nearTargets.length; t++) {
    const idx = state.enemies.findIndex(e => e.id === nearTargets[t]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    engApplyChill(state, e, def.specialNearChill ?? 0.4, events);
    engDamageEnemy(state, idx, def.specialNearDamage ?? 14, 'cryo_snap', events, { color: def.accent, scale: 0.9 });
  }

  // Consume & detonate every frozen target across the entire map
  for (let i = 0; i < frozenIds.length; i++) {
    const idx = state.enemies.findIndex(e => e.id === frozenIds[i]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    const ex = e.x;
    const ey = e.y;
    const isExec = e.hp <= e.maxHp * execFrac;
    e.chill = 0;
    e.freezeTimer = 0;
    if (isExec) {
      engPushPopup(state, { x: ex, y: ey - 20, vy: -52, text: 'SHATTER', color: '#e6f6ff', life: 0.55, maxLife: 0.55, scale: 0.92 });
      engKillEnemy(state, idx, events, 'cryo_snap_exec', 0);
    } else {
      engDamageEnemy(state, idx, def.specialFrozenDamage ?? 92, 'cryo_snap_exec', events, {
        skipFreezeMult: true,
        color: '#e6f6ff',
        scale: 1.2,
      });
    }
    engTriggerCryoShatter(state, ex, ey, 1, events, {
      radius: def.specialFrozenSplashRadius ?? 74,
      damage: def.specialFrozenSplashDamage ?? 42,
      chill: def.specialFrozenSplashChill ?? 0.45,
      shardCount: def.specialFrozenShardCount ?? 6,
      shardDamage: def.specialFrozenShardDamage ?? 22,
    });
  }

  // Consume & burst every chilled target across the entire map
  for (let i = 0; i < chilledIds.length; i++) {
    const idx = state.enemies.findIndex(e => e.id === chilledIds[i]);
    if (idx < 0) continue;
    const e = state.enemies[idx];
    const ex = e.x;
    const ey = e.y;
    e.chill = 0;
    engDamageEnemy(state, idx, def.specialChilledDamage ?? 44, 'cryo_snap', events, {
      color: def.accent,
      scale: 1.05,
    });
    engTriggerCryoShatter(state, ex, ey, 2, events, {
      radius: def.specialChilledSplashRadius ?? 48,
      damage: def.specialChilledSplashDamage ?? 20,
      chill: 0.15,
      shardCount: 0,
      shardDamage: 0,
    });
  }

  engAddShake(state, frozenIds.length > 0 ? 5.6 : 2.8);
}

// =========================================================================
// CLASS 7: ENGINEER — Tossed Proximity Mines + Deployable LOS Sentries
// =========================================================================

function engDetonateMine(state, mine, events) {
  const def = CLASSES.engineer;
  let empowered = mine.empowered;
  if (!empowered) {
    for (let i = 0; i < state.turrets.length; i++) {
      const t = state.turrets[i];
      if (Math.hypot(t.x - mine.x, t.y - mine.y) <= (def.mineSynergyRange ?? 140)) {
        empowered = true;
        break;
      }
    }
  }
  const blastR = (def.mineBlastRadius ?? 82) * (empowered ? (def.mineSynergyRadiusMult ?? 1.2) : 1);
  engDetonatePlayerAoE(
    state,
    mine.x,
    mine.y,
    blastR,
    def.mineDamage ?? 72,
    def.mineFalloffMinDmg ?? 38,
    def.mineKnockback ?? 260,
    'mine',
    def.accent,
    events,
    { popupColor: empowered ? '#a3ffda' : def.accent, shake: empowered ? 5.6 : 4.2 },
  );
  events.push({ type: 'mine_explode', x: mine.x, y: mine.y, radius: blastR, empowered });
}

function engUpdateEngineerWeapon(state, _dt, input, events, aimInfo) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.engineer;
  const wantsFire = Boolean(input && (input.mouseDown || input.mousePressed));

  if (wantsFire && w.mineTimer <= 0) {
    w.mineTimer = def.cooldown ?? 0.44;
    w.firing = true;
    w.recoil = 0.45;

    const maxMines = def.maxMines ?? 6;
    if (state.mines.length >= maxMines) {
      const oldest = state.mines.shift();
      engDetonateMine(state, oldest, events);
    }

    const maxR = def.mineMaxRange ?? 165;
    const rx = aimInfo ? aimInfo.aimX : player.x + Math.cos(player.angle) * 110;
    const ry = aimInfo ? aimInfo.aimY : player.y + Math.sin(player.angle) * 110;
    const dx = rx - player.x;
    const dy = ry - player.y;
    const d = Math.hypot(dx, dy);
    const dist = Math.min(d, maxR);
    const ang = d > 0.5 ? Math.atan2(dy, dx) : player.angle;
    let tx = player.x + Math.cos(ang) * dist;
    let ty = player.y + Math.sin(ang) * dist;

    // Clip strictly before walls!
    const wallHit = raycastWalls(state.map, player.x, player.y, tx, ty, 3);
    if (wallHit.hit) {
      const { nx, ny } = engUnitNormal(wallHit, -Math.cos(ang), -Math.sin(ang));
      tx = wallHit.x + nx * 12;
      ty = wallHit.y + ny * 12;
    }
    const safePos = resolveCircleWalls(state.map, tx, ty, 10);
    tx = safePos.x;
    ty = safePos.y;

    let empowered = false;
    for (let i = 0; i < state.turrets.length; i++) {
      if (Math.hypot(state.turrets[i].x - tx, state.turrets[i].y - ty) <= (def.mineSynergyRange ?? 140)) {
        empowered = true;
        break;
      }
    }

    state.mines.push({
      id: state.nextEntityId++,
      x: player.x,
      y: player.y,
      startX: player.x,
      startY: player.y,
      targetX: tx,
      targetY: ty,
      z: 0,
      elapsed: 0,
      flightDur: def.mineFlightDur ?? 0.2,
      armTimer: def.mineArmTime ?? 0.25,
      armed: false,
      triggerRadius: def.mineTriggerRadius ?? 48,
      blastRadius: (def.mineBlastRadius ?? 82) * (empowered ? (def.mineSynergyRadiusMult ?? 1.2) : 1),
      empowered,
      pulsePhase: state.rng.range(0, Math.PI * 2),
    });
    events.push({ type: 'mine_toss', x: tx, y: ty });
  } else {
    w.firing = false;
  }
}

function engTriggerEngineerSpecial(state, _aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.engineer;
  w.specialCooldown = def.specialCooldown ?? 3.2;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialActive = false;

  const maxT = def.maxTurrets ?? 3;
  if (state.turrets.length >= maxT) {
    const oldest = state.turrets.shift();
    engDetonatePlayerAoE(
      state,
      oldest.x,
      oldest.y,
      def.scrapBlastRadius ?? 88,
      def.scrapBlastDamage ?? 68,
      Math.round((def.scrapBlastDamage ?? 68) * 0.55),
      def.scrapBlastKnockback ?? 280,
      'scrap',
      def.accent,
      events,
      { shake: 5.0 },
    );
    events.push({ type: 'turret_scrap', x: oldest.x, y: oldest.y });
  }

  const off = def.deployOffset ?? 38;
  const desiredX = player.x + Math.cos(player.angle) * off;
  const desiredY = player.y + Math.sin(player.angle) * off;
  const wallHit = raycastWalls(state.map, player.x, player.y, desiredX, desiredY, 2);
  let tx = desiredX;
  let ty = desiredY;
  if (wallHit.hit) {
    tx = player.x;
    ty = player.y;
  } else {
    const safe = resolveCircleWalls(state.map, desiredX, desiredY, def.turretRadius ?? 14);
    tx = safe.x;
    ty = safe.y;
  }

  state.turrets.push({
    id: state.nextEntityId++,
    x: tx,
    y: ty,
    angle: player.angle,
    life: def.turretLifetime ?? 22,
    maxLife: def.turretLifetime ?? 22,
    fireTimer: 0.15,
    range: def.turretRange ?? 410,
    damage: def.turretDamage ?? 18,
    fireInterval: def.turretFireInterval ?? 0.22,
    muzzleFlash: 0,
    targetId: null,
  });

  engSpawnBurst(state, tx, ty, 9, {
    color: def.accent,
    altColor: PALETTE.ivory,
    speedMin: 45,
    speedMax: 130,
    lifeMin: 0.14,
    lifeMax: 0.26,
    sizeMin: 2.0,
    sizeMax: 3.6,
    kind: 'spark',
  });
  events.push({ type: 'turret_deploy', x: tx, y: ty });
}

function engUpdateMines(state, dt, events) {
  const def = CLASSES.engineer;
  for (let i = state.mines.length - 1; i >= 0; i--) {
    const m = state.mines[i];
    m.pulsePhase += dt * 5;
    if (m.elapsed < m.flightDur) {
      m.elapsed = Math.min(m.flightDur, m.elapsed + dt);
      const t = m.elapsed / Math.max(0.01, m.flightDur);
      m.x = engLerp(m.startX, m.targetX, t);
      m.y = engLerp(m.startY, m.targetY, t);
      m.z = 4 * 26 * t * (1 - t);
      continue;
    }
    m.z = 0;
    if (!m.armed) {
      m.armTimer -= dt;
      if (m.armTimer <= 0) m.armed = true;
      continue;
    }

    // Check turret synergy visually
    let synergy = false;
    for (let t = 0; t < state.turrets.length; t++) {
      if (Math.hypot(state.turrets[t].x - m.x, state.turrets[t].y - m.y) <= (def.mineSynergyRange ?? 140)) {
        synergy = true;
        break;
      }
    }
    m.empowered = synergy;
    m.blastRadius = (def.mineBlastRadius ?? 82) * (synergy ? (def.mineSynergyRadiusMult ?? 1.2) : 1);

    let triggered = false;
    for (let j = 0; j < state.enemies.length; j++) {
      const e = state.enemies[j];
      if (Math.hypot(e.x - m.x, e.y - m.y) <= m.triggerRadius + e.radius * 0.5) {
        triggered = true;
        break;
      }
    }
    if (triggered) {
      state.mines.splice(i, 1);
      engDetonateMine(state, m, events);
    }
  }
}

function engUpdateTurrets(state, dt, events) {
  const def = CLASSES.engineer;
  const turnRate = def.turretTurnRate ?? 7.5;
  const boltSpeed = def.turretBoltSpeed ?? 780;
  const boltLife = def.turretBoltLife ?? 0.62;

  for (let i = state.turrets.length - 1; i >= 0; i--) {
    const t = state.turrets[i];
    t.life -= dt;
    if (t.muzzleFlash > 0) t.muzzleFlash = Math.max(0, t.muzzleFlash - dt);
    t.fireTimer = Math.max(0, t.fireTimer - dt);
    if (t.life <= 0) {
      state.turrets.splice(i, 1);
      continue;
    }

    // Acquire closest enemy WITH strict line-of-sight
    let bestEnemy = null;
    let bestDist = t.range;
    for (let j = 0; j < state.enemies.length; j++) {
      const e = state.enemies[j];
      const d = Math.hypot(e.x - t.x, e.y - t.y);
      if (d > bestDist) continue;
      if (!hasLineOfSight(state.map, t.x, t.y, e.x, e.y)) continue;
      bestDist = d;
      bestEnemy = e;
    }

    if (bestEnemy) {
      t.targetId = bestEnemy.id;
      const targetAng = Math.atan2(bestEnemy.y - t.y, bestEnemy.x - t.x);
      const diff = engAngleDiff(targetAng, t.angle);
      const maxStep = turnRate * dt;
      t.angle += engClamp(diff, -maxStep, maxStep);

      if (Math.abs(diff) <= 0.48 && t.fireTimer <= 0) {
        t.fireTimer = t.fireInterval;
        t.muzzleFlash = 0.08;
        const cos = Math.cos(t.angle);
        const sin = Math.sin(t.angle);
        const mx = t.x + cos * 16;
        const my = t.y + sin * 16;
        state.projectiles.push({
          id: state.nextEntityId++,
          owner: 'player',
          source: 'turret',
          kind: 'turret_bolt',
          x: mx,
          y: my,
          prevX: mx,
          prevY: my,
          vx: cos * boltSpeed,
          vy: sin * boltSpeed,
          radius: 4,
          damage: t.damage,
          life: boltLife,
          maxLife: boltLife,
          color: def.accent,
          trail: [{ x: mx, y: my }],
        });
        events.push({ type: 'turret_fire', x: mx, y: my });
      }
    } else {
      t.targetId = null;
      t.angle += dt * 0.65;
    }
  }
}

// =========================================================================
// CLASS 8: GLAIVE — 6 orbiting throw/recall buzzsaws + Ignite fire-trail special
// =========================================================================

function engUpdateGlaiveWeapon(state, _dt, input, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.glaive;

  let dockedIdx = -1;
  for (let i = 0; i < state.blades.length; i++) {
    if (state.blades[i].state === 'orbit') {
      dockedIdx = i;
      break;
    }
  }

  const wantsTap = Boolean(input && input.mousePressed);
  const wantsHold = Boolean(input && input.mouseDown);
  if ((wantsTap || wantsHold) && w.glaiveThrowTimer <= 0) {
    if (dockedIdx >= 0) {
      const b = state.blades[dockedIdx];
      const spd = def.throwSpeed ?? 780;
      b.state = 'out';
      b.startX = player.x;
      b.startY = player.y;
      b.x = player.x + Math.cos(player.angle) * (player.radius + 8);
      b.y = player.y + Math.sin(player.angle) * (player.radius + 8);
      b.vx = Math.cos(player.angle) * spd;
      b.vy = Math.sin(player.angle) * spd;
      b.hoverTimer = def.hoverDuration ?? 0.85;
      b.life = 0;
      b.maxOutDist = def.maxOutDist ?? 380;
      b.lastFireX = null;
      b.lastFireY = null;
      b.lastSpawnedX = null;
      b.lastSpawnedY = null;
      b.chainBreakPending = true;
      b.hitCooldowns = new Map();
      w.glaiveThrowTimer = 0.22;
      w.firing = true;
      events.push({ type: 'glaive_throw', x: b.x, y: b.y });
    } else if (wantsTap || w.glaiveThrowTimer <= 0) {
      // Recall all active outgoing/hovering blades straight back through walls!
      let recalled = false;
      for (let i = 0; i < state.blades.length; i++) {
        const b = state.blades[i];
        if (b.state === 'out' || b.state === 'hover') {
          b.state = 'return';
          b.chainBreakPending = true;
          recalled = true;
        }
      }
      if (recalled) {
        w.glaiveThrowTimer = 0.26;
        events.push({ type: 'glaive_recall', x: player.x, y: player.y });
      }
    }
  } else {
    w.firing = false;
  }
}

function engFireTrailSeed(x, y, idx = 0) {
  let h = ((Math.round(x) * 374761393) ^ (Math.round(y) * 668265263) ^ ((idx | 0) * 1274126177)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * Math.PI * 2;
}

function engPushFireTrail(state, patch) {
  if (!state.fireTrails) state.fireTrails = [];
  if (state.fireTrails.length >= ENG_MAX_FIRE_TRAILS) {
    state.fireTrails.shift();
  }
  state.fireTrails.push(patch);
}

function engSpawnOrRefreshFireTrail(state, px, py, prevX, prevY, radius, fireDur, fireDps, angle, seedIdx, bladeId = 0, chainBreak = false) {
  if (circleHitsWall(state.map, px, py, 6)) return { status: 'skipped', x: px, y: py, bladeId };
  const trails = state.fireTrails || (state.fireTrails = []);
  const refreshMinLife = fireDur * 0.72;
  for (let i = trails.length - 1; i >= 0; i--) {
    const p = trails[i];
    if (p.life <= refreshMinLife) continue;
    const dx = p.x - px;
    const dy = p.y - py;
    if (dx * dx + dy * dy <= 256) {
      p.life = fireDur;
      p.maxLife = fireDur;
      p.dps = fireDps;
      p.angle = angle;
      p.seed = engFireTrailSeed(px, py, seedIdx);
      return { status: 'refreshed', x: p.x, y: p.y, bladeId: p.bladeId ?? bladeId };
    }
  }
  engPushFireTrail(state, {
    x: px,
    y: py,
    prevX,
    prevY,
    radius,
    life: fireDur,
    maxLife: fireDur,
    dps: fireDps,
    angle,
    seed: engFireTrailSeed(px, py, seedIdx),
    bladeId,
    chainBreak: Boolean(chainBreak),
  });
  return { status: 'pushed', x: px, y: py, bladeId };
}

function engTrailBladeFire(state, b, angleHint, fireSpacing, fireDur, fireR, fireDps) {
  if (b.lastFireX === null || b.lastFireX === undefined) {
    b.fireSeedSeq = (b.fireSeedSeq || 0) + 1;
    const res = engSpawnOrRefreshFireTrail(
      state,
      b.x,
      b.y,
      b.x,
      b.y,
      fireR,
      fireDur,
      fireDps,
      angleHint,
      b.id * 31 + b.fireSeedSeq,
      b.id,
      true,
    );
    if (res.status === 'skipped') {
      b.chainBreakPending = true;
    } else {
      b.lastSpawnedX = res.x;
      b.lastSpawnedY = res.y;
      b.chainBreakPending = res.status === 'refreshed' && res.bladeId !== b.id;
    }
    b.lastFireX = b.x;
    b.lastFireY = b.y;
    return;
  }

  const fdx = b.x - b.lastFireX;
  const fdy = b.y - b.lastFireY;
  const fdist = Math.hypot(fdx, fdy);
  if (fdist < fireSpacing) return;

  const moveAng = Math.atan2(fdy, fdx);
  const steps = fdist > 32 ? Math.max(2, Math.ceil(fdist / fireSpacing)) : 1;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const px = b.lastFireX + fdx * t;
    const py = b.lastFireY + fdy * t;
    const hasAnchor = b.lastSpawnedX !== null && b.lastSpawnedX !== undefined;
    const anchorDist = hasAnchor ? Math.hypot(px - b.lastSpawnedX, py - b.lastSpawnedY) : Infinity;
    const jumpedWall =
      !hasAnchor ||
      b.chainBreakPending ||
      anchorDist > 48 ||
      !hasLineOfSight(state.map, b.lastSpawnedX, b.lastSpawnedY, px, py);
    const prevX = jumpedWall ? px : b.lastSpawnedX;
    const prevY = jumpedWall ? py : b.lastSpawnedY;
    b.fireSeedSeq = (b.fireSeedSeq || 0) + 1;
    const res = engSpawnOrRefreshFireTrail(
      state,
      px,
      py,
      prevX,
      prevY,
      fireR,
      fireDur,
      fireDps,
      moveAng,
      b.id * 31 + b.fireSeedSeq,
      b.id,
      jumpedWall,
    );
    if (res.status === 'skipped') {
      b.chainBreakPending = true;
    } else {
      b.lastSpawnedX = res.x;
      b.lastSpawnedY = res.y;
      b.chainBreakPending = res.status === 'refreshed' && res.bladeId !== b.id;
    }
  }
  b.lastFireX = b.x;
  b.lastFireY = b.y;
}

function engDecayEnemyFireState(state, dt) {
  for (let j = 0; j < state.enemies.length; j++) {
    const e = state.enemies[j];
    if (e.fireTickTimer > 0) e.fireTickTimer = Math.max(0, e.fireTickTimer - dt);
    if (e.firePopupTimer > 0) e.firePopupTimer = Math.max(0, e.firePopupTimer - dt);
    if ((e.fireDmgAccum || 0) >= 1 && !(e.firePopupTimer > 0)) {
      engSpawnDamagePopup(state, e.x, e.y, e.fireDmgAccum, '#f2a452', 0.76, 'dot');
      e.fireDmgAccum = 0;
      e.firePopupTimer = ENG_FIRE_POPUP_INTERVAL;
    }
  }
}

function engUpdateFireTrails(state, dt, events) {
  if (!state.fireTrails || state.fireTrails.length === 0) {
    engDecayEnemyFireState(state, dt);
    return;
  }

  for (let i = state.fireTrails.length - 1; i >= 0; i--) {
    const p = state.fireTrails[i];
    p.life -= dt;
    if (p.life <= 0) {
      state.fireTrails.splice(i, 1);
    }
  }

  if (state.fireTrails.length === 0) {
    engDecayEnemyFireState(state, dt);
    return;
  }
  const gDef = CLASSES.glaive;
  const tickInterval = gDef.fireTrailTickInterval ?? 0.2;
  let sizzled = false;

  const enemyIds = new Array(state.enemies.length);
  for (let k = 0; k < state.enemies.length; k++) enemyIds[k] = state.enemies[k].id;
  for (let k = enemyIds.length - 1; k >= 0; k--) {
    const eid = enemyIds[k];
    const j = (k < state.enemies.length && state.enemies[k].id === eid)
      ? k
      : state.enemies.findIndex(cand => cand.id === eid);
    if (j < 0) continue;
    const e = state.enemies[j];
    if (e.orphaned || e.hp <= 0) continue;
    if (e.fireTickTimer > 0) e.fireTickTimer = Math.max(0, e.fireTickTimer - dt);
    if (e.firePopupTimer > 0) e.firePopupTimer = Math.max(0, e.firePopupTimer - dt);

    let hitPatch = null;
    for (let i = 0; i < state.fireTrails.length; i++) {
      const p = state.fireTrails[i];
      const rSum = e.radius + p.radius;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      if (dx * dx + dy * dy <= rSum * rSum && hasLineOfSight(state.map, p.x, p.y, e.x, e.y)) {
        hitPatch = p;
        break;
      }
    }

    if (hitPatch && !(e.fireTickTimer > 0)) {
      e.fireTickTimer = tickInterval;
      const dmg = Math.max(1, Math.round((hitPatch.dps ?? gDef.fireTrailDps ?? 76) * tickInterval));
      e.fireDmgAccum = (e.fireDmgAccum || 0) + dmg;
      engSpawnBurst(state, e.x, e.y, 2, {
        color: '#ff9b3d',
        altColor: '#ffe082',
        speedMin: 40,
        speedMax: 110,
        lifeMin: 0.14,
        lifeMax: 0.28,
        sizeMin: 1.8,
        sizeMax: 3.4,
        drag: 5,
        kind: 'spark',
      });
      if (!sizzled) {
        sizzled = true;
        events.push({ type: 'fire_sizzle', x: e.x, y: e.y });
      }
      const killed = engDamageEnemy(state, j, dmg, 'glaive_fire', events, { noPopup: true });
      if (!killed && (e.fireDmgAccum || 0) >= 1 && !(e.firePopupTimer > 0)) {
        engSpawnDamagePopup(state, e.x, e.y, e.fireDmgAccum, '#f2a452', 0.76, 'dot');
        e.fireDmgAccum = 0;
        e.firePopupTimer = ENG_FIRE_POPUP_INTERVAL;
      }
    } else if ((e.fireDmgAccum || 0) >= 1 && !(e.firePopupTimer > 0)) {
      engSpawnDamagePopup(state, e.x, e.y, e.fireDmgAccum, '#f2a452', 0.76, 'dot');
      e.fireDmgAccum = 0;
      e.firePopupTimer = ENG_FIRE_POPUP_INTERVAL;
    }
  }
}

function engTriggerGlaiveSpecial(state, _aimInfo, events) {
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.glaive;
  const dur = def.specialDuration ?? 3.6;

  w.specialCooldown = def.specialCooldown ?? 4.6;
  w.specialMaxCooldown = w.specialCooldown;
  w.specialTimer = dur;
  w.specialActive = true;

  // Fire-only special: keep every blade's count, state, radius, speed, and combat stats untouched.
  for (let i = 0; i < state.blades.length; i++) {
    const b = state.blades[i];
    b.lastFireX = null;
    b.lastFireY = null;
    b.lastSpawnedX = null;
    b.lastSpawnedY = null;
    b.chainBreakPending = true;
    b.wallSparkTimer = 0;
    if (b.fireSeedSeq === undefined) b.fireSeedSeq = i * 17;
  }

  engPushShockwave(state, {
    x: player.x,
    y: player.y,
    radius: 12,
    maxRadius: 78,
    life: 0.3,
    maxLife: 0.3,
    color: '#f28a36',
    kind: 'glaive_ignite',
  });
  engAddShake(state, 2.2);
  events.push({ type: 'glaive_ignite', x: player.x, y: player.y, duration: dur });
}

function engTickGlaiveSpecial(state, dt, _events) {
  const w = state.player.weapon;
  if (!w.specialActive) return;
  w.specialTimer = Math.max(0, w.specialTimer - dt);
  if (w.specialTimer <= 0) {
    w.specialActive = false;
    w.specialTimer = 0;
  }
}

function engUpdateBlades(state, dt, events) {
  if (state.player.classId !== 'glaive') return;
  const player = state.player;
  const w = player.weapon;
  const def = CLASSES.glaive;
  const bladeR = def.bladeRadius ?? 14;
  const isIgnited = Boolean(w.specialActive);
  const fireSpacing = def.fireTrailSpacing ?? 22;
  const fireDur = def.fireTrailDuration ?? 1.85;
  const fireR = def.fireTrailRadius ?? 19;
  const fireDps = def.fireTrailDps ?? 76;
  const orbitSpd = def.orbitSpeed ?? 3.4;

  w.glaiveOrbitAngle += orbitSpd * dt;
  const slotCount = def.maxBlades ?? 6;

  for (let i = state.blades.length - 1; i >= 0; i--) {
    const b = state.blades[i];
    b.angle += dt * (b.state === 'orbit' ? 12 : 24);

    // Tick per-enemy hit cooldowns
    if (b.hitCooldowns) {
      for (const [eid, rem] of b.hitCooldowns.entries()) {
        if (rem - dt <= 0) b.hitCooldowns.delete(eid);
        else b.hitCooldowns.set(eid, rem - dt);
      }
    }

    let dmg = def.orbitDamage ?? 20;
    let kb = def.orbitKnockback ?? 220;
    let hitInterval = def.orbitHitInterval ?? 0.24;
    let hitPad = 0;

    if (b.state === 'orbit') {
      const a = w.glaiveOrbitAngle + (b.orbitIndex / slotCount) * Math.PI * 2;
      const r = def.orbitRadius ?? 52;
      b.x = player.x + Math.cos(a) * r;
      b.y = player.y + Math.sin(a) * r;
      if (isIgnited) {
        if (circleHitsWall(state.map, b.x, b.y, 6)) {
          b.wallSparkTimer = (b.wallSparkTimer || 0) - dt;
          if (b.wallSparkTimer <= 0) {
            b.wallSparkTimer = 0.045;
            b.fireSeedSeq = (b.fireSeedSeq || 0) + 1;
            for (let sIdx = 0; sIdx < 2; sIdx++) {
              const sparkAng = b.angle + sIdx * 2.1 + 0.4;
              const sparkSpd = 95 + ((b.fireSeedSeq + sIdx * 13) % 4) * 28;
              engPushParticle(state, {
                x: b.x + Math.cos(sparkAng) * 6,
                y: b.y + Math.sin(sparkAng) * 6,
                vx: Math.cos(sparkAng) * sparkSpd,
                vy: Math.sin(sparkAng) * sparkSpd,
                size: sIdx === 0 ? 2.6 : 1.9,
                life: 0.16,
                maxLife: 0.16,
                color: sIdx === 0 ? '#fff1b8' : '#f29f3d',
                drag: 5.8,
                kind: 'spark',
              });
            }
          }
        } else {
          b.wallSparkTimer = 0;
        }
        const tangent = a + (orbitSpd >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        engTrailBladeFire(state, b, tangent, fireSpacing, fireDur, fireR, fireDps);
      }
    } else if (b.state === 'out') {
      b.life += dt;
      const nx = b.x + b.vx * dt;
      const ny = b.y + b.vy * dt;
      const wallHit = raycastWalls(state.map, b.x, b.y, nx, ny, 3);
      if (wallHit.hit) {
        b.x = wallHit.x + (wallHit.normalX || 0) * (bladeR * 0.6);
        b.y = wallHit.y + (wallHit.normalY || 0) * (bladeR * 0.6);
        b.state = 'hover';
        engSpawnBurst(state, wallHit.x, wallHit.y, 6, {
          color: PALETTE.ivory,
          altColor: PALETTE.amber,
          speedMin: 60,
          speedMax: 165,
          lifeMin: 0.1,
          lifeMax: 0.22,
          sizeMin: 1.5,
          sizeMax: 3.0,
          kind: 'spark',
        });
      } else {
        b.x = nx;
        b.y = ny;
        if (Math.hypot(b.x - b.startX, b.y - b.startY) >= b.maxOutDist) {
          b.state = 'hover';
        }
      }
      if (isIgnited) {
        engTrailBladeFire(state, b, Math.atan2(b.vy, b.vx), fireSpacing, fireDur, fireR, fireDps);
      }
      dmg = 22;
      hitInterval = 0.2;
    } else if (b.state === 'hover') {
      b.life += dt;
      b.hoverTimer -= dt;
      // Grinding sparks if pressed near a wall
      if (circleHitsWall(state.map, b.x, b.y, bladeR + 4) && state.rng.chance(Math.min(1, dt * 20))) {
        engPushParticle(state, {
          x: b.x + state.rng.range(-8, 8),
          y: b.y + state.rng.range(-8, 8),
          vx: state.rng.range(-120, 120),
          vy: state.rng.range(-120, 120),
          size: 2.2,
          life: 0.14,
          maxLife: 0.14,
          color: PALETTE.ivory,
          drag: 6,
          kind: 'spark',
        });
      }
      if (isIgnited) {
        engTrailBladeFire(state, b, b.angle, fireSpacing, fireDur, fireR, fireDps);
      }
      if (b.hoverTimer <= 0 || b.life >= (def.maxOutLife ?? 2.5)) {
        b.state = 'return';
        b.chainBreakPending = true;
      }
      dmg = def.hoverDamage ?? 26;
      hitInterval = def.hoverHitInterval ?? 0.18;
      hitPad = 6;
    } else if (b.state === 'return') {
      b.life += dt;
      const dx = player.x - b.x;
      const dy = player.y - b.y;
      const d = Math.hypot(dx, dy);
      const rSpd = def.returnSpeed ?? 920;
      if (d <= (def.dockRadius ?? 28) || b.life >= (def.maxOutLife ?? 2.5)) {
        b.state = 'orbit';
        b.life = 0;
        b.lastFireX = null;
        b.lastFireY = null;
        b.lastSpawnedX = null;
        b.lastSpawnedY = null;
        b.chainBreakPending = true;
        b.hitCooldowns.clear();
        continue;
      }
      // Recalls straight THROUGH interior walls!
      b.x += (dx / d) * Math.min(d, rSpd * dt);
      b.y += (dy / d) * Math.min(d, rSpd * dt);
      if (isIgnited) {
        if (circleHitsWall(state.map, b.x, b.y, 6)) {
          b.wallSparkTimer = (b.wallSparkTimer || 0) - dt;
          if (b.wallSparkTimer <= 0) {
            b.wallSparkTimer = 0.045;
            b.fireSeedSeq = (b.fireSeedSeq || 0) + 1;
            for (let sIdx = 0; sIdx < 2; sIdx++) {
              const sparkAng = b.angle + sIdx * 2.1 + 0.4;
              const sparkSpd = 95 + ((b.fireSeedSeq + sIdx * 13) % 4) * 28;
              engPushParticle(state, {
                x: b.x + Math.cos(sparkAng) * 6,
                y: b.y + Math.sin(sparkAng) * 6,
                vx: Math.cos(sparkAng) * sparkSpd,
                vy: Math.sin(sparkAng) * sparkSpd,
                size: sIdx === 0 ? 2.6 : 1.9,
                life: 0.16,
                maxLife: 0.16,
                color: sIdx === 0 ? '#fff1b8' : '#f29f3d',
                drag: 5.8,
                kind: 'spark',
              });
            }
          }
        } else {
          b.wallSparkTimer = 0;
        }
        engTrailBladeFire(state, b, Math.atan2(dy, dx), fireSpacing, fireDur, fireR, fireDps);
      }
      dmg = def.returnDamage ?? 28;
      hitInterval = def.returnHitInterval ?? 0.18;
      hitPad = 4;
    }

    // Slice enemies touching this blade (ID-snapshot guarded against shatter chain kills)
    const enemyIds = new Array(state.enemies.length);
    for (let k = 0; k < state.enemies.length; k++) enemyIds[k] = state.enemies[k].id;
    for (let k = enemyIds.length - 1; k >= 0; k--) {
      const eid = enemyIds[k];
      const j = (k < state.enemies.length && state.enemies[k].id === eid)
        ? k
        : state.enemies.findIndex(cand => cand.id === eid);
      if (j < 0) continue;
      const e = state.enemies[j];
      if (e.orphaned || e.hp <= 0 || b.hitCooldowns.has(e.id)) continue;
      if (Math.hypot(e.x - b.x, e.y - b.y) <= bladeR + hitPad + e.radius) {
        b.hitCooldowns.set(e.id, hitInterval);
        if (!engIsStationary(e)) {
          const dx = e.x - b.x;
          const dy = e.y - b.y;
          const d = Math.hypot(dx, dy) || 1;
          e.knockVx += (dx / d) * kb;
          e.knockVy += (dy / d) * kb;
          const shoved = resolveCircleWalls(state.map, e.x + (dx / d) * 6, e.y + (dy / d) * 6, e.radius);
          e.x = shoved.x;
          e.y = shoved.y;
        }
        engSpawnBurst(state, e.x, e.y, 4, {
          color: PALETTE.ivory,
          altColor: def.accent,
          speedMin: 60,
          speedMax: 160,
          lifeMin: 0.1,
          lifeMax: 0.2,
          sizeMin: 1.6,
          sizeMax: 3.0,
          kind: 'spark',
        });
        events.push({ type: 'glaive_hit', x: e.x, y: e.y, damage: dmg });
        engDamageEnemy(state, j, dmg, 'glaive', events, { color: def.accent, scale: 0.96 });
      }
    }
  }
}

// =========================================================================
// CLASS DISPATCH REGISTRIES (All 8 Orthogonal Classes!)
// =========================================================================

const ENG_CLASS_PRIMARY = {
  laser: engUpdateLaserWeapon,
  sword: engUpdateSwordWeapon,
  blaster: engUpdateBlasterWeapon,
  mortar: engUpdateMortarWeapon,
  tesla: engUpdateTeslaWeapon,
  cryo: engUpdateCryoWeapon,
  engineer: engUpdateEngineerWeapon,
  glaive: engUpdateGlaiveWeapon,
};

const ENG_CLASS_SPECIAL = {
  laser: engTriggerLaserSpecial,
  sword: engTriggerSwordSpecial,
  blaster: engTriggerBlasterSpecial,
  mortar: engTriggerMortarSpecial,
  tesla: engTriggerTeslaSpecial,
  cryo: engTriggerCryoSpecial,
  engineer: engTriggerEngineerSpecial,
  glaive: engTriggerGlaiveSpecial,
};

const ENG_CLASS_SPECIAL_TICK = {
  sword: engTickSwordSpecial,
  blaster: engTickBlasterSpecial,
  mortar: engTickMortarSpecial,
  tesla: engTickTeslaSpecial,
  glaive: engTickGlaiveSpecial,
};

// =========================================================================
// ENEMIES, PROJECTILES, LOBS & EFFECTS
// =========================================================================

function engSpawnWallImpact(state, x, y, normalX, normalY, kind, events) {
  const refAngle =
    normalX !== 0 || normalY !== 0
      ? Math.atan2(normalY, normalX)
      : state.rng.range(0, Math.PI * 2);
  const isSlag = kind === 'slag';

  engSpawnBurst(state, x, y, isSlag ? 7 : 5, {
    color: isSlag ? PALETTE.spitter : kind === 'shard' ? CLASSES.cryo.accent : PALETTE.blasterCore,
    altColor: isSlag ? '#ffcf5c' : PALETTE.ivory,
    speedMin: 60,
    speedMax: 190,
    lifeMin: 0.12,
    lifeMax: 0.26,
    sizeMin: 1.6,
    sizeMax: 3.4,
    angle: refAngle,
    spread: 1.9,
    drag: 6,
    kind: 'debris',
  });

  engPushDecal(state, {
    kind: isSlag ? 'scorch' : 'crater',
    x,
    y,
    radius: isSlag ? state.rng.range(7, 11) : state.rng.range(4, 7),
    angle: state.rng.range(0, Math.PI * 2),
    alpha: isSlag ? 0.48 : 0.42,
    color: isSlag ? '#3b2c15' : '#181a1b',
  });

  events.push({ type: 'wall_hit', kind, x, y, normalX, normalY });
}

function engUpdateEnemies(state, dt, events) {
  const player = state.player;
  const map = state.map;

  engRebuildFlowField(state, false);
  const flow = state.flowField;

  const prevXs = new Array(state.enemies.length);
  const prevYs = new Array(state.enemies.length);
  const cryoDef = CLASSES.cryo;

  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) {
      prevXs[i] = e.x;
      prevYs[i] = e.y;
      continue;
    }
    if (e.hurtFlash > 0) e.hurtFlash = Math.max(0, e.hurtFlash - dt);

    if (engIsStationary(e)) {
      e.knockVx = 0;
      e.knockVy = 0;
      prevXs[i] = e.x;
      prevYs[i] = e.y;
      if (e.freezeTimer > 0) {
        e.freezeTimer = Math.max(0, e.freezeTimer - dt);
      } else if (e.chillGrace > 0) {
        e.chillGrace = Math.max(0, e.chillGrace - dt);
      } else if (e.chill > 0) {
        e.chill = Math.max(0, e.chill - (cryoDef.chillDecay ?? 0.16) * dt);
      }
      if (e.stunTimer > 0) e.stunTimer = Math.max(0, e.stunTimer - dt);
      continue;
    }

    if (e.knockVx !== 0 || e.knockVy !== 0) {
      const kbRes = resolveCircleWalls(map, e.x + e.knockVx * dt, e.y + e.knockVy * dt, e.radius);
      e.x = kbRes.x;
      e.y = kbRes.y;
      const decay = Math.exp((kbRes.hit ? -11 : -8) * dt);
      e.knockVx *= decay;
      e.knockVy *= decay;
      if (Math.abs(e.knockVx) + Math.abs(e.knockVy) < 6) {
        e.knockVx = 0;
        e.knockVy = 0;
      }
    }

    prevXs[i] = e.x;
    prevYs[i] = e.y;

    // Cryo freeze & chill decay
    if (e.freezeTimer > 0) {
      e.freezeTimer = Math.max(0, e.freezeTimer - dt);
      continue; // completely immobile while frozen
    }
    if (e.chillGrace > 0) {
      e.chillGrace = Math.max(0, e.chillGrace - dt);
    } else if (e.chill > 0) {
      e.chill = Math.max(0, e.chill - (cryoDef.chillDecay ?? 0.16) * dt);
    }

    if (e.stunTimer > 0) {
      e.stunTimer = Math.max(0, e.stunTimer - dt);
      continue;
    }

    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const dist = Math.hypot(dx, dy);

    if (dist > 1e-3) {
      let wantX = dx / dist;
      let wantY = dy / dist;
      const hasDirectLos = hasCircleLineOfSight(map, e.x, e.y, player.x, player.y, e.radius + 1);

      if (!hasDirectLos && flow) {
        const fd = sampleFlowDir(map, flow, e.x, e.y, e.radius);
        const fLen = Math.hypot(fd.dx, fd.dy);
        if (fLen > 0.01) {
          wantX = fd.dx / fLen;
          wantY = fd.dy / fLen;
        }
      }

      if (e.moveDirX === undefined || e.moveDirY === undefined || (e.moveDirX === 0 && e.moveDirY === 0)) {
        e.moveDirX = wantX;
        e.moveDirY = wantY;
      } else {
        const blend = 1 - Math.exp(-15 * dt);
        const bx = engLerp(e.moveDirX, wantX, blend);
        const by = engLerp(e.moveDirY, wantY, blend);
        const bLen = Math.hypot(bx, by);
        if (bLen < 0.2) {
          e.moveDirX = wantX;
          e.moveDirY = wantY;
        } else {
          e.moveDirX = bx / bLen;
          e.moveDirY = by / bLen;
        }
      }

      const slowFactor = e.chill > 0 ? engLerp(1, cryoDef.minSlowFactor ?? 0.38, engClamp(e.chill, 0, 1)) : 1;
      const moveDist = e.speed * slowFactor * dt;
      const res = resolveCircleWalls(map, e.x + e.moveDirX * moveDist, e.y + e.moveDirY * moveDist, e.radius);
      e.x = res.x;
      e.y = res.y;

      const targetAng = hasDirectLos ? Math.atan2(dy, dx) : Math.atan2(e.moveDirY, e.moveDirX);
      e.angle += engAngleDiff(targetAng, e.angle) * (1 - Math.exp(-16 * dt));
    }
  }

  // Soft separation using resolveCircleWalls (never move stationary spawners!)
  const count = state.enemies.length;
  for (let i = 0; i < count; i++) {
    const a = state.enemies[i];
    if (a.orphaned || a.hp <= 0) continue;
    const aStat = engIsStationary(a);
    for (let j = i + 1; j < count; j++) {
      const b = state.enemies[j];
      if (b.orphaned || b.hp <= 0) continue;
      const bStat = engIsStationary(b);
      if (aStat && bStat) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const minDist = a.radius + b.radius - 1;
      const dSq = dx * dx + dy * dy;
      if (dSq >= minDist * minDist) continue;
      const d = Math.sqrt(dSq);
      const nx = d > 0.001 ? dx / d : 1;
      const ny = d > 0.001 ? dy / d : 0;
      const push = Math.min(4.5, (minDist - d) * 0.35);

      if (aStat) {
        const rb = resolveCircleWalls(map, b.x + nx * push * 1.8, b.y + ny * push * 1.8, b.radius);
        b.x = rb.x;
        b.y = rb.y;
      } else if (bStat) {
        const ra = resolveCircleWalls(map, a.x - nx * push * 1.8, a.y - ny * push * 1.8, a.radius);
        a.x = ra.x;
        a.y = ra.y;
      } else {
        const ra = resolveCircleWalls(map, a.x - nx * push, a.y - ny * push, a.radius);
        a.x = ra.x;
        a.y = ra.y;
        const rb = resolveCircleWalls(map, b.x + nx * push, b.y + ny * push, b.radius);
        b.x = rb.x;
        b.y = rb.y;
      }
    }
  }

  const spitterDef = ENEMY_TYPES.spitter;
  const mortarDef = ENEMY_TYPES.mortar;

  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned || e.hp <= 0) continue;

    if (engIsStationary(e)) {
      if (e.type === 'spawner') {
        const hiveDef = ENEMY_TYPES.spawner;
        const maxM = e.maxMinions ?? hiveDef.maxMinions ?? 4;
        const interval = e.spawnInterval ?? hiveDef.spawnInterval ?? 3.4;
        const liveM = engCountSpawnerMinions(state, e.id);
        e.liveMinions = liveM;

        if (e.freezeTimer > 0 || e.stunTimer > 0) {
          e.spawnCharge = 0;
        } else if (liveM < maxM) {
          e.spawnTimer -= dt;
          e.spawnCharge = engClamp(1 - e.spawnTimer / Math.max(0.1, interval), 0, 1);
          if (e.spawnTimer <= 0) {
            engSpawnHiveMinion(state, e, events);
            e.liveMinions = engCountSpawnerMinions(state, e.id);
            e.spawnTimer = interval;
            e.spawnCharge = 0;
          }
        } else {
          e.spawnTimer = interval;
          e.spawnCharge = 0;
        }
      }

      const dPlayer = Math.hypot(player.x - e.x, player.y - e.y);
      if (dPlayer <= e.radius + player.radius - 1 && !engIsPlayerInvulnerable(player)) {
        engHurtPlayer(state, e.damage, e.x, e.y, events);
        if (state.mode === GAME_STATES.GAME_OVER) break;
      }
      continue;
    }

    if (e.stunTimer > 0 || e.freezeTimer > 0) continue;

    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const dist = Math.hypot(dx, dy);

    const moved = Math.hypot(e.x - prevXs[i], e.y - prevYs[i]);
    const slowFactor = e.chill > 0 ? engLerp(1, cryoDef.minSlowFactor ?? 0.38, engClamp(e.chill, 0, 1)) : 1;
    const effSpeed = e.speed * slowFactor;
    const minProgress = Math.min(0.5, Math.max(0.05, effSpeed * dt * 0.14));

    if (dist > e.radius + player.radius + 6 && moved < minProgress) {
      e.stuckTime += dt;
      e.stuck = e.stuckTime > 0.16;

      if (e.stuckTime > 0.2 && flow) {
        const nextCell = engFindLowerFlowNeighborCenter(flow, e.x, e.y);
        if (nextCell) {
          const ndx = nextCell.x - e.x;
          const ndy = nextCell.y - e.y;
          const nd = Math.hypot(ndx, ndy);
          if (nd > 0.5) {
            const unx = ndx / nd;
            const uny = ndy / nd;
            const nudgeAmt = Math.max(1.5, effSpeed * dt * 0.85);
            const nudged = resolveCircleWalls(map, e.x + unx * nudgeAmt, e.y + uny * nudgeAmt, e.radius);
            e.x = nudged.x;
            e.y = nudged.y;
            e.moveDirX = unx;
            e.moveDirY = uny;
          }
        }
      }
    } else {
      e.stuckTime = 0;
      e.stuck = false;
      e.walkPhase += (moved / Math.max(0.01, effSpeed * dt)) * (effSpeed / 110) * dt * 10;
    }

    if (e.type === 'spitter') {
      e.shootTimer = Math.max(0, e.shootTimer - dt);
      if (
        e.shootTimer <= 0 &&
        dist <= spitterDef.shootRange &&
        (dist <= 420 || hasLineOfSight(map, e.x, e.y, player.x, player.y))
      ) {
        e.shootTimer = spitterDef.shootCooldown * state.rng.range(0.92, 1.12);
        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
        const mx = e.x + nx * (e.radius + 6);
        const my = e.y + ny * (e.radius + 6);

        const wallCheck = raycastWalls(map, e.x, e.y, mx, my, 2);
        if (wallCheck.hit) {
          engSpawnWallImpact(state, wallCheck.x, wallCheck.y, wallCheck.normalX, wallCheck.normalY, 'slag', events);
        } else {
          state.projectiles.push({
            id: state.nextEntityId++,
            owner: 'enemy',
            source: 'enemy',
            kind: 'slag',
            x: mx,
            y: my,
            prevX: mx,
            prevY: my,
            vx: nx * spitterDef.projectileSpeed,
            vy: ny * spitterDef.projectileSpeed,
            radius: 6,
            damage: Math.round(spitterDef.projectileDamage * (1 + (state.wave - 1) * 0.04)),
            life: 2.2,
            maxLife: 2.2,
            color: PALETTE.spitter,
            trail: [{ x: mx, y: my }],
          });
        }
        events.push({ type: 'spitter_fire', x: mx, y: my });
      }
    } else if (e.type === 'mortar' && mortarDef) {
      e.shootTimer = Math.max(0, e.shootTimer - dt);
      if (
        e.shootTimer <= 0 &&
        dist >= mortarDef.lobMinRange &&
        dist <= mortarDef.lobRange &&
        state.lobs.length < ENG_MAX_LOBS
      ) {
        const scaledCd = Math.max(1.85, mortarDef.lobCooldown * (1 - Math.max(0, state.wave - 2) * 0.05));
        e.shootTimer = scaledCd * state.rng.range(0.92, 1.1);
        const duration = mortarDef.lobFlightTime ?? 1.05;
        const arcHeight = Math.min(165, Math.max(90, dist * 0.34));
        const dmg = Math.round(mortarDef.lobDamage * (1 + Math.max(0, state.wave - 2) * 0.04));

        state.lobs.push({
          id: state.nextEntityId++,
          owner: 'enemy',
          kind: 'mortar',
          x: e.x,
          y: e.y,
          startX: e.x,
          startY: e.y,
          targetX: player.x,
          targetY: player.y,
          z: 0,
          elapsed: 0,
          duration,
          arcHeight,
          radius: mortarDef.lobRadius,
          damage: dmg,
          color: mortarDef.accent,
        });

        engSpawnBurst(state, e.x, e.y - 6, 6, {
          color: mortarDef.accent,
          altColor: '#ffe8b0',
          speedMin: 35,
          speedMax: 105,
          lifeMin: 0.14,
          lifeMax: 0.28,
          sizeMin: 2.0,
          sizeMax: 3.8,
          kind: 'spark',
        });
        events.push({ type: 'mortar_fire', x: e.x, y: e.y, targetX: player.x, targetY: player.y });
      }
    }

    if (dist <= e.radius + player.radius - 1 && !engIsPlayerInvulnerable(player)) {
      engHurtPlayer(state, e.damage, e.x, e.y, events);
      if (state.mode === GAME_STATES.GAME_OVER) break;
    }
  }
}

function engUpdateLobs(state, dt, events) {
  const player = state.player;

  for (let i = state.lobs.length - 1; i >= 0; i--) {
    const lob = state.lobs[i];
    lob.elapsed += dt;
    const t = engClamp(lob.elapsed / Math.max(0.01, lob.duration), 0, 1);

    lob.x = engLerp(lob.startX, lob.targetX, t);
    lob.y = engLerp(lob.startY, lob.targetY, t);
    lob.z = 4 * lob.arcHeight * t * (1 - t);

    if (t >= 1) {
      state.lobs.splice(i, 1);

      if (lob.owner === 'player') {
        engDetonatePlayerAoE(
          state,
          lob.targetX,
          lob.targetY,
          lob.radius,
          lob.damage,
          lob.falloffMinDmg ?? Math.round(lob.damage * 0.52),
          lob.knockback ?? 290,
          lob.kind === 'cluster' ? 'player_mortar' : 'player_mortar',
          CLASSES.mortar.accent,
          events,
          { shake: 4.5, popupColor: PALETTE.ivory },
        );
        events.push({ type: 'player_mortar_explode', x: lob.targetX, y: lob.targetY, radius: lob.radius });
      } else {
        engPushShockwave(state, {
          x: lob.targetX,
          y: lob.targetY,
          radius: 10,
          maxRadius: lob.radius,
          life: 0.34,
          maxLife: 0.34,
          color: '#ff6e30',
          kind: 'mortar',
        });
        engSpawnBurst(state, lob.targetX, lob.targetY, 16, {
          color: '#ff8a36',
          altColor: '#ffe09c',
          speedMin: 60,
          speedMax: 250,
          lifeMin: 0.18,
          lifeMax: 0.42,
          sizeMin: 2.5,
          sizeMax: 5.5,
          drag: 5.2,
          kind: 'spark',
        });
        engSpawnBurst(state, lob.targetX, lob.targetY, 8, {
          color: '#3a2b20',
          altColor: '#7a3f1e',
          speedMin: 30,
          speedMax: 120,
          lifeMin: 0.25,
          lifeMax: 0.5,
          sizeMin: 4,
          sizeMax: 8,
          drag: 4.0,
          kind: 'dust',
        });
        engPushDecal(state, {
          kind: 'scorch',
          x: lob.targetX,
          y: lob.targetY,
          radius: lob.radius * 0.62,
          angle: state.rng.range(0, Math.PI * 2),
          alpha: 0.5,
          color: '#1b1410',
        });
        engPushDecal(state, {
          kind: 'crater',
          x: lob.targetX,
          y: lob.targetY,
          radius: lob.radius * 0.32,
          angle: state.rng.range(0, Math.PI * 2),
          alpha: 0.6,
          color: '#121314',
        });
        engAddShake(state, 5.5);
        events.push({ type: 'mortar_explode', x: lob.targetX, y: lob.targetY, radius: lob.radius });

        const d = Math.hypot(player.x - lob.targetX, player.y - lob.targetY);
        if (d <= lob.radius + player.radius && !engIsPlayerInvulnerable(player)) {
          engHurtPlayer(state, lob.damage, lob.targetX, lob.targetY, events);
        }
      }
    }
  }
}

function engUpdateProjectiles(state, dt, events) {
  const map = state.map;
  const player = state.player;

  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    const p = state.projectiles[i];
    p.prevX = p.x;
    p.prevY = p.y;

    if (p.ricochet || p.pierce) {
      let curX = p.x;
      let curY = p.y;
      let remDist = Math.hypot(p.vx, p.vy) * dt;
      let alive = true;
      const maxDist = p.maxDist ?? 1840;
      const maxBounces = p.maxBounces ?? 0;
      const unlimitedBounces = Boolean(p.unlimitedBounces);
      const bouncePush = Math.max(2.5, (p.radius || 8) * 0.75);
      let zeroDistHits = 0;
      if (!p.hitIds) p.hitIds = new Set();

      for (let sub = 0; sub < 6 && remDist > 0.01 && alive; sub++) {
        const spd = Math.hypot(p.vx, p.vy) || 1;
        const dirX = p.vx / spd;
        const dirY = p.vy / spd;
        const allowedDist = Math.min(remDist, Math.max(0, maxDist - (p.distTraveled || 0)));
        if (allowedDist <= 0.01) {
          alive = false;
          break;
        }
        const targetX = curX + dirX * allowedDist;
        const targetY = curY + dirY * allowedDist;
        const wallHit = raycastWalls(map, curX, curY, targetX, targetY, 3);
        const segEndX = wallHit.hit ? wallHit.x : targetX;
        const segEndY = wallHit.hit ? wallHit.y : targetY;
        const segDist = Math.hypot(segEndX - curX, segEndY - curY);

        const enemyIds = new Array(state.enemies.length);
        for (let k = 0; k < state.enemies.length; k++) enemyIds[k] = state.enemies[k].id;
        for (let k = enemyIds.length - 1; k >= 0; k--) {
          const eid = enemyIds[k];
          const j = (k < state.enemies.length && state.enemies[k].id === eid)
            ? k
            : state.enemies.findIndex(cand => cand.id === eid);
          if (j < 0) continue;
          const e = state.enemies[j];
          if (e.orphaned || e.hp <= 0 || p.hitIds.has(e.id)) continue;
          const hitR = e.radius + p.radius;
          const c = engClosestPointOnSeg(curX, curY, segEndX, segEndY, e.x, e.y);
          if (c.distSq <= hitR * hitR) {
            p.hitIds.add(e.id);
            if (!engIsStationary(e)) {
              const kb = resolveCircleWalls(map, e.x + dirX * 6, e.y + dirY * 6, e.radius);
              e.x = kb.x;
              e.y = kb.y;
            }
            if (p.source === 'player' && p.kind === 'blaster') {
              const bDef = CLASSES.blaster;
              const bw = state.player.weapon;
              const prevAmmo = bw.ammo;
              const prevCd = bw.specialCooldown;
              const ammoRefund = bDef.ammoRefundOnHit ?? 1;
              let ammoRefunded = 0;
              if (ammoRefund > 0) {
                bw.ammo = Math.min(bw.magSize, bw.ammo + ammoRefund);
                ammoRefunded = bw.ammo - prevAmmo;
                if (bw.reloading && bw.ammo >= bw.magSize) {
                  bw.reloading = false;
                  bw.reloadTimer = 0;
                  events.push({ type: 'blaster_reload_done', x: state.player.x, y: state.player.y });
                }
              }
              const cdRefund = p.isBarrage
                ? (bDef.specialBarrageRefundOnHit ?? 0.06)
                : (bDef.specialRefundOnHit ?? 0.12);
              let cdRefunded = 0;
              if (cdRefund > 0) {
                bw.specialCooldown = Math.max(0, bw.specialCooldown - cdRefund);
                cdRefunded = prevCd - bw.specialCooldown;
              }
              if (ammoRefunded > 0 || cdRefunded > 0) {
                bw.blasterRefundFlash = 0.25;
                bw.lastBlasterRefundX = c.x;
                bw.lastBlasterRefundY = c.y;
                bw.lastBlasterRefundAmmo = ammoRefunded;
                bw.lastBlasterRefundCd = cdRefunded;
                if (!(bw.blasterRefundEventTimer > 0)) {
                  bw.blasterRefundEventTimer = 0.07;
                  events.push({ type: 'blaster_refund', x: c.x, y: c.y, ammoRefunded, cdRefunded });
                }
              }
            }
            engSpawnBurst(state, c.x, c.y, 4, {
              color: PALETTE.blasterCore,
              altColor: PALETTE.blasterBody,
              speedMin: 60,
              speedMax: 165,
              lifeMin: 0.09,
              lifeMax: 0.19,
              sizeMin: 1.5,
              sizeMax: 3.0,
              angle: Math.atan2(-dirY, -dirX),
              spread: 1.6,
              drag: 7,
              kind: 'spark',
            });
            events.push({ type: 'enemy_hit', weapon: p.kind, x: c.x, y: c.y, damage: p.damage });
            engDamageEnemy(state, j, p.damage, p.kind, events, { color: PALETTE.blasterCore, scale: 0.96 });
          }
        }

        p.distTraveled = (p.distTraveled || 0) + segDist;
        remDist -= segDist;

        if (wallHit.hit) {
          p.bounces = (p.bounces || 0) + 1;
          if (!unlimitedBounces && p.bounces > maxBounces) {
            p.trail.push({ x: wallHit.x, y: wallHit.y });
            if (p.trail.length > 26) p.trail.shift();
            engSpawnWallImpact(state, wallHit.x, wallHit.y, wallHit.normalX, wallHit.normalY, p.kind, events);
            alive = false;
            break;
          }
          if (wallHit.dist <= 0.01) {
            zeroDistHits += 1;
            const resolved = resolveCircleWalls(map, curX, curY, Math.max(2, (p.radius || 8) * 0.5));
            if (!circleHitsWall(map, resolved.x, resolved.y, 0.5)) {
              curX = resolved.x;
              curY = resolved.y;
            }
            if (zeroDistHits >= 2) {
              alive = false;
              break;
            }
          } else {
            zeroDistHits = 0;
          }
          const { nx, ny } = engUnitNormal(wallHit, -dirX, -dirY);
          let apexX = wallHit.x + nx * 1.5;
          let apexY = wallHit.y + ny * 1.5;
          if (circleHitsWall(map, apexX, apexY, 0.25)) {
            apexX = wallHit.x;
            apexY = wallHit.y;
          }
          p.trail.push({ x: apexX, y: apexY, bounce: true });
          if (p.trail.length > 26) p.trail.shift();
          const dot = p.vx * nx + p.vy * ny;
          p.vx -= 2 * dot * nx;
          p.vy -= 2 * dot * ny;
          let nextX = wallHit.x + nx * bouncePush;
          let nextY = wallHit.y + ny * bouncePush;
          if (circleHitsWall(map, nextX, nextY, 0.5)) {
            const midX = wallHit.x + nx * 1.5;
            const midY = wallHit.y + ny * 1.5;
            if (!circleHitsWall(map, midX, midY, 0.5)) {
              nextX = midX;
              nextY = midY;
            } else {
              const resolved = resolveCircleWalls(map, midX, midY, 1.5);
              if (!circleHitsWall(map, resolved.x, resolved.y, 0.5)) {
                nextX = resolved.x;
                nextY = resolved.y;
              } else {
                alive = false;
                break;
              }
            }
          }
          curX = nextX;
          curY = nextY;
          engSpawnBurst(state, apexX, apexY, 4, {
            color: PALETTE.ivory,
            altColor: PALETTE.blasterBody,
            speedMin: 70,
            speedMax: 185,
            lifeMin: 0.08,
            lifeMax: 0.18,
            sizeMin: 1.5,
            sizeMax: 3.0,
            angle: Math.atan2(ny, nx),
            spread: 1.8,
            drag: 6.5,
            kind: 'spark',
          });
          events.push({ type: 'bolt_ricochet', x: apexX, y: apexY, bounce: p.bounces });
        } else {
          zeroDistHits = 0;
          curX = segEndX;
          curY = segEndY;
        }
        if (p.distTraveled >= maxDist) alive = false;
      }

      p.life -= dt;
      if (!alive || p.life <= 0) {
        state.projectiles.splice(i, 1);
      } else {
        p.x = curX;
        p.y = curY;
        p.trail.push({ x: p.x, y: p.y });
        if (p.trail.length > 26) p.trail.shift();
      }
      continue;
    }

    // Standard non-ricocheting wall-blocked projectile (`slag`, `shard`, `turret_bolt`)
    const nextX = p.x + p.vx * dt;
    const nextY = p.y + p.vy * dt;
    const wallHit = raycastWalls(map, p.x, p.y, nextX, nextY, 3);
    const maxX = wallHit.hit ? wallHit.x : nextX;
    const maxY = wallHit.hit ? wallHit.y : nextY;

    if (p.owner === 'player') {
      let bestIdx = -1;
      let bestT = 2;
      let bestX = maxX;
      let bestY = maxY;
      for (let j = 0; j < state.enemies.length; j++) {
        const e = state.enemies[j];
        if (e.orphaned || e.hp <= 0) continue;
        const hitR = e.radius + p.radius;
        const c = engClosestPointOnSeg(p.x, p.y, maxX, maxY, e.x, e.y);
        if (c.distSq <= hitR * hitR && c.t < bestT) {
          bestT = c.t;
          bestIdx = j;
          bestX = c.x;
          bestY = c.y;
        }
      }
      if (bestIdx >= 0) {
        const e = state.enemies[bestIdx];
        if (p.shard) {
          engApplyChill(state, e, 0.25, events);
        }
        if (!engIsStationary(e)) {
          const spd = Math.hypot(p.vx, p.vy) || 1;
          const kb = resolveCircleWalls(map, e.x + (p.vx / spd) * 5, e.y + (p.vy / spd) * 5, e.radius);
          e.x = kb.x;
          e.y = kb.y;
        }
        engSpawnBurst(state, bestX, bestY, 4, {
          color: p.color,
          altColor: PALETTE.ivory,
          speedMin: 55,
          speedMax: 150,
          lifeMin: 0.09,
          lifeMax: 0.18,
          sizeMin: 1.5,
          sizeMax: 3.0,
          kind: 'spark',
        });
        events.push({ type: 'enemy_hit', weapon: p.kind, x: bestX, y: bestY, damage: p.damage });
        engDamageEnemy(state, bestIdx, p.damage, p.kind, events, {
          color: p.color,
          scale: 0.9,
          shatterDepth: p.shatterDepth || 0,
        });
        state.projectiles.splice(i, 1);
        continue;
      }
    } else if (!engIsPlayerInvulnerable(player) || player.invulnTimer > 0) {
      if (player.dashTimer <= 0) {
        const hitR = player.radius + p.radius;
        const c = engClosestPointOnSeg(p.x, p.y, maxX, maxY, player.x, player.y);
        if (c.distSq <= hitR * hitR) {
          if (player.invulnTimer <= 0) {
            engHurtPlayer(state, p.damage, p.x, p.y, events);
          } else {
            engSpawnBurst(state, c.x, c.y, 4, {
              color: PALETTE.ivory,
              altColor: PALETTE.spitter,
              speedMin: 50,
              speedMax: 140,
              lifeMin: 0.1,
              lifeMax: 0.2,
              sizeMin: 1.6,
              sizeMax: 3.0,
              kind: 'spark',
            });
          }
          state.projectiles.splice(i, 1);
          continue;
        }
      }
    }

    if (wallHit.hit) {
      engSpawnWallImpact(state, wallHit.x, wallHit.y, wallHit.normalX, wallHit.normalY, p.kind, events);
      state.projectiles.splice(i, 1);
      continue;
    }

    p.x = nextX;
    p.y = nextY;
    p.life -= dt;
    p.trail.push({ x: p.x, y: p.y });
    if (p.trail.length > 6) p.trail.shift();
    if (p.life <= 0) state.projectiles.splice(i, 1);
  }
}

function engUpdateEffects(state, dt) {
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const pt = state.particles[i];
    pt.life -= dt;
    if (pt.life <= 0) {
      state.particles.splice(i, 1);
      continue;
    }
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    const damp = Math.exp(-(pt.drag || 5) * dt);
    pt.vx *= damp;
    pt.vy *= damp;
  }

  for (let i = state.slashes.length - 1; i >= 0; i--) {
    const sl = state.slashes[i];
    sl.age += dt;
    if (sl.age >= sl.duration) state.slashes.splice(i, 1);
  }

  for (let i = state.popups.length - 1; i >= 0; i--) {
    const pop = state.popups[i];
    pop.life -= dt;
    if (pop.life <= 0) {
      state.popups.splice(i, 1);
      continue;
    }
    pop.y += pop.vy * dt;
    pop.vy *= Math.exp(-3.5 * dt);
  }

  for (let i = state.afterimages.length - 1; i >= 0; i--) {
    const ai = state.afterimages[i];
    ai.life -= dt;
    if (ai.life <= 0) state.afterimages.splice(i, 1);
  }

  for (let i = state.phaseTrails.length - 1; i >= 0; i--) {
    const tr = state.phaseTrails[i];
    tr.life -= dt;
    if (tr.life <= 0) state.phaseTrails.splice(i, 1);
  }

  for (let i = state.arcs.length - 1; i >= 0; i--) {
    const arc = state.arcs[i];
    arc.life -= dt;
    if (arc.life <= 0) state.arcs.splice(i, 1);
  }

  for (let i = state.shockwaves.length - 1; i >= 0; i--) {
    const sw = state.shockwaves[i];
    sw.life -= dt;
    if (sw.life <= 0) {
      state.shockwaves.splice(i, 1);
      continue;
    }
    const p = 1 - sw.life / Math.max(0.01, sw.maxLife);
    sw.radius = engLerp(sw.maxRadius * 0.14, sw.maxRadius * 1.04, 1 - Math.pow(1 - p, 2));
  }
}

function engUpdateShake(state, dt) {
  const cam = state.cam;
  if (cam.shakeMag > 0.08) {
    const a = state.time * 67 + state.rng.next() * Math.PI * 2;
    cam.shakeX = Math.cos(a) * cam.shakeMag;
    cam.shakeY = Math.sin(a * 1.37) * cam.shakeMag;
    cam.shakeMag = Math.max(0, cam.shakeMag - Math.max(14, cam.shakeMag * 9.5) * dt);
  } else {
    cam.shakeMag = 0;
    cam.shakeX = 0;
    cam.shakeY = 0;
  }
}

function engUpdateCamera(state, dt, aimInfo) {
  const { cam, player } = state;
  let lookX = 0;
  let lookY = 0;
  if (aimInfo && aimInfo.hasCursor) {
    const dx = aimInfo.aimX - player.x;
    const dy = aimInfo.aimY - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 1) {
      const amt = Math.min(68, dist * 0.14);
      lookX = (dx / dist) * amt;
      lookY = (dy / dist) * amt;
    }
  }
  const targetX = player.x + lookX - cam.viewW * 0.5;
  const targetY = player.y + lookY - cam.viewH * 0.5;
  const t = 1 - Math.exp(-8.5 * dt);
  cam.x = engLerp(cam.x, targetX, t);
  cam.y = engLerp(cam.y, targetY, t);
  engClampCameraToMap(state);
}

function engUpdateWaves(state, dt, events) {
  if (state.waveBannerTimer > 0) {
    state.waveBannerTimer = Math.max(0, state.waveBannerTimer - dt);
  }

  if (state.waveState === 'active') {
    if (state.spawnQueue.length > 0) {
      engSpawnFullWave(state);
    } else if (engCountWaveEnemies(state) === 0) {
      // Purge any stray minions cleanly on wave clear
      for (let m = 0; m < state.enemies.length; m++) {
        if (state.enemies[m].isMinion) state.enemies[m].orphaned = true;
      }
      engPurgeOrphanedMinions(state, events);

      state.waveState = 'intermission';
      state.waveTimer = WAVE_CONFIG.intermissionDuration;
      state.waveBannerTimer = Math.min(1.65, WAVE_CONFIG.intermissionDuration);

      const heal = Math.round(state.player.maxHp * WAVE_CONFIG.clearHealFraction);
      state.player.hp = Math.min(state.player.maxHp, state.player.hp + heal);

      const w = state.player.weapon;
      w.charge = w.maxCharge;
      w.overheated = false;
      w.regenDelayTimer = 0;
      w.ammo = w.magSize;
      w.reloading = false;
      w.reloadTimer = 0;
      w.specialCooldown = 0;

      events.push({ type: 'wave_clear', wave: state.wave, heal });
    }
  } else if (state.waveState === 'intermission') {
    state.waveTimer -= dt;
    if (state.waveTimer <= 0) {
      engStartWaveNow(state, state.wave + 1);
      events.push({ type: 'wave_start', wave: state.wave });
    }
  }
}

export function spawnWaveEnemy(state, typeId = 'runner', existingPoints = null, minSpacing = 0) {
  const def = ENEMY_TYPES[typeId] || ENEMY_TYPES.runner;
  const pos = findOffscreenSpawn(state.map, state.cam, def.radius, state.rng, 160, existingPoints, minSpacing);
  if (!pos) return null;

  const wave = state.wave || 1;
  const hpMult = 1 + (wave - 1) * WAVE_CONFIG.hpScalePerWave;
  const speedMult = Math.min(WAVE_CONFIG.maxSpeedScale, 1 + (wave - 1) * WAVE_CONFIG.speedScalePerWave);
  const maxHp = Math.round(def.hp * hpMult);
  const angle = Math.atan2(state.player.y - pos.y, state.player.x - pos.x);
  const isHive = def.id === 'spawner' || Boolean(def.stationary);
  const initShootCd = def.lobCooldown
    ? state.rng.range(1.0, def.lobCooldown * 0.85)
    : def.shootCooldown
      ? state.rng.range(0.85, def.shootCooldown)
      : 0;

  const enemy = {
    id: state.nextEntityId++,
    type: def.id,
    x: pos.x,
    y: pos.y,
    angle,
    moveDirX: Math.cos(angle),
    moveDirY: Math.sin(angle),
    radius: def.radius,
    hp: maxHp,
    maxHp,
    speed: isHive ? 0 : def.speed * speedMult,
    damage: def.damage,
    score: def.score,
    color: def.color,
    accent: def.accent,
    stationary: isHive,
    spawnTimer: isHive ? (def.initialSpawnDelay ?? 1.6) : 0,
    spawnInterval: isHive ? (def.spawnInterval ?? 3.4) : 0,
    maxMinions: isHive ? (def.maxMinions ?? 4) : 0,
    liveMinions: 0,
    spawnCharge: 0,
    isMinion: false,
    spawnerId: null,
    orphaned: false,
    stuck: false,
    stuckTime: 0,
    stunTimer: 0,
    chill: 0,
    chillGrace: 0,
    freezeTimer: 0,
    hitNormalX: 0,
    hitNormalY: 0,
    hurtFlash: 0,
    walkPhase: state.rng.range(0, Math.PI * 2),
    shootTimer: initShootCd,
    knockVx: 0,
    knockVy: 0,
    laserDmgAccum: 0,
    laserPopupTimer: 0,
    fireDmgAccum: 0,
    firePopupTimer: 0,
  };

  state.enemies.push(enemy);

  const cam = state.cam;
  const offscreen = pos.x < cam.x || pos.x > cam.x + cam.viewW || pos.y < cam.y || pos.y > cam.y + cam.viewH;
  if (!state.waveSpawnLog) state.waveSpawnLog = [];
  if (state.waveSpawnLog.length >= ENG_MAX_SPAWN_LOG) state.waveSpawnLog.shift();
  state.waveSpawnLog.push({ x: pos.x, y: pos.y, camX: cam.x, camY: cam.y, viewW: cam.viewW, viewH: cam.viewH, wave, type: def.id, offscreen });
  return enemy;
}

export function createGame({ seed, classId = 'laser', viewW = 1280, viewH = 720 } = {}) {
  const chosenSeed = engResolveSeed(seed);
  const map = generateMap(chosenSeed);
  const rng = createRng((chosenSeed ^ 0x9e3779b9) >>> 0);
  const validClass = CLASSES[classId] ? classId : 'laser';

  const player = {
    x: map.spawn.x,
    y: map.spawn.y,
    vx: 0,
    vy: 0,
    angle: -Math.PI * 0.25,
    radius: CLASSES[validClass].radius,
    hp: CLASSES[validClass].maxHp,
    maxHp: CLASSES[validClass].maxHp,
    classId: validClass,
    hurtFlash: 0,
    invulnTimer: 0,
    stepPhase: 0,
    dashTimer: 0,
    dashDuration: DASH_CONFIG.duration,
    dashCooldown: 0,
    dashMaxCooldown: DASH_CONFIG.cooldown,
    dashDirX: 0,
    dashDirY: 0,
    afterimageTimer: 0,
    isPhaseDash: false,
    phaseHitIds: null,
    weapon: engCreateWeaponState(validClass),
  };

  const state = {
    mode: GAME_STATES.TITLE,
    seed: chosenSeed,
    map,
    rng,
    flowField: null,
    flowPlayerCol: -1,
    flowPlayerRow: -1,
    cam: {
      x: 0,
      y: 0,
      viewW: Math.max(320, viewW || 1280),
      viewH: Math.max(240, viewH || 720),
      shakeX: 0,
      shakeY: 0,
      shakeMag: 0,
    },
    time: 0,
    hitstop: 0,
    wave: 1,
    waveState: 'active',
    waveTimer: 0,
    waveBannerTimer: 0,
    enemiesToSpawn: 0,
    spawnQueue: [],
    spawnCooldown: 0,
    waveTotalEnemies: 0,
    score: 0,
    bestScore: engLoadBestScore(),
    kills: 0,
    runTime: 0,
    nextEntityId: 1,
    player,
    enemies: [],
    projectiles: [],
    lobs: [],
    shockwaves: [],
    afterimages: [],
    phaseTrails: [],
    arcs: [],
    blades: [],
    turrets: [],
    mines: [],
    fireTrails: [],
    particles: [],
    decals: [],
    slashes: [],
    popups: [],
    waveSpawnLog: [],
  };

  if (validClass === 'glaive') engSpawnInitialBlades(state);
  engSetupWave(state, 1);
  state.waveBannerTimer = 0;
  engRebuildFlowField(state, true);
  engSnapCameraToPlayer(state);
  return state;
}

export function resetRun(state, { seed, classId } = {}) {
  const newSeed = seed !== undefined && seed !== null ? engResolveSeed(seed) : engRandomSeed();
  const nextClass = classId && CLASSES[classId] ? classId : state.player.classId;

  state.seed = newSeed;
  state.map = generateMap(newSeed);
  state.rng = createRng((newSeed ^ 0x9e3779b9) >>> 0);
  state.hitstop = 0;
  state.score = 0;
  state.kills = 0;
  state.runTime = 0;
  state.nextEntityId = 1;

  state.enemies = [];
  state.projectiles = [];
  state.lobs = [];
  state.shockwaves = [];
  state.afterimages = [];
  state.phaseTrails = [];
  state.arcs = [];
  state.blades = [];
  state.turrets = [];
  state.mines = [];
  state.fireTrails = [];
  state.particles = [];
  state.decals = [];
  state.slashes = [];
  state.popups = [];
  state.waveSpawnLog = [];

  state.player.x = state.map.spawn.x;
  state.player.y = state.map.spawn.y;
  state.player.vx = 0;
  state.player.vy = 0;
  state.player.angle = -Math.PI * 0.25;
  state.player.hurtFlash = 0;
  state.player.invulnTimer = 0;
  state.player.stepPhase = 0;
  engResetDashState(state.player);
  engApplyClassToPlayer(state, nextClass);

  if (circleHitsWall(state.map, state.player.x, state.player.y, state.player.radius)) {
    const fixed = resolveCircleWalls(state.map, state.player.x, state.player.y, state.player.radius);
    state.player.x = fixed.x;
    state.player.y = fixed.y;
  }

  state.cam.shakeX = 0;
  state.cam.shakeY = 0;
  state.cam.shakeMag = 0;
  engSnapCameraToPlayer(state);

  engRebuildFlowField(state, true);
  engSetupWave(state, 1);
  if (state.mode === GAME_STATES.TITLE) {
    state.waveBannerTimer = 0;
  } else if (state.mode === GAME_STATES.PLAYING) {
    engSpawnFullWave(state);
  }
  return state;
}

export function setClass(state, classId) {
  if (!CLASSES[classId]) return state;
  if (circleHitsWall(state.map, state.player.x, state.player.y, CLASSES[classId].radius)) {
    const safe = findSafeFloorNear(state.map, state.player.x, state.player.y, CLASSES[classId].radius);
    if (safe) {
      state.player.x = safe.x;
      state.player.y = safe.y;
    }
  }
  engApplyClassToPlayer(state, classId);
  return state;
}

export function resizeViewport(state, viewW, viewH) {
  state.cam.viewW = Math.max(320, Math.round(viewW || state.cam.viewW));
  state.cam.viewH = Math.max(240, Math.round(viewH || state.cam.viewH));
  engClampCameraToMap(state);
  return state;
}

export function startGame(state) {
  state.mode = GAME_STATES.PLAYING;
  state.hitstop = 0;
  state.lobs = [];
  state.shockwaves = [];
  state.afterimages = [];
  state.phaseTrails = [];
  state.arcs = [];
  state.turrets = [];
  state.mines = [];
  state.blades = [];
  state.fireTrails = [];
  state.player.hurtFlash = 0;
  state.player.invulnTimer = 0;
  engResetDashState(state.player);
  state.player.weapon.firing = false;
  state.player.weapon.specialActive = false;
  state.player.weapon.specialTimer = 0;
  state.player.weapon.specialCooldown = 0;
  state.player.weapon.barrageVolleysLeft = 0;
  state.player.weapon.pendingClusters = [];
  state.player.weapon.pendingStrikes = [];
  state.player.weapon.lastStormTargetId = -1;
  state.player.weapon.cryoFiring = false;
  state.player.weapon.laserHitPoints = [];
  state.player.weapon.laserRefundFlash = 0;
  state.player.weapon.lastRefundX = 0;
  state.player.weapon.lastRefundY = 0;
  state.player.weapon.lastRefundAmt = 0;
  state.player.weapon.blasterRefundEventTimer = 0;
  state.player.weapon.blasterRefundFlash = 0;
  state.player.weapon.lastBlasterRefundX = 0;
  state.player.weapon.lastBlasterRefundY = 0;
  state.player.weapon.lastBlasterRefundAmmo = 0;
  state.player.weapon.lastBlasterRefundCd = 0;
  if (state.player.classId === 'glaive') engSpawnInitialBlades(state);
  engSnapCameraToPlayer(state);
  engRebuildFlowField(state, true);

  if (state.waveState === 'active') {
    if (state.spawnQueue.length === 0 && state.enemies.length === 0) {
      engSetupWave(state, state.wave || 1);
    }
    if (state.spawnQueue.length > 0) {
      engSpawnFullWave(state);
    }
  }
  state.waveBannerTimer = 1.9;
  return state;
}

export function togglePause(state) {
  if (state.mode === GAME_STATES.PLAYING) {
    state.mode = GAME_STATES.PAUSED;
    state.player.weapon.firing = false;
    state.player.weapon.cryoFiring = false;
  } else if (state.mode === GAME_STATES.PAUSED) {
    state.mode = GAME_STATES.PLAYING;
  }
  return state;
}

export function stepGame(state, dt, input = {}) {
  const events = [];
  const rawDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, ENG_MAX_DT) : 0;
  if (rawDt <= 0) return events;

  state.time += rawDt;

  if (state.mode === GAME_STATES.TITLE) {
    const cx = state.map.spawn.x + Math.sin(state.time * 0.22) * 140;
    const cy = state.map.spawn.y + Math.sin(state.time * 0.16 + 0.8) * 85;
    state.cam.x = cx - state.cam.viewW * 0.5;
    state.cam.y = cy - state.cam.viewH * 0.5;
    engClampCameraToMap(state);
    state.player.angle = Math.sin(state.time * 0.45) * 0.7 - Math.PI * 0.25;
    if (state.player.classId === 'glaive') {
      state.player.weapon.glaiveOrbitAngle += 2.6 * rawDt;
      for (let i = 0; i < state.blades.length; i++) {
        const b = state.blades[i];
        const a = state.player.weapon.glaiveOrbitAngle + (i / state.blades.length) * Math.PI * 2;
        b.x = state.player.x + Math.cos(a) * (CLASSES.glaive.orbitRadius ?? 52);
        b.y = state.player.y + Math.sin(a) * (CLASSES.glaive.orbitRadius ?? 52);
        b.angle += rawDt * 10;
      }
    }
    return events;
  }

  if (state.mode === GAME_STATES.PAUSED || state.mode === GAME_STATES.GAME_OVER) {
    engUpdateShake(state, rawDt);
    engUpdateEffects(state, rawDt * 0.35);
    return events;
  }

  const aimInfo = engUpdateAim(state, input);

  if (state.hitstop > 0) {
    state.hitstop = Math.max(0, state.hitstop - rawDt);
    engUpdateShake(state, rawDt);
    return events;
  }

  state.runTime += rawDt;

  const player = state.player;
  const classDef = CLASSES[player.classId] || CLASSES.laser;
  const w = player.weapon;

  let ix = 0;
  let iy = 0;
  if (typeof input.moveX === 'number' && Number.isFinite(input.moveX)) {
    ix = input.moveX;
  } else {
    if (input.left || input.a) ix -= 1;
    if (input.right || input.d) ix += 1;
  }
  if (typeof input.moveY === 'number' && Number.isFinite(input.moveY)) {
    iy = input.moveY;
  } else {
    if (input.up || input.w) iy -= 1;
    if (input.down || input.s) iy += 1;
  }
  const inLen = Math.hypot(ix, iy);
  if (inLen > 1) {
    ix /= inLen;
    iy /= inLen;
  }

  // Cooldown ticks
  player.dashCooldown = Math.max(0, player.dashCooldown - rawDt);
  w.specialCooldown = Math.max(0, w.specialCooldown - rawDt);
  w.swordTimer = Math.max(0, w.swordTimer - rawDt);
  w.swordActiveTimer = Math.max(0, w.swordActiveTimer - rawDt);
  w.blasterTimer = Math.max(0, w.blasterTimer - rawDt);
  w.blasterRefundEventTimer = Math.max(0, (w.blasterRefundEventTimer || 0) - rawDt);
  w.blasterRefundFlash = Math.max(0, (w.blasterRefundFlash || 0) - rawDt);
  w.mortarTimer = Math.max(0, w.mortarTimer - rawDt);
  w.teslaTimer = Math.max(0, w.teslaTimer - rawDt);
  w.mineTimer = Math.max(0, w.mineTimer - rawDt);
  w.glaiveThrowTimer = Math.max(0, w.glaiveThrowTimer - rawDt);
  w.recoil = Math.max(0, w.recoil - rawDt * 5.8);

  // Trigger Class Special (`Q` / `RMB`)
  const wantsSpecial = Boolean(input.specialPressed || input.special);
  if (wantsSpecial && w.specialCooldown <= 0 && !w.specialActive) {
    const specialFn = ENG_CLASS_SPECIAL[player.classId];
    if (specialFn) specialFn(state, aimInfo, events);
  }

  // Tick ongoing class special
  const specialTickFn = ENG_CLASS_SPECIAL_TICK[player.classId];
  if (specialTickFn) specialTickFn(state, rawDt, events);

  // Trigger universal Space Dash (Sword performs wide wall-phasing slash dash on same cooldown)
  const wantsDash = Boolean(input.dashPressed || input.dash);
  if (wantsDash && player.dashCooldown <= 0 && player.dashTimer <= 0) {
    const dx = inLen > 0.01 ? ix : Math.cos(player.angle);
    const dy = inLen > 0.01 ? iy : Math.sin(player.angle);
    player.dashDirX = dx;
    player.dashDirY = dy;
    player.dashCooldown = DASH_CONFIG.cooldown;
    player.dashMaxCooldown = DASH_CONFIG.cooldown;
    player.afterimageTimer = 0;

    if (player.classId === 'sword') {
      const sDef = CLASSES.sword;
      const duration = sDef.specialDashDuration ?? 0.19;
      const grace = sDef.specialGraceTail ?? 0.1;
      const phaseW = engSwordPhaseDashWidth(sDef);
      player.isPhaseDash = true;
      player.phaseHitIds = new Set();
      player.dashTimer = duration;
      player.dashDuration = duration;
      player.invulnTimer = Math.max(player.invulnTimer, duration + grace);
      w.swordDir = -w.swordDir;

      engSpawnBurst(state, player.x, player.y, 12, {
        color: PALETTE.swordCore,
        altColor: PALETTE.swordBlade,
        speedMin: 80,
        speedMax: 240,
        lifeMin: 0.16,
        lifeMax: 0.32,
        sizeMin: 2.0,
        sizeMax: 4.0,
        angle: Math.atan2(-dy, -dx),
        spread: 1.5,
        drag: 5.5,
        kind: 'spark',
      });
      engAddShake(state, 4.0);
      events.push({
        type: 'sword_phase_dash',
        x: player.x,
        y: player.y,
        angle: Math.atan2(dy, dx),
        dirX: dx,
        dirY: dy,
        width: phaseW,
      });
    } else {
      player.isPhaseDash = false;
      player.phaseHitIds = null;
      player.dashTimer = DASH_CONFIG.duration;
      player.dashDuration = DASH_CONFIG.duration;
      player.invulnTimer = Math.max(player.invulnTimer, DASH_CONFIG.duration + DASH_CONFIG.graceTail);

      engSpawnBurst(state, player.x, player.y, 9, {
        color: PALETTE.ivory,
        altColor: classDef.accent || PALETTE.amber,
        speedMin: 55,
        speedMax: 165,
        lifeMin: 0.14,
        lifeMax: 0.28,
        sizeMin: 2.2,
        sizeMax: 4.4,
        angle: Math.atan2(-dy, -dx),
        spread: 1.4,
        drag: 6.5,
        kind: 'dust',
      });
      engAddShake(state, 2.6);
      events.push({ type: 'player_dash', x: player.x, y: player.y, dirX: dx, dirY: dy });
    }
  }

  if (player.dashTimer > 0) {
    if (player.isPhaseDash && player.classId === 'sword') {
      engTickSwordPhaseDash(state, rawDt, events);
    } else {
      player.afterimageTimer -= rawDt;
      if (player.afterimageTimer <= 0) {
        engPushAfterimage(state, {
          x: player.x,
          y: player.y,
          angle: player.angle,
          classId: player.classId,
          life: 0.22,
          maxLife: 0.22,
        });
        player.afterimageTimer = DASH_CONFIG.afterimageInterval;
      }
      const dashStep = Math.min(rawDt, player.dashTimer);
      player.dashTimer = Math.max(0, player.dashTimer - rawDt);
      const nextDash = resolveCircleWalls(state.map, player.x + player.dashDirX * DASH_CONFIG.speed * dashStep, player.y + player.dashDirY * DASH_CONFIG.speed * dashStep, player.radius);
      player.x = engClamp(nextDash.x, player.radius, state.map.width - player.radius);
      player.y = engClamp(nextDash.y, player.radius, state.map.height - player.radius);
      player.vx = player.dashDirX * classDef.speed;
      player.vy = player.dashDirY * classDef.speed;

      if (player.dashTimer <= 0) {
        engSpawnBurst(state, player.x, player.y, 5, {
          color: PALETTE.ivory,
          altColor: PALETTE.floorDust,
          speedMin: 35,
          speedMax: 95,
          lifeMin: 0.14,
          lifeMax: 0.26,
          sizeMin: 2.0,
          sizeMax: 3.8,
          drag: 6,
          kind: 'dust',
        });
      }
    }
  } else {
    const effMoveSpeed = (player.classId === 'sword' && w.specialActive)
      ? classDef.speed * (classDef.specialSpeedMult ?? 1.35)
      : classDef.speed;
    const targetVx = ix * effMoveSpeed;
    const targetVy = iy * effMoveSpeed;
    const accelRate = inLen > 0.01 ? 18 : 22;
    const blend = 1 - Math.exp(-accelRate * rawDt);
    player.vx = engLerp(player.vx, targetVx, blend);
    player.vy = engLerp(player.vy, targetVy, blend);
    if (inLen <= 0.01 && Math.abs(player.vx) + Math.abs(player.vy) < 4) {
      player.vx = 0;
      player.vy = 0;
    }
    const nextPos = resolveCircleWalls(state.map, player.x + player.vx * rawDt, player.y + player.vy * rawDt, player.radius);
    player.x = engClamp(nextPos.x, player.radius, state.map.width - player.radius);
    player.y = engClamp(nextPos.y, player.radius, state.map.height - player.radius);
    const curSpd = Math.hypot(player.vx, player.vy);
    if (curSpd > 8) player.stepPhase += (curSpd / classDef.speed) * rawDt * 11;
  }

  if (player.hurtFlash > 0) player.hurtFlash = Math.max(0, player.hurtFlash - rawDt);
  if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - rawDt);

  if (player.classId !== 'laser') {
    w.laserHitPoints = [];
    w.laserLength = Math.max(w.laserMinLen, w.laserLength - CLASSES.laser.laserShrinkRate * rawDt);
    const widthShrink = CLASSES.laser.laserWidthShrinkRate ?? 34;
    w.laserWidth = Math.max(w.laserMinWidth, w.laserWidth - widthShrink * rawDt);
    const lr = (w.laserLength - w.laserMinLen) / Math.max(1, w.laserMaxLen - w.laserMinLen);
    const wr = (w.laserWidth - w.laserMinWidth) / Math.max(1, w.laserMaxWidth - w.laserMinWidth);
    const rr = Math.max(0, Math.min(1, 0.5 * (lr + wr)));
    w.laserCurrentDps = (w.laserMinDps ?? 120) + ((w.laserMaxDps ?? 310) - (w.laserMinDps ?? 120)) * rr;
  }
  if (player.classId !== 'cryo') {
    w.cryoFiring = false;
  }

  const primaryFn = ENG_CLASS_PRIMARY[player.classId];
  if (primaryFn) primaryFn(state, rawDt, input, events, aimInfo);
  engPurgeOrphanedMinions(state, events);

  engUpdateBlades(state, rawDt, events);
  engUpdateFireTrails(state, rawDt, events);
  engPurgeOrphanedMinions(state, events);
  engUpdateMines(state, rawDt, events);
  engUpdateTurrets(state, rawDt, events);
  engUpdateProjectiles(state, rawDt, events);
  if (state.mode === GAME_STATES.PLAYING) engUpdateLobs(state, rawDt, events);
  engPurgeOrphanedMinions(state, events);
  if (state.mode === GAME_STATES.PLAYING) engUpdateEnemies(state, rawDt, events);
  engPurgeOrphanedMinions(state, events);
  if (state.mode === GAME_STATES.PLAYING) engUpdateWaves(state, rawDt, events);
  engPurgeOrphanedMinions(state, events);
  engUpdateEffects(state, rawDt);
  engUpdateCamera(state, rawDt, aimInfo);
  engUpdateShake(state, rawDt);

  if (player.classId === 'laser') {
    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    w.laserMuzzleX = player.x + cos * (player.radius + 4);
    w.laserMuzzleY = player.y + sin * (player.radius + 4);
    w.laserTipX = w.laserMuzzleX + cos * w.laserLength;
    w.laserTipY = w.laserMuzzleY + sin * w.laserLength;
  }

  return events;
}

export function getSnapshot(state) {
  const w = state.player.weapon;
  let bladesDocked = 0;
  let bladesInStorm = 0;
  for (let i = 0; i < state.blades.length; i++) {
    const st = state.blades[i].state;
    if (st === 'orbit') bladesDocked += 1;
    else if (st === 'storm') bladesInStorm += 1;
  }
  const bladesActive = bladesDocked + bladesInStorm;
  let spawnersAlive = 0;
  let minionsAlive = 0;
  let waveEnemiesAlive = 0;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.orphaned) continue;
    if (e.isMinion) minionsAlive += 1;
    else {
      waveEnemiesAlive += 1;
      if (e.type === 'spawner') spawnersAlive += 1;
    }
  }
  const primedCount = state.player.classId === 'cryo' ? engCountCryoPrimed(state) : 0;
  const swordDef = CLASSES.sword;
  const phaseDashWidth = Number(
    (
      swordDef.radiusRange && swordDef.arcAngle
        ? 2 * swordDef.radiusRange * Math.sin(swordDef.arcAngle * 0.5)
        : (swordDef.phaseDashWidth ?? 223)
    ).toFixed(1),
  );
  const swordBuffActive = state.player.classId === 'sword' && Boolean(w.specialActive);
  const glaiveFireActive = state.player.classId === 'glaive' && Boolean(w.specialActive);

  return {
    mode: state.mode,
    seed: state.seed,
    wave: state.wave,
    waveState: state.waveState,
    waveTimer: Number(state.waveTimer.toFixed(2)),
    waveTotalEnemies: state.waveTotalEnemies,
    enemiesToSpawn: state.enemiesToSpawn,
    enemiesAlive: waveEnemiesAlive,
    enemiesRemaining: state.enemiesToSpawn + waveEnemiesAlive,
    spawnersAlive,
    minionsAlive,
    score: state.score,
    bestScore: state.bestScore,
    kills: state.kills,
    runTime: Number(state.runTime.toFixed(2)),
    classId: state.player.classId,
    player: {
      x: Math.round(state.player.x * 10) / 10,
      y: Math.round(state.player.y * 10) / 10,
      hp: Math.ceil(state.player.hp),
      maxHp: state.player.maxHp,
      angle: Number(state.player.angle.toFixed(3)),
      dashTimer: Number(state.player.dashTimer.toFixed(3)),
      dashCooldown: Number(state.player.dashCooldown.toFixed(3)),
      dashMaxCooldown: state.player.dashMaxCooldown,
      dashing: state.player.dashTimer > 0,
      phaseDashing: Boolean(state.player.isPhaseDash && state.player.dashTimer > 0),
    },
    weapon: {
      firing: w.firing,
      specialName: w.specialName,
      specialCooldown: Number(w.specialCooldown.toFixed(3)),
      specialMaxCooldown: w.specialMaxCooldown,
      specialTimer: Number((w.specialTimer || 0).toFixed(3)),
      specialActive: w.specialActive,
      swordBuffActive,
      swordBuffTimer: swordBuffActive ? Number((w.specialTimer || 0).toFixed(3)) : 0,
      swordBuffDuration: swordDef.specialDuration ?? 4.0,
      phaseDashWidth,
      glaiveFireActive,
      charge: Math.round(w.charge * 10) / 10,
      maxCharge: w.maxCharge,
      overheated: w.overheated,
      laserLength: Math.round(w.laserLength * 10) / 10,
      laserMinLen: w.laserMinLen,
      laserMaxLen: w.laserMaxLen,
      laserWidth: Math.round(w.laserWidth * 10) / 10,
      laserMinWidth: w.laserMinWidth,
      laserMaxWidth: w.laserMaxWidth,
      laserCurrentDps: Math.round((w.laserCurrentDps ?? 120) * 10) / 10,
      laserMinDps: w.laserMinDps ?? 120,
      laserMaxDps: w.laserMaxDps ?? 310,
      laserRefundFlash: Number((w.laserRefundFlash || 0).toFixed(3)),
      lastRefundX: Math.round((w.lastRefundX || 0) * 10) / 10,
      lastRefundY: Math.round((w.lastRefundY || 0) * 10) / 10,
      lastRefundAmt: w.lastRefundAmt || 0,
      swordTimer: Number(w.swordTimer.toFixed(3)),
      swordCooldown: w.swordCooldown,
      blasterTimer: Number(w.blasterTimer.toFixed(3)),
      blasterCooldown: w.blasterCooldown,
      blasterRefundFlash: Number((w.blasterRefundFlash || 0).toFixed(3)),
      lastBlasterRefundX: Math.round((w.lastBlasterRefundX || 0) * 10) / 10,
      lastBlasterRefundY: Math.round((w.lastBlasterRefundY || 0) * 10) / 10,
      lastBlasterRefundAmmo: w.lastBlasterRefundAmmo || 0,
      lastBlasterRefundCd: Number((w.lastBlasterRefundCd || 0).toFixed(3)),
      ammo: w.ammo,
      magSize: w.magSize,
      reloading: w.reloading,
      reloadTimer: Number(w.reloadTimer.toFixed(3)),
      reloadTime: w.reloadTime,
      mortarTimer: Number(w.mortarTimer.toFixed(3)),
      teslaTimer: Number(w.teslaTimer.toFixed(3)),
      primedCount,
      turretsActive: state.turrets.length,
      maxTurrets: CLASSES.engineer.maxTurrets ?? 3,
      minesActive: state.mines.length,
      maxMines: CLASSES.engineer.maxMines ?? 6,
      bladesDocked,
      bladesInStorm,
      bladesActive,
      maxBlades: CLASSES.glaive.maxBlades ?? 6,
      fireTrailsCount: state.fireTrails ? state.fireTrails.length : 0,
    },
    meta: {
      tileSize: TILE_SIZE,
      mapCols: MAP_COLS,
      mapRows: MAP_ROWS,
      wallTileId: TILE_WALL,
    },
  };
}
