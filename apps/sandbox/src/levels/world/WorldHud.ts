import { Component } from '@ingine/engine/entities/Component';
import type { FrameTime } from '@ingine/engine/core/Time';
import { PlayerController } from '@ingine/engine/gameplay/player/PlayerController';
import { EnemyBrain } from '@ingine/engine/combat/ai/EnemyBrain';
import { DayNight } from '@ingine/engine/world/sky/DayNight';
import type { QuestStep, QuestSystem } from '@ingine/engine/quests/QuestSystem';
import type { DialogueSystem } from '@ingine/engine/dialogue/DialogueSystem';
import type { WorldMap } from './WorldGen';
import { SITE_INFO, type Site } from './sites';
import { outpostBeaten, worldQuests } from './bounties';

export const foundFlag = (site: string) => `world.found.${site}`;

/** Metres past its edge at which you've reached a place. */
const ARRIVE = 14;
/** Places further than this aren't on the compass. */
const COMPASS_RANGE = 600;
/** Degrees either side of ahead that the compass shows. */
const SPAN = 80;
const W = 420;
const H = 34;

const css = `
.whud{position:fixed;inset:0;z-index:3;pointer-events:none;color:#f2f5f8;font:14px/1.4 system-ui,sans-serif;text-shadow:0 1px 3px rgba(0,0,0,.75)}
.whud.away .whud-hide{display:none}
.whud canvas{background:radial-gradient(closest-side,rgba(8,12,18,.5),rgba(8,12,18,0));position:absolute;top:calc(10px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);width:min(${W}px,46vw);height:auto}
.whud-time{position:absolute;top:calc(46px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);font-size:12px;color:#d5dde5;white-space:nowrap}
.whud-quest{position:absolute;top:calc(14px + env(safe-area-inset-top));left:calc(16px + env(safe-area-inset-left));max-width:min(260px,25vw)}
.whud-quest b{display:block;color:#f0d58a;font-size:14px;margin-bottom:2px}
.whud-quest div{font-size:13px;padding-left:14px;position:relative}
.whud-quest div::before{content:'';position:absolute;left:1px;top:7px;width:6px;height:6px;transform:rotate(45deg);border:1.5px solid #f0d58a}
.whud-place{position:absolute;top:19%;left:0;right:0;text-align:center;opacity:0;transition:opacity .8s}
.whud-place.on{opacity:1}
.whud-place b{display:block;font:600 34px/1.15 Georgia,'Times New Roman',serif;letter-spacing:.02em}
.whud-place span{font-size:15px;color:#e3dcc6}
.whud-fade{position:absolute;inset:0;background:#05070b;opacity:0;transition:opacity .45s;display:grid;place-items:center;font:600 20px Georgia,serif;color:#cfd6de}
.whud-fade.on{opacity:1}
body.in-world .toasts{top:calc(72px + env(safe-area-inset-top))}
/* Touch: health is top left and the weapon buttons top right, so everything moves down a row. */
body.touch-ui .whud canvas{top:calc(56px + env(safe-area-inset-top));width:min(${W}px,38vw)}
body.touch-ui .whud-time{top:calc(90px + env(safe-area-inset-top))}
body.touch-ui .whud-quest{top:calc(46px + env(safe-area-inset-top))}
@media (max-height:420px){.whud-place{top:32%}.whud-place b{font-size:26px}.whud-quest{font-size:12px;top:calc(8px + env(safe-area-inset-top))}}
`;

/**
 * Finding your way: the compass, the quest being followed, the names of
 * places as you reach them, and which ones you've found. Also the fade to
 * black behind sleeping and travelling.
 */
export class WorldHud extends Component {
  order = 130;
  private root!: HTMLDivElement;
  private ctx!: CanvasRenderingContext2D;
  private time!: HTMLDivElement;
  private quest!: HTMLDivElement;
  private place!: HTMLDivElement;
  private fadeEl!: HTMLDivElement;
  private placeTimer = 0;
  private questKey = '';
  private inside: string | null = null;
  private slow = 0;
  private beaten = new Set<string>();
  private busy = false;
  private offs: (() => void)[] = [];
  private quests!: QuestSystem;
  private steps: QuestStep[] = [];

  constructor(private map: WorldMap) {
    super();
  }

