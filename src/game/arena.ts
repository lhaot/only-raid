import * as THREE from 'three';

export type Vec3 = [number, number, number];

export interface LevelEntitySpec {
  id: string;
  name: string;
  kind: string;
  tags?: string[];
  position: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  visible?: boolean;
  params?: Record<string, unknown>;
}

export interface LevelManifest {
  schema: string;
  name: string;
  template?: 'blank' | 'arena' | 'platformer' | 'racer';
  spawn: { position: Vec3; rotation: Vec3 };
  camera: { position: Vec3; target: Vec3; fov: number };
  environment: {
    background: string;
    fogColor: string;
    fogNear: number;
    fogFar: number;
    sun: { color: string; intensity: number; position: Vec3; visible?: boolean };
    hemisphere: { skyColor: string; groundColor: string; intensity: number; visible?: boolean };
    rimLight: { color: string; intensity: number; position: Vec3; visible?: boolean };
  };
  entities: LevelEntitySpec[];
}

function num(params: Record<string, unknown> | undefined, key: string, fallback: number): number {
  const v = params?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(params: Record<string, unknown> | undefined, key: string, fallback: string): string {
  const v = params?.[key];
  return typeof v === 'string' && v.length > 0 ? v : fallback;
}

function basicMat(color: string, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function buildEntity(spec: LevelEntitySpec): THREE.Object3D {
  const group = new THREE.Group();
  group.name = spec.name;
  const color = str(spec.params, 'color', '#20232b');
  const accent = str(spec.params, 'accent', '#ffb35c');
  const roughness = num(spec.params, 'roughness', 0.7);
  const metalness = num(spec.params, 'metalness', 0.25);

  switch (spec.kind) {
    case 'floor_disc': {
      const radius = num(spec.params, 'radius', 15.5);
      const height = num(spec.params, 'height', 0.7);
      const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.004, height, 96), mat);
      mesh.name = `${spec.name}Floor`;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      group.add(mesh);
      break;
    }
    case 'ring': {
      const inner = num(spec.params, 'innerRadius', 7.4);
      const outer = num(spec.params, 'outerRadius', 7.5);
      const opacity = num(spec.params, 'opacity', 0.4);
      const geo = new THREE.RingGeometry(inner, outer, 160);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, basicMat(str(spec.params, 'accent', accent), opacity));
      mesh.name = `${spec.name}Ring`;
      mesh.renderOrder = 1;
      group.add(mesh);
      break;
    }
    case 'sigil': {
      const radius = num(spec.params, 'radius', 2.4);
      const spokes = num(spec.params, 'spokes', 8);
      const opacity = num(spec.params, 'opacity', 0.28);
      const mat = basicMat(accent, opacity);
      const geo = new THREE.RingGeometry(radius * 0.94, radius, 128);
      geo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(geo, mat);
      ring.renderOrder = 1;
      group.add(ring);
      const innerGeo = new THREE.RingGeometry(radius * 0.34, radius * 0.37, 96);
      innerGeo.rotateX(-Math.PI / 2);
      const inner = new THREE.Mesh(innerGeo, mat);
      inner.renderOrder = 1;
      group.add(inner);
      const spokeGeo = new THREE.PlaneGeometry(0.035, radius * 1.05);
      spokeGeo.rotateX(-Math.PI / 2);
      for (let i = 0; i < spokes; i++) {
        const spoke = new THREE.Mesh(spokeGeo, mat);
        const a = (i / spokes) * Math.PI * 2;
        spoke.position.set(Math.sin(a) * radius * 0.5, 0, Math.cos(a) * radius * 0.5);
        spoke.rotation.y = a;
        spoke.renderOrder = 1;
        group.add(spoke);
      }
      break;
    }
    case 'pylon': {
      const height = num(spec.params, 'height', 3.6);
      const width = num(spec.params, 'width', 0.5);
      const bodyMat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, width), bodyMat);
      body.position.y = height / 2;
      body.castShadow = true;
      body.receiveShadow = true;
      group.add(body);
      const capMat = new THREE.MeshStandardMaterial({
        color: accent,
        emissive: accent,
        emissiveIntensity: 1.0,
        roughness: 0.35,
        metalness: 0.25,
      });
      const cap = new THREE.Mesh(new THREE.BoxGeometry(width * 1.24, 0.07, width * 1.24), capMat);
      cap.position.y = height + 0.02;
      group.add(cap);
      const slit = new THREE.Mesh(
        new THREE.BoxGeometry(0.07, height * 0.55, 0.03),
        capMat,
      );
      slit.position.set(0, height * 0.52, width / 2 + 0.01);
      group.add(slit);
      break;
    }
    case 'cylinder': {
      const radius = num(spec.params, 'radius', 0.7);
      const height = num(spec.params, 'height', 2.4);
      const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.05, height, 24), mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      break;
    }
    case 'sphere': {
      const radius = num(spec.params, 'radius', 0.7);
      const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 18), mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      break;
    }
    default: {
      const w = num(spec.params, 'width', 1.2);
      const h = num(spec.params, 'height', 1.2);
      const d = num(spec.params, 'depth', 1.2);
      const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      break;
    }
  }

  group.userData.__summerEntityRoot = true;
  group.userData.entityId = spec.id;
  group.userData.entityKind = spec.kind;
  group.userData.tags = spec.tags ?? [];
  return group;
}

