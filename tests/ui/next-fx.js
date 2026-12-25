// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Play screen, the FX page (D160, mctl/web/next.html): the slots in order, a slot's popup and the
// Strobe, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (the checks open pages of their own with them, so the caller's page is not moved)
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-fx.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: on the harness (the classic renderer, one slot) FX has slot 1 and the Strobe, all in view at 390 x 844
// with nothing to scroll; a tap opens the slot's popup over the whole panel from the top, on the list of the node's FX
// for an empty slot; a tap that lands within half a second of the opening takes nothing; an FX chosen goes on (POST
// /api/effects {id}), and the popup shows On and Off, Mix and the FX's own controls by type; Mix, Off and On are sent
// as the node takes them (POST /api/effects/values) and the node has them; Off and On on the slot's row move nothing;
// Clear slot asks in place, Keep where Clear slot was, and the confirming Clear takes no tap for half a second; Enter
// opens a slot and its repeats press nothing in the popup; Escape closes it and the cursor goes back to the slot. With
// the node's chain faked as the New renderer's (page.route): the slots the node reports are drawn (three, then four),
// the Strobe's parked copy reads as an empty slot, and On and Off, an FX chosen and Clear go to POST /api/effects/chain
// for source 1 and that slot; a refusal is said at the slot. The Strobe (its hold, renewals and release answered by
// page.route, so nothing flashes): a press holds under one holder, renews and releases on letting go; Space holds and
// its repeats hold nothing more; a press with no pointer is told to hold; Settings sends what the node takes and the
// node has it. A drag of Mix down to 0, then On, puts back the Mix from before the drag; a chain slot just filled says
// Starting... until the read made at once. By touch (CDP): a flick that starts on Hold to strobe holds nothing; a held
// finger that drifts 40 px keeps holding, and a slot pressed meanwhile opens no popup. A tap then a hold, the tap's
// answer late: each press has its own holder and the late answer releases only its own; one renewal out at a time; a
// renewal answered as not flashing ends the hold; a hold, and a put, the node never answers are given up and said at
// the control; reads that fail keep the slot, the open popup, the Strobe and its hold. A session with a presenter's
// reach asks for no chain. Stop (held) sends Stop only and leaves slot 1's FX, its Mix and values on the node and on
// the slot, and the next clip comes up with the same FX (D165). The Strobe is armed again once the node has parked it, and a saved rate above the cap reads
// as the rate the node uses. A Guest (a real one) has slot 1 only, puts an FX on and takes it off, has no Mix and no Strobe, and the
// node refuses it a value; with the room locked the Guest watches and a tap says so. None of it breaks the page's
// policy. The effect, the Strobe's settings and the guests' lock are put back as they were.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const FX = 'fx-vignette.fs';

