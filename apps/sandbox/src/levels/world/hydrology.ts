import { WaterGrid, type WaterDetail } from '@ingine/engine/world/water/WaterGrid';
import type { Chute } from '@ingine/engine/world/water/Waterfalls';
import { Noise2D } from '@ingine/engine/utils/noise';
import { mulberry32, subSeed } from '@ingine/engine/procgen/random';
import type { HeightGrid } from '@ingine/engine/procgen/HeightGrid';
import { smoothstep } from '@ingine/engine/procgen/fractal';
import { MinHeap } from '@ingine/engine/procgen/MinHeap';

export interface RiverPoint {
  x: number;
  z: number;
  /** Water surface height. */
  level: number;
  /** Channel width, metres. */
  width: number;
  /** 0..1: how white the water is. */
  foam: number;
  /** Part of a waterfall's face. */
  chute?: boolean;
  /** Extra depth, metres (the pool under a fall). */
  pool?: number;
}

export interface River {
  points: RiverPoint[];
  /** Index of the river this one flows into (-1: it reaches the lake). */
  joins: number;
}

export interface Waterfall {
  x: number;
  z: number;
  /** Height of the lip. */
  top: number;
  /** Total drop (a cascade of steps counts as one fall). */
  drop: number;
  /** Which river it's on. */
  river: number;
}

export interface Lake {
  x: number;
  z: number;
  level: number;
  /** Surface area, m². */
  area: number;
}

export interface Hydrology {
  water: WaterGrid;
  lake: Lake | null;
  rivers: River[];
  falls: Waterfall[];
  /** Per height-grid vertex: metres outside the nearest river channel (negative in it, Infinity far from any). */
  bank: Float32Array;
  /** Per height-grid vertex near a river: 0..1, how much of a gravel bar lies there. */
  bar: Float32Array;
  /** Metres from a point to the lake's edge, negative in it (good to ~16 m); Infinity without a lake. */
  offShore: (x: number, z: number) => number;
  /** The falls, ready to draw. */
  chutes: Chute[];
}

/** Water grid spacing, metres (a whole number of height-grid cells). */
const W_CELL = 4;
/** River and road centre lines are resampled to points this far apart, metres. */
export const LINE_STEP = 2;
/** Fewest samples (LINE_STEP each) between waterfall steps on steep ground, and how many more there may be. */
const FALL_GAP = 7;
const FALL_GAP_MORE = 9;
/** How steep the face of a fall is (rise over run): steep, but a face the height grid can hold. */
const FALL_GRADE = 2.1;
/** The drawn water reaches this far past the channel's edge (the bank hides it), metres. */
const MARGIN = 5;
const WALL_SLOPE = 0.85;
/** Below a waterfall the gorge walls come down from the lip at this grade instead of all at once. */
const FALL_WALL_GRADE = 1.3;

/**
 * Lakes, rivers and waterfalls, carved into the height grid in place:
 *
 * 1. Lake: the lowest open basin away from the middle (where the player
 *    starts) is flooded to a level that gives a lake of sensible size, and
 *    its bed is deepened toward the middle.
 * 2. Drainage: a priority flood outward from the lake finds, for every
 *    point, the route water would take to reach it (over the lowest passes).
 * 3. Rivers: springs high in the mountains follow those routes down. Where
 *    two meet, the smaller joins the bigger; rivers widen as they gather.
 * 4. Levels: the water surface only ever goes down. On gentle ground it
 *    follows the land just below the banks; on steep ground it steps down in
 *    terraces, and each step is a waterfall. Where the route crosses a rise,
 *    the channel cuts a gorge through it.
 * 5. Carving: the channel, its banks and gorge walls are pressed into the
 *    height grid, and low banks get a small levee so water stays in its bed.
 */
/** Height-grid cells per water-grid cell, for the grid being worked on. */
let W_STEP = 2;

