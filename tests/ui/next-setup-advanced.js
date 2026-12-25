// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, the three Advanced pages built here (D169, mctl/web/next.html): Output and effects, Audio and
// tempo, Shaders and Auto, against the real node of tests/ui/harness.py. What the harness cannot do (it has no player,
// no sound card and no Pi output) is answered by faked routes: the output and the AV output, the sound outputs, the
// test tone and the test pattern, a capture device and its inputs, and an FX file added or removed.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-advanced.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: the three rows open pages here, and the others still open the classic panel. Each control sends what
// the node takes (the picture, Flip, Rotate, the test pattern, an FX file, the output and the AV output, the sound
// output and the test tone, listening, the source, the capture device, its input, the gain trim, what is sent over
// OSC, Tap, Ableton Link, Auto's settings and the flash limit), and an FX file and a shader file go through the node's
// real upload and delete. A state change moves nothing above the control that changed: the rows that do not apply are
// hidden and the rows under it stand directly under it, with no room kept (D182; bounding boxes before and after). What stops or undoes something is asked in place (Reset picture, Remove an FX file, Use of an
// output, the AV output, the test pattern or a test tone while something plays, the flash limit off): the confirming
// button first, Keep where the pressed button was, no tap for half a second, Keep is a no; a long question is read
// whole at 320, 390, 600 and 820 px (the node's own AV cost words) and opening it moves nothing. A picture out of sight
// is said on Play. An Operator has the picture, FX files, the sound output, the source, Tap, Auto and the flash limit
// back on, and is told in one line what is the Owner's; a Guest and remote support as an Operator do not open the
// pages; remote support as the Owner is greyed what the node refuses it. At 320 and 390 px a menu shows its value and
// no line is cut; at 320, 568, 820 and 1440 px no name or button is cut and nothing runs off the side. What it changes
// it puts back.
'use strict';

const assert = require('assert');
const { stacked, near } = require('./gaps');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
// the node's own words for the AV output of a Pi 4 (mctl/api.py, the costs of turning it on) and for the flash limit
const AV_COSTS = ['Turning the AV output on switches the HDMI outputs off on this model until it is turned off again (the Raspberry Pi documentation: composite output is only available with enable_tvout=1, which also disables HDMI output). Without a screen on the AV connector there is then no picture; this panel still works over the network and turns AV off again.',
  'A restart of the node is needed to turn it on or off: the boot files are read at start.'];
const EPILEPSY = 'Fast flashing can trigger seizures in people with photosensitive epilepsy.';
const FILTER = '/*{"CATEGORIES":["Filter"],"INPUTS":[{"NAME":"inputImage","TYPE":"image"}]}*/\nvoid main() { gl_FragColor = IMG_THIS_PIXEL(inputImage); }\n';
const GENERATOR = '/*{"CATEGORIES":["Generator"],"INPUTS":[]}*/\nvoid main() { gl_FragColor = vec4(isf_FragNormCoord.x, 0.2, 0.4, 1.0); }\n';

