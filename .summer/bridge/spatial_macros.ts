import * as THREE from 'three';
import type { CameraController } from './camera';
import { isEditorHelper } from './scene-viewport-kit';
import { collectRaycastTargets } from './scene_tree';
import {
  isDescendantOf,
  parseVec3,
  vec3Tuple,
  type BridgeState,
  type SceneNodeInfo,
} from './types';

type AxisIndex = 0 | 1 | 2;
type AlignMode = 'min' | 'center' | 'max' | 'none';

const AXIS_NAMES: readonly ['x', 'y', 'z'] = ['x', 'y', 'z'];
const MAX_REPEAT_COUNT = 200;

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const getCoord = (v: THREE.Vector3, axis: AxisIndex): number =>
  axis === 0 ? v.x : axis === 1 ? v.y : v.z;
const setCoord = (v: THREE.Vector3, axis: AxisIndex, val: number): void => {
  if (axis === 0) v.x = val;
  else if (axis === 1) v.y = val;
  else v.z = val;
};

function signedAxisVec(axis: AxisIndex, sign: 1 | -1): THREE.Vector3 {
  const v = new THREE.Vector3();
  setCoord(v, axis, sign);
  return v;
}

export function resolveSceneNode(state: BridgeState, rawPath: unknown): THREE.Object3D | null {
  if (typeof rawPath !== 'string') return null;
  const cleaned = rawPath.trim().replace(/^\.?\//, '');
  if (!cleaned) return null;
  const direct = state.pathToObject.get(cleaned);
  if (direct && !isEditorHelper(direct)) return direct;
  const rootName = state.scene.name || state.scene.type;
  const prefixed = state.pathToObject.get(`${rootName}/${cleaned}`);
  if (prefixed && !isEditorHelper(prefixed)) return prefixed;
  for (const [candidatePath, candidateObj] of state.pathToObject.entries()) {
    if (!isEditorHelper(candidateObj) && (candidateObj.name === cleaned || candidatePath.endsWith(`/${cleaned}`))) {
      return candidateObj;
    }
  }
  return null;
}

function requireNode(state: BridgeState, raw: unknown, errPrefix: string): THREE.Object3D {
  const obj = resolveSceneNode(state, raw);
  if (!obj || obj === state.scene) {
    throw new Error(`${errPrefix} not found: ${String(raw ?? '')}`);
  }
  return obj;
}

export function measureStrictWorldBounds(obj: THREE.Object3D): {
  box: THREE.Box3;
  hasGeometry: boolean;
} {
  obj.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  obj.traverse((child) => {
    if (isEditorHelper(child) || child.userData.__summerSkyDome === true || !child.visible) return;
    if (child instanceof THREE.Mesh || child instanceof THREE.Sprite) {
      box.expandByObject(child);
    }
  });
  if (box.isEmpty()) {
    const pos = new THREE.Vector3();
    obj.getWorldPosition(pos);
    box.set(pos.clone(), pos.clone());
    return { box, hasGeometry: false };
  }
  return { box, hasGeometry: true };
}

function forEachBoxCorner(box: THREE.Box3, fn: (x: number, y: number, z: number) => void): void {
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) fn(x, y, z);
    }
  }
}

function measureLocalBounds(obj: THREE.Object3D): THREE.Box3 {
  obj.updateWorldMatrix(true, true);
  const invRoot = obj.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  const corner = new THREE.Vector3();
  const relMat = new THREE.Matrix4();

  obj.traverse((child) => {
    if (isEditorHelper(child) || child.userData.__summerSkyDome === true || !child.visible) return;
    if (child instanceof THREE.Mesh && child.geometry) {
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      const gb = child.geometry.boundingBox;
      if (!gb || gb.isEmpty()) return;
      relMat.multiplyMatrices(invRoot, child.matrixWorld);
      forEachBoxCorner(gb, (x, y, z) => {
        box.expandByPoint(corner.set(x, y, z).applyMatrix4(relMat));
      });
    }
  });
  if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0));
  return box;
}

function supportProjectionAlongAxis(
  obj: THREE.Object3D,
  origin: THREE.Vector3,
  unitAxis: THREE.Vector3,
): { minProj: number; maxProj: number } {
  obj.updateWorldMatrix(true, true);
  let minProj = Infinity;
  let maxProj = -Infinity;
  const corner = new THREE.Vector3();
  const record = (pt: THREE.Vector3): void => {
    const p = pt.sub(origin).dot(unitAxis);
    if (p < minProj) minProj = p;
    if (p > maxProj) maxProj = p;
  };

  obj.traverse((child) => {
    if (isEditorHelper(child) || child.userData.__summerSkyDome === true || !child.visible) return;
    if (child instanceof THREE.Mesh && child.geometry) {
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      const gb = child.geometry.boundingBox;
      if (!gb || gb.isEmpty()) return;
      forEachBoxCorner(gb, (x, y, z) => {
        record(corner.set(x, y, z).applyMatrix4(child.matrixWorld));
      });
    }
  });

  if (!Number.isFinite(minProj)) {
    const { box, hasGeometry } = measureStrictWorldBounds(obj);
    if (!hasGeometry) return { minProj: 0, maxProj: 0 };
    forEachBoxCorner(box, (x, y, z) => record(corner.set(x, y, z)));
  }
  return { minProj, maxProj };
}

