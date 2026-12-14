import * as THREE from 'three';
import { setGameAudio } from './audio';
import type { CameraController } from './camera';
import type { BridgeSyncController } from './play_mode';
import { executeDriveInput, planAndApplyProbeMutations } from './playtest_helpers';
import { applyInspectorProperty, readInspectorSchema } from './inspector';
import { isEditorHelper, type TransformToolMode } from './scene-viewport-kit';
import { collectRaycastTargets, computeObjectWorldBounds } from './scene_tree';
import {
  macroAlignDistribute3D,
  macroAttachToSurface,
  macroConnectPorts,
  macroPlaceAdjacent,
  macroRepeatAlong,
  macroTestPlacement,
  measureStrictWorldBounds,
  translateWorld,
} from './spatial_macros';
import {
  isDescendantOf,
  normalizeMode,
  normalizeShading,
  parseVec3,
  vec3Tuple,
  type BridgeState,
  type SceneNodeInfo,
} from './types';

function normalizeGizmoTool(raw: unknown): TransformToolMode | null {
  if (typeof raw !== 'string') return null;
  switch (raw.trim().toLowerCase()) {
    case 'select':
      return 'select';
    case 'move':
    case 'translate':
      return 'move';
    case 'rotate':
      return 'rotate';
    case 'scale':
      return 'scale';
    default:
      return null;
  }
}

type CameraView = {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  fov: number;
  frustum: [number, number, number, number];
  zoom: number;
};

function saveCameraView(cam: THREE.Camera): CameraView {
  const ortho = cam instanceof THREE.OrthographicCamera ? cam : null;
  return {
    position: cam.position.clone(),
    quaternion: cam.quaternion.clone(),
    fov: cam instanceof THREE.PerspectiveCamera ? cam.fov : 60,
    frustum: ortho ? [ortho.left, ortho.right, ortho.top, ortho.bottom] : [0, 0, 0, 0],
    zoom: ortho ? ortho.zoom : 1,
  };
}

function restoreCameraView(cam: THREE.Camera, view: CameraView): void {
  cam.position.copy(view.position);
  cam.quaternion.copy(view.quaternion);
  if (cam instanceof THREE.PerspectiveCamera) {
    cam.fov = view.fov;
    cam.updateProjectionMatrix();
  } else if (cam instanceof THREE.OrthographicCamera) {
    [cam.left, cam.right, cam.top, cam.bottom] = view.frustum;
    cam.zoom = view.zoom;
    cam.updateProjectionMatrix();
  }
  cam.updateMatrixWorld();
}

/** Point `cam` at `box` from the direction it already looks, so the box fills the view. */
function frameCameraOnBox(cam: THREE.Camera, box: THREE.Box3, margin: number): void {
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() * 0.5, 0.05);
  const direction = cam.getWorldDirection(new THREE.Vector3());
  if (cam instanceof THREE.PerspectiveCamera) {
    const distance = (radius / Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5)) * margin;
    cam.position.copy(center).addScaledVector(direction, -distance);
  } else if (cam instanceof THREE.OrthographicCamera) {
    const aspect = (cam.right - cam.left) / Math.max(cam.top - cam.bottom, 1e-6);
    const half = radius * margin;
    cam.left = -half * aspect;
    cam.right = half * aspect;
    cam.top = half;
    cam.bottom = -half;
    cam.zoom = 1;
    cam.position.copy(center).addScaledVector(direction, -Math.max(radius * 4, 10));
    cam.updateProjectionMatrix();
  }
  cam.updateMatrixWorld();
}

async function persistLevelMutation(
  payload: Record<string, unknown>,
): Promise<{ saved: boolean; history_commit?: unknown }> {
  try {
    const resp = await fetch('/_summer_bridge/persist_level', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) return { saved: false };
    const data = (await resp.json()) as { saved?: boolean; history_commit?: unknown };
    return { saved: Boolean(data.saved), history_commit: data.history_commit };
  } catch {
    return { saved: false };
  }
}

function disposeObjectSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry?.dispose();
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) m.dispose();
      } else {
        obj.material?.dispose();
      }
    }
  });
}

