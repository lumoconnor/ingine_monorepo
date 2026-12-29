import { mulberry32, subSeed } from '@ingine/engine/procgen/random';
import { smoothstep } from '@ingine/engine/procgen/fractal';
import { Biome, layoutScale, type WorldMap } from './WorldGen';

export type SiteKind = 'town' | 'village' | 'camp' | 'ruin';

export interface Site {
  /** Stable for a seed: `village-2`. Saves and loot will key off this. */
  id: string;
  kind: SiteKind;
  name: string;
  x: number;
  z: number;
  /** Height of the flattened ground. */
  y: number;
  /** Radius of the flattened ground, metres. */
  radius: number;
}

export const SITE_INFO: Record<SiteKind, { label: string; radius: number; color: string }> = {
  town: { label: 'Town', radius: 56, color: '#f2d27a' },
  village: { label: 'Village', radius: 30, color: '#f4efe1' },
  camp: { label: 'Bandit camp', radius: 16, color: '#e2573f' },
  ruin: { label: 'Ruined fortress', radius: 20, color: '#b9a7d6' },
};

/** Clear ground between the starting village and the nearest trouble, metres. */
const QUIET = 150;
/** Coarse search step, metres. */
const STEP = 8;

/**
 * Chooses where things will be built. Each kind scores the land for what it
 * wants, then spots are taken best-first with minimum spacing:
 *
 * - town: the biggest flat ground in the lowlands, close to a river or the lake
 * - villages: smaller flats, preferably near water, spread around the map
 * - bandit camps: small clearings in forest, well away from settlements
 * - ruined fortresses: hilltops that stand above their surroundings
 *
 * The ground under each site is flattened and blended into the terrain.
 * Buildings come in later milestones; for now a site is a spot and a name.
 */