export function setWorldPosition(obj: THREE.Object3D, worldPos: THREE.Vector3): void {
  if (obj.parent) {
    obj.parent.updateWorldMatrix(true, false);
    obj.position.copy(obj.parent.worldToLocal(worldPos.clone()));
  } else {
    obj.position.copy(worldPos);
  }
  obj.updateMatrixWorld(true);
}

export function translateWorld(obj: THREE.Object3D, worldDelta: THREE.Vector3): void {
  obj.updateWorldMatrix(true, false);
  const worldPos = new THREE.Vector3();
  obj.getWorldPosition(worldPos);
  setWorldPosition(obj, worldPos.add(worldDelta));
}

export function setWorldQuaternion(obj: THREE.Object3D, worldQuat: THREE.Quaternion): void {
  if (obj.parent) {
    obj.parent.updateWorldMatrix(true, false);
    const parentQuat = new THREE.Quaternion();
    obj.parent.getWorldQuaternion(parentQuat);
    obj.quaternion.copy(parentQuat.invert().multiply(worldQuat)).normalize();
  } else {
    obj.quaternion.copy(worldQuat).normalize();
  }
  obj.updateMatrixWorld(true);
}

function formatBounds(box: THREE.Box3): Record<string, unknown> {
  return {
    min: vec3Tuple(box.min),
    max: vec3Tuple(box.max),
    center: vec3Tuple(box.getCenter(new THREE.Vector3())),
    size: vec3Tuple(box.getSize(new THREE.Vector3())),
  };
}

function formatTransform(obj: THREE.Object3D): Record<string, unknown> {
  obj.updateWorldMatrix(true, false);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  obj.matrixWorld.decompose(pos, quat, scl);
  const euler = new THREE.Euler().setFromQuaternion(quat);
  return {
    position: vec3Tuple(pos),
    rotation: vec3Tuple(new THREE.Vector3(euler.x, euler.y, euler.z)),
    rotation_degrees: vec3Tuple(
      new THREE.Vector3(
        THREE.MathUtils.radToDeg(euler.x),
        THREE.MathUtils.radToDeg(euler.y),
        THREE.MathUtils.radToDeg(euler.z),
      ),
    ),
    scale: vec3Tuple(scl),
  };
}

function parseAxisIndex(raw: unknown): AxisIndex | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return s === 'x' ? 0 : s === 'y' ? 1 : s === 'z' ? 2 : null;
}

const SIGNED_AXIS_TABLE: Record<string, { axis: AxisIndex; sign: 1 | -1; token: string }> = {
  '+x': { axis: 0, sign: 1, token: '+x' },
  x: { axis: 0, sign: 1, token: '+x' },
  right: { axis: 0, sign: 1, token: '+x' },
  '-x': { axis: 0, sign: -1, token: '-x' },
  left: { axis: 0, sign: -1, token: '-x' },
  '+y': { axis: 1, sign: 1, token: '+y' },
  y: { axis: 1, sign: 1, token: '+y' },
  top: { axis: 1, sign: 1, token: '+y' },
  up: { axis: 1, sign: 1, token: '+y' },
  '-y': { axis: 1, sign: -1, token: '-y' },
  bottom: { axis: 1, sign: -1, token: '-y' },
  down: { axis: 1, sign: -1, token: '-y' },
  '+z': { axis: 2, sign: 1, token: '+z' },
  z: { axis: 2, sign: 1, token: '+z' },
  front: { axis: 2, sign: 1, token: '+z' },
  '-z': { axis: 2, sign: -1, token: '-z' },
  back: { axis: 2, sign: -1, token: '-z' },
};

function parseSignedAxis(
  rawSide: unknown,
  rawAxis?: unknown,
): { axis: AxisIndex; sign: 1 | -1; token: string } | null {
  if (typeof rawSide !== 'string') return null;
  const s = rawSide.trim().toLowerCase();
  if (SIGNED_AXIS_TABLE[s]) return SIGNED_AXIS_TABLE[s];
  if ((s === 'max' || s === 'min') && typeof rawAxis === 'string') {
    const axis = parseAxisIndex(rawAxis);
    if (axis !== null) {
      const sign: 1 | -1 = s === 'max' ? 1 : -1;
      return { axis, sign, token: `${sign > 0 ? '+' : '-'}${AXIS_NAMES[axis]}` };
    }
  }
  return null;
}

