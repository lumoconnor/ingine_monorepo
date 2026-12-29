import * as THREE from 'three';
import type { Game } from '@ingine/engine/core/Game';
import type { Level } from '@ingine/engine/world/Level';
import { Entity } from '@ingine/engine/entities/Entity';
import { Component } from '@ingine/engine/entities/Component';
import { RAPIER } from '@ingine/engine/physics/PhysicsWorld';
import { RigidBodyComponent } from '@ingine/engine/physics/RigidBodyComponent';
import { TerrainStreamer } from '@ingine/engine/world/terrain/TerrainStreamer';
import { terrainMaterial } from '@ingine/engine/world/terrain/terrainMaterial';
import { Grass } from '@ingine/engine/world/vegetation/Grass';
import { DistanceCull } from '@ingine/engine/world/DistanceCull';
import { LightPool } from '@ingine/engine/render/LightPool';
import { DayNight } from '@ingine/engine/world/sky/DayNight';
import { setSurfaceStyle } from '@ingine/engine/render/materials';
import { WaterBody } from '@ingine/engine/world/water/WaterGrid';
import { Waterfalls } from '@ingine/engine/world/water/Waterfalls';
import { addBridge } from '@ingine/engine/world/bridges';
import { buildSettlements } from './buildSettlements';
import { buildOutposts, Dormancy } from './buildOutposts';
import { Forest, oakGeometry, pineGeometry, bushGeometry, birchGeometry, boulderGeometry, riverStoneGeometry } from '@ingine/engine/world/vegetation/Forest';
import { StaticBatch } from '@ingine/engine/world/StaticBatch';
import { addChest } from '@ingine/engine/world/containers';
import { createPlayer } from '@ingine/engine/gameplay/player/createPlayer';
import { PlayerController } from '@ingine/engine/gameplay/player/PlayerController';
import { generateWorld, type WorldMap } from './WorldGen';
import type { DialogueSystem } from '@ingine/engine/dialogue/DialogueSystem';
import type { QuestSystem } from '@ingine/engine/quests/QuestSystem';
import { reeveTree, reeveTrees, VALLEY } from './bounties';
import { stockShops } from './shops';
import { WorldHud } from './WorldHud';
import { WorldSound } from './WorldSound';
import { Lantern } from './Lantern';
import { lightSpots } from './lights';
import { WorldMapUi } from './WorldMapUi';

/** The world everyone gets unless they pick another seed. */
export const DEFAULT_WORLD_SEED = 20261112;

/**
 * The procedurally generated sandbox (`?level=world`, optionally `&seed=N`).
 * The whole world is generated from the seed when the level loads, then the
 * terrain streams in chunks around the player.
 */
export class WorldLevel implements Level {
  readonly name = 'Procedural World';
  map!: WorldMap;
  private savedFar = 0;

  constructor(readonly seed = DEFAULT_WORLD_SEED) {}

  load(game: Game): void {
    this.map = generateWorld({ seed: this.seed });
    const map = this.map;
    console.info(`[world] seed ${this.seed}: generated in ${map.genMs.toFixed(0)} ms`);

    // See much further than the playground: mountains on the horizon.
    const r = game.renderer;
    this.savedFar = r.camera.far;
    r.camera.far = 3200;
    r.camera.updateProjectionMatrix();

    // Timber, stone and thatch instead of the greybox grid.
    setSurfaceStyle('natural');
    const sky = new Entity('sky');
    sky.add(new DayNight({ hour: 8.5, fog: { near: 60, far: 1700 } }));
    game.world.spawn(sky);

    const terrain = new Entity('terrain');
    terrain.tags.add('terrain');
    // Follow the physics body, not the interpolated mesh, so a teleport gets ground under it on the very next step.
    let ctrl: PlayerController | undefined;
    terrain.add(
      new TerrainStreamer({
        source: map,
        // The grid is 1 m: full detail close by, the old 2 m look a little further out.
        lods: [
          { within: 140, step: 1 },
          { within: 400, step: 2 },
          { within: Infinity, step: 4 },
        ],
        initialFocus: map.spawn,
        material: terrainMaterial(),
        focus: () => ctrl?.feetPosition,
      }),
    );
    game.world.spawn(terrain);

    const water = new Entity('world-water');
    water.tags.add('water');
    water.add(new WaterBody({ water: map.water, ground: map.grid }));
    water.add(new Waterfalls(map.hydro.chutes));
    game.world.spawn(water);

    for (const b of map.net.bridges) {
      addBridge(game, { from: [b.ax, b.az], to: [b.bx, b.bz], y: b.y, width: b.width, pierDepth: b.y - b.water + 2.5 });
    }
    // Woods. Trunks get colliders near the player only.
    const woods = new Entity('forest');
    woods.add(
      new Forest({
        kinds: [
          { geometry: pineGeometry(), far: pineGeometry(true), trunk: { radius: 0.24, height: 3.2 } },
          { geometry: oakGeometry(), far: oakGeometry(true), trunk: { radius: 0.32, height: 4.2 } },
          { geometry: bushGeometry(), far: bushGeometry(true) },
          { geometry: birchGeometry(), far: birchGeometry(true), trunk: { radius: 0.15, height: 4 } },
          { geometry: boulderGeometry(), trunk: { radius: 0.85, height: 0.85 } },
        ],
        trees: map.trees,
        focus: () => ctrl?.feetPosition ?? map.spawn,
      }),
    );
    game.world.spawn(woods);
    const stones = new Entity('river-stones');
    stones.add(
      new Forest({
        kinds: [
          { geometry: riverStoneGeometry(0x85827a), trunk: { radius: 0.85, height: 0.85 } },
          { geometry: riverStoneGeometry(0x98907f, true) },
        ],
        trees: map.stones,
        still: true,
        drawDistance: 420,
        focus: () => ctrl?.feetPosition ?? map.spawn,
      }),
    );
    game.world.spawn(stones);
    const touch = game.input.preferTouch;
    const meadow = new Entity('grass');
    meadow.add(
      new Grass({
        seed: map.seed,
        sample: (x, z, out) => map.grassAt(x, z, out),
        focus: () => ctrl?.feetPosition ?? map.spawn,
        // Phones and tablets get a smaller, sparser field.
        radius: touch ? 34 : 52,
        spacing: touch ? 0.75 : 0.42,
      }),
    );
    game.world.spawn(meadow);

    // Villages and the town, bandit camps and ruined fortresses.
    buildSettlements(game, map);
    buildOutposts(game, map);
    this.addCaches(game);
    this.addBorder(game);

    ctrl = createPlayer(game, map.spawn.clone(), map.spawnYaw).get(PlayerController);
    const minder = new Entity('world-minder');
    minder.add(new Dormancy());
    minder.add(new KeepAboveGround(map));
    const hud = minder.add(new WorldHud(map));
    minder.add(new WorldMapUi(map, hud));
    minder.add(new WorldSound(map, hud));
    minder.add(new Lantern());
    minder.add(new DistanceCull({ chest: 80, pickup: 70, door: 130, npc: 140, enemy: 150, ladder: 150 }));
    minder.add(new LightPool(lightSpots(map), () => ctrl?.feetPosition));
    game.world.spawn(minder);

    // Work to do, and people to sell you what you need for it.
    stockShops(game, map);
    const talk = game.getSystem<DialogueSystem>('dialogue')!;
    for (const tree of reeveTrees(map)) talk.register(tree);
    game.getSystem<QuestSystem>('quests')?.start(VALLEY, true);
  }

