/**
 * Godot-parity 3D / 2D Editor Viewport Kit for Three.js (`@summer/three-bridge`).
 *
 * Matches `crates/summerd/assets/scene_viewer.gd` 1:1 so Summer Editor's Scene
 * View looks and behaves identically across Summer and Three.js projects:
 * - Infinite 3-tier LOD screen-space anti-aliased GLSL shader grid + RGB axes
 * - Top-right interactive 96×96 XYZ Rotation Gizmo (click axes to snap views,
 *   drag to orbit, click background to toggle Perspective / Orthogonal)
 * - Top-left clickable Perspective / Orthogonal HUD button
 * - Warm-orange AABB selection highlight (`#ff9933`)
 * - Constant-screen-size interactive RGB Transform Gizmo (`Q` Select / `W` Move /
 *   `E` Rotate / `R` Scale) with live axis dragging
 * - Built-in 3D editor gizmos for Cameras (magenta frustum) and Lights (yellow)
 * - Fallback editor procedural sky + preview sun when a scene has no background
 */

import * as THREE from 'three';

export type TransformToolMode = 'select' | 'move' | 'rotate' | 'scale';
export type GizmoAxis = 'x' | 'y' | 'z' | 'xy' | 'xz' | 'yz';
export type GridPlaneMode = 0 | 1 | 2; // 0 = XZ, 1 = XY, 2 = ZY

export const HELPER_FLAG = '__summerEditorHelper';

// Exact Godot 4 / Summer Scene Viewer palette
const COL_AXIS_X_HEX = 0xf53352;
const COL_AXIS_Y_HEX = 0x87d603;
const COL_AXIS_Z_HEX = 0x298cf5;
const COL_AXIS_X_CSS = [245, 51, 82] as const;
const COL_AXIS_Y_CSS = [135, 214, 3] as const;
const COL_AXIS_Z_CSS = [41, 140, 245] as const;
const COL_SELECTION_ORANGE = 0xff9933;
const COL_CAMERA_GIZMO = 0xd66beb;
const COL_LIGHT_GIZMO = 0xffeb73;

export function markEditorHelper(obj: THREE.Object3D): void {
  obj.userData[HELPER_FLAG] = true;
  obj.traverse((child) => {
    child.userData[HELPER_FLAG] = true;
  });
}

export function isEditorHelper(obj: THREE.Object3D | null): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (curr.userData[HELPER_FLAG] === true) return true;
    curr = curr.parent;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. Infinite 3-Tier LOD Anti-Aliased GLSL Shader Grid (1:1 with scene_viewer.gd)
// ---------------------------------------------------------------------------

