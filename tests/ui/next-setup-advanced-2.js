// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, three more Advanced pages built here (D170, mctl/web/next.html): Inputs, Controllers and This
// node, against the real node of tests/ui/harness.py. What the harness cannot do (it has no NDI sender, no capture
// device, no player and no screen) is answered by faked routes: NDI sources on the network and the sources pads may
// hold, a sound source, Play of a source, a capture device, the screen mode tried and kept, the renderer and the stats
// on the output, and the output of a Pi. MIDI is the harness's own fake controllers (a Korg nanoKONTROL2 and "keys").
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner; o.midi: the harness's midi_dir (its fake controllers)
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-advanced-2.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: six Advanced rows open pages here (and, since D172, the last two: tests/ui/next-setup-advanced-3.js).
// Each control sends what the classic panel sends (an address, a group, a discovery server asked first while a source
// plays, Play of a source, the sound, a source pads may
// hold removed, MIDI's built-in map, a control learned and mapped, a refused Learn, a learn left behind with the page
// or the tab (never mapped later), a mapping removed, Remove all, Back to the standard, MIDI off and on, a standard
// layout, the lights,
// the screen mode tried and kept, the renderer, the stats and their corner). Add stands at the top of Inputs and
// Controllers. A state change moves nothing above the control that changed: the rows that do not apply are hidden and
// the rows under it stand directly under it, with no room kept (D182; bounding boxes before and after). What stops, restarts or removes something is asked in place: the confirming button first, Keep where the
// pressed button was, no tap for half a second, Keep is a no; a long question is read whole at 320, 390, 600 and 820 px.
// An Operator plays a source and maps controls, and is told in one line what is the Owner's; a Guest and remote
// support as an Operator do not open Inputs and Controllers, and This node is the Owner's; remote support as the Owner
// is greyed what the node refuses it. At 320 and 390 px a menu shows its value and no line is cut; at 320, 390, 600,
// 820 and 1440 px no name or button is cut and nothing runs off the side. What it changes it puts back.
'use strict';

