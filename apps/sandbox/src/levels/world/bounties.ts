import type { DialogueTree, Choice, DialogueNode, StartRule } from '@ingine/engine/dialogue/types';
import type { QuestDef, QuestStep } from '@ingine/engine/quests/QuestSystem';
import type { Game } from '@ingine/engine/core/Game';
import { killedFlag } from '@ingine/engine/combat/Damageable';
import { lootedFlag } from '@ingine/engine/world/containers';
import { mulberry32, subSeed } from '@ingine/engine/procgen/random';
import { standingRoom, type WorldMap } from './WorldGen';
import type { Site } from './sites';
import type { Settlement } from './settlements';
import type { Outpost } from './outposts';
import { CACHE_HINT, type Cache } from './secrets';

/** The one who speaks for a village or town, and hands out its work. */
export interface Reeve {
  site: string;
  /** The villager's id. */
  villager: string;
  name: string;
  x: number;
  z: number;
}

export type Bounty = {
  id: string;
  /** The settlement asking. */
  from: string;
  gold: number;
} & (
  | { kind: 'camp'; site: string }
  | { kind: 'ruin'; site: string }
  | { kind: 'cache'; cache: string; around: { x: number; z: number; radius: number } }
  | { kind: 'parcel'; to: string }
);

export const VALLEY = 'valley';
/** Set once every camp and fortress is taken and the news has been told. */
export const VALLEY_FREE = 'world.valley-free';
const MET_REEVE = 'world.met-reeve';
const GIVEN_SWORD = 'world.given-sword';
const deliveredFlag = (id: string) => `quest.${id}.delivered`;
export const reeveTree = (site: string) => `reeve:${site}`;

const DIRS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
const gap = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
export function direction(from: { x: number; z: number }, to: { x: number; z: number }): string {
  return DIRS[((Math.round(Math.atan2(to.z - from.z, to.x - from.x) / (Math.PI / 4)) % 8) + 8) % 8];
}

/**
 * Every settlement gets a reeve: one of its walkers stops walking and stands
 * by the square instead, facing it, out of everyone's way. Runs before the starting spot is picked,
 * so you never begin on top of them.
 */
export function appointReeves(map: WorldMap): Reeve[] {
  const out: Reeve[] = [];
  for (const st of map.settlements) {
    const sq = st.square;
    const v = st.villagers.find((q) => q.role === 'villager' && q.path.length) ?? st.villagers.find((q) => q.role === 'villager');
    if (!v) continue;
    Object.assign(v, { path: [], stops: [] });
    const room = standingRoom(map, st);
    /** Metres from the nearest route anybody walks: they'd come straight through the reeve. */
    const outOfTheWay = (x: number, z: number) => {
      let d = Infinity;
      for (const o of st.villagers) o.path.forEach(([ax, az], i) => {
        const [bx, bz] = o.path[(i + 1) % o.path.length];
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1)));
        d = Math.min(d, Math.hypot(ax + (bx - ax) * t - x, az + (bz - az) * t - z));
      });
      return d;
    };
    const want = Math.max(3.4, sq.r * 0.6);
    let best: { x: number; z: number; score: number } | null = null;
    for (let r = 2.8; r < sq.r + 6; r += 0.6) {
      for (let k = 0; k < 28; k++) {
        const a = (k / 28) * Math.PI * 2;
        const x = sq.x + Math.cos(a) * r;
        const z = sq.z + Math.sin(a) * r;
        const { ix, iz } = map.grid.toGrid(x, z);
        const score = Math.abs(r - want) + Math.max(0, 1.2 - room(x, z)) * 30 + Math.max(0, 1.6 - outOfTheWay(x, z)) * 6 + map.net.mask[iz * map.grid.n + ix] * 2;
        if (!best || score < best.score) best = { x, z, score };
      }
    }
    if (!best) continue;
    const { x, z } = best;
    Object.assign(v, { role: 'reeve', name: `Reeve ${v.name.split(' ')[0]}`, dialogue: reeveTree(st.site), x, z, facing: Math.atan2(sq.x - x, sq.z - z), path: [], stops: [] });
    v.hat = { color: 0x7a1f2b, kind: 'cap' };
    out.push({ site: st.site, villager: v.id, name: v.name, x, z });
  }
  return out;
}

