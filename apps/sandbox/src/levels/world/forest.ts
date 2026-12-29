import type { TreeInstance } from '@ingine/engine/world/vegetation/Forest';
import { hash2, subSeed } from '@ingine/engine/procgen/random';
import { Noise2D } from '@ingine/engine/utils/noise';
import { Biome, type WorldMap } from './WorldGen';

export const TREE_PINE = 0;
export const TREE_OAK = 1;
export const TREE_BUSH = 2;
export const TREE_BIRCH = 3;
export const BOULDER = 4;

/** Spacing of the scatter grid, metres: one tree at most per cell. */
const CELL = 4.5;

/**
 * Where the trees grow. One candidate per 4.5 m cell, jittered; the chance
 * of a tree comes from the biome (thick in forest, a few in meadows, conifers
 * up high), a clumping noise so woods have glades and edges, and keep-outs:
 * water, roads, steep rock, and every site with a margin.
 */
export function plantForest(map: WorldMap): TreeInstance[] {
  const seed = subSeed(map.seed, 'forest');
  const g = map.grid;
  const noise = new Noise2D(seed);
  const half = g.size / 2;
  const trees: TreeInstance[] = [];
  // Sites keep clear (their own ground plus a margin).
  const clear = map.sites.map((s) => ({ x: s.x, z: s.z, r: s.radius + (s.kind === 'camp' ? 4 : 10) }));
  const n = { x: 0, y: 0, z: 0 };

  for (let z = -half + CELL; z < half - CELL; z += CELL) {
    for (let x = -half + CELL; x < half - CELL; x += CELL) {
      const cx = Math.floor(x / CELL);
      const cz = Math.floor(z / CELL);
      const px = x + hash2(seed, cx, cz) * CELL * 0.9;
      const pz = z + hash2(seed + 1, cx, cz) * CELL * 0.9;
      const { ix, iz } = g.toGrid(px, pz);
      if (ix < 2 || iz < 2 || ix >= g.n - 2 || iz >= g.n - 2) continue;
      const i = iz * g.n + ix;
      const b = map.biome[i];
      if (b === Biome.Water || b === Biome.Shore || b === Biome.Road || b === Biome.Snow) continue;
      // Near road surface, or under or right beside water.
      if (map.net.mask[i] > 0.01) continue;
      if (nearWet(map, ix, iz)) continue;
      g.normalAt(ix, iz, n);
      // Boulders come to rest on scree and high ground, with a stray one in the fields.
      const rocky = b === Biome.Rock ? 0.05 : b === Biome.Alpine ? 0.03 : 0.0035;
      const stone = n.y > 0.66 && hash2(seed + 7, cx, cz) < rocky;
      if (!stone && (b === Biome.Rock || n.y < 0.78)) continue;
      if (clear.some((c) => Math.abs(c.x - px) < c.r && Math.abs(c.z - pz) < c.r && Math.hypot(c.x - px, c.z - pz) < c.r)) continue;

      if (stone) {
        const s = hash2(seed + 3, cx, cz);
        trees.push({ x: px, y: g.heightAt(px, pz), z: pz, kind: BOULDER, scale: 0.35 + s * s * 1.5, yaw: hash2(seed + 6, cx, cz) * Math.PI * 2, tint: hash2(seed + 4, cx, cz) });
        continue;
      }

      // Woods come in clumps.
      const clump = noise.noise(px / 90, pz / 90) * 0.6 + noise.noise(px / 23, pz / 23) * 0.4;
      const h = g.heights[i];
      let p = 0;
      if (b === Biome.Forest) p = 0.55 + clump * 0.45;
      else if (b === Biome.Alpine) p = 0.12 + clump * 0.15;
      else if (b === Biome.Meadow) p = clump > 0.35 ? 0.25 : 0.015;
      else if (b === Biome.DryGrass) p = clump > 0.5 ? 0.12 : 0.006;
      const r = hash2(seed + 2, cx, cz);
      if (r >= p) {
        // Bushes fill in at the edges of woods.
        if (r < p + 0.1 && (b === Biome.Forest || (b === Biome.Meadow && clump > 0.2))) {
          trees.push({ x: px, y: g.heightAt(px, pz), z: pz, kind: TREE_BUSH, scale: 0.7 + hash2(seed + 3, cx, cz) * 0.7, yaw: r * 40, tint: hash2(seed + 4, cx, cz) });
        }
        continue;
      }
      // Conifers up high and in the thick of the woods, broadleaves lower down.
      const pineChance = b === Biome.Alpine ? 1 : Math.min(1, Math.max(0, (h - 45) / 50)) * 0.8 + 0.2;
      // Birches gather in stands, mostly out in the open or by the edge of a wood.
      const stand = noise.noise(px / 60 + 50, pz / 60) > (b === Biome.Forest ? 0.3 : 0.05);
      const kind = hash2(seed + 5, cx, cz) < pineChance ? TREE_PINE : stand ? TREE_BIRCH : TREE_OAK;
      trees.push({
        x: px,
        y: g.heightAt(px, pz),
        z: pz,
        kind,
        scale: (kind === TREE_PINE ? 0.8 : 0.75) + hash2(seed + 3, cx, cz) * 0.6,
        yaw: hash2(seed + 6, cx, cz) * Math.PI * 2,
        tint: hash2(seed + 4, cx, cz),
      });
    }
  }
  return trees;
}

