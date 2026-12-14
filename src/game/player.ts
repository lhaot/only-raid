import * as THREE from 'three';
import type { CombatApi, InputSnapshot } from './types';
import { clamp, damp } from './util';
import { makeFloorGlow } from './glow';

const ATTACK_INTERVAL = 0.34;
const ATTACK_REACH = 2.5;
const DASH_SPEED = 25;
const DASH_TIME = 0.17;
const DASH_IFRAMES = 0.3;
const PULSE_CD = 9;
const PULSE_RADIUS = 5.4;

export class Player {
  readonly group: THREE.Group;
  readonly position: THREE.Vector3;
  hp = 100;
  maxHp = 100;
  alive = true;

  facing = Math.PI;
  moving = false;

  limit = 0;
  potions = 2;
  potionCd = 0;

  iFrames = 0;
  dashReady = 2;
  dashRecharge = 0;
  dashRechargeTotal = 1;
  private dashTime = 0;
  private readonly dashDir = new THREE.Vector3(0, 0, -1);

  attackCd = 0;
  skillCd = 0;
  private combo = 0;
  private comboTimer = 0;
  private swingT = 0;
  private hitFlash = 0;
  private walkPhase = 0;

  private attackBuffer = 0;
  private readonly vel = new THREE.Vector3();

  private readonly body: THREE.Group;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly trimMat: THREE.MeshStandardMaterial;
  private readonly weaponPivot: THREE.Group;
  private readonly bladeMat: THREE.MeshStandardMaterial;
  private readonly slash: THREE.Mesh;
  private readonly slashMat: THREE.MeshBasicMaterial;
  private readonly groundRing: THREE.Mesh;
  private readonly groundMat: THREE.MeshBasicMaterial;
  private readonly playerGlow: THREE.Mesh;
  private readonly playerGlowMat: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = 'Player';
    this.position = this.group.position;

