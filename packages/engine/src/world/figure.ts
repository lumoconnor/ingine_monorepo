import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Component } from '../entities/Component';
import type { FrameTime } from '../core/Time';

export interface FigureLook {
  /** Tunic or gown. */
  color: number;
  skin: number;
  hair: number;
  hat?: { color: number; kind: 'cap' | 'helm' | 'hood' };
  /** A long gown to the ankles instead of tunic and trousers. */
  gown?: boolean;
  apron?: boolean;
  /** Holds a spear upright. */
  spear?: boolean;
}

export interface Figure {
  /** Turns with the person. */
  body: THREE.Group;
  /** Turns toward whoever they look at. */
  head: THREE.Group;
  limbs: { legL: THREE.Object3D; legR: THREE.Object3D; armL: THREE.Object3D; armR: THREE.Object3D };
}

const TROUSERS = 0x4a4036;
const LEATHER = 0x3a2a1c;
const LINEN = 0xd8cfb8;
const STEEL = 0x9aa0a6;
const WOOD = 0x6b4f33;

/** One material for everyone: the colours are in the geometry. */
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
const _c = new THREE.Color();

function part(g: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, shape?: (g: THREE.BufferGeometry) => void): THREE.BufferGeometry {
  shape?.(g);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const colors = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) colors.set([_c.r, _c.g, _c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.deleteAttribute('uv');
  return g;
}

function mesh(parts: THREE.BufferGeometry[]): THREE.Mesh {
  const m = new THREE.Mesh(mergeGeometries(parts), material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** Wider than deep, like a person. */
const flat = (k: number) => (g: THREE.BufferGeometry) => void g.scale(1, 1, k);

/**
 * A plain standing person, the size and proportions of the bandits: six
 * meshes (trunk, head, arms, legs), so a village of them stays cheap.
 * Facing +Z, feet at the origin.
 */
export function buildFigure(o: FigureLook): Figure {
  const body = new THREE.Group();
  const limb = (x: number, y: number, parts: THREE.BufferGeometry[]) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    g.add(mesh(parts));
    body.add(g);
    return g;
  };
  const leg = () => [
    part(new THREE.CylinderGeometry(0.085, 0.065, 0.86, 8), TROUSERS, 0, -0.43, 0),
    part(new THREE.BoxGeometry(0.12, 0.09, 0.25), LEATHER, 0, -0.875, 0.045),
  ];
  const legL = limb(0.1, 0.92, leg());
  const legR = limb(-0.1, 0.92, leg());

  const trunk = [
    part(new THREE.CylinderGeometry(0.205, 0.175, 0.56, 12), o.color, 0, 1.25, 0, flat(0.66)),
    // Shoulders and neck.
    part(new THREE.SphereGeometry(0.205, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), o.color, 0, 1.52, 0, (g) => void g.scale(1, 0.35, 0.66)),
    part(new THREE.CylinderGeometry(0.055, 0.06, 0.12, 8), o.skin, 0, 1.6, 0),
    part(new THREE.CylinderGeometry(0.187, 0.187, 0.055, 12), LEATHER, 0, 0.985, 0, flat(0.7)),
    o.gown
      ? part(new THREE.CylinderGeometry(0.18, 0.31, 0.88, 14), o.color, 0, 0.53, 0, flat(0.82))
      : part(new THREE.CylinderGeometry(0.18, 0.235, 0.3, 12, 1, true), o.color, 0, 0.83, 0, flat(0.76)),
  ];
  if (o.apron) trunk.push(part(new THREE.BoxGeometry(0.27, o.gown ? 0.66 : 0.42, 0.02), LINEN, 0, o.gown ? 0.66 : 0.78, 0, (g) => {
    g.rotateX(-0.13);
    g.translate(0, 0, o.gown ? 0.2 : 0.17);
  }));
  body.add(mesh(trunk));

  const arm = (side: number) => [
    part(new THREE.CylinderGeometry(0.066, 0.05, 0.56, 8), o.color, side * 0.02, -0.28, 0),
    part(new THREE.SphereGeometry(0.05, 8, 6), o.skin, side * 0.02, -0.6, 0),
  ];
  const right = arm(-1);
  if (o.spear) {
    right.push(part(new THREE.CylinderGeometry(0.017, 0.017, 2.3, 6), WOOD, -0.05, -0.25, 0.09));
    right.push(part(new THREE.ConeGeometry(0.045, 0.24, 4), STEEL, -0.05, 1.02, 0.09));
  }
  const armL = limb(0.23, 1.5, arm(1));
  const armR = limb(-0.23, 1.5, right);
  armL.rotation.z = 0.07;
  armR.rotation.z = -0.07;

  const head = new THREE.Group();
  head.position.y = 1.68;
  const face = [
    part(new THREE.SphereGeometry(0.115, 14, 10), o.skin, 0, 0, 0, (g) => void g.scale(0.93, 1.13, 1)),
    part(new THREE.BoxGeometry(0.028, 0.045, 0.045), o.skin, 0, -0.012, 0.118),
    ...[-1, 1].map((s) => part(new THREE.SphereGeometry(0.014, 6, 4), 0x2a2622, s * 0.042, 0.022, 0.102)),
    // Hair: a cap of it, tipped back off the face.
    part(new THREE.SphereGeometry(0.128, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), o.hair, 0, 0.012, -0.012, (g) => {
      g.scale(0.97, 1.1, 1);
      g.rotateX(-0.42);
    }),
  ];
  if (o.gown && !o.hat) face.push(part(new THREE.SphereGeometry(0.06, 8, 6), o.hair, 0, 0.03, -0.14));
  if (o.hat?.kind === 'cap') {
    face.push(part(new THREE.CylinderGeometry(0.1, 0.133, 0.09, 12), o.hat.color, 0, 0.125, -0.015, (g) => void g.rotateX(-0.12)));
  } else if (o.hat?.kind === 'helm') {
    face.push(part(new THREE.SphereGeometry(0.142, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.48), o.hat.color, 0, 0.04, 0));
    face.push(part(new THREE.CylinderGeometry(0.18, 0.18, 0.012, 14), o.hat.color, 0, 0.05, 0));
  } else if (o.hat?.kind === 'hood') {
    face.push(part(new THREE.SphereGeometry(0.15, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.68), o.hat.color, 0, 0.01, -0.02, (g) => void g.rotateX(-0.75)));
  }
  head.add(mesh(face));
  body.add(head);
  return { body, head, limbs: { legL, legR, armL, armR } };
}

const _p = new THREE.Vector3();

/** Swings a figure's arms and legs to match how fast it's actually moving over the ground. */
export class WalkCycle extends Component {
  order = 105;
  private last = new THREE.Vector3(NaN, 0, 0);
  private phase = 0;
  private swing = 0;

  constructor(private limbs: Figure['limbs'], private o: { armsFull?: boolean } = {}) {
    super();
  }

  update(time: FrameTime): void {
    const dt = Math.min(time.delta, 0.1);
    if (dt <= 0) return;
    _p.copy(this.entity.object3d.position);
    let moved = Math.hypot(_p.x - this.last.x, _p.z - this.last.z);
    this.last.copy(_p);
    if (!(moved < 1)) moved = 0; // the first frame, or put somewhere else
    const speed = moved / dt;
    // About 0.7 m a step.
    this.phase += (moved / 0.7) * Math.PI;
    this.swing += (Math.min(1, speed / 1.1) * 0.5 - this.swing) * (1 - Math.exp(-dt * 8));
    const s = Math.sin(this.phase) * this.swing;
    this.limbs.legL.rotation.x = s;
    this.limbs.legR.rotation.x = -s;
    this.limbs.armL.rotation.x = -s * 0.8;
    // A hand with a spear in it stays put.
    this.limbs.armR.rotation.x = this.o.armsFull ? 0 : s * 0.8;
  }
}