export function generateWater(grid: HeightGrid, seed: number, avoid: { x: number; z: number; r: number }): Hydrology {
  const rand = mulberry32(subSeed(seed, 'water'));
  W_STEP = Math.max(1, Math.round(W_CELL / grid.cell));
  // Distances tuned on the 2 km world (see layoutScale in WorldGen).
  const k = grid.size / 2048;
  const wcell = grid.cell * W_STEP;
  const water = new WaterGrid(grid.minX, grid.minZ, grid.size, wcell);
  const N = water.n;
  const hAt = (ix: number, iz: number) => grid.at(ix * W_STEP, iz * W_STEP);
  const wx = (ix: number) => water.minX + ix * wcell;
  const wz = (iz: number) => water.minZ + iz * wcell;

  // --- 1. Lake --------------------------------------------------------------
  const lake = makeLake(grid, water, rand, avoid, k);

  // --- 2. Drainage toward the lake (or the lowest point if there is none) -----
  const parent = new Int32Array(N * N).fill(-1);
  const pathLen = new Float32Array(N * N);
  const done = new Uint8Array(N * N);
  const heap = new MinHeap(N * 4);
  const seeds: number[] = [];
  if (lake) {
    for (let i = 0; i < N * N; i++) if (lake.mask[i]) seeds.push(i);
  } else {
    let lowest = 0;
    for (let i = 0; i < N * N; i++) if (hAt(i % N, (i / N) | 0) < hAt(lowest % N, (lowest / N) | 0)) lowest = i;
    seeds.push(lowest);
  }
  for (const s of seeds) {
    done[s] = 1;
    heap.push(s, hAt(s % N, (s / N) | 0));
  }
  const prio = new Float32Array(N * N);
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  while (heap.size) {
    const [c, p] = heap.pop();
    const cx = c % N;
    const cz = (c / N) | 0;
    for (const [dx, dz] of NB) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
      const n = nz * N + nx;
      if (done[n]) continue;
      done[n] = 1;
      parent[n] = c;
      pathLen[n] = pathLen[c] + (dx && dz ? Math.SQRT2 : 1) * wcell;
      const q = Math.max(hAt(nx, nz), p);
      prio[n] = q;
      heap.push(n, q);
    }
  }

  // --- 3. Springs and the routes down ----------------------------------------
  type Cand = { i: number; score: number };
  const cands: Cand[] = [];
  for (let iz = 4; iz < N - 4; iz += 5) {
    for (let ix = 4; ix < N - 4; ix += 5) {
      const i = iz * N + ix;
      const h = hAt(ix, iz);
      if (h < 95 - 30 * (1 - k) || h > 190 || pathLen[i] < 550 * k || pathLen[i] > 2400 * k) continue;
      // Springs rise in high hollows, not on cliff faces.
      if (grid.slopeDegAt(ix * W_STEP, iz * W_STEP) > 24) continue;
      // Not right on the outer rim: the spring should feed the inner land.
      const edge = Math.max(Math.abs(wx(ix)), Math.abs(wz(iz))) / (grid.size / 2);
      if (edge > 0.82 + 0.1 * (1 - k)) continue;
      cands.push({ i, score: h * 2 - Math.abs(pathLen[i] - 1300 * k) * (0.08 / k) + rand() * 120 });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const sources: number[] = [];
  const want = 4 + Math.floor(rand() * 2);
  for (const c of cands) {
    if (sources.length >= want) break;
    const x = wx(c.i % N);
    const z = wz((c.i / N) | 0);
    if (sources.every((s) => Math.hypot(wx(s % N) - x, wz((s / N) | 0) - z) > 380 * k)) sources.push(c.i);
  }

  // Flow: how many springs drain through each cell.
  const flow = new Uint8Array(N * N);
  for (const s of sources) for (let c = s; c !== -1; c = parent[c]) flow[c] = Math.min(255, flow[c] + 1);

  const owner = new Int32Array(N * N).fill(-1);
  const routes: { cells: number[]; joins: number }[] = [];
  sources
    .sort((a, b) => pathLen[b] - pathLen[a])
    .forEach((s, r) => {
      const cells: number[] = [];
      let joins = -1;
      for (let c = s; c !== -1; c = parent[c]) {
        cells.push(c);
        if (owner[c] !== -1) {
          joins = owner[c];
          break;
        }
        owner[c] = r;
        if (lake && lake.mask[c]) {
          // On past the shallows, so the channel opens into deep water.
          let x = c % N;
          let z = (c / N) | 0;
          const lx = Math.round((lake.x - water.minX) / wcell);
          const lz = Math.round((lake.z - water.minZ) / wcell);
          for (let k = 0; k < 9 && lake.mask[z * N + x]; k++) {
            x += Math.sign(lx - x);
            z += Math.sign(lz - z);
            if (lake.mask[z * N + x]) cells.push(z * N + x);
          }
          break;
        }
      }
      routes.push({ cells, joins });
    });

  // --- 4. Smooth paths, widths and levels -------------------------------------
  const rivers: River[] = [];
  const falls: Waterfall[] = [];
  const chutes: Chute[] = [];
  const vary = new Noise2D(subSeed(seed, 'river-width'));
  for (const route of routes) {
    if (route.cells.length < 8) {
      rivers.push({ points: [], joins: route.joins });
      continue;
    }
    let pts = route.cells.map((c) => ({ x: wx(c % N), z: wz((c / N) | 0), f: flow[c] }));
    for (let k = 0; k < 3; k++) pts = chaikin(pts);
    pts = relax(resample(pts, LINE_STEP), 24);

    let travelled = 0;
    const raw = pts.map((p, i) => {
      if (i) travelled += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      // Broad pools and narrow runs.
      const breathe = 1 + 0.38 * vary.fbm(p.x * 0.018, p.z * 0.018, 2) + 0.2 * vary.noise(p.x * 0.06 + 9, p.z * 0.06);
      const width = Math.min(16, 3 + 2.2 * p.f + 3 * Math.min(1, travelled / (800 * k))) * breathe;
      return { ...p, width, ground: grid.heightAt(p.x, p.z) };
    });
    // Ground along the path, with dips under ±3 samples smoothed out (noise, not valleys).
    const ground = raw.map((_, i) => {
      let m = Infinity;
      for (let k = -3; k <= 3; k++) m = Math.min(m, raw[Math.min(raw.length - 1, Math.max(0, i + k))].ground);
      return m;
    });
    const end = route.joins >= 0 ? nearestLevel(rivers[route.joins], raw[raw.length - 1]) : lake?.level ?? -Infinity;

    const points: RiverPoint[] = [];
    let level = Infinity;
    /** Where the surface drops, and how far. */
    const steps: { i: number; top: number; drop: number }[] = [];
    let gap = FALL_GAP;
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      const bank = 0.5 + 0.04 * p.width;
      const target = ground[i] - bank;
      // Steepness of the land over ±10 m.
      const a = ground[Math.max(0, i - 5)];
      const b = ground[Math.min(raw.length - 1, i + 5)];
      const slope = (a - b) / 20;
      const prev = level;
      if (slope > 0.14 && level !== Infinity) {
        // Steep ground: the surface steps down instead of sliding. When the ground catches up with
        // the pool, drop in one go to the lowest bank over the next stretch, then hold there: falls
        // come at least a few samples apart and the water never rises above its banks.
        if (target < level) {
          let m = target;
          for (let k = 1; k <= gap && i + k < raw.length; k++) m = Math.min(m, ground[i + k] - bank);
          level = Math.max(end, Math.min(level, m));
          gap = FALL_GAP + Math.floor(rand() * FALL_GAP_MORE);
        }
      } else level = Math.max(end, Math.min(level, target));
      if (prev !== Infinity && prev - level > 0.5) steps.push({ i, top: prev, drop: prev - level });
      if (prev !== Infinity && prev - level > 1.5) {
        // Steps a few metres apart are one cascade: report it once.
        const last = falls[falls.length - 1];
        if (last && last.river === rivers.length && Math.hypot(last.x - p.x, last.z - p.z) < 16 + last.drop * 0.3) {
          last.drop = last.top - level;
          last.x = p.x;
          last.z = p.z;
        } else falls.push({ x: p.x, z: p.z, top: prev, drop: prev - level, river: rivers.length });
      }
      points.push({ x: p.x, z: p.z, level, width: p.width, foam: 0 });
    }
    shapeFalls(points, steps, chutes, rand);
    // Rapids where it runs fast without falling.
    points.forEach((p, i) => {
      const a = points[Math.max(0, i - 3)];
      const b = points[Math.min(points.length - 1, i + 3)];
      p.foam = Math.max(p.foam, 0.6 * smoothstep((a.level - b.level) / (6 * LINE_STEP), 0.03, 0.2));
    });
    rivers.push({ points, joins: route.joins });
  }

  // --- 5. Carve ---------------------------------------------------------------
  const { bank, bar } = carve(grid, water, rivers, lake, new Noise2D(subSeed(seed, 'gorge')));
  const shore = lake && lakeDistance(lake.mask, water.n, water.cell);
  const offShore = (x: number, z: number): number => (shore ? sampleGrid(shore, water.n, (x - water.minX) / water.cell, (z - water.minZ) / water.cell) : Infinity);
  return { water, bank, bar, offShore, chutes, lake: lake ? { x: lake.x, z: lake.z, level: lake.level, area: lake.area } : null, rivers, falls };
}

