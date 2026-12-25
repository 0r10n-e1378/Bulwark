import { GAME_STATES, WAVE_CONFIG, CLASS_ORDER, CLASSES } from './config.js';
import {
  createGame,
  resetRun,
  setClass,
  resizeViewport,
  startGame,
  togglePause,
  stepGame,
  getSnapshot,
} from './engine.js';
import { createRenderer } from './renderer.js';
import { createAudio } from './audio.js';

const CLASS_IDS = CLASS_ORDER;
const CLASS_LABELS = {
  laser: 'LASER',
  sword: 'SWORD',
  blaster: 'BLASTER',
  mortar: 'MORTAR',
  tesla: 'TESLA',
  cryo: 'CRYO',
  engineer: 'ENGINEER',
  glaive: 'GLAIVE',
};

function randomSeed() {
  return (Math.floor(Math.random() * 0x7ffffffe) + 1) >>> 0;
}

function formatSeed(seed) {
  const value = (Number(seed) || 0) >>> 0;
  return `#${value.toString(10)}`;
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

const canvas = document.getElementById('game-canvas');
const body = document.body;
const crosshair = document.getElementById('crosshair');

const overlays = {
  title: document.getElementById('overlay-title'),
  pause: document.getElementById('overlay-pause'),
  gameover: document.getElementById('overlay-gameover'),
};

const hudEl = document.getElementById('hud');

const els = {
  seedValue: document.getElementById('seed-value'),
  pauseSeed: document.getElementById('pause-seed'),
  gameoverSeed: document.getElementById('gameover-seed'),
  btnPlay: document.getElementById('btn-play'),
  btnReroll: document.getElementById('btn-reroll'),
  btnMute: document.getElementById('btn-mute'),
  btnPause: document.getElementById('btn-pause'),
  btnResume: document.getElementById('btn-resume'),
  btnRestart: document.getElementById('btn-restart'),
  btnMenu: document.getElementById('btn-menu'),
  btnPauseMute: document.getElementById('btn-pause-mute'),
  btnRetry: document.getElementById('btn-retry'),
  btnGameoverMenu: document.getElementById('btn-gameover-menu'),
  hudWaveNum: document.getElementById('hud-wave-num'),
  hudRemaining: document.getElementById('hud-remaining'),
  hudHiveTag: document.getElementById('hud-hive-tag'),
  hudWaveBarFill: document.getElementById('hud-wave-bar-fill'),
  hudScore: document.getElementById('hud-score'),
  hudBest: document.getElementById('hud-best'),
  hudClassBadge: document.getElementById('hud-class-badge'),
  hudClassName: document.getElementById('hud-class-name'),
  hudHpWrap: document.querySelector('.dock-hp'),
  hudHpText: document.getElementById('hud-hp-text'),
  hudHpFill: document.getElementById('hud-hp-fill'),
  hudHpGhost: document.getElementById('hud-hp-ghost'),
  hudWeaponWrap: document.getElementById('hud-weapon-meter'),
  hudWeaponLabel: document.getElementById('hud-weapon-label'),
  hudWeaponText: document.getElementById('hud-weapon-text'),
  hudWeaponFill: document.getElementById('hud-weapon-fill'),
  hudMagPips: document.getElementById('hud-mag-pips'),
  hudSpecialWrap: document.getElementById('hud-special-meter'),
  hudSpecialText: document.getElementById('hud-special-text'),
  hudSpecialFill: document.getElementById('hud-special-fill'),
  hudDashWrap: document.getElementById('hud-dash-meter'),
  hudDashText: document.getElementById('hud-dash-text'),
  hudDashFill: document.getElementById('hud-dash-fill'),
  waveBanner: document.getElementById('wave-banner'),
  waveBannerTitle: document.getElementById('wave-banner-title'),
  waveBannerSub: document.getElementById('wave-banner-sub'),
  gameoverWaveLabel: document.getElementById('gameover-wave-label'),
  statWave: document.getElementById('stat-wave'),
  statKills: document.getElementById('stat-kills'),
  statScore: document.getElementById('stat-score'),
  statBest: document.getElementById('stat-best'),
  statNewBest: document.getElementById('stat-new-best'),
  statTime: document.getElementById('stat-time'),
};

const classCards = CLASS_IDS.map((id) => document.getElementById(`class-${id}`)).filter(Boolean);
const retryPills = CLASS_IDS.map((id) => document.getElementById(`retry-${id}`)).filter(Boolean);
let magPipEls = [];

function ensureMagPips(count) {
  if (!els.hudMagPips || magPipEls.length === count) return;
  els.hudMagPips.innerHTML = '';
  els.hudMagPips.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;
  magPipEls = [];
  for (let i = 0; i < count; i++) {
    const pip = document.createElement('span');
    pip.className = 'mag-pip is-filled';
    els.hudMagPips.appendChild(pip);
    magPipEls.push(pip);
  }
}

let viewW = window.innerWidth || 1280;
let viewH = window.innerHeight || 720;

const state = createGame({
  seed: randomSeed(),
  classId: 'laser',
  viewW,
  viewH,
});

const renderer = createRenderer(canvas);
const audio = createAudio();

let bestAtRunStart = state.bestScore || 0;
let lastFrameTime = 0;
let hpGhostRatio = 1;
let hpGhostHold = 0;
let lastGameOverPopulatedSeed = null;
let pointerInside = false;
let laserRefundFlashTimer = 0;
let lastHudLaserCharge = null;
let blasterRefundFlashTimer = 0;
let lastHudBlasterAmmo = null;
let lastHudBlasterSpecialCd = null;

const keysDown = new Set();
const input = {
  up: false,
  down: false,
  left: false,
  right: false,
  mouseX: viewW * 0.5,
  mouseY: viewH * 0.5,
  mouseDown: false,
  mousePressed: false,
  reload: false,
  special: false,
  specialPressed: false,
  dash: false,
  dashPressed: false,
};

const uiCache = {
  mode: null,
  classId: null,
  seed: null,
  muted: null,
  wave: null,
  remaining: null,
  hiveLabel: '',
  waveProgress: -1,
  score: null,
  best: null,
  hpText: '',
  hpScale: -1,
  hpGhostScale: -1,
  hpLow: null,
  weaponLabel: '',
  weaponText: '',
  weaponScale: -1,
  weaponOverheat: null,
  weaponReady: null,
  weaponMagView: null,
  weaponReloading: null,
  weaponAmmo: -1,
  weaponMagSize: -1,
  weaponLowAmmo: null,
  weaponStorm: null,
  weaponIgnited: null,
  swordOverdrive: null,
  weaponRefund: null,
  weaponBlasterRefund: null,
  specialText: '',
  specialScale: -1,
  specialReady: null,
  specialActive: null,
  specialCooling: null,
  specialShatterReady: null,
  dashText: '',
  dashScale: -1,
  dashReady: null,
  dashDashing: null,
  dashCooling: null,
  bannerKey: '',
  bannerSub: '',
  crosshairX: -100,
  crosshairY: -100,
  crosshairVisible: false,
  crosshairFiring: false,
  crosshairOverheat: false,
  crosshairReloading: false,
};

function handleResize() {
  viewW = Math.max(320, window.innerWidth || 1280);
  viewH = Math.max(240, window.innerHeight || 720);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.resize(viewW, viewH, dpr);
  resizeViewport(state, viewW, viewH);
}

function syncMovementInput() {
  input.up = keysDown.has('KeyW') || keysDown.has('ArrowUp');
  input.down = keysDown.has('KeyS') || keysDown.has('ArrowDown');
  input.left = keysDown.has('KeyA') || keysDown.has('ArrowLeft');
  input.right = keysDown.has('KeyD') || keysDown.has('ArrowRight');
}

function clearHeldInputs() {
  keysDown.clear();
  input.up = false;
  input.down = false;
  input.left = false;
  input.right = false;
  input.mouseDown = false;
  input.mousePressed = false;
  input.reload = false;
  input.special = false;
  input.specialPressed = false;
  input.dash = false;
  input.dashPressed = false;
  audio.updateLaser(false, 0, 0, 0);
}

function updatePointerCoords(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  input.mouseX = clientX - rect.left;
  input.mouseY = clientY - rect.top;
  pointerInside = true;
}

function updateCrosshair() {
  const visible = state.mode === GAME_STATES.PLAYING && pointerInside;
  if (visible !== uiCache.crosshairVisible) {
    uiCache.crosshairVisible = visible;
    crosshair.classList.toggle('is-visible', visible);
  }
  if (!visible) return;

  const cx = Math.round(input.mouseX - 14);
  const cy = Math.round(input.mouseY - 14);
  if (cx !== uiCache.crosshairX || cy !== uiCache.crosshairY) {
    uiCache.crosshairX = cx;
    uiCache.crosshairY = cy;
    crosshair.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
  }

  const w = state.player.weapon;
  const firing = Boolean(
    w.firing ||
    w.cryoFiring ||
    input.mouseDown ||
    (w.swordActiveTimer && w.swordActiveTimer > 0)
  );
  const overheat = state.player.classId === 'laser' && Boolean(w.overheated);
  const reloading = state.player.classId === 'blaster' && Boolean(w.reloading);

  if (firing !== uiCache.crosshairFiring) {
    uiCache.crosshairFiring = firing;
    crosshair.classList.toggle('is-firing', firing);
  }
  if (overheat !== uiCache.crosshairOverheat) {
    uiCache.crosshairOverheat = overheat;
    crosshair.classList.toggle('is-overheat', overheat);
  }
  if (reloading !== uiCache.crosshairReloading) {
    uiCache.crosshairReloading = reloading;
    crosshair.classList.toggle('is-reloading', reloading);
  }
}

function selectClass(classId) {
  if (!CLASS_IDS.includes(classId)) return;
  audio.unlock();
  setClass(state, classId);
  syncClassSelection(classId);
}

function syncClassSelection(classId) {
  if (uiCache.classId === classId) return;
  uiCache.classId = classId;
  body.dataset.class = classId;

  for (const card of classCards) {
    const active = card.dataset.class === classId;
    card.classList.toggle('is-selected', active);
    card.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  for (const pill of retryPills) {
    const active = pill.dataset.class === classId;
    pill.classList.toggle('is-selected', active);
    pill.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  if (els.hudClassName) {
    els.hudClassName.textContent = CLASS_LABELS[classId] || classId.toUpperCase();
  }
}

function syncMuteUI() {
  const muted = Boolean(audio.isMuted());
  if (uiCache.muted === muted) return;
  uiCache.muted = muted;

  if (els.btnMute) {
    els.btnMute.classList.toggle('is-muted', muted);
    els.btnMute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    els.btnMute.title = muted ? 'Unmute audio (M)' : 'Mute audio (M)';
  }
  if (els.btnPauseMute) {
    els.btnPauseMute.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
  }
}

function toggleMute() {
  audio.unlock();
  audio.setMuted(!audio.isMuted());
  syncMuteUI();
}

function rerollPreviewMap() {
  audio.unlock();
  const nextSeed = randomSeed();
  resetRun(state, { seed: nextSeed, classId: state.player.classId });
  state.mode = GAME_STATES.TITLE;
  syncSeedUI();
}

function launchNewRun({ freshSeed = true } = {}) {
  audio.unlock();
  clearHeldInputs();
  const classId = state.player.classId;
  const seed = freshSeed ? randomSeed() : state.seed;
  bestAtRunStart = state.bestScore || 0;
  resetRun(state, { seed, classId });
  hpGhostRatio = 1;
  hpGhostHold = 0;
  laserRefundFlashTimer = 0;
  lastHudLaserCharge = null;
  blasterRefundFlashTimer = 0;
  lastHudBlasterAmmo = null;
  lastHudBlasterSpecialCd = null;
  lastGameOverPopulatedSeed = null;
  startGame(state);
  syncSeedUI();
  syncUI(0);
}

function returnToTitle() {
  audio.unlock();
  clearHeldInputs();
  audio.stopAll();
  const classId = state.player.classId;
  resetRun(state, { seed: randomSeed(), classId });
  state.mode = GAME_STATES.TITLE;
  hpGhostRatio = 1;
  hpGhostHold = 0;
  laserRefundFlashTimer = 0;
  lastHudLaserCharge = null;
  blasterRefundFlashTimer = 0;
  lastHudBlasterAmmo = null;
  lastHudBlasterSpecialCd = null;
  lastGameOverPopulatedSeed = null;
  syncSeedUI();
  syncUI(0);
}

function handleTogglePause() {
  if (state.mode !== GAME_STATES.PLAYING && state.mode !== GAME_STATES.PAUSED) return;
  audio.unlock();
  togglePause(state);
  if (state.mode === GAME_STATES.PAUSED) {
    clearHeldInputs();
  }
  syncUI(0);
}

function syncSeedUI() {
  if (uiCache.seed === state.seed) return;
  uiCache.seed = state.seed;
  const text = formatSeed(state.seed);
  if (els.seedValue) els.seedValue.textContent = text;
  if (els.pauseSeed) els.pauseSeed.textContent = text;
  if (els.gameoverSeed) els.gameoverSeed.textContent = text;
}

function populateGameOver() {
  if (lastGameOverPopulatedSeed === `${state.seed}:${state.score}:${state.kills}`) return;
  lastGameOverPopulatedSeed = `${state.seed}:${state.score}:${state.kills}`;

  const isNewBest = state.score > bestAtRunStart && state.score > 0;
  if (els.gameoverWaveLabel) els.gameoverWaveLabel.textContent = `WAVE ${state.wave}`;
  if (els.statWave) els.statWave.textContent = String(state.wave);
  if (els.statKills) els.statKills.textContent = String(state.kills);
  if (els.statScore) els.statScore.textContent = String(state.score);
  if (els.statBest) els.statBest.textContent = String(state.bestScore);
  if (els.statNewBest) els.statNewBest.hidden = !isNewBest;
  if (els.statTime) els.statTime.textContent = formatTime(state.runTime);
  if (els.gameoverSeed) els.gameoverSeed.textContent = formatSeed(state.seed);
}

function syncUI(dt) {
  const mode = state.mode;
  syncClassSelection(state.player.classId);
  syncSeedUI();
  syncMuteUI();

  if (mode !== uiCache.mode) {
    uiCache.mode = mode;
    body.dataset.mode = mode;

    overlays.title.hidden = mode !== GAME_STATES.TITLE;
    overlays.pause.hidden = mode !== GAME_STATES.PAUSED;
    overlays.gameover.hidden = mode !== GAME_STATES.GAME_OVER;
    hudEl.hidden = mode !== GAME_STATES.PLAYING && mode !== GAME_STATES.PAUSED;

    if (mode !== GAME_STATES.PLAYING) {
      audio.updateLaser(false, 0, 0, 0);
    }
    if (mode === GAME_STATES.GAME_OVER) {
      clearHeldInputs();
      populateGameOver();
    }
  }

  if (mode === GAME_STATES.GAME_OVER) {
    populateGameOver();
  }

  if (mode === GAME_STATES.PLAYING || mode === GAME_STATES.PAUSED) {
    // Wave info (minions excluded from wave progress/remaining!)
    let waveAlive = 0;
    let spawnersAlive = 0;
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      if (e.orphaned || e.isMinion) continue;
      waveAlive += 1;
      if (e.type === 'spawner') spawnersAlive += 1;
    }

    const total = Math.max(1, state.waveTotalEnemies || 1);
    const remaining = Math.max(0, (state.enemiesToSpawn || 0) + waveAlive);
    const progress = state.waveState === 'intermission'
      ? 1
      : Math.max(0, Math.min(1, 1 - remaining / total));

    if (state.wave !== uiCache.wave) {
      uiCache.wave = state.wave;
      els.hudWaveNum.textContent = String(state.wave);
    }

    const remLabel = state.waveState === 'intermission' ? 'CLEARED' : `${remaining} LEFT`;
    if (remLabel !== uiCache.remaining) {
      uiCache.remaining = remLabel;
      els.hudRemaining.textContent = remLabel;
    }

    const hiveLabel = state.waveState !== 'intermission' && spawnersAlive > 0
      ? (spawnersAlive === 1 ? '1 HIVE' : `${spawnersAlive} HIVES`)
      : '';
    if (hiveLabel !== uiCache.hiveLabel) {
      uiCache.hiveLabel = hiveLabel;
      if (els.hudHiveTag) {
        els.hudHiveTag.hidden = !hiveLabel;
        if (hiveLabel) els.hudHiveTag.textContent = hiveLabel;
      }
    }

    const roundedProgress = Math.round(progress * 200) / 200;
    if (roundedProgress !== uiCache.waveProgress) {
      uiCache.waveProgress = roundedProgress;
      els.hudWaveBarFill.style.transform = `scaleX(${roundedProgress})`;
    }

    // Score & Best
    if (state.score !== uiCache.score) {
      uiCache.score = state.score;
      els.hudScore.textContent = String(state.score);
    }
    if (state.bestScore !== uiCache.best) {
      uiCache.best = state.bestScore;
      els.hudBest.textContent = String(state.bestScore);
    }

    // HP meter with delayed ghost bar
    const maxHp = Math.max(1, state.player.maxHp || 100);
    const hp = Math.max(0, Math.ceil(state.player.hp));
    const hpRatio = Math.max(0, Math.min(1, state.player.hp / maxHp));
    if (hpRatio < hpGhostRatio) {
      hpGhostHold = 0.25;
      if (dt > 0) {
        hpGhostRatio = Math.max(hpRatio, hpGhostRatio - dt * 0.2);
      }
    } else if (hpRatio > hpGhostRatio) {
      hpGhostRatio = hpRatio;
    }
    if (hpGhostHold > 0) {
      hpGhostHold = Math.max(0, hpGhostHold - dt);
    } else if (hpGhostRatio > hpRatio) {
      hpGhostRatio = Math.max(hpRatio, hpGhostRatio - dt * 0.9);
    }

    const hpText = `${hp} / ${maxHp}`;
    if (hpText !== uiCache.hpText) {
      uiCache.hpText = hpText;
      els.hudHpText.textContent = hpText;
    }
    const hpScale = Math.round(hpRatio * 200) / 200;
    if (hpScale !== uiCache.hpScale) {
      uiCache.hpScale = hpScale;
      els.hudHpFill.style.transform = `scaleX(${hpScale})`;
    }
    const ghostScale = Math.round(hpGhostRatio * 200) / 200;
    if (ghostScale !== uiCache.hpGhostScale) {
      uiCache.hpGhostScale = ghostScale;
      els.hudHpGhost.style.transform = `scaleX(${ghostScale})`;
    }
    const isLowHp = hpRatio < 0.35;
    if (isLowHp !== uiCache.hpLow) {
      uiCache.hpLow = isLowHp;
      els.hudHpWrap.classList.toggle('is-low', isLowHp);
    }

    // Weapon status meter
    const w = state.player.weapon;
    let wLabel = 'CHARGE';
    let wText = '100%';
    let wRatio = 1;
    let wOverheat = false;
    let wReady = false;
    let wMagView = false;
    let wReloading = false;
    let wLowAmmo = false;
    let wStorm = false;
    let wIgnited = false;
    let wRefund = false;
    let wBlasterRefund = false;
    let wShatterReady = false;
    let swordOverdrive = false;

    const cid = state.player.classId;
    if (cid === 'laser') {
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const maxC = Math.max(1, w.maxCharge || 100);
      const currC = w.charge ?? maxC;
      if (lastHudLaserCharge !== null && w.firing && (currC - lastHudLaserCharge) > 4) {
        laserRefundFlashTimer = 0.28;
      }
      if ((w.laserRefundFlash || 0) > 0) {
        laserRefundFlashTimer = Math.max(laserRefundFlashTimer, Math.min(0.32, w.laserRefundFlash));
      } else if (laserRefundFlashTimer > 0 && dt > 0) {
        laserRefundFlashTimer = Math.max(0, laserRefundFlashTimer - dt);
      }
      lastHudLaserCharge = currC;
      wRefund = laserRefundFlashTimer > 0.01;
      wRatio = Math.max(0, Math.min(1, currC / maxC));
      wLabel = 'CHARGE';
      wOverheat = Boolean(w.overheated);
      wText = wOverheat ? 'OVERHEAT' : `${Math.round(wRatio * 100)}%`;
      wReady = !wOverheat && wRatio >= 0.99;
    } else if (cid === 'sword') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const cd = Math.max(0.01, w.swordCooldown || 0.32);
      const timer = Math.max(0, w.swordTimer || 0);
      wRatio = Math.max(0, Math.min(1, 1 - timer / cd));
      wLabel = 'CLEAVE';
      wReady = timer <= 0.001;
      wText = wReady ? 'READY' : `${timer.toFixed(2)}s`;
      swordOverdrive = Boolean(w.specialActive || w.swordBuffActive);
    } else if (cid === 'blaster') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      const magSize = Math.max(1, w.magSize || 12);
      const ammo = Math.max(0, Math.min(magSize, w.ammo ?? magSize));
      const sCdNow = Math.max(0, w.specialCooldown || 0);
      wReloading = Boolean(w.reloading);
      if (!wReloading && lastHudBlasterAmmo !== null && ammo > lastHudBlasterAmmo) {
        blasterRefundFlashTimer = 0.26;
      }
      if (lastHudBlasterSpecialCd !== null && (lastHudBlasterSpecialCd - sCdNow) > Math.max(0.05, dt + 0.03)) {
        blasterRefundFlashTimer = 0.26;
      }
      if ((w.blasterRefundFlash || 0) > 0) {
        blasterRefundFlashTimer = Math.max(blasterRefundFlashTimer, Math.min(0.30, w.blasterRefundFlash));
      } else if (blasterRefundFlashTimer > 0 && dt > 0) {
        blasterRefundFlashTimer = Math.max(0, blasterRefundFlashTimer - dt);
      }
      lastHudBlasterAmmo = ammo;
      lastHudBlasterSpecialCd = sCdNow;
      wBlasterRefund = blasterRefundFlashTimer > 0.01;
      if (wReloading) {
        const reloadTotal = Math.max(0.01, w.reloadTime || 1.25);
        const reloadRem = Math.max(0, Math.min(reloadTotal, w.reloadTimer ?? 0));
        wLabel = 'RELOAD';
        wText = 'RELOADING';
        wRatio = Math.max(0, Math.min(1, 1 - reloadRem / reloadTotal));
        wMagView = false;
        wLowAmmo = false;
      } else {
        wLabel = 'AMMO';
        wText = `${ammo} / ${magSize}`;
        wRatio = ammo / magSize;
        wMagView = true;
        wLowAmmo = ammo <= 3;
        wReady = ammo === magSize;
        if (magSize !== uiCache.weaponMagSize || ammo !== uiCache.weaponAmmo) {
          ensureMagPips(magSize);
          uiCache.weaponMagSize = magSize;
          uiCache.weaponAmmo = ammo;
          for (let i = 0; i < magPipEls.length; i++) {
            magPipEls[i].classList.toggle('is-filled', i < ammo);
          }
        }
      }
    } else if (cid === 'mortar') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const cd = Math.max(0.01, CLASSES.mortar.cooldown || 0.68);
      const timer = Math.max(0, w.mortarTimer || 0);
      wRatio = Math.max(0, Math.min(1, 1 - timer / cd));
      wLabel = 'BREECH';
      wReady = timer <= 0.001;
      wText = wReady ? 'READY' : `${timer.toFixed(2)}s`;
    } else if (cid === 'tesla') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const cd = Math.max(0.01, CLASSES.tesla.cooldown || 0.34);
      const timer = Math.max(0, w.teslaTimer || 0);
      wRatio = Math.max(0, Math.min(1, 1 - timer / cd));
      wLabel = 'COIL';
      wReady = timer <= 0.001;
      wText = wReady ? 'READY' : `${timer.toFixed(2)}s`;
    } else if (cid === 'cryo') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const cryoDef = CLASSES.cryo;
      const thresh = cryoDef.specialPrimedThreshold ?? 0.45;
      const snap = getSnapshot(state);
      let primed = 0;
      if (snap && snap.weapon && typeof snap.weapon.primedCount === 'number' && Number.isFinite(snap.weapon.primedCount)) {
        primed = Math.max(0, Math.floor(snap.weapon.primedCount));
      } else {
        for (let i = 0; i < state.enemies.length; i++) {
          const e = state.enemies[i];
          if (!e || e.orphaned || (e.hp !== undefined && e.hp <= 0)) continue;
          if ((e.freezeTimer || 0) > 0 || (e.chill || 0) >= thresh) primed += 1;
        }
      }
      wLabel = 'PRIMED';
      wText = `${primed}`;
      wRatio = Math.max(0, Math.min(1, primed / 6));
      wReady = primed > 0;
      wShatterReady = primed > 0;
    } else if (cid === 'engineer') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const maxT = Math.max(1, CLASSES.engineer.maxTurrets || 3);
      const tActive = Math.max(0, Math.min(maxT, state.turrets ? state.turrets.length : 0));
      const mActive = Math.max(0, state.mines ? state.mines.length : 0);
      wLabel = 'SENTRY';
      wText = `${tActive}/${maxT} · ${mActive}M`;
      wRatio = tActive / maxT;
      wMagView = true;
      wReady = tActive === maxT;
      if (maxT !== uiCache.weaponMagSize || tActive !== uiCache.weaponAmmo) {
        ensureMagPips(maxT);
        uiCache.weaponMagSize = maxT;
        uiCache.weaponAmmo = tActive;
        for (let i = 0; i < magPipEls.length; i++) {
          magPipEls[i].classList.toggle('is-filled', i < tActive);
        }
      }
    } else if (cid === 'glaive') {
      lastHudLaserCharge = null;
      laserRefundFlashTimer = 0;
      lastHudBlasterAmmo = null;
      lastHudBlasterSpecialCd = null;
      blasterRefundFlashTimer = 0;
      const maxB = Math.max(1, CLASSES.glaive.maxBlades || 6);
      let docked = 0;
      if (state.blades) {
        for (let i = 0; i < state.blades.length; i++) {
          if (state.blades[i].state === 'orbit') docked += 1;
        }
      } else if (w.bladesDocked !== undefined) {
        docked = w.bladesDocked;
      }
      docked = Math.max(0, Math.min(maxB, docked));
      wIgnited = Boolean(w.specialActive || w.glaiveFireActive);
      wStorm = false;
      wLabel = 'BLADES';
      wText = `${docked} / ${maxB}`;
      wRatio = docked / maxB;
      wMagView = true;
      wReady = docked === maxB;
      if (maxB !== uiCache.weaponMagSize || docked !== uiCache.weaponAmmo) {
        ensureMagPips(maxB);
        uiCache.weaponMagSize = maxB;
        uiCache.weaponAmmo = docked;
        for (let i = 0; i < magPipEls.length; i++) {
          magPipEls[i].classList.toggle('is-filled', i < docked);
        }
      }
    }

    if (wLabel !== uiCache.weaponLabel) {
      uiCache.weaponLabel = wLabel;
      els.hudWeaponLabel.textContent = wLabel;
    }
    if (wText !== uiCache.weaponText) {
      uiCache.weaponText = wText;
      els.hudWeaponText.textContent = wText;
    }
    const wScale = Math.round(wRatio * 200) / 200;
    if (wScale !== uiCache.weaponScale) {
      uiCache.weaponScale = wScale;
      els.hudWeaponFill.style.transform = `scaleX(${wScale})`;
    }
    if (wOverheat !== uiCache.weaponOverheat) {
      uiCache.weaponOverheat = wOverheat;
      els.hudWeaponWrap.classList.toggle('is-overheat', wOverheat);
    }
    if (wReady !== uiCache.weaponReady) {
      uiCache.weaponReady = wReady;
      els.hudWeaponWrap.classList.toggle('is-ready', wReady);
    }
    if (wMagView !== uiCache.weaponMagView) {
      uiCache.weaponMagView = wMagView;
      els.hudWeaponWrap.classList.toggle('is-mag-view', wMagView);
      if (els.hudMagPips) els.hudMagPips.hidden = !wMagView;
    }
    if (wReloading !== uiCache.weaponReloading) {
      uiCache.weaponReloading = wReloading;
      els.hudWeaponWrap.classList.toggle('is-reloading', wReloading);
    }
    if (wLowAmmo !== uiCache.weaponLowAmmo) {
      uiCache.weaponLowAmmo = wLowAmmo;
      els.hudWeaponWrap.classList.toggle('is-low-ammo', wLowAmmo);
    }
    if (wStorm !== uiCache.weaponStorm) {
      uiCache.weaponStorm = wStorm;
      els.hudWeaponWrap.classList.toggle('is-storm', wStorm);
    }
    if (wIgnited !== uiCache.weaponIgnited) {
      uiCache.weaponIgnited = wIgnited;
      els.hudWeaponWrap.classList.toggle('is-ignited', wIgnited);
    }
    if (els.hudClassBadge && swordOverdrive !== uiCache.swordOverdrive) {
      uiCache.swordOverdrive = swordOverdrive;
      els.hudClassBadge.classList.toggle('is-overdrive', swordOverdrive);
    }
    if (wRefund !== uiCache.weaponRefund) {
      uiCache.weaponRefund = wRefund;
      els.hudWeaponWrap.classList.toggle('is-refund', wRefund);
    }
    if (wBlasterRefund !== uiCache.weaponBlasterRefund) {
      uiCache.weaponBlasterRefund = wBlasterRefund;
      els.hudWeaponWrap.classList.toggle('is-blaster-refund', wBlasterRefund);
    }
    if (els.hudSpecialWrap && wShatterReady !== uiCache.specialShatterReady) {
      uiCache.specialShatterReady = wShatterReady;
      els.hudSpecialWrap.classList.toggle('is-shatter-ready', wShatterReady);
    }

    // Special attack status meter
    if (els.hudSpecialWrap && els.hudSpecialText && els.hudSpecialFill) {
      const sCd = Math.max(0, w.specialCooldown || 0);
      const sMaxCd = Math.max(0.01, w.specialMaxCooldown || 3.5);
      const sActive = Boolean(w.specialActive || w.swordBuffActive || w.glaiveFireActive || (w.specialTimer && w.specialTimer > 0.001));
      const sReady = !sActive && sCd <= 0.001;
      const sCooling = !sActive && !sReady;
      const sRatio = sActive || sReady ? 1 : Math.max(0, Math.min(1, 1 - sCd / sMaxCd));
      const sText = sActive ? 'ACTIVE' : (sReady ? 'READY' : `${sCd.toFixed(1)}s`);

      if (sText !== uiCache.specialText) {
        uiCache.specialText = sText;
        els.hudSpecialText.textContent = sText;
      }
      const sScale = Math.round(sRatio * 200) / 200;
      if (sScale !== uiCache.specialScale) {
        uiCache.specialScale = sScale;
        els.hudSpecialFill.style.transform = `scaleX(${sScale})`;
      }
      if (sReady !== uiCache.specialReady) {
        uiCache.specialReady = sReady;
        els.hudSpecialWrap.classList.toggle('is-ready', sReady);
      }
      if (sActive !== uiCache.specialActive) {
        uiCache.specialActive = sActive;
        els.hudSpecialWrap.classList.toggle('is-active', sActive);
      }
      if (sCooling !== uiCache.specialCooling) {
        uiCache.specialCooling = sCooling;
        els.hudSpecialWrap.classList.toggle('is-cooling', sCooling);
      }
    }

    // Dash status meter
    if (els.hudDashWrap && els.hudDashText && els.hudDashFill) {
      const dTimer = Math.max(0, state.player.dashTimer || 0);
      const dCd = Math.max(0, state.player.dashCooldown || 0);
      const dMaxCd = Math.max(0.01, state.player.dashMaxCooldown || 1.35);
      const dDashing = dTimer > 0.001;
      const dReady = !dDashing && dCd <= 0.001;
      const dCooling = !dDashing && !dReady;
      const dRatio = dDashing || dReady ? 1 : Math.max(0, Math.min(1, 1 - dCd / dMaxCd));
      const dText = dDashing ? 'ACTIVE' : (dReady ? 'READY' : `${dCd.toFixed(1)}s`);

      if (dText !== uiCache.dashText) {
        uiCache.dashText = dText;
        els.hudDashText.textContent = dText;
      }
      const dScale = Math.round(dRatio * 200) / 200;
      if (dScale !== uiCache.dashScale) {
        uiCache.dashScale = dScale;
        els.hudDashFill.style.transform = `scaleX(${dScale})`;
      }
      if (dReady !== uiCache.dashReady) {
        uiCache.dashReady = dReady;
        els.hudDashWrap.classList.toggle('is-ready', dReady);
      }
      if (dDashing !== uiCache.dashDashing) {
        uiCache.dashDashing = dDashing;
        els.hudDashWrap.classList.toggle('is-dashing', dDashing);
      }
      if (dCooling !== uiCache.dashCooling) {
        uiCache.dashCooling = dCooling;
        els.hudDashWrap.classList.toggle('is-cooling', dCooling);
      }
    }

    // Center-top transient wave banner
    let bannerKey = 'hidden';
    let bTitle = '';
    let bSub = '';
    let bClear = false;
    let bVisible = false;

    if (state.waveState === 'intermission') {
      const healFrac = WAVE_CONFIG.clearHealFraction ?? 0.14;
      const healAmt = Math.round((state.player.maxHp || 100) * healFrac);
      bannerKey = `clear-${state.wave}`;
      bTitle = 'WAVE CLEARED';
      bSub = `+${healAmt} HP · NEXT WAVE IN ${Math.max(0.1, state.waveTimer || 0).toFixed(1)}s`;
      bClear = true;
      bVisible = true;
    } else if (state.waveBannerTimer > 0) {
      bannerKey = `wave-${state.wave}`;
      bTitle = `WAVE ${state.wave}`;
      bSub = `${state.waveTotalEnemies || 0} HOSTILES INBOUND`;
      bClear = false;
      bVisible = true;
    }

    if (bVisible) {
      if (bannerKey !== uiCache.bannerKey) {
        uiCache.bannerKey = bannerKey;
        uiCache.bannerSub = bSub;
        els.waveBannerTitle.textContent = bTitle;
        els.waveBannerSub.textContent = bSub;
        els.waveBanner.classList.toggle('is-clear', bClear);
      } else if (bSub !== uiCache.bannerSub) {
        uiCache.bannerSub = bSub;
        els.waveBannerSub.textContent = bSub;
      }
      els.waveBanner.classList.add('is-visible');
    } else if (uiCache.bannerKey !== 'hidden') {
      uiCache.bannerKey = 'hidden';
      uiCache.bannerSub = '';
      els.waveBanner.classList.remove('is-visible');
    }
  }

  updateCrosshair();
}