/** Shares the world's troubles out among its settlements: each camp, ruin and rumour goes to a place nearby. */
export function planBounties(map: WorldMap): Bounty[] {
  const rand = mulberry32(subSeed(map.seed, 'bounties'));
  const homes = map.reeves.map((r) => map.sites.find((s) => s.id === r.site)!);
  if (!homes.length) return [];
  const load = new Map(homes.map((h) => [h.id, 0]));
  const out: Bounty[] = [];
  const giver = (at: { x: number; z: number }): string => {
    const h = [...homes].sort((a, b) => gap(a, at) + load.get(a.id)! * 130 - gap(b, at) - load.get(b.id)! * 130)[0];
    load.set(h.id, load.get(h.id)! + 1);
    return h.id;
  };
  // The first job is a walk to the next village: it shows you the road.
  const home = homes.find((h) => h.id === map.spawnSite);
  const parcel = (from: Site, rank: number) => {
    const to = homes.filter((h) => h !== from).sort((a, b) => gap(a, from) - gap(b, from))[rank] as Site | undefined;
    if (!to) return;
    load.set(from.id, load.get(from.id)! + 1);
    out.push({ id: `parcel-${from.id}`, kind: 'parcel', from: from.id, to: to.id, gold: 20 + Math.round(gap(from, to) / 40) * 5 });
  };
  if (home) parcel(home, 0);
  for (const s of map.sites) if (s.kind === 'camp') out.push({ id: `clear-${s.id}`, kind: 'camp', site: s.id, from: giver(s), gold: 50 + 10 * Math.floor(rand() * 4) });
  for (const s of map.sites) if (s.kind === 'ruin') out.push({ id: `clear-${s.id}`, kind: 'ruin', site: s.id, from: giver(s), gold: 100 + 10 * Math.floor(rand() * 5) });
  for (const c of map.caches.slice(0, 5)) {
    // Roughly where: the chest is somewhere in the ring, not at the middle of it.
    const a = rand() * Math.PI * 2;
    const r = 8 + rand() * 20;
    out.push({ id: `find-${c.id}`, kind: 'cache', cache: c.id, from: giver(c), gold: 25, around: { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r, radius: 38 } });
  }
  for (const h of homes) if (load.get(h.id) === 0) parcel(h, 1);
  return out;
}

interface Names {
  site: (id: string) => Site;
  reeve: (site: string) => Reeve;
  cache: (id: string) => Cache;
  outpost: (id: string) => Outpost;
}

const lookups = (map: WorldMap): Names => ({
  site: (id) => map.sites.find((s) => s.id === id)!,
  reeve: (id) => map.reeves.find((r) => r.site === id)!,
  cache: (id) => map.caches.find((c) => c.id === id)!,
  outpost: (id) => map.outposts.find((o) => o.site === id)!,
});

/** Beaten: a camp when nobody's left, a fortress when its chief is down. */
export function outpostBeaten(game: Game, o: Outpost): boolean {
  const chief = o.kind === 'ruin' ? o.guards.find((g) => g.archetype === 'bandit_chief') : undefined;
  return (chief ? [chief] : o.guards).every((g) => game.state.hasFlag(killedFlag(g.id)));
}

const title = (b: Bounty, n: Names): string =>
  b.kind === 'camp' ? `Bandits at ${n.site(b.site).name}`
  : b.kind === 'ruin' ? `The chief of ${n.site(b.site).name}`
  : b.kind === 'cache' ? 'The old strongbox'
  : `A parcel for ${n.site(b.to).name}`;

