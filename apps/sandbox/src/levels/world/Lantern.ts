import * as THREE from 'three';
import { Component } from '@ingine/engine/entities/Component';
import type { FrameTime } from '@ingine/engine/core/Time';
import { Ambience } from '@ingine/engine/render/ambience';

const _v = new THREE.Vector3();

/** The player's lantern (L): held out a little to the left, so it throws shape onto things. */
export class Lantern extends Component {
  /** After the camera has moved. */
  order = 106;
  on = false;
  private light = new THREE.PointLight(0xffc27a, 0, 20, 1.5);
  private t = 0;
  private hinted = false;
  private off: (() => void) | null = null;

  onAttach(): void {
    // Always in the scene, dark when off: adding a light mid-game would rebuild every shader.
    this.game.renderer.scene.add(this.light);
    this.off = this.game.events.on('input:pressed', ({ action }) => {
      if (action === 'lantern' && this.game.input.locked && !this.game.paused) this.on = !this.on;
    });
  }

  onDetach(): void {
    this.off?.();
    this.light.removeFromParent();
  }

  saveState(): unknown {
    return { on: this.on, hinted: this.hinted };
  }

  loadState(s: { on: boolean; hinted: boolean }): void {
    this.on = s.on;
    this.hinted = s.hinted;
  }

  update(time: FrameTime): void {
    this.t += time.delta;
    const cam = this.game.renderer.camera;
    this.light.position.copy(_v.set(-0.45, -0.35, -0.35).applyQuaternion(cam.quaternion)).add(cam.position);
    const want = this.on ? 7 * (1 + 0.05 * Math.sin(this.t * 9) + 0.03 * Math.sin(this.t * 23)) : 0;
    this.light.intensity += (want - this.light.intensity) * (1 - Math.exp(-Math.min(time.delta, 0.1) * 9));
    if (!this.hinted && Ambience.night.value > 0.6 && this.game.input.locked) {
      this.hinted = true;
      this.game.events.emit('notify', { text: this.game.input.preferTouch ? 'Night falls. Tap Lamp for your lantern' : 'Night falls. Press L for your lantern' });
    }
  }
}
