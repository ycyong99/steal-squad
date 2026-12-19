// Shared simulation code: map parsing, movement and wall collision.
// The server uses it to decide outcomes; the client uses the SAME code to
// predict its own movement, so the two agree tick-for-tick.

import mapJson from './map.json';

export const PLAYER_SPEED = 150; // world px per second
export const STEP_PX = Math.round(PLAYER_SPEED / 15); // px per tick at full stick (15 Hz)
export const PLAYER_HALF = 11; // player hitbox half-size (square), world px

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BaseInfo {
  index: number; // 0-based
  rect: Rect; // world px, covers all base tiles
  cx: number; // centre / spawn / stash point
  cy: number;
}

export interface GameMap {
  tile: number;
  cols: number;
  rows: number;
  width: number;
  height: number;
  solid: Uint8Array; // 1 = wall, per tile
  bases: BaseInfo[];
  lootTiles: { x: number; y: number }[]; // world px centres of '*' tiles
  labels: { id: string; x: number; y: number }[]; // world px
  rowsRaw: string[];
}

interface MapJson {
  tileSize: number;
  rows: string[];
  labels?: { id: string; x: number; y: number }[];
}

export function parseMap(json: MapJson): GameMap {
  const tile = json.tileSize;
  const rowsRaw = json.rows;
  const rows = rowsRaw.length;
  const cols = rowsRaw[0].length;
  const solid = new Uint8Array(cols * rows);
  const baseTiles = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
  const lootTiles: { x: number; y: number }[] = [];
  for (let y = 0; y < rows; y++) {
    const r = rowsRaw[y];
    if (r.length !== cols) throw new Error(`map row ${y} has length ${r.length}, expected ${cols}`);
    for (let x = 0; x < cols; x++) {
      const ch = r[x];
      if (ch === '#') solid[y * cols + x] = 1;
      else if (ch === '*') lootTiles.push({ x: x * tile + tile / 2, y: y * tile + tile / 2 });
      else if (ch >= '1' && ch <= '8') {
        const i = ch.charCodeAt(0) - 49;
        const b = baseTiles.get(i);
        if (!b) baseTiles.set(i, { x0: x, y0: y, x1: x, y1: y });
        else {
          b.x0 = Math.min(b.x0, x);
          b.y0 = Math.min(b.y0, y);
          b.x1 = Math.max(b.x1, x);
          b.y1 = Math.max(b.y1, y);
        }
      } else if (ch !== '.') throw new Error(`map has unknown tile '${ch}' at ${x},${y}`);
    }
  }
  const bases: BaseInfo[] = [];
  for (let i = 0; i < 8; i++) {
    const b = baseTiles.get(i);
    if (!b) break;
    const rect = { x: b.x0 * tile, y: b.y0 * tile, w: (b.x1 - b.x0 + 1) * tile, h: (b.y1 - b.y0 + 1) * tile };
    bases.push({ index: i, rect, cx: Math.round(rect.x + rect.w / 2), cy: Math.round(rect.y + rect.h / 2) });
  }
  if (bases.length < 2) throw new Error('map needs at least 2 bases (tiles 1 and 2)');
  const labels = (json.labels ?? []).map((l) => ({ id: l.id, x: l.x * tile, y: l.y * tile }));
  return { tile, cols, rows, width: cols * tile, height: rows * tile, solid, bases, lootTiles, labels, rowsRaw };
}

export const MAP: GameMap = parseMap(mapJson as MapJson);

/** Does a player-sized box centred at (x, y) overlap any wall tile? */
export function hitsWall(map: GameMap, x: number, y: number): boolean {
  const t = map.tile;
  const x0 = Math.floor((x - PLAYER_HALF) / t);
  const x1 = Math.floor((x + PLAYER_HALF - 1) / t);
  const y0 = Math.floor((y - PLAYER_HALF) / t);
  const y1 = Math.floor((y + PLAYER_HALF - 1) / t);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || ty < 0 || tx >= map.cols || ty >= map.rows) return true;
      if (map.solid[ty * map.cols + tx]) return true;
    }
  }
  return false;
}

/** Clamp a raw input vector (integers, -100..100) to length <= 100. */
export function clampInput(dx: number, dy: number): [number, number] {
  dx = Number.isFinite(dx) ? Math.trunc(dx) : 0;
  dy = Number.isFinite(dy) ? Math.trunc(dy) : 0;
  const len = Math.hypot(dx, dy);
  if (len > 100) {
    dx = Math.trunc((dx * 100) / len);
    dy = Math.trunc((dy * 100) / len);
  }
  return [dx, dy];
}

/**
 * Apply one tick of movement with wall collision. Integer in, integer out,
 * so client prediction and server simulation produce identical results.
 */
export function step(map: GameMap, x: number, y: number, dx: number, dy: number): [number, number] {
  [dx, dy] = clampInput(dx, dy);
  const mx = Math.round((dx * STEP_PX) / 100);
  const my = Math.round((dy * STEP_PX) / 100);
  if (mx !== 0) {
    let nx = x + mx;
    const s = Math.sign(mx);
    while (nx !== x && hitsWall(map, nx, y)) nx -= s;
    x = nx;
  }
  if (my !== 0) {
    let ny = y + my;
    const s = Math.sign(my);
    while (ny !== y && hitsWall(map, x, ny)) ny -= s;
    y = ny;
  }
  return [x, y];
}

export function inRect(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

/** Which base (index) is the point inside, or -1. */
export function baseAt(map: GameMap, x: number, y: number): number {
  for (const b of map.bases) if (inRect(b.rect, x, y)) return b.index;
  return -1;
}

/** Base assignment order: spreads players out (opposite corners first). */
export const BASE_ORDER = [0, 4, 2, 6, 1, 5, 3, 7];