export function createRpcHandler(
  state: BridgeState,
  camera: CameraController,
  sync: BridgeSyncController,
  rebuildTree: () => SceneNodeInfo[],
): (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>> {
  const { scene, renderer, canvas, options } = state;

  const handleRpc = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    switch (method) {
      case 'sync_desired': {
        await sync.applyDesired(params);
        return {
          applied_rev: state.appliedRev,
          mode: state.mode,
          active_scene: state.activeScene,
          selected_node: state.selectedPath,
          shading: state.shading,
          show_grid: state.showGrid,
        };
      }

      case 'set_mode': {
        const nextMode = normalizeMode(params.mode);
        if (!nextMode) throw new Error(`invalid viewport mode: ${String(params.mode)}`);
        const prevMode = state.mode;
        if (nextMode === 'scene_3d' && !state.editor3DInitialized) {
          camera.initEditor3DFromPlayCamera();
        }
        state.mode = nextMode;
        if (nextMode === 'play') {
          state.simElapsed = 0;
          state.simulationFrame = 0;
        }
        if (prevMode === 'play' && state.mode !== 'play') {
          sync.exitPlayModeCleanup();
        } else if (prevMode === 'play' && state.mode === 'play') {
          sync.exitPlayModeCleanup();
          state.clockPaused = false;
          if (state.activeScene && options.loadScene) {
            await options.loadScene(state.activeScene);
            rebuildTree();
          }
          options.setMode?.('play');
        } else if (prevMode !== 'play' && state.mode === 'play') {
          state.clockPaused = false;
          state.pendingStepDt = 0;
          state.pendingStepFrames = 0;
        }
        sync.advanceAppliedRev(params.rev);
        camera.syncEditorCameras();
        camera.updateHelpersVisibility();
        if (state.mode !== prevMode) {
          options.setMode?.(state.mode);
        }
        sync.schedulePush(0, false);
        return { mode: state.mode, applied_rev: state.appliedRev };
      }

      case 'set_display': {
        const nextShading = normalizeShading(params.shading);
        if (nextShading) state.shading = nextShading;
        if (typeof params.show_grid === 'boolean') state.showGrid = params.show_grid;
        sync.advanceAppliedRev(params.rev);
        camera.updateHelpersVisibility();
        sync.schedulePush(0, false);
        return { shading: state.shading, show_grid: state.showGrid, applied_rev: state.appliedRev };
      }

      case 'load_scene': {
        const scenePath = typeof params.scene_path === 'string' ? params.scene_path : '';
        if (!scenePath) throw new Error('missing scene_path');
        state.activeScene = scenePath;
        if (options.loadScene) {
          await options.loadScene(scenePath);
        }
        state.selectedPath = null;
        sync.advanceAppliedRev(params.rev);
        rebuildTree();
        camera.updateHelpersVisibility();
        sync.schedulePush(0, true);
        return {
          active_scene: state.activeScene,
          node_count: state.pathToObject.size,
          applied_rev: state.appliedRev,
        };
      }

      case 'select_node': {
        const nodePath =
          typeof params.node_path === 'string' && params.node_path.length > 0
            ? params.node_path
            : null;
        if (nodePath && !state.pathToObject.has(nodePath)) {
          rebuildTree();
        }
        state.selectedPath = nodePath && state.pathToObject.has(nodePath) ? nodePath : null;
        sync.advanceAppliedRev(params.rev);
        camera.updateHelpersVisibility();
        sync.schedulePush(0, false);
        const obj = state.selectedPath ? (state.pathToObject.get(state.selectedPath) ?? null) : null;
        let bounds: Record<string, unknown> | undefined;
        if (obj) {
          const box = computeObjectWorldBounds(obj);
          bounds = {
            min: vec3Tuple(box.min),
            max: vec3Tuple(box.max),
            center: vec3Tuple(box.getCenter(new THREE.Vector3())),
            size: vec3Tuple(box.getSize(new THREE.Vector3())),
          };
        }
        return { selected_node: state.selectedPath, bounds, applied_rev: state.appliedRev };
      }

      case 'focus_camera': {
        const targetPath = typeof params.node_path === 'string' ? params.node_path : state.selectedPath;
        return camera.focusCameraOn(targetPath);
      }

      case 'world_snapshot': {
        rebuildTree();
        const maxNodes =
          typeof params.max_nodes === 'number'
            ? Math.max(1, Math.min(params.max_nodes, 2000))
            : 500;
        const nodes: Array<Record<string, unknown>> = [];
        const tmpPos = new THREE.Vector3();
        const tmpScale = new THREE.Vector3();
        const tmpQuat = new THREE.Quaternion();
        const tmpEuler = new THREE.Euler();

        for (const [path, obj] of state.pathToObject.entries()) {
          if (nodes.length >= maxNodes) break;
          obj.updateWorldMatrix(true, false);
          obj.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
          tmpEuler.setFromQuaternion(tmpQuat);

          const entry: Record<string, unknown> = {
            path,
            name: obj.name || obj.type,
            class_name: obj.type,
            visible: obj.visible,
            position: vec3Tuple(tmpPos),
            rotation: vec3Tuple(new THREE.Vector3(tmpEuler.x, tmpEuler.y, tmpEuler.z)),
            scale: vec3Tuple(tmpScale),
          };
          if (Array.isArray(obj.userData.tags)) {
            entry.tags = obj.userData.tags;
          }
          if (
            obj !== scene &&
            obj.userData.__summerSkyDome !== true &&
            (obj instanceof THREE.Mesh || obj.userData.__summerEntityRoot === true)
          ) {
            const box = computeObjectWorldBounds(obj);
            entry.world_bounds = {
              min: vec3Tuple(box.min),
              max: vec3Tuple(box.max),
              center: vec3Tuple(box.getCenter(new THREE.Vector3())),
              size: vec3Tuple(box.getSize(new THREE.Vector3())),
            };
          }
          nodes.push(entry);
        }

        const activeCam = camera.getActiveViewportCamera();
        return {
          active_scene: state.activeScene,
          mode: state.mode,
          selected_node: state.selectedPath,
          camera: {
            type:
              activeCam instanceof THREE.OrthographicCamera ? 'Orthographic' : 'Perspective',
            position: vec3Tuple(activeCam.position),
            target:
              state.mode === 'scene_2d'
                ? vec3Tuple(state.orthoCenter)
                : vec3Tuple(state.orbitTarget),
            fov: activeCam instanceof THREE.PerspectiveCamera ? activeCam.fov : undefined,
          },
          game_state: options.getState ? options.getState() : undefined,
          nodes,
        };
      }

      case 'raycast_probe': {
        scene.updateMatrixWorld(true);
        const raycaster = new THREE.Raycaster();
        if (typeof params.max_distance === 'number' && params.max_distance > 0) {
          raycaster.far = params.max_distance;
        }
        const origin = parseVec3(params.origin);
        let direction = parseVec3(params.direction);
        if (origin && !direction) {
          const targetPoint = parseVec3(params.target_point);
          if (targetPoint) {
            direction = targetPoint.clone().sub(origin);
          }
        }
        if (origin && direction) {
          if (direction.lengthSq() < 1e-9) {
            throw new Error('raycast direction must be non-zero');
          }
          raycaster.set(origin, direction.clone().normalize());
          raycaster.camera = camera.getActiveViewportCamera();
        } else if (Array.isArray(params.ndc) && params.ndc.length >= 2) {
          const ndc = new THREE.Vector2(Number(params.ndc[0]), Number(params.ndc[1]));
          const cam = camera.getActiveViewportCamera();
          raycaster.setFromCamera(ndc, cam);
        } else {
          throw new Error(
            'raycast_probe requires { origin, direction }, { origin, target_point }, or { ndc }',
          );
        }

        const hits = raycaster.intersectObjects(collectRaycastTargets(scene), false);
        if (hits.length === 0) {
          return { hit: false };
        }
        const first = hits[0];
        if (!state.objectToPath.has(first.object)) rebuildTree();
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(first.object.matrixWorld);
        const worldNormal = first.face
          ? first.face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : new THREE.Vector3(0, 1, 0);

        return {
          hit: true,
          path: state.objectToPath.get(first.object) ?? first.object.name,
          name: first.object.name || first.object.type,
          distance: Math.round(first.distance * 10_000) / 10_000,
          point: vec3Tuple(first.point),
          normal: vec3Tuple(worldNormal),
        };
      }

      case 'snap_surface': {
        scene.updateMatrixWorld(true);
        const nodePath = typeof params.node_path === 'string' ? params.node_path : state.selectedPath;
        if (!nodePath) throw new Error('snap_surface requires node_path (or an active selection)');
        if (!state.pathToObject.has(nodePath)) rebuildTree();
        const target = state.pathToObject.get(nodePath);
        if (!target || target === scene) throw new Error(`node not found: ${nodePath}`);

        const dir = parseVec3(params.direction) ?? new THREE.Vector3(0, -1, 0);
        if (dir.lengthSq() < 1e-9) throw new Error('snap_surface direction must be non-zero');
        dir.normalize();
        const offset = typeof params.offset === 'number' && Number.isFinite(params.offset) ? params.offset : 0;
        const maxDist =
          typeof params.max_distance === 'number' && params.max_distance > 0
            ? params.max_distance
            : 500;

        const { box } = measureStrictWorldBounds(target);
        const center = box.getCenter(new THREE.Vector3());
        const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
        const supportExtent =
          Math.abs(dir.x) * half.x + Math.abs(dir.y) * half.y + Math.abs(dir.z) * half.z;
        const probeOrigin = center.clone().addScaledVector(dir, -(supportExtent + 0.01));

        const raycaster = new THREE.Raycaster(probeOrigin, dir, 0.0001, maxDist);
        raycaster.camera = camera.getActiveViewportCamera();
        const hits = raycaster.intersectObjects(collectRaycastTargets(scene, target), false);
        if (hits.length === 0) {
          return { snapped: false, node_path: nodePath, reason: 'no surface hit' };
        }

        const first = hits[0];
        const currentLead = center.clone().addScaledVector(dir, supportExtent);
        const deltaAlongDir = first.point.clone().sub(currentLead).dot(dir) - offset;
        translateWorld(target, dir.clone().multiplyScalar(deltaAlongDir));
        camera.updateHelpersVisibility();

        const normalMatrix = new THREE.Matrix3().getNormalMatrix(first.object.matrixWorld);
        const worldNormal = first.face
          ? first.face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : dir.clone().negate();
        if (worldNormal.dot(dir) > 0) worldNormal.negate();

        const newWorldPos = new THREE.Vector3();
        target.getWorldPosition(newWorldPos);

        return {
          snapped: true,
          node_path: nodePath,
          new_position: vec3Tuple(newWorldPos),
          hit_point: vec3Tuple(first.point),
          hit_normal: vec3Tuple(worldNormal),
          hit_path: state.objectToPath.get(first.object) ?? first.object.name,
        };
      }

      case 'screenshot': {
        const mime = params.format === 'image/png' ? 'image/png' : 'image/jpeg';
        const quality =
          typeof params.quality === 'number' ? Math.max(0.1, Math.min(params.quality, 1)) : 0.85;
        if (state.mode !== 'play') {
          camera.syncEditorCameras(1.0);
          camera.updateHelpersVisibility();
        }
        renderer.render(scene, camera.getActiveViewportCamera());
        const dataUrl = canvas.toDataURL(mime, quality);
        return {
          data_url: dataUrl,
          mime,
          width: canvas.width,
          height: canvas.height,
          mode: state.mode,
        };
      }

      case 'clock_control': {
        const action = typeof params.action === 'string' ? params.action : '';
        let framesStepped = 0;
        switch (action) {
          case 'pause':
            state.clockPaused = true;
            state.pendingStepFrames = 0;
            break;
          case 'resume':
            state.clockPaused = false;
            state.pendingStepFrames = 0;
            break;
          case 'step': {
            // `frames` ticks of 1/60 s, or `dt` seconds split into such ticks.
            state.clockPaused = true;
            let frames =
              typeof params.frames === 'number' && params.frames >= 1
                ? Math.floor(params.frames)
                : 0;
            let stepDt = 1 / 60;
            if (frames === 0) {
              const dt =
                typeof params.dt === 'number' ? Math.max(0.001, Math.min(params.dt, 10)) : 1 / 60;
              frames = Math.max(1, Math.round(dt * 60));
              stepDt = dt / frames;
            }
            frames = Math.min(frames, 600);
            state.pendingStepDt = stepDt;
            state.pendingStepFrames = frames;
            // Answered when the ticks have run, so `elapsed` is the stepped
            // time. A page that is not being drawn runs none; the answer
            // then says how many did run.
            const deadline = performance.now() + frames * 50 + 2000;
            while (state.pendingStepFrames > 0 && performance.now() < deadline) {
              await new Promise<void>((resolve) => {
                const timer = window.setTimeout(resolve, 100);
                requestAnimationFrame(() => {
                  window.clearTimeout(timer);
                  resolve();
                });
              });
            }
            framesStepped = frames - state.pendingStepFrames;
            state.pendingStepFrames = 0;
            break;
          }
          case 'speed': {
            const spd = typeof params.speed === 'number' ? params.speed : 1.0;
            state.clockSpeed = Math.max(0, Math.min(spd, 16));
            break;
          }
          default:
            throw new Error(`unknown clock_control action: ${action}`);
        }
        return {
          paused: state.clockPaused,
          speed: state.clockSpeed,
          elapsed: Math.round(state.simElapsed * 1000) / 1000,
          frames_stepped: framesStepped,
          physics_frame: state.simulationFrame,
        };
      }

      case 'diagnostics': {
        const gl = renderer.getContext();
        const glRenderer = gl ? String(gl.getParameter(gl.RENDERER) ?? '') : '';
        return {
          ...sync.buildDiagnostics(),
          render: { ...renderer.info.render },
          memory: { ...renderer.info.memory },
          programs: renderer.info.programs ? renderer.info.programs.length : 0,
          mode: state.mode,
          shading: state.shading,
          show_grid: state.showGrid,
          active_scene: state.activeScene,
          selected_node: state.selectedPath,
          node_count: state.pathToObject.size,
          webgl_renderer: glRenderer,
        };
      }

      case 'inspect_node': {
        rebuildTree();
        const nodePath =
          typeof params.node_path === 'string' && params.node_path.length > 0
            ? params.node_path
            : state.selectedPath;
        if (!nodePath) throw new Error('inspect_node requires node_path (or an active selection)');
        const obj = state.pathToObject.get(nodePath);
        if (!obj) throw new Error(`node not found: ${nodePath}`);
        obj.updateWorldMatrix(true, false);
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const scl = new THREE.Vector3();
        obj.matrixWorld.decompose(pos, quat, scl);
        const euler = new THREE.Euler().setFromQuaternion(quat);
        const rotDeg = vec3Tuple(
          new THREE.Vector3(
            THREE.MathUtils.radToDeg(obj.rotation.x),
            THREE.MathUtils.radToDeg(obj.rotation.y),
            THREE.MathUtils.radToDeg(obj.rotation.z),
          ),
        );
        const box = computeObjectWorldBounds(obj);
        const props: Record<string, unknown> = {
          visible: obj.visible,
          position: vec3Tuple(obj.position),
          rotation_degrees: rotDeg,
          scale: vec3Tuple(obj.scale),
          castShadow: obj.castShadow,
          receiveShadow: obj.receiveShadow,
          local_position: vec3Tuple(obj.position),
          local_scale: vec3Tuple(obj.scale),
          userData: obj.userData,
        };
        let lightEnergy: number | undefined;
        if (obj instanceof THREE.Light) {
          lightEnergy = Math.round(obj.intensity * 10_000) / 10_000;
          props.light_energy = lightEnergy;
          props.intensity = lightEnergy;
        }
        if (obj instanceof THREE.Mesh) {
          props.geometry = obj.geometry?.type ?? null;
          props.material = Array.isArray(obj.material)
            ? obj.material.map((m) => m.type)
            : (obj.material?.type ?? null);
        }
        const summerInspector = readInspectorSchema(obj);
        for (const field of summerInspector) {
          props[field.name] = field.value;
        }
        return {
          path: nodePath,
          name: obj.name || obj.type,
          class_name: obj.type,
          visible: obj.visible,
          position: vec3Tuple(obj.position),
          rotation: vec3Tuple(new THREE.Vector3(euler.x, euler.y, euler.z)),
          rotation_degrees: rotDeg,
          scale: vec3Tuple(obj.scale),
          light_energy: lightEnergy,
          world_bounds: {
            min: vec3Tuple(box.min),
            max: vec3Tuple(box.max),
            center: vec3Tuple(box.getCenter(new THREE.Vector3())),
            size: vec3Tuple(box.getSize(new THREE.Vector3())),
          },
          summer_inspector: summerInspector.length > 0 ? summerInspector : undefined,
          properties: props,
        };
      }

      case 'capture': {
        const mime =
          params.format === 'image/png' || params.format === 'png' ? 'image/png' : 'image/jpeg';
        const quality =
          typeof params.quality === 'number' ? Math.max(0.1, Math.min(params.quality, 1)) : 0.85;
        const maxSize = typeof params.max_size === 'number' ? params.max_size : 0;
        const prevShading = state.shading;
        const cam = camera.getActiveViewportCamera();
        const prevView = saveCameraView(cam);
        let restored = false;

        try {
          if (typeof params.debug_shading === 'string') {
            const ds = normalizeShading(params.debug_shading);
            if (ds) {
              state.shading = ds;
              camera.updateHelpersVisibility();
            }
          }
          // Framed for this one image only. The viewport's own focus routine
          // would animate the person's camera there and leave it there.
          if (Array.isArray(params.node_paths) && params.node_paths.length > 0) {
            rebuildTree();
            const subject = new THREE.Box3();
            for (const rawPath of params.node_paths) {
              const obj = state.pathToObject.get(String(rawPath));
              if (!obj) throw new Error(`node not found: ${String(rawPath)}`);
              subject.union(computeObjectWorldBounds(obj));
            }
            frameCameraOnBox(cam, subject, params.framing === 'close' ? 1.1 : 1.7);
          }
          if (params.pose && typeof params.pose === 'object') {
            const poseObj = params.pose as Record<string, unknown>;
            const p = parseVec3(poseObj.position);
            const look = parseVec3(poseObj.look_at);
            if (p && look) {
              cam.position.copy(p);
              cam.lookAt(look);
              if (
                cam instanceof THREE.PerspectiveCamera &&
                typeof poseObj.fov === 'number' &&
                poseObj.fov > 5
              ) {
                cam.fov = Math.max(10, Math.min(poseObj.fov, 150));
                cam.updateProjectionMatrix();
              }
            }
          }
          renderer.render(scene, cam);
          let outW = canvas.width;
          let outH = canvas.height;
          let dataUrl = '';
          if (maxSize > 64 && Math.max(outW, outH) > maxSize) {
            // Encoded once, at the small size: a live view asks for this
            // several times per second.
            const ratio = maxSize / Math.max(outW, outH);
            const off = document.createElement('canvas');
            off.width = Math.max(1, Math.round(outW * ratio));
            off.height = Math.max(1, Math.round(outH * ratio));
            const ctx = off.getContext('2d');
            if (ctx) {
              ctx.drawImage(canvas, 0, 0, off.width, off.height);
              dataUrl = off.toDataURL(mime, quality);
              outW = off.width;
              outH = off.height;
            }
          }
          if (!dataUrl) dataUrl = canvas.toDataURL(mime, quality);
          return { data_url: dataUrl, mime, width: outW, height: outH, mode: state.mode };
        } finally {
          if (!restored) {
            restored = true;
            restoreCameraView(cam, prevView);
            if (state.shading !== prevShading) {
              state.shading = prevShading;
              camera.updateHelpersVisibility();
            }
          }
        }
      }

      case 'starcast': {
        rebuildTree();
        const maxDist =
          typeof params.max_distance === 'number' && params.max_distance > 0
            ? params.max_distance
            : 50;
        let origin = parseVec3(params.origin);
        let excludeObj: THREE.Object3D | undefined;
        if (typeof params.node_path === 'string' && params.node_path.length > 0) {
          excludeObj = state.pathToObject.get(params.node_path);
          if (!origin && excludeObj) {
            origin = computeObjectWorldBounds(excludeObj).getCenter(new THREE.Vector3());
          }
        }
        if (!origin) origin = state.orbitTarget.clone();
        const dirs: Array<[string, THREE.Vector3]> = [
          ['+X', new THREE.Vector3(1, 0, 0)],
          ['-X', new THREE.Vector3(-1, 0, 0)],
          ['+Y', new THREE.Vector3(0, 1, 0)],
          ['-Y', new THREE.Vector3(0, -1, 0)],
          ['+Z', new THREE.Vector3(0, 0, 1)],
          ['-Z', new THREE.Vector3(0, 0, -1)],
          ['+X+Z', new THREE.Vector3(1, 0, 1)],
          ['-X+Z', new THREE.Vector3(-1, 0, 1)],
          ['+X-Z', new THREE.Vector3(1, 0, -1)],
          ['-X-Z', new THREE.Vector3(-1, 0, -1)],
          ['+X+Y', new THREE.Vector3(1, 1, 0)],
          ['-X+Y', new THREE.Vector3(-1, 1, 0)],
          ['+Z+Y', new THREE.Vector3(0, 1, 1)],
          ['-Z+Y', new THREE.Vector3(0, 1, -1)],
          ['+X-Y', new THREE.Vector3(1, -1, 0)],
          ['-X-Y', new THREE.Vector3(-1, -1, 0)],
          ['+Z-Y', new THREE.Vector3(0, -1, 1)],
          ['-Z-Y', new THREE.Vector3(0, -1, -1)],
          ['+X+Y+Z', new THREE.Vector3(1, 1, 1)],
          ['-X+Y+Z', new THREE.Vector3(-1, 1, 1)],
          ['+X+Y-Z', new THREE.Vector3(1, 1, -1)],
          ['-X+Y-Z', new THREE.Vector3(-1, 1, -1)],
          ['+X-Y+Z', new THREE.Vector3(1, -1, 1)],
          ['-X-Y+Z', new THREE.Vector3(-1, -1, 1)],
          ['+X-Y-Z', new THREE.Vector3(1, -1, -1)],
          ['-X-Y-Z', new THREE.Vector3(-1, -1, -1)],
        ];
        const targets = collectRaycastTargets(scene, excludeObj);
        const activeCam = camera.getActiveViewportCamera();
        const rays = dirs.map(([label, rawDir]) => {
          const d = rawDir.clone().normalize();
          const rc = new THREE.Raycaster(origin!, d, 0.001, maxDist);
          rc.camera = activeCam;
          const hits = rc.intersectObjects(targets, false);
          if (hits.length === 0) {
            return { label, direction: vec3Tuple(d), hit: false, distance: maxDist, hit_path: '' };
          }
          return {
            label,
            direction: vec3Tuple(d),
            hit: true,
            distance: Math.round(hits[0].distance * 10_000) / 10_000,
            hit_path: state.objectToPath.get(hits[0].object) ?? hits[0].object.name,
          };
        });
        return { origin: vec3Tuple(origin), rays };
      }

      case 'measure': {
        rebuildTree();
        let p1 = parseVec3(params.origin);
        let p2 = parseVec3(params.target_point);
        let box1: THREE.Box3 | null = null;
        let box2: THREE.Box3 | null = null;
        if (typeof params.node_path === 'string' && params.node_path.length > 0) {
          const obj = state.pathToObject.get(params.node_path);
          if (obj) {
            box1 = computeObjectWorldBounds(obj);
            p1 = box1.getCenter(new THREE.Vector3());
          }
        }
        if (typeof params.second_node_path === 'string' && params.second_node_path.length > 0) {
          const obj = state.pathToObject.get(params.second_node_path);
          if (obj) {
            box2 = computeObjectWorldBounds(obj);
            p2 = box2.getCenter(new THREE.Vector3());
          }
        }
        if (!p1 || !p2) throw new Error('measure requires two nodes or origin + target_point');
        const dist = p1.distanceTo(p2);
        let gap = dist;
        if (box1 && box2) {
          const dx = Math.max(0, box1.min.x - box2.max.x, box2.min.x - box1.max.x);
          const dy = Math.max(0, box1.min.y - box2.max.y, box2.min.y - box1.max.y);
          const dz = Math.max(0, box1.min.z - box2.max.z, box2.min.z - box1.max.z);
          gap = Math.hypot(dx, dy, dz);
        }
        return {
          distance: Math.round(dist * 10_000) / 10_000,
          gap_distance: Math.round(gap * 10_000) / 10_000,
          from: vec3Tuple(p1),
          to: vec3Tuple(p2),
        };
      }

      case 'drive_input': {
        return executeDriveInput(state, canvas, params);
      }

      case 'probe': {
        rebuildTree();
        const mutsApplied = planAndApplyProbeMutations(state, params.mutations);
        if (mutsApplied > 0) {
          camera.updateHelpersVisibility();
        }
        const snap = await handleRpc('world_snapshot', params);
        const resp: Record<string, unknown> = { snapshot: snap, mutations_applied: mutsApplied };
        if (params.include_screenshot === true) {
          resp.screenshot = await handleRpc('capture', params);
        }
        return resp;
      }

      case 'spatial.place_adjacent':
      case 'place_adjacent': {
        return macroPlaceAdjacent(state, camera, rebuildTree, params);
      }

      case 'spatial.attach_to_surface':
      case 'attach_to_surface': {
        return macroAttachToSurface(state, camera, rebuildTree, params);
      }

      case 'spatial.repeat_along':
      case 'repeat_along': {
        return macroRepeatAlong(state, camera, rebuildTree, params);
      }

      case 'spatial.connect_ports':
      case 'connect_ports': {
        return macroConnectPorts(state, camera, rebuildTree, params);
      }

      case 'spatial.align_distribute_3d':
      case 'align_distribute_3d': {
        return macroAlignDistribute3D(state, camera, rebuildTree, params);
      }

      case 'spatial.test_placement':
      case 'test_placement': {
        return macroTestPlacement(state, camera, rebuildTree, params);
      }

      case 'scene.set_property': {
        rebuildTree();
        const nodePath =
          typeof params.node_path === 'string' && params.node_path.trim().length > 0
            ? params.node_path.trim()
            : state.selectedPath;
        const prop = typeof params.property === 'string' ? params.property.trim() : '';
        if (!nodePath) throw new Error('scene.set_property requires node_path');
        if (!prop) throw new Error('scene.set_property requires property');

        let obj = state.pathToObject.get(nodePath);
        if (!obj) {
          for (const [candidatePath, candidateObj] of state.pathToObject.entries()) {
            if (candidateObj.name === nodePath || candidatePath.endsWith(`/${nodePath}`)) {
              obj = candidateObj;
              break;
            }
          }
        }
        if (!obj || isEditorHelper(obj)) throw new Error(`node not found: ${nodePath}`);

        let val: unknown = params.value;
        if (val === undefined && typeof params.value_json === 'string') {
          try {
            val = JSON.parse(params.value_json);
          } catch {
            val = params.value_json;
          }
        }

        if (prop === 'position') {
          const v = parseVec3(val);
          if (!v) throw new Error('position requires [x, y, z]');
          obj.position.copy(v);
        } else if (prop === 'rotation_degrees') {
          const v = parseVec3(val);
          if (!v) throw new Error('rotation_degrees requires [x, y, z]');
          obj.rotation.set(
            THREE.MathUtils.degToRad(v.x),
            THREE.MathUtils.degToRad(v.y),
            THREE.MathUtils.degToRad(v.z),
          );
        } else if (prop === 'rotation') {
          const v = parseVec3(val);
          if (!v) throw new Error('rotation requires [x, y, z]');
          obj.rotation.set(v.x, v.y, v.z);
        } else if (prop === 'scale') {
          const v = parseVec3(val);
          if (!v) throw new Error('scale requires [x, y, z]');
          obj.scale.set(
            Math.max(0.001, v.x),
            Math.max(0.001, v.y),
            Math.max(0.001, v.z),
          );
        } else if (prop === 'visible') {
          obj.visible = Boolean(val);
        } else if (prop === 'light_energy' || prop === 'intensity') {
          const num = Number(val);
          if (!Number.isFinite(num)) throw new Error(`${prop} requires a finite number`);
          if (obj instanceof THREE.Light) {
            obj.intensity = Math.max(0, num);
          } else {
            let applied = false;
            obj.traverse((child) => {
              if (child instanceof THREE.Light) {
                child.intensity = Math.max(0, num);
                applied = true;
              }
            });
            if (!applied) throw new Error(`node '${nodePath}' is not a light`);
          }
        } else if (prop === 'color' && typeof val === 'string') {
          if (obj instanceof THREE.Light) {
            obj.color.set(val);
          } else if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
            obj.material.color.set(val);
          } else {
            throw new Error(`cannot set color on ${obj.type}`);
          }
        } else {
          const custom = applyInspectorProperty(obj, prop, val);
          if (!custom.handled) {
            throw new Error(`unsupported property '${prop}'`);
          }
          val = custom.value;
        }

        obj.updateMatrixWorld(true);
        camera.updateHelpersVisibility();
        const resolvedPath = state.objectToPath.get(obj) ?? nodePath;
        const customLabel =
          typeof params.undo_label === 'string' ? params.undo_label.trim() : '';
        const shouldSave = state.mode !== 'play' && params.save !== false;
        const persisted = shouldSave
          ? await persistLevelMutation({
              scene_path: state.activeScene ?? 'levels/main.level.json',
              op: 'set_property',
              entity_id:
                typeof obj.userData?.entityId === 'string' ? obj.userData.entityId : undefined,
              node_name: obj.name || undefined,
              property: prop,
              value: val,
              undo_label: customLabel || undefined,
              before_selected: state.selectedPath ?? undefined,
              after_selected: state.selectedPath ?? undefined,
              merge_key: customLabel ? undefined : `${resolvedPath}::${prop}`,
            })
          : { saved: false };
        rebuildTree();
        void sync.pushState(true);
        return {
          ok: true,
          node_path: resolvedPath,
          property: prop,
          value: val,
          saved: persisted.saved,
          scene_path: state.activeScene,
          ...(persisted.history_commit ? { history_commit: persisted.history_commit } : {}),
        };
      }

      case 'scene.remove_node': {
        rebuildTree();
        const nodePath = typeof params.node_path === 'string' ? params.node_path.trim() : '';
        if (!nodePath) throw new Error('scene.remove_node requires node_path');
        let obj = state.pathToObject.get(nodePath);
        if (!obj) {
          for (const [candidatePath, candidateObj] of state.pathToObject.entries()) {
            if (candidateObj.name === nodePath || candidatePath.endsWith(`/${nodePath}`)) {
              obj = candidateObj;
              break;
            }
          }
        }
        if (!obj || obj === scene || isEditorHelper(obj)) {
          throw new Error(`node not found or cannot remove root: ${nodePath}`);
        }
        const resolvedPath = state.objectToPath.get(obj) ?? nodePath;
        const entityId =
          typeof obj.userData?.entityId === 'string' ? obj.userData.entityId : undefined;
        const nodeName = obj.name || undefined;

        const beforeSelected = state.selectedPath ?? undefined;
        const selectedObj = state.selectedPath
          ? (state.pathToObject.get(state.selectedPath) ?? null)
          : null;
        if (selectedObj && (selectedObj === obj || isDescendantOf(selectedObj, obj))) {
          state.selectedPath = null;
        }

        obj.parent?.remove(obj);
        disposeObjectSubtree(obj);

        const shouldSave = state.mode !== 'play' && params.save !== false;
        const persisted = shouldSave
          ? await persistLevelMutation({
              scene_path: state.activeScene ?? 'levels/main.level.json',
              op: 'remove_node',
              entity_id: entityId,
              node_name: nodeName,
              before_selected: beforeSelected,
              after_selected: state.selectedPath ?? undefined,
            })
          : { saved: false };
        rebuildTree();
        camera.updateHelpersVisibility();
        void sync.pushState(true);
        return {
          ok: true,
          removed_path: resolvedPath,
          saved: persisted.saved,
          scene_path: state.activeScene,
          ...(persisted.history_commit ? { history_commit: persisted.history_commit } : {}),
        };
      }

      case 'scene.reload_after_history': {
        if (state.mode === 'play') {
          throw new Error('Stop Play mode before undoing or redoing scene edits.');
        }
        const scenePath =
          typeof params.scene_path === 'string' && params.scene_path.trim().length > 0
            ? params.scene_path.trim()
            : (state.activeScene ?? 'levels/main.level.json');
        const selectedPath =
          typeof params.selected_path === 'string' && params.selected_path.trim().length > 0
            ? params.selected_path.trim()
            : null;
        state.activeScene = scenePath;
        if (options.loadScene) {
          await options.loadScene(scenePath);
        }
        rebuildTree();
        state.selectedPath =
          selectedPath && state.pathToObject.has(selectedPath) ? selectedPath : null;
        camera.updateHelpersVisibility();
        void sync.pushState(true);
        return {
          ok: true,
          scene_path: state.activeScene,
          node_path: state.selectedPath ?? '',
        };
      }

      case 'scene.focus_node': {
        rebuildTree();
        const targetPath =
          typeof params.node_path === 'string' && params.node_path.trim().length > 0
            ? params.node_path.trim()
            : state.selectedPath;
        let resolvedPath = targetPath;
        if (targetPath && !state.pathToObject.has(targetPath)) {
          for (const [candidatePath, candidateObj] of state.pathToObject.entries()) {
            if (candidateObj.name === targetPath || candidatePath.endsWith(`/${targetPath}`)) {
              resolvedPath = candidatePath;
              break;
            }
          }
        }
        if (params.node_path && (!resolvedPath || !state.pathToObject.has(resolvedPath))) {
          throw new Error(`node not found: ${String(params.node_path)}`);
        }
        const out = camera.focusCameraOn(resolvedPath);
        camera.syncEditorCameras(1.0);
        camera.updateHelpersVisibility();
        return { ok: true, node_path: resolvedPath, ...out };
      }

      case 'viewport.set_gizmo_tool': {
        const tool = normalizeGizmoTool(params.tool);
        if (!tool) throw new Error(`invalid gizmo tool: ${String(params.tool)}`);
        state.transformGizmo.setToolMode(tool);
        camera.updateHelpersVisibility();
        return { ok: true, tool };
      }

      case 'viewport.set_debug_overlay': {
        const enabled = Boolean(
          params.colliders ?? params.bounds ?? params.enabled ?? false,
        );
        state.debugColliders = enabled;
        camera.updateHelpersVisibility();
        return { ok: true, colliders: state.debugColliders };
      }

      case 'viewport.set_grid_snap': {
        const step = Number(params.step ?? 0);
        if (!Number.isFinite(step) || step < 0) {
          throw new Error(`invalid grid snap step: ${String(params.step)}`);
        }
        state.gridSnapStep = step;
        return { ok: true, step: state.gridSnapStep };
      }

      case 'viewport.set_pixel_snap': {
        state.pixelSnap = Boolean(params.enabled);
        return { ok: true, enabled: state.pixelSnap };
      }

      case 'viewport.set_2d_zoom': {
        const rawZoom =
          typeof params.zoom === 'number'
            ? params.zoom
            : typeof params.zoom_pct === 'number'
              ? params.zoom_pct / 100
              : NaN;
        if (!Number.isFinite(rawZoom) || rawZoom <= 0) {
          throw new Error(`invalid 2d zoom: ${String(params.zoom ?? params.zoom_pct)}`);
        }
        const applied = camera.set2DZoom(rawZoom);
        return { ok: true, zoom: applied };
      }

      case 'viewport.set_audio': {
        const muted = Boolean(params.muted);
        const rawVolume = params.volume === undefined ? 1.0 : Number(params.volume);
        if (!Number.isFinite(rawVolume)) {
          throw new Error(`invalid audio volume: ${String(params.volume)}`);
        }
        const applied = setGameAudio(muted, rawVolume);
        return { ok: true, muted: applied.muted, volume: applied.volume };
      }

      case 'camera.set_pose': {
        const pos = parseVec3(params.position);
        const target = parseVec3(params.target ?? params.look_at);
        const fov = typeof params.fov === 'number' ? params.fov : undefined;
        const projection = typeof params.projection === 'string' ? params.projection : undefined;
        const zoom = typeof params.zoom === 'number' ? params.zoom : undefined;
        if (state.mode !== 'scene_2d' && !pos && !target) {
          throw new Error('camera.set_pose requires position and/or target');
        }
        return camera.setCameraPose(pos, target, fov, projection, zoom);
      }

      case 'camera.set_preset': {
        const preset = typeof params.preset === 'string' ? params.preset.trim().toLowerCase() : '';
        switch (preset) {
          case 'focus':
            camera.focusCameraOn(state.selectedPath);
            camera.syncEditorCameras(1.0);
            camera.updateHelpersVisibility();
            break;
          case 'perspective':
            camera.setProjection3D(false);
            break;
          case 'orthographic':
          case 'orthogonal':
          case 'ortho':
            camera.setProjection3D(true);
            break;
          case 'toggle_projection':
            camera.toggleProjection3D();
            break;
          case 'front':
            camera.snapCameraToAxis(4, true);
            break;
          case 'back':
            camera.snapCameraToAxis(5, true);
            break;
          case 'right':
          case 'side':
            camera.snapCameraToAxis(0, true);
            break;
          case 'left':
            camera.snapCameraToAxis(1, true);
            break;
          case 'top':
            camera.snapCameraToAxis(2, true);
            break;
          case 'bottom':
            camera.snapCameraToAxis(3, true);
            break;
          default:
            throw new Error(`unknown camera preset: ${preset}`);
        }
        const activeCam = camera.getActiveViewportCamera();
        return {
          ok: true,
          preset,
          projection: state.isOrtho3D ? 'Orthographic' : 'Perspective',
          position: vec3Tuple(activeCam.position),
          target: vec3Tuple(state.orbitTarget),
        };
      }

      default:
        throw new Error(`unknown bridge rpc method: ${method}`);
    }
  };

  return handleRpc;
}
