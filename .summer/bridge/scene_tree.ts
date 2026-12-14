import * as THREE from 'three';
import { isEditorHelper } from './scene-viewport-kit';
import {
  isDescendantOf,
  type BridgeState,
  type SceneNodeInfo,
  type SceneShadingMode,
} from './types';

export function detectOwnSkyOrBg(scene: THREE.Scene): boolean {
  if (scene.background !== null) return true;
  let foundSky = false;
  scene.traverse((obj) => {
    if (!isEditorHelper(obj) && obj.userData.__summerSkyDome === true) {
      foundSky = true;
    }
  });
  return foundSky;
}

export function computeObjectWorldBounds(obj: THREE.Object3D): THREE.Box3 {
  obj.parent?.updateWorldMatrix(true, false);
  const box = new THREE.Box3();
  const expand = (child: THREE.Object3D): void => {
    if (isEditorHelper(child)) return;
    if (
      child.userData.__summerSkyDome !== true &&
      (child instanceof THREE.Mesh || child instanceof THREE.Sprite)
    ) {
      // Three.js includes the entire subtree and updates its world matrices.
      box.expandByObject(child);
      return;
    }
    child.updateWorldMatrix(false, false);
    for (const descendant of child.children) expand(descendant);
  };
  expand(obj);
  if (box.isEmpty()) {
    const pos = new THREE.Vector3();
    obj.getWorldPosition(pos);
    box.setFromCenterAndSize(pos, new THREE.Vector3(1, 1, 1));
  }
  return box;
}

export const ICON_PICK_RADIUS_PX = 14;

export function isPickableIcon3D(obj: THREE.Object3D): boolean {
  return (
    obj instanceof THREE.DirectionalLight ||
    obj instanceof THREE.PointLight ||
    obj instanceof THREE.SpotLight ||
    obj instanceof THREE.Camera
  );
}

export function collectRaycastTargets(
  scene: THREE.Scene,
  excludeRoot?: THREE.Object3D | null,
): THREE.Object3D[] {
  const targets: THREE.Object3D[] = [];
  const walk = (obj: THREE.Object3D): void => {
    if (isEditorHelper(obj)) return;
    if (obj.userData.__summerSkyDome === true) return;
    if (!obj.visible) return;
    if (excludeRoot && (obj === excludeRoot || isDescendantOf(obj, excludeRoot))) return;
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
      targets.push(obj);
    }
    for (const child of obj.children) {
      walk(child);
    }
  };
  walk(scene);
  return targets;
}

export interface PickScene3DOptions {
  scene: THREE.Scene;
  camera: THREE.Camera;
  ndc: THREE.Vector2;
  clientX: number;
  clientY: number;
  viewportRect: { left: number; top: number; width: number; height: number };
  iconRadiusPx?: number;
}

export interface PickCandidate3D {
  object: THREE.Object3D;
  dist: number;
  isIcon: boolean;
  pxDist: number;
}

