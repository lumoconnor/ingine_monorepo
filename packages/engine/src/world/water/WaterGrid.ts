import * as THREE from 'three';
import { Component } from '../../entities/Component';
import { WaterVolume, type WaterField, type WaterSample } from '../../gameplay/components/WaterVolume';
import type { HeightGrid } from '../../procgen/HeightGrid';
import { Ambience } from '../../render/ambience';
import { noiseTexture } from '../../render/noiseTexture';

/**
 * Rivers and lakes as a grid: a water surface height per vertex (NaN = no
 * water) and a flow velocity. The ground decides the shoreline: water exists
 * wherever the surface is above the terrain, so the grid can safely cover a
 * little more than the wet area.
 */
export class WaterGrid implements WaterField {
  readonly n: number;
  /** Surface height per vertex; NaN where there is no water. */
  readonly level: Float32Array;
  readonly flowX: Float32Array;
  readonly flowZ: Float32Array;

  constructor(
    readonly minX: number,
    readonly minZ: number,
    readonly size: number,
    readonly cell: number,
  ) {
    this.n = Math.round(size / cell) + 1;
    const len = this.n * this.n;
    this.level = new Float32Array(len).fill(NaN);
    this.flowX = new Float32Array(len);
    this.flowZ = new Float32Array(len);
  }

  index(ix: number, iz: number): number {
    return iz * this.n + ix;
  }

  /** Surface height at a world point (nearest valid vertices, bilinear), or NaN. */
  levelAt(x: number, z: number): number {
    const gx = (x - this.minX) / this.cell;
    const gz = (z - this.minZ) / this.cell;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || iz < 0 || ix >= this.n - 1 || iz >= this.n - 1) return NaN;
    const fx = gx - ix;
    const fz = gz - iz;
    const i = iz * this.n + ix;
    const L = this.level;
    const a = L[i];
    const b = L[i + 1];
    const c = L[i + this.n];
    const d = L[i + this.n + 1];
    // All four known: blend. Otherwise take the nearest known corner.
    if (a === a && b === b && c === c && d === d) {
      // A waterfall lip: don't blend across a big step, use the nearer side.
      const hi = Math.max(a, b, c, d);
      const lo = Math.min(a, b, c, d);
      if (hi - lo < 1.5) return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
    }
    const corners: [number, number][] = [
      [a, (fx * fx + fz * fz)],
      [b, ((1 - fx) ** 2 + fz * fz)],
      [c, (fx * fx + (1 - fz) ** 2)],
      [d, ((1 - fx) ** 2 + (1 - fz) ** 2)],
    ];
    let best = NaN;
    let bestD = Infinity;
    for (const [v, dd] of corners) if (v === v && dd < bestD) [best, bestD] = [v, dd];
    return best;
  }

  sample(x: number, y: number, z: number, above: number): WaterSample | null {
    const s = this.levelAt(x, z);
    if (!(s === s) || y > s + above) return null;
    const gx = Math.round((x - this.minX) / this.cell);
    const gz = Math.round((z - this.minZ) / this.cell);
    const i = Math.min(this.n - 1, Math.max(0, gz)) * this.n + Math.min(this.n - 1, Math.max(0, gx));
    return { surfaceY: s, current: new THREE.Vector3(this.flowX[i], 0, this.flowZ[i]) };
  }
}

export interface WaterBodyOptions {
  water: WaterGrid;
  /** The ground, for depth tinting and to skip cells that are dry. */
  ground: HeightGrid;
  /** Mesh chunk size in metres (default 128). */
  chunkSize?: number;
  shallowColor?: number;
  deepColor?: number;
  foamColor?: number;
  /** Plain tinted water, without ripples, reflections or foam. */
  flat?: boolean;
}

function flatMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    roughness: 0.15,
    metalness: 0.05,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
}

/**
 * Moving water: ripples that travel with the current, the sky mirrored at a
 * shallow angle, clear at the edge and dark in the middle, with a lapping
 * line of foam along the shore and white water on falls. The depth comes from
 * a texture as fine as the ground, so the shoreline is smooth even though the
 * surface mesh is coarse.
 */
