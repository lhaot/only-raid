import * as THREE from 'three';
import { installGameAudioController } from './audio';
import { createRpcHandler } from './bridge_rpc';
import { createCameraController } from './camera';
import { createInputController } from './input';
import {
  exposeInspector,
  type SerializedInspectorField,
  type SummerInspectorFieldSpec,
  type SummerInspectorFieldType,
  type SummerInspectorSchema,
} from './inspector';
import { createBridgeSync } from './play_mode';
import {
  EditorDebugBoundsOverlay,
  EditorNodeGizmos,
  EditorTransformGizmo,
  EditorViewportHud,
  FallbackEditorSky,
  InfiniteEditorGrid,
  OrangeSelectionBox,
} from './scene-viewport-kit';
import { rebuildSceneTree } from './scene_tree';
import {
  createNoopHandle,
  normalizeMode,
  type BridgeControlsLike,
  type BridgeState,
  type SceneNodeInfo,
  type SceneShadingMode,
  type SummerBridgeHandle,
  type SummerBridgeOptions,
  type ViewportMode,
} from './types';
import { restoreViewState, saveViewState } from './view_state';

export { exposeInspector };
export type {
  BridgeControlsLike,
  SceneNodeInfo,
  SceneShadingMode,
  SerializedInspectorField,
  SummerBridgeHandle,
  SummerBridgeOptions,
  SummerInspectorFieldSpec,
  SummerInspectorFieldType,
  SummerInspectorSchema,
  ViewportMode,
};

