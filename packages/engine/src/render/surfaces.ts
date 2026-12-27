import * as THREE from 'three';
import { Ambience } from './ambience';
import { tilingNoise } from './noiseTexture';

/**
 * Generated building materials: each surface is a tiling texture (a height
 * map turned into a bump, plus light and dark variation) painted once at
 * start-up and tinted by whatever colour the piece asks for. No image files.
 */
export type Surface = 'plaster' | 'stone' | 'wood' | 'thatch' | 'tile' | 'cloth' | 'stripe' | 'dark' | 'window';

interface Look {
  /** Metres one repeat of the texture covers. */
  size: number;
  /** Bump depth. */
  relief: number;
  roughness: number;
  /** Height 0..1 and brightness (about 1) at a point of the tile. */
  at(u: number, v: number): [height: number, shade: number];
}

const N = 256;
const cloudy = tilingNoise(4, 5, 21);
const grit = tilingNoise(32, 3, 5);
/** Pulled out along v: wood grain, straw. */
const strands = (() => {
  const fine = tilingNoise(64, 2, 9);
  return (u: number, v: number) => fine(u, v / 16 + Math.floor(u * 64) * 0.13);
})();
const cell = (a: number, b: number) => {
  const h = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return h - Math.floor(h);
};
const edge = (d: number, w: number) => Math.min(1, Math.max(0, d / w));

/** Courses of blocks or slates: distance to the nearest joint, and which block this is. */
function courses(u: number, v: number, cols: number, rows: number): { du: number; dv: number; id: number; fv: number } {
  const y = v * rows;
  const row = Math.floor(y) % rows;
  const x = u * cols + (row % 2) * 0.5 + cell(row, 7) * 0.2;
  const col = ((Math.floor(x) % cols) + cols) % cols;
  const fu = x - Math.floor(x);
  const fv = y - Math.floor(y);
  return { du: Math.min(fu, 1 - fu) / cols, dv: Math.min(fv, 1 - fv) / rows, id: cell(col, row), fv };
}

const LOOKS: Record<Surface, Look> = {
  plaster: {
    size: 3, relief: 0.7, roughness: 0.95,
    at: (u, v) => {
      const c = cloudy(u, v);
      const g = grit(u, v);
      return [c * 0.5 + g * 0.25, 0.9 + (c - 0.5) * 0.35 + (g - 0.5) * 0.1];
    },
  },
  stone: {
    size: 2.6, relief: 2.2, roughness: 0.95,
    at: (u, v) => {
      const b = courses(u, v, 5, 8);
      const joint = edge(Math.min(b.du, b.dv) + (grit(u, v) - 0.5) * 0.008, 0.012);
      const g = grit(u, v);
      return [joint * (0.6 + b.id * 0.2) + g * 0.2, (0.55 + 0.45 * joint) * (0.84 + b.id * 0.26 + (g - 0.5) * 0.25)];
    },
  },
  wood: {
    size: 1.6, relief: 1.2, roughness: 0.85,
    at: (u, v) => {
      const x = u * 8;
      const id = cell(Math.floor(x) % 8, 3);
      const f = x - Math.floor(x);
      const gap = edge(Math.min(f, 1 - f), 0.05);
      const s = strands(u, v + id);
      return [gap * 0.7 + s * 0.3, (0.6 + 0.4 * gap) * (0.82 + id * 0.24 + (s - 0.5) * 0.5)];
    },
  },
  thatch: {
    size: 2, relief: 1.8, roughness: 1,
    at: (u, v) => {
      const s = strands(u, v);
      const y = v * 4 + (cloudy(u, v) - 0.5) * 0.5;
      const f = y - Math.floor(y);
      return [s * 0.6 + (1 - f) * 0.4, (0.72 + 0.32 * (1 - f)) * (0.8 + s * 0.42)];
    },
  },
  tile: {
    size: 2, relief: 2, roughness: 0.9,
    at: (u, v) => {
      const b = courses(u, v, 8, 8);
      const joint = edge(b.du, 0.008);
      return [(1 - b.fv) * 0.7 * joint + grit(u, v) * 0.15, (0.7 + 0.3 * joint) * (0.7 + 0.25 * edge(b.fv, 0.2)) * (0.92 + b.id * 0.3)];
    },
  },
  cloth: {
    size: 2, relief: 0.6, roughness: 1,
    at: (u, v) => {
      const c = cloudy(u, v);
      return [c, 0.82 + c * 0.32];
    },
  },
  stripe: {
    size: 1.2, relief: 0.4, roughness: 1,
    at: (u, v) => [cloudy(u, v), (Math.floor(u * 4) % 2 ? 1.9 : 0.95) * (0.94 + cloudy(u, v) * 0.12)],
  },
  dark: { size: 2, relief: 0, roughness: 0.6, at: () => [0.5, 1] },
  window: {
    size: 1, relief: 0, roughness: 0.3,
    at: () => [0.5, 1],
  },
};

