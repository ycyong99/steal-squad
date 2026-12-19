// Player input: keyboard (WASD / arrows, Space or E to interact) and a
// floating on-screen thumbstick for touch. Interact on touch is a HUD button.

const STICK_RADIUS = 56; // CSS px the knob can travel
const DEAD_ZONE = 0.15;

export class Input {
  private keys = new Set<string>();
  private interactQueued = false;
  /** Analog vector from the touch thumbstick, -100..100 per axis. */
  stick = { x: 0, y: 0 };

  constructor() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  private stickId: number | null = null;
  private origin = { x: 0, y: 0 };
  private stickBase: HTMLElement | null = null;
  private stickKnob: HTMLElement | null = null;
  private layer: HTMLElement | null = null;

  /**
   * Floating thumbstick: touch anywhere on the layer (except buttons) and drag.
   * Works one-handed in portrait because it appears wherever the thumb lands.
   */
  attachTouch(layer: HTMLElement): void {
    this.layer = layer;
    this.stickBase = document.createElement('div');
    this.stickBase.className = 'stick-base';
    this.stickKnob = document.createElement('div');
    this.stickKnob.className = 'stick-knob';
    this.stickBase.append(this.stickKnob);
    layer.append(this.stickBase);
    layer.addEventListener('pointerdown', this.onPointerDown);
    layer.addEventListener('pointermove', this.onPointerMove);
    layer.addEventListener('pointerup', this.onPointerUp);
    layer.addEventListener('pointercancel', this.onPointerUp);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' || this.stickId !== null) return;
    this.stickId = e.pointerId;
    this.layer!.setPointerCapture(e.pointerId);
    this.origin = { x: e.clientX, y: e.clientY };
    this.stickBase!.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    this.stickBase!.classList.add('show');
    this.moveKnob(0, 0);
    e.preventDefault();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.stickId) return;
    let dx = e.clientX - this.origin.x;
    let dy = e.clientY - this.origin.y;
    const len = Math.hypot(dx, dy);
    if (len > STICK_RADIUS) {
      // Drag past the edge: the stick follows the thumb, so it never "runs out".
      const k = (len - STICK_RADIUS) / len;
      this.origin.x += dx * k;
      this.origin.y += dy * k;
      this.stickBase!.style.transform = `translate(${this.origin.x}px, ${this.origin.y}px)`;
      dx = e.clientX - this.origin.x;
      dy = e.clientY - this.origin.y;
    }
    this.moveKnob(dx, dy);
    const m = Math.min(1, Math.hypot(dx, dy) / STICK_RADIUS);
    if (m < DEAD_ZONE) {
      this.stick = { x: 0, y: 0 };
      return;
    }
    // Rescale past the dead zone so small pushes still give a slow walk.
    const scaled = (m - DEAD_ZONE) / (1 - DEAD_ZONE);
    const n = Math.hypot(dx, dy) || 1;
    this.stick = { x: (dx / n) * scaled * 100, y: (dy / n) * scaled * 100 };
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.stickId) return;
    this.stickId = null;
    this.stick = { x: 0, y: 0 };
    this.stickBase!.classList.remove('show');
  };

  private moveKnob(dx: number, dy: number): void {
    this.stickKnob!.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  dispose(): void {
    if (this.layer) {
      this.layer.removeEventListener('pointerdown', this.onPointerDown);
      this.layer.removeEventListener('pointermove', this.onPointerMove);
      this.layer.removeEventListener('pointerup', this.onPointerUp);
      this.layer.removeEventListener('pointercancel', this.onPointerUp);
      this.stickBase?.remove();
    }
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  /** Current movement intent as integers in -100..100. */
  vector(): [number, number] {
    let x = 0;
    let y = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) y -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) y += 1;
    if (x !== 0 || y !== 0) {
      const len = Math.hypot(x, y);
      return [Math.round((x / len) * 100), Math.round((y / len) * 100)];
    }
    return [Math.round(this.stick.x), Math.round(this.stick.y)];
  }

  /** True once per interact press. */
  takeInteract(): boolean {
    const v = this.interactQueued;
    this.interactQueued = false;
    return v;
  }

  pressInteract(): void {
    this.interactQueued = true;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'Enter') {
      if (!e.repeat) this.interactQueued = true;
      e.preventDefault();
      return;
    }
    if (e.code.startsWith('Arrow')) e.preventDefault();
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onBlur = (): void => {
    this.keys.clear();
  };
}
