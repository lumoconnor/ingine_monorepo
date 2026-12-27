import * as THREE from 'three';
import { Component } from '../entities/Component';
import type { Entity } from '../entities/Entity';
import type { FrameTime } from '../core/Time';

/**
 * Stops drawing small things once they're too far away to make out: a chest
 * at 80 m, a door at 130 m. They still exist and still move; they're only
 * left out of the picture. Checks a share of them each frame.
 */
export class DistanceCull extends Component {
  order = 90;
  private list: { e: Entity; far: number }[] = [];
  private at = 0;
  private known = -1;
  private last = new THREE.Vector3(Infinity, 0, 0);

  /** `ranges`: metres by entity tag. */
  constructor(private ranges: Record<string, number>) {
    super();
  }

  /** Entities left out right now (tests). */
  get hidden(): number {
    return this.list.filter(({ e }) => !e.object3d.visible).length;
  }

  update(_t: FrameTime): void {
    const cam = this.game.renderer.camera.position;
    if (this.game.world.count !== this.known) {
      this.known = this.game.world.count;
      this.list = [];
      for (const e of this.game.world.all()) {
        for (const tag of e.tags) if (tag in this.ranges) {
          this.list.push({ e, far: this.ranges[tag] });
          break;
        }
      }
    }
    const n = this.list.length;
    if (!n) return;
    // After a jump (fast travel, loading) look at everything at once.
    const all = this.last.distanceToSquared(cam) > 400;
    this.last.copy(cam);
    for (let k = all ? n : Math.ceil(n / 20); k > 0; k--) {
      const { e, far } = this.list[(this.at = (this.at + 1) % n)];
      const o = e.object3d;
      const d = Math.hypot(o.position.x - cam.x, o.position.z - cam.z);
      // A little slack, so standing on the line doesn't make it blink.
      o.visible = d < (o.visible ? far * 1.06 : far);
    }
  }

  onDetach(): void {
    for (const { e } of this.list) e.object3d.visible = true;
  }
}