  onAttach(): void {
    this.quests = this.game.getSystem<QuestSystem>('quests')!;
    for (const q of worldQuests(this.map)) this.quests.add(q);
    this.root = document.createElement('div');
    this.root.className = 'whud away';
    this.root.innerHTML = `<style>${css}</style>
      <canvas class="whud-hide" width="${W * 2}" height="${H * 2}"></canvas><div class="whud-time whud-hide"></div>
      <div class="whud-quest whud-hide"></div><div class="whud-place whud-hide"><b></b><span></span></div><div class="whud-fade"></div>`;
    document.body.appendChild(this.root);
    document.body.classList.add('in-world');
    const q = <T extends Element>(s: string) => this.root.querySelector(s) as T;
    this.ctx = q<HTMLCanvasElement>('canvas').getContext('2d')!;
    this.time = q('.whud-time');
    this.quest = q('.whud-quest');
    this.place = q('.whud-place');
    this.fadeEl = q('.whud-fade');
    this.offs.push(
      this.game.events.on('quest:changed', () => (this.slow = 0)),
      this.game.events.on('state:changed', ({ kind }) => {
        if (kind !== 'load') return;
        this.slow = 0;
        this.beaten.clear();
        for (const o of this.map.outposts) if (outpostBeaten(this.game, o)) this.beaten.add(o.site);
        // Don't announce where a save puts you.
        this.inside = 'loaded';
      }),
    );
  }

  onDetach(): void {
    this.offs.forEach((f) => f());
    this.root.remove();
    document.body.classList.remove('in-world');
    this.quests.clear();
  }

  found(site: string): boolean {
    return this.game.state.hasFlag(foundFlag(site));
  }

  /** Is anyone fighting you right now? */
  get inDanger(): boolean {
    return this.game.world.findByTag('enemy').some((e) => {
      const b = e.get(EnemyBrain);
      return !!b?.enabled && b.activity === 'engage';
    });
  }

  /** Go dark, do something, come back. */
  fade(text: string, act: () => void): void {
    if (this.busy) return;
    this.busy = true;
    this.fadeEl.textContent = text;
    this.fadeEl.classList.add('on');
    this.game.input.gameplayBlocked = true;
    setTimeout(() => {
      act();
      setTimeout(() => {
        this.fadeEl.classList.remove('on');
        this.game.input.gameplayBlocked = false;
        this.busy = false;
      }, 700);
    }, 480);
  }

  update(time: FrameTime): void {
    const g = this.game;
    const ctrl = g.world.find('player')?.get(PlayerController);
    const talking = !!g.getSystem<DialogueSystem>('dialogue')?.isActive;
    this.root.classList.toggle('away', !g.input.locked || g.paused || talking || !ctrl);
    if (!ctrl) return;
    const p = ctrl.feetPosition;
    this.placeTimer -= time.delta;
    if (this.placeTimer <= 0) this.place.classList.remove('on');
    this.slow -= time.delta;
    if (this.slow <= 0) {
      this.slow = 0.25;
      this.look(p);
      const def = this.quests.tracked;
      this.steps = def ? this.quests.todo(def) : [];
      const key = def ? [def.title, ...this.steps.map((s) => s.text)].join('\n') : '';
      if (key !== this.questKey) {
        this.questKey = key;
        const title = document.createElement('b');
        title.textContent = def?.title ?? '';
        this.quest.replaceChildren(title, ...this.steps.slice(0, 3).map((s) => {
          const el = document.createElement('div');
          el.textContent = s.text;
          return el;
        }));
      }
      const sky = g.world.find('sky')?.get(DayNight);
      if (sky) this.time.textContent = `Day ${sky.day + 1} · ${sky.clock}`;
    }
    if (!this.root.classList.contains('away')) this.drawCompass(p, ctrl.yaw);
  }