/**
 * Turns each sudden step in the water surface into a fall you can stand in
 * front of: the drop is spread over a steep face with a ledge or two in it,
 * the stream narrows over the lip, and a wider, deeper pool lies at the foot
 * with white water trailing off downstream.
 */
function shapeFalls(points: RiverPoint[], steps: { i: number; top: number; drop: number }[], chutes: Chute[], rand: () => number): void {
  for (const { i, top, drop } of steps) {
    const run = Math.max(1, Math.round(drop / FALL_GRADE / LINE_STEP));
    const foot = Math.min(points.length - 1, i + run);
    const ledges = Math.max(1, Math.round(drop / 5));
    const phase = rand() * 0.6;
    for (let j = i; j <= foot; j++) {
      const t = (j - i + 1) / (foot - i + 1);
      const f = t + (t < 1 ? (0.3 / (ledges * Math.PI * 2)) * Math.sin(t * ledges * Math.PI * 2 + phase) - (0.3 / (ledges * Math.PI * 2)) * Math.sin(phase) * (1 - t) : 0);
      points[j].level = Math.max(points[j].level, top - drop * f);
      if (drop > 1.2 && j < foot) points[j].chute = true;
      points[j].foam = 1;
      points[j].width *= 1 - 0.22 * smoothstep(drop, 1.5, 5);
    }
    // The pool, and the white water leaving it.
    const size = smoothstep(drop, 1, 9);
    for (let j = foot; j < Math.min(points.length, foot + 14); j++) {
      const d = j - foot;
      if (d < 5) {
        points[j].width *= 1 + size * 0.7 * Math.sin(((d + 1) / 6) * Math.PI);
        points[j].pool = Math.max(points[j].pool ?? 0, size * 1.6 * (1 - d / 5));
      }
      points[j].foam = Math.max(points[j].foam, (0.35 + 0.65 * size) * Math.pow(1 - d / 14, 1.6));
    }
  }
  // Never uphill, whatever overlapped.
  for (let j = 1; j < points.length; j++) points[j].level = Math.min(points[j].level, points[j - 1].level);
  // One sheet per unbroken stretch, from a stride above the lip to a stride past the foot.
  for (let j = 0; j < points.length; j++) {
    if (!points[j].chute) continue;
    let e = j;
    while (e + 1 < points.length && points[e + 1].chute) e++;
    const path = points.slice(Math.max(0, j - 2), Math.min(points.length, e + 3));
    chutes.push({
      path: refine(path).map((p) => ({ x: p.x, y: p.level, z: p.z, width: p.width })),
      drop: path[0].level - path[path.length - 1].level,
    });
    j = e;
  }
}