const INFINITE_GRID_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const INFINITE_GRID_FRAG = /* glsl */ `
  uniform vec4 uGridColor;
  uniform vec4 uSubgridColor;
  uniform vec4 uAxisXColor;
  uniform vec4 uAxisYColor;
  uniform vec4 uAxisZColor;
  uniform float uFadeDistance;
  uniform float uOrthoScale;
  uniform int uPlaneMode;
  uniform vec3 uCameraPos;

  varying vec3 vWorldPos;

  float gridLine(vec2 coord, float spacing, float width) {
    vec2 scaled = coord / spacing;
    vec2 deriv = max(fwidth(scaled), vec2(1e-5));
    vec2 cell = abs(fract(scaled - 0.5) - 0.5) / deriv;
    float d = min(cell.x, cell.y);
    return 1.0 - clamp(d - (width - 1.0) * 0.5, 0.0, 1.0);
  }

  void main() {
    vec2 p;
    vec3 n;
    vec4 hAxisCol;
    vec4 vAxisCol;

    if (uPlaneMode == 1) {
      p = vWorldPos.xy;
      n = vec3(0.0, 0.0, 1.0);
      hAxisCol = uAxisXColor;
      vAxisCol = uAxisYColor;
    } else if (uPlaneMode == 2) {
      p = vWorldPos.zy;
      n = vec3(1.0, 0.0, 0.0);
      hAxisCol = uAxisZColor;
      vAxisCol = uAxisYColor;
    } else {
      p = vWorldPos.xz;
      n = vec3(0.0, 1.0, 0.0);
      hAxisCol = uAxisXColor;
      vAxisCol = uAxisZColor;
    }

    vec3 camDelta = vWorldPos - uCameraPos;
    float dist = length(camDelta);
    float camRef = uOrthoScale > 0.001
      ? max(uOrthoScale * 0.25, 0.5)
      : max(abs(dot(uCameraPos, n)), 1.0);

    float lodLevel = log(max(camRef * 0.55, 1.0)) / log(10.0);
    float lodClamped = max(lodLevel, 0.0);
    float lodFade = fract(lodClamped);
    float scale0 = pow(10.0, floor(lodClamped));
    float scale1 = scale0 * 10.0;
    float scale2 = scale1 * 10.0;

    float g0 = gridLine(p, scale0, 1.0) * (1.0 - lodFade) * uSubgridColor.a;
    float g1 = gridLine(p, scale1, 1.1) * mix(uGridColor.a, uSubgridColor.a, lodFade);
    float g2 = gridLine(p, scale2, 1.2) * uGridColor.a;
    float gridA = max(g0, max(g1, g2));

    float fade;
    if (uOrthoScale > 0.001) {
      fade = 1.0;
    } else {
      float ndotv = abs(dot(normalize(-camDelta), n));
      float angleFade = smoothstep(0.012, 0.15, ndotv);
      float maxFade = max(uFadeDistance, camRef * 14.0);
      float distFade = 1.0 - smoothstep(maxFade * 0.14, maxFade, dist);
      fade = distFade * angleFade;
    }

    float dy = abs(p.y) / max(fwidth(p.y), 1e-5);
    float dx = abs(p.x) / max(fwidth(p.x), 1e-5);
    float axH = (1.0 - smoothstep(0.32, 1.12, dy)) * hAxisCol.a;
    float axV = (1.0 - smoothstep(0.32, 1.12, dx)) * vAxisCol.a;

    vec3 col = uGridColor.rgb;
    float alpha = gridA * fade;

    float axisMax = max(uFadeDistance, camRef * 18.0);
    float axisFade = uOrthoScale > 0.001
      ? 1.0
      : (1.0 - smoothstep(axisMax * 0.25, axisMax * 1.35, dist));

    if (axH > 0.001 && axH >= axV) {
      col = mix(col, hAxisCol.rgb, axH);
      alpha = max(alpha, axH * axisFade);
    } else if (axV > 0.001) {
      col = mix(col, vAxisCol.rgb, axV);
      alpha = max(alpha, axV * axisFade);
    }

    if (alpha < 0.004) {
      discard;
    }

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

export class InfiniteEditorGrid {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    const geometry = new THREE.PlaneGeometry(2400, 2400, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    this.material = new THREE.ShaderMaterial({
      vertexShader: INFINITE_GRID_VERT,
      fragmentShader: INFINITE_GRID_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uGridColor: { value: new THREE.Vector4(0.50, 0.50, 0.50, 0.44) },
        uSubgridColor: { value: new THREE.Vector4(0.50, 0.50, 0.50, 0.18) },
        uAxisXColor: { value: new THREE.Vector4(0.96, 0.20, 0.32, 0.92) },
        uAxisYColor: { value: new THREE.Vector4(0.53, 0.84, 0.01, 0.92) },
        uAxisZColor: { value: new THREE.Vector4(0.16, 0.55, 0.96, 0.92) },
        uFadeDistance: { value: 140.0 },
        uOrthoScale: { value: 0.0 },
        uPlaneMode: { value: 0 },
        uCameraPos: { value: new THREE.Vector3() },
      },
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.name = 'EditorInfiniteGrid3D';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.visible = false;
    markEditorHelper(this.mesh);
  }

  update(camera: THREE.Camera, planeMode: GridPlaneMode, orthoScale: number, visible: boolean): void {
    this.mesh.visible = visible;
    if (!visible) return;

    this.material.uniforms.uPlaneMode.value = planeMode;
    this.material.uniforms.uOrthoScale.value = orthoScale;
    this.material.uniforms.uCameraPos.value.copy(camera.position);

    if (planeMode === 1) {
      // XY plane (Front / Back ortho)
      this.mesh.rotation.set(Math.PI / 2, 0, 0);
      this.mesh.position.set(camera.position.x, camera.position.y, 0);
    } else if (planeMode === 2) {
      // ZY plane (Left / Right ortho)
      this.mesh.rotation.set(0, 0, Math.PI / 2);
      this.mesh.position.set(0, camera.position.y, camera.position.z);
    } else {
      // XZ ground plane (default)
      this.mesh.rotation.set(0, 0, 0);
      this.mesh.position.set(camera.position.x, 0.004, camera.position.z);
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 2. Fallback Procedural Editor Sky (Godot 4 default sky if scene has none)
// ---------------------------------------------------------------------------

export class FallbackEditorSky {
  readonly group: THREE.Group;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'EditorFallbackEnvironment';
    this.group.visible = false;

    const skyGeo = new THREE.SphereGeometry(280, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSkyTop: { value: new THREE.Color(0.385, 0.454, 0.55) },
        uSkyHorizon: { value: new THREE.Color(0.6463, 0.6558, 0.6708) },
        uGroundBottom: { value: new THREE.Color(0.2, 0.169, 0.133) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSkyTop;
        uniform vec3 uSkyHorizon;
        uniform vec3 uGroundBottom;
        varying vec3 vDir;
        void main() {
          float h = vDir.y;
          vec3 col = h >= 0.0
            ? mix(uSkyHorizon, uSkyTop, pow(clamp(h, 0.0, 1.0), 0.38))
            : mix(uSkyHorizon, uGroundBottom, pow(clamp(-h, 0.0, 1.0), 0.30));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(skyGeo, skyMat);
    dome.frustumCulled = false;
    dome.renderOrder = -1000;
    this.group.add(dome);
    this.geometries.push(skyGeo);
    this.materials.push(skyMat);

    const previewSun = new THREE.DirectionalLight(0xffffff, 1.0);
    previewSun.position.set(6, 12, 8);
    this.group.add(previewSun);

    const previewHemi = new THREE.HemisphereLight(0xa9bacf, 0x3a342c, 0.55);
    this.group.add(previewHemi);

    markEditorHelper(this.group);
  }

  update(camera: THREE.Camera, needsFallback: boolean): void {
    this.group.visible = needsFallback;
    if (needsFallback) {
      this.group.position.copy(camera.position);
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}

// ---------------------------------------------------------------------------
// 3. Warm-Orange Selection AABB Wireframe (1:1 with COL_SELECTION_ORANGE)
// ---------------------------------------------------------------------------

export class OrangeSelectionBox {
  readonly lines: THREE.LineSegments;
  private readonly positions: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.LineBasicMaterial;

  constructor() {
    // 12 AABB edges = 24 vertices
    this.positions = new Float32Array(24 * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.material = new THREE.LineBasicMaterial({
      color: COL_SELECTION_ORANGE,
      transparent: true,
      opacity: 0.94,
      toneMapped: false,
      depthTest: true,
    });
    this.lines = new THREE.LineSegments(this.geometry, this.material);
    this.lines.name = 'SelectionBox3D';
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 20;
    this.lines.visible = false;
    markEditorHelper(this.lines);
  }

  setFromBox(box: THREE.Box3 | null): void {
    if (!box || box.isEmpty()) {
      this.lines.visible = false;
      return;
    }
    const pad = 0.015;
    const x0 = box.min.x - pad;
    const y0 = box.min.y - pad;
    const z0 = box.min.z - pad;
    const x1 = box.max.x + pad;
    const y1 = box.max.y + pad;
    const z1 = box.max.z + pad;

    const segs: number[] = [
      // bottom
      x0, y0, z0, x1, y0, z0,
      x1, y0, z0, x1, y0, z1,
      x1, y0, z1, x0, y0, z1,
      x0, y0, z1, x0, y0, z0,
      // top
      x0, y1, z0, x1, y1, z0,
      x1, y1, z0, x1, y1, z1,
      x1, y1, z1, x0, y1, z1,
      x0, y1, z1, x0, y1, z0,
      // verticals
      x0, y0, z0, x0, y1, z0,
      x1, y0, z0, x1, y1, z0,
      x1, y0, z1, x1, y1, z1,
      x0, y0, z1, x0, y1, z1,
    ];
    this.positions.set(segs);
    const attr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.lines.visible = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class EditorDebugBoundsOverlay {
  readonly lines: THREE.LineSegments;
  private geometry: THREE.BufferGeometry;
  private readonly material: THREE.LineBasicMaterial;

  constructor() {
    this.geometry = new THREE.BufferGeometry();
    this.material = new THREE.LineBasicMaterial({
      color: 0x00b8e0,
      transparent: true,
      opacity: 0.72,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.lines = new THREE.LineSegments(this.geometry, this.material);
    this.lines.name = 'EditorDebugBoundsOverlay';
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 25;
    this.lines.visible = false;
    markEditorHelper(this.lines);
  }

  update(scene: THREE.Scene, visible: boolean): void {
    this.lines.visible = visible;
    if (!visible) return;

    const verts: number[] = [];
    const tmpBox = new THREE.Box3();
    const seen = new Set<THREE.Object3D>();
    scene.traverse((obj) => {
      if (obj === scene || isEditorHelper(obj) || !obj.visible) return;
      if (obj.userData.__summerSkyDome === true) return;
      const isEntityRoot = obj.userData.__summerEntityRoot === true;
      const isTopMesh =
        obj instanceof THREE.Mesh &&
        !seen.has(obj) &&
        !(obj.parent && obj.parent.userData.__summerEntityRoot === true);
      if (!isEntityRoot && !isTopMesh) return;

      if (isEntityRoot) {
        obj.traverse((child) => seen.add(child));
      }
      tmpBox.setFromObject(obj);
      if (tmpBox.isEmpty()) return;
      const pad = 0.015;
      const x0 = tmpBox.min.x - pad;
      const y0 = tmpBox.min.y - pad;
      const z0 = tmpBox.min.z - pad;
      const x1 = tmpBox.max.x + pad;
      const y1 = tmpBox.max.y + pad;
      const z1 = tmpBox.max.z + pad;
      verts.push(
        x0, y0, z0, x1, y0, z0,
        x1, y0, z0, x1, y0, z1,
        x1, y0, z1, x0, y0, z1,
        x0, y0, z1, x0, y0, z0,
        x0, y1, z0, x1, y1, z0,
        x1, y1, z0, x1, y1, z1,
        x1, y1, z1, x0, y1, z1,
        x0, y1, z1, x0, y1, z0,
        x0, y0, z0, x0, y1, z0,
        x1, y0, z0, x1, y1, z0,
        x1, y0, z1, x1, y1, z1,
        x0, y0, z1, x0, y1, z1,
      );
    });

    if (verts.length === 0) {
      this.lines.visible = false;
      return;
    }

    const nextGeo = new THREE.BufferGeometry();
    nextGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    this.geometry.dispose();
    this.geometry = nextGeo;
    this.lines.geometry = nextGeo;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 4. Constant-Screen-Size Interactive RGB Transform Gizmo (Q / W / E / R)
// ---------------------------------------------------------------------------

function makeGizmoMaterial(hex: number, opacity = 1.0): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: hex,
    transparent: opacity < 0.99,
    opacity,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

export class EditorTransformGizmo {
  readonly root: THREE.Group;
  private readonly moveRoot: THREE.Group;
  private readonly rotateRoot: THREE.Group;
  private readonly scaleRoot: THREE.Group;
  private readonly hitTargetsMove: THREE.Object3D[] = [];
  private readonly hitTargetsRotate: THREE.Object3D[] = [];
  private readonly hitTargetsScale: THREE.Object3D[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private toolMode: TransformToolMode = 'move';
  private activeAxis: GizmoAxis | null = null;
  private hoveredAxis: GizmoAxis | null = null;
  private readonly axisMats: Record<GizmoAxis, THREE.MeshBasicMaterial[]> = {
    x: [],
    y: [],
    z: [],
    xy: [],
    xz: [],
    yz: [],
  };

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'TransformGizmo3D';
    this.root.visible = false;

    this.moveRoot = new THREE.Group();
    this.rotateRoot = new THREE.Group();
    this.scaleRoot = new THREE.Group();
    this.root.add(this.moveRoot, this.rotateRoot, this.scaleRoot);

    this.buildMoveGizmo();
    this.buildRotateGizmo();
    this.buildScaleGizmo();
    this.setToolMode('move');

    this.root.traverse((obj) => {
      obj.renderOrder = 999;
    });
    markEditorHelper(this.root);
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private buildMoveGizmo(): void {
    const defs: Array<[GizmoAxis, number, THREE.Euler]> = [
      ['x', COL_AXIS_X_HEX, new THREE.Euler(0, 0, -Math.PI / 2)],
      ['y', COL_AXIS_Y_HEX, new THREE.Euler(0, 0, 0)],
      ['z', COL_AXIS_Z_HEX, new THREE.Euler(Math.PI / 2, 0, 0)],
    ];

    const shaftGeo = this.trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.85, 12));
    const coneGeo = this.trackGeo(new THREE.ConeGeometry(0.068, 0.24, 16));
    // Offset hit cylinder from gizmo origin so axes stay distinct and center clicks can cycle.
    const hitGeo = this.trackGeo(new THREE.CylinderGeometry(0.10, 0.10, 0.94, 8));
    const hitMat = this.trackMat(
      new THREE.MeshBasicMaterial({ visible: false, depthTest: false, depthWrite: false }),
    );

    for (const [axis, hex, rot] of defs) {
      const mat = this.trackMat(makeGizmoMaterial(hex));
      this.axisMats[axis].push(mat);

      const holder = new THREE.Group();
      holder.rotation.copy(rot);
      this.moveRoot.add(holder);

      const shaft = new THREE.Mesh(shaftGeo, mat);
      shaft.position.y = 0.425;
      holder.add(shaft);

      const cone = new THREE.Mesh(coneGeo, mat);
      cone.position.y = 0.96;
      holder.add(cone);

      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.position.y = 0.67;
      hit.userData.__gizmoAxis = axis;
      holder.add(hit);
      this.hitTargetsMove.push(hit);
    }

    // Interactive planar move quads matching scene_viewer.gd
    const quadGeo = this.trackGeo(new THREE.PlaneGeometry(0.20, 0.20));
    const quadHitGeo = this.trackGeo(new THREE.PlaneGeometry(0.24, 0.24));
    const quadHitMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        visible: false,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    const planes: Array<[GizmoAxis, THREE.Vector3, THREE.Euler, number]> = [
      ['xy', new THREE.Vector3(0.32, 0.32, 0), new THREE.Euler(0, 0, 0), COL_AXIS_Z_HEX],
      ['xz', new THREE.Vector3(0.32, 0, 0.32), new THREE.Euler(Math.PI / 2, 0, 0), COL_AXIS_Y_HEX],
      ['yz', new THREE.Vector3(0, 0.32, 0.32), new THREE.Euler(0, Math.PI / 2, 0), COL_AXIS_X_HEX],
    ];
    for (const [planeAxis, pos, rot, hex] of planes) {
      const mat = this.trackMat(makeGizmoMaterial(hex, 0.34));
      this.axisMats[planeAxis].push(mat);

      const q = new THREE.Mesh(quadGeo, mat);
      q.position.copy(pos);
      q.rotation.copy(rot);
      this.moveRoot.add(q);

      const hit = new THREE.Mesh(quadHitGeo, quadHitMat);
      hit.position.copy(pos);
      hit.rotation.copy(rot);
      hit.userData.__gizmoAxis = planeAxis;
      this.moveRoot.add(hit);
      this.hitTargetsMove.push(hit);
    }
  }

  private buildRotateGizmo(): void {
    const ringGeo = this.trackGeo(new THREE.TorusGeometry(0.975, 0.02, 8, 48));
    const hitRingGeo = this.trackGeo(new THREE.TorusGeometry(0.975, 0.11, 8, 24));
    const hitMat = this.trackMat(
      new THREE.MeshBasicMaterial({ visible: false, depthTest: false, depthWrite: false }),
    );
    const defs: Array<[GizmoAxis, number, THREE.Euler]> = [
      ['x', COL_AXIS_X_HEX, new THREE.Euler(0, Math.PI / 2, 0)],
      ['y', COL_AXIS_Y_HEX, new THREE.Euler(Math.PI / 2, 0, 0)],
      ['z', COL_AXIS_Z_HEX, new THREE.Euler(0, 0, 0)],
    ];

    for (const [axis, hex, rot] of defs) {
      const mat = this.trackMat(makeGizmoMaterial(hex, 0.94));
      this.axisMats[axis].push(mat);

      const ring = new THREE.Mesh(ringGeo, mat);
      ring.rotation.copy(rot);
      this.rotateRoot.add(ring);

      const hit = new THREE.Mesh(hitRingGeo, hitMat);
      hit.rotation.copy(rot);
      hit.userData.__gizmoAxis = axis;
      this.rotateRoot.add(hit);
      this.hitTargetsRotate.push(hit);
    }
  }

  private buildScaleGizmo(): void {
    const defs: Array<[GizmoAxis, number, THREE.Euler]> = [
      ['x', COL_AXIS_X_HEX, new THREE.Euler(0, 0, -Math.PI / 2)],
      ['y', COL_AXIS_Y_HEX, new THREE.Euler(0, 0, 0)],
      ['z', COL_AXIS_Z_HEX, new THREE.Euler(Math.PI / 2, 0, 0)],
    ];
    const shaftGeo = this.trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.88, 12));
    const tipGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.11, 0.11));
    const hitGeo = this.trackGeo(new THREE.CylinderGeometry(0.10, 0.10, 0.90, 8));
    const hitMat = this.trackMat(
      new THREE.MeshBasicMaterial({ visible: false, depthTest: false, depthWrite: false }),
    );

    for (const [axis, hex, rot] of defs) {
      const mat = this.trackMat(makeGizmoMaterial(hex));
      this.axisMats[axis].push(mat);

      const holder = new THREE.Group();
      holder.rotation.copy(rot);
      this.scaleRoot.add(holder);

      const shaft = new THREE.Mesh(shaftGeo, mat);
      shaft.position.y = 0.44;
      holder.add(shaft);

      const tip = new THREE.Mesh(tipGeo, mat);
      tip.position.y = 0.94;
      holder.add(tip);

      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.position.y = 0.65;
      hit.userData.__gizmoAxis = axis;
      holder.add(hit);
      this.hitTargetsScale.push(hit);
    }
  }

  getToolMode(): TransformToolMode {
    return this.toolMode;
  }

  setToolMode(mode: TransformToolMode): void {
    this.toolMode = mode;
    this.moveRoot.visible = mode === 'move';
    this.rotateRoot.visible = mode === 'rotate';
    this.scaleRoot.visible = mode === 'scale';
  }

  setHighlightedAxis(hovered: GizmoAxis | null, active: GizmoAxis | null): void {
    if (this.hoveredAxis === hovered && this.activeAxis === active) return;
    this.hoveredAxis = hovered;
    this.activeAxis = active;
    const baseColors: Record<GizmoAxis, number> = {
      x: COL_AXIS_X_HEX,
      y: COL_AXIS_Y_HEX,
      z: COL_AXIS_Z_HEX,
      xy: COL_AXIS_Z_HEX,
      xz: COL_AXIS_Y_HEX,
      yz: COL_AXIS_X_HEX,
    };
    for (const axis of ['x', 'y', 'z', 'xy', 'xz', 'yz'] as const) {
      const lit = axis === active || axis === hovered;
      const color = lit ? 0xfff08a : baseColors[axis];
      const isPlane = axis.length === 2;
      for (const mat of this.axisMats[axis]) {
        mat.color.setHex(color);
        if (isPlane) {
          mat.opacity = lit ? 0.72 : 0.34;
        }
      }
    }
  }

  update(target: THREE.Object3D | null, camera: THREE.Camera, orthoHalfHeight: number, visible: boolean): void {
    if (!visible || !target || this.toolMode === 'select') {
      this.root.visible = false;
      return;
    }
    target.updateWorldMatrix(true, false);
    const worldPos = new THREE.Vector3();
    target.getWorldPosition(worldPos);
    this.root.position.copy(worldPos);
    if (this.toolMode === 'scale') {
      target.getWorldQuaternion(this.root.quaternion);
    } else {
      this.root.quaternion.identity();
    }

    // Constant screen-space size matching Godot 4's gizmo scale (~15% viewport height)
    let scale = 1.0;
    if (camera instanceof THREE.OrthographicCamera) {
      scale = Math.max(0.25, orthoHalfHeight * 0.28);
    } else {
      const dist = camera.position.distanceTo(worldPos);
      scale = Math.max(0.22, dist * 0.16);
    }
    this.root.scale.setScalar(scale);
    this.root.visible = true;
    this.root.updateMatrixWorld(true);
  }

  pickAxis(ndc: THREE.Vector2, camera: THREE.Camera): GizmoAxis | null {
    if (!this.root.visible || this.toolMode === 'select') return null;
    const targets =
      this.toolMode === 'move'
        ? this.hitTargetsMove
        : this.toolMode === 'rotate'
          ? this.hitTargetsRotate
          : this.hitTargetsScale;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    const axis = hits[0].object.userData.__gizmoAxis as GizmoAxis | undefined;
    return axis ?? null;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}

// ---------------------------------------------------------------------------
// 5. Built-In 3D Node Gizmos (Cameras + Directional / Point / Spot Lights)
// ---------------------------------------------------------------------------

interface NodeGizmoEntry {
  target: THREE.Object3D;
  gizmo: THREE.Object3D;
  selectedOnly?: THREE.Object3D;
}

export class EditorNodeGizmos {
  readonly root: THREE.Group;
  private entries: NodeGizmoEntry[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'NodeGizmos3D';
    this.root.visible = false;
    markEditorHelper(this.root);
  }

  private clear(): void {
    while (this.root.children.length > 0) {
      this.root.remove(this.root.children[0]);
    }
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.entries = [];
  }

  private makeLine(points: THREE.Vector3[], hex: number, opacity = 0.9): THREE.LineSegments {
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({
      color: hex,
      transparent: opacity < 0.99,
      opacity,
      toneMapped: false,
    });
    this.geometries.push(geo);
    this.materials.push(mat);
    const segs = new THREE.LineSegments(geo, mat);
    segs.frustumCulled = false;
    segs.renderOrder = 15;
    return segs;
  }

  private buildCameraFrustumGizmo(cam: THREE.Camera): THREE.Group {
    const g = new THREE.Group();
    const fov = cam instanceof THREE.PerspectiveCamera ? THREE.MathUtils.degToRad(cam.fov) : Math.PI / 4;
    const aspect = cam instanceof THREE.PerspectiveCamera ? cam.aspect : 16 / 9;
    const d = 1.05;
    const h = Math.min(Math.tan(fov * 0.5) * d, 0.82);
    const w = Math.min(h * aspect, 1.28);

    const o = new THREE.Vector3(0, 0, 0);
    const tl = new THREE.Vector3(-w, h, -d);
    const tr = new THREE.Vector3(w, h, -d);
    const bl = new THREE.Vector3(-w, -h, -d);
    const br = new THREE.Vector3(w, -h, -d);
    const upTip = new THREE.Vector3(0, h * 1.45, -d);
    const upL = new THREE.Vector3(-w * 0.28, h * 1.04, -d);
    const upR = new THREE.Vector3(w * 0.28, h * 1.04, -d);

    g.add(
      this.makeLine(
        [
          o, tl, o, tr, o, bl, o, br,
          tl, tr, tr, br, br, bl, bl, tl,
          upL, upTip, upTip, upR, upR, upL,
        ],
        COL_CAMERA_GIZMO,
        0.92,
      ),
    );
    return g;
  }

  private buildDirectionalLightGizmo(): THREE.Group {
    const g = new THREE.Group();
    const pts: THREE.Vector3[] = [];
    const r = 0.24;
    const segs = 16;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      pts.push(
        new THREE.Vector3(Math.cos(a0) * r, Math.sin(a0) * r, 0),
        new THREE.Vector3(Math.cos(a1) * r, Math.sin(a1) * r, 0),
      );
    }
    // Parallel rays along +Z (Three.js Object3D.lookAt aims +Z toward light target)
    for (const [rx, ry] of [
      [0, 0],
      [r * 0.72, 0],
      [-r * 0.72, 0],
      [0, r * 0.72],
      [0, -r * 0.72],
    ]) {
      pts.push(new THREE.Vector3(rx, ry, 0.08), new THREE.Vector3(rx, ry, 1.35));
    }
    g.add(this.makeLine(pts, COL_LIGHT_GIZMO, 0.88));
    return g;
  }

  private buildPointLightIcon(): THREE.Group {
    const g = new THREE.Group();
    const pts: THREE.Vector3[] = [];
    const r = 0.18;
    const segs = 16;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      pts.push(
        new THREE.Vector3(Math.cos(a0) * r, Math.sin(a0) * r, 0),
        new THREE.Vector3(Math.cos(a1) * r, Math.sin(a1) * r, 0),
        new THREE.Vector3(Math.cos(a0) * r, 0, Math.sin(a0) * r),
        new THREE.Vector3(Math.cos(a1) * r, 0, Math.sin(a1) * r),
      );
    }
    g.add(this.makeLine(pts, COL_LIGHT_GIZMO, 0.88));
    return g;
  }

  private buildPointLightRange(range: number): THREE.Group {
    const g = new THREE.Group();
    const r = Math.max(range, 0.5);
    const pts: THREE.Vector3[] = [];
    const segs = 32;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      pts.push(
        new THREE.Vector3(Math.cos(a0) * r, Math.sin(a0) * r, 0),
        new THREE.Vector3(Math.cos(a1) * r, Math.sin(a1) * r, 0),
        new THREE.Vector3(Math.cos(a0) * r, 0, Math.sin(a0) * r),
        new THREE.Vector3(Math.cos(a1) * r, 0, Math.sin(a1) * r),
        new THREE.Vector3(0, Math.cos(a0) * r, Math.sin(a0) * r),
        new THREE.Vector3(0, Math.cos(a1) * r, Math.sin(a1) * r),
      );
    }
    g.add(this.makeLine(pts, COL_LIGHT_GIZMO, 0.34));
    g.visible = false;
    return g;
  }

  rebuild(scene: THREE.Scene, playCamera: THREE.Camera): void {
    this.clear();

    // Always show the game's play camera frustum in Scene View
    const camGizmo = this.buildCameraFrustumGizmo(playCamera);
    this.root.add(camGizmo);
    this.entries.push({ target: playCamera, gizmo: camGizmo });

    scene.traverse((obj) => {
      if (isEditorHelper(obj)) return;
      if (obj instanceof THREE.DirectionalLight) {
        const g = this.buildDirectionalLightGizmo();
        this.root.add(g);
        this.entries.push({ target: obj, gizmo: g });
      } else if (obj instanceof THREE.PointLight) {
        const icon = this.buildPointLightIcon();
        const range = obj.distance > 0 ? this.buildPointLightRange(obj.distance) : undefined;
        this.root.add(icon);
        if (range) this.root.add(range);
        this.entries.push({ target: obj, gizmo: icon, selectedOnly: range });
      } else if (obj instanceof THREE.SpotLight) {
        const icon = this.buildPointLightIcon();
        const range = obj.distance > 0 ? this.buildPointLightRange(obj.distance) : undefined;
        this.root.add(icon);
        if (range) this.root.add(range);
        this.entries.push({ target: obj, gizmo: icon, selectedOnly: range });
      } else if (obj instanceof THREE.Camera && obj !== playCamera) {
        const g = this.buildCameraFrustumGizmo(obj);
        this.root.add(g);
        this.entries.push({ target: obj, gizmo: g });
      }
    });

    markEditorHelper(this.root);
  }

  sync(selected: THREE.Object3D | null, activeCamera: THREE.Camera, visible: boolean): void {
    this.root.visible = visible;
    if (!visible) return;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const targetPos = new THREE.Vector3();

    for (const entry of this.entries) {
      entry.target.updateWorldMatrix(true, false);
      entry.target.getWorldPosition(pos);
      entry.gizmo.position.copy(pos);

      if (entry.target instanceof THREE.Camera) {
        // Hide camera frustum wireframe if the editor camera is sitting right on top of it
        entry.gizmo.visible = activeCamera.position.distanceTo(pos) > 1.8;
        entry.target.getWorldQuaternion(quat);
        entry.gizmo.quaternion.copy(quat);
      } else if (entry.target instanceof THREE.DirectionalLight) {
        entry.gizmo.visible = true;
        entry.target.target.updateWorldMatrix(true, false);
        entry.target.target.getWorldPosition(targetPos);
        entry.gizmo.lookAt(targetPos);
      } else {
        entry.gizmo.visible = true;
        entry.target.getWorldQuaternion(quat);
        entry.gizmo.quaternion.copy(quat);
      }

      if (entry.selectedOnly) {
        entry.selectedOnly.position.copy(pos);
        entry.selectedOnly.visible =
          selected !== null &&
          (entry.target === selected || isDescendant(entry.target, selected));
      }
    }
  }

  dispose(): void {
    this.clear();
  }
}

function isDescendant(obj: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (curr === ancestor) return true;
    curr = curr.parent;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 6. Viewport HUD Overlay: Top-Left View Button + Top-Right XYZ Rotation Gizmo
//    + Subtle Bottom-Left Selection Tool Hint (1:1 with scene_viewer.gd)
// ---------------------------------------------------------------------------

export interface ViewportHudCallbacks {
  onToggleProjection: () => void;
  onSnapAxis: (axisId: number) => void; // 0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z
  onOrbitDrag: (dx: number, dy: number) => void;
}

interface ProjectedOrb {
  id: number;
  x: number;
  y: number;
  depth: number;
  rgb: readonly [number, number, number];
  label: string;
  positive: boolean;
}

const GIZMO_SIZE = 96;
const ARM_LEN = 30;
const POS_RADIUS = 9.5;
const NEG_RADIUS = 7.2;
const HIT_PAD = 2.5;

export interface RotationGizmoCanvasMetrics {
  cssSize: number;
  backingSize: number;
  dpr: number;
}

export function computeRotationGizmoCanvasMetrics(rawDpr: number): RotationGizmoCanvasMetrics {
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const dpr = Math.max(1, Math.min(safeDpr, 3));
  return {
    cssSize: GIZMO_SIZE,
    backingSize: Math.round(GIZMO_SIZE * dpr),
    dpr,
  };
}

export class EditorViewportHud {
  private readonly container: HTMLDivElement;
  private readonly viewButton: HTMLButtonElement;
  private readonly toolHint: HTMLDivElement;
  private readonly gizmoCanvas: HTMLCanvasElement;
  private readonly gizmoCtx: CanvasRenderingContext2D | null;
  private readonly callbacks: ViewportHudCallbacks;

  private lastDpr = 0;
  private hovered = false;
  private hoveredAxis = -1;
  private dragging = false;
  private dragMoved = false;
  private pressX = 0;
  private pressY = 0;
  private lastX = 0;
  private lastY = 0;
  private lastOrbs: ProjectedOrb[] = [];
  private visible = false;

  constructor(mount: HTMLElement, callbacks: ViewportHudCallbacks) {
    this.callbacks = callbacks;

    this.container = document.createElement('div');
    Object.assign(this.container.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '20',
      display: 'none',
      userSelect: 'none',
      webkitUserSelect: 'none',
    });

    // Top-left clickable "[Perspective]" button (exact match with _view_button_3d)
    this.viewButton = document.createElement('button');
    this.viewButton.type = 'button';
    this.viewButton.textContent = 'Perspective';
    Object.assign(this.viewButton.style, {
      position: 'absolute',
      top: '6px',
      left: '10px',
      padding: '3px 6px',
      margin: '0',
      background: 'transparent',
      border: 'none',
      outline: 'none',
      cursor: 'pointer',
      pointerEvents: 'auto',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontSize: '13px',
      fontWeight: '500',
      color: 'rgba(242, 245, 250, 0.88)',
      textShadow: '0 1px 2px rgba(0, 0, 0, 0.72), 0 0 4px rgba(0, 0, 0, 0.55)',
    });
    this.viewButton.addEventListener('mouseenter', () => {
      this.viewButton.style.color = 'rgba(255, 255, 255, 1)';
    });
    this.viewButton.addEventListener('mouseleave', () => {
      this.viewButton.style.color = 'rgba(242, 245, 250, 0.88)';
    });
    this.viewButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleProjection();
    });
    this.container.appendChild(this.viewButton);

    // Subtle bottom-left tool hint when a node is selected (exact match with _tool_label_3d)
    this.toolHint = document.createElement('div');
    Object.assign(this.toolHint.style, {
      position: 'absolute',
      left: '14px',
      bottom: '10px',
      pointerEvents: 'none',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontSize: '11px',
      fontWeight: '400',
      color: 'rgba(235, 240, 247, 0.78)',
      textShadow: '1px 1px 2px rgba(0, 0, 0, 0.75)',
    });
    this.container.appendChild(this.toolHint);

    // Top-right constant 96×96 CSS-px XYZ Rotation Gizmo canvas (1:1 match with RotationGizmoControl)
    this.gizmoCanvas = document.createElement('canvas');
    Object.assign(this.gizmoCanvas.style, {
      position: 'absolute',
      top: '10px',
      right: '12px',
      width: `${GIZMO_SIZE}px`,
      height: `${GIZMO_SIZE}px`,
      minWidth: `${GIZMO_SIZE}px`,
      maxWidth: `${GIZMO_SIZE}px`,
      minHeight: `${GIZMO_SIZE}px`,
      maxHeight: `${GIZMO_SIZE}px`,
      boxSizing: 'content-box',
      transform: 'none',
      cursor: 'pointer',
      pointerEvents: 'auto',
    });
    this.gizmoCtx = this.gizmoCanvas.getContext('2d');
    this.syncCanvasDpr();

    this.gizmoCanvas.addEventListener('pointerenter', () => {
      this.hovered = true;
    });
    this.gizmoCanvas.addEventListener('pointerleave', () => {
      this.hovered = false;
      this.hoveredAxis = -1;
    });
    this.gizmoCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      this.dragging = true;
      this.dragMoved = false;
      this.pressX = e.clientX;
      this.pressY = e.clientY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.gizmoCanvas.setPointerCapture(e.pointerId);
    });
    this.gizmoCanvas.addEventListener('pointermove', (e) => {
      const rect = this.gizmoCanvas.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (this.dragging) {
        e.stopPropagation();
        const locked = document.pointerLockElement === this.gizmoCanvas;
        const dx = locked ? e.movementX : e.clientX - this.lastX;
        const dy = locked ? e.movementY : e.clientY - this.lastY;
        if (!this.dragMoved && Math.hypot(e.clientX - this.pressX, e.clientY - this.pressY) > 3) {
          this.dragMoved = true;
          try {
            const lockRes = this.gizmoCanvas.requestPointerLock?.() as unknown as
              | Promise<void>
              | undefined;
            if (lockRes && typeof lockRes.catch === 'function') {
              lockRes.catch(() => {});
            }
          } catch {
            // Pointer capture still streams orbit drags if pointer lock is unavailable.
          }
        }
        if (this.dragMoved) {
          this.callbacks.onOrbitDrag(dx, dy);
        }
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      } else {
        this.hoveredAxis = this.hitTestOrb(lx, ly);
      }
    });
    const finishGizmoDrag = (e: PointerEvent, allowClick: boolean): void => {
      if (!this.dragging) return;
      if (allowClick && e.button !== 0) return;
      e.stopPropagation();
      if (this.gizmoCanvas.hasPointerCapture(e.pointerId)) {
        this.gizmoCanvas.releasePointerCapture(e.pointerId);
      }
      if (document.pointerLockElement === this.gizmoCanvas) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore if pointer lock is unsupported.
        }
      }
      const wasClick = allowClick && !this.dragMoved;
      this.dragging = false;
      this.dragMoved = false;
      if (wasClick) {
        const rect = this.gizmoCanvas.getBoundingClientRect();
        const hit = this.hitTestOrb(e.clientX - rect.left, e.clientY - rect.top);
        if (hit >= 0) {
          this.callbacks.onSnapAxis(hit);
        } else {
          this.callbacks.onToggleProjection();
        }
      }
    };
    this.gizmoCanvas.addEventListener('pointerup', (e) => finishGizmoDrag(e, true));
    this.gizmoCanvas.addEventListener('pointercancel', (e) => finishGizmoDrag(e, false));

    this.container.appendChild(this.gizmoCanvas);
    mount.appendChild(this.container);
  }

  private syncCanvasDpr(): void {
    const metrics = computeRotationGizmoCanvasMetrics(window.devicePixelRatio || 1);
    if (Math.abs(metrics.dpr - this.lastDpr) < 0.001) return;
    this.lastDpr = metrics.dpr;
    this.gizmoCanvas.width = metrics.backingSize;
    this.gizmoCanvas.height = metrics.backingSize;
    if (this.gizmoCtx) {
      this.gizmoCtx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
    }
  }

  private hitTestOrb(lx: number, ly: number): number {
    for (let i = this.lastOrbs.length - 1; i >= 0; i--) {
      const orb = this.lastOrbs[i];
      const r = (orb.positive ? POS_RADIUS : NEG_RADIUS) + HIT_PAD;
      if (Math.hypot(orb.x - lx, orb.y - ly) <= r) {
        return orb.id;
      }
    }
    return -1;
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.container.style.display = visible ? 'block' : 'none';
  }

  setLabels(viewLabel: string, toolHint: string): void {
    if (this.viewButton.textContent !== viewLabel) {
      this.viewButton.textContent = viewLabel;
    }
    if (this.toolHint.textContent !== toolHint) {
      this.toolHint.textContent = toolHint;
    }
  }

  renderGizmo(camera: THREE.Camera): void {
    if (!this.visible || !this.gizmoCtx) return;
    this.syncCanvasDpr();
    const ctx = this.gizmoCtx;
    ctx.clearRect(0, 0, GIZMO_SIZE, GIZMO_SIZE);

    const cx = GIZMO_SIZE * 0.5;
    const cy = GIZMO_SIZE * 0.5;

    if (this.hovered || this.dragging) {
      ctx.beginPath();
      ctx.arc(cx, cy, GIZMO_SIZE * 0.46, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(28, 28, 33, 0.42)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.stroke();
    }

    const invQuat = camera.quaternion.clone().invert();
    const defs: Array<[number, THREE.Vector3, readonly [number, number, number], string, boolean]> = [
      [0, new THREE.Vector3(1, 0, 0), COL_AXIS_X_CSS, 'X', true],
      [1, new THREE.Vector3(-1, 0, 0), COL_AXIS_X_CSS, '', false],
      [2, new THREE.Vector3(0, 1, 0), COL_AXIS_Y_CSS, 'Y', true],
      [3, new THREE.Vector3(0, -1, 0), COL_AXIS_Y_CSS, '', false],
      [4, new THREE.Vector3(0, 0, 1), COL_AXIS_Z_CSS, 'Z', true],
      [5, new THREE.Vector3(0, 0, -1), COL_AXIS_Z_CSS, '', false],
    ];

    const orbs: ProjectedOrb[] = defs.map(([id, vec, rgb, label, positive]) => {
      const v = vec.clone().applyQuaternion(invQuat);
      return {
        id,
        x: cx + v.x * ARM_LEN,
        y: cy - v.y * ARM_LEN,
        depth: v.z,
        rgb,
        label,
        positive,
      };
    });
    orbs.sort((a, b) => a.depth - b.depth);
    this.lastOrbs = orbs;

    ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const orb of orbs) {
      const isHov = orb.id === this.hoveredAxis;
      const dim = orb.depth >= -0.05 ? 1.0 : 0.68;
      const r = Math.round(orb.rgb[0] * dim);
      const g = Math.round(orb.rgb[1] * dim);
      const b = Math.round(orb.rgb[2] * dim);

      if (orb.positive) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(orb.x, orb.y);
        ctx.lineWidth = 2;
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.92)`;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(orb.x, orb.y, POS_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.96)`;
        ctx.fill();

        if (isHov) {
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, POS_RADIUS + 1.2, 0, Math.PI * 2);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.stroke();
        }

        if (orb.label) {
          ctx.fillStyle = 'rgba(20, 20, 25, 0.95)';
          ctx.fillText(orb.label, orb.x, orb.y + 0.5);
        }
      } else {
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, NEG_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = isHov ? `rgba(${r}, ${g}, ${b}, 0.96)` : 'rgba(36, 36, 41, 0.62)';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
        ctx.stroke();

        if (isHov) {
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, NEG_RADIUS + 1.2, 0, Math.PI * 2);
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.stroke();
        }
      }
    }
  }

  dispose(): void {
    if (typeof document !== 'undefined' && document.pointerLockElement === this.gizmoCanvas) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore if pointer lock is unsupported.
      }
    }
    this.container.remove();
  }
}
