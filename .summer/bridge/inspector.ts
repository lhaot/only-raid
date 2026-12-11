import type * as THREE from 'three';

export type SummerInspectorFieldType =
  | 'float'
  | 'int'
  | 'bool'
  | 'enum'
  | 'string'
  | 'color'
  | 'vec2'
  | 'vec3';

export interface SummerInspectorFieldSpec<T = unknown> {
  type?: SummerInspectorFieldType;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  group?: string;
  default?: T;
  value?: T;
  get?: () => T;
  set?: (value: T) => void;
}

export type SummerInspectorSchema = Record<string, SummerInspectorFieldSpec>;

export interface SerializedInspectorField {
  name: string;
  label?: string;
  type: SummerInspectorFieldType;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  group?: string;
  default: unknown;
  value: unknown;
}

interface LiveBindings {
  getters: Map<string, () => unknown>;
  setters: Map<string, (value: unknown) => void>;
}

const liveBindingsByObject = new WeakMap<THREE.Object3D, LiveBindings>();

function inferFieldType(spec: SummerInspectorFieldSpec, sample: unknown): SummerInspectorFieldType {
  if (spec.type) return spec.type;
  if (Array.isArray(spec.options) && spec.options.length > 0) return 'enum';
  if (typeof sample === 'boolean') return 'bool';
  if (typeof sample === 'number') {
    if (
      Number.isInteger(sample) &&
      (spec.step === undefined || Number.isInteger(spec.step)) &&
      (spec.min === undefined || Number.isInteger(spec.min)) &&
      (spec.max === undefined || Number.isInteger(spec.max))
    ) {
      return 'int';
    }
    return 'float';
  }
  if (typeof sample === 'string') {
    if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(sample.trim())) {
      return 'color';
    }
    return 'string';
  }
  if (Array.isArray(sample) && sample.every((n) => typeof n === 'number')) {
    if (sample.length === 2) return 'vec2';
    if (sample.length >= 3) return 'vec3';
  }
  return 'float';
}

function defaultValueForType(type: SummerInspectorFieldType, options?: string[]): unknown {
  switch (type) {
    case 'float':
    case 'int':
      return 0;
    case 'bool':
      return false;
    case 'enum':
      return options?.[0] ?? '';
    case 'string':
      return '';
    case 'color':
      return '#FFFFFF';
    case 'vec2':
      return [0, 0];
    case 'vec3':
      return [0, 0, 0];
  }
}

function coerceValue(
  type: SummerInspectorFieldType,
  raw: unknown,
  spec: SummerInspectorFieldSpec,
): unknown {
  switch (type) {
    case 'float': {
      let n = Number(raw);
      if (!Number.isFinite(n)) return spec.default ?? 0;
      if (typeof spec.min === 'number' && Number.isFinite(spec.min)) n = Math.max(spec.min, n);
      if (typeof spec.max === 'number' && Number.isFinite(spec.max)) n = Math.min(spec.max, n);
      return Math.round(n * 10_000) / 10_000;
    }
    case 'int': {
      let n = Math.round(Number(raw));
      if (!Number.isFinite(n)) return spec.default ?? 0;
      if (typeof spec.min === 'number' && Number.isFinite(spec.min)) n = Math.max(Math.round(spec.min), n);
      if (typeof spec.max === 'number' && Number.isFinite(spec.max)) n = Math.min(Math.round(spec.max), n);
      return n;
    }
    case 'bool':
      return Boolean(raw);
    case 'enum': {
      const s = String(raw ?? '');
      if (Array.isArray(spec.options) && spec.options.length > 0 && !spec.options.includes(s)) {
        const idx = Number(raw);
        if (Number.isInteger(idx) && idx >= 0 && idx < spec.options.length) {
          return spec.options[idx];
        }
      }
      return s;
    }
    case 'string':
      return String(raw ?? '');
    case 'color': {
      if (typeof raw === 'string') return raw.trim();
      if (Array.isArray(raw) && raw.length >= 3) {
        const r = Math.round(Math.min(1, Math.max(0, Number(raw[0]) || 0)) * 255);
        const g = Math.round(Math.min(1, Math.max(0, Number(raw[1]) || 0)) * 255);
        const b = Math.round(Math.min(1, Math.max(0, Number(raw[2]) || 0)) * 255);
        return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
      }
      return '#FFFFFF';
    }
    case 'vec2': {
      if (Array.isArray(raw) && raw.length >= 2) {
        return [Number(raw[0]) || 0, Number(raw[1]) || 0];
      }
      return [0, 0];
    }
    case 'vec3': {
      if (Array.isArray(raw) && raw.length >= 3) {
        return [Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0];
      }
      return [0, 0, 0];
    }
  }
}

