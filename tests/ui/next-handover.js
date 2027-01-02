// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// Opening another node signed in (D132), as a real browser does it: two real nodes over TLS (tests/ui/handover-nodes.py),
// the panel of node-01, its Open for node-02, and what node-02 received.
//
//   check(o)    o.browser: a Playwright browser. The nodes are this file's own, not the harness's.
//
// tests/ui/panel-next.test.js runs check(), so CI holds it. To run only this file:
//   node tests/ui/next-handover.js   (needs playwright, a Chromium and openssl; ENGINE=firefox or webkit for another browser)
//
// What is held: from the new panel and from the classic one, the form reaches node-02 with node-01's Origin (a page served
// with no-referrer sends `Origin: null`, which node-02 refuses) and a Referer of that origin only, and the tab ends on
// node-02's panel, signed in; the plain link to a node sends no Referer, nor does the move to a node that asks for its PIN
// after a refusal; a browser that is an Owner of node-02's own keeps that session when it comes over as an Operator or an
// Owner, and one that is an Operator there becomes the Owner it comes over as (D186); the second step of a hand-over works
// when another view of the same browser makes it, and node-01's page cannot make it.
'use strict';

const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');
const { pollFor } = require('./poll');

const COOKIE = '__Host-mctl_token';
const STEP = '__Host-mctl_handover';      // between the two steps of a hand-over

