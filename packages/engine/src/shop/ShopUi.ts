import type { Game } from '../core/Game';
import type { System } from '../core/System';
import type { InventorySystem } from '../inventory/InventorySystem';
import { itemIcon } from '../inventory/icons';
import { Items, itemLabel } from '../inventory/catalog';
import { weaponSummary } from '../combat/describe';

export interface ShopStock {
  item: string;
  /** How many go in one sale (arrows by the ten). Default 1. */
  bundle?: number;
  /** Only this many sales, ever. Default: always more in the back. */
  limit?: number;
}

export interface ShopDef {
  /** Remembers what's sold out (`shop.<id>.<item>`). */
  id: string;
  title: string;
  stock: ShopStock[];
}

export interface ShopOptions {
  /** What one of each item costs. Items without a price can't be sold. */
  prices: Record<string, number>;
  currency: string;
  /** What a trader pays, as a share of the price. Default 0.4. */
  buyBack?: number;
}

/**
 * Trading: what the trader has on the left, what you could sell on the
 * right. Pauses the game while open, like the bag. Open it from a
 * conversation with an effect that calls `open`.
 */
export class ShopUi implements System {
  readonly name = 'shop';
  private game!: Game;
  private root: HTMLDivElement;
  private shop: ShopDef | null = null;
  private readonly buyBack: number;

  constructor(container: HTMLElement, private o: ShopOptions) {
    this.buyBack = o.buyBack ?? 0.4;
    this.root = document.createElement('div');
    this.root.className = 'inventory shop hidden';
    this.root.innerHTML = `
      <div class="inv-panel">
        <header><h2></h2><div class="inv-money"></div><button class="shop-close" aria-label="Close">×</button></header>
        <div class="shop-body">
          <section><h3>For sale</h3><div class="shop-list" data-side="buy"></div></section>
          <section><h3>Your things</h3><div class="shop-list" data-side="sell"></div></section>
        </div>
        <footer>E or Tab to leave</footer>
      </div>`;
    container.appendChild(this.root);
    this.root.querySelector('.shop-close')!.addEventListener('click', () => this.close(true));
  }

  init(game: Game): void {
    this.game = game;
    window.addEventListener('keydown', this.onKey, true);
    game.events.on('input:pointerlock', ({ locked }) => {
      if (!locked && this.shop) this.close(false);
    });
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey, true);
  }

  get isOpen(): boolean {
    return this.shop !== null;
  }

  open(shop: ShopDef): boolean {
    const g = this.game;
    if (this.shop || !g.input.locked || g.paused) return false;
    this.shop = shop;
    g.paused = true;
    g.input.gameplayBlocked = true;
    g.input.openMenu();
    this.root.classList.remove('hidden');
    this.render();
    return true;
  }

  close(resume: boolean): void {
    if (!this.shop) return;
    const g = this.game;
    this.shop = null;
    g.paused = false;
    g.input.gameplayBlocked = false;
    g.input.closeMenu(g.renderer.webgl.domElement, resume);
    this.root.classList.add('hidden');
  }

  private gold(): number {
    return this.game.state.itemCount(this.o.currency);
  }

  private soldKey(item: string): string {
    return `shop.${this.shop!.id}.${item}`;
  }

  priceOf(s: ShopStock): number {
    return (this.o.prices[s.item] ?? 1) * (s.bundle ?? 1);
  }

  offer(item: string): number {
    const p = this.o.prices[item];
    return p ? Math.max(1, Math.floor(p * this.buyBack)) : 0;
  }

  buy(s: ShopStock): boolean {
    const st = this.game.state;
    const price = this.priceOf(s);
    if (!this.shop || this.gold() < price || this.soldOut(s)) return false;
    st.removeItem(this.o.currency, price);
    st.addItem(s.item, s.bundle ?? 1);
    if (s.limit !== undefined) st.addVar(this.soldKey(s.item), 1);
    this.render();
    return true;
  }

  sell(item: string, uid?: string): boolean {
    const st = this.game.state;
    const price = this.offer(item);
    if (!this.shop || !price || st.itemCount(item) < 1) return false;
    if (uid) st.removeInstance(uid);
    else st.removeItem(item, 1);
    st.addItem(this.o.currency, price);
    this.render();
    return true;
  }

  private soldOut(s: ShopStock): boolean {
    return s.limit !== undefined && Number(this.game.state.getVar(this.soldKey(s.item)) ?? 0) >= s.limit;
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.shop || !['Escape', 'KeyE', 'Tab', 'KeyI'].includes(e.code)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) this.close(e.code !== 'Escape');
  };

  private render(): void {
    const shop = this.shop;
    if (!shop) return;
    this.root.querySelector('h2')!.textContent = shop.title;
    const money = this.root.querySelector('.inv-money')!;
    const purse = document.createElement('span');
    purse.append(icon(this.o.currency), itemLabel(this.o.currency, this.gold()));
    money.replaceChildren(purse);

    const buy = shop.stock.map((s) => {
      const price = this.priceOf(s);
      const out = this.soldOut(s);
      return this.row(s.item, itemLabel(s.item, s.bundle ?? 1), out ? 'Sold out' : `Buy ${price}`, !out && this.gold() >= price, () => this.buy(s));
    });
    this.root.querySelector('[data-side=buy]')!.replaceChildren(...buy);

    const inv = this.game.getSystem<InventorySystem>('inventory')!;
    const mine = new Map<string, { item: string; count: number; uid?: string }>();
    for (const s of inv.slots()) {
      if (s.def.category === 'quest' || !this.offer(s.item)) continue;
      const m = mine.get(s.key);
      if (m) m.count += s.count;
      else mine.set(s.key, { item: s.item, count: s.count, uid: s.uid });
    }
    const sell = [...mine.values()].map((m) => this.row(m.item, itemLabel(m.item, m.count), `Sell ${this.offer(m.item)}`, true, () => this.sell(m.item, m.uid)));
    if (!sell.length) {
      const p = document.createElement('p');
      p.className = 'inv-empty';
      p.textContent = 'Nothing here they would want.';
      sell.push(p as unknown as HTMLDivElement);
    }
    this.root.querySelector('[data-side=sell]')!.replaceChildren(...sell);
  }

  private row(item: string, label: string, action: string, can: boolean, onClick: () => void): HTMLDivElement {
    const def = Items[item];
    const el = document.createElement('div');
    el.className = 'shop-row';
    const text = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = label;
    const about = document.createElement('small');
    about.textContent = def.description + (def.weapon ? weaponSummary(def).split('\n')[0] : '');
    text.append(name, about);
    const b = document.createElement('button');
    b.textContent = action;
    b.disabled = !can;
    b.addEventListener('click', onClick);
    el.append(icon(item), text, b);
    return el;
  }
}

function icon(item: string): HTMLImageElement {
  const img = document.createElement('img');
  img.src = itemIcon(item);
  img.alt = '';
  return img;
}
