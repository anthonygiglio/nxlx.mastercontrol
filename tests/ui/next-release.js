// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel and its bars and releases, against the real node of tests/ui/harness.py:
//   * the colour of the browser's own bars: the page's theme-color, the page under the panel and the bar over the
//     status bar's room take the open area's colour, in every look (an iPhone showed Play's green over Control);
//   * the primary button: filled with the text colour, never the area colour; an outline in the night look;
//   * a panel left open that was served another build of the panel than the node serves now loads itself again, at a
//     calm moment only: never while a popup is open, a finger is down, a field is typed in; it says so first.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node. To run only this file:
//   node tests/ui/next-release.js   (needs playwright and a Chromium)
//
// The node's release is changed for the page by its status: the build the status names is replaced on its way to the
// page (page.route), as a node that was updated under an open panel answers. The look and the shader are put back.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const LOOKS = ['dark-stage', 'light', 'night-red', 'signal'];
const NEW_RELEASE = 'The node has a new release of the panel. Loading it...';

/* eslint-disable no-undef */
function bars() {
  const css = (el) => getComputedStyle(el);
  const place = css(document.getElementById('nxplace')).backgroundColor;
  return { place, meta: document.querySelector('meta[name="theme-color"]').getAttribute('content'), body: css(document.body).backgroundColor,
    sbar: css(document.querySelector('.nx-sbar')).backgroundColor, area: document.documentElement.getAttribute('data-area') };
}
function primary() {
  const c = (el) => getComputedStyle(el), nx = c(document.getElementById('nx')), b = c(document.getElementById('nxshsave'));
  return { bg: b.backgroundColor, border: b.borderTopColor, color: b.color, text: nx.color, ground: nx.backgroundColor,
    area: c(document.getElementById('nxplace')).backgroundColor, night: document.body.getAttribute('data-look') };
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/status of (409|503)/.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => ctx.request.get(base + path).then((r) => r.json());
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent !== 'Connecting to the node...', null, { timeout: 10000 });
  const before = { theme: (await get('/api/theme')).theme || { name: 'dark-stage', accent: null },
    shaders: (await get('/api/modules')).modules.some((m) => m.id === 'shaders' && m.enabled) };
  try {
    // -- the browser's bars and the primary button, in every look --
    for (const look of LOOKS) {
      assert.strictEqual(await post('/api/theme', { name: look, accent: null }), 200, 'the look ' + look);
      const page = await ctx.newPage();
      watch(page, look);
      await page.goto(base + '/next.html#play');
      await ready(page);
      for (const tab of ['play', 'library', 'control', 'setup', 'play']) {
        await page.click('#nxtab-' + tab);
        const b = await page.evaluate(bars);
        assert.strictEqual(b.area, tab);
        assert.deepStrictEqual([b.meta, b.body, b.sbar], [b.place, b.place, b.place], 'the bars have the colour of ' + tab + ' (' + look + '): ' + JSON.stringify(b));
      }
      const p = await page.evaluate(primary);
      assert.notStrictEqual(p.bg, p.area, 'the primary button is not filled with the area colour (' + look + ')');
      if (look.startsWith('night')) {
        assert.strictEqual(p.night, 'night');
        assert.deepStrictEqual([p.bg, p.border, p.color], [p.ground, p.text, p.text], 'an outline of the text colour in the night look: ' + JSON.stringify(p));
      } else {
        assert.strictEqual(p.night, null);
        assert.deepStrictEqual([p.bg, p.border, p.color], [p.text, p.text, p.ground], 'a block of the text colour (' + look + '): ' + JSON.stringify(p));
      }
      await page.close();
    }
    assert.strictEqual(await post('/api/theme', { name: before.theme.name, accent: before.theme.accent || null }), 200);

    // -- a new release of the panel: an open page loads itself again, at a calm moment only --
    if (!before.shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);       // (the harness starts its player at the first play)
    assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
    const page = await ctx.newPage();
    require('./routes').patchUnroute(page);
    watch(page, 'release');
    let fake = null, navs = 0;
    page.on('request', (q) => { if (q.isNavigationRequest()) navs++; });
    // (only the first page is told of another build: the page loaded again is answered as the node answers)
    await page.route('**/api/status', async (route) => {
      const r = await route.fetch();
      if (!fake || navs > 1) return route.fulfill({ response: r });
      const j = await r.json();
      j.build = fake;
      return route.fulfill({ response: r, json: j });
    });
    let loads = 0;
    page.on('load', () => { loads++; });
    await page.goto(base + '/next.html#play');
    await ready(page);
    const served = (await get('/api/status')).build;
    assert(typeof served === 'string' && served.length > 4, 'the status names the build: ' + served);
    assert.strictEqual(await page.evaluate(() => window.mctlRelease.page), served, 'the page carries the build it was served with');
    await pause(4000);
    assert.strictEqual(loads, 1, 'the same build: nothing is loaded again');
    const old = async () => page.evaluate(() => window.__old === true).catch(() => false);
    await page.evaluate(() => { window.__old = true; });
    const quiet = async (ms, what) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        assert.strictEqual(loads, 1, what + ': the page was loaded again');
        assert.notStrictEqual(await page.textContent('#nxstatus'), NEW_RELEASE, what + ': the new release is said');
        await pause(250);
      }
    };
    // a popup open: nothing
    await page.click('#nxnode');
    await page.waitForSelector('#nxnodes:not([hidden])');
    fake = served + '-new';
    await quiet(7000, 'the Nodes list open');
    await page.click('#nxnodesclose');
    await page.waitForSelector('#nxnodes', { state: 'hidden' });
    // a finger down on the page (here on the name of what plays): nothing for as long as it stays
    const nb = await page.locator('#nxnowname').boundingBox();
    await page.mouse.move(nb.x + 4, nb.y + 4);
    await page.mouse.down();
    await quiet(7000, 'a finger down');
    await page.mouse.up();
    // a name being typed (Controls, Save as preset): nothing while the field has the cursor
    await page.click('#nxmode [data-m="controls"]');
    await page.waitForSelector('#nxshsaveas:not([disabled])', { timeout: 15000 });
    await page.click('#nxshsaveas');
    await page.waitForSelector('#nxshname:visible', { timeout: 10000 });
    await page.focus('#nxshname');
    await page.keyboard.type('Rel');
    await quiet(7000, 'a name being typed');
    await page.click('#nxshnamecancel');
    await page.waitForSelector('#nxshnamerow', { state: 'hidden' });
    await page.click('#nxmode [data-m="live"]');
    assert.strictEqual(await old(), true, 'still the old page');
    // calm: the line says it first, and a press after it holds it off again
    await page.waitForFunction((t) => document.getElementById('nxstatus').textContent === t, NEW_RELEASE, { timeout: 15000 });
    assert.strictEqual(loads, 1, 'said before it is done');
    await page.mouse.move(nb.x + 4, nb.y + 4);
    await page.mouse.down();
    await pause(4000);
    assert.strictEqual(loads, 1, 'a finger down after the line: not loaded');
    await page.mouse.up();
    await page.waitForEvent('load', { timeout: 20000 });
    await ready(page);
    assert.strictEqual(await old(), false, 'the page was loaded again');
    assert.strictEqual(new URL(page.url()).hash, '#play', 'on the same tab');
    await pause(4000);
    assert.strictEqual(loads, 2, 'once');
    await page.unroute('**/api/status');
    await page.close();
    assert.deepStrictEqual(problems, [], 'no errors in the console');
  } finally {
    await post('/api/theme', { name: before.theme.name, accent: before.theme.accent || null }).catch(() => {});
    await post('/api/control', { action: 'stop' }).catch(() => {});
    if (!before.shaders) await post('/api/modules/shaders', { enabled: false }).catch(() => {});
    await ctx.close();
  }
}

module.exports = { check };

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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'release test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel bars, primary button and releases: OK');
    } catch (e) {
      failed = true;
      console.error('FAILED:', e && e.stack ? e.stack : e);
    } finally {
      if (browser) await browser.close().catch(() => {});
      server.kill();
      await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
    }
    process.exit(failed ? 1 : 0);
  })();
}
