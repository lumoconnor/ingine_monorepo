import * as THREE from 'three';
import { Component } from '../../entities/Component';
import type { FrameTime } from '../../core/Time';
import { Ambience } from '../../render/ambience';
import { hash2 } from '../../procgen/random';

/** What grows at a point: filled in by the game's sampler. */
export interface GrassSample {
  y: number;
  /** 0 (bare) .. 1 (thick). */
  density: number;
  /** Blade height, metres. */
  height: number;
  color: THREE.Color;
  /** Chance that a clump has a flower. */
  flowers: number;
}

export interface GrassOptions {
  /** Describe the ground at (x, z); return false where nothing grows. */
  sample: (x: number, z: number, out: GrassSample) => boolean;
  focus: () => THREE.Vector3 | undefined;
  seed: number;
  /** How far out grass is drawn, metres. Default 52. */
  radius?: number;
  /** Metres between clumps. Default 0.62. */
  spacing?: number;
}

const PATCH = 13;
/** Blades per clump. */
const BLADES = 6;
const PETALS = [0xf2efe2, 0xf0cf52, 0xc86fae, 0x7f8fe0, 0xe2764f];

/**
 * Grass round the player: square patches of clumps, each patch one instanced
 * draw, planted as you walk toward it and lifted once it's behind. The same
 * spot always grows the same grass. Clumps shrink away toward the edge of
 * the radius, so there's no line where it stops, and the blades sway.
 */
export class Grass extends Component {
  private patches = new Map<string, THREE.Mesh>();
  private wanted: { key: string; px: number; pz: number; d: number }[] = [];
  private last = new THREE.Vector3(Infinity, 0, 0);
  private readonly radius: number;
  private readonly spacing: number;
  private readonly clump = clumpGeometry();
  private readonly material: THREE.MeshLambertMaterial;
  private readonly root = new THREE.Group();

  constructor(private o: GrassOptions) {
    super();
    this.radius = o.radius ?? 52;
    this.spacing = o.spacing ?? 0.62;
    this.material = grassMaterial(this.radius);
  }

  /** Clumps standing right now (tests). */
  get clumps(): number {
    let n = 0;
    for (const m of this.patches.values()) n += (m.geometry as THREE.InstancedBufferGeometry).instanceCount;
    return n;
  }

  onAttach(): void {
    this.entity.object3d.add(this.root);
  }

  onDetach(): void {
    for (const m of this.patches.values()) m.geometry.dispose();
    this.patches.clear();
    this.root.removeFromParent();
    this.material.dispose();
  }

  update(_t: FrameTime): void {
    const f = this.o.focus();
    if (!f) return;
    if (Math.hypot(f.x - this.last.x, f.z - this.last.z) > 3) {
      const first = this.last.x === Infinity;
      this.last.copy(f);
      this.replan(f);
      if (first) while (this.wanted.length) this.plant(this.wanted.shift()!);
    }
    // A patch or two a frame, nearest first.
    const t0 = performance.now();
    while (this.wanted.length && performance.now() - t0 < 1.5) this.plant(this.wanted.shift()!);
  }

  private replan(f: THREE.Vector3): void {
    const R = this.radius;
    const near = (px: number, pz: number) => {
      const dx = Math.max(0, Math.abs(f.x - (px + 0.5) * PATCH) - PATCH / 2);
      const dz = Math.max(0, Math.abs(f.z - (pz + 0.5) * PATCH) - PATCH / 2);
      return Math.hypot(dx, dz);
    };
    for (const [key, m] of this.patches) {
      if (near(m.userData.px, m.userData.pz) < R + PATCH) continue;
      m.removeFromParent();
      m.geometry.dispose();
      this.patches.delete(key);
    }
    this.wanted = [];
    for (let pz = Math.floor((f.z - R) / PATCH); pz <= Math.floor((f.z + R) / PATCH); pz++) {
      for (let px = Math.floor((f.x - R) / PATCH); px <= Math.floor((f.x + R) / PATCH); px++) {
        const key = `${px},${pz}`;
        const d = near(px, pz);
        if (d < R && !this.patches.has(key)) this.wanted.push({ key, px, pz, d });
      }
    }
    this.wanted.sort((a, b) => a.d - b.d);
  }

