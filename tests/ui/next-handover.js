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
// node-02's panel, signed in; the plain link to a node sends no Referer; and the Switch button of node-02's confirm page
// posts with node-02's own Origin and is taken.
'use strict';

const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');
const { pollFor } = require('./poll');

const COOKIE = '__Host-mctl_token';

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

async function check(o) {
  const nodes = await startNodes();
  const { a, b, a_token: ownerA, b_token: ownerB } = nodes.info;
  const open = async (panel, tokens) => {
    const ctx = await o.browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });      // (the root is a throwaway one)
    await ctx.addInitScript((p) => { try { localStorage.setItem('mctl.panel', p); } catch (e) { /* a page with no storage */ } }, panel);
    await ctx.addCookies(Object.entries(tokens).map(([url, value]) => ({ name: COOKIE, value, url, secure: true, httpOnly: true, sameSite: 'Strict' })));
    return ctx;
  };
  const LISTS = { next: ['#nxnode', '#nxnodeslist'], classic: ['#nodesbtn', '#nodeslist'] };
  try {
    for (const panel of ['next', 'classic']) {
      const ctx = await open(panel, { [a]: ownerA }), page = await ctx.newPage(), [button, list] = LISTS[panel];
      const policy = (await page.goto(a + '/')).headers()['referrer-policy'];
      assert.strictEqual(policy, 'strict-origin', 'the page that may post the form gives its origin, and never more');
      await page.click(button);
      await nodes.ask('asked');
      const tab = await press(ctx, page, list + ' button[aria-label="Open node-02 signed in, in a new tab"]');
      await tab.waitForURL((u) => u.origin === b && !u.pathname.startsWith('/handover'), { timeout: 15000 })
        .catch(async () => { throw new Error(panel + ': node-02 did not take the hand-over: ' + tab.url() + ' ' + (await tab.innerText('body', { timeout: 2000 }).catch(() => 'no page')) + ' | node-01 said: ' + (await page.innerText(panel === 'next' ? '#nxnodes' : '#nodesmsg', { timeout: 2000 }).catch(() => '')).slice(0, 800) + ' | ' + JSON.stringify(await nodes.ask('asked'))); });
      const form = (await nodes.ask('asked')).filter((x) => x.method === 'POST');
      assert.deepStrictEqual(form, [{ node: 'node-02', method: 'POST', path: '/handover', origin: a, referer: a + '/', cookie: false }], panel + ': one form, which says the page it came from and no path');
      await signedIn(tab);
      const jar = (await ctx.cookies(b)).filter((c) => c.name === COOKIE);
      assert(jar.length === 1 && jar[0].secure && jar[0].httpOnly && jar[0].sameSite === 'Strict' && jar[0].value !== ownerA, panel + ': node-02 gave this browser a sign-in of its own');
      await tab.close();

      // the same row as a plain link (a node that asks for its own PIN): nothing says where it was opened from
      await page.route('**/api/nodes', async (route) => {
        const r = await route.fetch(), d = await r.json();
        d.nodes.forEach((n) => { n.carry = false; });
        await route.fulfill({ response: r, json: d });
      });
      await page.reload();
      await page.click(button);
      await nodes.ask('asked');
      const plain = list + ' a[aria-label="Open node-02 in a new tab"]';
      await page.waitForSelector(plain, { timeout: 10000 });
      await page.$eval(plain, (el, to) => { el.href = to; }, b + '/');       // (the list's address is made up, see handover-nodes.py; the rest is the panel's)
      await (await press(ctx, page, plain)).waitForURL(b + '/**', { timeout: 15000 });
      const link = (await nodes.ask('asked')).filter((x) => x.node === 'node-02');
      assert(link.length >= 1 && link[0].method === 'GET' && link.every((x) => x.referer === null && x.origin === null), panel + ': the link to a node sends no Referer: ' + JSON.stringify(link));
      await ctx.close();
    }

    // The confirm page: a browser that is an Owner at node-02, and a hand-over that would make it an Operator. A browser
    // sends node-02's cookie (SameSite=Strict) only with a form from the same site, so the form is posted here from a page
    // of node-02, with a ticket made to match. What is held is the page's own button.
    {
      const ctx = await open('next', { [b]: ownerB }), page = await ctx.newPage();
      await page.goto(b + '/next.html');
      await page.waitForSelector('#nxnode', { timeout: 10000 });
      const fields = await nodes.ask('operator');
      await nodes.ask('asked');
      await page.evaluate((f) => {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/handover';
        Object.keys(f).forEach((k) => { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = f[k]; form.appendChild(i); });
        document.body.appendChild(form);
        form.submit();
      }, fields);
      await page.click('form[action="/handover/switch"] button', { timeout: 10000 });
      await page.waitForURL((u) => !u.pathname.startsWith('/handover'), { timeout: 15000 })
        .catch(async () => { throw new Error('the Switch button was refused: ' + (await page.textContent('body')) + ' | ' + JSON.stringify(await nodes.ask('asked'))); });
      const posts = (await nodes.ask('asked')).filter((x) => x.method === 'POST');
      assert.deepStrictEqual(posts.map((x) => [x.path, x.origin, x.cookie]), [['/handover', b, true], ['/handover/switch', b, true]], 'the button posts from node-02\'s own page');
      await signedIn(page);
      assert.notStrictEqual((await ctx.cookies(b)).find((c) => c.name === COOKIE).value, ownerB, 'the browser is now the Operator from node-01');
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