/** Three points for every one, along a smooth curve. */
function refine(p: RiverPoint[]): RiverPoint[] {
  const out: RiverPoint[] = [];
  for (let i = 0; i + 1 < p.length; i++) {
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      out.push({ ...p[i], x: p[i].x + (p[i + 1].x - p[i].x) * t, z: p[i].z + (p[i + 1].z - p[i].z) * t, level: p[i].level + (p[i + 1].level - p[i].level) * t, width: p[i].width + (p[i + 1].width - p[i].width) * t });
    }
  }
  out.push(p[p.length - 1]);
  return out;
}

function nearestLevel(r: River, p: { x: number; z: number }): number {
  let best = Infinity;
  let lv = -Infinity;
  for (const q of r.points) {
    const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
    if (d < best) [best, lv] = [d, q.level];
  }
  return lv;
}

// ---------------------------------------------------------------------------

interface LakeResult {
  x: number;
  z: number;
  level: number;
  area: number;
  /** Per water-grid vertex: 1 inside the lake. */
  mask: Uint8Array;
}

function makeLake(grid: HeightGrid, water: WaterGrid, rand: () => number, avoid: { x: number; z: number; r: number }, k: number): LakeResult | null {
  const N = water.n;
  const wcell = water.cell;
  const hAt = (ix: number, iz: number) => grid.at(ix * W_STEP, iz * W_STEP);
  // Lowest smoothed spot in the inner lands, away from the start.
  let best = -1;
  let bestScore = Infinity;
  for (let iz = 8; iz < N - 8; iz += 6) {
    for (let ix = 8; ix < N - 8; ix += 6) {
      const x = water.minX + ix * wcell;
      const z = water.minZ + iz * wcell;
      if (Math.abs(x) > 650 * k || Math.abs(z) > 650 * k) continue;
      if (Math.hypot(x - avoid.x, z - avoid.z) < avoid.r) continue;
      let s = 0;
      for (let k = -2; k <= 2; k++) for (let j = -2; j <= 2; j++) s += hAt(ix + j * 3, iz + k * 3);
      const score = s / 25 + rand() * 4;
      if (score < bestScore) [bestScore, best] = [score, iz * N + ix];
    }
  }
  if (best < 0) return null;
  const cx = best % N;
  const cz = (best / N) | 0;

  // A smaller world gets a smaller lake, though not in proportion: it should still be a lake.
  const lk = Math.sqrt(k);
  const minCells = (Math.PI * (55 * lk) ** 2) / (wcell * wcell);
  const maxCells = (Math.PI * (170 * lk) ** 2) / (wcell * wcell);
  let level = hAt(cx, cz) + 1.8;
  let mask = new Uint8Array(N * N);
  let count = 0;
  for (let it = 0; it < 40; it++) {
    mask = new Uint8Array(N * N);
    count = 0;
    let escaped = false;
    const stack = [best];
    mask[best] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      count++;
      const x = c % N;
      const z = (c / N) | 0;
      if (Math.abs(water.minX + x * wcell) > 800 * k || Math.abs(water.minZ + z * wcell) > 800 * k) escaped = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const n = nz * N + nx;
        if (!mask[n] && hAt(nx, nz) < level) {
          mask[n] = 1;
          stack.push(n);
        }
      }
    }
    if (count > maxCells || escaped) level -= 0.35;
    else if (count < minCells) level += 0.35;
    else break;
  }
  if (count < minCells * 0.3) return null;

  // Distance to shore (cells), for a bed that deepens toward the middle.
  const dist = new Float32Array(N * N).fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < N * N; i++) {
    if (!mask[i]) continue;
    const x = i % N;
    const z = (i / N) | 0;
    const shore = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !mask[(z + dz) * N + (x + dx)]);
    if (shore) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q];
    const x = c % N;
    const z = (c / N) | 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = (z + dz) * N + (x + dx);
      if (mask[n] && dist[n] < 0) {
        dist[n] = dist[c] + 1;
        queue.push(n);
      }
    }
  }
  // Deepen the bed: the lake shelves gently, then drops to ~7 m.
  for (let iz = 0; iz < grid.n; iz++) {
    for (let ix = 0; ix < grid.n; ix++) {
      const jx = ix / W_STEP;
      const jz = iz / W_STEP;
      const a = Math.floor(jx);
      const b = Math.floor(jz);
      if (a < 0 || b < 0 || a >= N - 1 || b >= N - 1) continue;
      const i = b * N + a;
      if (!(mask[i] || mask[i + 1] || mask[i + N] || mask[i + N + 1])) continue;
      const fx = jx - a;
      const fz = jz - b;
      const d = (k: number) => Math.max(0, dist[k]);
      const dd = ((d(i) * (1 - fx) + d(i + 1) * fx) * (1 - fz) + (d(i + N) * (1 - fx) + d(i + N + 1) * fx) * fz) * wcell;
      const bed = level - Math.min(7, dd * 0.2);
      if (dd > 0 && grid.at(ix, iz) > bed) grid.set(ix, iz, bed);
    }
  }
  // Surface: the lake plus a margin (the ground hides what's outside the shore).
  const margin = 3;
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      let near = false;
      for (let k = -margin; k <= margin && !near; k++) for (let j = -margin; j <= margin && !near; j++) {
        const x = ix + j;
        const z = iz + k;
        if (x >= 0 && z >= 0 && x < N && z < N && mask[z * N + x]) near = true;
      }
      if (near) water.level[iz * N + ix] = level;
    }
  }
  return { x: water.minX + cx * wcell, z: water.minZ + cz * wcell, level, area: count * wcell * wcell, mask };
}

