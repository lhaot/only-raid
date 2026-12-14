import * as THREE from 'three';
import type { CameraController } from './camera';
import type { GizmoAxis } from './scene-viewport-kit';
import { collectRaycastTargets, findSelectableAncestor, pickSceneObjects3D } from './scene_tree';
import { vec3Tuple, type BridgeState, type SceneNodeInfo } from './types';

function snapValue(val: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return val;
  return Math.round(val / step) * step;
}

async function persistObjectTransform(
  scenePath: string | null,
  obj: THREE.Object3D,
  toolMode: string,
  selectedPath: string | null,
): Promise<void> {
  const entityId = typeof obj.userData?.entityId === 'string' ? obj.userData.entityId : undefined;
  const nodeName = obj.name || undefined;
  if (!entityId && !nodeName) return;
  try {
    await fetch('/_summer_bridge/persist_level', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scene_path: scenePath ?? 'levels/main.level.json',
        op: 'set_transform',
        tool_mode: toolMode,
        entity_id: entityId,
        node_name: nodeName,
        before_selected: selectedPath ?? undefined,
        after_selected: selectedPath ?? undefined,
        position: vec3Tuple(obj.position),
        rotation: vec3Tuple(new THREE.Vector3(obj.rotation.x, obj.rotation.y, obj.rotation.z)),
        scale: vec3Tuple(obj.scale),
      }),
    });
  } catch {
    // Ignore transient network errors if dev server is restarting.
  }
}

function requestDaemonSceneHistory(direction: 'undo' | 'redo'): void {
  void fetch('/_summer_bridge/request_history', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ direction }),
  }).catch(() => {});
}

interface SafariGestureEvent extends UIEvent {
  scale: number;
  rotation: number;
  clientX?: number;
  clientY?: number;
}

export function isTrackpadScrollEvent(e: {
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}): boolean {
  if (e.deltaMode !== 0) return false;
  if (Math.abs(e.deltaX) > 0) return true;
  const absY = Math.abs(e.deltaY);
  if (absY === 0) return false;
  if (absY >= 100 && (absY % 120 === 0 || absY % 100 === 0)) return false;
  if (
    typeof e.wheelDeltaY === 'number' &&
    e.wheelDeltaY !== 0 &&
    Math.abs(e.wheelDeltaY) % 120 === 0 &&
    (!e.wheelDeltaX || e.wheelDeltaX === 0) &&
    absY >= 40
  ) {
    return false;
  }
  return !Number.isInteger(e.deltaY) || absY < 50;
}

const FLY_KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e', 'shift']);

function normalizeEditorKey(e: KeyboardEvent): string {
  switch (e.code) {
    case 'KeyW':
      return 'w';
    case 'KeyA':
      return 'a';
    case 'KeyS':
      return 's';
    case 'KeyD':
      return 'd';
    case 'KeyQ':
      return 'q';
    case 'KeyE':
      return 'e';
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'shift';
    default:
      return typeof e.key === 'string' ? e.key.toLowerCase() : '';
  }
}

export interface InputController {
  releaseActiveDrag(): void;
  dispose(): void;
}

