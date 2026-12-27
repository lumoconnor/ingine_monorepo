import type { Game } from '@ingine/engine/core/Game';
import { registerEffect } from '@ingine/engine/dialogue/registry';
import type { DialogueSystem } from '@ingine/engine/dialogue/DialogueSystem';
import type { ShopDef, ShopStock, ShopUi } from '@ingine/engine/shop/ShopUi';
import type { WorldMap } from './WorldGen';

/** What things are worth, in gold. */
export const PRICES: Record<string, number> = {
  apple: 2, cider: 4, bandage: 6, healing_draught: 25,
  arrows: 1, fire_arrows: 4, musket_cartridges: 3, pistol_rounds: 3, grenade: 30,
  leather_cap: 25, steel_helm: 90, mail_hauberk: 220, ballistic_vest: 300,
  longsword: 90, longbow: 80, musket: 160, pistol: 200,
};

const PROVISIONS: ShopStock[] = [{ item: 'apple' }, { item: 'cider' }, { item: 'bandage' }, { item: 'healing_draught' }];
const ARMS: ShopStock[] = [
  { item: 'longsword', limit: 1 }, { item: 'longbow', limit: 1 }, { item: 'arrows', bundle: 10 }, { item: 'fire_arrows', bundle: 5 },
  { item: 'leather_cap', limit: 1 }, { item: 'steel_helm', limit: 1 }, { item: 'mail_hauberk', limit: 1 },
];
const POWDER: ShopStock[] = [
  { item: 'musket', limit: 1 }, { item: 'musket_cartridges', bundle: 6 }, { item: 'pistol', limit: 1 }, { item: 'pistol_rounds', bundle: 8 }, { item: 'grenade', limit: 4 },
];
const SMALL: ShopStock[] = [...PROVISIONS, { item: 'arrows', bundle: 10 }, { item: 'longbow', limit: 1 }, { item: 'leather_cap', limit: 1 }];

const shops = new WeakMap<Game, Map<string, ShopDef>>();

/** Who sells what: a town's stalls each keep to a trade, a village's sells a bit of everything. */
export function stockShops(game: Game, map: WorldMap): void {
  const all = new Map<string, ShopDef>();
  for (const st of map.settlements) {
    const stalls = st.villagers.filter((v) => v.role === 'merchant');
    const kinds: [string, ShopStock[]][] = stalls.length > 1
      ? [['provisions', PROVISIONS], ['arms and armour', ARMS], ['powder and shot', POWDER], ['provisions', PROVISIONS]]
      : [['goods', SMALL]];
    const sellers = stalls.length ? stalls : st.villagers.filter((v) => v.role === 'reeve');
    sellers.forEach((v, i) => {
      const [what, stock] = kinds[i % kinds.length];
      all.set(`npc:${v.id}`, { id: v.id, title: `${v.name}'s ${what}`, stock });
    });
  }
  shops.set(game, all);
}

export function shopOf(game: Game, npc: string): ShopDef | undefined {
  return shops.get(game)?.get(npc);
}

/** `{ "do": "openShop" }`: ends the conversation and trades with whoever you were talking to. */
registerEffect('openShop', {
  params: {},
  run: ({ game, npc }) => {
    const shop = npc && shopOf(game, npc.name);
    game.getSystem<DialogueSystem>('dialogue')?.end();
    if (shop) game.getSystem<ShopUi>('shop')?.open(shop);
  },
});
