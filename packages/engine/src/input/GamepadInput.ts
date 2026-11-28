import type { Game } from '../core/Game';
import type { System } from '../core/System';
import type { FrameTime } from '../core/Time';
import type { Action } from '../config/bindings';

/**
 * What one controller button does:
 * - `key`: acts as this keyboard key (a KeyboardEvent.code), so menus and
 *   game code that listen for raw keys (dialogue replies, a game's own keys)
 *   work too.
 * - `action`: holds this engine action directly (for things bound to the
 *   mouse, like attack).
 * - `ui: 'pause'`: pause while playing; on the start or pause screen, play.
 */
export type PadButton = { key: string } | { action: Action } | { ui: 'pause' };

/**
 * Standard-mapping button indices (Gamepad API "standard" layout). PlayStation
 * names first: Cross/A = 0, Circle/B = 1, Square/X = 2, Triangle/Y = 3.
 */
export const PadIndex = {
  cross: 0,
  circle: 1,
  square: 2,
  triangle: 3,
  l1: 4,
  r1: 5,
  l2: 6,
  r2: 7,
  create: 8,
  options: 9,
  l3: 10,
  r3: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
} as const;

/** The default layout: a first-person game on a PlayStation or Xbox pad. */
export const defaultPadButtons: Record<number, PadButton> = {
  [PadIndex.cross]: { key: 'Space' },
  [PadIndex.circle]: { key: 'KeyC' },
  [PadIndex.square]: { key: 'KeyE' },
  [PadIndex.triangle]: { key: 'KeyR' },
  [PadIndex.l1]: { key: 'KeyT' },
  [PadIndex.r1]: { key: 'KeyE' },
  [PadIndex.l2]: { action: 'altAttack' },
  [PadIndex.r2]: { action: 'attack' },
  [PadIndex.create]: { key: 'Tab' },
  [PadIndex.options]: { ui: 'pause' },
  // L3 is sprint, handled separately (it latches until you let the stick go).
  [PadIndex.up]: { key: 'KeyW' },
  [PadIndex.down]: { key: 'KeyS' },
};

export interface GamepadOptions {
  /** Replace or add buttons on top of `defaultPadButtons`. */
  buttons?: Record<number, PadButton | null>;
  /** Fastest turn with the right stick fully over, radians per second. */
  lookSpeed?: number;
  /** Stick deadzone (0..1). */
  deadzone?: number;
  /** Rows for the start screen's controller table (shown once a controller is used). */
  help?: [string, string][];
}

export const defaultPadHelp: [string, string][] = [
  ['Left stick', 'Move (click it to sprint)'],
  ['Right stick', 'Look'],
  ['✕', 'Jump'],
  ['○', 'Crouch'],
  ['□ / R1', 'Use, pick up, talk'],
  ['R2', 'Attack (hold for a heavy blow)'],
  ['L2', 'Guard or aim'],
  ['Create', 'Bag'],
  ['Options', 'Pause / resume'],
];

const CSS = `
.controls.pad-help { display: none; }
body.pad-seen .controls.pad-help { display: table !important; }
body.pad-seen .controls:not(.pad-help) { display: none !important; }
body.pad-active .touch-layer { display: none !important; }
`;

/**
 * Game controllers (PS5 DualSense, Xbox, Switch Pro...) through the browser's
 * Gamepad API, including Safari on iPad. Polled once per rendered frame and
 * fed into InputManager: left stick moves, right stick looks, buttons act as
 * keys or actions (see `defaultPadButtons`).
 *
 * While a controller is in use, `body.pad-active` is set (touch controls hide);
 * touching the screen clears it again. `body.pad-seen` stays once a controller
 * has been used, so start screens can show controller help.
 */
export class GamepadInput implements System {
  readonly name = 'gamepad';
  private game!: Game;
  private buttons: Record<number, PadButton>;
  private lookSpeed: number;
  private deadzone: number;
  private prev: boolean[] = [];
  /** Keys this pad is holding down (so they can be let go of on disconnect). */
  private heldKeys = new Map<number, string>();
  private heldActions = new Map<number, Action>();
  private sprintLatched = false;
  private active = false;
  private announced = false;
  private help: [string, string][];

  constructor(opts: GamepadOptions = {}) {
    this.buttons = { ...defaultPadButtons };
    for (const [i, b] of Object.entries(opts.buttons ?? {})) {
      if (b) this.buttons[Number(i)] = b;
      else delete this.buttons[Number(i)];
    }
    this.lookSpeed = opts.lookSpeed ?? 3.2;
    this.deadzone = opts.deadzone ?? 0.15;
    this.help = opts.help ?? defaultPadHelp;
  }

  /** True while a controller has been the last thing used. */
  get inUse(): boolean {
    return this.active;
  }

  init(game: Game): void {
    this.game = game;
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    window.addEventListener('gamepadconnected', this.onConnect);
    window.addEventListener('gamepaddisconnected', this.onDisconnect);
    window.addEventListener('blur', this.releaseAll);
    // Touching the screen hands control back to the on-screen buttons.
    window.addEventListener('pointerdown', (e) => e.pointerType !== 'mouse' && this.setActive(false), { capture: true, passive: true });
    game.events.on('input:pointerlock', ({ locked }) => !locked && this.releaseAll());
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    this.addHelp();
  }

