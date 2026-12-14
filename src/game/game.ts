import * as THREE from 'three';
import { AudioEngine } from './audio';
import { Boss } from './boss';
import { Fx } from './fx';
import { Input, type InputSnapshot } from './input';
import { Player } from './player';
import { ZoneManager } from './telegraph';
import { UI, type HudSnapshot } from './ui';
import { baseStats, type CombatApi, type PlayerStats, type TrialModifier } from './types';
import { rollModifier, rollUpgrades, type Upgrade } from './upgrades';
import { clamp, lerp, roman } from './util';

export type GameState = 'title' | 'fighting' | 'dying' | 'cleared' | 'upgrading';

interface GameTimer {
  at: number;
  fn: () => void;
}

interface Marker {
  kind: 'sever' | 'bind';
  duration: number;
  elapsed: number;
  radius: number;
}

const ARENA_RADIUS = 14.4;
const BOSS_BASE_HP = 4200;
const HP_GROWTH = 1.42;

export class Game implements CombatApi {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly fx: Fx;
  readonly ui: UI;
  readonly audio: AudioEngine;
  readonly zones: ZoneManager;
  readonly player: Player;
  readonly boss: Boss;
  readonly input: Input;

  stats: PlayerStats;
  runStats: PlayerStats;
  pace = 1;
  fightTime = 0;
  arenaRadius = ARENA_RADIUS;

  state: GameState = 'title';
  tier = 1;
  modifier: TrialModifier | null = null;
  targetSelected = false;

  private time = 0;
  private paused = false;
  private shake = 0;
  private slowTimer = 0;
  private slowScale = 1;

  private damageDealtMult = 1;
  private damageTakenMult = 1;
  private bossHpMult = 1;

  private timers: GameTimer[] = [];
  private marker: Marker | null = null;

  private deathTimer = 0;
  private deathShown = false;
  private clearTimer = 0;
  private clearShown = false;
  private pendingUpgrades: Upgrade[] = [];

  private hintText = '';
  private hintUntil = 0;

  private readonly markerRing: THREE.Mesh;
  private readonly markerMat: THREE.MeshBasicMaterial;
  private readonly reticle: THREE.Group;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly targetSphere = new THREE.Sphere();

  private readonly camBase = new THREE.Vector3(0, 8, 18);
  private readonly camFocus = new THREE.Vector3(0, 2.6, 0);
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredFocus = new THREE.Vector3();
  private readonly shakeOffset = new THREE.Vector3();
  private orbitAngle = 0.65;
  private cameraYaw = 0;
  private cameraPitch = 0.75;
  private cameraDistance = 23.6;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;

    this.fx = new Fx(scene, camera, renderer.domElement);
    this.zones = new ZoneManager(scene);
    this.player = new Player(scene);
    this.boss = new Boss(scene);
    this.audio = new AudioEngine();
    this.input = new Input(renderer.domElement);

    this.runStats = baseStats();
    this.stats = { ...this.runStats };

    this.ui = new UI({
      onStart: () => this.startRun(),
      onRetry: () => this.retry(),
      onContinue: () => this.openUpgrades(),
      onAction: (action) => {
        if (this.state === 'fighting' && !this.paused) this.input.queueAction(action);
      },
    });

    this.input.onGesture(() => this.audio.start());

