// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// Ask to join (D176) in the new panel, both sides. The asking device: under Connect, "or" and Ask to join, whose room is
// kept before hello answers; tapping it shows the waiting view in the form's place (the title, the line, the two digit
// number, WAITING, the name and the time left, Cancel), and nothing in it moves while it waits; let in as a Guest, an
// Operator or an Owner it says "Connected as ..." and the panel opens; refused, run out, removed, stopped or cancelled it
// says so and goes back to the form. The request secret is in no address and in no storage. An Owner's panel: a notice
// in the status line's own room and a word on the node button, never a sheet by itself: the focus stays, a hold and a
// key down go on, their release does nothing. Open (or the Nodes sheet's entry) opens the sheet from the top, with the
// focus on its heading and the key still down swallowed: who asks, the same number (labelled), Guest (in the words of
// the guest lock), Operator, Owner, Refuse, Stop requests (15 min, Off); a guard against taps at 0 and 300 ms; Owner
// asked once more in the place of its row (nothing moves); the sheet holds the request it opened for and closes when
// that ends, answered here, by another Owner, or replaced by a new ask from the same address; several requests counted
// in the notice and "1 of N"; Later and Escape. An Operator and a Guest never see any of it. The Owner's switch under
// Users and access hides the button and the node refuses. The classic panel has none of it. Widths 390x844, 852x393,
// 820x1180 and 1440x900; nothing under the bottom safe area; a Home Screen app on a phone (html[data-home="phone"]).
// Every device paired here is removed again.
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = [[390, 844], [852, 393], [820, 1180], [1440, 900]];
const CONTROLS = ['#nxcode', '#nxdevname', '#nxconnectgo', '#nxconnectmsg', '#nxcaskbox', '#nxlockedopen'];
const WAIT = ['#nxcwaithead', '#nxcwaithint', '#nxcnum', '#nxcwait .nx-cchip', '#nxcwaitline', '#nxcwaitcancel'];
const SHEET = ['.nx-askwho', '#nxaskhint', '#nxaskroles', '#nxaskrefuse', '#nxaskmsg'];
const WORD = { view: 'Guest', live: 'Operator', full: 'Owner' };

