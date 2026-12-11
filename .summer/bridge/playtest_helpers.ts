import * as THREE from 'three';
import { isEditorHelper } from './scene-viewport-kit';
import { parseVec3, type BridgeState } from './types';

export interface ResolvedDomKey {
  key: string;
  code: string;
}

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const READONLY_OBJECT3D_KEYS = new Set([
  'id',
  'uuid',
  'type',
  'parent',
  'children',
  'isObject3D',
  'isMesh',
  'isLight',
  'isCamera',
  'isScene',
  'isGroup',
  'isSprite',
  'matrix',
  'matrixWorld',
  'modelViewMatrix',
  'normalMatrix',
]);

const SPECIAL_KEY_MAP: Record<string, ResolvedDomKey> = {
  space: { key: ' ', code: 'Space' },
  spacebar: { key: ' ', code: 'Space' },
  enter: { key: 'Enter', code: 'Enter' },
  return: { key: 'Enter', code: 'Enter' },
  numpadenter: { key: 'Enter', code: 'NumpadEnter' },
  escape: { key: 'Escape', code: 'Escape' },
  esc: { key: 'Escape', code: 'Escape' },
  tab: { key: 'Tab', code: 'Tab' },
  backspace: { key: 'Backspace', code: 'Backspace' },
  delete: { key: 'Delete', code: 'Delete' },
  del: { key: 'Delete', code: 'Delete' },
  insert: { key: 'Insert', code: 'Insert' },
  home: { key: 'Home', code: 'Home' },
  end: { key: 'End', code: 'End' },
  pageup: { key: 'PageUp', code: 'PageUp' },
  pagedown: { key: 'PageDown', code: 'PageDown' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp' },
  up: { key: 'ArrowUp', code: 'ArrowUp' },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown' },
  down: { key: 'ArrowDown', code: 'ArrowDown' },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft' },
  left: { key: 'ArrowLeft', code: 'ArrowLeft' },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight' },
  right: { key: 'ArrowRight', code: 'ArrowRight' },
  shift: { key: 'Shift', code: 'ShiftLeft' },
  shiftleft: { key: 'Shift', code: 'ShiftLeft' },
  shiftright: { key: 'Shift', code: 'ShiftRight' },
  control: { key: 'Control', code: 'ControlLeft' },
  ctrl: { key: 'Control', code: 'ControlLeft' },
  controlleft: { key: 'Control', code: 'ControlLeft' },
  controlright: { key: 'Control', code: 'ControlRight' },
  alt: { key: 'Alt', code: 'AltLeft' },
  altleft: { key: 'Alt', code: 'AltLeft' },
  altright: { key: 'Alt', code: 'AltRight' },
  meta: { key: 'Meta', code: 'MetaLeft' },
  metaleft: { key: 'Meta', code: 'MetaLeft' },
  metaright: { key: 'Meta', code: 'MetaRight' },
  command: { key: 'Meta', code: 'MetaLeft' },
  os: { key: 'Meta', code: 'MetaLeft' },
  capslock: { key: 'CapsLock', code: 'CapsLock' },
  minus: { key: '-', code: 'Minus' },
  '-': { key: '-', code: 'Minus' },
  equal: { key: '=', code: 'Equal' },
  '=': { key: '=', code: 'Equal' },
  bracketleft: { key: '[', code: 'BracketLeft' },
  '[': { key: '[', code: 'BracketLeft' },
  bracketright: { key: ']', code: 'BracketRight' },
  ']': { key: ']', code: 'BracketRight' },
  backslash: { key: '\\', code: 'Backslash' },
  '\\': { key: '\\', code: 'Backslash' },
  semicolon: { key: ';', code: 'Semicolon' },
  ';': { key: ';', code: 'Semicolon' },
  quote: { key: "'", code: 'Quote' },
  "'": { key: "'", code: 'Quote' },
  backquote: { key: '`', code: 'Backquote' },
  '`': { key: '`', code: 'Backquote' },
  comma: { key: ',', code: 'Comma' },
  ',': { key: ',', code: 'Comma' },
  period: { key: '.', code: 'Period' },
  '.': { key: '.', code: 'Period' },
  slash: { key: '/', code: 'Slash' },
  '/': { key: '/', code: 'Slash' },
};

const VALID_INPUT_KINDS = new Set([
  'key_down',
  'key_up',
  'key_press',
  'pointer_move',
  'pointer_down',
  'pointer_up',
  'click',
  'wait',
]);

export function resolveDomKey(raw: string): ResolvedDomKey | null {
  if (raw === ' ') {
    return { key: ' ', code: 'Space' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const lower = trimmed.toLowerCase();
  const special = SPECIAL_KEY_MAP[lower];
  if (special) return special;

  if (/^[a-zA-Z]$/.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    return { key: trimmed.toLowerCase(), code: `Key${upper}` };
  }
  if (/^key([a-z])$/.test(lower)) {
    const letter = lower.charAt(3);
    return { key: letter, code: `Key${letter.toUpperCase()}` };
  }
  if (/^[0-9]$/.test(trimmed)) {
    return { key: trimmed, code: `Digit${trimmed}` };
  }
  if (/^digit([0-9])$/.test(lower)) {
    const digit = lower.charAt(5);
    return { key: digit, code: `Digit${digit}` };
  }
  if (/^numpad([0-9])$/.test(lower)) {
    const digit = lower.charAt(6);
    return { key: digit, code: `Numpad${digit}` };
  }
  const fnMatch = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower);
  if (fnMatch) {
    const label = `F${fnMatch[1]}`;
    return { key: label, code: label };
  }
  return null;
}

function makeKeyboardEvent(
  type: 'keydown' | 'keyup',
  resolved: ResolvedDomKey,
): KeyboardEvent {
  const init: KeyboardEventInit = {
    key: resolved.key,
    code: resolved.code,
    bubbles: true,
    cancelable: true,
  };
  if (typeof KeyboardEvent === 'function') {
    return new KeyboardEvent(type, init);
  }
  return { type, ...init } as unknown as KeyboardEvent;
}

function makePointerEvent(
  type: 'pointermove' | 'pointerdown' | 'pointerup',
  clientX: number,
  clientY: number,
  button: number,
  buttons: number,
): PointerEvent {
  const init: PointerEventInit = {
    clientX,
    clientY,
    button,
    buttons,
    bubbles: true,
    cancelable: true,
  };
  if (typeof PointerEvent === 'function') {
    return new PointerEvent(type, init);
  }
  return { type, ...init } as unknown as PointerEvent;
}

function dispatchTargetEvent(target: EventTarget, event: Event): void {
  if (typeof target.dispatchEvent === 'function') {
    target.dispatchEvent(event);
    return;
  }
  const mock = target as unknown as {
    dispatch?: (kind: string, ev: Record<string, unknown>) => void;
  };
  if (typeof mock.dispatch === 'function') {
    mock.dispatch(event.type, event as unknown as Record<string, unknown>);
  }
}

async function waitOneAnimationFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') {
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(fallbackTimer);
      resolve();
    };
    const fallbackTimer = globalThis.setTimeout(finish, 20);
    requestAnimationFrame(finish);
  });
}

