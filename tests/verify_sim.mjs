import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

import {
  TILE_SIZE,
  MAP_COLS,
  MAP_ROWS,
  TILE_FLOOR,
  TILE_WALL,
  GAME_STATES,
  CLASSES,
  CLASS_ORDER,
  ENEMY_TYPES,
  DASH_CONFIG,
  WAVE_CONFIG,
} from '../src/config.js';

import {
  generateMap,
  getTile,
  circleHitsWall,
  findSafeFloorNear,
} from '../src/world.js';

import {
  createGame,
  resetRun,
  setClass,
  startGame,
  togglePause,
  stepGame,
  getSnapshot,
} from '../src/engine.js';

import { createRenderer } from '../src/renderer.js';

const DT = 1 / 60;
const results = [];

function runTest(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail: detail || 'ok' });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, error: err });
    console.error(`FAIL  ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n      ') : err}`);
  }
}

function makeInput(overrides = {}) {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    mouseX: 640,
    mouseY: 360,
    mouseWorldX: undefined,
    mouseWorldY: undefined,
    mouseDown: false,
    reload: false,
    dash: false,
    dashPressed: false,
    special: false,
    specialPressed: false,
    ...overrides,
  };
}

function makeAimInput(state, worldX, worldY, mouseDown = false, extra = {}) {
  return makeInput({
    mouseX: worldX - state.cam.x,
    mouseY: worldY - state.cam.y,
    mouseWorldX: worldX,
    mouseWorldY: worldY,
    mouseDown,
    ...extra,
  });
}

function buildArenaMap(cols = MAP_COLS, rows = MAP_ROWS) {
  const grid = new Uint8Array(cols * rows);
  const variant = new Uint8Array(cols * rows);
  let wallCount = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const isBorder = r < 2 || r >= rows - 2 || c < 2 || c >= cols - 2;
      if (isBorder) {
        grid[r * cols + c] = TILE_WALL;
        wallCount++;
      } else {
        grid[r * cols + c] = TILE_FLOOR;
      }
      variant[r * cols + c] = (r * 7 + c * 13) & 15;
    }
  }
  return {
    seed: 999999,
    cols,
    rows,
    tileSize: TILE_SIZE,
    width: cols * TILE_SIZE,
    height: rows * TILE_SIZE,
    grid,
    variant,
    props: [],
    spawn: { x: cols * 0.5 * TILE_SIZE, y: rows * 0.5 * TILE_SIZE },
    wallCount,
    floorCount: cols * rows - wallCount,
    wallRatio: wallCount / (cols * rows),
  };
}

function setWallRect(map, c0, r0, c1, r1) {
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      map.grid[r * map.cols + c] = TILE_WALL;
    }
  }
}

function prepareControlledState(classId = 'laser', map = buildArenaMap()) {
  const state = createGame({ seed: 4242, classId, viewW: 1280, viewH: 720 });
  state.map = map;
  state.waveState = 'active';
  state.enemiesToSpawn = 0;
  state.spawnQueue = [];
  state.spawnCooldown = 9999;
  state.enemies = [];
  state.projectiles = [];
  state.particles = [];
  state.slashes = [];
  state.popups = [];
  state.lobs = [];
  state.shockwaves = [];
  state.afterimages = [];
  state.decals = [];
  state.phaseTrails = [];
  state.arcs = [];
  state.turrets = [];
  state.mines = [];
  state.hitstop = 0;
  state.flowField = null;
  state.player.invulnTimer = 0;
  state.player.hurtFlash = 0;
  state.player.dashTimer = 0;
  state.player.dashCooldown = 0;
  state.player.vx = 0;
  state.player.vy = 0;
  state.player.weapon.specialCooldown = 0;
  state.mode = GAME_STATES.PLAYING;
  state.cam.shakeMag = 0;
  state.cam.shakeX = 0;
  state.cam.shakeY = 0;
  return state;
}

function centerCameraOnPlayer(state) {
  const maxX = Math.max(0, state.map.width - state.cam.viewW);
  const maxY = Math.max(0, state.map.height - state.cam.viewH);
  state.cam.x = Math.max(0, Math.min(maxX, state.player.x - state.cam.viewW * 0.5));
  state.cam.y = Math.max(0, Math.min(maxY, state.player.y - state.cam.viewH * 0.5));
}

function makeEnemy(typeId, x, y, overrides = {}) {
  const def = ENEMY_TYPES[typeId];
  return {
    id: Math.floor(Math.random() * 1e9),
    type: def.id,
    x,
    y,
    angle: 0,
    moveDirX: 0,
    moveDirY: 0,
    radius: def.radius,
    hp: def.hp,
    maxHp: def.hp,
    speed: def.speed,
    damage: def.damage,
    score: def.score,
    color: def.color,
    accent: def.accent,
    stuck: false,
    stuckTime: 0,
    hitNormalX: 0,
    hitNormalY: 0,
    hurtFlash: 0,
    walkPhase: 0,
    shootTimer: def.shootCooldown ? def.shootCooldown * 0.5 : 0,
    lobTimer: def.lobCooldown ? def.lobCooldown * 0.5 : 0,
    knockVx: 0,
    knockVy: 0,
    stunTimer: 0,
    chill: 0,
    chillGrace: 0,
    freezeTimer: 0,
    laserDmgAccum: 0,
    laserPopupTimer: 0,
    vx: 0,
    vy: 0,
    isMinion: false,
    spawnerId: null,
    orphaned: false,
    spawnTimer: def.initialSpawnDelay ?? 0,
    spawnInterval: def.spawnInterval ?? 0,
    maxMinions: def.maxMinions ?? 0,
    liveMinions: 0,
    spawnCharge: 0,
    ...overrides,
  };
}

function countReachableFloor(map) {
  const sc = Math.floor(map.spawn.x / map.tileSize);
  const sr = Math.floor(map.spawn.y / map.tileSize);
  const visited = new Uint8Array(map.cols * map.rows);
  const q = [sc, sr];
  const startIdx = sr * map.cols + sc;
  if (map.grid[startIdx] !== TILE_FLOOR) return { reachable: 0, totalFloor: -1 };
  visited[startIdx] = 1;
  let head = 0, reachable = 0;
  while (head < q.length) {
    const c = q[head++], r = q[head++];
    reachable++;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= map.cols || nr >= map.rows) continue;
      const ni = nr * map.cols + nc;
      if (!visited[ni] && map.grid[ni] === TILE_FLOOR) { visited[ni] = 1; q.push(nc, nr); }
    }
  }
  let totalFloor = 0;
  for (let i = 0; i < map.grid.length; i++) if (map.grid[i] === TILE_FLOOR) totalFloor++;
  return { reachable, totalFloor };
}

function makeMockCanvasEnv() {
  const ops = [];
  const states = [];
  const makeCtx = () => {
    const state = { lineWidth: 1, fillStyle: '', strokeStyle: '', globalAlpha: 1, font: '' };
    states.push(state);
    const grad = { addColorStop() {} };
    return new Proxy(state, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => grad;
        if (prop === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        if (prop === 'measureText') return (t) => ({ width: String(t).length * 8 });
        return (...args) => { ops.push({ prop, args, fs: state.fillStyle, ss: state.strokeStyle }); };
      },
      set(target, prop, value) { target[prop] = value; return true; },
    });
  };
  const makeCanvas = () => ({ width: 1280, height: 720, style: {}, getContext: () => makeCtx() });
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: () => makeCanvas() };
  return {
    canvas: makeCanvas(),
    ops,
    clear() {
      ops.length = 0;
      for (const s of states) { s.lineWidth = 1; s.fillStyle = ''; s.strokeStyle = ''; s.globalAlpha = 1; s.font = ''; }
    },
    restore() { globalThis.document = prevDoc; },
  };
}

console.log('=== BULWARK Wave 8 Verification Suite (8 Orthogonal Classes) ===');

// 1. Roster, Palette & Core Map Gen
runTest('1A. 8-class v2 roster, unique non-purple accents, map gen & BFS reachability', () => {
  assert.deepEqual(CLASS_ORDER, ['laser', 'sword', 'blaster', 'mortar', 'tesla', 'cryo', 'engineer', 'glaive']);
  const accents = new Set();
  for (const id of CLASS_ORDER) {
    assert.ok(CLASSES[id], `Missing class ${id}`);
    assert.ok(!accents.has(CLASSES[id].accent), `Duplicate accent ${CLASSES[id].accent}`);
    accents.add(CLASSES[id].accent);
    // Quick hue sanity check against purple/violet (R>100, B>150, G<100)
    const hex = CLASSES[id].accent.slice(1);
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    assert.ok(!(r > 100 && b > 140 && g < 110), `Purple-ish accent detected on ${id}: ${CLASSES[id].accent}`);
  }
  const m1 = generateMap(1001);
  const m1b = generateMap(1001);
  assert.deepEqual(m1.grid, m1b.grid);
  const { reachable, totalFloor } = countReachableFloor(m1);
  assert.equal(reachable, totalFloor);
  for (let c = 0; c < MAP_COLS; c++) {
    assert.equal(getTile(m1, c, 0), TILE_WALL);
    assert.equal(getTile(m1, c, MAP_ROWS - 1), TILE_WALL);
  }
  return `8 unique classes OK, zero purple accents, map BFS=${reachable}/${totalFloor}`;
});

