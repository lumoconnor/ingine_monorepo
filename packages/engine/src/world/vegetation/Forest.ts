import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Component } from '../../entities/Component';
import { Ambience } from '../../render/ambience';
import { RAPIER } from '../../physics/PhysicsWorld';

/** One tree (or bush) in the world. */
export interface TreeInstance {
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  /** Index into the forest's kinds. */
  kind: number;
  scale: number;
  yaw: number;
  /** 0..1, picks a shade of the kind's colours. */
  tint: number;
}

export interface TreeKind {
  /** One geometry with vertex colours, base at y = 0, for scale 1. */
  geometry: THREE.BufferGeometry;
  /** The same tree with fewer triangles, for regions further than `detailDistance`. */
  far?: THREE.BufferGeometry;
  /** Trunk collider for scale 1 (none for bushes). */
  trunk?: { radius: number; height: number };
}

export interface ForestOptions {
  kinds: TreeKind[];
  trees: TreeInstance[];
  /** Side of a drawing region, metres: one instanced mesh per kind per region. Default 128. */
  region?: number;
  /** Trunks get colliders within this distance of the focus. Default 70 m. */
  colliderRadius?: number;
  /** Regions further than this aren't drawn (the fog has them by then). Default 1100 m. */
  drawDistance?: number;
  /** Regions within this distance cast shadows. Default 70 m (the shadow map covers about 45). */
  shadowDistance?: number;
  /** Regions further than this use each kind's `far` shape. Default 60 m. */
  detailDistance?: number;
  /** Nothing sways: for stones. */
  still?: boolean;
  focus: () => THREE.Vector3 | undefined;
}

/** Collider cells, metres. */
const CELL = 32;

/** Leaves and trunks: the higher up a vertex, the more it moves in the wind, each tree in its own time. */
function swayingMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = Ambience.time;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec2 root = instanceMatrix[3].xz;
        float h = max(position.y - 1.4, 0.0);
        float gust = sin(uTime * 0.9 + root.x * 0.05 + root.y * 0.04) + 0.5 * sin(uTime * 2.3 + root.x);
        transformed.xz += vec2(0.011, 0.007) * h * gust;
        transformed.y += sin(uTime * 2.6 + position.x * 3.0 + position.z * 2.0 + root.x) * 0.012 * min(h, 1.0);
      #endif`,
    );
  };
  return m;
}

/**
 * A whole map's worth of trees. Drawn as instanced meshes per region (so
 * regions behind you are culled), with trunk colliders only near the focus,
 * added and dropped as it moves, like the terrain's.
 */
export class Forest extends Component {
  /** Live trunk colliders (tests). */
  colliderCount = 0;
  readonly root = new THREE.Group();

  private cells = new Map<string, TreeInstance[]>();
  private regionMeshes: { mesh: THREE.InstancedMesh; kind: TreeKind; x: number; z: number; r: number }[] = [];
  private visTimer = 0;
  private bodies = new Map<string, RAPIER.RigidBody>();
  private material: THREE.MeshStandardMaterial;