export function createInputController(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
  pushState: (includeTree?: boolean) => Promise<void>,
): InputController {
  const { canvas, scene, transformGizmo } = state;

  let activePointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerMovedPx = 0;
  let gestureActive = false;
  let lastGestureScale = 1.0;

  let activeGizmoAxis: GizmoAxis | null = null;
  let gizmoDragTarget: THREE.Object3D | null = null;
  let gizmoDragDirty = false;
  let drag2DTarget: THREE.Object3D | null = null;
  let drag2DDirty = false;
  const drag2DStartWorld = new THREE.Vector3();
  const gizmoStartPos = new THREE.Vector3();
  const gizmoStartWorldOrigin = new THREE.Vector3();
  const gizmoStartWorldQuat = new THREE.Quaternion();
  const gizmoStartParentWorldInv = new THREE.Matrix4();
  const gizmoStartParentWorldQuatInv = new THREE.Quaternion();
  const gizmoStartScale = new THREE.Vector3();
  const gizmoDragAxisDir = new THREE.Vector3();
  const gizmoStartPlaneHit = new THREE.Vector3();
  const gizmoLastPlaneDelta = new THREE.Vector3();
  let gizmoStartVisualScale = 1.0;
  let gizmoStartScalar = 0;
  let gizmoHasStartScalar = false;
  let gizmoLastScalar = 0;
  let gizmoHasStartPlane = false;
  let gizmoLastAngle = 0;
  let gizmoAccumAngle = 0;
  let gizmoRotateViewSign = -1;
  let gizmoRotateGrazing = false;
  let gizmoStartClientX = 0;
  let gizmoStartClientY = 0;

  const SAME_CLICK_RADIUS_PX = 3;
  let lastPickX = -1e9;
  let lastPickY = -1e9;
  const lastPickCamWorld = new THREE.Matrix4();
  const lastPickCamProj = new THREE.Matrix4();
  let lastPickPaths: string[] = [];
  let lastPickIndex = -1;

  const matricesApproxEqual = (a: THREE.Matrix4, b: THREE.Matrix4): boolean => {
    const ae = a.elements;
    const be = b.elements;
    for (let i = 0; i < 16; i++) {
      if (Math.abs(ae[i] - be[i]) > 1e-4) return false;
    }
    return true;
  };

  const clientToWorld2D = (clientX: number, clientY: number): THREE.Vector3 => {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const aspect = width / height;
    const normX = ((clientX - rect.left) / width) * 2 - 1;
    const normY = ((clientY - rect.top) / height) * 2 - 1;
    return new THREE.Vector3(
      state.orthoCenter.x + normX * state.orthoHalfHeight * aspect,
      0,
      state.orthoCenter.z + normY * state.orthoHalfHeight,
    );
  };

  const clientToNdc = (clientX: number, clientY: number): THREE.Vector2 => {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
    );
  };

  const releaseActiveDrag = (): void => {
    if (activePointerId !== null) {
      try {
        if (canvas.hasPointerCapture?.(activePointerId)) {
          canvas.releasePointerCapture?.(activePointerId);
        }
      } catch {
        // Ignore if pointer already released by the browser.
      }
      activePointerId = null;
    }
    if (typeof document !== 'undefined' && document.pointerLockElement === canvas) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore if pointer lock is unsupported.
      }
    }
    state.dragKind = 'none';
    activeGizmoAxis = null;
    gizmoDragTarget = null;
    gizmoDragDirty = false;
    drag2DTarget = null;
    drag2DDirty = false;
    transformGizmo.setHighlightedAxis(null, null);
  };

  const isPlaneAxis = (axis: GizmoAxis): axis is 'xy' | 'xz' | 'yz' =>
    axis === 'xy' || axis === 'xz' || axis === 'yz';

  const planeNormal = (axis: 'xy' | 'xz' | 'yz'): THREE.Vector3 =>
    axis === 'xy'
      ? new THREE.Vector3(0, 0, 1)
      : axis === 'xz'
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(1, 0, 0);

  const axisVector = (axis: 'x' | 'y' | 'z'): THREE.Vector3 =>
    axis === 'x'
      ? new THREE.Vector3(1, 0, 0)
      : axis === 'y'
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(0, 0, 1);

  const projectRayOntoAxis = (
    ndc: THREE.Vector2,
    cam: THREE.Camera,
    origin: THREE.Vector3,
    axisDir: THREE.Vector3,
  ): number | null => {
    const axisN = axisDir.clone();
    if (axisN.lengthSq() < 1e-8) return null;
    axisN.normalize();
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const rayOrigin = raycaster.ray.origin;
    const rayDir = raycaster.ray.direction.clone().normalize();
    const w0 = origin.clone().sub(rayOrigin);
    const b = axisN.dot(rayDir);
    const denom = 1 - b * b;
    if (Math.abs(denom) < 0.02) return null;
    const d = axisN.dot(w0);
    const e = rayDir.dot(w0);
    const t = (b * e - d) / denom;
    return Number.isFinite(t) ? t : null;
  };

  const projectRayOntoPlane = (
    ndc: THREE.Vector2,
    cam: THREE.Camera,
    origin: THREE.Vector3,
    normal: THREE.Vector3,
  ): THREE.Vector3 | null => {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const rayOrigin = raycaster.ray.origin;
    const rayDir = raycaster.ray.direction.clone().normalize();
    const denom = rayDir.dot(normal);
    if (Math.abs(denom) < 0.02) return null;
    const t = origin.clone().sub(rayOrigin).dot(normal) / denom;
    if (!Number.isFinite(t)) return null;
    if (cam instanceof THREE.PerspectiveCamera && t <= 0) return null;
    return rayOrigin.clone().addScaledVector(rayDir, t);
  };

  const cameraViewDir = (cam: THREE.Camera, origin: THREE.Vector3): THREE.Vector3 => {
    cam.updateMatrixWorld();
    const camQuat = new THREE.Quaternion();
    cam.getWorldQuaternion(camQuat);
    const camBack = new THREE.Vector3(0, 0, 1).applyQuaternion(camQuat).normalize();
    if (cam instanceof THREE.OrthographicCamera) {
      return camBack;
    }
    const camPos = new THREE.Vector3();
    cam.getWorldPosition(camPos);
    const delta = camPos.sub(origin);
    return delta.lengthSq() > 1e-8 ? delta.normalize() : camBack;
  };

  const projectWorldToClient = (
    worldPt: THREE.Vector3,
    cam: THREE.Camera,
  ): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    const projected = worldPt.clone().project(cam);
    return {
      x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
    };
  };

  const computeRotateAngle = (
    clientX: number,
    clientY: number,
    cam: THREE.Camera,
    origin: THREE.Vector3,
  ): { angle: number; distPx: number } => {
    const c = projectWorldToClient(origin, cam);
    const dx = clientX - c.x;
    const dy = clientY - c.y;
    return { angle: Math.atan2(dy, dx), distPx: Math.hypot(dx, dy) };
  };

  const requestCanvasPointerLock = (): void => {
    if (typeof document !== 'undefined' && document.pointerLockElement === canvas) return;
    try {
      const lockRes = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (lockRes && typeof lockRes.catch === 'function') {
        lockRes.catch(() => {});
      }
    } catch {
      // WKWebView may not expose Pointer Lock; pointer capture still streams drags.
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (state.mode === 'play') return;
    e.stopImmediatePropagation();
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    pointerMovedPx = 0;

    if (state.mode === 'scene_3d' && e.button === 0 && !e.shiftKey && !e.altKey) {
      const ndc = clientToNdc(e.clientX, e.clientY);
      const cam = camera.getActiveEditorCamera3D();
      const hitAxis = transformGizmo.pickAxis(ndc, cam);
      const selectedObj = state.selectedPath ? (state.pathToObject.get(state.selectedPath) ?? null) : null;
      if (hitAxis && selectedObj && selectedObj !== scene) {
        selectedObj.updateWorldMatrix(true, false);
        state.dragKind = 'gizmo';
        activeGizmoAxis = hitAxis;
        gizmoDragTarget = selectedObj;
        gizmoDragDirty = false;
        gizmoStartPos.copy(selectedObj.position);
        gizmoStartScale.copy(selectedObj.scale);
        selectedObj.getWorldPosition(gizmoStartWorldOrigin);
        selectedObj.getWorldQuaternion(gizmoStartWorldQuat);
        gizmoStartVisualScale = Math.max(transformGizmo.root.scale.x, 0.25);
        if (selectedObj.parent) {
          selectedObj.parent.updateWorldMatrix(true, false);
          gizmoStartParentWorldInv.copy(selectedObj.parent.matrixWorld).invert();
          selectedObj.parent.getWorldQuaternion(gizmoStartParentWorldQuatInv).invert();
        } else {
          gizmoStartParentWorldInv.identity();
          gizmoStartParentWorldQuatInv.identity();
        }

        const tool = transformGizmo.getToolMode();
        if (isPlaneAxis(hitAxis)) {
          gizmoDragAxisDir.copy(planeNormal(hitAxis));
          const planeHit = projectRayOntoPlane(ndc, cam, gizmoStartWorldOrigin, gizmoDragAxisDir);
          gizmoHasStartPlane = planeHit !== null;
          gizmoStartPlaneHit.copy(planeHit ?? gizmoStartWorldOrigin);
          gizmoLastPlaneDelta.set(0, 0, 0);
        } else {
          const baseDir = axisVector(hitAxis);
          gizmoDragAxisDir.copy(
            tool === 'scale' ? baseDir.applyQuaternion(gizmoStartWorldQuat).normalize() : baseDir,
          );
          const startParam = projectRayOntoAxis(ndc, cam, gizmoStartWorldOrigin, gizmoDragAxisDir);
          gizmoHasStartScalar = startParam !== null;
          gizmoStartScalar = startParam ?? 0;
          gizmoLastScalar = gizmoStartScalar;

          const viewDir = cameraViewDir(cam, gizmoStartWorldOrigin);
          const sideDot = viewDir.dot(gizmoDragAxisDir);
          gizmoRotateGrazing = Math.abs(sideDot) < 0.05;
          gizmoRotateViewSign = sideDot >= 0 ? -1 : 1;
          const rotInit = computeRotateAngle(e.clientX, e.clientY, cam, gizmoStartWorldOrigin);
          gizmoLastAngle = rotInit.angle;
          gizmoAccumAngle = 0;
          gizmoStartClientX = e.clientX;
          gizmoStartClientY = e.clientY;
        }

        transformGizmo.setHighlightedAxis(hitAxis, hitAxis);
        activePointerId = e.pointerId;
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
    }

    if (state.mode === 'scene_2d' && e.button === 0 && !e.shiftKey && !e.altKey) {
      const tool = transformGizmo.getToolMode();
      const selectedObj = state.selectedPath ? (state.pathToObject.get(state.selectedPath) ?? null) : null;
      if ((tool === 'move' || tool === 'scale') && selectedObj && selectedObj !== scene) {
        const ndc = clientToNdc(e.clientX, e.clientY);
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(ndc, camera.getActiveViewportCamera());
        const hits = raycaster.intersectObjects(collectRaycastTargets(scene), false);
        const hitSelected =
          hits.length > 0 && findSelectableAncestor(scene, hits[0].object) === selectedObj;
        if (hitSelected) {
          state.dragKind = 'gizmo';
          drag2DTarget = selectedObj;
          drag2DDirty = false;
          gizmoStartPos.copy(selectedObj.position);
          gizmoStartScale.copy(selectedObj.scale);
          drag2DStartWorld.copy(clientToWorld2D(e.clientX, e.clientY));
          activePointerId = e.pointerId;
          canvas.setPointerCapture?.(e.pointerId);
          return;
        }
      }
    }

    if (state.mode === 'scene_2d') {
      state.dragKind = 'pan';
    } else if (e.button === 2) {
      state.dragKind = 'fly';
    } else if (e.button === 1 && !e.shiftKey) {
      state.dragKind = 'orbit';
    } else if (e.shiftKey || e.button === 1) {
      state.dragKind = 'pan';
    } else {
      state.dragKind = 'orbit';
    }
    activePointerId = e.pointerId;
    canvas.setPointerCapture?.(e.pointerId);
    if (state.dragKind === 'fly') {
      if (e.shiftKey) {
        state.editorKeysHeld.add('shift');
      } else {
        state.editorKeysHeld.delete('shift');
      }
      if (typeof canvas.setAttribute === 'function' && !canvas.hasAttribute?.('tabindex')) {
        canvas.setAttribute('tabindex', '-1');
      }
      canvas.focus?.({ preventScroll: true });
      requestCanvasPointerLock();
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (state.mode === 'play') return;
    e.stopImmediatePropagation();

    if (state.dragKind === 'none') {
      if (state.mode === 'scene_3d' && transformGizmo.root.visible) {
        const hitAxis = transformGizmo.pickAxis(
          clientToNdc(e.clientX, e.clientY),
          camera.getActiveEditorCamera3D(),
        );
        transformGizmo.setHighlightedAxis(hitAxis, null);
        canvas.style.cursor = hitAxis ? 'grab' : '';
      } else if (canvas.style.cursor) {
        canvas.style.cursor = '';
      }
      return;
    }

    if (state.dragKind === 'fly' && typeof e.shiftKey === 'boolean') {
      if (e.shiftKey) {
        state.editorKeysHeld.add('shift');
      } else if (e.isTrusted !== false) {
        state.editorKeysHeld.delete('shift');
      }
    }

    const locked = typeof document !== 'undefined' && document.pointerLockElement === canvas;
    const dx = locked ? e.movementX : e.clientX - lastPointerX;
    const dy = locked ? e.movementY : e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    pointerMovedPx += Math.hypot(dx, dy);

    if (state.mode === 'scene_3d' && state.dragKind === 'orbit' && pointerMovedPx >= 4) {
      requestCanvasPointerLock();
    }

    // Apply each input delta now. The viewport tick updates world matrices and
    // selection helpers once before drawing the next frame.
    if (state.dragKind === 'gizmo' && drag2DTarget) {
      const worldNow = clientToWorld2D(e.clientX, e.clientY);
      const dxWorld = worldNow.x - drag2DStartWorld.x;
      const dzWorld = worldNow.z - drag2DStartWorld.z;
      const tool = transformGizmo.getToolMode();
      const step = state.gridSnapStep > 0 ? state.gridSnapStep : 0;
      if (tool === 'move') {
        let nextX = gizmoStartPos.x + dxWorld;
        let nextZ = gizmoStartPos.z + dzWorld;
        if (step > 0) {
          nextX = snapValue(nextX, step);
          nextZ = snapValue(nextZ, step);
        }
        if (state.pixelSnap) {
          nextX = Math.round(nextX);
          nextZ = Math.round(nextZ);
        }
        drag2DTarget.position.set(nextX, gizmoStartPos.y, nextZ);
      } else if (tool === 'scale') {
        const fx = Math.max(0.05, 1.0 + dxWorld * 0.25);
        const fz = Math.max(0.05, 1.0 + dzWorld * 0.25);
        let sx = Math.max(0.05, gizmoStartScale.x * fx);
        let sz = Math.max(0.05, gizmoStartScale.z * fz);
        if (step > 0) {
          sx = Math.max(0.05, snapValue(sx, step));
          sz = Math.max(0.05, snapValue(sz, step));
        }
        drag2DTarget.scale.set(sx, gizmoStartScale.y, sz);
      }
      drag2DDirty = true;
      return;
    }

    if (state.dragKind === 'gizmo' && activeGizmoAxis && gizmoDragTarget) {
      const cam = camera.getActiveEditorCamera3D();
      const ndc = clientToNdc(e.clientX, e.clientY);
      const axisDir = gizmoDragAxisDir;
      const tool = transformGizmo.getToolMode();
      const step = state.gridSnapStep > 0 ? state.gridSnapStep : 0;

      if (tool === 'move') {
        if (isPlaneAxis(activeGizmoAxis)) {
          const hit = projectRayOntoPlane(ndc, cam, gizmoStartWorldOrigin, axisDir);
          if (hit !== null) {
            if (!gizmoHasStartPlane) {
              gizmoStartPlaneHit.copy(hit);
              gizmoHasStartPlane = true;
            }
            gizmoLastPlaneDelta.copy(hit).sub(gizmoStartPlaneHit);
          }
          const targetWorld = gizmoStartWorldOrigin.clone().add(gizmoLastPlaneDelta);
          if (activeGizmoAxis === 'xy') {
            targetWorld.z = gizmoStartWorldOrigin.z;
            if (step > 0) {
              targetWorld.x = snapValue(targetWorld.x, step);
              targetWorld.y = snapValue(targetWorld.y, step);
            }
          } else if (activeGizmoAxis === 'xz') {
            targetWorld.y = gizmoStartWorldOrigin.y;
            if (step > 0) {
              targetWorld.x = snapValue(targetWorld.x, step);
              targetWorld.z = snapValue(targetWorld.z, step);
            }
          } else {
            targetWorld.x = gizmoStartWorldOrigin.x;
            if (step > 0) {
              targetWorld.y = snapValue(targetWorld.y, step);
              targetWorld.z = snapValue(targetWorld.z, step);
            }
          }
          gizmoDragTarget.position.copy(targetWorld.applyMatrix4(gizmoStartParentWorldInv));
        } else {
          const cur = projectRayOntoAxis(ndc, cam, gizmoStartWorldOrigin, axisDir);
          if (cur !== null) {
            if (!gizmoHasStartScalar) {
              gizmoStartScalar = cur;
              gizmoHasStartScalar = true;
            }
            gizmoLastScalar = cur;
          }
          const targetWorld = gizmoStartWorldOrigin
            .clone()
            .addScaledVector(axisDir, gizmoLastScalar - gizmoStartScalar);
          if (step > 0) {
            if (activeGizmoAxis === 'x') targetWorld.x = snapValue(targetWorld.x, step);
            else if (activeGizmoAxis === 'y') targetWorld.y = snapValue(targetWorld.y, step);
            else targetWorld.z = snapValue(targetWorld.z, step);
          }
          gizmoDragTarget.position.copy(targetWorld.applyMatrix4(gizmoStartParentWorldInv));
        }
      } else if (tool === 'rotate') {
        let worldAngle = 0;
        if (gizmoRotateGrazing) {
          const viewDir = cameraViewDir(cam, gizmoStartWorldOrigin);
          const tangent3D = axisDir.clone().cross(viewDir);
          if (tangent3D.lengthSq() > 1e-6) {
            tangent3D.normalize();
            const p0 = projectWorldToClient(gizmoStartWorldOrigin, cam);
            const p1 = projectWorldToClient(
              gizmoStartWorldOrigin.clone().addScaledVector(tangent3D, gizmoStartVisualScale),
              cam,
            );
            const tx = p1.x - p0.x;
            const ty = p1.y - p0.y;
            const len = Math.hypot(tx, ty);
            const radiusPx = Math.max(len, 20);
            const ux = len > 1e-3 ? tx / len : 1;
            const uy = len > 1e-3 ? ty / len : 0;
            worldAngle =
              ((e.clientX - gizmoStartClientX) * ux + (e.clientY - gizmoStartClientY) * uy) /
              radiusPx;
          }
        } else {
          const curRot = computeRotateAngle(e.clientX, e.clientY, cam, gizmoStartWorldOrigin);
          if (curRot.distPx >= 4) {
            let stepAng = curRot.angle - gizmoLastAngle;
            while (stepAng > Math.PI) stepAng -= Math.PI * 2;
            while (stepAng < -Math.PI) stepAng += Math.PI * 2;
            gizmoLastAngle = curRot.angle;
            gizmoAccumAngle += stepAng;
          }
          worldAngle = gizmoAccumAngle * gizmoRotateViewSign;
        }
        if (step > 0) {
          worldAngle = snapValue(worldAngle, (15 * Math.PI) / 180);
        }
        const deltaWorldQuat = new THREE.Quaternion().setFromAxisAngle(axisDir, worldAngle);
        const targetWorldQuat = deltaWorldQuat.multiply(gizmoStartWorldQuat);
        gizmoDragTarget.quaternion.copy(gizmoStartParentWorldQuatInv).multiply(targetWorldQuat);
      } else if (tool === 'scale') {
        const cur = projectRayOntoAxis(ndc, cam, gizmoStartWorldOrigin, axisDir);
        if (cur !== null) {
          if (!gizmoHasStartScalar) {
            gizmoStartScalar = cur;
            gizmoHasStartScalar = true;
          }
          gizmoLastScalar = cur;
        }
        const deltaS = (gizmoLastScalar - gizmoStartScalar) / gizmoStartVisualScale;
        const factor = Math.max(0.05, 1.0 + deltaS);
        gizmoDragTarget.scale.copy(gizmoStartScale);
        if (activeGizmoAxis === 'x') {
          const sx = Math.max(0.05, gizmoStartScale.x * factor);
          gizmoDragTarget.scale.x = step > 0 ? Math.max(0.05, snapValue(sx, step)) : sx;
        } else if (activeGizmoAxis === 'y') {
          const sy = Math.max(0.05, gizmoStartScale.y * factor);
          gizmoDragTarget.scale.y = step > 0 ? Math.max(0.05, snapValue(sy, step)) : sy;
        } else {
          const sz = Math.max(0.05, gizmoStartScale.z * factor);
          gizmoDragTarget.scale.z = step > 0 ? Math.max(0.05, snapValue(sz, step)) : sz;
        }
      }
      gizmoDragDirty = true;
      return;
    }

    if (state.mode === 'scene_3d') {
      if (state.dragKind === 'fly') {
        if (dx !== 0 || dy !== 0) {
          const pendingFlyDelta = state.targetOrbitTarget.clone().sub(state.orbitTarget);
          const eye = camera.getActiveEditorCamera3D().position.clone();
          state.camYaw -= dx * 0.0055;
          state.camPitch = Math.max(-1.55, Math.min(1.55, state.camPitch - dy * 0.0055));
          state.targetCamYaw = state.camYaw;
          state.targetCamPitch = state.camPitch;
          const quat = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(state.camPitch, state.camYaw, 0, 'YXZ'),
          );
          const back = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
          state.orbitTarget.copy(eye).addScaledVector(back, -state.camDist);
          state.targetOrbitTarget.copy(state.orbitTarget).add(pendingFlyDelta);
          if (state.isOrtho3D && state.orthoLabel3D !== 'Orthogonal') {
            state.orthoLabel3D = 'Orthogonal';
            state.gridPlaneMode = 0;
          }
          camera.syncEditorCameras(0.0);
        }
      } else if (state.dragKind === 'orbit') {
        state.targetCamYaw -= dx * 0.0075;
        state.targetCamPitch = Math.max(-1.55, Math.min(1.55, state.targetCamPitch - dy * 0.0075));
        if (state.isOrtho3D && state.orthoLabel3D !== 'Orthogonal') {
          state.orthoLabel3D = 'Orthogonal';
          state.gridPlaneMode = 0;
        }
      } else if (state.dragKind === 'pan') {
        const panScale = state.camDist * 0.0018;
        const right = new THREE.Vector3();
        const up = new THREE.Vector3();
        camera.getActiveEditorCamera3D().matrixWorld.extractBasis(right, up, new THREE.Vector3());
        state.targetOrbitTarget.addScaledVector(right, -dx * panScale);
        state.targetOrbitTarget.addScaledVector(up, dy * panScale);
      }
    } else if (state.mode === 'scene_2d') {
      const unitsPerPx = (state.orthoHalfHeight * 2) / Math.max(1, canvas.clientHeight);
      state.targetOrthoCenter.x -= dx * unitsPerPx;
      state.targetOrthoCenter.z -= dy * unitsPerPx;
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (state.mode === 'play') return;
    e.stopImmediatePropagation();
    const prevKind = state.dragKind;
    const draggedObj = gizmoDragDirty ? gizmoDragTarget : drag2DDirty ? drag2DTarget : null;
    // Transform gizmo handle clicks must never fall through to scene picking or deselect.
    const wasClick = pointerMovedPx < 5 && e.button === 0 && prevKind !== 'gizmo';
    releaseActiveDrag();

    if (draggedObj) {
      void persistObjectTransform(
        state.activeScene,
        draggedObj,
        transformGizmo.getToolMode(),
        state.selectedPath,
      );
      void pushState(false);
      return;
    }

    if (wasClick) {
      const ndc = clientToNdc(e.clientX, e.clientY);
      const cam = camera.getActiveViewportCamera();
      if (state.mode === 'scene_3d') {
        const candidates = pickSceneObjects3D({
          scene,
          camera: cam,
          ndc,
          clientX: e.clientX,
          clientY: e.clientY,
          viewportRect: canvas.getBoundingClientRect(),
        });
        const hitPaths: string[] = [];
        const seenPaths = new Set<string>();
        let rebuilt = false;
        for (const cand of candidates) {
          if (!state.objectToPath.has(cand.object) && !rebuilt) {
            rebuildTree();
            rebuilt = true;
          }
          const path = state.objectToPath.get(cand.object);
          if (path && !seenPaths.has(path)) {
            seenPaths.add(path);
            hitPaths.push(path);
          }
        }
        if (hitPaths.length === 0) {
          state.selectedPath = null;
          lastPickPaths = [];
          lastPickIndex = -1;
          lastPickX = -1e9;
          lastPickY = -1e9;
        } else {
          const samePos = Math.hypot(e.clientX - lastPickX, e.clientY - lastPickY) <= SAME_CLICK_RADIUS_PX;
          const sameCam =
            matricesApproxEqual(lastPickCamWorld, cam.matrixWorld) &&
            matricesApproxEqual(lastPickCamProj, cam.projectionMatrix);
          const sameHits =
            hitPaths.length > 1 &&
            hitPaths.length === lastPickPaths.length &&
            hitPaths.every((p, idx) => p === lastPickPaths[idx]);
          const selectedMatchesLast =
            lastPickIndex >= 0 &&
            lastPickIndex < hitPaths.length &&
            state.selectedPath === hitPaths[lastPickIndex];
          const nextIdx =
            samePos && sameCam && sameHits && selectedMatchesLast
              ? (lastPickIndex + 1) % hitPaths.length
              : 0;
          state.selectedPath = hitPaths[nextIdx] ?? null;
          lastPickX = e.clientX;
          lastPickY = e.clientY;
          lastPickCamWorld.copy(cam.matrixWorld);
          lastPickCamProj.copy(cam.projectionMatrix);
          lastPickPaths = hitPaths;
          lastPickIndex = nextIdx;
        }
      } else {
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(ndc, cam);
        const hits = raycaster.intersectObjects(collectRaycastTargets(scene), false);
        if (hits.length > 0) {
          const chosen = findSelectableAncestor(scene, hits[0].object);
          if (!state.objectToPath.has(chosen)) {
            rebuildTree();
          }
          state.selectedPath = state.objectToPath.get(chosen) ?? null;
        } else {
          state.selectedPath = null;
        }
      }
      camera.updateHelpersVisibility();
      void pushState(false);
    }
  };

  const onPointerCancel = (e: PointerEvent): void => {
    if (state.mode === 'play') return;
    e.stopImmediatePropagation();
    releaseActiveDrag();
  };

  const onWindowBlur = (): void => {
    state.editorKeysHeld.clear();
    gestureActive = false;
    releaseActiveDrag();
  };

  const onGestureStart = (raw: Event): void => {
    if (state.mode === 'play') return;
    const e = raw as SafariGestureEvent;
    e.preventDefault();
    gestureActive = true;
    lastGestureScale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1.0;
  };

  const onGestureChange = (raw: Event): void => {
    if (state.mode === 'play') return;
    const e = raw as SafariGestureEvent;
    e.preventDefault();
    const curScale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : lastGestureScale;
    const ratio = Math.max(0.25, Math.min(4.0, curScale / Math.max(lastGestureScale, 1e-4)));
    lastGestureScale = curScale;
    const rect = canvas.getBoundingClientRect();
    const cx = typeof e.clientX === 'number' ? e.clientX : rect.left + rect.width * 0.5;
    const cy = typeof e.clientY === 'number' ? e.clientY : rect.top + rect.height * 0.5;
    camera.zoomAtClientPos(cx, cy, ratio, true);
  };

  const onGestureEnd = (raw: Event): void => {
    if (state.mode === 'play') return;
    raw.preventDefault();
    gestureActive = false;
    lastGestureScale = 1.0;
  };

  const onWheel = (e: WheelEvent): void => {
    if (state.mode === 'play') return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      if (gestureActive) return;
      camera.zoomAtClientPos(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01), true);
      return;
    }
    if (state.mode === 'scene_3d' && state.dragKind === 'fly') {
      state.flySpeed = Math.max(1.0, Math.min(60.0, state.flySpeed * Math.exp(-e.deltaY * 0.001)));
      return;
    }
    const wheelWithLegacy = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };
    if (isTrackpadScrollEvent(wheelWithLegacy)) {
      if (state.mode === 'scene_3d') {
        if (e.shiftKey) {
          const panScale = state.targetCamDist * 0.0018;
          const right = new THREE.Vector3();
          const up = new THREE.Vector3();
          camera.getActiveEditorCamera3D().matrixWorld.extractBasis(right, up, new THREE.Vector3());
          state.targetOrbitTarget.addScaledVector(right, e.deltaX * panScale);
          state.targetOrbitTarget.addScaledVector(up, -e.deltaY * panScale);
        } else {
          state.targetCamYaw -= e.deltaX * 0.0065;
          state.targetCamPitch = Math.max(
            -1.55,
            Math.min(1.55, state.targetCamPitch - e.deltaY * 0.0065),
          );
          if (state.isOrtho3D && state.orthoLabel3D !== 'Orthogonal') {
            state.orthoLabel3D = 'Orthogonal';
            state.gridPlaneMode = 0;
          }
        }
      } else if (state.mode === 'scene_2d') {
        const unitsPerPx = (state.orthoHalfHeight * 2) / Math.max(1, canvas.clientHeight);
        state.targetOrthoCenter.x += e.deltaX * unitsPerPx;
        state.targetOrthoCenter.z += e.deltaY * unitsPerPx;
        state.orthoCenter.copy(state.targetOrthoCenter);
        camera.syncEditorCameras(1.0);
        camera.updateHelpersVisibility();
      }
      return;
    }
    const lineScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
    camera.zoomAtClientPos(e.clientX, e.clientY, Math.exp(-e.deltaY * lineScale * 0.0012), false);
  };

  const onContextMenu = (e: MouseEvent): void => {
    if (state.mode !== 'play') {
      e.preventDefault();
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (state.mode === 'play') return;
    const rawKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    const key = normalizeEditorKey(e);
    if ((rawKey === 'escape' || e.code === 'Escape') && state.dragKind !== 'none') {
      releaseActiveDrag();
      return;
    }
    if (key) {
      state.editorKeysHeld.add(key);
    }
    if (rawKey && rawKey !== key) {
      state.editorKeysHeld.add(rawKey);
    }
    if (typeof e.shiftKey === 'boolean') {
      if (e.shiftKey || key === 'shift') {
        state.editorKeysHeld.add('shift');
      } else {
        state.editorKeysHeld.delete('shift');
      }
    }

    if (state.dragKind === 'fly') {
      if (FLY_KEYS.has(key)) {
        e.preventDefault?.();
      }
      return;
    }
    const code = e.code;
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
    const primary = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
    if (primary && !e.altKey && !e.repeat && state.dragKind === 'none') {
      if (rawKey === 'z' || code === 'KeyZ') {
        e.preventDefault?.();
        requestDaemonSceneHistory(e.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (!isMac && !e.shiftKey && (rawKey === 'y' || code === 'KeyY')) {
        e.preventDefault?.();
        requestDaemonSceneHistory('redo');
        return;
      }
    }
    const hasMod = e.ctrlKey || e.altKey || e.metaKey;
    if (!hasMod) {
      if (key === 'f') {
        camera.focusCameraOn(state.selectedPath);
        return;
      } else if (key === 'q') {
        transformGizmo.setToolMode('select');
        camera.updateHelpersVisibility();
        return;
      } else if (key === 'w') {
        transformGizmo.setToolMode('move');
        camera.updateHelpersVisibility();
        return;
      } else if (key === 'e') {
        transformGizmo.setToolMode('rotate');
        camera.updateHelpersVisibility();
        return;
      } else if (key === 'r') {
        transformGizmo.setToolMode('scale');
        camera.updateHelpersVisibility();
        return;
      } else if (key === '5' || key === 'o') {
        camera.toggleProjection3D();
        return;
      }
    }
    if (!e.altKey && !e.metaKey) {
      if (key === 'kp 5' || code === 'Numpad5') {
        camera.toggleProjection3D();
      } else if (key === 'kp 1' || code === 'Numpad1') {
        camera.snapCameraToAxis(e.ctrlKey ? 5 : 4);
      } else if (key === 'kp 3' || code === 'Numpad3') {
        camera.snapCameraToAxis(e.ctrlKey ? 1 : 0);
      } else if (key === 'kp 7' || code === 'Numpad7') {
        camera.snapCameraToAxis(e.ctrlKey ? 3 : 2);
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    const rawKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    const key = normalizeEditorKey(e);
    if (key) {
      state.editorKeysHeld.delete(key);
    }
    if (rawKey && rawKey !== key) {
      state.editorKeysHeld.delete(rawKey);
    }
    if (typeof e.shiftKey === 'boolean') {
      if (e.shiftKey) {
        state.editorKeysHeld.add('shift');
      } else {
        state.editorKeysHeld.delete('shift');
      }
    }
  };

  // Browsers also send mouse events for a pointer gesture, including a separate
  // click on release. Scene tools own canvas gestures while editing.
  const mouseEvents = ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick'] as const;
  const onSceneMouse = (e: MouseEvent): void => {
    if (state.mode !== 'play') e.stopImmediatePropagation();
  };
  for (const type of mouseEvents) canvas.addEventListener(type, onSceneMouse, true);
  canvas.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('pointermove', onPointerMove, true);
  canvas.addEventListener('pointerup', onPointerUp, true);
  canvas.addEventListener('pointercancel', onPointerCancel, true);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('gesturestart', onGestureStart, { passive: false });
  canvas.addEventListener('gesturechange', onGestureChange, { passive: false });
  canvas.addEventListener('gestureend', onGestureEnd, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  const dispose = (): void => {
    releaseActiveDrag();
    for (const type of mouseEvents) canvas.removeEventListener(type, onSceneMouse, true);
    canvas.removeEventListener('pointerdown', onPointerDown, true);
    canvas.removeEventListener('pointermove', onPointerMove, true);
    canvas.removeEventListener('pointerup', onPointerUp, true);
    canvas.removeEventListener('pointercancel', onPointerCancel, true);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('gesturestart', onGestureStart);
    canvas.removeEventListener('gesturechange', onGestureChange);
    canvas.removeEventListener('gestureend', onGestureEnd);
    canvas.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
  };

  return { releaseActiveDrag, dispose };
}