async function holdInput(durationMs: number): Promise<void> {
  const started = performance.now();
  await waitOneAnimationFrame();
  const remaining = durationMs - (performance.now() - started);
  if (remaining > 0) {
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, remaining));
  }
}

interface ValidatedInputStep {
  kind: string;
  resolvedKey: ResolvedDomKey | null;
  x: number | null;
  y: number | null;
  button: number;
  durationMs: number;
}

function buttonToMask(button: number): number {
  if (button === 1) return 4;
  if (button === 2) return 2;
  return 1;
}

/** Pointer buttons a live caller (`live: true`) holds from one call to the next. */
let liveHeldPointerButtons = 0;

/**
 * Runs input steps on the game in Play. With `live: true` (touch from a paired
 * phone) `x` and `y` are fractions of the game view, 0 to 1, and a button
 * that is down at the end of the call stays down for the next call.
 */
export async function executeDriveInput(
  state: BridgeState,
  canvas: HTMLCanvasElement,
  params: Record<string, unknown>,
): Promise<{ steps_executed: number; total_duration_ms: number }> {
  if (state.mode !== 'play') {
    throw new Error(
      'playtest.input drives the running game; start it with runtime.control {"action":"play"} first',
    );
  }
  const rawSteps = Array.isArray(params.steps) ? params.steps : [];
  const validated: ValidatedInputStep[] = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`step ${i} is not an object`);
    }
    const st = raw as Record<string, unknown>;
    const kind = typeof st.kind === 'string' ? st.kind.trim() : '';
    if (!VALID_INPUT_KINDS.has(kind)) {
      throw new Error(`step ${i}: unknown input kind '${kind}'`);
    }
    let resolvedKey: ResolvedDomKey | null = null;
    if (kind === 'key_down' || kind === 'key_up' || kind === 'key_press') {
      const rawKey = typeof st.key === 'string' ? st.key : '';
      resolvedKey = resolveDomKey(rawKey);
      if (!resolvedKey) {
        throw new Error(
          `step ${i}: unknown key '${rawKey}' (use names such as KeyW, ArrowLeft, Space, Enter, Escape, Digit1, ShiftLeft)`,
        );
      }
    }
    const rawDur = typeof st.duration_ms === 'number' && Number.isFinite(st.duration_ms)
      ? st.duration_ms
      : 0;
    const durationMs = Math.max(0, Math.min(rawDur, 5000));
    const x = typeof st.x === 'number' && Number.isFinite(st.x) ? st.x : null;
    const y = typeof st.y === 'number' && Number.isFinite(st.y) ? st.y : null;
    const button = typeof st.button === 'number' && Number.isFinite(st.button)
      ? Math.trunc(st.button)
      : 0;
    validated.push({ kind, resolvedKey, x, y, button, durationMs });
  }

  const live = params.live === true;
  let executed = 0;
  let pointerButtons = live ? liveHeldPointerButtons : 0;
  const started = performance.now();

  for (const step of validated) {
    if (step.kind === 'key_down') {
      dispatchTargetEvent(window, makeKeyboardEvent('keydown', step.resolvedKey!));
      if (step.durationMs > 0) await holdInput(step.durationMs);
      executed += 1;
      continue;
    }
    if (step.kind === 'key_up') {
      dispatchTargetEvent(window, makeKeyboardEvent('keyup', step.resolvedKey!));
      if (step.durationMs > 0) await holdInput(step.durationMs);
      executed += 1;
      continue;
    }
    if (step.kind === 'key_press') {
      dispatchTargetEvent(window, makeKeyboardEvent('keydown', step.resolvedKey!));
      await holdInput(step.durationMs);
      dispatchTargetEvent(window, makeKeyboardEvent('keyup', step.resolvedKey!));
      executed += 1;
      continue;
    }
    if (step.kind === 'wait') {
      if (step.durationMs > 0) {
        await holdInput(step.durationMs);
      } else {
        await waitOneAnimationFrame();
      }
      executed += 1;
      continue;
    }

    const rect = canvas.getBoundingClientRect();
    const offsetX = step.x === null ? rect.width * 0.5 : live ? step.x * rect.width : step.x;
    const offsetY = step.y === null ? rect.height * 0.5 : live ? step.y * rect.height : step.y;
    const clientX = rect.left + offsetX;
    const clientY = rect.top + offsetY;
    const mask = buttonToMask(step.button);

    if (step.kind === 'pointer_move') {
      dispatchTargetEvent(
        canvas,
        makePointerEvent('pointermove', clientX, clientY, step.button, pointerButtons),
      );
      if (step.durationMs > 0) await holdInput(step.durationMs);
      executed += 1;
    } else if (step.kind === 'pointer_down') {
      pointerButtons |= mask;
      dispatchTargetEvent(
        canvas,
        makePointerEvent('pointerdown', clientX, clientY, step.button, pointerButtons),
      );
      if (step.durationMs > 0) await holdInput(step.durationMs);
      executed += 1;
    } else if (step.kind === 'pointer_up') {
      pointerButtons &= ~mask;
      dispatchTargetEvent(
        canvas,
        makePointerEvent('pointerup', clientX, clientY, step.button, pointerButtons),
      );
      if (step.durationMs > 0) await holdInput(step.durationMs);
      executed += 1;
    } else if (step.kind === 'click') {
      pointerButtons |= mask;
      dispatchTargetEvent(
        canvas,
        makePointerEvent('pointerdown', clientX, clientY, step.button, pointerButtons),
      );
      await holdInput(step.durationMs);
      pointerButtons &= ~mask;
      dispatchTargetEvent(
        canvas,
        makePointerEvent('pointerup', clientX, clientY, step.button, pointerButtons),
      );
      executed += 1;
    }
    if (live) liveHeldPointerButtons = pointerButtons;
  }

  return {
    steps_executed: executed,
    total_duration_ms: Math.round(performance.now() - started),
  };
}

