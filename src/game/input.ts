export interface InputSnapshot {
  moveX: number;
  moveZ: number;
  attackHeld: boolean;
  /** True on the first frame after a mouse press. */
  attackPressed: boolean;
  dash: boolean;
  skill: boolean;
  limit: boolean;
  potion: boolean;
  pause: boolean;
  muted: boolean;
  anyPressed: boolean;
  /** World-space ground point under the cursor, if the mouse is over the view. */
  aimX: number | null;
  aimZ: number | null;
  hasPointer: boolean;
}

function codeOf(e: KeyboardEvent): string {
  if (e.code) return e.code;
  const key = e.key;
  if (key.length === 1) {
    const lower = key.toLowerCase();
    if (lower >= 'a' && lower <= 'z') return `Key${lower.toUpperCase()}`;
    if (lower >= '0' && lower <= '9') return `Digit${lower}`;
    if (key === ' ') return 'Space';
  }
  if (key === 'Escape' || key === 'Esc') return 'Escape';
  if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
    return key;
  }
  return key;
}

const MOVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

export class Input {
  readonly snapshot: InputSnapshot = {
    moveX: 0,
    moveZ: 0,
    attackHeld: false,
    attackPressed: false,
    dash: false,
    skill: false,
    limit: false,
    potion: false,
    pause: false,
    muted: false,
    anyPressed: false,
    aimX: null,
    aimZ: null,
    hasPointer: false,
  };

  private readonly canvas: HTMLCanvasElement;
  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  private mouseDown = false;
  private mouseJustDown = false;
  private pointerClient: { x: number; y: number } | null = null;
  private readonly listeners: Array<() => void> = [];
  private onFirstGesture: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const win = window;

    const keyDown = (e: KeyboardEvent): void => {
      if (e.repeat) {
        if (e.code === 'Space') e.preventDefault();
        return;
      }
      const code = codeOf(e);
      this.down.add(code);
      this.pressed.add(code);
      this.onFirstGesture?.();
      if (
        code === 'Space' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight'
      ) {
        e.preventDefault();
      }
    };
    const keyUp = (e: KeyboardEvent): void => {
      this.down.delete(codeOf(e));
    };
    const blur = (): void => {
      this.down.clear();
      this.mouseDown = false;
    };
    const pointerMove = (e: PointerEvent): void => {
      this.pointerClient = { x: e.clientX, y: e.clientY };
    };
    const pointerDown = (e: PointerEvent): void => {
      this.onFirstGesture?.();
      if (e.button === 0) {
        this.mouseDown = true;
        this.mouseJustDown = true;
      }
      this.pointerClient = { x: e.clientX, y: e.clientY };
      canvas.focus?.();
    };
    const pointerUp = (e: PointerEvent): void => {
      if (e.button === 0) this.mouseDown = false;
    };
    const contextMenu = (e: Event): void => e.preventDefault();

    win.addEventListener('keydown', keyDown);
    win.addEventListener('keyup', keyUp);
    win.addEventListener('blur', blur);
    win.addEventListener('pointermove', pointerMove);
    win.addEventListener('pointerdown', pointerDown);
    win.addEventListener('pointerup', pointerUp);
    canvas.addEventListener('contextmenu', contextMenu);

    this.listeners.push(
      () => win.removeEventListener('keydown', keyDown),
      () => win.removeEventListener('keyup', keyUp),
      () => win.removeEventListener('blur', blur),
      () => win.removeEventListener('pointermove', pointerMove),
      () => win.removeEventListener('pointerdown', pointerDown),
      () => win.removeEventListener('pointerup', pointerUp),
      () => canvas.removeEventListener('contextmenu', contextMenu),
    );
  }

  onGesture(fn: () => void): void {
    this.onFirstGesture = fn;
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  pointerNdc(): { x: number; y: number } | null {
    if (!this.pointerClient) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    return {
      x: ((this.pointerClient.x - rect.left) / rect.width) * 2 - 1,
      y: -((this.pointerClient.y - rect.top) / rect.height) * 2 + 1,
    };
  }

  /** Rebuild the per-frame snapshot and clear edge-triggered state. */
  sample(aim: { x: number; z: number } | null): InputSnapshot {
    const s = this.snapshot;
    let mx = 0;
    let mz = 0;
    for (const [code, dir] of Object.entries(MOVE_KEYS)) {
      if (this.down.has(code)) {
        mx += dir[0];
        mz += dir[1];
      }
    }
    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    s.moveX = mx;
    s.moveZ = mz;
    s.attackHeld = this.mouseDown;
    s.attackPressed = this.mouseJustDown;
    s.dash = this.pressed.has('Space');
    s.skill = this.pressed.has('KeyE') || this.pressed.has('KeyQ');
    s.limit = this.pressed.has('KeyR');
    s.potion = this.pressed.has('KeyF');
    s.pause = this.pressed.has('KeyP') || this.pressed.has('Escape');
    s.muted = this.pressed.has('KeyM');
    s.anyPressed = this.pressed.size > 0 || this.mouseJustDown;
    s.hasPointer = aim !== null;
    s.aimX = aim ? aim.x : null;
    s.aimZ = aim ? aim.z : null;
    this.pressed.clear();
    this.mouseJustDown = false;
    return s;
  }

  /** Ignore all input for this frame (used while overlays are open). */
  clear(): void {
    this.pressed.clear();
    this.mouseJustDown = false;
    this.down.clear();
    this.mouseDown = false;
  }

  dispose(): void {
    for (const off of this.listeners) off();
    this.listeners.length = 0;
  }
}