/**
 * Expose creator-editable tuning controls on any Three.js `Object3D`.
 *
 * Controls appear automatically in Summer Studio's Inspector under **Tuning**
 * when the object is selected, and edits update live via `scene.set_property`.
 */
export function exposeInspector<T extends THREE.Object3D>(
  object: T,
  schema: SummerInspectorSchema,
): T {
  const bindings: LiveBindings = liveBindingsByObject.get(object) ?? {
    getters: new Map(),
    setters: new Map(),
  };
  const existing =
    object.userData.summerInspector && typeof object.userData.summerInspector === 'object'
      ? (object.userData.summerInspector as Record<string, SummerInspectorFieldSpec>)
      : {};
  const values =
    object.userData.summerValues && typeof object.userData.summerValues === 'object'
      ? (object.userData.summerValues as Record<string, unknown>)
      : {};

  for (const [name, spec] of Object.entries(schema)) {
    const sample = spec.get ? spec.get() : (spec.value ?? spec.default);
    const type = inferFieldType(spec, sample);
    const def = spec.default !== undefined ? spec.default : (sample ?? defaultValueForType(type, spec.options));
    existing[name] = {
      type,
      label: spec.label,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      options: spec.options ? [...spec.options] : undefined,
      group: spec.group,
      default: def,
    };
    if (values[name] === undefined) {
      values[name] = sample !== undefined ? sample : def;
    }
    if (typeof spec.get === 'function') {
      bindings.getters.set(name, spec.get);
    }
    if (typeof spec.set === 'function') {
      bindings.setters.set(name, spec.set);
    }
  }

  object.userData.summerInspector = existing;
  object.userData.summerValues = values;
  liveBindingsByObject.set(object, bindings);
  return object;
}

/**
 * Serialize all exposed inspector fields and their current live values for `inspect_node`.
 */
export function readInspectorSchema(object: THREE.Object3D): SerializedInspectorField[] {
  const raw = object.userData?.summerInspector;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [];
  }
  const bindings = liveBindingsByObject.get(object);
  const values =
    object.userData?.summerValues && typeof object.userData.summerValues === 'object'
      ? (object.userData.summerValues as Record<string, unknown>)
      : {};

  const out: SerializedInspectorField[] = [];
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const spec = entry as SummerInspectorFieldSpec;
    const getter = bindings?.getters.get(name) ?? (typeof spec.get === 'function' ? spec.get : undefined);
    const current = getter ? getter() : (values[name] ?? spec.value ?? spec.default);
    const type = inferFieldType(spec, current ?? spec.default);
    const def = spec.default !== undefined ? spec.default : (current ?? defaultValueForType(type, spec.options));
    const val = current !== undefined ? current : def;
    out.push({
      name,
      label: spec.label,
      type,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      options: spec.options,
      group: spec.group,
      default: def,
      value: val,
    });
  }
  return out;
}

/**
 * Apply a `scene.set_property` update to an exposed inspector field if present on `object`.
 * Returns `{ handled: true, value }` when the property belongs to `summerInspector`.
 */
export function applyInspectorProperty(
  object: THREE.Object3D,
  prop: string,
  rawValue: unknown,
): { handled: boolean; value: unknown } {
  const raw = object.userData?.summerInspector;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { handled: false, value: rawValue };
  }
  const record = raw as Record<string, SummerInspectorFieldSpec | undefined>;
  const spec = record[prop];
  if (!spec || typeof spec !== 'object') {
    return { handled: false, value: rawValue };
  }

  const type = inferFieldType(spec, spec.default ?? rawValue);
  const coerced = coerceValue(type, rawValue, spec);

  const values =
    object.userData.summerValues && typeof object.userData.summerValues === 'object'
      ? (object.userData.summerValues as Record<string, unknown>)
      : {};
  values[prop] = coerced;
  object.userData.summerValues = values;

  const setter =
    liveBindingsByObject.get(object)?.setters.get(prop) ??
    (typeof spec.set === 'function' ? spec.set : undefined);
  if (setter) {
    setter(coerced);
  }
  return { handled: true, value: coerced };
}
