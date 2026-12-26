import * as THREE from 'three';
import { Component } from '@ingine/engine/entities/Component';
import { PlayerController } from '@ingine/engine/gameplay/player/PlayerController';
import { DayNight } from '@ingine/engine/world/sky/DayNight';
import type { QuestSystem } from '@ingine/engine/quests/QuestSystem';
import { BIOME_INFO, squareSpot, type WorldMap } from './WorldGen';
import { SITE_INFO, type Site } from './sites';
import type { WorldHud } from './WorldHud';
import { lootedFlag } from '@ingine/engine/world/containers';

const PX = 768;
const shallowWater = new THREE.Color(0x3f95b8);
const deepWater = new THREE.Color(0x1c4f78);

const css = `
.wmap{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;gap:20px;
  background:rgba(10,14,18,.72);font:14px/1.4 system-ui,sans-serif;color:#e9edf1;padding:16px;box-sizing:border-box;flex-wrap:wrap}
.wmap.hidden{display:none}
.wmap-view{position:relative;width:min(78vh,92vw);width:min(84vh,calc(96vw - 340px),900px);min-width:260px;aspect-ratio:1;border-radius:6px;overflow:hidden;box-shadow:0 8px 40px rgba(0,0,0,.5)}
.wmap-view canvas{position:absolute;inset:0;width:100%;height:100%;image-rendering:auto}
.wmap-side{width:290px;max-height:min(78vh,92vw);overflow:auto;display:flex;flex-direction:column;gap:12px}
.wmap-view canvas.marker{cursor:default}
.wmap-view canvas.marker.go{cursor:pointer}
.wmap-quests{display:flex;flex-direction:column;gap:6px}
.wmap-side .wmap-quests button{all:unset;cursor:pointer;padding:8px 10px;border-radius:6px;background:rgba(255,255,255,.05);border-left:3px solid transparent}
.wmap-side .wmap-quests button:hover,.wmap-side .wmap-quests button:focus-visible{background:rgba(255,255,255,.1)}
.wmap-side .wmap-quests button.on{border-left-color:#f0c95c;background:rgba(240,201,92,.1)}
.wmap-quests b{display:block;font-size:14px}
.wmap-quests span{display:block;font-size:12.5px;color:#c3ccd5}
.wmap-quests span.do{color:#f0d58a}
.wmap-side summary{cursor:pointer;color:#aab4be}
.wmap-side details[open] summary{margin-bottom:8px}
.wmap-side h2{margin:0;font-size:18px}
.wmap-side .row{display:flex;gap:6px}
.wmap-side input{flex:1;min-width:0;padding:6px 8px;border-radius:4px;border:1px solid #556;background:#1b222b;color:#fff;font:inherit}
.wmap-side button{padding:6px 10px;border-radius:4px;border:0;background:#e2c27a;color:#1d1a12;font:inherit;font-weight:600;cursor:pointer}
.wmap-side button.alt{background:#3a4552;color:#e9edf1}
.wmap-legend{display:grid;grid-template-columns:14px 1fr;gap:4px 8px;align-items:center;font-size:13px}
.wmap-legend i{width:14px;height:14px;border-radius:3px;display:block}
.wmap-meta{font-size:12px;color:#aab4be}
`;

/**
 * The map (M): the whole world from above with hill shading, the places you
 * know, where you are and where your quests lead. Click a quest to follow
 * it, or a village you've been to, to travel there. The seed box under
 * "This world" regenerates everything.
 */
export class WorldMapUi extends Component {
  private root!: HTMLDivElement;
  private base!: HTMLCanvasElement;
  private places!: HTMLCanvasElement;
  private overlay!: HTMLCanvasElement;
  private meta!: HTMLDivElement;
  private list!: HTMLDivElement;
  private tip!: HTMLDivElement;
  private drawn = false;
  private isOpen = false;
  private hover: Site | null = null;
  private offs: (() => void)[] = [];

  constructor(private map: WorldMap, private hud: WorldHud) {
    super();
  }

