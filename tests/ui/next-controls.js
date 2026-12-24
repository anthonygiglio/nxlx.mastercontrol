// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Play screen, the Controls page (D167, mctl/web/next.html): the controls of the shader that plays,
// Save, Save as preset, Reset, Preset and Audio-reactive, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (the checks open pages of their own with them, so the caller's page is not moved)
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-controls.js   (needs playwright and a Chromium)
//
// What is held: Controls is the third page of Play, beside Live and FX. With a clip playing it says so in one line and
// its buttons are greyed; with a shader of every kind of input playing (uploaded for the test) it has Speed, Colour
// turn and Brightness, then a row for each input with the right control and its knob's number (1 to 8, as the node
// counts them), and each control sends the value of its kind (POST /api/shaders/values) and the node has it. In a
// drag of 1.5 s no two requests leave within 100 ms, and the last value goes last. The line names where Save writes
// before the tap; Save always asks in place (Keep keeps; the confirm is tapped after its half second); from no preset it
// writes the default; after a change the node keeps the preset the values came from, marked changed (/api/shaders and
// the status), and the menu says Changed in its own room. Save as preset names a new one at the top, reads the list
// again and asks over a name the shader has, keeps its button's width as the name is typed, and says so at the
// node's limit of 16. Preset holds the name picked until the node names it, goes back when a pick fails, and a
// restart without a preset drops the one before; Reset puts the file's values and the three controls back.
// Audio-reactive (the node's one sound mapping) goes on for one control from its popup, moves to another, goes off,
// and Off takes off a mapping of a control this shader does not have. A Guest (a real one) sees the values greyed, is
// told why on a tap, and applies a preset; the node refuses it a value. A presenter (the status's word rewritten: the
// harness has no support tunnel) moves values and has no Save. A value the node refuses is said and goes back; two
// devices agree on the preset and on Save's target; another shader in the middle of a drag gets nothing of it.
// Nothing on the page moves when a control changes state, a question is asked or a name is typed (the rectangles are
// compared), the buttons stay in view while the rows scroll, and the page holds at 390 x 844, 820 x 1180, 1440 x 900,
// 1180 x 820, 360 x 800, 320 x 700 and 600 x 960 in the dark, light and night looks. Every row is one line, under 760
// one of 46 to 56 px (an event's button keeps 56); at 360 x 800 six rows stand whole in the list's box; where the
// page has room Preset shares the line of the buttons.
// No request for values is sent while nothing is moved. The sound mapping, the look, the guests' lock and the
// shaders module are put back; the uploaded shader (and with it its presets) is deleted.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const OPEN_GUARD = 500;
const AID = 'nxlx-controls-test.fs';
// one input of every kind the node takes, as tests/ui/panel.test.js has them
const ALL = '/*{"DESCRIPTION": "Every kind of control, for the browser test of the new panel.", "COST": "low: no loop", "INPUTS": [' +
  '{"NAME": "level", "TYPE": "float", "MIN": 0.0, "MAX": 2.0, "DEFAULT": 0.5, "LABEL": "Level"},' +
  '{"NAME": "lit", "TYPE": "bool", "DEFAULT": false, "LABEL": "Lit"},' +
  '{"NAME": "mode", "TYPE": "long", "VALUES": [0, 2, 5], "LABELS": ["None", "Two", "Five"], "DEFAULT": 2, "LABEL": "Mode"},' +
  '{"NAME": "count", "TYPE": "long", "MIN": 1, "MAX": 6, "DEFAULT": 3, "LABEL": "Count"},' +
  '{"NAME": "tint", "TYPE": "color", "DEFAULT": [1.0, 0.5, 0.25, 1.0], "LABEL": "Tint"},' +
  '{"NAME": "spot", "TYPE": "point2D", "DEFAULT": [0.5, 0.5], "MIN": [0.0, 0.0], "MAX": [1.0, 1.0], "LABEL": "Spot"},' +
  '{"NAME": "bang", "TYPE": "event", "LABEL": "Flash"},' +
  '{"NAME": "steps", "TYPE": "float", "MIN": 1.0, "MAX": 6.0, "DEFAULT": 3.0, "LABEL": "Steps"}]}*/\n' +
  'void main() {\n    float v = 0.0;\n    for (int i = 0; i < 6; i++) { if (float(i) < steps) { v += level; } }\n' +
  '    gl_FragColor = vec4(tint.rgb * v + vec3(spot, float(mode + count)), (lit || bang) ? 1.0 : 0.5);\n}\n';