function parseAlignMode(raw: unknown): AlignMode | null {
  if (typeof raw !== 'string') return null;
  switch (raw.trim().toLowerCase()) {
    case 'min': return 'min';
    case 'center': case 'centre': return 'center';
    case 'max': return 'max';
    case 'none': case 'keep': return 'none';
    default: return null;
  }
}

function collectRaycastTargetsUnder(
  root: THREE.Object3D,
  excludeRoot?: THREE.Object3D | null,
): THREE.Object3D[] {
  const targets: THREE.Object3D[] = [];
  const walk = (obj: THREE.Object3D): void => {
    if (isEditorHelper(obj) || obj.userData.__summerSkyDome === true || !obj.visible) return;
    if (excludeRoot && (obj === excludeRoot || isDescendantOf(obj, excludeRoot))) return;
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) targets.push(obj);
    for (const child of obj.children) walk(child);
  };
  walk(root);
  return targets;
}

export function macroPlaceAdjacent(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const node = requireNode(state, params.node_path ?? params.subject, 'place_adjacent node');
  const reference = requireNode(state, params.reference_path ?? params.reference, 'place_adjacent reference');
  if (node === reference || isDescendantOf(reference, node)) {
    throw new Error('place_adjacent node_path cannot be the reference or an ancestor of it');
  }
  const parsedSide = parseSignedAxis(params.side, params.axis);
  if (!parsedSide) {
    throw new Error(`place_adjacent invalid side '${String(params.side ?? '')}' (expected +x|-x|+y|-y|+z|-z)`);
  }
  const gap = params.gap === undefined ? 0 : Number(params.gap);
  if (!Number.isFinite(gap)) throw new Error('place_adjacent gap must be a finite number');

  const perAxis: [AlignMode, AlignMode, AlignMode] = ['center', 'center', 'center'];
  const rawAlign = params.align ?? params.alignOtherAxes;
  if (rawAlign !== undefined && rawAlign !== null) {
    if (typeof rawAlign === 'string') {
      const m = parseAlignMode(rawAlign);
      if (!m) throw new Error(`place_adjacent invalid align '${rawAlign}' (expected min|center|max|none)`);
      perAxis[0] = perAxis[1] = perAxis[2] = m;
    } else if (typeof rawAlign === 'object' && !Array.isArray(rawAlign)) {
      const rec = rawAlign as Record<string, unknown>;
      for (const a of [0, 1, 2] as AxisIndex[]) {
        const key = AXIS_NAMES[a];
        if (rec[key] !== undefined) {
          const m = parseAlignMode(rec[key]);
          if (!m) throw new Error(`place_adjacent invalid align.${key} '${String(rec[key])}'`);
          perAxis[a] = m;
        }
      }
    } else {
      throw new Error('place_adjacent align must be a string or per-axis object');
    }
  }

  const { box: nodeBox } = measureStrictWorldBounds(node);
  const { box: refBox } = measureStrictWorldBounds(reference);
  const nodeCenter = nodeBox.getCenter(new THREE.Vector3());
  const refCenter = refBox.getCenter(new THREE.Vector3());
  const delta = new THREE.Vector3();
  const { axis, sign } = parsedSide;
  setCoord(
    delta,
    axis,
    sign > 0
      ? getCoord(refBox.max, axis) + gap - getCoord(nodeBox.min, axis)
      : getCoord(refBox.min, axis) - gap - getCoord(nodeBox.max, axis),
  );
  for (const k of [0, 1, 2] as AxisIndex[]) {
    if (k === axis) continue;
    const mode = perAxis[k];
    if (mode === 'min') setCoord(delta, k, getCoord(refBox.min, k) - getCoord(nodeBox.min, k));
    else if (mode === 'max') setCoord(delta, k, getCoord(refBox.max, k) - getCoord(nodeBox.max, k));
    else if (mode === 'center') setCoord(delta, k, getCoord(refCenter, k) - getCoord(nodeCenter, k));
  }

  translateWorld(node, delta);
  camera.updateHelpersVisibility();
  const { box: finalBox } = measureStrictWorldBounds(node);
  const worldPos = new THREE.Vector3();
  node.getWorldPosition(worldPos);
  return {
    ok: true,
    node_path: state.objectToPath.get(node) ?? String(params.node_path ?? ''),
    reference_path: state.objectToPath.get(reference) ?? String(params.reference_path ?? ''),
    side: parsedSide.token,
    gap: round4(gap),
    position: vec3Tuple(worldPos),
    transform: formatTransform(node),
    world_bounds: formatBounds(finalBox),
  };
}

