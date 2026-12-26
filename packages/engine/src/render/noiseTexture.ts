import * as THREE from 'three';

/** Wrap-around value noise: `period` lattice cells across the unit square. */
function lattice(period: number, seed: number): (u: number, v: number) => number {
  const rnd = new Float32Array(period * period);
  let s = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < rnd.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    rnd[i] = (s >>> 8) / 16777216;
  }
  return (u, v) => {
    const x = u * period;
    const y = v * period;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const at = (a: number, b: number) => rnd[(((b % period) + period) % period) * period + (((a % period) + period) % period)];
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
    const bot = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return top + (bot - top) * sy;
  };
}

/** Tiling fractal noise in 0..1. `base` is the lattice of the first octave. */
export function tilingNoise(base: number, octaves: number, seed: number): (u: number, v: number) => number {
  const layers = Array.from({ length: octaves }, (_, o) => lattice(base << o, seed + o * 17));
  const norm = 2 - Math.pow(0.5, octaves - 1);
  return (u, v) => layers.reduce((sum, l, o) => sum + l(u, v) * Math.pow(0.5, o), 0) / norm;
}

let shared: THREE.DataTexture | null = null;

/**
 * One tiling texture used by every outdoor shader. R: broad noise, G: fine
 * noise, B and A: slope of the R channel (for bumps), centred on 0.5.
 */
export function noiseTexture(): THREE.DataTexture {
  if (shared) return shared;
  const N = 256;
  const a = tilingNoise(6, 5, 3);
  const b = tilingNoise(24, 4, 11);
  const h = new Float32Array(N * N);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < h.length; i++) {
    h[i] = a((i % N) / N, Math.floor(i / N) / N);
    lo = Math.min(lo, h[i]);
    hi = Math.max(hi, h[i]);
  }
  const data = new Uint8Array(N * N * 4);
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
      const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
      data[i * 4] = byte((h[i] - lo) / (hi - lo));
      data[i * 4 + 1] = byte((b(x / N, y / N) - 0.5) * 1.6 + 0.5);
      data[i * 4 + 2] = byte(0.5 + dx * 4);
      data[i * 4 + 3] = byte(0.5 + dy * 4);
    }
  }
  shared = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  shared.wrapS = shared.wrapT = THREE.RepeatWrapping;
  shared.magFilter = THREE.LinearFilter;
  shared.minFilter = THREE.LinearMipmapLinearFilter;
  shared.generateMipmaps = true;
  shared.anisotropy = 4;
  shared.needsUpdate = true;
  return shared;
}
