import * as THREE from 'three';
import { appointReeves, planBounties, type Bounty, type Reeve } from './bounties';
import { Noise2D } from '@ingine/engine/utils/noise';
import { HeightGrid } from '@ingine/engine/procgen/HeightGrid';
import { raiseMountains } from '@ingine/engine/procgen/erosion';
import { smoothstep } from '@ingine/engine/procgen/fractal';
import { subSeed } from '@ingine/engine/procgen/random';
import type { TerrainSource } from '@ingine/engine/world/terrain/TerrainStreamer';
import type { WaterGrid } from '@ingine/engine/world/water/WaterGrid';
import { generateWater, type Hydrology } from './hydrology';
import { placeSites, type Site } from './sites';
import { buildRoads, type RoadNet } from './roads';
import { layoutSettlements, type Settlement } from './settlements';
import { layoutOutposts, type Outpost } from './outposts';
import { plantForest, riverStones } from './forest';
import { hideCaches, type Cache } from './secrets';
import type { GrassSample } from '@ingine/engine/world/vegetation/Grass';
import type { TreeInstance } from '@ingine/engine/world/vegetation/Forest';

/** Ground types. Later layers (forests, villages, camps) read these to decide what goes where. */
export const Biome = {
  Meadow: 0,
  DryGrass: 1,
  Forest: 2,
  Alpine: 3,
  Rock: 4,
  Snow: 5,
  /** Under a river or lake. */
  Water: 6,
  /** Sand and gravel at the water's edge. */
  Shore: 7,
  /** Road or path surface. */
  Road: 8,
} as const;
export type Biome = (typeof Biome)[keyof typeof Biome];

export const BIOME_INFO: { name: string; color: number }[] = [
  { name: 'Meadow', color: 0x6f8f4e },
  { name: 'Dry grass hills', color: 0x8b8c58 },
  { name: 'Forest floor', color: 0x557d3c },
  { name: 'Alpine scrub', color: 0x757a5c },
  { name: 'Rock', color: 0x8a8378 },
  { name: 'Snow', color: 0xeef1f4 },
  { name: 'Water', color: 0x3a7fae },
  { name: 'Shore', color: 0xab9f80 },
  { name: 'Road', color: 0x9a8160 },
];

/** Ground colour under water (gravel and silt); the water surface is drawn over it. */
const BED_COLOR = new THREE.Color(0x857a5c);

export interface WorldSettings {
  seed: number;
  /** Side length in metres. Default 1024. */
  size?: number;
  /** Height grid spacing in metres. Default 1. */
  cell?: number;
}

/** Heights where the look of the land changes, in metres. */
const SNOW_LINE = 142;
const ALPINE_LINE = 100;
const DRY_HILLS = 46;

const _n = new THREE.Vector3();
const palette = BIOME_INFO.map((b) => new THREE.Color(b.color));

/**
 * The generated world: a height grid plus the maps later layers build on.
 * Same seed, same world, on every machine.
 *
 * Layers so far: land shape, lakes/rivers/waterfalls (hydrology.ts), site
 * spots (sites.ts), roads and bridges (roads.ts), then biomes. Buildings,
 * dressing and loot will each add a pass that reads and edits these maps.
 */
export class WorldMap implements TerrainSource {
  readonly grid: HeightGrid;
  /** 0..1 per grid vertex: drives forest vs open grass. */
  readonly moisture: Float32Array;
  /** Biome per grid vertex. */
  readonly biome: Uint8Array;
  /** Water surface height over each grid vertex (NaN = dry). */
  readonly wet: Float32Array;
  hydro!: Hydrology;
  /** Where things are (or will be) built. */
  sites: Site[] = [];
  net: RoadNet = { roads: [], bridges: [], mask: new Float32Array(0) };
  /** What stands in each village and the town. */
  settlements: Settlement[] = [];
  /** Bandit camps and ruined fortresses. */
  outposts: Outpost[] = [];
  /** Every tree and bush. */
  trees: TreeInstance[] = [];
  /** Boulders and cobbles along the rivers. */
  stones: TreeInstance[] = [];
  /** Hidden caches. */
  caches: Cache[] = [];
  /** Who speaks for each settlement, and the work they have going. */
  reeves: Reeve[] = [];
  bounties: Bounty[] = [];
  readonly spawn = new THREE.Vector3();
  spawnYaw = 0;
  /** The village (or town) you start in, if one was safe enough. */
  spawnSite: string | null = null;
  /** Generation time in ms (for the debug map). */
  genMs = 0;

