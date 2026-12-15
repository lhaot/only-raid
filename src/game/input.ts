export type CombatAction = 'basic' | 'pulse' | 'dash' | 'limit' | 'potion';

/** Exact chords: modified keys never also trigger an unmodified action. */
export const ACTION_BINDINGS: Readonly<Record<string, CombatAction>> = {
  Digit1: 'basic',
  Digit2: 'pulse',
  Digit3: 'dash',
  Digit4: 'limit',
  'Shift+Digit1': 'potion',
  Space: 'dash',
};

export interface InputSnapshot {
  moveX: number;
  moveZ: number;
  basic: boolean;
  dash: boolean;
  skill: boolean;
  limit: boolean;
  potion: boolean;
  selectNext: boolean;
  selectAt: { x: number; y: number } | null;
  cameraDx: number;
  cameraDy: number;
  cameraDrag: boolean;
  cameraFacing: number;
  zoom: number;
  deselect: boolean;
  pause: boolean;
  retry: boolean;
  muted: boolean;
  anyPressed: boolean;
  confirm: boolean;
  home: boolean;
}

function codeOf(e: KeyboardEvent): string {
  if (e.code) return e.code;
  const key = e.key;
  if (key === ' ') return 'Space';
  if (key.length === 1) {
    const lower = key.toLowerCase();
    if (lower >= 'a' && lower <= 'z') return `Key${lower.toUpperCase()}`;
    if (lower >= '0' && lower <= '9') return `Digit${lower}`;
  }
  return key === 'Esc' ? 'Escape' : key;
}

export class Input {
  readonly snapshot: InputSnapshot = {
    moveX: 0, moveZ: 0, basic: false, dash: false, skill: false,
    limit: false, potion: false, selectNext: false, selectAt: null,
    cameraDx: 0, cameraDy: 0, cameraDrag: false, cameraFacing: Math.PI, zoom: 0,
    deselect: false, pause: false, retry: false, muted: false, anyPressed: false,
    confirm: false, home: false,
  };

  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly actions = new Set<CombatAction>();
  private selectAt: { x: number; y: number } | null = null;
  private rightDown = false;
  private leftDown = false;
  private leftStart: { x: number; y: number } | null = null;
  private leftMoved = false;
  private lastPointer: { x: number; y: number } | null = null;
  private cameraDx = 0;
  private cameraDy = 0;
  private zoom = 0;
  private readonly listeners: Array<() => void> = [];
  private onFirstGesture: (() => void) | null = null;
  private releasePointerLock: () => void = () => {};

  constructor(canvas: HTMLCanvasElement) {
    const win = window;
    const doc = canvas.ownerDocument;
    let previousCursor: string | null = null;
    let pointerLockPending = false;
    let hadPointerLock = false;
    let ignoreRightUntilRelease = false;

    const hideCursor = (): void => {
      if (previousCursor !== null) return;
      previousCursor = canvas.style.cursor;
      canvas.style.cursor = 'none';
    };
    const restoreCursor = (): void => {
      if (previousCursor === null) return;
      canvas.style.cursor = previousCursor;
      previousCursor = null;
    };
    this.releasePointerLock = (): void => {
      restoreCursor();
      if (doc.pointerLockElement === canvas) doc.exitPointerLock();
    };
    const requestPointerLock = (): void => {
      if (doc.pointerLockElement === canvas || pointerLockPending || !canvas.requestPointerLock) return;
      pointerLockPending = true;
      try {
        const request = canvas.requestPointerLock() as Promise<void> | undefined;
        if (request && typeof request.then === 'function') {
          void request.then(() => {
            pointerLockPending = false;
            if (!this.rightDown && doc.pointerLockElement === canvas) doc.exitPointerLock();
          }, () => { pointerLockPending = false; });
        }
      } catch {
        pointerLockPending = false;
      }
    };
    const pointerLockChange = (): void => {
      pointerLockPending = false;
      if (doc.pointerLockElement === canvas) {
        if (!this.rightDown) {
          doc.exitPointerLock();
          return;
        }
        hadPointerLock = true;
        this.lastPointer = null;
      } else if (hadPointerLock) {
        hadPointerLock = false;
        this.lastPointer = null;
        if (this.rightDown) {
          this.rightDown = false;
          this.leftDown = false;
          this.leftStart = null;
          this.leftMoved = true;
          ignoreRightUntilRelease = true;
          restoreCursor();
        }
      }
    };
    const pointerLockError = (): void => { pointerLockPending = false; };
    const keyDown = (e: KeyboardEvent): void => {
      const code = codeOf(e);
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return;
      if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) e.preventDefault();
      if (e.repeat) return;
      this.down.add(code);
      this.pressed.add(code);
      const shift = e.shiftKey || this.down.has('ShiftLeft') || this.down.has('ShiftRight');
      const ctrl = e.ctrlKey || this.down.has('ControlLeft') || this.down.has('ControlRight');
      const alt = e.altKey || this.down.has('AltLeft') || this.down.has('AltRight');
      const meta = e.metaKey || this.down.has('MetaLeft') || this.down.has('MetaRight');
      const chord = `${ctrl ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${meta ? 'Meta+' : ''}${code}`;
      const action = ACTION_BINDINGS[chord];
      if (action) {
        this.actions.add(action);
        // Prevent browser shortcuts for supported chords (e.g. Shift+1).
        e.preventDefault();
      }
      this.onFirstGesture?.();
    };
    const keyUp = (e: KeyboardEvent): void => { this.down.delete(codeOf(e)); };
    const blur = (): void => { this.clear(); };

