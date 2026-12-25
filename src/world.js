/**
 * Deterministic PRNG, procedural courtyard map generator, collision helpers,
 * wall raycasting, and off-screen spawn selection for BULWARK.
 */

import {
  MAP_COLS,
  MAP_ROWS,
  TILE_FLOOR,
  TILE_SIZE,
  TILE_WALL,
} from './config.js';

const PERIMETER_THICKNESS = 2;
const SPAWN_PLAZA_HALF = 4; // 9x9 guaranteed clear plaza centered at spawn tile
const MIN_CORRIDOR_TILES = 2; // Minimum Chebyshev clearance between distinct structures

/**
 * Deterministic Mulberry32 PRNG.
 * `int(min, max)` is inclusive on both ends.
 */
export function createRng(seed = 1) {
  const normalizedSeed = Number(seed) >>> 0;
  let state = normalizedSeed;

  function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function range(min, max) {
    return min + next() * (max - min);
  }

  function int(min, max) {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return lo + Math.floor(next() * (hi - lo + 1));
  }

  function pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(next() * arr.length)];
  }

  function chance(p) {
    return next() < p;
  }

  return {
    seed: normalizedSeed,
    next,
    range,
    int,
    pick,
    chance,
  };
}

function clampCoord(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Generate a deterministic basalt foundry courtyard grid map.
 * Uses BFS flood-fill from spawn at generation time ONLY to seal unreachable
 * closed pockets into solid walls (enemy runtime AI never pathfinds).
 */
export function generateMap(seed = 1) {
  const rng = createRng(seed);
  const cols = MAP_COLS;
  const rows = MAP_ROWS;
  const tileSize = TILE_SIZE;
  const width = cols * tileSize;
  const height = rows * tileSize;
  const grid = new Uint8Array(cols * rows);
  const variant = new Uint8Array(cols * rows);

  // 1. Perimeter walls (2 tiles thick)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (
        c < PERIMETER_THICKNESS ||
        c >= cols - PERIMETER_THICKNESS ||
        r < PERIMETER_THICKNESS ||
        r >= rows - PERIMETER_THICKNESS
      ) {
        grid[r * cols + c] = TILE_WALL;
      }
    }
  }

  const spawnCol = Math.floor(cols / 2);
  const spawnRow = Math.floor(rows / 2);

  // Keep the 9x9 central plaza completely open, plus a 1-tile breathing ring
  // so walls don't crowd the spawn edge.
  const plazaMinC = spawnCol - SPAWN_PLAZA_HALF;
  const plazaMaxC = spawnCol + SPAWN_PLAZA_HALF;
  const plazaMinR = spawnRow - SPAWN_PLAZA_HALF;
  const plazaMaxR = spawnRow + SPAWN_PLAZA_HALF;
  const plazaPad = 1;

  const innerMinC = PERIMETER_THICKNESS + MIN_CORRIDOR_TILES;
  const innerMaxC = cols - PERIMETER_THICKNESS - MIN_CORRIDOR_TILES - 1;
  const innerMinR = PERIMETER_THICKNESS + MIN_CORRIDOR_TILES;
  const innerMaxR = rows - PERIMETER_THICKNESS - MIN_CORRIDOR_TILES - 1;

  const interiorTotal =
    (cols - PERIMETER_THICKNESS * 2) * (rows - PERIMETER_THICKNESS * 2);
  const targetInteriorRatio = rng.range(0.175, 0.22);
  const targetInteriorWalls = Math.floor(interiorTotal * targetInteriorRatio);
  let interiorWallCount = 0;

  function inReservedPlaza(c, r) {
    return (
      c >= plazaMinC - plazaPad &&
      c <= plazaMaxC + plazaPad &&
      r >= plazaMinR - plazaPad &&
      r <= plazaMaxR + plazaPad
    );
  }

  function canPlaceTiles(tiles) {
    if (tiles.length === 0) return false;
    for (let i = 0; i < tiles.length; i++) {
      const { c, r } = tiles[i];
      if (c < innerMinC || c > innerMaxC || r < innerMinR || r > innerMaxR) {
        return false;
      }
      if (inReservedPlaza(c, r)) return false;

      // Ensure at least MIN_CORRIDOR_TILES (2) floor tiles between distinct structures
      for (let dr = -MIN_CORRIDOR_TILES; dr <= MIN_CORRIDOR_TILES; dr++) {
        for (let dc = -MIN_CORRIDOR_TILES; dc <= MIN_CORRIDOR_TILES; dc++) {
          const nc = c + dc;
          const nr = r + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) return false;
          if (grid[nr * cols + nc] === TILE_WALL) return false;
        }
      }
    }
    return true;
  }

  function stampTiles(tiles) {
    for (let i = 0; i < tiles.length; i++) {
      const idx = tiles[i].r * cols + tiles[i].c;
      if (grid[idx] !== TILE_WALL) {
        grid[idx] = TILE_WALL;
        interiorWallCount++;
      }
    }
  }

  // Structure builders return arrays of { c, r } relative to an anchor.
  function makeBar(horizontal, len, thick) {
    const tiles = [];
    for (let i = 0; i < len; i++) {
      for (let t = 0; t < thick; t++) {
        tiles.push(horizontal ? { c: i, r: t } : { c: t, r: i });
      }
    }
    return tiles;
  }

  function makePillar(w, h) {
    const tiles = [];
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        tiles.push({ c, r });
      }
    }
    return tiles;
  }

  function makeLBunker(armW, armH, flipX, flipY, thick) {
    const set = new Set();
    const tiles = [];
    const add = (c, r) => {
      const key = r * 100 + c;
      if (!set.has(key)) {
        set.add(key);
        tiles.push({ c, r });
      }
    };
    const xDir = flipX ? -1 : 1;
    const yDir = flipY ? -1 : 1;
    const originX = flipX ? armW - 1 : 0;
    const originY = flipY ? armH - 1 : 0;

    for (let i = 0; i < armW; i++) {
      for (let t = 0; t < thick; t++) {
        add(originX + i * xDir, originY + t * yDir);
      }
    }
    for (let j = 0; j < armH; j++) {
      for (let t = 0; t < thick; t++) {
        add(originX + t * xDir, originY + j * yDir);
      }
    }
    return tiles;
  }

  function makeUPocket(w, h, openDir) {
    // openDir: 0=North, 1=East, 2=South, 3=West
    // Inner cavity is always at least 3 wide / 3 deep so player and enemies fit cleanly.
    const tiles = [];
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const isTop = r === 0;
        const isBottom = r === h - 1;
        const isLeft = c === 0;
        const isRight = c === w - 1;

        if (openDir === 0 && (isBottom || isLeft || isRight)) tiles.push({ c, r });
        else if (openDir === 1 && (isTop || isBottom || isLeft)) tiles.push({ c, r });
        else if (openDir === 2 && (isTop || isLeft || isRight)) tiles.push({ c, r });
        else if (openDir === 3 && (isTop || isBottom || isRight)) tiles.push({ c, r });
      }
    }
    return tiles;
  }

  function makeBrokenDivider(horizontal, totalLen, gapLen, gapOffset) {
    const tiles = [];
    for (let i = 0; i < totalLen; i++) {
      if (i >= gapOffset && i < gapOffset + gapLen) continue;
      tiles.push(horizontal ? { c: i, r: 0 } : { c: 0, r: i });
    }
    return tiles;
  }

  function tryPlaceAt(shapeTiles, ac, ar) {
    const placed = shapeTiles.map((t) => ({ c: ac + t.c, r: ar + t.r }));
    if (!canPlaceTiles(placed)) return false;
    stampTiles(placed);
    return true;
  }

  function tryPlaceShape(shapeTiles) {
    let maxC = 0;
    let maxR = 0;
    for (let i = 0; i < shapeTiles.length; i++) {
      if (shapeTiles[i].c > maxC) maxC = shapeTiles[i].c;
      if (shapeTiles[i].r > maxR) maxR = shapeTiles[i].r;
    }
    const anchorMaxC = innerMaxC - maxC;
    const anchorMaxR = innerMaxR - maxR;
    if (anchorMaxC < innerMinC || anchorMaxR < innerMinR) return false;

    const ac = rng.int(innerMinC, anchorMaxC);
    const ar = rng.int(innerMinR, anchorMaxR);
    return tryPlaceAt(shapeTiles, ac, ar);
  }

  // Pass 1: rich mix of primary architectural structures
  const primaryAttempts = 1600;
  for (let i = 0; i < primaryAttempts && interiorWallCount < targetInteriorWalls; i++) {
    const roll = rng.next();
    let shape;
    if (roll < 0.24) {
      // U-shaped dead-end pocket (trap geometry)
      const openDir = rng.int(0, 3);
      const w = openDir === 0 || openDir === 2 ? rng.int(5, 7) : rng.int(4, 6);
      const h = openDir === 0 || openDir === 2 ? rng.int(4, 6) : rng.int(5, 7);
      shape = makeUPocket(w, h, openDir);
    } else if (roll < 0.44) {
      // L-bunker
      const thick = rng.chance(0.45) ? 2 : 1;
      shape = makeLBunker(
        rng.int(4, 7),
        rng.int(4, 7),
        rng.chance(0.5),
        rng.chance(0.5),
        thick,
      );
    } else if (roll < 0.68) {
      // Horizontal / vertical barrier bar
      const horizontal = rng.chance(0.5);
      const thick = rng.chance(0.45) ? 2 : 1;
      const len = thick === 2 ? rng.int(4, 7) : rng.int(4, 9);
      shape = makeBar(horizontal, len, thick);
    } else if (roll < 0.80) {
      // Broken room divider with 2-3 tile doorway
      const horizontal = rng.chance(0.5);
      const totalLen = rng.int(9, 13);
      const gapLen = rng.int(2, 3);
      const gapOffset = rng.int(2, totalLen - gapLen - 2);
      shape = makeBrokenDivider(horizontal, totalLen, gapLen, gapOffset);
    } else {
      // Fortified 2x2 (or 3x2 / 2x3 / 3x3) bastion pillar
      const w = rng.chance(0.45) ? 3 : 2;
      const h = rng.chance(0.4) ? 3 : 2;
      shape = makePillar(w, h);
    }
    tryPlaceShape(shape);
  }

  // Pass 2: deterministic shuffled scan for compact fill pillars/bars if still below 17%
  const minInteriorWalls = Math.floor(interiorTotal * 0.17);
  if (interiorWallCount < minInteriorWalls) {
    const anchors = [];
    for (let r = innerMinR; r <= innerMaxR - 1; r++) {
      for (let c = innerMinC; c <= innerMaxC - 1; c++) {
        if (!inReservedPlaza(c, r) && grid[r * cols + c] === TILE_FLOOR) {
          anchors.push({ c, r });
        }
      }
    }
    // Fisher-Yates shuffle with deterministic rng
    for (let i = anchors.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      const tmp = anchors[i];
      anchors[i] = anchors[j];
      anchors[j] = tmp;
    }

    const pillar3x2 = makePillar(3, 2);
    const pillar2x3 = makePillar(2, 3);
    const pillar2x2 = makePillar(2, 2);
    const bar3h = makeBar(true, 3, 1);
    const bar3v = makeBar(false, 3, 1);
    const bar2h = makeBar(true, 2, 1);
    const bar2v = makeBar(false, 2, 1);

    for (let i = 0; i < anchors.length && interiorWallCount < minInteriorWalls; i++) {
      const { c, r } = anchors[i];
      const opts = rng.chance(0.5)
        ? [pillar3x2, pillar2x3, pillar2x2, bar3h, bar3v, bar2h, bar2v]
        : [pillar2x3, pillar3x2, pillar2x2, bar3v, bar3h, bar2v, bar2h];
      for (let k = 0; k < opts.length; k++) {
        if (tryPlaceAt(opts[k], c, r)) break;
      }
    }
  }

  // Pass 3: guarantee the central 9x9 spawn plaza is clear floor
  for (let r = plazaMinR; r <= plazaMaxR; r++) {
    for (let c = plazaMinC; c <= plazaMaxC; c++) {
      grid[r * cols + c] = TILE_FLOOR;
    }
  }

  // 4. Map-gen ONLY BFS flood-fill from spawn: fill unreachable floor pockets
  const visited = new Uint8Array(cols * rows);
  const queue = new Int32Array(cols * rows);
  let head = 0;
  let tail = 0;
  const startIdx = spawnRow * cols + spawnCol;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const idx = queue[head++];
    const r = Math.floor(idx / cols);
    const c = idx - r * cols;

    if (c > 0) {
      const ni = idx - 1;
      if (!visited[ni] && grid[ni] === TILE_FLOOR) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (c + 1 < cols) {
      const ni = idx + 1;
      if (!visited[ni] && grid[ni] === TILE_FLOOR) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (r > 0) {
      const ni = idx - cols;
      if (!visited[ni] && grid[ni] === TILE_FLOOR) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (r + 1 < rows) {
      const ni = idx + cols;
      if (!visited[ni] && grid[ni] === TILE_FLOOR) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }

  let wallCount = 0;
  let floorCount = 0;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === TILE_FLOOR && !visited[i]) {
      grid[i] = TILE_WALL;
    }
    if (grid[i] === TILE_WALL) wallCount++;
    else floorCount++;
  }

  // 5. Deterministic tile visual variant (0..15)
  for (let i = 0; i < variant.length; i++) {
    variant[i] = rng.int(0, 15);
  }

  // 6. Non-blocking decorative floor props
  const props = [];
  const usedPropTiles = new Uint8Array(cols * rows);

  // Brass corner markers framing the central spawn plaza
  const markerOffsets = [
    [plazaMinC, plazaMinR, 0],
    [plazaMaxC, plazaMinR, Math.PI * 0.5],
    [plazaMaxC, plazaMaxR, Math.PI],
    [plazaMinC, plazaMaxR, Math.PI * 1.5],
    [spawnCol, plazaMinR, 0],
    [spawnCol, plazaMaxR, Math.PI],
    [plazaMinC, spawnRow, Math.PI * 1.5],
    [plazaMaxC, spawnRow, Math.PI * 0.5],
  ];
  for (let i = 0; i < markerOffsets.length; i++) {
    const [c, r, rot] = markerOffsets[i];
    const idx = r * cols + c;
    if (grid[idx] === TILE_FLOOR) {
      usedPropTiles[idx] = 1;
      props.push({
        x: (c + 0.5) * tileSize,
        y: (r + 0.5) * tileSize,
        kind: 'marker',
        rot,
        scale: 1,
      });
    }
  }

  // Scattered grates, cracks, rubble clusters, and foundry markers
  const propCount = rng.int(95, 135);
  let propAttempts = 0;
  while (props.length < propCount && propAttempts < propCount * 8) {
    propAttempts++;
    const c = rng.int(PERIMETER_THICKNESS, cols - PERIMETER_THICKNESS - 1);
    const r = rng.int(PERIMETER_THICKNESS, rows - PERIMETER_THICKNESS - 1);
    const idx = r * cols + c;
    if (grid[idx] !== TILE_FLOOR || usedPropTiles[idx]) continue;

    // Keep the immediate 3x3 center around spawn completely uncluttered
    if (Math.abs(c - spawnCol) <= 1 && Math.abs(r - spawnRow) <= 1) continue;

    const nearWall =
      grid[idx - 1] === TILE_WALL ||
      grid[idx + 1] === TILE_WALL ||
      grid[idx - cols] === TILE_WALL ||
      grid[idx + cols] === TILE_WALL;

    const roll = rng.next();
    let kind;
    let rot;
    let scale;
    let jitter = 7;

    if (nearWall && roll < 0.42) {
      kind = 'rubble';
      rot = rng.range(0, Math.PI * 2);
      scale = rng.range(0.75, 1.2);
      jitter = 8;
    } else if (roll < 0.28) {
      kind = 'grate';
      rot = rng.int(0, 3) * (Math.PI * 0.5);
      scale = rng.range(0.88, 1.08);
      jitter = 2;
    } else if (roll < 0.72) {
      kind = 'crack';
      rot = rng.range(0, Math.PI * 2);
      scale = rng.range(0.8, 1.25);
      jitter = 9;
    } else if (roll < 0.9) {
      kind = 'rubble';
      rot = rng.range(0, Math.PI * 2);
      scale = rng.range(0.7, 1.15);
      jitter = 8;
    } else {
      kind = 'marker';
      rot = rng.int(0, 3) * (Math.PI * 0.5);
      scale = rng.range(0.9, 1.05);
      jitter = 1;
    }

    usedPropTiles[idx] = 1;
    props.push({
      x: (c + 0.5) * tileSize + rng.range(-jitter, jitter),
      y: (r + 0.5) * tileSize + rng.range(-jitter, jitter),
      kind,
      rot,
      scale,
    });
  }

  return {
    seed: rng.seed,
    cols,
    rows,
    tileSize,
    width,
    height,
    grid,
    variant,
    props,
    spawn: {
      x: (spawnCol + 0.5) * tileSize,
      y: (spawnRow + 0.5) * tileSize,
    },
    wallCount,
    floorCount,
    wallRatio: wallCount / (cols * rows),
  };
}