  constructor(readonly seed: number, size: number, cell: number) {
    this.grid = new HeightGrid(-size / 2, -size / 2, size, cell);
    const n = this.grid.n * this.grid.n;
    this.moisture = new Float32Array(n);
    this.biome = new Uint8Array(n);
    this.wet = new Float32Array(n).fill(NaN);
  }

  get water(): WaterGrid {
    return this.hydro.water;
  }

  /** 0..1: sand and gravel along the lake, and a narrower strip along the rivers. */
  private shoreAt(i: number, h: number, wl: number): number {
    const { lake, bank, bar } = this.hydro;
    const s = bank[i];
    // Gravel in bars, a hand's width of it elsewhere: mostly the grass comes right down to the water.
    const river = s < 12 ? 1 - smoothstep(s, 0.1 + 2.2 * bar[i], 0.7 + 4.5 * bar[i]) : 0;
    const onLake = !!lake && wl === wl && Math.abs(wl - lake.level) < 0.05;
    // (A river's last stretch lies at the lake's level too, but its water map is coarse: its own distance is smoother.)
    return Math.max(river, onLake ? (1 - smoothstep(h - wl, 0.2, 0.75)) * smoothstep(s, 11, 14) : 0);
  }

  /** Blend weights of each ground look at a vertex: shared by the colours and the biome map. */
  private layers(ix: number, iz: number, ny: number) {
    const g = this.grid;
    const i = iz * g.n + ix;
    const h = g.heights[i];
    const m = this.moisture[i];
    const steep = 1 - ny;
    // Snow line wobbles a little so it isn't a contour line.
    const snowLine = SNOW_LINE + (Math.sin(ix * g.cell * 0.043) + Math.sin(iz * g.cell * 0.057 + ix * g.cell * 0.02)) * 5;
    const wl = this.wet[i];
    const wet = wl === wl;
    return {
      road: this.net.mask.length ? this.net.mask[i] : 0,
      bed: wet ? smoothstep(wl - h, -0.05, 0.25) : 0,
      shore: this.shoreAt(i, h, wl),
      dry: smoothstep(h, DRY_HILLS - 12, DRY_HILLS + 18) * (1 - smoothstep(m, 0.45, 0.7)),
      forest: smoothstep(m, 0.52, 0.66) * (1 - smoothstep(h, ALPINE_LINE - 15, ALPINE_LINE + 5)),
      alpine: smoothstep(h, ALPINE_LINE - 12, ALPINE_LINE + 14),
      rock: smoothstep(steep, 0.17, 0.38),
      snow: smoothstep(h, snowLine - 10, snowLine + 6) * (1 - smoothstep(steep, 0.28, 0.42)),
    };
  }

  colorAt(ix: number, iz: number, normal: THREE.Vector3, out: THREE.Color): void {
    const w = this.layers(ix, iz, normal.y);
    out.copy(palette[Biome.Meadow]);
    out.lerp(palette[Biome.DryGrass], w.dry);
    out.lerp(palette[Biome.Forest], w.forest);
    out.lerp(palette[Biome.Alpine], w.alpine);
    out.lerp(palette[Biome.Rock], w.rock);
    out.lerp(palette[Biome.Snow], w.snow);
    out.lerp(palette[Biome.Shore], w.shore * (1 - w.rock * 0.7));
    out.lerp(palette[Biome.Road], w.road);
    out.lerp(BED_COLOR, w.bed);
  }