    // A mouse's second button can arrive as pointermove, not pointerdown.
    // A left press is only a selection on release if it wasn't a camera drag.
    const syncButtons = (e: MouseEvent, canStart: boolean): void => {
      const left = (e.buttons & 1) !== 0;
      const rightPressed = (e.buttons & 2) !== 0;
      if (!rightPressed) ignoreRightUntilRelease = false;
      const right = rightPressed && !ignoreRightUntilRelease;
      const wasRightDown = this.rightDown;
      if (canStart && left && !this.leftDown) {
        this.leftStart = { x: e.clientX, y: e.clientY };
        this.leftMoved = right;
      }
      if (canStart && right && !this.rightDown) {
        this.lastPointer = { x: e.clientX, y: e.clientY };
        if (left) this.leftMoved = true;
      }
      if (this.leftDown && this.leftStart && Math.hypot(e.clientX - this.leftStart.x, e.clientY - this.leftStart.y) > 5) {
        this.leftMoved = true;
      }
      if (this.leftDown && !left) {
        if (!this.leftMoved && !this.rightDown && !right && this.leftStart) {
          this.selectAt = { x: e.clientX, y: e.clientY };
        }
        this.leftStart = null;
      }
      if (!left) this.leftDown = false;
      else if (canStart) this.leftDown = true;
      if (!right) this.rightDown = false;
      else if (canStart) this.rightDown = true;
      if (!wasRightDown && this.rightDown) hideCursor();
      if (wasRightDown && !this.rightDown) this.releasePointerLock();
    };
    const pointerDown = (e: PointerEvent): void => {
      this.onFirstGesture?.();
      if (e.button === 2) ignoreRightUntilRelease = false;
      syncButtons(e, true);
      this.lastPointer = { x: e.clientX, y: e.clientY };
      canvas.focus?.();
      if (e.button === 2 && this.rightDown) requestPointerLock();
    };
    const mouseDown = (e: MouseEvent): void => {
      if (e.button !== 2 || (!this.leftDown && !this.rightDown && e.target !== canvas)) return;
      if (!this.rightDown) syncButtons(e, true);
      if (this.rightDown) requestPointerLock();
    };
    const pointerMove = (e: PointerEvent): void => {
      const wasDragging = this.leftDown || this.rightDown;
      const canStart = e.target === canvas || wasDragging;
      syncButtons(e, canStart);
      if (wasDragging && (this.leftDown || this.rightDown)) {
        if (doc.pointerLockElement === canvas) {
          this.cameraDx += e.movementX || 0;
          this.cameraDy += e.movementY || 0;
        } else if (this.lastPointer) {
          this.cameraDx += e.clientX - this.lastPointer.x;
          this.cameraDy += e.clientY - this.lastPointer.y;
        }
      }
      this.lastPointer = this.leftDown || this.rightDown ? { x: e.clientX, y: e.clientY } : null;
    };
    const pointerUp = (e: PointerEvent): void => {
      syncButtons(e, false);
      if (!this.leftDown && !this.rightDown) this.lastPointer = null;
    };
    const pointerCancel = (): void => {
      this.leftDown = false;
      this.rightDown = false;
      this.leftStart = null;
      this.lastPointer = null;
      this.releasePointerLock();
    };
    const contextMenu = (e: Event): void => e.preventDefault();
    const wheel = (e: WheelEvent): void => { e.preventDefault(); this.zoom += Math.sign(e.deltaY); };