/** The quests of a world: one per bounty, and the thread that ties them together. */
export function worldQuests(map: WorldMap): QuestDef[] {
  const n = lookups(map);
  const out: QuestDef[] = [];

  const home = map.spawnSite && map.reeves.find((r) => r.site === map.spawnSite);
  if (home) {
    const of = (kind: Outpost['kind']) => map.outposts.filter((o) => o.kind === kind);
    /** "Break the bandit camps (2 of 6)", pointing at the nearest one still standing. */
    const sweep = (game: Game, kind: Outpost['kind'], text: string): QuestStep => {
      const all = of(kind);
      const left = all.filter((o) => !outpostBeaten(game, o)).map((o) => n.site(o.site));
      const me = game.world.find('player')?.object3d.position ?? home;
      left.sort((a, b) => gap(a, me) - gap(b, me));
      return { text: `${text} (${all.length - left.length} of ${all.length})`, done: !left.length, at: left[0] && { x: left[0].x, z: left[0].z } };
    };
    out.push({
      id: VALLEY,
      title: 'Free the valley',
      summary: 'Bandits hold the woods and deserters the old fortresses. The reeves of the villages know where, and pay for every one that falls.',
      steps: (game) => {
        const talk = { text: `Talk to ${home.name} in ${n.site(home.site).name}`, done: game.state.hasFlag(MET_REEVE), at: { x: home.x, z: home.z } };
        if (!talk.done) return [talk];
        return [talk, sweep(game, 'camp', 'Break the bandit camps'), sweep(game, 'ruin', 'Bring down the fortress chiefs')];
      },
      turnIn: { name: home.name, at: { x: home.x, z: home.z } },
      reward: [{ item: 'gold', count: 500 }],
      onDone: (game) => game.state.setFlag(VALLEY_FREE),
    });
  }

  for (const b of map.bounties) {
    const reeve = n.reeve(b.from);
    const back = { name: `${reeve.name} in ${n.site(b.from).name}`, at: { x: reeve.x, z: reeve.z } };
    const reward = [{ item: 'gold', count: b.gold }];
    if (b.kind === 'camp' || b.kind === 'ruin') {
      const s = n.site(b.site);
      const o = n.outpost(b.site);
      out.push({
        id: b.id, title: title(b, n), reward, turnIn: back,
        summary: b.kind === 'camp' ? `Drive every bandit out of ${s.name}.` : `Deserters hold ${s.name}. Without their chief they'll scatter.`,
        steps: (game) => {
          const down = o.guards.filter((g) => game.state.hasFlag(killedFlag(g.id))).length;
          const done = outpostBeaten(game, o);
          return [{ text: b.kind === 'camp' ? `Clear ${s.name} (${down} of ${o.guards.length})` : `Bring down the chief at ${s.name}`, done, at: { x: s.x, z: s.z } }];
        },
      });
    } else if (b.kind === 'cache') {
      const c = n.cache(b.cache);
      out.push({
        id: b.id, title: title(b, n), reward, turnIn: back,
        summary: `An old strongbox, hidden ${CACHE_HINT[c.spot]}. Look for a little cairn of stones.`,
        steps: (game) => [{ text: `Find the strongbox ${CACHE_HINT[c.spot]}`, done: game.state.hasFlag(lootedFlag(c.id)), at: b.around }],
      });
    } else {
      const to = n.reeve(b.to);
      out.push({
        id: b.id, title: title(b, n), reward,
        summary: `${reeve.name} wants a parcel taken to ${to.name} in ${n.site(b.to).name}.`,
        steps: (game) => [{ text: `Take the parcel to ${to.name} in ${n.site(b.to).name}`, done: game.state.hasFlag(deliveredFlag(b.id)), at: { x: to.x, z: to.z } }],
      });
    }
  }
  return out;
}