export function macroAttachToSurface(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const node = requireNode(state, params.node_path ?? params.subject, 'attach_to_surface node');
  const nodePath = state.objectToPath.get(node) ?? String(params.node_path ?? '');
  let targetObj: THREE.Object3D | null = null;
  const rawTarget = params.target_path ?? params.surface;
  if (typeof rawTarget === 'string' && rawTarget.trim().length > 0) {
    targetObj = requireNode(state, rawTarget, 'attach_to_surface target');
    if (targetObj === node || isDescendantOf(targetObj, node)) {
      throw new Error('attach_to_surface target_path cannot be the node or its descendant');
    }
  }
  const maxDist =
    typeof params.max_distance === 'number' && params.max_distance > 0 ? params.max_distance : 500;
  const offset =
    params.offset !== undefined
      ? Number(params.offset)
      : params.standoff !== undefined
        ? Number(params.standoff)
        : 0;
  if (!Number.isFinite(offset)) throw new Error('attach_to_surface offset must be a finite number');

  let localOutwardAxis = new THREE.Vector3(0, 1, 0);
  if (typeof params.attach_axis === 'string' && params.attach_axis.trim().length > 0) {
    const parsedAttach = parseSignedAxis(params.attach_axis);
    if (!parsedAttach) throw new Error(`attach_to_surface invalid attach_axis '${params.attach_axis}'`);
    localOutwardAxis = signedAxisVec(parsedAttach.axis, parsedAttach.sign).negate();
  }

  state.scene.updateMatrixWorld(true);
  const { box: nodeBox } = measureStrictWorldBounds(node);
  const nodeCenter = nodeBox.getCenter(new THREE.Vector3());
  const explicitOrigin = parseVec3(params.origin);
  let rayDir = parseVec3(params.direction);
  if (rayDir) {
    if (rayDir.lengthSq() < 1e-9) throw new Error('attach_to_surface direction must be non-zero');
    rayDir.normalize();
  } else if (targetObj) {
    const targetCenter = measureStrictWorldBounds(targetObj).box.getCenter(new THREE.Vector3());
    const toTarget = targetCenter.sub(explicitOrigin ?? nodeCenter);
    rayDir = toTarget.lengthSq() > 1e-9 ? toTarget.normalize() : new THREE.Vector3(0, -1, 0);
  } else {
    rayDir = new THREE.Vector3(0, -1, 0);
  }

  const rayOrigin = explicitOrigin
    ? explicitOrigin
    : nodeCenter
        .clone()
        .addScaledVector(
          rayDir,
          -(Math.max(0, -supportProjectionAlongAxis(node, nodeCenter, rayDir).minProj) + 0.01),
        );

  const raycaster = new THREE.Raycaster(rayOrigin, rayDir, 0.0001, maxDist);
  raycaster.camera = camera.getActiveViewportCamera();
  const candidates = targetObj
    ? collectRaycastTargetsUnder(targetObj, node)
    : collectRaycastTargets(state.scene, node);
  const hits = raycaster.intersectObjects(candidates, false);
  if (hits.length === 0) {
    return { ok: true, attached: false, node_path: nodePath, reason: 'no surface hit' };
  }

  const first = hits[0];
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(first.object.matrixWorld);
  const hitNormal = first.face
    ? first.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : rayDir.clone().negate();
  if (hitNormal.dot(rayDir) > 0) hitNormal.negate();

  if (params.align_normal === true) {
    setWorldQuaternion(node, new THREE.Quaternion().setFromUnitVectors(localOutwardAxis, hitNormal));
  }

  const { box: rotatedBox } = measureStrictWorldBounds(node);
  const rotatedCenter = rotatedBox.getCenter(new THREE.Vector3());
  const { minProj } = supportProjectionAlongAxis(node, rotatedCenter, hitNormal);
  const desiredCenter = first.point.clone().addScaledVector(hitNormal, -minProj + offset);
  translateWorld(node, desiredCenter.sub(rotatedCenter));
  camera.updateHelpersVisibility();

  const { box: finalBox } = measureStrictWorldBounds(node);
  const finalWorldPos = new THREE.Vector3();
  node.getWorldPosition(finalWorldPos);
  return {
    ok: true,
    attached: true,
    node_path: nodePath,
    hit_path: state.objectToPath.get(first.object) ?? first.object.name,
    hit_point: vec3Tuple(first.point),
    hit_normal: vec3Tuple(hitNormal),
    position: vec3Tuple(finalWorldPos),
    transform: formatTransform(node),
    world_bounds: formatBounds(finalBox),
  };
}

function makeUniqueChildName(parent: THREE.Object3D, prefix: string, index: number): string {
  const existing = new Set(parent.children.map((c) => c.name));
  let suffix = index;
  while (existing.has(`${prefix}${suffix}`)) suffix += 1;
  return `${prefix}${suffix}`;
}