    win.addEventListener('keydown', keyDown);
    win.addEventListener('keyup', keyUp);
    win.addEventListener('blur', blur);
    win.addEventListener('mousedown', mouseDown);
    canvas.addEventListener('pointerdown', pointerDown);
    win.addEventListener('pointermove', pointerMove);
    win.addEventListener('pointerup', pointerUp);
    win.addEventListener('pointercancel', pointerCancel);
    canvas.addEventListener('contextmenu', contextMenu);
    canvas.addEventListener('wheel', wheel, { passive: false });
    doc.addEventListener('pointerlockchange', pointerLockChange);
    doc.addEventListener('pointerlockerror', pointerLockError);
    this.listeners.push(
      () => win.removeEventListener('keydown', keyDown),
      () => win.removeEventListener('keyup', keyUp),
      () => win.removeEventListener('blur', blur),
      () => win.removeEventListener('mousedown', mouseDown),
      () => canvas.removeEventListener('pointerdown', pointerDown),
      () => win.removeEventListener('pointermove', pointerMove),
      () => win.removeEventListener('pointerup', pointerUp),
      () => win.removeEventListener('pointercancel', pointerCancel),
      () => canvas.removeEventListener('contextmenu', contextMenu),
      () => canvas.removeEventListener('wheel', wheel),
      () => doc.removeEventListener('pointerlockchange', pointerLockChange),
      () => doc.removeEventListener('pointerlockerror', pointerLockError),
    );
  }

  onGesture(fn: () => void): void { this.onFirstGesture = fn; }

  queueAction(action: CombatAction): void { this.actions.add(action); }

  sample(): InputSnapshot {
    const s = this.snapshot;
    const held = (...keys: string[]): number => keys.some((key) => this.down.has(key)) ? 1 : 0;
    let mx = held('KeyD', 'KeyE', 'ArrowRight') - held('KeyA', 'KeyQ', 'ArrowLeft');
    let mz = held('KeyS', 'ArrowDown') - held('KeyW', 'ArrowUp');
    if (this.leftDown && this.rightDown) mz -= 1;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    s.moveX = mx;
    s.moveZ = mz;
    s.basic = this.actions.has('basic');
    s.dash = this.actions.has('dash');
    s.skill = this.actions.has('pulse');
    s.limit = this.actions.has('limit');
    s.potion = this.actions.has('potion');
    s.selectNext = this.pressed.has('Tab');
    s.selectAt = this.selectAt;
    s.cameraDx = this.cameraDx;
    s.cameraDy = this.cameraDy;
    s.cameraDrag = this.rightDown;
    s.zoom = this.zoom;
    s.deselect = this.pressed.has('Escape');
    s.pause = this.pressed.has('KeyP');
    s.retry = this.pressed.has('KeyR');
    s.confirm = this.pressed.has('Enter') || this.pressed.has('NumpadEnter');
    s.home = this.pressed.has('KeyH');
    s.muted = this.pressed.has('KeyM');
    s.anyPressed = this.pressed.size > 0 || this.selectAt !== null;
    this.pressed.clear();
    this.actions.clear();
    this.selectAt = null;
    this.cameraDx = 0;
    this.cameraDy = 0;
    this.zoom = 0;
    return s;
  }

  clear(): void {
    this.pressed.clear();
    this.actions.clear();
    this.down.clear();
    this.selectAt = null;
    this.leftDown = false;
    this.rightDown = false;
    this.leftStart = null;
    this.leftMoved = false;
    this.lastPointer = null;
    this.cameraDx = 0;
    this.cameraDy = 0;
    this.zoom = 0;
    this.releasePointerLock();
  }

  dispose(): void {
    this.clear();
    for (const off of this.listeners) off();
    this.listeners.length = 0;
  }
}
