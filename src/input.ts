// Player input: keyboard (WASD / arrows, Space or E to interact).
// The on-screen thumbstick for touch is added in the mobile milestone.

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

  dispose(): void {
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