    const markerGeo = new THREE.RingGeometry(0.965, 1, 96);
    markerGeo.rotateX(-Math.PI / 2);
    this.markerMat = new THREE.MeshBasicMaterial({
      color: 0xff5a63,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.markerRing = new THREE.Mesh(markerGeo, this.markerMat);
    this.markerRing.name = 'MarkerRing';
    this.markerRing.position.y = 0.05;
    this.markerRing.visible = false;
    this.markerRing.renderOrder = 3;
    scene.add(this.markerRing);

    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0x8fe8ff,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.reticle = new THREE.Group();
    this.reticle.name = 'TargetReticle';
    const rGeo = new THREE.RingGeometry(2.45, 2.56, 64);
    rGeo.rotateX(-Math.PI / 2);
    const rMesh = new THREE.Mesh(rGeo, reticleMat);
    rMesh.position.y = 0.06;
    this.reticle.add(rMesh);
    const dotGeo = new THREE.CircleGeometry(0.14, 16);
    dotGeo.rotateX(-Math.PI / 2);
    const dot = new THREE.Mesh(dotGeo, reticleMat);
    dot.position.set(0, 0.06, 2.6);
    this.reticle.add(dot);
    this.reticle.visible = false;
    scene.add(this.reticle);

    this.camera.fov = 46;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(
      Math.sin(this.orbitAngle) * 24,
      13,
      Math.cos(this.orbitAngle) * 24,
    );
    this.camBase.copy(this.camera.position);
    this.camFocus.set(0, 2.4, 0);
    this.camera.lookAt(this.camFocus);

    this.ui.showTitle();
    this.ui.setTrial(1, null);
    this.audio.setIntensity(0.36);
  }

  // ------------------------------------------------------------------
  // Public flow
  // ------------------------------------------------------------------

  startRun(): void {
    if (this.state !== 'title') return;
    this.audio.start();
    this.ui.hideTitle();
    this.ui.setHudLive(true);
    this.runStats = baseStats();
    this.tier = 1;
    this.beginTier();
    this.startFight();
  }

  retry(): void {
    if (this.state !== 'dying') return;
    this.ui.hideDeath();
    this.ui.clearResultScreens();
    this.startFight();
  }

  private beginTier(): void {
    this.modifier = rollModifier(this.tier);
    this.stats = { ...this.runStats };
    this.damageDealtMult = 1;
    this.damageTakenMult = 0.82 * Math.pow(1.09, this.tier - 1);
    this.bossHpMult = 1;
    let paceBonus = 0;
    if (this.modifier?.id === 'overclock') {
      this.damageDealtMult = 1.15;
      this.damageTakenMult *= 1.15;
    } else if (this.modifier?.id === 'frenzy') {
      this.bossHpMult = 0.85;
      paceBonus = 0.1;
    } else if (this.modifier?.id === 'glass') {
      this.stats.maxHp = Math.max(50, this.stats.maxHp - 20);
      this.stats.moveMult += 0.12;
    }
    this.pace = 1 + 0.035 * (this.tier - 1) + paceBonus;
    this.zones.pace = this.pace;
    const bossHp = Math.round(BOSS_BASE_HP * Math.pow(HP_GROWTH, this.tier - 1) * this.bossHpMult);
    this.boss.configure(bossHp);
  }

  private startFight(): void {
    this.state = 'fighting';
    this.paused = false;
    this.fightTime = 0;
    this.deathTimer = 0;
    this.clearTimer = 0;
    this.deathShown = false;
    this.clearShown = false;
    this.shake = 0;
    this.slowTimer = 0;
    this.slowScale = 1;
    this.timers = [];
    this.marker = null;
    this.markerRing.visible = false;
    this.zones.clear();
    this.input.clear();
    this.targetSelected = false;
    this.cameraYaw = 0;
    this.cameraPitch = 0.75;
    this.cameraDistance = 23.6;

    this.player.reset();
    this.player.fullRestore(this.stats.maxHp, this.stats.dashMax, this.stats.potionMax);
    this.boss.reset();
    this.camFocus.set(lerp(this.player.position.x, this.boss.position.x, 0.2), 1.1,
      lerp(this.player.position.z, this.boss.position.z, 0.2));
    this.camBase.set(this.camFocus.x, 1.1 + Math.sin(this.cameraPitch) * this.cameraDistance,
      this.camFocus.z + Math.cos(this.cameraPitch) * this.cameraDistance);
    this.camera.position.copy(this.camBase);
    this.camera.lookAt(this.camFocus);
    this.camera.updateMatrixWorld();

    this.ui.clearResultScreens();
    this.ui.setHudLive(true);
    this.ui.setTrial(this.tier, this.modifier ? `${this.modifier.name} · ${this.modifier.cn}` : null);
    this.audio.setIntensity(1);

    const modLine = this.modifier ? `${this.modifier.cn} · ${this.modifier.desc}` : '孤影试炼';
    this.ui.banner(`TRIAL ${roman(this.tier)}`, modLine, 2.1);

    if (this.tier === 1) {
      this.hintText = '左键选中 / TAB 切换 · 右键旋转视角 · 1 攻击  2 爆发  3 闪避  4 极限技 · SHIFT+1 药水';
      this.hintUntil = this.time + 8;
    } else {
      this.hintUntil = 0;
    }
  }

  private openUpgrades(): void {
    if (this.state !== 'cleared') return;
    this.state = 'upgrading';
    this.ui.hideClear();
    this.pendingUpgrades = rollUpgrades(3);
    this.audio.setIntensity(0.42);
    this.ui.showUpgrades(this.pendingUpgrades, (index) => this.pickUpgrade(index));
  }

  private pickUpgrade(index: number): void {
    if (this.state !== 'upgrading') return;
    const upgrade = this.pendingUpgrades[index];
    if (!upgrade) return;
    upgrade.apply(this.runStats);
    this.pendingUpgrades = [];
    this.tier += 1;
    this.beginTier();
    this.startFight();
  }

  // ------------------------------------------------------------------
  // Frame
  // ------------------------------------------------------------------

  update(rawDt: number): void {
    const raw = clamp(rawDt, 0.0001, 0.05);
    this.time += raw;

    if (this.paused) {
      const input = this.input.sample();
      if (input.pause || input.deselect) this.togglePause();
      this.audio.update(raw);
      return;
    }

    const input = this.input.sample();
    if (this.state === 'fighting') this.updateCombatInput(input);
    if (input.muted) {
      const muted = this.audio.toggleMuted();
      this.ui.banner(muted ? 'MUTED' : 'SOUND ON', muted ? '静音' : '恢复声音', 0.9);
    }

    if (this.state === 'fighting' && input.pause) {
      this.togglePause();
      return;
    }

    this.audio.update(raw);

    let dt = raw;
    if (this.slowTimer > 0) {
      this.slowTimer -= raw;
      dt = raw * this.slowScale;
      if (this.slowTimer <= 0) {
        this.slowTimer = 0;
        this.slowScale = 1;
      }
    }

    switch (this.state) {
      case 'title':
        this.updateTitle(dt, input);
        break;
      case 'fighting':
        this.updateFight(dt, raw, input);
        break;
      case 'dying':
        this.updateDying(dt, raw, input);
        break;
      case 'cleared':
        this.updateCleared(dt, raw, input);
        break;
      case 'upgrading':
        this.updateUpgrading(dt, input);
        break;
    }

    this.updateCamera(raw);
    this.fx.update(dt);
    this.updateReticle();
    this.ui.update(this.snapshot());

    // Lightweight live state for editor/playtest inspection.
    this.player.group.userData.facing = this.player.facing;
    this.player.group.userData.cameraYaw = this.cameraYaw;
    this.player.group.userData.targetSelected = this.targetSelected;
    this.player.group.userData.dashReady = this.player.dashReady;
    this.player.group.userData.potions = this.player.potions;
    this.player.group.userData.skillCd = this.player.skillCd;
    this.player.group.userData.hp = Math.round(this.player.hp);
    this.player.group.userData.maxHp = Math.round(this.player.maxHp);
    this.player.group.userData.limit = Math.round(this.player.limit);
    this.player.group.userData.state = this.state;
    this.player.group.userData.paused = this.paused;
    this.player.group.userData.deathShown = this.deathShown;
    this.player.group.userData.deathTimer = Math.round(this.deathTimer * 100) / 100;
    this.boss.group.userData.hp = Math.round(this.boss.hp);
    this.boss.group.userData.maxHp = Math.round(this.boss.maxHp);
    this.boss.group.userData.phase = this.boss.phase;
    this.boss.group.userData.cast = this.boss.cast?.name ?? null;
    this.boss.group.userData.tier = this.tier;
  }

  private updateTitle(dt: number, input: InputSnapshot): void {
    this.boss.update(this, dt, false);
    this.player.update(this, input, dt, false);
    this.reticle.visible = false;
    this.markerRing.visible = false;
    this.audio.setIntensity(0.36);
    this.orbitAngle += dt * 0.07;
    if (input.anyPressed) this.startRun();
  }

  private updateFight(
    dt: number,
    _raw: number,
    input: InputSnapshot,
  ): void {
    this.fightTime += dt;
    this.processTimers();
    this.player.update(this, input, dt, true);
    this.boss.update(this, dt, true);
    this.zones.update(dt, this);
    this.updateMarker(dt);
    this.audio.setIntensity(this.boss.phase === 2 ? 1.26 : 1);

    if (!this.player.alive) {
      this.playerDied();
      return;
    }
    if (!this.boss.alive) {
      this.onBossDeath();
    }
  }

  private updateDying(
    dt: number,
    raw: number,
    input: InputSnapshot,
  ): void {
    this.player.update(this, input, dt, false);
    this.boss.update(this, dt, false);
    this.deathTimer += raw;
    this.audio.setIntensity(0.2);
    if (!this.deathShown && this.deathTimer > 0.95) {
      this.deathShown = true;
      this.ui.setHudLive(false);
      this.ui.showDeath({
        tier: this.tier,
        time: this.fightTime,
        bossPct: this.boss.hpRatio * 100,
      });
    } else if (this.deathTimer > 1.1 && input.retry) {
      this.retry();
    }
  }

  private updateCleared(
    dt: number,
    raw: number,
    input: InputSnapshot,
  ): void {
    this.player.update(this, input, dt, false);
    this.boss.update(this, dt, false);
    this.clearTimer += raw;
    this.audio.setIntensity(0.32);
    if (!this.clearShown && this.clearTimer > 1.5) {
      this.clearShown = true;
      this.ui.setHudLive(false);
      this.ui.showClear({
        tier: this.tier,
        time: this.fightTime,
        hp: this.player.hp,
        maxHp: this.player.maxHp,
      });
    } else if (this.clearShown && this.clearTimer > 5.2) {
      this.openUpgrades();
    }
  }

  private updateUpgrading(dt: number, input: InputSnapshot): void {
    this.boss.update(this, dt, false);
    this.player.update(this, input, dt, false);
    this.orbitAngle += dt * 0.045;
    this.markerRing.visible = false;
    this.audio.setIntensity(0.42);
  }

  private processTimers(): void {
    for (let i = this.timers.length - 1; i >= 0; i--) {
      if (this.timers[i].at <= this.fightTime) {
        const timer = this.timers[i];
        this.timers.splice(i, 1);
        timer.fn();
      }
    }
  }

  private togglePause(): void {
    if (this.state !== 'fighting') return;
    this.paused = !this.paused;
    if (this.paused) this.input.clear();
    this.ui.showPause(this.paused);
    this.audio.setIntensity(this.paused ? 0.2 : this.boss.phase === 2 ? 1.26 : 1);
  }

  playerDied(): void {
    if (this.state !== 'fighting') return;
    this.state = 'dying';
    this.targetSelected = false;
    this.deathTimer = 0;
    this.deathShown = false;
    this.marker = null;
    this.markerRing.visible = false;
    this.zones.clear();
    this.slowmo(0.32, 0.9);
    this.ui.setHudLive(false);
    this.ui.flash('hit');
  }

  private onBossDeath(): void {
    if (this.state !== 'fighting') return;
    this.state = 'cleared';
    this.targetSelected = false;
    this.clearTimer = 0;
    this.clearShown = false;
    this.marker = null;
    this.markerRing.visible = false;
    this.zones.clear();
    this.slowmo(0.45, 0.4);
    this.ui.flash('big');
    this.audio.playSfx('clear');
    this.audio.setIntensity(0.32);
  }

  // ------------------------------------------------------------------
  // CombatApi
  // ------------------------------------------------------------------

  addShake(amount: number): void {
    this.shake = Math.min(2.4, this.shake + amount);
  }

  damageBoss(amount: number, kind: 'basic' | 'skill' | 'limit'): void {
    if (this.state !== 'fighting' || !this.boss.alive || this.boss.invulnerable) return;
    let dmg = amount * this.damageDealtMult;
    if (this.boss.hpRatio <= 0.3) dmg *= 1 + this.stats.executeBonus;
    const crit = kind !== 'limit' && Math.random() < 0.12;
    if (crit) dmg *= 1.6;
    this.boss.takeDamage(this, dmg);
    if (kind !== 'limit') {
      this.gainLimit(dmg * 0.045);
      if (this.stats.lifesteal > 0) this.healPlayer(dmg * this.stats.lifesteal);
    }
    const bx = this.boss.position.x + (Math.random() - 0.5) * 1.2;
    const bz = this.boss.position.z + (Math.random() - 0.5) * 1.2;
    this.fx.number(bx, 3.3, bz, `${Math.round(dmg)}`, crit ? 'crit' : 'out');
    this.audio.playSfx(crit ? 'crit' : 'hit');
    if (kind === 'limit') this.ui.flash('big');
  }

  damagePlayer(amount: number, _label: string): void {
    if (this.state !== 'fighting') return;
    const dealt = this.player.takeDamage(this, amount * this.damageTakenMult);
    if (dealt) this.ui.flash('hit');
  }

  gainLimit(amount: number): void {
    this.player.limit = clamp(
      this.player.limit + amount * this.stats.limitGainMult,
      0,
      100,
    );
  }

  healPlayer(amount: number): void {
    this.player.heal(this, amount);
  }

  toast(title: string, cn?: string, duration = 2): void {
    this.ui.banner(title, cn ?? '', duration);
  }

  schedule(delay: number, fn: () => void): void {
    this.timers.push({ at: this.fightTime + delay, fn });
  }

  startMark(kind: 'sever' | 'bind', duration: number): void {
    const scaled = duration / Math.max(0.8, this.pace);
    this.marker = {
      kind,
      duration: scaled,
      elapsed: 0,
      radius: kind === 'sever' ? 5.6 : 5.2,
    };
    this.markerMat.color.set(kind === 'sever' ? 0xff5a63 : 0x6fc0ff);
    this.markerRing.visible = true;
    this.audio.playSfx('mark');
  }

  slowmo(scale: number, duration: number): void {
    this.slowScale = clamp(scale, 0.05, 1);
    this.slowTimer = Math.max(this.slowTimer, duration);
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  private updateMarker(dt: number): void {
    const m = this.marker;
    if (!m) {
      this.markerRing.visible = false;
      return;
    }
    m.elapsed += dt;
    this.markerRing.visible = true;
    this.markerRing.position.set(this.boss.position.x, 0.05, this.boss.position.z);
    this.markerRing.scale.setScalar(m.radius);
    this.markerMat.opacity = 0.3 + Math.sin(this.time * 8) * 0.12;
    if (m.elapsed >= m.duration) {
      this.marker = null;
      this.markerRing.visible = false;
      const d = Math.hypot(
        this.player.position.x - this.boss.position.x,
        this.player.position.z - this.boss.position.z,
      );
      const safe = m.kind === 'sever' ? d >= m.radius : d <= m.radius;
      if (!safe) {
        this.damagePlayer(34, m.kind);
        this.audio.playSfx('hurt');
      } else {
        this.fx.shockwave(
          this.player.position.x,
          0,
          this.player.position.z,
          m.kind === 'sever' ? 0x6fc0ff : 0x6fc0ff,
          0.4,
          2,
          0.35,
        );
        this.audio.playSfx('select');
      }
    }
  }

  private updateCombatInput(input: InputSnapshot): void {
    this.cameraYaw -= input.cameraDx * 0.006;
    this.cameraPitch = clamp(this.cameraPitch + input.cameraDy * 0.005, 0.2, 1.34);
    this.cameraDistance = clamp(this.cameraDistance + input.zoom * 1.4, 8, 30);
    input.cameraFacing = this.cameraYaw + Math.PI;

    if (input.deselect) this.targetSelected = false;
    if (input.selectNext && this.boss.alive) this.targetSelected = true;
    if (input.selectAt) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.ndc.set(
          ((input.selectAt.x - rect.left) / rect.width) * 2 - 1,
          1 - ((input.selectAt.y - rect.top) / rect.height) * 2,
        );
        this.camera.updateMatrixWorld();
        this.raycaster.setFromCamera(this.ndc, this.camera);
        // Ignore decorative glow sprites and rings: they extend far beyond the
        // body and would make clicks on empty ground incorrectly select the boss.
        this.targetSphere.center.set(this.boss.position.x, 2.7, this.boss.position.z);
        this.targetSphere.radius = 2.0;
        this.targetSelected = this.boss.alive && this.raycaster.ray.intersectsSphere(this.targetSphere);
      }
    }
    if (input.basic && !this.targetSelected && this.boss.alive) this.targetSelected = true;
  }