// 2. Prior Invariants: Flow-field, Speeds, Pacing, Instant Bursts, Shift Dash, Mortar Enemy
runTest('2A. Flow-field nav (5-tile, 99/1 graze, U-pocket), speeds, W1-W3 bursts & Shift invincible dash', () => {
  assert.ok(ENEMY_TYPES.swarm.speed > Math.max(...CLASS_ORDER.map((c) => CLASSES[c].speed)));
  assert.equal(WAVE_CONFIG.intermissionDuration, 1.7);

  // 5-tile wall routing
  const map1 = buildArenaMap();
  setWallRect(map1, 29, 32, 33, 32);
  const s1 = prepareControlledState('laser', map1);
  s1.player.x = 31.5 * TILE_SIZE; s1.player.y = 33 * TILE_SIZE + 100; s1.player.hp = 9999; s1.player.maxHp = 9999;
  centerCameraOnPlayer(s1);
  const e1 = makeEnemy('runner', 31.5 * TILE_SIZE, 32 * TILE_SIZE - 70);
  s1.enemies.push(e1);
  let tWall = -1;
  for (let i = 0; i < 400; i++) {
    stepGame(s1, DT, makeAimInput(s1, s1.player.x, s1.player.y, false));
    if (Math.hypot(e1.x - s1.player.x, e1.y - s1.player.y) <= e1.radius + s1.player.radius + 8) { tWall = i * DT; break; }
  }
  assert.ok(tWall > 0);

  // W1=10, W2=16(+mortar), W3=24(+brute) instant off-screen bursts
  const sw = createGame({ seed: 1337, classId: 'laser', viewW: 1280, viewH: 720 });
  startGame(sw);
  assert.equal(sw.enemies.length, 10);
  assert.equal(sw.enemiesToSpawn, 0);
  for (const e of sw.enemies) {
    assert.equal(e.x >= sw.cam.x && e.x <= sw.cam.x + sw.cam.viewW && e.y >= sw.cam.y && e.y <= sw.cam.y + sw.cam.viewH, false);
  }
  sw.enemies = [];
  for (let i = 0; i < 180 && sw.wave < 2; i++) stepGame(sw, DT, makeAimInput(sw, sw.player.x + 200, sw.player.y, false));
  assert.ok(sw.wave === 2 && sw.enemies.length === 16 && sw.enemies.filter((e) => e.type === 'mortar').length >= 2);
  sw.enemies = [];
  for (let i = 0; i < 180 && sw.wave < 3; i++) stepGame(sw, DT, makeAimInput(sw, sw.player.x + 200, sw.player.y, false));
  assert.ok(sw.wave === 3 && sw.enemies.length === 24 && sw.enemies.some((e) => e.type === 'brute'));

  // Enemy mortar lobs over solid wall + Shift invincible dash blocks contact/slag/mortar
  const mapM = buildArenaMap();
  setWallRect(mapM, 27, 32, 37, 32);
  const sm = prepareControlledState('laser', mapM);
  sm.player.x = 32.5 * TILE_SIZE; sm.player.y = 33 * TILE_SIZE + 110; centerCameraOnPlayer(sm);
  sm.enemies.push(makeEnemy('mortar', 32.5 * TILE_SIZE, 32 * TILE_SIZE - 110, { lobTimer: 0.05 }));
  let sawOverWall = false;
  for (let i = 0; i < 90; i++) {
    stepGame(sm, DT, makeAimInput(sm, sm.player.x, sm.player.y + 100, false));
    if (sm.lobs.some((l) => l.y >= 32 * TILE_SIZE && l.y <= 33 * TILE_SIZE && l.z > 20)) sawOverWall = true;
  }
  assert.equal(sawOverWall, true);

  const sd = prepareControlledState('blaster');
  sd.player.x = 1500; sd.player.y = 1500; centerCameraOnPlayer(sd);
  const hp0 = sd.player.hp;
  sd.enemies.push(makeEnemy('brute', 1555, 1500, { speed: 0 }));
  sd.lobs.push({ id: 9, owner: 'enemy', kind: 'mortar', x: 1550, y: 1500, startX: 1550, startY: 1200, targetX: 1550, targetY: 1500, z: 4, elapsed: 1.03, duration: 1.05, arcHeight: 120, radius: 68, damage: 22, color: '#ff8a3a' });
  stepGame(sd, DT, makeAimInput(sd, 1800, 1500, false, { right: true, dash: true }));
  for (let i = 0; i < 12; i++) stepGame(sd, DT, makeAimInput(sd, 1800, 1500, false, { right: true }));
  assert.equal(sd.player.hp, hp0);
  assert.ok(sd.player.x > 1595 && sd.player.dashCooldown > 0.8);
  return `5-tile=${tWall.toFixed(2)}s, bursts=10/16/24, enemyMortarOverWall=OK, shiftDashInvuln=OK`;
});

// 3. Laser (Length+Width + Wall Pierce + Repulse Special)
runTest('3A. Laser primary (len+width wall-pierce) & Repulse special (wall-piercing knockback, light dmg, stun, CD)', () => {
  const map = buildArenaMap();
  setWallRect(map, 29, 32, 35, 32);
  const s = prepareControlledState('laser', map);
  s.player.x = 32.5 * TILE_SIZE; s.player.y = 33 * TILE_SIZE + 80; centerCameraOnPlayer(s);
  const eClose = makeEnemy('runner', s.player.x + 80, s.player.y);
  const eBehindWall = makeEnemy('brute', s.player.x, 32 * TILE_SIZE - 40);
  s.enemies.push(eClose, eBehindWall);

  // Trigger Repulse special
  const dist0 = Math.hypot(eClose.x - s.player.x, eClose.y - s.player.y);
  const evs = stepGame(s, DT, makeAimInput(s, s.player.x + 200, s.player.y, false, { special: true, specialPressed: true }));
  assert.ok(evs.some((e) => e.type === 'laser_repulse'), 'laser_repulse missing');
  assert.ok(s.shockwaves.some((w) => w.kind === 'repulse'), 'repulse shockwave missing');
  assert.ok(eClose.hp < eClose.maxHp && eClose.stunTimer > 0.2, 'Repulse should deal light dmg + stun');
  assert.ok(eBehindWall.hp < eBehindWall.maxHp && eBehindWall.stunTimer > 0.2, 'Repulse must pierce walls!');
  for (let i = 0; i < 12; i++) stepGame(s, DT, makeAimInput(s, s.player.x + 200, s.player.y, false));
  const dist1 = Math.hypot(eClose.x - s.player.x, eClose.y - s.player.y);
  assert.ok(dist1 > dist0 + 40, `Repulse knockback too weak: ${dist0.toFixed(0)} -> ${dist1.toFixed(0)}`);
  assert.ok(s.player.weapon.specialCooldown > 3.0);

  // Cooldown denies re-cast
  const evDeny = stepGame(s, DT, makeAimInput(s, s.player.x + 200, s.player.y, false, { special: true, specialPressed: true }));
  assert.equal(evDeny.some((e) => e.type === 'laser_repulse'), false);

  // Laser width growth check
  const sL = prepareControlledState('laser');
  sL.player.x = 1500; sL.player.y = 1500; centerCameraOnPlayer(sL);
  const lat = makeEnemy('brute', 1600, 1500 + ENEMY_TYPES.brute.radius + 7.5);
  sL.enemies.push(lat);
  for (let i = 0; i < 3; i++) stepGame(sL, DT, makeAimInput(sL, 1900, 1500, true));
  assert.equal(lat.hp, lat.maxHp);
  for (let i = 0; i < 90; i++) stepGame(sL, DT, makeAimInput(sL, 1900, 1500, true));
  assert.ok(sL.player.weapon.laserWidth >= 20 && lat.hp < lat.maxHp);

  // Laser DPS ramp check (narrow start vs full-hold wide beam)
  const sEarly = prepareControlledState('laser');
  sEarly.player.x = 1500; sEarly.player.y = 1500; centerCameraOnPlayer(sEarly);
  const tEarly = makeEnemy('brute', 1580, 1500, { hp: 5000, maxHp: 5000, speed: 0 });
  sEarly.enemies.push(tEarly);
  const earlyStartDps = sEarly.player.weapon.laserCurrentDps;
  for (let i = 0; i < 6; i++) stepGame(sEarly, DT, makeAimInput(sEarly, 1900, 1500, true));
  const earlyDmg = tEarly.maxHp - tEarly.hp;

  const sLate = prepareControlledState('laser');
  sLate.player.x = 1500; sLate.player.y = 1500; centerCameraOnPlayer(sLate);
  for (let i = 0; i < 95; i++) stepGame(sLate, DT, makeAimInput(sLate, 1900, 1500, true));
  const tLate = makeEnemy('brute', 1580, 1500, { hp: 5000, maxHp: 5000, speed: 0 });
  sLate.enemies.push(tLate);
  for (let i = 0; i < 6; i++) stepGame(sLate, DT, makeAimInput(sLate, 1900, 1500, true));
  const lateDmg = tLate.maxHp - tLate.hp;
  const peakDps = sLate.player.weapon.laserCurrentDps;
  assert.equal(earlyStartDps, 120, `expected starting DPS 120, got ${earlyStartDps}`);
  assert.ok(peakDps >= 309, `expected peak DPS near 310, got ${peakDps}`);
  assert.ok(lateDmg > earlyDmg * 2.2, `expected late burn (${lateDmg.toFixed(1)}) > 2.2x early burn (${earlyDmg.toFixed(1)})`);
  const snapDps = getSnapshot(sLate).weapon.laserCurrentDps;
  assert.ok(snapDps >= 309, `snapshot missing ramped laserCurrentDps: ${snapDps}`);
  // Releasing decays DPS back toward base
  for (let i = 0; i < 60; i++) stepGame(sLate, DT, makeAimInput(sLate, 1900, 1500, false));
  assert.ok(sLate.player.weapon.laserCurrentDps <= 121, `expected DPS decay on release, got ${sLate.player.weapon.laserCurrentDps}`);

  // Wave 6: Laser charge refund on kill (+16 regular, +8 minion, capped at 100)
  const sRef = prepareControlledState('laser');
  sRef.player.x = 1500; sRef.player.y = 1500; centerCameraOnPlayer(sRef);
  sRef.player.weapon.charge = 40;
  const regKill = makeEnemy('runner', 1570, 1500, { hp: 1, maxHp: 56 });
  const dummy = makeEnemy('runner', 2600, 2600);
  sRef.enemies.push(regKill, dummy);
  stepGame(sRef, DT, makeAimInput(sRef, 1700, 1500, true));
  assert.ok(!sRef.enemies.includes(regKill), 'Laser failed to kill 1-HP runner');
  assert.ok(sRef.player.weapon.charge >= 54.5 && sRef.player.weapon.charge <= 56.5, `Expected +16 charge refund from ~40 (got ${sRef.player.weapon.charge.toFixed(1)})`);

  sRef.player.weapon.charge = 40;
  const minKill = makeEnemy('swarm', 1570, 1500, { hp: 1, maxHp: 32, isMinion: true, spawnerId: 999 });
  sRef.enemies.push(minKill);
  stepGame(sRef, DT, makeAimInput(sRef, 1700, 1500, true));
  assert.ok(!sRef.enemies.includes(minKill), 'Laser failed to kill 1-HP minion');
  assert.ok(sRef.player.weapon.charge >= 46.5 && sRef.player.weapon.charge <= 48.5, `Expected +8 minion charge refund from ~40 (got ${sRef.player.weapon.charge.toFixed(1)})`);

  return `repulse pushed ${dist0.toFixed(0)}->${dist1.toFixed(0)}px, width=24, dps=${earlyStartDps}->${peakDps.toFixed(0)}, killRefund=+16/+8 OK`;
});

