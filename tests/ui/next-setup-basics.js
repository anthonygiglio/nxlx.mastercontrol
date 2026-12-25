// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, its Basics (D162, mctl/web/next.html): the two lists and the pages Startup, Schedule,
// Updates and System, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-basics.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: Setup has Basics and Advanced in plain view, in the mock-up's order, each row a page here or a link to
// that page of the classic panel, which opens it for one visit and keeps the choice of panel; the Classic panel row
// stays. Startup shows for each choice only its own options, directly under it (no room is kept for the others, D182; the
// line of what Save said stays where it is), Nothing clears the rest,
// Save writes POST /api/autostart and Cancel puts back what is saved; Try it now runs it; clips that come late are
// saved as shown. Schedule adds an entry from a popup with Cancel and Save at the top, edits it (an entry's clip and
// loop kept while the clips are not read yet), and removes it after a question in place (a double tap keeps, the
// confirming button takes no tap for half a second, 20 seconds is a no and says so, Escape keeps); switching it on
// with entries asks first, also when the feature was off on the node (and Not yet leaves it off). A read during an
// edit keeps the edit. The node's time is its own, in its zone (this device is in another). Updates (the node's
// answers faked: the harness has no update and no root helper) asks before Install and Go back and sends what the
// classic panel sends; Upload sends the files to the server's route. System (the restart and power faked) asks before
// each, gives the Owner the node's controls and an Operator the player's, and every other device reads it; a question
// left open sends nothing. Updates and System are read on opening, not every few seconds. Roles: an Operator has
// Startup and Schedule and no Updates, and not the clock or the zone; a Guest has System only and not the Classic rows
// of staff; a watching device (the room locked) is told it watches; remote support (faked) is refused what the node
// refuses it; each refusal is said where it was pressed, greyed and with no question, and goes on time. Nothing moves
// when a state changes (bounding boxes), the targets are 44 px and more, and 390, 820 and 1440 fit, the lists beside
// the page from 760. None of it breaks the page's policy. The schedule, the start-up setting, the modules, the devices
// and the lock are put back; the network is never touched.
'use strict';

const assert = require('assert');
const { gaps, near } = require('./gaps');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const BASICS = ['Projectors', 'Presets', 'Schedule', 'Users and access', 'Startup', 'Network', 'Updates', 'System'];
const ADVANCED = ['Output and effects', 'Mapping and graphics', 'Inputs', 'Controllers', 'Audio and tempo', 'Shaders and Auto', 'Other nodes', 'This node'];
const ST_ROWS = { off: [], file: ['file', 'loop', 'delay'], all: ['shuffle', 'loop', 'delay'], slideshow: ['seconds', 'shuffle', 'loop', 'delay'],
  pad: ['pad', 'delay'], usb: ['shuffle', 'delay'], vibes: ['delay'], preset: ['preset', 'delay'] };