  constructor(private o: ForestOptions) {
    super();
    this.material = o.still ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }) : swayingMaterial();
  }

  onAttach(): void {
    const R = this.o.region ?? 128;
    const regions = new Map<string, TreeInstance[][]>();
    for (const t of this.o.trees) {
      const key = `${Math.floor(t.x / R)},${Math.floor(t.z / R)}`;
      let byKind = regions.get(key);
      if (!byKind) regions.set(key, (byKind = this.o.kinds.map(() => [])));
      byKind[t.kind].push(t);
      if (this.o.kinds[t.kind].trunk) {
        const ck = `${Math.floor(t.x / CELL)},${Math.floor(t.z / CELL)}`;
        let cell = this.cells.get(ck);
        if (!cell) this.cells.set(ck, (cell = []));
        cell.push(t);
      }
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    for (const byKind of regions.values()) {
      byKind.forEach((list, k) => {
        if (!list.length) return;
        const mesh = new THREE.InstancedMesh(this.o.kinds[k].geometry, this.material, list.length);
        // Small things sink in by less.
        const sink = this.o.still ? 0 : 0.15;
        list.forEach((t, i) => {
          q.setFromAxisAngle(up, t.yaw);
          mesh.setMatrixAt(i, m.compose(p.set(t.x, t.y - sink, t.z), q, s.setScalar(t.scale)));
          // A little light/dark variety between trees.
          const v = 0.82 + t.tint * 0.3;
          mesh.setColorAt(i, c.setRGB(v, v, v * (0.95 + t.tint * 0.1)));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.root.add(mesh);
        const bs = mesh.boundingSphere!;
        this.regionMeshes.push({ mesh, kind: this.o.kinds[k], x: bs.center.x, z: bs.center.z, r: bs.radius });
      });
    }
    this.entity.object3d.add(this.root);
  }

  onDetach(): void {
    for (const b of this.bodies.values()) this.game.physics.world.removeRigidBody(b);
    this.bodies.clear();
    this.root.removeFromParent();
  }

  /** Regions: hide far ones, and only near ones cast shadows. Checked a few times a second. */
  update(time: { delta: number }): void {
    this.visTimer -= time.delta;
    if (this.visTimer > 0) return;
    this.visTimer = 0.4;
    const f = this.o.focus();
    if (!f) return;
    const far = this.o.drawDistance ?? 1100;
    const detail = this.o.detailDistance ?? 60;
    const shadow = this.o.shadowDistance ?? 70;
    for (const m of this.regionMeshes) {
      const d = Math.max(0, Math.hypot(m.x - f.x, m.z - f.z) - m.r);
      m.mesh.visible = d < far;
      m.mesh.geometry = d < detail || !m.kind.far ? m.kind.geometry : m.kind.far;
      m.mesh.castShadow = d < shadow;
    }
  }

  fixedUpdate(): void {
    const f = this.o.focus();
    if (!f) return;
    const r = this.o.colliderRadius ?? 70;
    const keep = r + CELL;
    const world = this.game.physics.world;
    // Drop cells left behind.
    for (const [key, body] of this.bodies) {
      const [cx, cz] = key.split(',').map(Number);
      if (Math.hypot((cx + 0.5) * CELL - f.x, (cz + 0.5) * CELL - f.z) > keep + CELL) {
        this.colliderCount -= body.numColliders();
        world.removeRigidBody(body);
        this.bodies.delete(key);
      }
    }
    // Add cells coming into range.
    const n = Math.ceil(r / CELL) + 1;
    const fx = Math.floor(f.x / CELL);
    const fz = Math.floor(f.z / CELL);
    for (let dz = -n; dz <= n; dz++) {
      for (let dx = -n; dx <= n; dx++) {
        const key = `${fx + dx},${fz + dz}`;
        if (this.bodies.has(key)) continue;
        const trees = this.cells.get(key);
        if (!trees) continue;
        if (Math.hypot((fx + dx + 0.5) * CELL - f.x, (fz + dz + 0.5) * CELL - f.z) > r + CELL * 0.71) continue;
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        for (const t of trees) {
          const tr = this.o.kinds[t.kind].trunk!;
          const h = tr.height * t.scale;
          world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, tr.radius * t.scale).setTranslation(t.x, t.y + h / 2 - 0.3, t.z), body);
        }
        this.colliderCount += trees.length;
        this.bodies.set(key, body);
      }
    }
  }
}

// --- Tree models -------------------------------------------------------