  private updateReticle(): void {
    this.reticle.visible = this.state === 'fighting' && this.targetSelected && this.boss.alive;
    if (!this.reticle.visible) return;
    this.reticle.position.set(this.boss.position.x, 0, this.boss.position.z);
    this.reticle.rotation.y = this.time * 0.35;
  }

  private updateCamera(dt: number): void {
    this.shake = Math.max(0, this.shake - dt * 2.6);
    let lambda = 4.5;

    if (this.state === 'title' || this.state === 'upgrading') {
      const radius = this.state === 'title' ? 24 : 18;
      const height = this.state === 'title' ? 13 : 11;
      this.desiredFocus.set(0, 2.4, 0);
      this.desiredPos.set(
        Math.sin(this.orbitAngle) * radius,
        height,
        Math.cos(this.orbitAngle) * radius,
      );
      lambda = this.state === 'title' ? 2.4 : 1.8;
    } else if (this.state === 'dying') {
      this.desiredFocus.set(
        lerp(this.player.position.x, this.boss.position.x, 0.42),
        1.4,
        lerp(this.player.position.z, this.boss.position.z, 0.42),
      );
      this.desiredPos.set(
        this.desiredFocus.x,
        17,
        this.desiredFocus.z + 13,
      );
      lambda = 2.2;
    } else if (this.state === 'cleared') {
      this.desiredFocus.set(this.boss.position.x, 1.8, this.boss.position.z);
      this.desiredPos.set(this.boss.position.x, 13.5, this.boss.position.z + 10.5);
      lambda = 2;
    } else {
      // A small forward look-ahead keeps the boss and the player's telegraphs
      // in frame without forcing the camera to face the boss.
      this.desiredFocus.set(this.player.position.x + Math.sin(this.cameraYaw + Math.PI) * 1.7,
        1.1, this.player.position.z + Math.cos(this.cameraYaw + Math.PI) * 1.7);
      const horizontal = Math.cos(this.cameraPitch) * this.cameraDistance;
      this.desiredPos.set(
        this.desiredFocus.x + Math.sin(this.cameraYaw) * horizontal,
        this.desiredFocus.y + Math.sin(this.cameraPitch) * this.cameraDistance,
        this.desiredFocus.z + Math.cos(this.cameraYaw) * horizontal,
      );
      lambda = 12;
    }

    this.camFocus.lerp(this.desiredFocus, 1 - Math.exp(-lambda * dt));
    this.camBase.lerp(this.desiredPos, 1 - Math.exp(-lambda * dt));

    const s = this.shake;
    this.shakeOffset.set(
      (Math.random() - 0.5) * s * 0.5,
      (Math.random() - 0.5) * s * 0.3,
      (Math.random() - 0.5) * s * 0.5,
    );
    this.camera.position.copy(this.camBase).add(this.shakeOffset);
    this.camera.lookAt(
      this.camFocus.x + this.shakeOffset.x * 0.4,
      this.camFocus.y + this.shakeOffset.y * 0.4,
      this.camFocus.z + this.shakeOffset.z * 0.4,
    );
  }

