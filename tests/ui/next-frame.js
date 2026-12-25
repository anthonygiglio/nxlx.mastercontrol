// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's frame (D155, mctl/web/next.html): the switch between the two panels, the four tabs, the node
// button and its Nodes list, the status line and the transport strip, against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (the checks open pages of their own with them, so the caller's page is not moved)
//
// tests/ui/panel.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-frame.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: a browser that chose the classic panel gets it; its Setup opens the new panel and the choice is this
// browser's (localStorage "mctl.panel"); the new panel's Setup leads back and keeps the classic panel (the default
// itself is held by tests/ui/next-default.js, D177); four tabs in the order Play, Library, Control, Setup, Play first; the node button says
// the node and OK or CHECK as the node's health says, and opens the Nodes list over the whole panel from the top;
// another node is a link to its https address only when its address passes the checks; Stop and Blackout need a
// hold and say so on a tap; Pause is Play while paused; the fade button follows the node; a device that only
// watches can press nothing on the strip; no press moves the page; nothing is wider than the panel at 320, 390, 820
// and 1440; a device that is not paired gets the Connect screen; a node that cannot be reached is said, the
// node button drops its word, and the line is cleared when the node is back; a refusal of the first status is
// said; Pause says what the node did, not what the button showed; a hold that the browser cancels does nothing;
// a question for the new page that never ends opens the classic panel; and none of it breaks the page's policy.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
// Where the frame's bars are, to see that nothing moved.
function places() {
  const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  return { place: box('nxplace'), status: box('nxstatus'), main: box('nxmain'), foot: box('nxfoot'), strip: box('nxstrip'), tabs: box('nxtabs'), scrollY: window.scrollY };
}
// Anything shown that reaches past the panel's right or left edge, and whether the page itself is wider.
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
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // The device that is not paired (401), the node without the new page (404) and the refusal (409) are provoked below;
  // 503 is what the classic panel is answered about a player that has not started yet, when this file runs alone.
  // 500 is the first status refused on purpose; a request cut on purpose prints ERR_FAILED.
  const expected = /status of (401|404|409|500|503)|net::ERR_FAILED/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  // (the new panel puts its open tab in the address, and the classic one takes #classic out: only the path says which page it is)
  const onNext = (u) => u.pathname === '/next.html', onClassic = (u) => u.pathname === '/';
  watch(page, 'the new panel');
  const status = () => page.textContent('#nxstatus');
  const says = (text, ms) => page.waitForFunction((t) => document.getElementById('nxstatus').textContent === t, text, { timeout: ms || 8000 })
    .catch(async () => { throw new Error('the status line should say ' + JSON.stringify(text) + ', it says ' + JSON.stringify(await status())); });
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const sent = [], fonts = [];
  page.on('request', (q) => { if (/\.woff2?(\?|$)/.test(q.url())) fonts.push(q.url()); });
  page.on('request', (q) => { if (q.method() === 'POST' && /\/api\/(control|fade|blackout)$/.test(q.url())) sent.push([new URL(q.url()).pathname, q.postDataJSON()]); });
  // a press of the mouse that lasts: down, wait, up, on the middle of the control
  const press = async (sel, ms) => {
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await pause(ms);
    await page.mouse.up();
  };
  try {
    // -- a browser that chose the classic panel gets it; its Setup has the switch --
    await page.goto(base + '/#classic');
    await page.waitForSelector('#wstp');
    assert.strictEqual(new URL(page.url()).pathname, '/', 'a browser that chose the classic panel gets it');
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('mctl.panel')), 'classic');
    await page.click('#tab-setup');
    await page.waitForSelector('#newpanel');
    assert.strictEqual(await page.textContent('#newpanel'), 'New panel');
    await Promise.all([page.waitForURL(onNext), page.click('#newpanel')]);
    await page.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent === 'Ready.', null, { timeout: 8000 });
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('mctl.panel')), 'next', 'the choice is kept in this browser');

    // -- the frame: four tabs in order, Play first --
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('#nxtabs [role=tab]')).map((b) => [b.textContent, b.getAttribute('aria-selected')]));
    assert.deepStrictEqual(tabs, [['Play', 'true'], ['Library', 'false'], ['Control', 'false'], ['Setup', 'false']]);
    assert.strictEqual(await page.textContent('#nxname'), 'Play');
    assert.strictEqual(await page.getAttribute('#nx', 'data-area'), 'play');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxstrip button')).map((b) => b.querySelector('.nx-l').textContent)),
      ['Stop', await page.textContent('#nxpausel'), 'Fade out', 'Blackout'], 'the strip: Stop, Pause or Play, Fade out, Blackout');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('nxname')).fontFamily.split(',')[0].replace(/"/g, '')), 'Archivo');
    assert.deepStrictEqual(fonts.filter((u) => !u.startsWith(base + '/fonts/')), [], 'a font comes from the node or not at all');
    assert(fonts.some((u) => /\/fonts\/archivo-latin\.[0-9a-f]+\.woff2$/.test(u)), 'the type is the one the node serves: ' + JSON.stringify(fonts));
    // the page as served carries the look in use, as the classic page does
    const html = await (await ctx.request.get(base + '/next.html')).text();
    const classicHtml = await (await ctx.request.get(base + '/')).text();
    assert.strictEqual(/<html lang="en"[^>]*>/.exec(html)[0], /<html lang="en"[^>]*>/.exec(classicHtml)[0], 'both pages carry the same look');
    const first = await page.evaluate(places);
    assert.strictEqual(first.status[3], 33, 'the status line is one line: ' + JSON.stringify(first.status));
    assert.strictEqual(first.foot[1] + first.foot[3], 844, 'the foot is at the foot of the window: ' + JSON.stringify(first.foot));
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'nothing is wider than a phone of 390');

    // -- the node's address now opens the new panel in this browser, and only in this browser --
    await page.goto(base + '/');
    await page.waitForURL(onNext);
    await page.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent === 'Ready.', null, { timeout: 8000 });
    {
      const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await other.addCookies(cookies);
      await other.addInitScript(() => { try { localStorage.setItem('mctl.panel', 'classic'); } catch (e) { /* none */ } });
      const pg = await other.newPage();
      watch(pg, 'another browser');
      await pg.goto(base + '/');
      await pg.waitForSelector('#wstp');
      assert.strictEqual(new URL(pg.url()).pathname, '/', 'another browser of the same device that chose the classic panel still gets it');
      await other.close();
    }

    // -- the tabs switch the screen, and nothing else moves --
    for (const [tab, name, line] of [['library', 'Library', null], ['control', 'Control', null], ['setup', 'Setup', /^A row marked Classic opens that page in the classic panel\.$/], ['play', 'Play', null]]) {
      await page.click('#nxtab-' + tab);
      assert.strictEqual(await page.textContent('#nxname'), name);
      assert.strictEqual(await page.getAttribute('#nx', 'data-area'), tab);
      assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('.nx-screen')).filter((s) => !s.hidden).map((s) => s.id)), ['nx-' + tab], 'one screen is shown');
      assert.strictEqual(await page.getAttribute('#nxtab-' + tab, 'aria-selected'), 'true');
      // (Play, the Library and Control are built: tests/ui/next-live.js, next-library.js and next-control.js hold them.
      // A screen that is not built yet says so and has the way back)
      if (line) assert(line.test(await page.textContent('#nxsetnote')), name + ' says what is coming, on its list: ' + await page.textContent('#nxsetnote'));
      else if (tab === 'library') assert.strictEqual(await page.isVisible('#nxlibkinds') && await page.isVisible('#nxliblist'), true, 'the Library has its kinds and its list');
      else if (tab === 'control') assert.strictEqual(await page.isVisible('#nxneedslist') && await page.isVisible('#nxpresets') && await page.isVisible('#nxprojs'), true, 'Control has what needs attention, the presets and the projectors');
      else assert.strictEqual(await page.isVisible('#nxnow') && await page.isVisible('#nxpads'), true, 'Play has the Now panel and the pads');
      assert.strictEqual(await page.locator('#nx-' + tab + ' a[data-classic]').count(), line ? 1 : 0, name + ' has the way back to the classic panel while it is not built');
      assert.deepStrictEqual(await page.evaluate(places), first, 'opening ' + name + ' moves no bar');
      assert.strictEqual(new URL(page.url()).hash, '#' + tab);
    }
    await page.focus('#nxtab-play');
    await page.keyboard.press('ArrowRight');
    assert.strictEqual(await page.textContent('#nxname'), 'Library', 'the arrow keys move along the tabs');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxtab-library');
    await page.keyboard.press('Home');
    assert.strictEqual(await page.textContent('#nxname'), 'Play');
    // a reload comes back on the tab that was open
    await page.click('#nxtab-control');
    await page.reload();
    await page.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent === 'Ready.', null, { timeout: 8000 });
    assert.strictEqual(await page.textContent('#nxname'), 'Control');
    await page.click('#nxtab-play');

    // -- the node button: the node and its health, and the Nodes list over the whole panel --
    await page.waitForFunction(() => / · (OK|CHECK)$/.test(document.getElementById('nxnode').textContent), null, { timeout: 15000 })
      .catch(async () => { throw new Error('the node button says the node and OK or CHECK: ' + JSON.stringify(await page.textContent('#nxnode'))); });
    const st = await get('/api/status'), health = await get('/api/health');
    const nodeName = String(st.system.name || '').replace(/^nxlx-/i, '') || st.system.board;
    const word = health.overall === 'ok' && st.player.running !== false ? 'OK' : 'CHECK';
    await page.waitForFunction((t) => document.getElementById('nxnode').textContent === t, nodeName + ' · ' + word, { timeout: 15000 })
      .catch(async () => { throw new Error('the node button should say ' + nodeName + ' and ' + word + ' (health ' + health.overall + '): ' + JSON.stringify(await page.textContent('#nxnode'))); });
    // a node whose health is not ok says CHECK, and the list says why in the node's own words
    const unwell = (route) => route.fulfill({ json: Object.assign({}, health, { overall: 'warn', temperature: { state: 'warn', celsius: 81, text: 'The node is hot: 81 C.' } }) });
    const others = (route) => route.fulfill({ json: { self: { id: 'a'.repeat(32), name: 'node-01', tier: 'standard', version: '1' }, discovery: { on: true, state: 'on' }, scanning: false,
      handover: { may: false, why: 'this panel is open over plain http', carried: false },
      nodes: [{ id: 'b'.repeat(32), name: 'node-02', address: '192.168.0.170', port: 443, https: true, tier: 'standard', version: '1' },
        { id: 'c'.repeat(32), name: 'node-03', address: '192.168.0.171', port: 8443, https: true, tier: 'full', version: '1' },
        { id: 'd'.repeat(32), name: 'node-04', address: '192.168.0.172', port: 80, https: false, tier: 'lean', version: '1' },
        { id: 'e'.repeat(32), name: 'far <b>away</b>', address: '8.8.8.8', port: 443, https: true, tier: 'full', version: '1' }] } });
    await page.route('**/api/health', unwell);
    await page.route('**/api/nodes', others);
    assert.strictEqual(await page.isHidden('#nxnodes'), true);
    await page.click('#nxnode');
    await page.waitForSelector('#nxnodes:not([hidden])');
    assert.strictEqual(await page.getAttribute('#nxnode', 'aria-expanded'), 'true');
    assert.deepStrictEqual(await page.evaluate(() => { const r = document.getElementById('nxnodes').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }), [0, 0, 390, 844], 'the Nodes list fills the panel from the top');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxnodesclose', 'the cursor is in the list');
    await page.waitForFunction(() => /CHECK$/.test(document.getElementById('nxnode').textContent) && /The node is hot: 81 C\./.test(document.getElementById('nxnodehere').textContent), null, { timeout: 8000 })
      .catch(async () => { throw new Error('a node that is not well says CHECK and why: ' + JSON.stringify([await page.textContent('#nxnode'), await page.textContent('#nxnodeshere')])); });
    const here = await page.textContent('#nxnodehere');
    assert(here.includes(nodeName) && /Connected/.test(here) && /Check/.test(here), 'this node is in the list, marked as the one connected: ' + here);
    await page.waitForSelector('#nxnodeslist a.nx-row');
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxnodeslist .nx-row')).map((r) => [r.tagName, r.getAttribute('href'), r.getAttribute('target'), r.getAttribute('rel'), r.querySelector('b').textContent, r.querySelectorAll('*').length > 0 && !r.querySelector('b b')]));
    assert.deepStrictEqual(rows, [
      ['DIV', null, null, null, 'far <b>away</b>', true],
      ['A', 'https://192.168.0.170/', '_blank', 'noopener noreferrer', 'node-02', true],
      ['A', 'https://192.168.0.171:8443/', '_blank', 'noopener noreferrer', 'node-03', true],
      ['DIV', null, null, null, 'node-04', true]], 'a node opens as a link in a new tab only at an https address of this network; a name is text');
    assert(/not one of this network/.test(await page.textContent('#nxnodeslist')) && /No secure connection yet/.test(await page.textContent('#nxnodeslist')), 'a node that is not opened says why');
    assert.strictEqual(await page.locator('#nxnodes :text("All nodes")').count() + await page.locator('#nxnodes :text("Groups")').count() + await page.locator('#nxnodes :text("New group")').count(), 0, 'no groups and no All nodes');
    assert.deepStrictEqual(await page.evaluate(tooWide), [], 'the Nodes list is not wider than the panel');
    // Tab stays in the list; Escape closes it and gives the cursor back to the button
    for (let i = 0; i < 8; i++) { await page.keyboard.press('Tab'); assert.strictEqual(await page.evaluate(() => document.getElementById('nxnodes').contains(document.activeElement)), true, 'Tab stays in the Nodes list'); }
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.isHidden('#nxnodes'), true);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxnode');
    assert.strictEqual(await page.getAttribute('#nxnode', 'aria-expanded'), 'false');
    await page.click('#nxnode');
    await page.waitForSelector('#nxnodes:not([hidden])');
    await page.click('#nxnodesclose');
    assert.strictEqual(await page.isHidden('#nxnodes'), true, 'Close closes the list');
    await page.unroute('**/api/health', unwell);
    await page.unroute('**/api/nodes', others);
    assert.deepStrictEqual(await page.evaluate(places), first, 'the Nodes list moved no bar');

    // -- the strip. Something plays first --
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);
    assert.strictEqual(await post('/api/blackout', { on: false }), 200);
    await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Pause' && !document.getElementById('nxpause').disabled, null, { timeout: 10000 })
      .catch(async () => { throw new Error('with a clip playing the button says Pause: ' + JSON.stringify(await page.textContent('#nxpause'))); });
    sent.length = 0;
    // Stop needs a hold: a tap says so and sends nothing
    await page.click('#nxstop');
    await says('Hold Stop to stop.');
    await pause(700);
    assert.deepStrictEqual(sent, [], 'a tap on Stop sends nothing');
    assert.strictEqual((await get('/api/status')).player.loaded, true, 'the clip still plays after a tap on Stop');
    await press('#nxstop', 250);
    await pause(500);
    assert.deepStrictEqual(sent, [], 'a short hold of Stop sends nothing');
    // Pause is Play while paused
    await page.click('#nxpause');
    await says('Paused.');
    await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Play', null, { timeout: 5000 });
    assert.strictEqual((await get('/api/status')).player.paused, true, 'the node paused');
    await page.click('#nxpause');
    await says('Playing.');
    await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Pause', null, { timeout: 5000 });
    assert.deepStrictEqual(sent.splice(0), [['/api/control', { action: 'pause' }], ['/api/control', { action: 'pause' }]]);
    // a refusal of the node is said in the status line, as a sentence, and moves nothing
    const refuse = (route) => route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: 'the player is restarting' } }) : route.continue();
    await page.route('**/api/control', refuse);
    await page.click('#nxpause');
    await says('The player is restarting');
    assert.strictEqual(await page.getAttribute('#nxstatus', 'class'), 'nx-status nx-err nx-laid');      // (an answer to a press: read whole for 8 s; the node's state below is not laid over)
    await page.unroute('**/api/control', refuse);
    assert.deepStrictEqual(await page.evaluate(places), first, 'a refusal moved no bar');
    {
      // Pause says what the node did. Another device pauses while this page still shows Pause (its status held at the
      // old answer): the press plays again, and the line says Playing, not Paused.
      const old = await get('/api/status');
      assert.strictEqual(old.player.paused, false, 'the clip plays before the other device pauses');
      const held = (route) => route.fulfill({ json: old });
      await page.route('**/api/status', held);
      assert.strictEqual(await post('/api/control', { action: 'pause', value: true }), 200);
      assert.strictEqual((await get('/api/status')).player.paused, true, 'another device paused the node');
      assert.strictEqual(await page.textContent('#nxpausel'), 'Pause', 'this page has not heard of it');
      await page.click('#nxpause');
      await says('Playing.');
      assert.strictEqual(await page.textContent('#nxpausel'), 'Pause');
      assert.strictEqual((await get('/api/status')).player.paused, false, 'the press played again');
      await page.unroute('**/api/status', held);
      await page.click('#nxpause');
      await says('Paused.');
      await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Play', null, { timeout: 5000 });
      await page.click('#nxpause');
      await says('Playing.');
      await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Pause', null, { timeout: 5000 });
    }
    {
      // The node cannot be reached: the line says so, the node button drops OK or CHECK, a press says there is no
      // connection, and when the node is back the line is cleared and the word returns.
      const before = await page.textContent('#nxnode');
      assert(/ \u00b7 (OK|CHECK)$/.test(before), 'the node button has its word before the connection is lost: ' + before);
      const cut = (route) => route.abort();
      await page.route('**/api/**', cut);
      await says('No connection to the node. It keeps playing. Reconnecting...', 10000);
      assert.strictEqual(await page.getAttribute('#nxstatus', 'class'), 'nx-status nx-err');
      assert.strictEqual(await page.textContent('#nxnode'), nodeName, 'no OK or CHECK while the node cannot be reached');
      await page.click('#nxpause');
      await says('No connection to the node');
      assert.deepStrictEqual(await page.evaluate(places), first, 'a lost connection moved no bar');
      await page.unroute('**/api/**', cut);
      await says('Connected again.', 10000);
      assert.strictEqual(await page.getAttribute('#nxstatus', 'class'), 'nx-status');
      await page.waitForFunction((t) => document.getElementById('nxnode').textContent === t, before, { timeout: 15000 })
        .catch(async () => { throw new Error('the node button has its word again: ' + JSON.stringify(await page.textContent('#nxnode'))); });
      await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Pause', null, { timeout: 5000 });
    }
    {
      // A hold the browser cancels (a scroll that takes the finger, a call coming in) does nothing and says nothing
      sent.length = 0;
      const line = await status();
      await page.evaluate(() => {
        const b = document.getElementById('nxstop');
        b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7, pointerType: 'touch' }));
      });
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxstop').classList.contains('nx-holding')), true, 'the hold has begun');
      await pause(150);
      await page.evaluate(() => document.getElementById('nxstop').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 7, pointerType: 'touch' })));
      assert.strictEqual(await page.evaluate(() => document.getElementById('nxstop').classList.contains('nx-holding')), false, 'the hold is over');
      await pause(700);
      assert.deepStrictEqual(sent, [], 'a cancelled hold of Stop sends nothing');
      assert.strictEqual(await status(), line, 'a cancelled hold says nothing');
    }
    sent.length = 0;
    // the one fade button follows the node: out, then in
    await page.click('#nxfade');
    await says('Fading out over 2 s.');
    await page.waitForFunction(() => document.getElementById('nxfadel').textContent === 'Fade in', null, { timeout: 5000 });
    await page.click('#nxfade');
    await says('Fading in over 2 s.');
    await page.waitForFunction(() => document.getElementById('nxfadel').textContent === 'Fade out', null, { timeout: 10000 })
      .catch(async () => { throw new Error('after the fade in the button says Fade out again: ' + JSON.stringify(await page.textContent('#nxfade'))); });
    assert.deepStrictEqual(sent.splice(0), [['/api/fade', { seconds: 2 }], ['/api/fade', { seconds: 2 }]]);
    // Blackout needs a hold, on and off
    await page.click('#nxblack');
    await says('Hold Blackout to black out the screen.');
    await pause(700);
    assert.deepStrictEqual(sent, [], 'a tap on Blackout sends nothing');
    await press('#nxblack', 700);
    await says('Blackout is on. Hold Blackout again to restore the output.');
    await page.waitForFunction(() => document.getElementById('nxblack').getAttribute('aria-pressed') === 'true' && document.getElementById('nxblacks').textContent === 'ON', null, { timeout: 5000 });
    assert.strictEqual((await get('/api/status')).mix.blackout, true, 'the node is blacked out');
    assert.strictEqual(await page.textContent('#nxfadel'), 'Fade in', 'under Blackout the fade button offers the way back');
    assert.deepStrictEqual(await page.evaluate(places), first, 'Blackout moved no bar');
    await page.click('#nxblack');
    await says('Hold Blackout to restore the output.');
    await press('#nxblack', 700);
    await says('Output restored.');
    await page.waitForFunction(() => document.getElementById('nxblack').getAttribute('aria-pressed') === 'false' && document.getElementById('nxblacks').textContent === 'HOLD', null, { timeout: 5000 });
    assert.deepStrictEqual(sent.splice(0), [['/api/blackout', { on: true }], ['/api/blackout', { on: false }]]);
    // the keyboard holds the same way: a short Space says to hold, a long one stops
    await page.focus('#nxstop');
    await page.keyboard.down('Space');
    await pause(100);
    await page.keyboard.up('Space');
    await says('Hold Stop to stop.');
    assert.deepStrictEqual(sent, []);
    // and now the hold itself, with the mouse
    await press('#nxstop', 700);
    await says('Stopped.');
    assert.deepStrictEqual(sent.splice(0), [['/api/control', { action: 'stop' }]]);
    await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Play', null, { timeout: 8000 });
    assert.strictEqual((await get('/api/status')).player.loaded, false, 'the node stopped');
    // Play after Stop starts the last clip again, as in the classic panel
    await page.click('#nxpause');
    await page.waitForFunction(() => document.getElementById('nxpausel').textContent === 'Pause', null, { timeout: 10000 });
    assert.deepStrictEqual(await page.evaluate(places), first, 'the strip moved no bar');
    assert.strictEqual((await page.evaluate(places)).scrollY, 0, 'the page did not scroll');

    // -- a device that only watches can press nothing on the strip --
    const watching = async (route) => {
      const r = await route.fetch(), d = await r.json();
      d.reach = 'watch'; d.device = Object.assign({}, d.device, { role: 'view' });
      return route.fulfill({ response: r, json: d });
    };
    await page.route('**/api/status', watching);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#nxstrip button')).every((b) => b.disabled), null, { timeout: 5000 })
      .catch(async () => { throw new Error('a watching device has no strip: ' + JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('#nxstrip button')).map((b) => b.id + ':' + b.disabled)))); });
    sent.length = 0;
    await press('#nxstop', 700);
    assert.deepStrictEqual(sent, [], 'a disabled Stop sends nothing when held');
    await page.click('#nxnode');
    await page.waitForSelector('#nxnodehere');
    assert.strictEqual(await page.locator('#nxnodeslist').count(), 0, 'a watching device sees this node only');
    await page.keyboard.press('Escape');
    await page.unroute('**/api/status', watching);
    await page.waitForFunction(() => !document.getElementById('nxstop').disabled, null, { timeout: 5000 });

    // -- the widths: nothing wider than the panel, and the bars span it --
    for (const w of [320, 390, 820, 1440]) {
      await page.setViewportSize({ width: w, height: w < 600 ? 844 : 900 });
      await pause(150);
      for (const tab of ['play', 'setup']) {
        await page.click('#nxtab-' + tab);
        assert.deepStrictEqual(await page.evaluate(tooWide), [], tab + ' at ' + w + ' is not wider than the window');
      }
      const at = await page.evaluate(places);
      if (w < 1200) {
        assert.strictEqual(at.place[2], w, 'the place bar spans the panel at ' + w);
        assert.strictEqual(at.foot[2], w, 'the foot spans the panel at ' + w);
        const col = await page.evaluate(() => { const a = document.getElementById('nxtab-play').getBoundingClientRect(), b = document.getElementById('nxtab-setup').getBoundingClientRect(); return Math.round(b.right - a.left); });
        const want = w < 600 ? Math.min(w - 32, 480) : Math.min(w - 32, 720);
        assert.strictEqual(col, want, 'the column at ' + w + ' is ' + want + ' wide: ' + col);
      } else {
        // (from 1200 the tabs are a rail of 88 on the left, D164: the place bar and the strip span the rest)
        const rail = await page.evaluate(() => Array.from(document.querySelectorAll('#nxtabs [role="tab"]')).map((t) => { const r = t.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
        assert.deepStrictEqual(rail, [[0, 87], [0, 87], [0, 87], [0, 87]], 'the tabs are a rail at ' + w);
        assert.deepStrictEqual([at.place[0], at.place[2]], [88, w - 88], 'the place bar spans the rest at ' + w);
        assert.deepStrictEqual(await page.evaluate(() => { const r = document.getElementById('nxstrip').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), Math.round(r.bottom)]; }), [88, w - 88, 900], 'the strip spans the rest at the foot at ' + w);
      }
      const strip = await page.evaluate(() => Array.from(document.querySelectorAll('#nxstrip button')).map((b) => { const r = b.getBoundingClientRect(), l = b.querySelector('.nx-l'); return [Math.round(r.height), l.scrollWidth <= l.clientWidth]; }));
      assert.deepStrictEqual(strip, [[56, true], [56, true], [56, true], [56, true]], 'the strip at ' + w + ': four buttons of one height, no word cut');
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // -- back to the classic panel, from Setup; the choice of it is kept --
    await page.click('#nxtab-setup');
    assert.strictEqual((await page.textContent('#nxclassic b')), 'Classic panel');
    await Promise.all([page.waitForURL(onClassic), page.click('#nxclassic')]);
    await page.waitForSelector('#wstp');
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('mctl.panel')), 'classic', 'the choice of the classic panel is kept');
    assert.strictEqual(new URL(page.url()).hash, '', 'the mark in the address is taken out');
    await page.reload();
    await page.waitForSelector('#wstp');
    assert.strictEqual(new URL(page.url()).pathname, '/', 'the classic panel stays after a reload');
    // the link alone is enough (a new panel whose script did not start): /#classic keeps the classic panel
    await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
    await page.goto(base + '/next.html');
    await page.waitForFunction(() => window.mctlNext === true);
    await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
    await page.goto(base + '/#classic');
    await page.waitForSelector('#wstp');
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('mctl.panel')), 'classic', '/#classic keeps the classic panel by itself');
    // a node without the new page (a release put back) opens the classic panel even with the choice kept
    await page.evaluate(() => localStorage.setItem('mctl.panel', 'next'));
    const gone = (route) => route.fulfill({ status: 404, json: { error: 'not found' } });
    await page.route('**/next.html', gone);
    await page.goto(base + '/');
    await page.waitForSelector('#wstp');
    assert.strictEqual(new URL(page.url()).pathname, '/', 'no new page on the node: the classic panel');
    await page.unroute('**/next.html', gone);
    {
      // the question for the new page never ends: after 2.5 seconds the classic panel is drawn
      let free = () => {};
      const hung = (route) => route.request().method() === 'HEAD' ? new Promise((res) => { free = () => { route.abort().then(res, res); }; }) : route.continue();
      await page.route('**/next.html', hung);
      const t0 = Date.now();
      await page.goto(base + '/');
      await page.waitForSelector('#wstp', { timeout: 12000 });
      const took = Date.now() - t0;
      assert.strictEqual(new URL(page.url()).pathname, '/', 'a question that hangs: the classic panel');
      assert(took >= 2300 && took < 11000, 'the classic panel waited for its 2.5 seconds and no longer: ' + took + ' ms');
      free();
      await page.unroute('**/next.html', hung);
    }
    await page.evaluate(() => localStorage.removeItem('mctl.panel'));
    {
      // the first status is refused (a node that is starting): the line says the node's words, then Ready when it answers
      const starting = (route) => route.fulfill({ status: 500, json: { error: 'the node is starting' } });
      await page.route('**/api/status', starting);
      await page.goto(base + '/next.html');
      await says('The node is starting');
      assert.strictEqual(await page.getAttribute('#nxstatus', 'class'), 'nx-status nx-err');
      assert.strictEqual(new URL(page.url()).pathname, '/next.html', 'a refusal that is not "not paired" stays on the page');
      await page.unroute('**/api/status', starting);
      await says('Ready.');
    }

    // -- a device that is not paired gets the Connect screen here (D174; next-connect.js has the rest of it) --
    {
      const fresh = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const pg = await fresh.newPage();
      watch(pg, 'a device that is not paired');
      await pg.goto(base + '/next.html');
      await pg.waitForSelector('#nxconnect:not([hidden])');
      assert.strictEqual(new URL(pg.url()).pathname, '/next.html', 'it stays on the new panel');
      assert.strictEqual(await pg.textContent('#nxname'), 'Connect');
      await fresh.close();
    }
    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'the new panel breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'the new panel printed problems: ' + problems.join('; '));
  } catch (e) {
    let seen = null;
    try { seen = await Promise.race([page.evaluate(() => ({ url: location.href, status: (document.getElementById('nxstatus') || {}).textContent, node: (document.getElementById('nxnode') || {}).textContent, body: document.body.innerText.slice(0, 600) })), pause(3000)]); } catch (x) { seen = null; }
    e.message = 'the new panel: ' + e.message + ' | the page: ' + JSON.stringify(seen);
    throw e;
  } finally {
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'frame test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel frame: OK');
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