/**
 * Tile lookup — out-of-bounds coordinates always return TILE_WALL.
 */
export function getTile(map, col, row) {
  if (col < 0 || row < 0 || col >= map.cols || row >= map.rows) {
    return TILE_WALL;
  }
  return map.grid[row * map.cols + col];
}

/**
 * Returns true if the world point (x, y) lies inside a solid wall or out of bounds.
 */
export function isSolidAt(map, x, y) {
  const col = Math.floor(x / map.tileSize);
  const row = Math.floor(y / map.tileSize);
  return getTile(map, col, row) === TILE_WALL;
}

/**
 * Returns true if a circle centered at (x, y) with given radius overlaps any wall tile.
 */
export function circleHitsWall(map, x, y, radius) {
  const ts = map.tileSize;
  const minCol = Math.floor((x - radius) / ts);
  const maxCol = Math.floor((x + radius) / ts);
  const minRow = Math.floor((y - radius) / ts);
  const maxRow = Math.floor((y + radius) / ts);
  const rSq = radius * radius;

  for (let row = minRow; row <= maxRow; row++) {
    const ty0 = row * ts;
    const ty1 = ty0 + ts;
    const cy = clampCoord(y, ty0, ty1);
    const dy = y - cy;
    const dySq = dy * dy;

    for (let col = minCol; col <= maxCol; col++) {
      if (getTile(map, col, row) !== TILE_WALL) continue;
      const tx0 = col * ts;
      const tx1 = tx0 + ts;
      const cx = clampCoord(x, tx0, tx1);
      const dx = x - cx;
      if (dx * dx + dySq < rSq) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Push-out circle-vs-tile-grid solver for PLAYER movement.
 * Resolving the deepest overlap first each sub-step lets the player glide
 * smoothly along walls and rounded corners without snagging on tile seams.
 */
export function resolveCircleWalls(map, x, y, radius) {
  const ts = map.tileSize;
  let px = x;
  let py = y;
  let hit = false;
  const rSq = radius * radius;

  for (let iter = 0; iter < 6; iter++) {
    const minCol = Math.floor((px - radius) / ts);
    const maxCol = Math.floor((px + radius) / ts);
    const minRow = Math.floor((py - radius) / ts);
    const maxRow = Math.floor((py + radius) / ts);

    let bestOverlap = 0;
    let bestPushX = 0;
    let bestPushY = 0;

    for (let row = minRow; row <= maxRow; row++) {
      const ty0 = row * ts;
      const ty1 = ty0 + ts;
      const cy = clampCoord(py, ty0, ty1);
      const dy = py - cy;

      for (let col = minCol; col <= maxCol; col++) {
        if (getTile(map, col, row) !== TILE_WALL) continue;
        const tx0 = col * ts;
        const tx1 = tx0 + ts;
        const cx = clampCoord(px, tx0, tx1);
        const dx = px - cx;
        const distSq = dx * dx + dy * dy;

        if (distSq >= rSq) continue;

        let overlap = 0;
        let nx = 0;
        let ny = 0;

        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          overlap = radius - dist;
          nx = dx / dist;
          ny = dy / dist;
        } else {
          // Center is inside the wall tile; push out via the nearest face.
          const penLeft = px - tx0;
          const penRight = tx1 - px;
          const penTop = py - ty0;
          const penBottom = ty1 - py;
          const minPen = Math.min(penLeft, penRight, penTop, penBottom);
          overlap = minPen + radius;
          if (minPen === penLeft) {
            nx = -1;
            ny = 0;
          } else if (minPen === penRight) {
            nx = 1;
            ny = 0;
          } else if (minPen === penTop) {
            nx = 0;
            ny = -1;
          } else {
            nx = 0;
            ny = 1;
          }
        }

        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestPushX = nx * overlap;
          bestPushY = ny * overlap;
        }
      }
    }

    if (bestOverlap <= 0) break;
    px += bestPushX;
    py += bestPushY;
    hit = true;
  }

  return { x: px, y: py, hit };
}

/**
 * Find the outward wall normal for a circle at (x, y) colliding with a wall.
 */
function findWallNormalAt(map, x, y, radius, fallbackDx, fallbackDy) {
  const ts = map.tileSize;
  const minCol = Math.floor((x - radius) / ts);
  const maxCol = Math.floor((x + radius) / ts);
  const minRow = Math.floor((y - radius) / ts);
  const maxRow = Math.floor((y + radius) / ts);

  let bestDistSq = Infinity;
  let bestNx = 0;
  let bestNy = 0;
  let found = false;

  for (let row = minRow; row <= maxRow; row++) {
    const ty0 = row * ts;
    const ty1 = ty0 + ts;
    const cy = clampCoord(y, ty0, ty1);
    const dy = y - cy;

    for (let col = minCol; col <= maxCol; col++) {
      if (getTile(map, col, row) !== TILE_WALL) continue;
      const tx0 = col * ts;
      const tx1 = tx0 + ts;
      const cx = clampCoord(x, tx0, tx1);
      const dx = x - cx;
      const distSq = dx * dx + dy * dy;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        found = true;
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          bestNx = dx / dist;
          bestNy = dy / dist;
        } else {
          const penLeft = x - tx0;
          const penRight = tx1 - x;
          const penTop = y - ty0;
          const penBottom = ty1 - y;
          const minPen = Math.min(penLeft, penRight, penTop, penBottom);
          if (minPen === penLeft) {
            bestNx = -1;
            bestNy = 0;
          } else if (minPen === penRight) {
            bestNx = 1;
            bestNy = 0;
          } else if (minPen === penTop) {
            bestNx = 0;
            bestNy = -1;
          } else {
            bestNx = 0;
            bestNy = 1;
          }
        }
      }
    }
  }

  if (found) return { nx: bestNx, ny: bestNy };
  const len = Math.hypot(fallbackDx, fallbackDy);
  if (len > 1e-8) return { nx: -fallbackDx / len, ny: -fallbackDy / len };
  return { nx: 0, ny: 0 };
}

