// Controller check: an emulated iPad Pro with a fake PS5 pad (navigator.getGamepads
// is stubbed). ✕ starts play, the sticks move and look, ✕ jumps, R2 attacks,
// L2 swings in hero city, △ goes home, Options pauses and ✕ resumes, the
// on-screen buttons hide while the pad is in use and come back on a tap.
// SHOTS=dir saves screenshots.
const { chromium, devices } = require('playwright');

const URL = process.env.URL || 'http://localhost:5175/';
const SIGNAL = process.env.SIGNAL || '127.0.0.1:9000';
const shots = process.env.SHOTS;
const r = [];
const check = (label, ok, extra = '') => r.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'], ...(shots ? {} : { deviceScaleFactor: 1 }) });
  await ctx.addInitScript(() => {
    const pad = {
      id: 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)',
      index: 0,
      connected: true,
      mapping: 'standard',
      timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    };
    window.__pad = pad;
    navigator.getGamepads = () => [pad, null, null, null];
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(`${URL}?signal=${SIGNAL}`);
  await page.waitForFunction(() => window.game && window.game.world.find('player'), null, { timeout: 60000 });
  const wait = (ms) => page.waitForTimeout(ms);
  const shot = async (name) => shots && (await page.screenshot({ path: `${shots}/${name}.png` }));
  const ticks = async (n) => {
    const t0 = await page.evaluate(() => teleports.ticks);
    await page.waitForFunction(([t0, n]) => teleports.ticks >= t0 + n, [t0, n], { timeout: 20000 }).catch(() => {});
  };
  const btn = (i, on) =>
    page.evaluate(([i, on]) => {
      window.__pad.buttons[i] = { pressed: on, touched: on, value: on ? 1 : 0 };
    }, [i, on]);
  const tapBtn = async (i, ms = 150) => {
    await btn(i, true);
    await wait(ms);
    await btn(i, false);
    await wait(150);
  };
  const axes = (a) => page.evaluate((a) => (window.__pad.axes = a), a);
  const pos = () => page.evaluate(() => game.world.find('player').object3d.position.toArray());
  const vis = (sel) => page.evaluate((sel) => !!document.querySelector(sel) && document.querySelector(sel).offsetParent !== null, sel);
  const layerShown = () => page.evaluate(() => getComputedStyle(document.querySelector('.touch-layer')).display !== 'none' && !document.querySelector('.touch-layer').classList.contains('hidden'));

  await wait(1000);
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: window.__pad })));
  await page.fill('input[name=name]', 'Gene');
  await page.tap('.mp-host');
  await page.waitForSelector('.overlay .play', { state: 'visible', timeout: 15000 });
  await wait(300);
  check('the start screen shows the controller table', await vis('.overlay .pad-help'));
  await shot('pad-start');
  await tapBtn(0);
  await wait(500);
  check('✕ on the start screen starts play', await page.evaluate(() => game.input.locked));
  check('on-screen buttons hide while the controller is in use', !(await layerShown()));

  const p0 = await pos();
  await axes([0, -1, 0, 0]);
  await ticks(60);
  await axes([0, 0, 0, 0]);
  const p1 = await pos();
  const moved = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
  check('left stick forward walks you', moved > 1, `moved ${moved.toFixed(2)} m`);

  const cam = () => page.evaluate(() => { const v = new game.renderer.camera.position.constructor(); game.renderer.camera.getWorldDirection(v); return [v.x, v.z]; });
  const d0 = await cam();
  await axes([0, 0, 1, 0]);
  await wait(500);
  await axes([0, 0, 0, 0]);
  await wait(100);
  const d1 = await cam();
  const turned = Math.abs(Math.atan2(d1[0], d1[1]) - Math.atan2(d0[0], d0[1]));
  check('right stick turns the view', turned > 0.3, `turned ${turned.toFixed(2)} rad`);

  const y0 = (await pos())[1];
  await btn(0, true);
  let maxY = y0;
  for (let k = 0; k < 10; k++) {
    await wait(40);
    maxY = Math.max(maxY, (await pos())[1]);
  }
  await btn(0, false);
  check('✕ jumps', maxY - y0 > 0.3, `rose ${(maxY - y0).toFixed(2)} m`);
  await wait(800);

  await page.evaluate(() => {
    window.__presses = [];
    game.events.on('input:pressed', ({ action }) => window.__presses.push(action));
  });
  await tapBtn(7);
  check('R2 attacks', (await page.evaluate(() => window.__presses)).includes('attack'));

  // Hero city: L2 swings once you have it; △ goes home.
  await page.evaluate(() => { const p = teleports.pads.find((q) => q.sceneId === 'heroes'); teleports.go(p.to, p.toYaw, p.sceneId); });
  await ticks(4);
  await page.evaluate(() => game.getSystem('hero-powers').grant('swing'));
  await btn(6, true);
  await ticks(6);
  const hooked = await page.evaluate(() => !!game.getSystem('hero-powers').swing);
  await btn(6, false);
  await ticks(6);
  const released = await page.evaluate(() => !game.getSystem('hero-powers').swing);
  check('holding L2 swings in hero city, letting go lets go', hooked && released, JSON.stringify({ hooked, released }));
  const n0 = await page.evaluate(() => teleports.count);
  await tapBtn(3);
  await page.waitForFunction((n) => teleports.count > n, n0, { timeout: 20000 }).catch(() => {});
  check('△ takes you back to the plaza', (await page.evaluate(() => teleports.current)) === 'hub');

  await tapBtn(9);
  await wait(400);
  check('Options pauses', (await vis('.overlay .play')) && !(await page.evaluate(() => game.input.locked)));
  await tapBtn(0);
  await wait(500);
  check('✕ on the pause screen resumes', await page.evaluate(() => game.input.locked));

  await page.touchscreen.tap(700, 300);
  await wait(300);
  check('touching the screen brings the on-screen buttons back', await layerShown());

  check('no errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  console.log(r.join('\n'));
  await browser.close();
  process.exit(r.some((l) => l.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => {
  console.log('FAIL  crashed: ' + e.message);
  process.exit(1);
});
