import * as THREE from 'three';

interface Particle {
  life: number;
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  r: number;
  g: number;
  b: number;
  baseR: number;
  baseG: number;
  baseB: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  from: number;
  to: number;
  color: THREE.Color;
  vertical: number;
}

const MAX_PARTICLES = 900;
const MAX_SHOCKWAVES = 10;

export class Fx {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly canvas: HTMLCanvasElement;

  private readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly particles: Particle[] = [];
  private readonly freeSlots: number[] = [];

  private readonly shockGeo: THREE.RingGeometry;
  private readonly shockwaves: Shockwave[] = [];
  private readonly shockMaterials: THREE.MeshBasicMaterial[] = [];

  private readonly numbersEl: HTMLDivElement;

  constructor(scene: THREE.Scene, camera: THREE.Camera, canvas: HTMLCanvasElement) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;

    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.colors = new Float32Array(MAX_PARTICLES * 3);
    this.positions.fill(-999);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.freeSlots.push(i);
      this.particles.push({
        life: 0,
        maxLife: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 0,
        r: 0,
        g: 0,
        b: 0,
        baseR: 0,
        baseG: 0,
        baseB: 0,
      });
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const material = new THREE.PointsMaterial({
      size: 0.17,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.name = 'FxParticles';
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);

    this.shockGeo = new THREE.RingGeometry(0.86, 1, 72);
    this.shockGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      this.shockMaterials.push(mat);
      const mesh = new THREE.Mesh(this.shockGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 4;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.shockwaves.push({
        mesh,
        life: 0,
        maxLife: 1,
        from: 1,
        to: 2,
        color: new THREE.Color(0xffffff),
        vertical: 0.04,
      });
    }

    this.numbersEl = document.createElement('div');
    this.numbersEl.className = 'fx-numbers';
    document.body.appendChild(this.numbersEl);
  }

  burst(
    x: number,
    y: number,
    z: number,
    color: THREE.ColorRepresentation,
    count: number,
    speed: number,
    opts: { gravity?: number; spread?: number; life?: number; up?: number } = {},
  ): void {
    const c = new THREE.Color(color);
    const spread = opts.spread ?? 0.4;
    const gravity = opts.gravity ?? 0;
    const life = opts.life ?? 0.55;
    const up = opts.up ?? 1;
    for (let i = 0; i < count; i++) {
      const slot = this.takeSlot();
      if (slot < 0) return;
      const p = this.particles[slot];
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI - Math.PI / 2;
      const s = speed * (0.45 + Math.random() * 0.75);
      p.vx = Math.cos(theta) * Math.cos(phi) * s;
      p.vy = Math.sin(phi) * s * 0.7 * up + Math.random() * speed * 0.35;
      p.vz = Math.sin(theta) * Math.cos(phi) * s;
      p.gravity = gravity;
      p.life = life * (0.6 + Math.random() * 0.7);
      p.maxLife = p.life;
      p.baseR = c.r;
      p.baseG = c.g;
      p.baseB = c.b;
      this.positions[slot * 3] = x + (Math.random() - 0.5) * spread;
      this.positions[slot * 3 + 1] = y + (Math.random() - 0.5) * spread * 0.6;
      this.positions[slot * 3 + 2] = z + (Math.random() - 0.5) * spread;
    }
  }

  trail(x: number, y: number, z: number, color: THREE.ColorRepresentation): void {
    this.burst(x, y, z, color, 2, 1.6, { life: 0.32, spread: 0.2 });
  }

  shockwave(
    x: number,
    y: number,
    z: number,
    color: THREE.ColorRepresentation,
    from: number,
    to: number,
    duration: number,
    vertical = 0.04,
  ): void {
    let target: Shockwave | null = null;
    for (const sw of this.shockwaves) {
      if (sw.life <= 0) {
        target = sw;
        break;
      }
    }
    if (!target) return;
    target.color.set(color);
    target.life = duration;
    target.maxLife = duration;
    target.from = from;
    target.to = to;
    target.vertical = vertical;
    target.mesh.position.set(x, y + vertical, z);
    target.mesh.scale.setScalar(from);
    target.mesh.visible = true;
    const mat = target.mesh.material as THREE.MeshBasicMaterial;
    mat.color.copy(target.color);
    mat.opacity = 0.85;
  }

  number(
    x: number,
    y: number,
    z: number,
    text: string,
    kind: 'out' | 'crit' | 'in' | 'heal' = 'out',
  ): void {
    const rect = this.canvas.getBoundingClientRect();
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    if (v.z > 1) return;
    const sx = rect.left + ((v.x + 1) / 2) * rect.width + (Math.random() - 0.5) * 26;
    const sy = rect.top + ((1 - v.y) / 2) * rect.height + (Math.random() - 0.5) * 12;
    const span = document.createElement('span');
    span.className = `fx-number fx-number--${kind}`;
    span.textContent = text;
    span.style.left = `${sx}px`;
    span.style.top = `${sy}px`;
    this.numbersEl.appendChild(span);
    window.setTimeout(() => span.remove(), 950);
  }

  update(dt: number): void {
    const pos = this.positions;
    const col = this.colors;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        pos[i * 3 + 1] = -999;
        col[i * 3] = 0;
        col[i * 3 + 1] = 0;
        col[i * 3 + 2] = 0;
        this.freeSlots.push(i);
        continue;
      }
      p.vy -= p.gravity * dt;
      pos[i * 3] += p.vx * dt;
      pos[i * 3 + 1] += p.vy * dt;
      pos[i * 3 + 2] += p.vz * dt;
      const k = p.life / p.maxLife;
      col[i * 3] = p.baseR * k;
      col[i * 3 + 1] = p.baseG * k;
      col[i * 3 + 2] = p.baseB * k;
    }
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.points.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;

    for (const sw of this.shockwaves) {
      if (sw.life <= 0) continue;
      sw.life -= dt;
      if (sw.life <= 0) {
        sw.mesh.visible = false;
        continue;
      }
      const t = 1 - sw.life / sw.maxLife;
      const eased = 1 - Math.pow(1 - t, 3);
      const radius = sw.from + (sw.to - sw.from) * eased;
      sw.mesh.scale.setScalar(radius);
      const mat = sw.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.85 * (1 - t) * (1 - t);
    }
  }

  private takeSlot(): number {
    if (this.freeSlots.length === 0) return -1;
    const slot = this.freeSlots.pop();
    if (slot === undefined) return -1;
    return slot;
  }

  dispose(): void {
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      (sw.mesh.material as THREE.Material).dispose();
    }
    this.shockGeo.dispose();
    this.numbersEl.remove();
  }
}