export function placeSites(map: WorldMap, waterDist: Int16Array): Site[] {
  const rand = mulberry32(subSeed(map.seed, 'sites'));
  const g = map.grid;
  const W = map.water;
  const half = g.size / 2;
  const sites: Site[] = [];
  const names = new Set<string>();
  const name = (kind: SiteKind): string => {
    for (;;) {
      const n = makeName(kind, rand);
      if (!names.has(n)) {
        names.add(n);
        return n;
      }
    }
  };

  /** Height range over three rings out to `r`: how much levelling a site here would need. */
  const relief = (x: number, z: number, r: number): { relief: number; mean: number } => {
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    let n = 0;
    for (const f of [0, 0.4, 0.75, 1]) {
      const k = f === 0 ? 1 : 10;
      for (let a = 0; a < k; a++) {
        const t = (a / k) * Math.PI * 2 + f;
        const h = g.heightAt(x + Math.cos(t) * r * f, z + Math.sin(t) * r * f);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        sum += h;
        n++;
      }
    }
    return { relief: hi - lo, mean: sum / n };
  };
  /** Metres to the nearest water, or Infinity when further than ~160 m. */
  const water = (x: number, z: number): number => {
    const ix = Math.round((x - W.minX) / W.cell);
    const iz = Math.round((z - W.minZ) / W.cell);
    const d = waterDist[iz * W.n + ix];
    return d < 0 ? Infinity : d * W.cell;
  };

  interface Rule {
    kind: SiteKind;
    count: number;
    /** Keep within this many metres of the centre lines (the rim is mountains). */
    inner: number;
    maxRelief: number;
    /** Minimum distance to: same kind, other sites, the player's start. */
    gapSame: number;
    gapOther: number;
    gapSpawn: number;
    score(x: number, z: number, h: number, relief: number, water: number): number;
  }
  // Twice as many of each kind as the original 2 km world, on a quarter of the land: spacing is
  // tighter than plain scaling would give, but still leaves open country between places.
  const k = layoutScale(g);
  const rules: Rule[] = [
    {
      kind: 'town', count: 2, inner: 700 * k, maxRelief: 13, gapSame: 260, gapOther: 0, gapSpawn: 120,
      // Best by water; a town far from any has to be very flat and central to beat one that is.
      score: (x, z, h, rel, w) => (h > 70 ? -Infinity : -rel * 4 - Math.min(w, 260) * 0.08 - Math.hypot(x, z) * (0.012 / k)),
    },
    {
      kind: 'village', count: 6 + Math.floor(rand() * 5), inner: 800 * k, maxRelief: 10, gapSame: 140, gapOther: 145, gapSpawn: 90,
      score: (_x, _z, h, rel, w) => (h > 85 ? -Infinity : -rel * 3 - Math.min(w, 200) * 0.06),
    },
    {
      kind: 'ruin', count: 4 + Math.floor(rand() * 3), inner: 780 * k, maxRelief: 19, gapSame: 160, gapOther: 110, gapSpawn: 120,
      score: (x, z, h, rel) => {
        if (h < 45 || h > 150) return -Infinity;
        // Prominence: how far the spot stands above the land 90 m around it.
        let ring = 0;
        for (let a = 0; a < 8; a++) ring += g.heightAt(x + Math.cos(a * 0.785) * 90, z + Math.sin(a * 0.785) * 90);
        const prom = h - ring / 8;
        return prom < 5 ? -Infinity : prom * 2 - rel * 2;
      },
    },
    {
      kind: 'camp', count: 6, inner: 800 * k, maxRelief: 6, gapSame: 140, gapOther: 110, gapSpawn: 140,
      score: (x, z, h, rel, w) => (h > 110 || w < 30 ? -Infinity : (map.biomeAt(x, z) === Biome.Forest ? 25 : 0) - rel * 3),
    },
  ];

  for (const rule of rules) {
    const r = SITE_INFO[rule.kind].radius;
    const cands: { x: number; z: number; y: number; s: number }[] = [];
    for (let z = -rule.inner; z <= rule.inner; z += STEP) {
      for (let x = -rule.inner; x <= rule.inner; x += STEP) {
        if (Math.max(Math.abs(x), Math.abs(z)) > half - 120 * k) continue;
        const w = water(x, z);
        // Never build in or right beside water.
        if (w < r + 18) continue;
        const b = map.biomeAt(x, z);
        if (b === Biome.Rock || b === Biome.Snow || b === Biome.Water) continue;
        const rel = relief(x, z, r);
        if (rel.relief > rule.maxRelief) continue;
        const s = rule.score(x, z, g.heightAt(x, z), rel.relief, w);
        if (s === -Infinity) continue;
        cands.push({ x, z, y: rel.mean, s: s + rand() * 6 });
      }
    }
    cands.sort((a, b) => b.s - a.s);
    // You start in the village nearest the middle: bandits and deserters keep off it.
    const home = rule.kind === 'camp' || rule.kind === 'ruin'
      ? sites.filter((o) => o.kind === 'village').sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]
      : undefined;
    let placed = 0;
    for (const c of cands) {
      if (placed >= rule.count) break;
      if (Math.hypot(c.x - map.spawn.x, c.z - map.spawn.z) < rule.gapSpawn) continue;
      const clash = sites.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < (o.kind === rule.kind ? rule.gapSame : rule.gapOther));
      if (clash) continue;
      if (home && Math.hypot(home.x - c.x, home.z - c.z) < QUIET) continue;
      sites.push({ id: `${rule.kind}-${placed}`, kind: rule.kind, name: name(rule.kind), x: c.x, z: c.z, y: c.y, radius: r });
      placed++;
    }
  }

  const shore = shoreline(map);
  for (const s of sites) flatten(map, s, shore);
  return sites;
}

/** Level the ground under a site and ease it into the land around. */
function flatten(map: WorldMap, s: Site, shore: Shoreline): void {
  const g = map.grid;
  const blend = Math.max(12, s.radius * 0.6);
  const R = s.radius + 42;
  const a = g.toGrid(s.x - R, s.z - R);
  const b = g.toGrid(s.x + R, s.z + R);
  for (let iz = Math.max(0, a.iz); iz <= Math.min(g.n - 1, b.iz); iz++) {
    for (let ix = Math.max(0, a.ix); ix <= Math.min(g.n - 1, b.ix); ix++) {
      const d = Math.hypot(g.minX + ix * g.cell - s.x, g.minZ + iz * g.cell - s.z);
      if (d >= R) continue;
      const k = iz * g.n + ix;
      if (shore.dist[k] === 0) continue;
      const h = g.at(ix, iz);
      // The bigger the step to the land around, the longer the slope down to it.
      const t = smoothstep(d, s.radius, s.radius + Math.min(42, Math.max(blend, Math.abs(h - s.y) * 2.2)));
      g.set(ix, iz, besideWater(shore, k, h, s.y + (h - s.y) * t));
    }
  }
}

export interface Shoreline {
  /** Metres to the nearest water: 0 in it, Infinity beyond ~15 m. */
  dist: Float32Array;
  /** The level of that water. */
  level: Float32Array;
}

