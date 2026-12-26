import type { HeightGrid } from './HeightGrid';

export interface WeatherOptions {
  /** Work on a grid this coarse (metres): only shapes bigger than this change. */
  cell: number;
  /** Steepest slope (rise over run) loose ground can hold. */
  maxSlope: number;
  passes: number;
}

/**
 * Thermal weathering: wherever the ground is steeper than it can hold, some
 * of it slides to the lower neighbour. Runs on a coarse copy and adds the
 * change back smoothly, so big shapes soften and fine detail survives.
 */
export function weather(grid: HeightGrid, o: WeatherOptions): void {
  const step = Math.round(o.cell / grid.cell);
  const N = Math.floor((grid.n - 1) / step) + 1;
  const before = new Float32Array(N * N);
  for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) before[z * N + x] = grid.at(x * step, z * step);
  const h = before.slice();
  const move = new Float32Array(N * N);
  const NB = [[1, 0, 1], [0, 1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2]];
  for (let p = 0; p < o.passes; p++) {
    move.fill(0);
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = z * N + x;
        for (const [dx, dz, d] of NB) {
          const nx = x + dx;
          const nz = z + dz;
          if (nx >= N || nz < 0 || nz >= N) continue;
          const j = nz * N + nx;
          const diff = h[i] - h[j];
          const over = Math.abs(diff) - o.maxSlope * o.cell * d;
          if (over <= 0) continue;
          const m = Math.sign(diff) * over * 0.1;
          move[i] -= m;
          move[j] += m;
        }
      }
    }
    for (let i = 0; i < h.length; i++) h[i] += move[i];
  }
  for (let i = 0; i < h.length; i++) h[i] -= before[i];
  // Add the change back, smoothly between coarse vertices.
  const at = (x: number, z: number) => h[Math.min(N - 1, Math.max(0, z)) * N + Math.min(N - 1, Math.max(0, x))];
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  for (let iz = 0; iz < grid.n; iz++) {
    const gz = Math.floor(iz / step);
    const fz = iz / step - gz;
    for (let ix = 0; ix < grid.n; ix++) {
      const gx = Math.floor(ix / step);
      const fx = ix / step - gx;
      const row = (k: number) => spline(at(gx - 1, gz + k), at(gx, gz + k), at(gx + 1, gz + k), at(gx + 2, gz + k), fx);
      grid.set(ix, iz, grid.at(ix, iz) + spline(row(-1), row(0), row(1), row(2), fz));
    }
  }
}
