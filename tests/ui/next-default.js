// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The node's address opens the new panel by default (D178), against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner (every step opens a browser of its own, so no step moves another)
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it.
//
// What is held: a browser with no choice that opens / lands on the new panel, and nothing of the classic panel had a
// box on the way (the same watch sees the classic panel drawn where it stays, so it is not blind); a reload of / does
// the same; the old value "next" lands there too, and a value that is neither "classic" nor "next" counts as none; a
// browser that chose the classic panel (/#classic) keeps it on later visits, and its Setup card "New panel" goes back
// and keeps "next"; a Pi 3 opens the new panel too (D179), paired or not, its classic Setup card says the same as
// any node's, and a Pi 3 browser that chose the classic panel keeps it; a node without the new page (404) opens the classic panel; a device that is not paired gets the new panel's
// Connect screen, with a scanned #code= or #pin= in its boxes, or the classic pairing page with the code when it chose
// the classic panel; support through the tunnel that is not signed in gets the classic Remote support screen; a visit
// from the new panel (/#classic=<page>) has its Back to the new panel and leaves the default as it was.
'use strict';

const assert = require('assert');

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Put in every page of a browser before its scripts: on the classic page (/) it notes, in this tab's sessionStorage,
// that it watched, and whether any element in the classic panel's #app ever had a box, at every change of the page
// and at every frame, until the page is left.
function watchClassic() {
  /* eslint-disable no-undef */
  if (location.pathname !== '/') return;
  try { sessionStorage.setItem('t.watched', '1'); } catch (e) { return; }
  const look = () => {
    const app = document.getElementById('app');
    if (!app) return;
    const seen = Array.from(app.querySelectorAll('*')).some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    // (and the classic page's own https notice, which is put on the body, D79)
    if (seen || document.getElementById('httpsnotice')) try { sessionStorage.setItem('t.painted', '1'); } catch (e) { /* none */ }
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true });
  const frame = () => { look(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  /* eslint-enable no-undef */
}

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // 401: a device that is not paired; 404: the node without the new page, on purpose; 503: the classic panel asks for
  // the sound, which this harness has not got
  // the https-only refusal (403) and the script that never arrives (ERR_FAILED) are provoked below
  const expected = /status of (401|403|404|503)|net::ERR_FAILED/;
  const opened = [];
  const fresh = async (opts) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    opened.push(ctx);
    if (opts && opts.paired) await ctx.addCookies(cookies);
    if (opts && opts.choice !== undefined) await ctx.addInitScript((v) => { try { if (!sessionStorage.getItem('t.set')) { localStorage.setItem('mctl.panel', v); sessionStorage.setItem('t.set', '1'); } } catch (e) { /* none */ } }, opts.choice);
    await ctx.addInitScript(watchClassic);
    const pg = await ctx.newPage();
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push((opts && opts.who) + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push((opts && opts.who) + ' pageerror: ' + e.message));
    return { ctx, pg };
  };
  const path = (pg) => new URL(pg.url()).pathname;
  const choice = (pg) => pg.evaluate(() => localStorage.getItem('mctl.panel'));
  const seen = (pg) => pg.evaluate(() => [sessionStorage.getItem('t.watched'), sessionStorage.getItem('t.painted')]);
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent === 'Ready.', null, { timeout: 10000 });
  const onNext = (pg) => pg.waitForURL((u) => u.pathname === '/next.html', { timeout: 10000 });
  // the classic panel, drawn, and still there after the time the question for the new page may take (2.5 s)
  const staysClassic = async (pg, sel, why) => {
    await pg.waitForSelector(sel, { timeout: 12000 });
    await pause(3000);
    assert.strictEqual(path(pg), '/', why);
    assert.strictEqual(await pg.locator(sel).count(), 1, why + ' (and drawn)');
  };
  const codeOf = (pg) => pg.evaluate(() => Array.from(document.querySelectorAll('#nxcode input')).map((x) => x.value).join(''));
  // the node's answer with a field changed, as a Pi 3 or the support tunnel would give it
  const altered = (change) => async (route) => {
    const r = await route.fetch();
    let body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    if (!body || typeof body !== 'object') return route.fulfill({ response: r });
    change(body);
    return route.fulfill({ response: r, json: body });
  };
  const pi3Status = altered((b) => { if (b.system) b.system.board = 'pi3'; });
  const pi3Hello = altered((b) => { b.board = 'pi3'; });
  try {
    // -- a browser with no choice: / lands on the new panel, and nothing of the classic panel had a box --
    {
      const { pg } = await fresh({ paired: true, who: 'a new browser' });
      await pg.goto(base + '/');
      await onNext(pg);
      await ready(pg);
      assert.deepStrictEqual(await seen(pg), ['1', null], 'the classic page was watched and drew nothing before it went on');
      assert.strictEqual(await choice(pg), null, 'the default keeps no choice');
      // a reload of the node's address, and the Home Screen app (start_url /), the same
      await pg.evaluate(() => sessionStorage.removeItem('t.watched'));
      await pg.goto(base + '/');
      await onNext(pg);
      await ready(pg);
      assert.deepStrictEqual(await seen(pg), ['1', null], 'again: nothing of the classic panel on the way');
    }
    // -- the old value "next" (chosen before the default changed) lands there too; a value not known counts as none --
    for (const v of ['next', 'preview']) {
      const { pg } = await fresh({ paired: true, choice: v, who: 'a browser with ' + v });
      await pg.goto(base + '/');
      await onNext(pg);
      await ready(pg);
      assert.deepStrictEqual(await seen(pg), ['1', null], v + ': nothing of the classic panel on the way');
      assert.strictEqual(await choice(pg), v, 'the stored value is left as it was');
    }
    // -- a browser that chose the classic panel stays there; its Setup card "New panel" goes back and keeps it --
    {
      const { pg } = await fresh({ paired: true, who: 'a browser that chose classic' });
      await pg.goto(base + '/next.html');
      await ready(pg);
      await pg.click('#nxtab-setup');
      assert.strictEqual(await pg.textContent('#nxclassic b'), 'Classic panel');
      await Promise.all([pg.waitForURL((u) => u.pathname === '/'), pg.click('#nxclassic')]);
      await pg.waitForSelector('#wstp');
      assert.strictEqual(await choice(pg), 'classic', 'the choice of the classic panel is kept');
      assert.strictEqual(new URL(pg.url()).hash, '', 'the mark is taken out of the address');
      assert.strictEqual((await seen(pg))[1], '1', 'the watch sees the classic panel drawn (it is not blind)');
      await pg.goto(base + '/');
      await staysClassic(pg, '#wstp', 'a later visit: the classic panel');
      await pg.reload();
      await staysClassic(pg, '#wstp', 'a reload: the classic panel');
      await pg.click('#tab-setup');
      await pg.waitForSelector('#newpanel');
      assert.strictEqual(await pg.textContent('#newpanelcard h2'), 'New panel');
      assert.strictEqual(await pg.textContent('#newpanel'), 'New panel');
      assert(/opens the new panel by default/.test(await pg.textContent('#newpanelcard .hint')), await pg.textContent('#newpanelcard .hint'));
      await Promise.all([onNext(pg), pg.click('#newpanel')]);
      await ready(pg);
      assert.strictEqual(await choice(pg), 'next', 'the card keeps the new panel');
      await pg.goto(base + '/');
      await onNext(pg);
      await ready(pg);
    }
    // -- /#classic by itself (a new panel whose script did not start) keeps the choice of the classic panel --
    {
      const { pg } = await fresh({ paired: true, who: 'the link alone' });
      await pg.goto(base + '/#classic');
      await pg.waitForSelector('#wstp');
      assert.strictEqual(await choice(pg), 'classic');
      await pg.goto(base + '/');
      await staysClassic(pg, '#wstp', 'kept by the link alone');
    }
    // -- a Pi 3 opens the new panel too (D179), paired or not; its classic card says so; a choice of classic is kept --
    {
      const { pg } = await fresh({ paired: true, who: 'a Pi 3' });
      await pg.route('**/api/status', pi3Status);
      await pg.route('**/api/hello', pi3Hello);
      await pg.goto(base + '/');
      await onNext(pg);
      await ready(pg);
      assert.deepStrictEqual(await seen(pg), ['1', null], 'a Pi 3: nothing of the classic panel on the way');
      assert.strictEqual(await choice(pg), null, 'and no choice is kept for it');
      await pg.click('#nxtab-setup');
      await Promise.all([pg.waitForURL((u) => u.pathname === '/'), pg.click('#nxclassic')]);
      await pg.waitForSelector('#wstp');
      await pg.click('#tab-setup');
      await pg.waitForSelector('#newpanel');
      const hint = await pg.textContent('#newpanelcard .hint');
      assert(/opens the new panel by default/.test(hint) && !/Pi 3/.test(hint), hint);
      await pg.goto(base + '/');
      await staysClassic(pg, '#wstp', 'a Pi 3 browser that chose the classic panel keeps it');
    }
    {
      const { pg } = await fresh({ who: 'a Pi 3, not paired' });
      await pg.route('**/api/hello', pi3Hello);
      await pg.goto(base + '/#code=314159');
      await onNext(pg);
      await pg.waitForSelector('#nxconnect:not([hidden])', { timeout: 10000 });
      assert.strictEqual(await codeOf(pg), '314159', 'a Pi 3, not paired: the new Connect screen, with the scanned code');
    }
    // -- a node without the new page (an older release after a rollback): the classic panel --
    {
      const { pg } = await fresh({ paired: true, who: 'no new page' });
      await pg.route('**/next.html', (route) => route.fulfill({ status: 404, json: { error: 'not found' } }));
      await pg.goto(base + '/');
      await staysClassic(pg, '#wstp', 'no new page on the node: the classic panel');
    }
    // -- a device that is not paired: the new panel's Connect screen, with a scanned code or PIN --
    for (const [mark, digits] of [['', ''], ['#code=314159', '314159'], ['#pin=271828', '271828']]) {
      const { pg } = await fresh({ who: 'not paired ' + mark });
      await pg.goto(base + '/' + mark);
      await onNext(pg);
      await pg.waitForSelector('#nxconnect:not([hidden])', { timeout: 10000 });
      assert.deepStrictEqual(await seen(pg), ['1', null], 'not paired ' + mark + ': nothing of the classic panel on the way');
      assert.strictEqual(await codeOf(pg), digits, 'the scanned digits are in the boxes: ' + mark);
      assert(!/code|pin/.test(new URL(pg.url()).hash), 'and out of the address');
    }
    // -- not paired, and chose the classic panel: the classic pairing page, with the scanned code --
    {
      const { pg } = await fresh({ choice: 'classic', who: 'not paired, classic' });
      await pg.goto(base + '/#code=314159');
      await staysClassic(pg, '#joincode', 'chose the classic panel: its pairing page');
      assert.strictEqual(await pg.inputValue('#joincode'), '314159');
    }
    // -- support through the tunnel, not signed in: the classic panel's Remote support screen --
    {
      const { pg } = await fresh({ who: 'remote support' });
      await pg.route('**/api/hello', altered((b) => { b.remote = true; }));
      await pg.goto(base + '/');
      await staysClassic(pg, '#supportcode', 'support through the tunnel: the Remote support screen');
      // and the new panel sends such a visitor there too
      await pg.goto(base + '/next.html');
      await pg.waitForURL((u) => u.pathname === '/', { timeout: 10000 });
      await staysClassic(pg, '#supportcode', 'from the new panel: the Remote support screen');
    }
    // -- a visit from the new panel: Back to the new panel, and the default is left as it was --
    {
      const { pg } = await fresh({ paired: true, who: 'a visit' });
      await pg.goto(base + '/#classic=projectors');
      await pg.waitForSelector('#visitbar');
      assert.strictEqual(await pg.textContent('#visitback'), 'Back to the new panel');
      assert.strictEqual(path(pg), '/', 'the visit stays on the classic page');
      await Promise.all([onNext(pg), pg.click('#visitback')]);
      await ready(pg);
      assert.strictEqual(await choice(pg), null, 'a visit keeps no choice');
      await pg.goto(base + '/');
      await onNext(pg);
    }
    // -- owner access only over the secure connection (D79): the node's 403 with its https address. The harness has no
    // certificate, so the answer is routed (the words and the field as mctl/server.py gives them) --
    const refused = (https) => (route) => route.fulfill({ status: 403, json: { error: 'owner access is only over the secure connection: open ' + https, https } });
    const secureShown = async (pg, https, why) => {
      await pg.waitForSelector('#nxsecure:not([hidden])', { timeout: 10000 });
      assert.strictEqual(path(pg), '/next.html', why + ': on the new panel');
      assert.strictEqual(await pg.textContent('#nxsecuremsg'), 'Owner access is only over the secure connection: open ' + https + '.', why + ': the words');
      assert.strictEqual(await pg.isVisible('#nxconnect'), false, why + ': no Connect form');
      assert.deepStrictEqual(await pg.evaluate(() => ['nxmain', 'nxfoot', 'nxstatus'].filter((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.height > 0; })), [],
        why + ': nothing of the panel under it');
      assert.strictEqual(await pg.isVisible('#nxsecureagain'), true, why + ': Try again');
    };
    {
      const https = 'https://nxlx-node-01.local:8443/';
      const { pg } = await fresh({ paired: true, who: 'https-only at the start' });
      await pg.route('**/api/status', refused(https));
      await pg.goto(base + '/');
      await secureShown(pg, https, 'refused at the first status');
      assert.deepStrictEqual(await seen(pg), ['1', null], 'nothing of the classic panel on the way, its https notice neither');
      assert.strictEqual(await pg.getAttribute('#nxsecurelink', 'href'), https, 'a real link to the secure address');
      assert.strictEqual(await pg.textContent('#nxsecurelink'), 'Open ' + https);
      assert.strictEqual(await pg.isVisible('#nxsecurelink'), true);
    }
    {
      const { pg } = await fresh({ paired: true, who: 'https-only later' });
      await pg.goto(base + '/next.html');
      await ready(pg);
      const https = 'https://192.168.0.169:8443/';
      await pg.route('**/api/status', refused(https));
      await secureShown(pg, https, 'switched on while the panel is open');
      assert.strictEqual(await pg.getAttribute('#nxsecurelink', 'href'), https);
    }
    {
      // an address that is not https:// is never a link
      const { pg } = await fresh({ paired: true, who: 'https-only, no secure address' });
      await pg.route('**/api/status', refused('http://somewhere/'));
      await pg.goto(base + '/next.html');
      await secureShown(pg, 'http://somewhere/', 'no https address');
      assert.strictEqual(await pg.isVisible('#nxsecurelink'), false, 'no link');
      assert.strictEqual(await pg.getAttribute('#nxsecurelink', 'href'), null);
    }
    // -- the new panel's script never arrives: load.js's notice has the way to the classic panel --
    {
      const { pg } = await fresh({ paired: true, who: 'no next.js' });
      await pg.route('**/next.js', (route) => route.abort());
      await pg.goto(base + '/next.html');
      await pg.waitForSelector('#loadnote #loadclassic', { timeout: 15000 });
      assert.strictEqual(await pg.getAttribute('#loadclassic', 'href'), '/#classic');
      assert.strictEqual(await pg.isVisible('#loadagain'), true, 'and Try again');
      await Promise.all([pg.waitForURL((u) => u.pathname === '/'), pg.click('#loadclassic')]);
      await pg.waitForSelector('#wstp');
      assert.strictEqual(await choice(pg), 'classic');
    }
    // -- the classic page's first questions get no answer: after their time the no-connection line, not a blank page --
    {
      const { pg } = await fresh({ paired: true, choice: 'classic', who: 'no answer' });
      // (answered at last after 20 s, so nothing is left hanging when the browser is closed)
      const hang = (route) => new Promise((done) => setTimeout(() => route.abort().then(done, done), 20000));
      await pg.route('**/api/status', hang);
      await pg.route('**/api/hello', hang);
      const t0 = Date.now();
      await pg.goto(base + '/');
      await pg.waitForSelector('#offline:not([hidden])', { timeout: 25000 });
      assert(Date.now() - t0 < 24000, 'the line came after the two waits of 8 s: ' + (Date.now() - t0));
      assert.strictEqual(await pg.evaluate(() => !!document.querySelector('#app > *')), true, 'and the page drew its screen');
    }
    assert.deepStrictEqual(problems, [], 'the default printed problems: ' + problems.join('; '));
  } finally {
    for (const c of opened) await c.close().catch(() => {});
  }
}

module.exports = { check };