    this.groundMat = new THREE.MeshBasicMaterial({
      color: 0x9fe8ff,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const ringGeo = new THREE.RingGeometry(0.62, 0.72, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this.groundRing = new THREE.Mesh(ringGeo, this.groundMat);
    this.groundRing.position.y = 0.03;
    this.groundRing.renderOrder = 3;
    this.group.add(this.groundRing);

    this.playerGlow = makeFloorGlow(0x8fe8ff, 3.4, 0.2);
    this.playerGlow.position.y = 0.04;
    this.playerGlowMat = this.playerGlow.material as THREE.MeshBasicMaterial;
    this.group.add(this.playerGlow);

    this.body = new THREE.Group();
    this.body.name = 'PlayerBody';
    this.group.add(this.body);

    this.bodyMat = new THREE.MeshStandardMaterial({
      color: 0xd9d5cc,
      roughness: 0.52,
      metalness: 0.18,
      emissive: 0x0a1418,
      emissiveIntensity: 1,
    });
    this.trimMat = new THREE.MeshStandardMaterial({
      color: 0xbfefff,
      emissive: 0x6fd8ff,
      emissiveIntensity: 1.6,
      roughness: 0.25,
      metalness: 0.1,
    });

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.56, 6, 14), this.bodyMat);
    torso.position.y = 1.02;
    torso.castShadow = true;
    this.body.add(torso);

    const hips = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.24, 0.32, 10), this.bodyMat);
    hips.position.y = 0.55;
    hips.castShadow = true;
    this.body.add(hips);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 16), this.bodyMat);
    head.position.y = 1.58;
    head.castShadow = true;
    this.body.add(head);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.075, 0.08), this.trimMat);
    visor.position.set(0, 1.6, 0.19);
    this.body.add(visor);

    const sash = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.07, 0.2), this.trimMat);
    sash.position.set(0, 1.3, 0.04);
    sash.rotation.z = 0.12;
    this.body.add(sash);

    const shoulder = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.26), this.trimMat);
    shoulder.position.set(0, 1.36, -0.04);
    shoulder.scale.y = 0.8;
    this.body.add(shoulder);

    this.weaponPivot = new THREE.Group();
    this.weaponPivot.position.set(0.32, 0.98, 0.06);
    this.body.add(this.weaponPivot);

    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 0.35, 8),
      new THREE.MeshStandardMaterial({ color: 0x24262e, roughness: 0.5, metalness: 0.6 }),
    );
    handle.position.set(0, 0, 0.1);
    handle.rotation.x = Math.PI / 2;
    this.weaponPivot.add(handle);

    this.bladeMat = new THREE.MeshStandardMaterial({
      color: 0xdff8ff,
      emissive: 0x8fe6ff,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.3,
    });
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.11, 1.42), this.bladeMat);
    blade.position.set(0, 0, 0.98);
    blade.castShadow = true;
    this.weaponPivot.add(blade);

    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.07), this.trimMat);
    guard.position.set(0, 0, 0.27);
    this.weaponPivot.add(guard);

    const slashGeo = new THREE.RingGeometry(0.9, 3.25, 40, 1, -Math.PI / 2 - 0.92, 1.84);
    slashGeo.rotateX(-Math.PI / 2);
    this.slashMat = new THREE.MeshBasicMaterial({
      color: 0xbdf1ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.slash = new THREE.Mesh(slashGeo, this.slashMat);
    this.slash.position.y = 0.55;
    this.slash.renderOrder = 3;
    this.group.add(this.slash);

    scene.add(this.group);
    this.reset();
  }

  get hpRatio(): number {
    return this.hp / Math.max(1, this.maxHp);
  }

  reset(): void {
    this.hp = this.maxHp;
    this.alive = true;
    this.position.set(0, 0, 8.4);
    this.facing = Math.PI;
    this.vel.set(0, 0, 0);
    this.limit = 0;
    this.iFrames = 0;
    this.dashTime = 0;
    this.attackCd = 0;
    this.attackBuffer = 0;
    this.skillCd = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.swingT = 0;
    this.hitFlash = 0;
    this.potionCd = 0;
    this.group.visible = true;
    this.slashMat.opacity = 0;
    this.group.rotation.y = this.facing;
  }

  syncStats(maxHp: number, dashMax: number, potionMax: number): void {
    this.maxHp = maxHp;
    this.hp = Math.min(this.hp, maxHp);
    this.dashReady = Math.min(this.dashReady, dashMax);
    if (this.dashReady === 0) this.dashRecharge = 0;
    this.potions = Math.min(this.potions, potionMax);
  }

  fullRestore(maxHp: number, dashMax: number, potionMax: number): void {
    this.maxHp = maxHp;
    this.hp = maxHp;
    this.dashReady = dashMax;
    this.dashRecharge = 0;
    this.dashRechargeTotal = 1;
    this.potions = potionMax;
    this.potionCd = 0;
    this.limit = 0;
    this.iFrames = 0;
  }

  update(api: CombatApi, input: InputSnapshot, dt: number, hasControl: boolean): void {
    const stats = api.stats;
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    this.iFrames = Math.max(0, this.iFrames - dt);
    this.potionCd = Math.max(0, this.potionCd - dt);
    this.attackCd = Math.max(0, this.attackCd - dt);
    this.skillCd = Math.max(0, this.skillCd - dt);
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer <= 0) this.combo = 0;

    if (this.dashReady < stats.dashMax) {
      this.dashRecharge -= dt;
      if (this.dashRecharge <= 0) {
        this.dashReady++;
        this.dashRechargeTotal = stats.dashRecharge;
        this.dashRecharge = this.dashReady < stats.dashMax ? stats.dashRecharge : 0;
      }
    }

    if (!this.alive) {
      this.updateVisuals(api, dt, false);
      return;
    }

    if (hasControl && this.dashTime <= 0 && input.cameraDrag) {
      this.facing = input.cameraFacing;
    }
    const yaw = (input.cameraDrag ? input.cameraFacing : this.facing) - Math.PI;
    const moveX = hasControl ? input.moveX * Math.cos(yaw) + input.moveZ * Math.sin(yaw) : 0;
    const moveZ = hasControl ? -input.moveX * Math.sin(yaw) + input.moveZ * Math.cos(yaw) : 0;

    // Self-centred skills don't require a target, but face a selected target
    // when they actually fire. Targeted melee never fires into empty space.
    if (hasControl) {
      if (input.dash) this.tryDash(api, moveX, moveZ);
      if (input.skill) this.tryPulse(api);
      if (input.limit) this.tryLimit(api);
      if (input.potion) this.tryPotion(api);
      if (input.basic) this.attackBuffer = 0.25;
      if (this.attackBuffer > 0 && this.attackCd <= 0 && this.dashTime <= 0) {
        this.attackBuffer = 0;
        this.attack(api);
      } else {
        this.attackBuffer = Math.max(0, this.attackBuffer - dt);
      }
    } else {
      this.attackBuffer = 0;
    }

    if (this.dashTime > 0) {
      this.dashTime -= dt;
      this.position.x += this.dashDir.x * DASH_SPEED * dt;
      this.position.z += this.dashDir.z * DASH_SPEED * dt;
      api.fx.trail(this.position.x, 0.6, this.position.z, 0x9fe8ff);
      this.moving = true;
      this.facing = Math.atan2(this.dashDir.x, this.dashDir.z);
    } else {
      const speed = 7.1 * stats.moveMult;
      const targetVx = moveX * speed;
      const targetVz = moveZ * speed;
      this.vel.x = damp(this.vel.x, targetVx, 20, dt);
      this.vel.z = damp(this.vel.z, targetVz, 20, dt);
      this.position.x += this.vel.x * dt;
      this.position.z += this.vel.z * dt;
      this.moving = Math.hypot(this.vel.x, this.vel.z) > 0.7;
    }

    this.constrain(api);
    this.updateVisuals(api, dt, true);
  }

  private tryDash(api: CombatApi, moveX: number, moveZ: number): void {
    if (this.dashReady <= 0 || this.dashTime > 0) return;
    let dx = 0;
    let dz = 0;
    if (moveX !== 0 || moveZ !== 0) {
      dx = moveX;
      dz = moveZ;
    } else {
      dx = Math.sin(this.facing);
      dz = Math.cos(this.facing);
    }
    const len = Math.hypot(dx, dz) || 1;
    this.dashDir.set(dx / len, 0, dz / len);
    this.dashTime = DASH_TIME;
    this.iFrames = Math.max(this.iFrames, DASH_IFRAMES);
    this.dashReady--;
    this.dashRechargeTotal = api.stats.dashRecharge;
    this.dashRecharge = api.stats.dashRecharge;
    api.audio.playSfx('dash');
    api.fx.burst(this.position.x, 0.5, this.position.z, 0x9fe8ff, 10, 3.4, {
      life: 0.4,
      gravity: 2,
    });
  }

  private attack(api: CombatApi): void {
    const boss = api.boss;
    if (!api.targetSelected || !boss.alive) {
      api.ui.hint('没有可攻击的目标', 1.2);
      return;
    }
    const dx = boss.position.x - this.position.x;
    const dz = boss.position.z - this.position.z;
    const dist = Math.hypot(dx, dz) - boss.radius;
    if (dist > ATTACK_REACH) {
      api.ui.hint('目标超出近战范围', 1.2);
      return;
    }
    if (boss.invulnerable) return;
    this.faceTarget(api);
    const angleTo = Math.atan2(dx, dz);
    const stats = api.stats;
    this.attackCd = ATTACK_INTERVAL / Math.max(0.4, stats.attackSpeed);
    this.swingT = 1;
    this.combo = (this.combo % 3) + 1;
    this.comboTimer = 1.15;
    const heavy = this.combo === 3;

    api.audio.playSfx('slash');
    if (heavy) {
      api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.6, 2.4, 0.22);
    }

    {
      const base = heavy ? 36 : 25;
      const variance = 0.92 + Math.random() * 0.16;
      const dealt = base * stats.basicMult * (heavy ? 1.15 : 1) * variance;
      api.damageBoss(dealt, 'basic');
      const hx = this.position.x + Math.sin(angleTo) * Math.min(dist + boss.radius, 3.4);
      const hz = this.position.z + Math.cos(angleTo) * Math.min(dist + boss.radius, 3.4);
      api.fx.burst(hx, 1.35, hz, heavy ? 0xffe6b8 : 0xbdf1ff, heavy ? 16 : 9, heavy ? 6 : 4, {
        gravity: 9,
        life: 0.45,
      });
      // Small forward lunge for weight.
      if (this.dashTime <= 0) {
        this.position.x += Math.sin(this.facing) * 0.14;
        this.position.z += Math.cos(this.facing) * 0.14;
      }
      api.addShake(heavy ? 0.28 : 0.11);
    }
  }

  private faceTarget(api: CombatApi): void {
    if (!api.targetSelected || !api.boss.alive) return;
    const dx = api.boss.position.x - this.position.x;
    const dz = api.boss.position.z - this.position.z;
    if (Math.hypot(dx, dz) > 0.001) this.facing = Math.atan2(dx, dz);
  }

  private tryPulse(api: CombatApi): void {
    if (this.skillCd > 0) return;
    this.faceTarget(api);
    this.skillCd = PULSE_CD * api.stats.skillCdMult;
    api.audio.playSfx('pulse');
    api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.4, PULSE_RADIUS, 0.4);
    api.fx.burst(this.position.x, 0.6, this.position.z, 0x9fe8ff, 34, 8, {
      life: 0.6,
      gravity: 3,
    });
    api.addShake(0.3);
    this.iFrames = Math.max(this.iFrames, api.stats.pulseIframes);

    const boss = api.boss;
    if (!boss.alive) return;
    const dist = Math.hypot(boss.position.x - this.position.x, boss.position.z - this.position.z);
    if (dist <= PULSE_RADIUS + boss.radius) {
      api.damageBoss(96 * api.stats.skillMult, 'skill');
    }
  }

  private tryLimit(api: CombatApi): void {
    if (this.limit < 100) return;
    this.faceTarget(api);
    this.limit = 0;
    this.iFrames = Math.max(this.iFrames, 0.85);
    api.audio.playSfx('boom');
    api.fx.shockwave(this.position.x, 0, this.position.z, 0xfff2d0, 0.5, 10, 0.75);
    api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.3, 7, 0.5);
    api.fx.burst(this.position.x, 1.0, this.position.z, 0xfff2d0, 80, 14, {
      life: 1.0,
      gravity: 2,
    });
    api.addShake(1.4);
    api.slowmo(0.35, 0.22);
    api.toast('LIMIT BREAK', '极限爆发');
    const boss = api.boss;
    if (boss.alive) {
      const dist = Math.hypot(boss.position.x - this.position.x, boss.position.z - this.position.z);
      if (dist <= 11 + boss.radius) {
        api.damageBoss(360 * api.stats.skillMult, 'limit');
      }
    }
  }

  private tryPotion(api: CombatApi): void {
    if (this.potions <= 0 || this.potionCd > 0 || this.hp >= this.maxHp) return;
    this.potions--;
    this.potionCd = 0.6;
    api.healPlayer(api.stats.potionHeal);
    api.audio.playSfx('potion');
    api.fx.burst(this.position.x, 1.1, this.position.z, 0xa8ffd6, 18, 3.2, {
      life: 0.7,
      gravity: -2,
    });
  }

  private constrain(api: CombatApi): void {
    const r = Math.hypot(this.position.x, this.position.z);
    const max = api.arenaRadius - 0.55;
    if (r > max) {
      this.position.x *= max / r;
      this.position.z *= max / r;
    }
    const boss = api.boss;
    if (boss.alive) {
      const dx = this.position.x - boss.position.x;
      const dz = this.position.z - boss.position.z;
      const dist = Math.hypot(dx, dz);
      const min = boss.radius + 0.5;
      if (dist < min && dist > 0.0001) {
        this.position.x = boss.position.x + (dx / dist) * min;
        this.position.z = boss.position.z + (dz / dist) * min;
      }
    }
  }

  takeDamage(api: CombatApi, amount: number): boolean {
    if (!this.alive || this.iFrames > 0) return false;
    const dealt = Math.max(1, amount * (1 - clamp(api.stats.guard, 0, 0.75)));
    this.hp -= dealt;
    this.hitFlash = 0.3;
    this.iFrames = Math.max(this.iFrames, 0.18);
    api.fx.number(this.position.x, 1.9, this.position.z, `-${Math.round(dealt)}`, 'in');
    api.addShake(0.55);
    api.audio.playSfx('hurt');
    api.gainLimit(6);
    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.die(api);
    }
    return true;
  }

  heal(api: CombatApi, amount: number): void {
    if (!this.alive) return;
    const before = this.hp;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    const healed = this.hp - before;
    if (healed > 0.5) {
      api.fx.number(this.position.x, 1.9, this.position.z, `+${Math.round(healed)}`, 'heal');
    }
  }

  private die(api: CombatApi): void {
    api.audio.playSfx('fail');
    api.addShake(1.2);
    api.playerDied();
    api.fx.burst(this.position.x, 1.0, this.position.z, 0x9fe8ff, 46, 6, {
      life: 1.1,
      gravity: 4,
    });
    this.slashMat.opacity = 0;
  }

  private updateVisuals(api: CombatApi, dt: number, alive: boolean): void {
    const bodyY = this.moving ? Math.abs(Math.sin(this.walkPhase)) * 0.055 : 0;
    this.body.position.y = damp(this.body.position.y, bodyY, 18, dt);
    this.walkPhase += dt * (this.moving ? 13 : 3);
    this.body.rotation.z = damp(
      this.body.rotation.z,
      this.moving ? Math.sin(this.walkPhase) * 0.035 : 0,
      12,
      dt,
    );

    this.group.rotation.y = this.facing;

    this.swingT = Math.max(0, this.swingT - dt / 0.2);
    const swing = 1 - this.swingT;
    const swingEase = 1 - Math.pow(1 - swing, 3);
    this.weaponPivot.rotation.y = -1.5 + swingEase * 2.6;
    this.weaponPivot.rotation.x = 0.25 - Math.sin(swingEase * Math.PI) * 0.5;
    this.slashMat.opacity = Math.sin(Math.min(1, swing) * Math.PI) * 0.5;
    this.slash.rotation.y = -0.25 + swingEase * 0.5;

    const flash = this.hitFlash / 0.3;
    this.bodyMat.emissive.setRGB(0.05 + flash * 0.5, 0.06 + flash * 0.05, 0.08);
    const aliveTint = alive ? 1 : 0.2;
    this.groundMat.opacity = 0.22 + Math.sin(api.fightTime * 2.4) * 0.05;
    this.playerGlowMat.opacity = alive ? 0.22 + Math.sin(api.fightTime * 2.2) * 0.05 : 0;
    this.bladeMat.emissiveIntensity = alive ? 2.2 : 0.3;
    this.trimMat.emissiveIntensity = aliveTint * (1.38 + Math.sin(api.fightTime * 2.4) * 0.18);
  }
}