/**
 * STRICT straight-ray movement for ENEMIES.
 * Advances strictly along (dx, dy) and binary-searches if the ray hits a wall,
 * stopping flush along the exact same ray. Zero sliding, zero corner wrapping,
 * zero tangential motion.
 */
export function moveAlongRayStoppingAtWall(map, x, y, dx, dy, radius) {
  if (dx === 0 && dy === 0) {
    return { x, y, blocked: false, hitNormalX: 0, hitNormalY: 0 };
  }

  // Already overlapping a wall — hold position strictly without sliding out.
  if (circleHitsWall(map, x, y, radius)) {
    const { nx, ny } = findWallNormalAt(map, x, y, radius, dx, dy);
    return { x, y, blocked: true, hitNormalX: nx, hitNormalY: ny };
  }

  const dist = Math.hypot(dx, dy);
  const maxStep = Math.max(4, Math.min(radius * 0.5, map.tileSize * 0.25));
  const steps = Math.max(1, Math.ceil(dist / maxStep));

  let tLo = 0;
  let tHi = 0;
  let hit = false;

  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    if (circleHitsWall(map, x + dx * t, y + dy * t, radius)) {
      tHi = t;
      hit = true;
      break;
    }
    tLo = t;
  }

  if (!hit) {
    return {
      x: x + dx,
      y: y + dy,
      blocked: false,
      hitNormalX: 0,
      hitNormalY: 0,
    };
  }

  // Binary search on [tLo, tHi] along the exact ray (x + dx*t, y + dy*t)
  for (let i = 0; i < 12; i++) {
    const mid = (tLo + tHi) * 0.5;
    if (circleHitsWall(map, x + dx * mid, y + dy * mid, radius)) {
      tHi = mid;
    } else {
      tLo = mid;
    }
  }

  const fx = x + dx * tLo;
  const fy = y + dy * tLo;
  const { nx, ny } = findWallNormalAt(
    map,
    x + dx * tHi,
    y + dy * tHi,
    radius,
    dx,
    dy,
  );

  return {
    x: fx,
    y: fy,
    blocked: true,
    hitNormalX: nx,
    hitNormalY: ny,
  };
}