export function macroRepeatAlong(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const source = requireNode(state, params.source_path ?? params.node_path, 'repeat_along source');
  const sourcePath = state.objectToPath.get(source) ?? String(params.source_path ?? '');
  let parentObj: THREE.Object3D = source.parent ?? state.scene;
  if (typeof params.parent_path === 'string' && params.parent_path.trim().length > 0) {
    const resolved = resolveSceneNode(state, params.parent_path);
    if (!resolved) throw new Error(`repeat_along parent not found: ${params.parent_path}`);
    parentObj = resolved;
  }

  const start = parseVec3(params.start);
  const end = parseVec3(params.end);
  const rawDir = parseVec3(params.direction);
  const rawCount = params.count !== undefined ? Number(params.count) : NaN;
  const rawSpacing = params.spacing !== undefined ? Number(params.spacing) : NaN;
  const positions: THREE.Vector3[] = [];
  let lineDir = new THREE.Vector3(1, 0, 0);

  if (start && end) {
    const spanVec = end.clone().sub(start);
    const totalLen = spanVec.length();
    if (totalLen > 1e-9) lineDir = spanVec.clone().normalize();
    if (Number.isFinite(rawCount)) {
      const count = Math.trunc(rawCount);
      if (count < 1 || count > MAX_REPEAT_COUNT) {
        throw new Error(`repeat_along count must be in 1..${MAX_REPEAT_COUNT}`);
      }
      for (let i = 0; i < count; i++) {
        positions.push(start.clone().lerp(end, count === 1 ? 0 : i / (count - 1)));
      }
    } else if (Number.isFinite(rawSpacing) && rawSpacing > 0) {
      const count = Math.min(MAX_REPEAT_COUNT, Math.max(1, Math.floor(totalLen / rawSpacing) + 1));
      for (let i = 0; i < count; i++) {
        positions.push(start.clone().addScaledVector(lineDir, i * rawSpacing));
      }
    } else {
      throw new Error('repeat_along with start and end requires count or positive spacing');
    }
  } else if (rawDir) {
    if (rawDir.lengthSq() < 1e-9) throw new Error('repeat_along direction must be non-zero');
    lineDir = rawDir.clone().normalize();
    if (!Number.isFinite(rawCount)) throw new Error('repeat_along with direction requires count');
    const count = Math.trunc(rawCount);
    if (count < 1 || count > MAX_REPEAT_COUNT) {
      throw new Error(`repeat_along count must be in 1..${MAX_REPEAT_COUNT}`);
    }
    let spacing = rawSpacing;
    if (!Number.isFinite(spacing)) {
      const size = measureStrictWorldBounds(source).box.getSize(new THREE.Vector3());
      spacing = Math.abs(lineDir.x) * size.x + Math.abs(lineDir.y) * size.y + Math.abs(lineDir.z) * size.z;
      if (spacing <= 1e-6) spacing = 1.0;
    }
    const basePos = start ?? source.getWorldPosition(new THREE.Vector3());
    for (let i = 0; i < count; i++) {
      positions.push(basePos.clone().addScaledVector(lineDir, (start ? i : i + 1) * spacing));
    }
  } else {
    throw new Error('repeat_along requires { start, end } or { direction, count }');
  }

  const prefix =
    typeof params.name_prefix === 'string' && params.name_prefix.length > 0
      ? params.name_prefix
      : `${source.name || source.type}_`;
  const createdObjs: THREE.Object3D[] = [];
  for (let i = 0; i < positions.length; i++) {
    const copy = source.clone(true);
    copy.userData = { ...source.userData };
    delete copy.userData.entityId;
    copy.name = makeUniqueChildName(parentObj, prefix, i + 1);
    parentObj.add(copy);
    if (params.align_to_path === true && lineDir.lengthSq() > 1e-9) {
      const up = Math.abs(lineDir.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const lookMat = new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), lineDir, up);
      setWorldQuaternion(copy, new THREE.Quaternion().setFromRotationMatrix(lookMat));
    }
    setWorldPosition(copy, positions[i]);
    createdObjs.push(copy);
  }

  rebuildTree();
  camera.updateHelpersVisibility();
  return {
    ok: true,
    source_path: sourcePath,
    count: createdObjs.length,
    created_paths: createdObjs.map((o) => state.objectToPath.get(o) ?? o.name),
    positions: positions.map((p) => vec3Tuple(p)),
  };
}

interface PortAccessor {
  getWorld(): { pos: THREE.Vector3; dir: THREE.Vector3 | null };
}

function makeLocalPortAccessor(
  owner: THREE.Object3D,
  localPos: THREE.Vector3,
  localDir: THREE.Vector3 | null,
): PortAccessor {
  return {
    getWorld() {
      owner.updateWorldMatrix(true, false);
      const pos = localPos.clone().applyMatrix4(owner.matrixWorld);
      if (!localDir) return { pos, dir: null };
      const quat = new THREE.Quaternion();
      owner.getWorldQuaternion(quat);
      return { pos, dir: localDir.clone().applyQuaternion(quat).normalize() };
    },
  };
}

