// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, the four Basics pages that had opened the classic panel (D163, mctl/web/next.html):
// Projectors, Presets, Users and access and Network, the phone's back key, and the way back from a classic visit,
// against the real node of tests/ui/harness.py (its fake PJLink projectors and its fake network helper).
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner; o.ports: the harness's fake projectors
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-basics-2.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: the four rows open pages here. Each page has its Add or New at the top; a popup fills the panel from
// the top with Cancel and Save (or Close) there; what the node knows is chosen from a menu (inputs, groups, clips,
// pads, scanned networks, roles); a choice shows only its own options, directly under it with no room kept for the
// others (D182), Off clears the rest, and nothing else moves when a
// state changes (bounding boxes). Every question that undoes something or could cut the panel off is asked in place:
// the confirming button first, Keep where the pressed button was, no tap for half a second, Escape keeps, 20 seconds
// is a no. An Operator has the controls and not the Owner's set-up, greyed in place and saying why; remote support is
// refused what the node refuses it. The PIN is shown for 12 seconds only. A network change waits for its
// confirmation, read every second meanwhile, and goes back on Go back now. The back key closes the popup on top, then
// the page, and the panel stays; a Classic row still opens the classic page, which then has one way back. The lines
// that were cut at 360 px are whole. What it adds it removes, and the modules and the lock are put back.
'use strict';