// The two nodes: { info, ask(line), stop() }. Every wait has an end.
async function startNodes() {
  const p = spawn(process.env.PYTHON || 'python3', [path.join(__dirname, 'handover-nodes.py')], { cwd: path.join(__dirname, '..', '..'), stdio: ['pipe', 'pipe', 'pipe'] });
  process.on('exit', () => { p.kill(); });
  let buf = '', said = '';
  const waiting = [];
  p.stderr.on('data', (d) => { said = (said + d).slice(-3000); });
  p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => {
    buf += d;
    for (let at = buf.indexOf('\n'); at >= 0; at = buf.indexOf('\n')) {
      const line = buf.slice(0, at);
      buf = buf.slice(at + 1);
      if (waiting.length) waiting.shift().resolve(JSON.parse(line));
    }
  });
  p.on('exit', (c) => { waiting.splice(0).forEach((w) => w.reject(new Error('the two nodes ended (' + c + '): ' + said))); });
  const next = (ms) => new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('the two nodes did not answer in ' + ms + ' ms: ' + said)), ms);
    waiting.push({ resolve: (v) => { clearTimeout(late); resolve(v); }, reject: (e) => { clearTimeout(late); reject(e); } });
  });
  const stop = async () => {
    const ended = new Promise((done) => { if (p.exitCode !== null || p.signalCode !== null) done(); else { p.once('exit', done); setTimeout(() => { p.kill('SIGKILL'); done(); }, 15000).unref(); } });
    p.stdin.end();
    await ended;
  };
  try {
    return { info: await next(60000), ask: (line) => { const answer = next(10000); p.stdin.write(line + '\n'); return answer; }, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

const signedIn = (page) => pollFor(page, () => fetch('/api/status').then((r) => r.status === 200), 10000);

// Presses something that opens a tab: the tab, or an error with what the page showed.
async function press(ctx, page, what) {
  try {
    return (await Promise.all([ctx.waitForEvent('page', { timeout: 10000 }), page.click(what, { timeout: 9000 })]))[0];
  } catch (e) {
    throw new Error('no tab from ' + what + ': ' + e.message.split('\n')[0] + ' | the page: ' + (await page.innerText('body')).slice(0, 1500));
  }
}

// Opens the Nodes list. A press made before the panel knows who is signed in opens the new panel's sheet without the list,
// so the sheet is then closed and opened again.
async function openList(page, button, list) {
  for (let i = 0; i < 4; i++) {
    await page.click(button);
    if (await page.waitForSelector(list, { timeout: 3000 }).then(() => true, () => false)) return;
    if (await page.isVisible('#nxnodesclose').catch(() => false)) await page.click('#nxnodesclose');
  }
  throw new Error('no list of nodes: ' + (await page.innerText('body')).slice(0, 800));
}

async function check(o) {
  const nodes = await startNodes();
  const { a, b, a_token: ownerA, b_token: ownerB, a_operator: operatorA, b_operator: operatorB } = nodes.info;
  const open = async (panel, tokens) => {
    const ctx = await o.browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });      // (the root is a throwaway one)
    await ctx.addInitScript((p) => { try { localStorage.setItem('mctl.panel', p); } catch (e) { /* a page with no storage */ } }, panel);
    await ctx.addCookies(Object.entries(tokens).map(([url, value]) => ({ name: COOKIE, value, url, secure: true, httpOnly: true, sameSite: 'Strict' })));
    return ctx;
  };
  const sessionAt = async (ctx, url) => { const c = (await ctx.cookies(url)).find((x) => x.name === COOKIE); return c && c.value; };
  const left = async (ctx) => (await ctx.cookies(b)).filter((c) => c.name === STEP);
  const SIGNED = ' button[aria-label="Open node-02 signed in, in a new tab"]';
  const LISTS = { next: ['#nxnode', '#nxnodeslist'], classic: ['#nodesbtn', '#nodeslist'] };
  try {
    for (const panel of ['next', 'classic']) {
      const ctx = await open(panel, { [a]: ownerA }), page = await ctx.newPage(), [button, list] = LISTS[panel];
      const policy = (await page.goto(a + '/')).headers()['referrer-policy'];
      assert.strictEqual(policy, 'strict-origin', 'the page that may post the form gives its origin, and never more');
      await openList(page, button, list);
      await nodes.ask('asked');
      const tab = await press(ctx, page, list + SIGNED);
      await tab.waitForURL((u) => u.origin === b && !u.pathname.startsWith('/handover'), { timeout: 15000 })
        .catch(async () => { throw new Error(panel + ': node-02 did not take the hand-over: ' + tab.url() + ' ' + (await tab.innerText('body', { timeout: 2000 }).catch(() => 'no page')) + ' | node-01 said: ' + (await page.innerText(panel === 'next' ? '#nxnodes' : '#nodesmsg', { timeout: 2000 }).catch(() => '')).slice(0, 800) + ' | ' + JSON.stringify(await nodes.ask('asked'))); });
      const seen = (await nodes.ask('asked')).filter((x) => x.node === 'node-02'), form = seen.filter((x) => x.method === 'POST');
      assert.deepStrictEqual(form, [{ node: 'node-02', method: 'POST', path: '/handover', origin: a, referer: a + '/', cookie: false }], panel + ': one form, which says the page it came from and no path');
      assert.deepStrictEqual(seen.slice(1).map((x) => [x.method, x.path, x.cookie, x.referer]), [['GET', '/handover', true, null], ['GET', '/', true, null]], panel + ': then the second step, with the cookies of node-02, and its panel');
      await signedIn(tab);
      assert.deepStrictEqual(await left(ctx), [], panel + ': nothing of the two steps is left');
      const jar = (await ctx.cookies(b)).filter((c) => c.name === COOKIE);
      assert(jar.length === 1 && jar[0].secure && jar[0].httpOnly && jar[0].sameSite === 'Strict' && jar[0].value !== ownerA, panel + ': node-02 gave this browser a sign-in of its own');
      await tab.close();

      // node-01 refuses the ticket: the tab goes to the node's own address, where it asks for its PIN, and says nothing of node-01
      const refuse = (route) => route.fulfill({ status: 403, json: { error: 'not this time' } }), pins = [];
      await page.route('**/api/handover/ticket', refuse);
      await ctx.route('https://10.0.0.2:*/**', async (route) => { pins.push(await route.request().allHeaders()); await route.fulfill({ contentType: 'text/html', body: '<p>the PIN screen</p>' }); });   // (the list's made-up address)
      const asks = await press(ctx, page, list + SIGNED);
      await asks.waitForURL('https://10.0.0.2:*/**', { timeout: 15000 });
      await asks.waitForSelector('text=the PIN screen', { timeout: 10000 });
      assert(pins.length >= 1 && pins.every((x) => !x.referer && !x.origin), panel + ': the move to the PIN screen sends no Referer: ' + JSON.stringify(pins.map((x) => x.referer)));
      assert.strictEqual(await asks.evaluate(() => window.opener), null, panel + ': and that tab has no opener');
      assert.strictEqual(ctx.pages().length, 2, panel + ': in the tab that was opened, not one more');
      await asks.close();
      await page.unroute('**/api/handover/ticket', refuse);

      // the same row as a plain link (a node that asks for its own PIN): nothing says where it was opened from
      await page.route('**/api/nodes', async (route) => {
        const r = await route.fetch(), d = await r.json();
        d.nodes.forEach((n) => { n.carry = false; });
        await route.fulfill({ response: r, json: d });
      });
      await page.reload();
      await openList(page, button, list);
      await nodes.ask('asked');
      const plain = list + ' a[aria-label="Open node-02 in a new tab"]';
      await page.waitForSelector(plain, { timeout: 10000 });
      await page.$eval(plain, (el, to) => { el.href = to; }, b + '/');       // (the list's address is made up, see handover-nodes.py; the rest is the panel's)
      await (await press(ctx, page, plain)).waitForURL(b + '/**', { timeout: 15000 });
      const link = (await nodes.ask('asked')).filter((x) => x.node === 'node-02');
      assert(link.length >= 1 && link[0].method === 'GET' && link.every((x) => x.referer === null && x.origin === null), panel + ': the link to a node sends no Referer: ' + JSON.stringify(link));
      await ctx.close();
    }

    // A browser that is already signed in at node-02: a higher role there stays, and so does the same role
    // when it is node-02's own and not carried; a lower one is replaced (D186). Its cookie does
    // not come with the form (SameSite=Strict), so node-02 can only see it at the second step.
    for (const [panel, from, have, kept] of [['next', operatorA, ownerB, true], ['classic', ownerA, ownerB, true], ['next', ownerA, operatorB, false]]) {
      const what = panel + ', ' + (from === ownerA ? 'an Owner' : 'an Operator') + ' who is an ' + (kept ? 'Owner' : 'Operator') + ' there';
      const ctx = await open(panel, { [a]: from, [b]: have }), page = await ctx.newPage(), [button, list] = LISTS[panel];
      await page.goto(a + '/');
      await openList(page, button, list);
      await nodes.ask('asked');
      const tab = await press(ctx, page, list + SIGNED);
      await tab.waitForURL((u) => u.origin === b && !u.pathname.startsWith('/handover'), { timeout: 15000 });
      await signedIn(tab);
      const form = (await nodes.ask('asked')).filter((x) => x.method === 'POST');
      assert.deepStrictEqual(form.map((x) => [x.path, x.origin, x.cookie]), [['/handover', a, false]], what + ': the form does not bring the cookie');
      assert.strictEqual(await sessionAt(ctx, b) === have, kept, what + (kept ? ': stays the Owner it was' : ': is now the Owner from node-01'));
      assert.deepStrictEqual(await left(ctx), [], what + ': nothing of the two steps is left');
      await ctx.close();
    }

    // The Android launcher catches the pop-up, whose view runs no script, and opens the form's address itself in its main
    // view, which has the same cookies. Here: the page's script never comes, and another tab opens the address.
    {
      const ctx = await open('next', { [a]: ownerA }), page = await ctx.newPage(), [button, list] = LISTS.next;
      await ctx.route(b + '/handover.js', (route) => route.abort());
      await page.goto(a + '/');
      await openList(page, button, list);
      const tab = await press(ctx, page, list + SIGNED);
      await tab.waitForSelector('a[href="/handover"]', { timeout: 15000 });
      assert.strictEqual(await sessionAt(ctx, b), undefined, 'the form alone signs nobody in');
      await tab.close();
      assert.strictEqual((await left(ctx)).length, 1, 'the second step is still to be made');
      // a page of another site that sends the browser to that address: the cookie does not come, so nothing is done or spent
      await nodes.ask('asked');
      await page.evaluate((to) => { location.href = to; }, b + '/handover');
      await page.waitForURL((u) => u.origin === b && !u.pathname.startsWith('/handover'), { timeout: 15000 });
      const crossed = (await nodes.ask('asked')).filter((x) => x.node === 'node-02' && x.path === '/handover');
      assert.deepStrictEqual(crossed.map((x) => [x.method, x.cookie]), [['GET', false]], 'sent there by node-01\'s page, the browser brings no cookie');
      assert.strictEqual(await sessionAt(ctx, b), undefined, 'and is not signed in');
      assert.strictEqual((await left(ctx)).length, 1, 'and the second step is not spent');
      const opened = async () => {                       // (the panel may move on by itself, so the wait is for where it ends)
        const main = await ctx.newPage();
        await main.goto(b + '/handover', { waitUntil: 'commit' }).catch(() => {});
        await main.waitForURL((u) => u.origin === b && !u.pathname.startsWith('/handover'), { timeout: 15000 });
        await signedIn(main);
        await main.close();
      };
      await opened();
      const now = await sessionAt(ctx, b);
      await opened();
      assert.strictEqual(await sessionAt(ctx, b), now, 'the address opened again changes nothing');
      await ctx.close();
    }
  } finally {
    await nodes.stop();
  }
}

module.exports = { check };

if (require.main === module) {
  (async () => {
    let failed = false, browser = null;
    try {
      browser = await require('playwright')[process.env.ENGINE || 'chromium'].launch({ executablePath: process.env.CHROMIUM || undefined });
      await check({ browser });
      console.log('hand-over from both panels: OK');
    } catch (e) {
      failed = true;
      console.error('FAILED:', e && e.stack ? e.stack : e);
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
    process.exit(failed ? 1 : 0);
  })();
}
