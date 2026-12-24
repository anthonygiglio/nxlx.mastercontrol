// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel saved to the Home Screen of an iPhone, and on a phone on its side (J-202), against the node of
// tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node. To run only this file:
//   node tests/ui/next-home-screen.js   (needs playwright and a Chromium)
//
// What is held:
//   * The foot. In a Home Screen app iOS gives the page a window one status bar shorter than the screen and draws it
//     from the top of the screen. Here that window is made (an iPhone 16 Pro, 402 x 874, a window of 402 x 812 with a
//     top safe area of 62 and a bottom one of 34) and the page is told it is such an app (navigator.standalone and the
//     screen's size, set before the page runs). The panel then reaches 62 px past the window, to the foot of the
//     screen, with the tabs 34 px above it; in a browser tab, with a window as tall as the screen, with no top safe
//     area, with a missing height that is not the status bar's, or in a window narrower than the screen (an iPad's
//     split view) it stops at the window's edge as before.
//   * The place bar. Nothing on it or on the boxes it is in is moved, scaled, filtered or blurred, and its name sits
//     on whole pixels, in the Home Screen frame and in a tab.
//   * Short windows. From 300 to 393 px tall, at 852 (an iPhone on its side, with its safe areas), 667 and 1440 wide,
//     the bars are smaller (place bar 44, status line 25, strip and tabs 44) and the open screen has at least 140 px
//     at 300 tall (114 before); every bar keeps its parts. At 390 x 844, 820 x 1180 and 1440 x 900 the bars are as
//     they were (52, 33, 56).
//
// Not proven here: Chromium has no safe areas to emulate and is not iOS, so the insets are set as the page's own
// variables and the iOS window is a stand-in made from what iOS was seen to give; that iOS gives env() insets as
// assumed, and the sharpness of the text on the device, can only be seen on an iPhone.
'use strict';