function colored(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

const _v = new THREE.Vector3();

/** A repeatable 0..1 for shaping trees. */
const jit = (n: number) => {
  const h = Math.sin(n * 91.17 + 4.3) * 43758.5453;
  return h - Math.floor(h);
};

/**
 * A lump of leaves: a rough ball whose normals point out from the middle of
 * the whole crown, so many lumps shade as one soft mass, darker underneath.
 */
function leafBall(r: number, x: number, y: number, z: number, crown: THREE.Vector3, color: number, seed: number, detail = 1): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color(color);
  for (let i = 0; i < p.count; i++) {
    _v.fromBufferAttribute(p, i);
    // Shared corners move together: the wobble depends only on where the vertex is.
    const k = 1 + 0.2 * Math.sin(_v.x * 4.1 / r + seed * 5) * Math.cos(_v.z * 3.7 / r + seed) + 0.1 * Math.sin(_v.y * 5.3 / r + seed * 2);
    _v.multiplyScalar(k);
    _v.y *= 0.82;
    const under = _v.y / r;
    _v.set(_v.x + x, _v.y + y, _v.z + z);
    p.setXYZ(i, _v.x, _v.y, _v.z);
    const shade = THREE.MathUtils.clamp(0.78 + under * 0.34 + (jit(Math.round(_v.x * 9) + Math.round(_v.z * 9) * 31) - 0.5) * 0.16, 0.4, 1.25);
    col[i * 3] = c.r * shade * (1 + under * 0.1);
    col[i * 3 + 1] = c.g * shade;
    col[i * 3 + 2] = c.b * shade * 0.95;
    _v.sub(crown).normalize();
    n.setXYZ(i, _v.x * 0.75, _v.y * 0.75 + 0.3, _v.z * 0.75);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g;
}

function trunkPiece(bottom: number, top: number, h: number, color: number, sides = 7): THREE.BufferGeometry {
  return colored(new THREE.CylinderGeometry(top, bottom, h, sides, 1, true).translate(0, h / 2, 0), color);
}

/** A conifer: drooping, ragged skirts of branches on a bare trunk. ~9.5 m tall at scale 1. */
export function pineGeometry(far = false, trunk = 0x5f4632, needles = 0x3a6b42): THREE.BufferGeometry {
  const parts = [trunkPiece(0.24, 0.1, 5, trunk, 6)];
  const c = new THREE.Color(needles);
  const tiers = far ? 4 : 6;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = 1.7 + f * 5.6;
    const r = 2.25 * (1 - f * 0.78);
    const h = 2.3 - f * 0.4;
    const sides = far ? 6 : 11;
    const pos: number[] = [];
    const nor: number[] = [];
    const col: number[] = [];
    // Points between long and short branch ends, the long ones hanging lower.
    const rim = Array.from({ length: sides * 2 }, (_, i) => {
      const a = (i / (sides * 2)) * Math.PI * 2 + t * 0.9;
      const long = i % 2 === 0;
      const rr = r * (long ? 0.92 + jit(t * 31 + i) * 0.2 : 0.66);
      return new THREE.Vector3(Math.cos(a) * rr, y - (long ? 0.35 : 0.02), Math.sin(a) * rr);
    });
    const tip = new THREE.Vector3(0, y + h, 0);
    const inner = new THREE.Vector3(0, y + 0.5, 0);
    const tri = (a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3, under: boolean) => {
      for (const q of [a, b, d]) {
        pos.push(q.x, q.y, q.z);
        const l = Math.hypot(q.x, q.z) || 1;
        const s = under ? 0.42 : q === tip ? 0.62 : 0.85 + f * 0.25;
        nor.push((q.x / l) * 0.8, under ? -0.4 : 0.6, (q.z / l) * 0.8);
        col.push(c.r * s, c.g * s, c.b * s);
      }
    };
    rim.forEach((p, i) => {
      const q = rim[(i + 1) % rim.length];
      tri(tip, q, p, false);
      if (!far) tri(inner, p, q, true);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeometries(parts)!;
}

/** A broadleaf: a forked trunk under a crown of overlapping lumps. ~8 m tall at scale 1. */
export function oakGeometry(far = false, trunk = 0x6a503a, leaves = 0x5c8a3e): THREE.BufferGeometry {
  const parts = [trunkPiece(0.34, 0.2, 4.4, trunk)];
  const crown = new THREE.Vector3(0, 4.6, 0);
  // Boughs reaching into the crown.
  for (let i = 0; i < 3; i++) {
    const a = i * 2.2 + 0.4;
    parts.push(colored(new THREE.CylinderGeometry(0.06, 0.13, 2.2, 5, 1, true).translate(0, 1.1, 0).rotateZ(0.8).rotateY(a).translate(0, 3.0, 0), trunk));
  }
  parts.push(leafBall(1.75, 0, 6.1, 0, crown, leaves, 1, far ? 0 : 1));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + jit(i) * 0.6;
    const r = 1.55 + jit(i + 9) * 0.5;
    parts.push(leafBall(1.25 + jit(i + 20) * 0.4, Math.cos(a) * r, 4.75 + jit(i + 40) * 0.9, Math.sin(a) * r, crown, leaves, i + 2, far ? 0 : 1));
  }
  return mergeGeometries(parts)!;
}

/** A birch: a slim pale trunk and a light, tall crown. ~8.5 m tall at scale 1. */
export function birchGeometry(far = false, trunk = 0xd9d4c6, leaves = 0x8fae4a): THREE.BufferGeometry {
  const parts = [trunkPiece(0.15, 0.07, 6.6, trunk, 6)];
  // Dark bands on the bark.
  if (!far) for (const y of [0.5, 1.3, 1.8, 2.7, 3.3]) parts.push(colored(new THREE.CylinderGeometry(0.15, 0.152, 0.09, 6, 1, true).scale(1 - y * 0.075, 1, 1 - y * 0.075).translate(0, y, 0), 0x3d3a35));
  const crown = new THREE.Vector3(0, 5.2, 0);
  for (let i = 0; i < 7; i++) {
    if (far && i % 3 === 1) continue;
    const a = i * 2.4;
    const f = i / 6;
    const r = 0.75 * (1 - f * 0.6);
    parts.push(leafBall(1.12 - f * 0.4, Math.cos(a) * r, 4.0 + f * 3.8, Math.sin(a) * r, crown, leaves, i + 30, far ? 0 : 1));
  }
  return mergeGeometries(parts)!;
}

/** A bush: a few low lumps. No collider. */
export function bushGeometry(far = false, leaves = 0x67903f): THREE.BufferGeometry {
  const crown = new THREE.Vector3(0, 0.1, 0);
  if (far) return leafBall(0.95, 0, 0.42, 0, crown, leaves, 3, 0);
  return mergeGeometries([
    leafBall(0.75, 0, 0.5, 0, crown, leaves, 3),
    leafBall(0.55, 0.65, 0.35, 0.2, crown, leaves, 4),
    leafBall(0.5, -0.5, 0.32, 0.4, crown, leaves, 5),
  ])!;
}

/** A boulder, half sunk. About 2 m across at scale 1. */
export function riverStoneGeometry(color = 0x85827a, small = false): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, small ? 1 : 3);
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  const c = new THREE.Color(color);
  const v = new THREE.Vector3();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const { x, y, z } = v.fromBufferAttribute(p, i);
    // Lumpy, not faceted, with a couple of flattish faces.
    let k = 1 + 0.13 * Math.sin(x * 2.3 + 1) * Math.cos(z * 2.7 + 2) + 0.07 * Math.sin(y * 4.1 + x * 3.3) + 0.03 * Math.sin(z * 9 + y * 7);
    k = Math.min(k, 0.93 / Math.max(0.6, x * 0.5 + y * 0.8 + z * 0.33), 0.95 / Math.max(0.6, -x * 0.78 + y * 0.3 + z * 0.55));
    p.setXYZ(i, x * k * 1.1, y * k * 0.66 + 0.25, z * k * 0.88);
    // Wet and dark at the foot, paler on top.
    const shade = 0.62 + 0.4 * THREE.MathUtils.smoothstep(y, -0.5, 0.7) + 0.09 * Math.sin(x * 11 + z * 7) * Math.sin(y * 13 + z * 5);
    col.set([c.r * shade, c.g * shade * (1 + 0.04 * Math.max(0, y)), c.b * shade], i * 3);
  }
  g.computeVertexNormals();
  // Smooth across the facets: lean each normal toward the way the surface points overall.
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i) / 1.21, (p.getY(i) - 0.25) / 0.44, p.getZ(i) / 0.77).normalize();
    n.setXYZ(i, n.getX(i) * 0.35 + v.x * 0.65, n.getY(i) * 0.35 + v.y * 0.65, n.getZ(i) * 0.35 + v.z * 0.65);
  }
  g.normalizeNormals();
  g.deleteAttribute('uv');
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export function boulderGeometry(color = 0x9a9388): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    _v.fromBufferAttribute(p, i);
    const k = 0.84 + 0.3 * jit(Math.round(_v.x * 40) + Math.round(_v.y * 40) * 13 + Math.round(_v.z * 40) * 57);
    p.setXYZ(i, _v.x * k * 1.05, _v.y * k * 0.72 + 0.28, _v.z * k * 0.9);
  }
  g.computeVertexNormals();
  return colored(g, color);
}