/** Kinds of `riverStones`. */
export const STONE_BIG = 0;
export const STONE_SMALL = 1;

/**
 * Stones along the rivers: cobbles on the gravel bars, boulders where the
 * water runs fast, and a jumble of them round the foot and the lip of every
 * fall. Quiet stretches get next to none.
 */
export function riverStones(map: WorldMap): TreeInstance[] {
  const seed = subSeed(map.seed, 'river-stones');
  const g = map.grid;
  const n = { x: 0, y: 0, z: 0 };
  const out: TreeInstance[] = [];
  map.hydro.rivers.forEach((r, ri) => {
    const P = r.points;
    for (let i = 1; i < P.length - 1; i++) {
      const p = P[i];
      const a = P[Math.max(0, i - 5)];
      const b = P[Math.min(P.length - 1, i + 5)];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = -(b.z - a.z) / l;
      const nz = (b.x - a.x) / l;
      const grade = Math.min(1, (a.level - b.level) / l / 0.35);
      for (let k = 0; k < 7; k++) {
        const h = (q: number) => hash2(seed + q * 31 + ri, i, k);
        // Across the river: from the middle to a few strides up either bank.
        const side = h(1) < 0.5 ? -1 : 1;
        const off = p.width / 2 + (h(2) * h(2) * 7 - 2.2);
        const x = p.x + nx * side * off + (h(3) - 0.5) * 2;
        const z = p.z + nz * side * off + (h(4) - 0.5) * 2;
        const { ix, iz } = g.toGrid(x, z);
        if (ix < 2 || iz < 2 || ix >= g.n - 2 || iz >= g.n - 2) continue;
        const c = iz * g.n + ix;
        if (map.net.mask[c] > 0.01 || map.hydro.bank[c] > 1.4 + 3 * Math.max(p.chute ? 1 : 0, p.pool ?? 0)) continue;
        g.normalAt(ix, iz, n);
        if (n.y < 0.72) continue;
        // Keep the way over bridges, and under them, clear.
        if (map.net.bridges.some((q) => Math.hypot((q.ax + q.bx) / 2 - x, (q.az + q.bz) / 2 - z) < q.length / 2 + 3)) continue;
        if (map.sites.some((s) => Math.hypot(s.x - x, s.z - z) < s.radius)) continue;
        const bar = map.hydro.bar[c] * (1 - 0.5 * (off < p.width / 2 ? 1 : 0));
        const fast = Math.max(grade, p.foam * 0.8, p.chute ? 1 : 0);
        if (h(5) > 0.03 + 0.5 * bar + 0.75 * fast) continue;
        const big = h(6) < 0.12 + 0.55 * fast;
        const s = h(7);
        const scale = big ? 0.32 + s * s * (0.35 + 0.8 * fast) : 0.08 + s * 0.17;
        // Bedded in: the lowest ground under it, and a bit more.
        const low = Math.min(...[[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => g.heightAt(x + dx * scale * 0.7, z + dz * scale * 0.7)));
        out.push({ x, y: low - scale * 0.12, z, kind: big ? STONE_BIG : STONE_SMALL, scale, yaw: h(8) * Math.PI * 2, tint: h(9) });
      }
    }
  });
  return out;
}

/** Is there water at or right next to this grid vertex? */
function nearWet(map: WorldMap, ix: number, iz: number): boolean {
  const n = map.grid.n;
  // Within ~2 m.
  const R = Math.max(1, Math.round(2 / map.grid.cell));
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      const w = map.wet[(iz + dz) * n + ix + dx];
      if (w === w) return true;
    }
  }
  return false;
}

/** Remove trees within `r` of a point (secrets clear themselves a glade). */
export function clearTrees(trees: TreeInstance[], x: number, z: number, r: number): void {
  for (let k = trees.length - 1; k >= 0; k--) {
    const t = trees[k];
    if (Math.abs(t.x - x) < r && Math.abs(t.z - z) < r && Math.hypot(t.x - x, t.z - z) < r) trees.splice(k, 1);
  }
}
