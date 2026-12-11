import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { ModuleNode, Plugin, ViteDevServer } from 'vite';

export type WireViewportMode = 'play' | 'scene_3d' | 'scene_2d';
export type WireShadingMode = 'shaded' | 'wireframe' | 'unlit';

export interface SceneNodeInfo {
  path: string;
  name: string;
  class_name: string;
  is_2d: boolean;
  visible?: boolean;
  children: SceneNodeInfo[];
}

export interface BridgeLogEntry {
  level: 'log' | 'warn' | 'error';
  message: string;
  ts: number;
}

export interface BridgeDiagnostics {
  fps: number;
  frame_time_ms: number;
  draw_calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  error_count: number;
  last_error: string | null;
}

export interface BridgeStateSnapshot {
  connected: boolean;
  desired_rev: number;
  applied_rev: number;
  mode: WireViewportMode;
  active_scene: string | null;
  selected_node: string | null;
  shading: WireShadingMode;
  show_grid: boolean;
  scene_tree: SceneNodeInfo[];
  diagnostics: BridgeDiagnostics;
  recent_logs: BridgeLogEntry[];
  build_error: string | null;
}

interface QueuedCommand {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface PendingRpc {
  resolve: (payload: { ok: boolean; result?: unknown; error?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WaitingPoll {
  res: ServerResponse;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_LOG_RING = 250;
const DEFAULT_RPC_TIMEOUT_MS = 3000;
const POLL_HOLD_MS = 220;
const CLIENT_LIVE_WINDOW_MS = 10_000;

function normalizeMode(raw: unknown): WireViewportMode | null {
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

function normalizeShading(raw: unknown): WireShadingMode | null {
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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Connection', 'close');
  res.setHeader('Content-Length', Buffer.byteLength(payload, 'utf8'));
  res.end(payload);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          resolve({});
        }
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function summerThreeBridgePlugin(): Plugin {
  let hmrPaused = false;
  let pendingFullReload = false;
  const pendingLevels = new Set<string>();
  const pendingPublicAssets = new Set<string>();
  const pendingModules = new Set<ModuleNode>();
  const selfWrittenLevels = new Map<string, number>();
  let activeServer: ViteDevServer | null = null;
  let buildError: string | null = null;

  const toRelPath = (root: string, absFile: string): string =>
    path.relative(root, absFile).replace(/\\/g, '/').replace(/^\.\//, '');

  const isRecentSelfWrite = (relPath: string): boolean => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
    const expiresAt = selfWrittenLevels.get(clean);
    if (expiresAt === undefined) return false;
    if (Date.now() > expiresAt) {
      selfWrittenLevels.delete(clean);
      return false;
    }
    return true;
  };

  const resolveSafeLevelPath = (root: string, rawScenePath: string): { abs: string; rel: string } | null => {
    const cleaned = rawScenePath.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
    if (!cleaned || !cleaned.toLowerCase().endsWith('.level.json')) return null;
    if (cleaned.split('/').some((seg) => seg === '..' || seg === '.' || seg.length === 0)) {
      return null;
    }
    const rootAbs = path.resolve(root);
    const targetAbs = path.resolve(rootAbs, cleaned);
    if (!targetAbs.startsWith(`${rootAbs}${path.sep}`)) return null;
    return { abs: targetAbs, rel: toRelPath(rootAbs, targetAbs) };
  };

  const roundVec3 = (arr: unknown): [number, number, number] | null => {
    if (!Array.isArray(arr) || arr.length < 3) return null;
    const x = Number(arr[0]);
    const y = Number(arr[1]);
    const z = Number(arr[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return [
      Math.round(x * 10_000) / 10_000,
      Math.round(y * 10_000) / 10_000,
      Math.round(z * 10_000) / 10_000,
    ];
  };

  const persistLevelEdit = (
    root: string,
    body: Record<string, unknown>,
    fallbackScene: string | null,
  ): { ok: boolean; saved: boolean; scene_path?: string; error?: string } => {
    const rawScene =
      typeof body.scene_path === 'string' && body.scene_path.trim().length > 0
        ? body.scene_path
        : (fallbackScene ?? 'levels/main.level.json');
    const resolved = resolveSafeLevelPath(root, rawScene);
    if (!resolved) {
      return { ok: false, saved: false, error: `invalid level scene path: ${rawScene}` };
    }
    if (!fs.existsSync(resolved.abs)) {
      return { ok: false, saved: false, error: `level file not found: ${resolved.rel}` };
    }

    let manifest: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(resolved.abs, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, saved: false, error: 'level manifest is not a JSON object' };
      }
      manifest = parsed as Record<string, unknown>;
    } catch (err) {
      return {
        ok: false,
        saved: false,
        error: err instanceof Error ? err.message : 'failed parsing level JSON',
      };
    }

    const op = typeof body.op === 'string' ? body.op : 'set_property';
    const entityId = typeof body.entity_id === 'string' ? body.entity_id.trim() : '';
    const nodeName = typeof body.node_name === 'string' ? body.node_name.trim() : '';
    const entities = Array.isArray(manifest.entities)
      ? (manifest.entities as Array<Record<string, unknown>>)
      : [];

    const entityIdx = entities.findIndex((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const id = typeof entry.id === 'string' ? entry.id : '';
      const name = typeof entry.name === 'string' ? entry.name : '';
      return (entityId.length > 0 && id === entityId) || (nodeName.length > 0 && name === nodeName);
    });

    const env = asRecord(manifest.environment);
    const envLightKey =
      nodeName === 'SunLight'
        ? 'sun'
        : nodeName === 'TwilightRimLight'
          ? 'rimLight'
          : nodeName === 'SkyHemisphereLight'
            ? 'hemisphere'
            : null;

    let mutated = false;
    if (op === 'remove_node') {
      if (entityIdx >= 0) {
        entities.splice(entityIdx, 1);
        manifest.entities = entities;
        mutated = true;
      }
    } else if (op === 'set_transform') {
      const pos = roundVec3(body.position);
      const rot = roundVec3(body.rotation);
      const scl = roundVec3(body.scale);
      if (entityIdx >= 0) {
        const target = entities[entityIdx];
        if (pos) target.position = pos;
        if (rot) target.rotation = rot;
        if (scl) target.scale = scl;
        mutated = Boolean(pos || rot || scl);
      } else if (envLightKey && env[envLightKey] && typeof env[envLightKey] === 'object') {
        const lightRec = asRecord(env[envLightKey]);
        if (pos && envLightKey !== 'hemisphere') {
          lightRec.position = pos;
          env[envLightKey] = lightRec;
          manifest.environment = env;
          mutated = true;
        }
      }
    } else if (op === 'set_property') {
      const prop = typeof body.property === 'string' ? body.property.trim() : '';
      const val = body.value;
      if (entityIdx >= 0) {
        const target = entities[entityIdx];
        if (prop === 'position') {
          const v = roundVec3(val);
          if (v) {
            target.position = v;
            mutated = true;
          }
        } else if (prop === 'rotation') {
          const v = roundVec3(val);
          if (v) {
            target.rotation = v;
            mutated = true;
          }
        } else if (prop === 'rotation_degrees') {
          const deg = roundVec3(val);
          if (deg) {
            const rad: [number, number, number] = [
              Math.round(((deg[0] * Math.PI) / 180) * 10_000) / 10_000,
              Math.round(((deg[1] * Math.PI) / 180) * 10_000) / 10_000,
              Math.round(((deg[2] * Math.PI) / 180) * 10_000) / 10_000,
            ];
            target.rotation = rad;
            mutated = true;
          }
        } else if (prop === 'scale') {
          const v = roundVec3(val);
          if (v) {
            target.scale = v;
            mutated = true;
          }
        } else if (prop === 'visible' && typeof val === 'boolean') {
          target.visible = val;
          mutated = true;
        } else if (prop) {
          const paramsRec = asRecord(target.params);
          paramsRec[prop] = val;
          target.params = paramsRec;
          mutated = true;
        }
      } else if (envLightKey && env[envLightKey] && typeof env[envLightKey] === 'object') {
        const lightRec = asRecord(env[envLightKey]);
        if ((prop === 'light_energy' || prop === 'intensity') && typeof val === 'number' && Number.isFinite(val)) {
          lightRec.intensity = Math.round(val * 10_000) / 10_000;
          mutated = true;
        } else if (prop === 'position' && envLightKey !== 'hemisphere') {
          const v = roundVec3(val);
          if (v) {
            lightRec.position = v;
            mutated = true;
          }
        } else if (prop === 'visible' && typeof val === 'boolean') {
          lightRec.visible = val;
          mutated = true;
        } else if (prop === 'color' && typeof val === 'string') {
          lightRec.color = val;
          mutated = true;
        }
        if (mutated) {
          env[envLightKey] = lightRec;
          manifest.environment = env;
        }
      }
    }

    if (!mutated) {
      return { ok: true, saved: false, scene_path: resolved.rel };
    }

    selfWrittenLevels.set(resolved.rel, Date.now() + 2500);
    const tmpPath = `${resolved.abs}.summer-tmp`;
    const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, resolved.abs);
    return { ok: true, saved: true, scene_path: resolved.rel };
  };

  const flushBufferedHmr = (server: ViteDevServer): { kind: string; count: number } => {
    const hadFull = pendingFullReload || pendingModules.size > 0;
    const levels = Array.from(pendingLevels);
    const assets = Array.from(pendingPublicAssets);
    const mods = Array.from(pendingModules);

    pendingFullReload = false;
    pendingLevels.clear();
    pendingPublicAssets.clear();
    pendingModules.clear();

    if (hadFull) {
      for (const mod of mods) {
        server.moduleGraph.invalidateModule(mod);
      }
      buildError = null;
      server.ws.send({ type: 'full-reload', path: '*' });
      return { kind: 'full_reload', count: Math.max(1, mods.length) };
    }
    if (levels.length > 0) {
      buildError = null;
      server.ws.send({
        type: 'custom',
        event: 'summer:level-updated',
        data: { paths: levels },
      });
      return { kind: 'level_updated', count: levels.length };
    }
    if (assets.length > 0) {
      buildError = null;
      server.ws.send({
        type: 'custom',
        event: 'summer:asset-updated',
        data: { paths: assets },
      });
      return { kind: 'asset_updated', count: assets.length };
    }
    return { kind: 'none', count: 0 };
  };

  return {
    name: 'summer-three-bridge',
    apply: 'serve',
    handleHotUpdate(ctx) {
      const rel = toRelPath(ctx.server.config.root, ctx.file);
      if (rel.toLowerCase().endsWith('.level.json')) {
        for (const mod of ctx.modules) {
          ctx.server.moduleGraph.invalidateModule(mod);
        }
        if (isRecentSelfWrite(rel)) {
          return [];
        }
        if (hmrPaused) {
          pendingLevels.add(rel);
          return [];
        }
        buildError = null;
        ctx.server.ws.send({
          type: 'custom',
          event: 'summer:level-updated',
          data: { paths: [rel] },
        });
        return [];
      }

      if (hmrPaused) {
        pendingFullReload = true;
        for (const mod of ctx.modules) {
          pendingModules.add(mod);
        }
        return [];
      }
      return ctx.modules;
    },
    configureServer(server: ViteDevServer) {
      activeServer = server;
      let nextCmdId = 1;
      let lastClientSeenAt = 0;

      const state: BridgeStateSnapshot = {
        connected: false,
        desired_rev: 0,
        applied_rev: 0,
        mode: 'play',
        active_scene: 'levels/main.level.json',
        selected_node: null,
        shading: 'shaded',
        show_grid: true,
        scene_tree: [],
        diagnostics: {
          fps: 0,
          frame_time_ms: 0,
          draw_calls: 0,
          triangles: 0,
          geometries: 0,
          textures: 0,
          error_count: 0,
          last_error: null,
        },
        recent_logs: [],
        build_error: null,
      };

      // Capture Vite transform/compile errors immediately so `summerd` fails fast
      // with the real compiler message instead of timing out on `/_summer_bridge/rpc`.
      const origWsSend = server.ws.send.bind(server.ws);
      const wrappedWsSend: typeof server.ws.send = (...args: unknown[]) => {
        const first = args[0];
        if (first && typeof first === 'object' && 'type' in first) {
          const payload = first as { type?: string; err?: { message?: string; loc?: { file?: string; line?: number } } };
          if (payload.type === 'error') {
            const loc = payload.err?.loc?.file
              ? ` (${payload.err.loc.file}:${payload.err.loc.line ?? 0})`
              : '';
            buildError = `${payload.err?.message ?? 'Vite build error'}${loc}`;
            state.build_error = buildError;
          } else if (payload.type === 'update' || payload.type === 'full-reload') {
            buildError = null;
            state.build_error = null;
          }
        }
        return (origWsSend as (...a: unknown[]) => void)(...args);
      };
      server.ws.send = wrappedWsSend;

      // Watch `public/**` assets (outside Vite's ES module graph) so textures, GLBs,
      // and JSON files under `public/` also hot-update the live viewport.
      const handlePublicFsChange = (absFile: string) => {
        const rel = toRelPath(server.config.root, absFile);
        if (!rel.startsWith('public/')) return;
        if (hmrPaused) {
          pendingPublicAssets.add(rel);
          return;
        }
        server.ws.send({
          type: 'custom',
          event: 'summer:asset-updated',
          data: { paths: [rel] },
        });
      };
      server.watcher.on('change', handlePublicFsChange);
      server.watcher.on('add', handlePublicFsChange);
      server.watcher.on('unlink', handlePublicFsChange);

      const desired: {
        desired_rev: number;
        mode?: WireViewportMode;
        shading?: WireShadingMode;
        show_grid?: boolean;
        active_scene?: string;
        selected_node?: string | null;
      } = { desired_rev: 0 };

      const buildDesiredEnvelope = (): Record<string, unknown> => ({
        desired_rev: desired.desired_rev,
        mode: desired.mode ?? state.mode,
        active_scene: desired.active_scene ?? state.active_scene,
        selected_node: desired.selected_node !== undefined ? desired.selected_node : state.selected_node,
        shading: desired.shading ?? state.shading,
        show_grid: desired.show_grid ?? state.show_grid,
      });

      const bumpDesiredRev = (params: Record<string, unknown>): number => {
        const wireRev =
          typeof params.rev === 'number' && Number.isFinite(params.rev)
            ? Math.floor(params.rev)
            : typeof params.desired_rev === 'number' && Number.isFinite(params.desired_rev)
              ? Math.floor(params.desired_rev)
              : desired.desired_rev + 1;
        desired.desired_rev = Math.max(desired.desired_rev, wireRev);
        state.desired_rev = desired.desired_rev;
        return desired.desired_rev;
      };

      const commandQueue: QueuedCommand[] = [];
      const pendingRpcs = new Map<number, PendingRpc>();
      const waitingPolls: WaitingPoll[] = [];

      const flushWaitingPolls = () => {
        if (commandQueue.length === 0 || waitingPolls.length === 0) return;
        const commands = commandQueue.splice(0, commandQueue.length);
        const waiter = waitingPolls.shift();
        if (waiter) {
          clearTimeout(waiter.timer);
          sendJson(waiter.res, 200, { commands });
        }
      };

      const enqueueCommand = (method: string, params: Record<string, unknown>): number => {
        const id = nextCmdId++;
        commandQueue.push({ id, method, params });
        flushWaitingPolls();
        return id;
      };

      const isClientAlive = (): boolean =>
        lastClientSeenAt > 0 && Date.now() - lastClientSeenAt < CLIENT_LIVE_WINDOW_MS;

      const updateDesiredFromRpc = (method: string, params: Record<string, unknown>): boolean => {
        switch (method) {
          case 'sync_desired': {
            const rev = bumpDesiredRev(params);
            const m = normalizeMode(params.mode);
            if (m) {
              state.mode = m;
              desired.mode = m;
            }
            const sh = normalizeShading(params.shading);
            if (sh) {
              state.shading = sh;
              desired.shading = sh;
            }
            if (typeof params.show_grid === 'boolean') {
              state.show_grid = params.show_grid;
              desired.show_grid = params.show_grid;
            }
            if (typeof params.active_scene === 'string' && params.active_scene.length > 0) {
              state.active_scene = params.active_scene;
              desired.active_scene = params.active_scene;
            }
            if (typeof params.selected_node === 'string' || params.selected_node === null) {
              state.selected_node = params.selected_node;
              desired.selected_node = params.selected_node;
            }
            params.desired_rev = rev;
            return true;
          }
          case 'set_mode': {
            const rev = bumpDesiredRev(params);
            const m = normalizeMode(params.mode);
            if (m) {
              state.mode = m;
              desired.mode = m;
            }
            params.rev = rev;
            return true;
          }
          case 'set_display': {
            const rev = bumpDesiredRev(params);
            const sh = normalizeShading(params.shading);
            if (sh) {
              state.shading = sh;
              desired.shading = sh;
            }
            if (typeof params.show_grid === 'boolean') {
              state.show_grid = params.show_grid;
              desired.show_grid = params.show_grid;
            }
            params.rev = rev;
            return true;
          }
          case 'load_scene': {
            const rev = bumpDesiredRev(params);
            if (typeof params.scene_path === 'string' && params.scene_path.length > 0) {
              state.active_scene = params.scene_path;
              desired.active_scene = params.scene_path;
            }
            params.rev = rev;
            return true;
          }
          case 'select_node': {
            const rev = bumpDesiredRev(params);
            const path = typeof params.node_path === 'string' ? params.node_path : null;
            state.selected_node = path;
            desired.selected_node = path;
            params.rev = rev;
            return true;
          }
          default:
            return false;
        }
      };

      server.httpServer?.once('close', () => {
        for (const pending of pendingRpcs.values()) {
          clearTimeout(pending.timer);
          pending.resolve({ ok: false, error: 'dev server closing' });
        }
        pendingRpcs.clear();
        while (waitingPolls.length > 0) {
          const w = waitingPolls.shift();
          if (w) {
            clearTimeout(w.timer);
            sendJson(w.res, 200, { commands: [] });
          }
        }
      });

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        if (!rawUrl.startsWith('/_summer_bridge/')) {
          next();
          return;
        }

        const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
        const pathname = parsedUrl.pathname;
        const method = (req.method ?? 'GET').toUpperCase();

        if (method === 'GET' && pathname === '/_summer_bridge/state') {
          state.connected = isClientAlive();
          state.build_error = buildError;
          sendJson(res, 200, state);
          return;
        }

        if (method === 'POST' && pathname === '/_summer_bridge/hmr_gate') {
          readJsonBody(req)
            .then((body) => {
              if (typeof body.paused === 'boolean') {
                hmrPaused = body.paused;
              }
              const customEvent = typeof body.event === 'string' ? body.event : '';
              const rawPaths = Array.isArray(body.paths)
                ? body.paths.filter((p): p is string => typeof p === 'string')
                : [];
              const customPaths =
                customEvent === 'summer:level-updated'
                  ? rawPaths.filter((p) => !isRecentSelfWrite(p))
                  : rawPaths;
              let flushed = { kind: 'none', count: 0 };
              if (
                customEvent &&
                activeServer &&
                (customEvent !== 'summer:level-updated' || customPaths.length > 0)
              ) {
                buildError = null;
                state.build_error = null;
                activeServer.ws.send({
                  type: 'custom',
                  event: customEvent,
                  data: { paths: customPaths },
                });
                flushed = { kind: customEvent, count: customPaths.length };
              }
              if (body.flush === true && !hmrPaused && activeServer) {
                const resFlush = flushBufferedHmr(activeServer);
                if (resFlush.kind !== 'none') {
                  flushed = resFlush;
                }
              }
              state.build_error = buildError;
              sendJson(res, 200, {
                ok: true,
                paused: hmrPaused,
                connected: isClientAlive(),
                build_error: buildError,
                flushed,
              });
            })
            .catch((err: unknown) => {
              sendJson(res, 400, {
                ok: false,
                error: err instanceof Error ? err.message : 'invalid hmr_gate payload',
              });
            });
          return;
        }

        if (method === 'POST' && pathname === '/_summer_bridge/persist_level') {
          readJsonBody(req)
            .then((body) => {
              const out = persistLevelEdit(server.config.root, body, state.active_scene);
              sendJson(res, out.ok ? 200 : 400, out);
            })
            .catch((err: unknown) => {
              sendJson(res, 400, {
                ok: false,
                saved: false,
                error: err instanceof Error ? err.message : 'invalid persist_level payload',
              });
            });
          return;
        }

        if (method === 'GET' && pathname === '/_summer_bridge/poll') {
          lastClientSeenAt = Date.now();
          state.connected = true;

          const isHello = parsedUrl.searchParams.get('hello') === '1';
          const clientRevRaw = parsedUrl.searchParams.get('applied_rev');
          const clientRev = clientRevRaw !== null ? Number(clientRevRaw) : NaN;
          const clientLags =
            desired.desired_rev > 0 &&
            (isHello || (Number.isFinite(clientRev) && clientRev < desired.desired_rev));

          if (clientLags && commandQueue.length === 0) {
            commandQueue.push({
              id: 0,
              method: 'sync_desired',
              params: buildDesiredEnvelope(),
            });
          }

          if (commandQueue.length > 0) {
            const commands = commandQueue.splice(0, commandQueue.length);
            sendJson(res, 200, { commands });
            return;
          }

          const waiter: WaitingPoll = {
            res,
            timer: setTimeout(() => {
              const idx = waitingPolls.indexOf(waiter);
              if (idx >= 0) waitingPolls.splice(idx, 1);
              sendJson(res, 200, { commands: [] });
            }, POLL_HOLD_MS),
          };
          waitingPolls.push(waiter);

          req.once('close', () => {
            const idx = waitingPolls.indexOf(waiter);
            if (idx >= 0) {
              waitingPolls.splice(idx, 1);
              clearTimeout(waiter.timer);
            }
          });
          return;
        }

        if (method === 'POST' && pathname === '/_summer_bridge/push') {
          readJsonBody(req)
            .then((body) => {
              lastClientSeenAt = Date.now();
              state.connected = true;
              buildError = null;
              state.build_error = null;

              const reportedRev =
                typeof body.applied_rev === 'number' && Number.isFinite(body.applied_rev)
                  ? Math.floor(body.applied_rev)
                  : 0;

              // S52 revision fence: never allow a stale heartbeat/push to overwrite
              // daemon-owned mode/display/scene state while a newer desired_rev is pending.
              if (reportedRev >= desired.desired_rev) {
                state.applied_rev = Math.max(state.applied_rev, Math.min(reportedRev, desired.desired_rev));
                const mode = normalizeMode(body.mode);
                if (mode && desired.desired_rev === 0) state.mode = mode;

                const shading = normalizeShading(body.shading);
                if (shading && desired.desired_rev === 0) state.shading = shading;

                if (typeof body.show_grid === 'boolean' && desired.desired_rev === 0) {
                  state.show_grid = body.show_grid;
                }
                if (typeof body.active_scene === 'string' || body.active_scene === null) {
                  if (desired.desired_rev === 0) state.active_scene = body.active_scene;
                }
                if (typeof body.selected_node === 'string' || body.selected_node === null) {
                  state.selected_node = body.selected_node;
                  desired.selected_node = body.selected_node;
                }
              }
              if (Array.isArray(body.scene_tree)) {
                state.scene_tree = body.scene_tree as SceneNodeInfo[];
              }
              if (body.diagnostics && typeof body.diagnostics === 'object') {
                const d = asRecord(body.diagnostics);
                state.diagnostics = {
                  fps: typeof d.fps === 'number' ? d.fps : state.diagnostics.fps,
                  frame_time_ms:
                    typeof d.frame_time_ms === 'number'
                      ? d.frame_time_ms
                      : state.diagnostics.frame_time_ms,
                  draw_calls:
                    typeof d.draw_calls === 'number' ? d.draw_calls : state.diagnostics.draw_calls,
                  triangles:
                    typeof d.triangles === 'number' ? d.triangles : state.diagnostics.triangles,
                  geometries:
                    typeof d.geometries === 'number' ? d.geometries : state.diagnostics.geometries,
                  textures:
                    typeof d.textures === 'number' ? d.textures : state.diagnostics.textures,
                  error_count:
                    typeof d.error_count === 'number'
                      ? d.error_count
                      : state.diagnostics.error_count,
                  last_error:
                    typeof d.last_error === 'string' || d.last_error === null
                      ? d.last_error
                      : state.diagnostics.last_error,
                };
              }

              if (Array.isArray(body.logs)) {
                for (const rawEntry of body.logs) {
                  const rec = asRecord(rawEntry);
                  const level =
                    rec.level === 'error' || rec.level === 'warn' ? rec.level : 'log';
                  const message = typeof rec.message === 'string' ? rec.message : '';
                  if (!message) continue;
                  const entry: BridgeLogEntry = {
                    level,
                    message,
                    ts: typeof rec.ts === 'number' ? rec.ts : Date.now(),
                  };
                  state.recent_logs.push(entry);
                  if (state.recent_logs.length > MAX_LOG_RING) {
                    state.recent_logs.shift();
                  }
                  const prefix =
                    level === 'error'
                      ? '[three:err]'
                      : level === 'warn'
                        ? '[three:warn]'
                        : '[three:log]';
                  process.stdout.write(`${prefix} ${message}\n`);
                }
              }

              sendJson(res, 200, {
                ok: true,
                desired: desired.desired_rev > 0 ? buildDesiredEnvelope() : undefined,
              });
            })
            .catch((err: unknown) => {
              sendJson(res, 400, {
                ok: false,
                error: err instanceof Error ? err.message : 'invalid push payload',
              });
            });
          return;
        }

        if (method === 'POST' && pathname === '/_summer_bridge/reply') {
          readJsonBody(req)
            .then((body) => {
              lastClientSeenAt = Date.now();
              const id = typeof body.id === 'number' ? body.id : 0;
              const pending = pendingRpcs.get(id);
              if (pending) {
                pendingRpcs.delete(id);
                clearTimeout(pending.timer);
                pending.resolve({
                  ok: Boolean(body.ok),
                  result: body.result,
                  error: typeof body.error === 'string' ? body.error : undefined,
                });
              }
              sendJson(res, 200, {
                ok: true,
                desired: desired.desired_rev > 0 ? buildDesiredEnvelope() : undefined,
              });
            })
            .catch((err: unknown) => {
              sendJson(res, 400, {
                ok: false,
                error: err instanceof Error ? err.message : 'invalid reply payload',
              });
            });
          return;
        }

        if (method === 'POST' && pathname === '/_summer_bridge/rpc') {
          readJsonBody(req)
            .then((body) => {
              const rpcMethod = typeof body.method === 'string' ? body.method : '';
              if (!rpcMethod) {
                sendJson(res, 400, { ok: false, error: 'missing rpc method' });
                return;
              }
              const params = asRecord(body.params);
              const isStatefulSetter = updateDesiredFromRpc(rpcMethod, params);

              if (isStatefulSetter && !isClientAlive()) {
                // Webview hasn't attached yet; desired state is cached and will be
                // applied automatically on initial browser poll (`hello=1`).
                sendJson(res, 200, {
                  ok: true,
                  result: {
                    queued: true,
                    mode: state.mode,
                    shading: state.shading,
                    show_grid: state.show_grid,
                    active_scene: state.active_scene,
                    selected_node: state.selected_node,
                  },
                });
                return;
              }

              if (buildError && !isClientAlive()) {
                sendJson(res, 200, {
                  ok: false,
                  error: `Vite build error: ${buildError}`,
                });
                return;
              }

              const rawTimeout =
                typeof params.timeout_ms === 'number' ? params.timeout_ms : DEFAULT_RPC_TIMEOUT_MS;
              // Held input and stepped frames run for as long as was asked.
              const timeoutMs = Math.max(500, Math.min(rawTimeout, 180_000));

              const id = enqueueCommand(rpcMethod, params);
              const timer = setTimeout(() => {
                if (pendingRpcs.delete(id)) {
                  sendJson(res, 200, {
                    ok: false,
                    error: `bridge rpc '${rpcMethod}' timed out after ${timeoutMs}ms`,
                  });
                }
              }, timeoutMs);

              pendingRpcs.set(id, {
                timer,
                resolve: (payload) => {
                  sendJson(res, 200, payload);
                },
              });
            })
            .catch((err: unknown) => {
              sendJson(res, 400, {
                ok: false,
                error: err instanceof Error ? err.message : 'invalid rpc payload',
              });
            });
          return;
        }

        sendJson(res, 404, { ok: false, error: `unknown bridge endpoint: ${pathname}` });
      });
    },
  };
}