function flowingMaterial(w: WaterGrid, ground: HeightGrid): THREE.MeshStandardMaterial {
  const n = ground.n;
  const data = new Uint8Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const level = w.levelAt(ground.minX + ix * ground.cell, ground.minZ + iz * ground.cell);
      // 0..1 is half a metre above water to 3.5 m deep.
      const depth = level === level ? level - ground.at(ix, iz) : 0;
      data[iz * n + ix] = Math.max(0, Math.min(255, Math.round(((depth + 0.5) / 4) * 255)));
    }
  }
  const depth = new THREE.DataTexture(data, n, n, THREE.RedFormat);
  depth.magFilter = depth.minFilter = THREE.LinearFilter;
  depth.unpackAlignment = 1;
  depth.needsUpdate = true;

  const m = flatMaterial();
  m.roughness = 0.12;
  m.metalness = 0;
  m.addEventListener('dispose', () => depth.dispose());
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uTime: Ambience.time,
      uZenith: Ambience.zenith,
      uHorizon: Ambience.horizon,
      uNoise: { value: noiseTexture() },
      uDepth: { value: depth },
      uGround: { value: new THREE.Vector3(ground.minX, ground.minZ, ground.size) },
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aFlow;\nvarying vec2 vFlow;\nvarying vec3 vWater;\nvarying float vFall;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlow = aFlow;\nvWater = position;\nvFall = 1.0 - normal.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vFlow;
        varying vec3 vWater;
        varying float vFall;
        uniform float uTime;
        uniform vec3 uZenith, uHorizon, uGround;
        uniform sampler2D uNoise, uDepth;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float deep = texture2D(uDepth, (vWater.xz - uGround.xy) / uGround.z).r * 4.0 - 0.5;
        // Two copies of the ripples slide along the current and fade into each other before they stretch.
        vec2 drift = vFlow * 0.55 + vec2(0.05, 0.03);
        float pa = fract(uTime * 0.25);
        float pb = fract(uTime * 0.25 + 0.5);
        vec2 at = vWater.xz;
        vec4 ra = texture2D(uNoise, (at - drift * pa * 4.0) / 7.0);
        vec4 rb = texture2D(uNoise, (at - drift * pb * 4.0) / 7.0 + 0.37);
        vec4 ripple = mix(ra, rb, abs(pa * 2.0 - 1.0));
        vec4 small = texture2D(uNoise, at / 2.3 - uTime * vec2(0.021, 0.013));
        float fall = smoothstep(0.12, 0.5, vFall);
        float streak = texture2D(uNoise, vec2((at.x + at.y) * 0.32, vWater.y * 0.05 + uTime * 0.55)).r;
        // Foam: lapping at the edge, torn by the ripples, and all over the falls.
        float lap = 0.16 + 0.07 * sin(uTime * 0.9 + ripple.r * 7.0);
        float foam = smoothstep(lap, lap - 0.12, deep) * smoothstep(0.3, 0.62, small.r + ripple.r * 0.4) * 0.7;
        foam = max(foam, smoothstep(1.6, 3.6, length(vFlow)) * smoothstep(0.5, 0.72, ripple.r * 0.6 + small.r * 0.4) * 0.6);
        foam = max(foam, fall * (0.35 + 0.65 * smoothstep(0.3, 0.65, streak)));
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.62, vec3(0.86, 0.93, 0.95), foam);
        diffuseColor.a = mix(smoothstep(0.0, 0.25, deep) * mix(0.42, 0.93, smoothstep(0.1, 2.2, deep)), 1.0, max(foam * 0.9, fall * 0.85));`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        float calm = exp(-length(vViewPosition) * 0.012);
        vec2 tilt = ((ripple.ba - 0.5) * 0.5 + (small.ba - 0.5) * 0.35) * (0.25 + 0.75 * calm);
        normal = normalize(normal + (viewMatrix * vec4(-tilt.x, 0.0, -tilt.y, 0.0)).xyz);`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // The sky in it: hardly any looking straight down, nearly all of it across the water.
        vec3 eye = normalize(vViewPosition);
        float fres = 0.03 + 0.85 * pow(1.0 - clamp(dot(normal, eye), 0.0, 1.0), 4.0);
        vec3 up = normalize((vec4(reflect(-eye, normal), 0.0) * viewMatrix).xyz);
        vec3 sky = mix(uHorizon, uZenith, pow(clamp(up.y, 0.0, 1.0), 0.55));
        fres *= (1.0 - foam) * smoothstep(0.0, 0.2, deep) * float(gl_FrontFacing);
        outgoingLight = mix(outgoingLight, sky, fres);
        diffuseColor.a = max(diffuseColor.a, fres);
        #include <opaque_fragment>`,
      );
  };
  return m;
}