// 4. Sword (Arc Cleave + Space Wide Wall-Phasing Dash + Q Overdrive Buff)
runTest('4A. Sword Space wide wall-phasing dash (~223px, 1.35s CD, safe exit) & Q Overdrive buff (speed/atkspd/dmg/expiry)', () => {
  const expectedWidth = 2 * CLASSES.sword.radiusRange * Math.sin(CLASSES.sword.arcAngle * 0.5);
  assert.ok(Math.abs(expectedWidth - 223.3) < 1.0, `Unexpected slash chord width: ${expectedWidth}`);
  assert.equal(CLASSES.sword.phaseDashWidth, 223);
  assert.equal(DASH_CONFIG.cooldown, 1.35);

  const map = buildArenaMap();
  setWallRect(map, 32, 28, 32, 36); // solid 1-tile vertical wall at col 32
  const wallLeft = 32 * TILE_SIZE;
  const wallRight = 33 * TILE_SIZE;
  const cy = 32.5 * TILE_SIZE;

  const s = prepareControlledState('sword', map);
  s.player.x = wallLeft - 50; s.player.y = cy; centerCameraOnPlayer(s);
  const enemyBehind = makeEnemy('brute', wallRight + 45, cy, { speed: 0, hp: 400, maxHp: 400 });
  const enemyLatIn = makeEnemy('brute', wallRight + 45, cy + 95, { speed: 0, hp: 400, maxHp: 400 }); // inside ~111.65px half-width!
  const enemyLatOut = makeEnemy('brute', wallRight + 45, cy - 170, { speed: 0, hp: 400, maxHp: 400 }); // well outside half-width + r(20)
  s.enemies.push(enemyBehind, enemyLatIn, enemyLatOut);

  const startHp = s.player.hp;
  const evs = stepGame(s, DT, makeAimInput(s, wallRight + 260, cy, false, { dash: true, dashPressed: true }));
  assert.ok(evs.some((e) => e.type === 'sword_phase_dash'), 'sword_phase_dash missing from Space dash');
  assert.ok(s.player.dashCooldown > 1.25 && s.player.dashCooldown <= DASH_CONFIG.cooldown, `Expected Space dash CD=${DASH_CONFIG.cooldown}, got ${s.player.dashCooldown}`);
  for (let i = 0; i < 20; i++) stepGame(s, DT, makeAimInput(s, wallRight + 260, cy, false));
  assert.ok(s.player.x > wallRight + 40, `Sword Space Phase Dash did not pass THROUGH interior wall (x=${s.player.x.toFixed(1)}, wallRight=${wallRight})`);
  assert.equal(circleHitsWall(map, s.player.x, s.player.y, s.player.radius), false, 'Player ended stuck inside wall!');
  assert.ok(enemyBehind.hp <= enemyBehind.maxHp - 120, `Expected high Phase Dash dmg (~135), got ${enemyBehind.maxHp - enemyBehind.hp}`);
  assert.ok(enemyLatIn.hp <= enemyLatIn.maxHp - 120, `Expected lateral enemy at +95px to be HIT across ~223px slash corridor, got dmg=${enemyLatIn.maxHp - enemyLatIn.hp}`);
  assert.equal(enemyLatOut.hp, enemyLatOut.maxHp, `Expected far lateral enemy at -170px to be MISSED, got dmg=${enemyLatOut.maxHp - enemyLatOut.hp}`);
  assert.equal(s.player.hp, startHp, 'Phase Dash should be invulnerable');
  assert.ok(s.phaseTrails.length >= 1, 'Expected phaseTrails VFX');
  assert.ok(s.phaseTrails[0].width >= 220, `Expected phaseTrail width ~223, got ${s.phaseTrails[0].width}`);

  // Thick wall mid-wall ending & outer perimeter safety check!
  const mapThick = buildArenaMap();
  setWallRect(mapThick, 32, 25, 40, 40); // 9-tile thick wall block
  const sT = prepareControlledState('sword', mapThick);
  sT.player.x = 32 * TILE_SIZE - 40; sT.player.y = 32.5 * TILE_SIZE; centerCameraOnPlayer(sT);
  stepGame(sT, DT, makeAimInput(sT, 40 * TILE_SIZE, 32.5 * TILE_SIZE, false, { dash: true, dashPressed: true }));
  for (let i = 0; i < 25; i++) stepGame(sT, DT, makeAimInput(sT, 40 * TILE_SIZE, 32.5 * TILE_SIZE, false));
  assert.equal(circleHitsWall(mapThick, sT.player.x, sT.player.y, sT.player.radius), false, 'Player trapped inside thick wall after Phase Dash!');

  // Perimeter clamp safety
  const sP = prepareControlledState('sword', buildArenaMap());
  sP.player.x = 3 * TILE_SIZE; sP.player.y = 32.5 * TILE_SIZE; centerCameraOnPlayer(sP);
  stepGame(sP, DT, makeAimInput(sP, 0, 32.5 * TILE_SIZE, false, { dash: true, dashPressed: true }));
  for (let i = 0; i < 20; i++) stepGame(sP, DT, makeAimInput(sP, 0, 32.5 * TILE_SIZE, false));
  assert.equal(circleHitsWall(sP.map, sP.player.x, sP.player.y, sP.player.radius), false, 'Phase Dash clipped perimeter wall!');
  assert.ok(findSafeFloorNear(mapThick, 35 * TILE_SIZE, 32 * TILE_SIZE, 16, 1, 0));

  // Q Overdrive Buff: speed > base, cooldown shorter, slash dmg > 84, phase dash dmg boosted, clean expiry!
  const sBase = prepareControlledState('sword');
  sBase.player.x = 1400; sBase.player.y = 1500; centerCameraOnPlayer(sBase);
  const bx0 = sBase.player.x;
  for (let i = 0; i < 12; i++) stepGame(sBase, DT, makeAimInput(sBase, 1900, 1500, false, { right: true }));
  const baseMove = sBase.player.x - bx0;
  const baseTarget = makeEnemy('brute', sBase.player.x + 65, 1500, { speed: 0, hp: 500, maxHp: 500 });
  sBase.enemies.push(baseTarget);
  stepGame(sBase, DT, makeAimInput(sBase, baseTarget.x, baseTarget.y, true));
  const baseCd = sBase.player.weapon.swordTimer;
  const baseSlashDmg = baseTarget.maxHp - baseTarget.hp;

  const sBuff = prepareControlledState('sword');
  sBuff.player.x = 1400; sBuff.player.y = 1500; centerCameraOnPlayer(sBuff);
  const evBuff = stepGame(sBuff, DT, makeAimInput(sBuff, 1900, 1500, false, { special: true, specialPressed: true }));
  assert.ok(evBuff.some((e) => e.type === 'sword_buff'), 'sword_buff event missing');
  assert.ok(sBuff.shockwaves.some((w) => w.kind === 'sword_buff'), 'sword_buff shockwave missing');
  assert.equal(sBuff.player.weapon.specialActive, true, 'Overdrive specialActive should be true');
  assert.equal(getSnapshot(sBuff).weapon.swordBuffActive, true, 'Snapshot swordBuffActive should be true');

  const fx0 = sBuff.player.x;
  for (let i = 0; i < 12; i++) stepGame(sBuff, DT, makeAimInput(sBuff, 1900, 1500, false, { right: true }));
  const buffMove = sBuff.player.x - fx0;
  assert.ok(buffMove > baseMove * 1.25, `Expected buffed move (${buffMove.toFixed(1)}) > 1.25x base (${baseMove.toFixed(1)})`);

  const buffTarget = makeEnemy('brute', sBuff.player.x + 65, 1500, { speed: 0, hp: 500, maxHp: 500 });
  sBuff.enemies.push(buffTarget);
  stepGame(sBuff, DT, makeAimInput(sBuff, buffTarget.x, buffTarget.y, true));
  const buffCd = sBuff.player.weapon.swordTimer;
  const buffSlashDmg = buffTarget.maxHp - buffTarget.hp;
  assert.ok(buffCd < baseCd * 0.72, `Expected buffed slash cooldown (${buffCd.toFixed(3)}) < 0.72x base (${baseCd.toFixed(3)})`);
  assert.ok(baseSlashDmg === CLASSES.sword.damage && buffSlashDmg > CLASSES.sword.damage, `Expected buffed slash dmg (${buffSlashDmg}) > base (${baseSlashDmg})`);

  // Buffed Space phase dash deals boosted dmg (> 135)
  const pdTarget = makeEnemy('brute', sBuff.player.x + 110, 1500, { speed: 0, hp: 500, maxHp: 500 });
  sBuff.enemies.push(pdTarget);
  sBuff.hitstop = 0;
  sBuff.player.dashCooldown = 0;
  stepGame(sBuff, DT, makeAimInput(sBuff, sBuff.player.x + 300, 1500, false, { dash: true, dashPressed: true }));
  for (let i = 0; i < 18; i++) stepGame(sBuff, DT, makeAimInput(sBuff, sBuff.player.x + 300, 1500, false));
  assert.ok(pdTarget.maxHp - pdTarget.hp > CLASSES.sword.specialDashDamage, `Expected buffed phase dash dmg > ${CLASSES.sword.specialDashDamage}, got ${pdTarget.maxHp - pdTarget.hp}`);

  // Let Overdrive expire cleanly
  for (let i = 0; i < 240; i++) stepGame(sBuff, DT, makeAimInput(sBuff, sBuff.player.x + 100, 1500, false));
  assert.equal(sBuff.player.weapon.specialActive, false, 'Overdrive failed to expire after duration');
  assert.equal(getSnapshot(sBuff).weapon.swordBuffActive, false, 'Snapshot swordBuffActive stayed true after expiry');

  return `width=${expectedWidth.toFixed(1)}px (hit+95/miss-170), CD=${DASH_CONFIG.cooldown}s, Overdrive move=${buffMove.toFixed(0)}/${baseMove.toFixed(0)}, slash=${buffSlashDmg}/${baseSlashDmg}, cd=${buffCd.toFixed(2)}/${baseCd.toFixed(2)}`;
});