  /** What grows at a point: thick in meadows, thin in deep woods and on dry hills, none on roads, rock, snow or shore. */
  grassAt(x: number, z: number, out: GrassSample): boolean {
    const g = this.grid;
    const { ix, iz } = g.toGrid(x, z);
    if (ix < 1 || iz < 1 || ix >= g.n - 1 || iz >= g.n - 1) return false;
    g.normalAt(ix, iz, _n);
    const w = this.layers(ix, iz, _n.y);
    const bare = Math.max(w.road * 1.6, w.bed, w.shore * 1.3, w.rock, w.snow);
    if (bare > 0.8) return false;
    out.density = (1 - bare) * (1 - 0.55 * w.forest) * (1 - 0.35 * w.alpine);
    // Reeds and long grass by the water.
    const s = this.hydro.bank[iz * g.n + ix];
    const reeds = s > 0 && s < 4 ? (1 - smoothstep(s, 0.8, 4)) * (1 - this.hydro.bar[iz * g.n + ix]) : 0;
    out.height = 0.55 * reeds + 0.4 + 0.22 * w.dry - 0.12 * w.alpine + 0.1 * w.forest;
    out.flowers = 0.045 * (1 - w.forest) * (1 - w.dry * 0.6) * (1 - w.alpine);
    out.y = g.heightAt(x, z);
    this.colorAt(ix, iz, _n, out.color);
    return true;
  }

  /** @internal Fill the biome map from the same weights the colours use. */
  classify(): void {
    const g = this.grid;
    const n = new THREE.Vector3();
    for (let iz = 0; iz < g.n; iz++) {
      for (let ix = 0; ix < g.n; ix++) {
        g.normalAt(ix, iz, n);
        const w = this.layers(ix, iz, n.y);
        let b: Biome = Biome.Meadow;
        if (w.dry > 0.5) b = Biome.DryGrass;
        if (w.forest > 0.5) b = Biome.Forest;
        if (w.alpine > 0.5) b = Biome.Alpine;
        if (w.rock > 0.5) b = Biome.Rock;
        if (w.snow > 0.5) b = Biome.Snow;
        if (w.shore > 0.5) b = Biome.Shore;
        if (w.road > 0.5) b = Biome.Road;
        if (w.bed > 0.5) b = Biome.Water;
        this.biome[iz * g.n + ix] = b;
      }
    }
  }

  biomeAt(x: number, z: number): Biome {
    const { ix, iz } = this.grid.toGrid(x, z);
    const n = this.grid.n - 1;
    return this.biome[Math.min(n, Math.max(0, iz)) * this.grid.n + Math.min(n, Math.max(0, ix))] as Biome;
  }

  heightAt(x: number, z: number): number {
    return this.grid.heightAt(x, z);
  }

  /** A cheap fingerprint of the generated world (determinism checks). */
  checksum(): number {
    let h = 0;
    const H = this.grid.heights;
    for (let i = 0; i < H.length; i += 97) h = (Math.imul(h, 31) + Math.round(H[i] * 100)) | 0;
    for (let i = 0; i < this.biome.length; i += 89) h = (Math.imul(h, 31) + this.biome[i]) | 0;
    const L = this.water.level;
    for (let i = 0; i < L.length; i += 13) if (L[i] === L[i]) h = (Math.imul(h, 31) + Math.round(L[i] * 100)) | 0;
    for (const s of this.sites) h = (Math.imul(h, 31) + Math.round(s.x * 7 + s.z * 13 + s.y * 100)) | 0;
    for (const r of this.net.roads) h = (Math.imul(h, 31) + r.points.length) | 0;
    for (const st of this.settlements) {
      for (const b of st.buildings) h = (Math.imul(h, 31) + Math.round(b.x * 7 + b.z * 13 + b.yaw * 100 + b.w * 10)) | 0;
      for (const v of st.villagers) h = (Math.imul(h, 31) + v.path.length + Math.round(v.x * 3)) | 0;
    }
    h = (Math.imul(h, 31) + this.trees.length) | 0;
    for (const c of this.caches) h = (Math.imul(h, 31) + Math.round(c.x * 7 + c.z * 13)) | 0;
    for (const o of this.outposts) {
      h = (Math.imul(h, 31) + o.walls.length * 7 + o.tents.length) | 0;
      for (const g of o.guards) h = (Math.imul(h, 31) + Math.round(g.x * 5 + g.z * 11 + g.y * 3)) | 0;
    }
    return h >>> 0;
  }
}