/** For dry ground within ~15 m of water: how far the nearest water is, and how high it stands. */
export function shoreline(map: WorldMap): Shoreline {
  const g = map.grid;
  const G = g.n;
  const dist = new Float32Array(G * G).fill(Infinity);
  const level = new Float32Array(G * G);
  for (let k = 0; k < G * G; k++) {
    const wl = map.wet[k];
    if (wl === wl && wl > g.heights[k] - 0.05) [dist[k], level[k]] = [0, wl];
  }
  // Two sweeps, each cell learning from the neighbours already done.
  const near: [number, number, number][] = [[-1, 0, 1], [0, -1, 1], [-1, -1, Math.SQRT2], [1, -1, Math.SQRT2]];
  for (const way of [1, -1]) {
    for (let n = 0; n < G * G; n++) {
      const k = way > 0 ? n : G * G - 1 - n;
      if (dist[k] === 0) continue;
      const ix = k % G;
      const iz = (k / G) | 0;
      for (let j = 0; j < 4; j++) {
        const [dx, dz, step] = near[j];
        const x = ix + dx * way;
        const z = iz + dz * way;
        if (x < 0 || z < 0 || x >= G || z >= G) continue;
        const o = z * G + x;
        const d = dist[o] + step * g.cell;
        if (d < dist[k] && d < 15) {
          dist[k] = d;
          level[k] = level[o];
        }
      }
    }
  }
  return { dist, level };
}

/**
 * Earthworks beside water: from height `h` toward `to`, but an embankment slopes down to the
 * water rather than ending in a sheer wall, and a cutting never lets the water in.
 */
export function besideWater(shore: Shoreline, k: number, h: number, to: number): number {
  const d = shore.dist[k];
  if (d === Infinity) return to;
  const wl = shore.level[k];
  if (to > h) return Math.min(to, Math.max(h, wl + 0.4 + d * 1.2));
  // (Further back it may dip gently below the water's level: the bank in between holds it.)
  return Math.max(to, Math.min(h, wl + 0.4 - Math.max(0, d - 4) * 0.4));
}

/** Rounds off the banks once sites and roads have been cut into them, leaving the roads (`road` > 0) and every bank nobody touched (still as in `uncut`) be. */
export function softenBanks(map: WorldMap, road: Float32Array, uncut: Float32Array, passes = 4): void {
  const g = map.grid;
  const G = g.n;
  const { dist, level } = shoreline(map);
  const cells: number[] = [];
  const touched = new Uint8Array(G * G);
  for (let k = 0; k < G * G; k++) {
    if (dist[k] >= 15 || Math.abs(g.heights[k] - uncut[k]) < 0.05) continue;
    const x = k % G;
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) if (x + dx >= 0 && x + dx < G) touched[k + dz * G + dx] = 1;
  }
  for (let k = 0; k < G * G; k++) {
    if (!touched[k]) continue;
    const x = k % G;
    if (road[k] <= 0 && dist[k] > 0 && dist[k] < 15 && x > 0 && x < G - 1 && k >= G && k < G * (G - 1)) cells.push(k);
  }
  const next = new Float32Array(cells.length);
  for (let pass = 0; pass < passes; pass++) {
    cells.forEach((k, i) => {
      let sum = g.heights[k] * 2;
      let n = 2;
      for (const o of [k - 1, k + 1, k - G, k + G]) {
        // Slope down to the water, not to the bed under it.
        sum += dist[o] === 0 ? Math.max(g.heights[o], Math.min(g.heights[k], level[o])) : g.heights[o];
        n++;
      }
      // The bank still holds the water in (beside a fall, its own water: the nearest may be the pool below).
      const own = map.wet[k] === map.wet[k] ? map.wet[k] : -Infinity;
      next[i] = Math.max(sum / n, Math.min(g.heights[k], Math.max(level[k] + 0.4, own + 0.1)));
    });
    cells.forEach((k, i) => (g.heights[k] = next[i]));
  }
}

const START = ['Ald', 'Bram', 'Cor', 'Dun', 'El', 'Fen', 'Garr', 'Hal', 'Ives', 'Kel', 'Lor', 'Mar', 'Nor', 'Os', 'Pel', 'Rav', 'Sel', 'Tor', 'Wex', 'Yar'];
const END: Record<SiteKind, string[]> = {
  town: ['mere', 'ford', 'haven', 'bridge', 'gate', 'market'],
  village: ['by', 'stead', 'wick', 'ham', 'combe', 'well', 'thorpe', 'ley'],
  camp: ["'s Hollow", "'s Den", "'s Rest", "'s Cut"],
  ruin: [' Keep', ' Watch', ' Hold', ' Tor'],
};

function makeName(kind: SiteKind, rand: () => number): string {
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  return pick(START) + pick(END[kind]);
}
