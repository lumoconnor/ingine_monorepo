import * as THREE from 'three';
import { Component } from '../../entities/Component';
import { Ambience } from '../../render/ambience';
import { noiseTexture } from '../../render/noiseTexture';

/** One drop: the water's path from just above the lip to just past the foot. */
export interface Chute {
  /** Middle of the stream, top to bottom. */
  path: { x: number; y: number; z: number; width: number }[];
  /** Height from lip to foot. */
  drop: number;
}

/** Vertices across the sheet. */
const ACROSS = 11;

/**
 * White water tumbling down a rock face: a bulging sheet that breaks into
 * strands towards its edges and its foot (you see the rock between them),
 * running at the speed water falls, with spray drifting off the bottom.
 */
export class Waterfalls extends Component {
  private group = new THREE.Group();
  private sheet = sheetMaterial();
  private spray = sprayMaterial();

  constructor(private chutes: Chute[]) {
    super();
  }

  onAttach(): void {
    for (const c of this.chutes) {
      if (c.path.length < 2) continue;
      const m = new THREE.Mesh(sheetGeometry(c), this.sheet);
      m.name = 'waterfall';
      m.renderOrder = 2;
      m.receiveShadow = true;
      this.group.add(m);
      if (c.drop < 2.5) continue;
      const p = new THREE.Points(sprayGeometry(c), this.spray);
      p.name = 'spray';
      p.renderOrder = 3;
      this.group.add(p);
    }
    this.entity.object3d.add(this.group);
  }

  onDetach(): void {
    this.group.removeFromParent();
    for (const o of this.group.children) (o as THREE.Mesh).geometry.dispose();
    this.sheet.dispose();
    this.spray.dispose();
  }
}

/** A repeatable 0..1. */
const jit = (n: number) => {
  const h = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return h - Math.floor(h);
};