  unload(game: Game): void {
    setSurfaceStyle('grid');
    const talk = game.getSystem<DialogueSystem>('dialogue');
    for (const r of this.map.reeves) talk?.unregister(reeveTree(r.site));
    const r = game.renderer;
    r.camera.far = this.savedFar;
    r.camera.updateProjectionMatrix();
  }

  /** Hidden caches: a chest with a little cairn of stones beside it. */
  private addCaches(game: Game): void {
    const b = new StaticBatch();
    const stone = [0x8d887d, 0x9a958a, 0x7f7a70];
    for (const c of this.map.caches) {
      addChest(game, { id: c.id, position: [c.x, c.y, c.z], facingDeg: THREE.MathUtils.radToDeg(c.facing), contents: c.contents });
      // The cairn: three stones stacked, smallest on top, a stride to one side.
      const sx = c.x + Math.cos(c.facing) * 1.4;
      const sz = c.z - Math.sin(c.facing) * 1.4;
      let y = this.map.heightAt(sx, sz) - 0.05;
      [0.75, 0.55, 0.35].forEach((s, i) => {
        b.box(s, s * 0.6, s * 0.9, sx, y + s * 0.3, sz, stone[i], { yaw: c.facing + i * 0.7 });
        y += s * 0.6;
      });
    }
    if (this.map.caches.length) b.build(game, 'caches');
  }

  /** Invisible walls just inside the edge of the map. */
  private addBorder(game: Game): void {
    const g = this.map.grid;
    const half = g.size / 2;
    const t = 4;
    const h = 600;
    const inset = 6;
    const border = new Entity('world-border');
    border.add(
      new RigidBodyComponent({
        type: 'fixed',
        colliders: [
          RAPIER.ColliderDesc.cuboid(half, h, t).setTranslation(0, h / 2, -half + inset - t),
          RAPIER.ColliderDesc.cuboid(half, h, t).setTranslation(0, h / 2, half - inset + t),
          RAPIER.ColliderDesc.cuboid(t, h, half).setTranslation(-half + inset - t, h / 2, 0),
          RAPIER.ColliderDesc.cuboid(t, h, half).setTranslation(half - inset + t, h / 2, 0),
        ],
      }),
    );
    game.world.spawn(border);
  }
}

/**
 * Safety net: if the player ever ends up under the ground (a save from a
 * different seed, a bad teleport), lift them back onto it; if they end up
 * outside the map, take them back to the start.
 */
class KeepAboveGround extends Component {
  order = 100;
  constructor(private map: WorldMap) {
    super();
  }

  lateFixedUpdate(): void {
    const ctrl = this.game.world.find('player')?.get(PlayerController);
    if (!ctrl) return;
    const p = ctrl.feetPosition;
    // Outside the border walls (a save from an older, bigger world): back to the start.
    const edge = this.map.grid.size / 2 - 6;
    if (Math.abs(p.x) > edge || Math.abs(p.z) > edge) {
      ctrl.placeAt(this.map.spawn.clone(), this.map.spawnYaw, 0);
      return;
    }
    const ground = this.map.heightAt(p.x, p.z);
    // (Swimmers dive, but never below the bed.)
    if (p.y < ground - 1) ctrl.placeAt(new THREE.Vector3(p.x, ground + 0.1, p.z), ctrl.yaw, ctrl.pitch);
  }
}
