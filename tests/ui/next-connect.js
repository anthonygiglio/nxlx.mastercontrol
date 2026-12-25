// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Connect screen (D174), for a device that is not paired: the place bar says Connect and the node's
// name; one code of 6 boxes, a device name, one Connect button and a message line; "Locked out?" opens a popup from
// the top with a recovery code and the other ways in. Checked here: at 390x844, 852x393,
// 820x1180 and 1440x900 nothing is wider than the window, nothing sits under the bottom safe area, and the popup
// fills the window from the top; the message line keeps its room, so an error moves no control (bounding boxes before
// and after); a wrong code, too many tries (retry_after), the PIN refused over http:// (the https-only case); the
// node's own answers: an Owner with the PIN and an Operator with a code, each "Connected as ...", then the panel; a
// code from a scanned QR code, opened here or through the classic panel; the popup's rules for a recovery code; over
// http:// with owner access https-only the popup's field gives way to the secure address, and nothing moves when
// hello answers; a hello that fails keeps the field shut, with Try again; a PIN from a QR code is not sent before
// hello has answered nor over http:// on such a node; an address that is not https:// is never a link; Escape and
// Tab in the popup; the typed code is cleared after a pairing; the line of a saved app (D151); the name a device is
// given. Every device paired here is removed
// again, and the code made here is ended.
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = [[390, 844], [852, 393], [820, 1180], [1440, 900]];
const CONTROLS = ['#nxcode', '#nxdevname', '#nxconnectgo', '#nxconnectmsg', '#nxcaskbox', '#nxlockedopen'];