/**
 * Land shape, in metres above a base of ~20:
 *
 * - a continental field decides where the highlands are; the world's rim is
 *   always mountainous so the map has a natural border
 * - mountains rise there and running water carves them as they do, which
 *   makes branching valleys, spurs and crests (engine procgen/erosion.ts)
 * - fbm hills roll across the mid-lands
 * - gentle undulation everywhere else (the grassy fields)
 * - domain warping bends it all so nothing lines up with the axes
 *
 * The middle of the map is kept low and open: that's where the player starts.
 */
export function generateWorld(settings: WorldSettings): WorldMap {
  const t0 = performance.now();
  const size = settings.size ?? 1024;
  const cell = settings.cell ?? 1;
  const seed = settings.seed >>> 0;
  const map = new WorldMap(seed, size, cell);
  const half = size / 2;
  // Layout distances were tuned on a 2 km world; the land's features (ridges, hills) keep their size.
  const k = layoutScale(map.grid);

  const nWarp = new Noise2D(subSeed(seed, 'warp'));
  const nCont = new Noise2D(subSeed(seed, 'continent'));
  const nRidge = new Noise2D(subSeed(seed, 'ridges'));
  const nHillMask = new Noise2D(subSeed(seed, 'hill-mask'));
  const nHill = new Noise2D(subSeed(seed, 'hills'));
  const nField = new Noise2D(subSeed(seed, 'fields'));
  const nMoist = new Noise2D(subSeed(seed, 'moisture'));

  /** Where the land rises, 0..1, and the low, broad shape everything starts from. */
  const shape = (x: number, z: number) => {
    const wx = x + nWarp.fbm(x * 0.0016, z * 0.0016, 3) * 140 * k;
    const wz = z + nWarp.fbm(x * 0.0016 + 31.7, z * 0.0016 - 12.3, 3) * 140 * k;
    // Where the highlands are scales with the map, so a smaller world still has a few ranges.
    const cont = nCont.fbm((wx * 0.0008) / k, (wz * 0.0008) / k, 3);
    // The border range: a rounded square whose inner edge wanders in and out, with bays and spurs.
    const out = Math.pow(Math.pow(Math.abs(x) / half, 5) + Math.pow(Math.abs(z) / half, 5), 0.2);
    const rim = smoothstep(out + nRidge.fbm(x * 0.0035, z * 0.0035, 3) * 0.17, 0.7, 0.98);
    const centre = 1 - smoothstep(Math.hypot(x, z), 160 * k, 420 * k);
    const mountains = Math.max(smoothstep(cont, 0.04, 0.42), rim) * (1 - centre);
    return { wx, wz, cont, mountains };
  };

  map.grid.fill((x, z) => {
    const { wx, wz, cont, mountains } = shape(x, z);
    const hillMask = smoothstep(nHillMask.fbm((wx * 0.0011) / k, (wz * 0.0011) / k, 2), -0.5, 0.3);
    const hills = (nHill.fbm(wx * 0.0032, wz * 0.0032, 4) * 0.5 + 0.5) * 42 * hillMask * (1 - 0.6 * mountains);

    // Fields still roll: long gentle swells plus small bumps underfoot.
    const fields =
      nField.fbm(x * 0.0045, z * 0.0045, 3) * 6 + nField.fbm(x * 0.013, z * 0.013, 3) * 1.8 + nField.fbm(x * 0.06, z * 0.06, 2) * 0.3;

    return 20 + cont * 10 + hills + fields;
  });

  // Mountains rise out of that and are carved by water as they do.
  raiseMountains(map.grid, {
    seed: subSeed(seed, 'erosion'),
    uplift: (x, z) => {
      const m = shape(x, z).mountains;
      // Some stretches rise faster than others: high peaks, low saddles.
      return m * (0.95 + 1.3 * nRidge.fbm(x * 0.0055 + 9.1, z * 0.0055, 2));
    },
    // Harder and softer rock.
    talus: (x, z) => 0.92 + 0.4 * nRidge.fbm(x * 0.011, z * 0.011 + 40, 2),
    steepness: 4,
    concavity: 0.36,
    bend: (x, z) => [nWarp.fbm(x * 0.022, z * 0.022, 2) * 7, nWarp.fbm(x * 0.022 + 7, z * 0.022 - 5, 2) * 7],
  });
  // Broken rock: small knobs and hollows, only where it's steep.
  roughen(map.grid, nRidge);

  // Lakes, rivers and waterfalls (carves the grid). Keep the lake away from the middle, where you start.
  const g = map.grid;
  map.hydro = generateWater(g, seed, { x: 0, z: 0, r: 260 * k });
  const W = map.water;
  for (let iz = 0; iz < g.n; iz++) {
    for (let ix = 0; ix < g.n; ix++) map.wet[iz * g.n + ix] = W.levelAt(g.minX + ix * cell, g.minZ + iz * cell);
  }
  const nearWater = waterDistance(W);
  /** Height-grid cells per water-grid cell. */
  const ws = Math.round(W.cell / cell);

  // Moisture: low-frequency noise, wetter in low ground and along rivers.
  for (let iz = 0; iz < g.n; iz++) {
    for (let ix = 0; ix < g.n; ix++) {
      const x = g.minX + ix * cell;
      const z = g.minZ + iz * cell;
      const i = iz * g.n + ix;
      const m = nMoist.fbm(x * 0.0028, z * 0.0028, 4) * 0.5 + 0.5;
      const lowWet = 1 - smoothstep(g.heights[i], 25, 90);
      const wd = nearWater[Math.round(iz / ws) * W.n + Math.round(ix / ws)];
      const river = wd < 0 ? 0 : Math.max(0, 1 - wd / 16) * 0.3;
      map.moisture[i] = Math.min(1, m * 0.85 + lowWet * 0.15 + river);
    }
  }

  map.classify();
  // A provisional start on open meadow near the centre: sites keep their distance from it, which
  // leaves the middle of the map as open country. The real start moves into a village below.
  findSpawn(map);

  // Sites and the roads between them (both reshape the ground), then the biomes once more.
  const uncut = g.heights.slice();
  map.sites = placeSites(map, nearWater);
  map.net = buildRoads(map, map.sites, uncut);
  map.classify();
  map.settlements = layoutSettlements(map, map.sites);
  map.reeves = appointReeves(map);
  spawnInVillage(map);
  map.outposts = layoutOutposts(map, map.sites);
  map.trees = plantForest(map);
  map.stones = riverStones(map);
  map.caches = hideCaches(map, map.trees);
  map.bounties = planBounties(map);
  map.spawn.y = g.heightAt(map.spawn.x, map.spawn.z) + 0.05;
  map.genMs = performance.now() - t0;
  return map;
}