async function check({ browser, base, cookies }) {
  const problems = [];
  // the 401 of a device that is not paired, the 403 and 404 answers asked for below, and the reads made to fail for
  // the away line, are on purpose
  const expected = /status of (401|403|404|409|429)|net::ERR_FAILED/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message + ' ' + String(e.stack).split('\n').slice(1, 4).join(' ')));
  };
  const admin = await browser.newContext();
  await admin.addCookies(cookies);
  const post = (path, body) => admin.request.post(base + path, { data: body, headers: HEADERS });
  const made = [];
  const contexts = [];
  const fresh = async (w, h, who) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    contexts.push(ctx);
    const pg = await ctx.newPage();
    watch(pg, (who || 'asker') + ' ' + w + 'x' + h);
    return { ctx, pg };
  };
  const ownerPage = async (w, h) => {
    const o = await fresh(w, h, 'owner');
    await o.ctx.addCookies(cookies);
    await o.pg.goto(base + '/next.html');
    await o.pg.waitForSelector('#nxnode', { state: 'visible', timeout: 10000 });
    return o;
  };
  const boxes = (pg, sels) => pg.evaluate((s) => s.map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [q, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }), sels);
  const textIs = (pg, sel, re, ms) => pg.waitForFunction(([s, r]) => { const e = document.querySelector(s); return !!e && new RegExp(r).test(e.textContent); }, [sel, re.source], { timeout: ms || 8000 })
    .catch(async () => { throw new Error(sel + ' should match ' + re + ', it says ' + JSON.stringify(await pg.textContent(sel))); });
  const offered = (pg) => pg.waitForSelector('#nxcaskbox:not([data-off])', { timeout: 8000 });
  const sheetUp = async (pg) => { await pg.waitForSelector('#nxasksheet:not([hidden])', { timeout: 8000 }); await pause(900); };      // (past the sheet's guard)
  const sheetGone = (pg) => pg.waitForSelector('#nxasksheet', { state: 'hidden', timeout: 8000 });
  const shown = (pg) => pg.waitForSelector('#nxconnect:not([hidden])', { timeout: 10000 });
  const fills = (pg) => pg.evaluate(() => { const r = document.getElementById('nxasksheet').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height), window.innerWidth, window.innerHeight]; });
  const footClear = (pg, scroller, last) => pg.evaluate(([s, l]) => {
    document.documentElement.style.setProperty('--nx-sa-b', '34px');
    const c = document.querySelector(s), was = c.scrollTop;
    c.scrollTop = c.scrollHeight;
    const r = document.querySelector(l).getBoundingClientRect();
    const ok = r.bottom <= window.innerHeight - 34 + 0.5;
    c.scrollTop = was;
    document.documentElement.style.removeProperty('--nx-sa-b');
    return ok;
  }, [scroller, last]);
  const noteUp = (pg) => pg.waitForSelector('#nxasknote:not([hidden])', { timeout: 10000 });
  const noteGone = (pg) => pg.waitForSelector('#nxasknote', { state: 'hidden', timeout: 10000 });
  const said = '#nxstatus > .nx-said';
  const openSheet = async (pg) => { await noteUp(pg); await pg.click('#nxasknoteopen'); await sheetUp(pg); };
  const guestLine = async () => ((await (await admin.request.get(base + '/api/status')).json()).guest_controls || {}).locked ? 'Watch only' : 'Watch, and presets, pads, projectors';
  try {
    assert.strictEqual((await (await post('/api/access/asks/switch', { on: true })).json()).ask.enabled, true, 'on to start with');

    // -- every frame: the asking side, the notice, and the Owner's sheet opened from it, one role (or Refuse) each --
    for (const [i, [w, h]] of FRAMES.entries()) {
      const at = w + 'x' + h + ': ', answer = ['view', 'live', 'full', 'refuse'][i], name = 'Ask test ' + w;
      const own = await ownerPage(w, h);
      if (i === 0) await own.pg.evaluate(() => document.documentElement.setAttribute('data-home', 'phone'));     // (a Home Screen app on a phone)
      const frame = ['#nxstatus', '#nxmain'];
      const ownBefore = await boxes(own.pg, frame);
      const ask = await fresh(w, h);
      let release = null;
      const held = new Promise((r) => { release = r; });
      await ask.pg.route('**/api/hello', async (route) => { await held; return route.continue(); });
      const urls = [];
      ask.pg.on('request', (r) => urls.push(r.url()));
      await ask.pg.goto(base + '/next.html');
      await shown(ask.pg);
      assert.strictEqual(await ask.pg.getAttribute('#nxcaskbox', 'data-off'), '', at + 'not offered before hello has answered');
      assert.strictEqual(await ask.pg.isVisible('#nxaskgo'), false);
      const before = await boxes(ask.pg, CONTROLS);
      release();
      await offered(ask.pg);
      await ask.pg.unroute('**/api/hello');
      assert.deepStrictEqual(await boxes(ask.pg, CONTROLS), before, at + 'hello moves nothing');
      assert.strictEqual(await ask.pg.textContent('#nxcaskbox .nx-cor'), 'or');
      assert.strictEqual(await ask.pg.textContent('#nxaskgo'), 'Ask to join');
      assert.strictEqual(await ask.pg.locator('#nxcform button').count(), 3, at + 'Connect, Ask to join and Locked out?');
      const order = await ask.pg.evaluate(() => ['nxconnectgo', 'nxconnectmsg', 'nxaskgo', 'nxlockedopen'].map((id) => document.getElementById(id).getBoundingClientRect().top));
      assert.deepStrictEqual(order.slice().sort((a, b) => a - b), order, at + 'under Connect and its line, above Locked out?');
      assert.strictEqual(await ask.pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'nothing is wider than the window');
      assert.strictEqual(await footClear(ask.pg, '#nxconnect', '#nxlockedopen'), true, at + 'the form is above the bottom safe area');
      await ask.pg.fill('#nxdevname', name);
      const focusBefore = await own.pg.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName));
      const asked = ask.pg.waitForResponse((r) => /\/api\/access\/ask$/.test(r.url()));
      await ask.pg.click('#nxaskgo');
      const secret = (await (await asked).json()).secret;
      assert(typeof secret === 'string' && secret.length >= 40, at + 'a long request secret');
      await ask.pg.waitForSelector('#nxcwait:not([hidden])');
      assert.strictEqual(await ask.pg.isVisible('#nxcform'), false, at + 'in the place of the form');
      assert.strictEqual(await ask.pg.textContent('#nxcwaithead'), 'Waiting for an Owner');
      assert.strictEqual(await ask.pg.textContent('#nxcwaithint'), 'An Owner sees this number on their panel. Check that it matches.');
      assert.strictEqual(await ask.pg.textContent('#nxcwaitchip'), 'Waiting');
      assert.strictEqual(await ask.pg.textContent('#nxcwaitcancel'), 'Cancel');
      const number = await ask.pg.textContent('#nxcnum');
      assert(/^[1-9][0-9]$/.test(number), at + 'two digits: ' + number);
      await textIs(ask.pg, '#nxcwaitline', new RegExp('^' + name + ' · ends in [12]:[0-9][0-9]$'));
      const still = await boxes(ask.pg, WAIT);
      await pause(2300);                     // (a tick of the time left and a wait for the node: nothing moves)
      assert.deepStrictEqual(await boxes(ask.pg, WAIT), still, at + 'waiting moves nothing');
      assert.strictEqual(await ask.pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'the waiting view is not wider than the window');
      assert.strictEqual(await footClear(ask.pg, '#nxconnect', '#nxcwaitcancel'), true, at + 'Cancel is above the bottom safe area');
      const kept = await ask.pg.evaluate(() => location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + document.cookie + document.documentElement.outerHTML);
      assert(!kept.includes(secret), at + 'the secret is not in the address, the storage or the page');
      assert(!urls.some((u) => u.includes(secret)), at + 'nor in an address asked for');

      // the Owner's panel: a notice in the status line's room and a word on the node button; no sheet, no focus taken
      await noteUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxasknotew'), name + ' asks to join · Number ' + number, at + 'the notice, with the number named');
      assert(/^Join · /.test(await own.pg.textContent('#nxnode')), at + 'the node button says Join');
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), false, at + 'the sheet does not open by itself');
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName)), focusBefore, at + 'the focus did not move');
      assert.deepStrictEqual(await boxes(own.pg, frame), ownBefore, at + 'the notice moves nothing');
      const inRoom = await own.pg.evaluate(() => { const s = document.getElementById('nxstatus').getBoundingClientRect(), n = document.getElementById('nxasknote').getBoundingClientRect(); return [n.top >= s.top - 0.5, n.bottom <= s.bottom + 0.5]; });
      assert.deepStrictEqual(inRoom, [true, true], at + 'the notice is in the status line\'s own room');
      await own.pg.click('#nxasknoteopen');
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement && document.activeElement.id), 'nxaskhead', at + 'the focus is on the heading, never on a role');
      const fill = await fills(own.pg);
      assert.deepStrictEqual(fill.slice(0, 4), [0, 0, fill[4], fill[5]], at + 'the sheet fills the window from the top');
      assert.strictEqual(await own.pg.textContent('#nxaskhead'), 'A device asks to join');
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '1 of 1');
      assert.strictEqual(await own.pg.textContent('#nxaskname'), name);
      assert.strictEqual(await own.pg.textContent('#nxaskwhat'), 'Chrome · on this network', at + 'what the node knows of it');
      assert.strictEqual(await own.pg.textContent('#nxasknum'), number, at + 'the same number');
      assert.strictEqual(await own.pg.textContent('.nx-asknumbox .nx-cap'), 'Number', at + 'the number is labelled');
      assert.strictEqual(await own.pg.textContent('#nxaskhint'), 'Check the number on their screen, then pick what they may do.');
      const btns = await own.pg.evaluate(() => Array.from(document.querySelectorAll('#nxaskroles .nx-askrole, #nxaskrefuse, #nxaskpause, #nxaskoff')).filter((b) => b.getClientRects().length).map((b) => [b.id, b.textContent]));
      assert.deepStrictEqual(btns, [['nxaskview', 'Guest' + await guestLine()], ['nxasklive', 'OperatorPlay, Library and Control'], ['nxaskfull', 'OwnerEverything, with Setup'],
        ['nxaskrefuse', 'Refuse'], ['nxaskpause', '15 min'], ['nxaskoff', 'Off']], at + 'the roles in order, then Refuse, then Stop requests');
      const tops = await own.pg.evaluate(() => ['nxaskview', 'nxasklive', 'nxaskfull', 'nxaskrefuse', 'nxaskpause'].map((id) => document.getElementById(id).getBoundingClientRect().top));
      assert.deepStrictEqual(tops.slice().sort((a, b) => a - b), tops, at + 'one under the other');
      assert.strictEqual(await own.pg.evaluate(() => Math.round(document.getElementById('nxaskpause').getBoundingClientRect().top) === Math.round(document.getElementById('nxaskoff').getBoundingClientRect().top)), true, at + '15 min and Off on one row');
      assert.strictEqual(await own.pg.getAttribute('#nxaskrefuse', 'class'), 'nx-btn nx-danger nx-askno', at + 'Refuse is the danger outline');
      assert.strictEqual(await own.pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'the sheet is not wider than the window');
      assert.strictEqual(await footClear(own.pg, '#nxasksheet .nx-scroll', '#nxaskmsg'), true, at + 'the sheet\'s last line is above the bottom safe area');
      for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await own.pg.keyboard.press(key);
        assert.strictEqual(await own.pg.evaluate(() => document.getElementById('nxasksheet').contains(document.activeElement)), true, at + key + ' stays in the sheet');
      }
      const sheetBoxes = await boxes(own.pg, SHEET);
      if (answer === 'full') {
        await own.pg.click('#nxaskfull');
        await own.pg.waitForSelector('#nxaskownerq:not([hidden])');
        assert.strictEqual(await own.pg.isVisible('#nxaskfull'), false);
        assert.strictEqual(await own.pg.textContent('#nxaskownerq .nx-q b'), 'Let this device in as an Owner?');
        assert.strictEqual(await own.pg.textContent('#nxaskownerq .nx-q i'), 'It can do everything, including Setup.');
        assert.deepStrictEqual(await boxes(own.pg, SHEET), sheetBoxes, at + 'the question moves nothing');
        await own.pg.click('#nxaskownerkeep');
        await own.pg.waitForSelector('#nxaskfull', { state: 'visible' });
        await textIs(own.pg, '#nxaskmsg', /^Not let in as an Owner\.$/);
        assert.deepStrictEqual(await boxes(own.pg, SHEET), sheetBoxes, at + 'Keep moves nothing');
        assert.strictEqual((await own.pg.evaluate(() => fetch('/api/status').then((r) => r.json()))).asks.open.length, 1, 'nothing was sent');
        await own.pg.click('#nxaskfull');
        await own.pg.waitForSelector('#nxaskowneryes', { state: 'visible' });
        await own.pg.click('#nxaskowneryes');             // (at once: the confirming button takes no tap at first)
        await pause(150);
        assert.strictEqual(await own.pg.isVisible('#nxaskownerq'), true, at + 'a tap at once on Let in does nothing');
        await pause(500);
        await own.pg.click('#nxaskowneryes');
      } else {
        await own.pg.click(answer === 'refuse' ? '#nxaskrefuse' : '#nxask' + answer);
      }
      await sheetGone(own.pg);
      await textIs(own.pg, said, answer === 'refuse' ? new RegExp('^Refused ' + name + '\\.$') : new RegExp('^Let ' + name + ' in as ' + WORD[answer] + '\\.$'));
      if (answer === 'refuse') {
        await textIs(ask.pg, '#nxcwaitline', /^An Owner refused\.$/);
        assert.strictEqual(await ask.pg.textContent('#nxcwaitchip'), 'Refused');
        assert.deepStrictEqual(await boxes(ask.pg, WAIT), still, at + 'refused moves nothing');
        await ask.pg.waitForSelector('#nxcform:not([hidden])', { timeout: 5000 });
        await textIs(ask.pg, '#nxconnectmsg', /^An Owner refused\.$/);
        assert.strictEqual(await ask.pg.isVisible('#nxcwait'), false, at + 'back to the Connect screen');
      } else {
        await textIs(ask.pg, '#nxcwaitline', new RegExp('^Connected as ' + WORD[answer] + '\\. Opening the panel\\.$'));
        assert.deepStrictEqual(await boxes(ask.pg, WAIT), still, at + 'let in moves nothing');
        await ask.pg.waitForSelector('#nxnode', { state: 'visible', timeout: 5000 });
        await textIs(ask.pg, '#nxstatus', new RegExp('^(Connected as ' + WORD[answer] + '\\.|Ready\\.)'));
        const me = await ask.pg.evaluate(() => fetch('/api/status').then((r) => r.json()));
        assert.strictEqual(me.device.role, answer, at + 'paired with the role the Owner picked');
        assert.deepStrictEqual([me.device.via, me.device.by, me.device.name], ['ask', 'new panel test', name], at + 'the record says how it came in');
        made.push(me.device.id);
        if (answer !== 'full') assert.strictEqual('asks' in me, false, at + 'the device let in sees no requests');
      }
      await noteGone(own.pg);
      assert(!/^Join/.test(await own.pg.textContent('#nxnode')), at + 'the node button loses its word');
      await own.ctx.close();
      await ask.ctx.close();
    }

    // -- a hold and a key down when a request comes: nothing is let go, the focus stays, the release does nothing --
    {
      const own = await ownerPage(390, 844);
      const answers = [];
      own.pg.on('request', (r) => { if (/\/api\/access\/asks\//.test(r.url())) answers.push(r.url()); });
      await own.pg.focus('#nxtab-play');
      await own.pg.evaluate(() => { window.__lost = 0; const b = document.getElementById('nxtab-play'); ['blur', 'pointercancel', 'pointerleave'].forEach((t) => b.addEventListener(t, () => { window.__lost++; })); });
      const b = await own.pg.locator('#nxtab-play').boundingBox();
      await own.pg.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await own.pg.mouse.down();
      await own.pg.keyboard.down(' ');
      const ask = await fresh(390, 844);
      await ask.pg.goto(base + '/next.html');
      await offered(ask.pg);
      await ask.pg.fill('#nxdevname', 'Held test');
      await ask.pg.click('#nxaskgo');
      await noteUp(own.pg);
      await pause(1200);
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement && document.activeElement.id), 'nxtab-play', 'the focus stays where it was');
      assert.strictEqual(await own.pg.evaluate(() => window.__lost), 0, 'a hold is not let go: no blur, no cancel');
      await own.pg.keyboard.up(' ');
      await own.pg.mouse.up();
      await pause(400);
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), false, 'the release opens nothing');
      assert.deepStrictEqual(answers, [], 'and answers nothing');
      // the notice is reached by keyboard; Enter opens the sheet and the Enter still down does nothing in it
      await own.pg.focus('#nxasknoteopen');
      await own.pg.keyboard.down('Enter');
      await own.pg.waitForSelector('#nxasksheet:not([hidden])');
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement.id), 'nxaskhead');
      await own.pg.keyboard.press('Tab');                // (to the first control, Later)
      await own.pg.keyboard.up('Enter');
      await pause(300);
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), true, 'the Enter that opened it is swallowed until let go');
      // the guard: taps as it comes up, and at 300 ms, answer nothing
      await own.pg.click('#nxasklater');
      await sheetGone(own.pg);
      await own.pg.click('#nxasknoteopen');
      await own.pg.waitForSelector('#nxasksheet:not([hidden])');
      await own.pg.evaluate(() => { document.getElementById('nxaskview').click(); document.getElementById('nxaskrefuse').click(); });
      await pause(300);
      await own.pg.evaluate(() => { document.getElementById('nxaskview').click(); document.getElementById('nxaskpause').click(); });
      await pause(100);
      assert.deepStrictEqual(answers, [], 'taps at 0 and 300 ms answer nothing');
      // the request on show ends under the Owner's finger (the same address asks again): the sheet closes and says so
      await ask.pg.click('#nxcwaitcancel');
      await ask.pg.waitForSelector('#nxcform:not([hidden])');
      await ask.pg.fill('#nxdevname', 'Held test again');
      await ask.pg.click('#nxaskgo');
      await sheetGone(own.pg);
      await textIs(own.pg, said, /^Held test stopped asking\.$/);
      assert.deepStrictEqual(answers, [], 'nothing was answered for the new one');
      await noteUp(own.pg);
      await textIs(own.pg, '#nxasknotew', /^Held test again asks to join · Number \d\d$/);
      // the Nodes sheet has the same way in
      await own.pg.click('#nxnode');
      await own.pg.waitForSelector('#nxnodes:not([hidden])');
      assert.strictEqual(await own.pg.textContent('#nxnodesask'), '1 device asks to join: Open');
      await own.pg.click('#nxnodesask');
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Held test again');
      // Stop requests, 15 min: the sheet closes, the asker is told, the Connect screen does not offer it
      await own.pg.click('#nxaskpause');
      await sheetGone(own.pg);
      await textIs(own.pg, said, /^Requests to join are stopped for 15 minutes\.$/);
      await textIs(ask.pg, '#nxconnectmsg', /^An Owner stopped requests to join for now\. Type a code instead\.$/, 10000);
      assert.strictEqual(await ask.pg.getAttribute('#nxcaskbox', 'data-off'), '', 'not offered while stopped');
      const third = await fresh(390, 844);
      const hello = third.pg.waitForResponse((r) => /\/api\/hello$/.test(r.url()));
      await third.pg.goto(base + '/next.html');
      assert.strictEqual((await (await hello).json()).ask, false, 'hello does not offer it while stopped');
      assert.strictEqual((await (await post('/api/access/asks/switch', { on: true })).json()).ask.paused, 0, 'switched on again, the stop is over');
      // Off: the switch in Setup
      await ask.pg.reload();
      await offered(ask.pg);
      await ask.pg.click('#nxaskgo');
      await openSheet(own.pg);
      await own.pg.click('#nxaskoff');
      await sheetGone(own.pg);
      await textIs(own.pg, said, /^Ask to join is off\. Switch it on in Setup, Users and access\.$/);
      assert.strictEqual((await (await admin.request.get(base + '/api/access')).json()).ask.enabled, false);
      await textIs(ask.pg, '#nxconnectmsg', /^Ask to join was switched off on this node\.$/, 10000);
      assert.strictEqual((await (await post('/api/access/asks/switch', { on: true })).json()).ask.enabled, true);
      await own.ctx.close();
      await ask.ctx.close();
      await third.ctx.close();
    }

    // -- nobody answered, removed before it connected, and the node's pause (made up here: no request is left) --
    {
      const ask = await fresh(390, 844);
      let state = 'expired';
      const sent = [];
      await ask.pg.route('**/api/access/ask', (route) => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ state: 'waiting', number: 47, name: 'Mock phone', seconds_left: 120, secret: 'not-a-real-secret-' + 'x'.repeat(40) }) }));
      await ask.pg.route('**/api/access/ask/wait', (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ state: sent.length < 2 ? 'waiting' : state, number: 47, name: 'Mock phone', seconds_left: 100 }) }); });
      await ask.pg.goto(base + '/next.html');
      await offered(ask.pg);
      await ask.pg.click('#nxaskgo');
      await ask.pg.waitForSelector('#nxcwait:not([hidden])');
      assert.strictEqual(await ask.pg.textContent('#nxcnum'), '47');
      const still = await boxes(ask.pg, WAIT);
      await textIs(ask.pg, '#nxcwaitline', /^No Owner answered\.$/);
      assert.strictEqual(await ask.pg.textContent('#nxcwaitchip'), 'Ended');
      assert.deepStrictEqual(await boxes(ask.pg, WAIT), still, 'run out moves nothing');
      assert.deepStrictEqual(Object.keys(sent[0]), ['secret'], 'it waits with the secret');
      await ask.pg.waitForSelector('#nxcform:not([hidden])', { timeout: 5000 });
      await textIs(ask.pg, '#nxconnectmsg', /^No Owner answered\.$/);
      sent.length = 0;
      state = 'removed';
      await ask.pg.click('#nxaskgo');
      await textIs(ask.pg, '#nxcwaitline', /^An Owner let this device in, but it was removed before it connected\.$/);
      await ask.pg.waitForSelector('#nxcform:not([hidden])', { timeout: 5000 });
      await ask.pg.unroute('**/api/access/ask');
      await ask.pg.route('**/api/access/ask', (route) => route.fulfill({ status: 429, contentType: 'application/json',
        body: JSON.stringify({ error: '3 requests in a row were not let in, so this node takes no new one for a while', retry_after: 600 }) }));
      const before = await boxes(ask.pg, CONTROLS);
      await ask.pg.click('#nxaskgo');
      await textIs(ask.pg, '#nxconnectmsg', /^3 requests in a row were not let in, so this node takes no new one for a while\. Try again in 600 seconds\.$/);
      assert.deepStrictEqual(await boxes(ask.pg, CONTROLS), before, 'a refusal moves nothing');
      assert.strictEqual(await ask.pg.isVisible('#nxcwait'), false);
      await ask.ctx.close();
    }

    // -- several requests (the node's list made up here): the notice counts them; the sheet holds the one it opened
    // for and closes when that ends, answered here or by another Owner; the next is the notice again --
    {
      const own = await ownerPage(390, 844);
      const R = (id, name, number, ownerOk) => ({ id, name, browser: 'Safari', where: 'on this network', number, seconds_left: 100, owner: ownerOk });
      let fake = { open: [R('a1', 'Phone A', 12, true), R('b2', 'Phone B', 34, false)], done: [] };
      require('./routes').patchUnroute(own.pg);
      await own.pg.route('**/api/status', async (route) => {
        const resp = await route.fetch();
        const j = await resp.json();
        j.asks = fake;
        return route.fulfill({ response: resp, json: j });
      });
      let reply = null;
      const answered = [];
      await own.pg.route('**/api/access/asks/answer', (route) => { answered.push(route.request().postDataJSON()); return route.fulfill(reply()); });
      await noteUp(own.pg);
      await textIs(own.pg, '#nxasknotew', /^2 devices ask to join$/);
      await own.pg.click('#nxasknoteopen');
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '1 of 2', 'one at a time, with how many');
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone A', 'the oldest first');
      fake = { open: [fake.open[1]], done: [] };
      reply = () => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ done: { how: 'let in', name: 'Phone A', role: 'view', by: 'new panel test' }, asks: fake }) });
      await own.pg.click('#nxaskview');
      await sheetGone(own.pg);
      assert.deepStrictEqual(answered[0], { id: 'a1', answer: 'view' });
      await textIs(own.pg, said, /^Let Phone A in as Guest\.$/);
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement && document.activeElement.id), 'nxnode', 'back to Open, which gives way: the focus is on the node button');
      assert.strictEqual(await own.pg.isVisible('#nxasknote'), false, 'what happened is read first');
      await noteUp(own.pg);
      await textIs(own.pg, '#nxasknotew', /^Phone B asks to join · Number 34$/);
      await own.pg.click('#nxasknoteopen');
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone B');
      assert.strictEqual(await own.pg.isDisabled('#nxaskfull'), true, 'no Owner for a device that asked over http://');
      assert.strictEqual(await own.pg.textContent('#nxaskfull i'), 'Not for a device that asked over http://');
      fake = { open: [], done: [{ id: 'b2', name: 'Phone B', how: 'refused', by: 'Owner phone' }] };
      await sheetGone(own.pg);
      await textIs(own.pg, said, /^Owner phone refused Phone B\.$/);
      fake = { open: [R('c3', 'Phone C', 56, true)], done: [] };
      await openSheet(own.pg);
      reply = () => ({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'this request was answered already', done: { id: 'c3', name: 'Phone C', how: 'let in', role: 'live', by: 'Owner phone' } }) });
      await own.pg.click('#nxaskview');
      await sheetGone(own.pg);
      await textIs(own.pg, said, /^Owner phone let Phone C in as Operator\.$/);
      fake = { open: [R('d4', 'Phone D', 78, true)], done: [] };
      await openSheet(own.pg);
      fake = { open: [R('d4', 'Phone D', 78, true), R('e5', 'Phone E', 90, true)], done: [] };
      await textIs(own.pg, '#nxaskof', /^1 of 2$/);
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone D', 'a new request does not change the one on show');
      await own.pg.click('#nxasklater');
      await sheetGone(own.pg);
      await textIs(own.pg, '#nxasknotew', /^2 devices ask to join$/);
      await own.pg.click('#nxasknoteopen');
      await sheetUp(own.pg);
      await own.pg.keyboard.press('Escape');
      await sheetGone(own.pg);
      await own.pg.click('#nxasknoteopen');
      await sheetUp(own.pg);
      await own.pg.click('#nxaskfull');
      await own.pg.waitForSelector('#nxaskownerq:not([hidden])');
      await own.pg.keyboard.press('Escape');
      await own.pg.waitForSelector('#nxaskfull', { state: 'visible' });
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), true, 'Escape ends the Owner question first');
      assert.strictEqual(answered.length, 2, 'only the two answers above were sent');
      await own.pg.unroute('**/api/status');     // its calls in flight end first (tests/ui/routes.js)
      await own.ctx.close();
    }

    // -- the status line stays readable while a request waits: a fresh line, an error that stays, the away line and
    // the new release each hide the notice while they are read; the node button keeps its word; the focus on Open
    // goes to the node button; the whole bar opens the sheet; a screen reader hears each request once --
    {
      const own = await ownerPage(390, 844);
      const R = (id, name, number) => ({ id, name, browser: 'Safari', where: 'on this network', number, seconds_left: 100, owner: true });
      require('./routes').patchUnroute(own.pg);
      let fake = { open: [R('f6', 'Phone F', 21)], done: [] }, build = null, away = false;
      await own.pg.route('**/api/status', async (route) => {
        if (away) return route.abort();
        const resp = await route.fetch();
        const j = await resp.json();
        j.asks = fake;
        if (build) j.build = build;
        return route.fulfill({ response: resp, json: j });
      });
      const noteHidden = () => own.pg.evaluate(() => document.getElementById('nxasknote').hidden);
      const joinWord = async () => /^Join · /.test(await own.pg.textContent('#nxnode'));
      await noteUp(own.pg);
      await textIs(own.pg, '#nxasktell', /^Phone F asks to join, number 21\.$/);
      await own.pg.evaluate(() => { window.__told = 0; new MutationObserver((m) => { window.__told += m.length; }).observe(document.getElementById('nxasktell'), { childList: true, characterData: true, subtree: true }); });
      await pause(3500);                              // (a few polls with the same request)
      assert.strictEqual(await own.pg.evaluate(() => window.__told), 0, 'the same request is not said again');
      fake = { open: [R('f6', 'Phone F', 21), R('g7', 'Phone G', 43)], done: [] };
      await textIs(own.pg, '#nxasktell', /^Phone G asks to join, number 43\.$/);
      await pause(3000);
      assert.strictEqual(await own.pg.evaluate(() => window.__told), 1, 'a new request is said once');
      fake = { open: [R('f6', 'Phone F', 21)], done: [] };
      await textIs(own.pg, '#nxasknotew', /^Phone F asks to join · Number 21$/);
      // a fresh line: Blackout tapped and not held says to hold it; the notice gives way for its reading time
      await own.pg.click('#nxblack');
      assert.strictEqual(await noteHidden(), true, 'a fresh line is not hidden under the notice');
      assert((await own.pg.textContent(said)).length > 0, 'and it is there to read');
      assert.strictEqual(await joinWord(), true, 'the node button still says a device asks');
      await noteUp(own.pg);
      // an error that stays: a press the node refuses; the notice stays away while it stands, a laid error included
      await own.pg.route('**/api/blackout', (route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'not now, test refusal' }) }));
      const bb = await own.pg.locator('#nxblack').boundingBox();
      await own.pg.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await own.pg.mouse.down();
      await pause(800);
      await own.pg.mouse.up();
      await textIs(own.pg, said, /^Not now, test refusal/);
      assert.strictEqual(await noteHidden(), true, 'a refusal is not under the notice');
      await pause(6000);
      assert.strictEqual(await own.pg.getAttribute('#nxstatus', 'class').then((c) => / nx-err/.test(c)), true, 'the error stands');
      assert.strictEqual(await noteHidden(), true, 'and the notice stays away while it does');
      await own.pg.unroute('**/api/blackout');
      await own.pg.click('#nxblack');                 // (a new line in its place: the error is gone)
      await noteUp(own.pg);
      // the away line: the requests of a node that does not answer are not known, so no notice and no word
      away = true;
      await textIs(own.pg, '#nxstatus', /^No connection to the node\. It keeps playing\. Reconnecting\.\.\.$/, 20000);
      assert.strictEqual(await noteHidden(), true, 'the away line is not hidden');
      assert.strictEqual(await joinWord(), false, 'a stale request is not carried while away');
      away = false;
      await textIs(own.pg, '#nxstatus', /^Connected again\.$/, 20000);
      await noteUp(own.pg);
      // the new release: said in full, then the node names its own build again before the page loads
      build = 'another-build-for-the-test';
      await textIs(own.pg, '#nxstatus', /^The node has a new release of the panel\. Loading it\.\.\.$/, 20000);
      assert.strictEqual(await noteHidden(), true, 'the new release is not hidden');
      build = null;
      await noteUp(own.pg);
      // the focus on Open goes to the node button when the notice goes
      await own.pg.focus('#nxasknoteopen');
      fake = { open: [], done: [] };
      await noteGone(own.pg);
      assert.strictEqual(await own.pg.evaluate(() => document.activeElement && document.activeElement.id), 'nxnode', 'the focus goes to the node button');
      // the whole bar opens the sheet, its words as well as Open
      fake = { open: [R('h8', 'Phone H', 65)], done: [] };
      await noteUp(own.pg);
      await own.pg.click('#nxasknotew');
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone H');
      await own.pg.click('#nxasklater');
      await sheetGone(own.pg);
      await own.pg.unroute('**/api/status');     // its calls in flight end first (tests/ui/routes.js)
      await own.ctx.close();
    }

    // -- an Operator and a Guest never see the notice or the sheet, and the node refuses their answer --
    {
      const ask = await fresh(390, 844);
      await ask.pg.goto(base + '/next.html');
      await offered(ask.pg);
      await ask.pg.fill('#nxdevname', 'Seen by staff');
      await ask.pg.click('#nxaskgo');
      await ask.pg.waitForSelector('#nxcwait:not([hidden])');
      const open = (await (await admin.request.get(base + '/api/status')).json()).asks.open;
      assert.strictEqual(open.length, 1);
      for (const role of ['live', 'view']) {
        const r = await post('/api/access/code', { role, minutes: 5, uses: 1 });
        const code = (await r.json()).codes.filter((c) => c.role === role)[0].code;
        const who = await fresh(390, 844, WORD[role]);
        const p = await who.ctx.request.post(base + '/api/pair', { data: { pin: code, name: 'ask test ' + role }, headers: HEADERS });
        assert.strictEqual(p.status(), 200);
        made.push((await p.json()).device.id);
        await who.pg.goto(base + '/next.html');
        await who.pg.waitForSelector('#nxnode', { state: 'visible', timeout: 10000 });
        await pause(2500);
        assert.strictEqual(await who.pg.isVisible('#nxasksheet'), false, WORD[role] + ' never sees the sheet');
        assert.strictEqual(await who.pg.isVisible('#nxasknote'), false, WORD[role] + ' never sees the notice');
        const st = await who.pg.evaluate(() => fetch('/api/status').then((x) => x.json()));
        assert.strictEqual('asks' in st, false, WORD[role] + ' is not told of the requests');
        const no = await who.ctx.request.post(base + '/api/access/asks/answer', { data: { id: open[0].id, answer: 'full' }, headers: HEADERS });
        assert.strictEqual(no.status(), 403, WORD[role] + ' cannot answer');
        await who.ctx.close();
      }
      await ask.pg.click('#nxcwaitcancel');
      await ask.pg.waitForSelector('#nxcform:not([hidden])');
      await ask.ctx.close();
    }

    // -- the Owner's switch under Users and access: off hides the button and the node refuses --
    {
      const own = await fresh(1440, 900, 'owner');
      await own.ctx.addCookies(cookies);
      await own.pg.goto(base + '/next.html#setup');
      await own.pg.waitForSelector('#nxset-access', { state: 'visible', timeout: 10000 });
      await own.pg.click('#nxset-access');
      await own.pg.waitForSelector('#nxpg-access:not([hidden])');
      await own.pg.waitForSelector('#nxacaskseg button[data-v="true"][aria-pressed="true"]', { timeout: 8000 });
      await own.pg.click('#nxacaskseg button[data-v="false"]');
      await own.pg.waitForSelector('#nxacaskseg button[data-v="false"][aria-pressed="true"]', { timeout: 8000 });
      await textIs(own.pg, '#nxacmsg', /Devices cannot ask to join/);
      const ask = await fresh(390, 844);
      const hello = ask.pg.waitForResponse((r) => /\/api\/hello$/.test(r.url()));
      await ask.pg.goto(base + '/next.html');
      await shown(ask.pg);
      assert.strictEqual((await (await hello).json()).ask, false);
      await pause(300);
      assert.strictEqual(await ask.pg.getAttribute('#nxcaskbox', 'data-off'), '', 'not offered while off');
      assert.strictEqual(await ask.pg.isVisible('#nxaskgo'), false);
      const st = await ask.pg.evaluate(() => fetch('/api/access/ask', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: '{"name":"x"}' }).then((r) => r.status));
      assert.strictEqual(st, 403, 'the node refuses while off');
      await own.pg.click('#nxacaskseg button[data-v="true"]');
      await own.pg.waitForSelector('#nxacaskseg button[data-v="true"][aria-pressed="true"]', { timeout: 8000 });
      // On, pressed while on, ends an Owner's 15 min; the row says the stop and the node's hold in its own room
      assert.strictEqual((await post('/api/access/asks/pause', {})).status(), 200);
      await own.pg.reload();
      await own.pg.waitForSelector('#nxset-access', { state: 'visible', timeout: 10000 });
      await own.pg.click('#nxset-access');
      await textIs(own.pg, '#nxacjoin', /Requests stopped for 15 min/);
      const rowAt = await boxes(own.pg, ['#nxacjoin']);
      await own.pg.click('#nxacaskseg button[data-v="true"]');
      await textIs(own.pg, '#nxacjoin', /A device with no code asks; an Owner lets it in/);
      assert.strictEqual((await (await admin.request.get(base + '/api/access')).json()).ask.paused, 0, 'the stop is over');
      const sent = [];
      await own.pg.route('**/api/access', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const resp = await route.fetch();
        const j = await resp.json();
        j.ask = Object.assign({}, j.ask, { held: 480 });
        return route.fulfill({ response: resp, json: j });
      });
      own.pg.on('request', (r) => { if (/\/api\/access\/asks\/switch$/.test(r.url())) sent.push(r.postDataJSON()); });
      await own.pg.reload();
      await own.pg.waitForSelector('#nxset-access', { state: 'visible', timeout: 10000 });
      await own.pg.click('#nxset-access');
      await textIs(own.pg, '#nxacjoin', /Held for 8 min after 3 requests nobody let in/);
      assert.deepStrictEqual(await boxes(own.pg, ['#nxacjoin']), rowAt, 'the row keeps its room');
      await own.pg.click('#nxacaskseg button[data-v="true"]');
      await pause(800);
      assert.deepStrictEqual(sent, [{ on: true }], 'On while on and held is sent: it ends the hold');
      await own.pg.unroute('**/api/access');
      await ask.ctx.close();
      await own.ctx.close();
    }

    // -- the classic panel is frozen: no Ask to join there --
    for (const f of ['/app.js', '/']) {
      const text = await (await admin.request.get(base + f)).text();
      assert(!/access\/ask|Ask to join|asks to join/.test(text), 'the classic panel has no Ask to join: ' + f);
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'Ask to join breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'Ask to join printed problems: ' + problems.join('; '));
  } finally {
    for (const ctx of contexts) await ctx.close().catch(() => {});
    for (const id of made) await post('/api/devices/revoke', { id }).catch(() => {});
    await post('/api/access/asks/switch', { on: true }).catch(() => {});
    await post('/api/access/cancel', { all: true }).catch(() => {});
    await admin.close().catch(() => {});
  }
}

module.exports = { check };
