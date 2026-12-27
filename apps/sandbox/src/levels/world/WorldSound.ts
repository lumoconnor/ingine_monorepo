import * as THREE from 'three';
import { Component } from '@ingine/engine/entities/Component';
import type { FrameTime } from '@ingine/engine/core/Time';
import { registerSounds, type AudioSystem, type MusicTrack } from '@ingine/engine/audio/AudioSystem';
import { noise, tone } from '@ingine/engine/audio/synth';
import type { Footsteps, Surface } from '@ingine/engine/audio/Footsteps';
import { Ambience } from '@ingine/engine/render/ambience';
import { PlayerController } from '@ingine/engine/gameplay/player/PlayerController';
import { Biome, type WorldMap } from './WorldGen';
import type { WorldHud } from './WorldHud';

registerSounds({
  /** A songbird: a few quick whistled notes. */
  bird_a: (c, o, t, v, p) => {
    for (let i = 0; i < 4; i++) tone(c, o, t + i * 0.11, { dur: 0.09, type: 'sine', freq: (3100 + (i % 2) * 700) * p, freqEnd: (3700 - (i % 3) * 500) * p, gain: 0.05 * v, attack: 0.015 });
  },
  bird_b: (c, o, t, v, p) => {
    tone(c, o, t, { dur: 0.28, type: 'sine', freq: 2500 * p, freqEnd: 3300 * p, gain: 0.05 * v, attack: 0.04 });
    tone(c, o, t + 0.34, { dur: 0.36, type: 'sine', freq: 2900 * p, freqEnd: 2050 * p, gain: 0.05 * v, attack: 0.04 });
  },
  cricket: (c, o, t, v, p) => {
    for (let i = 0; i < 3; i++) tone(c, o, t + i * 0.055, { dur: 0.045, type: 'triangle', freq: 4300 * p, gain: 0.022 * v, attack: 0.008 });
  },
  owl: (c, o, t, v, p) => {
    tone(c, o, t, { dur: 0.3, type: 'sine', freq: 410 * p, freqEnd: 380 * p, gain: 0.12 * v, attack: 0.06 });
    tone(c, o, t + 0.5, { dur: 0.7, type: 'sine', freq: 400 * p, freqEnd: 345 * p, gain: 0.13 * v, attack: 0.1 });
  },
  crackle: (c, o, t, v, p) => {
    for (const d of [0, 0.07, 0.19]) noise(c, o, t + d, { dur: 0.03, type: 'bandpass', freq: 2100 * p, q: 1.6, gain: 0.22 * v });
  },
});

const DAY: MusicTrack = {
  id: 'valley-day', bpm: 66, root: 62, scale: [0, 2, 4, 5, 7, 9, 10], progression: [0, 0, 3, 6, 0, 4, 3, 0],
  pad: { type: 'triangle', gain: 0.1, cutoff: 900, detune: 10 }, bass: { type: 'sine', gain: 0.05 },
  lead: { type: 'triangle', gain: 0.045, density: 0.16, decay: 0.9 }, seed: 21,
};
const NIGHT: MusicTrack = {
  id: 'valley-night', bpm: 54, root: 57, scale: [0, 2, 3, 5, 7, 8, 10], progression: [0, 5, 0, 3],
  pad: { type: 'sine', gain: 0.13, cutoff: 700, detune: 14 }, lead: { type: 'sine', gain: 0.04, density: 0.12, decay: 1.4 }, seed: 22,
};
const FIGHT: MusicTrack = {
  id: 'valley-fight', bpm: 112, root: 50, scale: [0, 2, 3, 5, 7, 8, 10], progression: [0, 0, 5, 6],
  pad: { type: 'sawtooth', gain: 0.07, cutoff: 600 }, bass: { type: 'triangle', gain: 0.12 }, beat: { gain: 0.14 }, seed: 23,
};

const _v = new THREE.Vector3();

/** What the land sounds like: wind up high, water close by, birds by day and crickets by night, and music to match. */
export class WorldSound extends Component {
  private audio!: AudioSystem;
  private slow = 0;
  private bird = 3;
  private cricket = 1;
  private fire = 0;
  private water = 0;
  private forest = 0;
  private fight = 0;
  private buttons: HTMLElement | null = null;

  constructor(private map: WorldMap, private hud: WorldHud) {
    super();
  }

  onAttach(): void {
    this.audio = this.game.getSystem<AudioSystem>('audio')!;
    const steps = this.game.getSystem<Footsteps>('footsteps');
    if (steps) steps.surfaceAt = (p) => this.surface(p);
    this.addSwitches();
  }

  onDetach(): void {
    for (const b of ['wind', 'water']) this.audio.ambient(b, { type: 'lowpass', freq: 400 }, 0);
    this.audio.music(null);
    this.buttons?.remove();
  }

