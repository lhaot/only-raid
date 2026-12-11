import * as THREE from 'three';
import {
  isEditorHelper,
  type GridPlaneMode,
  type TransformToolMode,
} from './scene-viewport-kit';
import { computeObjectWorldBounds } from './scene_tree';
import { vec3Tuple, type BridgeState, type SceneShadingMode } from './types';

export interface CameraController {
  getActiveEditorCamera3D(): THREE.Camera;
  getActiveViewportCamera(): THREE.Camera;
  toggleProjection3D(): void;
  setProjection3D(ortho: boolean): void;
  snapCameraToAxis(axisId: number, instant?: boolean): void;
  setCameraPose(
    position: THREE.Vector3 | null,
    target: THREE.Vector3 | null,
    fov?: number,
    projection?: string,
    zoom?: number,
  ): Record<string, unknown>;
  set2DZoom(zoom: number): number;
  applyShadingToScene(targetShading: SceneShadingMode, force?: boolean): void;
  syncEditorCameras(blend?: number): void;
  initEditor3DFromPlayCamera(): void;
  updateHelpersVisibility(): void;
  focusCameraOn(targetPath?: string | null): Record<string, unknown>;
  zoomAtClientPos(
    clientX: number,
    clientY: number,
    zoomInMultiplier: number,
    immediate: boolean,
  ): void;
  stepFlyCamera(clampedRaw: number): void;
  disposeMaterials(): void;
}