export function pickSceneObjects3D(opts: PickScene3DOptions): PickCandidate3D[] {
  const { scene, camera, ndc, clientX, clientY, viewportRect } = opts;
  const iconRadiusPx = opts.iconRadiusPx ?? ICON_PICK_RADIUS_PX;

  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);

  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const rayOrigin = raycaster.ray.origin;
  const rayDir = raycaster.ray.direction;

  const byObject = new Map<THREE.Object3D, PickCandidate3D>();
  const recordHit = (candidate: PickCandidate3D): void => {
    const existing = byObject.get(candidate.object);
    if (!existing || candidate.dist < existing.dist) {
      byObject.set(candidate.object, candidate);
    }
  };

  // Exact ray-triangle intersection against visible scene geometry.
  const meshHits = raycaster.intersectObjects(collectRaycastTargets(scene), false);
  for (const hit of meshHits) {
    const chosen = findSelectableAncestor(scene, hit.object);
    recordHit({
      object: chosen,
      dist: hit.distance,
      isIcon: false,
      pxDist: 0,
    });
  }

  // Tight center-icon picking for Lights and Cameras (never light range spheres or frustum wires).
  const width = Math.max(1, viewportRect.width);
  const height = Math.max(1, viewportRect.height);
  const worldPos = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const delta = new THREE.Vector3();

  const walkIcons = (obj: THREE.Object3D): void => {
    if (isEditorHelper(obj)) return;
    if (obj.userData.__summerSkyDome === true) return;
    if (!obj.visible) return;
    if (obj !== camera && isPickableIcon3D(obj)) {
      obj.getWorldPosition(worldPos);
      const rayDist = delta.copy(worldPos).sub(rayOrigin).dot(rayDir);
      if (rayDist >= 0) {
        projected.copy(worldPos).project(camera);
        if (projected.z >= -1 && projected.z <= 1) {
          const sx = viewportRect.left + (projected.x * 0.5 + 0.5) * width;
          const sy = viewportRect.top + (-projected.y * 0.5 + 0.5) * height;
          const pxDist = Math.hypot(sx - clientX, sy - clientY);
          if (pxDist <= iconRadiusPx) {
            recordHit({
              object: obj,
              dist: rayDist,
              isIcon: true,
              pxDist,
            });
          }
        }
      }
    }
    for (const child of obj.children) {
      walkIcons(child);
    }
  };
  walkIcons(scene);

  const candidates = Array.from(byObject.values());
  candidates.sort((a, b) => {
    if (Math.abs(a.dist - b.dist) > 1e-4) return a.dist - b.dist;
    if (a.isIcon !== b.isIcon) return a.isIcon ? 1 : -1;
    if (Math.abs(a.pxDist - b.pxDist) > 1e-3) return a.pxDist - b.pxDist;
    return a.object.uuid.localeCompare(b.object.uuid);
  });
  return candidates;
}

export function findSelectableAncestor(scene: THREE.Scene, obj: THREE.Object3D): THREE.Object3D {
  let curr: THREE.Object3D | null = obj;
  while (curr && curr.parent && curr.parent !== scene) {
    if (curr.userData.__summerEntityRoot === true) {
      return curr;
    }
    curr = curr.parent;
  }
  return obj;
}

export function rebuildSceneTree(
  state: BridgeState,
  applyShading: (targetShading: SceneShadingMode, force?: boolean) => void,
): SceneNodeInfo[] {
  state.pathToObject = new Map();
  state.objectToPath = new Map();

  const walk = (
    obj: THREE.Object3D,
    parentPath: string,
    siblingCounts: Map<string, number>,
  ): SceneNodeInfo => {
    const baseName = obj.name && obj.name.trim().length > 0 ? obj.name.trim() : obj.type;
    const count = (siblingCounts.get(baseName) ?? 0) + 1;
    siblingCounts.set(baseName, count);
    const uniqueName = count > 1 ? `${baseName}#${count}` : baseName;
    const path = parentPath ? `${parentPath}/${uniqueName}` : uniqueName;

    state.pathToObject.set(path, obj);
    state.objectToPath.set(obj, path);

    const childCounts = new Map<string, number>();
    const children: SceneNodeInfo[] = [];
    for (const child of obj.children) {
      if (isEditorHelper(child)) continue;
      children.push(walk(child, path, childCounts));
    }

    const is2d =
      obj instanceof THREE.Sprite ||
      obj instanceof THREE.OrthographicCamera ||
      obj.userData.is2d === true;

    return {
      path,
      name: uniqueName,
      class_name: obj.type,
      is_2d: is2d,
      visible: obj.visible,
      children,
    };
  };

  const rootCounts = new Map<string, number>();
  const rootInfo = walk(state.scene, '', rootCounts);
  state.cachedTree = [rootInfo];

  if (state.selectedPath && !state.pathToObject.has(state.selectedPath)) {
    state.selectedPath = null;
  }
  state.hasOwnSkyOrBg = detectOwnSkyOrBg(state.scene);
  state.nodeGizmos.rebuild(state.scene, state.playCamera);
  applyShading(state.mode !== 'play' ? state.shading : 'shaded', true);
  return state.cachedTree;
}
