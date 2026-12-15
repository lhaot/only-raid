import * as THREE from 'three';
import { constrain, drawSkill, sequence, zonesFor, type CastEvent, type Raid } from './raid';
import type { CombatApi } from './types';
import { buildMechanicQueue, type Mechanic } from './mechanics';
import { glowTexture, makeFloorGlow } from './glow';
import { dampAngle, randRange } from './util';

export interface BossCast {
  source?:number;
  name: string;
  cn: string;
  duration: number;
  elapsed: number;
}

interface Shard {
  mesh: THREE.Mesh;
  angle: number;
  radius: number;
  speed: number;
  height: number;
}

interface RingState {
  mesh: THREE.Mesh;
  axis: THREE.Vector3;
  speed: number;
}

const PHASE1_GLOW = 0xffa94d;
const PHASE1_EDGE = 0xffd2a1;
const PHASE2_GLOW = 0xff4d55;
const PHASE2_EDGE = 0xffb0a4;

export class Boss {
  readonly group: THREE.Group;
  readonly position: THREE.Vector3;
  readonly radius:number = 2.15;

  name = 'THE WARDEN';
  cn = '守望者';

  maxHp = 4200;
  hp = 4200;
  phase = 1;
  private pendingSkill = -1;
  private previousSkill = -1;
  alive = true;
  invulnerable = false;
  cast: BossCast | null = null;
  readonly casts: BossCast[] = [];
  private events: CastEvent[] = [];
  private stepTime = 0;

  private time = 0;
  private idleTimer = 1.8;
  private queue: Mechanic[] = [];
  private lastId = '';
  private phaseTransition = 0;
  private deathTimer = 0;
  private hitFlash = 0;
  private emberTimer = 0;

  private readonly coreGroup: THREE.Group;
  private readonly core: THREE.Mesh;
  private readonly innerCore: THREE.Mesh;
  private readonly coreMat: THREE.MeshStandardMaterial;
  private readonly innerMat: THREE.MeshStandardMaterial;
  private readonly haloMat: THREE.MeshStandardMaterial;
  private readonly edgeMat: THREE.LineBasicMaterial;
  private readonly rings: RingState[] = [];
  private readonly shards: Shard[] = [];
  private readonly groundRing: THREE.Mesh;
  private readonly groundMat: THREE.MeshBasicMaterial;
  private readonly floorGlow: THREE.Mesh;
  private readonly floorGlowMat: THREE.MeshBasicMaterial;
  private readonly coreSprite: THREE.Sprite;
  private readonly coreSpriteMat: THREE.SpriteMaterial;
  private readonly castHalo: THREE.Mesh;
  private readonly castHaloMat: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = 'Boss';
    this.position = this.group.position;

    this.coreGroup = new THREE.Group();
    this.coreGroup.position.y = 2.75;
    this.group.add(this.coreGroup);

