import type { Game } from '../core/Game';
import type { System } from '../core/System';
import type { SaveSystem } from '../core/SaveSystem';
import { registerCondition, registerEffect } from '../dialogue/registry';
import { itemLabel } from '../inventory/catalog';

/** One thing to do. `done` is worked out from the world, never stored, so it can't get out of step. */
export interface QuestStep {
  text: string;
  done: boolean;
  /** Where to go for it; `radius` when only roughly known. */
  at?: { x: number; z: number; radius?: number };
}

export interface QuestDef {
  id: string;
  title: string;
  /** A sentence or two, for the quest list. */
  summary: string;
  /** What's to be done, given how things stand. Called often: keep it cheap. */
  steps: (game: Game) => QuestStep[];
  /** Who to go back to once every step is done. Without it the quest finishes by itself. */
  turnIn?: { name: string; at: { x: number; z: number } };
  reward?: { item: string; count: number }[];
  onDone?: (game: Game) => void;
}

export type QuestState = 'new' | 'active' | 'ready' | 'done';

const activeFlag = (id: string) => `quest.${id}.active`;
const doneFlag = (id: string) => `quest.${id}.done`;
const TRACKED = 'quest.tracked';

declare module '../core/EventBus' {
  interface GameEvents {
    /** A quest was taken, moved on, was finished, or another one is being followed. */
    'quest:changed': { id: string };
  }
}

/**
 * Quests. The definitions come from the game; which ones are taken and done
 * are flags in WorldState, so they save with everything else. Progress is
 * read from the world itself (someone killed, a chest emptied, an item
 * carried), so doing the deed before being asked counts too.
 */
export class QuestSystem implements System {
  readonly name = 'quests';
  private game!: Game;
  private defs = new Map<string, QuestDef>();
  /** Steps done when last looked at, to notice when one more is. */
  private seen = new Map<string, string>();
  private stale = false;

  init(game: Game): void {
    this.game = game;
    game.events.on('state:changed', ({ kind }) => {
      if (kind === 'load') this.seen.clear();
      if (kind !== 'var') this.stale = true;
    });
  }

  add(def: QuestDef): void {
    if (this.defs.has(def.id)) throw new Error(`Duplicate quest "${def.id}"`);
    this.defs.set(def.id, def);
  }

  /** Forget every quest (the level is going away). */
  clear(): void {
    this.defs.clear();
    this.seen.clear();
  }

  get(id: string): QuestDef | undefined {
    return this.defs.get(id);
  }

  state(id: string): QuestState {
    const s = this.game.state;
    if (s.hasFlag(doneFlag(id))) return 'done';
    if (!s.hasFlag(activeFlag(id))) return 'new';
    return this.defs.get(id)?.steps(this.game).every((x) => x.done) ? 'ready' : 'active';
  }

  /** Quests in hand, in the order they were defined. */
  active(): QuestDef[] {
    return [...this.defs.values()].filter((d) => this.game.state.hasFlag(activeFlag(d.id)));
  }

  finished(): QuestDef[] {
    return [...this.defs.values()].filter((d) => this.game.state.hasFlag(doneFlag(d.id)));
  }

  /** What's left to do: the open steps, then going back for the reward. */
  todo(def: QuestDef): QuestStep[] {
    const open = def.steps(this.game).filter((s) => !s.done);
    if (open.length || !def.turnIn) return open;
    return [{ text: `Go back to ${def.turnIn.name}`, done: false, at: def.turnIn.at }];
  }

  /** The quest being followed on the compass: the one picked, or the first in hand. */
  get tracked(): QuestDef | undefined {
    const id = this.game.state.getVar(TRACKED);
    const all = this.active();
    return all.find((d) => d.id === id) ?? all[0];
  }

  track(id: string): void {
    this.game.state.setVar(TRACKED, id);
    this.game.events.emit('quest:changed', { id });
  }

  /** `quiet`: no message (the quest you begin the game with). */
  start(id: string, quiet = false): boolean {
    const def = this.defs.get(id);
    if (!def || this.state(id) !== 'new') return false;
    this.game.state.setFlag(activeFlag(id));
    this.game.state.setVar(TRACKED, id);
    this.seen.set(id, this.stamp(def));
    if (!quiet) this.game.events.emit('notify', { text: `New quest: ${def.title}` });
    this.game.events.emit('quest:changed', { id });
    this.stale = true;
    return true;
  }

  /** Finish it and hand over the reward. */
  complete(id: string): boolean {
    const def = this.defs.get(id);
    if (!def || this.state(id) !== 'ready') return false;
    const g = this.game;
    g.state.clearFlag(activeFlag(id));
    g.state.setFlag(doneFlag(id));
    g.events.emit('notify', { text: `Quest done: ${def.title}` });
    for (const r of def.reward ?? []) {
      g.state.addItem(r.item, r.count);
      g.events.emit('notify', { text: `Received ${itemLabel(r.item, r.count)}` });
    }
    def.onDone?.(g);
    g.events.emit('quest:changed', { id });
    g.getSystem<SaveSystem>('save')?.save(true);
    return true;
  }

  update(): void {
    if (!this.stale) return;
    this.stale = false;
    for (const def of this.active()) {
      const now = this.stamp(def);
      const was = this.seen.get(def.id);
      this.seen.set(def.id, now);
      if (now === was) continue;
      const ready = !now.includes('0');
      if (ready && !def.turnIn) {
        this.complete(def.id);
        continue;
      }
      if (was !== undefined) {
        if (ready && def.turnIn) this.game.events.emit('notify', { text: `${def.title}: go back to ${def.turnIn.name}` });
        this.game.events.emit('quest:changed', { id: def.id });
      }
    }
  }

  /** "101": which steps are done. */
  private stamp(def: QuestDef): string {
    return def.steps(this.game).map((s) => (s.done ? '1' : '0')).join('');
  }
}

/** `{ "if": "quest", "id": "...", "is": "new" | "active" | "ready" | "done" }` */
registerCondition('quest', {
  params: { id: { type: 'string' }, is: { type: 'string' } },
  test: ({ game }, a) => game.getSystem<QuestSystem>('quests')?.state(a.id) === a.is,
});
registerEffect('startQuest', {
  params: { id: { type: 'string' } },
  run: ({ game }, a) => void game.getSystem<QuestSystem>('quests')?.start(a.id),
});
registerEffect('completeQuest', {
  params: { id: { type: 'string' } },
  run: ({ game }, a) => void game.getSystem<QuestSystem>('quests')?.complete(a.id),
});
