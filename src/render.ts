// Canvas 2D renderer: map, bases, items, players, camera.

import { BLACKOUT_SECONDS, EMOTES, PF, TICK_HZ, Tier, stashValue, type RosterEntry, type Snapshot } from '../worker/protocol';
import { MAP } from '../worker/sim';
import { ITEM_COLOURS, MAP_COLOURS, MAP_LABELS, PLAYER_COLOURS } from './config';
import type { ClientGame, ViewPlayer } from './game';
import { settings } from './settings';

/** World pixels visible across the shorter side of the screen. */
const VIEW_SHORT_SIDE = 500;

// ---- lights-out finale (client-side render effect only)
/**
 * Resolution of the darkness mask as a fraction of CSS pixels. The mask is only
 * soft gradients, so a quarter-resolution canvas scaled up looks the same.
 * Measured: lowering it further gains nothing; the cost is in how many screen
 * pixels the scaled mask covers, which is why it is only blitted around the
 * lit spots and the rest of the screen gets a plain fill (see drawBlackout).
 */
const DARK_RES = 0.25;
/** Radius you can see around yourself: 2.5 tiles fully lit, fading out to ~3.5 tiles. */
const SIGHT_RADIUS = 2.5 * MAP.tile;
const DARK_FADE_MS = 1500; // lights dim smoothly instead of snapping off
const DARKNESS = 0.94; // overlay opacity: near-black
const DARKNESS_REDUCED = 0.6; // "Softer lights-out" setting: about 40% brightness

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mapLayer: HTMLCanvasElement;
  private cam = { x: 0, y: 0 };
  private scale = 1;
  private dpr = 1;
  private lastFrame = performance.now();
  private shakeAmt = 0;
  private emotes = new Map<number, { id: number; at: number }>();
  private dark = document.createElement('canvas');
  private darkCtx = this.dark.getContext('2d')!;
  private holeSprite = makeHoleSprite();
  private glowSprites = ITEM_COLOURS.map((c) => makeGlowSprite(c[1], 0xcc));
  private stashGlows = PLAYER_COLOURS.map((c) => makeGlowSprite(c, 0x66));
  private blackoutSince = 0;

  /** Kick the camera. Decays quickly. */
  shake(amount: number): void {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
  }

  addEmote(player: number, id: number): void {
    this.emotes.set(player, { id, at: performance.now() });
  }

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

    // Camera follows the local player, clamped to the map edges. A spectator
    // (joined mid-series) follows whoever has the biggest stash.
    const focus: ViewPlayer | undefined = me ?? leader(players, game.latest);
    if (focus) {
      const vw = cw / this.scale;
      const vh = ch / this.scale;
      // In portrait the thumb covers the bottom of the screen, so keep the
      // player in the upper part of the view.
      const lead = ch > cw ? vh * 0.12 : 0;
      this.cam.x = clampCam(focus.x, vw, MAP.width);
      this.cam.y = clampCam(focus.y + lead, vh, MAP.height);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#11121b';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const k = this.dpr * this.scale;
    let sx = 0;
    let sy = 0;
    if (this.shakeAmt > 0.3) {
      sx = (Math.random() * 2 - 1) * this.shakeAmt;
      sy = (Math.random() * 2 - 1) * this.shakeAmt;
      this.shakeAmt *= Math.pow(0.002, dt / 1000);
    } else this.shakeAmt = 0;
    ctx.setTransform(
      k,
      0,
      0,
      k,
      this.dpr * (cw / 2 - this.cam.x * this.scale + sx),
      this.dpr * (ch / 2 - this.cam.y * this.scale + sy),
    );

    ctx.drawImage(this.mapLayer, 0, 0);
    this.drawBases(roster, game.myId);
    const snap = game.latest;
    if (snap) {
      this.drawStashes(snap, now);
      for (const it of snap.items) drawItem(ctx, it.x, it.y, it.t, 1, now);
    }

    // Players: draw others first, local player on top.
    players.sort((a, b) => (a.id === game.myId ? 1 : b.id === game.myId ? -1 : a.y - b.y));
    for (const p of players) this.drawPlayer(p, roster, p.id === game.myId);
    for (const p of players) this.drawEmote(p, now);

    const lightsOut = snap?.phase === 'playing' && snap.timeLeft <= BLACKOUT_SECONDS * TICK_HZ;
    if (!lightsOut) this.blackoutSince = 0;
    else if (snap) {
      if (!this.blackoutSince) this.blackoutSince = now;
      // Screen position (CSS px) of world point (0, 0).
      const ox = cw / 2 - this.cam.x * this.scale + sx;
      const oy = ch / 2 - this.cam.y * this.scale + sy;
      this.drawBlackout(now, focus, players, snap, roster, cw, ch, ox, oy);
    }
  }

  /**
   * Lights out: draw a dark layer on a small offscreen canvas, punch soft holes
   * in it with destination-out (you, every stash, every carried item), scale it
   * over the scene, then add the stash and loot glows on top.
   */
  private drawBlackout(
    now: number,
    focus: ViewPlayer | undefined,
    players: ViewPlayer[],
    snap: Snapshot,
    roster: RosterEntry[],
    cw: number,
    ch: number,
    ox: number,
    oy: number,
  ): void {
    const t = Math.min(1, (now - this.blackoutSince) / DARK_FADE_MS);
    const ease = t * t * (3 - 2 * t);
    const w = Math.max(1, Math.ceil(cw * DARK_RES));
    const h = Math.max(1, Math.ceil(ch * DARK_RES));
    if (this.dark.width !== w || this.dark.height !== h) {
      this.dark.width = w;
      this.dark.height = h;
    }
    const alpha = (settings.reducedDarkness ? DARKNESS_REDUCED : DARKNESS) * ease;
    const darkFill = `rgba(4,5,12,${alpha})`;

    // Lit spots in screen CSS px: you, every stash, every carried item.
    const far = Math.max(cw, ch) / this.scale;
    const spots: { x: number; y: number; r: number; a: number }[] = [];
    const spot = (wx: number, wy: number, worldR: number, strength: number) =>
      spots.push({ x: ox + wx * this.scale, y: oy + wy * this.scale, r: worldR * this.scale, a: strength });
    // Your own light starts screen-wide and closes in to the sight radius.
    if (focus) spot(focus.x, focus.y, (far + (SIGHT_RADIUS - far) * ease) * 1.4, 1);
    for (const st of snap.stashes) {
      const b = MAP.bases[st.b];
      if (b) spot(b.cx, b.cy, 72, 0.8);
    }
    for (const p of players) if (p.carry >= 0) spot(p.x, p.y - 30, 30, 0.9);

    // 1. Mask: dark everywhere, soft holes punched out with destination-out.
    const d = this.darkCtx;
    d.globalCompositeOperation = 'copy';
    d.globalAlpha = 1;
    d.fillStyle = darkFill;
    d.fillRect(0, 0, w, h);
    d.globalCompositeOperation = 'destination-out';
    for (const sp of spots) {
      const R = sp.r * DARK_RES;
      d.globalAlpha = sp.a;
      d.drawImage(this.holeSprite, sp.x * DARK_RES - R, sp.y * DARK_RES - R, 2 * R, 2 * R);
    }
    d.globalCompositeOperation = 'source-over';
    d.globalAlpha = 1;

    // 2. Composite. Only the boxes around lit spots need the scaled mask; the rest of
    //    the screen is uniformly dark and gets a plain fill, which is far cheaper.
    const dpr = this.dpr;
    const boxes = mergeBoxes(
      spots.map((sp) => clipBox(sp.x - sp.r, sp.y - sp.r, sp.x + sp.r, sp.y + sp.r, cw, ch, dpr)).filter((b) => b !== null),
    );
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(0, 0, this.canvas.width, this.canvas.height);
    for (const b of boxes) ctx.rect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    ctx.fillStyle = darkFill;
    ctx.fill('evenodd');
    ctx.imageSmoothingEnabled = true;
    const m = DARK_RES / dpr; // device px -> mask px
    for (const b of boxes) {
      ctx.drawImage(this.dark, b.x0 * m, b.y0 * m, (b.x1 - b.x0) * m, (b.y1 - b.y0) * m, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    }
    ctx.restore();

    // 3. Glows (world space). Stashes glow in their owner's colour so they stay findable.
    ctx.globalCompositeOperation = 'lighter';
    const pulse = 0.75 + 0.25 * Math.sin(now / 300);
    ctx.globalAlpha = ease * pulse;
    for (const st of snap.stashes) {
      const b = MAP.bases[st.b];
      if (!b) continue;
      const base = roster.find((r) => r.id === st.o)?.base ?? st.b;
      ctx.drawImage(this.stashGlows[base % this.stashGlows.length], b.cx - 90, b.cy - 90, 180, 180);
    }
    // Carried loot is redrawn on top of the dark with a halo: a laden thief shows from afar.
    ctx.globalAlpha = ease;
    for (const p of players) {
      if (p.carry >= 0) ctx.drawImage(this.glowSprites[p.carry], p.x - 40, p.y - 70, 80, 80);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    for (const p of players) {
      if (p.carry < 0) continue;
      drawItem(ctx, p.x, p.y - 30 + Math.sin(now / 150) * 2, p.carry as Tier, 1.1, now);
    }
  }

  /** Emote bubble above a player's head for 2.5 s, with a little pop-in. */
  private drawEmote(p: ViewPlayer, now: number): void {
    const e = this.emotes.get(p.id);
    if (!e) return;
    const age = now - e.at;
    if (age > 2500) {
      this.emotes.delete(p.id);
      return;
    }
    const ctx = this.ctx;
    const pop = age < 150 ? age / 150 : 1;
    const fade = age > 2100 ? 1 - (age - 2100) / 400 : 1;
    const y = p.y - 52 - Math.min(age, 2500) * 0.004;
    ctx.globalAlpha = fade;
    ctx.save();
    ctx.translate(p.x, y);
    ctx.scale(pop, pop);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(0, 0, 19, 0, Math.PI * 2);
    ctx.moveTo(-6, 15);
    ctx.lineTo(0, 26);
    ctx.lineTo(6, 15);
    ctx.fill();
    ctx.font = '24px system-ui, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(EMOTES[e.id] ?? '', 0, 1);
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
    ctx.globalAlpha = 1;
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
    const frozen = (p.flags & PF.Frozen) !== 0;
    const immune = !frozen && (p.flags & PF.Immune) !== 0;
    ctx.globalAlpha = away ? 0.35 : immune && Math.floor(performance.now() / 90) % 2 === 0 ? 0.45 : 1;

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

    // Frozen: ice shell.
    if (frozen) {
      ctx.fillStyle = 'rgba(160,220,255,0.55)';
      ctx.strokeStyle = '#d8f3ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rr = i % 2 === 0 ? 19 : 15;
        ctx.lineTo(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fff';
      ctx.fillText('❄', p.x, p.y - 20);
    }

    // Steal progress ring, visible to everyone.
    if (p.flags & PF.Stealing) {
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 21, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#ffd23f';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 21, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * p.steal) / 100);
      ctx.stroke();
    }

    // Name tag.
    if (r) {
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(r.name, p.x, p.y + 28);
      ctx.fillStyle = '#fff';
      ctx.fillText(r.name, p.x, p.y + 28);
      if (r.isBot) {
        ctx.font = 'bold 9px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(p.x - 12, p.y + 32, 24, 11);
        ctx.fillStyle = '#c8cbe0';
        ctx.fillText('BOT', p.x, p.y + 41);
      }
    }
    // Carried item floats above the head, visible to everyone.
    if (p.carry >= 0) {
      const bob = Math.sin(performance.now() / 150) * 2;
      drawItem(ctx, p.x, p.y - 30 + bob, p.carry as Tier, 1.1, performance.now());
    }
    ctx.globalAlpha = 1;
  }

  /** Each base shows its stash as a pile; the top item (next to be stolen) pulses. */
  private drawStashes(snap: Snapshot, now: number): void {
    const ctx = this.ctx;
    for (const st of snap.stashes) {
      const b = MAP.bases[st.b];
      if (!b) continue;
      const n = st.t.length;
      const shown = Math.min(n, STASH_SLOTS.length);
      for (let k = 0; k < shown; k++) {
        const idx = n - shown + k; // newest items on top of the pile
        const [ox, oy] = STASH_SLOTS[shown - 1 - k];
        drawItem(ctx, b.cx + ox, b.cy + oy, st.t[idx], 0.85, now);
      }
      if (n > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(now / 200);
        ctx.strokeStyle = `rgba(255,255,255,${0.35 + 0.5 * pulse})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(b.cx, b.cy, 15, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.font = 'bold 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      const label = `${stashValue(st.t)} pts`;
      ctx.strokeText(label, b.cx, b.rect.y + b.rect.h - 8);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, b.cx, b.rect.y + b.rect.h - 8);
    }
  }
}

/** Offsets of stash items around the base centre; slot 0 is the top (centre). */
const STASH_SLOTS: [number, number][] = (() => {
  const out: [number, number][] = [[0, 0]];
  for (const r of [26, 50]) {
    const count = r === 26 ? 8 : 14;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 - Math.PI / 2;
      out.push([Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r * 0.8)]);
    }
  }
  return out;
})();

/** Items are distinct by shape AND colour: coin (common), gem (rare), star (legendary). */
export function drawItem(ctx: CanvasRenderingContext2D, x: number, y: number, t: Tier, s: number, now: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  const [main, light, edge] = ITEM_COLOURS[t];
  if (t === Tier.Common) {
    ctx.fillStyle = main;
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.arc(-1, -1, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.stroke();
  } else if (t === Tier.Rare) {
    ctx.fillStyle = main;
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(10, -2);
    ctx.lineTo(0, 12);
    ctx.lineTo(-10, -2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(5, -2);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, -2);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(10, -2);
    ctx.lineTo(0, 12);
    ctx.lineTo(-10, -2);
    ctx.closePath();
    ctx.stroke();
  } else {
    const glow = 10 + 6 * Math.sin(now / 160);
    ctx.shadowColor = light;
    ctx.shadowBlur = glow;
    ctx.fillStyle = main;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 15 : 6.5;
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** CSS-px box -> whole device pixels, clipped to the screen; null if off-screen. */
function clipBox(x0: number, y0: number, x1: number, y1: number, cw: number, ch: number, dpr: number): Box | null {
  const b = {
    x0: Math.max(0, Math.floor(x0 * dpr)),
    y0: Math.max(0, Math.floor(y0 * dpr)),
    x1: Math.min(Math.ceil(cw * dpr), Math.ceil(x1 * dpr)),
    y1: Math.min(Math.ceil(ch * dpr), Math.ceil(y1 * dpr)),
  };
  return b.x1 > b.x0 && b.y1 > b.y0 ? b : null;
}

/** Merge overlapping boxes so none overlap (the even-odd fill needs disjoint holes). */
function mergeBoxes(boxes: Box[]): Box[] {
  const out = boxes.map((b) => ({ ...b }));
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) {
          out[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
          out.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  return out;
}

/** Soft coloured halo (stash glow, carried-loot glow in the dark). `peak` is the centre alpha, 0..255. */
function makeGlowSprite(colour: string, peak: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  const hex = (a: number) => Math.round(a).toString(16).padStart(2, '0');
  grad.addColorStop(0, colour + hex(peak));
  grad.addColorStop(0.4, colour + hex(peak * 0.42));
  grad.addColorStop(1, colour + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/** Soft round brush for punching light into the darkness (alpha = how much dark is removed). */
function makeHoleSprite(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(0.6, 'rgba(0,0,0,0.95)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return c;
}

function leader(players: ViewPlayer[], snap: Snapshot | null): ViewPlayer | undefined {
  let best: ViewPlayer | undefined;
  let bestV = -1;
  for (const p of players) {
    const st = snap?.stashes.find((q) => q.o === p.id);
    const v = st ? stashValue(st.t) : 0;
    if (v > bestV) {
      best = p;
      bestV = v;
    }
  }
  return best;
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
        ctx.fillStyle = MAP_COLOURS.wall;
        ctx.fillRect(x * t, y * t, t, t);
        ctx.fillStyle = MAP_COLOURS.wallTop;
        ctx.fillRect(x * t, y * t, t, 6);
      } else {
        ctx.fillStyle = (x + y) % 2 === 0 ? MAP_COLOURS.floorA : MAP_COLOURS.floorB;
        ctx.fillRect(x * t, y * t, t, t);
      }
    }
  }
  // Area labels painted on the floor.
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = MAP_COLOURS.label;
  for (const l of MAP.labels) {
    const text = MAP_LABELS[l.id];
    if (text) ctx.fillText(text, l.x, l.y);
  }
  return c;
}
