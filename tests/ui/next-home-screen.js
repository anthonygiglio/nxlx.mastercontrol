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
// What is held, and only what Chromium can honestly hold (it is not iOS, has no safe areas and no Home Screen):
//   * The page's status bar style is "default", so on an iPhone the page starts under the status bar. Nothing of the
//     panel lets it down past the window (no --nx-fill, no fillFoot). The start address of the manifest (/, the
//     classic page) carries "default" too, so a Home Screen app does not keep black-translucent from it.
//   * An icon added before this change, which iOS may keep black-translucent for (812 on 874, a top inset of 62):
//     the tabs stay inside the window and the place bar is padded by the inset.
//   * The place bar is sticky at the top of the page only in a Home Screen app on a phone: the page is told it is one
//     (navigator.standalone and the screen's size, set before the page runs) and html then has data-home="phone",
//     the panel is laid in the page with overflow: clip and the place bar is sticky. Upright (402 x 812, the bottom
//     safe area 34) and on its side the frame is where it is in a tab of the same size, to the pixel. In a tab, on an
//     iPad saved to its Home Screen, and where navigator.standalone is not there (Android, a computer) nothing of it
//     applies.
//   * In that case a page left scrolled (as iOS left one after a turn) is put back to the top, but not while a field
//     is typed in; the page is made taller by the test for this, since nothing here can make iOS's offset.
//   * The page's theme-color follows the open area there too.
//   * The place bar: nothing on it or on the boxes it is in is moved, scaled, filtered or blurred, and its name sits
//     on whole pixels.
//   * Short windows (PR 355, kept): from 300 to 393 px tall, at 852, 667 and 1440 wide, the bars are smaller (place
//     bar 44, status line 25, strip and tabs 44); at 390 x 844, 820 x 1180 and 1440 x 900 they are as they were (52,
//     33, 56). Outside a Home Screen app none of these frames is changed by the sticky place bar.
//
// Not proven here: whether iOS takes a sticky bar inside this page as pinned to the top edge (no blur, its colour
// behind the clock), the window iOS gives with "default", the insets it reports there, touches at the foot and the
// sharpness of the text. Those need the iPhone, with an icon added after this change.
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
  const css = (id) => getComputedStyle(document.getElementById(id));
  return {
    win: window.innerHeight, fill: css('nx').getPropertyValue('--nx-fill').trim(), home: document.documentElement.getAttribute('data-home'),
    nxPos: css('nx').position, nxOverflow: css('nx').overflowY, placePos: css('nxplace').position, placeTop: css('nxplace').top,
    sbar: getComputedStyle(document.querySelector('.nx-sbar')).display,
    scroll: document.scrollingElement.scrollHeight - window.innerHeight,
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
// the page made taller than the window and scrolled down by 62, as iOS left a page after a turn; then the events of a
// turn. typing: a field of the test's own has the focus meanwhile. Returns the offset after.
function leftScrolled(typing) {
  const tall = document.createElement('div');
  tall.id = 'nxtesttall'; tall.style.height = '2000px';
  document.body.appendChild(tall);
  let field = null;
  if (typing) { field = document.createElement('input'); field.type = 'text'; document.body.insertBefore(field, document.body.firstChild); field.focus({ preventScroll: true }); }
  window.scrollTo(0, 62);
  const before = window.scrollY;
  window.dispatchEvent(new Event('orientationchange'));
  window.dispatchEvent(new Event('resize'));
  const after = window.scrollY;
  if (field) { field.blur(); field.remove(); }
  tall.remove();
  window.scrollTo(0, 0);
  return { before, after };
}
function bars() {
  const place = getComputedStyle(document.getElementById('nxplace')).backgroundColor;
  return { place, meta: document.querySelector('meta[name="theme-color"]').getAttribute('content'), area: document.documentElement.getAttribute('data-area') };
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  const expected = /status of (400|403|409|503)/;
  // a page of the panel in a context of its own; ios: {standalone, width, height} the page is told of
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
  // the safe areas, as the page's own variables (Chromium has none), then a resize
  const safe = async (page, s) => {
    await page.evaluate((v) => {
      const d = document.documentElement.style;
      ['t', 'r', 'b', 'l'].forEach((k) => { if (v && v[k]) d.setProperty('--nx-sa-' + k, v[k] + 'px'); else d.removeProperty('--nx-sa-' + k); });
      window.dispatchEvent(new Event('resize'));
    }, s || null);
    await pause(100);
  };
  const box = (b) => [Math.round(b.t), Math.round(b.h)];
  const plain = (f, what) => {
    assert.strictEqual(f.home, null, what + ': not marked as a Home Screen app on a phone');
    assert.deepStrictEqual([f.nxPos, f.placePos, f.sbar], ['fixed', 'static', 'block'], what + ': the fixed frame, the place bar in it: ' + JSON.stringify(f));
  };

  // ---- the page's head: the status bar style, and nothing left of the fill ----
  {
    const { ctx, page } = await open({ width: 402, height: 812 });
    const style = await page.evaluate(() => document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content'));
    assert.strictEqual(style, 'default', 'the status bar style is default');
    const css = await (await ctx.request.get(base + '/next.css')).text(), js = await (await ctx.request.get(base + '/next.js')).text();
    assert(!/nx-fill/.test(css) && !/nx-fill|fillFoot/.test(js), 'nothing lets the panel down past the window');
    // the address a Home Screen app opens (the manifest's start_url, the classic page) carries "default" too, so the
    // app does not keep black-translucent whichever page it goes on to
    const start = JSON.parse(await (await ctx.request.get(base + '/manifest.webmanifest')).text()).start_url;
    const first = await (await ctx.request.get(base + start)).text();
    const bar = /<meta name="apple-mobile-web-app-status-bar-style" content="([^"]*)">/.exec(first);
    assert.strictEqual(bar && bar[1], 'default', 'the start address ' + start + ' carries the style default');
    assert(!/black-translucent/.test(first), 'nothing on the start address says black-translucent');
    await ctx.close();
  }

  // ---- an icon added before this change, which iOS may keep black-translucent for: a window of 812 on a screen of
  //      874 with a top inset of 62. The tabs stay inside the window and the place bar is padded by the inset ----
  {
    const { ctx, page } = await open({ width: 402, height: 812 }, { standalone: true, width: 402, height: 874 });
    await safe(page, { t: 62, b: 34 });
    const f = await page.evaluate(frame);
    assert.strictEqual(f.home, 'phone', 'an old icon: still the phone case');
    assert.deepStrictEqual([Math.round(f.place.t), Math.round(f.place.h), Math.round(f.name.t) >= 62], [0, 114, true], 'an old icon: the place bar is 52 under the inset of 62: ' + JSON.stringify(f));
    assert(f.tabsBottom <= f.win && Math.round(f.foot.b) === f.win, 'an old icon: the tabs and the foot are inside the window: ' + JSON.stringify(f));
    assert.strictEqual(Math.round(f.foot.b - f.tabsBottom), 34, 'an old icon: the home indicator room under the tabs');
    await ctx.close();
  }

  // ---- a Home Screen app on a phone, upright and on its side: the place bar sticky, the frame as in a tab ----
  const PRO = { standalone: true, width: 402, height: 874 };
  const homes = [
    // [what, window, safe areas] (with "default" the top safe area upright is 0: the page starts under the status bar)
    ['the Home Screen app upright', { width: 402, height: 812 }, { b: 34 }],
    ['the Home Screen app on its side', { width: 874, height: 402 }, { l: 62, r: 62, b: 21 }],
  ];
  for (const [what, vp, sa] of homes) {
    const { ctx, page } = await open(vp, PRO);
    await safe(page, sa);
    const f = await page.evaluate(frame);
    assert.strictEqual(f.home, 'phone', what + ': marked as a Home Screen app on a phone');
    assert.deepStrictEqual([f.nxPos, f.nxOverflow, f.placePos, f.placeTop, f.sbar], ['relative', 'clip', 'sticky', '0px', 'none'], what + ': the panel in the page, the place bar sticky: ' + JSON.stringify(f));
    assert.strictEqual(f.fill, '', what + ': no fill');
    assert.strictEqual(f.scroll, 0, what + ': the page is the window\'s height, nothing to scroll');
    assert.deepStrictEqual([Math.round(f.nx.t), Math.round(f.nx.b), Math.round(f.place.t), Math.round(f.foot.b)], [0, vp.height, 0, vp.height], what + ': the panel fills the window: ' + JSON.stringify(f));
    assert.strictEqual(Math.round(f.foot.b - f.tabsBottom), sa.b, what + ': the home indicator room is under the tabs once');
    if (vp.width < 600) assert.deepStrictEqual([Math.round(f.tabsBottom - f.tabH), Math.round(f.tabsBottom)], [722, 778], what + ': the tabs at 722 to 778 in the page');
    // the same window in a tab: every bar where it is here
    const tab = await open(vp, Object.assign({}, PRO, { standalone: false }));
    await safe(tab.page, sa);
    const g = await tab.page.evaluate(frame);
    plain(g, what + ', in a tab');
    assert.deepStrictEqual([f.place, f.status, f.main, f.foot].map(box), [g.place, g.status, g.main, g.foot].map(box), what + ': every bar as in a tab');
    await tab.ctx.close();
    assert.deepStrictEqual(await page.evaluate(soft), [], what + ': nothing makes the place bar soft');
    // a page left scrolled is put back, not while a field is typed in
    const back = await page.evaluate(leftScrolled, false);
    assert.deepStrictEqual(back, { before: 62, after: 0 }, what + ': a page left scrolled is put back to the top');
    const kept = await page.evaluate(leftScrolled, true);
    assert.deepStrictEqual(kept, { before: 62, after: 62 }, what + ': not while a field is typed in');
    // the theme-color follows the open area
    for (const t of ['library', 'control', 'setup', 'play']) {
      await page.click('#nxtab-' + t);
      const b = await page.evaluate(bars);
      assert.deepStrictEqual([b.area, b.meta], [t, b.place], what + ': the theme-color of ' + t);
    }
    await ctx.close();
  }

  // ---- where it does not apply: a tab, an iPad's Home Screen app, a browser without navigator.standalone ----
  const others = [
    ['a Safari tab on the phone', { width: 402, height: 812 }, { standalone: false, width: 402, height: 874 }, { b: 34 }],
    ['an iPad\'s Home Screen app', { width: 820, height: 1180 }, { standalone: true, width: 820, height: 1180 }, { b: 20 }],
    ['an iPad\'s Home Screen app in a narrow split view', { width: 320, height: 1180 }, { standalone: true, width: 820, height: 1180 }, { b: 20 }],
    ['Android, upright', { width: 412, height: 915 }, null, null],
  ];
  for (const [what, vp, told, sa] of others) {
    const { ctx, page } = await open(vp, told);
    await safe(page, sa);
    const f = await page.evaluate(frame);
    plain(f, what);
    assert.deepStrictEqual([Math.round(f.nx.t), Math.round(f.nx.b), Math.round(f.foot.b)], [0, vp.height, vp.height], what + ': the panel at the window\'s edges');
    const back = await page.evaluate(leftScrolled, false);
    assert.strictEqual(back.after, back.before, what + ': nothing moves the page');
    await ctx.close();
  }

  // ---- short windows (PR 355) ----
  const SHORT = [[852, { l: 59, r: 59, b: 21 }], [667, { b: 21 }], [1440, null]];
  let at852 = null;
  for (const [w, sa] of SHORT) {
    for (const h of [300, 340, 393]) {
      const { ctx, page } = await open({ width: w, height: h });
      await safe(page, sa);
      const f = await page.evaluate(frame);
      const where = w + ' x ' + h;
      plain(f, where);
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
    plain(f, w + ' x ' + h);
    assert.deepStrictEqual([Math.round(f.place.h), Math.round(f.status.h), Math.round(f.holdH), Math.round(f.tabH) >= 56], [52, 33, 56, true], w + ' x ' + h + ': the bars as before: ' + JSON.stringify(f));
    assert.strictEqual(f.fill, '', w + ' x ' + h + ': no fill');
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