export function parseColor(raw: unknown): THREE.Color | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 0xffffff) {
    return new THREE.Color(Math.trunc(raw));
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    const r = Number(raw[0]);
    const g = Number(raw[1]);
    const b = Number(raw[2]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return new THREE.Color(r, g, b);
    }
    return null;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if ('r' in rec && 'g' in rec && 'b' in rec) {
      const r = Number(rec.r);
      const g = Number(rec.g);
      const b = Number(rec.b);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return new THREE.Color(r, g, b);
      }
    }
    return null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.length === 0) return null;
    if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s)) {
      return new THREE.Color(s);
    }
    if (/^0x[0-9a-fA-F]{1,6}$/.test(s)) {
      return new THREE.Color(Number.parseInt(s, 16));
    }
    if (/^(rgb|hsl)a?\([^)]+\)$/i.test(s) || /^[a-z]+$/i.test(s)) {
      const probe = new THREE.Color(0x000000);
      const alt = new THREE.Color(0xffffff);
      const origWarn = console.warn;
      let warned = false;
      console.warn = (...args: unknown[]) => {
        if (String(args[0] ?? '').includes('THREE.Color')) {
          warned = true;
          return;
        }
        origWarn(...args);
      };
      try {
        probe.setStyle(s);
        alt.setStyle(s);
      } finally {
        console.warn = origWarn;
      }
      if (!warned && probe.equals(alt)) {
        return probe;
      }
    }
  }
  return null;
}