const assert = require('assert');
const { gaps, stacked, near } = require('./gaps');
const fs = require('fs');
const path = require('path');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
// where each part is, up to the control that changed and with it (D182: what is under it may move up or down)
function boxesUpTo([sel, pivot]) {
  const top = document.getElementById('nxmain').scrollTop, p = document.querySelector(pivot);
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length && (e === p || e.contains(p) || (e.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING))).map((e) => {
    const r = e.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top + top), Math.round(r.width), Math.round(r.height)];
  });
}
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
function small(sel) {                      // the controls smaller than a finger (44 px; a seg's frame is the target of its buttons)
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden' || e.closest('.nx-off')) return;
    const r = e.getBoundingClientRect();
    if (r.height < 43.5) out.push((e.id || e.textContent) + ' ' + Math.round(r.height) + ' px');
  });
  return out;
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  let printed = 0;
  let allow = null;
  // a refusal the step asks for (its status in the console is expected), as next-setup-basics does
  const expecting = async (codes, step) => {
    allow = new RegExp('the server responded with a status of (' + codes.join('|') + ') \\(');
    try { return await step(); } finally { await pause(300); allow = null; }
  };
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
  const post = (p, body) => ctx.request.post(base + p, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (p) => ctx.request.get(base + p).then((r) => r.json());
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
  const upTo = (pg, sel, pivot) => pg.evaluate(boxesUpTo, [sel, pivot]);
  const shownKey = (pg, sel) => pg.evaluate((s) => { const r = document.querySelector(s); return r ? (r.getClientRects().length ? 'visible' : 'hidden') : 'none'; }, sel);
  const ROWS = (p) => '#nxpg-' + p + ' .nx-row, #nxpg-' + p + ' .nx-cap, #nxpg-' + p + ' .nx-padmsg, #nxpg-' + p + ' .nx-field';
  const open = async (pg, p) => {
    if (await pg.isVisible('#nxsetback')) await pg.click('#nxsetback');
    await pg.click('#nxset-' + p);
    await pg.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  const greyed = (pg, sel, what) => until(async () => (await pg.getAttribute(sel, 'aria-disabled')) === 'true' || 'not greyed', what);
  const text = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent : null; }, sel);
  // what a page sent to the routes of these pages
  const ROUTES = /\/api\/(ndi|play|midi|midi\/learn|midi\/map|midi\/lights|screen|screen\/confirm|screen\/revert|renderer|stats-overlay|output|output\/av)$/;
  const track = (pg, into) => pg.on('request', (q) => {
    const p = new URL(q.url()).pathname;
    if (q.method() === 'POST' && ROUTES.test(p)) into.push([p, (() => { try { return q.postDataJSON(); } catch (e) { return null; } })()]);
  });
  // a question in place: the confirming button takes no tap at first, Keep stands where the pressed button was, and
  // the cursor is on it
  const guarded = async (pg, press, key, side) => {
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
  const choose = (pg, sel, v) => pg.selectOption(sel, v);

  // -- the faked parts --
  const SRC = [{ id: 'cam1', name: 'CAM 1', from: 'STUDIO-PC', sound_only: false, twins: false },
    { id: 'mix1', name: 'Room mic', from: 'AUDIO-PC', sound_only: true, twins: false }];
  const fake = {};
  const resetFakes = () => {
    fake.loaded = false;
    fake.ndiOn = false;
    fake.learnFail = false;
    fake.playErr = '';
    fake.ndiDown = false;
    fake.sources = SRC.map((x) => Object.assign({}, x));
    fake.allowed = [{ id: 'old1', name: 'Old feed', from: 'OLD-PC' }];
    fake.soundFrom = '';
    fake.scr = null;                        // {saved, pending} over the node's answer, once a mode is tried
    fake.rnd = { use: 'classic', detail: 'auto', final: 'auto', sources: null };
    fake.stats = { on: false, corner: 'tl', seconds_left: null };
    fake.out = { saved: 'auto', using: 'HDMI-A-1', why: '', note: '',
      outputs: [{ connector: 'HDMI-A-1', label: 'HDMI 1', connected: true }, { connector: 'HDMI-A-2', label: 'HDMI 2', connected: false }],
      av: { supported: true, helper: true, enabled: false, active: false, restart_needed: false, norm: 'NTSC', norms: ['NTSC', 'PAL'], default_norm: 'NTSC',
        costs: ['The HDMI output stays on.', 'The node needs a restart.'] } };
  };
  resetFakes();
  const json = (route, d) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
  const ndiOver = (d) => {
    if (!d || d.error) return d;
    d.sources = fake.sources;
    d.allowed = fake.allowed;
    d.sound_from = fake.soundFrom;
    const s = fake.sources.filter((x) => x.id === fake.soundFrom)[0];
    d.sound_source = fake.soundFrom ? { id: fake.soundFrom, name: s ? s.name : fake.soundFrom, from: s ? s.from : '', state: 'waiting' } : null;
    return d;
  };
  const fakes = async (pg) => {
    await pg.route(/\/api\/status(\?|$)/, async (route) => {
      const d = await (await route.fetch()).json();
      if (fake.loaded) d.player = Object.assign({}, d.player, { running: true, loaded: true });
      if (fake.ndiOn) d.player = Object.assign({}, d.player, { running: true, loaded: true, ndi: 'CAM 1', ndi_id: 'cam1' });
      return json(route, d);
    });
    await pg.route(/\/api\/midi\/learn(\?|$)/, async (route) => {
      const b = route.request().postDataJSON();
      if (fake.learnFail && b && b.start === true) { fake.learnFail = false; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn MIDI on first' }) }); }
      return route.fulfill({ response: await route.fetch() });
    });
    await pg.route(/\/api\/ndi(\?|$)/, async (route) => {
      const q = route.request(), b = q.method() === 'POST' ? q.postDataJSON() : null;
      if (!b && fake.ndiDown) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'the NDI input is off' }) });
      if (b && b.action === 'forget') { fake.allowed = fake.allowed.filter((x) => x.id !== b.id); return json(route, ndiOver(await get('/api/ndi'))); }
      if (b && b.action === 'sound_from') {
        fake.soundFrom = b.id;
        await post('/api/ndi', { action: 'sound', on: true });      // (the node turns the sound on with a source, as here)
        return json(route, ndiOver(await get('/api/ndi')));
      }
      if (b && b.action === 'sound' && b.on === false) fake.soundFrom = fake.soundFrom || '';
      const r = await route.fetch();
      if (r.status() !== 200) return route.fulfill({ response: r });
      return json(route, ndiOver(await r.json()));
    });
    await pg.route(/\/api\/play(\?|$)/, async (route) => {
      const b = route.request().postDataJSON();
      if (b && b.ndi && fake.playErr) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: fake.playErr }) });
      if (b && b.ndi) return json(route, { ok: true });
      return route.fulfill({ response: await route.fetch() });
    });
    await pg.route(/\/api\/inputs(\?|$)/, (route) => json(route, { running: false, current: null, modes: ['720p30', '1080p30'], devices: [{ id: 'video0', name: 'USB3.0 HDMI capture' }] }));
    await pg.route(/\/api\/screen(\/confirm|\/revert)?(\?|$)/, async (route) => {
      const q = route.request(), p = new URL(q.url()).pathname;
      const d = await (await ctx.request.get(base + '/api/screen')).json();
      if (q.method() === 'POST') {
        if (p === '/api/screen') fake.scr = { saved: q.postDataJSON().mode, pending: { mode: q.postDataJSON().mode, previous: d.saved, state: 'waiting', seconds_left: 15 } };
        else if (p === '/api/screen/confirm') fake.scr = { saved: fake.scr.saved, pending: null };
        else fake.scr = { saved: fake.scr ? fake.scr.pending.previous : d.saved, pending: null };
      }
      if (fake.scr) Object.assign(d, fake.scr);
      return json(route, d);
    });
    await pg.route(/\/api\/renderer(\?|$)/, async (route) => {
      const q = route.request();
      const d = await (await ctx.request.get(base + '/api/renderer')).json();
      if (q.method() === 'POST') {
        const b = q.postDataJSON();
        Object.keys(b).forEach((k) => { fake.rnd[k] = b[k] === 'auto' && k === 'sources' ? null : b[k]; });
      }
      d.available = true;
      delete d.new_why;            // (built and able to run here, so no reason New cannot: D179)
      d.use = fake.rnd.use;
      d.detail = fake.rnd.detail;
      d.final = fake.rnd.final;
      d.sources = Object.assign({}, d.sources, { chosen: fake.rnd.sources });
      delete d.why;
      return json(route, d);
    });
    await pg.route(/\/api\/stats-overlay(\?|$)/, async (route) => {
      const q = route.request();
      const d = await (await ctx.request.get(base + '/api/stats-overlay')).json();
      if (q.method() === 'POST') {
        const b = q.postDataJSON();
        fake.stats = { on: b.on, corner: b.corner || fake.stats.corner, seconds_left: b.on ? 900 : null };
      }
      return json(route, Object.assign(d, fake.stats));
    });
    await pg.route(/\/api\/output(\?|$)/, async (route) => {
      if (route.request().method() === 'POST') fake.out.saved = route.request().postDataJSON().output;
      return json(route, fake.out);
    });
  };

  // -- the node as it was --
  const mods = (await get('/api/modules')).modules;
  const was = (id) => mods.some((m) => m.id === id && m.enabled);
  const before = { ndiOn: was('inputs-ndi'), midiOn: was('control-midi'), midi: null, ndi: null, plugged: false };
  assert(o.midi && fs.existsSync(o.midi), 'the harness\'s MIDI folder (o.midi) is needed: tests/ui/panel-next.test.js passes info.midi_dir');
  const plug = path.join(o.midi, 'plug');
  const devices = [];
  const pages = [];
  try {
    if (!before.ndiOn) assert.strictEqual((await post('/api/modules/inputs-ndi', { enabled: true })).status, 200, 'NDI input on');
    if (!before.midiOn) assert.strictEqual((await post('/api/modules/control-midi', { enabled: true })).status, 200, 'MIDI on');
    before.ndi = await get('/api/ndi');
    before.midi = await get('/api/midi');
    if (!before.midi.enabled) assert.strictEqual((await post('/api/midi', { enabled: true })).status, 200, 'MIDI enabled');
    before.plugged = fs.existsSync(plug);
    if (!before.plugged) fs.writeFileSync(plug, '');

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

    // -- the rows: every Advanced row is a page here (the last two since D172, tests/ui/next-setup-advanced-3.js) --
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxadvanced > .nx-row')).map((r) => [r.id, r.tagName, r.querySelector('.nx-chev').textContent]));
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'BUTTON').map((r) => r[0]), ['nxset-output', 'nxset-mapping', 'nxset-inputs', 'nxset-controllers', 'nxset-audio', 'nxset-shaders', 'nxset-others', 'nxset-node']);
    assert.deepStrictEqual(rows.filter((r) => r[1] === 'A').map((r) => [r[0], r[2]]), []);

    // ================= Inputs =================
    await open(page, 'inputs');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-inputs .nx-cap')).map((c) => c.textContent)),
      ['NDI sources', 'Sources pads may hold', 'NDI sound', 'Where the node looks', 'Capture devices']);
    const top = await page.evaluate(() => [document.getElementById('nxinkind').getBoundingClientRect().top, document.getElementById('nxinadd').getBoundingClientRect().top, document.querySelector('#nxpg-inputs .nx-cap').getBoundingClientRect().top]);
    assert(top[0] < top[2] && top[1] < top[2], 'Add is at the top of Inputs');
    await until(async () => (await text(page, '#nxinsrc')).includes('CAM 1') || await text(page, '#nxinsrc'), 'the sources are listed');
    assert.strictEqual(await text(page, '#nxincap [data-key="in-cap-video0"] b'), 'USB3.0 HDMI capture');
    // the kind of entry: the field's name and its length follow it, and nothing moves
    let box = await at(page, ROWS('inputs'));
    await choose(page, '#nxinkind', 'group');
    await until(async () => (await text(page, '#nxintextname')) === 'Group' || await text(page, '#nxintextname'), 'the field is a group');
    assert.strictEqual(await page.getAttribute('#nxintext', 'maxlength'), '64');
    assert.deepStrictEqual(await at(page, ROWS('inputs')), box, 'another kind moves nothing');
    await choose(page, '#nxinkind', 'address');
    // an empty field is said, nothing sent
    await page.click('#nxinadd');
    await until(async () => (await text(page, '#nxinmsg')) === 'Type the address first.' || await text(page, '#nxinmsg'), 'an empty field is said');
    assert.deepStrictEqual(taken(), []);
    // an address added, then removed after a question
    await page.fill('#nxintext', '192.168.1.77');
    await page.click('#nxinadd');
    await says(page, '192.168.1.77 is added.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'add_address', address: '192.168.1.77' }]]);
    assert.strictEqual(await page.inputValue('#nxintext'), '', 'the field is emptied');
    await until(async () => await page.$('#nxinrm-address-0') !== null || await text(page, '#nxinscope'), 'the address has a Remove');
    await guarded(page, '#nxinrm-address-0', 'in-address-192.168.1.77');
    assert.match(await text(page, '#nxinscope .nx-ask'), /Remove 192\.168\.1\.77\?The node stops asking it for sources\./);
    await keepIt(page, 'in-address-192.168.1.77');
    await says(page, 'Nothing was removed.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxinrm-address-0', 'in-address-192.168.1.77');
    await yes(page, 'in-address-192.168.1.77');
    await says(page, '192.168.1.77 is removed.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'remove_address', address: '192.168.1.77' }]]);
    // a group, with Enter
    await choose(page, '#nxinkind', 'group');
    await page.fill('#nxintext', 'Leyline Test');
    await page.press('#nxintext', 'Enter');
    await says(page, 'Leyline Test is added.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'add_group', group: 'Leyline Test' }]]);
    await until(async () => await page.$('#nxinrm-group-0') !== null || await text(page, '#nxinscope'), 'the group has a Remove');
    await guarded(page, '#nxinrm-group-0', 'in-group-Leyline Test');
    await yes(page, 'in-group-Leyline Test');
    await says(page, 'Leyline Test is removed.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'remove_group', group: 'Leyline Test' }]]);
    // a discovery server while an NDI source is on the screen: asked first, as NDI starts again; then removed
    fake.ndiOn = true;
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => !!d.player.ndi)) || 'no', 'the fake is in place');
    await pause(1500);
    await choose(page, '#nxinkind', 'discovery');
    await page.fill('#nxintext', '192.168.1.5');
    await guarded(page, '#nxinadd', 'in-add');
    assert.strictEqual(await text(page, '#nxinaddrow .nx-ask .nx-q'), 'Add 192.168.1.5?NDI starts again on the node: the source on the screen stops, and is started again by hand.');
    await keepIt(page, 'in-add');
    await says(page, 'Nothing was added.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxinadd', 'in-add');
    await yes(page, 'in-add');
    await says(page, '192.168.1.5 is added.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'add_discovery', server: '192.168.1.5' }]]);
    await until(async () => await page.$('#nxinrm-server-0') !== null || await text(page, '#nxinscope'), 'the server has a Remove');
    await guarded(page, '#nxinrm-server-0', 'in-server-192.168.1.5');
    await yes(page, 'in-server-192.168.1.5');
    await says(page, '192.168.1.5 is removed.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'remove_discovery', server: '192.168.1.5' }]]);
    fake.ndiOn = false;
    // the page asks before a Play while its last status still shows the NDI source loaded: wait for a poll without it
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => !d.player.ndi && d.player.loaded !== true)) || 'no', 'the fake is gone');
    await pause(1500);
    await choose(page, '#nxinkind', 'address');
    // Play of a source: at once while nothing is loaded, asked first over something loaded
    await page.click('#nxinplay-0');
    await says(page, 'Showing CAM 1.');
    assert.deepStrictEqual(taken(), [['/api/play', { ndi: 'cam1' }]]);
    fake.loaded = true;
    await until(async () => await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((d) => d.player.loaded === true)) || 'no', 'the fake is in place');
    await pause(1500);
    await guarded(page, '#nxinplay-0', 'in-src-cam1');
    assert.match(await text(page, '#nxinsrc .nx-ask'), /Show CAM 1\?It takes the place of what is playing now\./);
    await keepIt(page, 'in-src-cam1');
    await says(page, 'Nothing was changed.');
    await guarded(page, '#nxinplay-0', 'in-src-cam1');
    await yes(page, 'in-src-cam1');
    await says(page, 'Showing CAM 1.');
    assert.deepStrictEqual(taken(), [['/api/play', { ndi: 'cam1' }]]);
    fake.loaded = false;
    // a source that sends only sound: Use for sound
    await page.click('#nxinuse-1');
    await says(page, 'NDI sound now comes from Room mic.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'sound_from', id: 'mix1' }]]);
    // the sound: the source and its delay apply only to "one source", hidden otherwise with no room kept (D182)
    await until(async () => (await page.inputValue('#nxinsoundmode')) === 'one' || await page.inputValue('#nxinsoundmode'), 'one source');
    const vis = () => page.evaluate(() => ['in-soundfrom', 'in-delay'].map((k) => { const r = document.querySelector('#nxinsound [data-key="' + k + '"]'); return r ? (r.getClientRects().length ? 'visible' : 'hidden') : 'none'; }));
    const soundPivot = '#nxinsound [data-key="in-sound"]';
    await until(async () => JSON.stringify(await vis()) === '["visible","visible"]' || await vis(), 'the source and the delay are shown');
    box = await upTo(page, ROWS('inputs'), soundPivot);
    near(await page.evaluate(stacked, '#nxinsound > *'), 'the source and the delay directly under Sound');
    await choose(page, '#nxinsoundmode', 'none');
    await says(page, 'NDI pictures play without sound.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'sound', on: false }]]);
    await until(async () => JSON.stringify(await vis()) === '["hidden","hidden"]' || await vis(), 'the rows that do not apply are hidden');
    assert.deepStrictEqual(await upTo(page, ROWS('inputs'), soundPivot), box, 'no sound moves nothing above it');
    near(await page.evaluate(gaps, ['#nxinsound', '#nxinsound ~ .nx-cap']), 'no sound: the next heading right after Sound');
    await choose(page, '#nxinsoundmode', 'own');
    await says(page, 'Each NDI picture plays its own sender\'s sound.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'sound_from', id: '' }]]);
    await choose(page, '#nxinsoundmode', 'one');
    await until(async () => (await text(page, '#nxinmsg')) === 'Choose the sound source below.' || await text(page, '#nxinmsg'), 'a source is asked for');
    // (a pick not made yet gives way to the node's state when that changes elsewhere)
    assert.strictEqual((await post('/api/ndi', { action: 'sound', on: false })).status, 200, 'sound off elsewhere');
    await until(async () => (await page.inputValue('#nxinsoundmode')) === 'none' || await page.inputValue('#nxinsoundmode'), 'the menu shows the node\'s state');
    await choose(page, '#nxinsoundmode', 'one');
    await until(async () => (await text(page, '#nxinmsg')) === 'Choose the sound source below.' || await text(page, '#nxinmsg'), 'a source is asked for again');
    await choose(page, '#nxinsoundfrom', 'mix1');
    await says(page, 'NDI sound now comes from Room mic.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'sound_from', id: 'mix1' }]]);
    await page.evaluate(() => { const r = document.getElementById('nxinsounddelay'); r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
    await says(page, 'The sound of an NDI picture comes 40 ms later.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'sound_delay', ms: 40 }]]);
    // a source pads may hold, removed after a question
    await guarded(page, '#nxinforget-0', 'in-pad-old1');
    await yes(page, 'in-pad-old1');
    await says(page, 'Old feed is removed.');
    assert.deepStrictEqual(taken(), [['/api/ndi', { action: 'forget', id: 'old1' }]]);
    await until(async () => (await text(page, '#nxinpads')).includes('None yet') || await text(page, '#nxinpads'), 'the list is empty');

    // ================= Controllers =================
    await open(page, 'controllers');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-controllers .nx-cap')).map((c) => c.textContent)),
      ['Add a mapping', 'MIDI', 'Controllers plugged in', 'Mappings', 'DMX and OSC']);
    await until(async () => (await text(page, '#nxmictl')).includes('Korg nanoKONTROL2') || await text(page, '#nxmictl'), 'the controllers are listed', 20000);
    // the pad row applies only to a pad: hidden otherwise with no room kept, and another action moves nothing above it
    await until(async () => await page.$('#nxmilearn') !== null || 'not read', 'MIDI is read');
    const padVis = () => shownKey(page, '#nxmiadd [data-key="mi-pad"]');
    assert.strictEqual(await padVis(), 'hidden');
    const actPivot = '#nxmiadd [data-key="mi-action"]';
    box = await upTo(page, ROWS('controllers'), actPivot);
    near(await page.evaluate(stacked, '#nxmiadd > *'), 'no pad: Learn directly under What it does');
    await choose(page, '#nxmiaction', 'pad');
    await until(async () => (await padVis()) === 'visible' || 'hidden', 'the pad row is shown for a pad');
    assert.deepStrictEqual(await upTo(page, ROWS('controllers'), actPivot), box, 'another action moves nothing above it');
    near(await page.evaluate(stacked, '#nxmiadd > *'), 'a pad: the pad directly under What it does');
    assert.strictEqual(await shownKey(page, '#nxmibank'), 'visible', 'a pad of a bank: the bank too');
    await choose(page, '#nxmiaction', 'stop');
    await until(async () => (await padVis()) === 'hidden' || 'visible', 'the pad row is hidden again');
    assert.strictEqual(await text(page, '#nxmiadd [data-key="mi-learn"] i'), 'Then move or press it within 20 s', 'the node\'s own wait (midi.py LEARN_SECONDS)');
    // a Learn the node refuses says the node's words, and they stay
    fake.learnFail = true;
    await expecting(['409'], async () => {
      await page.click('#nxmilearn');
      await says(page, 'Turn MIDI on first.');
    });
    await pause(3500);
    assert.strictEqual(await text(page, '#nxmimsg'), 'Turn MIDI on first.', 'the refusal is not replaced');
    assert.strictEqual(await text(page, '#nxmilearn'), 'Learn', 'nothing is learned');
    taken();
    // Learn, then a control moved on "keys": mapped to what the form says
    const map0 = (await get('/api/midi')).map.length;
    await page.click('#nxmilearn');
    await until(async () => (await text(page, '#nxmiadd [data-key="mi-learn"] b')) === 'Move or press a control now' || await text(page, '#nxmiadd'), 'learning');
    assert.deepStrictEqual(taken(), [['/api/midi/learn', { start: true }]]);
    fs.appendFileSync(path.join(o.midi, 'in'), 'keys: 90 3C 7F\n');
    await says(page, 'Mapped: Note 60 of keys to Stop.');
    assert.deepStrictEqual(taken(), [['/api/midi/map', { add: { source: 'keys', kind: 'note', channel: 0, number: 60, action: 'stop' } }]]);
    let m = await get('/api/midi');
    assert.strictEqual(m.map.length, map0 + 1, 'the node has the mapping');
    const id = m.map[m.map.length - 1].id, mi = m.map.length - 1;
    await until(async () => await page.$('#nxmirm-' + mi) !== null || await text(page, '#nxmimap'), 'the mapping has a Remove');
    await guarded(page, '#nxmirm-' + mi, 'mi-map-' + id);
    assert.strictEqual(await text(page, '#nxmimap .nx-ask .nx-q'), 'Remove Note 60 to Stop?The control goes back to what it did before.', 'the question names the mapping');
    await keepIt(page, 'mi-map-' + id);
    await says(page, 'Nothing was removed.');
    await guarded(page, '#nxmirm-' + mi, 'mi-map-' + id);
    await yes(page, 'mi-map-' + id);
    await says(page, 'Mapping removed.');
    assert.deepStrictEqual(taken(), [['/api/midi/map', { remove: id }]]);
    // Learn cancelled
    await page.click('#nxmilearn');
    await until(async () => (await text(page, '#nxmilearn')) === 'Cancel' || await text(page, '#nxmilearn'), 'learning again');
    await page.click('#nxmilearn');
    await says(page, 'Learning stopped.');
    assert.deepStrictEqual(taken(), [['/api/midi/learn', { start: true }], ['/api/midi/learn', { start: false }]]);
    // a Learn left behind ends with the page and with the Setup tab: the node is told, and a control moved meanwhile
    // is not mapped on coming back
    for (const leave of ['page', 'tab']) {
      const was0 = (await get('/api/midi')).map.length;
      await page.click('#nxmilearn');
      await until(async () => (await text(page, '#nxmilearn')) === 'Cancel' || await text(page, '#nxmilearn'), 'learning (' + leave + ')');
      if (leave === 'page') await page.click('#nxsetback'); else await page.click('#nxtab-play');
      await until(async () => sent.some((x) => x[0] === '/api/midi/learn' && x[1].start === false) || JSON.stringify(sent), 'leaving the ' + leave + ' stops the learn');
      await until(async () => (await get('/api/midi')).learn.active === false || 'still learning', 'the node stopped learning');
      fs.appendFileSync(path.join(o.midi, 'in'), 'keys: B0 50 40\n');      // (CC 80: outside the built-in map, so it plays nothing)
      await pause(800);
      if (leave === 'tab') await page.click('#nxtab-setup');
      await open(page, 'controllers');
      await pause(3500);
      assert.strictEqual((await get('/api/midi')).map.length, was0, 'nothing was mapped after leaving the ' + leave);
      assert(!sent.some((x) => x[0] === '/api/midi/map'), 'no mapping was sent after leaving the ' + leave);
      taken();
    }
    // the standard layout and the lights of the nanoKONTROL2 (the first controller)
    await page.click('#nxmistd-0 button[data-v="false"]');
    await says(page, 'The standard layout of Korg nanoKONTROL2 is off.');
    await page.click('#nxmistd-0 button[data-v="true"]');
    await says(page, 'The standard layout of Korg nanoKONTROL2 is on.');
    assert.deepStrictEqual(taken(), [['/api/midi', { controller: 'nanoKONTROL2', standard: false }], ['/api/midi', { controller: 'nanoKONTROL2', standard: true }]]);
    await page.click('#nxmilights-0 button[data-v="true"]');
    await says(page, 'The lights of Korg nanoKONTROL2 are on.');
    await page.click('#nxmilights-0 button[data-v="false"]');
    await says(page, 'The lights of Korg nanoKONTROL2 are off.');
    assert.deepStrictEqual(taken(), [['/api/midi', { controller: 'nanoKONTROL2', lights: true }], ['/api/midi', { controller: 'nanoKONTROL2', lights: false }]]);
    // Back to the standard: a control changed (as the classic page's drawn layout does), put back after a question;
    // the row stays, so the reset moves nothing
    m = await get('/api/midi');
    const nk = m.controllers.filter((c) => c.name === 'nanoKONTROL2')[0];
    const ctl0 = nk.controls.filter((x) => !(x.standard && x.standard.action === 'mute'))[0];
    assert.strictEqual((await post('/api/midi/map', { set: { controller: 'nanoKONTROL2', control: ctl0.id, action: { action: 'mute' } } })).status, 200, 'a control changed');
    await until(async () => (await text(page, '#nxmictl [data-key="mi-reset-nanoKONTROL2"] i')) === '1 control you changed' || await text(page, '#nxmictl [data-key="mi-reset-nanoKONTROL2"]'), 'the change is counted');
    // (the changed control is also one of the Mappings, so the reset takes it from that list: the rows above the
    // list must not move, and the list must lose it)
    const aboveMaps = async () => { const all = await at(page, ROWS('controllers')); const n = await page.evaluate((s) => [...document.querySelectorAll(s)].filter((r) => r.getClientRects().length).findIndex((r) => r.textContent.trim() === 'Mappings'), ROWS('controllers')); assert(n > 0, 'the Mappings heading'); return all.slice(0, n + 1); };
    assert.strictEqual(await page.$$eval('#nxmimap [data-key^="mi-map-"]:not([data-key="mi-map-none"])', (r) => r.length), 1, 'the changed control is listed');
    box = await aboveMaps();
    await guarded(page, '#nxmireset-0', 'mi-reset-nanoKONTROL2');
    await keepIt(page, 'mi-reset-nanoKONTROL2');
    await says(page, 'Nothing was changed.');
    await guarded(page, '#nxmireset-0', 'mi-reset-nanoKONTROL2');
    await yes(page, 'mi-reset-nanoKONTROL2');
    await says(page, 'Korg nanoKONTROL2 is back to the standard.');
    assert.deepStrictEqual(taken(), [['/api/midi/map', { reset: { controller: 'nanoKONTROL2' } }]]);
    await until(async () => (await text(page, '#nxmictl [data-key="mi-reset-nanoKONTROL2"] i')) === 'No control changed' || 'not yet', 'none changed now');
    assert.deepStrictEqual(await aboveMaps(), box, 'a reset moves nothing above the mappings');
    await until(async () => await page.isVisible('#nxmimap [data-key="mi-map-none"]') || await text(page, '#nxmimap'), 'the changed control left the mappings');
    // Remove all, after a question
    for (const n of [61, 62]) assert.strictEqual((await post('/api/midi/map', { add: { source: 'keys', kind: 'note', channel: 0, number: n, action: 'stop' } })).status, 200);
    const all = (await get('/api/midi')).map.length;
    await until(async () => await page.$('#nxmiclear') !== null || await text(page, '#nxmimap'), 'Remove all');
    assert.strictEqual(await text(page, '#nxmimap [data-key="mi-clear"] i'), all + ' mappings');
    await guarded(page, '#nxmiclear', 'mi-clear');
    assert.strictEqual(await text(page, '#nxmimap .nx-ask .nx-q'), 'Remove all ' + all + ' mappings?Each control goes back to what it did before.');
    await keepIt(page, 'mi-clear');
    await says(page, 'Nothing was removed.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await guarded(page, '#nxmiclear', 'mi-clear');
    await yes(page, 'mi-clear');
    await says(page, 'All mappings are removed.');
    assert.deepStrictEqual(taken(), [['/api/midi/map', { clear: true }]]);
    assert.strictEqual((await get('/api/midi')).map.length, 0);
    // MIDI off and on again move nothing: the controllers keep their rows, greyed, saying why
    await pause(400);
    box = await at(page, ROWS('controllers'));
    await page.click('#nxmion button[data-v="false"]');
    await says(page, 'MIDI is off.');
    await until(async () => (await text(page, '#nxmictl [data-key="mi-c-nanoKONTROL2"] i')) === 'MIDI is off' || await text(page, '#nxmictl'), 'the rows say MIDI is off');
    assert.deepStrictEqual(await at(page, ROWS('controllers')), box, 'MIDI off moves nothing');
    await greyed(page, '#nxmistd-0 button[data-v="false"]', 'the layout waits for MIDI');
    await page.click('#nxmistd-0 button[data-v="false"]', { force: true });
    await says(page, 'Switch MIDI on first.');
    await page.click('#nxmion button[data-v="true"]');
    await says(page, 'MIDI is on.');
    await until(async () => (await text(page, '#nxmictl [data-key="mi-c-nanoKONTROL2"] i')) !== 'MIDI is off' || 'still off', 'the rows are back');
    assert.deepStrictEqual(await at(page, ROWS('controllers')), box, 'MIDI on moves nothing');
    assert.deepStrictEqual(taken(), [['/api/midi', { enabled: false }], ['/api/midi', { enabled: true }]]);
    // the built-in map
    const builtin = (await get('/api/midi')).builtin;
    await page.click('#nxmibuiltin button[data-v="' + String(!builtin) + '"]');
    await says(page, 'The built-in map is ' + (builtin ? 'off.' : 'on.'));
    await page.click('#nxmibuiltin button[data-v="' + String(builtin) + '"]');
    await says(page, 'The built-in map is ' + (builtin ? 'on.' : 'off.'));
    assert.deepStrictEqual(taken(), [['/api/midi', { builtin: !builtin }], ['/api/midi', { builtin: builtin }]]);

    // ================= This node =================
    await open(page, 'node');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-node .nx-cap')).map((c) => c.textContent)),
      ['Screen mode', 'Output', 'Renderer', 'Stats on the output']);
    await until(async () => await page.$('#nxndmode') !== null || await text(page, '#nxndscreen'), 'the modes are read');
    const mode = await page.evaluate(() => document.querySelector('#nxndmode option:nth-child(2)').value);
    await choose(page, '#nxndmode', mode);
    await guarded(page, '#nxndscrtry', 'nd-mode');
    await keepIt(page, 'nd-mode');
    await says(page, 'The screen mode is as it was.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    const tryPivot = '#nxndscreen [data-key="nd-mode"]';
    box = await upTo(page, ROWS('node'), tryPivot);
    assert.strictEqual(await shownKey(page, '#nxndscreen [data-key="nd-keep"]'), 'hidden', 'nothing waits: no keep row, and no room kept for it');
    await guarded(page, '#nxndscrtry', 'nd-mode');
    await yes(page, 'nd-mode');
    await until(async () => /^Trying .*\. Keep it if the picture is right\.$/.test(await status(page)) || await status(page), 'the mode is tried');
    assert.deepStrictEqual(taken(), [['/api/screen', { mode }]]);
    await until(async () => /^Goes back in 1[0-5] s unless kept$/.test(await text(page, '#nxndscreen [data-key="nd-keep"] i')) || await text(page, '#nxndscreen [data-key="nd-keep"] i'), 'the countdown');
    assert.deepStrictEqual(await upTo(page, ROWS('node'), tryPivot), box, 'a try moves nothing above it');
    near(await page.evaluate(stacked, '#nxndscreen > *'), 'the keep row directly under Try this mode');
    await page.click('#nxndscrkeep');
    await says(page, 'Kept.');
    assert.deepStrictEqual(taken(), [['/api/screen/confirm', {}]]);
    await until(async () => (await shownKey(page, '#nxndscreen [data-key="nd-keep"]')) === 'hidden' || 'shown', 'the keep row is hidden again');
    assert.deepStrictEqual(await upTo(page, ROWS('node'), tryPivot), box, 'a keep moves nothing above it');
    // tried, then back at once
    await choose(page, '#nxndmode', 'auto');
    await guarded(page, '#nxndscrtry', 'nd-mode');
    await yes(page, 'nd-mode');
    await until(async () => await page.isEnabled('#nxndscrback') || 'not yet', 'Go back now is ready');
    await page.click('#nxndscrback');
    await says(page, 'Going back to the mode before.');
    assert.deepStrictEqual(taken(), [['/api/screen', { mode: 'auto' }], ['/api/screen/revert', {}]]);
    fake.scr = null;
    // the output, here too
    await until(async () => await page.$('#nxndconnuse') !== null || await text(page, '#nxndconn'), 'the output is read');
    await choose(page, '#nxndconnpick', 'HDMI-A-2');
    await guarded(page, '#nxndconnuse', 'oc-pick');
    await yes(page, 'oc-pick');
    await says(page, 'Output: HDMI 2. The player restarted with it.');
    assert.deepStrictEqual(taken(), [['/api/output', { output: 'HDMI-A-2' }]]);
    // the renderer: the new renderer's settings apply only to it, hidden otherwise with no room kept
    await until(async () => await page.$('#nxndruse') !== null || await text(page, '#nxndrender'), 'the renderer is read');
    const rVis = () => shownKey(page, '#nxndrender [data-key="nd-rdetail"]');
    assert.strictEqual(await rVis(), 'hidden');
    const rPivot = '#nxndrender [data-key="nd-ruse"]';
    box = await upTo(page, ROWS('node'), rPivot);
    near(await page.evaluate(stacked, '#nxndrender > *'), 'classic: Use these settings directly under Renderer');
    await choose(page, '#nxndruse', 'new');
    await until(async () => (await rVis()) === 'visible' || 'hidden', 'the new renderer\'s settings are shown');
    assert.deepStrictEqual(await upTo(page, ROWS('node'), rPivot), box, 'another renderer moves nothing above it');
    near(await page.evaluate(stacked, '#nxndrender > *'), 'new: its settings directly under Renderer');
    await choose(page, '#nxndrdetail', '720');
    await guarded(page, '#nxndruse-go', 'nd-rapply');
    assert.match(await text(page, '#nxndrender .nx-ask'), /Restart the player\?The screen goes dark for a few seconds while the player starts with New \(mctl-render\)\./);
    await yes(page, 'nd-rapply');
    await says(page, 'Saved. The player is restarting.');
    const rs = taken();
    assert.strictEqual(rs.length, 1);
    assert.deepStrictEqual([rs[0][0], rs[0][1].use, rs[0][1].detail], ['/api/renderer', 'new', 720]);
    await choose(page, '#nxndruse', 'classic');
    await guarded(page, '#nxndruse-go', 'nd-rapply');
    await yes(page, 'nd-rapply');
    await says(page, 'Saved. The player is restarting.');
    assert.strictEqual(taken()[0][1].use, 'classic');
    // the stats on the output, and their corner
    await page.click('#nxndstats button[data-v="true"]');
    await says(page, 'The stats are on the output.');
    await choose(page, '#nxndcorner', 'br');
    await says(page, 'The stats moved.');
    await page.click('#nxndstats button[data-v="false"]');
    await says(page, 'The stats are off.');
    assert.deepStrictEqual(taken(), [['/api/stats-overlay', { on: true, corner: 'tl' }], ['/api/stats-overlay', { on: true, corner: 'br' }], ['/api/stats-overlay', { on: false }]]);

    // -- a long question is read whole at every width and moves nothing --
    resetFakes();
    for (const [w, h] of [[320, 760], [390, 844], [600, 800], [820, 1180]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const [p, press, key, words, prep] of [['node', '#nxndscrtry', 'nd-mode', /^Try .*\?The player restarts and the screen goes dark for a few seconds\. Then you have 15 seconds to keep it, or it goes back by itself\.$/, async () => choose(page, '#nxndmode', mode)],
        ['inputs', '#nxinforget-0', 'in-pad-old1', /^Remove Old feed\?Pads that hold it stop playing it until a source is chosen for them again\.$/, null]]) {
        await open(page, p);
        if (prep) { await until(async () => await page.$('#nxndmode') !== null || 'not read', 'read'); await prep(); }
        await until(async () => await page.evaluate((s) => { const b = document.querySelector(s); return !!b && !b.disabled; }, press) || 'not read', press + ' is ready');
        await pause(400);
        const was0 = await at(page, ROWS(p));
        await page.evaluate((s) => document.querySelector(s).click(), press);
        await until(async () => await page.$('[data-keep="' + key + '"]') !== null || 'no question', key + ' is asked at ' + w + ' px');
        await pause(200);
        assert.deepStrictEqual(await at(page, ROWS(p)), was0, key + ': opening the question moves nothing at ' + w + ' px');
        assert.match(await text(page, '[data-key="' + key + '"] .nx-ask .nx-q'), words, key + ': its words');
        assert.deepStrictEqual(await page.evaluate(notWhole, '[data-key="' + key + '"] .nx-ask .nx-q b, [data-key="' + key + '"] .nx-ask .nx-q i, [data-key="' + key + '"] .nx-ask .nx-btn'), [], key + ': read whole at ' + w + ' px');
        await keepIt(page, key);
        await until(async () => await page.$('[data-keep="' + key + '"]') === null || 'still asked', key + ' is kept');
      }
    }
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');

    // -- narrow widths: a menu shows its value, no line is cut; every width: no name or button cut, nothing off the
    // side, every control a finger's size --
    for (const [w, h] of [[320, 760], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['inputs', 'controllers', 'node']) {
        await open(page, p);
        await pause(600);
        assert.deepStrictEqual(await page.evaluate(narrowMenus, '#nxpg-' + p + ' select'), [], p + ': each menu shows its value at ' + w + ' px');
        assert.deepStrictEqual(await page.evaluate(notWhole, '#nxpg-' + p + ' .nx-row .nx-n i, #nxpg-' + p + ' .nx-padmsg, #nxpgtitle'), [], p + ': no line is cut at ' + w + ' px');
      }
    }
    for (const [w, h] of [[320, 640], [390, 844], [600, 800], [820, 1180], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['inputs', 'controllers', 'node']) {
        await open(page, p);
        await pause(400);
        const sel = '#nxpg-' + p + ' .nx-row .nx-n b, #nxpg-' + p + ' .nx-btn, #nxpg-' + p + ' .nx-seg button, #nxpg-' + p + ' select';
        assert.deepStrictEqual(await page.evaluate(cutOrOut, sel), [], p + ' at ' + w + ' px');
        assert.deepStrictEqual(await page.evaluate(small, '#nxpg-' + p + ' .nx-btn, #nxpg-' + p + ' .nx-seg, #nxpg-' + p + ' select, #nxpg-' + p + ' input[type="text"]'), [], p + ': every control a finger\'s size at ' + w + ' px');
      }
    }

    // -- an NDI name is "MACHINE (Source name)": in both lists the source name is the row's name, whole (two lines
    // at most), the machine and the address on the line under it, the whole name in the title; the menu of the sound
    // source too. An error is read whole in the page's line and in the status line, laid over what is under them,
    // and moves nothing --
    fake.allowed = [{ id: 'fs1', name: 'FIRESPRAY-31.LOCAL (Test Pattern)', from: '192.168.0.159:5962' },
      { id: 'fs2', name: 'FIRESPRAY-31.LOCAL (Scan Converter Output 2)', from: '192.168.0.159:5963' }];
    fake.sources = SRC.map((x) => Object.assign({}, x)).concat([{ id: 'lm1', name: 'LM-183EEFDF59ED.DHCP.USASK.CA (macOS AV Output)', from: '192.168.0.12:5961', sound_only: false, twins: false }]);
    const LONG = 'LM-183EEFDF59ED.DHCP.USASK.CA (macOS AV Output) sent no picture in 10 seconds: check that it still sends';
    for (const [w, h] of [[320, 760], [360, 800], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, 'inputs');
      await until(async () => (await text(page, '#nxinpads')).includes('Scan Converter Output 2') && (await text(page, '#nxinsrc')).includes('macOS AV Output') || await text(page, '#nxinpads'), 'the sources are listed at ' + w + ' px');
      const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxinpads .nx-row, #nxinsrc .nx-row')).filter((r) => r.querySelector('.nx-n b[title]'))
        .map((r) => { const b = r.querySelector('.nx-n b'), i = r.querySelector('.nx-n i'); return [b.textContent, b.title, i ? i.textContent : '']; }));
      assert.deepStrictEqual(rows.slice(0, 2), [['CAM 1', 'CAM 1', 'STUDIO-PC'], ['Room mic', 'Room mic', 'sound only · AUDIO-PC']], 'a name without a machine is as it was at ' + w + ' px');
      assert.deepStrictEqual(rows.slice(2), [['macOS AV Output', 'LM-183EEFDF59ED.DHCP.USASK.CA (macOS AV Output)', 'LM-183EEFDF59ED.DHCP.USASK.CA · 192.168.0.12:5961'],
        ['Test Pattern', 'FIRESPRAY-31.LOCAL (Test Pattern)', 'not on the network now · FIRESPRAY-31.LOCAL · 192.168.0.159:5962'],
        ['Scan Converter Output 2', 'FIRESPRAY-31.LOCAL (Scan Converter Output 2)', 'not on the network now · FIRESPRAY-31.LOCAL · 192.168.0.159:5963']], 'the source name first, the state and the machine under it at ' + w + ' px');
      // (the state, first on the line, is drawn inside the line: measured on the words as laid out, not their text)
      const clipped = await page.evaluate(() => Array.from(document.querySelectorAll('#nxinpads .nx-row .nx-n i')).filter((i) => /^(not )?on the network now/.test(i.textContent)).map((i) => {
        const n = i.firstChild, len = /^(not )?on the network now/.exec(i.textContent)[0].length, r = document.createRange(), box = i.getBoundingClientRect();
        r.setStart(n, 0); r.setEnd(n, len);
        const out = Array.from(r.getClientRects()).filter((x) => x.right > box.right + 0.5 || x.bottom > box.bottom + 0.5 || x.left < box.left - 0.5);
        return out.length ? i.textContent + ': ' + JSON.stringify(out.map((x) => [Math.round(x.right), Math.round(x.bottom)])) + ' past ' + JSON.stringify([Math.round(box.right), Math.round(box.bottom)]) : '';
      }).filter(Boolean));
      assert.deepStrictEqual(clipped, [], 'the state of a source pads may hold is read at ' + w + ' px');
      assert.deepStrictEqual(await page.evaluate(notWhole, '#nxinpads .nx-n b, #nxinsrc .nx-n b'), [], 'each source name is whole at ' + w + ' px');
      assert.deepStrictEqual(await page.evaluate(cutOrOut, '#nxpg-inputs .nx-btn, #nxpg-inputs select'), [], 'Inputs with these names at ' + w + ' px');
      // the error of a Play: whole in the page's line and in the status line, and nothing moves
      fake.playErr = LONG;
      await page.evaluate(() => document.getElementById('nxinplay-2').scrollIntoView({ block: 'center' }));
      await pause(200);
      const was1 = await at(page, ROWS('inputs') + ', #nxstatus, #nxmain');
      await expecting([409], async () => { await page.click('#nxinplay-2'); await says(page, LONG + '.'); });      // (the node's refusal, faked)
      const shown = await page.evaluate(() => ['nxstatus', 'nxinmsg'].map((id) => {
        const l = document.getElementById(id), s = l.querySelector('.nx-said'), r = s.getBoundingClientRect(), lh = parseFloat(getComputedStyle(s).lineHeight);
        const cs = getComputedStyle(s);
        return [id, l.classList.contains('nx-err'), s.textContent, s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1,
          Math.round((r.height - parseFloat(cs.paddingTop) - parseFloat(cs.borderBottomWidth)) / lh), Math.round(l.getBoundingClientRect().height), r.right <= innerWidth + 1];
      }));
      assert.deepStrictEqual(shown.map((x) => x.slice(0, 4)), [['nxstatus', true, LONG + '.', true], ['nxinmsg', true, LONG + '.', true]], 'the error is read whole at ' + w + ' px: ' + JSON.stringify(shown));
      assert(shown[0][4] >= 2 && shown[0][4] <= 3 && shown[0][5] === 33 && shown[1][4] >= 2 && shown[1][4] <= 4 && shown[1][5] === 32 && shown.every((x) => x[6]), 'the lines used and kept at ' + w + ' px: ' + JSON.stringify(shown));
      if (w === 360) console.log('    360 px: the status line\'s error uses ' + shown[0][4] + ' lines, the page\'s line ' + shown[1][4]);
      const laid = () => page.evaluate(() => ['nxstatus', 'nxinmsg'].map((id) => { const l = document.getElementById(id); return [id, l.classList.contains('nx-laid'), l.classList.contains('nx-err'), l.title, Math.round(l.getBoundingClientRect().height)]; }));
      assert.deepStrictEqual(await at(page, ROWS('inputs') + ', #nxstatus, #nxmain'), was1, 'an error moves nothing at ' + w + ' px');
      // (a tap goes through the error to what is under it)
      assert.strictEqual(await page.evaluate(() => { const r = document.getElementById('nxstatus').getBoundingClientRect(); const e = document.elementFromPoint(r.left + 40, r.bottom + 12); return !!e && !e.closest('#nxstatus'); }), true, 'the error takes no tap at ' + w + ' px');
      fake.playErr = '';
      if (w === 360) {
        // (after 8 s the error goes back to its line, cut, whole in its title; it is still said)
        await pause(8600);
        assert.deepStrictEqual(await laid(), [['nxstatus', false, true, LONG + '.', 33], ['nxinmsg', false, true, LONG + '.', 32]], 'the error goes back to its line after 8 s');
      } else if (w === 390) {
        // (a message that follows takes its place at once)
        await page.click('#nxinplay-0');
        await says(page, 'Showing CAM 1.');
        assert.deepStrictEqual(await laid(), [['nxstatus', false, false, 'Showing CAM 1.', 33], ['nxinmsg', false, false, 'Showing CAM 1.', 32]], 'a message that follows is in its line');
      }
      taken();
    }
    // the sound source's menu: the source name first
    await choose(page, '#nxinsoundmode', 'one');
    await until(async () => (await text(page, '#nxinsoundfrom')).includes('macOS AV Output') || await text(page, '#nxinsoundfrom'), 'the menu lists the sources');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.getElementById('nxinsoundfrom').options).map((x) => x.textContent).slice(-1)),
      ['macOS AV Output · LM-183EEFDF59ED.DHCP.USASK.CA · 192.168.0.12:5961'], 'the menu names a source by its source name first');
    // a standing error drawn from the node's state stays in its line: it never covers the line under it
    await expecting([409], async () => {
      fake.ndiDown = true;
      await until(async () => (await text(page, '#nxinmsg')).startsWith('The NDI input is off') || await text(page, '#nxinmsg'), 'the state error is shown', 20000);
      await pause(3500);
      const st = await page.evaluate(() => { const l = document.getElementById('nxinmsg'), s = l.querySelector('.nx-said'), n = l.nextElementSibling.getBoundingClientRect();
        return [l.classList.contains('nx-err'), l.classList.contains('nx-laid'), getComputedStyle(s).display, Math.round(l.getBoundingClientRect().bottom) <= Math.round(n.top), getComputedStyle(l).overflow]; });
      assert.deepStrictEqual(st, [true, false, 'contents', true, 'hidden'], 'a standing error stays in its line');
      fake.ndiDown = false;
      await until(async () => !(await text(page, '#nxinmsg')).startsWith('The NDI input is off') || 'still off', 'the state error goes', 20000);
    });
    await choose(page, '#nxinsoundmode', 'own');
    await says(page, 'Each NDI picture plays its own sender\'s sound.');
    taken();
    // the Library's inputs at 360: the source name first, whole, the machine on the line under it
    await page.setViewportSize({ width: 360, height: 800 });
    await page.click('#nxtab-library');
    await page.click('#nxlibkinds button[data-k="inputs"]');
    await until(async () => (await text(page, '#nxliblist')).includes('Scan Converter Output 2') || await text(page, '#nxliblist'), 'the Library lists the sources');
    const lib = await page.evaluate(() => Array.from(document.querySelectorAll('#nxliblist .nx-row.nx-ndi')).map((r) => [r.querySelector('.nx-n b').textContent, r.querySelector('.nx-n b').title, r.querySelector('.nx-n i').textContent]));
    assert.deepStrictEqual(lib.filter((x) => x[0] === 'Test Pattern' || x[0] === 'macOS AV Output'), [['macOS AV Output', 'LM-183EEFDF59ED.DHCP.USASK.CA (macOS AV Output)', 'NDI · on the network · LM-183EEFDF59ED.DHCP.USASK.CA · 192.168.0.12:5961'],
      ['Test Pattern', 'FIRESPRAY-31.LOCAL (Test Pattern)', 'NDI · not on the network now · FIRESPRAY-31.LOCAL · 192.168.0.159:5962']], 'the Library names a source by its source name: ' + JSON.stringify(lib));
    assert.deepStrictEqual(await page.evaluate(notWhole, '#nxliblist .nx-ndi .nx-n b'), [], 'each source name is whole in the Library at 360 px');
    await page.click('#nxtab-setup');
    await page.setViewportSize({ width: 390, height: 844 });
    resetFakes();
    await page.setViewportSize({ width: 390, height: 844 });
    taken();

    // -- remote support as the Owner (the node's answer faked): the keep of a mode, the renderer and the stats are
    // greyed as the node refuses them --
    {
      const rp = await ctx.newPage(), rsent = [];
      pages.push(rp);
      require('./routes').patchUnroute(rp);
      watch(rp, 'remote Owner');
      track(rp, rsent);
      await fakes(rp);
      await rp.route(/\/api\/status(\?|$)/, async (route) => {
        const d = await (await route.fetch()).json();
        if (d.device) d.device.remote = true;
        return json(route, d);
      });
      await rp.goto(base + '/next.html#setup');
      await ready(rp);
      await open(rp, 'node');
      await until(async () => await rp.$('#nxndruse-go') !== null || 'not read', 'the renderer is read');
      await greyed(rp, '#nxndruse-go', 'the renderer is chosen in the room');
      await rp.click('#nxndruse-go', { force: true });
      await says(rp, 'Not through remote support: the renderer is chosen in the room.');
      await greyed(rp, '#nxndstats button[data-v="true"]', 'the stats are turned on in the room');
      await rp.click('#nxndstats button[data-v="true"]', { force: true });
      await says(rp, 'Not through remote support: the stats are turned on in the room.');
      await greyed(rp, '#nxndscrkeep', 'a mode is kept in the room');
      await until(async () => await rp.$('#nxndconnuse') !== null || 'not read', 'the output is read');
      await greyed(rp, '#nxndconnuse', 'the output is changed in the room');
      assert.strictEqual(await rp.locator('.nx-ask:visible').count(), 0, 'no question for what is refused');
      assert.deepStrictEqual(rsent, [], 'nothing refused was sent');
      // a screen mode tried through remote support goes back by itself: the question says so
      await until(async () => await rp.$('#nxndmode') !== null || 'not read', 'the modes are read');
      await rp.selectOption('#nxndmode', mode);
      await rp.click('#nxndscrtry');
      await until(async () => await rp.$('[data-keep="nd-mode"]') !== null || 'no question', 'Try is asked');
      assert.match(await text(rp, '[data-key="nd-mode"] .nx-ask .nx-q'), /It is not kept through remote support: it goes back by itself after 15 seconds\.$/);
      await keepIt(rp, 'nd-mode');
      // Controllers: a control that shows an access code is not set through remote support
      await open(rp, 'controllers');
      await until(async () => await rp.$('#nxmilearn') !== null || 'not read', 'MIDI is read');
      await rp.selectOption('#nxmiaction', 'code_join');
      await greyed(rp, '#nxmilearn', 'an access-code control is set in the room');
      await rp.click('#nxmilearn', { force: true });
      await says(rp, 'Not through remote support: a control that shows an access code is set in the room.');
      await rp.selectOption('#nxmiaction', 'stop');
      // (a control that is not greyed has no aria-disabled at all)
      await until(async () => ((await rp.getAttribute('#nxmilearn', 'aria-disabled')) === null && await rp.isEnabled('#nxmilearn')) || 'greyed', 'another action is learned');
      assert.doesNotMatch(await text(rp, '[data-key="mi-learn"]'), /Not through remote support/, 'the reason went with the access-code action');
      assert.deepStrictEqual(rsent, [], 'nothing refused was sent');
      await rp.close();
    }

    // -- an Operator: plays a source and maps controls; the rest greyed, saying why; This node is the Owner's --
    {
      const invite = await post('/api/devices/invite', { name: 'advanced 2 operator', role: 'live' });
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
        await open(pg, 'inputs');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: play a source. The rest is the owner\'s.');
        await until(async () => await pg.$('#nxinplay-0') !== null || await text(pg, '#nxinsrc'), 'the sources are read');
        await greyed(pg, '#nxinadd', 'Add is the Owner\'s');
        await pg.click('#nxinadd', { force: true });
        await says(pg, 'The owner sets NDI up.');
        assert.strictEqual(await pg.isDisabled('#nxinkind'), true, 'the kind is the Owner\'s');
        assert.strictEqual(await pg.$('#nxinuse-1'), null, 'Use for sound is the Owner\'s');
        await pg.click('#nxinplay-0');
        await says(pg, 'Showing CAM 1.');
        assert.deepStrictEqual(os.splice(0), [['/api/play', { ndi: 'cam1' }]]);
        await open(pg, 'controllers');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: mappings, layouts and lights. The owner switches MIDI on or off.');
        await until(async () => await pg.$('#nxmion') !== null || 'not read', 'MIDI is read');
        await greyed(pg, '#nxmion button[data-v="false"]', 'MIDI on or off is the Owner\'s');
        await pg.click('#nxmion button[data-v="false"]', { force: true });
        await says(pg, 'The owner switches MIDI on or off.');
        assert.notStrictEqual(await pg.getAttribute('#nxmilearn', 'aria-disabled'), 'true', 'an Operator learns a control');
        assert.strictEqual(await pg.evaluate(() => Array.from(document.querySelectorAll('#nxmiaction option')).some((x) => /^code_/.test(x.value))), false, 'no access-code action for an Operator');
        assert.deepStrictEqual(os.splice(0), [], 'no refused control sent anything');
        // Remove all leaves the Owner's mapping that shows an access code, and says so
        for (const [n, a] of [[70, 'code_join'], [71, 'stop'], [72, 'stop']]) assert.strictEqual((await post('/api/midi/map', { add: { source: 'keys', kind: 'note', channel: 0, number: n, action: a } })).status, 200);
        await until(async () => (await text(pg, '#nxmimap [data-key="mi-clear"] i')) === '2 mappings · the owner\'s 1 stay' || await text(pg, '#nxmimap'), 'what an Operator removes is counted');
        await pg.click('#nxmiclear');
        await until(async () => await pg.$('[data-keep="mi-clear"]') !== null || 'no question', 'Remove all is asked');
        assert.strictEqual(await text(pg, '#nxmimap .nx-ask .nx-q'), 'Remove 2 mappings?Each control goes back to what it did before. The owner\'s mapping that shows an access code stays.');
        await yes(pg, 'mi-clear');
        await says(pg, '2 mappings removed. The owner\'s stay.');
        assert.deepStrictEqual(os.splice(0), [['/api/midi/map', { clear: true }]]);
        assert.deepStrictEqual((await get('/api/midi')).map.map((e) => e.action), ['code_join'], 'the Owner\'s mapping stays');
        await pg.click('#nxsetback');
        await greyed(pg, '#nxset-node', 'This node is the Owner\'s');
        await pg.click('#nxset-node', { force: true });
        await says(pg, 'The owner sets this node up.');
        assert.strictEqual(await pg.isVisible('#nxpg-node'), false, 'This node did not open');
        // remote support as an Operator (the node's answer faked): the pages do not open
        await pg.route(/\/api\/status(\?|$)/, async (route) => {
          const d = await (await route.fetch()).json();
          if (d.device) d.device.remote = true;
          d.reach = 'presenter';
          return json(route, d);
        });
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        for (const p of ['inputs', 'controllers']) {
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
      const invite = await post('/api/devices/invite', { name: 'advanced 2 guest', role: 'view' });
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
        const said = { inputs: 'Ask an operator: inputs are set by staff.', controllers: 'Ask an operator: controllers are set by staff.', node: 'The owner sets this node up.' };
        for (const p of ['inputs', 'controllers', 'node']) {
          await greyed(pg, '#nxset-' + p, p + ' is greyed');
          await pg.click('#nxset-' + p, { force: true });
          await says(pg, said[p]);
          assert.strictEqual(await pg.isVisible('#nxpg-' + p), false, p + ' did not open');
        }
      } finally { await c.close().catch(() => {}); }
    }

    assert.deepStrictEqual(problems, [], 'no console errors');
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    for (const pg of pages) await quiet(pg.close());
    if (before.ndi && !before.ndi.error) {
      const now = await get('/api/ndi').catch(() => null);
      if (now && !now.error) {
        for (const a of now.addresses || []) if (!(before.ndi.addresses || []).includes(a)) await quiet(post('/api/ndi', { action: 'remove_address', address: a }));
        for (const g of now.groups || []) if (!(before.ndi.groups || []).includes(g)) await quiet(post('/api/ndi', { action: 'remove_group', group: g }));
      }
      await quiet(post('/api/ndi', { action: 'sound_delay', ms: before.ndi.sound_delay_ms || 0 }));
      if (before.ndi.sound && !before.ndi.sound_from) await quiet(post('/api/ndi', { action: 'sound_from', id: '' }));
      else if (!before.ndi.sound) await quiet(post('/api/ndi', { action: 'sound', on: false }));
    }
    if (before.midi && !before.midi.error) {
      const now = await get('/api/midi').catch(() => null);
      const had = (before.midi.map || []).map((e) => e.id);
      if (now && !now.error) {
        for (const e of now.map || []) if (!had.includes(e.id)) await quiet(post('/api/midi/map', { remove: e.id }));
        // (Remove all took the node's own away too: they are put back as they were)
        const left = (now.map || []).map((e) => e.id);
        for (const e of before.midi.map || []) if (!left.includes(e.id)) { const x = Object.assign({}, e); delete x.id; await quiet(post('/api/midi/map', { add: x })); }
      }
      await quiet(post('/api/midi/learn', { start: false }));
      await quiet(post('/api/midi', { builtin: before.midi.builtin }));
      for (const ctl of before.midi.controllers || []) {
        if (ctl.profile) await quiet(post('/api/midi', { controller: ctl.name, standard: ctl.standard }));
        if (ctl.lights) await quiet(post('/api/midi', { controller: ctl.name, lights: ctl.lights.on }));
      }
      if (!before.midi.enabled) await quiet(post('/api/midi', { enabled: false }));
    }
    if (!before.plugged) { try { fs.unlinkSync(plug); } catch (e) { /* already gone */ } }
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    if (!before.midiOn) await quiet(post('/api/modules/control-midi', { enabled: false }));
    if (!before.ndiOn) await quiet(post('/api/modules/inputs-ndi', { enabled: false }));
    await ctx.close().catch(() => {});
  }
}

module.exports = { check };

// Run alone: a node of the harness, a device paired with its PIN, the checks, and the node stopped again.
if (require.main === module) {
  const { chromium } = require('playwright');
  const { spawn } = require('child_process');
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup advanced 2 test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports, midi: info.midi_dir });
      console.log('new panel Setup, Inputs, Controllers and This node: OK');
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
