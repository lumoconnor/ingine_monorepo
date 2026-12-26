import * as THREE from 'three';
import { Component } from '../entities/Component';
import type { FrameTime } from '../core/Time';
import { Ambience } from './ambience';

/** Somewhere that gives light: a fire, a lamp by a door. */
export interface LightSpot {
  x: number;
  y: number;
  z: number;
  color: number;
  intensity: number;
  /** Reach, metres. */
  distance: number;
  /** Lit only after dark. */
  nightOnly?: boolean;
  /** Wavers like a flame, 0..1. */
  flicker?: number;
}

interface Lamp {
  light: THREE.PointLight;
  spot: LightSpot | null;
  next: LightSpot | null;
  /** Fades between spots, so lamps never pop. */
  level: number;
}

/**
 * A few real lights shared by any number of places that glow. Every light in
 * a scene costs something on every pixel, so a world with a hundred fires
 * lends its handful of lamps to the nearest ones. The number of lights never
 * changes, which also keeps shaders from being rebuilt mid-game.
 */
export class LightPool extends Component {
  private lamps: Lamp[] = [];
  private timer = 0;
  private t = 0;

  constructor(private spots: LightSpot[], private focus: () => THREE.Vector3 | undefined, private size = 4, private range = 70) {
    super();
  }

  onAttach(): void {
    for (let i = 0; i < this.size; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 10, 1.6);
      this.game.renderer.scene.add(light);
      this.lamps.push({ light, spot: null, next: null, level: 0 });
    }
  }

  onDetach(): void {
    for (const l of this.lamps) l.light.removeFromParent();
    this.lamps = [];
  }

  /** Lamps in use right now (tests). */
  get lit(): number {
    return this.lamps.filter((l) => l.light.intensity > 0.01).length;
  }

  update(time: FrameTime): void {
    this.t += time.delta;
    this.timer -= time.delta;
    if (this.timer <= 0) {
      this.timer = 0.3;
      this.assign();
    }
    const night = Ambience.night.value;
    const step = Math.min(time.delta, 0.1) * 3;
    this.lamps.forEach((l, i) => {
      if (l.spot !== l.next) {
        l.level = Math.max(0, l.level - step);
        if (l.level === 0) {
          l.spot = l.next;
          if (l.spot) {
            l.light.position.set(l.spot.x, l.spot.y, l.spot.z);
            l.light.color.setHex(l.spot.color);
            l.light.distance = l.spot.distance;
          }
        }
      } else l.level = Math.min(1, l.level + step);
      const s = l.spot;
      if (!s) {
        l.light.intensity = 0;
        return;
      }
      const t = this.t + i * 1.7;
      const waver = 1 + (s.flicker ?? 0) * (0.2 * Math.sin(t * 11) + 0.12 * Math.sin(t * 27));
      // Firelight is lost in sunshine.
      l.light.intensity = s.intensity * l.level * waver * (s.nightOnly ? night : 0.35 + 0.65 * night);
    });
  }

  private assign(): void {
    const f = this.focus();
    if (!f) return;
    const dark = Ambience.night.value > 0.05;
    const d2 = (s: LightSpot) => (s.x - f.x) ** 2 + (s.z - f.z) ** 2;
    const want = new Set(
      this.spots
        .filter((s) => (dark || !s.nightOnly) && d2(s) < this.range ** 2)
        .sort((a, b) => d2(a) - d2(b))
        .slice(0, this.lamps.length),
    );
    // Lamps already on a wanted spot stay; the rest take what's left.
    for (const l of this.lamps) if (!l.next || !want.delete(l.next)) l.next = null;
    const rest = [...want];
    for (const l of this.lamps) l.next ??= rest.shift() ?? null;
  }
}