  onAttach(): void {
    const style = document.createElement('style');
    style.textContent = css;
    this.root = document.createElement('div');
    this.root.className = 'wmap hidden';
    this.root.innerHTML = `
      <div class="wmap-view"><canvas class="base"></canvas><canvas class="places"></canvas><canvas class="marker"></canvas></div>
      <div class="wmap-side">
        <h2>Quests</h2>
        <div class="wmap-quests"></div>
        <div class="wmap-tip"></div>
        <details><summary>Key</summary>
          <div class="wmap-legend">${Object.values(SITE_INFO).map((s) => `<i style="background:${s.color};border:1.5px solid #1a1d22;box-sizing:border-box;${s.label === 'Town' || s.label === 'Village' ? 'border-radius:50%' : ''}"></i><span>${s.label}</span>`).join('')}<i style="background:#fff;border:1.5px solid #1c4f78;border-radius:50%;box-sizing:border-box"></i><span>Waterfall</span>${BIOME_INFO.map((b) => `<i style="background:#${b.color.toString(16).padStart(6, '0')}"></i><span>${b.name}</span>`).join('')}</div>
        </details>
        <details><summary>This world</summary>
          <label>Seed
            <div class="row"><input class="seed" inputmode="numeric" value="${this.map.seed}"><button class="go">Go</button></div>
          </label>
          <div class="row" style="margin-top:8px"><button class="alt random">Another world</button></div>
          <div class="wmap-meta" style="margin-top:8px"></div>
        </details>
        <div class="wmap-meta foot">${this.game.input.preferTouch ? '<button class="alt shut">Close the map</button>' : 'M or Esc to close'}</div>
      </div>`;
    this.root.prepend(style);
    document.body.appendChild(this.root);
    this.base = this.root.querySelector('canvas.base')!;
    this.places = this.root.querySelector('canvas.places')!;
    this.overlay = this.root.querySelector('canvas.marker')!;
    this.list = this.root.querySelector('.wmap-quests')!;
    this.tip = this.root.querySelector('.wmap-tip')!;
    this.root.querySelector('.shut')?.addEventListener('click', () => this.close(true));
    this.overlay.addEventListener('pointermove', (e) => this.setHover(this.siteUnder(e)));
    this.overlay.addEventListener('pointerleave', () => this.setHover(null));
    this.overlay.addEventListener('click', (e) => this.travel(this.siteUnder(e)));
    this.meta = this.root.querySelector('.wmap-meta')!;
    for (const c of [this.base, this.places, this.overlay]) c.width = c.height = PX;

    const input = this.root.querySelector<HTMLInputElement>('input.seed')!;
    const go = (seed: number) => {
      const u = new URL(location.href);
      u.searchParams.set('level', 'world');
      u.searchParams.set('seed', String(seed >>> 0));
      location.href = u.toString();
    };
    this.root.querySelector('button.go')!.addEventListener('click', () => {
      const v = parseInt(input.value.replace(/[^0-9]/g, ''), 10);
      if (Number.isFinite(v)) go(v);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') (this.root.querySelector('button.go') as HTMLButtonElement).click();
    });
    this.root.querySelector('button.random')!.addEventListener('click', () => go(Math.floor(Math.random() * 1e9)));

    this.offs.push(
      this.game.events.on('input:pressed', ({ action }) => {
        if (action !== 'toggleMap') return;
        if (this.isOpen) this.close(true);
        else this.open();
      }),
      this.game.events.on('input:pointerlock', ({ locked }) => {
        if (!locked && this.isOpen) this.close(false);
      }),
    );
    window.addEventListener('keydown', this.onKey);
  }

  onDetach(): void {
    this.offs.forEach((f) => f());
    window.removeEventListener('keydown', this.onKey);
    this.root.remove();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (this.isOpen && e.code === 'Escape') this.close(false);
  };

  open(): void {
    const g = this.game;
    if (this.isOpen || !g.input.locked || g.paused) return;
    this.isOpen = true;
    g.paused = true;
    g.input.gameplayBlocked = true;
    g.input.openMenu();
    if (!this.drawn) this.drawBase();
    this.drawPlaces();
    this.renderQuests();
    this.setHover(null);
    this.root.classList.remove('hidden');
    this.tick();
  }

  close(resume: boolean): void {
    if (!this.isOpen) return;
    const g = this.game;
    this.isOpen = false;
    g.paused = false;
    g.input.gameplayBlocked = false;
    g.input.closeMenu(g.renderer.webgl.domElement, resume);
    this.root.classList.add('hidden');
  }

