import { MinHeap } from './MinHeap';
import { hash2 } from './random';
import type { HeightGrid } from './HeightGrid';

export interface MountainOptions {
  seed: number;
  /** 0..1 at a point: how fast the land rises there. Where it's 0 the ground stays as it is, and is where the water runs to. */
  uplift(x: number, z: number): number;
  /** Steepest slope (rise over run) the rock at a point can hold. */
  talus(x: number, z: number): number;
  /** Slope of a hillside with next to no water above it. Valleys flatten out from here as their streams gather. */
  steepness: number;
  /** How quickly slopes ease off as streams gather (0.35..0.5 is what real valleys do). */
  concavity?: number;
  /** 0..0.2: how much ridges and hollows are rounded each pass. */
  rounding?: number;
  /** Moves the point the result is read from by a few metres, so nothing follows the working grid. */
  bend?(x: number, z: number): [number, number];
}

/** Working grids, coarse to fine: big valleys first, side valleys after. */
const LEVELS = [
  { cell: 16, passes: 60, rounding: 0.5 },
  { cell: 8, passes: 14, rounding: 0.8 },
  { cell: 4, passes: 5, rounding: 1 },
];
const NB: [number, number, number][] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/**
 * Raises mountains and lets water carve them as they rise. Every pass the
 * rain that falls on each point runs downhill; the more that gathers, the
 * faster it cuts. What's left is what real ranges look like: branching
 * valleys, spurs between them, crests that wander, and feet that run out
 * gently into the lowland. (This is the "stream power" law geologists use.)
 */
export function raiseMountains(grid: HeightGrid, o: MountainOptions): void {
  const m = o.concavity ?? 0.42;
  const rounding = o.rounding ?? 0.12;
  let prev: { h: Float32Array; N: number; cell: number } | null = null;

  for (const level of LEVELS) {
    const { cell } = level;
    const step = Math.round(cell / grid.cell);
    const N = Math.floor((grid.n - 1) / step) + 1;
    const h = new Float32Array(N * N);
    const up = new Float32Array(N * N);
    const hold = new Float32Array(N * N);
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = z * N + x;
        const wx = grid.minX + x * cell;
        const wz = grid.minZ + z * cell;
        const u = o.uplift(wx, wz);
        up[i] = u < 0.004 ? 0 : u;
        hold[i] = o.talus(wx, wz);
        h[i] = grid.at(x * step, z * step);
        if (prev && up[i]) h[i] = spline(prev.h, prev.N, (x * cell) / prev.cell, (z * cell) / prev.cell) + (hash2(o.seed, x, z) - 0.5) * 0.6;
      }
    }

    const order = new Int32Array(N * N);
    const to = new Int32Array(N * N);
    const run = new Float32Array(N * N);
    const area = new Float32Array(N * N);
    const seen = new Uint8Array(N * N);
    const next = new Float32Array(N * N);
    for (let pass = 0; pass < level.passes; pass++) {
      // Outward from the lowland, lowest ground first: gives every point a way down, over the lowest pass if it sits in a hollow.
      seen.fill(0);
      to.fill(-1);
      const heap = new MinHeap(N * 4);
      let count = 0;
      for (let i = 0; i < N * N; i++) {
        if (up[i]) continue;
        seen[i] = 1;
        const x = i % N;
        const z = (i / N) | 0;
        // Only the lowland's edge matters.
        if (NB.some(([dx, dz]) => x + dx >= 0 && z + dz >= 0 && x + dx < N && z + dz < N && up[(z + dz) * N + x + dx])) heap.push(i, h[i]);
      }
      while (heap.size) {
        const [c, p] = heap.pop();
        order[count++] = c;
        const cx = c % N;
        const cz = (c / N) | 0;
        for (const [dx, dz, d] of NB) {
          const nx = cx + dx;
          const nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const n = nz * N + nx;
          if (seen[n]) continue;
          seen[n] = 1;
          to[n] = c;
          run[n] = d * cell;
          heap.push(n, Math.max(h[n], p + 1e-4));
        }
      }
      // Water takes the steepest way down. A little chance in it keeps valleys off the grid's eight directions.
      area.fill(cell * cell);
      for (let k = 0; k < count; k++) {
        const i = order[k];
        if (!up[i]) continue;
        const x = i % N;
        const z = (i / N) | 0;
        let best = 0;
        for (let q = 0; q < 8; q++) {
          const [dx, dz, d] = NB[q];
          const nx = x + dx;
          const nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nz * N + nx;
          const s = ((h[i] - h[j]) / d) * (0.75 + 0.5 * hash2(o.seed + 17 * q, x, z));
          if (s > best) {
            best = s;
            to[i] = j;
            run[i] = d * cell;
          }
        }
      }
      for (let k = count - 1; k >= 0; k--) {
        const i = order[k];
        if (up[i]) area[to[i]] += area[i];
      }
      // Rise, and cut down towards the point below: solved upstream from the lowland, so any step size is stable.
      for (let k = 0; k < count; k++) {
        const i = order[k];
        if (!up[i]) continue;
        const r = h[to[i]];
        // The slope at which cutting keeps up with rising.
        const s = Math.min(hold[i], o.steepness * up[i] * Math.pow(area[i] / 64, -m));
        const rest = r + s * run[i];
        h[i] = h[i] + (rest - h[i]) * 0.35;
        h[i] = Math.min(h[i], r + hold[i] * run[i]);
      }
      // Soil creep.
      for (let i = 0; i < N * N; i++) {
        if (!up[i]) continue;
        const x = i % N;
        const z = (i / N) | 0;
        const e = h[z * N + Math.min(N - 1, x + 1)];
        const w = h[z * N + Math.max(0, x - 1)];
        const s = h[Math.min(N - 1, z + 1) * N + x];
        const n = h[Math.max(0, z - 1) * N + x];
        next[i] = h[i] + (e + w + s + n - 4 * h[i]) * rounding * level.rounding;
      }
      for (let i = 0; i < N * N; i++) if (up[i]) h[i] = next[i];
    }
    prev = { h, N, cell };
  }

  // Add what changed back to the full grid, smoothly between the coarse points.
  const { h, N, cell } = prev!;
  const step = Math.round(cell / grid.cell);
  for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) h[z * N + x] -= grid.at(x * step, z * step);
  for (let iz = 0; iz < grid.n; iz++) {
    for (let ix = 0; ix < grid.n; ix++) {
      const [bx, bz] = o.bend?.(grid.minX + ix * grid.cell, grid.minZ + iz * grid.cell) ?? [0, 0];
      const d = spline(h, N, ix / step + bx / cell, iz / step + bz / cell);
      if (d) grid.set(ix, iz, grid.at(ix, iz) + d);
    }
  }
}

/** Reads a coarse N x N field between its points with a soft (cubic B-spline) curve: no creases, no overshoot. */
function spline(h: Float32Array, N: number, x: number, z: number): number {
  const gx = Math.floor(x);
  const gz = Math.floor(z);
  const u = weights(x - gx);
  const v = weights(z - gz);
  let sum = 0;
  for (let j = 0; j < 4; j++) {
    const row = Math.min(N - 1, Math.max(0, gz + j - 1)) * N;
    let s = 0;
    for (let i = 0; i < 4; i++) s += h[row + Math.min(N - 1, Math.max(0, gx + i - 1))] * u[i];
    sum += s * v[j];
  }
  return sum;
}

function weights(t: number): [number, number, number, number] {
  const a = 1 - t;
  return [(a * a * a) / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * a * a * a - 6 * a * a + 4) / 6, (t * t * t) / 6];
}