/* eslint-disable no-undef */
// where each part of the open page is, in the page (a press never moves one), and the bars of the frame
function places(sel) {
  const o = document.getElementById('nxsetpage').getBoundingClientRect();
  const b = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left - o.left), Math.round(r.top - o.top), Math.round(r.width), Math.round(r.height)]; };
  return { parts: Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map(b),
    foot: (() => { const r = document.getElementById('nxfoot').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })() };
}
function sizes() {
  const w = window.innerWidth, out = [];
  document.querySelectorAll('#nx-setup *, #nxscsheet *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width && (r.right > w + 0.5 || r.left < -0.5)) out.push((el.id || el.className || el.tagName) + ' is wider than the window');
  });
  document.querySelectorAll('#nx-setup button, #nx-setup a, #nx-setup select, #nx-setup input, #nxscsheet button, #nxscsheet select, #nxscsheet input').forEach((e) => {
    if (!e.getClientRects().length || e.type === 'file') return;
    const r = e.getBoundingClientRect();
    if (r.height < 39.5 || (r.height < 43.5 && !e.closest('.nx-seg')) || r.width < 40) out.push((e.id || e.textContent) + ' is ' + Math.round(r.width) + ' x ' + Math.round(r.height));
  });
  return out;
}
function visibleRows() { return Array.from(document.querySelectorAll('#nxstopts > label')).filter((e) => !e.hidden).map((e) => e.id.replace(/^nxst|row$/g, '')); }
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  let allow = null;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !(allow && allow.test(m.text()))) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const expecting = async (codes, step) => {
    allow = new RegExp('the server responded with a status of (' + codes.join('|') + ') \\(');
    try { return await step(); } finally { await pause(300); allow = null; }
  };
  // (this device is in a zone far from the node's, so a time shown in this device's zone shows as wrong)
  const FAR = -new Date().getTimezoneOffset() === 840 ? 'Etc/GMT+12' : 'Pacific/Kiritimati';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: FAR });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'Setup');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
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
  const says = (text, ms, pg) => until(async () => (await status(pg)) === text || await status(pg), 'the status line should say ' + JSON.stringify(text), ms || 10000);
  const shown = (pg, sel, want, what, ms) => until(async () => { const t = await pg.textContent(sel).catch(() => null); return t === want || t; }, what + ': ' + sel + ' should say ' + JSON.stringify(want), ms);
  const ready = (pg) => until(async () => await pg.evaluate(() => window.mctlNext === true && !!document.getElementById('nxnowstate').textContent) || 'not ready', 'the page starts', 10000);
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => { if (q.method() === 'POST' && /\/api\/(autostart|schedule|system|player|access\/screen|logout|modules)/.test(q.url())) into.push([new URL(q.url()).pathname, q.postDataJSON ? (() => { try { return q.postDataJSON(); } catch (e) { return null; } })() : null]); });
  track(page, sent);
  const taken = () => sent.splice(0);
  const at = (pg, sel) => pg.evaluate(places, sel);
  const reads = [];                                  // the GETs of the main page, by path
  page.on('request', (q) => { if (q.method() === 'GET' && /\/api\//.test(q.url())) reads.push(new URL(q.url()).pathname); });
  const readsOf = (path) => reads.filter((p) => p === path).length;
  // the node's own local time now, and a minute before (as GET /api/schedule says it): [[day, HH:MM], ...]
  const nodeNow = async () => {
    const n = (await get('/api/schedule')).now, m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+)/.exec(n);
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), two = (x) => String(x).padStart(2, '0');
    return [t, t - 60000, t + 60000].map((x) => { const d = new Date(x); return [d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()), two(d.getUTCHours()) + ':' + two(d.getUTCMinutes())]; });
  };
  // a page of its own whose GET of `path` is held until release() (a list the node has not answered yet)
  const heldPage = async (path) => {
    const pg = await ctx.newPage();
    require('./routes').patchUnroute(pg);
    watch(pg, 'Setup, ' + path + ' held');
    let release = null;
    const gate = new Promise((r) => { release = r; });
    await pg.route('**' + path, async (route) => { if (route.request().method() === 'GET') await gate; await route.fallback(); });
    return { pg, release, done: async () => { release(); await pg.unroute('**' + path); await pg.close(); } };
  };

  const mods = (await get('/api/modules')).modules;
  const before = { scheduler: mods.some((m) => m.id === 'scheduler' && m.enabled), locked: (await get('/api/status')).guest_controls.locked === true,
    autostart: null, schedule: null };
  const devices = [];
  try {
    if (!before.scheduler) assert.strictEqual((await post('/api/modules/scheduler', { enabled: true })).status, 200);
    before.autostart = (await get('/api/autostart')).config;
    before.schedule = await get('/api/schedule');
    if (before.locked) assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
    // a plain start: no start-up setting and an empty schedule that is off
    assert.strictEqual((await post('/api/autostart', { mode: 'off', loop: true, delay: 0, shuffle: false })).status, 200);
    assert.strictEqual((await post('/api/schedule', { enabled: false, entries: [] })).status, 200);

    await page.goto(base + '/next.html#setup');
    await ready(page);
    assert.strictEqual(await page.textContent('#nxname'), 'Setup');

    // -- the lists: Basics and Advanced in plain view, in order; the built rows open here, the others in the classic panel --
    const lists = await page.evaluate(() => ({
      caps: Array.from(document.querySelectorAll('#nxsetlist > .nx-cap')).map((c) => c.textContent),
      basics: Array.from(document.querySelectorAll('#nxbasics > .nx-row')).map((r) => [r.querySelector('b').textContent, r.tagName, r.getAttribute('href'), r.getClientRects().length > 0]),
      advanced: Array.from(document.querySelectorAll('#nxadvanced > .nx-row')).map((r) => [r.querySelector('b').textContent, r.tagName, r.getAttribute('href'), r.getClientRects().length > 0, r.querySelector('.nx-chev').textContent]),
      folds: document.querySelectorAll('#nx-setup details, #nx-setup [aria-expanded]').length }));
    assert.deepStrictEqual(lists.caps, ['Basics', 'Advanced', 'Panel']);
    assert.deepStrictEqual(lists.basics.map((r) => r[0]), BASICS);
    assert.deepStrictEqual(lists.advanced.map((r) => r[0]), ADVANCED);
    assert.strictEqual(lists.folds, 0, 'nothing in Setup opens or closes: Advanced is in plain view');
    assert(lists.basics.concat(lists.advanced).every((r) => r[3]), 'every row is shown');
    const built = lists.basics.filter((r) => r[1] === 'BUTTON').map((r) => r[0]);
    assert.deepStrictEqual(built, BASICS, 'every Basics row is a page here (D163: tests/ui/next-setup-basics-2.js holds the four that had been classic)');
    assert(lists.basics.filter((r) => r[1] === 'A').every((r) => /^\/#classic=[a-z]+$/.test(r[2])), 'the other Basics open their classic page');
    // (tests/ui/next-setup-advanced.js, next-setup-advanced-2.js and next-setup-advanced-3.js hold them)
    const ADV_BUILT = ['Output and effects', 'Mapping and graphics', 'Inputs', 'Controllers', 'Audio and tempo', 'Shaders and Auto', 'Other nodes', 'This node'];
    assert.deepStrictEqual(lists.advanced.filter((r) => r[1] === 'BUTTON' && r[4] === 'Open').map((r) => r[0]), ADV_BUILT, 'every Advanced row is a page here (D172)');
    assert.deepStrictEqual(lists.advanced.filter((r) => r[1] === 'A'), [], 'no Advanced row opens the classic panel');
    assert.strictEqual(await page.textContent('#nxclassic b'), 'Classic panel', 'the Classic panel row stays');
    assert.strictEqual(await page.getAttribute('#nxclassic', 'href'), '/#classic');

    // -- a row to the classic panel (This node's More): that page of the classic panel, for this visit; the choice of
    // panel is kept --
    // (the classic panel asks for the sound, which this harness answers 503: no sound card)
    await expecting(['503'], async () => {
      await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
      await page.click('#nxset-node');
      await page.waitForSelector('#nxpg-node:not([hidden])');
      await Promise.all([page.waitForURL((u) => new URL(u).pathname === '/'), page.click('#nxndmore')]);
      await page.waitForSelector('#wstp');
      await page.waitForSelector('#screencard', { timeout: 10000 });      // (This node's More: the classic page Screen output)
      assert.strictEqual(new URL(page.url()).hash, '', 'the mark is taken out of the address');
      assert.strictEqual(await page.evaluate(() => localStorage.getItem('mctl.panel')), 'next', 'the choice of panel is kept');
      await page.goto('about:blank');      // (a new document: from / the mark alone would only move in the page)
      await page.goto(base + '/#classic=autostart');
      await page.waitForSelector('#autocard', { timeout: 10000 });
      await page.goto('about:blank');
      await page.goto(base + '/#classic=nosuchpage');
      await page.waitForSelector('#wstp');
      await page.goto(base + '/');
      await page.waitForURL((u) => new URL(u).pathname === '/next.html', { timeout: 10000 });
      await ready(page);
    });
    await page.click('#nxtab-setup');

    // -- Startup --
    await page.click('#nxset-startup');
    await page.waitForSelector('#nxpg-startup:not([hidden])');
    assert.strictEqual(await page.textContent('#nxpgtitle'), 'Startup');
    assert.strictEqual(await page.isVisible('#nxsetlist'), false, 'on a phone the page stands in the place of the lists');
    await until(async () => !(await page.isDisabled('#nxstmode')) || 'disabled', 'the form is read');
    assert.strictEqual(await page.inputValue('#nxstmode'), 'off');
    assert.deepStrictEqual(await page.evaluate(visibleRows), [], 'Nothing has no options');
    // (what stands above the choice, the message line among it, never moves; under it, the options a choice has stand
    // directly under it and the rest moves up to them, with no room kept, D182)
    const stAbove = '#nxstmsg, #nxstsave, #nxstcancel, #nxstmode';
    const stFirst = await at(page, stAbove);
    const stFlow = ['label[for="nxstmode"]', '#nxstopts', '#nxsttry', '#nxstlast'];
    near(await page.evaluate(gaps, stFlow), 'Nothing: Try it now right under At startup');
    assert.strictEqual(await page.isVisible('#nxstopts'), false, 'Nothing: the options are out of the layout');
    await page.focus('#nxstmode');
    for (const mode of Object.keys(ST_ROWS)) {
      await page.selectOption('#nxstmode', mode);
      assert.deepStrictEqual(await page.evaluate(visibleRows), ST_ROWS[mode], mode + ' shows only its own options');
      assert.deepStrictEqual(await at(page, stAbove), stFirst, 'choosing ' + mode + ' moves nothing above it');
      near(await page.evaluate(gaps, stFlow), mode + ': its options directly under the choice, then Try it now');
      assert.strictEqual(await page.evaluate(() => document.activeElement && document.activeElement.id), 'nxstmode', 'the focus stays on the choice');
    }
    // Nothing clears the rest
    await page.selectOption('#nxstmode', 'file');
    await page.selectOption('#nxstdelay', '30');
    await page.selectOption('#nxstmode', 'off');
    await page.selectOption('#nxstmode', 'file');
    assert.strictEqual(await page.inputValue('#nxstdelay'), '0', 'Nothing cleared the wait');
    const clips = await page.evaluate(() => Array.from(document.querySelectorAll('#nxstfile option')).map((x) => x.value));
    assert(clips.includes('intro.mkv'), 'the clips are a menu: ' + clips);
    await page.selectOption('#nxstfile', 'intro.mkv');
    await page.selectOption('#nxstloop', 'false');
    await page.selectOption('#nxstdelay', '5');
    assert.strictEqual(await page.textContent('#nxstmsg'), 'Not saved yet.');
    assert.strictEqual(await page.isDisabled('#nxsttry'), true, 'Try it now waits for Save');
    // Cancel puts back what is saved
    await page.click('#nxstcancel');
    assert.strictEqual(await page.inputValue('#nxstmode'), 'off');
    await shown(page, '#nxstmsg', 'Put back what is saved.', 'Cancel');
    assert.deepStrictEqual(taken(), [], 'Cancel sends nothing');
    await page.selectOption('#nxstmode', 'file');
    await page.selectOption('#nxstfile', 'intro.mkv');
    await page.selectOption('#nxstloop', 'false');
    await page.selectOption('#nxstdelay', '5');
    const stParts = '#nxstopts, #nxsttry, #nxstlast, #nxstmsg, #nxstsave, #nxstcancel';
    const stSaving = await at(page, stParts);
    await page.click('#nxstsave');
    await shown(page, '#nxstmsg', 'Saved.', 'Save');
    assert.deepStrictEqual(taken(), [['/api/autostart', { mode: 'file', loop: false, delay: 5, shuffle: false, file: 'intro.mkv' }]]);
    const cfg = (await get('/api/autostart')).config;
    assert.deepStrictEqual([cfg.mode, cfg.file, cfg.loop, cfg.delay], ['file', 'intro.mkv', false, 5], 'the node has it');
    assert.deepStrictEqual(await at(page, stParts), stSaving, 'saving moves nothing');
    await page.click('#nxsttry');
    await until(async () => /^Last run .*: started\.$/.test(await page.textContent('#nxstlast')) || await page.textContent('#nxstlast'), 'Try it now runs it', 15000);
    assert.deepStrictEqual(taken().map((x) => x[0]), ['/api/autostart/test']);
    await post('/api/control', { action: 'stop' });
    // a refusal stays at the page's line (faked)
    await expecting(['400'], async () => {
      await page.route('**/api/autostart', (route) => route.request().method() === 'POST' ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'delay must be 0 to 120 seconds' }) }) : route.fallback());
      await page.selectOption('#nxstdelay', '10');
      await page.click('#nxstsave');
      await shown(page, '#nxstmsg', 'Delay must be 0 to 120 seconds.', 'a refusal at the line');
      await says('Delay must be 0 to 120 seconds.');
      await pause(5500);
      assert.strictEqual(await page.textContent('#nxstmsg'), 'Delay must be 0 to 120 seconds.', 'a refusal stays');
      await page.unroute('**/api/autostart');
    });
    taken();
    // a read of the node that comes during an edit leaves the edit as it is
    await page.click('#nxstcancel');
    await page.selectOption('#nxstdelay', '45');
    await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/autostart' && r.request().method() === 'GET', { timeout: 10000 });
    await pause(300);
    assert.deepStrictEqual([await page.inputValue('#nxstmode'), await page.inputValue('#nxstdelay'), await page.textContent('#nxstmsg')], ['file', '45', 'Not saved yet.'], 'a read during an edit keeps it');
    await page.click('#nxstcancel');
    assert.deepStrictEqual(taken(), [], 'nothing was sent');
    // clips the node gives only after Play one clip was chosen: the clip shown is the clip saved
    {
      const h = await heldPage('/api/media'), hs = [];
      track(h.pg, hs);
      try {
        assert.strictEqual((await post('/api/autostart', { mode: 'off', loop: true, delay: 0, shuffle: false, file: '' })).status, 200);
        await h.pg.goto(base + '/next.html#setup');
        await ready(h.pg);
        await h.pg.click('#nxset-startup');
        await until(async () => !(await h.pg.isDisabled('#nxstmode')) || 'disabled', 'the form is read (clips held)');
        await h.pg.selectOption('#nxstmode', 'file');
        assert.deepStrictEqual(await h.pg.evaluate(() => Array.from(document.querySelectorAll('#nxstfile option')).map((x) => [x.value, x.textContent])), [['', 'Reading the clips...']], 'before the clips come');
        h.release();
        await until(async () => (await h.pg.inputValue('#nxstfile')) !== '' || 'no clip yet', 'the clips come');
        const showing = await h.pg.inputValue('#nxstfile');
        await h.pg.click('#nxstsave');
        await shown(h.pg, '#nxstmsg', 'Saved.', 'Save takes the clip shown');
        assert.deepStrictEqual(hs.map((x) => [x[0], x[1].mode, x[1].file]), [['/api/autostart', 'file', showing]]);
      } finally { await h.done(); }
      assert.strictEqual((await post('/api/autostart', { mode: 'off', loop: true, delay: 0, shuffle: false, file: '' })).status, 200);
    }
    await page.click('#nxsetback');
    assert.strictEqual(await page.isVisible('#nxsetlist'), true, 'Back to Setup');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxset-startup', 'the cursor is back on the row');

    // -- Schedule: Add at the top, a popup with Cancel and Save at its top --
    await page.click('#nxset-schedule');
    await shown(page, '#nxsclist b', 'No entries yet', 'the empty schedule');
    const order = await page.evaluate(() => ['nxscadd', 'nxscon', 'nxsclist'].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top)));
    assert(order[0] < order[2] && order[1] < order[2], 'Add an entry and the switch at the top, the entries under them: ' + order);
    await page.click('#nxscadd');
    await page.waitForSelector('#nxscsheet:not([hidden])');
    const head = await page.evaluate(() => {
      const s = document.getElementById('nxscsheet').getBoundingClientRect(), c = document.getElementById('nxsccancel').getBoundingClientRect(), v = document.getElementById('nxscsave').getBoundingClientRect();
      return [Math.round(s.top), Math.round(c.top - s.top), Math.round(v.top - c.top), c.left < v.left, Math.round(s.height)];
    });
    assert(head[0] === 0 && head[1] < 30 && head[2] === 0 && head[3] && head[4] === 844, 'the popup fills the panel from the top, Cancel and Save side by side at its top: ' + head);
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxscopts > label')).filter((e) => !e.hidden).map((e) => e.id)), ['nxscfilerow'], 'Play a clip asks for the clip only');
    await page.fill('#nxsctime', '07:30');
    await page.click('#nxscshort [data-s="week"]');
    await page.selectOption('#nxscaction', 'projector_on');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxscopts > label')).filter((e) => !e.hidden).map((e) => e.id)), [], 'Projectors on needs nothing more');
    near(await page.evaluate(gaps, ['label[for="nxscaction"]', '#nxscopts', 'label[for="nxsclabel"]']), 'Projectors on: the Note right after Action, no room kept');
    await page.click('#nxscsave');
    await page.waitForSelector('#nxscsheet', { state: 'hidden' });
    await says('Added 07:30 Projectors on.');
    let sc = await get('/api/schedule');
    assert.strictEqual(sc.entries.length, 1);
    const E = sc.entries[0];
    assert.deepStrictEqual([E.time, E.days, E.action, sc.enabled], ['07:30', [0, 1, 2, 3, 4], 'projector_on', false]);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxscadd', 'the cursor is back on Add');
    await shown(page, '#nxsclist .nx-row b', '07:30  Projectors on', 'the entry');
    // edit it: a clip, from the menu
    await page.click('#nxscedit-' + E.id);
    await page.waitForSelector('#nxscsheet:not([hidden])');
    assert.strictEqual(await page.textContent('#nxscsheethead'), 'Edit entry');
    assert.strictEqual(await page.inputValue('#nxsctime'), '07:30');
    await page.selectOption('#nxscaction', 'play');
    await page.selectOption('#nxscfile', 'tunnel.mkv');
    await page.click('#nxscsave');
    await says('Saved 07:30 Play tunnel.mkv.');
    sc = await get('/api/schedule');
    assert.deepStrictEqual([sc.entries.length, sc.entries[0].id, sc.entries[0].action, sc.entries[0].file], [1, E.id, 'play', 'tunnel.mkv']);
    // a second one, then Cancel leaves the list as it was
    await page.click('#nxscadd');
    await page.fill('#nxsctime', '23:00');
    await page.selectOption('#nxscaction', 'stop');
    await page.click('#nxscsave');
    await says('Added 23:00 Stop.');
    await page.click('#nxscadd');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#nxscsheet', { state: 'hidden' });
    assert.strictEqual((await get('/api/schedule')).entries.length, 2, 'Escape in the popup adds nothing');
    taken();
    // switching on with entries asks first, in place of Add and the switch
    const topBox = await page.evaluate(() => { const r = document.getElementById('nxsctop').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    const listAt = await at(page, '#nxsclist, #nxscmsg');
    await page.click('#nxsconyes');
    await page.waitForSelector('#nxsconask:not([hidden])');
    const askBox = await page.evaluate(() => { const r = document.getElementById('nxsconask').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    assert.deepStrictEqual(askBox, topBox, 'the question stands in the room of Add and the switch');
    assert.deepStrictEqual(await at(page, '#nxsclist, #nxscmsg'), listAt, 'the question moves nothing');
    assert.strictEqual(await page.textContent('#nxsconaskwhat'), 'Switch the schedule on?');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxsconaskkeep', 'the cursor is on Not yet');
    await page.keyboard.press('Escape');
    await shown(page, '#nxscmsg', 'The schedule stays off.', 'Escape keeps');
    assert.strictEqual((await get('/api/schedule')).enabled, false);
    await page.click('#nxsconyes');
    await pause(600);
    await page.click('#nxsconaskyes');
    await shown(page, '#nxscmsg', 'The schedule is on.', 'switched on');
    assert.strictEqual((await get('/api/schedule')).enabled, true);
    assert.strictEqual(await page.getAttribute('#nxsconyes', 'aria-pressed'), 'true');
    await page.click('#nxsconno');
    await shown(page, '#nxscmsg', 'The schedule is off. The entries are kept.', 'switched off');
    assert.deepStrictEqual(taken().map((x) => [x[1].enabled, x[1].entries.length]), [[true, 2], [false, 2]], 'the flag goes with the entries');
    // Remove asks in place: a double tap keeps, the guard, the timeout
    const rowsAt = () => at(page, '#nxsclist > *');
    const listFirst = await rowsAt();
    await page.dblclick('#nxscdel-' + E.id);
    await shown(page, '#nxscmsg', 'Nothing was removed.', 'a double tap keeps');
    assert.strictEqual((await get('/api/schedule')).entries.length, 2);
    await until(async () => (await page.textContent('#nxscmsg')) === '' || await page.textContent('#nxscmsg'), 'what Keep said goes after a while', 8000);
    // (Remove and the confirming Remove pressed in one go, inside the page: the second press comes well inside the half second)
    const t0 = Date.now();
    const guarded = await page.evaluate((id) => {
      document.getElementById('nxscdel-' + id).click();
      const yes = document.getElementById('nxask-sc-' + id);
      if (!yes) return 'no question';
      yes.click();
      return !!document.getElementById('nxask-sc-' + id);
    }, E.id);
    assert.strictEqual(guarded, true, 'the confirming Remove takes no tap at first');
    assert.deepStrictEqual(await rowsAt(), listFirst, 'the question stands in the row: nothing moves');
    assert.strictEqual(await page.textContent('#nxsclist .nx-ask b'), 'Remove 07:30 Play tunnel.mkv?');
    assert.deepStrictEqual(taken(), [], 'nothing was sent');
    await shown(page, '#nxscmsg', 'Nothing was removed.', 'no answer is a no', 40000);
    const took = Date.now() - t0;
    assert(took >= 19500 && took < 35000, 'the question waits 20 seconds: ' + took);
    assert.strictEqual((await get('/api/schedule')).entries.length, 2);
    await page.click('#nxscdel-' + E.id);
    await page.waitForSelector('#nxask-sc-' + E.id);
    await pause(600);
    await page.click('#nxask-sc-' + E.id);
    await shown(page, '#nxscmsg', 'Removed 07:30 Play tunnel.mkv.', 'removed');
    sc = await get('/api/schedule');
    assert.deepStrictEqual(sc.entries.map((x) => x.time), ['23:00']);
    assert.deepStrictEqual(taken().map((x) => x[1].entries.map((y) => y.time)), [['23:00']], 'one request, the list without the entry');
    // the node's time and its zone, the zone from a menu
    assert.match(await page.textContent('#nxscnow'), /^Node time \d\d:\d\d · /);
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxsczone').tagName), 'SELECT');
    // both say the node's own time, never this device's (its zone is far from the node's)
    {
      const near = (await nodeNow()).map((x) => x[1]);
      const top = (await page.textContent('#nxscnow')).slice(10, 15), clock = await page.textContent('#nxscclock');
      assert(near.includes(top), 'the time at the top is the node\'s: ' + top + ' not one of ' + near);
      assert(near.includes(clock.slice(10)), 'Node time is the node\'s: ' + clock + ' not one of ' + near);
    }
    // a read of the node that comes while an entry is being edited leaves the edit as it is
    await page.click('#nxscedit-' + sc.entries[0].id);
    await page.waitForSelector('#nxscsheet:not([hidden])');
    await page.fill('#nxsctime', '22:15');
    await page.selectOption('#nxscaction', 'blackout');
    await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/schedule' && r.request().method() === 'GET', { timeout: 10000 });
    await pause(300);
    assert.deepStrictEqual([await page.inputValue('#nxsctime'), await page.inputValue('#nxscaction')], ['22:15', 'blackout'], 'a read during an edit keeps it');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#nxscsheet', { state: 'hidden' });
    assert.deepStrictEqual(taken(), [], 'nothing was sent');
    // an entry's own clip and loop, while the clips are not read yet: kept through a change, and saved as they were
    {
      const kept = (await get('/api/schedule')).entries;
      const P0 = { time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], action: 'play', file: 'tunnel.mkv', loop: false, label: '' };
      assert.strictEqual((await post('/api/schedule', { enabled: false, entries: kept.concat([P0]) })).status, 200);
      const id = (await get('/api/schedule')).entries.filter((x) => x.time === '08:00')[0].id;
      const h = await heldPage('/api/media'), hs = [];
      track(h.pg, hs);
      try {
        await h.pg.goto(base + '/next.html#setup');
        await ready(h.pg);
        await h.pg.click('#nxset-schedule');
        await h.pg.waitForSelector('#nxscedit-' + id);
        await h.pg.click('#nxscedit-' + id);
        await h.pg.waitForSelector('#nxscsheet:not([hidden])');
        assert.strictEqual(await h.pg.inputValue('#nxscfile'), 'tunnel.mkv', 'the entry\'s clip is shown before the list');
        await h.pg.fill('#nxsctime', '08:15');
        await h.pg.dispatchEvent('#nxscfile', 'change');
        assert.strictEqual(await h.pg.inputValue('#nxscfile'), 'tunnel.mkv', 'a change keeps it');
        h.release();
        await until(async () => (await h.pg.$$('#nxscfile option')).length > 1 || 'no list', 'the clips come');
        assert.strictEqual(await h.pg.inputValue('#nxscfile'), 'tunnel.mkv', 'the list keeps it');
        await h.pg.click('#nxscsave');
        await says('Saved 08:15 Play tunnel.mkv.', 10000, h.pg);
        const e = (await get('/api/schedule')).entries.filter((x) => x.id === id)[0];
        assert.deepStrictEqual([e.time, e.file, e.loop], ['08:15', 'tunnel.mkv', false], 'the clip and its loop are as they were');
        assert.deepStrictEqual(hs.map((x) => x[0]), ['/api/schedule']);
      } finally { await h.done(); }
      assert.strictEqual((await post('/api/schedule', { enabled: false, entries: kept })).status, 200);
    }
    // the feature switched off on the node, with saved entries that are on: the Owner's On asks first, and Not yet
    // leaves the schedule off; before the node has said which features are on, the node's own sentence is not shown
    await expecting(['409'], async () => {
      const kept = (await get('/api/schedule')).entries;
      assert(kept.length > 0);
      assert.strictEqual((await post('/api/schedule', { enabled: true, entries: kept })).status, 200);
      assert.strictEqual((await post('/api/modules/scheduler', { enabled: false })).status, 200);
      {
        const h = await heldPage('/api/modules');
        try {
          await h.pg.goto(base + '/next.html#setup');
          await ready(h.pg);
          await h.pg.click('#nxset-schedule');
          await until(async () => (await h.pg.evaluate(() => performance.getEntriesByType('resource').filter((x) => /\/api\/schedule$/.test(x.name)).length)) > 0 || 'not read', 'the schedule is read');
          await pause(300);
          assert.strictEqual(await h.pg.textContent('#nxscmsg'), 'Reading the schedule...', 'the node\'s words are not shown before the features are read');
          h.release();
          await shown(h.pg, '#nxscmsg', 'The schedule is off on this node. Press On to switch it on.', 'the page\'s own words');
        } finally { await h.done(); }
      }
      await page.click('#nxsetback');
      await page.click('#nxset-schedule');
      await shown(page, '#nxscmsg', 'The schedule is off on this node. Press On to switch it on.', 'the feature is off');
      taken();
      await page.click('#nxsconyes');
      await page.waitForSelector('#nxsconask:not([hidden])');
      assert.strictEqual(await page.textContent('#nxsconaskwhat'), 'Switch the schedule on?');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxsconaskkeep', 'the cursor is on Not yet');
      assert.strictEqual((await get('/api/modules')).modules.some((m) => m.id === 'scheduler' && m.enabled), true, 'the feature is on');
      assert.strictEqual((await get('/api/schedule')).enabled, false, 'the saved entries are held off while it is asked');
      await page.click('#nxsconaskkeep');
      await shown(page, '#nxscmsg', 'The schedule stays off.', 'Not yet');
      assert.strictEqual((await get('/api/schedule')).enabled, false, 'Not yet leaves the schedule off');
      assert.deepStrictEqual(taken().map((x) => [x[0], x[1].enabled, (x[1].entries || []).length]), [['/api/modules/scheduler', true, 0], ['/api/schedule', false, kept.length]]);
    });
    await page.click('#nxsetback');

    // -- Updates (the node's answers faked: the harness has no update to give and no root helper) --
    const upFake = (route) => route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      version: '9.0.0', usb: [{ drive: 'STICK', version: '9.1.0', signed: true }], inbox: [{ version: '9.2.0', signed: false }], last: null, read_only_root: false, read_only_message: '',
      rollback: { previous: { version: '8.9.0', date: 1765000000 }, current: { version: '9.0.0', date: 1766000000 }, refusal: '' }, kept: { state: 'active' } }) })
      : route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok": true}' });
    await page.route('**/api/system/update', upFake);
    await page.route('**/api/system/update/rollback', upFake);
    await page.route('**/api/system/update/upload*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok": true}' }));
    await page.click('#nxset-updates');
    await shown(page, '#nxupver', 'Version 9.0.0 is installed. An update is waiting.', 'the version');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxuplist .nx-row b')).map((b) => b.textContent)), ['Version 9.1.0', 'Version 9.2.0']);
    assert.strictEqual(await page.textContent('#nxuplist .nx-row:nth-child(2) i'), 'Its .sig file is missing. Upload that file too.');
    assert.strictEqual(await page.textContent('#nxuplist .nx-row:nth-child(1) i'), 'On the USB stick STICK', 'the update stick, in the classic panel\'s word');
    // read once on opening (the node looks through its USB sticks for it), not every few seconds
    {
      const r0 = readsOf('/api/system/update');
      await pause(7000);
      assert.strictEqual(readsOf('/api/system/update') - r0, 0, 'Updates is not read again within 7 s');
    }
    await page.dblclick('#nxupinstall-usb0');
    await shown(page, '#nxupmsg', 'Nothing was installed.', 'a double tap keeps');
    await page.click('#nxupinstall-usb0');
    await page.waitForSelector('#nxask-up-usb-9\\.1\\.0');
    await pause(600);
    await page.click('#nxask-up-usb-9\\.1\\.0');
    await shown(page, '#nxupmsg', 'Update to 9.1.0 started.', 'Install');
    await page.click('#nxupgoback');
    await page.waitForSelector('#nxask-up-back');
    assert.strictEqual(await page.textContent('#nxupback .nx-ask b'), 'Go back to version 8.9.0 from 9.0.0?');
    await pause(600);
    await page.click('#nxask-up-back');
    await shown(page, '#nxupmsg', 'Going back to 8.9.0. The node restarts; this page comes back by itself.', 'Go back');
    await page.setInputFiles('#nxupfile', [{ name: 'nxlx-9.3.0.tar.gz.sig', mimeType: 'application/octet-stream', buffer: Buffer.from('sig') },
      { name: 'nxlx-9.3.0.tar.gz', mimeType: 'application/octet-stream', buffer: Buffer.from('bundle') }]);
    await shown(page, '#nxupmsg', 'nxlx-9.3.0.tar.gz.sig uploaded.', 'Upload, the bundle first');
    const ups = taken();
    assert.deepStrictEqual(ups.slice(0, 2), [['/api/system/update', { source: 'usb', version: '9.1.0', confirm: 'update' }], ['/api/system/update/rollback', { version: '8.9.0', confirm: 'rollback' }]]);
    assert.deepStrictEqual(ups.slice(2).map((x) => x[0]), ['/api/system/update/upload', '/api/system/update/upload']);
    await page.unroute('**/api/system/update');
    await page.unroute('**/api/system/update/rollback');
    await page.unroute('**/api/system/update/upload*');
    await page.click('#nxsetback');

    // -- System (restart and power faked: the harness has no root helper) --
    const sysFake = async (route) => {
      if (route.request().method() !== 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok": true}' });
      const real = await route.fetch();
      const d = await real.json();
      d.system_actions = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    };
    await page.route('**/api/system', sysFake);
    for (const p of ['**/api/system/reboot', '**/api/system/poweroff', '**/api/player/restart']) await page.route(p, sysFake);
    await page.click('#nxset-system');
    await until(async () => (await page.$$('#nxsyabout .nx-row')).length > 3 || 'not read', 'This node');
    const facts = await page.evaluate(() => Array.from(document.querySelectorAll('#nxsyabout .nx-fk')).map((x) => x.textContent));
    assert(['Version', 'Board', 'Player', 'System'].every((k) => facts.includes(k)), 'what the node says of itself: ' + facts);
    await until(async () => (await page.$$('#nxsyhealth .nx-row')).length > 2 || 'not read', 'Health');
    assert.strictEqual(await page.isVisible('#nxsyout'), false, 'an Owner has no Log out here, as in the classic panel');
    // the Clock is the node's own time in its zone, not this device's
    {
      const near = (await nodeNow()).map((x) => x[0] + ' ' + x[1]);
      const clock = await page.evaluate(() => { const r = Array.from(document.querySelectorAll('#nxsyabout .nx-row')).filter((x) => x.querySelector('.nx-fk').textContent === 'Clock')[0]; return r ? r.querySelector('.nx-fv').textContent : ''; });
      assert(near.some((x) => clock.startsWith(x)), 'the Clock is the node\'s: ' + clock + ' not one of ' + near);
    }
    // read on opening, then now and then: not every few seconds (the health is the panel's own read, every 10 s)
    {
      const s0 = readsOf('/api/system'), h0 = readsOf('/api/health');
      await pause(7000);
      assert.strictEqual(readsOf('/api/system') - s0, 0, 'System is not read again within 7 s');
      assert(readsOf('/api/health') - h0 <= 1, 'the health is read at most once in 7 s: ' + (readsOf('/api/health') - h0));
    }
    const powAt = await at(page, '#nxsypower > *, #nxsydevice, #nxsyabout');
    await page.click('#nxsyoff');
    await page.waitForSelector('#nxask-sy-off');
    assert.deepStrictEqual(await at(page, '#nxsypower > *, #nxsydevice, #nxsyabout'), powAt, 'the question moves nothing');
    const keepAt = await page.evaluate(() => { const k = document.querySelector('[data-keep="sy-off"]').getBoundingClientRect(); return [Math.round(k.right), Math.round(k.top + k.height / 2)]; });
    assert.strictEqual(await page.textContent('[data-keep="sy-off"]'), 'Keep on');
    await page.keyboard.press('Escape');
    await shown(page, '#nxsymsg', 'The node stays on.', 'Escape keeps');
    const offAt = await page.evaluate(() => { const k = document.getElementById('nxsyoff').getBoundingClientRect(); return [Math.round(k.right), Math.round(k.top + k.height / 2)]; });
    assert.deepStrictEqual(keepAt, offAt, 'Keep stands where Power off was');
    await page.click('#nxsyreboot');
    await pause(600);
    await page.click('#nxask-sy-reboot');
    await shown(page, '#nxsymsg', 'Restarting. Open the panel again in about a minute.', 'Restart the node');
    await page.click('#nxsyplayer');
    await pause(600);
    await page.click('#nxask-sy-player');
    await shown(page, '#nxsymsg', 'The player is restarting. It is back in a few seconds.', 'Restart the player');
    await page.click('#nxsyoff');
    await page.waitForSelector('#nxask-sy-off');
    await pause(600);
    await page.click('#nxask-sy-off');
    await shown(page, '#nxsymsg', 'Powering off. Wait for the light to stop blinking before unplugging.', 'Power off');
    assert.deepStrictEqual(taken(), [['/api/system/reboot', { confirm: 'reboot' }], ['/api/player/restart', {}], ['/api/system/poweroff', { confirm: 'poweroff' }]]);
    // a question left open: leaving the page, or Setup, ends it and sends nothing
    for (const leave of ['#nxsetback', '#nxtab-play']) {
      await page.click('#nxsyreboot');
      await page.waitForSelector('#nxask-sy-reboot');
      await pause(600);
      await page.click(leave);
      if (leave === '#nxtab-play') await page.click('#nxtab-setup');
      if (!(await page.isVisible('#nxpg-system'))) await page.click('#nxset-system');
      await page.waitForSelector('#nxpg-system:not([hidden])');
      assert.strictEqual(await page.$('#nxask-sy-reboot'), null, 'leaving with ' + leave + ' ends the question');
    }
    await pause(600);
    assert.deepStrictEqual(taken(), [], 'a question that was left sends nothing');
    for (const p of ['**/api/system', '**/api/system/reboot', '**/api/system/poweroff', '**/api/player/restart']) await page.unroute(p);

    // -- the widths: nothing wider than the window, the targets, the lists beside the page from 760 --
    for (const w of [390, 820, 1440]) {
      await page.setViewportSize({ width: w, height: 900 });
      await pause(200);
      for (const p of ['startup', 'schedule', 'updates', 'system']) {
        if (w === 390) { if (await page.isVisible('#nxsetback')) await page.click('#nxsetback'); }
        await page.click('#nxset-' + p);
        await page.waitForSelector('#nxpg-' + p + ':not([hidden])');
        await pause(100);
        assert.deepStrictEqual(await page.evaluate(sizes), [], p + ' at ' + w);
        const side = await page.evaluate(() => { const l = document.getElementById('nxsetlist').getBoundingClientRect(), g = document.getElementById('nxsetpage').getBoundingClientRect(); return [l.width > 0, l.width > 0 && Math.round(l.right) <= Math.round(g.left), document.getElementById('nxsetback').getClientRects().length > 0]; });
        assert.deepStrictEqual(side, w >= 760 ? [true, true, false] : [false, false, true], 'the lists and the page at ' + w + ': ' + side);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    if (await page.isVisible('#nxsetback')) await page.click('#nxsetback');

    // -- remote support as the Owner (the node's answer faked): what the node refuses through the tunnel stays in
    // place, greyed, and says why, with no question first; a restart and an update are allowed --
    {
      const rp = await ctx.newPage(), rs = [];
      require('./routes').patchUnroute(rp);
      watch(rp, 'remote Owner');
      track(rp, rs);
      await rp.route('**/api/status', async (route) => {
        const d = await (await route.fetch()).json();
        if (d.device) d.device.remote = true;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
      });
      await rp.route('**/api/system', sysFake);
      await rp.route('**/api/system/update', upFake);
      try {
        await rp.goto(base + '/next.html#setup');
        await ready(rp);
        await until(async () => (await rp.getAttribute('#nxset-access', 'aria-disabled')) === 'true' || 'not greyed', 'Users and access is not through remote support');
        await rp.click('#nxset-access', { force: true });
        await says('Not through remote support.', 5000, rp);
        assert.strictEqual(new URL(rp.url()).pathname, '/next.html', 'the row did not open');
        await rp.click('#nxset-system');
        await until(async () => (await rp.textContent('#nxsypower [data-key="sy-off"]')).includes('Not through remote support: nobody could switch the node on again.') || await rp.textContent('#nxsypower [data-key="sy-off"]'), 'Power off says why');
        assert.deepStrictEqual([await rp.getAttribute('#nxsyoff', 'aria-disabled'), await rp.getAttribute('#nxsyshow', 'aria-disabled')], ['true', 'true']);
        assert.notStrictEqual(await rp.getAttribute('#nxsyreboot', 'aria-disabled'), 'true', 'a restart is allowed: it ends the session');
        await rp.click('#nxsyoff', { force: true });
        await says('Not through remote support: nobody could switch the node on again.', 5000, rp);
        assert.strictEqual(await rp.$('#nxask-sy-off'), null, 'no question first');
        await rp.click('#nxsyshow', { force: true });
        await says('Not through remote support: the address is a way in.', 5000, rp);
        await rp.click('#nxsetback');
        await rp.click('#nxset-updates');
        await rp.waitForSelector('#nxupgoback');
        assert.strictEqual(await rp.getAttribute('#nxupgoback', 'aria-disabled'), 'true');
        assert.notStrictEqual(await rp.getAttribute('#nxupinstall-usb0', 'aria-disabled'), 'true', 'an update may be installed through remote support');
        await rp.click('#nxupgoback', { force: true });
        await says('Not through remote support: going back puts old settings back.', 5000, rp);
        assert.strictEqual(await rp.$('#nxask-up-back'), null, 'no question first');
        assert.deepStrictEqual(rs, [], 'nothing was sent');
      } finally {
        for (const p of ['**/api/status', '**/api/system', '**/api/system/update']) await rp.unroute(p);
        await rp.close().catch(() => {});
      }
    }

    // -- roles: an Operator, a Guest, a watching device --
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
    const rowState = (pg) => pg.evaluate(() => Array.from(document.querySelectorAll('#nxbasics > button')).map((r) => [r.id.replace('nxset-', ''), r.getAttribute('aria-disabled')]));
    {
      const { c, pg } = await pairOf('live', 'setup operator');
      const osent = [];
      track(pg, osent);
      try {
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        // (Projectors and Presets: their features are off on this node, which an Operator does not switch on; the network is the Owner's)
        await until(async () => JSON.stringify(await rowState(pg)) === JSON.stringify([['projectors', 'true'], ['presets', 'true'], ['schedule', 'false'], ['access', 'false'], ['startup', 'false'], ['network', 'true'], ['updates', 'true'], ['system', 'false']]) || await rowState(pg), 'an Operator: no Updates');
        await pg.click('#nxset-updates', { force: true });   // (aria-disabled: it takes the tap, to say why)
        await says('Updates are installed by the owner.', 5000, pg);
        assert.strictEqual(await pg.isVisible('#nxpg-updates'), false);
        await pg.click('#nxset-system');
        await pg.waitForSelector('#nxpg-system:not([hidden])');
        assert.strictEqual(await pg.getAttribute('#nxsyreboot', 'aria-disabled'), 'true');
        await pg.click('#nxsyreboot', { force: true });   // (aria-disabled: it takes the tap, to say why)
        await says('The owner restarts and powers off the node.', 5000, pg);
        assert.strictEqual(await pg.isVisible('#nxask-sy-reboot'), false, 'no question for what the node refuses this role');
        assert.notStrictEqual(await pg.getAttribute('#nxsyplayer', 'aria-disabled'), 'true', 'an Operator restarts the player');
        assert.strictEqual(await pg.isVisible('#nxsyout'), true, 'an Operator logs out here');
        await pg.click('#nxsyout');
        await pg.waitForSelector('#nxask-sy-out');
        await pg.click('[data-keep="sy-out"]');
        await shown(pg, '#nxsymsg', 'You are still signed in.', 'Stay keeps');
        await pg.click('#nxsetback');
        await pg.click('#nxset-startup');
        await pg.waitForSelector('#nxpg-startup:not([hidden])');
        await until(async () => !(await pg.isDisabled('#nxstmode')) || 'disabled', 'an Operator sets Startup');
        // a refusal at the page's line goes on time, also while nothing else draws the page (the status and the health held)
        await pg.click('#nxsetback');
        await pg.click('#nxset-system');
        await until(async () => (await pg.$$('#nxsyabout .nx-row')).length > 3 || 'not read', 'System for the Operator');
        {
          let open = null;
          const gate = new Promise((r) => { open = r; });
          const hold = async (route) => { await gate; await route.fallback(); };
          await pg.route('**/api/status', hold);
          await pg.route('**/api/health', hold);
          try {
            await pause(1500);                    // (the status read on its way is held, so no other comes)
            await pg.click('#nxsyreboot', { force: true });
            await shown(pg, '#nxsymsg', 'The owner restarts and powers off the node.', 'the refusal at the line');
            const t1 = Date.now();
            await until(async () => (await pg.textContent('#nxsymsg')) === '' || await pg.textContent('#nxsymsg'), 'the refusal goes on time', 9000);
            assert(Date.now() - t1 < 7500, 'the refusal goes after about 5 s: ' + (Date.now() - t1));
          } finally {
            open();
            await pg.unroute('**/api/status');
            await pg.unroute('**/api/health');
          }
        }
        // the node's clock and zone are the Owner's: greyed, and a press says why
        await pg.route('**/api/system', async (route) => {
          const d = await (await route.fetch()).json();
          d.clock = Object.assign({}, d.clock, { clock_from_network: false });
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
        });
        await pg.click('#nxsetback');
        await pg.click('#nxset-schedule');
        await pg.waitForSelector('#nxscsetclock:not([hidden])');
        assert.deepStrictEqual([await pg.getAttribute('#nxscsetclock', 'aria-disabled'), await pg.getAttribute('#nxsczone', 'aria-disabled')], ['true', 'true']);
        await pg.click('#nxscsetclock', { force: true });
        await says('The owner sets the node clock.', 5000, pg);
        await pg.click('#nxsczone', { force: true });
        await says('The owner sets the time zone.', 5000, pg);
        await pg.unroute('**/api/system');
        await pg.click('#nxsetback');
        // the feature switched on by the Owner while the Operator looks: a tap on the greyed row reads it again
        await expecting(['409'], async () => {
          assert.strictEqual((await post('/api/modules/scheduler', { enabled: false })).status, 200);
          await pg.goto('about:blank');      // (a new document: the same address would only move in the page)
          await pg.goto(base + '/next.html#setup');
          await ready(pg);
          await until(async () => (await pg.getAttribute('#nxset-schedule', 'aria-disabled')) === 'true' || 'not greyed', 'the schedule is off: its row is greyed');
          assert.strictEqual((await post('/api/modules/scheduler', { enabled: true })).status, 200);
          await pg.click('#nxset-schedule', { force: true });
          await says('The schedule is off on this node. The owner can switch it on.', 5000, pg);
          await until(async () => (await pg.getAttribute('#nxset-schedule', 'aria-disabled')) === 'false' || 'still greyed', 'the row follows the node', 5000);
          await pg.click('#nxset-schedule');
          await pg.waitForSelector('#nxpg-schedule:not([hidden])');
        });
        assert.deepStrictEqual(osent, [], 'the Operator sent nothing');
        // remote support as an Operator (the node's answer faked): held to what a presenter had, so no player restart
        {
          const pp = await c.newPage(), ps = [];
          require('./routes').patchUnroute(pp);
          watch(pp, 'support as an Operator');
          track(pp, ps);
          await pp.route('**/api/status', async (route) => {
            const d = await (await route.fetch()).json();
            if (d.device) d.device.remote = true;
            d.reach = 'presenter';
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
          });
          try {
            await pp.goto(base + '/next.html#setup');
            await ready(pp);
            await pp.click('#nxset-system');
            await until(async () => (await pp.getAttribute('#nxsyplayer', 'aria-disabled')) === 'true' || 'not greyed', 'Restart the player is greyed');
            await pp.click('#nxsyplayer', { force: true });
            await says('Not through remote support as an Operator.', 5000, pp);
            assert.strictEqual(await pp.$('#nxask-sy-player'), null, 'no question first');
            assert.deepStrictEqual(ps, [], 'nothing was sent');
          } finally { await pp.unroute('**/api/status'); await pp.close().catch(() => {}); }
        }
      } finally { await c.close().catch(() => {}); }
    }
    {
      const { c, pg } = await pairOf('view', 'setup guest');
      const gsent = [];
      track(pg, gsent);
      try {
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await until(async () => JSON.stringify(await rowState(pg)) === JSON.stringify([['projectors', 'true'], ['presets', 'true'], ['schedule', 'true'], ['access', 'true'], ['startup', 'true'], ['network', 'true'], ['updates', 'true'], ['system', 'false']]) || await rowState(pg), 'a Guest: System only');
        await pg.click('#nxset-startup', { force: true });
        assert.match(await status(pg), /^Ask an operator: startup is set by staff\.$/);
        // a row this role does not open stays in place, greyed, and says why, a Basics row and an Advanced one alike
        assert.deepStrictEqual([await pg.getAttribute('#nxset-network', 'aria-disabled'), await pg.getAttribute('#nxset-output', 'aria-disabled')], ['true', 'true']);
        await pg.click('#nxset-output', { force: true });
        await says('Ask an operator: the picture and the output are set by staff.', 5000, pg);
        await pg.click('#nxset-network', { force: true });
        await says('The owner sets the network.', 5000, pg);
        await pause(500);
        assert.strictEqual(new URL(pg.url()).pathname, '/next.html', 'the row did not open the classic Setup index');
        await pg.click('#nxset-system');
        await pg.waitForSelector('#nxpg-system:not([hidden])');
        await pg.click('#nxsyplayer', { force: true });   // (aria-disabled: it takes the tap, to say why)
        await says('Staff restart the player.', 5000, pg);
        // the room locked for a show: the Guest watches, and is told so
        assert.strictEqual((await post('/api/guests', { locked: true })).status, 200);
        await pg.click('#nxsetback');
        await until(async () => { await pg.click('#nxset-schedule', { force: true }); return (await status(pg)) === 'The room is locked for a show: you can watch.' || await status(pg); }, 'a watching device is told it watches', 8000);
        assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
        assert.deepStrictEqual(gsent, [], 'the Guest sent nothing');
      } finally { await c.close().catch(() => {}); }
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Setup breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Setup printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Setup: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    await quiet(post('/api/guests', { locked: before.locked }));
    if (before.schedule && Array.isArray(before.schedule.entries)) await quiet(post('/api/schedule', { enabled: before.schedule.enabled, entries: before.schedule.entries }));
    if (before.autostart) {
      const a = before.autostart, b = { mode: a.mode, loop: a.loop, delay: a.delay, shuffle: !!a.shuffle };
      if (a.mode === 'file') b.file = a.file;
      if (a.mode === 'preset') b.preset = a.preset;
      if (a.mode === 'pad') b.pad = a.pad;
      if (a.mode === 'slideshow') b.seconds = a.seconds;
      await quiet(post('/api/autostart', b));
    }
    if (!before.scheduler) await quiet(post('/api/modules/scheduler', { enabled: false }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel Setup, Basics: OK');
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
