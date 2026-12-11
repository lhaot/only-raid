import * as THREE from 'three';
import type {
  EditorDebugBoundsOverlay,
  EditorNodeGizmos,
  EditorTransformGizmo,
  EditorViewportHud,
  FallbackEditorSky,
  GridPlaneMode,
  InfiniteEditorGrid,
  OrangeSelectionBox,
} from './scene-viewport-kit';

export type ViewportMode = 'play' | 'scene_3d' | 'scene_2d';
export type SceneShadingMode = 'shaded' | 'wireframe' | 'unlit';

export interface SceneNodeInfo {
  path: string;
  name: string;
  class_name: string;
  is_2d: boolean;
  /** The object's own `visible` flag. */
  visible?: boolean;
  children: SceneNodeInfo[];
}

export interface BridgeControlsLike {
  enabled?: boolean;
  target?: THREE.Vector3;
  update?: () => void;
}

export interface SummerBridgeOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls?: BridgeControlsLike;
  activeScene?: string;
  getState?: () => Record<string, unknown>;
  setMode?: (mode: ViewportMode) => void;
  loadScene?: (scenePath: string) => Promise<void> | void;
}

export interface SummerBridgeHandle {
  getMode(): ViewportMode;
  getActiveCamera(): THREE.Camera;
  getSceneTree(): SceneNodeInfo[];
  setActiveScene(scenePath: string): void;
  refreshSceneTree(): void;
  tick(rawDt: number, stepGame: (simDt: number, elapsed: number) => void): void;
  dispose(): void;
}

export interface QueuedCommand {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export type DragKind = 'none' | 'orbit' | 'pan' | 'fly' | 'gizmo';

export interface PendingLogEntry {
  level: 'log' | 'warn' | 'error';
  message: string;
  ts: number;
}

export interface BridgeState {
  options: SummerBridgeOptions;
  scene: THREE.Scene;
  playCamera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  viewStorageKey: string;

  disposed: boolean;
  appliedRev: number;
  mode: ViewportMode;
  shading: SceneShadingMode;
  showGrid: boolean;
  activeScene: string | null;
  selectedPath: string | null;

  clockPaused: boolean;
  clockSpeed: number;
  /** Seconds each pending step advances the game by. */
  pendingStepDt: number;
  /** Steps a clock `step` asked for that the frame loop has not run yet. */
  pendingStepFrames: number;
  simElapsed: number;
  simulationFrame: number;

  smoothedFrameMs: number;
  errorCount: number;
  lastError: string | null;

  pathToObject: Map<string, THREE.Object3D>;
  objectToPath: Map<THREE.Object3D, string>;
  cachedTree: SceneNodeInfo[];

  editorCamera3D: THREE.PerspectiveCamera;
  editorCamera3DOrtho: THREE.OrthographicCamera;
  isOrtho3D: boolean;
  orthoLabel3D: string;
  gridPlaneMode: GridPlaneMode;

  orbitTarget: THREE.Vector3;
  targetOrbitTarget: THREE.Vector3;
  camYaw: number;
  targetCamYaw: number;
  camPitch: number;
  targetCamPitch: number;
  camDist: number;
  targetCamDist: number;
  editor3DInitialized: boolean;

  editorCamera2D: THREE.OrthographicCamera;
  orthoCenter: THREE.Vector3;
  targetOrthoCenter: THREE.Vector3;
  orthoHalfHeight: number;
  targetOrthoHalfHeight: number;
  baseOrthoHalfHeight: number;

  infiniteGrid: InfiniteEditorGrid;
  fallbackSky: FallbackEditorSky;
  selectionBox: OrangeSelectionBox;
  debugBoundsOverlay: EditorDebugBoundsOverlay;
  transformGizmo: EditorTransformGizmo;
  nodeGizmos: EditorNodeGizmos;
  viewportHud: EditorViewportHud | null;
  hasOwnSkyOrBg: boolean;

  debugColliders: boolean;
  gridSnapStep: number;
  pixelSnap: boolean;

  dragKind: DragKind;
  editorKeysHeld: Set<string>;
  flySpeed: number;
}

export function isDescendantOf(obj: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (curr === ancestor) return true;
    curr = curr.parent;
  }
  return false;
}

export function normalizeMode(raw: unknown): ViewportMode | null {
  if (typeof raw !== 'string') return null;
  switch (raw.toLowerCase()) {
    case 'play':
      return 'play';
    case 'scene_3d':
    case 'scene3_d':
    case 'scene3d':
    case '3d':
      return 'scene_3d';
    case 'scene_2d':
    case 'scene2_d':
    case 'scene2d':
    case '2d':
      return 'scene_2d';
    default:
      return null;
  }
}

export function normalizeShading(raw: unknown): SceneShadingMode | null {
  if (typeof raw !== 'string') return null;
  switch (raw.toLowerCase()) {
    case 'shaded':
      return 'shaded';
    case 'wireframe':
      return 'wireframe';
    case 'unlit':
      return 'unlit';
    default:
      return null;
  }
}

export function vec3Tuple(v: THREE.Vector3): [number, number, number] {
  return [
    Math.round(v.x * 10_000) / 10_000,
    Math.round(v.y * 10_000) / 10_000,
    Math.round(v.z * 10_000) / 10_000,
  ];
}

export function parseVec3(raw: unknown): THREE.Vector3 | null {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return new THREE.Vector3(x, y, z);
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if ('x' in rec && 'y' in rec && 'z' in rec) {
      const x = Number(rec.x);
      const y = Number(rec.y);
      const z = Number(rec.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
      return new THREE.Vector3(x, y, z);
    }
  }
  return null;
}

export function formatArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack ?? arg.message;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function createNoopHandle(options: SummerBridgeOptions): SummerBridgeHandle {
  let elapsed = 0;
  return {
    getMode: () => 'play',
    getActiveCamera: () => options.camera,
    getSceneTree: () => [],
    setActiveScene: () => {},
    refreshSceneTree: () => {},
    tick(rawDt, stepGame) {
      const clamped = Math.min(Math.max(rawDt, 0), 0.1);
      elapsed += clamped;
      stepGame(clamped, elapsed);
      options.renderer.render(options.scene, options.camera);
    },
    dispose: () => {},
  };
}