/**
 * Exact 2D Amanatides & Woo DDA raycast against wall tiles.
 * Returns crisp entry coordinates, distance, entry normal, and tile indices.
 * (`step` is retained in the signature for API compatibility.)
 */
export function raycastWalls(map, x0, y0, x1, y1, _step = 4) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const totalDist = Math.hypot(dx, dy);
  const ts = map.tileSize;

  let col = Math.floor(x0 / ts);
  let row = Math.floor(y0 / ts);

  if (getTile(map, col, row) === TILE_WALL) {
    const invLen = totalDist > 1e-8 ? 1 / totalDist : 0;
    return {
      hit: true,
      x: x0,
      y: y0,
      dist: 0,
      normalX: -dx * invLen,
      normalY: -dy * invLen,
      col,
      row,
    };
  }

  if (totalDist <= 1e-8) {
    return {
      hit: false,
      x: x1,
      y: y1,
      dist: 0,
      normalX: 0,
      normalY: 0,
      col: -1,
      row: -1,
    };
  }

  const dirX = dx / totalDist;
  const dirY = dy / totalDist;

  const stepX = dirX > 0 ? 1 : dirX < 0 ? -1 : 0;
  const stepY = dirY > 0 ? 1 : dirY < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? ts / Math.abs(dirX) : Infinity;
  const tDeltaY = stepY !== 0 ? ts / Math.abs(dirY) : Infinity;

  let tMaxX =
    stepX > 0
      ? ((col + 1) * ts - x0) / dirX
      : stepX < 0
        ? (col * ts - x0) / dirX
        : Infinity;
  let tMaxY =
    stepY > 0
      ? ((row + 1) * ts - y0) / dirY
      : stepY < 0
        ? (row * ts - y0) / dirY
        : Infinity;

  while (true) {
    const nextT = Math.min(tMaxX, tMaxY);
    if (nextT > totalDist) break;

    if (Math.abs(tMaxX - tMaxY) < 1e-9) {
      // Exact grid corner crossing — block if either adjacent or diagonal tile is solid.
      const sideXSolid = getTile(map, col + stepX, row) === TILE_WALL;
      const sideYSolid = getTile(map, col, row + stepY) === TILE_WALL;
      const diagSolid = getTile(map, col + stepX, row + stepY) === TILE_WALL;

      if (sideXSolid || sideYSolid || diagSolid) {
        const hitCol = sideXSolid ? col + stepX : sideYSolid ? col : col + stepX;
        const hitRow = sideXSolid ? row : sideYSolid ? row + stepY : row + stepY;
        const nx = sideXSolid && !sideYSolid ? -stepX : sideYSolid && !sideXSolid ? 0 : -stepX * Math.SQRT1_2;
        const ny = sideYSolid && !sideXSolid ? -stepY : sideXSolid && !sideYSolid ? 0 : -stepY * Math.SQRT1_2;
        return {
          hit: true,
          x: x0 + dirX * nextT,
          y: y0 + dirY * nextT,
          dist: nextT,
          normalX: nx,
          normalY: ny,
          col: hitCol,
          row: hitRow,
        };
      }

      col += stepX;
      row += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
      continue;
    }

    let nx = 0;
    let ny = 0;
    let t = nextT;
    if (tMaxX < tMaxY) {
      t = tMaxX;
      tMaxX += tDeltaX;
      col += stepX;
      nx = -stepX;
    } else {
      t = tMaxY;
      tMaxY += tDeltaY;
      row += stepY;
      ny = -stepY;
    }

    if (getTile(map, col, row) === TILE_WALL) {
      let hx = x0 + dirX * t;
      let hy = y0 + dirY * t;
      if (nx === -1) hx = col * ts;
      else if (nx === 1) hx = (col + 1) * ts;
      if (ny === -1) hy = row * ts;
      else if (ny === 1) hy = (row + 1) * ts;

      return {
        hit: true,
        x: hx,
        y: hy,
        dist: t,
        normalX: nx,
        normalY: ny,
        col,
        row,
      };
    }
  }

  return {
    hit: false,
    x: x1,
    y: y1,
    dist: totalDist,
    normalX: 0,
    normalY: 0,
    col: -1,
    row: -1,
  };
}

