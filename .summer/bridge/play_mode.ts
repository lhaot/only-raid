import type { CameraController } from './camera';
import {
  formatArg,
  normalizeMode,
  normalizeShading,
  type BridgeState,
  type PendingLogEntry,
  type QueuedCommand,
  type SceneNodeInfo,
} from './types';

export interface BridgeSyncController {
  buildDiagnostics(): {
    fps: number;
    frame_time_ms: number;
    draw_calls: number;
    triangles: number;
    geometries: number;
    textures: number;
    error_count: number;
    last_error: string | null;
  };
  advanceAppliedRev(raw: unknown): void;
  exitPlayModeCleanup(): void;
  applyDesired(envelope: Record<string, unknown>): Promise<void>;
  pushState(includeTree?: boolean): Promise<void>;
  schedulePush(delayMs?: number, includeTree?: boolean): void;
  startPollLoop(
    handleRpc: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ): void;
  dispose(): void;
}

export function createBridgeSync(
  state: BridgeState,
  camera: CameraController,
  rebuildTree: () => SceneNodeInfo[],
): BridgeSyncController {
  const pendingLogs: PendingLogEntry[] = [];
  let pushScheduled = false;
  let inLogHook = false;
  let pushTimer: number | null = null;
  let applyingDesired = false;
  const pollAbort = new AbortController();
  let firstPoll = true;

  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  const buildDiagnostics = () => ({
    fps: state.smoothedFrameMs > 0.1 ? Math.round((1000 / state.smoothedFrameMs) * 10) / 10 : 0,
    frame_time_ms: Math.round(state.smoothedFrameMs * 100) / 100,
    draw_calls: state.renderer.info.render.calls,
    triangles: state.renderer.info.render.triangles,
    geometries: state.renderer.info.memory.geometries,
    textures: state.renderer.info.memory.textures,
    error_count: state.errorCount,
    last_error: state.lastError,
  });

  const advanceAppliedRev = (raw: unknown): void => {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const next = Math.floor(raw);
      if (next > state.appliedRev) state.appliedRev = next;
    }
  };

  const exitPlayModeCleanup = (): void => {
    state.pendingStepDt = 0;
    state.pendingStepFrames = 0;
    state.dragKind = 'none';
    state.editorKeysHeld.clear();
    if (
      typeof document !== 'undefined' &&
      document.pointerLockElement &&
      typeof document.exitPointerLock === 'function'
    ) {
      document.exitPointerLock();
    }
  };

  const schedulePush = (delayMs = 50, includeTree = false): void => {
    if (state.disposed) return;
    if (pushScheduled && !includeTree) return;
    pushScheduled = true;
    if (pushTimer !== null) window.clearTimeout(pushTimer);
    pushTimer = window.setTimeout(() => {
      pushScheduled = false;
      pushTimer = null;
      void pushState(includeTree);
    }, delayMs);
  };

  const applyDesired = async (envelope: Record<string, unknown>): Promise<void> => {
    if (state.disposed || applyingDesired) return;
    const targetRev =
      typeof envelope.desired_rev === 'number' && Number.isFinite(envelope.desired_rev)
        ? Math.floor(envelope.desired_rev)
        : 0;
    if (targetRev <= 0 || targetRev < state.appliedRev) return;

    applyingDesired = true;
    try {
      const prevMode = state.mode;
      const targetScene =
        typeof envelope.active_scene === 'string' && envelope.active_scene.length > 0
          ? envelope.active_scene
          : null;
      if (targetScene && targetScene !== state.activeScene) {
        state.activeScene = targetScene;
        if (state.options.loadScene) {
          await state.options.loadScene(targetScene);
        }
        rebuildTree();
      }

      const nextMode = normalizeMode(envelope.mode);
      if (nextMode) {
        if (nextMode === 'scene_3d' && !state.editor3DInitialized) {
          camera.initEditor3DFromPlayCamera();
        }
        state.mode = nextMode;
      }

      if (prevMode === 'play' && state.mode !== 'play') {
        exitPlayModeCleanup();
      }

      const nextShading = normalizeShading(envelope.shading);
      if (nextShading) state.shading = nextShading;
      if (typeof envelope.show_grid === 'boolean') state.showGrid = envelope.show_grid;

      if (envelope.selected_node === null) {
        state.selectedPath = null;
      } else if (typeof envelope.selected_node === 'string') {
        if (!state.pathToObject.has(envelope.selected_node)) rebuildTree();
        state.selectedPath = state.pathToObject.has(envelope.selected_node)
          ? envelope.selected_node
          : null;
      }

      state.appliedRev = Math.max(state.appliedRev, targetRev);
      camera.syncEditorCameras();
      camera.updateHelpersVisibility();
      if (state.mode !== prevMode) {
        state.options.setMode?.(state.mode);
      }
      schedulePush(0, true);
    } finally {
      applyingDesired = false;
    }
  };

  const pushState = async (includeTree = false): Promise<void> => {
    if (state.disposed) return;
    const logs = pendingLogs.splice(0, pendingLogs.length);
    const payload: Record<string, unknown> = {
      applied_rev: state.appliedRev,
      mode: state.mode,
      active_scene: state.activeScene,
      selected_node: state.selectedPath,
      shading: state.shading,
      show_grid: state.showGrid,
      diagnostics: buildDiagnostics(),
      logs,
    };
    if (includeTree) {
      payload.scene_tree = rebuildTree();
    }
    try {
      const resp = await fetch('/_summer_bridge/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const body = (await resp.json()) as { desired?: Record<string, unknown> };
        if (body.desired && typeof body.desired === 'object') {
          const serverRev = Number(body.desired.desired_rev ?? 0);
          if (Number.isFinite(serverRev) && serverRev > state.appliedRev) {
            await applyDesired(body.desired);
          }
        }
      }
    } catch {
      // Ignore transient network errors while dev server reloads.
    }
  };

  const enqueueLog = (level: 'log' | 'warn' | 'error', args: unknown[]): void => {
    if (inLogHook || state.disposed) return;
    inLogHook = true;
    try {
      const message = args.map(formatArg).join(' ');
      if (level === 'error') {
        state.errorCount += 1;
        state.lastError = message;
      }
      pendingLogs.push({ level, message, ts: Date.now() });
      if (pendingLogs.length > 100) pendingLogs.shift();
      schedulePush(level === 'error' ? 10 : 80);
    } finally {
      inLogHook = false;
    }
  };

  console.log = (...args: unknown[]) => {
    origLog(...args);
    enqueueLog('log', args);
  };
  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    enqueueLog('warn', args);
  };
  console.error = (...args: unknown[]) => {
    origError(...args);
    enqueueLog('error', args);
  };

  const onWindowError = (event: ErrorEvent): void => {
    const loc = event.filename ? ` (${event.filename}:${event.lineno})` : '';
    enqueueLog('error', [`Uncaught error: ${event.message}${loc}`]);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    enqueueLog('error', [`Unhandled rejection: ${formatArg(event.reason)}`]);
  };

  window.addEventListener('error', onWindowError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  const startPollLoop = (
    handleRpc: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ): void => {
    const pollLoop = async (): Promise<void> => {
      while (!state.disposed) {
        try {
          const url = firstPoll
            ? `/_summer_bridge/poll?hello=1&applied_rev=${state.appliedRev}`
            : `/_summer_bridge/poll?applied_rev=${state.appliedRev}`;
          firstPoll = false;
          const resp = await fetch(url, { signal: pollAbort.signal, cache: 'no-store' });
          if (!resp.ok) {
            await new Promise((r) => window.setTimeout(r, 400));
            continue;
          }
          const data = (await resp.json()) as { commands?: QueuedCommand[] };
          const commands = Array.isArray(data.commands) ? data.commands : [];
          for (const cmd of commands) {
            let reply: { id: number; ok: boolean; result?: unknown; error?: string };
            try {
              const result = await handleRpc(cmd.method, cmd.params ?? {});
              reply = { id: cmd.id, ok: true, result };
            } catch (err) {
              reply = {
                id: cmd.id,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              };
            }
            if (cmd.id > 0) {
              void fetch('/_summer_bridge/reply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(reply),
              }).catch(() => {});
            }
          }
        } catch {
          if (state.disposed) break;
          await new Promise((r) => window.setTimeout(r, 350));
        }
      }
    };
    void pollLoop();
  };

  const dispose = (): void => {
    pollAbort.abort();
    if (pushTimer !== null) window.clearTimeout(pushTimer);
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    window.removeEventListener('error', onWindowError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };

  return {
    buildDiagnostics,
    advanceAppliedRev,
    exitPlayModeCleanup,
    applyDesired,
    pushState,
    schedulePush,
    startPollLoop,
    dispose,
  };
}