function parseQuaternion(raw: unknown): THREE.Quaternion | null {
  if (Array.isArray(raw) && raw.length >= 4) {
    const [x, y, z, w] = raw.map(Number);
    if ([x, y, z, w].every(Number.isFinite)) {
      const q = new THREE.Quaternion(x, y, z, w);
      return q.lengthSq() > 1e-12 ? q.normalize() : null;
    }
    return null;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if ('x' in rec && 'y' in rec && 'z' in rec && 'w' in rec) {
      const x = Number(rec.x);
      const y = Number(rec.y);
      const z = Number(rec.z);
      const w = Number(rec.w);
      if ([x, y, z, w].every(Number.isFinite)) {
        const q = new THREE.Quaternion(x, y, z, w);
        return q.lengthSq() > 1e-12 ? q.normalize() : null;
      }
    }
  }
  return null;
}

function parseVec2(raw: unknown): THREE.Vector2 | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    if (Number.isFinite(x) && Number.isFinite(y)) return new THREE.Vector2(x, y);
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if ('x' in rec && 'y' in rec) {
      const x = Number(rec.x);
      const y = Number(rec.y);
      if (Number.isFinite(x) && Number.isFinite(y)) return new THREE.Vector2(x, y);
    }
  }
  return null;
}

function isPropertyWritable(target: object, key: string): boolean {
  let proto: object | null = target;
  while (proto !== null) {
    const desc = Object.getOwnPropertyDescriptor(proto, key);
    if (desc) {
      return desc.writable === true || typeof desc.set === 'function';
    }
    proto = Object.getPrototypeOf(proto);
  }
  return false;
}

