import { normalizeMode, parseVec3, vec3Tuple, type BridgeState, type ViewportMode } from './types';

export function saveViewState(state: BridgeState): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const payload = {
      mode: state.mode,
      orbitPos: vec3Tuple(state.editorCamera3D.position),
      orbitTarget: vec3Tuple(state.targetOrbitTarget),
      camYaw: state.targetCamYaw,
      camPitch: state.targetCamPitch,
      camDist: state.targetCamDist,
      isOrtho3D: state.isOrtho3D,
      orthoLabel3D: state.orthoLabel3D,
      gridPlaneMode: state.gridPlaneMode,
      cam2dCenter: vec3Tuple(state.targetOrthoCenter),
      cam2dZoom: state.targetOrthoHalfHeight,
      selectedPath: state.selectedPath,
    };
    window.sessionStorage.setItem(state.viewStorageKey, JSON.stringify(payload));
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }
}

export function restoreViewState(state: BridgeState, bootModeParam: ViewportMode | null): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(state.viewStorageKey);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const savedMode = normalizeMode(parsed.mode);
    if (savedMode && !bootModeParam) {
      state.mode = savedMode;
    }
    const savedTarget = parseVec3(parsed.orbitTarget);
    if (savedTarget) {
      state.orbitTarget.copy(savedTarget);
      state.targetOrbitTarget.copy(savedTarget);
    }
    if (typeof parsed.camYaw === 'number' && Number.isFinite(parsed.camYaw)) {
      state.camYaw = parsed.camYaw;
      state.targetCamYaw = parsed.camYaw;
      state.editor3DInitialized = true;
    }
    if (typeof parsed.camPitch === 'number' && Number.isFinite(parsed.camPitch)) {
      state.camPitch = parsed.camPitch;
      state.targetCamPitch = parsed.camPitch;
    }
    if (typeof parsed.camDist === 'number' && Number.isFinite(parsed.camDist) && parsed.camDist > 0.1) {
      state.camDist = parsed.camDist;
      state.targetCamDist = parsed.camDist;
    }
    if (typeof parsed.isOrtho3D === 'boolean') {
      state.isOrtho3D = parsed.isOrtho3D;
    }
    if (typeof parsed.orthoLabel3D === 'string' && parsed.orthoLabel3D.length > 0) {
      state.orthoLabel3D = parsed.orthoLabel3D;
    }
    if (parsed.gridPlaneMode === 0 || parsed.gridPlaneMode === 1 || parsed.gridPlaneMode === 2) {
      state.gridPlaneMode = parsed.gridPlaneMode;
    }
    const saved2dCenter = parseVec3(parsed.cam2dCenter);
    if (saved2dCenter) {
      state.orthoCenter.copy(saved2dCenter);
      state.targetOrthoCenter.copy(saved2dCenter);
    }
    if (typeof parsed.cam2dZoom === 'number' && Number.isFinite(parsed.cam2dZoom) && parsed.cam2dZoom > 0.1) {
      state.orthoHalfHeight = parsed.cam2dZoom;
      state.targetOrthoHalfHeight = parsed.cam2dZoom;
    }
    if (typeof parsed.selectedPath === 'string' && parsed.selectedPath.length > 0) {
      state.selectedPath = parsed.selectedPath;
    }
  } catch {
    // Ignore corrupt sessionStorage state
  }
}