export function applyEnvironment(manifest: LevelManifest, scene: THREE.Scene): void {
  const env = manifest.environment;
  scene.background = new THREE.Color(env.background);
  scene.fog = new THREE.Fog(env.fogColor, env.fogNear, env.fogFar);
}

export function buildArena(manifest: LevelManifest, scene: THREE.Scene): THREE.Group {
  applyEnvironment(manifest, scene);

  const world = new THREE.Group();
  world.name = 'LevelWorld';

  const env = manifest.environment;
  const hemi = new THREE.HemisphereLight(
    env.hemisphere.skyColor,
    env.hemisphere.groundColor,
    env.hemisphere.intensity,
  );
  hemi.name = 'SkyHemisphereLight';
  if (typeof env.hemisphere.visible === 'boolean') hemi.visible = env.hemisphere.visible;
  world.add(hemi);

  const sun = new THREE.DirectionalLight(env.sun.color, env.sun.intensity);
  sun.name = 'SunLight';
  sun.position.set(...env.sun.position);
  if (typeof env.sun.visible === 'boolean') sun.visible = env.sun.visible;
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -23;
  sun.shadow.camera.right = 23;
  sun.shadow.camera.top = 23;
  sun.shadow.camera.bottom = -23;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 70;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  world.add(sun);

  const rim = new THREE.DirectionalLight(env.rimLight.color, env.rimLight.intensity);
  rim.name = 'TwilightRimLight';
  rim.position.set(...env.rimLight.position);
  if (typeof env.rimLight.visible === 'boolean') rim.visible = env.rimLight.visible;
  world.add(rim);

  const coreGlow = new THREE.PointLight(0xffa94d, 2.6, 11, 2);
  coreGlow.name = 'WardenCoreGlow';
  coreGlow.position.set(0, 0.7, 0);
  world.add(coreGlow);

  for (const spec of manifest.entities) {
    const entity = buildEntity(spec);
    entity.position.set(...spec.position);
    if (spec.rotation) entity.rotation.set(...spec.rotation);
    if (spec.scale) entity.scale.set(...spec.scale);
    if (typeof spec.visible === 'boolean') entity.visible = spec.visible;
    world.add(entity);
  }

  scene.add(world);
  return world;
}

export function disposeArena(world: THREE.Group, scene: THREE.Scene): void {
  scene.remove(world);
  world.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) m.dispose();
    }
  });
  world.clear();
}