/** What each reeve has to say. Written per world, so the names and places are real. */
export function reeveTrees(map: WorldMap): DialogueTree[] {
  const n = lookups(map);
  return map.reeves.map((r) => {
    const here = n.site(r.site);
    const st = map.settlements.find((s) => s.site === r.site)!;
    const nodes: Record<string, DialogueNode> = {};
    const choices: Choice[] = [];
    const given = map.bounties.filter((b) => b.from === r.site);
    const isHome = r.site === map.spawnSite;

    // Something for them first: news of a job done, a parcel.
    if (isHome) {
      choices.push({ text: 'The valley is free. All of it.', next: 'free', if: [{ if: 'quest', id: VALLEY, is: 'ready' }], do: [{ do: 'completeQuest', id: VALLEY }] });
      nodes.free = {
        text: `Every camp? Every fortress? ... I had a speech ready for this day and now I can't find a word of it. Take this. It's from all of us, every village on the map. And know there's a chair and a fire for you in any of them.`,
        next: 'more',
      };
    }
    for (const b of map.bounties) {
      if (b.kind !== 'parcel' || b.to !== r.site) continue;
      const node = `got-${b.id}`;
      choices.push({
        text: `I've a parcel for you from ${n.site(b.from).name}.`, next: node,
        if: [{ if: 'quest', id: b.id, is: 'active' }, { if: 'hasItem', item: 'parcel' }],
        do: [{ do: 'takeItem', item: 'parcel' }, { do: 'setFlag', flag: deliveredFlag(b.id) }],
      });
      nodes[node] = { text: `From ${n.reeve(b.from).name}? And it still has all its corners. That's worth paying for. Here, and thank you.`, next: 'more' };
    }
    given.forEach((b, i) => {
      const name = title(b, n);
      if (b.kind !== 'parcel') {
        choices.push({ text: `"${name}": it's done.`, next: `done-${b.id}`, if: [{ if: 'quest', id: b.id, is: 'ready' }] });
        nodes[`done-${b.id}`] = { text: doneText(b, n), do: [{ do: 'completeQuest', id: b.id }], next: 'more' };
      }
      // One job at a time, in order: the next is offered once the last has been taken on.
      const before = given.slice(0, i).map((p) => ({ if: 'quest', id: p.id, is: 'new', not: true }));
      choices.push({ text: i ? 'Is there other work going?' : 'Is there work going?', next: `offer-${b.id}`, if: [{ if: 'quest', id: b.id, is: 'new' }, ...before] });
      const take: Choice = { text: "I'll do it.", next: `took-${b.id}`, do: [{ do: 'startQuest', id: b.id }, ...(b.kind === 'parcel' ? [{ do: 'giveItem', item: 'parcel' }] : [])] };
      nodes[`offer-${b.id}`] = { text: offerText(b, n, here), choices: [take, { text: 'Not today.', next: 'more' }] };
      nodes[`took-${b.id}`] = { text: tookText(b), next: 'more' };
    });
    if (isHome) {
      choices.push({ text: "I'd need a weapon for that kind of work.", next: 'sword', if: [{ if: 'flag', flag: GIVEN_SWORD, not: true }, { if: 'hasItem', item: 'longsword', not: true }] });
      nodes.sword = {
        text: 'You would. This was over the door of the hall, and it has done no good there. Hold the right button to guard with it, and strike when they have swung.',
        do: [{ do: 'setFlag', flag: GIVEN_SWORD }, { do: 'giveItem', item: 'longsword' }, { do: 'giveItem', item: 'bandage', count: 2 }],
        next: 'more',
      };
    }
    choices.push({ text: 'Where can I trade, or sleep?', next: 'around' });
    nodes.around = { text: aroundText(map, st, here), next: 'more' };
    const stall = st.villagers.some((v) => v.role === 'merchant');
    if (!stall) choices.push({ text: 'Do you have anything to sell?', next: null, do: [{ do: 'openShop' }] });
    choices.push({ text: 'Good day to you.', next: null });

    const met = [{ do: 'setFlag', flag: MET_REEVE }];
    nodes.hello = {
      text: isHome
        ? `So you're awake. Welcome to ${here.name}. I speak for the place, for my sins. The roads aren't safe: bandits in the woods, deserters up in the old fortresses. If you've a mind to help, every reeve in the valley pays for it.`
        : `Welcome to ${here.name}. It's ${st.describe}, and I'm the one who has to answer for it. What brings you here?`,
      do: met, choices,
    };
    nodes.more = { text: 'Was there anything else?', do: met, choices };
    nodes.again = { text: 'Back again, and in one piece. Good. What is it?', do: met, choices };
    nodes.hero = { text: `There you are! The children of ${here.name} have started playing at being you. The ones who have to be bandits complain. What can I do for you?`, do: met, choices };
    const start: StartRule[] = [
      { if: [{ if: 'flag', flag: VALLEY_FREE }], node: 'hero' },
      { if: [{ if: 'visited', node: 'hello' }], node: 'again' },
      { node: 'hello' },
    ];
    return { id: reeveTree(r.site), speaker: r.name, start, nodes };
  });
}