function planTypedAssignment(
  holder: Record<string, unknown>,
  key: string,
  val: unknown,
  label: string,
  afterApply?: () => void,
): () => void {
  const existing = holder[key];
  if (typeof existing === 'function') {
    throw new Error(`mutation: ${label} is a method and cannot be overwritten (nothing was changed)`);
  }
  if (!isPropertyWritable(holder, key)) {
    throw new Error(`mutation: ${label} is read-only (nothing was changed)`);
  }
  if (existing instanceof THREE.Color) {
    const parsed = parseColor(val);
    if (!parsed) {
      throw new Error(`mutation: ${label} requires a valid color (nothing was changed)`);
    }
    return () => {
      (holder[key] as THREE.Color).copy(parsed);
      afterApply?.();
    };
  }
  if (existing instanceof THREE.Vector3) {
    const parsed = parseVec3(val);
    if (!parsed) {
      throw new Error(`mutation: ${label} requires [x, y, z] (nothing was changed)`);
    }
    return () => {
      (holder[key] as THREE.Vector3).copy(parsed);
      afterApply?.();
    };
  }
  if (existing instanceof THREE.Vector2) {
    const parsed = parseVec2(val);
    if (!parsed) {
      throw new Error(`mutation: ${label} requires [x, y] (nothing was changed)`);
    }
    return () => {
      (holder[key] as THREE.Vector2).copy(parsed);
      afterApply?.();
    };
  }
  if (existing instanceof THREE.Euler) {
    const parsed = parseVec3(val);
    if (!parsed) {
      throw new Error(`mutation: ${label} requires [x, y, z] (nothing was changed)`);
    }
    return () => {
      (holder[key] as THREE.Euler).set(parsed.x, parsed.y, parsed.z);
      afterApply?.();
    };
  }
  if (existing instanceof THREE.Quaternion) {
    const parsed = parseQuaternion(val);
    if (!parsed) {
      throw new Error(`mutation: ${label} requires [x, y, z, w] (nothing was changed)`);
    }
    return () => {
      (holder[key] as THREE.Quaternion).copy(parsed);
      afterApply?.();
    };
  }
  if (typeof existing === 'boolean') {
    if (typeof val !== 'boolean') {
      throw new Error(`mutation: ${label} requires a boolean (nothing was changed)`);
    }
    return () => {
      holder[key] = val;
      afterApply?.();
    };
  }
  if (typeof existing === 'number') {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`mutation: ${label} requires a finite number (nothing was changed)`);
    }
    return () => {
      holder[key] = val;
      afterApply?.();
    };
  }
  return () => {
    holder[key] = val;
    afterApply?.();
  };
}

function planMaterialMutation(
  obj: THREE.Object3D,
  nodePath: string,
  segments: string[],
  val: unknown,
): () => void {
  const matHolder = obj as unknown as { material?: THREE.Material | THREE.Material[] };
  if (!matHolder.material) {
    throw new Error(
      `mutation: ${obj.type} at ${nodePath} has no material (nothing was changed)`,
    );
  }
  if (segments.length === 0) {
    throw new Error(
      `mutation: ${nodePath}.material requires a sub-property such as material.color (nothing was changed)`,
    );
  }

  let materials: THREE.Material[];
  let propSegments = segments;
  if (Array.isArray(matHolder.material)) {
    if (/^\d+$/.test(segments[0])) {
      const idx = Number.parseInt(segments[0], 10);
      if (idx < 0 || idx >= matHolder.material.length || segments.length < 2) {
        throw new Error(
          `mutation: invalid material index '${segments[0]}' on ${nodePath} (nothing was changed)`,
        );
      }
      materials = [matHolder.material[idx]];
      propSegments = segments.slice(1);
    } else {
      materials = matHolder.material;
    }
  } else {
    materials = [matHolder.material];
  }

  const appliers: Array<() => void> = [];
  for (const mat of materials) {
    let cursor: Record<string, unknown> = mat as unknown as Record<string, unknown>;
    for (let i = 0; i < propSegments.length - 1; i++) {
      const seg = propSegments[i];
      if (!(seg in cursor)) {
        throw new Error(
          `mutation: ${mat.type} at ${nodePath} has no property '${propSegments.join('.')}' (nothing was changed)`,
        );
      }
      const next = cursor[seg];
      if (!next || typeof next !== 'object') {
        throw new Error(
          `mutation: ${nodePath}.material.${propSegments.slice(0, i + 1).join('.')} is not an object (nothing was changed)`,
        );
      }
      cursor = next as Record<string, unknown>;
    }
    const leaf = propSegments[propSegments.length - 1];
    if (!(leaf in cursor)) {
      throw new Error(
        `mutation: ${mat.type} at ${nodePath} has no property 'material.${propSegments.join('.')}' (nothing was changed)`,
      );
    }
    appliers.push(
      planTypedAssignment(
        cursor,
        leaf,
        val,
        `${nodePath}.material.${propSegments.join('.')}`,
        () => {
          mat.needsUpdate = true;
        },
      ),
    );
  }

  return () => {
    for (const apply of appliers) apply();
  };
}

