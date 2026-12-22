// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Control screen (D161, mctl/web/next.html): what needs attention, the presets and the projectors,
// against the real node of tests/ui/harness.py and its fake PJLink projectors.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner; o.ports: the harness's projector ports (its "projector_ports")
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-control.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: two projectors of its own (the harness's first fake, on, with a filter warning, and its fifth, in
// standby) and a group and three presets of its own. At 390 x 844 Control has Needs attention (the node's own
// sentence for the filter, Try again sends {action: state}), the presets as buttons with what each does, and a row a
// projector with its state and On and Off; the targets are 44 px and more, 56 for the live ones. On and Off of each
// projector go to POST /api/projector and the fake projector really switches; the state line changing moves nothing
// (the bounding boxes of every part before and after). A preset goes to POST /api/room/scene, the fake projectors
// follow it and the preset is drawn pressed with the node's words under it. All on switches both. All off asks in place
// first: the question stands in the room of the two buttons (the same box), Keep where All off was, so a double tap
// keeps; the confirming Turn off takes no tap for half a second; 20 seconds with no answer is a no. A refusal (a
// projector that does not answer, faked) is said at its row and in the status line and stays. A projector that does
// not answer (faked) is in Needs attention with Try again, and takes no power command. Through remote support (faked)
// Off, All off and a preset that switches projectors off are not given, say why and send nothing. An Operator has
// every control; a Guest (a real one) applies a preset and switches a projector, has no Try again, and its switch-off
// asks first and is sent with the node's confirm token; with the room locked the Guest watches and a tap says so and
// sends nothing. At 1440 the presets stand beside the projectors with Needs attention across the top; 820 fits too.
// None of it breaks the page's policy. Everything it added is removed, the modules and the lock are put back, and the
// two fake projectors are switched back as they were.
'use strict';

const assert = require('assert');
const net = require('net');
const crypto = require('crypto');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// One PJLink question to a fake projector, straight over TCP (not through the panel): what it really did.
function pjlink(port, password, body) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '', sent = false;
    sock.setTimeout(5000, () => { sock.destroy(); reject(new Error('fake projector: no answer')); });
    sock.on('error', reject);
    sock.on('data', (d) => {
      buf += d;
      if (!buf.includes('\r')) return;
      const line = buf.split('\r')[0];
      buf = buf.slice(line.length + 1);
      if (sent) { sock.destroy(); return resolve(line.split('=')[1]); }
      const m = /^PJLINK 1 ([0-9a-f]{8})$/.exec(line);
      sent = true;
      sock.write((m ? crypto.createHash('md5').update(m[1] + password).digest('hex') : '') + '%1' + body + '\r');
    });
  });
}