function roughen(g: HeightGrid, noise: Noise2D): void {
  const before = g.heights.slice();
  for (let iz = 1; iz < g.n - 1; iz++) {
    for (let ix = 1; ix < g.n - 1; ix++) {
      const i = iz * g.n + ix;
      const slope = Math.hypot(before[i + 1] - before[i - 1], before[i + g.n] - before[i - g.n]) / (2 * g.cell);
      const w = smoothstep(slope, 0.4, 0.85);
      if (w === 0) continue;
      const x = g.minX + ix * g.cell;
      const z = g.minZ + iz * g.cell;
      g.heights[i] += w * (noise.fbm(x * 0.045, z * 0.045, 2) * 2.2 + noise.fbm(x * 0.17, z * 0.17, 2) * 0.5);
    }
  }
}

/** Nearest gentle, open meadow to the centre, spiralling outward. */
function findSpawn(map: WorldMap): void {
  const g = map.grid;
  const waterDist = waterDistance(map.water);
  const ws = Math.round(map.water.cell / g.cell);
  const c = (g.n - 1) / 2;
  const maxR = Math.round((400 * layoutScale(g)) / g.cell);
  /** Flat within ~6 m. */
  const around = Math.round(6 / g.cell);
  for (let r = 0; r <= maxR; r += Math.max(1, Math.round(4 / g.cell))) {
    const steps = Math.max(1, Math.round(r * 2));
    for (let s = 0; s < steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      const ix = Math.round(c + Math.cos(a) * r);
      const iz = Math.round(c + Math.sin(a) * r);
      if (map.biome[iz * g.n + ix] !== Biome.Meadow) continue;
      // Dry feet: no water within ~24 m.
      const w = map.water;
      const wd = waterDist[Math.round(iz / ws) * w.n + Math.round(ix / ws)];
      if (wd >= 0 && wd < 6) continue;
      // Flat over a few metres around, not just at the point.
      let ok = true;
      for (let dz = -around; dz <= around && ok; dz++) for (let dx = -around; dx <= around && ok; dx++) if (g.slopeDegAt(ix + dx, iz + dz) > 9) ok = false;
      if (!ok) continue;
      const x = g.minX + ix * g.cell;
      const z = g.minZ + iz * g.cell;
      map.spawn.set(x, g.heightAt(x, z) + 0.05, z);
      // Face the most distant high ground: mountains on the horizon make a good first view.
      map.spawnYaw = bestView(map, x, z);
      return;
    }
  }
  map.spawn.set(0, g.heightAt(0, 0) + 0.05, 0);
}