const assert = require('assert');
const path = require('path');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
function frame() {
  const r = (el) => { const b = (typeof el === 'string' ? document.getElementById(el) : el).getBoundingClientRect(); return { t: b.top, b: b.bottom, l: b.left, w: b.width, h: b.height }; };
  const tabs = [...document.querySelectorAll('#nxtabs button')].map((b) => r(b));
  const holds = [...document.querySelectorAll('#nxstrip .nx-hold')].map((b) => r(b));
  return {
    win: window.innerHeight, fill: getComputedStyle(document.getElementById('nx')).getPropertyValue('--nx-fill').trim(),
    nx: r('nx'), place: r('nxplace'), name: r('nxname'), status: r('nxstatus'), main: r('nxmain'), foot: r('nxfoot'),
    tabsBottom: Math.max(...tabs.map((t) => t.b)), tabH: Math.min(...tabs.map((t) => t.h)), holdH: Math.min(...holds.map((t) => t.h)),
    holdsIn: holds.every((h) => h.b <= document.getElementById('nxfoot').getBoundingClientRect().bottom + 0.5),
  };
}
// what could make the place bar's words soft: a box on the way up from them that is moved, scaled, filtered or blurred
function soft() {
  const out = [];
  for (let el = document.getElementById('nxname'); el; el = el.parentElement) {
    const s = getComputedStyle(el), what = el.id || el.tagName;
    if (s.transform !== 'none') out.push(what + ' transform ' + s.transform);
    if (s.filter !== 'none') out.push(what + ' filter ' + s.filter);
    if ((s.backdropFilter || s.webkitBackdropFilter || 'none') !== 'none') out.push(what + ' backdrop-filter');
    if (s.willChange !== 'auto') out.push(what + ' will-change ' + s.willChange);
    if (s.zoom && s.zoom !== '1' && s.zoom !== 'normal') out.push(what + ' zoom ' + s.zoom);
    if (s.textShadow && s.textShadow !== 'none') out.push(what + ' text-shadow');
  }
  const b = document.getElementById('nxname').getBoundingClientRect();
  if (Math.abs(b.left - Math.round(b.left)) > 0.01 || Math.abs(b.top - Math.round(b.top)) > 0.01) out.push('the name at ' + b.left + ', ' + b.top);
  const vp = document.querySelector('meta[name="viewport"]').getAttribute('content');
  if (/maximum-scale|minimum-scale|initial-scale=(?!1\b)/.test(vp)) out.push('viewport ' + vp);
  return out;
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  const expected = /status of (400|403|409|503)/;
  // a page of the panel in a context of its own; ios: {width, height} of the screen the page is told of, standalone
  const open = async (viewport, ios) => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addCookies(cookies);
    if (ios) {
      await ctx.addInitScript((s) => {
        Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => s.standalone });
        Object.defineProperty(Screen.prototype, 'width', { configurable: true, get: () => s.width });
        Object.defineProperty(Screen.prototype, 'height', { configurable: true, get: () => s.height });
      }, ios);
    }
    const page = await ctx.newPage();
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    await page.goto(base + '/next.html#play');
    const end = Date.now() + 10000;
    while (!(await page.evaluate(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16))) {
      if (Date.now() > end) throw new Error('the pads are not drawn');
      await pause(100);
    }
    return { ctx, page };
  };
  // the safe areas, as the page's own variables (Chromium has none), then a resize so the page measures again
  const safe = async (page, s) => {
    await page.evaluate((v) => {
      const d = document.documentElement.style;
      ['t', 'r', 'b', 'l'].forEach((k) => { if (v && v[k]) d.setProperty('--nx-sa-' + k, v[k] + 'px'); else d.removeProperty('--nx-sa-' + k); });
      window.dispatchEvent(new Event('resize'));
    }, s || null);
    await pause(100);
  };

  // ---- the foot of a Home Screen app ----
  const PRO = { width: 402, height: 874 };
  const homes = [
    // [what, window, told {standalone, width, height}, safe areas, the fill expected]
    ['the Home Screen app', { width: 402, height: 812 }, { standalone: true, width: 402, height: 874 }, { t: 62, b: 34 }, 62],
    ['a Safari tab', { width: 402, height: 812 }, { standalone: false, width: 402, height: 874 }, { t: 62, b: 34 }, 0],
    ['an app whose window is the screen', { width: 402, height: 874 }, { standalone: true, width: 402, height: 874 }, { t: 62, b: 34 }, 0],
    ['an app with no top safe area', { width: 402, height: 812 }, { standalone: true, width: 402, height: 874 }, { b: 34 }, 0],
    ['an app short by more than the status bar', { width: 402, height: 780 }, { standalone: true, width: 402, height: 874 }, { t: 62, b: 34 }, 0],
    ['an app narrower than the screen', { width: 320, height: 812 }, { standalone: true, width: 402, height: 874 }, { t: 62, b: 34 }, 0],
    ['the app on its side', { width: 874, height: 402 }, { standalone: true, width: 402, height: 874 }, { l: 62, r: 62, b: 21 }, 0],
  ];
  for (const [what, vp, told, sa, fill] of homes) {
    const { ctx, page } = await open(vp, told);
    await safe(page, sa);
    const f = await page.evaluate(frame);
    assert.strictEqual(f.fill, fill + 'px', what + ': the fill');
    assert.strictEqual(Math.round(f.nx.b), vp.height + fill, what + ': the panel reaches ' + (fill ? 'the foot of the screen' : 'the edge of the window') + ': ' + JSON.stringify(f.nx));
    assert.strictEqual(Math.round(f.foot.b), vp.height + fill, what + ': the foot is at the panel\'s foot');
    assert.strictEqual(Math.round(f.foot.b - f.tabsBottom), sa.b || 0, what + ': the home indicator room is under the tabs once');
    assert.strictEqual(Math.round(f.place.t), 0, what + ': the place bar starts at the top');
    if (fill) {
      // the open screen gains what the foot gained, and nothing else moved
      const tab = await open(vp, Object.assign({}, told, { standalone: false }));
      await safe(tab.page, sa);
      const g = await tab.page.evaluate(frame);
      assert.strictEqual(Math.round(f.main.h - g.main.h), fill, what + ': the open screen is taller by the fill');
      assert.deepStrictEqual([f.place, f.status].map((b) => [Math.round(b.t), Math.round(b.h)]), [g.place, g.status].map((b) => [Math.round(b.t), Math.round(b.h)]), what + ': the place bar and the status line as in a tab');
      await tab.ctx.close();
    }
    assert.deepStrictEqual(await page.evaluate(soft), [], what + ': nothing makes the place bar soft');
    // a turn of the phone: the fill follows the window
    if (fill) {
      await page.setViewportSize({ width: PRO.height, height: PRO.width });
      await safe(page, { l: 62, r: 62, b: 21 });
      const side = await page.evaluate(frame);
      assert.strictEqual(side.fill, '0px', what + ': on its side, no fill');
      assert.strictEqual(Math.round(side.nx.b), PRO.width, what + ': on its side the panel stops at the window');
      await page.setViewportSize(vp);
      await safe(page, sa);
      assert.strictEqual((await page.evaluate(frame)).fill, fill + 'px', what + ': upright again, the fill again');
    }
    await ctx.close();
  }

  // ---- short windows ----
  const SHORT = [[852, { l: 59, r: 59, b: 21 }], [667, { b: 21 }], [1440, null]];
  let at852 = null;
  for (const [w, sa] of SHORT) {
    for (const h of [300, 340, 393]) {
      const { ctx, page } = await open({ width: w, height: h });
      await safe(page, sa);
      const f = await page.evaluate(frame);
      const where = w + ' x ' + h;
      assert.deepStrictEqual([Math.round(f.place.h), Math.round(f.status.h), Math.round(f.holdH), Math.round(f.tabH) >= 44], [44, 25, 44, true], where + ': the bars are smaller: ' + JSON.stringify(f));
      assert(f.holdsIn, where + ': the strip is whole');
      assert.strictEqual(Math.round(f.foot.b), h, where + ': the foot reaches the bottom');
      if (sa && sa.b && w < 1200) assert.strictEqual(Math.round(f.foot.b - f.tabsBottom), sa.b, where + ': the home indicator room under the tabs');
      if (w === 852 && h === 300) at852 = f.main.h;
      assert.deepStrictEqual(await page.evaluate(soft), [], where + ': nothing makes the place bar soft');
      await ctx.close();
    }
  }
  assert(at852 >= 140, 'at 852 x 300 the open screen has at least 140 px: ' + at852);
  // a taller window is as before, at the three widths of the design
  for (const [w, h] of [[390, 844], [820, 1180], [1440, 900]]) {
    const { ctx, page } = await open({ width: w, height: h });
    const f = await page.evaluate(frame);
    assert.deepStrictEqual([Math.round(f.place.h), Math.round(f.status.h), Math.round(f.holdH), Math.round(f.tabH) >= 56], [52, 33, 56, true], w + ' x ' + h + ': the bars as before: ' + JSON.stringify(f));
    assert.strictEqual(f.fill, '0px', w + ' x ' + h + ': no fill in a tab');
    await ctx.close();
  }
  assert.deepStrictEqual(problems, [], 'no errors in the console');
}

module.exports = { check };

if (require.main === module) {
  const { chromium } = require('playwright');
  const { spawn } = require('child_process');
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'home screen test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel on a Home Screen and on its side: OK');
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