/**
 * Returns true if there is an unobstructed line of sight between two points.
 */
export function hasLineOfSight(map, x0, y0, x1, y1) {
  return !raycastWalls(map, x0, y0, x1, y1).hit;
}

/**
 * Swept-circle line-of-sight check.
 * Samples the segment against wall tiles using `circleHitsWall` so callers
 * only take a direct straight line when the full body width clears every corner.
 */
export function hasCircleLineOfSight(map, x0, y0, x1, y1, radius) {
  if (radius <= 0) return hasLineOfSight(map, x0, y0, x1, y1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-6) {
    return !circleHitsWall(map, x0, y0, radius);
  }
  const step = Math.max(4, Math.min(radius * 0.5, map.tileSize * 0.25));
  const steps = Math.max(1, Math.ceil(dist / step));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (circleHitsWall(map, x0 + dx * t, y0 + dy * t, radius)) {
      return false;
    }
  }
  return true;
}

// 8-directional neighbor offsets and base traversal costs (cardinal=10, diagonal=14)
const WORLD_FLOW_DIRS = [
  [1, 0, 10, false],
  [-1, 0, 10, false],
  [0, 1, 10, false],
  [0, -1, 10, false],
  [1, 1, 14, true],
  [1, -1, 14, true],
  [-1, 1, 14, true],
  [-1, -1, 14, true],
];

const WORLD_FLOW_INF = 0x3fffffff;

/**
 * Build a corner-safe 8-directional Dijkstra flow field toward (targetX, targetY).
 * Diagonal steps are permitted ONLY when both flanking cardinal cells are floor,
 * and wall-adjacent tiles receive a gentle clearance penalty so paths swing wide
 * of corners and ride the center of corridors.
 */