function findDescendantByNameOrSubpath(root: THREE.Object3D, nameOrSubpath: string): THREE.Object3D | null {
  const cleaned = nameOrSubpath.trim().replace(/^\.?\//, '');
  if (!cleaned) return null;
  if (cleaned.includes('/')) {
    let cur: THREE.Object3D | null = root;
    for (const part of cleaned.split('/').filter(Boolean)) {
      cur = cur.children.find((c) => c.name === part) ?? null;
      if (!cur) break;
    }
    if (cur && cur !== root) return cur;
  }
  const direct = root.children.find((c) => c.name === cleaned);
  if (direct) return direct;
  let found: THREE.Object3D | null = null;
  root.traverse((child) => {
    if (!found && child !== root && child.name === cleaned) found = child;
  });
  return found;
}

function resolvePortSpec(owner: THREE.Object3D, rawSpec: unknown, label: string): PortAccessor {
  if (typeof rawSpec === 'string') {
    const trimmed = rawSpec.trim();
    if (!trimmed) throw new Error(`connect_ports ${label} must be non-empty`);
    const marker = findDescendantByNameOrSubpath(owner, trimmed);
    if (marker) {
      return {
        getWorld() {
          marker.updateWorldMatrix(true, false);
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          marker.getWorldPosition(pos);
          marker.getWorldQuaternion(quat);
          return { pos, dir: new THREE.Vector3(0, 0, -1).applyQuaternion(quat).normalize() };
        },
      };
    }
    const face = parseSignedAxis(trimmed);
    if (face) {
      const localBox = measureLocalBounds(owner);
      const localPos = localBox.getCenter(new THREE.Vector3());
      setCoord(
        localPos,
        face.axis,
        face.sign > 0 ? getCoord(localBox.max, face.axis) : getCoord(localBox.min, face.axis),
      );
      return makeLocalPortAccessor(owner, localPos, signedAxisVec(face.axis, face.sign));
    }
    throw new Error(`connect_ports ${label} '${trimmed}' not found as child marker or face (+x|-x|+y|-y|+z|-z)`);
  }

  const bareVec = parseVec3(rawSpec);
  if (bareVec) {
    return makeLocalPortAccessor(owner, bareVec, bareVec.lengthSq() > 1e-9 ? bareVec.clone().normalize() : null);
  }

  if (rawSpec && typeof rawSpec === 'object' && !Array.isArray(rawSpec)) {
    const rec = rawSpec as Record<string, unknown>;
    const posVec = parseVec3(rec.position);
    if (!posVec) throw new Error(`connect_ports ${label} object requires position [x, y, z]`);
    const dirVec = parseVec3(rec.direction);
    if (dirVec && dirVec.lengthSq() < 1e-9) throw new Error(`connect_ports ${label} direction must be non-zero`);
    const space = typeof rec.space === 'string' ? rec.space.trim().toLowerCase() : 'local';
    if (space === 'world') {
      owner.updateWorldMatrix(true, false);
      const localPos = posVec.clone().applyMatrix4(owner.matrixWorld.clone().invert());
      const invQuat = owner.getWorldQuaternion(new THREE.Quaternion()).invert();
      const localDir = dirVec ? dirVec.clone().normalize().applyQuaternion(invQuat).normalize() : null;
      return makeLocalPortAccessor(owner, localPos, localDir);
    }
    return makeLocalPortAccessor(owner, posVec, dirVec ? dirVec.clone().normalize() : null);
  }
  throw new Error(`connect_ports invalid ${label}`);
}

export function macroConnectPorts(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const source = requireNode(state, params.source_path ?? params.node_path ?? params.subject, 'connect_ports source');
  const target = requireNode(state, params.target_path ?? params.target, 'connect_ports target');
  if (source === target || isDescendantOf(target, source)) {
    throw new Error('connect_ports source_path cannot be the target or an ancestor of it');
  }
  const gap =
    params.gap !== undefined ? Number(params.gap) : params.offset !== undefined ? Number(params.offset) : 0;
  if (!Number.isFinite(gap)) throw new Error('connect_ports gap must be a finite number');

  const srcPort = resolvePortSpec(source, params.source_port ?? params.subjectPort, 'source_port');
  const tgtPort = resolvePortSpec(target, params.target_port ?? params.targetPort, 'target_port');
  const rawMode = typeof params.align_mode === 'string' ? params.align_mode.trim().toLowerCase() : 'auto';
  const alignMode = params.align_rotation === false ? 'none' : rawMode;

  const tgtInfo = tgtPort.getWorld();
  const srcBefore = srcPort.getWorld();
  if (alignMode !== 'none' && srcBefore.dir && tgtInfo.dir) {
    const desiredDir = tgtInfo.dir.clone().negate().normalize();
    const curDir = srcBefore.dir.clone().normalize();
    const srcQuat = source.getWorldQuaternion(new THREE.Quaternion());
    const useYaw =
      alignMode === 'yaw' ||
      (alignMode === 'auto' && Math.abs(curDir.y) < 0.9 && Math.abs(desiredDir.y) < 0.9);
    if (useYaw) {
      const deltaYaw = Math.atan2(desiredDir.x, desiredDir.z) - Math.atan2(curDir.x, curDir.z);
      const yawQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), deltaYaw);
      setWorldQuaternion(source, yawQuat.multiply(srcQuat));
    } else if (alignMode === 'full' || alignMode === 'basis' || alignMode === 'auto') {
      const deltaQuat = new THREE.Quaternion().setFromUnitVectors(curDir, desiredDir);
      setWorldQuaternion(source, deltaQuat.multiply(srcQuat));
    } else {
      throw new Error(`connect_ports invalid align_mode '${rawMode}' (expected auto|yaw|full|basis|none)`);
    }
  }

  const srcAfterRot = srcPort.getWorld();
  const desiredPortWorld = tgtInfo.pos.clone();
  if (tgtInfo.dir && Math.abs(gap) > 0) desiredPortWorld.addScaledVector(tgtInfo.dir, gap);
  translateWorld(source, desiredPortWorld.clone().sub(srcAfterRot.pos));
  camera.updateHelpersVisibility();

  const srcFinal = srcPort.getWorld();
  let angleDeg = 0;
  if (srcFinal.dir && tgtInfo.dir) {
    const dot = Math.max(-1, Math.min(1, srcFinal.dir.dot(tgtInfo.dir.clone().negate())));
    angleDeg = THREE.MathUtils.radToDeg(Math.acos(dot));
  }
  const { box: finalBox } = measureStrictWorldBounds(source);
  const worldPos = source.getWorldPosition(new THREE.Vector3());
  return {
    ok: true,
    source_path: state.objectToPath.get(source) ?? String(params.source_path ?? ''),
    target_path: state.objectToPath.get(target) ?? String(params.target_path ?? ''),
    position: vec3Tuple(worldPos),
    transform: formatTransform(source),
    world_bounds: formatBounds(finalBox),
    port_distance: round4(srcFinal.pos.distanceTo(desiredPortWorld)),
    angle_degrees: round4(angleDeg),
  };
}