    this.coreMat = new THREE.MeshStandardMaterial({
      color: 0x0d0a10,
      roughness: 0.34,
      metalness: 0.82,
      emissive: PHASE1_GLOW,
      emissiveIntensity: 0.045,
    });
    this.core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.45, 0), this.coreMat);
    this.core.castShadow = true;
    this.coreGroup.add(this.core);

    const edgeGeo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.47, 0));
    this.edgeMat = new THREE.LineBasicMaterial({
      color: PHASE1_EDGE,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const edges = new THREE.LineSegments(edgeGeo, this.edgeMat);
    this.coreGroup.add(edges);

    this.innerMat = new THREE.MeshStandardMaterial({
      color: 0x140b05,
      emissive: PHASE1_GLOW,
      emissiveIntensity: 1.9,
      roughness: 0.45,
      metalness: 0.2,
    });
    this.innerCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.72, 0), this.innerMat);
    this.innerCore.scale.setScalar(1.5);
    this.coreGroup.add(this.innerCore);

    this.haloMat = new THREE.MeshStandardMaterial({
      color: 0x1a0f06,
      emissive: PHASE1_GLOW,
      emissiveIntensity: 1.35,
      roughness: 0.3,
      metalness: 0.2,
    });
    const halo = new THREE.Mesh(new THREE.TorusGeometry(1.58, 0.018, 6, 96), this.haloMat);
    halo.rotation.x = Math.PI / 2;
    this.coreGroup.add(halo);

    const ringGeo = new THREE.TorusGeometry(1, 0.014, 6, 96);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x16120d,
        metalness: 0.85,
        roughness: 0.28,
        emissive: PHASE1_GLOW,
        emissiveIntensity: 0.03 + i * 0.02,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      const scale = 2.35 + i * 0.52;
      mesh.scale.setScalar(scale);
      mesh.rotation.x = Math.PI / 2 + (i - 1) * 0.55;
      mesh.rotation.z = i * 0.9;
      this.coreGroup.add(mesh);
      this.rings.push({
        mesh,
        axis: new THREE.Vector3(0.2 + i * 0.35, 1, 0.15 * i).normalize(),
        speed: 0.28 + i * 0.16,
      });
    }

    const shardGeo = new THREE.OctahedronGeometry(0.2, 0);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x120d09,
        emissive: PHASE1_GLOW,
        emissiveIntensity: 0.42,
        metalness: 0.55,
        roughness: 0.35,
      });
      const mesh = new THREE.Mesh(shardGeo, mat);
      mesh.castShadow = true;
      this.coreGroup.add(mesh);
      this.shards.push({
        mesh,
        angle: (i / 6) * Math.PI * 2,
        radius: 3.1 + (i % 3) * 0.36,
        speed: 0.35 + (i % 2) * 0.12,
        height: (i % 3 - 1) * 0.55,
      });
    }

    this.groundMat = new THREE.MeshBasicMaterial({
      color: PHASE1_GLOW,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const gGeo = new THREE.RingGeometry(2.2, 2.34, 64);
    gGeo.rotateX(-Math.PI / 2);
    this.groundRing = new THREE.Mesh(gGeo, this.groundMat);
    this.groundRing.position.y = 0.04;
    this.group.add(this.groundRing);

    this.floorGlow = makeFloorGlow(PHASE1_GLOW, 15, 0.15);
    this.floorGlow.position.y = 0.045;
    this.floorGlowMat = this.floorGlow.material as THREE.MeshBasicMaterial;
    this.group.add(this.floorGlow);

    this.coreSpriteMat = new THREE.SpriteMaterial({
      map: glowTexture(),
      color: PHASE1_GLOW,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.coreSprite = new THREE.Sprite(this.coreSpriteMat);
    this.coreSprite.scale.set(9, 9, 1);
    this.coreGroup.add(this.coreSprite);

    this.castHaloMat = new THREE.MeshBasicMaterial({
      color: 0xffc98a,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const hGeo = new THREE.RingGeometry(3.06, 3.16, 96);
    hGeo.rotateX(-Math.PI / 2);
    this.castHalo = new THREE.Mesh(hGeo, this.castHaloMat);
    this.castHalo.position.y = 0.05;
    this.group.add(this.castHalo);

    scene.add(this.group);
  }

  configure(maxHp: number): void {
    this.maxHp = maxHp;
    this.hp = maxHp;
  }

  reset(raid?: Raid | null): void {
    this.position.set(raid?.boss.x ?? 0, 0, raid?.boss.z ?? 0);
    this.cursor = 0;
    this.pendingSkill = this.previousSkill = -1;
    this.hp = this.maxHp;
    this.phase = 1;
    this.alive = true;
    this.invulnerable = false;
    this.cast = null;
    this.events = [];
    this.casts.length = 0;
    this.queue = [];
    this.lastId = '';
    this.phaseTransition = 0;
    this.deathTimer = 0;
    this.hitFlash = 0;
    this.idleTimer = raid ? 0 : 1.9;
    this.group.visible = true;
    this.coreGroup.scale.setScalar(1);
    this.coreGroup.visible = true;
    this.rings.forEach((r) => {
      r.mesh.scale.setScalar(1);
      r.mesh.visible = true;
    });
    this.shards.forEach((s) => s.mesh.scale.setScalar(1));
    this.castHalo.scale.setScalar(1);
    this.applyPhaseColors();
    this.castHaloMat.opacity = 0;
  }

  update(api: CombatApi, dt: number, active = true): void {
    this.time += dt;
    this.hitFlash = Math.max(0, this.hitFlash - dt);

    const speedBoost = this.phase === 2 ? 1.9 : 1;
    this.coreGroup.position.y = 2.75 + Math.sin(this.time * 0.85) * 0.16;
    this.core.rotation.y += dt * 0.35 * speedBoost;
    this.core.rotation.x = Math.sin(this.time * 0.4) * 0.16;
    this.innerCore.rotation.y -= dt * 0.9 * speedBoost;
    this.innerCore.rotation.z += dt * 0.5;
    this.innerCore.scale.setScalar(1.5 + Math.sin(this.time * 2.1) * 0.1);

    for (const ring of this.rings) {
      ring.mesh.rotateOnAxis(ring.axis, dt * ring.speed * speedBoost);
    }

    for (const shard of this.shards) {
      shard.angle += dt * shard.speed * speedBoost;
      const a = shard.angle;
      shard.mesh.position.set(
        Math.sin(a) * shard.radius,
        shard.height + Math.sin(this.time * 1.3 + a) * 0.22,
        Math.cos(a) * shard.radius,
      );
      shard.mesh.rotation.y = a * 2;
      shard.mesh.rotation.x = this.time * 0.7;
    }

    this.emberTimer -= dt;
    if (this.emberTimer <= 0 && this.alive && this.hp>0) {
      this.emberTimer = this.phase === 2 ? 0.07 : 0.14;
      const color = this.phase === 2 ? PHASE2_GLOW : PHASE1_GLOW;
      api.fx.burst(
        this.position.x + randRange(-1.2, 1.2),
        2.2 + randRange(-0.7, 1.1),
        this.position.z + randRange(-1.2, 1.2),
        color,
        1,
        0.55,
        { life: 1.5, gravity: -0.9, spread: 0.2, up: 1.4 },
      );
    }

    const pulse = 0.15 + Math.sin(this.time * (this.phase === 2 ? 5.2 : 2.4)) * 0.05;
    this.groundMat.opacity = this.alive ? pulse : 0;
    this.floorGlowMat.opacity = this.alive
      ? (this.phase === 2 ? 0.3 : 0.2) + Math.sin(this.time * (this.phase === 2 ? 4 : 1.8)) * 0.03
      : 0;
    this.coreSpriteMat.opacity = this.alive ? (this.phase === 2 ? 0.45 : 0.32) : 0;
    this.coreSprite.scale.setScalar(this.phase === 2 ? 10.5 : 9);

    const flash = this.hitFlash / 0.18;
    const baseGlow = this.phase === 2 ? 0.28 : 0.045;
    this.coreMat.emissiveIntensity = baseGlow + flash * 1.7;
    this.innerMat.emissiveIntensity = (this.phase === 2 ? 2.9 : 1.9) + flash * 2.2;
    this.edgeMat.opacity = 0.78 + Math.sin(this.time * 1.7) * 0.12 + flash * 0.4;

    if (!this.alive && !api.battle.echo.alive) {
      this.deathTimer += dt;
      const shrink = Math.max(0.001, 1 - this.deathTimer / 1.1);
      this.coreGroup.scale.setScalar(shrink);
      this.rings.forEach((r) => {
        r.mesh.scale.multiplyScalar(1 - dt * 0.9);
      });
      this.shards.forEach((s) => s.mesh.scale.setScalar(shrink));
      this.groundMat.opacity = Math.max(0, 0.22 * shrink);
      this.castHaloMat.opacity = 0;
      return;
    }

    // Face the player slowly while idle.
    const focus = api.aggro(0);
    const targetFacing = Math.atan2(
      focus.x - this.position.x,
      focus.z - this.position.z,
    );
    this.group.rotation.y = dampAngle(this.group.rotation.y, targetFacing, 2.2, dt);

    if (!active) {
      this.castHaloMat.opacity = this.casts.some(cast=>cast.source===0) ? 0.35 : 0;
      return;
    }

    if (api.raid) {
      if (this.pendingSkill >= 0 && this.idleTimer <= 0) this.advanceEvents(api,api.raid,dt);
      else this.runPhase(api, api.raid, dt);
      const progress = this.cast ? this.cast.elapsed/this.cast.duration : 0;
      this.castHaloMat.opacity = this.casts.some(cast=>cast.source === 0) ? 0.16 + progress*0.34 : 0;
      this.castHalo.scale.setScalar(1+progress*0.05);
      return;
    }
    if (this.phaseTransition > 0) {
      this.phaseTransition -= dt;
      if (Math.sin(this.phaseTransition * 20) > 0.7) {
        api.fx.burst(
          this.position.x + randRange(-2, 2),
          randRange(1.2, 4.2),
          this.position.z + randRange(-2, 2),
          PHASE2_GLOW,
          2,
          2.5,
          { life: 0.5 },
        );
      }
      this.castHaloMat.opacity = 0.3 + Math.sin(this.time * 14) * 0.15;
      if (this.phaseTransition <= 0) {
        this.invulnerable = false;
        this.queue = [];
        this.idleTimer = 1.0;
        this.castHaloMat.opacity = 0;
      }
      return;
    }

    // Casting.
    if (this.cast) {
      this.cast.elapsed += dt;
      const p = Math.min(1, this.cast.elapsed / this.cast.duration);
      this.castHaloMat.opacity = 0.16 + p * 0.34;
      this.castHalo.scale.setScalar(1 + p * 0.05);
      if (this.cast.elapsed >= this.cast.duration) {
        this.cast = null;
        this.castHaloMat.opacity = 0;
        this.castHalo.scale.setScalar(1);
        this.idleTimer = randRange(0.65, 1.05);
      }
      return;
    }

    this.idleTimer -= dt;
    if (this.idleTimer <= 0) {
      this.startMechanic(api);
    }
  }

  private cursor = 0;

  private runPhase(api: CombatApi, raid: Raid, dt: number) {
    const next = raid.phases[this.phase];
    if (next && (next.trigger === 'hp' ? this.hpRatio * 100 <= next.threshold : api.fightTime >= next.threshold)) {
      this.phase++;
      api.resizeArena(this.phase);
      this.pendingSkill = this.previousSkill = -1;
      this.cursor = 0;
      this.applyPhaseColors();
      api.toast(`PHASE ${this.phase}`, raid.bossName, 1.2);
    }
    const phase = raid.phases[this.phase - 1];
    if (this.pendingSkill < 0) {
      const pick = drawSkill(phase, this.cursor++, this.previousSkill);
      this.pendingSkill = pick.skill;
      this.events = sequence(pick);
      this.idleTimer = pick.wait;
    }
    const player = api.aggro?.(0) ?? api.player.position;
    const distance = Math.hypot(player.x-this.position.x,player.z-this.position.z);
    if (this.hp>0 && distance > 3 && phase.speed) {
      const ratio = Math.min(dt * phase.speed, distance - 3) / distance;
      this.position.x += (player.x-this.position.x)*ratio;
      this.position.z += (player.z-this.position.z)*ratio;
      constrain(raid, this.position, 2.2);
    }
    this.idleTimer -= dt;
    if (this.idleTimer > 0) return;
    this.previousSkill = this.pendingSkill;
    this.stepTime = 0;
    this.advanceEvents(api,raid,0);
  }

  private advanceEvents(api:CombatApi,raid:Raid,dt:number) {
    this.stepTime += dt;
    for (let index = this.casts.length-1; index >= 0; index--) {
      const cast = this.casts[index];
      cast.elapsed += dt;
      if (cast.elapsed >= cast.duration) this.casts.splice(index,1);
    }
    while (this.events.length && this.events[0].at <= this.stepTime + 1e-8) {
      const event = this.events.shift()!;
      const skill = raid.skills[event.skill];
      const echo = event.source === 'echo' ? raid.echo : undefined;
      const source = echo ? 1 : 0;
      if (echo ? echo.hp && !api.battle.echo.alive : this.hp<=0) continue;
      const origin = echo ?? this.position;
      const player = api.player.position;
      const zones = zonesFor(skill,origin,player,raid,Math.random,{
        time:api.fightTime,hp:this.hpRatio*100,marked:api.vulnerability>0,aggro:api.aggro?.(source),
        distance:Math.hypot(player.x-origin.x,player.z-origin.z),receiver:raid.allies?.[api.zones.receiver],
      });
      if (!zones.length) continue;
      const duration = skill.cast + Math.max(...zones.map(zone => zone.delay ?? 0));
      this.casts.push({source,name:skill.name,cn:echo?.name ?? raid.bossName,duration,elapsed:0});
      api.audio.playSfx('cast');
      for (const zone of zones) api.zones.add({...zone,source});
    }
    this.cast = this.casts[0] ?? null;
    if (!this.cast && !this.events.length) this.pendingSkill = -1;
  }

  private startMechanic(api: CombatApi): void {
    if (this.queue.length === 0) {
      this.queue = buildMechanicQueue(this.phase === 1 ? 1 : 2);
    }
    let mechanic = this.queue.shift();
    if (!mechanic) return;
    if (mechanic.id === this.lastId && this.queue.length > 1) {
      const alt = this.queue.shift();
      if (alt) {
        this.queue.push(mechanic);
        mechanic = alt;
      }
    }
    this.lastId = mechanic.id;
    const duration = mechanic.castTime / Math.max(0.65, api.pace);
    this.cast = { name: mechanic.name, cn: mechanic.cn, duration, elapsed: 0 };
    api.audio.playSfx('cast');
    api.fx.shockwave(this.position.x, 0, this.position.z, PHASE1_GLOW, 2.2, 2.9, 0.4);
    mechanic.start(api, this);
  }

  cancelSource(source:number) {
    for (let index=this.casts.length-1;index>=0;index--) if (this.casts[index].source===source) this.casts.splice(index,1);
    this.cast = this.casts[0] ?? null;
  }

  takeDamage(api: CombatApi, amount: number): void {
    if (!this.alive || this.invulnerable) return;
    this.hp -= amount;
    this.hitFlash = 0.18;
    if (this.hp <= 0) {
      this.hp = 0;
      if (api.battle?.echo.alive) {
        this.alive = false;
        this.group.visible = false;
        api.fx.burst(this.position.x,2.7,this.position.z,0xffbb77,60,6);
        return;
      }
      this.die(api);
      return;
    }
    if (!api.raid && this.phase === 1 && this.hp <= this.maxHp * 0.5) {
      this.beginPhaseTwo(api);
    }
  }

  private beginPhaseTwo(api: CombatApi): void {
    this.phase = 2;
    this.invulnerable = true;
    this.phaseTransition = 2.5;
    this.cast = null;
    this.castHaloMat.opacity = 0;
    this.queue = [];
    this.applyPhaseColors();
    api.audio.playSfx('boom');
    api.addShake(1.1);
    api.fx.shockwave(this.position.x, 0, this.position.z, PHASE2_GLOW, 1.4, 14, 1.1);
    api.fx.shockwave(this.position.x, 0, this.position.z, 0xffffff, 0.5, 10, 0.7);
    api.fx.burst(this.position.x, 2.8, this.position.z, PHASE2_GLOW, 70, 12, {
      life: 1.2,
      gravity: 1.5,
    });
    api.toast('PHASE II', '守望者觉醒', 2.3);
  }

  private die(api: CombatApi): void {
    this.events = [];
    this.casts.length = 0;
    this.alive = false;
    this.invulnerable = true;
    this.cast = null;
    this.deathTimer = 0;
    api.audio.playSfx('boom');
    api.addShake(1.6);
    api.fx.shockwave(this.position.x, 0, this.position.z, 0xfff0d0, 0.6, 20, 1.2);
    api.fx.burst(this.position.x, 2.7, this.position.z, PHASE1_GLOW, 120, 15, {
      life: 1.5,
      gravity: 3,
    });
  }

  private applyPhaseColors(): void {
    const glow = this.phase === 2 ? PHASE2_GLOW : PHASE1_GLOW;
    const edge = this.phase === 2 ? PHASE2_EDGE : PHASE1_EDGE;
    this.coreMat.emissive.set(glow);
    this.innerMat.emissive.set(glow);
    this.haloMat.emissive.set(glow);
    this.edgeMat.color.set(edge);
    this.groundMat.color.set(glow);
    this.floorGlowMat.color.set(glow);
    this.coreSpriteMat.color.set(glow);
    this.castHaloMat.color.set(edge);
    this.rings.forEach((r) => {
      const mat = r.mesh.material as THREE.MeshStandardMaterial;
      mat.emissive.set(glow);
    });
    this.shards.forEach((s) => {
      const mat = s.mesh.material as THREE.MeshStandardMaterial;
      mat.emissive.set(glow);
    });
  }

  get hpRatio(): number {
    return this.hp / Math.max(1, this.maxHp);
  }

  /** Camera focus height. */
  get focusY(): number {
    return 2.4;
  }

  get isTransitioning(): boolean {
    return this.phaseTransition > 0;
  }
}