async function check({ browser, base, cookies, pin }) {
  assert(/^[0-9]{6}$/.test(pin || ''), 'the harness PIN has 6 digits (D174)');
  const problems = [];
  // the 401 of a device not paired, the 403 of a wrong code, the 429 and 403 answers made up below and the hello
  // that is made to fail are on purpose
  const expected = /status of (401|403|429)|net::ERR_FAILED/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const owner = await browser.newContext();
  await owner.addCookies(cookies);
  const post = (path, body) => owner.request.post(base + path, { data: body, headers: HEADERS });
  const made = [];                       // the devices paired here, removed at the end
  const fresh = async (w, h, opts) => {
    const ctx = await browser.newContext(Object.assign({ viewport: { width: w, height: h } }, opts || {}));
    const pg = await ctx.newPage();
    watch(pg, 'connect ' + w + 'x' + h);
    return { ctx, pg };
  };
  const shown = (pg) => pg.waitForSelector('#nxconnect:not([hidden])', { timeout: 10000 });
  const boxes = (pg, sels) => pg.evaluate((s) => s.map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [q, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }), sels || CONTROLS);
  const msg = (pg, id) => pg.textContent(id || '#nxconnectmsg');
  const msgIs = (pg, re, id) => pg.waitForFunction(([r, i]) => new RegExp(r).test(document.querySelector(i).textContent), [re.source, id || '#nxconnectmsg'], { timeout: 8000 })
    .catch(async () => { throw new Error('the message line should match ' + re + ', it says ' + JSON.stringify(await msg(pg, id))); });
  const typeCode = async (pg, digits, box) => {
    for (let i = 0; i < digits.length; i++) await pg.fill('#' + (box || 'nxcode') + '-' + (i + 1), digits[i]);
  };
  const codeOf = (pg, box) => pg.evaluate((b) => Array.from(document.querySelectorAll('#' + b + ' input')).map((x) => x.value).join(''), box || 'nxcode');
  try {
    // -- every frame: the screen, the room of each line, nothing under the bottom safe area, the popup from the top --
    for (const [w, h] of FRAMES) {
      const { ctx, pg } = await fresh(w, h);
      await pg.goto(base + '/next.html');
      await shown(pg);
      const at = w + 'x' + h + ': ';
      assert.strictEqual(new URL(pg.url()).pathname, '/next.html', at + 'it stays on the new panel');
      assert.strictEqual(await pg.textContent('#nxname'), 'Connect', at + 'the place bar');
      assert.strictEqual(await pg.textContent('#nxcnode'), '127.0.0.1', at + 'the node by the name it was opened with');
      for (const sel of ['#nxnode', '#nxstatus', '#nxmain', '#nxfoot', '#nxtabs']) assert.strictEqual(await pg.isVisible(sel), false, at + sel + ' is not there');
      assert.strictEqual(await pg.locator('#nxcode input').count(), 6, at + 'six boxes');
      assert.strictEqual(await pg.textContent('#nxcodehint'), 'The 6 digit code on the node\'s screen, or one an Owner shows you.');
      assert.strictEqual(await pg.inputValue('#nxdevname'), 'Device', at + 'a browser that says nothing of itself is a Device');
      assert.strictEqual(await pg.textContent('#nxconnectgo'), 'Connect');
      assert.strictEqual(await pg.locator('#nxcform button').count(), 3, at + 'Connect, Ask to join and Locked out? are the only buttons of the form (D175)');
      assert.strictEqual(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'nothing is wider than the window');
      // the bottom safe area (the home indicator, Safari's own bar): the last row stays above it when scrolled down
      await pg.evaluate(() => document.documentElement.style.setProperty('--nx-sa-b', '34px'));
      const foot = await pg.evaluate(() => {
        const c = document.getElementById('nxconnect');
        c.scrollTop = c.scrollHeight;
        const r = document.getElementById('nxlockedopen').getBoundingClientRect();
        return { bottom: r.bottom, room: window.innerHeight - 34 };
      });
      assert(foot.bottom <= foot.room + 0.5, at + 'Locked out? is above the bottom safe area: ' + JSON.stringify(foot));
      await pg.evaluate(() => { document.getElementById('nxconnect').scrollTop = 0; });
      // an error answers in the line kept for it: no control moves
      const before = await boxes(pg);
      await pg.click('#nxconnectgo');
      await msgIs(pg, /^Type the 6 digit code\.$/);
      assert.strictEqual(await pg.getAttribute('#nxconnectmsg', 'class'), 'nx-note nx-cmsg nx-err');
      assert.deepStrictEqual(await boxes(pg), before, at + 'an error moves nothing');
      // too many tries: the node's retry_after (an answer made up here, so the node's own count is not touched)
      await pg.route('**/api/pair', (route) => route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'too many attempts', retry_after: 42 }) }));
      await typeCode(pg, '123456');
      await pg.click('#nxconnectgo');
      await msgIs(pg, /^Too many tries\. Try again in 42 seconds\.$/);
      assert.deepStrictEqual(await boxes(pg), before, at + 'a long error moves nothing');
      await pg.unroute('**/api/pair');
      // the PIN over http:// while owner access is https-only: the node replaced it; the line names the secure address
      await pg.route('**/api/pair', (route) => route.fulfill({ status: 403, contentType: 'application/json',
        body: JSON.stringify({ error: 'the PIN pairs an owner over the secure connection only', https: 'https://nxlx-node-01.local/', pin_replaced: true }) }));
      await pg.click('#nxconnectgo');
      await msgIs(pg, /crossed the network in the clear, so the node made a new one/);
      assert.strictEqual(await pg.getAttribute('#nxconnectmsg a', 'href'), 'https://nxlx-node-01.local/');
      assert.deepStrictEqual(await boxes(pg), before, at + 'the https answer moves nothing');
      const link = await pg.evaluate(() => { const m = document.getElementById('nxconnectmsg').getBoundingClientRect(), a = document.querySelector('#nxconnectmsg a').getBoundingClientRect(); return a.bottom <= m.bottom + 0.5 && a.top >= m.top - 0.5; });
      assert.strictEqual(link, true, at + 'the address is read whole in the line');
      await pg.unroute('**/api/pair');
      // Locked out?: a popup from the top that fills the window, the recovery code and the help
      await pg.click('#nxlockedopen');
      await pg.waitForSelector('#nxlocked:not([hidden])');
      const sheet = await pg.evaluate(() => { const r = document.getElementById('nxlocked').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height), window.innerWidth, window.innerHeight]; });
      assert.deepStrictEqual(sheet.slice(0, 4), [0, 0, sheet[4], sheet[5]], at + 'the popup fills the window from the top');
      assert.strictEqual(await pg.getAttribute('#nxlockedopen', 'aria-expanded'), 'true');
      await pg.waitForSelector('#nxreccode', { state: 'visible' });
      assert.strictEqual(await pg.locator('#nxlocked .nx-digits').count(), 0, at + 'no field for a 4 digit PIN');
      const help = await pg.textContent('#nxlocked');
      for (const words of ['nxlx-recover', 'sudo nxlx-pin', 'factory reset', 'Recovery code']) assert(help.includes(words), at + 'the popup says ' + words);
      assert.strictEqual(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, at + 'the popup is not wider than the window');
      // its keys, as every popup's: Tab stays in it, both ways round, and Escape closes it
      for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await pg.keyboard.press(key);
        assert.strictEqual(await pg.evaluate(() => document.getElementById('nxlocked').contains(document.activeElement)), true, at + key + ' stays in the popup');
      }
      await pg.keyboard.press('Escape');
      await pg.waitForSelector('#nxlocked', { state: 'hidden' });
      assert.strictEqual(await pg.evaluate(() => document.activeElement && document.activeElement.id), 'nxlockedopen', at + 'the focus goes back to the row');
      await ctx.close();
    }

    // -- the node's own answers, at 390: a wrong code, the PIN (an Owner), a code (an Operator) --
    {
      const { ctx, pg } = await fresh(390, 844);
      await pg.goto(base + '/next.html');
      await shown(pg);
      const before = await boxes(pg);
      await typeCode(pg, pin === '000000' ? '111111' : '000000');
      await pg.click('#nxconnectgo');
      await msgIs(pg, /^That code is wrong or has expired\.$/);
      assert.deepStrictEqual(await boxes(pg), before, 'the node\'s refusal moves nothing');
      await typeCode(pg, pin);
      await pg.fill('#nxdevname', 'connect test owner');
      const pairs = [];
      pg.on('request', (r) => { if (r.method() === 'POST' && /\/api\/pair$/.test(r.url())) pairs.push(r.postDataJSON()); });
      await pg.click('#nxconnectgo');
      await msgIs(pg, /^Connected as Owner\. Opening the panel\.$/);
      assert.deepStrictEqual(Object.keys(pairs[0]).sort(), ['name', 'pin', 'tz'], 'the classic panel\'s own call');
      assert.strictEqual(pairs[0].name, 'connect test owner');
      await pg.waitForSelector('#nxconnect', { state: 'hidden', timeout: 5000 });
      await pg.waitForSelector('#nxnode', { state: 'visible' });
      assert.strictEqual(await codeOf(pg), '', 'the typed code is not left in the page');
      assert.strictEqual(await pg.inputValue('#nxreccode'), '', 'nor a recovery code');
      assert.strictEqual(await pg.textContent('#nxname'), 'Play', 'the panel opens');
      await pg.waitForFunction(() => /^(Connected as Owner\.|Ready\.)/.test(document.getElementById('nxstatus').textContent), null, { timeout: 8000 });
      const me = await pg.evaluate(() => fetch('/api/status').then((r) => r.json()));
      assert.strictEqual(me.device.role, 'full');
      made.push(me.device.id);
      await ctx.close();

      const r = await post('/api/access/code', { role: 'live', minutes: 5, uses: 1 });
      assert.strictEqual(r.status(), 200, 'an Owner makes an Operator code');
      const code = (await r.json()).codes.filter((c) => c.role === 'live')[0].code;
      assert.notStrictEqual(code, pin, 'a code is never the PIN');
      const op = await fresh(390, 844);
      await op.pg.goto(base + '/next.html');
      await shown(op.pg);
      await typeCode(op.pg, code);
      await op.pg.click('#nxconnectgo');
      await msgIs(op.pg, /^Connected as Operator\. Opening the panel\.$/);
      await op.pg.waitForSelector('#nxnode', { state: 'visible', timeout: 5000 });
      made.push((await op.pg.evaluate(() => fetch('/api/status').then((x) => x.json()))).device.id);
      await op.ctx.close();
    }

    // -- a scanned QR code: here, and through the classic panel of a browser that chose this one --
    {
      const { ctx, pg } = await fresh(390, 844);
      await pg.goto(base + '/next.html#code=314159');
      await shown(pg);
      assert.strictEqual(await codeOf(pg), '314159', 'the code is in its boxes');
      assert(!/code|pin/.test(new URL(pg.url()).hash), 'and out of the address');
      assert.strictEqual(await msg(pg), 'Code read from the QR code. Tap Connect.');
      await ctx.close();
      const viaClassic = await fresh(390, 844);
      await viaClassic.ctx.addInitScript(() => { try { localStorage.setItem('mctl.panel', 'next'); } catch (e) { /* none */ } });
      await viaClassic.pg.goto(base + '/#pin=271828');
      await viaClassic.pg.waitForURL((u) => u.pathname === '/next.html', { timeout: 10000 });
      await shown(viaClassic.pg);
      assert.strictEqual(await codeOf(viaClassic.pg), '271828', 'a 6 digit PIN from the node\'s QR code goes in the same boxes');
      assert(!/code|pin/.test(new URL(viaClassic.pg.url()).hash), 'out of the address');
      await viaClassic.ctx.close();
    }

    // -- the popup's rules for a recovery code, and nothing moves for them --
    {
      const { ctx, pg } = await fresh(390, 844);
      await pg.goto(base + '/next.html');
      await shown(pg);
      await pg.click('#nxlockedopen');
      await pg.waitForSelector('#nxreccode', { state: 'visible' });
      const parts = ['#nxrecbox', '#nxlockedmsg'];
      const before = await boxes(pg, parts);
      await pg.fill('#nxreccode', 'abcd');
      assert.strictEqual(await pg.inputValue('#nxreccode'), 'ABCD', 'typed in capitals');
      await pg.click('#nxrecgo');
      await msgIs(pg, /^Type the 12 character code from your paper/, '#nxlockedmsg');
      await pg.fill('#nxreccode', 'ABCD-EFGH-JK0M');
      await pg.click('#nxrecgo');
      await msgIs(pg, /never have 0, O, 1, I or L/, '#nxlockedmsg');
      assert.deepStrictEqual(await boxes(pg, parts), before, 'the popup\'s errors move nothing');
      // the back key closes the popup and stays on the Connect screen
      await pg.goBack();
      await pg.waitForSelector('#nxlocked', { state: 'hidden', timeout: 5000 });
      assert.strictEqual(new URL(pg.url()).pathname, '/next.html');
      await ctx.close();
    }

    // -- over http:// with owner access https-only: the secure address in the place of the fields, nothing moves --
    {
      const { ctx, pg } = await fresh(390, 844);
      let answer = null;
      const hello = new Promise((r) => { answer = r; });
      await pg.route('**/api/hello', async (route) => {
        await hello;
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'nxlx.mastercontrol', paired: false, board: 'x86', remote: false, owner_https_only: true, https: 'https://nxlx-node-01.local/' }) });
      });
      const sent = [];
      pg.on('request', (r) => { if (/\/api\/pair$/.test(r.url())) sent.push(r.url()); });
      await pg.goto(base + '/next.html');
      await shown(pg);
      await pg.click('#nxlockedopen');
      await pg.waitForSelector('#nxrecwait', { state: 'visible' });
      assert.strictEqual(await pg.isVisible('#nxreccode'), false, 'no field before the node has said how it takes owner codes');
      const parts = ['#nxrecbox', '#nxlockedmsg'];
      const before = await boxes(pg, parts);
      answer();
      await pg.waitForSelector('#nxrechttps', { state: 'visible' });
      assert.strictEqual(await pg.isVisible('#nxreccode'), false, 'no recovery code field over http://');
      assert.strictEqual(await pg.getAttribute('#nxrechttps a', 'href'), 'https://nxlx-node-01.local/');
      assert(/in the clear/.test(await pg.textContent('#nxrechttps')), 'one sentence why');
      assert.deepStrictEqual(await boxes(pg, parts), before, 'the answer of hello moves nothing');
      await pg.click('#nxlockedclose');
      assert(/in the clear/.test(await msg(pg)), 'the Connect screen says it for the PIN');
      assert.strictEqual(await pg.getAttribute('#nxconnectmsg a', 'href'), 'https://nxlx-node-01.local/');
      assert.deepStrictEqual(sent, [], 'nothing was sent');
      await ctx.close();
    }

    // -- hello does not answer: the recovery code stays shut, and a PIN from a QR code is not sent; then hello says
    // owner codes are https-only: the PIN is still not sent, the secure address is given in its place --
    {
      const { ctx, pg } = await fresh(390, 844);
      let how = 'fail';
      const HTTPS_ONLY = { name: 'nxlx.mastercontrol', paired: false, board: 'x86', remote: false, owner_https_only: true, https: 'https://nxlx-node-01.local/' };
      await pg.route('**/api/hello', (route) => (how === 'fail' ? route.abort()
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(HTTPS_ONLY) })));
      const sent = [];
      pg.on('request', (r) => { if (/\/api\/pair$/.test(r.url())) sent.push(r.url()); });
      await pg.goto(base + '/next.html#pin=271828');
      await shown(pg);
      assert.strictEqual(await codeOf(pg), '271828');
      await pg.click('#nxlockedopen');
      await pg.waitForSelector('#nxrecretry', { state: 'visible' });
      assert.strictEqual(await pg.textContent('#nxrecwait'), 'Could not ask the node.');
      assert.strictEqual(await pg.isVisible('#nxreccode'), false, 'no recovery code field while the node has not said how it takes them');
      const parts = ['#nxrecbox', '#nxlockedmsg'];
      const before = await boxes(pg, parts);
      await pg.keyboard.press('Escape');
      await pg.waitForSelector('#nxlocked', { state: 'hidden' });
      await pg.click('#nxconnectgo');
      await msgIs(pg, /^Could not ask the node\. Try again\.$/);
      assert.deepStrictEqual(sent, [], 'the PIN is not sent before hello has answered');
      how = 'https-only';
      await pg.click('#nxlockedopen');
      await pg.click('#nxrecretry');
      await pg.waitForSelector('#nxrechttps', { state: 'visible' });
      assert.deepStrictEqual(await boxes(pg, parts), before, 'Try again and its answer move nothing');
      assert.strictEqual(await pg.isVisible('#nxreccode'), false, 'and over http:// the field stays shut');
      await pg.click('#nxlockedclose');
      await msgIs(pg, /This is the Owner PIN\. Over http:\/\/ it is not sent/);
      await pg.click('#nxconnectgo');
      await msgIs(pg, /This is the Owner PIN\. Over http:\/\/ it is not sent/);
      assert.strictEqual(await pg.getAttribute('#nxconnectmsg a', 'href'), 'https://nxlx-node-01.local/');
      assert.deepStrictEqual(sent, [], 'nor over http:// on a node that takes owner codes over https:// only');
      await ctx.close();
    }

    // -- an address from the node that is not an https:// one is never a link --
    {
      const { ctx, pg } = await fresh(390, 844);
      await pg.route('**/api/hello', (route) => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ name: 'nxlx.mastercontrol', paired: false, board: 'x86', remote: false, owner_https_only: true, https: 'javascript:alert(1)' }) }));
      await pg.goto(base + '/next.html');
      await shown(pg);
      await pg.click('#nxlockedopen');
      await pg.waitForSelector('#nxrechttps', { state: 'visible' });
      assert.strictEqual(await pg.locator('#nxlocked a').count(), 0, 'no link in the popup');
      assert(/the node's https:\/\/ address/.test(await pg.textContent('#nxrechttps')), 'its words without a link');
      assert.strictEqual(await pg.isVisible('#nxreccode'), false, 'the field stays shut');
      await pg.keyboard.press('Escape');
      assert.strictEqual(await pg.locator('#nxconnect a').count(), 0, 'no link on the screen either');
      await ctx.close();
    }

    // -- in a saved app's window: why it asks again (D151); the name an iPhone is given --
    {
      const { ctx, pg } = await fresh(390, 844, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
      await ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }); });
      await pg.goto(base + '/next.html');
      await shown(pg);
      assert.strictEqual(await pg.inputValue('#nxdevname'), 'iPhone');
      await pg.waitForSelector('#nxappnote', { state: 'visible' });
      assert(/keeps its own sign-in/.test(await pg.textContent('#nxappnote')));
      await ctx.close();
      const names = [['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36', 'Android phone'],
        ['Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/126 like Chrome/126.0 Safari/537.36', 'Android tablet'],
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'Mac'],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'Windows PC']];
      for (const [ua, word] of names) {
        const one = await fresh(390, 844, { userAgent: ua });
        await one.pg.goto(base + '/next.html');
        await shown(one.pg);
        assert.strictEqual(await one.pg.inputValue('#nxdevname'), word, ua);
        await one.ctx.close();
      }
      const pad = await fresh(820, 1180, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', hasTouch: true });
      await pad.ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5, configurable: true }); });
      await pad.pg.goto(base + '/next.html');
      await shown(pad.pg);
      assert.strictEqual(await pad.pg.inputValue('#nxdevname'), 'iPad', 'an iPad says it is a Mac with a touch screen');
      await pad.ctx.close();
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'the Connect screen breaks the policy of its page: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'the Connect screen printed problems: ' + problems.join('; '));
  } finally {
    for (const id of made) await post('/api/devices/revoke', { id }).catch(() => {});
    await post('/api/access/cancel', { role: 'live' }).catch(() => {});
    await owner.close().catch(() => {});
  }
}

module.exports = { check };