/* eslint-disable no-undef */
// Where the parts of Play and of Controls are, to see that nothing moved.
// (a tap far down scrolls the screen to it: the places are taken as if nothing were scrolled, so what is compared is the layout)
function places() {
  const scrolled = (el) => { let s = 0; for (let p = el.parentElement; p; p = p.parentElement) s += p.scrollTop; return s; };
  const b = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top + scrolled(el)), Math.round(r.width), Math.round(r.height)]; };
  const $ = (id) => document.getElementById(id);
  const top = ['nxshacts', 'nxshask', 'nxshnamerow'].map($).filter((x) => !x.hidden)[0];
  return { main: b($('nxmain')), now: b($('nxnow')), mode: b($('nxmode')), top: b(top), msg: b($('nxshmsg')), preset: b($('nxshpreset').parentNode),
    rows: Array.from(document.querySelectorAll('#nxshrows > .nx-row')).map(b) };
}
// Every part of Controls inside the window's width, and each row reached by scrolling the page.
function fits() {
  const w = window.innerWidth, out = [];
  document.querySelectorAll('#nxm-controls *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (r.right > w + 0.5 || r.left < -0.5) out.push((el.id || el.className || el.tagName) + ' is wider than the window');
  });
  return out;
}
function rowsShown() {
  return Array.from(document.querySelectorAll('#nxshrows > .nx-shrow')).map((r) => {
    const c = r.querySelector('input, select, .nx-seg, .nx-shev');
    const kind = !c ? '' : c.classList.contains('nx-seg') ? 'switch' : c.classList.contains('nx-shev') ? 'button' : c.tagName === 'SELECT' ? 'menu' : c.type;
    const name = (r.querySelector('label, .nx-shl') || r.querySelector('.nx-shev') || {}).textContent;
    return [r.querySelector('.nx-sn').textContent, name, kind, !!r.querySelector('.nx-shar')];
  });
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // (the Guest's refusals, asked on purpose, and the node's errors answered here on purpose)
  const expected = /the server responded with a status of (403 \(Forbidden\)|500 \(Internal Server Error\)|409 \(Conflict\))/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  watch(page, 'Controls');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
  const until = async (want, what, ms) => {          // (polled from here, one look at a time: an async predicate of waitForFunction never polls)
    const end = Date.now() + (ms || 15000);
    let last = null;
    for (;;) {
      last = await want();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(150);
    }
  };
  const says = (text, ms, pg) => until(async () => (await status(pg)) === text || await status(pg), 'the status line should say ' + JSON.stringify(text), ms || 8000);
  const line = (pg) => (pg || page).textContent('#nxshmsg');
  const sent = [], stamps = [];             // (stamps: when each request for values left, to hold the gap between them)
  const track = (pg, into, at) => pg.on('request', (q) => {
    if (q.method() === 'POST' && /\/api\/(shaders\/(values|preset|presets)|sound\/map)$/.test(q.url())) {
      into.push([new URL(q.url()).pathname, q.postDataJSON()]);
      if (at && /\/values$/.test(q.url())) at.push(Date.now());
    }
  });
  track(page, sent, stamps);
  const taken = (path) => sent.splice(0).filter((x) => !path || x[0] === path);
  const VALUES = '/api/shaders/values';
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxnowstate').textContent !== '', null, { timeout: 10000 });
  const toControls = async (pg) => {
    await (pg || page).click('#nxmode [data-m="controls"]');
    await (pg || page).waitForSelector('#nxm-controls:not([hidden])', { timeout: 5000 });
  };
  const playing = async () => (await get('/api/shaders')).playing;
  const nodeHas = (name, v) => until(async () => { const p = await playing(); const x = p && p.values[name]; return JSON.stringify(x) === JSON.stringify(v) || x; }, 'the node should have ' + name + ' ' + JSON.stringify(v));
  const setRange = (pg, id, v) => pg.evaluate(([i, x]) => { const el = document.getElementById(i); el.value = String(x); el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); }, [id, v]);
  // (a value still on its way is merged with the next one into one request, so a request holds the wanted values among others)
  const has = (body, want) => body.id === want.id && ['values', 'controls'].every((k) => Object.keys(want[k] || {}).every((n) => body[k] && JSON.stringify(body[k][n]) === JSON.stringify(want[k][n])));
  const lastValues = async (want, what) => {
    await until(() => sent.some((x) => x[0] === VALUES && has(x[1], want)) || sent.slice(-3), what + ' sends ' + JSON.stringify(want));
    taken();
  };
  const shaderRow = async () => (await get('/api/shaders')).shaders.find((s) => s.id === AID);
  const chosen = (pg) => (pg || page).evaluate(() => { const s = document.getElementById('nxshpreset'); return [s.value, document.getElementById('nxshchanged').classList.contains('nx-on')]; });
  const saveTo = (pg) => (pg || page).getAttribute('#nxshsave', 'aria-label');
  // the confirming Save takes no tap for half a second after the question: wait that out, then tap it
  const confirm = async (pg) => { await (pg || page).waitForSelector('#nxshask:not([hidden])'); await pause(OPEN_GUARD + 100); await (pg || page).click('#nxshsaveyes'); };

  const before = { shaders: (await get('/api/modules')).modules.some((m) => m.id === 'shaders' && m.enabled), map: (await get('/api/sound')).config.map,
    theme: (await get('/api/theme')).theme, locked: (await get('/api/status')).guest_controls.locked === true };
  let guestId = null;
  try {
    if (!before.shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    if (before.locked) assert.strictEqual(await post('/api/guests', { locked: false }), 200);
    assert.strictEqual(await post('/api/sound/map', { on: false, input: '', source: 'level', rest: 0, depth: 0.5, smooth: 1.5 }), 200);
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);       // (the harness starts its player at the first play)
    await until(async () => (await get('/api/status')).player.path ? true : 'no clip yet', 'the clip plays');

    await page.goto(base + '/next.html#play');
    await ready(page);
    // -- the third page of Play, beside Live and FX --
    assert.deepStrictEqual(await page.$$eval('#nxmode button', (bs) => bs.map((b) => b.textContent)), ['Live', 'FX', 'Controls']);
    const modeBox = await page.evaluate(() => { const r = document.getElementById('nxmode').getBoundingClientRect(); return [r.top, r.height]; });
    await toControls();
    assert.deepStrictEqual(await page.evaluate(() => { const r = document.getElementById('nxmode').getBoundingClientRect(); return [r.top, r.height]; }), modeBox, 'the line of Live, FX and Controls does not move');
    assert.strictEqual(await page.getAttribute('#nxmode [data-m="controls"]', 'aria-pressed'), 'true');

    // -- a clip plays: one line says so; the page and its buttons keep their place, greyed --
    await page.waitForFunction(() => document.querySelector('#nxshrows i') && document.querySelector('#nxshrows i').textContent === 'No shader is playing.', null, { timeout: 10000 });
    assert.strictEqual(await page.locator('#nxshrows > .nx-row').count(), 1, 'one line');
    for (const id of ['nxshreset', 'nxshsaveas', 'nxshsave', 'nxshpreset']) assert.strictEqual(await page.isDisabled('#' + id), true, id + ' is greyed');
    const idle = await page.evaluate(places);
    assert.deepStrictEqual(taken(VALUES), [], 'nothing is sent while nothing is moved');

    // -- a shader with one input of every kind --
    assert.strictEqual(await post('/api/shaders', { action: 'upload', name: AID, source: ALL }), 200);
    assert.strictEqual(await post('/api/shaders/play', { id: AID }), 200);
    await page.waitForSelector('#nxsh-in-0', { timeout: 10000 });
    const shown = await page.evaluate(places);
    for (const k of ['main', 'now', 'mode', 'top', 'msg', 'preset']) assert.deepStrictEqual(shown[k], idle[k], k + ' stays where it was when the shader came');
    assert.deepStrictEqual(await page.evaluate(rowsShown), [
      ['', 'Speed', 'range', false], ['', 'Colour turn', 'range', false], ['', 'Brightness', 'range', false],
      ['1', 'Level', 'range', true], ['2', 'Lit', 'switch', false], ['3', 'Mode', 'menu', false], ['4', 'Count', 'range', false],
      ['', 'Tint', 'color', false], ['', 'Spot X', 'range', false], ['', 'Spot Y', 'range', false], ['5', 'Flash', 'button', false],
      ['6', 'Steps', 'range', true]], 'a row an input, by its type, with the knob numbers of the node (colours and points have none)');
    for (const id of ['nxshreset', 'nxshsaveas', 'nxshsave']) assert.strictEqual(await page.isDisabled('#' + id), false, id);
    assert.strictEqual(await page.$eval('#nxsh-in-0', (e) => [e.min, e.max, e.value].join(' ')), '0 2 0.5', 'Level has its range and value');
    assert.strictEqual(await page.textContent('#nxsh-in-0-row output'), '0.5');
    assert.deepStrictEqual(await page.$$eval('#nxsh-in-2 option', (os) => os.map((x) => [x.value, x.textContent])), [['0', 'None'], ['2', 'Two'], ['5', 'Five']]);
    assert.strictEqual(await page.$eval('#nxsh-in-2', (e) => e.value), '2');
    assert.strictEqual(await page.$eval('#nxsh-in-4', (e) => e.value), '#ff8040', 'the colour as it is');
    assert.strictEqual(await page.textContent('#nxshpreset option:checked'), 'None', 'the values came from no preset');
    // (each target of the page: 44 px or more, 56 for what acts on the picture)
    const small = await page.evaluate(() => Array.from(document.querySelectorAll('#nxm-controls button, #nxm-controls select, #nxm-controls input')).filter((x) => x.getClientRects().length)
      .map((x) => [x.id || x.textContent, Math.round(x.getBoundingClientRect().height)]).filter((x) => x[1] < 44));
    assert.deepStrictEqual(small, [], 'nothing under 44 px tall');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxshrows > .nx-shrow')).filter((r) => r.id !== 'nxsh-in-6-row')
      .map((r) => [r.id, Math.round(r.getBoundingClientRect().height)]).filter((x) => x[1] < 46 || x[1] > 56)), [], 'every row one line of 46 to 56 px at 390');
    assert.ok(await page.$eval('#nxsh-in-6', (e) => e.getBoundingClientRect().height >= 56), 'the event button is a live action, 56 px');

    // -- each kind sends its value, and the node has it --
    await setRange(page, 'nxsh-in-0', 1.5);
    await lastValues({ id: AID, values: { level: 1.5 } }, 'a number');
    await nodeHas('level', 1.5);
    let moved = await page.evaluate(places);
    assert.deepStrictEqual(moved, shown, 'a value moves nothing');
    await page.click('#nxsh-in-1 [data-v="true"]');
    await lastValues({ id: AID, values: { lit: true } }, 'a switch');
    await nodeHas('lit', true);
    assert.strictEqual(await page.getAttribute('#nxsh-in-1 [data-v="true"]', 'aria-pressed'), 'true');
    await page.selectOption('#nxsh-in-2', '5');
    await lastValues({ id: AID, values: { mode: 5 } }, 'a menu');
    await nodeHas('mode', 5);
    await setRange(page, 'nxsh-in-3', 5);
    await lastValues({ id: AID, values: { count: 5 } }, 'a whole number');
    await page.evaluate(() => { const c = document.getElementById('nxsh-in-4'); c.value = '#00ff00'; c.dispatchEvent(new Event('input')); c.dispatchEvent(new Event('change')); });
    await lastValues({ id: AID, values: { tint: [0, 1, 0, 1] } }, 'a colour');
    await nodeHas('tint', [0, 1, 0, 1]);
    await setRange(page, 'nxsh-in-5x', 0.25);
    await lastValues({ id: AID, values: { spot: [0.25, 0.5] } }, 'a point, across');
    await setRange(page, 'nxsh-in-5y', 0.75);
    await lastValues({ id: AID, values: { spot: [0.25, 0.75] } }, 'and down');
    await nodeHas('spot', [0.25, 0.75]);
    await page.click('#nxsh-in-6');
    await lastValues({ id: AID, values: { bang: true } }, 'an event');
    await setRange(page, 'nxsh-c-speed', 2);
    await lastValues({ id: AID, controls: { speed: 2 } }, 'Speed');
    await until(async () => (await playing()).controls.speed === 2 || (await playing()).controls, 'the node has Speed 2');
    await setRange(page, 'nxsh-c-hue', 90);
    await lastValues({ id: AID, controls: { hue: 90 } }, 'Colour turn');
    assert.strictEqual(await page.textContent('#nxsh-c-hue-row output'), '+90°');
    moved = await page.evaluate(places);
    assert.deepStrictEqual(moved, shown, 'no control that changed moved anything');

    // -- a drag: one request at a time, never two within 100 ms, and the last value always --
    await pause(400);
    taken();
    stamps.length = 0;
    const steps = await page.evaluate(() => new Promise((done) => {
      const el = document.getElementById('nxsh-in-7');
      el.dispatchEvent(new PointerEvent('pointerdown'));
      let n = 0;
      const t = setInterval(() => {
        n++;
        el.value = String(1 + 4 * n / 150);
        el.dispatchEvent(new Event('input'));
        if (n >= 150) { clearInterval(t); el.dispatchEvent(new Event('change')); done(n); }
      }, 10);
    }));
    assert.strictEqual(steps, 150);
    await until(() => sent.some((x) => x[0] === VALUES && x[1].values && x[1].values.steps === 5) || sent.slice(-2), 'the last value of the drag goes');
    await pause(400);
    const drag = taken(VALUES);
    assert.ok(drag.length >= 2 && drag.length < 150, 'a drag of 150 moves is not one request a move: ' + drag.length);
    const gaps = stamps.slice(1).map((s, k) => s - stamps[k]);
    assert.ok(Math.min.apply(null, gaps) >= 90, 'no two requests within 100 ms: ' + gaps.join(' '));
    assert.deepStrictEqual(drag[drag.length - 1][1], { id: AID, values: { steps: 5 } }, 'and the last value last');
    await nodeHas('steps', 5);

    // -- Save, from no preset: the line names the default before the tap, and Save asks first --
    assert.deepStrictEqual(await chosen(), ['', false], 'the values came from no preset');
    await until(async () => (await line()) === 'Save writes to the default.' || await line(), 'the line says where Save writes');
    assert.strictEqual(await saveTo(), 'Save to the default');
    await page.click('#nxshsave');
    await page.waitForSelector('#nxshask:not([hidden])');
    assert.strictEqual(await page.textContent('#nxshaskwhat'), 'Save as the default?');
    assert.strictEqual(await page.textContent('#nxshaskwhy'), 'A plain Play starts with these values.');
    assert.strictEqual(await page.isHidden('#nxshacts'), true);
    const asking = await page.evaluate(places);
    assert.deepStrictEqual(asking.top, shown.top, 'the question stands in the room of the buttons');
    assert.deepStrictEqual(asking.rows, shown.rows, 'and moves no row');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxshkeep', 'Keep has the cursor, where Save was');
    const keepBox = await page.$eval('#nxshkeep', (e) => { const r = e.getBoundingClientRect(); return r.right; });
    const saveBox = shown.top[0] + shown.top[2];
    assert.ok(Math.abs(keepBox - saveBox) < 2, 'Keep stands at the end, where Save was');
    await page.click('#nxshkeep');
    await until(async () => (await line()) === 'Nothing was saved.' || await line(), 'Keep says nothing was saved');
    assert.deepStrictEqual(taken('/api/shaders/presets'), [], 'and saves nothing');
    await page.click('#nxshsave');
    await confirm();
    await says('Saved as the default.');
    assert.deepStrictEqual(taken('/api/shaders/presets'), [['/api/shaders/presets', { action: 'save', id: AID, name: 'default' }]]);
    assert.deepStrictEqual((await shaderRow()).presets, ['default']);
    await page.waitForFunction(() => document.getElementById('nxshpreset').value === 'default', null, { timeout: 5000 });
    assert.deepStrictEqual(await chosen(), ['default', false]);
    // a value changed: the menu says Changed in its own room, the node says it too, and Save over it asks
    const presetBox = (await page.evaluate(places)).preset;
    await setRange(page, 'nxsh-in-0', 1.0);
    await lastValues({ id: AID, values: { level: 1 } }, 'a number again');
    await until(async () => (await chosen())[1] === true || await chosen(), 'the menu says Changed');
    assert.deepStrictEqual((await page.evaluate(places)).preset, presetBox, 'Changed takes no room of its own');
    await until(async () => { const pl = await playing(); return (pl.from_preset === 'default' && pl.changed === true && pl.preset === null) || pl; }, 'the node keeps the preset the values came from, changed');
    const st = (await get('/api/status')).player;
    assert.deepStrictEqual([st.shader_from_preset, st.shader_changed, st.shader_preset], ['default', true, ''], 'and the status says so, with shader_preset as it was');
    await page.click('#nxshsave');
    await page.waitForSelector('#nxshask:not([hidden])');
    assert.strictEqual(await page.textContent('#nxshaskwhat'), 'Save over the default?');
    await pause(OPEN_GUARD + 100);
    await page.click('#nxshsaveyes');
    await says('Saved as the default.');
    assert.deepStrictEqual(taken('/api/shaders/presets'), [['/api/shaders/presets', { action: 'save', id: AID, name: 'default' }]]);
    await until(async () => (await chosen())[1] === false || await chosen(), 'saved, it is not changed');
    // the preset keeps the values: moved away, then put back by the menu
    await setRange(page, 'nxsh-in-0', 0.2);
    await lastValues({ id: AID, values: { level: 0.2 } }, 'away from the preset');
    await nodeHas('level', 0.2);

    // -- Save as preset: named at the top; a name the shader has asks in place, the list read again first --
    await page.click('#nxshsaveas');
    await page.waitForSelector('#nxshnamerow:not([hidden])');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxshname');
    const naming = await page.evaluate(places);
    assert.deepStrictEqual(naming.top, shown.top, 'the name is typed in the room of the buttons, at the top');
    assert.deepStrictEqual(naming.rows, shown.rows, 'and no row moves');
    const okBox = () => page.$eval('#nxshnameok', (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), Math.round(r.height), e.textContent]; });
    const ok0 = await okBox();
    await page.fill('#nxshname', 'Default');
    assert.deepStrictEqual(await okBox(), ok0, 'the name\'s Save keeps its width, its line and its word as the name is typed');
    await page.fill('#nxshname', 'A name long enough to fill the whole field at 390');
    assert.deepStrictEqual(await okBox(), ok0);
    await page.fill('#nxshname', 'Default');
    await page.press('#nxshname', 'Enter');
    await page.waitForSelector('#nxshask:not([hidden])');
    assert.strictEqual(await page.textContent('#nxshaskwhat'), 'Save over the default?', 'a name the shader has (any letter case) is asked about');
    assert.deepStrictEqual(taken('/api/shaders/presets'), []);
    await page.click('#nxshkeep');
    await page.waitForSelector('#nxshnamerow:not([hidden])');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxshname', 'Keep goes back to the name');
    // a preset made elsewhere that this page has not read yet: the list is read again before the save
    assert.strictEqual(await post('/api/shaders/presets', { action: 'save', id: AID, name: 'Stale' }), 200);
    assert.strictEqual(await page.$$eval('#nxshpreset option', (os) => os.some((o) => o.value === 'Stale')), false, 'the page has not read it yet');
    await page.fill('#nxshname', 'stale');
    await page.click('#nxshnameok');
    await page.waitForSelector('#nxshask:not([hidden])', { timeout: 5000 });
    assert.strictEqual(await page.textContent('#nxshaskwhat'), 'Save over the preset Stale?');
    await page.click('#nxshkeep');
    await page.waitForSelector('#nxshnamerow:not([hidden])');
    await page.fill('#nxshname', 'Low glow');
    await page.press('#nxshname', 'Enter');
    await says('Saved to the preset Low glow.');
    assert.deepStrictEqual(taken('/api/shaders/presets'), [['/api/shaders/presets', { action: 'save', id: AID, name: 'Low glow' }]]);
    assert.deepStrictEqual((await shaderRow()).presets, ['default', 'Stale', 'Low glow']);
    await page.waitForSelector('#nxshacts:not([hidden])');
    await page.waitForFunction(() => document.getElementById('nxshpreset').value === 'Low glow', null, { timeout: 5000 });
    assert.strictEqual(await saveTo(), 'Save to the preset Low glow', 'Save writes to the preset now in use');
    // Cancel and Escape leave the name unsaid
    await page.click('#nxshsaveas');
    await page.fill('#nxshname', 'Never');
    await page.press('#nxshname', 'Escape');
    await page.waitForSelector('#nxshacts:not([hidden])');
    assert.deepStrictEqual(taken('/api/shaders/presets'), []);

    // -- Preset: the name picked is held until the node names it, with no flicker back --
    const held = [];
    const slow = async (route) => { await pause(1200); return route.continue(); };
    await page.route('**/api/shaders/preset', slow);
    await page.selectOption('#nxshpreset', 'default');
    for (let k = 0; k < 20; k++) { held.push((await chosen())[0]); await pause(100); }
    await page.unroute('**/api/shaders/preset', slow);
    assert.deepStrictEqual(held.filter((v) => v !== 'default'), [], 'the menu holds the name picked: ' + held.join());
    assert.deepStrictEqual(taken('/api/shaders/preset'), [['/api/shaders/preset', { id: AID, name: 'default' }]]);
    await nodeHas('level', 1);
    await page.waitForFunction(() => document.getElementById('nxsh-in-0').value === '1', null, { timeout: 8000 });
    await until(async () => (await saveTo()) === 'Save to the default' || await saveTo(), 'Save writes to the preset the node names');
    // a pick that fails goes back to what the node names, and is never Save's target
    const broke = (route) => route.fulfill({ status: 500, json: { error: 'the preset store broke' } });
    await page.route('**/api/shaders/preset', broke);
    await page.selectOption('#nxshpreset', 'Low glow');
    await until(async () => (await line()) === 'The preset store broke' || await line(), 'the failure is said');
    await page.unroute('**/api/shaders/preset', broke);
    assert.deepStrictEqual(await chosen(), ['default', false], 'the menu is back on the node\'s preset');
    assert.strictEqual(await saveTo(), 'Save to the default', 'and Save still writes there');
    taken();
    // played again without a preset, the shader comes from its default (what a plain Play uses), not the one before
    await page.selectOption('#nxshpreset', 'Low glow');
    await until(async () => (await saveTo()) === 'Save to the preset Low glow' || await saveTo(), 'Low glow is on');
    assert.strictEqual(await post('/api/shaders/play', { id: AID }), 200);
    await until(async () => (await saveTo()) === 'Save to the default' || await saveTo(), 'a restart without a preset drops Low glow as the target');
    assert.deepStrictEqual(await chosen(), ['default', false]);
    taken();

    // -- Reset: the file's values and the three controls, live --
    await page.click('#nxshreset');
    await says("Reset to the shader's own values.");
    const reset = taken(VALUES);
    assert.strictEqual(reset.length, 1);
    assert.deepStrictEqual(reset[0][1], { id: AID, values: { level: 0.5, lit: false, mode: 2, count: 3, tint: [1, 0.5, 0.25, 1], spot: [0.5, 0.5], steps: 3 },
      controls: { speed: 1, hue: 0, brightness: 1 } });
    await nodeHas('level', 0.5);
    await page.waitForFunction(() => document.getElementById('nxsh-c-speed').value === '1' && document.getElementById('nxsh-in-1').querySelector('[aria-pressed="true"]').textContent === 'Off', null, { timeout: 8000 });

    // -- Audio-reactive: one control, from its popup; moved to another; off --
    assert.deepStrictEqual(await page.$$eval('.nx-shar', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['false', 'false']);
    await page.click('#nxsh-ar-0');
    await page.waitForSelector('#nxshsound:not([hidden])');
    const sheet = await page.evaluate(() => { const r = document.getElementById('nxshsound').getBoundingClientRect(), p = document.getElementById('nx').getBoundingClientRect(); return [r.top - p.top, r.height - p.height]; });
    assert.deepStrictEqual(sheet, [0, 0], 'the popup fills the panel from the top');
    assert.strictEqual(await page.textContent('#nxshsoundname'), 'Level');
    assert.strictEqual(await page.getAttribute('#nxshsoundoff', 'aria-pressed'), 'true');
    await page.waitForFunction(() => document.querySelectorAll('#nxshsoundsrc option').length === 8, null, { timeout: 5000 });
    assert.deepStrictEqual(await page.$$eval('#nxshsoundsrc option', (os) => os.map((x) => x.textContent)), ['Level', 'Beat', 'Sub', 'Bass', 'Low mid', 'Mid', 'High mid', 'High']);
    await page.selectOption('#nxshsoundsrc', 'beat');
    assert.deepStrictEqual(taken('/api/sound/map'), [], 'a setting of a control that is off waits for On');
    await pause(OPEN_GUARD + 100);
    await page.click('#nxshsoundon');
    await until(async () => { const m = (await get('/api/sound')).config.map; return (m.on && m.input === 'level' && m.source === 'beat') || m; }, 'the node maps the sound on Level');
    assert.deepStrictEqual(taken('/api/sound/map').map((x) => [x[1].on, x[1].input, x[1].source]), [[true, 'level', 'beat']]);
    await page.waitForFunction(() => document.getElementById('nxshsoundon').getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
    // a setting of the control that is on goes at once
    await setRange(page, 'nxshsounddepth', -0.4);
    await until(async () => (await get('/api/sound')).config.map.depth === -0.4 || (await get('/api/sound')).config.map, 'Depth goes to the node');
    assert.deepStrictEqual(taken('/api/sound/map').map((x) => x[1]), [{ depth: -0.4 }]);
    await page.click('#nxshsoundclose');
    await page.waitForSelector('#nxshsound', { state: 'hidden' });
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxsh-ar-0', 'the cursor goes back to the row');
    assert.deepStrictEqual(await page.$$eval('.nx-shar', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['true', 'false'], 'the row shows which one has it');
    await until(async () => (await line()) === 'Save writes to the default. Audio-reactive: Level.' || await line(), 'the page says which control follows the sound', 8000);
    assert.deepStrictEqual((await page.evaluate(places)).rows, shown.rows, 'Audio-reactive moves no row');
    // moved: On for Steps moves it there
    await page.click('#nxsh-ar-7');
    await page.waitForSelector('#nxshsound:not([hidden])');
    await page.waitForFunction(() => /Audio-reactive is on for Level\. On moves it here\./.test(document.getElementById('nxshsoundnote').textContent), null, { timeout: 5000 });
    await pause(OPEN_GUARD + 100);
    await page.click('#nxshsoundon');
    await until(async () => { const m = (await get('/api/sound')).config.map; return (m.on && m.input === 'steps') || m; }, 'the mapping moves to Steps');
    assert.deepStrictEqual(taken('/api/sound/map').map((x) => [x[1].on, x[1].input, x[1].source, x[1].depth]), [[true, 'steps', 'beat', -0.4]], 'with the settings it had');
    assert.ok(await page.evaluate(() => document.getElementById('nxshsound').contains(document.activeElement)), 'the cursor stays in the popup');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#nxshsound', { state: 'hidden' });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.nx-shar')).map((b) => b.getAttribute('aria-pressed')).join() === 'false,true', null, { timeout: 5000 });
    // off
    await page.click('#nxsh-ar-7');
    await page.waitForSelector('#nxshsound:not([hidden])');
    await pause(OPEN_GUARD + 100);
    await page.click('#nxshsoundoff');
    await until(async () => (await get('/api/sound')).config.map.on === false || (await get('/api/sound')).config.map, 'Audio-reactive goes off');
    assert.deepStrictEqual(taken('/api/sound/map').map((x) => x[1]), [{ on: false }]);
    await page.click('#nxshsoundclose');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.nx-shar')).every((b) => b.getAttribute('aria-pressed') === 'false'), null, { timeout: 5000 });
    // on for a control this shader does not have (set for another shader): Off still takes it off
    assert.strictEqual(await post('/api/sound/map', { on: true, input: 'elsewhere' }), 200);
    await page.click('#nxsh-ar-0');
    await page.waitForSelector('#nxshsound:not([hidden])');
    await page.waitForFunction(() => /on for elsewhere, which this shader does not have/.test(document.getElementById('nxshsoundnote').textContent), null, { timeout: 8000 });
    await pause(OPEN_GUARD + 100);
    taken();
    await page.click('#nxshsoundoff');
    await until(async () => (await get('/api/sound')).config.map.on === false || (await get('/api/sound')).config.map, 'Off takes off a mapping of another control');
    assert.deepStrictEqual(taken('/api/sound/map').map((x) => x[1]), [{ on: false }]);
    await page.click('#nxshsoundclose');

    // -- the node's limit of 16 presets: Save as preset says so, and does not open --
    for (let n = (await shaderRow()).presets.length + 1; n <= 16; n++) assert.strictEqual(await post('/api/shaders/presets', { action: 'save', id: AID, name: 'Look ' + n }), 200);
    assert.strictEqual((await shaderRow()).presets.length, 16);
    await page.waitForFunction(() => document.querySelectorAll('#nxshpreset option').length === 16, null, { timeout: 8000 });
    taken();
    await page.click('#nxshsaveas');
    await until(async () => (await line()) === 'A shader keeps up to 16 presets. Choose one under Preset and save over it.' || await line(), 'the limit is said');
    assert.strictEqual(await page.isHidden('#nxshnamerow'), true, 'and no name is asked for');
    assert.deepStrictEqual(taken('/api/shaders/presets'), []);
    // (the node itself refuses a seventeenth)
    assert.strictEqual(await post('/api/shaders/presets', { action: 'save', id: AID, name: 'Seventeen' }), 409);

    // -- the widths and the looks --
    const looks = (await get('/api/theme')).available.map((t) => t.id || t.name);
    const want = ['signal', 'signal-light', 'night-red'].filter((t) => looks.includes(t));
    assert.strictEqual(want.length, 3, 'the dark, light and night looks are there: ' + looks.join(', '));
    for (const [w, h, look] of [[390, 844, want[0]], [820, 1180, want[1]], [1440, 900, want[2]], [1180, 820, want[0]], [360, 800, want[1]], [320, 700, want[2]], [600, 960, want[0]]]) {
      assert.strictEqual(await post('/api/theme', { name: look, accent: null }), 200);
      await page.setViewportSize({ width: w, height: h });
      await page.reload();
      await ready(page);
      await toControls();
      await page.waitForSelector('#nxsh-in-0', { timeout: 10000 });
      assert.deepStrictEqual(await page.evaluate(fits), [], w + ' x ' + h + ': nothing wider than the window');
      if (process.env.CONTROLS_SHOTS) await page.screenshot({ path: require('path').join(process.env.CONTROLS_SHOTS, 'controls-' + w + 'x' + h + '.png') });      // (pictures for a person to look at)
      const lay = await page.evaluate(() => {
        const r = (id) => document.getElementById(id).getBoundingClientRect(), pg = r('nxm-controls'), now = r('nxnow'), main = r('nxmain');
        const rows = Array.from(document.querySelectorAll('#nxshrows > .nx-shrow'));
        const last = rows[rows.length - 1], top = Math.round(r('nxshsave').top);
        last.scrollIntoView({ block: 'nearest' });
        const lr = last.getBoundingClientRect(), sv = r('nxshsave');
        const kept = Math.round(sv.top) === top && sv.top >= pg.top - 1 && sv.bottom <= innerHeight && (document.getElementById('nxshrows').scrollTop > 0 || document.getElementById('nxshrows').scrollHeight <= document.getElementById('nxshrows').clientHeight);
        // (a slider without Audio-reactive: its last part reaches the row's padding, so no room is left empty for it)
        const empty = rows.filter((x) => x.classList.contains('nx-shsl') && !x.querySelector('.nx-shar'))
          .some((x) => Math.max(...Array.from(x.children).map((c) => c.getBoundingClientRect().right)) < x.getBoundingClientRect().right - 16);
        const list = r('nxshrows'), lt = list.top, lb = list.bottom;
        document.getElementById('nxshrows').scrollTop = 0;
        const whole = rows.filter((x) => { const q = x.getBoundingClientRect(); return q.top >= lt - 0.5 && q.bottom <= lb + 0.5; }).length;
        const heights = rows.map((x) => [x.id, Math.round(x.getBoundingClientRect().height)]);
        const cut = rows.map((x) => x.querySelector('output')).filter((o) => o && o.scrollWidth > o.clientWidth + 1).map((o) => o.id || o.parentNode.id);
        const pre = document.getElementById('nxshpreset').parentNode.getBoundingClientRect();
        return { beside: now.left >= pg.right - 1, under: now.bottom <= pg.top + 1, inMain: pg.top >= main.top - 1 && pg.bottom <= main.bottom + 1,
          lastIn: lr.top >= pg.top - 1 && lr.bottom <= pg.bottom + 1, windowScrolls: document.scrollingElement.scrollHeight > window.innerHeight + 1,
          oneLine: rows.filter((x) => x.classList.contains('nx-shsl')).every((x) => x.getBoundingClientRect().height < 80),
          colour: getComputedStyle(document.getElementById('nxshsave')).backgroundColor, ground: getComputedStyle(document.body).backgroundColor,
          boxes: [pg, now, main].map((x) => [Math.round(x.left), Math.round(x.top), Math.round(x.right), Math.round(x.bottom)]), kept, empty,
          whole, heights, cut, listH: Math.round(lb - lt), preBeside: Math.abs(pre.top - sv.top) < 24 };
      });
      assert.ok(lay.kept, w + ': Save, Save as preset and Reset stay in view while the rows scroll');
      assert.strictEqual(lay.empty, false, w + ': a slider without Audio-reactive leaves no empty room for it');
      assert.ok(lay.inMain, w + ': the page stands in the open screen: ' + JSON.stringify(lay.boxes));
      assert.ok(lay.lastIn, w + ': the last row is reached inside the page');
      assert.strictEqual(lay.windowScrolls, false, w + ': the window does not scroll');
      assert.notStrictEqual(lay.colour, lay.ground, look + ': Save stands out from the ground');
      if (w * 3 >= h * 4 && w >= 760) assert.ok(lay.beside, w + ' x ' + h + ': the Now panel stands beside Controls: ' + JSON.stringify(lay.boxes));
      else assert.ok(lay.under, w + ' x ' + h + ': the Now panel stands over Controls: ' + JSON.stringify(lay.boxes));
      assert.strictEqual(lay.oneLine, true, w + ': a slider has one line at every width');
      if (w < 760) assert.deepStrictEqual(lay.heights.filter((x) => x[0] !== 'nxsh-in-6-row' && (x[1] < 46 || x[1] > 56)), [], w + ': every row 46 to 56 px under 760 (an event keeps 56)');
      assert.deepStrictEqual(lay.cut, [], w + ': no value is cut');
      if (w === 360) assert.ok(lay.whole >= 6, '360 x 800: six rows or more stand whole in the list (' + lay.whole + ' in ' + lay.listH + ' px: ' + JSON.stringify(lay.heights.slice(0, 7)) + ')');
      if (process.env.CONTROLS_SIZES) console.log(w + ' x ' + h + ': list ' + lay.listH + ' px, ' + lay.whole + ' rows whole, ' + JSON.stringify(lay.heights.slice(0, 7)));
      if (w >= 820) assert.ok(lay.preBeside || lay.beside, w + ': Preset shares the line of the buttons where the page has room');
      // the slider and Audio-reactive under 760: a button of 60 that holds its two lines, 10 from the slider; the name's
      // column grows from 380; a switch, a menu and a colour start where the sliders start. Audio-reactive pressed (set
      // here on one button and put back) reads in every look: its text 4.5:1 on its fill, its ring 3:1 on the row
      const sh = await page.evaluate(() => {
        const rgb = (c) => {
          let m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(c);
          if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255, m[4] === undefined ? 1 : +m[4]];
          m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)$/.exec(c);
          return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
        };
        const lum = (c) => c.slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
        const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
        const behind = (e) => { for (let n = e.parentElement; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c && c[3] > 0) return c; } return [0, 0, 0, 1]; };
        const rows = Array.from(document.querySelectorAll('#nxshrows > .nx-shsl')).filter((x) => x.querySelector('.nx-shar'));
        if (!rows.length) return null;
        const x = rows[0], s = x.querySelector('input[type="range"]').getBoundingClientRect(), b = x.querySelector('.nx-shar'), br = b.getBoundingClientRect();
        const lab = x.querySelector('label, .nx-shl').getBoundingClientRect();
        const lefts = Array.from(document.querySelectorAll('#nxshrows > .nx-shone:not(.nx-shevrow) > .nx-shc')).map((c) => Math.round(c.getBoundingClientRect().left - s.left));
        const was = b.getAttribute('aria-pressed');
        b.setAttribute('aria-pressed', 'true');
        const cs = getComputedStyle(b), fill = rgb(cs.backgroundColor), row = behind(b);
        const pressed = { text: ratio(rgb(cs.color), fill), ring: ratio(rgb(cs.borderTopColor), row) };
        b.setAttribute('aria-pressed', was);
        return { slider: Math.round(s.width), btn: [Math.round(br.width), Math.round(br.height)], gap: Math.round(br.left - s.right), name: Math.round(lab.width),
          lefts, holds: b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1, pressed };
      });
      assert.ok(sh, w + ': a slider with Audio-reactive is on the page');
      assert.ok(sh.pressed.text >= 4.5 && sh.pressed.ring >= 3, look + ' at ' + w + ': Audio-reactive pressed reads: ' + JSON.stringify(sh.pressed));
      assert.strictEqual(sh.holds, true, w + ': Audio-reactive holds its words: ' + JSON.stringify(sh));
      if (w < 760) {
        assert.ok(Math.abs(sh.btn[0] - 60) <= 1 && sh.btn[1] >= 44 && sh.gap >= 9, w + ': Audio-reactive is 60 wide, 44 high, 10 from the slider: ' + JSON.stringify(sh));
        assert.ok(w < 380 ? sh.name === 72 : w < 400 ? sh.name >= 88 && sh.name <= 96 : sh.name > 120, w + ': the name\'s column: ' + JSON.stringify(sh));
        assert.deepStrictEqual(sh.lefts.filter((d) => Math.abs(d) > 1), [], w + ': a switch, a menu and a colour start where the sliders start: ' + JSON.stringify(sh));
      }
      if (w === 360) console.log('    360 px: slider ' + sh.slider + ' px, name ' + sh.name + ', Audio-reactive ' + sh.btn.join(' x ') + ', ' + sh.gap + ' from the slider; pressed in ' + look + ': text ' + sh.pressed.text + ':1, ring ' + sh.pressed.ring + ':1');
      // nothing moves at this width either
      const at = await page.evaluate(places);
      await page.click('#nxsh-in-1 [data-v="true"]');
      await page.click('#nxshsave');                  // (over the preset in use: the question in place)
      await page.waitForSelector('#nxshask:not([hidden])');
      const after = await page.evaluate(places);
      assert.deepStrictEqual([after.top, after.rows, after.msg, after.mode], [at.top, at.rows, at.msg, at.mode], w + ': a switch and the question move nothing');
      await page.click('#nxshkeep');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    assert.strictEqual(await post('/api/theme', before.theme), 200);
    taken();

    // -- a Guest, a real one: the values greyed and why, a preset applied; the node refuses it a value --
    const invite = await ctx.request.post(base + '/api/devices/invite', { data: { name: 'controls page guest', role: 'view' }, headers: HEADERS });
    assert.strictEqual(invite.status(), 200, 'a guest link is made');
    const made = await invite.json();
    guestId = made.device.id;
    const gctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await gctx.addCookies([{ name: 'mctl_token', value: made.token, url: base }]);
      const gp = await gctx.newPage();
      watch(gp, 'the Guest');
      const gsent = [];
      track(gp, gsent);
      await gp.goto(base + '/next.html#play');
      await ready(gp);
      await toControls(gp);
      await gp.waitForSelector('#nxsh-in-0', { timeout: 10000 });
      assert.strictEqual((await (await gctx.request.get(base + '/api/status')).json()).reach, 'guest');
      assert.strictEqual(await line(gp), 'A Guest applies presets. An operator changes the values.');
      const greyed = await gp.evaluate(() => Array.from(document.querySelectorAll('#nxshrows input, #nxshrows select, #nxshrows .nx-seg button, #nxshrows .nx-shev')).filter((x) => !x.disabled).map((x) => x.id || x.textContent));
      assert.deepStrictEqual(greyed, [], 'every value is read only');
      assert.strictEqual(await gp.isDisabled('#nxshpreset'), false, 'and the presets are live');
      for (const id of ['nxshsave', 'nxshsaveas', 'nxshreset', 'nxsh-ar-0']) assert.strictEqual(await gp.getAttribute('#' + id, 'aria-disabled'), 'true', id);
      await gp.click('#nxshsave', { force: true });          // (greyed with a reason: aria-disabled, which Playwright will not click unforced)
      await says('A Guest applies presets. An operator changes the values.', 5000, gp);
      await gp.click('#nxsh-ar-0', { force: true });
      await pause(300);
      assert.strictEqual(await gp.isHidden('#nxshsound'), true, 'Audio-reactive opens nothing for a Guest');
      assert.deepStrictEqual(gsent.splice(0), [], 'and nothing is sent');
      await gp.selectOption('#nxshpreset', 'Low glow');
      await says('Preset Low glow on.', 8000, gp);
      assert.deepStrictEqual(gsent.splice(0), [['/api/shaders/preset', { id: AID, name: 'Low glow' }]], 'a Guest applies a preset');
      await nodeHas('level', 0.2);
      const direct = await gctx.request.post(base + VALUES, { data: { id: AID, values: { level: 1 } }, headers: HEADERS });
      assert.strictEqual(direct.status(), 403, 'the node refuses a Guest a value');
      assert.strictEqual((await gctx.request.post(base + '/api/shaders/presets', { data: { action: 'save', id: AID, name: 'x' }, headers: HEADERS })).status(), 403, 'and a save');
    } finally {
      await gctx.close().catch(() => {});
    }

    // -- a presenter (remote support below Owner; the harness has no support tunnel, so the node's word for this
    //    device is said as a presenter's): values and presets, no Save, no Save as preset, no Audio-reactive --
    {
      const pp = await ctx.newPage();
      watch(pp, 'Controls as a presenter');
      await pp.route('**/api/status', async (route) => { const r = await route.fetch(); const j = await r.json(); j.reach = 'presenter'; return route.fulfill({ response: r, json: j }); });
      await pp.goto(base + '/next.html#play');
      await ready(pp);
      await toControls(pp);
      await pp.waitForSelector('#nxsh-in-0', { timeout: 10000 });
      await until(async () => (await line(pp)) === 'Through remote support: no saving and no Audio-reactive.' || await line(pp), 'a presenter is told what is not here');
      for (const id of ['nxshsave', 'nxshsaveas', 'nxsh-ar-0']) assert.strictEqual(await pp.getAttribute('#' + id, 'aria-disabled'), 'true', id);
      assert.strictEqual(await pp.getAttribute('#nxshreset', 'aria-disabled'), 'false', 'Reset is a presenter\'s');
      assert.strictEqual(await pp.isDisabled('#nxsh-in-0'), false, 'and the values');
      await pp.click('#nxshsave', { force: true });
      await says('Through remote support: no saving and no Audio-reactive.', 5000, pp);
      assert.strictEqual(await pp.isHidden('#nxshask'), true, 'Save asks nothing');
      await pp.close();
    }

    // -- the node refuses a value: said in the error colour, and the control goes back to the node's value --
    {
      const was = (await playing()).values.level;
      const refuse = (route) => route.fulfill({ status: 500, json: { error: 'the renderer is busy' } });
      await page.route('**/api/shaders/values', refuse);
      await setRange(page, 'nxsh-in-0', 1.9);
      await until(async () => (await line()) === 'The renderer is busy' || await line(), 'the node\'s error is said');
      assert.ok(await page.$eval('#nxshmsg', (e) => e.classList.contains('nx-err')), 'in the error colour');
      await page.unroute('**/api/shaders/values', refuse);
      await page.waitForFunction((v) => document.getElementById('nxsh-in-0').value === String(v), was, { timeout: 8000 });
      taken();
    }

    // -- two devices agree on the preset in use and on where Save writes --
    {
      const bctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await bctx.addCookies(cookies);
        const bp = await bctx.newPage();
        watch(bp, 'the second device');
        await bp.goto(base + '/next.html#play');
        await ready(bp);
        await toControls(bp);
        await bp.waitForSelector('#nxsh-in-0', { timeout: 10000 });
        await page.selectOption('#nxshpreset', 'Low glow');
        await until(async () => (await saveTo(bp)) === 'Save to the preset Low glow' || await saveTo(bp), 'the other device reads the preset put on here');
        assert.deepStrictEqual(await chosen(bp), ['Low glow', false]);
        await setRange(bp, 'nxsh-in-3', 2);                          // moved there: Changed here, and the same target
        await until(async () => (await chosen())[1] === true || await chosen(), 'this device says Changed');
        assert.deepStrictEqual([await saveTo(), await saveTo(bp), (await chosen(bp))[1]], ['Save to the preset Low glow', 'Save to the preset Low glow', true]);
        taken();
      } finally {
        await bctx.close().catch(() => {});
      }
    }

    // -- another shader comes in the middle of a drag: the drag's values do not go to it, and its rows are its own --
    {
      await pause(300);
      taken();
      const drag = page.evaluate(() => new Promise((done) => {
        const el = document.getElementById('nxsh-in-7');
        let n = 0;
        const t = setInterval(() => {
          n++;
          if (!document.body.contains(el)) { clearInterval(t); done(n); return; }
          el.value = String(1 + (n % 50) / 10);
          el.dispatchEvent(new Event('input'));
          if (n >= 200) { clearInterval(t); done(n); }
        }, 10);
      }));
      await pause(400);
      assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
      await drag;
      await page.waitForFunction(() => !document.getElementById('nxsh-in-7') || document.getElementById('nxsh-in-0-row').textContent.indexOf('Level') < 0, null, { timeout: 8000 });
      const wrong = taken(VALUES).filter((x) => x[1].id !== AID || Object.keys(x[1].values || {}).some((k) => k !== 'steps'));
      assert.deepStrictEqual(wrong, [], 'nothing of the drag went to the other shader');
      const tide = (await get('/api/shaders')).shaders.find((s) => s.id === 'nxlx-tide.fs');
      const first = tide.inputs.find((i) => i.type === 'float' && i.max > i.min);
      if (first) {
        const nodeVal = (await playing()).values[first.name], tol = (first.max - first.min) / 100 + 1e-9;
        await page.waitForFunction(([n, v, d]) => { const r = document.querySelector('#nxshrows input[type="range"][data-i="' + n + '"]'); return r && Math.abs(+r.value - v) <= d; }, [first.name, nodeVal, tol], { timeout: 3000 })
          .catch(() => { throw new Error('the new shader\'s ' + first.name + ' shows the node\'s value at once, nothing of the drag held over it'); });
      }
      assert.deepStrictEqual(await chosen(), [(await playing()).from_preset || '', false], 'the menu is the new shader\'s');
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Controls breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Controls printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, line: (document.getElementById('nxshmsg') || {}).textContent,
      key: (document.getElementById('nxshrows') || { getAttribute: () => '' }).getAttribute('data-key').slice(-60), size: [innerWidth, innerHeight], btns: ['nxshreset', 'nxshsaveas', 'nxshsave'].map((i) => [document.getElementById(i).disabled, document.getElementById(i).className]), acts: document.getElementById('nxshacts').hidden, ask: document.getElementById('nxshask').hidden })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Controls: ' + e.message + ' | the page: ' + JSON.stringify(seen) + ' | printed: ' + problems.slice(0, 3).join('; ');
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    if (guestId) await quiet(post('/api/devices/revoke', { id: guestId }));
    await quiet(post('/api/guests', { locked: before.locked }));
    await quiet(post('/api/sound/map', before.map));
    await quiet(post('/api/theme', before.theme));
    await quiet(post('/api/control', { action: 'stop' }));
    await quiet(post('/api/shaders', { action: 'delete', id: AID }));
    if (!before.shaders) await quiet(post('/api/modules/shaders', { enabled: false }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'controls test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel Play, Controls: OK');
    } catch (e) {
      failed = true;
      console.error('FAILED:', e.message);
    } finally {
      if (browser) await browser.close().catch(() => {});
      server.kill();
      await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
    }
    process.exit(failed ? 1 : 0);
  })();
}