export function attachSummerBridge(options: SummerBridgeOptions): SummerBridgeHandle {
  if (!import.meta.env.DEV) {
    return createNoopHandle(options);
  }

  installGameAudioController();

  const { scene, camera: playCamera, renderer } = options;
  const canvas = renderer.domElement;

  const bootModeParam =
    typeof window !== 'undefined'
      ? normalizeMode(new URLSearchParams(window.location.search).get('summer_mode'))
      : null;

  const initAspect = Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight);
  const editorCamera2D = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 400);
  editorCamera2D.up.set(0, 0, -1);

  const infiniteGrid = new InfiniteEditorGrid();
  const fallbackSky = new FallbackEditorSky();
  const selectionBox = new OrangeSelectionBox();
  const debugBoundsOverlay = new EditorDebugBoundsOverlay();
  const transformGizmo = new EditorTransformGizmo();
  const nodeGizmos = new EditorNodeGizmos();
  scene.add(
    infiniteGrid.mesh,
    fallbackSky.group,
    selectionBox.lines,
    debugBoundsOverlay.lines,
    transformGizmo.root,
    nodeGizmos.root,
  );

  const state: BridgeState = {
    options,
    scene,
    playCamera,
    renderer,
    canvas,
    viewStorageKey:
      typeof window !== 'undefined'
        ? `summer_studio_view_v1:${window.location.origin}`
        : 'summer_studio_view_v1',

    disposed: false,
    appliedRev: 0,
    mode: bootModeParam ?? 'play',
    shading: 'shaded',
    showGrid: true,
    activeScene: options.activeScene ?? 'levels/main.level.json',
    selectedPath: null,

    clockPaused: false,
    clockSpeed: 1.0,
    pendingStepDt: 0,
    pendingStepFrames: 0,
    simElapsed: 0,
    simulationFrame: 0,

    smoothedFrameMs: 16.67,
    errorCount: 0,
    lastError: null,

    pathToObject: new Map(),
    objectToPath: new Map(),
    cachedTree: [],

    editorCamera3D: new THREE.PerspectiveCamera(70, initAspect, 0.05, 4000),
    editorCamera3DOrtho: new THREE.OrthographicCamera(-10, 10, 10, -10, -400, 4000),
    isOrtho3D: false,
    orthoLabel3D: 'Perspective',
    gridPlaneMode: 0,

    orbitTarget: new THREE.Vector3(0, 1.3, 0),
    targetOrbitTarget: new THREE.Vector3(0, 1.3, 0),
    camYaw: 0.72,
    targetCamYaw: 0.72,
    camPitch: -0.38,
    targetCamPitch: -0.38,
    camDist: 15.5,
    targetCamDist: 15.5,
    editor3DInitialized: false,

    editorCamera2D,
    orthoCenter: new THREE.Vector3(0, 0, 0),
    targetOrthoCenter: new THREE.Vector3(0, 0, 0),
    orthoHalfHeight: 9.5,
    targetOrthoHalfHeight: 9.5,
    baseOrthoHalfHeight: 9.5,

    infiniteGrid,
    fallbackSky,
    selectionBox,
    debugBoundsOverlay,
    transformGizmo,
    nodeGizmos,
    viewportHud: null,
    hasOwnSkyOrBg: false,

    debugColliders: false,
    gridSnapStep: 0,
    pixelSnap: false,

    dragKind: 'none',
    editorKeysHeld: new Set<string>(),
    flySpeed: 8.0,
  };

  restoreViewState(state, bootModeParam);

  const camera = createCameraController(state);

  const hudMount = canvas.parentElement ?? document.body;
  const viewportHud = new EditorViewportHud(hudMount, {
    onToggleProjection: camera.toggleProjection3D,
    onSnapAxis: camera.snapCameraToAxis,
    onOrbitDrag: (dx, dy) => {
      if (state.mode !== 'scene_3d') return;
      state.targetCamYaw -= dx * 0.0085;
      state.targetCamPitch = Math.max(-1.55, Math.min(1.55, state.targetCamPitch - dy * 0.0085));
      if (state.isOrtho3D && state.orthoLabel3D !== 'Orthogonal') {
        state.orthoLabel3D = 'Orthogonal';
        state.gridPlaneMode = 0;
      }
    },
  });
  state.viewportHud = viewportHud;

  const rebuildTree = (): SceneNodeInfo[] => rebuildSceneTree(state, camera.applyShadingToScene);
  const sync = createBridgeSync(state, camera, rebuildTree);
  const input = createInputController(state, camera, rebuildTree, sync.pushState);
  const handleRpc = createRpcHandler(state, camera, sync, rebuildTree);

  if (state.mode === 'scene_3d' && !state.editor3DInitialized) {
    camera.initEditor3DFromPlayCamera();
  }
  camera.syncEditorCameras(1.0);
  rebuildTree();
  if (state.selectedPath && !state.pathToObject.has(state.selectedPath)) {
    state.selectedPath = null;
  }
  camera.updateHelpersVisibility();
  void sync.pushState(true);
  sync.startPollLoop(handleRpc);

  const onBeforeUnload = (): void => {
    saveViewState(state);
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  const heartbeatInterval = window.setInterval(() => {
    if (!state.disposed) {
      saveViewState(state);
      void sync.pushState(false);
    }
  }, 1000);

  return {
    getMode: () => state.mode,

    getActiveCamera: () => camera.getActiveViewportCamera(),

    getSceneTree: () => state.cachedTree,

    setActiveScene(scenePath: string) {
      state.activeScene = scenePath;
      rebuildTree();
      camera.updateHelpersVisibility();
      void sync.pushState(true);
    },

    refreshSceneTree() {
      rebuildTree();
      camera.updateHelpersVisibility();
      void sync.pushState(true);
    },

    tick(rawDt: number, stepGame: (simDt: number, elapsed: number) => void) {
      const clampedRaw = Math.min(Math.max(rawDt, 0.0001), 0.1);
      state.smoothedFrameMs = state.smoothedFrameMs * 0.9 + clampedRaw * 1000 * 0.1;

      // A paused game runs one pending step per frame, so a step of N frames
      // is N ticks of the game, not one long one.
      let simDt = 0;
      if (state.mode === 'play' && !state.clockPaused) {
        simDt = clampedRaw * state.clockSpeed;
      } else if (state.pendingStepFrames > 0) {
        state.pendingStepFrames -= 1;
        simDt = state.pendingStepDt;
      }

      if (simDt > 0) {
        state.simElapsed += simDt;
        state.simulationFrame += 1;
        stepGame(simDt, state.simElapsed);
      }

      if (state.mode !== 'play') {
        camera.stepFlyCamera(clampedRaw);
        const damp = 1.0 - Math.exp(-16.0 * clampedRaw);
        camera.syncEditorCameras(damp);
        camera.updateHelpersVisibility();
      }

      renderer.render(scene, camera.getActiveViewportCamera());
    },

    dispose() {
      if (state.disposed) return;
      saveViewState(state);
      state.disposed = true;
      window.clearInterval(heartbeatInterval);
      window.removeEventListener('beforeunload', onBeforeUnload);

      sync.dispose();
      input.dispose();
      camera.disposeMaterials();

      scene.remove(
        infiniteGrid.mesh,
        fallbackSky.group,
        selectionBox.lines,
        debugBoundsOverlay.lines,
        transformGizmo.root,
        nodeGizmos.root,
      );
      infiniteGrid.dispose();
      fallbackSky.dispose();
      selectionBox.dispose();
      debugBoundsOverlay.dispose();
      transformGizmo.dispose();
      nodeGizmos.dispose();
      viewportHud.dispose();
    },
  };
}