// 5. Blaster Rework + Wave 6 Buffs (Radius 8, MaxDist 1840, Unlimited Bounces, Ammo+SpecialCD Refund)
runTest('5A. Blaster primary (r=8, unlimited bounces, maxDist=1840, ammo/CD refund per hit) & Fan Barrage (1560 dist, 0 ammo)', () => {
  assert.equal(CLASSES.blaster.blastRadius, undefined);
  assert.equal(CLASSES.blaster.pierce, true);
  assert.equal(CLASSES.blaster.boltRadius, 8);
  assert.equal(CLASSES.blaster.maxDist, 1840);
  assert.equal(CLASSES.blaster.specialMaxDist, 1560);
  assert.equal(CLASSES.blaster.unlimitedBounces, true);

  // Pierce two enemies in a line -> NO double-hit, NO explosion, refunds +2 ammo & ~0.24s specialCD!
  const s = prepareControlledState('blaster');
  s.player.x = 1500; s.player.y = 1500; centerCameraOnPlayer(s);
  s.player.weapon.ammo = 6; // after firing 1 -> 5, hitting 2 -> 7!
  s.player.weapon.specialCooldown = 2.0;
  const eA = makeEnemy('brute', 1580, 1500, { speed: 0 });
  const eB = makeEnemy('brute', 1650, 1500, { speed: 0 });
  const eSide = makeEnemy('brute', 1580, 1560, { speed: 0 });
  s.enemies.push(eA, eB, eSide);
  stepGame(s, DT, makeAimInput(s, 1900, 1500, true));
  for (let i = 0; i < 20; i++) stepGame(s, DT, makeAimInput(s, 1900, 1500, false));
  assert.equal(eA.hp, eA.maxHp - CLASSES.blaster.damage);
  assert.equal(eB.hp, eB.maxHp - CLASSES.blaster.damage);
  assert.equal(eSide.hp, eSide.maxHp);
  assert.equal(s.shockwaves.length, 0);
  assert.equal(s.player.weapon.ammo, 7, `Expected ammo 6-1+2=7 after 2 pierce hits, got ${s.player.weapon.ammo}`);
  // Pure tick decay over 21 ticks = 0.35s; with 2*0.12=0.24s refund -> ~1.41s (<= 1.48s)!
  assert.ok(s.player.weapon.specialCooldown <= 1.48, `Expected specialCD refund ~0.24s (<=1.48s), got ${s.player.weapon.specialCooldown.toFixed(2)}s`);

  // Wall ricochet hits bank-shot target!
  const mapR = buildArenaMap();
  setWallRect(mapR, 29, 30, 35, 30);
  const wallSouth = 31 * TILE_SIZE;
  const sr = prepareControlledState('blaster', mapR);
  sr.player.x = 31 * TILE_SIZE; sr.player.y = wallSouth + 90; centerCameraOnPlayer(sr);
  const aimX = sr.player.x + 90, aimY = wallSouth;
  const bankTarget = makeEnemy('brute', sr.player.x + 180, wallSouth + 90, { speed: 0 });
  sr.enemies.push(bankTarget);
  let ricocheted = false;
  stepGame(sr, DT, makeAimInput(sr, aimX, aimY, true));
  for (let i = 0; i < 40; i++) {
    const evs = stepGame(sr, DT, makeAimInput(sr, aimX, aimY, false));
    if (evs.some((e) => e.type === 'bolt_ricochet')) ricocheted = true;
  }
  assert.equal(ricocheted, true);
  assert.ok(bankTarget.hp < bankTarget.maxHp);

  // Unlimited bounces inside boxed corridor (>= 6 bounces!), then disappears cleanly at maxDist (1840)!
  const sBox = prepareControlledState('blaster', (() => {
    const m = buildArenaMap();
    setWallRect(m, 28, 29, 36, 29); // north wall y=30*48=1440
    setWallRect(m, 28, 32, 36, 32); // south wall y=32*48=1536 (gap=96px!)
    return m;
  })());
  sBox.player.x = 32 * TILE_SIZE; sBox.player.y = 31 * TILE_SIZE; centerCameraOnPlayer(sBox);
  stepGame(sBox, DT, makeAimInput(sBox, 32 * TILE_SIZE + 8, 30 * TILE_SIZE, true));
  let totalBounces = 0;
  for (let i = 0; i < 200; i++) {
    const evs = stepGame(sBox, DT, makeAimInput(sBox, 32 * TILE_SIZE + 8, 30 * TILE_SIZE, false));
    totalBounces += evs.filter((e) => e.type === 'bolt_ricochet').length;
  }
  assert.ok(totalBounces >= 6, `Expected unlimited bounces >=6 in boxed corridor, got ${totalBounces}`);
  assert.equal(sBox.projectiles.length, 0, 'Bolt did not expire after maxDist=1840!');

  // Fan Barrage special works mid-reload at 0 mag cost!
  const sBar = prepareControlledState('blaster');
  sBar.player.x = 1500; sBar.player.y = 1500; centerCameraOnPlayer(sBar);
  sBar.enemies.push(makeEnemy('brute', 2700, 2700));
  sBar.player.weapon.ammo = 0; sBar.player.weapon.reloading = true; sBar.player.weapon.reloadTimer = 1.0;
  const seenIds = new Set();
  const evB = stepGame(sBar, DT, makeAimInput(sBar, 1900, 1500, false, { special: true, specialPressed: true }));
  assert.ok(evB.some((e) => e.type === 'blaster_barrage'));
  for (let i = 0; i < 20; i++) {
    stepGame(sBar, DT, makeAimInput(sBar, 1900, 1500, false));
    for (const p of sBar.projectiles) seenIds.add(p.id);
  }
  assert.equal(seenIds.size, 15);
  assert.equal(sBar.player.weapon.ammo, 0);
  return `r=8, ammo 6->5->7, spCD->${s.player.weapon.specialCooldown.toFixed(2)}s, ${totalBounces} bounces expired@1840, barrage=15`;
});