// Event Listeners
window.addEventListener('resize', handleResize);
window.addEventListener('blur', clearHeldInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearHeldInputs();
});

document.addEventListener('mouseleave', () => {
  pointerInside = false;
  input.mouseDown = false;
  updateCrosshair();
});

window.addEventListener('mousemove', (e) => {
  updatePointerCoords(e.clientX, e.clientY);
  updateCrosshair();
});

canvas.addEventListener('mousedown', (e) => {
  audio.unlock();
  updatePointerCoords(e.clientX, e.clientY);
  if (state.mode !== GAME_STATES.PLAYING) return;
  if (e.button === 0) {
    input.mouseDown = true;
    input.mousePressed = true;
  } else if (e.button === 2) {
    e.preventDefault();
    input.special = true;
    input.specialPressed = true;
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  input.mouseDown = false;
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  audio.unlock();

  const code = e.code;
  if (
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight' ||
    code === 'Space'
  ) {
    e.preventDefault();
  }

  keysDown.add(code);
  syncMovementInput();

  if (e.repeat) return;

  if (code === 'KeyM') {
    toggleMute();
    return;
  }

  const digitIdx = /^Digit([1-8])$/.exec(code);

  if (state.mode === GAME_STATES.TITLE) {
    if (digitIdx) selectClass(CLASS_IDS[Number(digitIdx[1]) - 1]);
    else if (code === 'KeyR') rerollPreviewMap();
    else if (code === 'Enter' || code === 'Space') launchNewRun({ freshSeed: false });
    return;
  }

  if (state.mode === GAME_STATES.PLAYING) {
    if (code === 'KeyP' || code === 'Escape') handleTogglePause();
    else if (code === 'KeyR') input.reload = true;
    else if (code === 'Space') {
      input.dash = true;
      input.dashPressed = true;
    } else if (code === 'KeyQ') {
      input.special = true;
      input.specialPressed = true;
    }
    return;
  }

  if (state.mode === GAME_STATES.PAUSED) {
    if (code === 'KeyP' || code === 'Escape') handleTogglePause();
    else if (code === 'KeyR') launchNewRun({ freshSeed: true });
    return;
  }

  if (state.mode === GAME_STATES.GAME_OVER) {
    if (digitIdx) selectClass(CLASS_IDS[Number(digitIdx[1]) - 1]);
    else if (code === 'Enter' || code === 'Space' || code === 'KeyR') {
      launchNewRun({ freshSeed: true });
    }
  }
});

window.addEventListener('keyup', (e) => {
  keysDown.delete(e.code);
  syncMovementInput();
});

// UI Button Handlers
for (const card of classCards) {
  card.addEventListener('click', () => {
    selectClass(card.dataset.class);
    card.blur();
  });
}

for (const pill of retryPills) {
  pill.addEventListener('click', () => {
    selectClass(pill.dataset.class);
    pill.blur();
  });
}

els.btnPlay.addEventListener('click', () => {
  els.btnPlay.blur();
  launchNewRun({ freshSeed: false });
});

els.btnReroll.addEventListener('click', () => {
  els.btnReroll.blur();
  rerollPreviewMap();
});

els.btnMute.addEventListener('click', () => {
  els.btnMute.blur();
  toggleMute();
});

els.btnPause.addEventListener('click', () => {
  els.btnPause.blur();
  handleTogglePause();
});

els.btnResume.addEventListener('click', () => {
  els.btnResume.blur();
  handleTogglePause();
});

els.btnRestart.addEventListener('click', () => {
  els.btnRestart.blur();
  launchNewRun({ freshSeed: true });
});

els.btnMenu.addEventListener('click', () => {
  els.btnMenu.blur();
  returnToTitle();
});

els.btnPauseMute.addEventListener('click', () => {
  els.btnPauseMute.blur();
  toggleMute();
});

els.btnRetry.addEventListener('click', () => {
  els.btnRetry.blur();
  launchNewRun({ freshSeed: true });
});

els.btnGameoverMenu.addEventListener('click', () => {
  els.btnGameoverMenu.blur();
  returnToTitle();
});

// Read-only debug/verification hook (zero mutation cheats)
window.__BULWARK__ = {
  getSnapshot: () => getSnapshot(state),
  getStateDebug: () => ({
    mode: state.mode,
    seed: state.seed,
    wave: state.wave,
    waveState: state.waveState,
    score: state.score,
    bestScore: state.bestScore,
    kills: state.kills,
    map: {
      cols: state.map.cols,
      rows: state.map.rows,
      wallRatio: state.map.wallRatio,
      wallCount: state.map.wallCount,
    },
    player: {
      ...state.player,
      weapon: { ...state.player.weapon },
    },
    cam: { ...state.cam },
    enemyCount: state.enemies.length,
    enemiesAlive: state.enemies.filter((e) => !e.isMinion && !e.orphaned).length,
    spawnersAlive: state.enemies.filter((e) => e.type === 'spawner' && !e.orphaned).length,
    minionsAlive: state.enemies.filter((e) => e.isMinion && !e.orphaned).length,
    enemiesToSpawn: state.enemiesToSpawn,
    waveTotalEnemies: state.waveTotalEnemies,
    projectileCount: state.projectiles.length,
    lobsCount: state.lobs ? state.lobs.length : 0,
    shockwavesCount: state.shockwaves ? state.shockwaves.length : 0,
    phaseTrailsCount: state.phaseTrails ? state.phaseTrails.length : 0,
    afterimagesCount: state.afterimages ? state.afterimages.length : 0,
    arcsCount: state.arcs ? state.arcs.length : 0,
    bladesCount: state.blades ? state.blades.length : 0,
    turretsCount: state.turrets ? state.turrets.length : 0,
    minesCount: state.mines ? state.mines.length : 0,
    fireTrailsCount: state.fireTrails ? state.fireTrails.length : 0,
    specialCooldown: state.player.weapon.specialCooldown || 0,
    specialActive: Boolean(state.player.weapon.specialActive),
    dashCooldown: state.player.dashCooldown || 0,
    dashTimer: state.player.dashTimer || 0,
    mortarCount: state.enemies.filter((e) => e.type === 'mortar').length,
    stuckEnemyCount: state.enemies.filter((e) => e.stuck).length,
    spawnLogCount: state.waveSpawnLog ? state.waveSpawnLog.length : 0,
  }),
};

// Frame loop
function frame(timestamp) {
  if (!lastFrameTime) lastFrameTime = timestamp;
  const rawDt = (timestamp - lastFrameTime) / 1000;
  lastFrameTime = timestamp;
  const dt = Math.min(0.05, Math.max(0, rawDt));

  const events = stepGame(state, dt, input);
  input.mousePressed = false;
  input.reload = false;
  input.special = false;
  input.specialPressed = false;
  input.dash = false;
  input.dashPressed = false;

  if (Array.isArray(events) && events.length > 0) {
    audio.handleEvents(events);
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.type === 'laser_refund') {
        laserRefundFlashTimer = 0.28;
      } else if (ev.type === 'blaster_refund') {
        blasterRefundFlashTimer = 0.26;
      }
    }
  }

  if (state.mode === GAME_STATES.PLAYING && state.player.classId === 'laser') {
    const w = state.player.weapon;
    const chargeRatio = Math.max(0, Math.min(1, (w.charge || 0) / Math.max(1, w.maxCharge || 100)));
    const lenSpan = Math.max(1, (w.laserMaxLen || 900) - (w.laserMinLen || 110));
    const lenRatio = Math.max(0, Math.min(1, ((w.laserLength || 0) - (w.laserMinLen || 110)) / lenSpan));
    const minW = w.laserMinWidth ?? 5;
    const maxW = w.laserMaxWidth ?? 24;
    const widthSpan = Math.max(1, maxW - minW);
    const widthRatio = Math.max(0, Math.min(1, ((w.laserWidth ?? minW) - minW) / widthSpan));
    audio.updateLaser(Boolean(w.firing), chargeRatio, lenRatio, widthRatio);
  } else {
    audio.updateLaser(false, 0, 0, 0);
  }

  renderer.render(state, state.time || timestamp / 1000);
  syncUI(dt);

  requestAnimationFrame(frame);
}

// Boot
handleResize();
syncUI(0);
requestAnimationFrame(frame);