/* eslint-disable no-undef */
function boxes(sel) {                      // where each part is on the page (the window plus what is scrolled)
  const top = document.getElementById('nxmain').scrollTop;
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map((e) => {
    const r = e.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top + top), Math.round(r.width), Math.round(r.height)];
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
function notWhole(sel) {                   // the lines that are cut, across or down, or end in an ellipsis
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden' || e.closest('.nx-off')) return;
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    const what = (e.closest('[data-key]') ? e.closest('[data-key]').getAttribute('data-key') + ' ' : '') + JSON.stringify(e.textContent.slice(0, 60));
    if (e.scrollWidth > e.clientWidth + 1) out.push('cut across ' + e.clientWidth + '/' + e.scrollWidth + ': ' + what);
    if (e.scrollHeight > e.clientHeight + 1) out.push('cut down ' + e.clientHeight + '/' + e.scrollHeight + ': ' + what);
    if (cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap' && e.scrollWidth > e.clientWidth) out.push('ellipsis: ' + what);
    if (r.right > window.innerWidth + 1 || r.left < -1) out.push('off the side: ' + what);
  });
  return out;
}
function narrowMenus(sel) {                // the menus too narrow to show the words of their value
  const c = document.createElement('canvas').getContext('2d'), out = [];
  document.querySelectorAll(sel).forEach((s) => {
    if (!s.getClientRects().length || getComputedStyle(s).visibility === 'hidden' || s.closest('.nx-off')) return;
    const cs = getComputedStyle(s), o = s.options[s.selectedIndex];
    c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const need = Math.ceil(c.measureText(o ? o.textContent : '').width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20;   // (and the arrow)
    if (need > s.clientWidth) out.push(s.id + ' ' + s.clientWidth + ' < ' + need + ': ' + (o ? o.textContent : ''));
  });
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
  const ROWS = (p) => '#nxpg-' + p + ' .nx-row, #nxpg-' + p + ' .nx-cap, #nxpg-' + p + ' .nx-padmsg, #nxpg-' + p + ' .nx-pair';
  const open = async (pg, p) => {
    if (await pg.isVisible('#nxsetback')) await pg.click('#nxsetback');
    await pg.click('#nxset-' + p);
    await pg.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  const greyed = (pg, sel, what) => until(async () => (await pg.getAttribute(sel, 'aria-disabled')) === 'true' || 'not greyed', what);
  const pressed = (pg, sel) => until(async () => (await pg.getAttribute(sel, 'aria-pressed')) === 'true' || 'not pressed', sel + ' is pressed');
  // what a page sent to the routes of these pages
  const ROUTES = /\/api\/(control|testpattern|effects\/library|output|output\/av|audio|testtone|sound|sound\/source|tempo\/tap|tempo\/link|shaders)$/;
  const track = (pg, into) => pg.on('request', (q) => {
    const p = new URL(q.url()).pathname;
    if (q.method() === 'POST' && ROUTES.test(p)) into.push([p, (() => { try { return q.postDataJSON(); } catch (e) { return null; } })()]);
  });
  // a question in place: the confirming button takes no tap at first (pressed and confirmed in one go, in the page),
  // Keep stands where the pressed button was (`press`, a selector), and the cursor is on it
  // (places on the page, the scroll added: a question may scroll its words into sight)
  const guarded = async (pg, press, key, side) => {      // (side: how far off the right edge may be, for a button inside a seg's own frame)
    const was = await pg.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top + r.height / 2 + document.getElementById('nxmain').scrollTop)]; }, press);
    const r = await pg.evaluate(([s, k]) => {
      document.querySelector(s).click();
      const yes = document.getElementById('nxask-' + k);
      if (!yes) return 'no question';
      yes.click();
      return !!document.getElementById('nxask-' + k);
    }, [press, key]);
    assert.strictEqual(r, true, press + ': the confirming button takes no tap at first');
    const keep = await pg.evaluate((k) => { const e = document.querySelector('[data-keep="' + k + '"]'); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top + r.height / 2 + document.getElementById('nxmain').scrollTop)]; }, key);
    assert(keep && Math.abs(keep[0] - was[0]) <= (side || 1) && Math.abs(keep[1] - was[1]) <= 2, press + ': Keep stands where the pressed button was: ' + JSON.stringify([keep, was]));
    assert.strictEqual(await pg.evaluate((k) => document.activeElement && document.activeElement.getAttribute('data-keep') === k, key), true, 'the cursor is on Keep');
  };
  const yes = async (pg, key) => { await pause(600); await pg.click('[id="nxask-' + key + '"]'); };
  const keepIt = (pg, key) => pg.evaluate((k) => document.querySelector('[data-keep="' + k + '"]').click(), key);

  // the faked parts: the output of a Pi with two HDMI outputs and an AV output, the sound outputs, the tone, the
  // pattern, a capture device with two inputs, and an FX file added and removed
  const NORMAL = { opacity: 100, size: 100, position: 0, position_y: 0, rotate: 0, flip_h: false, flip_v: false };
  const fake = { out: null, audio: null, fx: [], mix: null, loaded: false, snd: null };
  const FX_RE = /\/api\/effects(\?|$)/, FXLIB_RE = /\/api\/effects\/library(\?|$)/;
  const sndOver = (d) => {                  // (the capture device the harness does not have, over the node's answer)
    if (!fake.snd || !d || !d.config) return d;
    d.devices = [{ id: 'hw:9', name: 'USB capture' }];
    d.plugged = true;
    d.channels = 2;
    d.config.device = fake.snd.device;
    d.config.channel = fake.snd.channel;
    if (fake.snd.source) {
      d.config.source = fake.snd.source;
      d.config.allowed = ['device', fake.snd.source];
      d.inputs = (d.inputs || []).map((x) => Object.assign({}, x, { allowed: x.id === 'device' || x.id === fake.snd.source }));
    }
    return d;
  };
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
    await pg.route(FX_RE, async (route) => {
      const d = await (await route.fetch()).json();
      d.effects = (d.effects || []).concat(fake.fx);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    });
    await pg.route(FXLIB_RE, async (route) => {
      const b = route.request().postDataJSON();
      // (an added file's id is its file name, as the node has it)
      if (b.action === 'upload') fake.fx.push({ id: b.name, name: b.name.replace(/\.fs$/, ''), source: 'uploaded', categories: [] });
      else fake.fx = fake.fx.filter((x) => x.id !== b.id);
      const d = await (await ctx.request.get(base + '/api/effects')).json();
      d.effects = (d.effects || []).concat(fake.fx);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    });
    // (Audio-reactive is the node's own; only a capture device and its inputs are faked, while fake.snd is set)
    await pg.route(/\/api\/sound(\?|$)/, async (route) => {
      const q = route.request();
      const b = q.method() === 'POST' ? q.postDataJSON() : null;
      if (fake.snd && b && ('device' in b || 'channel' in b)) {
        if ('device' in b) fake.snd.device = b.device;
        if ('channel' in b) fake.snd.channel = b.channel;
        const d = await (await ctx.request.get(base + '/api/sound')).json();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sndOver(d)) });
      }
      const r = await route.fetch();
      if (r.status() !== 200) return route.fulfill({ response: r });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sndOver(await r.json())) });
    });
  };
  const resetFakes = () => {
    fake.out = { saved: 'auto', using: 'HDMI-A-1', why: '', note: '',
      outputs: [{ connector: 'HDMI-A-1', label: 'HDMI 1', connected: true }, { connector: 'HDMI-A-2', label: 'HDMI 2', connected: false }],
      av: { supported: true, helper: true, enabled: false, active: false, restart_needed: false, norm: 'NTSC', norms: ['NTSC', 'PAL'], default_norm: 'NTSC',
        costs: ['The HDMI output stays on.', 'The node needs a restart.'] } };
    fake.audio = { device: 'auto', devices: [{ name: 'auto', description: 'Autoselect' }, { name: 'alsa/hdmi', description: 'HDMI' }, { name: 'alsa/usb', description: 'USB' }],
      automatic_is: 'alsa/hdmi', automatic_note: '', outputs: [{ name: 'alsa/hdmi', label: 'HDMI 1 sound' }, { name: 'alsa/usb', label: 'USB sound' }], device_label: 'Automatic', automatic_label: 'HDMI 1 sound' };
    fake.fx = [];
    fake.mix = Object.assign({}, NORMAL);
    fake.loaded = false;
    fake.snd = null;
  };
  resetFakes();

  const mods = (await get('/api/modules')).modules;
  const sound0 = await get('/api/sound');
  const before = { shadersOn: mods.some((m) => m.id === 'shaders' && m.enabled), locked: (await get('/api/status')).guest_controls.locked === true,
    sound: sound0.config, link: !!(sound0.link && sound0.link.on), shaders: null };
  const devices = [];
  const pages = [];
  try {
    if (!before.shadersOn) assert.strictEqual((await post('/api/modules/shaders', { enabled: true })).status, 200, 'shaders on');
    if (before.locked) assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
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

    // -- the rows: these three Advanced pages open here (and the three of D170, tests/ui/next-setup-advanced-2.js, and
    // the two of D172, tests/ui/next-setup-advanced-3.js): no Advanced row opens the classic panel --
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxadvanced > .nx-row')).map((r) => [r.id, r.tagName, r.querySelector('.nx-chev').textContent]));
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'BUTTON').map((r) => [r[0], r[2]]).filter((r) => ['nxset-output', 'nxset-audio', 'nxset-shaders'].includes(r[0])), [['nxset-output', 'Open'], ['nxset-audio', 'Open'], ['nxset-shaders', 'Open']]);
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'A').map((r) => r[2]), []);

    // -- Output and effects: the picture --
    await open(page, 'output');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-output .nx-cap')).map((c) => c.textContent)), ['Picture', 'FX files', 'Output']);
    const addTop = await page.evaluate(() => [document.getElementById('nxoutfxadd').getBoundingClientRect().top, document.querySelector('#nxpg-output .nx-cap').getBoundingClientRect().top]);
    assert(addTop[0] < addTop[1], 'Add an FX file is at the top of the page');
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
    // the test pattern (faked: the harness has no player): at once while nothing plays
    await page.click('#nxout-test button[data-v="true"]');
    await says(page, 'The test pattern is on the screen.');
    assert.deepStrictEqual(taken(), [['/api/testpattern', { on: true }]]);
    // over something loaded it is asked first, as it stops it (the node's answer faked: a clip is loaded)
    fake.loaded = true;
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => d.player.loaded === true)) || 'no', 'the fake is in place');
    await pause(1500);
    await guarded(page, '#nxout-test button[data-v="true"]', 'out-test', 4);
    assert.match(await page.textContent('#nxoutpic .nx-ask'), /Show the test pattern\?It stops what is playing now\./);
    await keepIt(page, 'out-test');
    await says(page, 'Nothing was changed.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxout-test button[data-v="true"]', 'out-test', 4);
    await yes(page, 'out-test');
    await says(page, 'The test pattern is on the screen.');
    assert.deepStrictEqual(taken(), [['/api/testpattern', { on: true }]]);
    fake.loaded = false;
    // Reset picture is asked in place, with the speed; Keep is a no, Reset puts the picture back
    assert.strictEqual(await page.textContent('#nxoutpic [data-key="out-reset"] i'), 'Opacity, size, position, flip, rotate, speed');
    await guarded(page, '#nxout-reset', 'out-reset');
    assert.match(await page.textContent('#nxoutpic .nx-ask'), /Reset the picture\?Opacity, size, position, flip, rotate and speed go back to normal\./);
    await page.click('[data-keep="out-reset"]');
    await says(page, 'The picture is as it was.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxout-reset', 'out-reset');
    await yes(page, 'out-reset');
    await says(page, 'The picture is reset.');
    assert.deepStrictEqual(taken(), [['/api/control', { action: 'reset' }]]);
    await until(async () => (await page.evaluate(() => document.getElementById('nxout-opacity').value)) === '100' || 'not yet', 'the picture is back to normal');

    // -- FX files: an added file removed after a question (faked, an id as the node's), then the node's own routes --
    await until(async () => /\d+ bundled · 0 added/.test(await page.textContent('#nxoutfx [data-key="fx-count"]')) || await page.textContent('#nxoutfx'), 'the FX are counted');
    await page.setInputFiles('#nxoutfxfile', [{ name: 'nxtest-glow.fs', mimeType: 'text/plain', buffer: Buffer.from(FILTER) }]);
    await says(page, 'Added nxtest-glow.');       // (the faked answer says nothing of the file)
    const up = taken();
    assert.strictEqual(up.length, 1);
    assert.deepStrictEqual([up[0][0], up[0][1].action, up[0][1].name, /gl_FragColor/.test(up[0][1].source)], ['/api/effects/library', 'upload', 'nxtest-glow.fs', true]);
    await until(async () => await page.$('#nxoutfxrm-0') !== null || await page.textContent('#nxoutfx'), 'the added file has a Remove');
    await guarded(page, '#nxoutfxrm-0', 'fx-nxtest-glow.fs');
    await page.click('[data-keep="fx-nxtest-glow.fs"]');
    await says(page, 'Nothing was removed.');
    await guarded(page, '#nxoutfxrm-0', 'fx-nxtest-glow.fs');
    await yes(page, 'fx-nxtest-glow.fs');
    await says(page, 'nxtest-glow.fs is removed.');
    assert.deepStrictEqual(taken(), [['/api/effects/library', { action: 'delete', id: 'nxtest-glow.fs' }]]);
    await until(async () => await page.$('#nxoutfxrm-0') === null || 'still there', 'the file is gone from the list');
    // the real upload and delete of the node, with a small valid file, removed again
    await page.unroute(FXLIB_RE);
    await page.unroute(FX_RE);
    const realFx = async () => ((await get('/api/effects')).effects || []).filter((x) => x.id === 'nxtest-real.fs');
    await page.setInputFiles('#nxoutfxfile', [{ name: 'nxtest-real.fs', mimeType: 'text/plain', buffer: Buffer.from(FILTER) }]);
    await says(page, 'Added nxtest-real. No controls. Checked when first played.');
    assert.strictEqual((await realFx()).length, 1, 'the node has the file');
    assert.deepStrictEqual(taken().map((s) => [s[0], s[1].action, s[1].name]), [['/api/effects/library', 'upload', 'nxtest-real.fs']]);
    await until(async () => await page.$('[aria-label="Remove nxtest-real"]') !== null || await page.textContent('#nxoutfx'), 'the node\'s file has a Remove');
    await guarded(page, '[aria-label="Remove nxtest-real"]', 'fx-nxtest-real.fs');
    await yes(page, 'fx-nxtest-real.fs');
    await says(page, 'nxtest-real.fs is removed.');
    assert.deepStrictEqual(taken(), [['/api/effects/library', { action: 'delete', id: 'nxtest-real.fs' }]]);
    assert.strictEqual((await realFx()).length, 0, 'the node removed the file');

    // -- Output: the connector from a menu with Use asked first, and the AV output asked first; the TV standard is shown only when it applies --
    await until(async () => await page.$('#nxoutconnpick') !== null || await page.textContent('#nxoutconn'), 'the output is read');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxoutconnpick option')).map((x) => x.value)), ['auto', 'HDMI-A-1', 'HDMI-A-2']);
    assert.strictEqual(await page.isDisabled('#nxoutconnuse'), true, 'Use waits for a change');
    await page.selectOption('#nxoutconnpick', 'HDMI-A-2');
    await guarded(page, '#nxoutconnuse', 'oc-pick');
    assert.match(await page.textContent('#nxoutconn .nx-ask'), /Use HDMI 2\?The player restarts now\. The picture goes to HDMI 2\./);
    await keepIt(page, 'oc-pick');
    await says(page, 'The output is as it was.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxoutconnuse', 'oc-pick');
    await yes(page, 'oc-pick');
    await says(page, 'Output: HDMI 2. The player restarted with it.');
    assert.deepStrictEqual(taken(), [['/api/output', { output: 'HDMI-A-2' }]]);
    const normShown = () => page.evaluate(() => document.querySelector('#nxoutconn [data-key="oc-norm"]').getClientRects().length > 0);
    box = await at(page, '#nxoutconn > :not([data-key="oc-norm"])');
    assert.strictEqual(await normShown(), true, 'the TV standard is chosen while the AV output is off');
    await page.selectOption('#nxoutnorm', 'PAL');
    await guarded(page, '#nxoutav', 'oc-av');
    assert.match(await page.textContent('#nxoutconn .nx-ask'), /Turn the AV output on\?The HDMI output stays on\. The node needs a restart\./);
    await yes(page, 'oc-av');
    await says(page, 'The AV output is on after the next restart.');
    assert.deepStrictEqual(taken(), [['/api/output/av', { enable: true, confirm: 'av', norm: 'PAL' }]]);
    await until(async () => (await normShown()) === false || 'shown', 'the TV standard is hidden once it is on');
    assert.deepStrictEqual(await at(page, '#nxoutconn > :not([data-key="oc-norm"])'), box, 'the AV output on moves nothing: the TV standard was the last row');
    near(await page.evaluate(stacked, '#nxoutconn > *'), 'the rows of the output stand one under the other, no room kept');
    assert.match(await page.textContent('#nxoutconn [data-key="oc-av"]'), /On after the next restart · restart the node/);

    // -- Audio and tempo --
    await open(page, 'audio');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-audio .nx-cap')).map((c) => c.textContent)), ['Sound output', 'Audio-reactive', 'Tempo']);
    await until(async () => await page.$('#nxauoutdev') !== null || await page.textContent('#nxauout'), 'the sound output is read');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxauoutdev option')).map((x) => [x.value, x.textContent])),
      [['auto', 'Automatic: HDMI 1 sound'], ['alsa/hdmi', 'HDMI 1 sound'], ['alsa/usb', 'USB sound']]);
    assert.strictEqual((await page.textContent('#nxauout [data-key="au-out"] i')).trim(), '', 'Automatic with no note of the node says nothing');
    box = await at(page, ROWS('audio'));
    await page.selectOption('#nxauoutdev', 'alsa/usb');
    await says(page, 'Sound output: alsa/usb.');
    assert.deepStrictEqual(taken(), [['/api/audio', { device: 'alsa/usb' }]]);
    assert.strictEqual(await page.textContent('#nxauout [data-key="au-out"] i'), 'Fixed');
    assert.deepStrictEqual(await at(page, ROWS('audio')), box, 'another sound output moves nothing');
    // the node's own note for Automatic (several HDMI screens) is its line
    fake.audio.automatic_note = 'Several HDMI screens: choose the sound output by hand';
    await page.selectOption('#nxauoutdev', 'auto');
    await says(page, 'Sound output: Automatic.');
    taken();
    await until(async () => (await page.textContent('#nxauout [data-key="au-out"] i')) === fake.audio.automatic_note || await page.textContent('#nxauout'), 'the node\'s note is said');
    fake.audio.automatic_note = '';
    // a test tone: played at once while nothing plays
    await page.click('#nxautone-left');
    await says(page, 'Playing a test sound: left.');
    assert.deepStrictEqual(taken(), [['/api/testtone', { channel: 'left' }]]);
    // listening: Off hides the rest, and no room is kept for it (D182)
    const rx = '#nxaurx > *';
    await until(async () => await page.$('#nxaulisten') !== null || await page.textContent('#nxaurx'), 'Audio-reactive is read');
    const vis = () => page.evaluate(() => Array.from(document.querySelectorAll('#nxaurx > .nx-row')).map((r) => [r.getAttribute('data-key'), r.getClientRects().length ? 'visible' : 'hidden']));
    const listenAt = () => at(page, '#nxauout > *, #nxaurx [data-key="au-listen"]');
    const rxRows = () => page.evaluate(stacked, '#nxaurx > *');
    assert.deepStrictEqual((await vis()).filter((v) => v[1] === 'visible').map((v) => v[0]), ['au-listen'], 'off: only Listening is shown');
    box = await listenAt();
    near(await page.evaluate(stacked, '#nxaurx, #nxaurx ~ .nx-cap'), 'off: Tempo right after Listening');
    await page.click('#nxaulisten button[data-v="true"]');
    await says(page, 'The node listens now: levels only, no sound is kept.');
    assert.deepStrictEqual(taken(), [['/api/sound', { on: true }]]);
    await until(async () => (await vis()).filter((v) => v[1] === 'visible').map((v) => v[0]).join() === 'au-listen,au-source,au-device,au-gain,au-osc_render,au-osc_state,au-level' || await vis(), 'on: the capture rows are shown');
    assert.deepStrictEqual(await listenAt(), box, 'listening on moves nothing above it');
    assert.deepStrictEqual((await rxRows()).filter((g) => g !== 0), [], 'the capture rows stand directly under Listening');
    box = await at(page, rx);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxaugain option')).map((x) => x.value)), ['-24', '-18', '-12', '-6', '0', '6', '12', '18', '24'], 'the gain is a menu');
    const cfg = async () => (await get('/api/sound')).config;
    // the source, between the ones the Owner allowed (the node's own), put back
    assert.strictEqual((await post('/api/sound', { allowed: ['device', 'osc'] })).status, 200, 'a second source allowed');
    await until(async () => await page.evaluate(() => { const s = document.getElementById('nxausource'); return s.options.length === 2 && !s.disabled; }) || 'not yet', 'the source has two choices');
    await page.selectOption('#nxausource', 'osc');
    await says(page, 'The source is levels sent in over OSC.');
    assert.deepStrictEqual(taken(), [['/api/sound/source', { source: 'osc' }]]);
    assert.strictEqual((await cfg()).source, 'osc');
    await page.selectOption('#nxausource', 'device');
    await says(page, 'The source is the capture device.');
    assert.deepStrictEqual(taken(), [['/api/sound/source', { source: 'device' }]]);
    // the capture device and its input (faked: the harness has no sound card), put back
    fake.snd = { device: '', channel: 'mix' };
    await until(async () => await page.evaluate(() => document.querySelectorAll('#nxaudevice option').length === 2) || 'not yet', 'the capture device is listed');
    await page.selectOption('#nxaudevice', 'hw:9');
    await says(page, 'Capture device chosen.');
    assert.deepStrictEqual(taken(), [['/api/sound', { device: 'hw:9' }]]);
    await until(async () => (await vis()).some((v) => v[0] === 'au-channel' && v[1] === 'visible') || await vis(), 'its inputs are shown');
    assert.deepStrictEqual((await at(page, '#nxaurx > :not([data-key="au-channel"])')).slice(0, 3), box.slice(0, 3), 'a capture device chosen moves nothing above its input');
    assert.deepStrictEqual((await rxRows()).filter((g) => g !== 0), [], 'its input stands directly under it');
    await page.selectOption('#nxauchannel', '1');
    await says(page, 'Input chosen.');
    assert.deepStrictEqual(taken(), [['/api/sound', { channel: 1 }]]);
    await until(async () => fake.snd.channel === 1 || 'not yet', 'the input is taken');
    await pause(300);
    await page.selectOption('#nxauchannel', 'mix');
    await until(async () => fake.snd.channel === 'mix' || 'not yet', 'the input is put back');
    assert.deepStrictEqual(taken(), [['/api/sound', { channel: 'mix' }]]);
    await page.selectOption('#nxaudevice', '');
    await says(page, 'No capture device.');
    assert.deepStrictEqual(taken(), [['/api/sound', { device: '' }]]);
    // the gain trim and what is sent over OSC (the node's own), each put back
    await page.selectOption('#nxaugain', '6');
    await says(page, 'Gain trim 6 dB.');
    assert.strictEqual((await cfg()).gain_db, 6);
    await page.selectOption('#nxaugain', '0');
    await says(page, 'Gain trim 0 dB.');
    assert.strictEqual((await cfg()).gain_db, 0);
    assert.deepStrictEqual(taken(), [['/api/sound', { gain_db: 6 }], ['/api/sound', { gain_db: 0 }]]);
    for (const [k, id, onSaid, offSaid] of [['osc_render', 'nxaurender', 'Sound goes to the render nodes.', 'Sound no longer goes to the render nodes.'],
      ['osc_state', 'nxaustate', 'Sound goes to the state targets of OSC.', 'Sound no longer goes to the state targets.']]) {
      await page.click('#' + id + ' button[data-v="true"]');
      await says(page, onSaid);
      assert.strictEqual((await cfg())[k], true, k + ' on at the node');
      await pressed(page, '#' + id + ' button[data-v="true"]');
      await page.click('#' + id + ' button[data-v="false"]');
      await says(page, offSaid);
      assert.strictEqual((await cfg())[k], false, k + ' off again');
      const b = {}, c = {};
      b[k] = true;
      c[k] = false;
      assert.deepStrictEqual(taken(), [['/api/sound', b], ['/api/sound', c]]);
    }
    assert.deepStrictEqual(await at(page, rx), box, 'what is sent moves nothing');
    fake.snd = null;
    await page.click('#nxaulisten button[data-v="false"]');
    await says(page, 'The node no longer listens.');
    assert.deepStrictEqual(taken(), [['/api/sound', { on: false }]]);
    await until(async () => (await vis()).filter((v) => v[1] === 'visible').length === 1 || await vis(), 'off again');
    // the tempo: Tap, and Ableton Link as the node has it, on and off again
    await page.click('#nxautap');
    await until(async () => /^Tapped/.test(await page.textContent('#nxaumsg')) || await page.textContent('#nxaumsg'), 'Tap is taken');
    assert.deepStrictEqual(taken(), [['/api/tempo/tap', {}]]);
    assert.match(await page.textContent('#nxautempo [data-key="au-link"]'), /^Ableton Link(Not available on this node|Off|On, no peers)/);
    const linkOn = async () => !!((await get('/api/sound')).link || {}).on;
    await page.click('#nxaulink button[data-v="true"]');
    await says(page, 'The node follows a Link session when there is one.');
    assert.strictEqual(await linkOn(), true, 'Link on at the node');
    await pressed(page, '#nxaulink button[data-v="true"]');
    await page.click('#nxaulink button[data-v="false"]');
    await says(page, 'The node no longer follows Link.');
    assert.strictEqual(await linkOn(), false, 'Link off again');
    assert.deepStrictEqual(taken(), [['/api/tempo/link', { on: true }], ['/api/tempo/link', { on: false }]]);
    // a test tone while something plays is asked first (the node's answer faked: a clip is loaded)
    fake.loaded = true;
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => d.player.loaded === true)) || 'no', 'the fake is in place');
    await pause(1500);
    await guarded(page, '#nxautone-right', 'au-tone');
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
    // a shader file through the node's real upload, removed again with its delete
    const realSh = async () => ((await get('/api/shaders')).shaders || []).filter((x) => x.id === 'nxtest-gen.fs');
    await page.setInputFiles('#nxshffile', [{ name: 'nxtest-gen.fs', mimeType: 'text/plain', buffer: Buffer.from(GENERATOR) }]);
    await says(page, 'Added nxtest-gen. No controls. Checked when first played.');
    assert.deepStrictEqual(taken().map((s) => [s[0], s[1].action, s[1].name]), [['/api/shaders', 'upload', 'nxtest-gen.fs']]);
    assert.strictEqual((await realSh()).length, 1, 'the node has the shader');
    assert.strictEqual((await post('/api/shaders', { action: 'delete', id: 'nxtest-gen.fs' })).status, 200, 'the shader is deleted');
    assert.strictEqual((await realSh()).length, 0, 'and gone');
    const cfgNow = async () => (await get('/api/shaders')).config;
    const guardWas = (await cfgNow()).guard !== false;
    await page.click('#nxshfguard button[data-v="' + !guardWas + '"]');
    await until(async () => (await cfgNow()).guard === !guardWas || 'not yet', 'Skip heavy ones is saved');
    await page.click('#nxshfguard button[data-v="' + guardWas + '"]');
    await until(async () => (await cfgNow()).guard === guardWas || 'not yet', 'and put back');
    assert.deepStrictEqual(taken().map((s) => [s[0], s[1].action, s[1].guard]), [['/api/shaders', 'config', !guardWas], ['/api/shaders', 'config', guardWas]]);
    const varyWas = (await cfgNow()).vary !== false;
    await page.click('#nxshfvary button[data-v="' + !varyWas + '"]');
    await until(async () => (await cfgNow()).vary === !varyWas || 'not yet', 'Vary each round is saved');
    await pressed(page, '#nxshfvary button[data-v="' + !varyWas + '"]');
    await page.click('#nxshfvary button[data-v="' + varyWas + '"]');
    await until(async () => (await cfgNow()).vary === varyWas || 'not yet', 'and put back');
    assert.deepStrictEqual(taken().map((s) => s[1]), [{ action: 'config', vary: !varyWas }, { action: 'config', vary: varyWas }]);
    await page.selectOption('#nxshfdwell', '60');
    await until(async () => (await cfgNow()).dwell === 60 || 'not yet', 'each shader stays a minute');
    await says(page, 'Each shader stays 1 minute.');
    assert.deepStrictEqual(taken(), [['/api/shaders', { action: 'config', dwell: 60 }]]);
    // the flash limit: off is asked first, with the reason; on is not
    assert.strictEqual((await cfgNow()).faster, false, 'the flash limit starts on');
    box = await at(page, '#nxpg-shaders .nx-row');
    await guarded(page, '#nxshfflashbtn', 'shf-flash');
    assert.strictEqual(await page.textContent('#nxshfflash .nx-ask .nx-q'), 'Turn the flash limit off?' + EPILEPSY);
    await page.click('[data-keep="shf-flash"]');
    await says(page, 'The flash limit stays on.');
    assert.deepStrictEqual(taken(), []);
    await guarded(page, '#nxshfflashbtn', 'shf-flash');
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

    // -- a long question is read whole at every width and moves nothing: the AV output with the node's own words,
    // Reset picture, the flash limit --
    resetFakes();
    fake.out.av.costs = AV_COSTS;
    for (const [w, h] of [[320, 760], [360, 800], [390, 844], [600, 800], [820, 1180]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const [p, press, key, words, label] of [['output', '#nxoutav', 'oc-av', 'Turn the AV output on?' + AV_COSTS.join(' '), 'Turn on'],
        ['output', '#nxout-reset', 'out-reset', 'Reset the picture?Opacity, size, position, flip, rotate and speed go back to normal.', 'Reset'],
        ['shaders', '#nxshfflashbtn', 'shf-flash', 'Turn the flash limit off?' + EPILEPSY, 'Turn off']]) {
        await open(page, p);
        await until(async () => await page.evaluate(([s, t]) => { const b = document.querySelector(s); return !!b && !b.disabled && b.textContent === t; }, [press, label]) || 'not read', press + ' is ready');
        await pause(400);
        const was = await at(page, ROWS(p));
        await page.evaluate((s) => document.querySelector(s).click(), press);
        await until(async () => await page.$('[data-keep="' + key + '"]') !== null || 'no question', key + ' is asked at ' + w + ' px');
        await pause(200);
        assert.deepStrictEqual(await at(page, ROWS(p)), was, key + ': opening the question moves nothing at ' + w + ' px');
        assert.strictEqual(await page.textContent('[data-key="' + key + '"] .nx-ask .nx-q'), words, key + ': its words');
        assert.deepStrictEqual(await page.evaluate(notWhole, '[data-key="' + key + '"] .nx-ask .nx-q b, [data-key="' + key + '"] .nx-ask .nx-q i, [data-key="' + key + '"] .nx-ask .nx-btn'), [], key + ': read whole at ' + w + ' px');
        // (its words end at a clean edge: no heading or row under the asking row peeks out from under them, the
        // heading of the next group and its first row after Reset picture, the last row of Picture)
        const peek = await page.evaluate((k) => {
          const a = document.querySelector('[data-keep="' + k + '"]').closest('.nx-qover'), q = a.querySelector('.nx-q').getBoundingClientRect(), top = a.getBoundingClientRect().bottom, out = [];
          if (getComputedStyle(a.querySelector('.nx-q')).backgroundColor === 'rgba(0, 0, 0, 0)') out.push('not opaque');
          a.closest('.nx-pg').querySelectorAll('.nx-cap, .nx-row, .nx-padmsg, .nx-pair').forEach((n) => {
            if (n.contains(a)) return;
            const r = n.getBoundingClientRect();
            if (r.height && r.top >= top - 1 && r.top < q.bottom - 1 && r.bottom > q.bottom + 1) out.push((n.getAttribute('data-key') || n.textContent.slice(0, 20)) + ' peeks ' + Math.round(r.bottom - q.bottom) + ' px');
          });
          return out;
        }, key);
        assert.deepStrictEqual(peek, [], key + ': its words end at a clean edge at ' + w + ' px');
        if (w === 360 && key === 'out-reset') console.log('    360 px: Reset picture\'s words reach down ' + await page.evaluate(() => document.querySelector('[data-key="out-reset"] .nx-qover .nx-q').style.minHeight || 'as built'));
        await keepIt(page, key);
        await until(async () => await page.$('[data-keep="' + key + '"]') === null || 'still asked', key + ' is kept');
      }
    }
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');

    // -- narrow widths: a menu stands under its name and shows its value, no line is cut, a title may take two lines --
    assert.strictEqual((await post('/api/sound', { on: true })).status, 200);
    fake.snd = { device: 'hw:9', channel: 'mix' };
    for (const [w, h] of [[320, 760], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['output', 'audio', 'shaders']) {
        await open(page, p);
        if (p === 'audio') await until(async () => (await vis()).some((v) => v[0] === 'au-channel' && v[1] === 'visible') || await vis(), 'the capture rows are shown');
        if (p === 'output') await until(async () => await page.$('#nxoutconnpick') !== null || 'not read', 'the output is read');
        await pause(500);
        assert.deepStrictEqual(await page.evaluate(narrowMenus, '#nxpg-' + p + ' select'), [], p + ': each menu shows its value at ' + w + ' px');
        assert.deepStrictEqual(await page.evaluate(notWhole, '#nxpg-' + p + ' .nx-row .nx-n i, #nxpg-' + p + ' .nx-padmsg, #nxpgtitle'), [], p + ': no line is cut at ' + w + ' px');
      }
      // (the longest message of these pages, read whole; another value of a menu moves nothing)
      await open(page, 'audio');
      await pressed(page, '#nxaulisten button[data-v="true"]');
      await page.click('#nxaulisten button[data-v="false"]');
      await says(page, 'The node no longer listens.');
      await page.click('#nxaulisten button[data-v="true"]');
      await says(page, 'The node listens now: levels only, no sound is kept.');
      assert.deepStrictEqual(await page.evaluate(notWhole, '#nxaumsg'), [], 'the message is read whole at ' + w + ' px');
      await until(async () => (await vis()).some((v) => v[0] === 'au-channel' && v[1] === 'visible') || await vis(), 'on again');
      await pause(400);
      box = await at(page, ROWS('audio'));
      await page.selectOption('#nxaugain', '-24');
      await says(page, 'Gain trim -24 dB.');
      await page.selectOption('#nxauoutdev', 'alsa/usb');
      await says(page, 'Sound output: alsa/usb.');
      assert.deepStrictEqual(await at(page, ROWS('audio')), box, 'another value of a menu moves nothing at ' + w + ' px');
      await page.selectOption('#nxaugain', '0');
      await says(page, 'Gain trim 0 dB.');
      await page.selectOption('#nxauoutdev', 'auto');
      await says(page, 'Sound output: Automatic.');
    }
    fake.snd = null;
    assert.strictEqual((await post('/api/sound', { on: false })).status, 200);
    taken();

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

    // -- a picture out of sight is said on Play, in the place of Live: no new line, nothing moves --
    {
      const pp = await ctx.newPage();
      pages.push(pp);
      require('./routes').patchUnroute(pp);
      watch(pp, 'Play');
      await fakes(pp);
      fake.loaded = true;
      await pp.setViewportSize({ width: 320, height: 640 });
      await pp.goto(base + '/next.html');
      await ready(pp);
      await until(async () => (await pp.textContent('#nxnowstate')) === 'Live' || await pp.textContent('#nxnowstate'), 'Live');
      const now = await at(pp, '#nxnow, #nxnow .nx-tc, #nxnowname');
      for (const [m, said] of [[{ opacity: 0 }, 'Opacity 0%'], [{ opacity: 100, size: 1 }, 'Size 1%'], [{ opacity: 100, size: 100 }, 'Live']]) {
        Object.assign(fake.mix, m);
        await until(async () => (await pp.textContent('#nxnowstate')) === said || await pp.textContent('#nxnowstate'), 'Play says ' + said);
        assert.deepStrictEqual(await at(pp, '#nxnow, #nxnow .nx-tc, #nxnowname'), now, said + ' moves nothing');
        assert.deepStrictEqual(await pp.evaluate(notWhole, '#nxnow .nx-tc'), [], said + ' is read whole at 320 px');
      }
      fake.loaded = false;
      await pp.close();
    }

    // -- remote support as the Owner (the node's answer faked): the output is changed in the room; listening, Link,
    // what is sent over OSC, the input and a switch to the capture device are greyed as the node refuses them --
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
      // listening on (in the room), a capture device chosen
      assert.strictEqual((await post('/api/sound', { on: true })).status, 200);
      fake.snd = { device: 'hw:9', channel: 'mix' };
      await until(async () => await rp.evaluate(() => document.querySelector('#nxaurx [data-key="au-channel"]').getClientRects().length > 0) || 'not shown', 'the input is shown');
      await greyed(rp, '#nxaurender button[data-v="true"]', 'to render nodes on is greyed');
      await rp.click('#nxaurender button[data-v="true"]', { force: true });
      await says(rp, 'Not through remote support: sending levels is switched on in the room.');
      await greyed(rp, '#nxaustate button[data-v="true"]', 'to state targets on is greyed');
      await greyed(rp, '#nxauchannel', 'the input is greyed while listening');
      // a source that is not the capture device: switching to it is greyed, saying why
      fake.snd.source = 'osc';
      await until(async () => await rp.evaluate(() => { const o = document.querySelector('#nxausource option[value="device"]'); return !!o && o.disabled; }) || 'not greyed', 'the capture device as the source is greyed');
      assert.strictEqual(await rp.textContent('#nxaurx [data-key="au-source"] i'), 'The capture device is chosen in the room');
      assert.strictEqual(await rp.isDisabled('#nxausource'), false, 'the other sources stay');
      fake.snd = null;
      assert.strictEqual((await post('/api/sound', { on: false })).status, 200);
      assert.deepStrictEqual(rs, [], 'nothing was sent');
      await rp.unroute(/\/api\/status(\?|$)/);
      await rp.close();
    }

    // -- an Operator: the picture, FX files, the sound output, the source, Tap, Auto and the flash limit back on;
    // the rest greyed, saying why --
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
        assert.deepStrictEqual(os.splice(0), [], 'no refused control sent anything');
        // the flash limit: an Operator turns it back on (the Owner turned it off), never off
        assert.strictEqual((await post('/api/shaders', { action: 'config', faster: true })).status, 200, 'the Owner turns the flash limit off');
        await open(pg, 'shaders');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: shader files and Auto. The owner turns the flash limit off.');
        await until(async () => (await pg.textContent('#nxshfflashbtn')) === 'Turn on' || await pg.textContent('#nxshfflash'), 'the flash limit is read');
        assert.notStrictEqual(await pg.getAttribute('#nxshfflashbtn', 'aria-disabled'), 'true', 'an Operator turns it on');
        await pg.click('#nxshfflashbtn');
        await says(pg, 'The flash limit is on.');
        await until(async () => (await get('/api/shaders')).config.faster === false || 'not yet', 'the flash limit is on again at the node');
        assert.deepStrictEqual(os.splice(0), [['/api/shaders', { action: 'config', faster: false }]]);
        await until(async () => (await pg.textContent('#nxshfflashbtn')) === 'Turn off' || 'not yet', 'the button says Turn off');
        await greyed(pg, '#nxshfflashbtn', 'turning the flash limit off is the Owner\'s');
        await pg.click('#nxshfflashbtn', { force: true });
        await says(pg, 'The owner turns the flash limit off.');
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
    if (before.sound) {
      await quiet(post('/api/sound', { on: before.sound.on, allowed: before.sound.allowed, gain_db: before.sound.gain_db, osc_render: before.sound.osc_render, osc_state: before.sound.osc_state }));
      await quiet(post('/api/sound/source', { source: before.sound.source }));
    }
    await quiet(post('/api/tempo/link', { on: before.link }));
    await quiet(post('/api/effects/library', { action: 'delete', id: 'nxtest-real.fs' }));
    await quiet(post('/api/shaders', { action: 'delete', id: 'nxtest-gen.fs' }));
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