/** How close bandits may be to the village you start in. */
const SAFE_FROM: Partial<Record<Site['kind'], number>> = { camp: 140, ruin: 120 };

/**
 * Start in a village: the one nearest the middle of the map with no camp or
 * ruin close by (towns if no village is safe, the meadow if nothing is).
 * Stand on the square, clear of the well, stalls, houses and villagers,
 * looking across it towards the well.
 */
function spawnInVillage(map: WorldMap): void {
  const g = map.grid;
  const safe = (s: Site) =>
    map.sites.every((o) => {
      const gap = SAFE_FROM[o.kind];
      return gap === undefined || Math.hypot(o.x - s.x, o.z - s.z) >= gap;
    });
  const byCentre = (a: Site, b: Site) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z);
  const villages = map.sites.filter((s) => s.kind === 'village').sort(byCentre);
  const towns = map.sites.filter((s) => s.kind === 'town').sort(byCentre);
  const order = [...villages.filter(safe), ...towns.filter(safe), ...villages, ...towns];
  for (const site of order) {
    const st = map.settlements.find((t) => t.site === site.id);
    const spot = st && squareSpot(map, st);
    if (!spot) continue;
    map.spawn.set(spot.x, g.heightAt(spot.x, spot.z) + 0.05, spot.z);
    map.spawnYaw = spot.yaw;
    map.spawnSite = site.id;
    return;
  }
}