/**
 * Press every river into the ground and write its surface and current into
 * the water grid. Returns the distance of every vertex from its channel, and
 * where gravel gathers: on the inside of bends, and here and there besides.
 */
/** The lower of two heights, rounded where they are within `k` metres of each other. */
function softMin(a: number, b: number, k: number): number {
  const d = k - Math.abs(a - b);
  return Math.min(a, b) - (d > 0 ? (d * d) / (4 * k) : 0);
}

/** A height no valley side of a river at `level` goes below, `s` metres from it. */
function leastSide(level: number, s: number): number {
  return level - Math.max(0, s) * 0.4 + Math.max(0, s - 2.5) ** 2 * 0.02 + Math.max(0, s - 34) ** 2 * 0.07;
}

/** Roughly how low a channel would cut the land `s` metres from it: for telling which matters. */
function depthOf(level: number, s: number): number {
  return level + Math.max(0, s) * 0.8;
}

/** The level a valley side rises from: the stepped river close by, its average fall further up. */
function wallAt(wall: Float32Array, even: Float32Array, i: number, t: number, s: number): number {
  const near = wall[i] + (wall[i + 1] - wall[i]) * t;
  const far = even[i] + (even[i + 1] - even[i]) * t;
  return near + (far - near) * smoothstep(s, 2, 18);
}

