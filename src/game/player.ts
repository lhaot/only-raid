import { constrain } from './raid';
import * as THREE from 'three';
import type { CombatApi, InputSnapshot } from './types';
import { clamp, damp } from './util';
import { makeFloorGlow } from './glow';
import { jobs, targeted, type Job, type OffensiveAction } from './jobs';

const DASH_TIME = 0.17;

export class Player {
  job: Job = 'blade';
  cast: { action: OffensiveAction; elapsed: number; duration: number } | null = null;

  get abilities() { return jobs[this.job].actions; }
  get profession() { return jobs[this.job]; }
  mana = 100;
  limitCd = 0;

  rangeTo(api: CombatApi) {
    const enemy = api.enemy ?? api.boss;
    return Math.max(0, this.position.distanceTo(enemy.position) - enemy.radius);
  }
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
  private readonly focus = new THREE.Group();
  private readonly shield = new THREE.Group();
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
    this.shield.position.set(-0.49,1,0.36);
    this.shield.add(new THREE.Mesh(new THREE.CylinderGeometry(0.58,0.58,0.13,8).rotateX(Math.PI/2),new THREE.MeshStandardMaterial({color:0x385494,metalness:0.6,roughness:0.3})),new THREE.Mesh(new THREE.TorusGeometry(0.54,0.045,6,8),this.trimMat));
    this.body.add(this.shield);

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

    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.19), this.bladeMat);
    star.scale.y = 1.6;
    this.focus.add(star);
    for (const tilt of [-0.6, 0.6]) {
      const halo = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.015, 6, 36), this.trimMat);
      halo.rotation.x = tilt;
      this.focus.add(halo);
    }
    this.focus.position.set(0.68, 1.4, 0.2);
    this.body.add(this.focus);
    this.focus.visible = false;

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
    this.mana = this.profession.mana;
    this.limitCd = 0;
    this.cast = null;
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
    this.limitCd = Math.max(0,this.limitCd-dt);
    if (this.alive && hasControl) this.mana = Math.min(this.profession.mana,this.mana+this.profession.regen*dt);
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

    if (hasControl) {
      if (input.dash) this.tryDash(api, moveX, moveZ);
      if (input.potion) this.tryPotion(api);
      const moving = moveX !== 0 || moveZ !== 0;
      if (this.cast) {
        const { action } = this.cast;
        const error = this.castError(api, action, moving);
        if (error || this.dashTime > 0) {
          this.cast = null;
          api.ui.hint(`施法中断 · ${error || '闪避'}`, 0.9);
        } else {
          this.cast.elapsed += dt;
          if (this.cast.elapsed >= this.cast.duration) {
            this.cast = null;
            this.resolve(api, action);
          }
        }
      } else if (this.dashTime <= 0) {
        if (input.basic) this.attackBuffer = 0.25;
        if (input.limit) this.begin(api, 'limit', moving);
        else if (input.skill) this.begin(api, 'pulse', moving);
        else if (this.attackBuffer > 0 && this.attackCd <= 0) {
          this.attackBuffer = 0;
          this.begin(api, 'basic', moving);
        }
      }
      this.attackBuffer = Math.max(0, this.attackBuffer - dt);
    } else {
      this.cast = null;
      this.attackBuffer = 0;
    }

    if (this.dashTime > 0) {
      const distance = this.profession.dashDistance * Math.min(dt,this.dashTime) / DASH_TIME;
      this.dashTime -= dt;
      this.position.x += this.dashDir.x * distance;
      this.position.z += this.dashDir.z * distance;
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
    this.iFrames = Math.max(this.iFrames, this.profession.immunity);
    this.dashReady--;
    this.dashRechargeTotal = api.stats.dashRecharge;
    this.dashRecharge = api.stats.dashRecharge;
    api.audio.playSfx('dash');
    api.fx.burst(this.position.x, 0.5, this.position.z, 0x9fe8ff, 10, 3.4, {
      life: 0.4,
      gravity: 2,
    });
  }

  private castError(api: CombatApi, action: OffensiveAction, moving: boolean) {
    const ability = this.abilities[action];
    if (targeted(ability)) {
      const enemy = api.enemy ?? api.boss;
      if (!api.targetSelected || !enemy.alive) return '没有可攻击的目标';
      if (enemy.invulnerable) return '目标无敌';
      if (this.rangeTo(api) > ability.range) return `目标超出范围 · ${ability.range} m`;
    }
    if (!ability.mobile && moving) return '需要静止施法';
    return '';
  }

  private begin(api: CombatApi, action: OffensiveAction, moving: boolean) {
    if (action === 'pulse' && this.skillCd > 0) return api.ui.hint('技能冷却中', 0.7);
    if (action === 'limit' && this.limitCd > 0) return api.ui.hint('极限技冷却中', 0.7);
    if (action === 'limit' && this.limit < 100) return api.ui.hint('极限值不足', 0.7);
    if (this.mana < this.abilities[action].cost) return api.ui.hint('魔法不足', 0.8);
    const error = this.castError(api, action, moving);
    if (error) return api.ui.hint(error, 1);
    const ability = this.abilities[action];
    if (!ability.cast) return this.resolve(api, action);
    this.faceTarget(api);
    this.cast = { action, elapsed: 0, duration: ability.cast / (action === 'basic' ? api.stats.attackSpeed : 1) };
    api.audio.playSfx('cast');
    api.fx.shockwave(this.position.x, 0, this.position.z, 0x83eaff, 1.6, 0.4, this.cast.duration);
  }

  private resolve(api: CombatApi, action: OffensiveAction) {
    this.faceTarget(api);
    const ability = this.abilities[action];
    const { effect, duration, cooldown } = ability;
    this.mana = Math.max(0,this.mana-ability.cost);
    if (action==='basic') this.attackCd = cooldown / api.stats.attackSpeed;
    else if (action==='pulse') {
      this.skillCd = cooldown * api.stats.skillCdMult;
      this.iFrames = Math.max(this.iFrames,api.stats.pulseIframes);
    } else {
      this.limit = 0;
      this.limitCd = cooldown;
      if (targeted(ability) || effect==='burst') this.iFrames = Math.max(this.iFrames,0.85);
      api.toast('LIMIT BREAK',ability.name);
    }
    const power = ability.power * this.profession.attack / 100 * (action==='basic' ? api.stats.basicMult : api.stats.skillMult);
    const kind = action==='pulse' ? 'skill' : action;
    if (effect==='strike') this.attack(api,power,kind);
    else if (effect==='burst') {
      if (action==='limit') this.limitFx(api);
      else this.pulseFx(api,ability.range);
      if (this.rangeTo(api)<=ability.range) api.damageBoss(power,kind);
    } else if (effect==='bolt') {
      const target = (api.enemy ?? api.boss).position;
      for (let index = 0; index < 32; index++) {
        const ratio = index / 32;
        api.fx.trail(this.position.x + (target.x - this.position.x) * ratio, 1.3 + ratio,
          this.position.z + (target.z - this.position.z) * ratio, 0x96dbff);
      }
      api.fx.burst(target.x, 2.4, target.z, 0xb2ddff, action === 'limit' ? 80 : 24, 6);
      api.fx.shockwave(target.x, 0, target.z, 0x98dfff, 0.4, action === 'limit' ? 9 : 3, 0.4);
      api.audio.playSfx(action === 'limit' ? 'boom' : 'pulse');
      api.damageBoss(power,kind);
    } else {
      const healing = effect==='heal' || effect==='revive';
      if (healing) api.healParty(power,effect==='revive');
      else if (effect==='guard') {
        api.battle.partyGuard = api.battle.partyDuration = duration;
        api.battle.partyReduction = ability.power/100;
      } else {
        api.battle.guard = api.battle.guardDuration = duration;
        api.battle.reduction = ability.power/100;
        for (const table of api.battle.threat) table.provoke(duration);
      }
      api.audio.playSfx(healing ? 'potion' : 'pulse');
      api.fx.shockwave(this.position.x,0,this.position.z,healing ? 0x58ffaf : 0x6cafff,0.4,14,0.7);
    }
  }

  private attack(api: CombatApi, power:number, kind:'basic'|'skill'|'limit'): void {
    const boss = api.enemy ?? api.boss;
    const dx = boss.position.x - this.position.x;
    const dz = boss.position.z - this.position.z;
    const dist = Math.hypot(dx, dz) - boss.radius;
    const angleTo = Math.atan2(dx, dz);
    this.swingT = 1;
    this.combo = (this.combo % 3) + 1;
    this.comboTimer = 1.15;
    const heavy = this.combo === 3;

    api.audio.playSfx('slash');
    if (heavy) {
      api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.6, 2.4, 0.22);
    }

    {
      const variance = 0.92 + Math.random() * 0.16;
      api.damageBoss(power * (heavy ? 1.656 : 1) * variance, kind);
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
    const enemy = api.enemy ?? api.boss;
    if (!api.targetSelected || !enemy.alive) return;
    const dx = enemy.position.x - this.position.x;
    const dz = enemy.position.z - this.position.z;
    if (Math.hypot(dx, dz) > 0.001) this.facing = Math.atan2(dx, dz);
  }

  private pulseFx(api: CombatApi, range:number): void {
    api.audio.playSfx('pulse');
    api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.4, range, 0.4);
    api.fx.burst(this.position.x, 0.6, this.position.z, 0x9fe8ff, 34, 8, {
      life: 0.6,
      gravity: 3,
    });
    api.addShake(0.3);
  }

  private limitFx(api: CombatApi): void {
    api.audio.playSfx('boom');
    api.fx.shockwave(this.position.x, 0, this.position.z, 0xfff2d0, 0.5, this.abilities.limit.range, 0.75);
    api.fx.shockwave(this.position.x, 0, this.position.z, 0x9fe8ff, 0.3, 7, 0.5);
    api.fx.burst(this.position.x, 1.0, this.position.z, 0xfff2d0, 80, 14, {
      life: 1.0,
      gravity: 2,
    });
    api.addShake(1.4);
    api.slowmo(0.35, 0.22);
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
    if (!api.raid && r > max) {
      this.position.x *= max / r;
      this.position.z *= max / r;
    }
    for (const boss of [api.boss,api.battle?.echo]) {
      if (!boss?.alive || boss.hp === 0) continue;
      const dx = this.position.x - boss.position.x;
      const dz = this.position.z - boss.position.z;
      const dist = Math.hypot(dx, dz);
      const min = boss.radius + 0.5;
      if (dist < min && dist > 0.0001) {
        this.position.x = boss.position.x + (dx / dist) * min;
        this.position.z = boss.position.z + (dz / dist) * min;
      }
    }
    if (api.raid) constrain(api.raid, this.position, 0.55);
  }

  takeDamage(api: CombatApi, amount: number): boolean {
    if (!this.alive || this.iFrames > 0) return false;
    const dealt = Math.max(1, amount * (1 - clamp(api.stats.guard, 0, 0.75)) * 100/(100+this.profession.defense));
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
    this.cast = null;
    api.audio.playSfx('fail');
    api.addShake(1.2);
    api.playerDied();
    api.fx.burst(this.position.x, 1.0, this.position.z, 0x9fe8ff, 46, 6, {
      life: 1.1,
      gravity: 4,
    });
    this.slashMat.opacity = 0;
  }

  onlineVisuals(api:CombatApi,dt:number,attack:boolean) {
    if(attack) this.swingT=1;
    this.walkPhase+=this.moving?dt*12:0;
    this.updateVisuals(api,dt,this.alive);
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

    const style = this.profession.style;
    this.shield.visible = style === 'tank';
    this.weaponPivot.visible = style === 'blade' || style === 'tank';
    this.focus.visible = !this.weaponPivot.visible;
    this.bladeMat.emissive.setHex(style === 'healer' ? 0x55ffab : 0x8fe6ff);
    if (this.focus.visible) {
      this.focus.rotation.y += dt * (this.cast ? 6 : 1.5);
      this.focus.position.y = 1.4 + Math.sin(this.walkPhase) * 0.06;
      this.focus.scale.setScalar(this.cast ? 1 + this.cast.elapsed / this.cast.duration * 0.6 : 1);
    }
    this.swingT = Math.max(0, this.swingT - dt / 0.2);
    const swing = 1 - this.swingT;
    const swingEase = 1 - Math.pow(1 - swing, 3);
    this.weaponPivot.rotation.y = -1.5 + swingEase * 2.6;
    this.weaponPivot.rotation.x = 0.25 - Math.sin(swingEase * Math.PI) * 0.5;
    if (this.cast) {
      this.weaponPivot.rotation.x = -1.2;
      this.weaponPivot.rotation.y = 0;
    }
    this.slashMat.opacity = Math.sin(Math.min(1, swing) * Math.PI) * 0.5;
    this.slash.rotation.y = -0.25 + swingEase * 0.5;

    const flash = this.hitFlash / 0.3;
    this.bodyMat.emissive.setRGB(0.05 + flash * 0.5, 0.06 + flash * 0.05, 0.08);
    const aliveTint = alive ? 1 : 0.2;
    this.groundMat.opacity = 0.22 + Math.sin(api.fightTime * 2.4) * 0.05;
    this.playerGlowMat.opacity = alive ? 0.22 + Math.sin(api.fightTime * 2.2) * 0.05 : 0;
    this.bladeMat.emissiveIntensity = this.cast ? 5 : alive ? 2.2 : 0.3;
    this.trimMat.emissiveIntensity = aliveTint * (1.38 + Math.sin(api.fightTime * 2.4) * 0.18);
  }
}
