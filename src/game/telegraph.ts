import * as THREE from 'three';
import type { CombatApi } from './types';
import { clamp } from './util';

export type ZoneColor = 'danger' | 'doom' | 'safe';

export interface ZoneSpec {
  shape: 'circle' | 'rect' | 'donut';
  x: number;
  z: number;
  angle?: number;
  radius?: number;
  inner?: number;
  outer?: number;
  length?: number;
  width?: number;
  delay?: number;
  windup: number;
  damage: number;
  color?: ZoneColor;
  linger?: number;
  sweep?: { duration: number; toAngle: number };
  label?: string;
}

interface Zone {
  spec: Required<Pick<ZoneSpec, 'shape' | 'x' | 'z' | 'windup' | 'damage'>> & ZoneSpec;
  elapsed: number;
  resolved: boolean;
  hit: boolean;
  flash: number;
  group: THREE.Group;
  fillMat: THREE.MeshBasicMaterial;
  edgeMat: THREE.Material;
  uniqueGeo: THREE.BufferGeometry[];
  radius: number;
  border: THREE.Object3D | null;
  sweepAngle: number;
  wedge: THREE.Mesh | null;
}

const FILL: Record<ZoneColor, number> = {
  danger: 0xff8a3d,
  doom: 0xff4d55,
  safe: 0x3aa0ff,
};
const EDGE: Record<ZoneColor, number> = {
  danger: 0xffc98a,
  doom: 0xff9ba1,
  safe: 0xa8d8ff,
};

const ZONE_Y = 0.035;

export class ZoneManager {
  private readonly scene: THREE.Scene;
  private readonly zones: Zone[] = [];
  pace = 1;