  /** On your map: places you've been, the towns everyone knows, and wherever a quest has sent you. */
  private known(s: Site): boolean {
    if (s.kind === 'town' || this.hud.found(s.id)) return true;
    const q = this.quests();
    return this.map.bounties.some((b) => ('site' in b ? b.site : b.kind === 'parcel' ? b.to : null) === s.id && q.state(b.id) !== 'new');
  }

  private quests(): QuestSystem {
    return this.game.getSystem<QuestSystem>('quests')!;
  }

  /** The settlement under the pointer that you could travel to. */
  private siteUnder(e: MouseEvent): Site | null {
    const r = this.overlay.getBoundingClientRect();
    const g = this.map.grid;
    const x = g.minX + ((e.clientX - r.left) / r.width) * g.size;
    const z = g.minZ + ((e.clientY - r.top) / r.height) * g.size;
    let best: Site | null = null;
    let d = 34;
    for (const s of this.map.sites) {
      if ((s.kind !== 'village' && s.kind !== 'town') || !this.hud.found(s.id)) continue;
      const far = Math.hypot(s.x - x, s.z - z);
      if (far < d) [d, best] = [far, s];
    }
    return best;
  }

  private setHover(s: Site | null): void {
    this.hover = s;
    this.overlay.classList.toggle('go', !!s);
    this.tip.textContent = s ? `Travel to ${s.name}` : 'Pick a village you have visited to travel there.';
  }

  /** Walk to a settlement you know, in no time (but the clock goes on). False if you can't leave now. */
  travel(s: Site | null): boolean {
    const st = s && this.map.settlements.find((x) => x.site === s.id);
    const ctrl = this.game.world.find('player')?.get(PlayerController);
    if (!s || !st || !ctrl || !this.hud.found(s.id)) return false;
    if (this.hud.inDanger) {
      this.tip.textContent = "You can't travel while you're being attacked.";
      return false;
    }
    if (!ctrl.grounded && !ctrl.swimming) {
      this.tip.textContent = 'Get your feet on the ground first.';
      return false;
    }
    const spot = squareSpot(this.map, st) ?? { x: s.x, z: s.z, yaw: 0 };
    const p = ctrl.feetPosition;
    const hours = Math.hypot(s.x - p.x, s.z - p.z) / 250;
    this.close(true);
    this.hud.fade(`To ${s.name}`, () => {
      ctrl.placeAt(new THREE.Vector3(spot.x, this.map.heightAt(spot.x, spot.z) + 0.05, spot.z), spot.yaw, 0);
      const sky = this.game.world.find('sky')?.get(DayNight);
      if (sky && hours > 0.1) sky.skipTo((sky.hour + hours) % 24);
    });
    return true;
  }

  private renderQuests(): void {
    const q = this.quests();
    const on = q.tracked?.id;
    const line = (cls: string, text: string) => {
      const el = document.createElement('span');
      el.className = cls;
      el.textContent = text;
      return el;
    };
    const rows = q.active().map((d) => {
      const b = document.createElement('button');
      b.classList.toggle('on', d.id === on);
      const t = document.createElement('b');
      t.textContent = d.title;
      b.append(t, line('', d.summary), ...q.todo(d).map((s) => line('do', s.text)));
      b.addEventListener('click', () => {
        q.track(d.id);
        this.renderQuests();
      });
      return b as HTMLElement;
    });
    const done = q.finished().length;
    if (done) rows.push(line('', `${done} finished`));
    if (!rows.length) rows.push(line('', 'Nothing in hand. Ask a reeve for work.'));
    this.list.replaceChildren(...rows);
  }

  /** The game is paused while the map is open, so the marker redraws on its own frame loop. */
  private tick = (): void => {
    if (!this.isOpen) return;
    this.drawOverlay();
    requestAnimationFrame(this.tick);
  };