const textures = new Map<Surface, { map: THREE.Texture; normal: THREE.Texture | null }>();

function paint(s: Surface): { map: THREE.Texture; normal: THREE.Texture | null } {
  const done = textures.get(s);
  if (done) return done;
  const L = LOOKS[s];
  const h = new Float32Array(N * N);
  const rgb = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const [height, shade] = L.at(x / N, y / N);
      const i = y * N + x;
      h[i] = height;
      // Shades run past 1; the material's colour is scaled back up by the same 1.6.
      const b = Math.max(0, Math.min(255, Math.round((shade / 1.6) * 255)));
      rgb[i * 4] = rgb[i * 4 + 1] = rgb[i * 4 + 2] = b;
      rgb[i * 4 + 3] = 255;
    }
  }
  const make = (data: Uint8Array) => {
    const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.repeat.setScalar(1 / L.size);
    t.needsUpdate = true;
    return t;
  };
  let normal: THREE.Texture | null = null;
  if (L.relief) {
    const n = new Uint8Array(N * N * 4);
    const v = new THREE.Vector3();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
        const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
        v.set(-dx * L.relief, -dy * L.relief, 1).normalize();
        const i = (y * N + x) * 4;
        n[i] = Math.round((v.x * 0.5 + 0.5) * 255);
        n[i + 1] = Math.round((v.y * 0.5 + 0.5) * 255);
        n[i + 2] = Math.round((v.z * 0.5 + 0.5) * 255);
        n[i + 3] = 255;
      }
    }
    normal = make(n);
  }
  const out = { map: make(rgb), normal };
  textures.set(s, out);
  return out;
}

const cache = new Map<string, THREE.MeshStandardMaterial>();

/** A material for a surface, tinted `color`, or by the mesh's own vertex colours when that's 'vertex'. UVs in metres. */
export function surfaceMaterial(s: Surface, color: number | 'vertex'): THREE.MeshStandardMaterial {
  const key = `${s}:${color}`;
  let m = cache.get(key);
  if (m) return m;
  const t = paint(s);
  m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normal, roughness: LOOKS[s].roughness, metalness: 0, vertexColors: color === 'vertex' });
  if (color !== 'vertex') m.color.setHex(color);
  m.color.multiplyScalar(1.6);
  if (s === 'window') {
    // Lamplight behind the panes after dark. The pane's own colour says how bright (black: nobody home).
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = Ambience.night;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight;')
        .replace(
          '#include <emissivemap_fragment>',
          `float lamp = smoothstep(0.25, 0.7, uNight) * smoothstep(0.02, 0.05, diffuseColor.r);
           totalEmissiveRadiance += vec3(1.9, 0.95, 0.32) * lamp;`,
        );
    };
  }
  cache.set(key, m);
  return m;
}

/** What a greybox colour most likely stands for: greys are stone, dark browns timber, the rest plaster. */
export function guessSurface(color: number): Surface {
  const r = color >> 16;
  const g = (color >> 8) & 255;
  const b = color & 255;
  const hi = Math.max(r, g, b);
  if (hi - Math.min(r, g, b) < 24) return 'stone';
  return hi < 0xb0 ? 'wood' : 'plaster';
}

/** Yellows are thatch, everything else slate or clay tile. */
export function guessRoof(color: number): Surface {
  const g = (color >> 8) & 255;
  return color >> 16 > (color & 255) + 0x30 && g > 0x78 ? 'thatch' : 'tile';
}
