import * as THREE from 'three';
import type { Game } from '@ingine/engine/core/Game';
import type { SaveSystem } from '@ingine/engine/core/SaveSystem';
import { Entity } from '@ingine/engine/entities/Entity';
import { RAPIER } from '@ingine/engine/physics/PhysicsWorld';
import { RigidBodyComponent } from '@ingine/engine/physics/RigidBodyComponent';
import { INTERACT_ONLY_GROUPS } from '@ingine/engine/physics/groups';
import { Interactable } from '@ingine/engine/gameplay/interaction/Interactable';
import { Damageable } from '@ingine/engine/combat/Damageable';
import { DayNight } from '@ingine/engine/world/sky/DayNight';
import { WorldHud } from './WorldHud';

const MORNING = 7;

/** Makes a bed (already standing there) one you can sleep in: it's morning when you wake, and your wounds have closed. */
export function addBedSpot(game: Game, o: { id: string; position: [number, number, number]; yaw: number }): void {
  const root = new THREE.Group();
  root.position.set(...o.position);
  root.rotation.y = o.yaw;
  const e = new Entity(`bed:${o.id}`, root);
  e.tags.add('bed');
  e.add(
    new RigidBodyComponent({
      type: 'fixed',
      colliders: [RAPIER.ColliderDesc.cuboid(0.52, 0.28, 1.02).setTranslation(0, 0.27, 0).setCollisionGroups(INTERACT_ONLY_GROUPS)],
    }),
  );
  e.add(new Interactable({ prompt: 'Sleep until morning', onInteract: () => sleep(game) }));
  game.world.spawn(e);
}

export function sleep(game: Game): void {
  const hud = game.world.find('world-minder')?.get(WorldHud);
  if (hud?.inDanger) {
    game.events.emit('notify', { text: "You can't sleep with someone trying to kill you" });
    return;
  }
  const act = () => {
    game.world.find('sky')?.get(DayNight)?.skipTo(MORNING);
    const body = game.world.find('player')?.get(Damageable);
    body?.cure('bleeding');
    body?.heal(1000);
    game.getSystem<SaveSystem>('save')?.save(true);
    game.events.emit('notify', { text: 'You slept well' });
  };
  if (hud) hud.fade('You sleep', act);
  else act();
}
