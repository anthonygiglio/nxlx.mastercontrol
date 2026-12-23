// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, the three Advanced pages built here (D169, mctl/web/next.html): Output and effects, Audio and
// tempo, Shaders and Auto, against the real node of tests/ui/harness.py. What the harness cannot do (it has no player,
// no sound card and no Pi output) is answered by faked routes: the output and the AV output, the sound outputs, the
// test tone and the test pattern, and an FX file added or removed.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-advanced.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: the three rows open pages here, and the others still open the classic panel. Each control sends what
// the node takes (the picture, Flip, Rotate, the test pattern, an FX file, the output and the AV output, the sound
// output and the test tone, listening, Tap, Auto's settings and the flash limit). A state change moves nothing: the
// rows that do not apply keep their room (bounding boxes before and after). What stops or undoes something is asked
// in place (Reset picture, Remove an FX file, the AV output, a test tone while something plays, the flash limit off):
// the confirming button first, Keep where the pressed button was, no tap for half a second, Keep is a no. An Operator
// has the picture, FX files, the sound output, the source, Tap and Auto, and is told in one line what is the Owner's;
// a Guest and remote support as an Operator do not open the pages; remote support as the Owner is refused what the
// node refuses it. At 320, 820 and 1440 px no name or button is cut and nothing runs off the side. What it changes it
// puts back.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
function boxes(sel) {                      // where each part is, in the window
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map((e) => {
    const r = e.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  });
}
function cutOrOut(sel) {                   // the names and buttons whose text does not fit, and what runs off the side
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden' || e.closest('.nx-off')) return;
    if (e.scrollWidth > e.clientWidth + 1) out.push('cut: ' + e.textContent);
    if (e.getBoundingClientRect().right > window.innerWidth + 1) out.push('off the side: ' + e.textContent);
  });
  if (document.scrollingElement.scrollWidth > window.innerWidth + 1) out.push('the page scrolls sideways');
  return out;
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  let allow = null;
  let printed = 0;
  const watch = (pg, who) => {
    pg.on('console', (m) => {
      if (++printed === 500) problems.push(who + ' floods its console: ' + m.type() + ' ' + m.text());
      if (printed >= 500) return;
      if (['error', 'warning'].includes(m.type()) && !(allow && allow.test(m.text()))) problems.push(who + ': ' + m.text());
    });
    pg.on('pageerror', (e) => { if (problems.length < 200) problems.push(who + ' pageerror: ' + e.message); });
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addCookies(cookies);
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const until = async (want, what, ms) => {          // (polled from here, one look at a time)
    const end = Date.now() + (ms || 15000);
    let last = null;
    for (;;) {
      last = await want();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(150);
    }
  };
  const status = (pg) => pg.textContent('#nxstatus');
  const says = (pg, text, ms) => until(async () => (await status(pg)) === text || await status(pg), 'the status line should say ' + JSON.stringify(text), ms || 10000);
  const ready = (pg) => until(async () => await pg.evaluate(() => window.mctlNext === true && !!document.getElementById('nxnowstate').textContent) || 'not ready', 'the page starts', 10000);
  const at = (pg, sel) => pg.evaluate(boxes, sel);
  const open = async (pg, p) => {
    if (await pg.isVisible('#nxsetback')) await pg.click('#nxsetback');
    await pg.click('#nxset-' + p);
    await pg.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  const greyed = (pg, sel, what) => until(async () => (await pg.getAttribute(sel, 'aria-disabled')) === 'true' || 'not greyed', what);
  // what a page sent to the routes of these pages
  const ROUTES = /\/api\/(control|testpattern|effects\/library|output|output\/av|audio|testtone|sound|sound\/source|tempo\/tap|tempo\/link|shaders)$/;
  const track = (pg, into) => pg.on('request', (q) => {
    const p = new URL(q.url()).pathname;
    if (q.method() === 'POST' && ROUTES.test(p)) into.push([p, (() => { try { return q.postDataJSON(); } catch (e) { return null; } })()]);
  });
  // a question in place: the confirming button takes no tap at first (pressed and confirmed in one go, in the page),
  // Keep stands where the pressed button was, and the cursor is on it
  const guarded = async (pg, press, key) => {
    const was = await pg.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top + r.height / 2)]; }, press);
    const r = await pg.evaluate(([id, k]) => {
      document.getElementById(id).click();
      const yes = document.getElementById('nxask-' + k);
      if (!yes) return 'no question';
      yes.click();
      return !!document.getElementById('nxask-' + k);
    }, [press, key]);
    assert.strictEqual(r, true, press + ': the confirming button takes no tap at first');
    const keep = await pg.evaluate((k) => { const e = document.querySelector('[data-keep="' + k + '"]'); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top + r.height / 2)]; }, key);
    assert(keep && Math.abs(keep[0] - was[0]) <= 1 && Math.abs(keep[1] - was[1]) <= 2, press + ': Keep stands where the pressed button was: ' + JSON.stringify([keep, was]));
    assert.strictEqual(await pg.evaluate((k) => document.activeElement && document.activeElement.getAttribute('data-keep') === k, key), true, 'the cursor is on Keep');
  };
  const yes = async (pg, key) => { await pause(600); await pg.click('#nxask-' + key); };

  // the faked parts: the output of a Pi with two HDMI outputs and an AV output, the sound outputs, the tone, the
  // pattern, and an FX file added and removed
  const NORMAL = { opacity: 100, size: 100, position: 0, position_y: 0, rotate: 0, flip_h: false, flip_v: false };
  const fake = { out: null, audio: null, fx: [], mix: null, loaded: false };
  const fakes = async (pg) => {
    // (the picture: the harness has no player to take it, so the node's answer carries the faked one)
    await pg.route(/\/api\/status(\?|$)/, async (route) => {
      const d = await (await route.fetch()).json();
      d.mix = Object.assign({}, d.mix, fake.mix);
      if (fake.loaded) d.player = Object.assign({}, d.player, { running: true, loaded: true });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    });
    await pg.route(/\/api\/control(\?|$)/, async (route) => {
      const b = route.request().postDataJSON();
      if (b.action === 'reset') Object.assign(fake.mix, NORMAL); else fake.mix[b.action] = b.value;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mix: fake.mix }) });
    });
    await pg.route(/\/api\/output(\?|$)/, async (route) => {
      if (route.request().method() === 'POST') fake.out.saved = route.request().postDataJSON().output;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fake.out) });
    });
    await pg.route(/\/api\/output\/av(\?|$)/, async (route) => {
      const b = route.request().postDataJSON();
      Object.assign(fake.out.av, { enabled: b.enable, restart_needed: true, norm: b.norm || fake.out.av.norm });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fake.out) });
    });
    await pg.route(/\/api\/audio(\?|$)/, async (route) => {
      if (route.request().method() === 'POST') { fake.audio.device = route.request().postDataJSON().device; fake.audio.device_label = fake.audio.device; }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fake.audio) });
    });
    await pg.route(/\/api\/testtone(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok": true}' }));
    await pg.route(/\/api\/testpattern(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ test_pattern: route.request().postDataJSON().on }) }));
    await pg.route(/\/api\/effects(\?|$)/, async (route) => {
      const d = await (await route.fetch()).json();
      d.effects = (d.effects || []).concat(fake.fx);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    });
    await pg.route(/\/api\/effects\/library(\?|$)/, async (route) => {
      const b = route.request().postDataJSON();
      if (b.action === 'upload') fake.fx.push({ id: b.name.replace(/\.fs$/, ''), name: 'Test glow', source: 'uploaded', categories: [] });
      else fake.fx = fake.fx.filter((x) => x.id !== b.id);
      const d = await (await ctx.request.get(base + '/api/effects')).json();
      d.effects = (d.effects || []).concat(fake.fx);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    });
  };
  const resetFakes = () => {
    fake.out = { saved: 'auto', using: 'HDMI-A-1', why: '', note: '',
      outputs: [{ connector: 'HDMI-A-1', label: 'HDMI 1', connected: true }, { connector: 'HDMI-A-2', label: 'HDMI 2', connected: false }],
      av: { supported: true, helper: true, enabled: false, active: false, restart_needed: false, norm: 'NTSC', norms: ['NTSC', 'PAL'], default_norm: 'NTSC',
        costs: ['The HDMI output stays on.', 'The node needs a restart.'] } };
    fake.audio = { device: 'auto', devices: [{ name: 'auto', description: 'Autoselect' }, { name: 'alsa/hdmi', description: 'HDMI' }, { name: 'alsa/usb', description: 'USB' }],
      automatic_is: 'alsa/hdmi', outputs: [{ name: 'alsa/hdmi', label: 'HDMI 1 sound' }, { name: 'alsa/usb', label: 'USB sound' }], device_label: 'Automatic', automatic_label: 'HDMI 1 sound' };
    fake.fx = [];
    fake.mix = Object.assign({}, NORMAL);
    fake.loaded = false;
  };
  resetFakes();

  const mods = (await get('/api/modules')).modules;
  const before = { shadersOn: mods.some((m) => m.id === 'shaders' && m.enabled), locked: (await get('/api/status')).guest_controls.locked === true,
    sound: null, shaders: null };
  const devices = [];
  const pages = [];
  try {
    if (!before.shadersOn) assert.strictEqual((await post('/api/modules/shaders', { enabled: true })).status, 200, 'shaders on');
    if (before.locked) assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
    before.sound = (await get('/api/sound')).config;
    before.shaders = (await get('/api/shaders')).config;

    const page = await ctx.newPage();
    pages.push(page);
    require('./routes').patchUnroute(page);
    watch(page, 'Owner');
    const sent = [];
    track(page, sent);
    const taken = () => sent.splice(0);
    await fakes(page);
    await page.goto(base + '/next.html#setup');
    await ready(page);

    // -- the rows: three Advanced pages open here, the other five still open their classic page --
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxadvanced > .nx-row')).map((r) => [r.id, r.tagName, r.querySelector('.nx-chev').textContent]));
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'BUTTON').map((r) => [r[0], r[2]]), [['nxset-output', 'Open'], ['nxset-audio', 'Open'], ['nxset-shaders', 'Open']]);
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'A').map((r) => r[2]), ['Classic', 'Classic', 'Classic', 'Classic', 'Classic']);

    // -- Output and effects: the picture --
    await open(page, 'output');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-output .nx-cap')).map((c) => c.textContent)), ['Picture', 'FX files', 'Output']);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxoutpic .nx-row b')).map((b) => b.textContent)),
      ['Opacity', 'Size', 'Position X', 'Position Y', 'Flip left-right', 'Flip upside down', 'Rotate', 'Test pattern', 'Reset picture']);
    let box = await at(page, '#nxpg-output .nx-row, #nxpg-output .nx-btn');
    await page.click('#nxout-fliph button[data-v="true"]');
    await until(async () => fake.mix.flip_h === true || 'not yet', 'Flip left-right is sent');
    await says(page, 'Flip left-right on.');
    assert.deepStrictEqual(taken(), [['/api/control', { action: 'flip_h', value: true }]]);
    assert.deepStrictEqual(await at(page, '#nxpg-output .nx-row, #nxpg-output .nx-btn'), box, 'Flip on moves nothing');
    await page.click('#nxout-rotate button[data-v="180"]');
    await until(async () => fake.mix.rotate === 180 || 'not yet', 'Rotate 180 is sent');
    assert.deepStrictEqual(taken(), [['/api/control', { action: 'rotate', value: 180 }]]);
    await page.evaluate(() => { const r = document.getElementById('nxout-opacity'); r.value = '60'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => fake.mix.opacity === 60 || 'not yet', 'the opacity 60 is sent');
    assert(taken().every((s) => s[0] === '/api/control' && s[1].action === 'opacity' && s[1].value === 60), 'the slider sends its value');
    await until(async () => (await page.textContent('#nxoutpic [data-key="out-opacity"] output')) === '60%' || 'not shown', 'the slider shows its value');
    // the test pattern (faked: the harness has no player)
    await page.click('#nxout-test button[data-v="true"]');
    await says(page, 'The test pattern is on the screen.');
    assert.deepStrictEqual(taken(), [['/api/testpattern', { on: true }]]);
    // Reset picture is asked in place; Keep is a no, Reset puts the picture back
    await guarded(page, 'nxout-reset', 'out-reset');
    await page.click('[data-keep="out-reset"]');
    await says(page, 'The picture is as it was.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, 'nxout-reset', 'out-reset');
    await yes(page, 'out-reset');
    await says(page, 'The picture is reset.');
    assert.deepStrictEqual(taken(), [['/api/control', { action: 'reset' }]]);
    await until(async () => (await page.evaluate(() => document.getElementById('nxout-opacity').value)) === '100' || 'not yet', 'the picture is back to normal');

    // -- FX files: Add at the top of its part, an added file removed after a question --
    const order = await page.evaluate(() => ['nxoutfxadd', 'nxoutfx'].map((id) => document.getElementById(id).getBoundingClientRect().top));
    assert(order[0] < order[1], 'Add an FX file is above the list');
    await until(async () => /\d+ bundled · 0 added/.test(await page.textContent('#nxoutfx [data-key="fx-count"]')) || await page.textContent('#nxoutfx'), 'the FX are counted');
    await page.setInputFiles('#nxoutfxfile', [{ name: 'nxtest-glow.fs', mimeType: 'text/plain', buffer: Buffer.from('/*{"CATEGORIES":["Filter"],"INPUTS":[{"NAME":"inputImage","TYPE":"image"}]}*/\nvoid main() { gl_FragColor = IMG_THIS_PIXEL(inputImage); }\n') }]);
    await says(page, 'nxtest-glow.fs added.');
    const up = taken();
    assert.strictEqual(up.length, 1);
    assert.deepStrictEqual([up[0][0], up[0][1].action, up[0][1].name, /gl_FragColor/.test(up[0][1].source)], ['/api/effects/library', 'upload', 'nxtest-glow.fs', true]);
    await until(async () => await page.$('#nxoutfxrm-0') !== null || await page.textContent('#nxoutfx'), 'the added file has a Remove');
    await guarded(page, 'nxoutfxrm-0', 'fx-nxtest-glow');
    await page.click('[data-keep="fx-nxtest-glow"]');
    await says(page, 'Nothing was removed.');
    await guarded(page, 'nxoutfxrm-0', 'fx-nxtest-glow');
    await yes(page, 'fx-nxtest-glow');
    await says(page, 'nxtest-glow is removed.');
    assert.deepStrictEqual(taken(), [['/api/effects/library', { action: 'delete', id: 'nxtest-glow' }]]);
    await until(async () => await page.$('#nxoutfxrm-0') === null || 'still there', 'the file is gone from the list');

    // -- Output: the connector from a menu with Use, and the AV output asked first; the TV standard keeps its room --
    await until(async () => await page.$('#nxoutconnpick') !== null || await page.textContent('#nxoutconn'), 'the output is read');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxoutconnpick option')).map((x) => x.value)), ['auto', 'HDMI-A-1', 'HDMI-A-2']);
    assert.strictEqual(await page.isDisabled('#nxoutconnuse'), true, 'Use waits for a change');
    await page.selectOption('#nxoutconnpick', 'HDMI-A-2');
    await page.click('#nxoutconnuse');
    await says(page, 'Saved: HDMI 2. The player takes it at its next start.');
    assert.deepStrictEqual(taken(), [['/api/output', { output: 'HDMI-A-2' }]]);
    box = await at(page, '#nxoutconn > *');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('#nxoutconn [data-key="oc-norm"]')).visibility), 'visible', 'the TV standard is chosen while the AV output is off');
    await page.selectOption('#nxoutnorm', 'PAL');
    await guarded(page, 'nxoutav', 'oc-av');
    assert.match(await page.textContent('#nxoutconn .nx-ask'), /Turn the AV output on\?The HDMI output stays on\. The node needs a restart\./);
    await yes(page, 'oc-av');
    await says(page, 'The AV output is on after the next restart.');
    assert.deepStrictEqual(taken(), [['/api/output/av', { enable: true, confirm: 'av', norm: 'PAL' }]]);
    await until(async () => (await page.evaluate(() => getComputedStyle(document.querySelector('#nxoutconn [data-key="oc-norm"]')).visibility)) === 'hidden' || 'shown', 'the TV standard is hidden once it is on');
    assert.deepStrictEqual(await at(page, '#nxoutconn > *'), box, 'the AV output on moves nothing: the TV standard keeps its room');
    assert.match(await page.textContent('#nxoutconn [data-key="oc-av"]'), /On after the next restart · restart the node/);

    // -- Audio and tempo --
    await open(page, 'audio');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-audio .nx-cap')).map((c) => c.textContent)), ['Sound output', 'Audio-reactive', 'Tempo']);
    await until(async () => await page.$('#nxauoutdev') !== null || await page.textContent('#nxauout'), 'the sound output is read');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxauoutdev option')).map((x) => [x.value, x.textContent])),
      [['auto', 'Automatic: HDMI 1 sound'], ['alsa/hdmi', 'HDMI 1 sound'], ['alsa/usb', 'USB sound']]);
    await page.selectOption('#nxauoutdev', 'alsa/usb');
    await says(page, 'Sound output: alsa/usb.');
    assert.deepStrictEqual(taken(), [['/api/audio', { device: 'alsa/usb' }]]);
    // a test tone: played at once while nothing plays
    await page.click('#nxautone-left');
    await says(page, 'Playing a test sound: left.');
    assert.deepStrictEqual(taken(), [['/api/testtone', { channel: 'left' }]]);
    // listening: Off hides the rest, which keeps its room
    const rx = '#nxaurx > *';
    await until(async () => await page.$('#nxaulisten') !== null || await page.textContent('#nxaurx'), 'Audio-reactive is read');
    const vis = () => page.evaluate(() => Array.from(document.querySelectorAll('#nxaurx > .nx-row')).map((r) => [r.getAttribute('data-key'), getComputedStyle(r).visibility]));
    assert.deepStrictEqual((await vis()).filter((v) => v[1] === 'visible').map((v) => v[0]), ['au-listen'], 'off: only Listening is shown');
    box = await at(page, rx);
    await page.click('#nxaulisten button[data-v="true"]');
    await says(page, 'The node listens now: levels only, no sound is kept.');
    assert.deepStrictEqual(taken(), [['/api/sound', { on: true }]]);
    await until(async () => (await vis()).filter((v) => v[1] === 'visible').map((v) => v[0]).join() === 'au-listen,au-source,au-device,au-gain,au-osc_render,au-osc_state,au-level' || await vis(), 'on: the capture rows are shown');
    assert.deepStrictEqual(await at(page, rx), box, 'listening on moves nothing');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxaugain option')).map((x) => x.value)), ['-24', '-18', '-12', '-6', '0', '6', '12', '18', '24'], 'the gain is a menu');
    await page.click('#nxaulisten button[data-v="false"]');
    await says(page, 'The node no longer listens.');
    assert.deepStrictEqual(taken(), [['/api/sound', { on: false }]]);
    await until(async () => (await vis()).filter((v) => v[1] === 'visible').length === 1 || await vis(), 'off again');
    // the tempo: Tap, and Ableton Link as the node has it
    await page.click('#nxautap');
    await until(async () => /^Tapped/.test(await page.textContent('#nxaumsg')) || await page.textContent('#nxaumsg'), 'Tap is taken');
    assert.deepStrictEqual(taken(), [['/api/tempo/tap', {}]]);
    assert.match(await page.textContent('#nxautempo [data-key="au-link"]'), /^Ableton Link(Not available on this node|Off|On, no peers)/);
    // a test tone while something plays is asked first (the node's answer faked: a clip is loaded)
    fake.loaded = true;
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => d.player.loaded === true)) || 'no', 'the fake is in place');
    await pause(1500);
    await guarded(page, 'nxautone-right', 'au-tone');
    await page.click('[data-keep="au-tone"]');
    await says(page, 'Nothing was played.');
    fake.loaded = false;
    assert.deepStrictEqual(taken(), [], 'Keep played nothing');

    // -- Shaders and Auto --
    await open(page, 'shaders');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-shaders .nx-cap')).map((c) => c.textContent)), ['Shader files', 'Auto', 'Flash limit']);
    const top = await page.evaluate(() => ['nxshfadd', 'nxshffiles'].map((id) => document.getElementById(id).getBoundingClientRect().top));
    assert(top[0] < top[1], 'Add a shader file is at the top');
    await until(async () => /^\d+ shaders · \d+ added$/.test(await page.textContent('#nxshffiles [data-key="shf-count"] i')) || await page.textContent('#nxshffiles'), 'the shaders are counted');
    const cfgNow = async () => (await get('/api/shaders')).config;
    const guardWas = (await cfgNow()).guard !== false;
    await page.click('#nxshfguard button[data-v="' + !guardWas + '"]');
    await until(async () => (await cfgNow()).guard === !guardWas || 'not yet', 'Skip heavy ones is saved');
    await page.click('#nxshfguard button[data-v="' + guardWas + '"]');
    await until(async () => (await cfgNow()).guard === guardWas || 'not yet', 'and put back');
    assert.deepStrictEqual(taken().map((s) => [s[0], s[1].action, s[1].guard]), [['/api/shaders', 'config', !guardWas], ['/api/shaders', 'config', guardWas]]);
    await page.selectOption('#nxshfdwell', '60');
    await until(async () => (await cfgNow()).dwell === 60 || 'not yet', 'each shader stays a minute');
    await says(page, 'Each shader stays 1 minute.');
    assert.deepStrictEqual(taken(), [['/api/shaders', { action: 'config', dwell: 60 }]]);
    // the flash limit: off is asked first, with the reason; on is not
    assert.strictEqual((await cfgNow()).faster, false, 'the flash limit starts on');
    box = await at(page, '#nxpg-shaders .nx-row');
    await guarded(page, 'nxshfflashbtn', 'shf-flash');
    assert.match(await page.textContent('#nxshfflash .nx-ask'), /Turn the flash limit off\?Fast flashing can trigger seizures in people with photosensitive epilepsy\./);
    await page.click('[data-keep="shf-flash"]');
    await says(page, 'The flash limit stays on.');
    assert.deepStrictEqual(taken(), []);
    await guarded(page, 'nxshfflashbtn', 'shf-flash');
    await yes(page, 'shf-flash');
    await says(page, 'The flash limit is off.');
    await until(async () => (await cfgNow()).faster === true || 'not yet', 'the flash limit is off at the node');
    await until(async () => (await page.textContent('#nxshfflashbtn')) === 'Turn on' || 'not yet', 'the button turns it on again');
    assert.deepStrictEqual(await at(page, '#nxpg-shaders .nx-row'), box, 'the flash limit off moves nothing');
    await page.click('#nxshfflashbtn');
    await says(page, 'The flash limit is on.');
    assert.strictEqual(await page.$('#nxask-shf-flash'), null, 'on is not asked');
    await until(async () => (await cfgNow()).faster === false || 'not yet', 'the flash limit is on again');
    assert.deepStrictEqual(taken().map((s) => s[1]), [{ action: 'config', faster: true }, { action: 'config', faster: false }]);

    // -- every width: no name or button cut, nothing off the side --
    for (const [w, h] of [[320, 640], [568, 320], [820, 1180], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['output', 'audio', 'shaders']) {
        await open(page, p);
        await pause(400);
        const bad = await page.evaluate(cutOrOut, '#nxpg-' + p + ' .nx-row .nx-n b, #nxpg-' + p + ' .nx-btn, #nxpg-' + p + ' .nx-seg button, #nxpg-' + p + ' select');
        assert.deepStrictEqual(bad, [], p + ' at ' + w + ' px');
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // -- remote support as the Owner (the node's answer faked): the output is changed in the room; listening and
    // Link are switched on there --
    {
      const rp = await ctx.newPage(), rs = [];
      pages.push(rp);
      require('./routes').patchUnroute(rp);
      watch(rp, 'remote Owner');
      track(rp, rs);
      await fakes(rp);
      await rp.route(/\/api\/status(\?|$)/, async (route) => {
        const d = await (await route.fetch()).json();
        if (d.device) d.device.remote = true;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
      });
      await rp.goto(base + '/next.html#setup');
      await ready(rp);
      await open(rp, 'output');
      await until(async () => await rp.$('#nxoutconnuse') !== null || 'not read', 'the output is read');
      await greyed(rp, '#nxoutconnuse', 'Use is greyed');
      await rp.click('#nxoutconnuse', { force: true });
      await says(rp, 'Not through remote support: the output is changed in the room.');
      await open(rp, 'audio');
      await until(async () => await rp.$('#nxaulisten') !== null || 'not read', 'Audio-reactive is read');
      await greyed(rp, '#nxaulisten button[data-v="true"]', 'listening on is greyed');
      await rp.click('#nxaulisten button[data-v="true"]', { force: true });
      await says(rp, 'Not through remote support: listening is switched on in the room.');
      await greyed(rp, '#nxautap', 'Tap is greyed');
      assert.deepStrictEqual(rs, [], 'nothing was sent');
      await rp.unroute(/\/api\/status(\?|$)/);
      await rp.close();
    }

    // -- an Operator: the picture, FX files, the sound output, the source, Tap and Auto; the rest greyed, saying why --
    {
      const invite = await post('/api/devices/invite', { name: 'advanced operator', role: 'live' });
      assert.strictEqual(invite.status, 200);
      devices.push(invite.data.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await c.addCookies([{ name: 'mctl_token', value: invite.data.token, url: base }]);
        const pg = await c.newPage(), os = [];
        require('./routes').patchUnroute(pg);
        watch(pg, 'Operator');
        track(pg, os);
        await fakes(pg);
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await open(pg, 'output');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: the picture and FX files. The owner sets the output.');
        await until(async () => (await pg.textContent('#nxoutconn')).includes('The owner sets the output.') || await pg.textContent('#nxoutconn'), 'the output is the Owner\'s');
        assert.strictEqual(await pg.getAttribute('#nxoutfxadd', 'aria-disabled'), 'false', 'an Operator adds FX files');
        await open(pg, 'audio');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: the sound output, the source and Tap. The rest is the owner\'s.');
        await until(async () => await pg.$('#nxaulisten') !== null || 'not read', 'Audio-reactive is read');
        await greyed(pg, '#nxaulisten button[data-v="true"]', 'listening is the Owner\'s');
        await pg.click('#nxaulisten button[data-v="true"]', { force: true });
        await says(pg, 'The owner chooses this.');
        await greyed(pg, '#nxaulink button[data-v="true"]', 'Link is the Owner\'s');
        await pg.click('#nxaulink button[data-v="true"]', { force: true });
        await says(pg, 'The owner sets Ableton Link.');
        assert.strictEqual(await pg.getAttribute('#nxautap', 'aria-disabled'), null, 'an Operator taps');
        await open(pg, 'shaders');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: shader files and Auto. The owner sets the flash limit.');
        await greyed(pg, '#nxshfflashbtn', 'the flash limit is the Owner\'s');
        await pg.click('#nxshfflashbtn', { force: true });
        await says(pg, 'The owner sets the flash limit.');
        assert.strictEqual(await pg.locator('.nx-ask:visible').count(), 0, 'no question for what this role may not do');
        assert.strictEqual(await pg.getAttribute('#nxshfvary button[data-v="true"]', 'aria-disabled'), null, 'an Operator sets Auto');
        assert.deepStrictEqual(os, [], 'no refused control sent anything');
        // remote support as an Operator (the node's answer faked): the pages do not open
        await pg.route(/\/api\/status(\?|$)/, async (route) => {
          const d = await (await route.fetch()).json();
          if (d.device) d.device.remote = true;
          d.reach = 'presenter';
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
        });
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        for (const p of ['output', 'audio', 'shaders']) {
          await greyed(pg, '#nxset-' + p, p + ' is greyed');
          await pg.click('#nxset-' + p, { force: true });
          await says(pg, 'Not through remote support as an Operator.');
          assert.strictEqual(await pg.isVisible('#nxpg-' + p), false, p + ' did not open');
        }
        await pg.unroute(/\/api\/status(\?|$)/);
      } finally { await c.close().catch(() => {}); }
    }

    // -- a Guest: the pages stay in place, greyed, and say who sets them --
    {
      const invite = await post('/api/devices/invite', { name: 'advanced guest', role: 'view' });
      assert.strictEqual(invite.status, 200);
      devices.push(invite.data.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await c.addCookies([{ name: 'mctl_token', value: invite.data.token, url: base }]);
        const pg = await c.newPage();
        require('./routes').patchUnroute(pg);
        watch(pg, 'Guest');
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        const said = { output: 'the picture and the output are set by staff.', audio: 'audio is set by staff.', shaders: 'shaders are set by staff.' };
        for (const p of ['output', 'audio', 'shaders']) {
          await greyed(pg, '#nxset-' + p, p + ' is greyed');
          await pg.click('#nxset-' + p, { force: true });
          await says(pg, 'Ask an operator: ' + said[p]);
          assert.strictEqual(await pg.isVisible('#nxpg-' + p), false, p + ' did not open');
        }
      } finally { await c.close().catch(() => {}); }
    }

    assert.deepStrictEqual(problems, [], 'no console errors');
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    for (const pg of pages) await quiet(pg.close());
    if (before.sound) await quiet(post('/api/sound', { on: before.sound.on }));
    if (before.shaders) await quiet(post('/api/shaders', { action: 'config', dwell: before.shaders.dwell, vary: before.shaders.vary, guard: before.shaders.guard, faster: before.shaders.faster }));
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    await quiet(post('/api/guests', { locked: before.locked }));
    if (!before.shadersOn) await quiet(post('/api/modules/shaders', { enabled: false }));
    await ctx.close().catch(() => {});
  }
}