  private plant({ key, px, pz }: { key: string; px: number; pz: number }): void {
    const n = Math.round(PATCH / this.spacing);
    const step = PATCH / n;
    const place = new Float32Array(n * n * 4);
    const tint = new Float32Array(n * n * 4);
    const petal = new Float32Array(n * n * 4);
    const s: GrassSample = { y: 0, density: 0, height: 0, color: new THREE.Color(), flowers: 0 };
    const c = new THREE.Color();
    const { seed } = this.o;
    let k = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const gx = px * n + i;
        const gz = pz * n + j;
        const x = px * PATCH + (i + hash2(seed, gx, gz)) * step;
        const z = pz * PATCH + (j + hash2(seed + 1, gx, gz)) * step;
        if (!this.o.sample(x, z, s)) continue;
        const roll = hash2(seed + 2, gx, gz);
        if (roll > s.density) continue;
        place.set([x, s.y - 0.03, z, s.height * (0.65 + 0.7 * hash2(seed + 3, gx, gz)) * (0.6 + 0.4 * s.density)], k * 4);
        const v = 0.88 + 0.3 * hash2(seed + 4, gx, gz);
        tint.set([s.color.r * v, s.color.g * v, s.color.b * v, hash2(seed + 5, gx, gz) * 6.283], k * 4);
        if (hash2(seed + 6, gx, gz) < s.flowers) {
          // One kind of flower tends to fill a patch of field.
          const kind = Math.floor(hash2(seed + 7, Math.floor(x / 9), Math.floor(z / 9)) * PETALS.length);
          c.setHex(PETALS[kind]);
          petal.set([c.r, c.g, c.b, 1], k * 4);
        }
        lo = Math.min(lo, s.y);
        hi = Math.max(hi, s.y);
        k++;
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = this.clump.index;
    for (const [name, a] of Object.entries(this.clump.attributes)) geo.setAttribute(name, a);
    geo.setAttribute('aPlace', new THREE.InstancedBufferAttribute(place.slice(0, k * 4), 4));
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint.slice(0, k * 4), 4));
    geo.setAttribute('aPetal', new THREE.InstancedBufferAttribute(petal.slice(0, k * 4), 4));
    geo.instanceCount = k;
    const mid = new THREE.Vector3((px + 0.5) * PATCH, (lo + hi) / 2, (pz + 0.5) * PATCH);
    geo.boundingSphere = new THREE.Sphere(mid, k ? Math.hypot(PATCH * 0.71, (hi - lo) / 2) + 1 : 0);
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.visible = k > 0;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData = { px, pz };
    this.root.add(mesh);
    this.patches.set(key, mesh);
  }
}

/** A tuft: tapered blades leaning out from the middle, plus one stalk and head that only flowering clumps show. */
function clumpGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const kind: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < BLADES; b++) {
    const a = (b / BLADES) * Math.PI * 2 + b * 0.7;
    const r = 0.05 + (b % 3) * 0.07;
    const lean = 0.16 + (b % 4) * 0.07;
    const h = 0.7 + ((b * 7) % 5) * 0.08;
    const w = 0.026;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    const i = pos.length / 3;
    const put = (t: number, side: number) => {
      const out = r + lean * t * t;
      pos.push(cx * out - cz * side, h * t, cz * out + cx * side);
      kind.push(0);
    };
    put(0, -w);
    put(0, w);
    put(0.55, -w * 0.75);
    put(0.55, w * 0.75);
    put(1, 0);
    idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2, i + 2, i + 3, i + 4);
  }
  // The flower: two crossed diamonds on top.
  for (const [ax, az] of [[1, 0], [0, 1]]) {
    const i = pos.length / 3;
    for (const [u, y] of [[-0.075, 1.0], [0, 0.93], [0.075, 1.0], [0, 1.07]]) {
      pos.push(ax * u, y, az * u);
      kind.push(1);
    }
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  g.setIndex(idx);
  return g;
}

function grassMaterial(radius: number): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = Ambience.time;
    sh.uniforms.uRadius = { value: radius };
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aPlace, aTint, aPetal;
        attribute float aKind;
        uniform float uTime, uRadius;
        varying vec3 vBlade;`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        float ca = cos(aTint.w), sa = sin(aTint.w);
        vec3 transformed = vec3(position.x * ca - position.z * sa, position.y, position.x * sa + position.z * ca);
        float away = distance(cameraPosition.xz, aPlace.xz);
        float size = aPlace.w * (1.0 - smoothstep(uRadius * 0.62, uRadius, away));
        if (aKind > 0.5) size *= aPetal.a;
        // Blades widen a little with distance, or they'd vanish between pixels.
        transformed.xz *= (0.55 + size) * step(0.001, size) * (1.0 + away * 0.012);
        transformed.y *= size;
        // Gusts roll across the field; tips move, roots don't.
        float gust = sin(uTime * 1.3 + aPlace.x * 0.16 + aPlace.z * 0.11) * 0.6 + sin(uTime * 2.9 + aPlace.x * 0.9 + aPlace.z * 0.7) * 0.3;
        float bend = position.y * position.y * size * 0.22;
        transformed.xz += vec2(0.8, 0.5) * (gust + 0.35) * bend;
        transformed += aPlace.xyz;
        vBlade = aKind > 0.5 ? aPetal.rgb : aTint.rgb * (0.62 + 0.75 * position.y);`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBlade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = vBlade;')
      // Lit like the ground it grows from, whichever side of a blade you see.
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
  };
  return m;
}