export function buildFlowField(map, targetX, targetY) {
  const cols = map.cols;
  const rows = map.rows;
  const ts = map.tileSize;
  const total = cols * rows;

  let targetCol = clampCoord(Math.floor(targetX / ts), 0, cols - 1);
  let targetRow = clampCoord(Math.floor(targetY / ts), 0, rows - 1);

  // Snap to nearest open floor cell if the target point lands inside a wall.
  if (getTile(map, targetCol, targetRow) !== TILE_FLOOR) {
    let bestC = targetCol;
    let bestR = targetRow;
    let bestDistSq = Infinity;
    const maxRing = Math.max(cols, rows);
    for (let ring = 1; ring < maxRing; ring++) {
      let found = false;
      for (let dr = -ring; dr <= ring; dr++) {
        for (let dc = -ring; dc <= ring; dc++) {
          if (Math.abs(dc) !== ring && Math.abs(dr) !== ring) continue;
          const nc = targetCol + dc;
          const nr = targetRow + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          if (map.grid[nr * cols + nc] === TILE_FLOOR) {
            const dSq = dc * dc + dr * dr;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestC = nc;
              bestR = nr;
              found = true;
            }
          }
        }
      }
      if (found) break;
    }
    targetCol = bestC;
    targetRow = bestR;
  }

  // Gentle clearance penalty so routes prefer corridor centers over wall lips.
  const grid = map.grid;
  const wallPenalty = new Uint8Array(total);
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    const hasUp = r > 0;
    const hasDn = r + 1 < rows;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      if (grid[idx] !== TILE_FLOOR) continue;
      const hasL = c > 0;
      const hasR = c + 1 < cols;
      if (
        !hasL ||
        !hasR ||
        !hasUp ||
        !hasDn ||
        grid[idx - 1] === TILE_WALL ||
        grid[idx + 1] === TILE_WALL ||
        grid[idx - cols] === TILE_WALL ||
        grid[idx + cols] === TILE_WALL
      ) {
        wallPenalty[idx] = 2;
      } else if (
        grid[idx - cols - 1] === TILE_WALL ||
        grid[idx - cols + 1] === TILE_WALL ||
        grid[idx + cols - 1] === TILE_WALL ||
        grid[idx + cols + 1] === TILE_WALL
      ) {
        wallPenalty[idx] = 1;
      }
    }
  }

  const dist = new Int32Array(total);
  dist.fill(WORLD_FLOW_INF);
  const dirX = new Float32Array(total);
  const dirY = new Float32Array(total);

  // Preallocated Int32Array binary min-heap (zero GC allocations).
  const heapCap = total * 2 + 16;
  const heapIdx = new Int32Array(heapCap);
  const heapDist = new Int32Array(heapCap);
  let heapSize = 0;

  const dcs = [1, -1, 0, 0, 1, 1, -1, -1];
  const drs = [0, 0, 1, -1, 1, -1, 1, -1];
  const costs = [10, 10, 10, 10, 14, 14, 14, 14];

  const startIdx = targetRow * cols + targetCol;
  if (grid[startIdx] === TILE_FLOOR) {
    dist[startIdx] = 0;
    heapIdx[0] = startIdx;
    heapDist[0] = 0;
    heapSize = 1;
  }

  while (heapSize > 0) {
    const idx = heapIdx[0];
    const curDist = heapDist[0];
    heapSize--;
    if (heapSize > 0) {
      const lastIdx = heapIdx[heapSize];
      const lastDist = heapDist[heapSize];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        if (l >= heapSize) break;
        const r = l + 1;
        const smallest = r < heapSize && heapDist[r] < heapDist[l] ? r : l;
        if (heapDist[smallest] >= lastDist) break;
        heapIdx[i] = heapIdx[smallest];
        heapDist[i] = heapDist[smallest];
        i = smallest;
      }
      heapIdx[i] = lastIdx;
      heapDist[i] = lastDist;
    }

    if (curDist !== dist[idx]) continue;

    const r = (idx / cols) | 0;
    const c = idx - r * cols;
    const rowOff = r * cols;

    for (let k = 0; k < 8; k++) {
      const dc = dcs[k];
      const dr = drs[k];
      const nc = c + dc;
      const nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const nRowOff = nr * cols;
      const nIdx = nRowOff + nc;
      if (grid[nIdx] !== TILE_FLOOR) continue;
      if (k >= 4 && (grid[rowOff + nc] !== TILE_FLOOR || grid[nRowOff + c] !== TILE_FLOOR)) {
        continue;
      }

      const nextDist = curDist + costs[k] + wallPenalty[nIdx];
      if (nextDist < dist[nIdx]) {
        dist[nIdx] = nextDist;
        let hi = heapSize++;
        while (hi > 0) {
          const p = (hi - 1) >> 1;
          if (heapDist[p] <= nextDist) break;
          heapIdx[hi] = heapIdx[p];
          heapDist[hi] = heapDist[p];
          hi = p;
        }
        heapIdx[hi] = nIdx;
        heapDist[hi] = nextDist;
      }
    }
  }

  // Precompute per-cell corner-safe steepest-descent unit direction.
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      const curD = dist[idx];
      if (idx === startIdx || curD >= WORLD_FLOW_INF) continue;

      let bestDist = curD;
      let bestDc = 0;
      let bestDr = 0;
      for (let k = 0; k < 8; k++) {
        const dc = dcs[k];
        const dr = drs[k];
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const nRowOff = nr * cols;
        const nIdx = nRowOff + nc;
        if (grid[nIdx] !== TILE_FLOOR) continue;
        if (k >= 4 && (grid[rowOff + nc] !== TILE_FLOOR || grid[nRowOff + c] !== TILE_FLOOR)) {
          continue;
        }
        const nd = dist[nIdx];
        if (nd < bestDist) {
          bestDist = nd;
          bestDc = dc;
          bestDr = dr;
        }
      }

      if (bestDc !== 0 || bestDr !== 0) {
        const inv = bestDc !== 0 && bestDr !== 0 ? Math.SQRT1_2 : 1;
        dirX[idx] = bestDc * inv;
        dirY[idx] = bestDr * inv;
      }
    }
  }

  return {
    targetCol,
    targetRow,
    cols,
    rows,
    tileSize: ts,
    dist,
    dirX,
    dirY,
  };
}

/**
 * Find the corner-safe lowest-distance neighbor cell for (c, r).
 */
function worldBestFlowNeighbor(map, flow, c, r) {
  const { cols, rows, dist } = flow;
  const curIdx = r * cols + c;
  let bestDist = dist[curIdx];
  let bestC = c;
  let bestR = r;
  let found = false;

  for (let k = 0; k < 8; k++) {
    const [dc, dr, _cost, isDiag] = WORLD_FLOW_DIRS[k];
    const nc = c + dc;
    const nr = r + dr;
    if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
    const nIdx = nr * cols + nc;
    if (map.grid[nIdx] !== TILE_FLOOR) continue;
    if (
      isDiag &&
      (map.grid[r * cols + nc] !== TILE_FLOOR ||
        map.grid[nr * cols + c] !== TILE_FLOOR)
    ) {
      continue;
    }
    if (dist[nIdx] < bestDist) {
      bestDist = dist[nIdx];
      bestC = nc;
      bestR = nr;
      found = true;
    }
  }

  return found ? { c: bestC, r: bestR } : null;
}

/**
 * Sample a smooth, corner-safe unit steering vector from a flow field.
 * Uses 1–2 step lookahead guarded by `hasCircleLineOfSight` plus gentle wall
 * repulsion within `radius + 5` px so enemies smoothly clear outer corners
 * and never snag at shallow grazing angles.
 * Never returns (0, 0) on a reachable floor cell.
 */