function carve(grid: HeightGrid, water: WaterGrid, rivers: River[], lake: LakeResult | null, rock: Noise2D): { bank: Float32Array; bar: Float32Array } {
  const lakeMask = lake?.mask ?? null;
  const G = grid.n;
  const S = new Float32Array(G * G).fill(Infinity); // distance outside the channel edge (negative inside)
  const SL = new Float32Array(G * G); // water level beside this vertex
  const SW = new Float32Array(G * G); // level the gorge walls rise from
  const SD = new Float32Array(G * G);
  const SHW = new Float32Array(G * G);
  const FX = new Float32Array(G * G);
  const FZ = new Float32Array(G * G);
  const FOAM = new Float32Array(G * G);
  const CHUTE = new Uint8Array(G * G);
  const ALONG = new Float32Array(G * G);
  const ACROSS = new Float32Array(G * G);
  // The other channel that would cut deepest here (another river, or this one further round a bend). Each cuts
  // its own valley and the deeper cut wins, so the land between two channels is a rounded spur and never a wall.
  /** Ground needed here to hold a river in its bed: level beside it, then sloping away. */
  const HOLD = new Float32Array(G * G).fill(-Infinity);
  const AT = new Int32Array(G * G);
  const S2 = new Float32Array(G * G).fill(Infinity);
  const SL2 = new Float32Array(G * G);
  const SW2 = new Float32Array(G * G);
  const BEND2 = new Float32Array(G * G);
  const GORGE2 = new Float32Array(G * G);
  const HEAD2 = new Float32Array(G * G);
  const AT2 = new Int32Array(G * G);
  /** -1..1: on the outside or the inside of a bend. */
  const BEND = new Float32Array(G * G);
  /** 0..1: how steeply the river runs here (gentle country, or a gorge). */
  const GORGE = new Float32Array(G * G);
  // Far enough for a gorge wall to climb ~60 m before it meets the land.
  const reach = 72;

  // The water's edge is never a ruled line: it wanders by a stride or so.
  const WOB = new Float32Array(G * G).fill(NaN);
  const wobble = (k: number): number => {
    if (WOB[k] === WOB[k]) return WOB[k];
    const x = (k % G) * grid.cell;
    const z = ((k / G) | 0) * grid.cell;
    return (WOB[k] = rock.noise(x * 0.13, z * 0.13 + 70) * 0.9 + rock.noise(x * 0.24, z * 0.24) * 0.3);
  };
  const SR = new Int8Array(G * G).fill(-1);
  /** 1 at a spring, 0 a stroll downstream: the valley opens gradually instead of starting as a pit. */
  const HEAD = new Float32Array(G * G);
  for (let ri = 0; ri < rivers.length; ri++) {
    const P = rivers[ri].points;
    // Walls take their height from a level that eases down past each waterfall. Straight off the
    // stepped water level, a fall would cut a sheer, saw-toothed line up the whole valley side.
    const wall = new Float32Array(P.length);
    for (let i = 0; i < P.length; i++) {
      const step = i ? Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z) : 0;
      wall[i] = i ? Math.max(P[i].level, wall[i - 1] - step * FALL_WALL_GRADE) : P[i].level;
    }
    // Further up the valley sides the steps in the river don't show: there the height follows the river's average fall.
    const even = wall.map((_, i) => {
      let sum = 0;
      for (let j = -12; j <= 12; j++) sum += wall[Math.min(P.length - 1, Math.max(0, i + j))];
      return sum / 25;
    });
    /** How far the river turns over the next and last few strides (radians, signed). */
    const turn = P.map((p, i) => {
      const a = P[Math.max(0, i - 6)];
      const b = P[Math.min(P.length - 1, i + 6)];
      const c = Math.atan2((p.x - a.x) * (b.z - p.z) - (p.z - a.z) * (b.x - p.x), (p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z));
      return Math.max(-1, Math.min(1, c / 0.7));
    });
    const gorge = P.map((_, i) => {
      const a = P[Math.max(0, i - 12)];
      const b = P[Math.min(P.length - 1, i + 12)];
      return smoothstep((a.level - b.level) / (24 * LINE_STEP), 0.06, 0.3);
    });
    for (let i = 0; i + 1 < P.length; i++) {
      const p = P[i];
      const q = P[i + 1];
      const hw = Math.max(p.width, q.width) / 2;
      // Current: along the river, faster where the water surface falls (not counting waterfalls).
      const a = P[Math.max(0, i - 4)];
      const b = P[Math.min(P.length - 1, i + 4)];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const drop = Math.max(0, a.level - b.level);
      const grad = drop > 3 ? 0 : drop / len;
      const speed = Math.min(3.8, 0.8 + grad * 45);
      const fx = ((b.x - a.x) / len) * speed;
      const fz = ((b.z - a.z) / len) * speed;
      const R = hw + reach;
      const x0 = Math.max(0, Math.floor((Math.min(p.x, q.x) - R - grid.minX) / grid.cell));
      const x1 = Math.min(G - 1, Math.ceil((Math.max(p.x, q.x) + R - grid.minX) / grid.cell));
      const z0 = Math.max(0, Math.floor((Math.min(p.z, q.z) - R - grid.minZ) / grid.cell));
      const z1 = Math.min(G - 1, Math.ceil((Math.max(p.z, q.z) + R - grid.minZ) / grid.cell));
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const l2 = dx * dx + dz * dz || 1;
      for (let iz = z0; iz <= z1; iz++) {
        const z = grid.minZ + iz * grid.cell;
        for (let ix = x0; ix <= x1; ix++) {
          const x = grid.minX + ix * grid.cell;
          const u = ((x - p.x) * dx + (z - p.z) * dz) / l2;
          const t = u < 0 ? 0 : u > 1 ? 1 : u;
          const ox = x - p.x - dx * t;
          const oz = z - p.z - dz * t;
          if (ox * ox + oz * oz > R * R) continue;
          const width = (p.width + (q.width - p.width) * t) / 2;
          const k = iz * G + ix;
          const out = Math.sqrt(ox * ox + oz * oz) - width;
          const s = out < 9 ? out - wobble(k) * (1 - smoothstep(out, 1, 7)) : out;
          const level = p.level + (q.level - p.level) * t;
          // Nearest channel wins; where two channels overlap (a tributary joining), the lower water does.
          const both = s < 0 && S[k] < 0 && SR[k] !== ri;
          HOLD[k] = Math.max(HOLD[k], level - Math.max(0, s - 4) * 1.05);
          const id = ri * 100000 + i;
          const first = both ? level < SL[k] : s < S[k];
          const other = Math.abs(id - AT[k]) > 8;
          if (first && other && S[k] < Infinity && depthOf(SL[k], S[k]) < depthOf(SL2[k], S2[k])) {
            S2[k] = S[k];
            SL2[k] = SL[k];
            SW2[k] = SW[k];
            BEND2[k] = BEND[k];
            GORGE2[k] = GORGE[k];
            HEAD2[k] = HEAD[k];
            AT2[k] = AT[k];
          } else if (!first && other && depthOf(level, s) < depthOf(SL2[k], S2[k])) {
            S2[k] = s;
            SL2[k] = level;
            SW2[k] = wallAt(wall, even, i, t, s);
            BEND2[k] = (turn[i] + (turn[i + 1] - turn[i]) * t) * Math.sign(dx * oz - dz * ox);
            GORGE2[k] = gorge[i] + (gorge[i + 1] - gorge[i]) * t;
            HEAD2[k] = 1 - smoothstep((i + t) * LINE_STEP, 0, 60);
            AT2[k] = id;
          }
          if (first) {
            AT[k] = id;
            S[k] = s;
            SL[k] = level;
            SW[k] = wallAt(wall, even, i, t, s);
            SR[k] = ri;
            HEAD[k] = 1 - smoothstep((i + t) * LINE_STEP, 0, 60);
            SD[k] = p.chute ? 0.35 : Math.min(2.4, 0.8 + 0.2 * width) + (p.pool ?? 0) * (1 - t) + (q.pool ?? 0) * t;
            FOAM[k] = p.foam + (q.foam - p.foam) * t;
            ALONG[k] = (i + t) * LINE_STEP;
            ACROSS[k] = (out + width) * (Math.sign(dx * oz - dz * ox) || 1);
            CHUTE[k] = p.chute && q.chute ? 1 : 0;
            BEND[k] = (turn[i] + (turn[i + 1] - turn[i]) * t) * Math.sign(dx * oz - dz * ox);
            GORGE[k] = gorge[i] + (gorge[i + 1] - gorge[i]) * t;
            SHW[k] = width;
            FX[k] = fx;
            FZ[k] = fz;
          }
        }
      }
    }
  }

  const W = water.n;
  const bar = new Float32Array(G * G);
  const fine: WaterDetail = {
    n: G,
    cell: grid.cell,
    level: new Float32Array(G * G).fill(NaN),
    flowX: new Float32Array(G * G),
    flowZ: new Float32Array(G * G),
    foam: FOAM,
    along: ALONG,
    across: ACROSS,
    chute: CHUTE,
  };
  /** Valley sides cut back by the river. */
  const cutBack: number[] = [];
  /** Metres inside the lake (negative) or outside it, near enough. */
  const offShore = lakeMask ? lakeDistance(lakeMask, W, water.cell) : null;
  for (let iz = 0; iz < G; iz++) {
    for (let ix = 0; ix < G; ix++) {
      const k = iz * G + ix;
      const s = S[k];
      const h = grid.at(ix, iz);
      const shore = offShore ? sampleGrid(offShore, W, ix / W_STEP, iz / W_STEP) : Infinity;
      if (s >= reach) {
        if (lake && shore < 9) {
          fine.level[k] = lake.level;
          // Nothing past the shore lies below the lake.
          if (shore > 4.5) grid.set(ix, iz, Math.max(h, lake.level + 0.1 + (shore - 4.5) * 0.04));
        }
        continue;
      }
      const L = SL[k];
      const x = ix * grid.cell;
      const z = iz * grid.cell;
      const inLake = shore < 2;
      // Gravel on the inside of bends, less on straights, none on the outside or in a gorge.
      const patch = rock.fbm(x * 0.045 + 31, z * 0.045, 2);
      const b = Math.max(0, Math.min(1, BEND[k] * 1.5 + patch * 1.3 - 0.12)) * (1 - GORGE[k] * 0.7);
      bar[k] = b;
      /** Height of a valley side, `s` metres from a channel. */
      const valley = (s: number, L: number, from: number, bend: number, b: number, gorge: number, head: number): number => {
        // In open country: a gentle bank with the meadow behind it, a cut bank outside a bend, a flat bar inside.
        const cut = Math.max(0, Math.min(1, -bend * 1.4 + patch * 0.6));
        const lip = Math.min(1.3, s * 0.7) * cut + Math.min(0.5, s * 0.34) * (1 - cut) * (1 - 0.65 * b);
        const open = lip + s * 0.05 + Math.max(0, s - 2.5) ** 2 * 0.02;
        // In a gorge: rough walls, no two stretches equally steep, steeper further up where they meet the uncut land.
        const slope = WALL_SLOPE * (0.95 + 0.75 * rock.fbm(x * 0.017, z * 0.017, 3)) * (0.75 + s / 60);
        const rough = rock.fbm(x * 0.06, z * 0.06, 2) * 2.5 * smoothstep(s, 3, 14) + rock.fbm(x * 0.2, z * 0.2, 2) * 0.7 * smoothstep(s, 0.5, 3);
        const base = (from - L) * smoothstep(s, 0, 2 + Math.min(6, (from - L) * 1.6));
        const spurs = rock.fbm(x * 0.028, z * 0.028 + 11, 3) * s * 0.45;
        const wall = base + s * slope + rough + spurs * 0.5;
        const meadow = base + open + spurs * smoothstep(s, 6, 20);
        // Whatever the slope, the sides have met the uncut land before the river's reach ends.
        const rise = meadow + (wall - meadow) * gorge + Math.max(0, s - 34) ** 2 * 0.07;
        return L + Math.max(0.05 + s * 0.05, rise) + 14 * head * smoothstep(s, 0, 12);
      };
      let nh: number;
      if (s < 0) {
        const t = Math.min(1, -s / Math.max(1, SHW[k]));
        const stones = CHUTE[k] ? rock.noise(x * 0.5, z * 0.5) * 0.25 : rock.noise(x * 0.3, z * 0.3) * 0.16 * t;
        // Deepest under the outside bank, shelving up on the inside.
        const bed = L - Math.max(0.02, SD[k] * (1 - Math.pow(1 - t, 1.7 - 0.6 * BEND[k])) + stones);
        // Where the river crosses a dip its bed is filled up too, or the bank would drop sheer into deep water.
        nh = inLake ? Math.min(h, bed) : bed;
      } else {
        // (Where even the lowest a side could be is well above the land, there is nothing to cut.)
        nh = leastSide(L, s) > h + 8 ? leastSide(L, s) : valley(s, L, SW[k], BEND[k], b, GORGE[k], HEAD[k]);
        if (S2[k] < reach && leastSide(SL2[k], S2[k]) < h + 8) {
          const by = Math.max(0, S2[k]);
          const beside = valley(by, SL2[k], SW2[k], BEND2[k], 0, GORGE2[k], HEAD2[k]);
          nh = softMin(nh, beside, 5 * smoothstep(Math.min(s, by), 3, 14));
        }
        // The top of a valley side rolls over into the land above it.
        nh = softMin(nh, h, 7 * smoothstep(s, 5, 16) * (1 - smoothstep(s, 55, reach)));
        // Low ground beside a river is built up so the water stays in its bed, on this side and the far one.
        if (!inLake) nh = Math.max(nh, Math.min(HOLD[k] + Math.min(0.5, 0.05 + s * 0.16 * (1 - 0.6 * b)), L + 0.06 + s * 1.4));
        if (s > 0.7 && Math.abs(nh - h) > 0.1) cutBack.push(k);
      }
      grid.set(ix, iz, nh);

      if (inLake || (lake && shore < 9 && s > MARGIN)) {
        fine.level[k] = lake!.level;
        FOAM[k] = 0;
        if (shore > 4.5 && s > 0) grid.set(ix, iz, Math.max(nh, lake!.level + 0.1 + (shore - 4.5) * 0.04));
      } else if (s < 1.6) {
        fine.level[k] = L;
        fine.flowX[k] = FX[k];
        fine.flowZ[k] = FZ[k];
      }
      if (s < 7 && ix % W_STEP === 0 && iz % W_STEP === 0) {
        const w = (iz / W_STEP) * W + ix / W_STEP;
        // A river reaching the lake keeps the lake's level.
        if (!(water.level[w] === water.level[w]) || water.level[w] < L) {
          if (!(lakeMask && lakeMask[w])) {
            water.level[w] = L;
            water.flowX[w] = FX[k];
            water.flowZ[w] = FZ[k];
          }
        }
      }
    }
  }
  // Where two stretches of river claim neighbouring ground their heights disagree a little: ease that out.
  const eased = new Float32Array(cutBack.length);
  for (let pass = 0; pass < 6; pass++) {
    cutBack.forEach((k, i) => {
      const H = grid.heights;
      const x = k % G;
      eased[i] = x === 0 || x === G - 1 || k < G || k >= G * (G - 1) ? H[k] : H[k] * 0.4 + (H[k - 1] + H[k + 1] + H[k - G] + H[k + G]) * 0.15;
    });
    cutBack.forEach((k, i) => (grid.heights[k] = eased[i]));
  }
  // The water stays in its bed.
  for (const k of cutBack) if (S[k] < 4 && (!offShore || fine.level[k] !== lake?.level)) grid.heights[k] = Math.max(grid.heights[k], SL[k] + 0.06);
  water.detail = fine;
  return { bank: S, bar };
}