/** How much room there is to stand at a point in a settlement: metres clear of anything solid (capped at 4). */
export function standingRoom(map: WorldMap, st: Settlement): (x: number, z: number) => number {
  /** Distance from (x, z) to a segment. */
  const toSeg = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
    const vx = bx - ax;
    const vz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
    return Math.hypot(ax + vx * t - x, az + vz * t - z);
  };
  return (x, z) => {
    let c = 4;
    for (const b of st.buildings) {
      // Into the building's frame: distance outside its footprint.
      const dx = x - b.x;
      const dz = z - b.z;
      const lx = dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw);
      const lz = dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw);
      const ox = Math.max(0, Math.abs(lx) - b.w / 2);
      const oz = Math.max(0, Math.abs(lz) - b.d / 2);
      c = Math.min(c, Math.hypot(ox, oz) - (ox === 0 && oz === 0 ? Math.min(b.w, b.d) : 0));
    }
    for (const t of st.towers) c = Math.min(c, Math.hypot(x - t.x, z - t.z) - t.size * 0.75);
    for (const w of st.walls) c = Math.min(c, toSeg(x, z, w.from[0], w.from[1], w.to[0], w.to[1]) - w.thickness / 2);
    for (const p of st.props) {
      if (p.kind === 'fence' && p.to) c = Math.min(c, toSeg(x, z, p.x, p.z, p.to[0], p.to[1]));
      else c = Math.min(c, Math.hypot(x - p.x, z - p.z) - (p.kind === 'well' ? 1.6 : 2));
    }
    for (const v of st.villagers) c = Math.min(c, Math.hypot(x - v.x, z - v.z) - 0.5);
    const wl = map.water.levelAt(x, z);
    if (wl === wl) c = -1;
    return c;
  };
}

/** Open ground on a settlement's square, a few strides from the well, facing it. */
export function squareSpot(map: WorldMap, st: Settlement): { x: number; z: number; yaw: number } | null {
  const sq = st.square;
  const clearance = standingRoom(map, st);
  let best: { x: number; z: number; yaw: number } | null = null;
  let bestScore = -Infinity;
  const want = Math.max(3.5, sq.r * 0.7);
  for (let r = 2.5; r <= sq.r + 6; r += 0.5) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const x = sq.x + Math.cos(a) * r;
      const z = sq.z + Math.sin(a) * r;
      const c = clearance(x, z);
      if (c < 1.2) continue;
      // Near the ideal distance from the well, with room around.
      const s = c - Math.abs(r - want) * 0.8;
      if (s > bestScore) {
        bestScore = s;
        // Player yaw 0 looks down -Z; face back towards the well.
        best = { x, z, yaw: Math.atan2(x - sq.x, z - sq.z) };
      }
    }
  }
  return best;
}

function bestView(map: WorldMap, x: number, z: number): number {
  let best = 0;
  let bestH = -Infinity;
  for (let k = 0; k < 16; k++) {
    const yaw = (k / 16) * Math.PI * 2;
    // Player yaw 0 looks down -Z; positive yaw turns left.
    const dx = -Math.sin(yaw);
    const dz = -Math.cos(yaw);
    // Distant peaks score, a hill right in front of your face doesn't.
    let h = 0;
    for (let d = 150; d <= 450; d += 50) h += map.heightAt(x + dx * d, z + dz * d);
    for (let d = 20; d <= 160; d += 20) h -= 3 * Math.max(0, map.heightAt(x + dx * d, z + dz * d) - map.heightAt(x, z));
    if (h > bestH) {
      bestH = h;
      best = yaw;
    }
  }
  return best;
}

/**
 * How much smaller than the original 2 km world this one is (0.5 for 1 km).
 * Distances between places (spacing, search ranges) scale by this; the size
 * of things (a village, a river, a hill) doesn't.
 */
export function layoutScale(g: { size: number }): number {
  return g.size / 2048;
}

/** Per water-grid vertex: distance in cells to the nearest water (-1 = further than 40 cells). */
export function waterDistance(w: WaterGrid): Int16Array {
  const N = w.n;
  const d = new Int16Array(N * N).fill(-1);
  const q: number[] = [];
  for (let i = 0; i < N * N; i++) if (w.level[i] === w.level[i]) {
    d[i] = 0;
    q.push(i);
  }
  for (let k = 0; k < q.length; k++) {
    const c = q[k];
    if (d[c] >= 40) continue;
    const x = c % N;
    const z = (c / N) | 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
      const n = nz * N + nx;
      if (d[n] < 0) {
        d[n] = d[c] + 1;
        q.push(n);
      }
    }
  }
  return d;
}