export function sampleFlowDir(map, flow, x, y, radius = 14) {
  const { cols, rows, tileSize: ts, dist, targetCol, targetRow } = flow;
  const targetCenterX = (targetCol + 0.5) * ts;
  const targetCenterY = (targetRow + 0.5) * ts;

  const fallbackToTarget = () => {
    const fx = targetCenterX - x;
    const fy = targetCenterY - y;
    const fl = Math.hypot(fx, fy);
    return fl > 1e-6 ? { dx: fx / fl, dy: fy / fl } : { dx: 1, dy: 0 };
  };

  let c = clampCoord(Math.floor(x / ts), 0, cols - 1);
  let r = clampCoord(Math.floor(y / ts), 0, rows - 1);
  let idx = r * cols + c;

  // If center landed on a wall or unreachable cell, aim toward the best adjacent reachable floor cell.
  if (map.grid[idx] !== TILE_FLOOR || dist[idx] >= WORLD_FLOW_INF) {
    let bestD = WORLD_FLOW_INF;
    let bestC = -1;
    let bestR = -1;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dc === 0 && dr === 0) continue;
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const nIdx = nr * cols + nc;
        if (map.grid[nIdx] === TILE_FLOOR && dist[nIdx] < bestD) {
          bestD = dist[nIdx];
          bestC = nc;
          bestR = nr;
        }
      }
    }
    if (bestC >= 0) {
      const gx = (bestC + 0.5) * ts - x;
      const gy = (bestR + 0.5) * ts - y;
      const gl = Math.hypot(gx, gy);
      return gl > 1e-6 ? { dx: gx / gl, dy: gy / gl } : fallbackToTarget();
    }
    return fallbackToTarget();
  }

  if (c === targetCol && r === targetRow) {
    return fallbackToTarget();
  }

  // Follow steepest descent 1–2 steps ahead when the body circle clears every corner.
  const n1 = worldBestFlowNeighbor(map, flow, c, r);
  if (!n1) {
    return fallbackToTarget();
  }

  let goalX = (n1.c + 0.5) * ts;
  let goalY = (n1.r + 0.5) * ts;

  const checkRadius = Math.max(2, radius + 1);
  let curr = n1;
  for (let hop = 0; hop < 2; hop++) {
    if (curr.c === targetCol && curr.r === targetRow) break;
    const next = worldBestFlowNeighbor(map, flow, curr.c, curr.r);
    if (!next) break;
    const nx = (next.c + 0.5) * ts;
    const ny = (next.r + 0.5) * ts;
    if (hasCircleLineOfSight(map, x, y, nx, ny, checkRadius)) {
      goalX = nx;
      goalY = ny;
      curr = next;
    } else {
      break;
    }
  }

  let fx = goalX - x;
  let fy = goalY - y;
  let fl = Math.hypot(fx, fy);
  if (fl <= 1e-5) {
    // At current goal center: immediately look at the following cell center.
    const next = worldBestFlowNeighbor(map, flow, n1.c, n1.r);
    if (next) {
      fx = (next.c + 0.5) * ts - x;
      fy = (next.r + 0.5) * ts - y;
      fl = Math.hypot(fx, fy);
    }
    if (fl <= 1e-5) {
      return fallbackToTarget();
    }
  }
  let dirX = fx / fl;
  let dirY = fy / fl;

  // Subtle wall-surface repulsion so grazing angles glide cleanly away from lips/corners.
  const clearance = radius + 6;
  const minCol = Math.floor((x - clearance) / ts);
  const maxCol = Math.floor((x + clearance) / ts);
  const minRow = Math.floor((y - clearance) / ts);
  const maxRow = Math.floor((y + clearance) / ts);
  let repX = 0;
  let repY = 0;

  for (let wr = minRow; wr <= maxRow; wr++) {
    const ty0 = wr * ts;
    const ty1 = ty0 + ts;
    const cy = clampCoord(y, ty0, ty1);
    const dy = y - cy;
    for (let wc = minCol; wc <= maxCol; wc++) {
      if (getTile(map, wc, wr) !== TILE_WALL) continue;
      const tx0 = wc * ts;
      const tx1 = tx0 + ts;
      const cx = clampCoord(x, tx0, tx1);
      const dx = x - cx;
      const d = Math.hypot(dx, dy);
      if (d < clearance && d > 1e-6) {
        const w = (clearance - d) / clearance;
        repX += (dx / d) * w;
        repY += (dy / d) * w;
      }
    }
  }

  if (repX !== 0 || repY !== 0) {
    const repMag = Math.hypot(repX, repY);
    if (repMag > 1) {
      repX /= repMag;
      repY /= repMag;
    }
    // Limit repulsion strength so it never cancels forward progress along the flow vector.
    let weight = 0.42;
    let sx = dirX + repX * weight;
    let sy = dirY + repY * weight;
    let sl = Math.hypot(sx, sy);
    if (sl <= 1e-5 || (sx / sl) * dirX + (sy / sl) * dirY < 0.35) {
      weight = 0.18;
      sx = dirX + repX * weight;
      sy = dirY + repY * weight;
      sl = Math.hypot(sx, sy);
    }
    if (sl > 1e-5) {
      dirX = sx / sl;
      dirY = sy / sl;
    }
  }

  return { dx: dirX, dy: dirY };
}

/**
 * Pick an open spawn coordinate strictly outside the expanded camera viewport.
 * When `existingPoints` and `minSpacing` are supplied, prefers points separated
 * from previously placed wave mates so full-wave bursts fan out cleanly around the map.
 * Falls back gracefully to the best-spaced eligible cell when dense.
 */