  /** A controller table on the start screen, next to the keyboard (or touch) one. */
  private addHelp(): void {
    const panel = document.querySelector('.overlay .panel');
    if (!panel || panel.querySelector('.pad-help')) return;
    const table = document.createElement('table');
    table.className = 'controls pad-help';
    for (const [k, v] of this.help) {
      const tr = table.insertRow();
      tr.insertCell().textContent = k;
      tr.insertCell().textContent = v;
    }
    panel.appendChild(table);
  }

  dispose(): void {
    window.removeEventListener('gamepadconnected', this.onConnect);
    window.removeEventListener('gamepaddisconnected', this.onDisconnect);
    window.removeEventListener('blur', this.releaseAll);
    this.releaseAll();
  }

  update(time: FrameTime): void {
    const pad = this.pad();
    if (!pad) return;
    const input = this.game.input;
    const dt = Math.min(time.delta, 0.1);
    const down = pad.buttons.map((b, i) => b.pressed || ((i === PadIndex.l2 || i === PadIndex.r2) && b.value > 0.3));

    const [lx, ly] = this.stick(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
    const [rx, ry] = this.stick(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
    const anyButton = down.some((d, i) => d !== !!this.prev[i]);
    if (anyButton || lx || ly || rx || ry) this.setActive(true);

    const playing = input.locked && !input.menuOpen;
    input.setPadStick(playing ? lx : 0, playing ? -ly : 0);
    if (playing && (rx || ry)) {
      // Squared response: fine aim near the centre, fast turns at the edge.
      const curve = (v: number) => Math.sign(v) * v * v;
      input.addTouchLook(curve(rx) * this.lookSpeed * dt, curve(ry) * this.lookSpeed * 0.7 * dt);
    }

    // Sprint: click the left stick; it stays on until you let the stick go.
    if (down[PadIndex.l3] && !this.prev[PadIndex.l3]) this.sprintLatched = !this.sprintLatched;
    if (!lx && !ly) this.sprintLatched = false;
    if (this.sprintLatched && playing) {
      if (!this.heldActions.has(-1)) {
        this.heldActions.set(-1, 'sprint');
        input.virtualDown('sprint');
      }
    } else if (this.heldActions.has(-1)) {
      this.heldActions.delete(-1);
      input.virtualUp('sprint');
    }

    for (let i = 0; i < down.length; i++) {
      const was = !!this.prev[i];
      if (down[i] === was) continue;
      const b = this.buttons[i];
      if (b) (down[i] ? this.press(i, b) : this.release(i));
    }
    this.prev = down;
  }

  private press(i: number, b: PadButton): void {
    const input = this.game.input;
    if ('ui' in b) {
      if (input.locked && !input.menuOpen) input.pause();
      else this.clickPlay();
      return;
    }
    // On the start / pause screen, Cross plays too.
    if (i === PadIndex.cross && !input.locked && this.clickPlay()) return;
    if ('key' in b) {
      this.heldKeys.set(i, b.key);
      this.sendKey('keydown', b.key);
    } else {
      this.heldActions.set(i, b.action);
      input.virtualDown(b.action);
    }
  }

  private release(i: number): void {
    const key = this.heldKeys.get(i);
    if (key) {
      this.heldKeys.delete(i);
      this.sendKey('keyup', key);
    }
    const action = this.heldActions.get(i);
    if (action) {
      this.heldActions.delete(i);
      this.game.input.virtualUp(action);
    }
  }

  private releaseAll = (): void => {
    for (const i of [...this.heldKeys.keys(), ...this.heldActions.keys()]) this.release(i);
    this.sprintLatched = false;
    this.game?.input.setPadStick(0, 0);
  };

  /** Press the start / resume button if it's showing (and nothing like a lobby is on top). */
  private clickPlay(): boolean {
    if (document.querySelector('.mp-lobby')) return false;
    const play = document.querySelector<HTMLButtonElement>('.overlay:not(.hidden) .play');
    if (!play || play.disabled || play.offsetParent === null) return false;
    play.click();
    return true;
  }

  private sendKey(type: 'keydown' | 'keyup', code: string): void {
    const key = code === 'Space' ? ' ' : code.replace(/^(Key|Digit)/, '').toLowerCase();
    window.dispatchEvent(new KeyboardEvent(type, { code, key, bubbles: true }));
  }

  /** Radial deadzone, rescaled so just past the deadzone is just above zero. */
  private stick(x: number, y: number): [number, number] {
    const m = Math.hypot(x, y);
    if (m < this.deadzone) return [0, 0];
    const k = Math.min(1, (m - this.deadzone) / (1 - this.deadzone)) / m;
    return [x * k, y * k];
  }

  /** The first connected controller (iPad and most desktops report the "standard" layout). */
  private pad(): Gamepad | null {
    const pads = navigator.getGamepads?.() ?? [];
    let best: Gamepad | null = null;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') return p;
      best ??= p;
    }
    return best;
  }

  private setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    document.body.classList.toggle('pad-active', on);
    if (on) document.body.classList.add('pad-seen');
  }

  private onConnect = (e: GamepadEvent): void => {
    document.body.classList.add('pad-seen');
    if (this.announced) return;
    this.announced = true;
    const name = /dualsense|playstation|054c/i.test(e.gamepad.id) ? 'PlayStation controller' : /xbox|045e/i.test(e.gamepad.id) ? 'Xbox controller' : 'Controller';
    this.game.events.emit('notify', { text: `${name} connected` });
  };

  private onDisconnect = (): void => {
    this.releaseAll();
    this.prev = [];
    if (!this.pad()) this.setActive(false);
  };
}
