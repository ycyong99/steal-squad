// Canvas 2D renderer: map, bases, items, players, camera.

import { PF, type RosterEntry } from '../worker/protocol';
import { MAP } from '../worker/sim';
import { PLAYER_COLOURS } from './config';
import type { ClientGame, ViewPlayer } from './game';

/** World pixels visible across the shorter side of the screen. */
const VIEW_SHORT_SIDE = 560;

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mapLayer: HTMLCanvasElement;
  private cam = { x: 0, y: 0 };
  private scale = 1;
  private dpr = 1;
  private lastFrame = performance.now();

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'game-canvas';
    parent.append(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.mapLayer = buildMapLayer();
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  dispose(): void {
    window.removeEventListener('resize', this.resize);
    this.canvas.remove();
  }

  private resize = (): void => {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.scale = Math.min(w, h) / VIEW_SHORT_SIDE;
  };

  draw(game: ClientGame, roster: RosterEntry[]): void {
    const now = performance.now();
    const dt = Math.min(100, now - this.lastFrame);
    this.lastFrame = now;
    const ctx = this.ctx;
    const cw = this.canvas.width / this.dpr;
    const ch = this.canvas.height / this.dpr;

    const players = game.interpolated(now);
    const mine = game.myRenderPos(now, dt);
    const me = players.find((p) => p.id === game.myId);
    if (me && mine) {
      me.x = mine.x;
      me.y = mine.y;
    }

    // Camera follows the local player, clamped to the map edges.
    if (me) {
      const vw = cw / this.scale;
      const vh = ch / this.scale;
      this.cam.x = clampCam(me.x, vw, MAP.width);
      this.cam.y = clampCam(me.y, vh, MAP.height);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#11121b';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const k = this.dpr * this.scale;
    ctx.setTransform(k, 0, 0, k, this.dpr * (cw / 2 - this.cam.x * this.scale), this.dpr * (ch / 2 - this.cam.y * this.scale));

    ctx.drawImage(this.mapLayer, 0, 0);
    this.drawBases(roster, game.myId);

    // Players: draw others first, local player on top.
    players.sort((a, b) => (a.id === game.myId ? 1 : b.id === game.myId ? -1 : a.y - b.y));
    for (const p of players) this.drawPlayer(p, roster, p.id === game.myId);
  }

  private drawBases(roster: RosterEntry[], myId: number): void {
    const ctx = this.ctx;
    for (const r of roster) {
      const b = MAP.bases[r.base];
      if (!b) continue;
      const col = colourOf(r.base);
      ctx.fillStyle = col + '33';
      ctx.fillRect(b.rect.x, b.rect.y, b.rect.w, b.rect.h);
      ctx.strokeStyle = col;
      ctx.lineWidth = r.id === myId ? 4 : 2;
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(b.rect.x + 2, b.rect.y + 2, b.rect.w - 4, b.rect.h - 4);
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(r.id === myId ? 'YOUR BASE' : r.name.toUpperCase(), b.cx, b.rect.y + 18);
    }
  }

  private drawPlayer(p: ViewPlayer, roster: RosterEntry[], isMe: boolean): void {
    const ctx = this.ctx;
    const r = roster.find((q) => q.id === p.id);
    const col = colourOf(r?.base ?? 0);
    const away = !(p.flags & PF.Connected);
    ctx.globalAlpha = away ? 0.35 : 1;

    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 11, 12, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // Body.
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = isMe ? 3 : 2;
    ctx.strokeStyle = isMe ? '#ffffff' : 'rgba(0,0,0,0.6)';
    ctx.stroke();
    // Eyes.
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(p.x - 4.5, p.y - 3, 3.5, 0, Math.PI * 2);
    ctx.arc(p.x + 4.5, p.y - 3, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.beginPath();
    ctx.arc(p.x - 4.5, p.y - 2.5, 1.7, 0, Math.PI * 2);
    ctx.arc(p.x + 4.5, p.y - 2.5, 1.7, 0, Math.PI * 2);
    ctx.fill();

    // Name tag.
    if (r) {
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(r.name, p.x, p.y + 28);
      ctx.fillStyle = '#fff';
      ctx.fillText(r.name, p.x, p.y + 28);
    }
    ctx.globalAlpha = 1;
  }
}

function clampCam(c: number, view: number, size: number): number {
  if (view >= size) return size / 2;
  return Math.max(view / 2, Math.min(size - view / 2, c));
}

export function colourOf(base: number): string {
  return PLAYER_COLOURS[base % PLAYER_COLOURS.length];
}

/** Floor and walls never change, so draw them once to an offscreen canvas. */
function buildMapLayer(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = MAP.width;
  c.height = MAP.height;
  const ctx = c.getContext('2d')!;
  const t = MAP.tile;
  for (let y = 0; y < MAP.rows; y++) {
    for (let x = 0; x < MAP.cols; x++) {
      const solid = MAP.solid[y * MAP.cols + x];
      if (solid) {
        ctx.fillStyle = '#3b3f5e';
        ctx.fillRect(x * t, y * t, t, t);
        ctx.fillStyle = '#4c5178';
        ctx.fillRect(x * t, y * t, t, 6);
      } else {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#23263a' : '#25283d';
        ctx.fillRect(x * t, y * t, t, t);
      }
    }
  }
  return c;
}
