// Grid pathfinding over the tile map (BFS, 4-connected). Used by the server-side
// bots and by the headless test bot. Walls are the only obstacles.

import { MAP, hitsWall, type GameMap } from './sim';

export interface Point {
  x: number;
  y: number;
}

/** Breadth-first search from one tile: distance (in tiles) and parent of every reachable tile. */
export class DistanceField {
  readonly dist: Int16Array;
  readonly prev: Int32Array;
  readonly start: number;

  constructor(
    readonly map: GameMap,
    sx: number,
    sy: number,
  ) {
    const n = map.cols * map.rows;
    this.dist = new Int16Array(n).fill(-1);
    this.prev = new Int32Array(n).fill(-1);
    this.start = tileOf(map, sx, sy);
    const q = new Int32Array(n);
    let head = 0;
    let tail = 0;
    if (map.solid[this.start]) return;
    q[tail++] = this.start;
    this.dist[this.start] = 0;
    const cols = map.cols;
    const nbs = [1, -1, cols, -cols];
    while (head < tail) {
      const c = q[head++];
      const cx = c % cols;
      const d = this.dist[c] + 1;
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && cx + 1 >= cols) || (k === 1 && cx === 0)) continue;
        const nb = c + nbs[k];
        if (nb < 0 || nb >= n || map.solid[nb] || this.dist[nb] !== -1) continue;
        this.dist[nb] = d;
        this.prev[nb] = c;
        q[tail++] = nb;
      }
    }
  }

  /** Path length in tiles to a world point, or -1 if unreachable. */
  distanceTo(x: number, y: number): number {
    return this.dist[tileOf(this.map, x, y)];
  }

  /** Tile-centre waypoints to a world point, ending exactly on it; [] if unreachable. */
  pathTo(x: number, y: number): Point[] {
    const goal = tileOf(this.map, x, y);
    if (this.dist[goal] < 0) return [];
    const t = this.map.tile;
    const cols = this.map.cols;
    const out: Point[] = [];
    for (let c = goal; c !== -1; c = this.prev[c]) out.push({ x: (c % cols) * t + t / 2, y: ((c / cols) | 0) * t + t / 2 });
    out.reverse();
    out[out.length - 1] = { x, y };
    return out;
  }
}

export function tileOf(map: GameMap, x: number, y: number): number {
  const tx = Math.min(map.cols - 1, Math.max(0, Math.floor(x / map.tile)));
  const ty = Math.min(map.rows - 1, Math.max(0, Math.floor(y / map.tile)));
  return ty * map.cols + tx;
}

/** Can a player walk in a straight line from a to b without touching a wall (with a small margin)? */
export function clearLine(map: GameMap, a: Point, b: Point): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.ceil(len / 6);
  const m = 3; // margin so axis-separated movement does not snag on corners
  for (let i = 1; i <= steps; i++) {
    const x = Math.round(a.x + ((b.x - a.x) * i) / steps);
    const y = Math.round(a.y + ((b.y - a.y) * i) / steps);
    if (hitsWall(map, x - m, y - m) || hitsWall(map, x + m, y - m)) return false;
    if (hitsWall(map, x - m, y + m) || hitsWall(map, x + m, y + m)) return false;
  }
  return true;
}

/** Drop waypoints that can be reached in a straight line ("string pulling"). */
export function smoothPath(map: GameMap, from: Point, path: Point[]): Point[] {
  const out: Point[] = [];
  let cur = from;
  let i = 0;
  while (i < path.length) {
    let j = path.length - 1;
    while (j > i && !clearLine(map, cur, path[j])) j--;
    out.push(path[j]);
    cur = path[j];
    i = j + 1;
  }
  return out;
}

/** Convenience: smoothed path from one world point to another. */
export function findPath(sx: number, sy: number, tx: number, ty: number, map: GameMap = MAP): Point[] {
  const raw = new DistanceField(map, sx, sy).pathTo(tx, ty);
  return smoothPath(map, { x: sx, y: sy }, raw);
}

