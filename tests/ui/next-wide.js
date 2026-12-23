// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel at the widths of the devices it is used on (D164, mctl/web/next.html): a Fire tablet on its side
// (1024 x 600) and upright (600 x 1024), an iPad both ways (820 x 1180, 1180 x 820), a laptop (1440 x 900), an iPhone
// in Safari with its toolbars (393 x 659) and saved to the Home Screen (393 x 852 with the safe areas of the status
// bar and the home indicator), and small Android phones (393 x 852, 360 x 800), against the node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-wide.js   (needs playwright and a Chromium)
// With NXLX_WIDE_SHOTS=<folder> it also saves a picture of each screen at 1024 x 600, 600 x 1024, 1440 x 900 and
// 393 x 852 there.
//
// What is held, at every frame: the 16 pads of a bank are whole inside the open screen, none under the strip or the
// tabs; nothing is wider than the window; Play has nothing to scroll; Stop is the first of the strip and Blackout the
// last, all four in view with the bank buttons and Live and FX; the Now panel is in view (beside the pads in
// landscape from 760); opening and closing More moves no pad; no pad's kind or name is over its number; a long name
// takes two lines before it is cut. On wide frames Transition, Time and Volume are in view without More; in landscape
// the tabs are beside the strip, and from 1200 a rail. The node button, the FX slots, the FX Settings button, the
// Library's rows and Setup's rows are buttons, with no popup or list role that hides it. With the safe areas set (the
// --nx-sa-* variables, which the page takes from env(); Chromium has no such insets to emulate) the place bar paints
// the status bar's room and each inset is counted once. The pads of bank B are put back as they were.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const BANK = 1;
const LONG = 'Oscilloscope spirals over the long wall';
// [width, height, name, safe areas {t, b} or null]
const FRAMES = [
  [1024, 600, 'fire-landscape'], [600, 1024, 'fire-portrait'], [820, 1180, 'ipad-portrait'], [1180, 820, 'ipad-landscape'],
  [1440, 900, 'laptop'], [393, 852, 'phone'], [393, 659, 'iphone-safari'], [360, 800, 'phone-small'],
  [393, 852, 'iphone-home-screen', { t: 59, b: 34 }],
];
const SHOTS = { 'fire-landscape': 1, 'fire-portrait': 1, laptop: 1, 'iphone-home-screen': 1, 'iphone-safari': 1, 'ipad-landscape': 1 };