module.exports = { check };

// Run alone: a node of the harness, a device paired with its PIN, the checks, and the node stopped again.
if (require.main === module) {
  const { chromium } = require('playwright');
  const { spawn } = require('child_process');
  const path = require('path');
  (async () => {
    const server = spawn(process.env.PYTHON || 'python3', [path.join(__dirname, 'harness.py')], { cwd: path.join(__dirname, '..', '..'), stdio: ['ignore', 'pipe', 'inherit'] });
    process.on('exit', () => { server.kill(); });
    let failed = false, browser = null;
    try {
      const info = await new Promise((resolve, reject) => {
        let buf = '';
        const late = setTimeout(() => reject(new Error('the harness did not start in 60 s')), 60000);
        server.stdout.on('data', (d) => { buf += d; if (buf.includes('\n')) { clearTimeout(late); resolve(JSON.parse(buf.split('\n')[0])); } });
        server.on('exit', (c) => { clearTimeout(late); reject(new Error('harness exited ' + c)); });
      });
      const base = 'http://127.0.0.1:' + info.port;
      browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
      const jar = await browser.newContext();
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup advanced test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports });
      console.log('new panel Setup, Output and effects, Audio and tempo, Shaders and Auto: OK');
    } catch (e) {
      failed = true;
      console.error('FAILED:', e.stack || e.message);
    } finally {
      if (browser) await browser.close().catch(() => {});
      server.kill();
      await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
    }
    process.exit(failed ? 1 : 0);
  })();
}