/* eslint-disable no-undef */
// Where every part of Control is, to see that nothing moved: in the screen (a press may scroll the screen to the
// control pressed, which moves nothing in it), and the bars of the frame in the window.
function places() {
  const o = document.getElementById('nxctl').getBoundingClientRect();
  const b = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left - o.left), Math.round(r.top - o.top), Math.round(r.width), Math.round(r.height)]; };
  const w = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  const all = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map(b);
  return { main: w(document.getElementById('nxmain')), foot: w(document.getElementById('nxfoot')), needs: all('#nxneedslist > *'),
    presets: all('#nxpresets > *'), presetmsg: b(document.getElementById('nxpresetmsg')), projs: all('#nxprojs > .nx-row'),
    segs: all('#nxprojs .nx-seg'), chips: all('#nxprojs .nx-chip').map((x) => x.slice(1, 2).concat(x.slice(3))), all: all('#nxall, #nxallask'),
    projmsg: b(document.getElementById('nxprojmsg')) };
}
// Nothing of Control wider than the window, and the size of every target.
function sizes() {
  const w = window.innerWidth, out = [];
  document.querySelectorAll('#nx-control *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width && (r.right > w + 0.5 || r.left < -0.5)) out.push((el.id || el.className || el.tagName) + ' is wider than the window');
  });
  const small = (sel, min) => Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).forEach((e) => {
    const r = e.getBoundingClientRect();
    if (r.height < min - 0.5 || r.width < 44 - 0.5) out.push((e.id || e.textContent) + ' is ' + Math.round(r.width) + ' x ' + Math.round(r.height) + ', under ' + min);
  });
  small('#nxpresets .nx-preset, #nxall .nx-btn, #nxallask .nx-btn', 56);
  small('#nxprojs .nx-seg', 56);
  small('#nxprojs .nx-seg button, #nxneedslist .nx-btn', 44);
  return out;
}
function rows() {
  return Array.from(document.querySelectorAll('#nxprojs > .nx-proj')).map((r) => [r.querySelector('b').textContent, r.querySelector('.nx-chip').textContent,
    (r.querySelector('[aria-pressed="true"]') || {}).textContent || '']);
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies, ports } = o;
  assert(Array.isArray(ports) && ports.length >= 5, 'the harness\'s projector ports are given');
  const problems = [];
  // the refusals made on purpose: a faked 502, the Guest's first request of a switch-off (409), the node's 403 for a lock
  const expected = /the server responded with a status of (409 \(Conflict\)|502 \(Bad Gateway\)|403 \(Forbidden\))/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'Control');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
  const says = (text, ms, pg) => (pg || page).waitForFunction((t) => document.getElementById('nxstatus').textContent === t, text, { timeout: ms || 10000 })
    .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await status(pg))); });
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => { if (q.method() === 'POST' && /\/api\/(projector|room\/scene)$/.test(q.url())) into.push([new URL(q.url()).pathname, q.postDataJSON()]); });
  track(page, sent);
  const taken = () => sent.splice(0);
  const until = async (want, what, ms) => {          // (polled from here, one look at a time: see the note in panel.test.js)
    const end = Date.now() + (ms || 15000);
    let last = null;
    for (;;) {
      last = await want();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(150);
    }
  };
  const power = (k) => pjlink(ports[k], k === 0 ? 'secret1' : '', 'POWR ?');
  const powered = (k, want, what) => until(async () => (await power(k)) === want || await power(k), what);
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxnowstate').textContent !== '', null, { timeout: 10000 });
  const text = (pg, sel) => pg.textContent(sel);
  const shown = (pg, sel, want, what) => pg.waitForFunction((a) => { const e = document.querySelector(a[0]); return !!e && e.textContent === a[1]; }, [sel, want], { timeout: 15000 })
    .catch(async () => { throw new Error(what + ': ' + sel + ' should say ' + JSON.stringify(want) + ', it says ' + JSON.stringify(await pg.textContent(sel).catch(() => null))); });

  const mods = (await get('/api/modules')).modules;
  const before = { room: mods.some((m) => m.id === 'room' && m.enabled), projector: mods.some((m) => m.id === 'projector' && m.enabled),
    locked: (await get('/api/status')).guest_controls.locked === true, power: [await power(0), await power(4)] };
  const mine = { projectors: [], added: [], group: null, scenes: [] };
  const names = [];                                  // (a projector already on the list for that port keeps its name)
  const devices = [];
  try {
    if (!before.projector) assert.strictEqual((await post('/api/modules/projector', { enabled: true })).status, 200);
    if (!before.room) assert.strictEqual((await post('/api/modules/room', { enabled: true })).status, 200);
    if (before.locked) assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
    // the first fake stays on (and has its filter warning), the fifth in standby
    // the harness's fakes; a test before this one may have put one on the list already: then it is used, and kept
    for (const [name, k, pw] of [['Control A', 0, 'secret1'], ['Control B', 4, '']]) {
      const onPort = () => get('/api/projectors').then((d) => d.projectors.filter((x) => x.host === '127.0.0.1' && x.port === ports[k]).pop());
      let p = await onPort();
      if (!p) {
        const r = await post('/api/projectors', { add: { name, host: '127.0.0.1', port: ports[k], password: pw } });
        assert.strictEqual(r.status, 200, 'the projector ' + name + ' is added: ' + JSON.stringify(r.data));
        p = await onPort();
        mine.added.push(p.id);
      }
      mine.projectors.push(p.id);
      names.push(String(p.name));
    }
    const [NA, NB] = names;
    const [A, B] = mine.projectors;
    if (await power(0) !== '1') assert.strictEqual((await post('/api/projector', { id: A, action: 'on' })).status, 200);
    if (await power(4) !== '0') assert.strictEqual((await post('/api/projector', { id: B, action: 'off' })).status, 200);
    let r = await post('/api/room', { group: { name: 'Control wall', projectors: [A, B] } });
    assert.strictEqual(r.status, 200, 'the group is made: ' + JSON.stringify(r.data));
    mine.group = r.data.groups.filter((g) => g.name === 'Control wall')[0].id;
    for (const s of [{ name: 'Control show', groups: [{ group: mine.group, power: 'on' }], box: { action: 'leave' } },
      { name: 'Control dark', groups: [{ group: mine.group, power: 'off' }], box: { action: 'leave' } },
      { name: 'Control quiet', groups: [{ group: mine.group, power: 'leave', sound: 'mute' }], box: { action: 'stop' } }]) {
      r = await post('/api/room', { scene: s });
      assert.strictEqual(r.status, 200, 'the preset is made: ' + JSON.stringify(r.data));
      mine.scenes.push(r.data.scenes.filter((x) => x.name === s.name)[0].id);
    }
    const [SHOW, DARK, QUIET] = mine.scenes;
    // both projectors answer before the page opens
    await until(async () => (await get('/api/projectors')).projectors.filter((p) => mine.projectors.includes(p.id) && p.status && p.status.ok === true).length === 2 || 'not yet', 'both projectors answer', 30000);

    await page.goto(base + '/next.html#control');
    await ready(page);
    await page.waitForSelector('#nxpreset-' + SHOW);
    await page.waitForSelector('#nxproj-' + B + ' .nx-chip');
    await shown(page, '#nxproj-' + B + ' .nx-chip', 'Off', 'B is off');
    assert.strictEqual(await page.textContent('#nxname'), 'Control');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nx-control .nx-cap')).map((c) => c.textContent)), ['Needs attention', 'Presets', 'Projectors']);
    assert.strictEqual(await page.locator('#nx-control a[data-classic]').count(), 0, 'Control is built: no way back to the classic panel in it');

    // -- the presets: each with what it does --
    assert.strictEqual(await text(page, '#nxpreset-' + SHOW + ' b'), 'Control show');
    assert.strictEqual(await text(page, '#nxpreset-' + SHOW + ' small'), 'Control wall on');
    assert.strictEqual(await text(page, '#nxpreset-' + DARK + ' small'), 'Control wall off');
    assert.strictEqual(await text(page, '#nxpreset-' + QUIET + ' small'), 'Control wall sound muted · the node stops');
    // -- the projectors, each with its state and On and Off --
    const mineRows = async (pg) => (await (pg || page).evaluate(rows)).filter((x) => x[0] === NA || x[0] === NB);
    await until(async () => JSON.stringify(await mineRows()) === JSON.stringify([[NA, 'On', 'On'], [NB, 'Off', 'Off']]) || await mineRows(), 'A on, B off');
    // -- Needs attention: the node's own sentence of the filter warning, and Try again --
    const needA = '#nxneed-proj-' + A;
    await page.waitForSelector(needA, { timeout: 15000 });
    assert.strictEqual(await text(page, needA + ' b'), NA);
    assert(/Warning: filter\./.test(await text(page, needA + ' i')), 'the node\'s words for the filter: ' + await text(page, needA + ' i'));
    assert.strictEqual(await page.getAttribute('#nxneedslist', 'class'), 'nx-rows nx-needs nx-some');
    await page.click(needA + '-again');
    await says(NA + ' answers: on.');
    assert.deepStrictEqual(taken(), [['/api/projector', { id: A, action: 'state' }]]);
    // all of it on the phone, nothing wider than the window, the targets of their size
    assert.deepStrictEqual(await page.evaluate(sizes), [], 'Control at 390');

    // -- each projector's On and Off, and nothing moves when its state changes --
    const at0 = await page.evaluate(places);
    await page.click('#nxproj-' + B + '-on');
    // pressed at once: the row says it is under way before the node answers
    assert.strictEqual(await text(page, '#nxproj-' + B + ' i'), 'Turning on...');
    await says(NB + ': turning on.');
    assert.deepStrictEqual(taken(), [['/api/projector', { id: B, action: 'on' }]]);
    await powered(4, '1', 'On switched B on');
    await shown(page, '#nxproj-' + B + ' .nx-chip', 'On', 'B reads on');
    assert.strictEqual(await page.getAttribute('#nxproj-' + B + '-on', 'aria-pressed'), 'true');
    assert.deepStrictEqual(await page.evaluate(places), at0, 'On moved nothing');
    await page.click('#nxproj-' + B + '-off');
    await says(NB + ': turning off. About a minute to cool.');
    assert.deepStrictEqual(taken(), [['/api/projector', { id: B, action: 'off' }]], 'an Owner\'s Off is sent at once');
    await powered(4, '0', 'Off switched B off');
    await shown(page, '#nxproj-' + B + ' .nx-chip', 'Off', 'B reads off');
    assert.deepStrictEqual(await page.evaluate(places), at0, 'Off moved nothing');
    await page.click('#nxproj-' + A + '-off');
    await says(NA + ': turning off. About a minute to cool.');
    await powered(0, '0', 'Off switched A off');
    await page.click('#nxproj-' + A + '-on');
    await says(NA + ': turning on.');
    await powered(0, '1', 'On switched A on');
    taken();

    // -- a refusal is said at its row and in the status line, and stays --
    const late = (route) => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'the projector did not answer in time' }) });
    await page.route('**/api/projector', late);
    await page.click('#nxproj-' + B + '-on');
    await says('The projector did not answer in time.');
    await page.unroute('**/api/projector', late);
    assert.strictEqual(await text(page, '#nxproj-' + B + ' i'), 'The projector did not answer in time.');
    assert.strictEqual(await page.getAttribute('#nxproj-' + B + ' i', 'class'), 'nx-m nx-err');
    await pause(6500);
    assert.strictEqual(await text(page, '#nxproj-' + B + ' i'), 'The projector did not answer in time.', 'the refusal stays');
    assert.strictEqual(await power(4), '0', 'and nothing was switched');
    assert.deepStrictEqual(await page.evaluate(places), at0, 'the refusal moved nothing');
    taken();

    // -- a preset: applied, followed by the projectors, pressed, the node's words under it --
    await page.click('#nxpreset-' + SHOW);
    assert.strictEqual(await page.getAttribute('#nxpreset-' + SHOW, 'class'), 'nx-preset nx-busy', 'pressed at once');
    await until(async () => /^Control show/.test(await text(page, '#nxpresetmsg')) || await text(page, '#nxpresetmsg'), 'the preset\'s line');
    assert.deepStrictEqual(taken(), [['/api/room/scene', { scene: SHOW }]]);
    await powered(4, '1', 'the preset switched B on');
    await until(async () => (await text(page, '#nxproj-' + B + ' i')) !== 'The projector did not answer in time.' || 'still the old refusal', 'a refusal goes when the projector itself changes');
    await page.waitForSelector('#nxpreset-' + SHOW + '[aria-pressed="true"]', { timeout: 10000 });
    assert.strictEqual(await page.getAttribute('#nxpreset-' + DARK, 'aria-pressed'), 'false');
    await until(async () => /^Control show: Control wall: /.test(await text(page, '#nxpresetmsg')) || await text(page, '#nxpresetmsg'), 'the node says how the preset went');
    assert.deepStrictEqual(await page.evaluate(places), at0, 'a preset moved nothing');

    // -- All off asks first, in place: a double tap keeps, the confirm takes no tap at once, 20 s is a no --
    // (measured in the screen, which may scroll to the focused control)
    const box = (id) => page.evaluate((i) => { const o = document.getElementById('nxctl').getBoundingClientRect(), r = document.getElementById(i).getBoundingClientRect();
      return [r.left - o.left, r.right - o.left, r.top - o.top, r.bottom - o.top]; }, id);
    const pairBox = (await box('nxall')).map(Math.round);
    const offAt = await box('nxalloff');
    await page.dblclick('#nxalloff');
    await says('Nothing was turned off.');
    assert.strictEqual(await page.isHidden('#nxallask'), true, 'the second tap of a double tap landed on Keep');
    assert.deepStrictEqual(taken(), [], 'a double tap on All off sent nothing');
    assert.strictEqual(await power(0) + await power(4), '11', 'and switched nothing');
    await page.click('#nxalloff');
    await page.waitForSelector('#nxallask:not([hidden])');
    assert.strictEqual(await page.isHidden('#nxall'), true, 'the question stands in the place of the two buttons');
    const askBox = (await box('nxallask')).map(Math.round);
    assert.deepStrictEqual(askBox, pairBox, 'the question has the room of the two buttons');
    const keepAt = await box('nxallkeep').then((k) => [(k[0] + k[1]) / 2, (k[2] + k[3]) / 2]);
    assert(keepAt[0] >= offAt[0] && keepAt[0] <= offAt[1] && keepAt[1] >= offAt[2] && keepAt[1] <= offAt[3], 'Keep is where All off was: ' + JSON.stringify([offAt, keepAt]));
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxallkeep');
    const n = (await get('/api/projectors')).projectors.length;
    assert.strictEqual(await text(page, '#nxallaskwhat'), n === 1 ? 'Turn off the projector?' : 'Turn off all ' + n + ' projectors?');
    await page.click('#nxallyes');                   // (at once: not taken)
    assert.strictEqual(await page.isVisible('#nxallask'), true, 'the confirm takes no tap in its first half second');
    assert.deepStrictEqual(taken(), []);
    await page.waitForSelector('#nxallask', { state: 'hidden', timeout: 25000 });
    assert.strictEqual(await status(), 'Nothing was turned off.', 'no answer in 20 seconds is a no');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxalloff');
    assert.deepStrictEqual(taken(), []);
    await page.click('#nxalloff');
    await page.waitForSelector('#nxallask:not([hidden])');
    await pause(600);
    await page.click('#nxallyes');
    await until(async () => /^All off: \d+ projectors? turning off\.$|did not take it/.test(await text(page, '#nxprojmsg')) || await text(page, '#nxprojmsg'), 'All off is said under it', 40000);
    assert.deepStrictEqual(taken(), [['/api/projector', { id: 'all', action: 'off' }]], 'one request, for all');
    await powered(0, '0', 'All off switched A off');
    await powered(4, '0', 'and B');
    assert.deepStrictEqual(await page.evaluate(places), at0, 'All off and its question moved nothing');
    await page.click('#nxallon');
    await until(async () => /^All on: |did not take it/.test(await text(page, '#nxprojmsg')) || await text(page, '#nxprojmsg'), 'All on is said under it', 40000);
    assert.deepStrictEqual(taken(), [['/api/projector', { id: 'all', action: 'on' }]]);
    await powered(0, '1', 'All on switched A on');
    await powered(4, '1', 'and B');

    // -- a projector that does not answer is in Needs attention with Try again (faked) --
    const silent = async (route) => {
      const res = await route.fetch();
      const d = await res.json();
      d.projectors.forEach((p) => { if (p.id === B) p.status = { ok: false, checked: 1, error: 'no reply from 127.0.0.1' }; });
      await route.fulfill({ response: res, json: d });
    };
    await page.route('**/api/projectors', silent);
    await page.waitForSelector('#nxneed-proj-' + B, { timeout: 10000 });
    assert.strictEqual(await text(page, '#nxneed-proj-' + B + ' i'), 'No answer: no reply from 127.0.0.1.');
    assert.strictEqual(await text(page, '#nxproj-' + B + ' .nx-chip'), 'Check');
    assert.strictEqual(await page.isDisabled('#nxproj-' + B + '-on'), true, 'a projector that does not answer takes no power command');
    await page.unroute('**/api/projectors', silent);
    await page.waitForSelector('#nxneed-proj-' + B, { state: 'detached', timeout: 10000 });
    taken();

    // -- through remote support (faked: the node's word for this device): nothing is switched off, and it says why --
    const REMOTE = 'Projectors are switched off by someone in the room, not through remote support.';
    const support = async (route) => {
      const res = await route.fetch();
      const d = await res.json();
      if (d.device) d.device.remote = true;
      await route.fulfill({ response: res, json: d });
    };
    await page.route('**/api/status', support);
    await page.waitForSelector('#nxproj-' + A + '-off[aria-disabled="true"]', { timeout: 10000 });
    assert.strictEqual(await page.getAttribute('#nxalloff', 'aria-disabled'), 'true');
    assert.strictEqual(await page.getAttribute('#nxpreset-' + DARK, 'aria-disabled'), 'true', 'nor a preset that switches projectors off');
    assert.strictEqual(await page.getAttribute('#nxpreset-' + SHOW, 'aria-disabled'), null, 'a preset that switches them on is given');
    assert.strictEqual(await page.getAttribute('#nxproj-' + A + '-on', 'aria-disabled'), null, 'and On');
    await page.click('#nxproj-' + A + '-off', { force: true });
    await says(REMOTE);
    assert.strictEqual(await text(page, '#nxproj-' + A + ' i'), REMOTE);
    await page.click('#nxalloff', { force: true });
    await says(REMOTE);
    assert.strictEqual(await page.isHidden('#nxallask'), true, 'All off asks nothing: it is not given');
    await page.click('#nxpreset-' + DARK, { force: true });
    await says('This preset switches projectors off. ' + REMOTE);
    assert.deepStrictEqual(taken(), [], 'and nothing is sent');
    await page.unroute('**/api/status', support);
    await page.waitForSelector('#nxproj-' + A + '-off:not([aria-disabled])', { timeout: 10000 });

    // -- 1440: the presets beside the projectors, Needs attention across the top --
    await page.setViewportSize({ width: 1440, height: 900 });
    await pause(300);
    const wide = await page.evaluate(() => {
      const b = (id) => document.getElementById(id).getBoundingClientRect();
      return { needs: b('nxneeds'), presets: b('nxpresetbox'), projs: b('nxprojbox') };
    });
    assert(wide.presets.right <= wide.projs.left && Math.abs(wide.presets.top - wide.projs.top) < 1, 'the presets stand beside the projectors: ' + JSON.stringify(wide));
    assert(wide.needs.bottom <= wide.presets.top && wide.needs.width >= wide.presets.width + wide.projs.width, 'Needs attention spans the top');
    assert.deepStrictEqual(await page.evaluate(sizes), [], 'Control at 1440');
    await page.setViewportSize({ width: 820, height: 1180 });
    await pause(300);
    assert.deepStrictEqual(await page.evaluate(sizes), [], 'Control at 820');
    await page.setViewportSize({ width: 390, height: 844 });

    // -- an Operator: every control, no Try again kept from it --
    const pairOf = async (role, name) => {
      const invite = await ctx.request.post(base + '/api/devices/invite', { data: { name, role }, headers: HEADERS });
      assert.strictEqual(invite.status(), 200, 'a device link is made');
      const made = await invite.json();
      devices.push(made.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await c.addCookies([{ name: 'mctl_token', value: made.token, url: base }]);
      const pg = await c.newPage();
      require('./routes').patchUnroute(pg);
      watch(pg, name);
      return { c, pg };
    };
    {
      const { c, pg } = await pairOf('live', 'control operator');
      try {
        const osent = [];
        track(pg, osent);
        await pg.goto(base + '/next.html#control');
        await ready(pg);
        assert.strictEqual((await (await c.request.get(base + '/api/status')).json()).reach, 'operator');
        await pg.waitForSelector('#nxpreset-' + QUIET);
        await pg.waitForSelector(needA + '-again', { timeout: 15000 });
        assert.strictEqual(await pg.locator('#nx-control [aria-disabled="true"]').count(), 0, 'an Operator has every control');
        await pg.click('#nxproj-' + B + '-off');
        await says(NB + ': turning off. About a minute to cool.', 10000, pg);
        assert.deepStrictEqual(osent.splice(0), [['/api/projector', { id: B, action: 'off' }]]);
        await powered(4, '0', 'the Operator switched B off');
      } finally { await c.close().catch(() => {}); }
    }

    // -- a Guest, a real one: presets and power, a switch-off asked first and sent with the node's token, no Try again --
    {
      const { c, pg } = await pairOf('view', 'control guest');
      try {
        const gsent = [];
        track(pg, gsent);
        await pg.goto(base + '/next.html#control');
        await ready(pg);
        assert.strictEqual((await (await c.request.get(base + '/api/status')).json()).reach, 'guest');
        await pg.waitForSelector('#nxpreset-' + SHOW);
        await pg.waitForSelector('#nxproj-' + A + ' .nx-chip');
        await pg.waitForSelector(needA, { timeout: 15000 });
        assert.strictEqual(await pg.locator(needA + '-again').count(), 0, 'a Guest has no Try again: the node takes no state from a Guest');
        assert.strictEqual(await pg.locator('#nx-control [aria-disabled="true"]').count(), 0, 'and every other control');
        await shown(pg, '#nxproj-' + B + ' .nx-chip', 'Off', 'B reads off for the Guest');
        await pg.click('#nxpreset-' + SHOW);
        await says('Control show: started.', 10000, pg);
        assert.deepStrictEqual(gsent.splice(0), [['/api/room/scene', { scene: SHOW }]], 'a Guest applies a preset');
        await powered(4, '1', 'the Guest\'s preset switched B on');
        await shown(pg, '#nxproj-' + B + ' .nx-chip', 'On', 'B reads on for the Guest');
        await pg.click('#nxproj-' + B + '-off');
        await pg.waitForSelector('#nxallask:not([hidden])', { timeout: 10000 });
        assert.strictEqual(await pg.textContent('#nxallaskwhat'), 'Turn off ' + NB + '?', 'the node asks a Guest first, and the page asks in place');
        assert.strictEqual(await power(4), '1', 'nothing is switched before the answer');
        await pause(600);
        await pg.click('#nxallyes');
        await says(NB + ': turning off. About a minute to cool.', 10000, pg);
        const offs = gsent.splice(0);
        assert.strictEqual(offs.length, 2, 'two requests: ' + JSON.stringify(offs));
        assert.deepStrictEqual(offs[0], ['/api/projector', { id: B, action: 'off' }]);
        assert.deepStrictEqual(Object.keys(offs[1][1]).sort(), ['action', 'confirm', 'id'], 'the second with the node\'s token');
        await powered(4, '0', 'the Guest switched B off');
        // the room locked for a show: the Guest watches, a tap says so and sends nothing
        assert.strictEqual((await post('/api/guests', { locked: true })).status, 200);
        await pg.waitForSelector('#nxpreset-' + SHOW + '[aria-disabled="true"]', { timeout: 10000 });
        await pg.click('#nxpreset-' + DARK, { force: true });     // (aria-disabled: it takes the tap, to say why)
        await says('The room is locked for a show: you can watch.', 5000, pg);
        await pg.click('#nxproj-' + A + '-off', { force: true });
        await says('The room is locked for a show: you can watch.', 5000, pg);
        assert.deepStrictEqual(gsent, [], 'a watching device sends nothing');
        assert.strictEqual(await text(pg, '#nxproj-' + A + ' i'), 'The room is locked for a show: you can watch.');
        assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
      } finally { await c.close().catch(() => {}); }
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Control breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Control printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, body: document.body.innerText.slice(0, 600) })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Control: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    await quiet(post('/api/guests', { locked: before.locked }));
    for (const id of mine.scenes) await quiet(post('/api/room', { remove_scene: id }));
    if (mine.group) await quiet(post('/api/room', { remove_group: mine.group }));
    // the two fake projectors switched as they were, through the node, then off the list
    for (const i of [0, 1]) {
      const id = mine.projectors[i];
      if (id && (before.power[i] === '1' || before.power[i] === '0')) await quiet(post('/api/projector', { id, action: before.power[i] === '1' ? 'on' : 'off' }));
    }
    for (const id of mine.added) await quiet(post('/api/projectors', { remove: id }));
    if (!before.room) await quiet(post('/api/modules/room', { enabled: false }));
    if (!before.projector) await quiet(post('/api/modules/projector', { enabled: false }));
    await quiet(post('/api/control', { action: 'stop' }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'control test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports });
      console.log('new panel Control: OK');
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
