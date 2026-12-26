import * as THREE from 'three';
import { Component } from '../../entities/Component';
import type { FrameTime } from '../../core/Time';
import { Ambience } from '../../render/ambience';
import { noiseTexture } from '../../render/noiseTexture';

export interface DayNightOptions {
  /** Hour the world starts at, 0..24. Default 9. */
  hour?: number;
  /** Real minutes for a full day. Default 24. */
  dayMinutes?: number;
  /** Fog range by day; it draws in a little at night. */
  fog: { near: number; far: number };
}

/** The look of the sky at one height of the sun. Colours are sRGB hex. */
interface Key {
  /** Sine of the sun's height above the horizon. */
  at: number;
  zenith: number;
  horizon: number;
  light: number;
  power: number;
  skyFill: number;
  groundFill: number;
  fill: number;
}

const KEYS: Key[] = [
  { at: -0.3, zenith: 0x070d1f, horizon: 0x16223c, light: 0x9db8f0, power: 1.15, skyFill: 0x6d8bcb, groundFill: 0x2a3444, fill: 1.5 },
  { at: -0.08, zenith: 0x16264d, horizon: 0x5b5a7e, light: 0x9db8f0, power: 0.3, skyFill: 0x8794c8, groundFill: 0x3a3a48, fill: 1.55 },
  { at: 0.05, zenith: 0x35609e, horizon: 0xf0a870, light: 0xff9a55, power: 2.2, skyFill: 0xc4c6e2, groundFill: 0x6a594c, fill: 1.6 },
  { at: 0.28, zenith: 0x3a78c0, horizon: 0xcfdbe2, light: 0xffdfb0, power: 2.8, skyFill: 0xc6dcff, groundFill: 0x6d6a50, fill: 1.5 },
  { at: 0.8, zenith: 0x2f6fbd, horizon: 0xb4d2e8, light: 0xfff0da, power: 3.1, skyFill: 0xc8deff, groundFill: 0x75785a, fill: 1.4 },
];

const _a = new THREE.Color();
const _b = new THREE.Color();
const _dir = new THREE.Vector3();

/**
 * Time of day: moves the sun and moon, colours the light, sky and fog, and
 * draws the sky itself (sun, moon, stars, drifting clouds). Keeps the shared
 * shader clock (Ambience) running, so grass sways and water flows. The hour
 * is saved with the game.
 */
export class DayNight extends Component {
  /** After the camera has moved. */
  order = 104;
  /** 0..24. */
  hour: number;
  /** Whole days since the start. */
  day = 0;
  private readonly rate: number;
  private dome!: THREE.Mesh;
  private airFog!: THREE.Fog;
  private before: (() => void) | null = null;
  private background = new THREE.Color();

  constructor(private o: DayNightOptions) {
    super();
    this.hour = o.hour ?? 9;
    this.rate = 24 / ((o.dayMinutes ?? 24) * 60);
  }

  /** 0 in full daylight, 1 deep in the night. */
  get night(): number {
    return Ambience.night.value;
  }

  /** "9:05 in the morning", roughly. */
  get clock(): string {
    const h = Math.floor(this.hour);
    const m = Math.floor((this.hour - h) * 60);
    return `${h}:${String(m).padStart(2, '0')}`;
  }

