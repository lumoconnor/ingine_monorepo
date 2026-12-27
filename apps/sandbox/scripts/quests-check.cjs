// Life in the procedural world. Start `npm run dev` first, then: node scripts/quests-check.cjs
// (or `npm run check -- quests`). Covers: reeves and the work they offer, a parcel, a camp and
// the whole valley played through, trading, sleeping, finding places and travelling to them,
// day and night, lamps, the things far away that aren't drawn, and saving all of it.
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  page.on('pageerror', (e) => console.log('FAIL  page error: ' + e.message));
  const base = (process.env.URL || 'http://localhost:5173/').replace(/\/?$/, '/');
  const url = base + '?level=world' + (process.env.SEED ? '&seed=' + process.env.SEED : '');
  const ready = () => page.waitForFunction(() => window.game && window.game.world.find('player') && window.worldgen, null, { timeout: 60000 });
  await page.goto(url);
  await ready();
  await page.click('.play');
  const out = await page.evaluate(async () => {
    game.stop();
    const r = [];
    const check = (label, ok, extra = '') => r.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);
    const map = worldgen.map;
    const player_ = game.world.find('player');
    const comp = (e, n) => e.getAll().find((c) => c.constructor.name === n);
    const V = player_.object3d.position.constructor;
    const hud = comp(game.world.find('world-minder'), 'WorldHud');
    const mapUi = comp(game.world.find('world-minder'), 'WorldMapUi');
    const sky = comp(game.world.find('sky'), 'DayNight');
    let t = 0;
    /** One drawn frame's worth of game, without drawing it. */
    const tick = (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { t += dt; if (!game.paused) { game.fixedStep(1 / 60); game.world.update({ delta: dt, elapsed: t, alpha: 1 }); } quests.update(); } };
    const wait = (ms) => new Promise((f) => setTimeout(f, ms));
    const stand = (x, z, yaw = 0) => { player.placeAt(new V(x, map.heightAt(x, z) + 0.05, z), yaw, 0); tick(3); };
    const site = (id) => map.sites.find((s) => s.id === id);
    const gold = () => game.state.itemCount('gold');
    let line = null;
    game.events.on('dialogue:line', (l) => (line = l));
    /** Talk to an NPC through their own Interactable. */
    const talkTo = (villager) => {
      const e = game.world.find('npc:' + villager);
      const v = map.settlements.flatMap((s) => s.villagers).find((q) => q.id === villager);
      stand(v.x + Math.sin(v.facing) * 1.8, v.z + Math.cos(v.facing) * 1.8, v.facing);
      comp(e, 'Interactable').interact(player_);
      return dialogue.isActive;
    };
    const say = (re) => { const i = line.choices.findIndex((c) => re.test(c.text)); if (i < 0) return false; dialogue.choose(i); return true; };
    const reeveOf = (s) => map.reeves.find((q) => q.site === s);

    // 1. Reeves
    const { standingRoom } = await import('/src/levels/world/WorldGen.ts');
    const room = map.reeves.map((q) => standingRoom({ ...map, water: map.water, spawn: map.spawn }, { ...map.settlements.find((s) => s.site === q.site), villagers: [] })(q.x, q.z));
    check('every settlement has a reeve, standing in the open', map.reeves.length === map.settlements.length && Math.min(...room) > 0.5, `reeves=${map.reeves.length} tightest=${Math.min(...room).toFixed(1)}m`);
    const beds = game.world.findByTag('bed').length;
    const kinds = {};
    for (const b of map.bounties) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1;
    const outposts = map.outposts.length;
    check('every camp and fortress is somebody\'s trouble', (kinds.camp ?? 0) + (kinds.ruin ?? 0) === outposts && map.reeves.every((q) => map.bounties.some((b) => b.from === q.site)), JSON.stringify(kinds));
    check('you begin with somewhere to go', quests.active().length === 1 && quests.tracked?.id === 'valley' && !!quests.todo(quests.tracked)[0].at, quests.todo(quests.tracked)[0].text);

    // 2. A parcel
    const p = map.bounties.find((b) => b.kind === 'parcel');
    talkTo(reeveOf(map.spawnSite).villager);
    check('the reeve gives you a sword if you ask', say(/weapon/) && game.state.itemCount('longsword') === 1 && say(/Continue/) && !line.choices.some((c) => /weapon/.test(c.text)));
    say(/work/); say(/do it/); say(/Continue/); dialogue.end();
    check('taking a parcel starts the quest', quests.state(p.id) === 'active' && game.state.itemCount('parcel') === 1 && quests.tracked.id === p.id);
    talkTo(reeveOf(p.to).villager);
    const before = gold();
    const handed = say(/parcel/);
    tick(2);
    dialogue.end();
    check('handing it over finishes it and pays', handed && quests.state(p.id) === 'done' && gold() - before === p.gold && game.state.itemCount('parcel') === 0, `+${gold() - before} gold`);

    // 3. A camp: nothing until it's empty, then back for the money
    const c = map.bounties.find((b) => b.kind === 'camp');
    talkTo(reeveOf(c.from).villager);
    for (let i = 0; i < 6 && quests.state(c.id) === 'new'; i++) { if (!say(/work/)) break; say(/do it/); say(/Continue/); }
    dialogue.end();
    const kill = (id) => comp(game.world.find(id), 'Damageable').applyHit({ attacker: player_, packets: [{ type: 'pierce', amount: 9999 }], zone: null, source: 'check' });
    const guards = map.outposts.find((o) => o.site === c.site).guards;
    guards.slice(1).forEach((g) => kill(g.id));
    tick(2);
    const early = quests.state(c.id);
    kill(guards[0].id);
    tick(2);
    check('a camp counts when the last bandit falls', early === 'active' && quests.state(c.id) === 'ready', `${early} -> ${quests.state(c.id)}`);
    const b4 = gold();
    talkTo(reeveOf(c.from).villager);
    say(/it's done/);
    dialogue.end();
    check('the reeve pays for it', quests.state(c.id) === 'done' && gold() - b4 === c.gold, `+${gold() - b4} gold`);

    // 4. Trading
    const arms = map.settlements.flatMap((s) => s.villagers).filter((v) => v.role === 'merchant')[1];
    game.state.addItem('gold', 300);
    talkTo(arms.id);
    say(/what you have/);
    const open = shop.isOpen && game.paused && !dialogue.isActive;
    const g0 = gold();
    const bow = shop.shop.stock.find((s) => s.item === 'longbow');
    const bought = shop.buy(bow), again = shop.buy(bow);
    const g1 = gold();
    const sold = shop.sell('longbow', game.state.instancesOf('longbow')[0]?.uid);
    check('you can buy (what there is one of, once) and sell for less', open && bought && !again && g0 - g1 === shop.priceOf(bow) && sold && gold() > g1 && gold() < g0 && game.state.itemCount('longbow') === 0, `${g0} -> ${g1} -> ${gold()}`);
    shop.close(true);
    game.state.removeItem('gold', 9999);
    talkTo(arms.id); say(/what you have/);
    check('no gold, no sale', !shop.buy(shop.shop.stock[2]) && !game.paused === false);
    shop.close(true);
    check('leaving the shop hands back the controls', !game.paused && !game.input.gameplayBlocked && game.input.locked);

    // 5. Sleeping
    const bed = game.world.findByTag('bed')[0];
    const hp = comp(player_, 'Damageable');
    sky.hour = 22; const day = sky.day;
    hp.applyHit({ attacker: null, packets: [{ type: 'blunt', amount: 40 }], zone: null, source: 'check' });
    stand(map.spawn.x, map.spawn.z);
    comp(bed, 'Interactable').interact(player_);
    await wait(1500);
    check('sleep: morning, and mended', beds > 10 && Math.abs(sky.hour - 7) < 0.1 && sky.day === day + 1 && hp.health === hp.maxHealth && !game.input.gameplayBlocked, `beds=${beds} ${sky.clock}`);

    // 6. Day and night
    const R = game.renderer;
    const at = (h) => { sky.hour = h; sky.update({ delta: 0, elapsed: 0, alpha: 0 }); return { sun: R.sun.intensity, y: R.sunOffset.y, night: sky.night, fill: R.hemi.intensity }; };
    const noon = at(12), dusk = at(18), night = at(0);
    check('bright noons, moonlit nights you can still see in', noon.sun > 2 && noon.night === 0 && night.night === 1 && night.sun > 0.5 && night.fill > 0.8 && dusk.sun < noon.sun && [noon, dusk, night].every((q) => q.y > 10), `sun ${noon.sun.toFixed(1)} / ${dusk.sun.toFixed(1)} / ${night.sun.toFixed(1)}`);
    let lights = 0;
    R.scene.traverse((o) => { if (o.isPointLight) lights++; });
    stand(map.spawn.x, map.spawn.z);
    const pool = comp(game.world.find('world-minder'), 'LightPool');
    sky.hour = 0;
    tick(90);
    const lit = pool.lit;
    game.events.emit('input:pressed', { action: 'lantern' });
    tick(30);
    let lights2 = 0;
    R.scene.traverse((o) => { if (o.isPointLight) lights2++; });
    const lantern = comp(game.world.find('world-minder'), 'Lantern');
    check('village lamps are lit at night, always the same few lights', lit >= 2 && lights === lights2 && lights <= 12 && lantern.on && lantern.light.intensity > 3, `lit=${lit} lights=${lights}`);
    sky.hour = 10;

    // 7. Grass, and what isn't drawn
    const meadow = comp(game.world.find('grass'), 'Grass');
    R.camera.position.set(map.spawn.x, map.spawn.y + 1.6, map.spawn.z);
    const cull = comp(game.world.find('world-minder'), 'DistanceCull');
    tick(60);
    const near = game.world.findByTag('npc').filter((e) => e.object3d.position.distanceTo(player_.object3d.position) < 60);
    check('grass grows round you', meadow.clumps > 5000, `clumps=${meadow.clumps}`);
    check('small things far off are left out, near ones never', cull.hidden > 200 && near.length > 0 && near.every((e) => e.object3d.visible), `hidden=${cull.hidden}`);

    // 8. Finding places, and going back to them
    const lost = map.settlements.map((s) => site(s.site)).find((s) => !hud.found(s.id));
    const refused = mapUi.travel(lost);
    stand(lost.x + lost.radius, lost.z);
    tick(40);
    const found = hud.found(lost.id);
    stand(map.spawn.x, map.spawn.z);
    tick(5);
    const h0 = sky.hour;
    const went = mapUi.travel(lost);
    await wait(1500);
    tick(5);
    const off = Math.hypot(player.feetPosition.x - lost.x, player.feetPosition.z - lost.z);
    check('you can travel to a village once you have found it', !refused && found && went && off < lost.radius && sky.hour > h0, `${lost.name} off=${off.toFixed(1)}m, ${(sky.hour - h0).toFixed(1)} h later`);

    // 9. The whole valley
    for (const o of map.outposts) for (const g of o.guards) if (!game.state.hasFlag('killed.' + g.id)) kill(g.id);
    tick(5);
    const done1 = quests.state('valley');
    talkTo(reeveOf(map.spawnSite).villager);
    say(/valley is free/);
    dialogue.end();
    talkTo(map.settlements[0].villagers.find((v) => v.dialogue === 'villager-a')?.id ?? map.settlements[0].villagers.find((v) => v.dialogue.startsWith('villager')).id);
    check('free the valley and everybody knows', done1 === 'ready' && quests.state('valley') === 'done' && gold() >= 500 && game.state.hasFlag('world.valley-free') && !/Morning\.|miles away/.test(line.text), `"${line.text}"`);
    dialogue.end();

    check('it can be heard', audio.errors === 0 && audio.ambience.has('wind') && !!audio.musicId, audio.musicId);
    // The first frame after a slow load can be stamped before the game started: time must not run backwards.
    const h1 = sky.hour;
    game.running = true;
    game.lastTime = performance.now() + 3000;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = () => 0;
    game.frame(performance.now());
    window.requestAnimationFrame = raf;
    game.running = false;
    check('time never runs backwards', sky.hour >= h1 && Math.abs(game.renderer.camera.quaternion.length() - 1) < 1e-3);
    const saved = saves.save(false);
    return { r, s: { saved, gold: gold(), hour: sky.hour, found: lost.id, parcel: p.id, item: bow.item, arms: arms.id } };
  });
  console.log(out.r.join('\n'));

  await page.goto('about:blank').catch(() => {});
  await page.goto(url);
  await ready();
  const after = await page.evaluate((s) => {
    game.stop();
    const fresh = quests.state('valley') === 'active' && quests.state(s.parcel) === 'new';
    saves.load();
    const sky = game.world.find('sky').getAll().find((c) => c.constructor.name === 'DayNight');
    const ok = quests.state('valley') === 'done' && quests.state(s.parcel) === 'done' && game.state.hasFlag('world.found.' + s.found) && game.state.itemCount('gold') === s.gold && Math.abs(sky.hour - s.hour) < 0.05 && game.state.getVar(`shop.${s.arms}.${s.item}`) === 1;
    saves.newGame();
    const again = quests.state('valley') === 'active' && quests.state(s.parcel) === 'new';
    return [`${fresh && ok ? 'PASS' : 'FAIL'}  quests, places, stock and the hour come back with a save`, `${again ? 'PASS' : 'FAIL'}  a new game starts the story over`];
  }, out.s);
  console.log(after.join('\n'));
  await browser.close();
})();
