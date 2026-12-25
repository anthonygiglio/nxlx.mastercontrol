// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// Ask to join (D175) in the new panel, both sides. The asking device: under Connect, "or" and Ask to join, whose room is
// kept before hello answers; tapping it shows the waiting view in the form's place (the title, the line, the two digit
// number, WAITING, the name and the time left, Cancel), and nothing in it moves while it waits; let in as a Guest, an
// Operator or an Owner it says "Connected as ..." and the panel opens; refused, run out or cancelled it says so and goes
// back to the form. The request secret is in no address and in no storage. An Owner's panel: a popup from the top that
// fills the window, who asks, the same number, Guest, Operator, Owner and Refuse in that order, a guard against a tap
// that was meant for the page, Owner asked once more in the place of its row (nothing moves), several requests one at a
// time with "1 of N", another Owner answering first (the status line says who let whom in, or refused), Later and
// Escape. An Operator and a Guest never see the popup. The Owner's switch under Users and access hides the button and
// the node refuses. The classic panel has none of it. Widths 390x844, 852x393, 820x1180 and 1440x900; nothing under the
// bottom safe area; a Home Screen app on a phone (html[data-home="phone"]). Every device paired here is removed again.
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
  // the 401 of a device that is not paired, and the 403 and 404 answers asked for below, are on purpose
  const expected = /status of (401|403|404|409|429)/;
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
  const sheetUp = async (pg) => { await pg.waitForSelector('#nxasksheet:not([hidden])', { timeout: 8000 }); await pause(900); };      // (past the popup's guard)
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
  try {
    assert.strictEqual((await (await post('/api/access/asks/switch', { on: true })).json()).ask.enabled, true, 'on to start with');

    // -- every frame: the asking side and the Owner's popup, one role (or Refuse) each --
    for (const [i, [w, h]] of FRAMES.entries()) {
      const at = w + 'x' + h + ': ', answer = ['view', 'live', 'full', 'refuse'][i], name = 'Ask test ' + w;
      const own = await ownerPage(w, h);
      if (i === 0) await own.pg.evaluate(() => document.documentElement.setAttribute('data-home', 'phone'));     // (a Home Screen app on a phone)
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
      // the secret: in the bodies only, never in an address or in storage
      const kept = await ask.pg.evaluate(() => location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + document.cookie + document.documentElement.outerHTML);
      assert(!kept.includes(secret), at + 'the secret is not in the address, the storage or the page');
      assert(!urls.some((u) => u.includes(secret)), at + 'nor in an address asked for');

      // the Owner's popup
      await sheetUp(own.pg);
      const fill = await fills(own.pg);
      assert.deepStrictEqual(fill.slice(0, 4), [0, 0, fill[4], fill[5]], at + 'the popup fills the window from the top');
      assert.strictEqual(await own.pg.textContent('#nxaskhead'), 'A device asks to join');
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '1 of 1');
      assert.strictEqual(await own.pg.textContent('#nxaskname'), name);
      assert.strictEqual(await own.pg.textContent('#nxaskwhat'), 'Chrome · on this network', at + 'what the node knows of it');
      assert.strictEqual(await own.pg.textContent('#nxasknum'), number, at + 'the same number');
      assert.strictEqual(await own.pg.textContent('#nxaskhint'), 'Check the number on their screen, then pick what they may do.');
      const btns = await own.pg.evaluate(() => Array.from(document.querySelectorAll('#nxaskroles .nx-askrole, #nxaskrefuse')).filter((b) => b.getClientRects().length).map((b) => [b.id, b.textContent]));
      assert.deepStrictEqual(btns, [['nxaskview', 'GuestWatch only'], ['nxasklive', 'OperatorPlay, Library and Control'], ['nxaskfull', 'OwnerEverything, with Setup'], ['nxaskrefuse', 'Refuse']], at + 'the roles in order, then Refuse');
      const tops = await own.pg.evaluate(() => ['nxaskview', 'nxasklive', 'nxaskfull', 'nxaskrefuse'].map((id) => document.getElementById(id).getBoundingClientRect().top));
      assert.deepStrictEqual(tops.slice().sort((a, b) => a - b), tops, at + 'one under the other');
      assert.strictEqual(await own.pg.getAttribute('#nxaskrefuse', 'class'), 'nx-btn nx-danger nx-askno', at + 'Refuse is the danger outline');
      assert.strictEqual(await own.pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'the popup is not wider than the window');
      assert.strictEqual(await footClear(own.pg, '#nxasksheet .nx-scroll', '#nxaskmsg'), true, at + 'the popup\'s last line is above the bottom safe area');
      // its keys: Tab stays in it
      for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await own.pg.keyboard.press(key);
        assert.strictEqual(await own.pg.evaluate(() => document.getElementById('nxasksheet').contains(document.activeElement)), true, at + key + ' stays in the popup');
      }
      const sheetBoxes = await boxes(own.pg, SHEET);
      if (answer === 'full') {
        // Owner asks once more, in the place of its row: Keep goes back, the second time lets it in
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
      await textIs(own.pg, '#nxstatus', answer === 'refuse' ? new RegExp('^Refused ' + name + '\\.$') : new RegExp('^Let ' + name + ' in as ' + WORD[answer] + '\\.$'));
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
      await own.ctx.close();
      await ask.ctx.close();
    }

    // -- the guard: the popup that comes up by itself takes no tap for a moment --
    {
      const own = await ownerPage(390, 844);
      const ask = await fresh(390, 844);
      await ask.pg.goto(base + '/next.html');
      await offered(ask.pg);
      await ask.pg.fill('#nxdevname', 'Guard test');
      await ask.pg.click('#nxaskgo');
      await ask.pg.waitForSelector('#nxcwait:not([hidden])');
      const answers = [];
      own.pg.on('request', (r) => { if (/\/api\/access\/asks\/answer$/.test(r.url())) answers.push(r.url()); });
      await own.pg.waitForSelector('#nxasksheet:not([hidden])', { timeout: 8000 });
      await own.pg.evaluate(() => { document.getElementById('nxaskview').click(); document.getElementById('nxaskrefuse').click(); });
      await pause(300);
      assert.deepStrictEqual(answers, [], 'a tap as it comes up answers nothing');
      // the asker cancels: back to the form; the Owner's popup closes and the line says so
      await ask.pg.click('#nxcwaitcancel');
      await ask.pg.waitForSelector('#nxcform:not([hidden])');
      await textIs(ask.pg, '#nxconnectmsg', /^You stopped asking\.$/);
      await sheetGone(own.pg);
      await textIs(own.pg, '#nxstatus', /^Guard test stopped asking\.$/);
      assert.deepStrictEqual(answers, []);
      await own.ctx.close();
      await ask.ctx.close();
    }

    // -- nobody answered, and a refusal by the node (made up here, so no request is left on the node) --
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
      // too many at once: the node's answer in the form's line, and the form stays
      await ask.pg.unroute('**/api/access/ask');
      await ask.pg.route('**/api/access/ask', (route) => route.fulfill({ status: 429, contentType: 'application/json',
        body: JSON.stringify({ error: '3 devices are asking already; try again in a minute', retry_after: 61 }) }));
      const before = await boxes(ask.pg, CONTROLS);
      await ask.pg.click('#nxaskgo');
      await textIs(ask.pg, '#nxconnectmsg', /^3 devices are asking already; try again in a minute\. Try again in 61 seconds\.$/);
      assert.deepStrictEqual(await boxes(ask.pg, CONTROLS), before, 'a refusal moves nothing');
      assert.strictEqual(await ask.pg.isVisible('#nxcwait'), false);
      await ask.ctx.close();
    }

    // -- several requests, one at a time; another Owner answers first; Later and Escape (the node's list made up here) --
    {
      const own = await ownerPage(390, 844);
      const R = (id, name, number, ownerOk) => ({ id, name, browser: 'Safari', where: 'on this network', number, seconds_left: 100, owner: ownerOk });
      let fake = { open: [R('a1', 'Phone A', 12, true), R('b2', 'Phone B', 34, false)], done: [] };
      await own.pg.route('**/api/status', async (route) => {
        const resp = await route.fetch();
        const j = await resp.json();
        j.asks = fake;
        return route.fulfill({ response: resp, json: j });
      });
      let reply = null;
      const answered = [];
      await own.pg.route('**/api/access/asks/answer', (route) => { answered.push(route.request().postDataJSON()); return route.fulfill(reply()); });
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '1 of 2', 'one at a time, with how many');
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone A', 'the oldest first');
      assert.strictEqual(await own.pg.textContent('#nxasknum'), '12');
      reply = () => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ done: { how: 'let in', name: 'Phone A', role: 'view', by: 'new panel test' }, asks: { open: fake.open, done: [] } }) });
      fake = { open: [fake.open[1]], done: [] };
      await own.pg.click('#nxaskview');
      await textIs(own.pg, '#nxaskname', /^Phone B$/);
      assert.deepStrictEqual(answered[0], { id: 'a1', answer: 'view' });
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '1 of 1');
      await textIs(own.pg, '#nxstatus', /^Let Phone A in as Guest\.$/);
      // a device that asked over http:// on a node whose owner access is https-only: no Owner
      assert.strictEqual(await own.pg.isDisabled('#nxaskfull'), true, 'no Owner for it');
      assert.strictEqual(await own.pg.textContent('#nxaskfull i'), 'Not for a device that asked over http://');
      // another Owner refuses it first: the popup closes and the line says who
      fake = { open: [], done: [{ id: 'b2', name: 'Phone B', how: 'refused', by: 'Owner phone' }] };
      await sheetGone(own.pg);
      await textIs(own.pg, '#nxstatus', /^Owner phone refused Phone B\.$/);
      // and one let in by another Owner while this one was answering: the node's 409 says how it ended
      fake = { open: [R('c3', 'Phone C', 56, true)], done: [] };
      await sheetUp(own.pg);
      reply = () => ({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'this request was answered already', done: { id: 'c3', name: 'Phone C', how: 'let in', role: 'live', by: 'Owner phone' } }) });
      await own.pg.click('#nxaskview');
      await textIs(own.pg, '#nxstatus', /^Owner phone let Phone C in as Operator\.$/);
      fake = { open: [], done: [{ id: 'c3', name: 'Phone C', how: 'let in', role: 'live', by: 'Owner phone' }] };
      await sheetGone(own.pg);
      // Later: away until a new request comes; Escape does the same
      fake = { open: [R('d4', 'Phone D', 78, true)], done: [] };
      await sheetUp(own.pg);
      await own.pg.click('#nxasklater');
      await sheetGone(own.pg);
      await pause(2200);
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), false, 'Later keeps it away');
      fake = { open: [R('d4', 'Phone D', 78, true), R('e5', 'Phone E', 90, true)], done: [] };
      await sheetUp(own.pg);
      assert.strictEqual(await own.pg.textContent('#nxaskname'), 'Phone E', 'a new request opens it again');
      assert.strictEqual(await own.pg.textContent('#nxaskof'), '2 of 2');
      await own.pg.keyboard.press('Escape');
      await sheetGone(own.pg);
      // a question for Owner ends with Escape first, and the popup stays
      fake = { open: [R('f6', 'Phone F', 21, true)], done: [] };
      await sheetUp(own.pg);
      await own.pg.click('#nxaskfull');
      await own.pg.waitForSelector('#nxaskownerq:not([hidden])');
      await own.pg.keyboard.press('Escape');
      await own.pg.waitForSelector('#nxaskfull', { state: 'visible' });
      assert.strictEqual(await own.pg.isVisible('#nxasksheet'), true, 'Escape keeps first');
      assert.strictEqual(answered.length, 2, 'only the two answers above were sent');
      await own.ctx.close();
    }

    // -- an Operator and a Guest never see the popup, and the node refuses their answer --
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
        assert.strictEqual(await who.pg.isVisible('#nxasksheet'), false, WORD[role] + ' never sees the popup');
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