function sheetGeometry(c: Chute): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const edge: number[] = [];
  const idx: number[] = [];
  const P = c.path;
  let run = 0;
  const seed = jit(P[0].x + P[0].z) * 50;
  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    const a = P[Math.max(0, i - 1)];
    const b = P[Math.min(P.length - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const fx = (b.x - a.x) / l;
    const fz = (b.z - a.z) / l;
    if (i) run += Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z);
    const steep = Math.min(1, Math.abs(b.y - a.y) / l);
    const t = i / (P.length - 1);
    for (let k = 0; k < ACROSS; k++) {
      const u = (k / (ACROSS - 1)) * 2 - 1;
      // The edges wander, and the sheet stands out from the rock in ropes.
      const w = (p.width / 2) * (1 + 0.14 * Math.sin(run * 0.8 + seed + u * 2));
      const rope = (0.5 + 0.5 * Math.sin(u * 7 + seed + Math.sin(run * 0.35) * 1.4)) * (1 - u * u);
      const out = steep * (0.12 + 0.4 * rope);
      pos.push(p.x - fz * u * w + fx * out, p.y + 0.04 + steep * 0.22 * (1 - u * u), p.z + fx * u * w + fz * out);
      uv.push(u * (p.width / 2) + seed, run);
      edge.push(Math.abs(u), Math.min(1, t * 6, (1 - t) * 6), steep);
    }
    if (i) {
      for (let k = 0; k < ACROSS - 1; k++) {
        const o = (i - 1) * ACROSS + k;
        idx.push(o, o + 1, o + ACROSS, o + 1, o + ACROSS + 1, o + ACROSS);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function sheetMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTime: Ambience.time, uNoise: { value: noiseTexture() } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aEdge;\nvarying vec3 vEdge;\nvarying vec2 vRun;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEdge = aEdge;\nvRun = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEdge;\nvarying vec2 vRun;\nuniform float uTime;\nuniform sampler2D uNoise;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        // Long strands, finer ones over them, and gouts of white that race past both.
        float wob = (texture2D(uNoise, vRun / 21.0).r - 0.5) * 0.7;
        float strands = texture2D(uNoise, vec2((vRun.x + wob) / 4.3, vRun.y / 46.0 - uTime * 0.17)).r;
        float fine = texture2D(uNoise, vec2((vRun.x + wob) / 1.5, vRun.y / 17.0 - uTime * 0.46)).g;
        float gout = texture2D(uNoise, vec2(vRun.x / 6.0 + 0.3, vRun.y / 11.0 - uTime * 0.62)).r;
        float body = strands * 0.62 + fine * 0.4 + gout * 0.24;
        float thin = pow(vEdge.x, 2.4) * 0.62 + (1.0 - vEdge.y) * 0.4;
        float cover = smoothstep(0.34 + thin, 0.62 + thin, body);
        // Glassy blue-green in the gaps and at the lip, white where it breaks up.
        diffuseColor.rgb = mix(vec3(0.30, 0.45, 0.46), vec3(0.93, 0.96, 0.97), smoothstep(0.42, 0.86, body + vEdge.z * 0.12));
        diffuseColor.a = cover * mix(0.72, 0.97, smoothstep(0.5, 0.8, body)) * smoothstep(0.0, 0.5, vEdge.y);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        normal = normalize(normal + vec3((fine - 0.5) * 0.9, (gout - 0.5) * 0.5, 0.0));`,
      );
  };
  return m;
}

/** Soft puffs that rise off the foot of the fall and thin out. */
function sprayGeometry(c: Chute): THREE.BufferGeometry {
  const foot = c.path[Math.max(0, c.path.length - 3)];
  const before = c.path[Math.max(0, c.path.length - 6)];
  const l = Math.hypot(foot.x - before.x, foot.z - before.z) || 1;
  const fx = (foot.x - before.x) / l;
  const fz = (foot.z - before.z) / l;
  const n = Math.min(26, 8 + Math.round(c.drop));
  const pos: number[] = [];
  const puff: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = (jit(i + foot.x) * 2 - 1) * foot.width * 0.6;
    const d = jit(i * 3 + foot.z) * 2.5 - 0.6;
    pos.push(foot.x - fz * u + fx * d, foot.y + 0.2, foot.z + fx * u + fz * d);
    // When it starts, how big it grows, how high it rises.
    puff.push(jit(i * 7), 1.2 + jit(i * 5) * Math.min(3.2, c.drop * 0.22), 0.6 + jit(i * 11) * Math.min(5, c.drop * 0.3));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPuff', new THREE.Float32BufferAttribute(puff, 3));
  g.computeBoundingSphere();
  g.boundingSphere!.radius += 8;
  return g;
}

function sprayMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: Ambience.time, uNight: Ambience.night, uNoise: { value: noiseTexture() } },
    vertexShader: /* glsl */ `
      attribute vec3 aPuff;
      uniform float uTime;
      varying float vLife;
      varying float vSeed;
      void main() {
        vLife = fract(uTime * 0.16 + aPuff.x);
        vSeed = aPuff.x;
        vec3 p = position + vec3(sin(aPuff.x * 40.0) * vLife, aPuff.z * vLife, cos(aPuff.x * 40.0) * vLife);
        vec4 mv = viewMatrix * modelMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = min(420.0, aPuff.y * (0.5 + vLife) * projectionMatrix[1][1] * 420.0 / max(1.0, -mv.z));
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uNight;
      uniform sampler2D uNoise;
      varying float vLife;
      varying float vSeed;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float soft = smoothstep(0.5, 0.05, length(q));
        float n = texture2D(uNoise, q * 0.35 + vSeed + vec2(0.0, uTime * 0.02)).r;
        float a = soft * smoothstep(0.2, 0.75, n) * smoothstep(0.0, 0.2, vLife) * (1.0 - vLife) * 0.42;
        gl_FragColor = vec4(mix(vec3(0.90, 0.94, 0.96), vec3(0.16, 0.2, 0.27), uNight), a);
        #include <colorspace_fragment>
      }`,
  });
}