export function createCameraController(state: BridgeState): CameraController {
  const originalMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const wireframeCache = new WeakMap<THREE.Material, THREE.MeshBasicMaterial>();
  const unlitCache = new WeakMap<THREE.Material, THREE.MeshBasicMaterial>();
  const createdOverrideMaterials = new Set<THREE.MeshBasicMaterial>();
  let appliedShading: SceneShadingMode = 'shaded';

  const getActiveEditorCamera3D = (): THREE.Camera =>
    state.isOrtho3D ? state.editorCamera3DOrtho : state.editorCamera3D;

  const getActiveViewportCamera = (): THREE.Camera =>
    state.mode === 'play'
      ? state.playCamera
      : state.mode === 'scene_2d'
        ? state.editorCamera2D
        : getActiveEditorCamera3D();

  const formatToolHint = (): string => {
    if (state.mode !== 'scene_3d' || !state.selectedPath) return '';
    const obj = state.pathToObject.get(state.selectedPath);
    if (!obj || obj === state.scene) return '';
    const toolLabel: Record<TransformToolMode, string> = {
      select: 'Select (Q)',
      move: 'Move (W)',
      rotate: 'Rotate (E)',
      scale: 'Scale (R)',
    };
    return `${toolLabel[state.transformGizmo.getToolMode()]}  ·  ${obj.name || obj.type}  ·  Q/W/E/R  ·  F Focus`;
  };

  const getOverrideMaterial = (
    src: THREE.Material,
    kind: 'wireframe' | 'unlit',
  ): THREE.MeshBasicMaterial => {
    const cache = kind === 'wireframe' ? wireframeCache : unlitCache;
    const existing = cache.get(src);
    if (existing) return existing;

    const srcAny = src as THREE.MeshStandardMaterial;
    const color =
      srcAny.color instanceof THREE.Color
        ? srcAny.color.clone()
        : new THREE.Color(kind === 'wireframe' ? 0xb496e1 : 0xd8d0c4);

    const mat = new THREE.MeshBasicMaterial({
      color,
      map: kind === 'unlit' ? (srcAny.map ?? null) : null,
      vertexColors: Boolean(srcAny.vertexColors),
      wireframe: kind === 'wireframe',
      transparent: src.transparent,
      opacity: src.opacity,
      side: src.side,
    });
    cache.set(src, mat);
    createdOverrideMaterials.add(mat);
    return mat;
  };

  const applyShadingToScene = (targetShading: SceneShadingMode, force = false): void => {
    if (!force && appliedShading === targetShading) return;
    state.scene.traverse((obj) => {
      if (isEditorHelper(obj) || !(obj instanceof THREE.Mesh)) return;
      if (obj.userData.__summerSkyDome === true) return;

      if (targetShading === 'shaded') {
        const orig = originalMaterials.get(obj);
        if (orig) {
          obj.material = orig;
        }
        return;
      }

      let orig = originalMaterials.get(obj);
      if (!orig) {
        const current = obj.material as THREE.Material | THREE.Material[] | undefined;
        if (!current) return;
        orig = current;
        originalMaterials.set(obj, orig);
      }

      if (Array.isArray(orig)) {
        obj.material = orig.map((m) => getOverrideMaterial(m, targetShading));
      } else {
        obj.material = getOverrideMaterial(orig, targetShading);
      }
    });
    appliedShading = targetShading;
  };

  const syncEditorCameras = (blend = 1.0): void => {
    const t = Math.max(0.0, Math.min(1.0, blend));
    state.orbitTarget.lerp(state.targetOrbitTarget, t);
    let yawDiff = ((state.targetCamYaw - state.camYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    state.camYaw += yawDiff * t;
    state.camPitch += (state.targetCamPitch - state.camPitch) * t;
    state.camDist += (state.targetCamDist - state.camDist) * t;

    state.orthoCenter.lerp(state.targetOrthoCenter, t);
    state.orthoHalfHeight += (state.targetOrthoHalfHeight - state.orthoHalfHeight) * t;

    const width = Math.max(1, state.canvas.clientWidth);
    const height = Math.max(1, state.canvas.clientHeight);
    const aspect = width / height;

    const quat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(state.camPitch, state.camYaw, 0, 'YXZ'),
    );
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const camPos = state.orbitTarget.clone().addScaledVector(back, state.camDist);

    state.editorCamera3D.aspect = aspect;
    state.editorCamera3D.position.copy(camPos);
    state.editorCamera3D.quaternion.copy(quat);
    state.editorCamera3D.updateProjectionMatrix();
    state.editorCamera3D.updateMatrixWorld();

    const orthoHalf3D = Math.max(0.4, state.camDist * Math.tan(THREE.MathUtils.degToRad(35)));
    state.editorCamera3DOrtho.left = -orthoHalf3D * aspect;
    state.editorCamera3DOrtho.right = orthoHalf3D * aspect;
    state.editorCamera3DOrtho.top = orthoHalf3D;
    state.editorCamera3DOrtho.bottom = -orthoHalf3D;
    state.editorCamera3DOrtho.position.copy(camPos);
    state.editorCamera3DOrtho.quaternion.copy(quat);
    state.editorCamera3DOrtho.updateProjectionMatrix();
    state.editorCamera3DOrtho.updateMatrixWorld();

    state.editorCamera2D.left = -state.orthoHalfHeight * aspect;
    state.editorCamera2D.right = state.orthoHalfHeight * aspect;
    state.editorCamera2D.top = state.orthoHalfHeight;
    state.editorCamera2D.bottom = -state.orthoHalfHeight;
    state.editorCamera2D.position.set(state.orthoCenter.x, 45, state.orthoCenter.z);
    state.editorCamera2D.lookAt(state.orthoCenter.x, 0, state.orthoCenter.z);
    state.editorCamera2D.updateProjectionMatrix();
    state.editorCamera2D.updateMatrixWorld();
  };

  const setProjection3D = (ortho: boolean): void => {
    state.isOrtho3D = ortho;
    if (!state.isOrtho3D) {
      state.orthoLabel3D = 'Perspective';
      state.gridPlaneMode = 0;
    } else if (state.orthoLabel3D === 'Perspective' || !state.orthoLabel3D) {
      state.orthoLabel3D = 'Orthogonal';
    }
    syncEditorCameras(1.0);
    updateHelpersVisibility();
  };

  const toggleProjection3D = (): void => {
    setProjection3D(!state.isOrtho3D);
  };

  const snapCameraToAxis = (axisId: number, instant = false): void => {
    initEditor3DFromPlayCamera();
    state.isOrtho3D = true;
    switch (axisId) {
      case 0: // +X -> Right
        state.targetCamYaw = Math.PI * 0.5;
        state.targetCamPitch = 0.0;
        state.orthoLabel3D = 'Right Orthogonal';
        state.gridPlaneMode = 2;
        break;
      case 1: // -X -> Left
        state.targetCamYaw = -Math.PI * 0.5;
        state.targetCamPitch = 0.0;
        state.orthoLabel3D = 'Left Orthogonal';
        state.gridPlaneMode = 2;
        break;
      case 2: // +Y -> Top
        state.targetCamYaw = 0.0;
        state.targetCamPitch = -Math.PI * 0.499;
        state.orthoLabel3D = 'Top Orthogonal';
        state.gridPlaneMode = 0;
        break;
      case 3: // -Y -> Bottom
        state.targetCamYaw = 0.0;
        state.targetCamPitch = Math.PI * 0.499;
        state.orthoLabel3D = 'Bottom Orthogonal';
        state.gridPlaneMode = 0;
        break;
      case 4: // +Z -> Front
        state.targetCamYaw = 0.0;
        state.targetCamPitch = 0.0;
        state.orthoLabel3D = 'Front Orthogonal';
        state.gridPlaneMode = 1;
        break;
      case 5: // -Z -> Back
        state.targetCamYaw = Math.PI;
        state.targetCamPitch = 0.0;
        state.orthoLabel3D = 'Back Orthogonal';
        state.gridPlaneMode = 1;
        break;
    }
    if (instant) {
      state.camYaw = state.targetCamYaw;
      state.camPitch = state.targetCamPitch;
      syncEditorCameras(1.0);
      updateHelpersVisibility();
    }
  };

  const set2DZoom = (zoom: number): number => {
    const clampedZoom = Math.max(0.1, Math.min(zoom, 16.0));
    const nextHalf = Math.max(1.2, Math.min(120, state.baseOrthoHalfHeight / clampedZoom));
    state.targetOrthoHalfHeight = nextHalf;
    state.orthoHalfHeight = nextHalf;
    syncEditorCameras(1.0);
    updateHelpersVisibility();
    return Math.round((state.baseOrthoHalfHeight / state.orthoHalfHeight) * 1000) / 1000;
  };

  const setCameraPose = (
    position: THREE.Vector3 | null,
    target: THREE.Vector3 | null,
    fov?: number,
    projection?: string,
    zoom?: number,
  ): Record<string, unknown> => {
    if (state.mode === 'scene_2d') {
      const nextCenter = target ?? position;
      if (nextCenter) {
        state.orthoCenter.set(nextCenter.x, 0, nextCenter.z);
        state.targetOrthoCenter.copy(state.orthoCenter);
      }
      if (typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0) {
        set2DZoom(zoom);
      } else {
        syncEditorCameras(1.0);
        updateHelpersVisibility();
      }
      return {
        ok: true,
        mode: state.mode,
        position: vec3Tuple(state.editorCamera2D.position),
        target: vec3Tuple(state.orthoCenter),
        zoom: Math.round((state.baseOrthoHalfHeight / state.orthoHalfHeight) * 1000) / 1000,
      };
    }

    initEditor3DFromPlayCamera();
    const nextTarget = target ? target.clone() : state.orbitTarget.clone();
    const nextPos = position
      ? position.clone()
      : getActiveEditorCamera3D().position.clone();
    const offset = nextPos.clone().sub(nextTarget);
    const dist = Math.max(0.5, Math.min(400, offset.length() > 1e-4 ? offset.length() : state.camDist));
    const norm = offset.lengthSq() > 1e-8 ? offset.clone().normalize() : new THREE.Vector3(0, 0, 1);
    const pitch = Math.max(-1.568, Math.min(1.568, -Math.asin(Math.max(-1, Math.min(1, norm.y)))));
    const yaw = Math.hypot(offset.x, offset.z) > 1e-6 ? Math.atan2(offset.x, offset.z) : state.camYaw;

    state.orbitTarget.copy(nextTarget);
    state.targetOrbitTarget.copy(nextTarget);
    state.camDist = dist;
    state.targetCamDist = dist;
    state.camYaw = yaw;
    state.targetCamYaw = yaw;
    state.camPitch = pitch;
    state.targetCamPitch = pitch;

    if (typeof fov === 'number' && Number.isFinite(fov) && fov > 1) {
      state.editorCamera3D.fov = Math.max(10, Math.min(fov, 150));
    }
    if (typeof projection === 'string' && projection.trim().length > 0) {
      const low = projection.trim().toLowerCase();
      if (low === 'orthographic' || low === 'orthogonal' || low === 'ortho') {
        state.isOrtho3D = true;
        state.orthoLabel3D = 'Orthogonal';
      } else if (low === 'perspective') {
        state.isOrtho3D = false;
        state.orthoLabel3D = 'Perspective';
        state.gridPlaneMode = 0;
      }
    }
    syncEditorCameras(1.0);
    updateHelpersVisibility();
    const cam = getActiveEditorCamera3D();
    return {
      ok: true,
      mode: state.mode,
      position: vec3Tuple(cam.position),
      target: vec3Tuple(state.orbitTarget),
      fov: state.editorCamera3D.fov,
      projection: state.isOrtho3D ? 'Orthographic' : 'Perspective',
    };
  };

  const initEditor3DFromPlayCamera = (): void => {
    if (state.editor3DInitialized) return;
    state.editor3DInitialized = true;
    if (state.options.controls?.target) {
      state.orbitTarget.copy(state.options.controls.target);
    } else {
      state.orbitTarget.set(0, 1.3, 0);
    }
    state.targetOrbitTarget.copy(state.orbitTarget);

    const delta = state.playCamera.position.clone().sub(state.orbitTarget);
    const dist = Math.max(3.5, delta.length() * 1.18);
    state.camDist = dist;
    state.targetCamDist = dist;
    if (delta.lengthSq() > 0.001) {
      state.camYaw = Math.atan2(delta.x, delta.z) + 0.42;
      const horiz = Math.hypot(delta.x, delta.z);
      state.camPitch = -Math.atan2(delta.y, Math.max(horiz, 1e-4)) - 0.14;
      state.camPitch = Math.max(-1.45, Math.min(1.45, state.camPitch));
      state.targetCamYaw = state.camYaw;
      state.targetCamPitch = state.camPitch;
    }
    syncEditorCameras(1.0);
  };

  const updateHelpersVisibility = (): void => {
    const isSceneMode = state.mode !== 'play';
    const is3D = state.mode === 'scene_3d';
    const activeCam = getActiveViewportCamera();

    const orthoScale3D = state.isOrtho3D
      ? Math.max(0.8, state.camDist * Math.tan(THREE.MathUtils.degToRad(35)) * 2.0)
      : 0.0;
    const gridPlane: GridPlaneMode = is3D ? state.gridPlaneMode : 0;
    const gridOrthoScale = is3D ? orthoScale3D : state.orthoHalfHeight * 2.0;

    state.infiniteGrid.update(activeCam, gridPlane, gridOrthoScale, isSceneMode && state.showGrid);
    state.fallbackSky.update(activeCam, is3D && !state.hasOwnSkyOrBg);

    const selectedObj = state.selectedPath ? (state.pathToObject.get(state.selectedPath) ?? null) : null;
    const validSelection =
      isSceneMode && selectedObj !== null && !isEditorHelper(selectedObj) && selectedObj !== state.scene
        ? selectedObj
        : null;

    if (validSelection) {
      state.selectionBox.setFromBox(computeObjectWorldBounds(validSelection));
    } else {
      state.selectionBox.setFromBox(null);
    }
    state.debugBoundsOverlay.update(state.scene, is3D && state.debugColliders);

    const orthoHalf = is3D
      ? Math.max(0.4, state.camDist * Math.tan(THREE.MathUtils.degToRad(35)))
      : state.orthoHalfHeight;
    state.transformGizmo.update(validSelection, activeCam, orthoHalf, is3D);
    state.nodeGizmos.sync(validSelection, activeCam, is3D);

    if (state.viewportHud) {
      state.viewportHud.setVisible(is3D);
      if (is3D) {
        state.viewportHud.setLabels(state.orthoLabel3D, formatToolHint());
        state.viewportHud.renderGizmo(activeCam);
      }
    }

    if (state.options.controls && typeof state.options.controls.enabled === 'boolean') {
      state.options.controls.enabled = state.mode === 'play';
    }

    applyShadingToScene(isSceneMode ? state.shading : 'shaded');
  };

  const focusCameraOn = (targetPath?: string | null): Record<string, unknown> => {
    const resolvedPath = targetPath ?? state.selectedPath;
    const obj = (resolvedPath ? state.pathToObject.get(resolvedPath) : null) ?? state.scene;
    const box = computeObjectWorldBounds(obj);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1.2);

    if (state.mode === 'scene_2d') {
      state.targetOrthoCenter.set(center.x, 0, center.z);
      state.targetOrthoHalfHeight = Math.max(2.5, Math.max(size.x, size.z) * 0.72);
      return {
        mode: state.mode,
        target: vec3Tuple(state.targetOrthoCenter),
        position: vec3Tuple(state.editorCamera2D.position),
      };
    }

    initEditor3DFromPlayCamera();
    state.targetOrbitTarget.copy(center);
    state.targetCamDist = Math.max(2.0, Math.min(radius * 2.15, 85));
    return {
      mode: state.mode,
      target: vec3Tuple(state.targetOrbitTarget),
      position: vec3Tuple(getActiveEditorCamera3D().position),
    };
  };

  const zoomAtClientPos = (
    clientX: number,
    clientY: number,
    zoomInMultiplier: number,
    immediate: boolean,
  ): void => {
    if (!Number.isFinite(zoomInMultiplier) || zoomInMultiplier <= 0.01) return;
    if (state.mode === 'scene_3d') {
      if (state.dragKind === 'fly') {
        state.flySpeed = Math.max(1.0, Math.min(60.0, state.flySpeed * zoomInMultiplier));
        return;
      }
      state.targetCamDist = Math.max(0.5, Math.min(400, state.targetCamDist / zoomInMultiplier));
    } else if (state.mode === 'scene_2d') {
      const rect = state.canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const aspect = width / height;
      const normX = ((clientX - rect.left) / width) * 2 - 1;
      const normY = ((clientY - rect.top) / height) * 2 - 1;

      const oldHalfH = state.targetOrthoHalfHeight;
      const newHalfH = Math.max(1.2, Math.min(120, oldHalfH / zoomInMultiplier));
      const worldX = state.targetOrthoCenter.x + normX * oldHalfH * aspect;
      const worldZ = state.targetOrthoCenter.z + normY * oldHalfH;

      state.targetOrthoHalfHeight = newHalfH;
      state.targetOrthoCenter.x = worldX - normX * newHalfH * aspect;
      state.targetOrthoCenter.z = worldZ - normY * newHalfH;
      if (immediate) {
        state.orthoHalfHeight = state.targetOrthoHalfHeight;
        state.orthoCenter.copy(state.targetOrthoCenter);
        syncEditorCameras(1.0);
        updateHelpersVisibility();
      }
    } else if (state.mode === 'play' && state.options.controls?.target) {
      const focus = state.options.controls.target;
      const offset = state.playCamera.position.clone().sub(focus);
      const oldDist = offset.length();
      if (oldDist > 1e-4) {
        const newDist = Math.max(0.5, Math.min(400, oldDist / zoomInMultiplier));
        offset.setLength(newDist);
        state.playCamera.position.copy(focus).add(offset);
        state.options.controls.update?.();
      }
    }
  };

  const stepFlyCamera = (clampedRaw: number): void => {
    if (state.mode !== 'scene_3d' || state.dragKind !== 'fly') return;
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const back = new THREE.Vector3();
    getActiveEditorCamera3D().matrixWorld.extractBasis(right, up, back);
    const forward = back.negate();
    const boost = state.editorKeysHeld.has('shift') ? 2.4 : 1.0;
    const step = state.flySpeed * boost * clampedRaw;
    if (state.editorKeysHeld.has('w')) state.targetOrbitTarget.addScaledVector(forward, step);
    if (state.editorKeysHeld.has('s')) state.targetOrbitTarget.addScaledVector(forward, -step);
    if (state.editorKeysHeld.has('d')) state.targetOrbitTarget.addScaledVector(right, step);
    if (state.editorKeysHeld.has('a')) state.targetOrbitTarget.addScaledVector(right, -step);
    if (state.editorKeysHeld.has('e')) state.targetOrbitTarget.addScaledVector(up, step);
    if (state.editorKeysHeld.has('q')) state.targetOrbitTarget.addScaledVector(up, -step);
  };

  const disposeMaterials = (): void => {
    applyShadingToScene('shaded');
    for (const mat of createdOverrideMaterials) {
      mat.dispose();
    }
    createdOverrideMaterials.clear();
  };

  return {
    getActiveEditorCamera3D,
    getActiveViewportCamera,
    toggleProjection3D,
    setProjection3D,
    snapCameraToAxis,
    setCameraPose,
    set2DZoom,
    applyShadingToScene,
    syncEditorCameras,
    initEditor3DFromPlayCamera,
    updateHelpersVisibility,
    focusCameraOn,
    zoomAtClientPos,
    stepFlyCamera,
    disposeMaterials,
  };
}