  /** Sound and music on or off, on the start and pause screen. */
  private addSwitches(): void {
    const panel = document.querySelector('.overlay .panel');
    if (!panel) return;
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;gap:16px;margin:0 0 12px;font-size:13px;color:#c9d4df';
    const add = (label: string, on: boolean, set: (v: boolean) => void) => {
      const l = document.createElement('label');
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = on;
      c.addEventListener('change', () => set(c.checked));
      l.append(c, ` ${label}`);
      box.append(l);
    };
    add('Sound', this.audio.sfxOn, (v) => this.audio.setSfx(v));
    add('Music', this.audio.musicOn, (v) => this.audio.setMusic(v));
    const table = panel.querySelector('.controls');
    panel.insertBefore(box, table);
    this.buttons = box;
  }

  surface(p: { x: number; y: number; z: number }): Surface {
    const m = this.map;
    // Standing on something built: a floor, a bridge, a wall top.
    if (p.y > m.heightAt(p.x, p.z) + 0.12) return 'wood';
    switch (m.biomeAt(p.x, p.z)) {
      case Biome.Rock: return 'stone';
      case Biome.Snow: return 'snow';
      case Biome.Shore:
      case Biome.Water: return 'sand';
      case Biome.Road: return 'dirt';
      default: return 'grass';
    }
  }

  update(time: FrameTime): void {
    const g = this.game;
    const p = g.world.find('player')?.get(PlayerController)?.feetPosition;
    if (!p) return;
    this.slow -= time.delta;
    if (this.slow <= 0) {
      this.slow = 0.5;
      this.listen(p);
    }
    if (!g.input.locked) return;
    const night = Ambience.night.value;
    const far = (r: number, up: number) => {
      const a = Math.random() * Math.PI * 2;
      return _v.set(p.x + Math.cos(a) * r, p.y + up, p.z + Math.sin(a) * r);
    };
    this.bird -= time.delta;
    if (this.bird <= 0) {
      this.bird = 2 + Math.random() * 7 - this.forest * 1.5;
      if (night < 0.4) this.audio.play(Math.random() < 0.5 ? 'bird_a' : 'bird_b', { at: far(8 + Math.random() * 16, 5), pitch: 0.8 + Math.random() * 0.5, volume: 0.5 + 0.5 * this.forest });
      else if (this.forest > 0.3 && Math.random() < 0.15) this.audio.play('owl', { at: far(18, 6), pitch: 0.95 + Math.random() * 0.1 });
    }
    this.cricket -= time.delta;
    if (this.cricket <= 0) {
      this.cricket = 0.35 + Math.random() * 0.7;
      if (night > 0.6) this.audio.play('cricket', { at: far(4 + Math.random() * 12, 0), pitch: 0.92 + Math.random() * 0.16 });
    }
    this.fire -= time.delta;
    if (this.fire <= 0) {
      this.fire = 0.25 + Math.random() * 0.5;
      for (const o of this.map.outposts) if (o.fire && Math.hypot(o.fire.x - p.x, o.fire.z - p.z) < 25) this.audio.play('crackle', { at: o.fire, pitch: 0.8 + Math.random() * 0.5 });
    }
  }

  private listen(p: THREE.Vector3): void {
    const m = this.map;
    const playing = this.game.input.locked ? 1 : 0.25;
    // Trees about: more birds, less wind.
    const b = m.biomeAt(p.x, p.z);
    this.forest += ((b === Biome.Forest ? 1 : 0) - this.forest) * 0.3;
    const high = THREE.MathUtils.smoothstep(p.y, 30, 150);
    this.audio.ambient('wind', { type: 'lowpass', freq: 260 + 380 * high + 90 * Math.sin(Ambience.time.value * 0.23) }, playing * (0.035 + 0.1 * high) * (0.75 + 0.25 * Math.sin(Ambience.time.value * 0.31)));
    // Rivers: near is loud, a waterfall louder and deeper.
    let near = Infinity;
    for (const r of m.hydro.rivers) for (let i = 0; i < r.points.length; i += 3) {
      const q = r.points[i];
      near = Math.min(near, Math.hypot(q.x - p.x, q.z - p.z) - q.width / 2);
    }
    let falls = Infinity;
    for (const f of m.hydro.falls) falls = Math.min(falls, Math.hypot(f.x - p.x, f.z - p.z));
    const river = Math.max(0, 1 - Math.max(0, near) / 28) ** 2 * 0.1;
    const fall = Math.max(0, 1 - falls / 75) ** 2 * 0.3;
    this.water = river + fall;
    this.audio.ambient('water', { type: 'bandpass', freq: 850 - 400 * (fall / (this.water + 0.001)), q: 0.5 }, playing * this.water);

    this.fight = this.hud.inDanger ? 6 : Math.max(0, this.fight - 0.5);
    this.audio.music(this.fight > 0 ? FIGHT : Ambience.night.value > 0.6 ? NIGHT : DAY);
  }
}