function offerText(b: Bounty, n: Names, here: Site): string {
  switch (b.kind) {
    case 'camp': {
      const s = n.site(b.site);
      return `There's a gang camped at ${s.name}, to the ${direction(here, s)}. They've had two carts off us this month. There'll be one on the gate and one up on the lookout with a musket. See them all off and there's ${b.gold} gold in it.`;
    }
    case 'ruin': {
      const s = n.site(b.site);
      return `You'll have seen ${s.name}, up on the high ground to the ${direction(here, s)}. Deserters hold it now. Soldiers, once, so mind yourself. Bring down their chief and the rest will lose heart. ${b.gold} gold.`;
    }
    case 'cache': {
      const c = n.cache(b.cache);
      return `Here's an odd one. My grandmother swore there was a strongbox hidden ${CACHE_HINT[c.spot]}, off to the ${direction(here, c)}, with a little cairn beside it. What's inside is yours. I'd pay ${b.gold} gold just to know she wasn't making it up.`;
    }
    case 'parcel': {
      const s = n.site(b.to);
      return `I need this taken to ${n.reeve(b.to).name} over in ${s.name}. It's ${Math.round(gap(here, s) / 50) * 50} paces or so to the ${direction(here, s)}. Keep to the road and you'll be fine. ${b.gold} gold when it's in the right hands.`;
    }
  }
}

function tookText(b: Bounty): string {
  switch (b.kind) {
    case 'camp': return "Good. Don't go in the front if you can help it.";
    case 'ruin': return 'Then take bandages. More than you think.';
    case 'cache': return "I've marked roughly where she meant. She was never one for exact directions.";
    case 'parcel': return "Don't shake it.";
  }
}

function doneText(b: Bounty, n: Names): string {
  switch (b.kind) {
    case 'camp': return `Nobody left at ${n.site(b.site).name}? I'll sleep tonight. This is yours, every coin of it.`;
    case 'ruin': return `Their chief, dead? Then ${n.site(b.site).name} is only a ruin again, thank heaven. You've earned this.`;
    case 'cache': return "It was real! She'd have been unbearable about it. Here, as promised.";
    case 'parcel': return '';
  }
}

function aroundText(map: WorldMap, st: Settlement, here: Site): string {
  const stall = st.villagers.filter((v) => v.role === 'merchant').length;
  const town = map.sites.filter((s) => s.kind === 'town' && s !== here).sort((a, b) => gap(a, here) - gap(b, here))[0];
  const trade = stall > 1 ? "You'll find the stalls round the square: food, arms, powder, all sorts."
    : stall ? "There's a stall on the square. It isn't much."
    : "There's no stall here, but I keep a small store myself.";
  const best = stall > 1 || !town ? '' : ` For anything better, the market in ${town.name}, to the ${direction(here, town)}.`;
  return `${trade}${best} As for sleep, any bed you find empty is yours for the night. We don't turn people away.`;
}