  private readonly circleGeo: THREE.CircleGeometry;
  private readonly ringUnit: THREE.RingGeometry;
  private readonly planeGeo: THREE.PlaneGeometry;
  private readonly rectOutline: THREE.BufferGeometry;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.circleGeo = new THREE.CircleGeometry(1, 72);
    this.circleGeo.rotateX(-Math.PI / 2);
    this.ringUnit = new THREE.RingGeometry(0.968, 1, 72);
    this.ringUnit.rotateX(-Math.PI / 2);
    this.planeGeo = new THREE.PlaneGeometry(1, 1);
    this.planeGeo.rotateX(-Math.PI / 2);
    this.rectOutline = new THREE.BufferGeometry();
    this.rectOutline.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 1, -0.5, 0, 1],
        3,
      ),
    );
  }

  get activeCount(): number {
    return this.zones.length;
  }

  add(raw: ZoneSpec): void {
    const inv = 1 / Math.max(0.5, this.pace);
    const spec: ZoneSpec = {
      ...raw,
      delay: (raw.delay ?? 0) * inv,
      windup: raw.windup * inv,
      sweep: raw.sweep
        ? { duration: raw.sweep.duration * inv, toAngle: raw.sweep.toAngle }
        : undefined,
    };
    const color = spec.color ?? 'danger';
    const group = new THREE.Group();
    group.name = `Zone_${spec.shape}_${spec.label ?? 'fx'}`;
    group.position.set(spec.x, ZONE_Y, spec.z);

    const fillMat = new THREE.MeshBasicMaterial({
      color: FILL[color],
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const edgeMat = new THREE.MeshBasicMaterial({
      color: EDGE[color],
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const uniqueGeo: THREE.BufferGeometry[] = [];
    let border: THREE.Object3D | null = null;
    let radius = 0;
    let wedge: THREE.Mesh | null = null;

    if (spec.shape === 'circle') {
      radius = spec.radius ?? 2;
      const fill = new THREE.Mesh(this.circleGeo, fillMat);
      fill.scale.setScalar(radius);
      fill.renderOrder = 2;
      group.add(fill);
      const edge = new THREE.Mesh(this.ringUnit, edgeMat);
      edge.scale.setScalar(radius);
      edge.renderOrder = 3;
      group.add(edge);
      // A brighter inner disc grows toward the edge as the cast approaches.
      const coreMat = new THREE.MeshBasicMaterial({
        color: EDGE[color],
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const core = new THREE.Mesh(this.circleGeo, coreMat);
      core.renderOrder = 2;
      core.name = 'ProgressCore';
      group.add(core);
      border = core;
    } else if (spec.shape === 'rect') {
      const length = spec.length ?? 14;
      const width = spec.width ?? 2;
      const fill = new THREE.Mesh(this.planeGeo, fillMat);
      fill.scale.set(width, 1, length);
      fill.position.z = length / 2;
      fill.renderOrder = 2;
      group.add(fill);
      const stripThickness = 0.09;
      const leftStrip = new THREE.Mesh(this.planeGeo, edgeMat);
      leftStrip.scale.set(stripThickness, 1, length);
      leftStrip.position.set(-width / 2, 0.001, length / 2);
      group.add(leftStrip);
      const rightStrip = new THREE.Mesh(this.planeGeo, edgeMat);
      rightStrip.scale.set(stripThickness, 1, length);
      rightStrip.position.set(width / 2, 0.001, length / 2);
      group.add(rightStrip);
      const capStrip = new THREE.Mesh(this.planeGeo, edgeMat);
      capStrip.scale.set(width, 1, stripThickness);
      capStrip.position.set(0, 0.001, length);
      group.add(capStrip);
      border = leftStrip;
      group.rotation.y = spec.angle ?? 0;
      radius = Math.max(length, width / 2);
    } else {
      const inner = spec.inner ?? 3;
      const outer = spec.outer ?? 8;
      radius = outer;
      const geo = new THREE.RingGeometry(inner, outer, 96);
      geo.rotateX(-Math.PI / 2);
      uniqueGeo.push(geo);
      const fill = new THREE.Mesh(geo, fillMat);
      fill.renderOrder = 2;
      group.add(fill);
      const innerRing = new THREE.Mesh(this.ringUnit, edgeMat);
      innerRing.scale.setScalar(inner);
      group.add(innerRing);
      const outerRing = new THREE.Mesh(this.ringUnit, edgeMat);
      outerRing.scale.setScalar(outer);
      group.add(outerRing);
      border = innerRing;
    }

    if (spec.sweep) {
      const a0 = spec.angle ?? 0;
      const a1 = spec.sweep.toAngle;
      const wedgeGeo = new THREE.RingGeometry(
        Math.max(1.2, spec.width ? spec.width * 0.5 : 1),
        spec.length ?? 16,
        64,
        1,
        Math.min(a0, a1) - Math.PI / 2,
        Math.abs(a1 - a0),
      );
      wedgeGeo.rotateX(-Math.PI / 2);
      uniqueGeo.push(wedgeGeo);
      const wedgeMat = new THREE.MeshBasicMaterial({
        color: FILL[color],
        transparent: true,
        opacity: 0.055,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      wedge = new THREE.Mesh(wedgeGeo, wedgeMat);
      wedge.renderOrder = 1;
      wedge.position.set(spec.x, ZONE_Y - 0.005, spec.z);
      this.scene.add(wedge);
      group.rotation.y = 0;
    }

    this.scene.add(group);
    this.zones.push({
      spec: spec as Zone['spec'],
      elapsed: 0,
      resolved: false,
      hit: false,
      flash: 0,
      group,
      fillMat,
      edgeMat,
      uniqueGeo,
      radius,
      border,
      sweepAngle: spec.angle ?? 0,
      wedge,
    });
  }

  update(dt: number, api: CombatApi): void {
    const player = api.player;
    const px = player.position.x;
    const pz = player.position.z;
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const zone = this.zones[i];
      // A previous zone may have killed the player and cleared every zone.
      if (!zone) continue;
      const spec = zone.spec;
      zone.elapsed += dt;
      const delay = spec.delay ?? 0;
      const local = zone.elapsed - delay;
      if (local < 0) {
        zone.group.visible = false;
        continue;
      }
      zone.group.visible = true;

      const color = spec.color ?? 'danger';

      if (spec.sweep) {
        const windup = spec.windup;
        if (local < windup) {
          const p = clamp(local / windup, 0, 1);
          this.setTelegraphLook(zone, p, color, false);
          continue;
        }
        const st = (local - windup) / spec.sweep.duration;
        if (st >= 1) {
          this.remove(i);
          continue;
        }
        const from = spec.angle ?? 0;
        const to = spec.sweep.toAngle;
        zone.sweepAngle = from + (to - from) * st;
        zone.group.rotation.y = zone.sweepAngle;
        this.setTelegraphLook(zone, 1, color, true);
        if (!zone.hit && this.contains(zone, px, pz)) {
          zone.hit = true;
          api.damagePlayer(spec.damage, spec.label ?? 'sweep');
          if (!this.zones.includes(zone)) continue;
        }
        continue;
      }

      const windup = spec.windup;
      if (local < windup) {
        const p = clamp(local / windup, 0, 1);
        this.setTelegraphLook(zone, p, color, false);
        continue;
      }
      if (!zone.resolved) {
        zone.resolved = true;
        zone.flash = 0.16;
        this.setTelegraphLook(zone, 1, color, true);
        if (this.contains(zone, px, pz)) {
          zone.hit = true;
          api.damagePlayer(spec.damage, spec.label ?? 'zone');
          if (!this.zones.includes(zone)) continue;
        }
      }
      zone.flash = Math.max(0, zone.flash - dt);
      const linger = spec.linger ?? 0.3;
      const since = local - windup;
      if (since >= linger) {
        this.remove(i);
        continue;
      }
      const fade = 1 - since / linger;
      zone.fillMat.opacity = 0.5 * fade;
      if (zone.edgeMat instanceof THREE.MeshBasicMaterial) {
        zone.edgeMat.opacity = 0.9 * fade;
      } else if (zone.edgeMat instanceof THREE.LineBasicMaterial) {
        zone.edgeMat.opacity = 0.9 * fade;
      }
    }
  }

  private setTelegraphLook(zone: Zone, progress: number, color: ZoneColor, active: boolean): void {
    const baseEdge = new THREE.Color(EDGE[color]);
    if (active) {
      zone.fillMat.opacity = 0.5;
      zone.fillMat.color.set(0xfff1dc);
      if (zone.edgeMat instanceof THREE.MeshBasicMaterial) {
        zone.edgeMat.color.set(0xffffff);
        zone.edgeMat.opacity = 0.95;
      } else if (zone.edgeMat instanceof THREE.LineBasicMaterial) {
        zone.edgeMat.color.set(0xffffff);
        zone.edgeMat.opacity = 0.95;
      }
      if (zone.border instanceof THREE.Mesh && zone.border.name === 'ProgressCore') {
        zone.border.visible = false;
      }
      return;
    }
    zone.fillMat.opacity = 0.1 + 0.2 * progress;
    if (zone.edgeMat instanceof THREE.MeshBasicMaterial) {
      zone.edgeMat.color.copy(baseEdge).lerp(new THREE.Color(0xffffff), progress * 0.55);
      zone.edgeMat.opacity = 0.55 + 0.4 * progress;
    } else if (zone.edgeMat instanceof THREE.LineBasicMaterial) {
      zone.edgeMat.color.copy(baseEdge).lerp(new THREE.Color(0xffffff), progress * 0.55);
      zone.edgeMat.opacity = 0.55 + 0.4 * progress;
    }
    if (zone.border instanceof THREE.Mesh && zone.border.name === 'ProgressCore') {
      const mat = zone.border.material as THREE.MeshBasicMaterial;
      const r = zone.radius * progress;
      zone.border.scale.setScalar(Math.max(0.001, r));
      mat.opacity = 0.06 + 0.18 * progress;
      zone.border.visible = progress > 0.02;
    }
  }

  private contains(zone: Zone, px: number, pz: number): boolean {
    const spec = zone.spec;
    if (spec.shape === 'circle') {
      const r = spec.radius ?? 2;
      return Math.hypot(px - spec.x, pz - spec.z) <= r + 0.35;
    }
    if (spec.shape === 'donut') {
      const inner = spec.inner ?? 3;
      const outer = spec.outer ?? 8;
      const d = Math.hypot(px - spec.x, pz - spec.z);
      return d >= inner - 0.3 && d <= outer + 0.3;
    }
    const angle = spec.sweep ? zone.sweepAngle : spec.angle ?? 0;
    const dx = px - spec.x;
    const dz = pz - spec.z;
    const along = dx * Math.sin(angle) + dz * Math.cos(angle);
    const side = dx * Math.cos(angle) - dz * Math.sin(angle);
    const length = spec.length ?? 14;
    const width = spec.width ?? 2;
    return along >= -0.3 && along <= length && Math.abs(side) <= width / 2 + 0.35;
  }

  private remove(index: number): void {
    const zone = this.zones[index];
    this.zones.splice(index, 1);
    this.scene.remove(zone.group);
    if (zone.wedge) {
      this.scene.remove(zone.wedge);
      (zone.wedge.material as THREE.Material).dispose();
    }
    zone.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        const mat = obj.material;
        if (mat instanceof THREE.Material) mat.dispose();
      }
    });
    zone.fillMat.dispose();
    zone.edgeMat.dispose();
    for (const geo of zone.uniqueGeo) geo.dispose();
  }

  clear(): void {
    for (let i = this.zones.length - 1; i >= 0; i--) this.remove(i);
  }

  dispose(): void {
    this.clear();
    this.circleGeo.dispose();
    this.ringUnit.dispose();
    this.planeGeo.dispose();
    this.rectOutline.dispose();
  }
}