  /** Top-down colour + hill shading, one pixel per few metres. */
  private drawBase(): void {
    this.drawn = true;
    const ctx = this.base.getContext('2d')!;
    const img = ctx.createImageData(PX, PX);
    const g = this.map.grid;
    const n = new THREE.Vector3();
    const c = new THREE.Color();
    const light = new THREE.Vector3(-0.6, 0.7, -0.4).normalize();
    for (let py = 0; py < PX; py++) {
      const iz = Math.round((py / (PX - 1)) * (g.n - 1));
      for (let px = 0; px < PX; px++) {
        const ix = Math.round((px / (PX - 1)) * (g.n - 1));
        g.normalAt(ix, iz, n);
        this.map.colorAt(ix, iz, n, c);
        let shade = 0.55 + 0.6 * Math.max(0, n.dot(light));
        const wl = this.map.wet[iz * g.n + ix];
        const depth = wl - g.heights[iz * g.n + ix];
        if (depth > 0) {
          c.copy(shallowWater).lerp(deepWater, Math.min(1, depth / 5));
          shade = 1;
        }
        const o = (py * PX + px) * 4;
        img.data[o] = Math.min(255, c.r * 255 * shade);
        img.data[o + 1] = Math.min(255, c.g * 255 * shade);
        img.data[o + 2] = Math.min(255, c.b * 255 * shade);
        img.data[o + 3] = 255;
      }
    }
    // Colours are linear; the canvas wants sRGB-ish. A cheap gamma lift reads closer to the game.
    for (let i = 0; i < img.data.length; i += 4) {
      for (let k = 0; k < 3; k++) img.data[i + k] = Math.round(255 * Math.pow(img.data[i + k] / 255, 1 / 2.2));
    }
    ctx.putImageData(img, 0, 0);
    // Waterfalls
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1c4f78';
    ctx.lineWidth = 1.5;
    for (const f of this.map.hydro.falls) {
      const x = ((f.x - g.minX) / g.size) * PX;
      const y = ((f.z - g.minZ) / g.size) * PX;
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Roads (already tinted in the ground colours; a line makes them readable at this scale), bridges, sites.
    const X = (x: number) => ((x - g.minX) / g.size) * PX;
    const Z = (z: number) => ((z - g.minZ) / g.size) * PX;
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const r of this.map.net.roads) {
      ctx.beginPath();
      r.points.forEach((q, i) => (i ? ctx.lineTo(X(q.x), Z(q.z)) : ctx.moveTo(X(q.x), Z(q.z))));
      ctx.strokeStyle = r.kind === 'road' ? '#e9d7ae' : 'rgba(233,215,174,0.8)';
      ctx.lineWidth = r.kind === 'road' ? 2.4 : 1.3;
      ctx.setLineDash(r.kind === 'road' ? [] : [4, 3]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const b of this.map.net.bridges) {
      ctx.beginPath();
      ctx.moveTo(X(b.ax), Z(b.az));
      ctx.lineTo(X(b.bx), Z(b.bz));
      ctx.strokeStyle = '#4a3320';
      ctx.lineWidth = 5;
      ctx.lineCap = 'butt';
      ctx.stroke();
      ctx.strokeStyle = '#d9b27c';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  /** Buildings, walls and names of the places you know. Drawn again each time the map opens. */
  private drawPlaces(): void {
    const ctx = this.places.getContext('2d')!;
    ctx.clearRect(0, 0, PX, PX);
    const g = this.map.grid;
    const X = (x: number) => ((x - g.minX) / g.size) * PX;
    const Z = (z: number) => ((z - g.minZ) / g.size) * PX;
    const known = new Set(this.map.sites.filter((s) => this.known(s)).map((s) => s.id));
    ctx.lineJoin = 'round';
    // Settlements: walls, then building footprints.
    const px = PX / g.size;
    for (const st of this.map.settlements) {
      if (!known.has(st.site)) continue;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = '#5d5a55';
      for (const w of st.walls) {
        ctx.lineWidth = Math.max(1.5, w.thickness * px);
        ctx.beginPath();
        ctx.moveTo(X(w.from[0]), Z(w.from[1]));
        ctx.lineTo(X(w.to[0]), Z(w.to[1]));
        ctx.stroke();
      }
      ctx.fillStyle = '#5d5a55';
      for (const t of st.towers) ctx.fillRect(X(t.x) - (t.size * px) / 2, Z(t.z) - (t.size * px) / 2, t.size * px, t.size * px);
      for (const b of st.buildings) {
        ctx.save();
        ctx.translate(X(b.x), Z(b.z));
        // World yaw turns +Z toward +X; on the map +Z is down, so the canvas angle is -yaw.
        ctx.rotate(-b.yaw);
        ctx.fillStyle = b.kind === 'keep' ? '#6f6a63' : '#8d4b36';
        ctx.fillRect((-b.w * px) / 2, (-b.d * px) / 2, Math.max(1.2, b.w * px), Math.max(1.2, b.d * px));
        ctx.restore();
      }
    }
    // Camps and ruins: their walls.
    for (const o of this.map.outposts) {
      if (!known.has(o.site)) continue;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = o.kind === 'camp' ? '#5a3f28' : '#6f6a63';
      for (const w of o.walls) {
        ctx.lineWidth = Math.max(1, w.thickness * px);
        ctx.beginPath();
        ctx.moveTo(X(w.from[0]), Z(w.from[1]));
        ctx.lineTo(X(w.to[0]), Z(w.to[1]));
        ctx.stroke();
      }
    }
    ctx.lineCap = 'round';

    ctx.font = '600 16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const s of this.map.sites) {
      if (!known.has(s.id)) continue;
      const settled = s.kind === 'village' || s.kind === 'town';
      const info = SITE_INFO[s.kind];
      const x = X(s.x);
      const y = Z(s.z);
      const r = s.kind === 'town' ? 7 : 5;
      if (settled) {
        // The buildings show where it is; just a small dot for the square.
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = info.color;
        ctx.strokeStyle = '#1a1d22';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(15,18,24,0.85)';
        ctx.strokeText(s.name, x, y - (s.kind === 'town' ? 24 : 16));
        ctx.fillStyle = '#fff';
        ctx.fillText(s.name, x, y - (s.kind === 'town' ? 24 : 16));
        continue;
      }
      ctx.beginPath();
      if (s.kind === 'camp') {
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y + r * 0.8);
        ctx.lineTo(x - r, y + r * 0.8);
        ctx.closePath();
      } else if (s.kind === 'ruin') ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
      else ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = info.color;
      ctx.strokeStyle = '#1a1d22';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(15,18,24,0.85)';
      ctx.strokeText(s.name, x, y - r - 5);
      ctx.fillStyle = '#fff';
      ctx.fillText(s.name, x, y - r - 5);
    }
  }

  private drawOverlay(): void {
    const ctx = this.overlay.getContext('2d')!;
    ctx.clearRect(0, 0, PX, PX);
    const player = this.game.world.find('player');
    const ctrl = player?.get(PlayerController);
    if (!player || !ctrl) return;
    const g = this.map.grid;
    const p = ctrl.feetPosition;
    const px = ((p.x - g.minX) / g.size) * PX;
    const py = ((p.z - g.minZ) / g.size) * PX;
    // Where the quest you're following leads: a mark, or a ring to search.
    const def = this.quests().tracked;
    for (const s of def ? this.quests().todo(def) : []) {
      if (!s.at) continue;
      const x = ((s.at.x - g.minX) / g.size) * PX;
      const y = ((s.at.z - g.minZ) / g.size) * PX;
      const r = s.at.radius ? (s.at.radius / g.size) * PX : 11 + Math.sin(performance.now() / 260) * 1.5;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(240,201,92,.22)';
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(20,16,6,.65)';
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#f0c95c';
      ctx.stroke();
    }
    if (this.hover) {
      ctx.beginPath();
      ctx.arc(((this.hover.x - g.minX) / g.size) * PX, ((this.hover.z - g.minZ) / g.size) * PX, 16, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
    // Facing: yaw 0 looks toward -Z (up on the map); positive yaw turns left.
    const a = -ctrl.yaw;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(a);
    ctx.scale(1.8, 1.8);
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 7);
    ctx.lineTo(0, 3);
    ctx.lineTo(-7, 7);
    ctx.closePath();
    ctx.fillStyle = '#ff4d3d';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    this.meta.textContent =
      `Position ${p.x.toFixed(0)}, ${p.z.toFixed(0)} · height ${p.y.toFixed(0)} m · ` +
      `world ${g.size} m · generated in ${this.map.genMs.toFixed(0)} ms · ` +
      `hidden caches found ${this.map.caches.filter((c) => this.game.state.hasFlag(lootedFlag(c.id))).length} of ${this.map.caches.length}`;
  }
}