  /** Reached somewhere? Emptied a camp? */
  private look(p: { x: number; z: number }): void {
    const st = this.game.state;
    let here: Site | undefined;
    for (const s of this.map.sites) if (Math.hypot(s.x - p.x, s.z - p.z) < s.radius + ARRIVE) here = s;
    if (this.inside === 'loaded') this.inside = here?.id ?? null;
    if (here && here.id !== this.inside) {
      const fresh = !this.found(here.id);
      st.setFlag(foundFlag(here.id));
      this.announce(here.name, this.describe(here) + (fresh ? ' · added to your map' : ''));
      this.inside = here.id;
    }
    // Step well clear before the same place is announced again.
    if (!here && this.inside) {
      const was = this.map.sites.find((s) => s.id === this.inside);
      if (!was || Math.hypot(was.x - p.x, was.z - p.z) > was.radius + ARRIVE + 30) this.inside = null;
    }
    for (const o of this.map.outposts) {
      if (this.beaten.has(o.site) || !outpostBeaten(this.game, o)) continue;
      this.beaten.add(o.site);
      const s = this.map.sites.find((x) => x.id === o.site)!;
      this.announce(s.name, o.kind === 'camp' ? 'The camp is cleared' : 'The fortress has fallen');
    }
  }

  describe(s: Site): string {
    const o = this.map.outposts.find((x) => x.site === s.id);
    if (o && outpostBeaten(this.game, o)) return o.kind === 'camp' ? 'An empty camp' : 'A quiet ruin';
    const d = this.map.settlements.find((x) => x.site === s.id)?.describe;
    return d ? d[0].toUpperCase() + d.slice(1) : SITE_INFO[s.kind].label;
  }

  private announce(name: string, what: string): void {
    this.place.querySelector('b')!.textContent = name;
    this.place.querySelector('span')!.textContent = what;
    this.place.classList.add('on');
    this.placeTimer = 4;
  }

  private drawCompass(p: { x: number; z: number }, yaw: number): void {
    const c = this.ctx;
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, W, H);
    const heading = (-yaw * 180) / Math.PI;
    const at = (bearing: number): number => {
      const d = ((((bearing - heading) % 360) + 540) % 360) - 180;
      return d;
    };
    const X = (d: number) => W / 2 + (d / SPAN) * (W / 2);
    const alpha = (d: number) => Math.min(1, (SPAN - Math.abs(d)) / 22);
    c.textAlign = 'center';
    c.shadowColor = 'rgba(0,0,0,.8)';
    c.shadowBlur = 3;
    for (let b = 0; b < 360; b += 15) {
      const d = at(b);
      if (Math.abs(d) >= SPAN) continue;
      c.globalAlpha = alpha(d);
      const name = ({ 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' } as Record<number, string>)[b];
      c.fillStyle = b === 0 ? '#ff9c8a' : '#f2f5f8';
      if (name) {
        c.font = `600 ${name.length === 1 ? 15 : 11}px system-ui, sans-serif`;
        c.fillText(name, X(d), 14);
      } else c.fillRect(X(d) - 0.5, 6, 1, 6);
    }
    const bearing = (q: { x: number; z: number }) => (Math.atan2(q.x - p.x, -(q.z - p.z)) * 180) / Math.PI;
    for (const s of this.map.sites) {
      const far = Math.hypot(s.x - p.x, s.z - p.z);
      if (far > COMPASS_RANGE || far < s.radius || !this.found(s.id)) continue;
      const d = at(bearing(s));
      if (Math.abs(d) >= SPAN) continue;
      c.globalAlpha = alpha(d) * (1 - 0.6 * (far / COMPASS_RANGE));
      c.fillStyle = SITE_INFO[s.kind].color;
      c.beginPath();
      c.arc(X(d), 23, s.kind === 'town' ? 4.5 : 3.2, 0, Math.PI * 2);
      c.fill();
    }
    // Where the quest wants you: pinned to the edge when it's behind.
    for (const s of this.steps) {
      if (!s.at) continue;
      const far = Math.hypot(s.at.x - p.x, s.at.z - p.z);
      if (far < (s.at.radius ?? 3)) continue;
      const d = Math.max(-SPAN + 4, Math.min(SPAN - 4, at(bearing(s.at))));
      c.globalAlpha = 1;
      c.fillStyle = '#f0c95c';
      c.save();
      c.translate(X(d), 22);
      c.rotate(Math.PI / 4);
      c.fillRect(-4, -4, 8, 8);
      c.restore();
      c.font = '600 10px system-ui, sans-serif';
      c.fillText(`${Math.round(far)} m`, Math.max(16, Math.min(W - 16, X(d))), 33.5);
    }
    c.globalAlpha = 1;
  }
}