export function findOffscreenSpawn(
  map,
  cam,
  radius,
  rng,
  maxAttempts = 160,
  existingPoints = null,
  minSpacing = 0,
) {
  const pad = Math.max(48, radius * 2 + 24);
  const vx0 = cam.x - pad;
  const vy0 = cam.y - pad;
  const vx1 = cam.x + cam.viewW + pad;
  const vy1 = cam.y + cam.viewH + pad;

  const isOutsideViewport = (x, y) => x < vx0 || x > vx1 || y < vy0 || y > vy1;
  const rand = rng && typeof rng.next === 'function' ? () => rng.next() : Math.random;
  const ts = map.tileSize;
  const checkRadius = radius + 2;
  const useSpacing =
    existingPoints && existingPoints.length > 0 && minSpacing > 0;
  const minSpacingSq = minSpacing * minSpacing;

  const hasSpacing = (x, y) => {
    if (!useSpacing) return true;
    for (let i = 0; i < existingPoints.length; i++) {
      const p = existingPoints[i];
      const dx = x - p.x;
      const dy = y - p.y;
      if (dx * dx + dy * dy < minSpacingSq) return false;
    }
    return true;
  };

  const minC = PERIMETER_THICKNESS;
  const maxC = map.cols - PERIMETER_THICKNESS - 1;
  const minR = PERIMETER_THICKNESS;
  const maxR = map.rows - PERIMETER_THICKNESS - 1;

  for (let i = 0; i < maxAttempts; i++) {
    const col = minC + Math.floor(rand() * (maxC - minC + 1));
    const row = minR + Math.floor(rand() * (maxR - minR + 1));
    if (map.grid[row * map.cols + col] !== TILE_FLOOR) continue;

    const x = (col + 0.5) * ts;
    const y = (row + 0.5) * ts;
    if (!isOutsideViewport(x, y)) continue;
    if (circleHitsWall(map, x, y, checkRadius)) continue;
    if (!hasSpacing(x, y)) continue;
    return { x, y };
  }

  // Deterministic full scan of eligible off-screen floor cells (sampled with rng).
  const spacedCandidates = [];
  const allCandidates = [];
  for (let row = minR; row <= maxR; row++) {
    const y = (row + 0.5) * ts;
    for (let col = minC; col <= maxC; col++) {
      if (map.grid[row * map.cols + col] !== TILE_FLOOR) continue;
      const x = (col + 0.5) * ts;
      if (!isOutsideViewport(x, y)) continue;
      if (circleHitsWall(map, x, y, checkRadius)) continue;
      allCandidates.push({ x, y });
      if (useSpacing && hasSpacing(x, y)) {
        spacedCandidates.push({ x, y });
      }
    }
  }

  if (allCandidates.length === 0) return null;

  if (useSpacing) {
    if (spacedCandidates.length > 0) {
      return spacedCandidates[Math.floor(rand() * spacedCandidates.length)];
    }
    // Dense fallback: choose the eligible cell farthest from existing points.
    let bestPt = allCandidates[0];
    let bestMinDistSq = -1;
    for (let i = 0; i < allCandidates.length; i++) {
      const c = allCandidates[i];
      let minDSq = Infinity;
      for (let j = 0; j < existingPoints.length; j++) {
        const p = existingPoints[j];
        const dx = c.x - p.x;
        const dy = c.y - p.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDSq) minDSq = dSq;
      }
      if (minDSq > bestMinDistSq) {
        bestMinDistSq = minDSq;
        bestPt = c;
      }
    }
    return bestPt;
  }

  return allCandidates[Math.floor(rand() * allCandidates.length)];
}

/**
 * Convenience helper to pick well-spaced off-screen spawn points for an entire wave burst.
 */
export function findOffscreenSpawnBatch(map, cam, radii, rng, maxAttempts = 160) {
  const placed = [];
  const results = [];
  for (let i = 0; i < radii.length; i++) {
    const r = radii[i];
    const spacing = Math.max(48, r * 2.8 + 12);
    const pt = findOffscreenSpawn(map, cam, r, rng, maxAttempts, placed, spacing);
    results.push(pt);
    if (pt) placed.push(pt);
  }
  return results;
}

/**
 * Find a safe non-overlapping open floor landing point for an entity ending a
 * wall-phasing movement (e.g. Sword Phase Dash). Searches forward along
 * (dirX, dirY) first, then expands outward over neighboring interior floor tiles.
 */
export function findSafeFloorNear(
  map,
  x,
  y,
  radius,
  dirX = 0,
  dirY = 0,
  maxSearch = 160,
) {
  const ts = map.tileSize;
  const cols = map.cols;
  const rows = map.rows;
  const hasPerimeter = cols > 6 && rows > 6;
  const padTiles = hasPerimeter ? PERIMETER_THICKNESS : 0;
  const minX = padTiles * ts + radius + 1;
  const maxX = map.width - padTiles * ts - radius - 1;
  const minY = padTiles * ts + radius + 1;
  const maxY = map.height - padTiles * ts - radius - 1;

  const bx = clampCoord(x, minX, maxX);
  const by = clampCoord(y, minY, maxY);

  if (!circleHitsWall(map, bx, by, radius)) {
    return { x: bx, y: by };
  }

  // 1. Prefer emerging forward along the dash direction.
  const dirLen = Math.hypot(dirX, dirY);
  const nx = dirLen > 1e-6 ? dirX / dirLen : 0;
  const ny = dirLen > 1e-6 ? dirY / dirLen : 0;

  if (dirLen > 1e-6) {
    for (let d = 4; d <= maxSearch; d += 4) {
      const cx = clampCoord(bx + nx * d, minX, maxX);
      const cy = clampCoord(by + ny * d, minY, maxY);
      if (!circleHitsWall(map, cx, cy, radius)) {
        return { x: cx, y: cy };
      }
    }
  }

  // 2. Expanding tile-ring search across interior floor cells (slight forward bias).
  const minC = padTiles;
  const maxC = cols - padTiles - 1;
  const minR = padTiles;
  const maxR = rows - padTiles - 1;
  const c0 = clampCoord(Math.floor(bx / ts), minC, maxC);
  const r0 = clampCoord(Math.floor(by / ts), minR, maxR);
  const maxRing = Math.max(cols, rows);

  for (let ring = 0; ring <= maxRing; ring++) {
    let bestPt = null;
    let bestScore = Infinity;

    for (let dr = -ring; dr <= ring; dr++) {
      for (let dc = -ring; dc <= ring; dc++) {
        if (ring > 0 && Math.abs(dc) !== ring && Math.abs(dr) !== ring) continue;
        const c = c0 + dc;
        const r = r0 + dr;
        if (c < minC || c > maxC || r < minR || r > maxR) continue;
        if (map.grid[r * cols + c] !== TILE_FLOOR) continue;

        const cx = (c + 0.5) * ts;
        const cy = (r + 0.5) * ts;
        if (circleHitsWall(map, cx, cy, radius)) continue;

        const dist = Math.hypot(cx - bx, cy - by);
        const forwardDot =
          dirLen > 1e-6 && dist > 1e-6
            ? ((cx - bx) * nx + (cy - by) * ny) / dist
            : 0;
        const score = dist - forwardDot * 8;
        if (score < bestScore) {
          bestScore = score;
          bestPt = { x: cx, y: cy };
        }
      }
    }

    if (bestPt) return bestPt;
  }

  if (map.spawn) return { x: map.spawn.x, y: map.spawn.y };
  return { x: bx, y: by };
}