/* eslint-disable no-undef */
// Where the frame's bars and the parts of FX are, to see that nothing moved.
function places() {
  const b = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  const out = { main: b(document.getElementById('nxmain')), foot: b(document.getElementById('nxfoot')), mode: b(document.getElementById('nxmode')),
    slots: Array.from(document.querySelectorAll('#nxfxslots > .nx-row')).map(b), strobe: b(document.getElementById('nxstrobe')), scrolled: document.getElementById('nxmain').scrollTop };
  return out;
}
// Everything of FX whole inside the open screen, the screen with nothing to scroll, nothing wider than the window.
function fits() {
  const m = document.getElementById('nxmain'), mr = m.getBoundingClientRect(), w = window.innerWidth, out = [];
  document.querySelectorAll('#nxm-fx *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (r.top < mr.top - 0.5 || r.bottom > mr.bottom + 0.5) out.push((el.id || el.className || el.tagName) + ' is out of view');
    if (r.right > w + 0.5 || r.left < -0.5) out.push((el.id || el.className || el.tagName) + ' is wider than the window');
  });
  if (m.scrollHeight > m.clientHeight) out.push('the screen scrolls: ' + m.scrollHeight + ' in ' + m.clientHeight);
  return out;
}
function sheetBox(id) { const r = document.getElementById(id).getBoundingClientRect(), p = document.getElementById('nx').getBoundingClientRect(); return [Math.round(r.top - p.top), Math.round(r.height - p.height), Math.round(r.width - p.width)]; }
function slotsShown() {
  return Array.from(document.querySelectorAll('#nxfxslots > .nx-slot')).map((r) => {
    const seg = r.querySelector('.nx-seg'), chip = r.querySelector('.nx-chip');
    return [r.querySelector('.nx-sn').textContent, r.querySelector('b').textContent,
      seg ? (seg.querySelector('[aria-pressed="true"]') || {}).textContent : chip ? chip.textContent : r.querySelector('.nx-chev') ? 'Select' : ''];
  });
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // 409: the refusal the faked chain gives, on purpose (the Guest's refusals below are asked from outside the page).
  const expected = /the server responded with a status of (409 \(Conflict\)|503 \(Service Unavailable\))/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'FX');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
  const says = (text, ms, pg) => (pg || page).waitForFunction((t) => document.getElementById('nxstatus').textContent === t, text, { timeout: ms || 8000 })
    .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await status(pg))); });
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => { if (q.method() === 'POST' && /\/api\/(effects|effects\/values|effects\/chain|strobe(\/[a-z]+)?)$/.test(q.url())) into.push([new URL(q.url()).pathname, q.postDataJSON()]); });
  track(page, sent);
  const taken = (path) => sent.splice(0).filter((x) => !path || x[0] === path);
  const open = (pg, id) => (pg || page).waitForSelector('#' + id + ':not([hidden])', { timeout: 5000 });
  const shut = (pg, id) => (pg || page).waitForSelector('#' + id, { state: 'hidden', timeout: 5000 });
  const settled = () => pause(OPEN_GUARD + 100);
  const OPEN_GUARD = 500;
  const nodeFx = async () => { const d = await get('/api/effects'); return d.on ? [d.on.id, Math.round(d.on.controls.amount * 100)] : null; };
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
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxnowstate').textContent !== '', null, { timeout: 10000 });
  const toFx = async (pg) => {
    await (pg || page).click('#nxmode [data-m="fx"]');
    await (pg || page).waitForFunction(() => document.querySelectorAll('#nxfxslots > .nx-slot').length > 0, null, { timeout: 10000 });
  };

  const before = { shaders: (await get('/api/modules')).modules.some((m) => m.id === 'shaders' && m.enabled), fx: (await get('/api/effects')).on, strobe: (await get('/api/strobe')).settings, locked: (await get('/api/status')).guest_controls.locked === true };
  let guestId = null;
  try {
    // a picture under the effects that does not stop and start: a generator shader (a clip loops, and at the start of
    // each pass the player has no picture for a moment, which an FX put on right then is refused for)
    // (FX are a part of the Shaders and Vibes module)
    if (!before.shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    if (before.fx) assert.strictEqual(await post('/api/effects', { off: true }), 200);
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);       // (the harness starts its player at the first play)
    assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
    await until(async () => (await get('/api/effects')).available === true || 'no picture yet', 'an FX can go on');
    if (before.locked) assert.strictEqual(await post('/api/guests', { locked: false }), 200);

    await page.goto(base + '/next.html#play');
    await ready(page);
    await toFx();

    // -- one slot on the classic renderer, and the Strobe under it: all in view, nothing to scroll --
    assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Empty', 'Select']], 'the classic renderer has one slot');
    assert.strictEqual(await page.textContent('#nxfxcap'), 'FX');
    assert.strictEqual(await page.textContent('#nxfxslots .nx-m'), 'Select an FX');
    await page.waitForSelector('#nxstrobebox:not([hidden]) #nxstrobe:not([disabled])', { timeout: 10000 });
    await until(async () => sent.some((x) => x[0] === '/api/strobe' && x[1].arm === true) || sent, 'FX being shown arms the Strobe');
    assert.deepStrictEqual(taken(), [['/api/strobe', { arm: true }]], 'once');
    assert.deepStrictEqual(await page.evaluate(fits), [], 'FX fits at 390 x 844');
    const empty = await page.evaluate(places);

    // -- the popup: over the whole panel from the top; an empty slot opens on the list; a tap at once takes nothing --
    await page.click('#nxfx-1');
    await open(page, 'nxfxsheet');
    const row = await page.evaluate((id) => { const r = document.querySelector('#nxfxlist [data-id="' + id + '"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, FX);
    await page.mouse.click(row[0], row[1]);
    assert.deepStrictEqual(await page.evaluate(sheetBox, 'nxfxsheet'), [0, 0, 0], 'the popup fills the panel from the top');
    assert.strictEqual(await page.textContent('#nxfxhead'), 'FX slot 1');
    assert.strictEqual(await page.textContent('#nxfxname'), 'Select an FX');
    assert.strictEqual(await page.isHidden('#nxfxset'), true, 'an empty slot opens on the list');
    // between the header and the list only the message line's one line (a phone showed a band of about 55 px)
    const fxBand = () => page.evaluate(() => Math.round(document.getElementById('nxfxlist').getBoundingClientRect().top - document.querySelector('#nxfxsheet > .nx-hd').getBoundingClientRect().bottom));
    assert((await fxBand()) <= 16, 'the band under the popup\'s header is the message line: ' + await fxBand() + ' px');
    {
      // a sentence longer than the line is laid over the top of the list on two lines at most, so the list's first
      // row stays in sight, and the list does not move
      const top = await page.evaluate(() => document.getElementById('nxfxlist').getBoundingClientRect().top);
      const said = await page.evaluate(() => {
        const m = document.getElementById('nxfxmsg'), was = m.textContent;
        const row = document.querySelector('#nxfxlist [data-id]');
        m.textContent = 'The node could not put this FX on, as nothing is on the screen now: play a clip, a still or a shader first, then try again. The FX stays in its slot and comes on when there is something to put it on.';
        const b = m.getBoundingClientRect(), rb = row ? row.getBoundingClientRect() : null;
        const r = { long: b.height };
        r.rowSeen = rb ? Math.round(rb.bottom - b.bottom) : null;
        r.rowHeight = rb ? Math.round(rb.height) : null;
        r.top = document.getElementById('nxfxlist').getBoundingClientRect().top;
        m.textContent = was;
        return r;
      });
      assert(said.long <= 36.5, 'a long sentence takes two lines at most: ' + JSON.stringify(said));
      assert(said.long > 20, 'a long sentence takes two lines: ' + JSON.stringify(said));
      assert(said.rowSeen === null || said.rowSeen >= said.rowHeight / 2, 'the first row of the list stays in sight: ' + JSON.stringify(said));
      assert.strictEqual(said.top, top, 'the list does not move for it');
    }
    await pause(200);
    assert.deepStrictEqual(taken(), [], 'a tap within half a second of the opening takes nothing');
    const list = await page.evaluate(() => Array.from(document.querySelectorAll('#nxfxlist [data-id]')).map((b) => b.getAttribute('data-id')));
    const lib = (await get('/api/effects')).effects.map((x) => x.id).filter((id) => id !== 'fx-strobe.fs');
    assert.deepStrictEqual(list, lib, 'the list is the node\'s FX, the Strobe\'s own filter left out');
    await settled();
    await page.click('#nxfxlist [data-id="' + FX + '"]');
    await says('FX slot 1: Vignette on.');
    assert.deepStrictEqual(taken(), [['/api/effects', { id: FX }]], 'the FX is put on');
    assert.deepStrictEqual(await nodeFx(), [FX, 100], 'the node has it at full Mix');
    await page.waitForSelector('#nxfxset:not([hidden])');
    assert.strictEqual(await page.textContent('#nxfxname'), 'Vignette');
    assert.deepStrictEqual(await page.evaluate(() => ['nxfxon', 'nxfxoff'].map((id) => document.getElementById(id).getAttribute('aria-pressed'))), ['true', 'false']);
    assert.strictEqual(await page.textContent('#nxfxmixout'), '100%');
    const types = (await get('/api/effects')).effects.filter((x) => x.id === FX)[0].inputs.filter((i) => i.type !== 'event');
    const ctls = await page.evaluate(() => Array.from(document.querySelectorAll('#nxfxctls > .nx-sl > span')).map((s) => s.textContent));
    assert.strictEqual(ctls.length, types.reduce((n, i) => n + (i.type === 'point2D' ? 2 : 1), 0), 'a control for each of its own inputs: ' + JSON.stringify(ctls));
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxfxctls input[type="color"]')).length), [types.filter((i) => i.type === 'color').length][0], 'a colour by a colour picker');
    // Mix, as it moves
    await page.$eval('#nxfxmix', (el) => { el.value = '40'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await says('FX slot 1, Vignette: Mix 40%.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 40]) || await nodeFx(), 'the node has Mix 40%');
    assert.deepStrictEqual(taken('/api/effects/values'), [['/api/effects/values', { id: FX, controls: { amount: 0.4 } }]]);
    // Off is a Mix of 0, and On puts back the Mix it had
    await page.click('#nxfxoff');
    await says('FX slot 1, Vignette: off.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 0]) || await nodeFx(), 'Off leaves the FX in its slot at Mix 0');
    assert.strictEqual(await page.textContent('#nxfxname'), 'Vignette · Off');
    await page.click('#nxfxon');
    await says('FX slot 1, Vignette: on, Mix 40%.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 40]) || await nodeFx(), 'On puts back Mix 40%');
    assert.deepStrictEqual(taken('/api/effects/values'), [['/api/effects/values', { id: FX, controls: { amount: 0 } }], ['/api/effects/values', { id: FX, controls: { amount: 0.4 } }]]);
    // a drag down to 0, then On: the Mix from before the drag, never a value the drag passed through
    for (const v of [30, 20, 10, 3, 1, 0]) { await page.$eval('#nxfxmix', (el, x) => { el.value = String(x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v); await pause(40); }
    await page.$eval('#nxfxmix', (el) => el.dispatchEvent(new Event('change', { bubbles: true })));
    await says('FX slot 1, Vignette: Mix 0%.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 0]) || await nodeFx(), 'the drag ends at Mix 0');
    await page.click('#nxfxon');
    await says('FX slot 1, Vignette: on, Mix 40%.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 40]) || await nodeFx(), 'On after a drag to 0 puts back Mix 40%');
    taken();
    // one of its own controls
    const first = types.filter((i) => i.type === 'float')[0];
    const want = Math.round((first.min + (first.max - first.min) * 0.25) * 100) / 100;
    await page.$eval('#nxfxctls input[data-i="' + first.name + '"]', (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, want);
    await until(async () => { const v = (await get('/api/effects')).on.values[first.name]; return Math.abs(v - want) < 0.02 || v; }, 'the node has ' + first.name);
    assert.deepStrictEqual(taken('/api/effects/values').map((x) => Object.keys(x[1].values || {})), [[first.name]]);
    // Escape closes it, and the cursor is back on the slot
    await page.keyboard.press('Escape');
    await shut(page, 'nxfxsheet');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxfx-1');

    // -- the slot's row: name, Mix, On and Off; a change of state moves nothing --
    await page.waitForFunction(() => /^Mix 40%/.test(document.querySelector('#nxfxslots .nx-m').textContent), null, { timeout: 5000 });
    assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Vignette', 'On']]);
    assert.deepStrictEqual(await page.evaluate(places), empty, 'an FX in the slot moves nothing');
    await page.click('#nxfxoff-1');
    await says('FX slot 1, Vignette: off.');
    assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Vignette', 'Off']]);
    assert.deepStrictEqual(await page.evaluate(places), empty, 'Off moves nothing');
    await page.click('#nxfxon-1');
    await says('FX slot 1, Vignette: on, Mix 40%.');
    await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 40]) || await nodeFx(), 'On from the row');
    taken();

    // -- Stop leaves the FX as they are (D165): the slot keeps its FX, Mix and values, nothing takes it off, and the
    // next thing played comes up with it --
    {
      const had = (await get('/api/effects')).on;
      const posts = [];
      const every = (q) => { if (q.method() === 'POST') posts.push([new URL(q.url()).pathname, q.postDataJSON()]); };
      page.on('request', every);
      assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);           // a clip in place of the shader
      await until(async () => (await get('/api/status')).player.loaded === true || 'not yet', 'the clip plays');
      await until(async () => JSON.stringify(await nodeFx()) === JSON.stringify([FX, 40]) || await nodeFx(), 'the FX is over the clip');
      await page.waitForSelector('#nxstop:not([disabled])', { timeout: 5000 });
      const b = await page.locator('#nxstop').boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await pause(700);
      await page.mouse.up();
      await says('Stopped.');
      await until(async () => (await get('/api/status')).player.loaded === false || 'still playing', 'the node stopped');
      await pause(1500);                               // a few of the page's own reads of the FX
      assert.deepStrictEqual(posts, [['/api/control', { action: 'stop' }]], 'Stop sends Stop and nothing that takes an FX off');
      const kept = (await get('/api/effects')).on;
      assert(kept, 'the node still has the FX after Stop');
      assert.deepStrictEqual([kept.id, kept.controls.amount, kept.values], [had.id, had.controls.amount, had.values], 'the same FX, Mix and values after Stop');
      assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Vignette', 'On']], 'the slot still shows the FX, on');
      await until(async () => { const t = await page.textContent('#nxfxslots .nx-m'); return /^Mix 40%/.test(t) || t; }, 'the slot still shows its Mix after Stop', 8000);
      // the next thing played comes up with it
      assert.strictEqual(await post('/api/play', { file: 'tunnel.mkv' }), 200);
      await until(async () => (await get('/api/status')).player.loaded === true || 'not yet', 'the next clip plays');
      await until(async () => (await get('/api/status')).player.effect === FX.replace(/\.fs$/, '') || (await get('/api/status')).player.effect, 'the player has the FX over the next clip');
      const next = (await get('/api/effects')).on;
      assert.deepStrictEqual([next.id, next.controls.amount, next.values], [had.id, had.controls.amount, had.values], 'the next clip has the same FX, Mix and values');
      assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Vignette', 'On']]);
      assert.deepStrictEqual(posts.filter((x) => /^\/api\/effects/.test(x[0])), [], 'no FX was sent again');
      page.off('request', every);
      taken();
      // the generator under the FX again, for what follows
      assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
      await until(async () => (await get('/api/effects')).available === true || 'no picture yet', 'an FX can go on');
    }

    // -- Enter opens the slot, and its repeats press nothing in the popup --
    await page.focus('#nxfx-1');
    await page.keyboard.down('Enter');
    await open(page, 'nxfxsheet');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await pause(200);
    assert.strictEqual(await page.isVisible('#nxfxsheet'), true, 'the repeats of Enter did not close it');
    assert.deepStrictEqual(taken(), [], 'nor press anything');

    // -- Clear slot asks in place: the confirming Clear first, Keep where Clear slot was --
    await settled();
    const clearAt = await page.evaluate(() => { const r = document.getElementById('nxfxclear').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; });
    await page.click('#nxfxclear');
    await page.waitForSelector('#nxfxask:not([hidden])');
    const keepAt = await page.evaluate(() => { const r = document.getElementById('nxfxkeep').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    assert(keepAt[0] >= clearAt[0] && keepAt[0] <= clearAt[1] && keepAt[1] >= clearAt[2] && keepAt[1] <= clearAt[3], 'Keep is where Clear slot was: ' + JSON.stringify([clearAt, keepAt]));
    assert.strictEqual(await page.textContent('#nxfxaskwhat'), 'Clear FX slot 1?');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxfxkeep');
    await page.click('#nxfxkeep');
    assert.strictEqual(await page.textContent('#nxfxmsg'), 'Nothing was cleared.');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxfxclear');
    await page.click('#nxfxclear');
    await page.click('#nxfxclearyes');                   // (at once: taken as nothing)
    await pause(150);
    assert.deepStrictEqual(taken(), [], 'the confirming Clear takes no tap for half a second');
    await settled();
    await page.click('#nxfxclearyes');
    await shut(page, 'nxfxsheet');
    await says('FX slot 1 is empty.');
    assert.deepStrictEqual(taken(), [['/api/effects', { off: true }]]);
    assert.strictEqual(await nodeFx(), null, 'the node has no effect on');
    await page.waitForFunction(() => document.querySelector('#nxfxslots b').textContent === 'Empty', null, { timeout: 5000 });
    assert.deepStrictEqual(await page.evaluate(places), empty, 'a cleared slot moves nothing');

    // -- the Strobe: answered by page.route, so nothing flashes (D134 holds the node's own part) --
    {
      const held = [];
      const ok = (route) => { held.push(new URL(route.request().url()).pathname.replace('/api/strobe/', '')); route.fulfill({ json: { ok: true, on: true, held: true } }); };
      for (const p of ['hold', 'renew', 'release']) await page.route('**/api/strobe/' + p, ok);
      const b = await page.locator('#nxstrobe').boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await says('Strobe: flashing. Let go to stop.');
      assert.strictEqual(await page.getAttribute('#nxstrobe', 'aria-pressed'), 'true');
      await pause(700);
      await page.mouse.up();
      await says('Strobe off.');
      await until(() => held[held.length - 1] === 'release' || held, 'a release on letting go');
      assert.strictEqual(held[0], 'hold');
      assert(held.filter((x) => x === 'renew').length >= 2, 'renewed while held: ' + held);
      const who = taken().filter((x) => x[0] !== '/api/strobe').map((x) => x[1].holder);
      assert(who.length >= 3 && who.every((h) => /^panel-[0-9a-f]{24}$/.test(h) && h === who[0]), 'one holder for the press: ' + JSON.stringify(who));
      assert.deepStrictEqual(await page.evaluate(places), empty, 'the Strobe moves nothing');
      // Space holds; its repeats hold nothing more; letting go releases
      held.length = 0;
      await page.focus('#nxstrobe');
      await page.keyboard.down(' ');
      await page.keyboard.down(' ');
      await page.keyboard.down(' ');
      await pause(300);
      await page.keyboard.up(' ');
      await until(() => held[held.length - 1] === 'release' || held, 'Space let go releases');
      assert.strictEqual(held.filter((x) => x === 'hold').length, 1, 'one hold for Space and its repeats: ' + held);
      // a press with no pointer and no key is told to hold
      held.length = 0;
      await page.$eval('#nxstrobe', (el) => el.click());
      await says('Hold Strobe to flash: press and keep it down.');
      assert.deepStrictEqual(held, [], 'and holds nothing');
      for (const p of ['hold', 'renew', 'release']) await page.unroute('**/api/strobe/' + p, ok);
      taken();
      // Settings: the node's own
      await page.click('#nxstrobeset');
      await open(page, 'nxstrobesheet');
      assert.deepStrictEqual(await page.evaluate(sheetBox, 'nxstrobesheet'), [0, 0, 0], 'Settings fill the panel from the top');
      const st = await get('/api/strobe');
      assert.strictEqual(await page.getAttribute('#nxstroberate', 'max'), String(Math.min(st.limits.rate.max, st.limits.faster ? 99 : st.limits.rate.cap)), 'Flashes a second go as far as the node allows');
      await settled();
      await page.$eval('#nxstroberate', (el) => { el.value = '2'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
      await says('Strobe: 2 flashes a second.');
      await page.$eval('#nxstrobeflash', (el) => { el.value = '80'; el.dispatchEvent(new Event('change', { bubbles: true })); });
      await says('Strobe: each flash 80 ms.');
      const way = st.settings.way === 'black' ? 'add' : 'black';
      await page.click('#nxstrobeway [data-w="' + way + '"]');
      await page.waitForFunction((w) => document.querySelector('#nxstrobeway [data-w="' + w + '"]').getAttribute('aria-pressed') === 'true', way, { timeout: 5000 });
      await page.$eval('#nxstrobecolour', (el) => { el.value = '#ff0000'; el.dispatchEvent(new Event('change', { bubbles: true })); });
      await says('Strobe: colour #ff0000.');
      assert.deepStrictEqual(taken(), [['/api/strobe', { rate: 2 }], ['/api/strobe', { flash: 80 }], ['/api/strobe', { way }], ['/api/strobe', { colour: '#ff0000' }]]);
      const now = (await get('/api/strobe')).settings;
      assert.deepStrictEqual([now.rate, now.flash, now.way, now.colour.toLowerCase()], [2, 80, way, '#ff0000'], 'the node has them');
      await page.click('#nxstrobeclose');
      await shut(page, 'nxstrobesheet');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxstrobeset');
    }

    // -- the New renderer, faked: the slots the node reports, the Strobe's parked copy empty, the chain's routes --
    {
      const chain = { available: true, effects: true, shaders: false, slots: { 1: [2, 3], 2: [0, 1, 2, 3] },
        chains: [{ source: 1, slot: 2, id: FX, kind: 'effect', values: {}, controls: { amount: 0.5, speed: 1 } }, { source: 1, slot: 3, id: 'fx-strobe.fs', kind: 'effect', values: {}, controls: { amount: 0 } }] };
      const got = [];
      let refuse = false;
      let slowGets = 0;
      const fake = async (route) => {
        const q = route.request();
        if (q.method() === 'GET') { if (slowGets > 0) { slowGets--; await pause(1000); } return route.fulfill({ json: chain }); }
        const b = q.postDataJSON();
        got.push(b);
        if (refuse) return route.fulfill({ status: 409, json: { error: 'the renderer is busy' } });
        const i = chain.chains.findIndex((c) => c.source === b.source && c.slot === b.slot);
        if (b.off) { if (i >= 0) chain.chains.splice(i, 1); return route.fulfill({ json: { ok: true, source: b.source, slot: b.slot, was_on: i >= 0 } }); }
        if (b.id) { if (i >= 0) chain.chains.splice(i, 1); chain.chains.push({ source: 1, slot: b.slot, id: b.id, kind: 'effect', values: {}, controls: { amount: 0.6, speed: 1 } }); slowGets = 2; return route.fulfill({ json: { ok: true, source: 1, slot: b.slot, id: b.id } }); }
        const c = chain.chains[i];
        Object.assign(c.controls, b.controls || {});
        Object.assign(c.values, b.values || {});
        return route.fulfill({ json: { ok: true, source: 1, id: c.id, values: c.values, controls: c.controls } });
      };
      // (and the status says the New renderer draws: slots after the first are offered only then, D179)
      const drawsNew = async (route) => { const r = await route.fetch(); const j = await r.json(); j.renderer = Object.assign({}, j.renderer, { use: 'new', drawing: 'new', why: '' }); return route.fulfill({ response: r, json: j }); };
      await page.route('**/api/status', drawsNew);
      await page.route('**/api/effects/chain', fake);
      await page.reload();
      await ready(page);
      await toFx();
      await page.waitForFunction(() => document.querySelectorAll('#nxfxslots > .nx-slot').length === 3, null, { timeout: 10000 });
      assert.deepStrictEqual(await page.evaluate(slotsShown), [['1', 'Empty', 'Select'], ['2', 'Vignette', 'On'], ['3', 'Empty', 'Select']],
        'three slots, the Strobe\'s parked copy read as empty');
      assert.strictEqual(await page.textContent('#nxfxcap'), 'FX · 3 slots, in order');
      assert.deepStrictEqual(await page.evaluate(fits), [], 'three slots and the Strobe fit at 390 x 844');
      const three = await page.evaluate(places);
      taken();
      await page.click('#nxfxoff-2');
      await says('FX slot 2, Vignette: off.');
      assert.deepStrictEqual(got.splice(0), [{ source: 1, slot: 2, controls: { amount: 0 } }]);
      await page.click('#nxfxon-2');
      await says('FX slot 2, Vignette: on, Mix 50%.');
      assert.deepStrictEqual(got.splice(0), [{ source: 1, slot: 2, controls: { amount: 0.5 } }], 'On puts back the Mix it had');
      assert.deepStrictEqual(await page.evaluate(places), three, 'Off and On move nothing');
      await page.click('#nxfx-3');
      await open(page, 'nxfxsheet');
      await settled();
      await page.click('#nxfxlist [data-id="' + FX + '"]');
      await says('FX slot 3: Vignette on.');
      // the chain's answer names the FX only: the slot says Starting... (not a Mix it does not know) until the read
      // made at once has what the node holds
      assert.strictEqual(await page.textContent('#nxfxslot-3 .nx-m'), 'Starting...', 'a slot just filled waits for the node');
      await page.waitForFunction(() => document.querySelector('#nxfxslot-3 .nx-m').textContent === 'Mix 60%', null, { timeout: 5000 });
      assert.deepStrictEqual(got.splice(0), [{ source: 1, slot: 3, id: FX }]);
      await page.$eval('#nxfxmix', (el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await until(() => got.length > 0 || got, 'Mix of slot 3 sent');
      assert.deepStrictEqual(got.splice(0), [{ source: 1, slot: 3, controls: { amount: 0.7 } }]);
      await settled();
      await page.click('#nxfxclear');
      await settled();
      await page.click('#nxfxclearyes');
      await shut(page, 'nxfxsheet');
      await says('FX slot 3 is empty.');
      assert.deepStrictEqual(got.splice(0), [{ source: 1, slot: 3, off: true }]);
      // a refusal is said at the slot, and in the status line
      refuse = true;
      await page.click('#nxfxoff-2');
      await says('The renderer is busy');
      await page.waitForFunction(() => document.querySelector('#nxfxslot-2 .nx-m').textContent === 'The renderer is busy', null, { timeout: 5000 });
      assert.deepStrictEqual(await page.evaluate(places), three, 'a refusal moves nothing');
      refuse = false;
      got.length = 0;
      // four, where the node reports four
      chain.slots[1] = [2, 3, 4];
      await page.waitForFunction(() => document.querySelectorAll('#nxfxslots > .nx-slot').length === 4, null, { timeout: 10000 });
      assert.deepStrictEqual(await page.evaluate(fits), [], 'four slots and the Strobe fit at 390 x 844');
      for (const [w, h] of [[820, 1180], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: h });
        await pause(200);
        assert.deepStrictEqual(await page.evaluate(fits), [], 'FX fits at ' + w);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.unroute('**/api/effects/chain', fake);
      await page.unroute('**/api/status', drawsNew);
      taken();
    }

    // -- the Strobe by touch, and its edges (hold, renewals and release answered here, so nothing flashes) --
    {
      const tctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
      const hung = [];
      try {
        await tctx.addCookies(cookies);
        const tp = await tctx.newPage();
        watch(tp, 'FX by touch');
        const sb = { log: [], out: 0, most: 0, holdDelay: [], renewDelay: 0, renewAnswer: null };
        const strobeRoute = async (route) => {
          const q = route.request(), what = new URL(q.url()).pathname.replace('/api/strobe/', ''), body = q.postDataJSON() || {};
          sb.log.push([what, body.holder]);
          let wait = what === 'hold' ? sb.holdDelay.shift() || 0 : what === 'renew' ? sb.renewDelay : 0;
          if (what === 'renew') { sb.out++; sb.most = Math.max(sb.most, sb.out); }
          if (wait) await pause(wait);
          if (what === 'renew') sb.out--;
          const json = what === 'renew' && sb.renewAnswer ? sb.renewAnswer : { ok: true, on: true, held: 1, waiting: false };
          await route.fulfill({ json }).catch(() => {});      // (a request the page gave up on takes no answer)
        };
        for (const p of ['hold', 'renew', 'release']) await tp.route('**/api/strobe/' + p, strobeRoute);
        await tp.goto(base + '/next.html#play');
        await ready(tp);
        await toFx(tp);
        await tp.waitForSelector('#nxstrobebox:not([hidden]) #nxstrobe:not([disabled])', { timeout: 10000 });
        const cdp = await tctx.newCDPSession(tp);
        const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
        const c = await tp.locator('#nxstrobe').boundingBox(), cx = c.x + c.width / 2, cy = c.y + c.height / 2;
        const pressed = () => tp.getAttribute('#nxstrobe', 'aria-pressed');
        const of = (what) => sb.log.filter((x) => x[0] === what);
        assert.strictEqual(await tp.evaluate(() => getComputedStyle(document.getElementById('nxstrobe')).touchAction), 'none', 'Hold to strobe takes no scroll');
        // a flick that starts on the button holds nothing
        sb.log.length = 0;
        await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
        for (let i = 1; i <= 6; i++) { await touch('touchMove', [{ x: cx, y: cy - i * 12, id: 1 }]); await pause(10); }
        await touch('touchEnd', []);
        await pause(400);
        assert.deepStrictEqual(of('hold'), [], 'a flick that starts on Hold to strobe sends no hold');
        assert.strictEqual(await pressed(), 'false');
        // a held finger
        sb.log.length = 0;
        await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
        await says('Strobe: flashing. Let go to stop.', 3000, tp);
        // while it holds, another press on a slot opens no popup
        await tp.click('#nxfx-1');
        await pause(300);
        assert.strictEqual(await tp.isHidden('#nxfxsheet'), true, 'a slot pressed while the Strobe is held opens nothing');
        assert.strictEqual(await pressed(), 'true', 'and the Strobe still holds');
        // and when it drifts 40 px, off the button, it keeps holding
        for (let i = 1; i <= 8; i++) { await touch('touchMove', [{ x: cx, y: cy + i * 5, id: 1 }]); await pause(16); }
        await pause(600);
        assert.strictEqual(await pressed(), 'true', 'a finger that drifts off the button keeps holding');
        assert.deepStrictEqual(of('release'), [], 'and nothing is released');
        assert(of('renew').length >= 2, 'renewed while held: ' + JSON.stringify(sb.log));
        // lifting it lets go
        await touch('touchEnd', []);
        await until(() => of('release').length === 1 || sb.log, 'lifting the finger releases');
        assert.strictEqual(await pressed(), 'false');
        // a tap, then a hold at once, the node slow to answer the tap: the tap's late answer does not let go of the hold
        await tp.mouse.move(cx, cy);
        sb.log.length = 0;
        sb.holdDelay = [400];
        await tp.mouse.down(); await pause(180); await tp.mouse.up(); await pause(40); await tp.mouse.down();
        await pause(1200);
        assert.strictEqual(await pressed(), 'true', 'the second press holds');
        const holds = of('hold');
        assert.strictEqual(holds.length, 2, 'two presses, two holds: ' + JSON.stringify(sb.log));
        assert(holds.every((h) => /^panel-[0-9a-f]{24}$/.test(h[1])) && holds[0][1] !== holds[1][1], 'a holder for each press: ' + JSON.stringify(holds));
        assert(of('release').every((x) => x[1] !== holds[1][1]), 'nothing releases the second press: ' + JSON.stringify(sb.log));
        assert(of('renew').every((x) => x[1] === holds[1][1]), 'the second press renews its own');
        await tp.mouse.up();
        await until(() => (of('release').slice(-1)[0] || [])[1] === holds[1][1] || sb.log, 'letting go releases the second press');
        // where the browser gives no capture, a pointer lifted off the button still lets go
        await pause(300);
        await tp.evaluate(() => { document.getElementById('nxstrobe').setPointerCapture = () => { throw new Error('no capture'); }; });
        await tp.mouse.move(cx, cy);
        sb.log.length = 0;
        await tp.mouse.down();
        await says('Strobe: flashing. Let go to stop.', 3000, tp);
        await tp.mouse.move(cx, cy - 200, { steps: 4 });
        await tp.mouse.up();
        await until(() => of('release').length === 1 || sb.log, 'a lift off the button, with no capture, releases');
        assert.strictEqual(await pressed(), 'false', 'and the button is let go');
        await tp.evaluate(() => { delete document.getElementById('nxstrobe').setPointerCapture; });
        // renewals never overlap: a slow one is not overtaken
        await tp.mouse.move(cx, cy);
        sb.log.length = 0;
        sb.most = 0;
        sb.renewDelay = 600;
        await tp.mouse.down();
        await pause(1800);
        await tp.mouse.up();
        await until(() => sb.out === 0 || sb.out, 'the renewals are answered');
        sb.renewDelay = 0;
        assert.strictEqual(sb.most, 1, 'one renewal out at a time');
        assert(of('renew').length >= 2, 'and it renews: ' + JSON.stringify(sb.log));
        // a renewal answered "not flashing" (a start that failed) is said and ends the hold
        await pause(300);
        await tp.mouse.move(cx, cy);
        sb.log.length = 0;
        sb.renewAnswer = { ok: true, held: 1, on: false, waiting: false };
        await tp.mouse.down();
        await says('Strobe is not flashing. Let go and press again.', 3000, tp);
        assert.strictEqual(await pressed(), 'false', 'the hold ends');
        assert.strictEqual(of('release').length, 1, 'and is released');
        await tp.mouse.up();
        sb.renewAnswer = null;
        // a hold the node never answers is given up, and said at the button
        await pause(300);
        await tp.mouse.move(cx, cy);
        sb.holdDelay = [8000];
        await tp.mouse.down();
        await says('Strobe: No connection to the node.', 7000, tp);
        assert.strictEqual(await pressed(), 'false');
        await tp.mouse.up();
        // a put the node never answers frees the popup, said in its line
        const hang = (route) => { if (route.request().method() !== 'POST') return route.fallback(); return new Promise((done) => hung.push(() => route.abort().catch(() => {}).then(done))); };
        await tp.route('**/api/effects', hang);
        await tp.click('#nxfx-1');
        await open(tp, 'nxfxsheet');
        await settled();
        await tp.click('#nxfxlist [data-id="' + FX + '"]');
        await tp.waitForFunction(() => document.getElementById('nxfxmsg').textContent === 'No connection to the node', null, { timeout: 13000 });
        assert.strictEqual(await tp.isDisabled('#nxfxclose'), false, 'the popup is free again');
        assert.strictEqual(await tp.isDisabled('#nxfxlist [data-id="' + FX + '"]'), false, 'and its list');
        await tp.click('#nxfxclose');
        await shut(tp, 'nxfxsheet');
        // reads that fail keep what was read: the slot, an open popup, the Strobe and its hold
        const fail = (route) => route.request().method() === 'GET' ? route.fulfill({ status: 503, json: { error: 'the node is busy' } }) : route.fallback();
        await tp.click('#nxfx-1');
        await open(tp, 'nxfxsheet');
        await tp.route('**/api/effects', fail);
        await tp.route('**/api/strobe', fail);
        await says('FX not read now: The node is busy.', 6000, tp);
        assert.deepStrictEqual(await tp.evaluate(slotsShown), [['1', 'Empty', 'Select']], 'the slot stays');
        assert.strictEqual(await tp.isVisible('#nxfxsheet'), true, 'the popup stays open');
        assert.strictEqual(await tp.textContent('#nxfxcap'), 'FX · not read now');
        await tp.click('#nxfxclose');
        await shut(tp, 'nxfxsheet');
        sb.log.length = 0;
        await tp.mouse.move(cx, cy);
        await tp.mouse.down();
        await says('Strobe: flashing. Let go to stop.', 3000, tp);
        await pause(2600);
        assert.strictEqual(await tp.isVisible('#nxstrobebox'), true, 'the Strobe stays');
        assert.strictEqual(await pressed(), 'true', 'and a hold is not let go of because a read failed');
        assert.deepStrictEqual(of('release'), []);
        await tp.mouse.up();
        await tp.unroute('**/api/effects', fail);
        await tp.unroute('**/api/strobe', fail);
        await tp.waitForFunction(() => document.getElementById('nxfxcap').textContent === 'FX', null, { timeout: 6000 });
        hung.splice(0).forEach((go) => go());
        await tp.unroute('**/api/effects', hang);
      } finally {
        hung.splice(0).forEach((go) => go());
        await tctx.close().catch(() => {});
      }
    }

    // -- a support session of the Operator's role (a presenter's reach): the chain is not asked for, nor drawn --
    {
      const pp = await ctx.newPage();
      try {
        watch(pp, 'FX as a presenter');
        let chainGets = 0;
        const fakeChain = { available: true, effects: true, shaders: false, slots: { 1: [2, 3] }, chains: [] };
        await pp.route('**/api/effects/chain', (route) => { if (route.request().method() === 'GET') chainGets++; return route.fulfill({ json: fakeChain }); });
        // (where the New renderer draws, so it is the reach that keeps the chain out)
        await pp.route('**/api/status', async (route) => { const r = await route.fetch(); const j = await r.json(); j.reach = 'presenter'; j.renderer = Object.assign({}, j.renderer, { use: 'new', drawing: 'new', why: '' }); return route.fulfill({ response: r, json: j }); });
        await pp.goto(base + '/next.html#play');
        await ready(pp);
        await toFx(pp);
        await pause(4500);
        assert.strictEqual(chainGets, 0, 'a presenter\'s session does not ask for the chain');
        assert.deepStrictEqual((await pp.evaluate(slotsShown)).map((s) => s[0]), ['1'], 'and has slot 1 only');
        assert.strictEqual(await pp.isHidden('#nxstrobebox'), true, 'and no Strobe');
      } finally {
        await pp.close().catch(() => {});
      }
    }

    // -- the Strobe armed again once the node has parked it, and a saved rate above the node's cap shown as it is used --
    {
      const ap = await ctx.newPage();
      try {
        watch(ap, 'FX, the Strobe parked');
        let armedNow = true, arms = 0;
        await ap.route('**/api/strobe', async (route) => {
          const q = route.request();
          if (q.method() !== 'GET') { if ((q.postDataJSON() || {}).arm === true) arms++; return route.fallback(); }
          const r = await route.fetch(), j = await r.json();
          j.armed = armedNow;
          j.settings = Object.assign({}, j.settings, { rate: 6 });
          j.limits = Object.assign({}, j.limits, { faster: false, rate: Object.assign({}, j.limits.rate, { max: 3, cap: 3 }) });
          return route.fulfill({ response: r, json: j });
        });
        await ap.goto(base + '/next.html#play');
        await ready(ap);
        await toFx(ap);
        await until(() => arms === 1 || arms, 'FX being shown arms the Strobe');
        // armed once while the node has it armed, and again once the node has parked it
        await pause(2500);
        assert.strictEqual(arms, 1, 'armed once while the node has it armed');
        armedNow = false;
        await until(() => arms === 2 || arms, 'the node parked it: armed again', 6000);
        // a saved rate above the cap reads as the rate the node uses
        await ap.click('#nxstrobeset');
        await open(ap, 'nxstrobesheet');
        assert.strictEqual(await ap.textContent('#nxstroberateout'), '3', 'a saved 6 a second reads as the 3 the node flashes');
        assert.strictEqual(await ap.textContent('#nxstrobemsg'), 'Saved at 6 a second; this node flashes at most 3.');
        await ap.click('#nxstrobeclose');
        await shut(ap, 'nxstrobesheet');
      } finally {
        await ap.close().catch(() => {});
      }
    }

    // -- a Guest, a real one: slot 1, an FX on and off, no Mix, no Strobe; the node refuses it a value --
    const invite = await ctx.request.post(base + '/api/devices/invite', { data: { name: 'fx page guest', role: 'view' }, headers: HEADERS });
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
      await toFx(gp);
      assert.strictEqual((await (await gctx.request.get(base + '/api/status')).json()).reach, 'guest');
      assert.deepStrictEqual(await gp.evaluate(slotsShown), [['1', 'Empty', 'Select']], 'a Guest has slot 1');
      assert.strictEqual(await gp.isHidden('#nxstrobebox'), true, 'and no Strobe');
      await gp.click('#nxfx-1');
      await open(gp, 'nxfxsheet');
      await settled();
      await gp.click('#nxfxlist [data-id="' + FX + '"]');
      await says('FX slot 1: Vignette on.', 8000, gp);
      assert.deepStrictEqual(gsent.splice(0), [['/api/effects', { id: FX }]], 'a Guest puts an FX on');
      assert.strictEqual(await gp.isHidden('#nxfxlive'), true, 'with no On and Off and no Mix');
      assert.strictEqual(await gp.locator('#nxfxctls > *').count(), 0, 'and none of its controls');
      await settled();
      await gp.click('#nxfxclear');
      await settled();
      await gp.click('#nxfxclearyes');
      await says('FX slot 1 is empty.', 8000, gp);
      assert.deepStrictEqual(gsent.splice(0), [['/api/effects', { off: true }]], 'and takes it off');
      assert.strictEqual(await nodeFx(), null);
      // never by hiding alone: the node refuses the Guest a value, and the chain
      const direct = await gctx.request.post(base + '/api/effects/values', { data: { values: { x: 1 } }, headers: HEADERS });
      assert.strictEqual(direct.status(), 403, 'the node refuses a Guest a value');
      assert.strictEqual((await gctx.request.post(base + '/api/strobe/hold', { data: { holder: 'panel-' + '0'.repeat(24) }, headers: HEADERS })).status(), 403, 'and the Strobe');
      // the room locked for a show: the Guest watches; a tap opens nothing and says so
      assert.strictEqual(await post('/api/guests', { locked: true }), 200);
      await gp.waitForFunction(() => document.querySelector('#nxfxslots .nx-m') && document.querySelector('#nxfxslots .nx-m').textContent === '', null, { timeout: 10000 });
      await gp.click('#nxfx-1');
      await says('The room is locked for a show: you can watch.', 5000, gp);
      assert.strictEqual(await gp.isHidden('#nxfxsheet'), true);
      assert.deepStrictEqual(gsent, [], 'and sends nothing');
      assert.strictEqual(await post('/api/guests', { locked: false }), 200);
    } finally {
      await gctx.close().catch(() => {});
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'FX breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'FX printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, body: document.body.innerText.slice(0, 500) })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, FX: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    if (guestId) await quiet(post('/api/devices/revoke', { id: guestId }));
    await quiet(post('/api/guests', { locked: before.locked }));
    if (before.strobe) await quiet(post('/api/strobe', before.strobe));
    await quiet(post('/api/effects', { off: true }));
    if (before.fx && before.fx.id) await quiet(post('/api/effects', { id: before.fx.id }));
    await quiet(post('/api/control', { action: 'stop' }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'fx test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel Play, FX: OK');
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
