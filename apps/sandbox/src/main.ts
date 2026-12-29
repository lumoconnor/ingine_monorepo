import '@ingine/engine/ui/styles.css';
import { Game } from '@ingine/engine/core/Game';
import { Hud } from '@ingine/engine/ui/Hud';
import { TouchControls } from '@ingine/engine/input/TouchControls';
import { PlaygroundLevel } from './levels/PlaygroundLevel';
import { PlayerController } from '@ingine/engine/gameplay/player/PlayerController';
import { DialogueSystem } from '@ingine/engine/dialogue/DialogueSystem';
import { DialogueUi } from '@ingine/engine/ui/DialogueUi';
import { registerContent, dialogueTrees } from './content';
import { InventorySystem } from '@ingine/engine/inventory/InventorySystem';
import { InventoryUi } from '@ingine/engine/ui/InventoryUi';
import { SaveSystem } from '@ingine/engine/core/SaveSystem';
import { CombatSystem } from '@ingine/engine/combat/CombatSystem';
import '@ingine/engine/combat/projectiles';
import { CombatFx } from '@ingine/engine/combat/feel/CombatFx';
import { CombatAudio } from '@ingine/engine/combat/feel/CombatAudio';
import '@ingine/engine/combat/blocking';
import '@ingine/engine/combat/Armour';
import '@ingine/engine/inventory/models';
import '@ingine/engine/world/propModels';
import { loadModelAssets } from '@ingine/engine/render/models/ModelRegistry';
import { GamepadInput, PadIndex, defaultPadHelp } from '@ingine/engine/input/GamepadInput';
import { AudioSystem } from '@ingine/engine/audio/AudioSystem';
import { Footsteps } from '@ingine/engine/audio/Footsteps';
import { QuestSystem } from '@ingine/engine/quests/QuestSystem';
import { ShopUi } from '@ingine/engine/shop/ShopUi';
import { PRICES } from './levels/world/shops';
import type { Level } from '@ingine/engine/world/Level';
import { WorldLevel, DEFAULT_WORLD_SEED } from './levels/world/WorldLevel';

/**
 * `?level=world` opens the procedurally generated world (`&seed=N` picks
 * another one), `?level=playground` the movement playground. With no
 * `level`, VITE_DEFAULT_LEVEL decides (the GitHub Pages build opens the world).
 */
function pickLevel(): { level: Level; saveKey?: string } {
  const params = new URLSearchParams(location.search);
  if ((params.get('level') ?? import.meta.env.VITE_DEFAULT_LEVEL) === 'world') {
    const raw = parseInt(params.get('seed') ?? '', 10);
    const seed = Number.isFinite(raw) ? raw >>> 0 : DEFAULT_WORLD_SEED;
    document.title = `The Valley (world ${seed})`;
    // Each world keeps its own save so positions never carry across worlds. The version goes up
    // when the same seed builds a different world (v2: the 1 km resize and starting in a village;
    // v3: weathered hills, smoother rivers).
    return { level: new WorldLevel(seed), saveKey: `ingine.world.v4.${seed}` };
  }
  return { level: new PlaygroundLevel() };
}

const WORLD_CONTROLS: [string, string][] = [
  ['Mouse · W A S D', 'Look and move'],
  ['Shift · Space · Ctrl or C', 'Sprint, jump, crouch'],
  ['E', 'Talk, open, pick up, climb on'],
  ['Left click', 'Strike or shoot. Hold for a heavy blow, or to draw a bow'],
  ['Right click', 'Guard or aim'],
  ['1 to 4 · R · T', 'Draw a weapon, reload, switch arrows'],
  ['M', 'Map, quests and travel'],
  ['Tab', 'Bag'],
  ['L', 'Lantern'],
  ['F5 · F9', 'Save, load (it also saves by itself)'],
  ['F · Backspace', 'Fullscreen, back to the start if stuck'],
  ['Esc', 'Pause'],
];

async function main(): Promise<void> {
  registerContent();
  const container = document.getElementById('app')!;
  const game = new Game(container);
  const { level, saveKey } = pickLevel();
  game.addSystem(new CombatSystem());
  game.addSystem(new CombatFx());
  game.addSystem(new CombatAudio());
  const world = level instanceof WorldLevel;
  game.addSystem(new Hud(container, world ? { title: 'The Valley', debug: false, controls: WORLD_CONTROLS } : {}));
  const touch = game.addSystem(new TouchControls(container));
  if (world) {
    touch.addButton({ label: 'Map', key: 'KeyM' });
    touch.addButton({ label: 'Lamp', key: 'KeyL' });
  }
  // PS5 / Xbox controllers.
  game.addSystem(
    new GamepadInput({
      buttons: { [PadIndex.left]: { key: 'KeyM' }, [PadIndex.right]: { key: 'KeyL' } },
      help: [...defaultPadHelp, ['D-pad ←', 'Map and quests'], ['D-pad →', 'Lantern']],
    }),
  );
  game.addSystem(new DialogueSystem(dialogueTrees));
  game.addSystem(new DialogueUi(container));
  game.addSystem(new InventorySystem());
  game.addSystem(new InventoryUi(container));
  if (world) {
    game.addSystem(new QuestSystem());
    game.addSystem(new ShopUi(container, { prices: PRICES, currency: 'gold' }));
    game.addSystem(new AudioSystem('ingine.world.audio'));
    game.addSystem(new Footsteps());
  }
  game.addSystem(new SaveSystem({ key: saveKey }));

  await game.init();
  // Real art listed in content/models.json replaces the greybox (nothing listed yet).
  await loadModelAssets();
  await game.loadLevel(level);
  game.start();

  // Handy for live-tuning from the dev console, e.g.
  //   player.cfg.jumpHeight = 2; player.cfg.sprintSpeed = 10
  Object.assign(window, {
    game,
    player: game.world.find('player')?.get(PlayerController),
    dialogue: game.getSystem('dialogue'),
    inventory: game.getSystem('inventory'),
    saves: game.getSystem('save'),
    combat: game.getSystem('combat'),
    quests: game.getSystem('quests'),
    shop: game.getSystem('shop'),
    audio: game.getSystem('audio'),
    worldgen: level instanceof WorldLevel ? level : undefined,
  });
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML(
    'beforeend',
    `<pre style="position:fixed;inset:20px;color:#f88;white-space:pre-wrap">${String(err?.stack ?? err)}</pre>`,
  );
});
