// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Play screen, the Live page (D156 to D158, mctl/web/next.html): the Now panel with More, the four
// pages of Play, banks of 16 pads and the source selector of a pad, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (the checks open pages of their own with them, so the caller's page is not moved)
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-live.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: the pads are the node's (GET /api/pads), 16 a bank in four rows of four, each with its number, its
// kind and its name, and all 16 in view at 390 x 844 with nothing wider than the panel and nothing to scroll; a tap
// plays the pad (POST /api/play {pad}) and says so with the transition in use; the pad that plays is outlined and
// the Now panel says its name and Live, Paused or Stopped without moving anything; an empty pad says to hold it; a
// hold of the pad opens the source selector over the whole panel from the top and plays nothing; a hold the browser
// cancels and a finger that moves open nothing; Save writes the pad (POST /api/pads) and Cancel writes nothing;
// Clear pad asks in place first; pads 13 to 16 are assigned and played as the others; More opens Transition and
// Volume over what is under the Now panel and moves no pad (D164); the transitions offered are the ones the
// node names and no Beat sync; the volume goes as far as the node says; Play has two pages, Live and FX;
// a Guest (a real one, paired with a guest link) plays a pad and can assign none, by the panel and by the node; at
// 820 and 1440 Transition and Volume are in view without More and the 16 pads stay in view; and none of it breaks
// the page's policy. The pads, the transition and the volume are put back as they were.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
function box(id) { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }
// Where the frame's bars and the parts of Play are, to see that nothing moved.
function places() {
  const b = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  return { place: b('nxplace'), status: b('nxstatus'), main: b('nxmain'), foot: b('nxfoot'), now: b('nxnow'), mode: b('nxmode'), bank: b('nxbank'), pads: b('nxpads'), scrollY: window.scrollY, scrolled: document.getElementById('nxmain').scrollTop };
}
function tooWide() {
  const out = [], w = window.innerWidth;
  if (document.documentElement.scrollWidth > w) out.push('the page is ' + document.documentElement.scrollWidth + ' wide in a window of ' + w);
  document.querySelectorAll('#nx *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (r.right > w + 0.5 || r.left < -0.5) out.push((el.id ? '#' + el.id : el.className || el.tagName) + ' ' + Math.round(r.left) + ' to ' + Math.round(r.right));
  });
  return out;
}
// The pads as the page shows them: [number, kind, name, playing, empty]
function padsShown() {
  return Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((b) => [b.querySelector('.nx-k').textContent, (b.querySelector('.nx-pv') || {}).textContent || '',
    b.querySelector('b').textContent, b.classList.contains('nx-on'), b.classList.contains('nx-empty')]);
}
// Every pad whole inside the open screen, and the screen with nothing to scroll.
function padsInView() {
  const m = document.getElementById('nxmain'), mr = m.getBoundingClientRect();
  const out = Array.from(document.querySelectorAll('#nxpads .nx-pad')).filter((b) => { const r = b.getBoundingClientRect(); return r.top < mr.top - 0.5 || r.bottom > mr.bottom + 0.5; }).map((b) => b.id);
  return { cut: out, scroll: [m.scrollHeight, m.clientHeight], n: document.querySelectorAll('#nxpads .nx-pad').length };
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // 409: NDI input is off on the harness, and the selector's Inputs says so in the node's words; 403: what the node
  // answers the Guest who tries to assign; 503: a player that has not started yet, when this file runs alone.
  // 400 is a save refused on purpose.
  const expected = /status of (400|403|409|503)/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'Play');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
  const says = (text, ms, pg) => (pg || page).waitForFunction((t) => document.getElementById('nxstatus').textContent === t, text, { timeout: ms || 8000 })
    .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await status(pg))); });
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => { if (q.method() === 'POST' && /\/api\/(play|pads|mix|control)$/.test(q.url())) into.push([new URL(q.url()).pathname, q.postDataJSON()]); });
  track(page, sent);
  // a press of the mouse that lasts: down, wait, up, on the middle of the control. A read of the pads that changed them
  // draws the grid again; a pad taken off in that moment has no box, so it is looked for again (at most 2 s)
  const press = async (sel, ms, pg) => {
    let b = null;
    for (let i = 0; i < 40 && !b; i++) {
      b = await (pg || page).locator(sel).boundingBox();
      if (!b) await pause(50);
    }
    assert(b, sel + ' is on the page to be pressed');
    await (pg || page).mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await (pg || page).mouse.down();
    await pause(ms);
    await (pg || page).mouse.up();
  };
  const sheetOpen = () => page.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
  const sheetShut = () => page.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length > 0 && document.getElementById('nxnowstate').textContent !== '', null, { timeout: 10000 });

  // What this file changes on the node, put back at the end: bank C's pads 1, 2, 3, 14 and 16, the transition, the volume.
  const before = { pads: (await get('/api/pads')).banks, mix: (await get('/api/status')).mix, volume: (await get('/api/status')).player.volume };
  const BANK = 2, MINE = [0, 1, 2, 13, 15];
  let guestId = null, wasLocked = null;
  try {
    assert.strictEqual(before.pads.length, 3, 'the node has three banks');
    assert.deepStrictEqual(before.pads.map((b) => b.pads.length), [16, 16, 16], 'a bank has 16 pads');
    for (const i of MINE) assert.strictEqual(await post('/api/pads', { bank: BANK, index: i, label: '', file: '', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: 0, label: 'Intro', file: 'intro.mkv', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: 15, label: 'Sixteen', file: 'tunnel.mkv', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/mix', { transition: 'cut', duration: 1 }), 200);
    // (a clip first: the harness starts its player at the first play, and Stop needs a player)
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);
    assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
    assert.strictEqual(await post('/api/blackout', { on: false }), 200);

    await page.goto(base + '/next.html#play');
    await ready(page);
    await says('Ready.');

    // -- the pads are the node's: 16 a bank, each with its number, kind and name --
    const data = (await get('/api/pads')).banks;
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxbank button')).map((b) => [b.textContent, b.getAttribute('aria-pressed')])),
      [['A', 'true'], ['B', 'false'], ['C', 'false']], 'a button per bank of the node, A first');
    const want = (bank, b) => bank.pads.map((p, i) => {
      const held = p.file || p.shader || p.ndi || p.render;
      const name = p.label || (p.file ? p.file.replace(/^.*\//, '').replace(/\.[^.]+$/, '') : '');
      return [String.fromCharCode(65 + b) + (i + 1), held ? null : '', held ? (name || null) : 'Empty', !held];
    });
    const same = (shown, wanted, what) => {
      assert.strictEqual(shown.length, 16, what + ': 16 pads');
      shown.forEach((s, i) => {
        const w = wanted[i];
        assert.strictEqual(s[0], w[0], what + ': the number of pad ' + (i + 1));
        if (w[1] !== null) assert.strictEqual(s[1], w[1], what + ': an empty pad has no kind');
        else assert(/^(Clip|Still|Shader|NDI|Cue)$/.test(s[1]), what + ': the kind of pad ' + w[0] + ': ' + s[1]);
        if (w[2] !== null) assert.strictEqual(s[2], w[2], what + ': the name of pad ' + w[0]);
        assert.strictEqual(s[4], w[3], what + ': pad ' + w[0] + ' is empty or not');
      });
    };
    same(await page.evaluate(padsShown), want(data[0], 0), 'bank A');
    await page.click('#nxbank button[data-bank="2"]');
    same(await page.evaluate(padsShown), want(data[BANK], BANK), 'bank C');
    const shownC = await page.evaluate(padsShown);
    assert.deepStrictEqual([shownC[0], shownC[15]], [['C1', 'Clip', 'Intro', false, false], ['C16', 'Clip', 'Sixteen', false, false]]);
    assert.strictEqual(await page.textContent('#nxpadscap'), 'Pads · hold to assign');
    assert.strictEqual(await page.locator('#nx-play .nx-chip').count(), 0, 'no chip on Play: the pad that plays is outlined');
    // four rows of four, all in view on a phone, nothing wider than the panel, nothing to scroll
    const grid = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }));
    assert.strictEqual(new Set(grid.map((g) => g[0])).size, 4, 'four columns: ' + JSON.stringify(grid));
    assert.strictEqual(new Set(grid.map((g) => g[1])).size, 4, 'four rows: ' + JSON.stringify(grid));
    const view = await page.evaluate(padsInView);
    assert.deepStrictEqual(view.cut, [], 'all 16 pads are in view at 390 x 844: ' + JSON.stringify(view));
    assert(view.scroll[0] <= view.scroll[1], 'Play has nothing to scroll at 390 x 844: ' + JSON.stringify(view.scroll));
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'nothing on Play is wider than a phone of 390');
    const first = await page.evaluate(places);
    assert.strictEqual(first.scrollY + first.scrolled, 0);

    // -- the Now panel: Stopped, and nothing in it is a chip --
    assert.strictEqual(await page.textContent('#nxnowstate'), 'Stopped');
    assert.strictEqual(await page.textContent('#nxnowname'), 'Nothing playing');
    assert.strictEqual(await page.textContent('#nxnowtc'), '--:-- / --:--');
    assert.strictEqual(await page.locator('#nxnow .nx-chip').count(), 0);
    assert(/^\d+×\d+$|^Output$/.test(await page.textContent('#nxtile')), 'the tile says the output: ' + await page.textContent('#nxtile'));
    assert.deepStrictEqual(await page.evaluate(() => { const r = document.getElementById('nxnowbar').parentNode.getBoundingClientRect(); return Math.round(r.height); }), 2, 'the progress line is 2 px');

    // -- an empty pad says to hold it, and sends nothing --
    sent.length = 0;
    await page.click('#nxpad-2');
    await says('Pad C3 is empty. Hold it to assign a source.');
    assert.deepStrictEqual(sent, []);

    // -- a tap plays the pad, with the transition in use; the pad is outlined and the Now panel follows, nothing moves --
    await page.click('#nxpad-0');
    await says('Pad C1: Intro (Cut).');
    assert.deepStrictEqual(sent.splice(0), [['/api/play', { pad: [BANK, 0] }]], 'a tap is one POST /api/play with the pad');
    await page.waitForFunction(() => document.getElementById('nxpad-0').classList.contains('nx-on') && document.getElementById('nxnowstate').textContent === 'Live', null, { timeout: 8000 })
      .catch(async () => { throw new Error('the pad that plays is outlined and the Now panel says Live: ' + JSON.stringify([await page.evaluate(padsShown), await page.textContent('#nxnow')])); });
    assert.strictEqual(await page.getAttribute('#nxpad-0', 'aria-pressed'), 'true');
    assert.strictEqual(await page.textContent('#nxnowname'), 'intro');
    assert(/intro\.mkv$/.test((await get('/api/status')).player.path), 'the node plays the pad');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('nxpad-0')).outlineStyle), 'solid', 'the live pad has an outline');
    assert.deepStrictEqual((await page.evaluate(padsShown)).filter((p) => p[3]).map((p) => p[0]), ['C1'], 'one pad is outlined');
    assert.deepStrictEqual(await page.evaluate(places), first, 'playing a pad moved nothing');
    assert.strictEqual(await post('/api/control', { action: 'pause', value: true }), 200);
    await page.waitForFunction(() => document.getElementById('nxnowstate').textContent === 'Paused', null, { timeout: 5000 });
    assert.deepStrictEqual(await page.evaluate(places), first, 'Paused moved nothing');
    assert.strictEqual(await post('/api/control', { action: 'pause', value: false }), 200);
    await page.waitForFunction(() => document.getElementById('nxnowstate').textContent === 'Live', null, { timeout: 5000 });

    // -- a hold opens the source selector over the whole panel, from the top, and plays nothing --
    sent.length = 0;
    await press('#nxpad-1', 700);
    await sheetOpen();
    await pause(300);
    assert.deepStrictEqual(sent, [], 'a hold plays nothing and writes nothing');
    assert.deepStrictEqual(await page.evaluate(box, 'nxpadsheet'), [0, 0, 390, 844], 'the selector fills the panel from the top');
    assert.strictEqual(await page.textContent('#nxpadhead'), 'Pad C2');
    assert.strictEqual(await page.textContent('#nxpadholds'), 'Empty');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxpadcancel', 'the cursor is in the selector');
    assert.deepStrictEqual(await page.evaluate(() => { const c = document.getElementById('nxpadcancel').getBoundingClientRect(), s = document.getElementById('nxpadsave').getBoundingClientRect(), k = document.getElementById('nxpadkinds').getBoundingClientRect(); return [c.top < 80, s.top < 80, s.left > c.left, k.top > s.bottom]; }),
      [true, true, true, true], 'Cancel and Save are at the top');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadkinds button')).map((b) => [b.textContent, b.getAttribute('aria-pressed')])),
      [['Clips', 'true'], ['Stills', 'false'], ['Inputs', 'false'], ['Shaders', 'false']]);
    assert.strictEqual(await page.isDisabled('#nxpadsave'), true, 'nothing chosen yet: nothing to save');
    assert.strictEqual(await page.isDisabled('#nxpadclear'), true, 'an empty pad has nothing to clear');
    await page.waitForSelector('#nxpadlist button.nx-row');
    const files = (await get('/api/media')).files;
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadlist button.nx-row i')).map((i) => i.textContent)), files.filter((f) => !/\.(png|jpe?g|bmp|gif)$/i.test(f)),
      'Clips lists the clips of the node, chosen from the list and never typed');
    assert.strictEqual(await page.locator('#nxpadsheet input[type="text"], #nxpadsheet textarea').count(), 0, 'nothing is typed in the selector');
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'the selector is not wider than the panel');
    // the other kinds are asked of the node when opened: stills by their file type, inputs in the node's own words;
    // the list stands at the same place on every kind: the preset of Shaders stands in the row of a clip's ending, so no
    // room is kept for it and nothing stands between the kinds and the message line (D163)
    const listTop = () => page.evaluate(() => Math.round(document.getElementById('nxpadlist').getBoundingClientRect().top));
    const tops = [['clips', await listTop()]];
    await page.click('#nxpadkinds [data-k="stills"]');
    tops.push(['stills', await listTop()]);
    await page.waitForFunction(() => document.querySelectorAll('#nxpadlist .nx-row').length > 0);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadlist button.nx-row i')).map((i) => i.textContent)), files.filter((f) => /\.(png|jpe?g|bmp|gif)$/i.test(f)));
    await page.click('#nxpadkinds [data-k="shaders"]');
    await page.waitForFunction(() => document.querySelectorAll('#nxpadlist .nx-row').length > 0 && !/^Loading/.test(document.getElementById('nxpadlist').textContent));
    assert.strictEqual(await page.isVisible('#nxpadpresetrow'), true, 'a shader has the preset it starts with');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('nxpadpresetrow').parentNode.id, document.getElementById('nxpadend').getClientRects().length]), ['nxpadrow', 0],
      'the preset stands in the row of the ending, which a shader does not have');
    {
      const gap = await page.evaluate(() => Math.round(document.getElementById('nxpadmsg').getBoundingClientRect().top - document.getElementById('nxpadkinds').getBoundingClientRect().bottom));
      assert(gap <= 0, 'no empty band between the kinds and the message line: ' + gap + ' px');
      const band = await page.evaluate(() => Math.round(document.getElementById('nxpadlist').getBoundingClientRect().top - document.getElementById('nxpadkinds').getBoundingClientRect().bottom));
      assert(band <= 16, 'between the kinds and the list only the message line, 16 px: ' + band + ' px');
    }
    tops.push(['shaders', await listTop()]);
    // (an NDI name is "MACHINE (Source name)": the source name is the row's name, the state and the machine under it)
    const ndiFake = (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sources: [{ id: 'fs1', name: 'FIRESPRAY-31.LOCAL (Test Pattern)', from: '192.168.0.159:5962', sound_only: false, twins: false }],
      allowed: [{ id: 'fs2', name: 'FIRESPRAY-31.LOCAL (Scan Converter Output 2)', from: '192.168.0.159:5963' }, { id: 'fs3', name: 'PC ( )', from: '192.168.0.9:5961' }] }) });
    await page.route(/\/api\/ndi(\?|$)/, ndiFake);
    await page.click('#nxpadkinds [data-k="inputs"]');
    await page.waitForFunction(() => document.getElementById('nxpadlist').textContent.includes('Scan Converter Output 2'), null, { timeout: 8000 });
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadlist .nx-row.nx-ndi')).map((r) => [r.querySelector('.nx-n b').textContent, r.querySelector('.nx-n b').title, r.querySelector('.nx-n i').textContent])),
      [['Test Pattern', 'FIRESPRAY-31.LOCAL (Test Pattern)', 'on the network now · FIRESPRAY-31.LOCAL · 192.168.0.159:5962'],
        ['Scan Converter Output 2', 'FIRESPRAY-31.LOCAL (Scan Converter Output 2)', 'not on the network now · FIRESPRAY-31.LOCAL · 192.168.0.159:5963'],
        ['PC ( )', 'PC ( )', 'not on the network now · 192.168.0.9:5961']], 'the selector names an NDI source by its source name, a blank one by the whole name');
    await page.unroute(/\/api\/ndi(\?|$)/, ndiFake);
    assert((await page.textContent('#nxpadlist')).length > 10, 'Inputs says what the node says: ' + await page.textContent('#nxpadlist'));
    tops.push(['inputs', await listTop()]);
    await page.click('#nxpadkinds [data-k="clips"]');
    assert.strictEqual(await page.isVisible('#nxpadpresetrow'), false);
    tops.push(['clips', await listTop()]);
    assert.strictEqual(new Set(tops.map((t) => t[1])).size, 1, 'the list does not move from one kind to another: ' + JSON.stringify(tops));
    // choose a clip, Once, and Save: one POST /api/pads in the form the classic editor sends
    await page.click('#nxpadlist button.nx-row[data-id="tunnel.mkv"]');
    assert.strictEqual(await page.getAttribute('#nxpadlist button.nx-row[data-id="tunnel.mkv"]', 'aria-pressed'), 'true');
    assert.strictEqual(await page.isDisabled('#nxpadsave'), false);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadend button')).map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.disabled])),
      [['Loop', 'true', false], ['Once', 'false', false], ['Once, hold', 'false', false]]);
    await page.click('#nxpadend [data-e="stop"]');
    assert.deepStrictEqual(sent, [], 'choosing writes nothing');
    await page.click('#nxpadsave');
    await sheetShut();
    await says('Pad C2 now plays tunnel.');
    assert.deepStrictEqual(sent.splice(0), [['/api/pads', { bank: BANK, index: 1, label: 'tunnel', file: 'tunnel.mkv', ending: 'stop' }]]);
    assert.deepStrictEqual((await get('/api/pads')).banks[BANK].pads[1], { label: 'tunnel', file: 'tunnel.mkv', ending: 'stop' }, 'the node holds the pad');
    assert.deepStrictEqual((await page.evaluate(padsShown))[1].slice(0, 3), ['C2', 'Clip', 'tunnel']);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxpad-1', 'the cursor is back on the pad');
    assert.deepStrictEqual(await page.evaluate(places), first, 'the selector moved nothing');

    // -- a hold the browser cancels opens nothing; nor does a finger that moves; nor a tap --
    for (const [what, then] of [['pointercancel', {}], ['pointermove', { clientX: 400, clientY: 400 }], ['pointerleave', {}]]) {
      await page.evaluate(() => document.getElementById('nxpad-1').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, pointerType: 'touch', clientX: 10, clientY: 10 })));
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxpad-1').classList.contains('nx-arm')), true, 'the hold has begun');
      await pause(150);
      await page.evaluate(([w, t]) => document.getElementById('nxpad-1').dispatchEvent(new PointerEvent(w, Object.assign({ bubbles: true, pointerId: 9, pointerType: 'touch' }, t))), [what, then]);
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxpad-1').classList.contains('nx-arm')), false, what + ' ends the hold');
      await pause(700);
      assert.strictEqual(await page.isHidden('#nxpadsheet'), true, 'after ' + what + ' no selector opens');
    }
    assert.deepStrictEqual(sent, [], 'a cancelled hold sends nothing');
    // the keyboard holds the same way: Space held opens the selector and plays nothing, and letting go inside the
    // selector presses nothing there; Escape closes it
    await page.focus('#nxpad-1');
    await page.keyboard.down('Space');
    await sheetOpen();
    await page.keyboard.up('Space');
    await pause(200);
    assert.strictEqual(await page.isVisible('#nxpadsheet'), true, 'letting go of the key leaves the selector open');
    assert.deepStrictEqual(sent, [], 'a held key opens the selector and plays nothing');
    // Cancel and Escape write nothing
    await page.waitForSelector('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    await page.click('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    assert.strictEqual(await page.isDisabled('#nxpadsave'), false);
    await page.keyboard.press('Escape');
    await sheetShut();
    await press('#nxpad-1', 700);
    await sheetOpen();
    assert.strictEqual(await page.textContent('#nxpadholds'), 'Plays tunnel');
    assert.strictEqual(await page.getAttribute('#nxpadend [data-e="stop"]', 'aria-pressed'), 'true', 'the selector opens on what the pad holds');
    await page.waitForSelector('#nxpadlist button.nx-row.nx-sel[data-id="tunnel.mkv"]');
    assert.strictEqual(await page.isDisabled('#nxpadsave'), true, 'nothing changed: nothing to save');
    await page.click('#nxpadcancel');
    await sheetShut();
    assert.deepStrictEqual(sent, [], 'Cancel and Escape write nothing');
    assert.deepStrictEqual((await get('/api/pads')).banks[BANK].pads[1], { label: 'tunnel', file: 'tunnel.mkv', ending: 'stop' });

    // -- a key held down repeats, as a real keyboard's does (each keyboard.down of a key that is down is a repeat):
    //    the repeats press nothing in the selector, nor does the key's release; once let go, the key works again --
    await page.evaluate(() => { window.nxRepeats = 0; window.addEventListener('keydown', (e) => { if (e.repeat) window.nxRepeats++; }, true); });
    for (const key of ['Space', 'Enter']) {
      await page.focus('#nxpad-1');
      await page.keyboard.down(key);
      await sheetOpen();
      for (let n = 0; n < 12; n++) { await page.keyboard.down(key); await pause(33); }
      await page.keyboard.up(key);
      await pause(200);
      assert.strictEqual(await page.isVisible('#nxpadsheet'), true, key + ' held, repeating and let go leaves the selector open');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxpadcancel', key + ': the cursor is still on Cancel');
      await page.keyboard.press(key);
      await sheetShut();
    }
    assert(await page.evaluate(() => window.nxRepeats) >= 24, 'the keys repeated: ' + await page.evaluate(() => window.nxRepeats));
    assert.deepStrictEqual(sent, [], 'a held, repeating key plays nothing and writes nothing');

    // -- the context menu of a pad opens the selector without a hold (a right click, the menu key, Shift+F10, a
    //    screen reader), and the browser's menu does not open; the pad's description says so --
    assert.strictEqual(await page.getAttribute('#nxpad-1', 'aria-describedby'), 'nxpadhow');
    assert.strictEqual(await page.textContent('#nxpadhow'), 'Hold the pad, or open its context menu, to choose its source.');
    assert.strictEqual(await page.isVisible('#nxpadhow'), false, 'the description is no control on the page');
    await page.evaluate(() => { window.nxMenus = []; document.addEventListener('contextmenu', (e) => window.nxMenus.push(e.defaultPrevented)); });
    await page.click('#nxpad-1', { button: 'right' });
    await sheetOpen();
    assert.strictEqual(await page.textContent('#nxpadhead'), 'Pad C2');
    await page.click('#nxpadcancel');
    await sheetShut();
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxpad-1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))), false,
      'a context menu asked for by the keyboard or a screen reader is taken');
    await sheetOpen();
    await page.click('#nxpadcancel');
    await sheetShut();
    assert.deepStrictEqual(await page.evaluate(() => window.nxMenus), [true, true], 'the browser\'s menu is not opened');
    assert.deepStrictEqual(sent, [], 'the context menu plays nothing');

    // -- new pads from the node while a pad is held and while its selector is open are drawn after it closes, and a
    //    pad that has the cursor keeps it when the grid is drawn again --
    await page.evaluate(() => { document.getElementById('nxpad-1').nxOld = true; });
    const fresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));       // the page asks for the pads again
    const padsGet = () => page.waitForResponse((q) => /\/api\/pads$/.test(q.url()) && q.request().method() === 'GET', { timeout: 5000 });
    {
      const b = await page.locator('#nxpad-1').boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      assert.strictEqual(await post('/api/pads', { bank: BANK, index: 2, label: 'Three', file: 'intro.mkv', ending: 'loop' }), 200);
      const got = padsGet();
      await fresh();
      await got;
      await pause(600);
      await page.mouse.up();
    }
    await sheetOpen().catch(() => { throw new Error('new pads during a hold should not end it'); });
    await pause(1200);                     // a poll or more while it is open
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('nxpad-1').nxOld === true, document.querySelector('#nxpad-2 b').textContent]), [true, 'Empty'],
      'the grid is not drawn again while the selector is open');
    await page.click('#nxpadcancel');
    await sheetShut();
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('nxpad-1').nxOld === true, document.querySelector('#nxpad-2 b').textContent, document.activeElement.id]),
      [false, 'Three', 'nxpad-1'], 'drawn when it closes, with the cursor back on the pad');
    await page.focus('#nxpad-5');
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: 2, label: '', file: '', ending: 'loop' }), 200);
    {
      const got = padsGet();
      await fresh();
      await got;
    }
    await page.waitForFunction(() => document.querySelector('#nxpad-2 b').textContent === 'Empty', null, { timeout: 5000 });
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxpad-5', 'the cursor stays on pad 6 when the grid is drawn again');
    assert.deepStrictEqual(sent, [], 'none of it sent anything');

    // -- Clear pad asks first, in place --
    await press('#nxpad-1', 700);
    await sheetOpen();
    const row = await page.evaluate(box, 'nxpadrow');
    await page.click('#nxpadclear');
    assert.deepStrictEqual(sent, [], 'Clear pad asks first');
    assert.strictEqual(await page.isVisible('#nxpadask'), true);
    assert.strictEqual(await page.textContent('#nxpadaskq'), 'Clear pad C2?');
    assert.deepStrictEqual(await page.evaluate(box, 'nxpadask'), row, 'the question stands where the row stood');
    await page.click('#nxpadkeep');
    assert.strictEqual(await page.isVisible('#nxpadask'), false);
    assert.deepStrictEqual(sent, [], 'Keep clears nothing');
    await page.click('#nxpadclear');
    await page.click('#nxpadclearyes');
    await sheetShut();
    await says('Pad C2 is empty.');
    assert.deepStrictEqual(sent.splice(0), [['/api/pads', { bank: BANK, index: 1, label: '', file: '', ending: 'loop' }]]);
    assert.deepStrictEqual((await page.evaluate(padsShown))[1], ['C2', '', 'Empty', false, true]);
    // a refusal of the node stays in the selector, which stays open
    const refuse = (route) => route.request().method() === 'POST' ? route.fulfill({ status: 400, json: { error: 'invalid file name' } }) : route.continue();
    await page.route('**/api/pads', refuse);
    await press('#nxpad-1', 700);
    await sheetOpen();
    await page.waitForSelector('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    await page.click('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    await page.click('#nxpadsave');
    await page.waitForFunction(() => document.getElementById('nxpadmsg').textContent === 'Invalid file name', null, { timeout: 5000 });
    assert.strictEqual(await page.isVisible('#nxpadsheet'), true);
    await page.unroute('**/api/pads', refuse);
    // a save on its way is not left: Cancel waits and Escape does nothing; its answer is drawn on the pad at once
    let letGo = null;
    const gate = new Promise((done) => { letGo = done; });
    const slow = async (route) => { if (route.request().method() !== 'POST') return route.continue(); await gate; return route.continue(); };
    await page.route('**/api/pads', slow);
    await page.click('#nxpadsave');
    await page.waitForFunction(() => document.getElementById('nxpadcancel').disabled && document.getElementById('nxpadsave').disabled, null, { timeout: 3000 })
      .catch(() => { throw new Error('Cancel is not offered while a save is on its way'); });
    await page.dispatchEvent('#nxpadsheet', 'keydown', { key: 'Escape' });
    await page.click('#nxpadcancel', { force: true });
    await pause(200);
    assert.strictEqual(await page.isVisible('#nxpadsheet'), true, 'Escape and Cancel wait for the answer');
    letGo();
    await sheetShut();
    await says('Pad C2 now plays intro.');
    assert.deepStrictEqual((await page.evaluate(padsShown))[1].slice(0, 3), ['C2', 'Clip', 'intro'], 'the pad is drawn from the answer');
    await page.unroute('**/api/pads', slow);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: 1, label: '', file: '', ending: 'loop' }), 200);
    sent.length = 0;

    // -- pads 13 to 16: assigned and played as the others --
    await press('#nxpad-13', 700);
    await sheetOpen();
    assert.strictEqual(await page.textContent('#nxpadhead'), 'Pad C14');
    await page.waitForSelector('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    await page.click('#nxpadlist button.nx-row[data-id="intro.mkv"]');
    await page.click('#nxpadsave');
    await sheetShut();
    await says('Pad C14 now plays intro.');
    assert.deepStrictEqual(sent.splice(0), [['/api/pads', { bank: BANK, index: 13, label: 'intro', file: 'intro.mkv', ending: 'loop' }]]);
    assert.deepStrictEqual((await get('/api/pads')).banks[BANK].pads[13], { label: 'intro', file: 'intro.mkv', ending: 'loop' });
    await page.click('#nxpad-15');
    await says('Pad C16: Sixteen (Cut).');
    assert.deepStrictEqual(sent.splice(0), [['/api/play', { pad: [BANK, 15] }]]);
    await page.waitForFunction(() => document.getElementById('nxpad-15').classList.contains('nx-on') && document.getElementById('nxnowname').textContent === 'tunnel', null, { timeout: 8000 })
      .catch(async () => { throw new Error('pad 16 plays and is outlined: ' + JSON.stringify([await page.evaluate(padsShown), await page.textContent('#nxnowname')])); });
    assert(/tunnel\.mkv$/.test((await get('/api/status')).player.path), 'the node plays pad 16');

    // -- More: Transition and Volume open in place; the pads move by the height of the box and no more --
    assert.strictEqual(await page.isHidden('#nxmorebox'), true);
    assert.strictEqual(await page.getAttribute('#nxmore', 'aria-expanded'), 'false');
    await page.click('#nxmore');
    assert.strictEqual(await page.isVisible('#nxmorebox'), true);
    assert.strictEqual(await page.getAttribute('#nxmore', 'aria-expanded'), 'true');
    const open = await page.evaluate(places), more = await page.evaluate(box, 'nxmorebox');
    assert(more[3] > 0 && open.pads[1] - first.pads[1] <= more[3], 'the pads moved down by no more than the More box (' + more[3] + '): ' + (open.pads[1] - first.pads[1]));
    assert.strictEqual(open.pads[1] - first.pads[1], open.now[3] - first.now[3], 'and by what the Now panel grew');
    for (const k of ['place', 'status', 'main', 'foot']) assert.deepStrictEqual(open[k], first[k], 'More moved no bar: ' + k);
    assert.deepStrictEqual([open.now[0], open.now[1], open.now[2]], [first.now[0], first.now[1], first.now[2]], 'the Now panel grows downward only');
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'More is not wider than the panel');
    const st = await get('/api/status');
    const offered = await page.evaluate(() => Array.from(document.querySelectorAll('#nxtrans button')).filter((b) => !b.hidden).map((b) => b.getAttribute('data-t'))
      .concat(Array.from(document.querySelectorAll('#nxtransmore option')).map((x) => x.value).filter(Boolean)));
    assert.deepStrictEqual(offered.slice(0, 2), ['cut', 'crossfade'], 'Cut and Crossfade come first');
    assert.deepStrictEqual(offered.slice().sort(), st.mix.transitions.slice().sort(), 'the transitions offered are the ones the node names');
    assert(!/beat/i.test(await page.textContent('#nxmorebox')), 'no Beat sync');
    assert.strictEqual(await page.textContent('#nxtransx'), 'Crossfade 1 s', 'Crossfade says its time');
    assert.strictEqual(await page.getAttribute('#nxtranscut', 'aria-pressed'), 'true');
    // a status asked for before the change and answered after it (held here) says the Transition from before: it is
    // left out, so Crossfade, once lit, stays lit
    let staleOut = null, staleGo = null;
    const staleAsked = new Promise((done) => { staleOut = done; }), staleGate = new Promise((done) => { staleGo = done; });
    let holdOne = true;
    const stale = async (route) => {
      if (!holdOne || route.request().method() !== 'GET') return route.continue();
      holdOne = false;
      const answer = await route.fetch();
      staleOut();
      await staleGate;
      return route.fulfill({ response: answer });
    };
    await page.route('**/api/status', stale);
    await staleAsked;
    await page.click('#nxtransx');
    await says('Transition: Crossfade 1 s.');
    assert.deepStrictEqual(sent.splice(0), [['/api/mix', { transition: 'crossfade', duration: 1 }]]);
    await page.waitForFunction(() => document.getElementById('nxtransx').getAttribute('aria-pressed') === 'true' && document.getElementById('nxtranscut').getAttribute('aria-pressed') === 'false', null, { timeout: 5000 });
    await page.evaluate(() => {
      window.nxLit = [];       // (every draw sets it: what matters is that it is never false)
      new MutationObserver(() => window.nxLit.push(document.getElementById('nxtransx').getAttribute('aria-pressed'))).observe(document.getElementById('nxtransx'), { attributes: true, attributeFilter: ['aria-pressed'] });
    });
    const staleDone = page.waitForResponse((q) => /\/api\/status$/.test(q.url()), { timeout: 5000 });
    staleGo();
    await staleDone;
    await pause(1500);
    await page.unroute('**/api/status', stale);
    const lit = await page.evaluate(() => window.nxLit);
    assert(lit.length > 0 && lit.every((v) => v === 'true'), 'an older status did not put the Transition back for a poll: ' + JSON.stringify(lit));
    await page.selectOption('#nxtranstime', '2');
    await says('Transition: Crossfade 2 s.');
    assert.deepStrictEqual(sent.splice(0), [['/api/mix', { transition: 'crossfade', duration: 2 }]]);
    await page.waitForFunction(() => document.getElementById('nxtransx').textContent === 'Crossfade 2 s', null, { timeout: 5000 });
    assert.deepStrictEqual([(await get('/api/status')).mix.transition, (await get('/api/status')).mix.duration], ['crossfade', 2], 'the node has the transition');
    const other = st.mix.transitions.filter((n) => n !== 'cut' && n !== 'crossfade')[0];
    await page.selectOption('#nxtransmore', other);
    await page.waitForFunction((n) => document.getElementById('nxtransmore').value === n && document.getElementById('nxtransx').getAttribute('aria-pressed') === 'false', other, { timeout: 5000 });
    assert.deepStrictEqual(sent.splice(0), [['/api/mix', { transition: other, duration: 2 }]]);
    assert.strictEqual((await get('/api/status')).mix.transition, other);
    await page.click('#nxtranscut');
    await says('Transition: Cut.');
    sent.length = 0;
    assert.strictEqual(await page.isDisabled('#nxtranstime'), true, 'a cut has no time');
    // the volume: as far as the node says, sent as the classic slider sends it
    assert.strictEqual(await page.getAttribute('#nxvol', 'max'), String(st.player.volume_max), 'the volume goes as far as the node says');
    await page.evaluate(() => { const v = document.getElementById('nxvol'); v.value = '40'; v.dispatchEvent(new Event('input', { bubbles: true })); });
    await says('Volume 40.');
    assert.deepStrictEqual(sent.splice(0), [['/api/control', { action: 'volume', value: 40 }]]);
    assert.strictEqual(await page.textContent('#nxvolout'), '40');
    assert.strictEqual(Math.round((await get('/api/status')).player.volume), 40, 'the node has the volume');
    assert.deepStrictEqual(await page.evaluate(places), open, 'Transition and Volume moved nothing');
    await page.click('#nxmore');
    assert.strictEqual(await page.isHidden('#nxmorebox'), true);
    assert.strictEqual(await page.textContent('#nxmore'), 'More');
    assert.deepStrictEqual(await page.evaluate(places), first, 'closing More puts everything back');

    // -- Play has three pages, Live, FX and Controls (each has its own test, next-fx.js and next-controls.js); Live is back as it was --
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxmode button')).map((b) => b.textContent)), ['Live', 'FX', 'Controls'], 'Play has Live, FX and Controls');
    await page.click('#nxmode [data-m="fx"]');
    assert.strictEqual(await page.isHidden('#nxm-live'), true);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('.nx-mode')).filter((x) => !x.hidden).map((x) => x.id)), ['nxm-fx'], 'one page of Play is shown');
    await page.click('#nxmode [data-m="live"]');
    assert.deepStrictEqual(await page.evaluate(places), first, 'back on Live nothing has moved');

    // -- wider panels: Transition and Volume in view without More, the 16 pads in view, nothing wider than the panel --
    for (const [w, h] of [[820, 1180], [1440, 900], [320, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await pause(200);
      assert.deepStrictEqual(await page.evaluate(tooWide), [], 'Play at ' + w + ' is not wider than the window');
      if (w < 760) continue;
      assert.strictEqual(await page.isVisible('#nxmore'), false, 'no More at ' + w);
      assert.strictEqual(await page.isVisible('#nxtrans') && await page.isVisible('#nxvol'), true, 'Transition and Volume are in view at ' + w);
      const wide = await page.evaluate(padsInView);
      assert.deepStrictEqual([wide.cut, wide.n], [[], 16], 'all 16 pads are in view at ' + w + ' x ' + h + ': ' + JSON.stringify(wide));
      assert(wide.scroll[0] <= wide.scroll[1], 'Play has nothing to scroll at ' + w + ' x ' + h + ': ' + JSON.stringify(wide.scroll));
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // -- pads the node does not give: said whole in the pads' place while there are none (D164), and asked again at
    //    the next poll; the caption stays "Pads" on one line, at 320, 360, 393 and 820 --
    for (const [w, h] of [[320, 568], [360, 800], [393, 852], [820, 1180]]) {
      const fp = await ctx.newPage();
      await fp.setViewportSize({ width: w, height: h });
      watch(fp, 'Pads not read');
      const fail = (route) => route.request().method() === 'GET' ? route.fulfill({ status: 503, json: { error: 'the node is starting' } }) : route.continue();
      await fp.route('**/api/pads', fail);
      await fp.goto(base + '/next.html#play');
      await fp.waitForFunction(() => { const n = document.getElementById('nxpadsnote'); return !n.hidden && n.textContent === 'Pads could not be read. Trying again.'; }, null, { timeout: 10000 })
        .catch(async () => { throw new Error(w + ': a failed read of the pads is said: ' + JSON.stringify(await fp.textContent('#nxpadsnote'))); });
      assert.strictEqual(await fp.locator('#nxpads .nx-pad').count(), 0);
      const got = await fp.evaluate(() => {
        const n = document.getElementById('nxpadsnote'), r = n.getBoundingClientRect(), box = document.getElementById('nxpadbox').getBoundingClientRect();
        const c = document.getElementById('nxpadscap'), cr = c.getBoundingClientRect();
        const range = document.createRange(); range.selectNodeContents(n);
        const lines = new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top))).size;
        return {
          whole: n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight + 1,
          inBox: r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= Math.max(box.bottom, innerHeight) + 1,
          inView: r.right <= innerWidth && r.bottom <= innerHeight,
          // (under 440 the caption is kept for a screen reader only: D164, D167)
          lines, cap: innerWidth >= 440 ? [c.textContent.startsWith('Pads') && c.textContent.indexOf('could') < 0, Math.round(cr.height), c.scrollWidth <= c.clientWidth] : [c.textContent.indexOf('could') < 0],
        };
      });
      assert.deepStrictEqual(got, { whole: true, inBox: true, inView: true, lines: 1, cap: w >= 440 ? [true, 16, true] : [true] }, w + 'x' + h + ': the failure reads whole on one line in the pads\' place, the caption is one whole line');
      await fp.unroute('**/api/pads', fail);
      await fp.waitForFunction(() => document.querySelectorAll('#nxpads .nx-pad').length === 16 && document.getElementById('nxpadsnote').hidden, null, { timeout: 3000 })
        .catch(() => { throw new Error('the pads are asked for again at the next poll'); });
      await fp.close();
    }

    // -- a Guest, a real one: plays a pad, assigns none, by the panel and by the node --
    wasLocked = (await get('/api/status')).guest_controls.locked === true;
    if (wasLocked) assert.strictEqual(await post('/api/guests', { locked: false }), 200);
    const invite = await ctx.request.post(base + '/api/devices/invite', { data: { name: 'live page guest', role: 'view' }, headers: HEADERS });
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
      assert.strictEqual((await (await gctx.request.get(base + '/api/status')).json()).reach, 'guest', 'the node says this device is a Guest');
      await gp.click('#nxbank button[data-bank="2"]');
      assert.strictEqual(await gp.textContent('#nxpadscap'), 'Pads', 'a Guest is not told to hold');
      assert.strictEqual(await gp.getAttribute('#nxpad-0', 'aria-describedby'), null, 'nor told of the context menu');
      await gp.click('#nxmore');
      assert.deepStrictEqual(await gp.evaluate(() => ['nxtranscut', 'nxtransx', 'nxtransmore', 'nxtranstime', 'nxvol'].map((id) => document.getElementById(id).disabled)), [true, true, true, true, true],
        'the transition and the volume are not a Guest\'s');
      await gp.click('#nxmore');
      await press('#nxpad-0', 700, gp);
      await says('Guests play pads. An Operator assigns them.', 5000, gp);
      await pause(300);
      assert.strictEqual(await gp.isHidden('#nxpadsheet'), true, 'a hold opens no selector for a Guest');
      assert.deepStrictEqual(gsent, [], 'and sends nothing');
      await gp.click('#nxpad-0');
      await says('Pad C1: Intro (Cut).', 8000, gp);
      assert.deepStrictEqual(gsent.splice(0), [['/api/play', { pad: [BANK, 0] }]], 'a Guest plays a pad');
      assert(/intro\.mkv$/.test((await get('/api/status')).player.path), 'the node played it for the Guest');
      // never by hiding alone: the node refuses the Guest who asks it directly
      const direct = await gctx.request.post(base + '/api/pads', { data: { bank: BANK, index: 1, label: 'x', file: 'intro.mkv', ending: 'loop' }, headers: HEADERS });
      assert.strictEqual(direct.status(), 403, 'the node refuses a Guest who assigns a pad');
      assert.strictEqual((await gctx.request.post(base + '/api/mix', { data: { transition: 'cut', duration: 1 }, headers: HEADERS })).status(), 403, 'and one who sets the transition');
      assert.deepStrictEqual((await get('/api/pads')).banks[BANK].pads[1], { label: '', file: '', ending: 'loop' }, 'the pad is as it was');
    } finally {
      await gctx.close().catch(() => {});
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Play breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Play printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, sheet: !(document.getElementById('nxpadsheet') || {}).hidden, body: document.body.innerText.slice(0, 500) })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Play: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    if (guestId) await quiet(post('/api/devices/revoke', { id: guestId }));
    if (wasLocked) await quiet(post('/api/guests', { locked: true }));
    for (const i of MINE) {
      const p = before.pads[BANK].pads[i];
      await quiet(post('/api/pads', Object.assign({ bank: BANK, index: i }, p)));
    }
    await quiet(post('/api/mix', { transition: before.mix.transition, duration: before.mix.duration }));
    if (typeof before.volume === 'number') await quiet(post('/api/control', { action: 'volume', value: before.volume }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'live test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel Play, Live: OK');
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
