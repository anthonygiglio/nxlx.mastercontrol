// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Library (D159, mctl/web/next.html): what the node holds by kind, Add at the top, and an item opened
// over the whole panel from the top, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (the checks open pages of their own with them, so the caller's page is not moved)
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-library.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: the clips are the node's (GET /api/media), with where the files are on top; the kinds switch the list
// and move nothing above it; Add sits above the list and Inputs keeps its room; a row opens the item over the whole
// panel from the top, with what the node says of the file under its controls; Play now plays it (POST /api/play
// {file}) and the row says Live; Add to a pad writes the pad picked from two menus (POST /api/pads); Add sends a file
// (POST /api/media/upload) and the list has it; Rename stands in the place of Rename and Delete, and a name the node
// refuses is said at the control with the item open; Delete asks in place, naming the file and what the delete breaks,
// in a row that a long name does not grow, and Keep deletes nothing; a double tap on Delete deletes nothing (Keep is
// where the opening Delete was, and the confirming Delete takes no tap for 500 ms); a refusal (403) of a delete is said
// at the control, ends the question and gives the cursor back; Escape closes the item wherever the cursor is; a
// Refresh asked while the lists are read is made after, and a read that never answers is given up; several files
// added say how many were refused; with the page's clock, the question ends at 20 s even with another request out; a Guest
// (a real one) plays a clip and is offered no Add, no pad, no Rename and no Delete, and the node refuses the Guest's
// delete; at 820 and 1440 nothing is wider than the window; and none of it breaks the page's policy, nor prints a
// refusal that its step does not expect.
//
// Deletes: the only file this test deletes is the one it added itself (nxlib-*.mkv in the harness's own temporary
// media folder); the refused deletes, the long name, the uploads of several files and the held Play are answered by
// the test, not by the node. No other node or device is contacted.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const MINE = 'nxlib-test.mkv', RENAMED = 'nxlib-renamed.mkv';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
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
// Where the parts of the Library are, to see that nothing moved.
function libPlaces() {
  const b = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  return { place: b('nxplace'), status: b('nxstatus'), foot: b('nxfoot'), store: b('nxstore'), kinds: b('nxlibkinds'), add: b('nxlibadd'), refresh: b('nxlibrefresh'), msg: b('nxlibmsg'), list: b('nxliblist').slice(0, 3) };
}
// The rows of the list: [name, meta, the word at the right]
function rowsShown() {
  return Array.from(document.querySelectorAll('#nxliblist .nx-row')).map((r) => [(r.querySelector('b') || {}).textContent || '', Array.from(r.querySelectorAll('i')).map((i) => i.textContent).join(' '),
    (r.querySelector('.nx-chev, .nx-chip') || {}).textContent || '']);
}
function itemShown() {
  const vis = (id) => { const e = document.getElementById(id); return !!e && !e.hidden && e.getClientRects().length > 0; };
  const top = (id) => Math.round(document.getElementById(id).getBoundingClientRect().top);
  const s = document.getElementById('nxitem').getBoundingClientRect(), p = document.getElementById('nx').getBoundingClientRect();
  return { open: vis('nxitem'), fills: [Math.round(s.top - p.top), Math.round(s.left - p.left), Math.round(s.width - p.width), Math.round(s.height - p.height)],
    head: document.getElementById('nxitemhead').textContent, play: vis('nxitemplay'), add: vis('nxitemaddrow'), rename: vis('nxitemrename'), del: vis('nxitemdelete'),
    edit: vis('nxitemedit'), naming: vis('nxitemnamerow'), asking: vis('nxitemask'), msg: document.getElementById('nxitemmsg').textContent,
    facts: Array.from(document.querySelectorAll('#nxitemfacts .nx-fact')).map((r) => [r.children[0].textContent, r.children[1].textContent]),
    tops: { edit: vis('nxitemedit') ? top('nxitemedit') : null, naming: vis('nxitemnamerow') ? top('nxitemnamerow') : null, asking: vis('nxitemask') ? top('nxitemask') : null, add: vis('nxitemaddrow') ? top('nxitemaddrow') : null } };
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // A refusal the browser prints is a problem unless the step under way expects that very one, as "status path".
  // Always: 409 /api/ndi (NDI input is off on the harness: every read of the lists asks, and Inputs says so in the
  // node's words). Each step names its own with expecting(); the next step's expecting() takes them back.
  const ALWAYS = ['409 /api/ndi'];
  let allowed = new Set(ALWAYS);
  const expecting = (...refused) => { allowed = new Set(ALWAYS.concat(refused)); };
  const refusal = (m) => {
    const s = /status of (\d{3})/.exec(m.text()), u = (m.location() || {}).url;
    return s && u ? s[1] + ' ' + new URL(u).pathname : null;
  };
  const watch = (pg, who) => {
    pg.on('console', (m) => {
      if (!['error', 'warning'].includes(m.type())) return;
      const r = refusal(m);
      if (!r || !allowed.has(r)) problems.push(who + ': ' + m.text() + (r ? ' (' + r + ')' : ''));
    });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'Library');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const files = async () => (await get('/api/media')).files;
  const says = (text, ms, pg) => (pg || page).waitForFunction((t) => document.getElementById('nxstatus').textContent === t, text, { timeout: ms || 8000 })
    .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await (pg || page).textContent('#nxstatus'))); });
  const itemSays = (text, ms) => page.waitForFunction((t) => document.getElementById('nxitemmsg').textContent === t, text, { timeout: ms || 8000 })
    .catch(async () => { throw new Error('the item should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await page.textContent('#nxitemmsg'))); });
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => {
    if (q.method() !== 'POST' || !/\/api\/(play|pads|media\/(upload|rename|delete|info)|shaders(\/play)?)$/.test(new URL(q.url()).pathname)) return;
    const u = new URL(q.url());
    into.push([u.pathname + u.search, /upload$/.test(u.pathname) ? null : q.postDataJSON()]);
  });
  track(page, sent);
  const kind = (k, pg) => (pg || page).click('#nxlibkinds button[data-k="' + k + '"]');
  const rowOf = (name) => '#nxliblist button.nx-row:has(b:text-is("' + name + '"))';
  const open = async (name, pg) => {
    await (pg || page).click(rowOf(name));
    await (pg || page).waitForSelector('#nxitem:not([hidden])', { timeout: 5000 });
  };
  const shut = (pg) => (pg || page).waitForSelector('#nxitem', { state: 'hidden', timeout: 5000 });
  const rect = (id, pg) => (pg || page).evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }, id);
  const focused = (pg) => (pg || page).evaluate(() => document.activeElement.id || document.activeElement.tagName);
  // the question of a delete: its two lines, each with its full text in its title, and whether each is cut
  const askWords = (pg) => (pg || page).evaluate(() => Array.from(document.querySelectorAll('#nxitemaskq > *')).map((e) => ({ text: e.textContent, title: e.title, cut: e.scrollWidth > e.clientWidth, lines: Math.round(e.getBoundingClientRect().height) })));
  const until = async (what, test, ms) => { const end = Date.now() + (ms || 8000); while (!test()) { if (Date.now() > end) throw new Error(what); await pause(50); } };
  const holding = async (file) => (await get('/api/pads')).banks.reduce((n, b) => n + (b.pads || []).filter((p) => p && p.file && p.file.split('/').pop() === file).length, 0);
  const breaks = (playing, n) => [playing ? 'Playing now' : '', n ? n + (n === 1 ? ' pad holds it' : ' pads hold it') : '', 'Cannot be undone'].filter(Boolean).join('. ') + '.';
  const listHas = (name, yes) => page.waitForFunction(([n, y]) => Array.from(document.querySelectorAll('#nxliblist .nx-row b')).some((b) => b.textContent === n) === y, [name, yes], { timeout: 8000 })
    .catch(() => { throw new Error('the list should ' + (yes ? '' : 'not ') + 'have ' + name); });

  const before = { pads: (await get('/api/pads')).banks, mix: (await get('/api/status')).mix };
  const BANK = 2, PAD = 13;          // C14, put back at the end
  let guestId = null, wasLocked = null;
  try {
    for (const f of [MINE, RENAMED]) assert(!(await files()).includes(f), f + ' is not on the node before the test');
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: PAD, label: '', file: '', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/mix', { transition: 'cut', duration: 1 }), 200);
    // a known start: tunnel plays, so intro is not Live (in the full suite something else may still be playing)
    assert.strictEqual(await post('/api/play', { file: 'tunnel.mkv' }), 200);

    await page.goto(base + '/next.html#library');
    await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxliblist button.nx-row').length > 0, null, { timeout: 10000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#nxliblist .nx-row')).some((r) => r.querySelector('b').textContent === 'tunnel' && (r.querySelector('.nx-chip') || {}).textContent === 'Live'), null, { timeout: 5000 })
      .catch(() => { throw new Error('the clip that plays says Live'); });
    assert.strictEqual(await page.textContent('#nxname'), 'Library');

    // -- the clips are the node's; where the files are is on top; Add is above the list --
    const shown = await page.evaluate(rowsShown);
    const names = shown.map((r) => r[0]);
    assert(names.includes('intro') && names.includes('tunnel'), 'the clips of the node are listed: ' + JSON.stringify(shown));
    const intro = shown.find((r) => r[0] === 'intro');
    assert(/^MKV · [0-9.]+ (KB|MB)$/.test(intro[1]) && intro[2] === 'Open', 'a clip says its type and size, and Open: ' + JSON.stringify(intro));
    assert.strictEqual(await page.textContent('#nxstorename'), 'This node');
    assert(/ free · largest file /.test(await page.textContent('#nxstoreline')), 'where the files are says the free space: ' + await page.textContent('#nxstoreline'));
    assert.strictEqual(await page.textContent('#nxlibadd'), 'Add clips');
    const first = await page.evaluate(libPlaces);
    assert(first.add[1] < first.list[1] && first.refresh[1] === first.add[1], 'Add and Refresh are on one line above the list');
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'the Library at 390 is not wider than the window');

    // -- the kinds switch the list and nothing above it moves; Inputs keeps the room of Add; under Shaders Paste code
    //    stands in the right part of Add's room (D184), so there Add is narrower and Refresh stays where it is --
    for (const [k, word] of [['stills', 'Add stills'], ['inputs', null], ['shaders', 'Add shaders'], ['clips', 'Add clips']]) {
      await kind(k);
      assert.strictEqual(await page.getAttribute('#nxlibkinds button[data-k="' + k + '"]', 'aria-pressed'), 'true');
      const now = await page.evaluate(libPlaces);
      assert.strictEqual(await page.isVisible('#nxlibpaste'), k === 'shaders', 'Paste code is there under Shaders only');
      if (k === 'shaders') {
        const w = now.add[2];
        assert(w >= 88 && w < first.add[2], 'Add shares its room with Paste code: ' + w);
        now.add[2] = first.add[2];
      }
      assert.deepStrictEqual([now.place, now.status, now.store, now.kinds, now.add, now.refresh, now.msg, now.list], [first.place, first.status, first.store, first.kinds, first.add, first.refresh, first.msg, first.list], k + ' moves nothing above the list');
      if (word) assert.strictEqual(await page.textContent('#nxlibadd'), word);
      else assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('nxlibadd')).visibility), 'hidden', 'Inputs adds nothing, and keeps its room');
      if (k === 'stills') {
        // alone the node has none; in the full suite earlier tests have put stills on it
        const rows = await page.evaluate(rowsShown);
        const none = rows.length === 1 && rows[0][1] === 'No stills on the node yet.';
        assert(none || rows.every((r) => /^(JPG|JPEG|PNG|WEBP|GIF|BMP) · [0-9.]+ (KB|MB|GB)$/.test(r[1]) && /^(Open|Live)$/.test(r[2])), 'Stills lists the node\'s stills, or says there are none: ' + JSON.stringify(rows));
      }
      if (k === 'inputs') {
        const rows = await page.evaluate(rowsShown);
        assert(rows.length >= 1 && rows.every((r) => r[0] === '' || r[1].startsWith('NDI') || r[1].startsWith('Capture')), 'Inputs lists NDI sources and capture devices, or says why not: ' + JSON.stringify(rows));
      }
      if (k === 'shaders') {
        const rows = await page.evaluate(rowsShown);
        assert(rows.length >= 1, 'Shaders lists the node\'s shaders or says they are off');
        const one = rows.find((r) => r[2] === 'Open' && !/Cannot be shown/.test(r[1]));
        if (one) {
          await open(one[0]);
          const it = await page.evaluate(itemShown);
          assert.strictEqual(it.play, true, 'a shader has Play now');
          assert.strictEqual(it.add, true, 'and Add to a pad');
          assert(it.facts.some((f) => f[0] === 'File' && /\.fs$/.test(f[1])), 'and says its file');
          if (!it.edit) assert.strictEqual(it.rename, false, 'a shader of the node has no Rename');
          await page.click('#nxitemclose');
          await shut();
        }
      }
    }

    // -- an item opens over the whole panel from the top; Play now plays it --
    await open('intro');
    let it = await page.evaluate(itemShown);
    assert.deepStrictEqual(it.fills, [0, 0, 0, 0], 'the item fills the panel from the top');
    assert.strictEqual(it.head, 'intro');
    assert.deepStrictEqual([it.play, it.add, it.edit, it.rename, it.del, it.naming, it.asking], [true, true, true, true, true, false, false], 'an Owner has every control of a clip');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#nxitemfacts .nx-fact')).some((r) => r.children[0].textContent === 'Picture'), null, { timeout: 8000 })
      .catch(async () => { throw new Error('the node says what is in the clip: ' + JSON.stringify((await page.evaluate(itemShown)).facts)); });
    it = await page.evaluate(itemShown);
    assert(it.facts.some((f) => f[0] === 'File' && f[1] === 'intro.mkv'), 'the item says its file');
    assert(it.facts.some((f) => f[0] === 'Sound'), 'and its sound');
    assert.deepStrictEqual(await page.evaluate(() => document.activeElement.id), 'nxitemclose', 'the cursor is in the item');
    sent.length = 0;
    await page.click('#nxitemplay');
    await says('Playing intro (Cut).');
    await shut();
    assert.deepStrictEqual(sent.filter((s) => s[0] === '/api/play'), [['/api/play', { file: 'intro.mkv' }]], 'Play now plays the file');
    assert(/intro\.mkv$/.test((await get('/api/status')).player.path), 'the node plays it');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#nxliblist .nx-row')).some((r) => r.querySelector('b').textContent === 'intro' && (r.querySelector('.nx-chip') || {}).textContent === 'Live'), null, { timeout: 5000 })
      .catch(() => { throw new Error('the row of what plays says Live'); });
    assert.deepStrictEqual(await page.evaluate(libPlaces), first, 'Live in a row moves nothing');

    // -- Escape closes the item and the cursor goes back to its row --
    await open('tunnel');
    await page.keyboard.press('Escape');
    await shut();
    assert.strictEqual(await page.evaluate(() => (document.activeElement.querySelector('b') || {}).textContent), 'tunnel', 'the cursor is back on the row');

    // -- Add to a pad: the bank and the pad from menus --
    await open('tunnel');
    await page.selectOption('#nxitembank', String(BANK));
    await page.selectOption('#nxitempad', String(PAD));
    assert.strictEqual(await page.textContent('#nxitemadd'), 'Add to C14');
    assert(/^C14 · Empty$/.test(await page.evaluate(() => { const s = document.getElementById('nxitempad'); return s.options[s.selectedIndex].textContent; })), 'the pad menu says what each pad holds');
    sent.length = 0;
    await page.click('#nxitemadd');
    await says('Pad C14 now plays tunnel.');
    await shut();
    assert.deepStrictEqual(sent, [['/api/pads', { bank: BANK, index: PAD, label: 'tunnel', file: 'tunnel.mkv', ending: 'loop' }]], 'one write of the pad');
    assert.deepStrictEqual((await get('/api/pads')).banks[BANK].pads[PAD], { label: 'tunnel', file: 'tunnel.mkv', ending: 'loop' }, 'the node holds it');
    await open('tunnel');
    await page.selectOption('#nxitembank', String(BANK));
    await page.selectOption('#nxitempad', String(PAD));
    assert.strictEqual(await page.textContent('#nxitemadd'), 'Replace C14', 'a pad that holds something is replaced, and the button says so');
    assert(it.facts && (await page.evaluate(itemShown)).facts.some((f) => f[0] === 'Pads' && /C14/.test(f[1])), 'the item says which pads hold it');
    await page.click('#nxitemclose');
    await shut();

    // -- Add: a file goes to the node, and the list has it --
    sent.length = 0;
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#nxlibadd')]);
    assert.strictEqual(chooser.isMultiple(), true);
    await chooser.setFiles({ name: MINE, mimeType: 'video/x-matroska', buffer: Buffer.from('not a real clip, only for the Library test') });
    // the made-up clip is stored, and the node says it could not read it (or, on a busy node, that it is not checked yet)
    const said = [MINE + ' added. The node could not read it as a clip.', MINE + ' added. Not checked yet; open it to see how it plays.'];
    await page.waitForFunction((t) => t.includes(document.getElementById('nxstatus').textContent), said, { timeout: 8000 })
      .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(said) + ', it says ' + JSON.stringify(await page.textContent('#nxstatus'))); });
    assert(said.includes(await page.textContent('#nxlibmsg')), 'the line under Add says it too: ' + await page.textContent('#nxlibmsg'));
    assert.deepStrictEqual(sent.map((s) => s[0]), ['/api/media/upload?name=' + MINE], 'one upload, by the server\'s own route');
    await listHas('nxlib-test', true);
    assert((await files()).includes(MINE), 'the node has the file');
    assert.deepStrictEqual(await page.evaluate(libPlaces), first, 'Add moves nothing above the list');

    // -- Rename: in the place of Rename and Delete; a name that is taken is said at the control --
    expecting('422 /api/media/info', '409 /api/media/rename');      // the made-up clip cannot be read; the name is taken
    await open('nxlib-test');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#nxitemfacts .nx-fact')).some((r) => r.children[0].textContent === 'Details' && r.children[1].textContent !== 'Reading...'), null, { timeout: 8000 })
      .catch(() => { throw new Error('a file the node cannot read says so in its details'); });
    it = await page.evaluate(itemShown);
    const editTop = it.tops.edit, addTop = it.tops.add;
    await page.click('#nxitemrename');
    it = await page.evaluate(itemShown);
    assert.deepStrictEqual([it.naming, it.edit, it.tops.naming, it.tops.add], [true, false, editTop, addTop], 'the name stands where Rename and Delete were, and nothing moves');
    assert.strictEqual(await page.inputValue('#nxitemname'), 'nxlib-test');
    assert.strictEqual(await page.textContent('#nxitemext'), '.mkv');
    await page.fill('#nxitemname', 'tunnel');
    await page.click('#nxitemnamesave');
    await itemSays('A file with that name already exists');
    it = await page.evaluate(itemShown);
    assert.deepStrictEqual([it.open, it.naming], [true, true], 'a refused name keeps the item open with the name');
    assert((await files()).includes('tunnel.mkv') && (await files()).includes(MINE), 'nothing was overwritten');
    await page.fill('#nxitemname', 'nxlib-renamed');
    await page.keyboard.press('Enter');
    await says('nxlib-test is now nxlib-renamed.');
    await shut();
    await listHas('nxlib-renamed', true);
    assert(!(await files()).includes(MINE) && (await files()).includes(RENAMED), 'the node renamed it');

    // -- Delete: asks in place, naming the file; Keep deletes nothing; a refusal is said at the control and ends the
    //    question; Delete deletes this file only --
    expecting('422 /api/media/info', '403 /api/media/delete');      // the made-up clip; the deletes this test refuses
    await open('nxlib-renamed');
    const opener = await rect('nxitemdelete'), editBox = await rect('nxitemedit');
    await page.click('#nxitemdelete');
    it = await page.evaluate(itemShown);
    assert.deepStrictEqual([it.asking, it.edit, it.tops.asking], [true, false, editTop], 'the question stands where Rename and Delete were');
    assert.deepStrictEqual(await rect('nxitemask'), editBox, 'and takes no more room than they did');
    assert.deepStrictEqual((await askWords()).map((w) => w.text), ['Delete ' + RENAMED + '?', 'Cannot be undone.'], 'the question names the file with its type');
    assert.strictEqual(await focused(), 'nxitemkeep', 'the cursor is on Keep');
    // Keep stands where the opening Delete was; the confirming Delete is clear of that place
    const keepBox = await rect('nxitemkeep'), yesBox = await rect('nxitemdelyes');
    assert(keepBox[0] + keepBox[2] === opener[0] + opener[2] && keepBox[0] < opener[0] + opener[2] - 40, 'Keep is where the opening Delete was: ' + JSON.stringify([keepBox, opener]));
    assert(yesBox[0] + yesBox[2] <= opener[0], 'the confirming Delete is not where the opening Delete was: ' + JSON.stringify([yesBox, opener]));
    await page.click('#nxitemkeep');
    await itemSays('Nothing was deleted.');
    assert((await files()).includes(RENAMED), 'Keep deletes nothing');
    const deletes = [];
    const refuse = (route) => { deletes.push(route.request().postDataJSON()); return route.fulfill({ status: 403, json: { error: 'operator access needed' } }); };
    await page.route('**/api/media/delete', refuse);
    // a double tap on Delete (two taps 150 ms apart at one spot) sends no delete, wherever on Delete it lands
    for (const x of [opener[0] + opener[2] - 20, opener[0] + Math.round(opener[2] / 2), opener[0] + 10]) {
      const y = opener[1] + Math.round(opener[3] / 2);
      await page.mouse.click(x, y);
      await pause(150);
      await page.mouse.click(x, y);
      await pause(700);
      assert.deepStrictEqual(deletes, [], 'a double tap at ' + x + ' sends no delete');
      if ((await page.evaluate(itemShown)).asking) await page.click('#nxitemkeep');
      assert.strictEqual((await page.evaluate(itemShown)).asking, false);
    }
    // the confirming Delete takes no tap in its first 500 ms
    await page.click('#nxitemdelete');
    await page.click('#nxitemdelyes');
    await pause(300);
    assert.deepStrictEqual([deletes, (await page.evaluate(itemShown)).asking], [[], true], 'a tap on the confirming Delete as soon as it shows deletes nothing');
    await pause(300);
    await page.click('#nxitemdelyes');
    await itemSays('Operator access needed');
    assert.deepStrictEqual(deletes, [{ name: RENAMED }], 'after half a second the confirming Delete sends the delete');
    it = await page.evaluate(itemShown);
    assert.deepStrictEqual([it.open, it.asking, it.edit], [true, false, true], 'a refused delete keeps the item open with the words, and the question ends');
    assert.strictEqual(await focused(), 'nxitemdelete', 'the cursor is back on Delete');
    await page.unroute('**/api/media/delete', refuse);
    assert((await files()).includes(RENAMED), 'the refused delete deleted nothing');
    // Escape closes the item wherever the cursor is
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    await shut();
    // the question is asked again before the delete
    await open('nxlib-renamed');
    sent.length = 0;
    await page.click('#nxitemdelete');
    await pause(600);
    await page.click('#nxitemdelyes');
    await says('nxlib-renamed deleted.');
    await shut();
    await listHas('nxlib-renamed', false);
    assert.deepStrictEqual(sent.filter((s) => /delete/.test(s[0])), [['/api/media/delete', { name: RENAMED }]], 'the one delete is of the file this test added');
    assert(!(await files()).includes(RENAMED));
    assert((await files()).includes('intro.mkv') && (await files()).includes('tunnel.mkv'), 'the node\'s own clips are there');

    // -- the question says what a delete breaks: the clip that plays, and the pads that hold it (Keep each time) --
    expecting();
    for (const [name, file] of [['intro', 'intro.mkv'], ['tunnel', 'tunnel.mkv']]) {
      const playing = String((await get('/api/status')).player.path || '').split('/').pop() === file, n = await holding(file);
      if (file === 'intro.mkv') assert(playing, 'intro still plays');
      else assert(n >= 1, 'tunnel is on C14');
      await open(name);
      await page.click('#nxitemdelete');
      const w = await askWords();
      assert.deepStrictEqual(w.map((x) => x.text), ['Delete ' + file + '?', breaks(playing, n)], 'the question of ' + name + ' says what the delete breaks');
      assert.deepStrictEqual(w.map((x) => x.title), w.map((x) => x.text), 'each line has its words in its title');
      await page.click('#nxitemkeep');
      await page.click('#nxitemclose');
      await shut();
    }

    // -- a long name: the question stays one row, its lines cut with an ellipsis, the full words in their titles --
    expecting('404 /api/media/info', '422 /api/media/info');        // the node has no such file to read
    const LONG = ('nxlib-a-long-name-for-the-friday-night-show-take-two-of-three').slice(0, 52) + '.mkv';
    assert.strictEqual(LONG.length, 56);
    const longList = async (route) => {
      const got = await route.fetch(), j = await got.json();
      if (Array.isArray(j.details)) j.details.push({ name: LONG, size: 1000 });
      if (Array.isArray(j.files)) j.files.push(LONG);
      return route.fulfill({ response: got, json: j });
    };
    await page.route('**/api/media', longList);
    await page.click('#nxlibrefresh');
    await listHas(LONG.slice(0, -4), true);
    await open(LONG.slice(0, -4));
    const before5 = { edit: await rect('nxitemedit'), msg: await rect('nxitemmsg'), facts: await rect('nxitemfacts') };
    await page.click('#nxitemdelete');
    assert.deepStrictEqual({ edit: await rect('nxitemask'), msg: await rect('nxitemmsg'), facts: await rect('nxitemfacts') }, before5, 'a long name grows no row and moves nothing under it');
    const lw = await askWords();
    assert.strictEqual(lw[0].title, 'Delete ' + LONG + '?', 'the full name is in the title');
    assert.deepStrictEqual(lw.map((x) => [x.cut || x.text.length < 30, x.lines]), [[true, 18], [true, 16]], 'each line is one line, the long one cut: ' + JSON.stringify(lw));
    await page.click('#nxitemkeep');
    await page.click('#nxitemclose');
    await shut();
    await page.unroute('**/api/media', longList);

    // -- a Refresh asked for while the lists are being read is not lost: the lists are read again after --
    expecting();
    // the reads that follow an Add while its picture is made (D181: every 2 s, until the row has it or none comes)
    // end first, so only the Refreshes' reads are counted
    let lastRead = Date.now();
    const seen = (q) => { if (q.method() === 'GET' && new URL(q.url()).pathname === '/api/media') lastRead = Date.now(); };
    page.on('request', seen);
    await until('the reads after the Add end', () => Date.now() - lastRead > 2600, 25000);
    page.off('request', seen);
    let reads = 0;
    const slowList = async (route) => { reads++; await pause(800); return route.continue(); };
    await page.route('**/api/media', slowList);
    await page.click('#nxlibrefresh');
    await pause(100);
    await page.click('#nxlibrefresh');
    await until('the second Refresh reads the files again (reads: ' + reads + ')', () => reads >= 2, 5000).catch((e) => { throw new Error(e.message + ', reads: ' + reads); });
    await pause(1500);
    assert.strictEqual(reads, 2, 'two Refreshes, two reads');
    await page.unroute('**/api/media', slowList);
    await listHas(LONG.slice(0, -4), false);

    // -- Add of several files: how many were added and how many were refused, on the kept line (each file at a tap) --
    expecting('409 /api/media/upload');       // the test refuses two of the three, and answers the third itself
    const ups = [];
    const upload = (route) => {
      const n = new URL(route.request().url()).searchParams.get('name');
      ups.push(n);
      return n === 'nxlib-a.mkv' ? route.fulfill({ status: 200, json: { ok: true } }) : route.fulfill({ status: 409, json: { error: 'a file with that name already exists' } });
    };
    await page.route('**/api/media/upload*', upload);
    const [many] = await Promise.all([page.waitForEvent('filechooser'), page.click('#nxlibadd')]);
    await many.setFiles(['nxlib-a.mkv', 'nxlib-b.mkv', 'nxlib-c.mkv'].map((name) => ({ name, mimeType: 'video/x-matroska', buffer: Buffer.from('x') })));
    const manyWords = '1 of 3 added, 2 refused. Tap here to read each.';
    // the status line says every result at once, as for shaders (D177); the kept line starts with the count
    await says([manyWords, 'nxlib-a.mkv added.', 'nxlib-b.mkv: a file with that name already exists', 'nxlib-c.mkv: a file with that name already exists'].join(' '));
    assert.strictEqual(await page.textContent('#nxlibmsg'), manyWords, 'the line under Add says it too');
    assert.deepStrictEqual(ups, ['nxlib-a.mkv', 'nxlib-b.mkv', 'nxlib-c.mkv']);
    assert.deepStrictEqual(await page.evaluate(libPlaces), first, 'the words take no more room');
    await page.unroute('**/api/media/upload*', upload);

    // -- with the page's clock: the 20 s end of the question, a read of the lists that never answers, and focus after a
    //    refused request --
    expecting('409 /api/play');               // the Play this test holds and then refuses itself
    const cp = await ctx.newPage();
    try {
      watch(cp, 'Library, clock');
      await cp.clock.install();
      let held = null, mediaReads = 0;
      await cp.route('**/api/media', (route) => { mediaReads++; if (!held) { held = route; return undefined; } return route.continue(); });
      await cp.goto(base + '/next.html#library');
      await until('the first read of the files is asked', () => mediaReads === 1, 10000);
      await cp.click('#nxlibrefresh');      // asked while the first read is out, and that one never answers
      await cp.clock.fastForward(16000);
      await until('a read that never answers ends, and the Refresh asked meanwhile is made (reads: ' + mediaReads + ')', () => mediaReads === 2, 5000)
        .catch((e) => { throw new Error(e.message + ', reads: ' + mediaReads); });
      await cp.waitForFunction(() => document.querySelectorAll('#nxliblist button.nx-row').length > 0, null, { timeout: 5000 });
      await open('intro', cp);
      await cp.click('#nxitemdelete');
      await cp.clock.fastForward(20500);
      await cp.waitForFunction(() => document.getElementById('nxitemask').hidden && document.getElementById('nxitemmsg').textContent === 'Nothing was deleted.', null, { timeout: 3000 })
        .catch(() => { throw new Error('20 seconds after the question it ends, and says nothing was deleted'); });
      // the 20 s end comes also while another request of the item is out
      let playHeld = null;
      await cp.route('**/api/play', (route) => { playHeld = route; return undefined; });
      await cp.click('#nxitemdelete');
      await cp.click('#nxitemplay');
      await until('Play now is asked', () => !!playHeld, 5000);
      await cp.clock.fastForward(20500);
      await cp.waitForFunction(() => document.getElementById('nxitemask').hidden, null, { timeout: 3000 })
        .catch(() => { throw new Error('the question ends at 20 s while Play now is on its way'); });
      await playHeld.fulfill({ status: 409, json: { error: 'the player is busy' } });
      await cp.waitForFunction(() => document.getElementById('nxitemmsg').textContent === 'The player is busy', null, { timeout: 3000 });
      assert.strictEqual(await focused(cp), 'nxitemplay', 'after a refusal the cursor is back on the control that was pressed');
      await cp.keyboard.press('Escape');
      await shut(cp);
      if (held) await held.abort().catch(() => {});
    } finally {
      await cp.close().catch(() => {});
    }
    expecting();

    // -- wider panels: nothing wider than the window; from 760 the kinds and the buttons are on one line --
    for (const [w, h] of [[820, 1180], [1440, 900], [320, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await pause(200);
      assert.deepStrictEqual(await page.evaluate(tooWide), [], 'the Library at ' + w + ' is not wider than the window');
      const p = await page.evaluate(libPlaces);
      if (w >= 760) assert(Math.abs(p.kinds[1] - p.add[1]) < 12 && p.add[0] > p.kinds[0] + p.kinds[2], 'at ' + w + ' Add stands beside the kinds');
      await open('intro');
      assert.deepStrictEqual((await page.evaluate(itemShown)).fills, [0, 0, 0, 0], 'the item fills the panel at ' + w);
      assert.deepStrictEqual(await page.evaluate(tooWide), [], 'the item at ' + w + ' is not wider than the window');
      await page.click('#nxitemclose');
      await shut();
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // -- a Guest, a real one: plays a clip; no Add, no pad, no Rename, no Delete; the node refuses the Guest's delete --
    wasLocked = (await get('/api/status')).guest_controls.locked === true;
    if (wasLocked) assert.strictEqual(await post('/api/guests', { locked: false }), 200);
    const invite = await ctx.request.post(base + '/api/devices/invite', { data: { name: 'library guest', role: 'view' }, headers: HEADERS });
    assert.strictEqual(invite.status(), 200, 'a guest link is made');
    const made = await invite.json();
    guestId = made.device.id;
    const gctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await gctx.addCookies([{ name: 'mctl_token', value: made.token, url: base }]);
      const gp = await gctx.newPage();
      watch(gp, 'the Guest');
      const gsent = [], gasked = [];
      track(gp, gsent);
      gp.on('request', (q) => { if (q.method() === 'GET') gasked.push(new URL(q.url()).pathname); });
      await gp.goto(base + '/next.html#library');
      await gp.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxliblist button.nx-row').length > 0, null, { timeout: 10000 });
      assert.strictEqual((await (await gctx.request.get(base + '/api/status')).json()).reach, 'guest', 'the node says this device is a Guest');
      assert.strictEqual(await gp.isVisible('#nxlibadd'), false, 'a Guest has no Add');
      assert.strictEqual(await gp.isVisible('#nxlibrefresh'), true, 'and has Refresh');
      assert(!gasked.includes('/api/ndi'), 'the NDI sources, which the node gives an Operator, are not asked for');
      await open('intro', gp);
      const g = await gp.evaluate(itemShown);
      assert.deepStrictEqual([g.play, g.add, g.edit, g.naming, g.asking], [true, false, false, false, false], 'a Guest plays and nothing else');
      await gp.click('#nxitemplay');
      await says('Playing intro (Cut).', 8000, gp);
      assert.deepStrictEqual(gsent.filter((s) => s[0] === '/api/play'), [['/api/play', { file: 'intro.mkv' }]], 'a Guest plays a clip in a form the node takes from a Guest');
      const direct = await gctx.request.post(base + '/api/media/delete', { data: { name: 'nxlib-none.mkv' }, headers: HEADERS });
      assert.strictEqual(direct.status(), 403, 'the node refuses a Guest who deletes');
      const up = await gctx.request.post(base + '/api/media/upload?name=nxlib-guest.mkv', { data: Buffer.from('x'), headers: { 'Content-Type': 'application/octet-stream', 'X-MCTL-Request': '1' } });
      assert.strictEqual(up.status(), 403, 'and one who adds a file');
      assert(!(await files()).includes('nxlib-guest.mkv'));
    } finally {
      await gctx.close().catch(() => {});
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'the Library breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'the Library printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, item: (document.getElementById('nxitemmsg') || {}).textContent, body: document.body.innerText.slice(0, 500) })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Library: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others). The only
    // files taken away are the ones this test added.
    const quiet = (p) => p.catch(() => {});
    if (guestId) await quiet(post('/api/devices/revoke', { id: guestId }));
    if (wasLocked) await quiet(post('/api/guests', { locked: true }));
    await quiet(post('/api/pads', Object.assign({ bank: BANK, index: PAD }, before.pads[BANK].pads[PAD])));
    await quiet(post('/api/mix', { transition: before.mix.transition, duration: before.mix.duration }));
    const left = await files().catch(() => []);
    for (const f of [MINE, RENAMED]) if (left.includes(f)) await quiet(post('/api/media/delete', { name: f }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'library test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel Library: OK');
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