/** Per water-grid vertex: metres to the lake's edge, negative inside it (only good to a few cells). */
function lakeDistance(mask: Uint8Array, N: number, cell: number): Float32Array {
  const d = new Float32Array(N * N);
  const R = 4;
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const m = mask[z * N + x];
      let best = R + 1;
      for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
        const a = x + i;
        const b = z + j;
        if (a < 0 || b < 0 || a >= N || b >= N || mask[b * N + a] === m) continue;
        best = Math.min(best, Math.hypot(i, j));
      }
      d[z * N + x] = (m ? 0.5 - best : best - 0.5) * cell;
    }
  }
  return d;
}

/** Bilinear read of an N x N field. */
function sampleGrid(f: Float32Array, N: number, x: number, z: number): number {
  const ix = Math.min(N - 2, Math.floor(x));
  const iz = Math.min(N - 2, Math.floor(z));
  const fx = x - ix;
  const fz = z - iz;
  const i = iz * N + ix;
  return (f[i] * (1 - fx) + f[i + 1] * fx) * (1 - fz) + (f[i + N] * (1 - fx) + f[i + N + 1] * fx) * fz;
}

// ---------------------------------------------------------------------------

type P = { x: number; z: number; f: number };

function chaikin(p: P[]): P[] {
  if (p.length < 3) return p;
  const out: P[] = [p[0]];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25, f: a.f });
    out.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75, f: b.f });
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Round off the grid's corners: each pass moves every point halfway to the middle of its neighbours. */
function relax(p: P[], passes: number): P[] {
  for (let k = 0; k < passes; k++) {
    p = p.map((q, i) => {
      if (i === 0 || i === p.length - 1) return q;
      const a = p[i - 1];
      const b = p[i + 1];
      return { x: q.x * 0.5 + (a.x + b.x) * 0.25, z: q.z * 0.5 + (a.z + b.z) * 0.25, f: q.f };
    });
  }
  return p;
}

function resample(p: P[], step: number): P[] {
  const out: P[] = [p[0]];
  let carry = 0;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    let t = step - carry;
    while (t <= len) {
      const u = t / len;
      out.push({ x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, f: u < 0.5 ? a.f : b.f });
      t += step;
    }
    carry = len - (t - step);
  }
  out.push(p[p.length - 1]);
  return out;
}