  private worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const visible = v.z < 1 && v.z > -1;
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
      visible,
    };
  }

  private snapshot(): HudSnapshot {
    const m = this.marker;
    let markerX = 0;
    let markerY = 0;
    if (m) {
      const p = this.worldToScreen(
        this.player.position.x,
        2.35,
        this.player.position.z,
      );
      markerX = p.x;
      markerY = p.y;
    }
    const cast = this.boss.cast;
    return {
      hp: this.player.hp,
      maxHp: this.player.maxHp,
      limit: this.player.limit,
      potions: this.player.potions,
      potionMax: this.stats.potionMax,
      dashReady: this.player.dashReady,
      dashMax: this.stats.dashMax,
      dashRechargeRatio:
        this.player.dashReady >= this.stats.dashMax
          ? 0
          : this.player.dashRecharge / Math.max(0.001, this.player.dashRechargeTotal),
      skillCd: this.player.skillCd,
      skillCdMax: 9 * this.stats.skillCdMult,
      targetSelected: this.targetSelected,
      bossHp: this.boss.hp,
      bossMax: this.boss.maxHp,
      bossPhase: this.boss.phase,
      cast: cast
        ? {
            name: cast.name,
            cn: cast.cn,
            progress: cast.duration > 0 ? cast.elapsed / cast.duration : 0,
          }
        : null,
      tier: this.tier,
      modifier: this.modifier ? `${this.modifier.name} · ${this.modifier.cn}` : null,
      marker: m
        ? { kind: m.kind, progress: Math.min(1, m.elapsed / m.duration) }
        : null,
      markerX,
      markerY,
      hint: this.hintUntil > this.time ? this.hintText : null,
      muted: this.audio.isMuted,
    };
  }

  dispose(): void {
    this.input.dispose();
    this.ui.dispose();
    this.fx.dispose();
    this.zones.dispose();
    this.scene.remove(this.player.group);
    this.scene.remove(this.boss.group);
    this.scene.remove(this.markerRing);
    this.scene.remove(this.reticle);
    (this.markerRing.material as THREE.Material).dispose();
    this.markerRing.geometry.dispose();
    this.reticle.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (obj.material instanceof THREE.Material) obj.material.dispose();
      }
    });
  }
}