export function macroAlignDistribute3D(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const axis = parseAxisIndex(params.axis);
  if (axis === null) {
    throw new Error(`align_distribute_3d invalid axis '${String(params.axis ?? '')}' (expected x|y|z)`);
  }
  const mode = typeof params.mode === 'string' ? params.mode.trim().toLowerCase() : '';
  if (!['min', 'center', 'max', 'distribute_even', 'distribute_gap'].includes(mode)) {
    throw new Error(
      `align_distribute_3d invalid mode '${mode}' (expected min|center|max|distribute_even|distribute_gap)`,
    );
  }
  const gap = params.gap === undefined ? 0 : Number(params.gap);
  if (!Number.isFinite(gap)) throw new Error('align_distribute_3d gap must be a finite number');
  const rawPaths = Array.isArray(params.node_paths) ? params.node_paths : [];
  if (rawPaths.length < 2) throw new Error('align_distribute_3d requires at least 2 node_paths');

  const seen = new Set<THREE.Object3D>();
  const items = rawPaths.map((raw, origIndex) => {
    const obj = requireNode(state, raw, 'align_distribute_3d node');
    if (seen.has(obj)) throw new Error(`align_distribute_3d duplicate node: ${String(raw ?? '')}`);
    seen.add(obj);
    const { box } = measureStrictWorldBounds(obj);
    const minVal = getCoord(box.min, axis);
    const maxVal = getCoord(box.max, axis);
    return {
      obj,
      path: state.objectToPath.get(obj) ?? String(raw),
      minVal,
      maxVal,
      centerVal: (minVal + maxVal) * 0.5,
      sizeVal: maxVal - minVal,
      origIndex,
    };
  });

  const shiftAxis = (obj: THREE.Object3D, amount: number): void => {
    if (Math.abs(amount) <= 1e-6) return;
    const delta = new THREE.Vector3();
    setCoord(delta, axis, amount);
    translateWorld(obj, delta);
  };

  if (mode === 'min' || mode === 'center' || mode === 'max') {
    const refMode = typeof params.reference === 'string' ? params.reference.trim().toLowerCase() : 'bounds';
    const targetVal =
      refMode === 'first'
        ? mode === 'min' ? items[0].minVal : mode === 'max' ? items[0].maxVal : items[0].centerVal
        : mode === 'min'
          ? Math.min(...items.map((it) => it.minVal))
          : mode === 'max'
            ? Math.max(...items.map((it) => it.maxVal))
            : (Math.min(...items.map((it) => it.minVal)) + Math.max(...items.map((it) => it.maxVal))) * 0.5;
    for (const it of items) {
      const cur = mode === 'min' ? it.minVal : mode === 'max' ? it.maxVal : it.centerVal;
      shiftAxis(it.obj, targetVal - cur);
    }
  } else {
    const ordered = [...items].sort((a, b) =>
      Math.abs(a.centerVal - b.centerVal) > 1e-5 ? a.centerVal - b.centerVal : a.origIndex - b.origIndex,
    );
    const stepGap =
      mode === 'distribute_even'
        ? (ordered[ordered.length - 1].maxVal -
            ordered[0].minVal -
            ordered.reduce((sum, it) => sum + it.sizeVal, 0)) /
          (ordered.length - 1)
        : gap;
    let cursor = ordered[0].minVal;
    for (const it of ordered) {
      shiftAxis(it.obj, cursor - it.minVal);
      cursor += it.sizeVal + stepGap;
    }
  }

  camera.updateHelpersVisibility();
  return {
    ok: true,
    axis: AXIS_NAMES[axis],
    mode,
    nodes: items.map((it) => ({
      node_path: it.path,
      position: vec3Tuple(it.obj.getWorldPosition(new THREE.Vector3())),
      world_bounds: formatBounds(measureStrictWorldBounds(it.obj).box),
    })),
  };
}

