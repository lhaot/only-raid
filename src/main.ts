import * as THREE from 'three';
import { attachSummerBridge } from '@summer/bridge';
import { buildArena, disposeArena, type LevelManifest } from './game/arena';
import { Game } from './game/game';
import { mountEditor } from './game/editor';
import { mountJobEditor } from './game/jobEditor';
import { mountOnline } from './game/online';
import { animateStage, stage } from './game/stage';
import './game/combat.css';

const levelModules = import.meta.glob<LevelManifest>('../levels/*.level.json', {
  eager: true,
  import: 'default',
});

function resolveBundledLevel(scenePath: string): LevelManifest | null {
  const normalized = scenePath.replace(/^\.?\//, '');
  const exactKey = `../${normalized}`;
  if (levelModules[exactKey]) return levelModules[exactKey];
  for (const [key, mod] of Object.entries(levelModules)) {
    if (key.endsWith(`/${normalized}`) || key.endsWith(normalized)) {
      return mod;
    }
  }
  return Object.values(levelModules)[0] ?? null;
}

const mount = document.getElementById('app') ?? document.body;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(mount.clientWidth || window.innerWidth, mount.clientHeight || window.innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;
mount.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.name = 'WorldScene';

const camera = new THREE.PerspectiveCamera(
  46,
  (mount.clientWidth || window.innerWidth) / Math.max(1, mount.clientHeight || window.innerHeight),
  0.1,
  160,
);
camera.name = 'PlayCamera';

let activeScenePath = 'levels/main.level.json';
let worldGroup: THREE.Group | null = null;
let game: Game | null = null;

function applyLevel(manifest: LevelManifest): void {
  if (worldGroup) {
    disposeArena(worldGroup, scene);
    worldGroup = null;
  }
  worldGroup = buildArena(manifest, scene);
}

async function fetchLevel(scenePath: string, bypassCache: boolean): Promise<LevelManifest> {
  const cleanRel = scenePath.replace(/^\.?\//, '');
  const sep = cleanRel.includes('?') ? '&' : '?';
  const url = bypassCache ? `./${cleanRel}${sep}t=${Date.now()}` : `./${cleanRel}`;
  const resp = await fetch(url, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`failed to load level '${scenePath}' (HTTP ${resp.status})`);
  }
  return (await resp.json()) as LevelManifest;
}

const initialLevel = resolveBundledLevel(activeScenePath);
if (!initialLevel) {
  throw new Error('no level manifest found for levels/main.level.json');
}
applyLevel(initialLevel);

game = new Game(scene, camera, renderer);
const disposeJobEditor = mountJobEditor(game);
const online = mountOnline(game);
let customWorld: THREE.Group | null = null;
const editor = mountEditor(game, raid => {
  const entering = !customWorld;
  if (customWorld) disposeArena(customWorld, scene);
  customWorld = raid ? stage(raid) : null;
  if (customWorld) scene.add(customWorld);
  worldGroup?.children.forEach(child => {
    if (!child.userData.__summerEntityRoot) return;
    if (raid && entering) child.userData.previousVisible = child.visible;
    child.visible = raid ? false : child.userData.previousVisible;
  });
});

// Dev-only convenience for automated screenshots: ?autostart=1 skips the title.
if (new URLSearchParams(window.location.search).get('autostart') === '1') {
  window.setTimeout(() => game?.startRun(), 150);
}

const controlsAdapter = {
  target: new THREE.Vector3(0, 0.9, 0),
  update(): void {
    // Camera is driven by the game each frame.
  },
};

const bridge = attachSummerBridge({
  scene,
  camera,
  renderer,
  controls: controlsAdapter,
  activeScene: activeScenePath,
  getState: () => ({
    level_name: initialLevel.name,
    room: online.state,
    game_state: document.querySelector('.job-editor[open]') ? 'job_editor' : game?.editing ? 'editor' : game?.state ?? 'title',
    custom_raid: game?.raid?.name ?? null,
    arena_width: game?.raid?.width,
    mechanic: game?.zones.cue,
    target_index:game?.targetIndex,
    echo_hp:game?.battle.echo.hp,
    ally_hp:game?.battle.hp,
    threats:game?.battle.threat.map((table,index)=>({target:game?.battle.leader(index),scores:table.scores,forced:table.forced})),
    raid_casts: game?.boss.casts.map(cast=>[cast.cn,cast.name]),
    receiver: game?.zones.receiver,
    vulnerability: game?.vulnerability,
    paused: game?.paused ?? false,
    job: game?.player.job,
    mp: game?.player.mana,
    max_mp: game?.player.profession.mana,
    player_cast: game?.player.cast ? { ...game.player.cast } : null,
    tier: game?.tier ?? 1,
    player_hp: game ? Math.round(game.player.hp) : 0,
    player_max_hp: game ? Math.round(game.player.maxHp) : 0,
    player_position: game
      ? [
          Math.round(game.player.position.x * 100) / 100,
          Math.round(game.player.position.z * 100) / 100,
        ]
      : null,
    target_selected: game?.targetSelected ?? false,
    pointer_lock_available: typeof renderer.domElement.requestPointerLock === 'function',
    pointer_locked: document.pointerLockElement === renderer.domElement,
    player_facing: game ? Math.round(game.player.facing * 1000) / 1000 : 0,
    dash_ready: game?.player.dashReady ?? 0,
    skill_cd: game ? Math.round(game.player.skillCd * 10) / 10 : 0,
    potions: game?.player.potions ?? 0,
    camera_position: camera.position.toArray().map((n) => Math.round(n * 100) / 100),
    boss_hp: game ? Math.round(game.boss.hp) : 0,
    boss_max_hp: game ? Math.round(game.boss.maxHp) : 0,
    boss_phase: game?.boss.phase ?? 1,
    boss_cast: game?.boss.cast?.name ?? null,
    zones_active: game?.zones.activeCount ?? 0,
    zones_visible: scene.children.filter(child => child.name.startsWith('Zone_') && child.visible).length,
    fight_time: game ? Math.round(game.fightTime * 10) / 10 : 0,
  }),
  setMode: (nextMode) => {
    if (nextMode !== 'play') {
      game?.input.clear();
    }
  },
  loadScene: async (scenePath: string) => {
    activeScenePath = scenePath;
    const manifest = await fetchLevel(scenePath, true);
    applyLevel(manifest);
    bridge.refreshSceneTree();
  },
});

const handleResize = (): void => {
  const width = Math.max(1, mount.clientWidth || window.innerWidth);
  const height = Math.max(1, mount.clientHeight || window.innerHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
};
window.addEventListener('resize', handleResize);
let resizeObserver: ResizeObserver | null = null;
if (typeof ResizeObserver !== 'undefined') {
  resizeObserver = new ResizeObserver(handleResize);
  resizeObserver.observe(mount);
}

let lastFrameTs = performance.now();
let rafId = 0;
let disposed = false;
let firstFrameRendered = false;

function dismissSummerLoader(): void {
  const loader = document.getElementById('summer-loader');
  if (!loader) return;
  loader.classList.add('is-hidden');
  loader.setAttribute('aria-hidden', 'true');
  const remove = (): void => {
    if (loader.parentNode) loader.remove();
  };
  loader.addEventListener('transitionend', remove, { once: true });
  window.setTimeout(remove, 320);
}

function animate(now: number): void {
  if (disposed) return;
  rafId = requestAnimationFrame(animate);
  const rawDt = (now - lastFrameTs) / 1000;
  lastFrameTs = now;

  bridge.tick(rawDt, (dt) => {
    game?.update(dt);
    if (game?.raid && customWorld) animateStage(customWorld,game.fightTime,game.zones.receiver,game.boss.casts.some(cast=>cast.source === 1),game.battle,game.raid);
    editor.update();
  });

  if (!firstFrameRendered) {
    firstFrameRendered = true;
    dismissSummerLoader();
  }
}
rafId = requestAnimationFrame(animate);

if (import.meta.hot) {
  import.meta.hot.on('summer:level-updated', (payload?: { paths?: string[] }) => {
    const paths = Array.isArray(payload?.paths) ? payload.paths : [];
    const target = paths.find((p) => p === activeScenePath) ?? paths[0] ?? activeScenePath;
    activeScenePath = target;
    void fetchLevel(target, true)
      .then((manifest) => {
        applyLevel(manifest);
        bridge.refreshSceneTree();
        console.log(`[only-raid] reloaded level ${target}`);
      })
      .catch((err: unknown) => {
        console.error('[only-raid] hot level reload failed:', err);
      });
  });

  import.meta.hot.on('summer:asset-updated', (payload?: { paths?: string[] }) => {
    THREE.Cache.clear();
    const paths = Array.isArray(payload?.paths) ? payload.paths : [];
    console.log(`[only-raid] hot asset update (${paths.join(', ')})`);
  });

  import.meta.hot.dispose(() => {
    disposed = true;
    cancelAnimationFrame(rafId);
    bridge.dispose();
    resizeObserver?.disconnect();
    window.removeEventListener('resize', handleResize);
    online.dispose();
    editor.dispose();
    disposeJobEditor();
    if (customWorld) disposeArena(customWorld, scene);
    game?.dispose();
    if (worldGroup) disposeArena(worldGroup, scene);
    renderer.dispose();
    renderer.domElement.remove();
  });
}

console.log('[only-raid] arena ready');