const assert = require('assert');
const { gaps, near } = require('./gaps');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
function boxes(sel) {                      // where each part is, in the window
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map((e) => {
    const r = e.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  });
}
function cut(sel) {                        // the elements whose text does not fit
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)).map((e) => e.id || e.textContent);
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies, ports } = o;
  assert(Array.isArray(ports) && ports.length >= 5, 'the harness has its fake projectors');
  const problems = [];
  let allow = null;
  // (what a page prints is kept up to a point: a page that floods its console fails, and says what it printed)
  let printed = 0;
  const watch = (pg, who) => {
    pg.on('console', (m) => {
      if (++printed === 500) problems.push(who + ' floods its console: ' + m.type() + ' ' + m.text());
      if (printed >= 500) return;
      if (['error', 'warning'].includes(m.type()) && !(allow && allow.test(m.text()))) problems.push(who + ': ' + m.text());
    });
    pg.on('pageerror', (e) => { if (problems.length < 200) problems.push(who + ' pageerror: ' + e.message); });
  };
  const expecting = async (codes, step) => {
    allow = new RegExp('the server responded with a status of (' + codes.join('|') + ') \\(');
    try { return await step(); } finally { await pause(300); allow = null; }
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  watch(page, 'Setup');
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const status = (pg) => (pg || page).textContent('#nxstatus');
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
  const says = (text, ms, pg) => until(async () => (await status(pg)) === text || await status(pg), 'the status line should say ' + JSON.stringify(text), ms || 10000);
  const shown = (pg, sel, want, what, ms) => until(async () => { const t = await pg.textContent(sel).catch(() => null); return t === want || t; }, what + ': ' + sel + ' should say ' + JSON.stringify(want), ms);
  const ready = (pg) => until(async () => await pg.evaluate(() => window.mctlNext === true && !!document.getElementById('nxnowstate').textContent) || 'not ready', 'the page starts', 10000);
  const sent = [];
  const track = (pg, into) => pg.on('request', (q) => {
    if (q.method() === 'POST' && /\/api\/(projector|projectors|room|access|devices|pin|guests|network)(\/|$)/.test(new URL(q.url()).pathname)) {
      into.push([new URL(q.url()).pathname, (() => { try { return q.postDataJSON(); } catch (e) { return null; } })()]);
    }
  });
  track(page, sent);
  const taken = () => sent.splice(0);
  const at = (pg, sel) => pg.evaluate(boxes, sel);
  const open = async (pg, p) => {
    if (await pg.isVisible('#nxsetback')) await pg.click('#nxsetback');
    await pg.click('#nxset-' + p);
    await pg.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  // a question in place: the confirming button takes no tap at first (pressed and confirmed in one go, in the page),
  // Keep stands where the pressed button was, and nothing is sent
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

  const mods = (await get('/api/modules')).modules;
  const was = (id) => mods.some((m) => m.id === id && m.enabled);
  const before = { projector: was('projector'), room: was('room'), network: was('network'), scheduler: was('scheduler'), locked: (await get('/api/status')).guest_controls.locked === true };
  const devices = [];
  let netTried = false;
  try {
    for (const m of ['projector', 'room', 'network', 'scheduler']) if (!before[m]) assert.strictEqual((await post('/api/modules/' + m, { enabled: true })).status, 200, m + ' on');
    if (before.locked) assert.strictEqual((await post('/api/guests', { locked: false })).status, 200);
    assert.strictEqual((await post('/api/projectors', { add: { name: 'Main', host: '127.0.0.1', port: ports[0], password: 'secret1' } })).status, 200, 'a projector to work with');
    const main = (await get('/api/projectors')).projectors.filter((p) => p.name === 'Main')[0];
    assert(main, 'the projector is there');

    await page.goto(base + '/next.html#setup');
    await ready(page);

    // -- the rows: the four open pages here, in their places; the note is on the list only --
    const rows = await page.evaluate(() => ['projectors', 'presets', 'access', 'network'].map((p) => { const r = document.getElementById('nxset-' + p); return [r.tagName, r.getAttribute('data-page'), r.querySelector('.nx-chev').textContent, r.getAttribute('href')]; }));
    assert.deepStrictEqual(rows, [['BUTTON', 'projectors', 'Open', null], ['BUTTON', 'presets', 'Open', null], ['BUTTON', 'access', 'Open', null], ['BUTTON', 'network', 'Open', null]]);
    assert.strictEqual(await page.isVisible('#nxsetnote'), true, 'the note is on the list');
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxsetlist').contains(document.getElementById('nxsetnote'))), true);

    // -- an Owner has no role line under a page's title: nothing is withheld --
    for (const p of ['projectors', 'presets', 'access', 'network', 'startup', 'schedule', 'updates', 'system']) {
      await open(page, p);
      assert.deepStrictEqual([await page.textContent('#nxpgrole'), await page.isVisible('#nxpgrole')], ['', false], p + ': no role line for an Owner');
      assert.strictEqual(await page.isVisible('#nxsetnote'), false, p + ': the note is on the list only');
    }

    // -- Projectors: Add at the top, the form popup, the controls popup and its questions --
    await open(page, 'projectors');
    await until(async () => (await page.textContent('#nxpjlist')).includes('Main') || await page.textContent('#nxpjlist'), 'the projector is listed');
    {
      const first = await page.evaluate(() => { const pg = document.getElementById('nxpg-projectors'), kids = Array.from(pg.querySelectorAll('button, select, input')).filter((e) => e.getClientRects().length); return kids[0].id; });
      assert.strictEqual(first, 'nxpjadd', 'Add a projector is at the top of its page');
    }
    await page.click('#nxpjadd');
    await page.waitForSelector('#nxpjform:not([hidden])');
    {
      const top = await page.evaluate(() => { const y = (id) => Math.round(document.getElementById(id).getBoundingClientRect().top); return [y('nxpjcancel'), y('nxpjsave'), y('nxpjname'), y('nxpjform')]; });
      assert(top[0] === top[1] && top[0] < top[2], 'Cancel and Save side by side at the top: ' + top);
      assert(top[3] <= 1, 'the popup fills the panel from the top: ' + top[3]);
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxpjproto').tagName), 'SELECT', 'the control is chosen from a menu');
      assert.strictEqual(await page.isVisible('#nxpjpwrow'), false, 'a new projector has no stored password to keep: its row is out of the layout');
      near(await page.evaluate(gaps, ['label[for="nxpjpw"]', '#nxpjpwrow', 'label[for="nxpjproto"]']), 'Control right after Password, no room kept (D182)');
    }
    await page.fill('#nxpjname', 'Side');
    await page.fill('#nxpjhost', '127.0.0.1');
    await page.fill('#nxpjport', String(ports[4]));
    await page.selectOption('#nxpjproto', 'epson');
    await page.click('#nxpjtest');
    await until(async () => /^No PJLink answer|^PJLink answers/.test(await page.textContent('#nxpjfound')) || await page.textContent('#nxpjfound'), 'Test says what answered', 20000);
    // (the Control chosen stays; what the node suggests is offered beside it)
    assert.strictEqual(await page.inputValue('#nxpjproto'), 'epson', 'Test keeps the Control chosen');
    assert.match(await page.textContent('#nxpjfound'), /Best: PJLink[^.]*\. To use it, choose it under Control\.$/, 'the suggestion is offered');
    await page.selectOption('#nxpjproto', 'pjlink');
    await page.click('#nxpjsave');
    await page.waitForSelector('#nxpjform', { state: 'hidden' });
    await shown(page, '#nxpjmsg', 'Added. The node is asking it who it is.', 'added');
    const side = (await get('/api/projectors')).projectors.filter((p) => p.name === 'Side')[0];
    assert(side && side.port === ports[4], 'the projector is added at the port typed');
    taken();
    // the controls of Main: Close at the top; a press changes the words and moves nothing
    const mainAt = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpjlist .nx-row b')).map((b) => b.textContent).indexOf('Main'));
    await page.click('#nxpjopen-' + mainAt);
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await until(async () => (await page.textContent('#nxpjpower')) === 'Switch off' || await page.textContent('#nxpjpower'), 'Main is on: Switch off', 20000);
    const ctlBoxes = await at(page, '#nxpjctl .nx-scroll > *, #nxpjctlrows > *, #nxpjset > *');
    await page.click('#nxpjmute');
    await until(async () => (await page.textContent('#nxpjmute')) === 'Unmute' || await page.textContent('#nxpjmute'), 'muted', 20000);
    assert.deepStrictEqual(await at(page, '#nxpjctl .nx-scroll > *, #nxpjctlrows > *, #nxpjset > *'), ctlBoxes, 'a press changes words, not places');
    assert.deepStrictEqual(taken(), [['/api/projector', { id: main.id, action: 'mute' }]]);
    await page.click('#nxpjmute');
    await until(async () => (await page.textContent('#nxpjmute')) === 'Mute' || await page.textContent('#nxpjmute'), 'unmuted', 20000);
    taken();
    // the input, from the projector's own list
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxpjinput').tagName), 'SELECT', 'the input is chosen from a menu');
    // Switch off asks in place
    const pk = 'pjc-' + main.id + '-power';
    await guarded(page, 'nxpjpower', pk);
    assert.strictEqual(await page.textContent('#nxpjctlrows .nx-ask b'), 'Switch Main off?');
    await page.keyboard.press('Escape');
    await shown(page, '#nxpjctlmsg', 'Main stays on.', 'Escape keeps');
    assert.strictEqual(await page.isVisible('#nxpjctl'), true, 'Escape ends the question first, and the popup stays');
    // Remove asks in place, and Keep keeps
    await guarded(page, 'nxpjremove', 'pjc-' + main.id + '-remove');
    await page.click('[data-keep="pjc-' + main.id + '-remove"]');
    await shown(page, '#nxpjctlmsg', 'Main is kept.', 'Keep keeps');
    assert.deepStrictEqual(taken(), [], 'no question sent anything');
    // a read of the projectors that changes nothing shown here replaces nothing: the Input menu keeps the cursor (an
    // open menu stays open) and the buttons stay the same buttons (a tap is not lost), though each check of the
    // projector has a new time
    {
      await page.focus('#nxpjinput');
      await page.evaluate(() => { for (const id of ['nxpjinput', 'nxpjpower', 'nxpjmute', 'nxpjcheck']) document.getElementById(id).__kept = id; });
      const reads = [];
      const count = (q) => { if (q.method() === 'GET' && new URL(q.url()).pathname === '/api/projectors') reads.push(Date.now()); };
      page.on('request', count);
      const t0 = (await get('/api/projectors')).projectors.filter((p) => p.id === main.id)[0].status.checked;
      await until(async () => (reads.length >= 2 && (await get('/api/projectors')).projectors.filter((p) => p.id === main.id)[0].status.checked !== t0) || reads.length, 'reads of a projector checked again', 20000);
      await pause(800);
      page.off('request', count);
      assert.deepStrictEqual(await page.evaluate(() => [['nxpjinput', 'nxpjpower', 'nxpjmute', 'nxpjcheck'].map((id) => document.getElementById(id).__kept || null), document.activeElement.id]),
        [['nxpjinput', 'nxpjpower', 'nxpjmute', 'nxpjcheck'], 'nxpjinput'], 'nothing shown changed, so nothing was replaced');
      await page.evaluate(() => document.activeElement.blur());
    }

    // -- the back key: the popup on top, then the page, and the panel stays --
    await page.goBack();
    await page.waitForSelector('#nxpjctl', { state: 'hidden' });
    assert.strictEqual(await page.isVisible('#nxpg-projectors'), true, 'the back key closed the popup, the page stays');
    await page.goBack();
    await until(async () => await page.isVisible('#nxsetlist') || 'the page is still open', 'the back key goes to the Setup list');
    assert.strictEqual(new URL(page.url()).pathname, '/next.html', 'the panel stays');
    assert.strictEqual(new URL(page.url()).hash, '#setup');
    // Back to Setup and the back key agree: one step each
    await page.click('#nxset-projectors');
    await page.click('#nxsetback');
    await page.click('#nxset-presets');
    await page.goBack();
    await until(async () => await page.isVisible('#nxsetlist') || 'still open', 'one step for the page');
    assert.strictEqual(new URL(page.url()).pathname, '/next.html');
    // the steps match what is open, so one Back closes the page: after a reload with a popup open, after two popups
    // closed at once, and after the projector of an open Edit form was removed elsewhere
    const backCloses = async (what) => {
      await pause(300);
      await page.goBack();
      await until(async () => await page.isVisible('#nxsetlist') || 'the page is still open', what + ': one Back closes the page', 5000);
      assert.strictEqual(new URL(page.url()).pathname, '/next.html', what + ': the panel stays');
    };
    await open(page, 'projectors');
    await page.click('#nxpjopen-' + mainAt);
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await page.reload();
    await ready(page);
    await page.waitForSelector('#nxpg-projectors:not([hidden])');
    assert.strictEqual(await page.isVisible('#nxpjctl'), false, 'a reload opens the page, not its popup');
    await backCloses('a reload with a popup open');
    await open(page, 'projectors');
    await until(async () => await page.$('#nxpjopen-' + mainAt) !== null || 'no list', 'the list');
    await page.click('#nxpjopen-' + mainAt);
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await page.click('#nxpjedit');
    await page.waitForSelector('#nxpjform:not([hidden])');
    await page.evaluate(() => { document.getElementById('nxpjctlclose').click(); document.getElementById('nxpjcancel').click(); });
    assert.deepStrictEqual(await page.evaluate(() => ['nxpjctl', 'nxpjform'].map((id) => document.getElementById(id).hidden)), [true, true]);
    await backCloses('two popups closed at once');
    assert.strictEqual((await post('/api/projectors', { add: { name: 'Spare', host: '127.0.0.1', port: ports[3] } })).status, 200);
    const spare = (await get('/api/projectors')).projectors.filter((p) => p.name === 'Spare')[0];
    await open(page, 'projectors');
    await until(async () => (await page.textContent('#nxpjlist')).includes('Spare') || 'not yet', 'Spare is listed');
    await page.click('#nxpjopen-' + await page.evaluate(() => Array.from(document.querySelectorAll('#nxpjlist .nx-row b')).map((b) => b.textContent).indexOf('Spare')));
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await page.click('#nxpjedit');
    await page.waitForSelector('#nxpjform:not([hidden])');
    assert.strictEqual((await post('/api/projectors', { remove: spare.id })).status, 200);
    await page.waitForSelector('#nxpjctl', { state: 'hidden', timeout: 10000 });
    await page.click('#nxpjcancel');
    await backCloses('a projector removed under its Edit form');
    taken();

    // -- Presets: New preset and New group at the top; a group's projectors from the list; Off clears the rest --
    await open(page, 'presets');
    {
      const first = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-presets button')).filter((e) => e.getClientRects().length).slice(0, 2).map((b) => b.id));
      assert.deepStrictEqual(first, ['nxpsadd', 'nxgpadd'], 'New preset and New group at the top');
    }
    await page.click('#nxgpadd');
    await page.waitForSelector('#nxgpform:not([hidden])');
    await page.click('#nxgpsave');
    await shown(page, '#nxgpformmsg', 'Type a name for the group.', 'a group needs a name');
    await page.fill('#nxgpname', 'Wall');
    const mi = await page.evaluate(() => Array.from(document.querySelectorAll('#nxgpmembers .nx-row b')).map((b) => b.textContent).indexOf('Main'));
    await page.click('#nxgpm-' + mi + ' [data-v="in"]');
    await page.click('#nxgpsave');
    await page.waitForSelector('#nxgpform', { state: 'hidden' });
    let room = await get('/api/room');
    const wall = room.groups.filter((g) => g.name === 'Wall')[0];
    assert(wall && wall.projectors.length === 1 && wall.projectors[0] === main.id, 'the group holds the projector chosen');
    taken();
    await page.click('#nxpsadd');
    await page.waitForSelector('#nxpsform:not([hidden])');
    await page.waitForSelector('#nxps-' + wall.id + '-power');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('nxpsname').maxLength, document.getElementById('nxgpname').maxLength]), [room.limits.name, room.limits.name], 'a name as long as the node takes');
    assert.strictEqual(room.limits.name, 32);
    // a read of the room replaces no menu of the form
    {
      await page.focus('#nxps-' + wall.id + '-power');
      await page.evaluate((id) => { for (const k of ['power', 'input']) document.getElementById('nxps-' + id + '-' + k).__kept = k; }, wall.id);
      const reads = [];
      const count = (q) => { if (q.method() === 'GET' && new URL(q.url()).pathname === '/api/room') reads.push(1); };
      page.on('request', count);
      await until(async () => reads.length >= 2 || reads.length, 'two reads of the room', 15000);
      await pause(500);
      page.off('request', count);
      assert.deepStrictEqual(await page.evaluate((id) => [['power', 'input'].map((k) => document.getElementById('nxps-' + id + '-' + k).__kept || null), document.activeElement.id], wall.id),
        [['power', 'input'], 'nxps-' + wall.id + '-power'], 'the menus of the groups are kept');
      await page.evaluate(() => document.activeElement.blur());
    }
    {
      const capsAt = () => at(page, '#nxpsgroups > h3, #nxpsform h3');
      const caps = await capsAt();
      await page.selectOption('#nxps-' + wall.id + '-input', { index: 1 });
      await page.selectOption('#nxps-' + wall.id + '-sound', 'mute');
      await page.selectOption('#nxps-' + wall.id + '-power', 'off');
      assert.deepStrictEqual(await page.evaluate((id) => ['input', 'picture', 'sound'].map((k) => [document.getElementById('nxps-' + id + '-' + k).value, !!document.getElementById('nxps-' + id + '-' + k).getClientRects().length]), wall.id),
        [['', false], ['leave', false], ['leave', false]], 'Switch off clears the source, the picture and the sound, and hides them');
      // (D182: no room is kept for them, so what is under Power moves up to it; nothing above it moves)
      const capsOff = await capsAt();
      const pwTop = (await at(page, 'label[for="nxps-' + wall.id + '-power"]'))[0][1];
      caps.forEach((c, i) => {
        if (c[1] < pwTop) assert.deepStrictEqual(capsOff[i], c, 'a heading above Power does not move');
        else assert(capsOff[i][1] < c[1], 'a heading under it moves up: ' + JSON.stringify([c, capsOff[i]]));
      });
      near(await page.evaluate((id) => {
        const pw = document.getElementById('nxps-' + id + '-power').closest('label'), next = pw.nextElementSibling && pw.nextElementSibling.nextElementSibling;
        return next ? [Math.round(next.getBoundingClientRect().top - pw.getBoundingClientRect().bottom)] : [0];
      }, wall.id), 'Switch off: the next block right after Power');
      await page.selectOption('#nxps-' + wall.id + '-power', 'on');
      near(await page.evaluate((id) => { const pw = document.getElementById('nxps-' + id + '-power').closest('label'), o = pw.nextElementSibling; return [Math.round(o.getBoundingClientRect().top - pw.getBoundingClientRect().bottom)]; }, wall.id),
        'Switch on: the source, the picture and the sound directly under Power');
      assert.deepStrictEqual(await capsAt(), caps, 'and back where they were');
      await page.selectOption('#nxps-' + wall.id + '-power', 'off');
      const flow = ['label[for="nxpsbox"]', '#nxpsboxopts'];
      await page.selectOption('#nxpsbox', 'file');
      near(await page.evaluate(gaps, flow), 'a clip: its options directly under Does');
      assert.deepStrictEqual(await page.evaluate(() => ['nxpsfilerow', 'nxpslooprow', 'nxpspadrow', 'nxpsstreamrow'].map((id) => !document.getElementById(id).hidden)), [true, true, false, false], 'a clip: the clip and its end');
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxpsfile').tagName), 'SELECT', 'the clip is chosen from a menu');
      await page.selectOption('#nxpsbox', 'pad');
      assert.deepStrictEqual(await page.evaluate(() => ['nxpsfilerow', 'nxpslooprow', 'nxpspadrow', 'nxpsstreamrow'].map((id) => !document.getElementById(id).hidden)), [false, false, true, false], 'a pad: the pad');
      await page.selectOption('#nxpsbox', 'leave');
      assert.deepStrictEqual(await page.evaluate(() => ['nxpsfilerow', 'nxpslooprow', 'nxpspadrow', 'nxpsstreamrow'].map((id) => !document.getElementById(id).hidden)), [false, false, false, false], 'Nothing: no options');
      assert.strictEqual(await page.isVisible('#nxpsboxopts'), false, 'Nothing: the options are out of the layout, no room kept');
    }
    await page.fill('#nxpsname', 'Dark');
    await page.click('#nxpssave');
    await page.waitForSelector('#nxpsform', { state: 'hidden' });
    assert.deepStrictEqual(taken(), [['/api/room', { scene: { name: 'Dark', groups: [{ group: wall.id, power: 'off', input: '', picture: 'leave', sound: 'leave' }], box: { action: 'leave' } } }]], 'what the classic panel sends');
    room = await get('/api/room');
    const dark = room.scenes.filter((s) => s.name === 'Dark')[0];
    assert(dark, 'the preset is saved');
    // a preset whose words take two lines on Control, for the lines below
    assert.strictEqual((await post('/api/room', { scene: { name: 'Wall stop', groups: [{ group: wall.id, power: 'on', input: '', picture: 'leave', sound: 'leave' }], box: { action: 'stop' } } })).status, 200);
    // Remove asks in place: a double tap keeps; then it removes
    await until(async () => (await page.textContent('#nxpslist')).includes('Wall stop') || 'not yet', 'the list follows the node');
    const di = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpslist .nx-row b')).map((b) => b.textContent).indexOf('Dark'));
    await guarded(page, 'nxpsremove-' + di, 'ps-' + dark.id);
    await page.keyboard.press('Escape');
    await shown(page, '#nxpsmsg', 'Dark is kept.', 'Escape keeps');
    await page.dblclick('#nxpsremove-' + di);
    await shown(page, '#nxpsmsg', 'Dark is kept.', 'a double tap keeps');
    await page.click('#nxpsremove-' + di);
    await page.waitForSelector('#nxask-ps-' + dark.id);
    await pause(600);
    await page.click('#nxask-ps-' + dark.id);
    await shown(page, '#nxpsmsg', 'Dark is removed.', 'removed');
    assert.deepStrictEqual(taken(), [['/api/room', { remove_scene: dark.id }]]);

    // -- the lines that were cut at 360 px: whole now, or on a second line kept for them --
    await page.setViewportSize({ width: 360, height: 780 });
    await page.click('#nxtab-control');
    await until(async () => (await page.textContent('#nxpresets')).includes('Wall stop') || await page.textContent('#nxpresets'), 'Control has the preset');
    {
      const ws = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#nxpresets .nx-preset')).filter((x) => x.querySelector('b').textContent === 'Wall stop')[0]; return b ? b.id : null; });
      await until(async () => (await page.textContent('#' + ws + ' small')) === 'Wall on · the node stops' || await page.textContent('#' + ws + ' small'), 'the words of the preset');
      assert.deepStrictEqual(await page.evaluate(cut, '#nxpresets .nx-preset small'), [], 'a preset\'s words are not cut short');
      assert.strictEqual(new Set(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpresets .nx-preset')).map((b) => Math.round(b.getBoundingClientRect().height)))).size, 1, 'every tile keeps the same room');
    }
    await page.click('#nxtab-setup');
    await open(page, 'system');
    await until(async () => (await page.textContent('#nxsypower')).includes('Unplug and plug in to start it.') || await page.textContent('#nxsypower'), 'Power off says how it starts again');
    assert.deepStrictEqual(await page.evaluate(cut, '#nxsypower .nx-n i'), [], 'System\'s lines are whole at 360');
    await open(page, 'schedule');
    await until(async () => /^Node time \d\d:\d\d · /.test(await page.textContent('#nxscnow')) || await page.textContent('#nxscnow'), 'the node\'s time');
    assert.deepStrictEqual(await page.evaluate(cut, '#nxscnow, #nxscnext'), [], 'the schedule\'s lines are whole at 360');
    await page.setViewportSize({ width: 390, height: 844 });

    // -- the pad selector: no empty band between its header and its list (the preset of Shaders has no row of its own) --
    // (tests/ui/next-live.js holds the selector; here only the band, at 360)

    // -- Users and access: the codes at the top, each in a slot that keeps its room; the PIN for 12 seconds --
    // (the node slow to answer, as on a loaded runner: the page's first draw, before the read, already holds the room
    // of what the read brings, so nothing moves when it comes)
    await page.route('**/api/access', async (route) => { if (route.request().method() === 'GET') await pause(1500); return route.continue(); });
    try {
      await open(page, 'access');
      await until(async () => (await page.textContent('#nxacmsg')) === 'Reading...' || await page.textContent('#nxacmsg'), 'the page waits for the node');
      const first = await at(page, '#nxaccodes > *, #nxacscreen');
      await until(async () => (await page.textContent('#nxacmsg')) !== 'Reading...' || 'still reading', 'the access is read');
      assert.deepStrictEqual(await at(page, '#nxaccodes > *, #nxacscreen'), first, 'the codes and the room screen hold their room from the first draw');
    } finally { await page.unroute('**/api/access'); }
    // (what the page shows is read: the access and the devices)
    await until(async () => (await page.textContent('#nxaccodes')).includes('Guest code') && !(await page.textContent('#nxacdevices')).includes('Reading...') || 'not yet', 'the codes and the devices are read');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-access button')).filter((e) => e.getClientRects().length).slice(0, 2).map((b) => b.id)), ['nxacnewview', 'nxacnewlive'], 'the codes are made at the top');
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxacmins').tagName), 'SELECT');
    const slots = await at(page, '#nxaccodes > *, #nxacscreen, #nxacdevices');
    await page.click('#nxacnewview');
    await until(async () => /^\d{6}$/.test((await page.textContent('#nxaccodes [data-role="view"] .nx-codev').catch(() => '')) || '') || 'no code', 'the guest code is shown');
    assert.deepStrictEqual(await at(page, '#nxaccodes > *, #nxacscreen, #nxacdevices'), slots, 'a code takes its slot: nothing moves');
    assert.deepStrictEqual(taken(), [['/api/access/code', { role: 'view', minutes: 60, replace: false }]]);
    // a second code asks first, the active one stops working
    await page.click('#nxacnewview');
    await page.waitForSelector('#nxask-ac-new');
    assert.strictEqual(await page.textContent('#nxactop .nx-ask b'), 'Make a new guest code?');
    await page.click('[data-keep="ac-new"]');
    await shown(page, '#nxacmsg', 'The active code stays.', 'Keep keeps');
    await guarded(page, 'nxacend-view', 'ac-code-view');
    await pause(600);
    await page.click('#nxask-ac-code-view');
    await shown(page, '#nxacmsg', 'The code is ended.', 'ended');
    assert.deepStrictEqual(taken(), [['/api/access/cancel', { role: 'view' }]]);
    // the PIN: hidden, shown for 12 seconds, gone again
    assert.strictEqual(await page.textContent('#nxacpin [data-key="ac-pin"] i'), 'Hidden');
    await page.click('#nxacpinshow');
    await until(async () => /^\d{4,8}$/.test(await page.textContent('#nxacpin [data-key="ac-pin"] i')) || await page.textContent('#nxacpin [data-key="ac-pin"] i'), 'the PIN is shown');
    const pinAt = Date.now();
    // New PIN asks; Keep keeps the PIN
    await guarded(page, 'nxacrotate', 'ac-rotate');
    await page.click('[data-keep="ac-rotate"]');
    await until(async () => (await page.textContent('#nxacpin [data-key="ac-pin"] i')) === 'Hidden' || 'still shown', 'the PIN goes after 12 seconds', 16000);
    const pinFor = Date.now() - pinAt;
    assert(pinFor >= 11000 && pinFor < 16000, 'the PIN was shown for 12 seconds: ' + pinFor);
    assert.deepStrictEqual(taken(), [['/api/pin/show', {}]], 'Keep changed no PIN');
    // the guest controls: a switch of two, no typing
    await page.click('#nxacguestseg [data-v="locked"]');
    await until(async () => (await get('/api/status')).guest_controls.locked === true || 'open', 'locked');
    await page.click('#nxacguestseg [data-v="open"]');
    await until(async () => (await get('/api/status')).guest_controls.locked === false || 'locked', 'open again');
    taken();
    // the PIN, a device link and the codes leave the page's rows as soon as the page is left, by the back key or by
    // another tab; a code still valid is shown again when the page is opened again
    {
      const secrets = () => page.evaluate(() => ['nxacpin', 'nxaclink', 'nxaccodes'].map((id) => {
        const b = document.getElementById(id);
        return [b.textContent.trim(), b.getAttribute('data-sig'), b.querySelectorAll('img[src]').length];
      }));
      const none = [['', null, 0], ['', null, 0], ['', null, 0]];
      const showAll = async () => {
        await page.click('#nxacpinshow');
        await until(async () => /^\d{4,8}$/.test(await page.textContent('#nxacpin [data-key="ac-pin"] i')) || 'hidden', 'the PIN is shown');
        await page.click('#nxaclinkmake');
        await page.waitForSelector('#nxask-ac-link');
        await pause(600);
        await page.click('#nxask-ac-link');
        await until(async () => (await page.textContent('#nxaclinkurl')).includes('#token=') || 'no link', 'the link is shown');
        if (!(await page.textContent('#nxaccodes')).match(/\d{6}/)) {
          await page.click('#nxacnewview');
          await until(async () => /^\d{6}$/.test((await page.textContent('#nxaccodes [data-role="view"] .nx-codev').catch(() => '')) || '') || 'no code', 'the guest code is shown');
        }
      };
      await showAll();
      const pin = await page.textContent('#nxacpin [data-key="ac-pin"] i');
      await page.goBack();
      await until(async () => await page.isVisible('#nxsetlist') || 'still open', 'the back key leaves the page');
      assert.deepStrictEqual(await secrets(), none, 'the back key: no PIN, link or code stays in the page left');
      // (the addresses of the pads' pictures are left out: their keys are 32 hexadecimal characters, in which four
      // digits of a PIN can stand by chance, D166)
      assert.strictEqual((await page.content()).replace(/\/api\/media\/thumb\?[^"]*/g, '').includes(pin), false, 'the PIN is nowhere in the panel');
      await open(page, 'access');
      await until(async () => /^\d{6}$/.test((await page.textContent('#nxaccodes [data-role="view"] .nx-codev').catch(() => '')) || '') || 'no code', 'the code still valid is shown again');
      assert.strictEqual(await page.textContent('#nxacpin [data-key="ac-pin"] i'), 'Hidden', 'the PIN is not shown again');
      assert.strictEqual((await page.textContent('#nxaclinkurl')).trim(), '', 'nor the link');
      await showAll();
      await page.click('#nxtab-control');
      assert.deepStrictEqual(await secrets(), none, 'another tab: no PIN, link or code stays in the page left');
      // (ended here behind the page's back: the picture of the code it still shows is gone, 404, until its next read)
      await expecting(['404'], async () => {
        await post('/api/access/cancel', { role: 'view' });
        await page.click('#nxtab-setup');
        await until(async () => !/\d{6}/.test(await page.textContent('#nxaccodes')) || 'still shown', 'the ended code goes');
      });
      taken();
    }

    // -- Network: the action row above the change; a mode shows only its own fields; a change asks first, waits for
    // its confirmation, read every second meanwhile, and Go back now takes it back --
    await open(page, 'network');
    await until(async () => (await page.textContent('#nxnetports')).includes('Cable (eth0)') || await page.textContent('#nxnetports'), 'the connections are read');
    const fieldRows = ['nxnetpickrow', 'nxnetscanrow', 'nxnetssidrow', 'nxnetsecrow', 'nxnetpassrow', 'nxnethiddenrow', 'nxnetbandrow', 'nxnetaddrrow', 'nxnetprefixrow', 'nxnetgwrow', 'nxnetdnsrow'];
    const fields = () => page.evaluate((ids) => ids.filter((id) => !document.getElementById(id).hidden).map((id) => id.replace(/^nxnet|row$/g, '')), fieldRows);
    // (what stands above the mode never moves; under it, a mode's own fields stand directly under it and the rest of
    // the page moves up to them, with no room kept for the others, D182)
    // (in the page, not the window: scrolled to the end, a page that gets shorter is scrolled back by the browser)
    const placesNow = async () => {
      const pgTop = (await at(page, '#nxpg-network'))[0][1];
      return (await at(page, '#nxnettop, #nxnetports, #nxnetifacerow, #nxnetmode')).map((b) => [b[0], b[1] - pgTop, b[2], b[3]]);
    };
    const modeInView = () => page.evaluate(() => { const r = document.getElementById('nxnetmode').getBoundingClientRect(), m = document.getElementById('nxmain').getBoundingClientRect(); return r.top >= m.top && r.bottom <= m.bottom; });
    const flowNow = () => page.evaluate(gaps, ['label[for="nxnetmode"]', '#nxnetopts', 'label[for="nxnetsecs"]', '#nxnetplan', '#nxnetmore']);
    await page.selectOption('#nxnetiface', 'eth0');
    const cable = [];
    for (const [mode, want] of [['dhcp', []], ['static', ['addr', 'prefix', 'gw', 'dns']], ['linklocal', []], ['share', ['addr', 'prefix']]]) {
      await page.selectOption('#nxnetmode', mode);
      assert.deepStrictEqual(await fields(), want, 'a cable, ' + mode + ': only its own fields');
      cable.push(await placesNow());
      near(await flowNow(), 'a cable, ' + mode + ': its fields directly under Mode, then Goes back');
    }
    assert.strictEqual(await page.evaluate(() => document.getElementById('nxnetprefix').tagName), 'SELECT', 'the size is chosen from a menu');
    assert(cable.every((x) => JSON.stringify(x) === JSON.stringify(cable[0])), 'a choice moves nothing on a cable: ' + JSON.stringify(cable));
    await page.selectOption('#nxnetiface', 'wlan0');
    await page.selectOption('#nxnetmode', 'dhcp');
    // (scrolled to the end of the page: Mode and what is above it stay where they are in the page while fields come
    // and go under it)
    await page.evaluate(() => { const m = document.getElementById('nxnetmore'); m.scrollIntoView({ block: 'end' }); });
    const wifi = [await placesNow()];
    assert.deepStrictEqual(await fields(), ['pick', 'scan', 'sec', 'pass', 'hidden'], 'joining a Wi-Fi: the network from a menu, its security and password');
    await page.click('#nxnetscan');
    await until(async () => (await page.evaluate(() => document.getElementById('nxnetpick').options.length)) > 2 || await page.evaluate(() => Array.from(document.getElementById('nxnetpick').options).map((x) => x.text)), 'the networks in reach are in the menu', 20000);
    await page.evaluate(() => { const m = document.getElementById('nxnetmore'); m.scrollIntoView({ block: 'end' }); });
    wifi[0] = await placesNow();
    await page.selectOption('#nxnetpick', '*');
    assert.deepStrictEqual(await fields(), ['pick', 'scan', 'ssid', 'sec', 'pass', 'hidden'], 'another name: typed');
    wifi[0] = await placesNow();
    await page.focus('#nxnetmode');
    await page.selectOption('#nxnetmode', 'static');
    assert.deepStrictEqual(await fields(), ['pick', 'scan', 'ssid', 'sec', 'pass', 'hidden', 'addr', 'prefix', 'gw', 'dns'], 'the most a Wi-Fi has');
    wifi.push(await placesNow());
    await page.selectOption('#nxnetmode', 'dhcp');
    await page.selectOption('#nxnetsec', 'open');
    assert.deepStrictEqual(await fields(), ['pick', 'scan', 'ssid', 'sec', 'hidden'], 'an open network has no password');
    wifi.push(await placesNow());
    await page.selectOption('#nxnetmode', 'hotspot');
    assert.deepStrictEqual(await fields(), ['ssid', 'pass', 'band', 'addr', 'prefix'], 'its own hotspot: a name, a password, a band, an address');
    wifi.push(await placesNow());
    near(await flowNow(), 'its own hotspot: its fields directly under Mode');
    await page.selectOption('#nxnetmode', 'off');
    assert.deepStrictEqual(await fields(), [], 'Wi-Fi off: nothing else');
    wifi.push(await placesNow());
    assert.strictEqual(await modeInView(), true, 'Wi-Fi off, scrolled to the end: Mode stays in view');
    near(await flowNow(), 'Wi-Fi off: Goes back right after Mode, no room kept');
    assert.strictEqual(await page.isVisible('#nxnetopts'), false, 'Wi-Fi off: the fields are out of the layout');
    assert(wifi.every((x) => JSON.stringify(x) === JSON.stringify(wifi[0])), 'Mode and what is above it stay where they are, scrolled to the end: ' + JSON.stringify(wifi));
    // the words are the real terms
    assert.deepStrictEqual(await page.evaluate(() => ['nxnetprefixrow', 'nxnetgwrow', 'nxnetdnsrow'].map((id) => document.querySelector('#' + id + ' > span').textContent)), ['Prefix length', 'Gateway', 'DNS servers']);
    // only what the form shows is sent: a name typed under Another name and then left is not; the question names the
    // connection and the network, and the form is held while it stands
    await page.selectOption('#nxnetmode', 'dhcp');
    await page.selectOption('#nxnetsec', 'wpa-psk');
    await page.selectOption('#nxnetpick', '*');
    await page.fill('#nxnetssid', 'Stale name');
    await page.selectOption('#nxnetpick', '');
    await page.click('#nxnettry');
    await shown(page, '#nxnetmsg', 'Choose a network, or type its name under Another name.', 'a name no longer shown is not sent');
    assert.strictEqual(await page.locator('#nxask-net-try').count(), 0, 'no question for it');
    const scanned = await page.evaluate(() => Array.from(document.getElementById('nxnetpick').options).map((x) => x.value).filter((v) => v.startsWith('n:'))[0]);
    await page.selectOption('#nxnetpick', scanned);
    const formIds = ['nxnetiface', 'nxnetmode', 'nxnetsecs', 'nxnetpick', 'nxnetscan', 'nxnetsec', 'nxnetpass'];
    const held = () => page.evaluate((ids) => ids.map((id) => document.getElementById(id).disabled), formIds);
    const before2 = await placesNow();
    await page.click('#nxnettry');
    await page.waitForSelector('#nxask-net-try');
    assert.strictEqual(await page.textContent('#nxnettop .nx-ask b'), 'Join "' + scanned.slice(2) + '" on Wi-Fi (wlan0)?', 'the question names the network and the connection');
    assert.deepStrictEqual(await held(), formIds.map(() => true), 'the form is held while the question stands');
    assert.deepStrictEqual(await placesNow(), before2, 'holding it moves nothing');
    await page.keyboard.press('Escape');
    await shown(page, '#nxnetmsg', 'The network is unchanged.', 'Escape keeps');
    assert.deepStrictEqual(await held(), formIds.map(() => false), 'and the form is free again');
    assert.deepStrictEqual(taken().filter((x) => x[0] === '/api/network/apply'), [], 'nothing was tried');
    // Try asks in place; Escape keeps
    await page.selectOption('#nxnetiface', 'eth0');
    await page.selectOption('#nxnetmode', 'static');
    await page.fill('#nxnetaddr', '192.168.1.50');
    await guarded(page, 'nxnettry', 'net-try');
    assert.strictEqual(await page.textContent('#nxnettop .nx-ask b'), 'Try Fixed address on Cable (eth0)?');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.getElementById('nxnetmode').options).map((x) => x.text)), ['Automatic (DHCP)', 'Fixed address', 'Link-local (direct cable)', 'DHCP server']);
    await page.keyboard.press('Escape');
    await shown(page, '#nxnetmsg', 'The network is unchanged.', 'Escape keeps');
    assert.deepStrictEqual(taken().filter((x) => x[0] === '/api/network/apply'), [], 'nothing was tried');
    // the commands, nothing changed
    await page.click('#nxnetshow');
    await until(async () => await page.isVisible('#nxnetplan') || 'no plan', 'the commands are shown');
    assert.deepStrictEqual(taken().map((x) => x[0]), ['/api/network/plan']);
    // tried: it waits for its confirmation, read every second
    const topWas = await at(page, '#nxnettop, #nxnetports');
    await page.click('#nxnettry');
    await page.waitForSelector('#nxask-net-try');
    await pause(600);
    await page.click('#nxask-net-try');
    netTried = true;
    await page.waitForSelector('#nxnetconfirm');
    assert.strictEqual(taken().filter((x) => x[0] === '/api/network/apply').length, 1, 'one change tried');
    {
      const n0 = [];
      const count = (q) => { if (q.method() === 'GET' && new URL(q.url()).pathname === '/api/network') n0.push(Date.now()); };
      page.on('request', count);
      await pause(3500);
      page.off('request', count);
      assert(n0.length >= 3, 'a change that waits is read every second: ' + n0.length + ' reads in 3.5 s');
      assert.deepStrictEqual(await at(page, '#nxnettop, #nxnetports'), topWas, 'the waiting change stands in the action row: nothing moves');
    }
    // the count goes on from the last deadline the node said while the reads fail, and Confirm stays the same button
    {
      await page.evaluate(() => { document.getElementById('nxnetconfirm').__kept = 1; });
      await page.route('**/api/network', (route) => (route.request().method() === 'GET'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'busy' }) }) : route.continue()));
      try {
        await expecting(['503'], async () => {
          const left = async () => +((/Goes back in (\d+) s/.exec(await page.textContent('#nxnettop')) || [])[1]);
          await pause(1300);
          const a = await left();
          await pause(3500);
          const b = await left();
          assert(a - b >= 2, 'the count goes on while the reads fail: ' + a + ' s, then ' + b + ' s');
        });
      } finally { await page.unroute('**/api/network'); }
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxnetconfirm').__kept), 1, 'the count changes the words, not the button');
    }
    await page.click('#nxnetrevert');
    await until(async () => !(await get('/api/network')).pending || 'still waiting', 'Go back now takes it back', 20000);
    netTried = false;
    await until(async () => await page.isVisible('#nxnettry') || 'not yet', 'the action row is Try again');

    // -- remote support as the Owner (faked): All off and the picture are refused in place, the confirmation too --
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
      try {
        await rp.goto(base + '/next.html#setup');
        await ready(rp);
        await open(rp, 'projectors');
        await until(async () => (await rp.getAttribute('#nxpjalloff', 'aria-disabled')) === 'true' || 'not greyed', 'All off is greyed through remote support');
        await rp.click('#nxpjalloff', { force: true });
        await says('Not through remote support: someone in the room switches a projector off.', 5000, rp);
        assert.strictEqual(await rp.locator('#nxask-pj-all').count(), 0, 'no question first');
        assert.deepStrictEqual(rs, [], 'nothing was sent');
      } finally {
        await rp.unroute('**/api/status');
        await rp.close().catch(() => {});
      }
    }

    // -- an Operator: the controls, not the Owner's set-up, greyed in place and saying why --
    {
      const invite = await post('/api/devices/invite', { name: 'setup 2 operator', role: 'live' });
      assert.strictEqual(invite.status, 200);
      devices.push(invite.data.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await c.addCookies([{ name: 'mctl_token', value: invite.data.token, url: base }]);
      const pg = await c.newPage();
      require('./routes').patchUnroute(pg);
      watch(pg, 'operator');
      const os = [];
      track(pg, os);
      try {
        // a tap before the node has said who this is (its first answer slow, as on a loaded runner): it is not refused
        // as watch-only, the page opens when the answer comes
        let late = true;
        await pg.route(/\/api\/status(\?|$)/, async (route) => { if (late) { late = false; await pause(1500); } return route.continue(); });
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await pg.click('#nxset-projectors');
        await pg.waitForSelector('#nxpg-projectors:not([hidden])', { timeout: 10000 });
        await pg.unroute(/\/api\/status(\?|$)/);
        await until(async () => (await pg.getAttribute('#nxset-network', 'aria-disabled')) === 'true' || 'not greyed', 'the network is the Owner\'s');
        await open(pg, 'projectors');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: the controls. The owner adds and sets up projectors.', 'a role line, as something is withheld');
        await until(async () => (await pg.getAttribute('#nxpjadd', 'aria-disabled')) === 'true' || 'not greyed', 'Add is greyed');
        await pg.click('#nxpjadd', { force: true });
        await says('The owner adds and sets up projectors.', 5000, pg);
        assert.strictEqual(await pg.isVisible('#nxpjform'), false, 'no form opens');
        await until(async () => await pg.$('#nxpjopen-0') !== null || 'no list', 'the list');
        await pg.click('#nxpjopen-0');
        await pg.waitForSelector('#nxpjctl:not([hidden])');
        assert.deepStrictEqual(await pg.evaluate(() => ['nxpjpower', 'nxpjtestone', 'nxpjedit', 'nxpjremove'].map((id) => document.getElementById(id).getAttribute('aria-disabled') === 'true')), [false, true, true, true], 'the controls, not the set-up');
        await pg.click('#nxpjremove', { force: true });
        await says('The owner adds and sets up projectors.', 5000, pg);
        assert.strictEqual(await pg.locator('.nx-ask:visible').count(), 0, 'no question for what this role may not do');
        await pg.click('#nxpjctlclose');
        await open(pg, 'access');
        await until(async () => (await pg.getAttribute('#nxacpinshow', 'aria-disabled')) === 'true' || 'not greyed', 'the PIN is the Owner\'s');
        await pg.click('#nxacpinshow', { force: true });
        await says('The owner does this.', 5000, pg);
        assert.strictEqual(await pg.getAttribute('#nxacnewlive', 'aria-disabled'), 'true');
        await pg.click('#nxacnewlive', { force: true });
        await says('The owner makes operator codes.', 5000, pg);
        assert.deepStrictEqual(await pg.evaluate(() => Array.from(document.querySelectorAll('#nxaclinkrole option')).map((x) => x.value)), ['view'], 'an Operator makes guest links only');
        assert.deepStrictEqual(os, [], 'no refused control sent anything');
      } finally { await c.close().catch(() => {}); }
    }

    // -- 20 seconds with no answer is a no (one question, timed) --
    await open(page, 'projectors');
    await page.click('#nxpjopen-' + mainAt);
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await until(async () => (await page.textContent('#nxpjpower')) === 'Switch off' || await page.textContent('#nxpjpower'), 'Main is on', 20000);
    {
      const t0 = Date.now();
      await page.click('#nxpjpower');
      await page.waitForSelector('#nxask-' + pk);
      await shown(page, '#nxpjctlmsg', 'Main stays on.', 'no answer is a no', 40000);
      const took = Date.now() - t0;
      assert(took >= 19500 && took < 35000, 'the question waits 20 seconds: ' + took);
      assert.deepStrictEqual(taken().filter((x) => x[1] && x[1].action === 'off'), [], 'nothing was switched off');
    }
    // leaving the page ends the question
    await page.click('#nxpjpower');
    await page.waitForSelector('#nxask-' + pk);
    await page.goBack();
    await page.waitForSelector('#nxpjctl', { state: 'hidden' });
    assert.strictEqual(await page.locator('.nx-ask:visible').count(), 0, 'closing the popup ends its question');
    await page.goBack();
    await until(async () => await page.isVisible('#nxsetlist') || 'still open', 'the list');

    // -- a Classic row opens the classic page, which then has one way back; a normal classic session has none --
    await open(page, 'projectors');
    await expecting(['503'], async () => {
      await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
      await Promise.all([page.waitForURL((u) => new URL(u).pathname === '/'), page.click('#nxpjmore')]);
      await page.waitForSelector('#visitbar');
      assert.strictEqual(await page.textContent('#visitbar span'), 'Opened from the new panel.');
      assert.strictEqual(await page.getAttribute('#visitback', 'href'), '/next.html#setup');
      await Promise.all([page.waitForURL((u) => new URL(u).pathname === '/next.html'), page.click('#visitback')]);
      await ready(page);
      assert.strictEqual(new URL(page.url()).hash, '#setup', 'back on Setup');
      // (a step back, not a new one: the back key from here does not return to the classic page)
      await page.waitForSelector('#nxpg-projectors:not([hidden])');
      await page.goBack();
      await until(async () => (new URL(page.url()).pathname === '/next.html' && await page.isVisible('#nxsetlist')) || page.url(), 'the visit left no step behind', 10000);
      await page.goto(base + '/#classic');
      await page.waitForSelector('#wsp');
      await pause(800);
      assert.strictEqual(await page.locator('#visitbar').count(), 0, 'a classic session opened any other way has no such line');
      await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
    });

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Setup breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Setup printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel, Setup 2: ' + e.message + ' | the page: ' + JSON.stringify(seen) + (problems.length ? ' | problems: ' + problems.slice(0, 5).join('; ') : '');
    throw e;
  } finally {
    // put back what was changed, whatever happened (each by itself: one that fails does not stop the others)
    const quiet = (p) => p.catch(() => {});
    if (netTried) await quiet(post('/api/network/revert', {}));
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    await quiet(post('/api/access/cancel', { all: true }));
    const room = await get('/api/room').catch(() => null);
    if (room) {
      for (const s of room.scenes || []) if (['Dark', 'Wall stop'].includes(s.name)) await quiet(post('/api/room', { remove_scene: s.id }));
      for (const g of room.groups || []) if (g.name === 'Wall') await quiet(post('/api/room', { remove_group: g.id }));
    }
    const pj = await get('/api/projectors').catch(() => null);
    if (pj) for (const p of pj.projectors || []) if (['Main', 'Side', 'Spare'].includes(p.name)) await quiet(post('/api/projectors', { remove: p.id }));
    const devs = await get('/api/devices').catch(() => null);
    if (devs) for (const d of devs.devices || []) if (d.name === 'Guest link') await quiet(post('/api/devices/revoke', { id: d.id }));
    await quiet(post('/api/guests', { locked: before.locked }));
    for (const m of ['room', 'network', 'projector', 'scheduler']) if (!before[m]) await quiet(post('/api/modules/' + m, { enabled: false }));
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup 2 test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports });
      console.log('new panel Setup, Projectors, Presets, Users and access, Network: OK');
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