export function macroTestPlacement(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  params: Record<string, unknown>,
): Record<string, unknown> {
  rebuildTree();
  const node = requireNode(state, params.node_path ?? params.subject, 'test_placement node');
  const nodePath = state.objectToPath.get(node) ?? String(params.node_path ?? '');
  const tolerance =
    typeof params.tolerance === 'number' && params.tolerance >= 0
      ? params.tolerance
      : typeof params.clearance === 'number' && params.clearance >= 0
        ? params.clearance
        : 0.001;
  const groundMaxDist =
    typeof params.ground_max_distance === 'number' && params.ground_max_distance > 0
      ? params.ground_max_distance
      : 50.0;
  const groundThreshold =
    typeof params.ground_threshold === 'number' && params.ground_threshold >= 0
      ? params.ground_threshold
      : 0.05;
  const requireGround = params.require_ground === true;
  const candidatePos = parseVec3(params.position);
  const candidateRotDeg = parseVec3(params.rotation_degrees);

  const savedPos = node.position.clone();
  const savedQuat = node.quaternion.clone();
  const savedScale = node.scale.clone();

  try {
    if (candidateRotDeg) {
      node.rotation.set(
        THREE.MathUtils.degToRad(candidateRotDeg.x),
        THREE.MathUtils.degToRad(candidateRotDeg.y),
        THREE.MathUtils.degToRad(candidateRotDeg.z),
      );
      node.updateMatrixWorld(true);
    }
    if (candidatePos) setWorldPosition(node, candidatePos);

    state.scene.updateMatrixWorld(true);
    const { box: candidateBox } = measureStrictWorldBounds(node);
    const testedWorldPos = node.getWorldPosition(new THREE.Vector3());
    const otherTargets = collectRaycastTargets(state.scene, node);

    const overlaps: Array<Record<string, unknown>> = [];
    const seenPaths = new Set<string>();
    for (const other of otherTargets) {
      const otherBox = new THREE.Box3().setFromObject(other);
      if (otherBox.isEmpty()) continue;
      const px = Math.min(candidateBox.max.x, otherBox.max.x) - Math.max(candidateBox.min.x, otherBox.min.x);
      const py = Math.min(candidateBox.max.y, otherBox.max.y) - Math.max(candidateBox.min.y, otherBox.min.y);
      const pz = Math.min(candidateBox.max.z, otherBox.max.z) - Math.max(candidateBox.min.z, otherBox.min.z);
      if (px > tolerance && py > tolerance && pz > tolerance) {
        const otherPath = state.objectToPath.get(other) ?? other.name;
        if (seenPaths.has(otherPath)) continue;
        seenPaths.add(otherPath);
        overlaps.push({
          path: otherPath,
          name: other.name || other.type,
          penetration: [round4(px), round4(py), round4(pz)],
          overlap_volume: round4(px * py * pz),
        });
      }
    }

    const center = candidateBox.getCenter(new THREE.Vector3());
    const size = candidateBox.getSize(new THREE.Vector3());
    const probeY = candidateBox.min.y + Math.min(0.25, Math.max(0.05, size.y * 0.5));
    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(center.x, probeY, center.z),
      new THREE.Vector3(0, -1, 0),
      0.0001,
      groundMaxDist,
    );
    raycaster.camera = camera.getActiveViewportCamera();
    const hits = raycaster.intersectObjects(otherTargets, false);

    let groundGap: number | null = null;
    let grounded = false;
    let groundPath: string | null = null;
    if (hits.length > 0) {
      groundGap = round4(candidateBox.min.y - hits[0].point.y);
      grounded = Math.abs(groundGap) <= groundThreshold;
      groundPath = state.objectToPath.get(hits[0].object) ?? hits[0].object.name;
    }

    return {
      ok: true,
      node_path: nodePath,
      position: vec3Tuple(testedWorldPos),
      valid: overlaps.length === 0 && (!requireGround || grounded),
      overlaps,
      ground_gap: groundGap,
      grounded,
      ground_path: groundPath,
      world_bounds: formatBounds(candidateBox),
    };
  } finally {
    node.position.copy(savedPos);
    node.quaternion.copy(savedQuat);
    node.scale.copy(savedScale);
    node.updateMatrixWorld(true);
  }
}