const _c = new THREE.Color();

/**
 * Registers a WaterGrid so swimming, wading and the underwater effect see it,
 * and draws its surface: one mesh per chunk that has water, tinted darker
 * where deep and white where it runs fast or falls.
 */
export class WaterBody extends Component {
  private meshes: THREE.Mesh[] = [];
  private material: THREE.MeshStandardMaterial;

  constructor(private opts: WaterBodyOptions) {
    super();
    this.material = opts.flat ? flatMaterial() : flowingMaterial(opts.water, opts.ground);
  }

  onAttach(): void {
    WaterVolume.fields.add(this.opts.water);
    const w = this.opts.water;
    const cells = Math.round((this.opts.chunkSize ?? 128) / w.cell);
    for (let cz = 0; cz < w.n - 1; cz += cells) {
      for (let cx = 0; cx < w.n - 1; cx += cells) {
        const mesh = this.buildChunk(cx, cz, Math.min(cells, w.n - 1 - cx), Math.min(cells, w.n - 1 - cz));
        if (mesh) {
          this.entity.object3d.add(mesh);
          this.meshes.push(mesh);
        }
      }
    }
  }

  onDetach(): void {
    WaterVolume.fields.delete(this.opts.water);
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.meshes = [];
    this.material.dispose();
  }

  get meshCount(): number {
    return this.meshes.length;
  }

  private buildChunk(cx: number, cz: number, nx: number, nz: number): THREE.Mesh | null {
    const { water: w, ground } = this.opts;
    const shallow = new THREE.Color(this.opts.shallowColor ?? 0x3f95b8);
    const deep = new THREE.Color(this.opts.deepColor ?? 0x1c4f78);
    const foam = new THREE.Color(this.opts.foamColor ?? 0xe8f2f6);
    const pos: number[] = [];
    const col: number[] = [];
    const flow: number[] = [];
    const idx: number[] = [];
    const vmap = new Map<number, number>();
    const vert = (ix: number, iz: number): number => {
      const key = iz * w.n + ix;
      const had = vmap.get(key);
      if (had !== undefined) return had;
      const x = w.minX + ix * w.cell;
      const z = w.minZ + iz * w.cell;
      const y = w.level[key];
      const depth = y - ground.heightAt(x, z);
      const speed = Math.hypot(w.flowX[key], w.flowZ[key]);
      // Steps between neighbours mark a waterfall lip.
      let step = 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const jx = ix + dx;
        const jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= w.n || jz >= w.n) continue;
        const o = w.level[jz * w.n + jx];
        if (o === o) step = Math.max(step, Math.abs(o - y));
      }
      _c.copy(shallow).lerp(deep, THREE.MathUtils.smoothstep(depth, 0.5, 4));
      _c.lerp(foam, Math.max(THREE.MathUtils.smoothstep(speed, 2.2, 4), THREE.MathUtils.smoothstep(step, 0.6, 2.5)) * 0.85);
      const i = pos.length / 3;
      pos.push(x, y, z);
      col.push(_c.r, _c.g, _c.b);
      flow.push(w.flowX[key], w.flowZ[key]);
      vmap.set(key, i);
      return i;
    };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const ix = cx + i;
        const iz = cz + j;
        const a = iz * w.n + ix;
        const b = a + 1;
        const c = a + w.n;
        const d = c + 1;
        const L = w.level;
        if (!(L[a] === L[a] && L[b] === L[b] && L[c] === L[c] && L[d] === L[d])) continue;
        // Skip cells whose water sits under the ground at every corner (the margin around a river).
        const g = (k: number, gx: number, gz: number) => L[k] < ground.heightAt(w.minX + gx * w.cell, w.minZ + gz * w.cell) - 0.05;
        if (g(a, ix, iz) && g(b, ix + 1, iz) && g(c, ix, iz + 1) && g(d, ix + 1, iz + 1)) continue;
        const va = vert(ix, iz);
        const vb = vert(ix + 1, iz);
        const vc = vert(ix, iz + 1);
        const vd = vert(ix + 1, iz + 1);
        idx.push(va, vc, vb, vb, vc, vd);
      }
    }
    if (!idx.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.name = 'water-surface';
    mesh.renderOrder = 1;
    return mesh;
  }
}