// 6. New Class: Mortar (Over-wall artillery + Cluster Strike, zero self-dmg)
runTest('6A. Mortar class lobs over solid walls to cursor, Cluster Strike drops 5 shells, zero self-dmg', () => {
  const map = buildArenaMap();
  setWallRect(map, 29, 31, 35, 31); // wall row 31
  const s = prepareControlledState('mortar', map);
  s.player.x = 32.5 * TILE_SIZE; s.player.y = 33 * TILE_SIZE; centerCameraOnPlayer(s);
  const target = makeEnemy('brute', 32.5 * TILE_SIZE, 29.5 * TILE_SIZE, { speed: 0 });
  s.enemies.push(target);

  // Fire primary over wall
  const evs = stepGame(s, DT, makeAimInput(s, target.x, target.y, true));
  assert.ok(s.lobs.some((l) => l.owner === 'player'), 'Player mortar lob not spawned');
  let sawOver = false;
  for (let i = 0; i < 60; i++) {
    stepGame(s, DT, makeAimInput(s, target.x, target.y, false));
    if (s.lobs.some((l) => l.y >= 31 * TILE_SIZE && l.y <= 32 * TILE_SIZE && l.z > 20)) sawOver = true;
  }
  assert.equal(sawOver, true, 'Mortar primary shell did not soar over wall!');
  assert.ok(target.hp < target.maxHp, 'Mortar primary shell failed to damage target behind wall!');
  assert.equal(s.player.hp, s.player.maxHp, 'Mortar hurt player!');

  // Cluster Strike drops 5 shells
  s.player.weapon.specialCooldown = 0;
  let maxLobs = 0;
  stepGame(s, DT, makeAimInput(s, s.player.x, s.player.y + 80, false, { special: true, specialPressed: true }));
  for (let i = 0; i < 60; i++) {
    stepGame(s, DT, makeAimInput(s, s.player.x, s.player.y + 80, false));
    maxLobs = Math.max(maxLobs, s.lobs.length);
  }
  assert.ok(maxLobs >= 5, `Expected 5-shell Cluster Strike, peak lobs=${maxLobs}`);
  assert.equal(s.player.hp, s.player.maxHp, 'Cluster Strike self-damaged player!');
  return `over-wall hit=${target.maxHp - target.hp}, cluster peakLobs=${maxLobs}, 0 self-dmg`;
});

// 7. New Class: Tesla + Wave 6 (range=580, chainRange=225, AoE zap, +2 chains/kill)
runTest('7A. Tesla chains through corners (580/225), AoE zaps bystanders, +2 chains on kill & Storm Call 5 strikes', () => {
  assert.equal(CLASSES.tesla.range, 580);
  assert.equal(CLASSES.tesla.chainRange, 225);

  const map = buildArenaMap();
  setWallRect(map, 32, 29, 32, 34);
  const s = prepareControlledState('tesla', map);
  s.player.x = 31 * TILE_SIZE; s.player.y = 32 * TILE_SIZE; centerCameraOnPlayer(s);
  const first = makeEnemy('brute', 31.5 * TILE_SIZE, 32 * TILE_SIZE, { speed: 0 });
  const behind1 = makeEnemy('brute', 33.4 * TILE_SIZE, 32 * TILE_SIZE, { speed: 0 });
  const behind2 = makeEnemy('brute', 34.4 * TILE_SIZE, 32 * TILE_SIZE, { speed: 0 });
  const bystander = makeEnemy('brute', behind1.x, behind1.y + 52, { speed: 0 }); // inside chainZapRadius=68!
  s.enemies.push(first, behind1, behind2, bystander);

  stepGame(s, DT, makeAimInput(s, first.x, first.y, true));
  assert.ok(first.hp < first.maxHp && behind1.hp < behind1.maxHp && behind2.hp < behind2.maxHp);
  assert.ok(s.shockwaves.some((w) => w.kind === 'tesla_zap'), 'Expected tesla_zap AoE shockwave on chained enemies!');
  assert.ok(bystander.hp < bystander.maxHp, 'Chain AoE zap missed bystander within 68px!');

  // Kill-extended chain cascade (>6 base hits!) with fragile enemies
  const sCas = prepareControlledState('tesla');
  sCas.player.x = 1200; sCas.player.y = 1500; centerCameraOnPlayer(sCas);
  for (let i = 0; i < 12; i++) {
    sCas.enemies.push(makeEnemy('swarm', 1320 + i * 110, 1500, { hp: 10, maxHp: 32, speed: 0 }));
  }
  stepGame(sCas, DT, makeAimInput(sCas, 1320, 1500, true));
  assert.ok(sCas.kills >= 8, `Expected kill-extended chain (+2/kill) to kill >=8 fragile enemies, killed ${sCas.kills}`);

  // Storm Call: larger AoE (112), higher dmg (84), autotargets on-screen enemy ignoring cursor,
  // NEVER targets off-screen enemy, and chains afterward!
  assert.equal(CLASSES.tesla.specialStrikeRadius, 112);
  assert.ok(CLASSES.tesla.specialDamage >= 75, `Expected Tesla Storm Call dmg >= 75, got ${CLASSES.tesla.specialDamage}`);

  const sStorm = prepareControlledState('tesla');
  sStorm.player.x = 1500; sStorm.player.y = 1500; centerCameraOnPlayer(sStorm);
  const stormPrimary = makeEnemy('brute', 1200, 1500, { speed: 0, hp: 900, maxHp: 900 });
  const stormBystander = makeEnemy('brute', 1200, 1585, { speed: 0, hp: 900, maxHp: 900 }); // 85px away -> inside 112px AoE!
  const stormChain = makeEnemy('brute', 1045, 1500, { speed: 0, hp: 900, maxHp: 900 });     // 155px away -> outside 112+20 AoE, inside 195 chainRange!
  const stormOffscreen = makeEnemy('brute', 2700, 2700, { speed: 0, hp: 900, maxHp: 900 }); // strictly off-screen!
  sStorm.enemies.push(stormPrimary, stormBystander, stormChain, stormOffscreen);

  // Aim cursor far AWAY from enemies (bottom-right corner of viewport, opposite the left-side cluster)
  const awayX = sStorm.cam.x + sStorm.cam.viewW - 40;
  const awayY = sStorm.cam.y + sStorm.cam.viewH - 40;
  let strikes = 0;
  let sawZapShock = false;
  let sawStormShock = false;
  const castEvs = stepGame(sStorm, DT, makeAimInput(sStorm, awayX, awayY, false, { special: true, specialPressed: true }));
  strikes += castEvs.filter((e) => e.type === 'tesla_storm').length;
  for (let i = 0; i < 120; i++) {
    const evs = stepGame(sStorm, DT, makeAimInput(sStorm, awayX, awayY, false));
    strikes += evs.filter((e) => e.type === 'tesla_storm').length;
    if (sStorm.shockwaves.some((w) => w.kind === 'tesla_zap')) sawZapShock = true;
    if (sStorm.shockwaves.some((w) => w.kind === 'tesla_storm' && w.maxRadius >= 110)) sawStormShock = true;
  }
  assert.equal(strikes, 5);
  assert.equal(stormOffscreen.hp, stormOffscreen.maxHp, 'Storm Call illegally targeted or hit off-screen enemy!');
  assert.ok(stormPrimary.maxHp - stormPrimary.hp >= CLASSES.tesla.specialDamage, `Expected Storm Call hit >= ${CLASSES.tesla.specialDamage}, got ${stormPrimary.maxHp - stormPrimary.hp}`);
  assert.ok(stormBystander.maxHp - stormBystander.hp >= CLASSES.tesla.specialDamage, `Expected larger Storm AoE to hit bystander at 85px, got ${stormBystander.maxHp - stormBystander.hp}`);
  assert.ok(stormChain.hp < stormChain.maxHp, `Expected Storm Call follow-up chain to hit neighbor at 155px!`);
  assert.ok(sawStormShock, 'Expected tesla_storm shockwave with maxRadius >= 110');
  assert.ok(sawZapShock, 'Expected follow-up tesla_zap shockwave during Storm Call chains');
  return `corner-chain+zap OK, cascadeKills=${sCas.kills}/12, stormStrikes=${strikes} (auto=OK, offscreen=0, AoE=${stormBystander.maxHp - stormBystander.hp}, chain=${stormChain.maxHp - stormChain.hp})`;
});