/* eslint-disable no-undef */
// Everything measured on Play at one frame.
function measure() {
  const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const $ = (id) => document.getElementById(id);
  const vis = (el) => { const b = el.getBoundingClientRect(); return !!(b.width && b.height) && getComputedStyle(el).visibility !== 'hidden'; };
  const W = window.innerWidth, H = window.innerHeight, main = r($('nxmain'));
  const over = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const inside = (a, b) => a.l >= b.l - 0.5 && a.r <= b.r + 0.5 && a.t >= b.t - 0.5 && a.b <= b.b + 0.5;
  const bars = ['nxstrip', 'nxtabs', 'nxplace', 'nxstatus'].map((id) => [id, r($(id))]);
  const pads = Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((p) => {
    const box = r(p), k = r(p.querySelector('.nx-k')), pv = p.querySelector('.nx-pv'), b = p.querySelector('b');
    const out = { id: p.id, box: [Math.round(box.l), Math.round(box.t), Math.round(box.w), Math.round(box.h)], problems: [] };
    if (!inside(box, { l: 0, t: 0, r: W, b: H })) out.problems.push('outside the window');
    if (!inside(box, main)) out.problems.push('outside the open screen');
    bars.forEach(([id, bar]) => { if (over(box, bar)) out.problems.push('under #' + id); });
    if (pv && over(k, r(pv))) out.problems.push('its kind is over its number');
    if (over(k, r(b))) out.problems.push('its name is over its number');
    if (pv && !inside(r(pv), box)) out.problems.push('its kind is cut off');
    const lh = parseFloat(getComputedStyle(b).lineHeight);
    out.lines = Math.round((b.clientHeight - parseFloat(getComputedStyle(b).paddingTop) - parseFloat(getComputedStyle(b).paddingBottom)) / lh);
    out.cut = b.scrollHeight > b.clientHeight + 1;
    out.name = b.textContent;
    return out;
  });
  const wide = [];
  if (document.documentElement.scrollWidth > W) wide.push('the page is ' + document.documentElement.scrollWidth + ' wide');
  document.querySelectorAll('#nx *').forEach((el) => {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || el.closest('[hidden]')) return;
    if (b.right > W + 0.5 || b.left < -0.5) wide.push((el.id ? '#' + el.id : el.className || el.tagName) + ' ' + Math.round(b.left) + ' to ' + Math.round(b.right));
  });
  const strip = Array.from(document.querySelectorAll('#nxstrip button')).map((x) => [x.id, vis(x) && inside(r(x), { l: 0, t: 0, r: W, b: H })]);
  const m = $('nxmain');
  return {
    pads, wide, strip,
    scroll: [m.scrollHeight, m.clientHeight, window.scrollY, document.documentElement.scrollHeight, H],
    now: inside(r($('nxnow')), main) && vis($('nxnow')),
    nowBox: r($('nxnow')), padsBox: r($('nxpads')),
    bank: vis($('nxbank')) && inside(r($('nxbank')), main), mode: vis($('nxmode')) && inside(r($('nxmode')), main),
    more: vis($('nxmore')),
    transVol: ['nxtrans', 'nxtranstime', 'nxvol'].map((id) => vis($(id)) && inside(r($(id)), main)),
    tabs: Array.from(document.querySelectorAll('#nxtabs [role="tab"]')).map((t) => { const b = r(t); return [t.id, Math.round(b.l), Math.round(b.t), Math.round(b.w), Math.round(b.h)]; }),
    place: r($('nxplace')), foot: r($('nxfoot')), tabsBox: r($('nxtabs')), stripBox: r($('nxstrip')), sbar: r(document.querySelector('.nx-sbar')),
    sbarColour: getComputedStyle(document.querySelector('.nx-sbar')).backgroundColor, placeColour: getComputedStyle($('nxplace')).backgroundColor,
  };
}
// The controls the B7 report named, and the other tappable rows: a real button, and no role or popup that hides it.
function buttons() {
  const out = [];
  const look = (el, what) => {
    if (!el) { out.push(what + ': not there'); return; }
    if (el.tagName !== 'BUTTON') out.push(what + ' is a ' + el.tagName);
    if (el.getAttribute('role')) out.push(what + ' has role ' + el.getAttribute('role'));
    if (el.hasAttribute('aria-haspopup')) out.push(what + ' has aria-haspopup');
  };
  look(document.getElementById('nxnode'), 'the node button');
  look(document.getElementById('nxstrobeset'), 'the FX Settings button');
  document.querySelectorAll('#nxfxslots .nx-slotb').forEach((b) => look(b, 'FX slot ' + b.id));
  document.querySelectorAll('#nxliblist > .nx-row[data-key]').forEach((b) => look(b, 'Library row ' + b.textContent.slice(0, 20)));
  document.querySelectorAll('#nxbasics > .nx-row').forEach((b) => look(b, 'Setup row ' + b.id));
  document.querySelectorAll('#nxadvanced > a.nx-row').forEach((a) => { if (a.getAttribute('role')) out.push('Setup link ' + a.id + ' has role ' + a.getAttribute('role')); });
  document.querySelectorAll('#nx [aria-haspopup]').forEach((x) => out.push((x.id || x.className) + ' has aria-haspopup'));
  return out;
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const shots = process.env.NXLX_WIDE_SHOTS || '';
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const problems = [];
  const expected = /status of (400|403|409|503)/;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const post = (p, body) => ctx.request.post(base + p, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (p) => ctx.request.get(base + p).then((r) => r.json());
  // (polled from here, one look at a time: a waitForFunction given an async function does not poll)
  const until = async (fn, what, ms) => {
    const end = Date.now() + (ms || 8000);
    let last;
    for (;;) {
      last = await fn();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(100);
    }
  };
  const shot = async (frame, what) => { if (shots && SHOTS[frame]) await page.screenshot({ path: path.join(shots, frame + '_' + what + '.png') }); };
  const press = async (sel, ms) => {
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await pause(ms);
    await page.mouse.up();
  };
  const before = (await get('/api/pads')).banks;
  const shaders = (await get('/api/modules')).modules.some((x) => x.id === 'shaders' && x.enabled);
  try {
    // (FX are a part of the Shaders and Vibes module: on, so the FX page has its slots and the Strobe)
    if (!shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    await post('/api/control', { action: 'stop' });
    // bank B: a long name, short ones, an empty pad, so a frame shows each kind of pad
    for (let i = 0; i < 16; i++) {
      const body = i === 0 ? { label: LONG, file: 'intro.mkv' } : i === 15 ? { label: '', file: '' } : { label: 'Pad ' + (i + 1), file: 'tunnel.mkv' };
      assert.strictEqual(await post('/api/pads', Object.assign({ bank: BANK, index: i, ending: 'loop' }, body)), 200, 'pad B' + (i + 1) + ' is set');
    }
    await page.goto(base + '/next.html#play');
    await until(async () => await page.evaluate(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16) || 'not yet', 'the pads are drawn', 10000);
    await page.click('#nxbank button[data-bank="' + BANK + '"]');
    await until(async () => (await page.textContent('#nxpad-0 b')) === LONG || await page.textContent('#nxpad-0 b'), 'bank B is shown');
    assert.deepStrictEqual(await page.evaluate(buttons), [], 'the node button, the Setup rows and the Library rows are plain buttons');

    for (const [w, h, frame, safe] of FRAMES) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate((s) => {
        const d = document.documentElement.style;
        ['t', 'b'].forEach((k) => { if (s) d.setProperty('--nx-sa-' + k, s[k] + 'px'); else d.removeProperty('--nx-sa-' + k); });
      }, safe || null);
      await page.click('#nxtab-play');
      if ((await page.getAttribute('#nxmode [data-m="live"]', 'aria-pressed')) !== 'true') await page.click('#nxmode [data-m="live"]');
      await pause(250);
      const at = (what) => what + ' at ' + frame + ' (' + w + ' x ' + h + ')';
      const m = await page.evaluate(measure);
      assert.strictEqual(m.pads.length, 16, at('16 pads'));
      assert.deepStrictEqual(m.pads.filter((p) => p.problems.length).map((p) => p.id + ': ' + p.problems.join(', ')), [], at('every pad whole, in view, and its labels apart'));
      assert.deepStrictEqual(m.wide, [], at('nothing wider than the window'));
      assert(m.scroll[0] <= m.scroll[1] && m.scroll[2] === 0 && m.scroll[3] <= m.scroll[4], at('Play has nothing to scroll') + ': ' + JSON.stringify(m.scroll));
      assert.deepStrictEqual(m.strip, [['nxstop', true], ['nxpause', true], ['nxfade', true], ['nxblack', true]], at('Stop first and Blackout last, all four in view'));
      assert(m.now && m.bank && m.mode, at('the Now panel, the banks and Live and FX are in view') + ': ' + JSON.stringify([m.now, m.bank, m.mode]));
      const long = m.pads[0];
      assert(long.lines === 2, at('a long name takes two lines') + ': ' + JSON.stringify(long));
      assert(m.pads.slice(1, 15).every((p) => !p.cut), at('a short name is not cut'));
      const sizes = new Set(m.pads.map((p) => p.box[2] + 'x' + p.box[3]));
      assert.strictEqual(sizes.size, 1, at('the pads are of one size') + ': ' + JSON.stringify([...sizes]));
      assert(m.pads[0].box[3] >= 56, at('a pad is at least 56 px tall') + ': ' + m.pads[0].box[3]);
      const landscape = w >= 760 && w > h;
      if (w >= 760) {
        assert.strictEqual(m.more, false, at('no More'));
        assert.deepStrictEqual(m.transVol, [true, true, true], at('Transition, Time and Volume in view without More'));
      }
      if (landscape) {
        assert(m.nowBox.l >= m.padsBox.r && m.nowBox.t < m.padsBox.b, at('the Now panel stands beside the pads') + ': ' + JSON.stringify([m.nowBox, m.padsBox]));
        // the pads take the room: wider than a phone's column of 480
        assert(m.padsBox.w > 480, at('the pads use the width') + ': ' + m.padsBox.w);
      }
      if (landscape && w < 1200) {
        assert(m.tabsBox.r <= m.stripBox.l + 0.5 && Math.abs(m.tabsBox.t - m.stripBox.t) < 1, at('the tabs stand beside the strip') + ': ' + JSON.stringify([m.tabsBox, m.stripBox]));
      }
      if (w >= 1200) {
        assert(m.tabs.every((t) => t[1] === m.tabs[0][1]) && m.tabs[1][2] > m.tabs[0][2], at('the tabs are a rail') + ': ' + JSON.stringify(m.tabs));
        assert(m.tabsBox.r <= m.place.l + 0.5, at('the rail is left of the place bar'));
      }
      if (safe) {
        // the place bar paints the status bar's room (and the pinned bar does too, in the place colour); the tabs end
        // at the home indicator's room, which is counted once
        assert.strictEqual(Math.round(m.place.t), 0, at('the place bar starts at the top'));
        assert.strictEqual(Math.round(m.place.h), 52 + safe.t, at('the place bar takes the status bar room once'));
        assert.deepStrictEqual([Math.round(m.sbar.t), Math.round(m.sbar.h), m.sbarColour], [0, safe.t, m.placeColour], at('the pinned bar paints the status bar room in the place colour'));
        assert.strictEqual(Math.round(m.foot.b), h, at('the foot reaches the bottom'));
        assert.strictEqual(Math.round(m.foot.b - m.tabsBox.b), safe.b, at('the home indicator room is under the tabs once'));
      } else {
        assert.strictEqual(m.sbar.h, 0, at('no pinned bar without a safe area'));
        // (from 1200 the foot is the strip and the rail, and has no box of its own)
        assert.strictEqual(Math.round(w >= 1200 ? Math.max(m.stripBox.b, m.tabsBox.b) : m.foot.b), h, at('the foot is at the bottom of the window'));
      }
      await shot(frame, '1-play');

      // More: opened and closed, no pad moves
      if (m.more) {
        await page.click('#nxmore');
        assert.strictEqual(await page.isVisible('#nxmorebox'), true, at('More opens'));
        const open = await page.evaluate(measure);
        assert.deepStrictEqual(open.pads.map((p) => p.box), m.pads.map((p) => p.box), at('More moves no pad'));
        assert.deepStrictEqual(open.wide, [], at('More is not wider than the window'));
        assert(open.scroll[0] <= open.scroll[1], at('More makes nothing to scroll'));
        assert.deepStrictEqual(await page.evaluate(() => ['nxtrans', 'nxtranstime', 'nxvol'].map((id) => { const b = document.getElementById(id).getBoundingClientRect(), mb = document.getElementById('nxmain').getBoundingClientRect(); return b.height > 0 && b.top >= mb.top && b.bottom <= mb.bottom; })), [true, true, true], at('More shows Transition, Time and Volume in view'));
        await shot(frame, '2-play-more');
        await page.click('#nxmore');
        assert.deepStrictEqual((await page.evaluate(measure)).pads.map((p) => p.box), m.pads.map((p) => p.box), at('closing More moves no pad'));
      } else await shot(frame, '2-play-more');

      // the pad selector: a hold opens it; under its kinds the list starts at once, for every kind
      await press('#nxpad-1', 700);
      await page.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
      for (const k of ['clips', 'stills', 'inputs', 'shaders']) {
        await page.click('#nxpadkinds [data-k="' + k + '"]');
        await pause(150);
        const gap = await page.evaluate(() => {
          const kinds = document.getElementById('nxpadkinds').getBoundingClientRect(), list = document.getElementById('nxpadlist').getBoundingClientRect();
          return Math.round(list.top - kinds.bottom);
        });
        assert(gap <= 40, at('the selector\'s list starts under its kinds, ' + k) + ': ' + gap);
        assert.deepStrictEqual(await page.evaluate(() => { const s = document.getElementById('nxpadsheet').getBoundingClientRect(); return [s.width <= window.innerWidth, s.height <= window.innerHeight]; }), [true, true], at('the selector is inside the window'));
      }
      await page.click('#nxpadkinds [data-k="clips"]');
      await shot(frame, '3-pad-selector');
      await page.click('#nxpadcancel');
      await page.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });

      // FX: its slots are buttons; the page does not scroll
      await page.click('#nxmode [data-m="fx"]');
      await until(async () => await page.evaluate(() => document.querySelectorAll('#nxfxslots .nx-slotb').length > 0) || 'no slots', at('FX is drawn'));
      await pause(200);
      assert.deepStrictEqual(await page.evaluate(buttons), [], at('the FX slots and the Settings button are plain buttons'));
      assert.deepStrictEqual(await page.evaluate(() => { const m = document.getElementById('nxmain'); return [m.scrollHeight <= m.clientHeight, document.documentElement.scrollWidth <= window.innerWidth]; }), [true, true], at('FX: the page does not scroll'));
      await shot(frame, '4-fx');
      // a slot's popup with nothing playing: the node's sentence is read whole, in two lines at most
      await page.click('#nxfx-1');
      await page.waitForSelector('#nxfxsheet:not([hidden])', { timeout: 5000 });
      await until(async () => (await page.textContent('#nxfxmsg')) !== '' || 'no message', at('the FX popup says why'), 4000).catch(() => {});
      await pause(300);
      const said = await page.evaluate(() => { const e = document.getElementById('nxfxmsg'); return { text: e.textContent, cut: e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1 }; });
      assert.strictEqual(said.cut, false, at('the FX popup\'s message is not cut') + ': ' + JSON.stringify(said));
      await shot(frame, '4b-fx-slot');
      await page.click('#nxfxclose');
      await page.waitForSelector('#nxfxsheet', { state: 'hidden', timeout: 5000 });
      await page.click('#nxmode [data-m="live"]');

      // Library, Control, Setup: nothing wider than the window
      for (const tab of ['library', 'control', 'setup']) {
        await page.click('#nxtab-' + tab);
        if (tab === 'library') await until(async () => await page.evaluate(() => document.querySelectorAll('#nxliblist > .nx-row[data-key]').length > 0) || 'empty', at('the Library is read'));
        if (tab === 'setup' && await page.isVisible('#nxsetback')) await page.click('#nxsetback');
        await pause(250);
        assert.deepStrictEqual((await page.evaluate(measure)).wide, [], at(tab + ': nothing wider than the window'));
        await shot(frame, (tab === 'library' ? '5-' : tab === 'control' ? '6-' : '7-') + tab);
      }
      assert.deepStrictEqual(await page.evaluate(buttons), [], at('the Library rows are plain buttons'));
      await page.click('#nxset-startup');
      await page.waitForSelector('#nxpg-startup:not([hidden])', { timeout: 5000 });
      await pause(250);
      const pg = await page.evaluate(() => { const b = document.getElementById('nxpg-startup').getBoundingClientRect(); return [Math.round(b.width), document.documentElement.scrollWidth <= window.innerWidth]; });
      assert(pg[0] <= 640 && pg[1], at('a Setup page keeps a line length that reads') + ': ' + pg);
      await shot(frame, '8-setup-startup');
      if (await page.isVisible('#nxsetback')) await page.click('#nxsetback');
      await page.click('#nxtab-play');
    }
    await page.evaluate(() => { ['t', 'b'].forEach((k) => document.documentElement.style.removeProperty('--nx-sa-' + k)); });
    assert.deepStrictEqual(problems, [], 'the page printed problems: ' + problems.join('; '));
  } finally {
    const quiet = (p) => p.catch(() => {});
    for (let i = 0; i < 16; i++) await quiet(post('/api/pads', Object.assign({ bank: BANK, index: i }, before[BANK].pads[i])));
    if (!shaders) await quiet(post('/api/modules/shaders', { enabled: false }));
    await ctx.close().catch(() => {});
  }
}

module.exports = { check, measure, buttons };

// Run alone: a node of the harness, a device paired with its PIN, the checks, and the node stopped again.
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'wide test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel at every width: OK');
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