function planUserDataMutation(
  obj: THREE.Object3D,
  nodePath: string,
  segments: string[],
  val: unknown,
): () => void {
  if (segments.length === 0) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      throw new Error(`mutation: ${nodePath}.userData requires an object (nothing was changed)`);
    }
    return () => {
      obj.userData = { ...(val as Record<string, unknown>) };
    };
  }
  let cursor: Record<string, unknown> = obj.userData;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = cursor[seg];
    if (next !== undefined && (next === null || typeof next !== 'object' || Array.isArray(next))) {
      throw new Error(
        `mutation: ${nodePath}.userData.${segments.slice(0, i + 1).join('.')} is not an object (nothing was changed)`,
      );
    }
    if (next && typeof next === 'object') {
      cursor = next as Record<string, unknown>;
    } else {
      break;
    }
  }
  return () => {
    let target: Record<string, unknown> = obj.userData;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const existing = target[seg];
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        target[seg] = {};
      }
      target = target[seg] as Record<string, unknown>;
    }
    target[segments[segments.length - 1]] = val;
  };
}

function planSingleMutation(
  state: BridgeState,
  rawMutation: unknown,
  index: number,
): () => void {
  if (!rawMutation || typeof rawMutation !== 'object' || Array.isArray(rawMutation)) {
    throw new Error(`mutation at index ${index} is not an object (nothing was changed)`);
  }
  const m = rawMutation as Record<string, unknown>;
  const nodePath = typeof m.node_path === 'string' ? m.node_path.trim() : '';
  const prop = typeof m.property === 'string' ? m.property.trim() : '';
  const obj = state.pathToObject.get(nodePath);
  if (!nodePath || !obj || isEditorHelper(obj)) {
    throw new Error(`mutation node not found: ${nodePath} (nothing was changed)`);
  }
  if (!prop) {
    throw new Error(`mutation at ${nodePath} requires a non-empty property (nothing was changed)`);
  }

  let val: unknown;
  if (m.value_json !== undefined) {
    try {
      val = JSON.parse(String(m.value_json));
    } catch {
      throw new Error(
        `mutation value for ${nodePath}.${prop} is not valid JSON (nothing was changed)`,
      );
    }
  } else if ('value' in m) {
    val = m.value;
  } else {
    val = null;
  }

  const normalizedProp = prop.replace(/:/g, '.');
  const segments = normalizedProp.split('.');
  if (segments.some((seg) => seg.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(seg))) {
    throw new Error(`mutation: invalid property path '${prop}' on ${nodePath} (nothing was changed)`);
  }

  const head = segments[0];
  const rest = segments.slice(1);

  if (head === 'material') {
    return planMaterialMutation(obj, nodePath, rest, val);
  }
  if (head === 'userData') {
    return planUserDataMutation(obj, nodePath, rest, val);
  }

  if (segments.length === 1) {
    if (head === 'visible') {
      if (typeof val !== 'boolean') {
        throw new Error(`mutation: ${nodePath}.visible requires a boolean (nothing was changed)`);
      }
      return () => {
        obj.visible = val;
      };
    }
    if (head === 'position') {
      const v = parseVec3(val);
      if (!v) throw new Error(`mutation: ${nodePath}.position requires [x, y, z] (nothing was changed)`);
      return () => {
        obj.position.copy(v);
        obj.updateMatrixWorld(true);
      };
    }
    if (head === 'scale') {
      const v = parseVec3(val);
      if (!v) throw new Error(`mutation: ${nodePath}.scale requires [x, y, z] (nothing was changed)`);
      return () => {
        obj.scale.copy(v);
        obj.updateMatrixWorld(true);
      };
    }
    if (head === 'rotation') {
      const v = parseVec3(val);
      if (!v) throw new Error(`mutation: ${nodePath}.rotation requires [x, y, z] (nothing was changed)`);
      return () => {
        obj.rotation.set(v.x, v.y, v.z);
        obj.updateMatrixWorld(true);
      };
    }
    if (head === 'rotation_degrees') {
      const v = parseVec3(val);
      if (!v) {
        throw new Error(
          `mutation: ${nodePath}.rotation_degrees requires [x, y, z] (nothing was changed)`,
        );
      }
      return () => {
        obj.rotation.set(
          THREE.MathUtils.degToRad(v.x),
          THREE.MathUtils.degToRad(v.y),
          THREE.MathUtils.degToRad(v.z),
        );
        obj.updateMatrixWorld(true);
      };
    }
    if (head === 'quaternion') {
      const q = parseQuaternion(val);
      if (!q) {
        throw new Error(
          `mutation: ${nodePath}.quaternion requires [x, y, z, w] (nothing was changed)`,
        );
      }
      return () => {
        obj.quaternion.copy(q);
        obj.updateMatrixWorld(true);
      };
    }
    if ((head === 'intensity' || head === 'light_energy') && obj instanceof THREE.Light) {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`mutation: ${nodePath}.${head} requires a finite number (nothing was changed)`);
      }
      return () => {
        obj.intensity = val;
      };
    }
    if (head === 'color' && obj instanceof THREE.Light) {
      const c = parseColor(val);
      if (!c) throw new Error(`mutation: ${nodePath}.color requires a valid color (nothing was changed)`);
      return () => {
        obj.color.copy(c);
      };
    }
    if (
      head === 'distance' &&
      (obj instanceof THREE.PointLight || obj instanceof THREE.SpotLight)
    ) {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`mutation: ${nodePath}.distance requires a finite number (nothing was changed)`);
      }
      return () => {
        obj.distance = val;
      };
    }
    if (head === 'fov' && obj instanceof THREE.PerspectiveCamera) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0 || val >= 180) {
        throw new Error(
          `mutation: ${nodePath}.fov requires a finite number in (0, 180) (nothing was changed)`,
        );
      }
      return () => {
        obj.fov = val;
        obj.updateProjectionMatrix();
      };
    }
    if (
      (head === 'near' || head === 'far') &&
      (obj instanceof THREE.PerspectiveCamera || obj instanceof THREE.OrthographicCamera)
    ) {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`mutation: ${nodePath}.${head} requires a finite number (nothing was changed)`);
      }
      return () => {
        obj[head] = val;
        obj.updateProjectionMatrix();
      };
    }
    if (READONLY_OBJECT3D_KEYS.has(head)) {
      throw new Error(`mutation: ${nodePath}.${head} is read-only (nothing was changed)`);
    }
    const rec = obj as unknown as Record<string, unknown>;
    if (!(head in rec)) {
      throw new Error(
        `mutation: ${obj.type} at ${nodePath} has no property '${prop}' (nothing was changed)`,
      );
    }
    return planTypedAssignment(rec, head, val, `${nodePath}.${head}`, () => {
      obj.updateMatrixWorld(true);
    });
  }

  if (
    segments.length === 2 &&
    (head === 'position' || head === 'scale' || head === 'rotation' || head === 'rotation_degrees') &&
    (rest[0] === 'x' || rest[0] === 'y' || rest[0] === 'z')
  ) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`mutation: ${nodePath}.${prop} requires a finite number (nothing was changed)`);
    }
    const axis = rest[0];
    return () => {
      if (head === 'rotation_degrees') {
        obj.rotation[axis] = THREE.MathUtils.degToRad(val);
      } else {
        obj[head][axis] = val;
      }
      obj.updateMatrixWorld(true);
    };
  }

  if (READONLY_OBJECT3D_KEYS.has(head)) {
    throw new Error(`mutation: ${nodePath}.${prop} is read-only (nothing was changed)`);
  }
  let cursor: Record<string, unknown> = obj as unknown as Record<string, unknown>;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!(seg in cursor)) {
      throw new Error(
        `mutation: ${obj.type} at ${nodePath} has no property '${prop}' (nothing was changed)`,
      );
    }
    const next = cursor[seg];
    if (!next || typeof next !== 'object') {
      throw new Error(
        `mutation: ${nodePath}.${segments.slice(0, i + 1).join('.')} is not an object (nothing was changed)`,
      );
    }
    cursor = next as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1];
  if (!(leaf in cursor)) {
    throw new Error(
      `mutation: ${obj.type} at ${nodePath} has no property '${prop}' (nothing was changed)`,
    );
  }
  return planTypedAssignment(cursor, leaf, val, `${nodePath}.${prop}`, () => {
    obj.updateMatrixWorld(true);
  });
}

export function planAndApplyProbeMutations(
  state: BridgeState,
  rawMutations: unknown,
): number {
  if (rawMutations === undefined || rawMutations === null) {
    return 0;
  }
  if (!Array.isArray(rawMutations)) {
    throw new Error('mutations must be an array (nothing was changed)');
  }
  const planned: Array<() => void> = [];
  for (let i = 0; i < rawMutations.length; i++) {
    planned.push(planSingleMutation(state, rawMutations[i], i));
  }
  for (const apply of planned) {
    apply();
  }
  return planned.length;
}
