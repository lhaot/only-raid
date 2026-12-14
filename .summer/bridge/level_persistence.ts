import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface HistoryCommitRecord {
  seq: number;
  scene_path: string;
  label: string;
  before_sha: string;
  after_sha: string;
  before_b64: string;
  after_b64: string;
  before_selected?: string;
  after_selected?: string;
  merge_key?: string;
}

export interface PersistLevelResult {
  ok: boolean;
  saved: boolean;
  scene_path?: string;
  history_commit?: HistoryCommitRecord;
  error?: string;
}

interface SelfWrittenLevelEntry {
  sha: string | null;
  expiresAt: number;
}

const MAX_HISTORY_QUEUE = 32;

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function toRelPath(root: string, absFile: string): string {
  return path.relative(root, absFile).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function normalizeRelLevel(relPath: string): string {
  return relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
}

export function normalizeSha(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveSafeLevelPath(
  root: string,
  rawScenePath: string,
): { abs: string; rel: string } | null {
  const cleaned = normalizeRelLevel(rawScenePath);
  if (!cleaned || !cleaned.toLowerCase().endsWith('.level.json')) return null;
  if (cleaned.split('/').some((seg) => seg === '..' || seg === '.' || seg.length === 0)) {
    return null;
  }
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(rootAbs, cleaned);
  if (!targetAbs.startsWith(`${rootAbs}${path.sep}`)) return null;
  return { abs: targetAbs, rel: toRelPath(rootAbs, targetAbs) };
}

function roundVec3(arr: unknown): [number, number, number] | null {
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
}

function levelEditLabel(body: Record<string, unknown>, op: string, targetName: string): string {
  const custom = typeof body.undo_label === 'string' ? body.undo_label.trim() : '';
  if (custom) return custom;
  const name = targetName || 'Object';
  if (op === 'remove_node') return `Delete ${name}`;
  if (op === 'set_transform') {
    const tool = typeof body.tool_mode === 'string' ? body.tool_mode.trim().toLowerCase() : '';
    if (tool === 'rotate') return `Rotate ${name}`;
    if (tool === 'scale') return `Scale ${name}`;
    return `Move ${name}`;
  }
  const prop = typeof body.property === 'string' ? body.property.trim() : '';
  if (prop === 'visible') return 'Toggle Visibility';
  if (prop === 'position') return `Move ${name}`;
  if (prop === 'rotation' || prop === 'rotation_degrees') return `Rotate ${name}`;
  if (prop === 'scale') return `Scale ${name}`;
  if (prop === 'light_energy' || prop === 'intensity') return 'Set Light Energy';
  if (prop === 'color') return 'Set Light Color';
  const pretty = prop.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return pretty ? `Set ${pretty}` : 'Edit Scene';
}

export interface LevelPersistenceController {
  historyCommits: HistoryCommitRecord[];
  armSelfWrittenLevel(relPath: string, sha?: string | null, ttlMs?: number): void;
  disarmSelfWrittenLevel(relPath: string, sha?: string | null): void;
  isRecentSelfWrite(root: string, relPath: string): boolean;
  persistLevelEdit(
    root: string,
    body: Record<string, unknown>,
    fallbackScene: string | null,
    isPlayMode: boolean,
  ): PersistLevelResult;
}

export function createLevelPersistence(): LevelPersistenceController {
  const selfWrittenLevels = new Map<string, SelfWrittenLevelEntry>();
  let nextHistorySeq = 1;
  const historyCommits: HistoryCommitRecord[] = [];

  const armSelfWrittenLevel = (relPath: string, sha?: string | null, ttlMs = 2500): void => {
    const clean = normalizeRelLevel(relPath);
    if (!clean) return;
    selfWrittenLevels.set(clean, {
      sha: normalizeSha(sha),
      expiresAt: Date.now() + ttlMs,
    });
  };

  const disarmSelfWrittenLevel = (relPath: string, sha?: string | null): void => {
    const clean = normalizeRelLevel(relPath);
    if (!clean) return;
    const expected = normalizeSha(sha);
    if (!expected) {
      selfWrittenLevels.delete(clean);
      return;
    }
    const existing = selfWrittenLevels.get(clean);
    if (existing && existing.sha === expected) {
      selfWrittenLevels.delete(clean);
    }
  };

  const isRecentSelfWrite = (root: string, relPath: string): boolean => {
    const clean = normalizeRelLevel(relPath);
    const entry = selfWrittenLevels.get(clean);
    if (entry === undefined) return false;
    if (Date.now() > entry.expiresAt) {
      selfWrittenLevels.delete(clean);
      return false;
    }
    if (entry.sha !== null) {
      const resolved = resolveSafeLevelPath(root, clean);
      if (!resolved) {
        selfWrittenLevels.delete(clean);
        return false;
      }
      try {
        const diskBytes = fs.readFileSync(resolved.abs);
        const diskSha = crypto.createHash('sha256').update(diskBytes).digest('hex');
        if (diskSha === entry.sha) {
          return true;
        }
        // Disk changed to different bytes (external write); drop the stale claim.
        selfWrittenLevels.delete(clean);
        return false;
      } catch {
        selfWrittenLevels.delete(clean);
        return false;
      }
    }
    return true;
  };

  const persistLevelEdit = (
    root: string,
    body: Record<string, unknown>,
    fallbackScene: string | null,
    isPlayMode: boolean,
  ): PersistLevelResult => {
    if (isPlayMode) {
      return {
        ok: false,
        saved: false,
        error: 'Stop Play mode before saving level edits.',
      };
    }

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

    const beforeBytes = fs.readFileSync(resolved.abs);
    const beforeSha = crypto.createHash('sha256').update(beforeBytes).digest('hex');
    let manifest: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(beforeBytes.toString('utf8'));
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
        if (
          (prop === 'light_energy' || prop === 'intensity') &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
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

    const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
    const afterBytes = Buffer.from(serialized, 'utf8');
    const afterSha = crypto.createHash('sha256').update(afterBytes).digest('hex');
    if (afterSha === beforeSha) {
      return { ok: true, saved: false, scene_path: resolved.rel };
    }

    armSelfWrittenLevel(resolved.rel, afterSha);
    const tmpPath = `${resolved.abs}.summer-tmp`;
    fs.writeFileSync(tmpPath, afterBytes);
    fs.renameSync(tmpPath, resolved.abs);

    let commit: HistoryCommitRecord | undefined;
    if (beforeBytes.length <= 5_000_000) {
      const beforeSelected =
        typeof body.before_selected === 'string' && body.before_selected.trim().length > 0
          ? body.before_selected.trim()
          : undefined;
      const afterSelected =
        typeof body.after_selected === 'string' && body.after_selected.trim().length > 0
          ? body.after_selected.trim()
          : undefined;
      const mergeKey =
        typeof body.merge_key === 'string' && body.merge_key.trim().length > 0
          ? body.merge_key.trim()
          : undefined;
      commit = {
        seq: nextHistorySeq++,
        scene_path: resolved.rel,
        label: levelEditLabel(body, op, nodeName || entityId),
        before_sha: beforeSha,
        after_sha: afterSha,
        before_b64: beforeBytes.toString('base64'),
        after_b64: afterBytes.toString('base64'),
        before_selected: beforeSelected,
        after_selected: afterSelected,
        merge_key: mergeKey,
      };
      historyCommits.push(commit);
      if (historyCommits.length > MAX_HISTORY_QUEUE) {
        historyCommits.splice(0, historyCommits.length - MAX_HISTORY_QUEUE);
      }
    }
    return { ok: true, saved: true, scene_path: resolved.rel, history_commit: commit };
  };

  return {
    historyCommits,
    armSelfWrittenLevel,
    disarmSelfWrittenLevel,
    isRecentSelfWrite,
    persistLevelEdit,
  };
}