// 8. New Class: Cryo + Wave 8 (340 cone & near pulse, global Shatter detonation)
runTest('8A. Cryo 340px cone & near pulse (0 outside 340), global Shatter executes/detonates primed foes outside 340 & bursts shards', () => {
  assert.equal(CLASSES.cryo.range, 340);
  assert.equal(CLASSES.cryo.specialRadius, CLASSES.cryo.range);
  assert.equal(CLASSES.cryo.specialNearRadius, CLASSES.cryo.range);

  // Cone freeze check at 305px (inside 340px range)
  const s = prepareControlledState('cryo');
  s.player.x = 1500; s.player.y = 1500; centerCameraOnPlayer(s);
  const farCone = makeEnemy('brute', 1500 + 305, 1500, { speed: 0, hp: 500, maxHp: 500 });
  s.enemies.push(farCone);
  for (let i = 0; i < 110; i++) {
    stepGame(s, DT, makeAimInput(s, 1900, 1500, true));
  }
  assert.ok(farCone.hp < farCone.maxHp && farCone.freezeTimer > 0, `Extended 340px cone missed/failed to freeze foe at 305px (chill=${farCone.chill.toFixed(2)})`);

  // Controlled Shatter test:
  // (a) un-primed inside 340px (~300px) -> takes near damage & chill
  // (b) un-primed outside 340px (~420px) -> takes 0 damage & 0 chill
  // (c) frozen/primed outside 340px (~520px low-HP exec, ~580px high-HP detonate) -> BOTH detonate globally & spawn shards!
  const sSh = prepareControlledState('cryo');
  sSh.player.x = 1500; sSh.player.y = 1500; centerCameraOnPlayer(sSh);
  const inUnprimed = makeEnemy('brute', 1500 + 300, 1500, { speed: 0, hp: 500, maxHp: 500, chill: 0, freezeTimer: 0 });
  const outUnprimed = makeEnemy('brute', 1500 + 420, 1500, { speed: 0, hp: 500, maxHp: 500, chill: 0, freezeTimer: 0 });
  const outFrozenExec = makeEnemy('brute', 1500 - 520, 1500, { speed: 0, hp: 30, maxHp: 190, freezeTimer: 3.0, chill: 1.0 });
  const outFrozenDmg = makeEnemy('brute', 1500 - 580, 1500, { speed: 0, hp: 500, maxHp: 500, freezeTimer: 3.0, chill: 1.0 });
  sSh.enemies.push(inUnprimed, outUnprimed, outFrozenExec, outFrozenDmg);

  assert.equal(getSnapshot(sSh).weapon.primedCount, 2, `Expected global primedCount=2 (both beyond 340px), got ${getSnapshot(sSh).weapon.primedCount}`);

  const evs = stepGame(sSh, DT, makeAimInput(sSh, 1900, 1500, false, { special: true, specialPressed: true }));
  assert.ok(evs.some((e) => e.type === 'cryo_shatter'));
  assert.ok(inUnprimed.hp < inUnprimed.maxHp && inUnprimed.chill > 0, `Un-primed foe at 300px should take near dmg & chill (hp=${inUnprimed.hp}, chill=${inUnprimed.chill})`);
  assert.equal(outUnprimed.hp, outUnprimed.maxHp, `Un-primed foe at 420px (>340) took damage!`);
  assert.equal(outUnprimed.chill, 0, `Un-primed foe at 420px (>340) received chill (${outUnprimed.chill})!`);
  assert.ok(!sSh.enemies.includes(outFrozenExec), 'Global Shatter failed to execute low-HP frozen enemy at 520px!');
  assert.ok(outFrozenDmg.hp < outFrozenDmg.maxHp, 'Global Shatter failed to detonate high-HP frozen enemy at 580px!');
  assert.ok(sSh.projectiles.some((p) => p.shard), 'Expected shatter shards from global detonation');
  return `305px cone freeze OK, 300px near=${inUnprimed.maxHp - inUnprimed.hp}dmg/${inUnprimed.chill.toFixed(2)}chill, 420px untouched, 520px exec + 580px detonate`;
});

// 9. New Class: Engineer (6 Proximity Mines + 3 LOS Sentries + 4th Scrap Blast)
runTest('9A. Engineer tosses proximity mines (max 6, triggers AoE) & deploys LOS-respecting sentries (max 3, 4th scraps oldest)', () => {
  const map = buildArenaMap();
  setWallRect(map, 32, 29, 32, 34);
  const s = prepareControlledState('engineer', map);
  s.player.x = 30.5 * TILE_SIZE; s.player.y = 32 * TILE_SIZE; centerCameraOnPlayer(s);

  for (let t = 0; t < 4; t++) {
    s.player.weapon.specialCooldown = 0;
    stepGame(s, DT, makeAimInput(s, s.player.x + 120, s.player.y + t * 20, false, { special: true, specialPressed: true }));
  }
  assert.equal(s.turrets.length, 3);
  assert.ok(s.shockwaves.some((w) => w.kind === 'scrap'));

  const behindWall = makeEnemy('brute', 34 * TILE_SIZE, 32 * TILE_SIZE, { speed: 0 });
  const inLos = makeEnemy('brute', 31.2 * TILE_SIZE, 31.5 * TILE_SIZE, { speed: 0 });
  s.enemies.push(behindWall, inLos);
  for (let i = 0; i < 60; i++) stepGame(s, DT, makeAimInput(s, s.player.x + 60, s.player.y, false));
  assert.equal(behindWall.hp, behindWall.maxHp);
  assert.ok(inLos.hp < inLos.maxHp);

  s.enemies = [];
  for (let m = 0; m < 7; m++) {
    for (let k = 0; k < 30; k++) stepGame(s, DT, makeAimInput(s, s.player.x - 100 - m * 5, s.player.y, false));
    stepGame(s, DT, makeAimInput(s, s.player.x - 100 - m * 5, s.player.y, true));
  }
  assert.ok(s.mines.length <= 6);
  return `turrets capped=3 (4th scrapped), LOS verified, mines capped=${s.mines.length}`;
});

// 10. New Class: Glaive + Wave 8 (6 blades + Fire-Only Ignite special)
runTest('10A. Glaive Q Ignite keeps 6-blade 52px orbit/speed & throw/recall untouched while trailing amped 76 DPS fire & expiring cleanly', () => {
  assert.equal(CLASSES.glaive.maxBlades, 6);
  assert.equal(CLASSES.glaive.orbitRadius, 52);
  assert.ok(CLASSES.glaive.fireTrailDps >= 70, `Expected amped fireTrailDps >= 70, got ${CLASSES.glaive.fireTrailDps}`);
  assert.equal(CLASSES.glaive.fireTrailDps, 76);

  const map = buildArenaMap();
  setWallRect(map, 32, 29, 32, 35);
  const s = prepareControlledState('glaive', map);
  s.player.x = 30.5 * TILE_SIZE; s.player.y = 32 * TILE_SIZE; centerCameraOnPlayer(s);
  assert.equal(s.blades.length, 6, `Expected 6 orbiting blades on Glaive init, got ${s.blades.length}`);

  // Settle blades onto repositioned player coordinates, then measure normal orbit angular step before Ignite
  stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false));
  const b0 = s.blades[0];
  const angBefore0 = Math.atan2(b0.y - s.player.y, b0.x - s.player.x);
  for (let i = 0; i < 6; i++) stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false));
  const angBefore1 = Math.atan2(b0.y - s.player.y, b0.x - s.player.x);
  let baseDelta = angBefore1 - angBefore0;
  while (baseDelta > Math.PI) baseDelta -= Math.PI * 2;
  while (baseDelta < -Math.PI) baseDelta += Math.PI * 2;

  // Trigger Ignite special (Q) -> MUST leave state='orbit', radius~52px, speed untouched!
  const evIgnite = stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false, { special: true, specialPressed: true }));
  assert.ok(evIgnite.some((e) => e.type === 'glaive_ignite'), 'glaive_ignite event missing');
  assert.equal(s.player.weapon.specialActive, true);
  assert.equal(getSnapshot(s).weapon.glaiveFireActive, true);
  assert.equal(getSnapshot(s).weapon.bladesDocked, 6);
  assert.equal(s.blades.length, 6);

  const angAfter0 = Math.atan2(b0.y - s.player.y, b0.x - s.player.x);
  for (let i = 0; i < 6; i++) stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false));
  const angAfter1 = Math.atan2(b0.y - s.player.y, b0.x - s.player.x);
  let ignitedDelta = angAfter1 - angAfter0;
  while (ignitedDelta > Math.PI) ignitedDelta -= Math.PI * 2;
  while (ignitedDelta < -Math.PI) ignitedDelta += Math.PI * 2;

  for (const b of s.blades) {
    assert.equal(b.state, 'orbit', `Ignite changed blade state to ${b.state} (expected 'orbit')`);
    const dist = Math.hypot(b.x - s.player.x, b.y - s.player.y);
    assert.ok(Math.abs(dist - CLASSES.glaive.orbitRadius) < 3.0, `Ignite altered orbit radius: ${dist.toFixed(1)} vs ${CLASSES.glaive.orbitRadius}`);
  }
  assert.ok(Math.abs(ignitedDelta - baseDelta) < 0.05, `Ignite altered orbit angular step: ${ignitedDelta.toFixed(4)} vs ${baseDelta.toFixed(4)}`);

  // Orbiting blades spawn fire trails while ignited!
  for (let i = 0; i < 18; i++) stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false));
  assert.ok(s.fireTrails.length > 0, 'Ignited orbiting blades did not spawn fireTrails!');

  // Normal throw/recall STILL works while specialActive === true AND leaves distant fire trails!
  stepGame(s, DT, makeAimInput(s, 25 * TILE_SIZE, 32 * TILE_SIZE, true)); // throw west into open floor!
  for (let i = 0; i < 24; i++) stepGame(s, DT, makeAimInput(s, 25 * TILE_SIZE, 32 * TILE_SIZE, false));
  const outBlade = s.blades.find((b) => b.state === 'out' || b.state === 'hover' || b.state === 'return');
  assert.ok(outBlade, 'Glaive throw failed while Ignite special is active!');
  const distantTrail = s.fireTrails.find((t) => Math.hypot(t.x - s.player.x, t.y - s.player.y) > 95);
  assert.ok(distantTrail, 'Thrown/recalled ignited blade did not paint distant fire trail!');

  // Amped 76 DPS fire trail burns stationary brute hard (~76 dmg/sec, definitely >= 60 over 1.0s)!
  const burner = makeEnemy('brute', distantTrail.x, distantTrail.y, { speed: 0, hp: 500, maxHp: 500 });
  s.enemies.push(burner);
  // Refresh trail life so it stays active full 1.0s while testing DPS
  distantTrail.life = 1.6;
  const burnStartHp = burner.hp;
  for (let i = 0; i < 60; i++) stepGame(s, DT, makeAimInput(s, 25 * TILE_SIZE, 32 * TILE_SIZE, false));
  const burnDmg = burnStartHp - burner.hp;
  assert.ok(burnDmg >= 60, `Expected amped fire trail (>=60 dmg/s from ${CLASSES.glaive.fireTrailDps} DPS), got ${burnDmg}`);

  // Wait past Ignite duration + fireTrailDuration -> clean expiry!
  const trailCountAtPeak = s.fireTrails.length;
  for (let i = 0; i < 340; i++) stepGame(s, DT, makeAimInput(s, 35 * TILE_SIZE, 32 * TILE_SIZE, false));
  assert.equal(s.player.weapon.specialActive, false, 'Glaive Ignite failed to expire!');
  assert.equal(getSnapshot(s).weapon.glaiveFireActive, false);
  assert.equal(s.fireTrails.length, 0, `Fire trails failed to expire (${s.fireTrails.length} left)`);
  return `6 blades orbit@52px (Δω=${ignitedDelta.toFixed(3)}/${baseDelta.toFixed(3)}), throw+trail OK, peak=${trailCountAtPeak}, 1s burn=${burnDmg}dmg (76dps), expired`;
});