  onAttach(): void {
    const r = this.game.renderer;
    const { scene, sun, hemi, sunOffset } = r;
    const old = {
      fog: scene.fog, background: scene.background, sun: sun.color.clone(), power: sun.intensity,
      sky: hemi.color.clone(), ground: hemi.groundColor.clone(), fill: hemi.intensity, offset: sunOffset.clone(),
      bias: sun.shadow.normalBias,
    };
    this.airFog = new THREE.Fog(0xffffff, this.o.fog.near, this.o.fog.far);
    scene.fog = this.airFog;
    scene.background = this.background;
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), skyMaterial());
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    scene.add(this.dome);
    // A low sun rakes across rough ground: more room between a surface and its own shadow, or it stripes.
    sun.shadow.normalBias = 0.06;
    this.before = () => {
      sun.shadow.normalBias = old.bias;
      scene.fog = old.fog;
      scene.background = old.background;
      sun.color.copy(old.sun);
      sun.intensity = old.power;
      hemi.color.copy(old.sky);
      hemi.groundColor.copy(old.ground);
      hemi.intensity = old.fill;
      sunOffset.copy(old.offset);
      this.dome.removeFromParent();
    };
    this.apply();
  }

  onDetach(): void {
    this.before?.();
  }

  saveState(): unknown {
    return { hour: this.hour, day: this.day };
  }

  loadState(s: { hour: number; day: number }): void {
    this.hour = s.hour;
    this.day = s.day ?? 0;
    this.apply();
  }

  /** Jump forward to an hour (tomorrow, if it's already past). */
  skipTo(hour: number): void {
    if (hour <= this.hour) this.day++;
    this.hour = hour;
    this.apply();
  }

  update(time: FrameTime): void {
    Ambience.time.value += time.delta;
    this.hour += time.delta * this.rate;
    if (this.hour >= 24) {
      this.hour -= 24;
      this.day++;
    }
    this.apply();
    this.dome.position.copy(this.game.renderer.camera.position);
    // Under water the fog is swapped for a blue murk: no sky down there.
    this.dome.visible = this.game.renderer.scene.fog === this.airFog;
  }

  private apply(): void {
    const { sun, hemi, sunOffset } = this.game.renderer;
    const a = ((this.hour - 6) / 24) * Math.PI * 2;
    // Rises in the east (+X), leans to the south (+Z) at noon.
    _dir.set(Math.cos(a), Math.sin(a), 0.42).normalize();
    const h = _dir.y;
    Ambience.sunDir.value.copy(_dir);
    Ambience.night.value = 1 - THREE.MathUtils.smoothstep(h, -0.16, 0.1);

    let i = 0;
    while (i < KEYS.length - 2 && h > KEYS[i + 1].at) i++;
    const lo = KEYS[i];
    const hi = KEYS[i + 1];
    const t = THREE.MathUtils.clamp((h - lo.at) / (hi.at - lo.at), 0, 1);
    const mix = (out: THREE.Color, x: number, y: number) => out.copy(_a.setHex(x)).lerp(_b.setHex(y), t);
    const num = (x: number, y: number) => x + (y - x) * t;
    mix(Ambience.zenith.value, lo.zenith, hi.zenith);
    mix(Ambience.horizon.value, lo.horizon, hi.horizon);
    mix(sun.color, lo.light, hi.light);
    Ambience.sunColor.value.copy(sun.color);
    mix(hemi.color, lo.skyFill, hi.skyFill);
    mix(hemi.groundColor, lo.groundFill, hi.groundFill);
    hemi.intensity = num(lo.fill, hi.fill);

    // One lamp plays both sun and moon: it dims to nothing at the moment they trade places.
    const moon = h < -0.06;
    const swap = THREE.MathUtils.smoothstep(Math.abs(h + 0.06), 0, 0.07);
    sun.intensity = num(lo.power, hi.power) * swap;
    if (moon) _dir.set(-_dir.x, -_dir.y, _dir.z);
    // Never quite level: endless shadows shimmer and stretch past the shadow map.
    _dir.y = Math.max(_dir.y, 0.16);
    sunOffset.copy(_dir.normalize()).multiplyScalar(120);

    this.airFog.color.copy(Ambience.horizon.value);
    this.airFog.near = this.o.fog.near * (1 - 0.6 * this.night);
    this.airFog.far = this.o.fog.far * (1 - 0.3 * this.night);
    this.background.copy(Ambience.horizon.value);
  }
}

function skyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: Ambience.time,
      uNight: Ambience.night,
      uSun: Ambience.sunDir,
      uSunColor: Ambience.sunColor,
      uZenith: Ambience.zenith,
      uHorizon: Ambience.horizon,
      uNoise: { value: noiseTexture() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        // Drawn at the far plane whatever the camera's range.
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float uTime, uNight;
      uniform vec3 uSun, uSunColor, uZenith, uHorizon;
      uniform sampler2D uNoise;
      float hash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main() {
        vec3 d = normalize(vDir);
        float up = max(d.y, 0.0);
        vec3 col = mix(uHorizon, uZenith, pow(up, 0.55));
        float day = 1.0 - uNight;

        float s = dot(d, uSun);
        float low = 1.0 - smoothstep(0.0, 0.45, abs(uSun.y));
        // Glow round the sun, wide and warm when it's low.
        col += uSunColor * (pow(max(s, 0.0), 350.0) * 0.6 + pow(max(s, 0.0), 10.0) * (0.10 + 0.45 * low)) * smoothstep(-0.2, 0.05, uSun.y);
        col += uSunColor * 9.0 * smoothstep(0.99945, 0.9997, s) * smoothstep(-0.03, 0.0, d.y);

        // Stars on a grid of directions, twinkling a little.
        vec3 g = d * 150.0;
        vec3 id = floor(g);
        float star = step(0.9965, hash(id)) * smoothstep(0.42, 0.1, length(fract(g) - 0.5));
        col += vec3(0.8, 0.87, 1.0) * star * uNight * smoothstep(0.0, 0.25, d.y) * (0.7 + 0.3 * sin(uTime * 2.0 + id.x));

        // Moon, opposite the sun, with a few dark seas.
        vec3 md = normalize(vec3(-uSun.x, -uSun.y, uSun.z));
        float m = dot(d, md);
        float disc = smoothstep(0.99925, 0.99940, m);
        float seas = texture2D(uNoise, (d.xy - md.xy) * 9.0 + 0.3).r;
        col += (vec3(0.85, 0.9, 1.0) * disc * (0.6 + 0.7 * seas) + vec3(0.35, 0.45, 0.7) * pow(max(m, 0.0), 180.0) * 0.35) * uNight;

        // Two sheets of cloud sliding over each other.
        if (d.y > 0.01) {
          vec2 p = d.xz / (d.y + 0.12);
          float n = texture2D(uNoise, p * 0.055 + uTime * 0.0007).r * 0.62
                  + texture2D(uNoise, p * 0.19 - uTime * 0.0011).r * 0.26
                  + texture2D(uNoise, p * 0.61 + uTime * 0.0016).g * 0.12;
          float c = smoothstep(0.52, 0.76, n) * smoothstep(0.02, 0.22, d.y);
          // Thicker middles are greyer; edges near the sun catch the light.
          float thick = smoothstep(0.58, 0.9, n);
          vec3 lit = mix(uHorizon * 1.05 + uSunColor * 0.42 * day, uHorizon * 0.72 + uZenith * 0.12, thick);
          lit += uSunColor * pow(max(s, 0.0), 6.0) * 0.5 * (1.0 - thick) * day;
          col = mix(col, lit, c * 0.88);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