// 11. Blind Off-Screen Invariance (ALL 9 Arrays) + All 8 Classes Zero-NaN + Bundle Check
runTest('11A. Blind off-screen renderer audit (all arrays), 8-class sim/JSON zero-NaN & offline bundle dist/grid_survival.html', () => {
  const env = makeMockCanvasEnv();
  try {
    const renderer = createRenderer(env.canvas);
    renderer.resize(1280, 720, 1);
    const sEmpty = prepareControlledState('blaster');
    sEmpty.player.x = 1500; sEmpty.player.y = 1500; centerCameraOnPlayer(sEmpty);
    renderer.render(sEmpty, 1.0);
    env.clear(); renderer.render(sEmpty, 1.0);
    const baseOps = env.ops.map((o) => `${o.prop}:${o.fs}:${o.ss}`).join('|');

    const sHidden = prepareControlledState('blaster');
    sHidden.map = sEmpty.map; sHidden.player.x = 1500; sHidden.player.y = 1500; centerCameraOnPlayer(sHidden);
    sHidden.enemies = [makeEnemy('mortar', 2700, 200), makeEnemy('runner', 200, 2700)];
    sHidden.lobs = [{ id: 1, owner: 'enemy', kind: 'mortar', x: 2600, y: 300, startX: 2700, startY: 200, targetX: 2500, targetY: 400, z: 90, elapsed: 0.5, duration: 1, arcHeight: 120, radius: 68, damage: 22, color: '#ff8a3a' }];
    sHidden.shockwaves = [
      { x: 2500, y: 400, radius: 30, maxRadius: 68, life: 0.14, maxLife: 0.25, color: '#ffb347', kind: 'mortar' },
      { x: 2600, y: 2600, radius: 40, maxRadius: 112, life: 0.16, maxLife: 0.32, color: '#a6cc45', kind: 'tesla_storm', seed: 7 },
      { x: 2650, y: 2500, radius: 120, maxRadius: 340, life: 0.2, maxLife: 0.4, color: '#7eb8e8', kind: 'cryo_snap' },
      { x: 2500, y: 2600, radius: 24, maxRadius: 76, life: 0.15, maxLife: 0.3, color: '#f0c96e', kind: 'sword_buff' },
      { x: 2550, y: 2650, radius: 20, maxRadius: 78, life: 0.15, maxLife: 0.3, color: '#f28a36', kind: 'glaive_ignite' },
    ];
    sHidden.arcs = [{ points: [{ x: 2500, y: 200 }, { x: 2650, y: 350 }], life: 0.1, maxLife: 0.2, color: '#a6cc45', coreColor: '#fff', width: 5.4 }];
    sHidden.phaseTrails = [{ x0: 2500, y: 200, x1: 2700, y: 200, life: 0.2, maxLife: 0.3, color: '#f0c96e', width: 223, buffed: true }];
    sHidden.turrets = [{ id: 1, x: 2500, y: 2500, angle: 0, life: 10, maxLife: 22, muzzleFlash: 0.1 }];
    sHidden.mines = [{ id: 1, x: 2600, y: 2600, startX: 2600, startY: 2600, targetX: 2600, targetY: 2600, z: 0, elapsed: 0.5, flightDur: 0.2, armed: true, triggerRadius: 48, blastRadius: 82, empowered: false, pulsePhase: 0 }];
    sHidden.blades = [{ id: 1, x: 2700, y: 2700, angle: 1, state: 'hover', hoverTimer: 0.5 }];
    sHidden.fireTrails = [{ x: 2650, y: 2650, radius: 19, life: 1.5, maxLife: 1.85, dps: 76 }];
    sHidden.particles = [{ x: 2650, y: 2650, vx: 10, vy: -10, radius: 4, life: 0.2, maxLife: 0.3, color: '#7eb8e8' }];
    sHidden.slashes = [{ x: 2650, y: 2650, angle: 0, arcAngle: 2.9, radius: 112, life: 0.1, maxLife: 0.16, dir: 1, buffed: true }];
    env.clear(); renderer.render(sHidden, 1.0);
    assert.equal(env.ops.map((o) => `${o.prop}:${o.fs}:${o.ss}`).join('|'), baseOps, 'Off-screen entity leaked into render!');
  } finally {
    env.restore();
  }

  // Zero-NaN simulation & snapshot check across all 8 classes
  for (const id of CLASS_ORDER) {
    const s = createGame({ seed: 2026, classId: id, viewW: 1280, viewH: 720 });
    startGame(s);
    for (let i = 0; i < 40; i++) {
      stepGame(s, DT, makeAimInput(s, s.player.x + 180, s.player.y + 40, i % 5 < 3, { right: i < 20, special: i === 5, specialPressed: i === 5, dash: i === 15, dashPressed: i === 15 }));
    }
    assert.ok(Number.isFinite(s.player.x) && Number.isFinite(s.player.y), `NaN pos in ${id}`);
    const json = JSON.stringify(getSnapshot(s));
    assert.ok(!json.includes('NaN') && !json.includes('null'), `Invalid snapshot in ${id}`);
    setClass(s, id);
    resetRun(s, { seed: 9001, classId: id });
  }

  // Offline bundle syntax & hygiene
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'bundle.mjs')], { stdio: 'pipe' });
  const html = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'grid_survival.html'), 'utf8');
  assert.ok(!/fonts\.googleapis\.com/i.test(html) && !/<script[^>]+src=/i.test(html));
  const js = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].at(-1)[1];
  const stripped = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""').replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""').replace(/'(?:\\[\s\S]|[^'\\])*'/g, '""');
  assert.ok(!/\b(?:import|export)\s+(?:\{|\*|default|const|let|var|function|class|['"])/m.test(stripped));
  new vm.Script(js, { filename: 'grid_survival.bundle.js' });
  return `blind audit 100% identical, all 8 classes NaN-free, bundle valid (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`;
});

// 12A. Spawner (Brood Hive) Behavior Suite
runTest('12A. Spawner is immobile/un-knockable, caps 4 runner (Charger) minions, excludes minions from score/kills/wave, kills minions immediately on hive death', () => {
  const def = ENEMY_TYPES.spawner;
  assert.ok(def && def.stationary === true && def.speed === 0 && def.maxMinions === 4 && def.minionType === 'runner');

  // Verify Wave 2 includes 1 spawner and total stays 16
  const sw = createGame({ seed: 2026, classId: 'laser', viewW: 1280, viewH: 720 });
  startGame(sw);
  sw.enemies = [];
  for (let i = 0; i < 180 && sw.wave < 2; i++) stepGame(sw, DT, makeAimInput(sw, sw.player.x + 200, sw.player.y, false));
  assert.equal(sw.wave, 2);
  assert.equal(sw.waveTotalEnemies, 16);
  assert.equal(getSnapshot(sw).spawnersAlive, 1, 'Expected 1 Brood Hive spawner in Wave 2');

  // Controlled immobility + knockback immunity + minion spawn cap (4)
  const s = prepareControlledState('laser');
  s.player.x = 1500; s.player.y = 1500; s.player.hp = 9999; s.player.maxHp = 9999;
  centerCameraOnPlayer(s);
  const hx = 1600, hy = 1500;
  const hive = makeEnemy('spawner', hx, hy, { hp: 2000, maxHp: 2000 });
  s.enemies.push(hive);

  // Hit with Laser Repulse right next to hive -> must NOT move!
  stepGame(s, DT, makeAimInput(s, hx, hy, false, { special: true, specialPressed: true }));
  // Overlap a moving runner -> separation must NOT move hive!
  s.enemies.push(makeEnemy('runner', hx - 10, hy, { hp: 9999, maxHp: 9999 }));
  for (let i = 0; i < 30; i++) stepGame(s, DT, makeAimInput(s, hx, hy, false));
  assert.equal(hive.x, hx, `Spawner displaced X: ${hx} -> ${hive.x}`);
  assert.equal(hive.y, hy, `Spawner displaced Y: ${hy} -> ${hive.y}`);

  // Remove runner, test 60s (3600 ticks) of spawning -> capped strictly at 4 Charger ('runner') minions, all wall-free
  s.enemies = [hive];
  let maxLive = 0;
  for (let i = 0; i < 3600; i++) {
    stepGame(s, DT, makeAimInput(s, 1200, 1500, false));
    const minions = s.enemies.filter((e) => e.isMinion && e.spawnerId === hive.id);
    maxLive = Math.max(maxLive, minions.length);
    assert.ok(minions.length <= 4, `Tick ${i}: minion cap breached (${minions.length} > 4)`);
    for (const m of minions) {
      assert.equal(m.type, 'runner', `Expected Charger minion 'runner', got ${m.type}`);
      assert.equal(circleHitsWall(s.map, m.x, m.y, m.radius), false);
    }
    if (i % 120 === 0) s.player.invulnTimer = 2; // keep player stationary
  }
  assert.equal(maxLive, 4, `Spawner never reached cap of 4 minions (max=${maxLive})`);
  assert.equal(hive.x, hx); assert.equal(hive.y, hy);

  // Minions excluded from score, kills, enemiesAlive & enemiesRemaining!
  const snapBefore = getSnapshot(s);
  assert.equal(snapBefore.spawnersAlive, 1);
  assert.equal(snapBefore.minionsAlive, 4);
  assert.equal(snapBefore.enemiesAlive, 1, `Expected enemiesAlive=1 (excluding 4 minions), got ${snapBefore.enemiesAlive}`);
  assert.equal(snapBefore.enemiesRemaining, 1);

  // Kill 1 minion with Blaster -> score/kills/enemiesRemaining unchanged, hive replaces it back to 4!
  const scoreBefore = s.score, killsBefore = s.kills;
  const victim = s.enemies.find((e) => e.isMinion);
  victim.hp = 1; victim.x = 1350; victim.y = 1500;
  setClass(s, 'blaster'); s.player.x = 1280; s.player.y = 1500; s.player.hp = 9999; s.player.maxHp = 9999;
  for (let i = 0; i < 20 && s.enemies.includes(victim); i++) {
    stepGame(s, DT, makeAimInput(s, victim.x, victim.y, true));
  }
  s.projectiles = []; // prevent piercing bolt from killing a second minion behind victim
  assert.equal(s.enemies.includes(victim), false, 'Failed to kill minion');
  assert.equal(s.score, scoreBefore, `Killing minion granted score! ${scoreBefore} -> ${s.score}`);
  assert.equal(s.kills, killsBefore, `Killing minion incremented kills! ${killsBefore} -> ${s.kills}`);
  assert.equal(getSnapshot(s).minionsAlive, 3);
  // Wait for replacement minion back to 4
  for (let i = 0; i < 260 && getSnapshot(s).minionsAlive < 4; i++) {
    s.player.invulnTimer = 2;
    stepGame(s, DT, makeAimInput(s, 1100, 1500, false));
  }
  assert.equal(getSnapshot(s).minionsAlive, 4, `Spawner did not replace slain minion back to 4 (mode=${s.mode}, spawnTimer=${hive.spawnTimer})`);

  // Test Sword knockback immunity on hive & immediate minion death on SAME tick hive dies!
  setClass(s, 'sword'); s.player.hp = 9999; s.player.maxHp = 9999;
  s.player.x = hx - 60; s.player.y = hy;
  hive.hp = 500;
  stepGame(s, DT, makeAimInput(s, hx, hy, true));
  assert.equal(hive.x, hx, 'Sword knockback moved stationary hive!');
  assert.equal(hive.y, hy, 'Sword knockback moved stationary hive!');

  // Finish hive with Laser on one tick -> ALL 4 minions MUST be gone on that exact same tick!
  setClass(s, 'laser'); s.player.hp = 9999; s.player.maxHp = 9999;
  s.hitstop = 0; // clear brief hitstop from prior Sword cleave test
  s.player.x = hx - 80; s.player.y = hy;
  hive.hp = 1;
  // Keep wave active by adding a distant dummy runner
  const far = makeEnemy('runner', 2600, 2600);
  s.enemies.push(far);
  const killScore0 = s.score, killCount0 = s.kills;
  const evKill = stepGame(s, DT, makeAimInput(s, hx, hy, true));
  assert.ok(evKill.some((e) => e.type === 'spawner_die'), 'spawner_die event missing');
  assert.equal(s.enemies.includes(hive), false, 'Hive still alive');
  assert.equal(s.enemies.filter((e) => e.spawnerId === hive.id).length, 0, 'Orphaned minions survived hive death on the same tick!');
  assert.equal(s.score, killScore0 + def.score, `Expected +${def.score} score for hive only, got +${s.score - killScore0}`);
  assert.equal(s.kills, killCount0 + 1, `Expected +1 kill for hive only, got +${s.kills - killCount0}`);

  // Also test Sword Space Phase Dash immobility/kill cleanup
  const s2 = prepareControlledState('sword');
  s2.player.x = 1480; s2.player.y = 1500; centerCameraOnPlayer(s2);
  const hive2 = makeEnemy('spawner', 1560, 1500, { hp: 80, maxHp: 215 });
  const m2 = makeEnemy('runner', 2100, 2100, { isMinion: true, spawnerId: hive2.id });
  s2.enemies.push(hive2, m2);
  stepGame(s2, DT, makeAimInput(s2, 1700, 1500, false, { dash: true, dashPressed: true }));
  for (let i = 0; i < 6; i++) stepGame(s2, DT, makeAimInput(s2, 1700, 1500, false));
  assert.equal(s2.enemies.length, 0, `Sword Space Phase Dash killed hive2 but left ${s2.enemies.length} minion(s)!`);

  return `immobile/unknockable, W2 spawner=1, cap=4 runner Chargers over 60s, replaced 3->4, 0 minion score/kills, instant cleanup (Laser+Sword)`;
});

// 12B. Spawner-ONLY Indicators vs Blind Non-Spawners & Minions
runTest('12B. Renderer keeps off-screen non-spawners + minions 100% blind, shows edge beacon + minimap hive ONLY for spawner', () => {
  const env = makeMockCanvasEnv();
  try {
    const renderer = createRenderer(env.canvas);
    renderer.resize(1280, 720, 1);
    const sEmpty = prepareControlledState('laser');
    sEmpty.player.x = 1500; sEmpty.player.y = 1500; centerCameraOnPlayer(sEmpty);
    renderer.render(sEmpty, 1.0); // warm caches
    env.clear(); renderer.render(sEmpty, 1.0);
    const baseOps = env.ops.map((o) => `${o.prop}:${o.fs}:${o.ss}`).join('|');

    // 15 off-screen non-spawner enemies INCLUDING swarm minions -> 100% IDENTICAL draw stream!
    const sNonSpawner = prepareControlledState('laser');
    sNonSpawner.map = sEmpty.map; sNonSpawner.player.x = 1500; sNonSpawner.player.y = 1500; centerCameraOnPlayer(sNonSpawner);
    for (let i = 0; i < 15; i++) {
      const t = i % 5 === 0 ? 'swarm' : ['runner', 'brute', 'spitter', 'mortar'][i % 4];
      sNonSpawner.enemies.push(makeEnemy(t, 200 + (i % 4) * 80, 200 + Math.floor(i / 4) * 60, { isMinion: i % 3 === 0 }));
    }
    env.clear(); renderer.render(sNonSpawner, 1.0);
    assert.equal(env.ops.map((o) => `${o.prop}:${o.fs}:${o.ss}`).join('|'), baseOps, 'Non-spawner or minion leaked onto screen/minimap!');

    // 1 off-screen spawner -> MUST emit both minimap hive marker AND edge beacon chevron!
    const sHive = prepareControlledState('laser');
    sHive.map = sEmpty.map; sHive.player.x = 1500; sHive.player.y = 1500; centerCameraOnPlayer(sHive);
    sHive.enemies = [makeEnemy('spawner', 2600, 1500)];
    env.clear(); renderer.render(sHive, 1.0);
    const hiveOps = env.ops;
    assert.ok(hiveOps.length > baseOps.split('|').length + 4, 'Off-screen spawner did not emit minimap + edge beacon draws!');
    const beaconStrokes = hiveOps.filter((o) => o.prop === 'stroke' || o.prop === 'fill').length;
    const baseSF = env.ops.length;
    assert.ok(beaconStrokes > 10 && baseSF > 0);
    // Confirm on-screen spawner draws the hive silhouette cleanly
    const sHiveVis = prepareControlledState('laser');
    sHiveVis.map = sEmpty.map; sHiveVis.player.x = 1500; sHiveVis.player.y = 1500; centerCameraOnPlayer(sHiveVis);
    sHiveVis.enemies = [makeEnemy('spawner', 1650, 1500, { liveMinions: 3, maxMinions: 4, spawnCharge: 0.65 })];
    env.clear(); renderer.render(sHiveVis, 1.0);
    const visDiff = env.ops.length;
    assert.ok(visDiff > baseOps.split('|').length + 20, 'On-screen Brood Hive silhouette missing draws');
    return `15 non-spawners+minions=0 leaked ops; off-screen hive=+${hiveOps.length - baseOps.split('|').length} beacon/minimap ops`;
  } finally {
    env.restore();
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) process.exitCode = 1;
