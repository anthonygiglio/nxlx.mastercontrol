// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel at the widths of the devices it is used on (D164, mctl/web/next.html): Fire tablets and iPads both
// ways, upright tablets of 800 and 820 (and one whose keyboard is open), a laptop, a wide upright screen, iPhones in
// Safari and saved to the Home Screen, a phone on its side with its notch, small Android phones, the seams at 759/760
// and 1199/1200, and frames too short for 16 pads of 56 px, against the node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-wide.js   (needs playwright and a Chromium)
// With NXLX_WIDE_SHOTS=<folder> it also saves pictures of the screens there.
//
// What is held, at every frame: every pad and every control of Play can be reached (scrolled to where the frame is
// too short, and then on top and in view), none under the strip or the tabs; nothing is wider than the window; Play
// has nothing to scroll where 16 pads of 56 px fit, and the window itself never scrolls; Stop is the first of the strip
// and Blackout the last; no pad's kind or name is over its number; a long name takes two lines before it is cut; no
// real term (Transition, Crossfade, Time, Volume, the caption, what plays and its time) is cut. More opens over the
// pads, not over Live and FX or the banks, moves no pad, and closes with Less, Escape and a tap elsewhere, which plays
// no pad. On wide frames Transition, Time and Volume are in view without More; in landscape (4 wide for 3 tall, which a
// keyboard does not reach) the Now panel is beside the pads and the tabs beside the strip, and from 1200 a rail, first
// in the panel, vertical, moved along with Up and Down. The volume's mark at 100 stands under the thumb at 100. The
// same layout is held in two older engines: one where the pads' box is size-contained (contain: layout size style)
// and one with no container queries (the sheet with its @container and cq rules taken out). With the safe areas set
// (the --nx-sa-* variables, which the page takes from env(); Chromium has no such insets to emulate) each inset is
// counted once. The pads of bank B are put back as they were.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const BANK = 1;
const LONG = 'Oscilloscope spirals over the long wall';
// [width, height, name, safe areas {t, r, b, l} or null, Play: 'no' scroll, 'must' scroll or 'may' scroll]
const FRAMES = [
  [1024, 600, 'fire-landscape', null, 'no'], [600, 1024, 'fire-portrait', null, 'no'],
  [820, 1180, 'ipad-portrait', null, 'no'], [800, 1280, 'tablet-portrait', null, 'no'],
  [800, 700, 'tablet-keyboard', null, 'may'], [1180, 820, 'ipad-landscape', null, 'no'],
  [1440, 900, 'laptop', null, 'no'], [1200, 1300, 'wide-portrait', null, 'no'],
  [759, 1000, 'seam-759', null, 'no'], [760, 1000, 'seam-760', null, 'no'],
  [1199, 800, 'seam-1199', null, 'no'], [1200, 800, 'seam-1200', null, 'no'],
  [393, 852, 'phone', null, 'no'], [393, 659, 'iphone-safari', null, 'no'], [360, 800, 'phone-small', null, 'no'],
  [393, 852, 'iphone-home-screen', { t: 59, b: 34 }, 'no'],
  [844, 390, 'phone-side', { l: 59, r: 59, b: 21 }, 'must'],
  [320, 454, 'small-short', null, 'must'], [640, 360, 'short-landscape', null, 'must'],
];
const SHOTS = { 'fire-landscape': 1, laptop: 1, 'iphone-home-screen': 1, 'iphone-safari': 1, 'ipad-landscape': 1, 'ipad-portrait': 1, 'tablet-portrait': 1, 'wide-portrait': 1, 'small-short': 1, 'phone-side': 1 };
const landscapeAt = (w, h) => w >= 760 && w * 3 >= h * 4;

/* eslint-disable no-undef */
// Everything measured on Play at one frame.
function measure() {
  const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const $ = (id) => document.getElementById(id);
  const vis = (el) => { const b = el.getBoundingClientRect(); return !!(b.width && b.height) && getComputedStyle(el).visibility !== 'hidden'; };
  const W = window.innerWidth, H = window.innerHeight, main = r($('nxmain'));
  const over = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const inside = (a, b) => a.l >= b.l - 0.5 && a.r <= b.r + 0.5 && a.t >= b.t - 0.5 && a.b <= b.b + 0.5;
  const pads = Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((p) => {
    const box = r(p), k = r(p.querySelector('.nx-k')), pv = p.querySelector('.nx-pv'), b = p.querySelector('b');
    const out = { id: p.id, box: [Math.round(box.l), Math.round(box.t), Math.round(box.w), Math.round(box.h)], problems: [] };
    if (pv && over(k, r(pv))) out.problems.push('its kind is over its number');
    if (over(k, r(b))) out.problems.push('its name is over its number');
    if (pv && !inside(r(pv), box)) out.problems.push('its kind is cut off');
    const lh = parseFloat(getComputedStyle(b).lineHeight);
    out.lines = Math.round((b.clientHeight - parseFloat(getComputedStyle(b).paddingTop) - parseFloat(getComputedStyle(b).paddingBottom)) / lh);
    out.cut = b.scrollHeight > b.clientHeight + 1;
    return out;
  });
  const wide = [];
  if (document.documentElement.scrollWidth > W) wide.push('the page is ' + document.documentElement.scrollWidth + ' wide');
  document.querySelectorAll('#nx *').forEach((el) => {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || el.closest('[hidden]')) return;
    if (b.right > W + 0.5 || b.left < -0.5) wide.push((el.id ? '#' + el.id : el.className || el.tagName) + ' ' + Math.round(b.left) + ' to ' + Math.round(b.right));
  });
  // the real terms, read whole where they are shown
  const cut = [];
  const terms = ['#nxtranscap', '#nxtrans > button', '#nxmorebox .nx-sl > span:first-child', '#nxnowname', '.nx-now .nx-tc', '#nxpadscap', '#nxmode button', '#nxbank button', '#nxstrip button', '#nxtabs button', '#nxmore'];
  terms.forEach((sel) => document.querySelectorAll(sel).forEach((el) => {
    if (!vis(el) || el.closest("[hidden]") || el.clientWidth <= 1) return;     // (a name kept for a screen reader only)
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) cut.push(sel + ' "' + el.textContent + '" ' + el.scrollWidth + '>' + el.clientWidth);
  }));
  const strip = Array.from(document.querySelectorAll('#nxstrip button')).map((x) => [x.id, vis(x) && inside(r(x), { l: 0, t: 0, r: W, b: H })]);
  const m = $('nxmain');
  return {
    pads, wide, cut, strip,
    scroll: [m.scrollHeight, m.clientHeight, window.scrollY, document.documentElement.scrollHeight, H],
    nowBox: r($('nxnow')), padsBox: r($('nxpads')),
    more: vis($('nxmore')),
    transVol: ['nxtrans', 'nxtranstime', 'nxvol'].map((id) => vis($(id)) && inside(r($(id)), main)),
    tabs: Array.from(document.querySelectorAll('#nxtabs [role="tab"]')).map((t) => { const b = r(t); return [t.id, Math.round(b.l), Math.round(b.t), Math.round(b.w), Math.round(b.h)]; }),
    place: r($('nxplace')), foot: r($('nxfoot')), tabsBox: r($('nxtabs')), stripBox: r($('nxstrip')), sbar: r(document.querySelector('.nx-sbar')),
    sbarColour: getComputedStyle(document.querySelector('.nx-sbar')).backgroundColor, placeColour: getComputedStyle($('nxplace')).backgroundColor,
    footDisplay: getComputedStyle($('nxfoot')).display, first: $('nx').firstElementChild.id, orient: $('nxtabs').getAttribute('aria-orientation'),
  };
}
// Every pad and control of Play, scrolled to as a finger or the keyboard would: then whole in the open screen and in
// the window, under no bar, and the thing a tap at its middle lands on. The open screen is put back at its top.
function reach(safe) {
  const $ = (id) => document.getElementById(id);
  const r = (el) => el.getBoundingClientRect();
  const W = window.innerWidth, H = window.innerHeight, main = $('nxmain');
  const vis = (el) => { const b = r(el); return !!(b.width && b.height) && !el.closest('[hidden]'); };
  const bars = ['nxstrip', 'nxtabs', 'nxplace', 'nxstatus'];
  const over = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const s = Object.assign({ t: 0, r: 0, b: 0, l: 0 }, safe || {});
  const out = [];
  const sels = ['#nxpads .nx-pad', '#nxmode button', '#nxbank button', '#nxmore', '#nxtrans > button', '#nxtrans select', '#nxtranstime', '#nxvol'];
  sels.forEach((sel) => document.querySelectorAll(sel).forEach((el) => {
    if (!vis(el)) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const b = r(el), mb = r(main), what = el.id || sel;
    if (b.top < mb.top - 0.5 || b.bottom > mb.bottom + 0.5 || b.left < mb.left - 0.5 || b.right > mb.right + 0.5) out.push(what + ' not whole in the open screen');
    if (b.left < s.l - 0.5 || b.right > W - s.r + 0.5 || b.top < 0 || b.bottom > H + 0.5) out.push(what + ' outside the window or its safe area');
    bars.forEach((id) => { if (over(b, r($(id)))) out.push(what + ' under #' + id); });
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(b.height / 2, 20));
    if (!hit || (hit !== el && !el.contains(hit))) out.push(what + ' is under ' + (hit ? hit.id || hit.className || hit.tagName : 'nothing'));
  }));
  document.querySelectorAll('#nxstrip button, #nxtabs button').forEach((el) => {
    const b = r(el);
    if (b.left < s.l - 0.5 || b.right > W - s.r + 0.5 || b.bottom > H - s.b + 0.5) out.push(el.id + ' outside the safe area');
  });
  main.scrollTop = 0;
  return out;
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
// The sheet as an older engine reads it: 'contain', the pads' box size-contained; 'nocq', no container queries (the
// @container rules, the cq units' @supports and the container properties taken out). Says whether any is left.
async function olderEngine(mode) {
  const link = document.querySelector('link[rel="stylesheet"][href="/next.css"]');
  let css = await (await fetch(link.href)).text();
  const cutBlocks = (text, at) => {
    for (let i = text.indexOf(at); i >= 0; i = text.indexOf(at)) {
      let j = text.indexOf('{', i), depth = 0;
      for (; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}' && --depth === 0) break; }
      text = text.slice(0, i) + text.slice(j + 1);
    }
    return text;
  };
  if (mode === 'nocq') css = cutBlocks(cutBlocks(css, '@container'), '@supports (height: 1cqh)').replace(/container(-type|-name)?\s*:[^;}]*;?/g, '');
  else css += '\n.nx-padbox { contain: layout size style; }';
  const st = document.createElement('style');
  st.textContent = css;
  link.after(st);
  link.remove();
  return /\dcq[hwib]|@container|container-type/.test(css);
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
  const open = async (c) => {
    const page = await c.newPage();
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    await page.goto(base + '/next.html#play');
    await until(async () => await page.evaluate(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16) || 'not yet', 'the pads are drawn', 10000);
    await page.click('#nxbank button[data-bank="' + BANK + '"]');
    await until(async () => (await page.textContent('#nxpad-0 b')) === LONG || await page.textContent('#nxpad-0 b'), 'bank B is shown');
    return page;
  };
  const setFrame = async (page, w, h, safe) => {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((s) => {
      const d = document.documentElement.style;
      ['t', 'r', 'b', 'l'].forEach((k) => { if (s && s[k]) d.setProperty('--nx-sa-' + k, s[k] + 'px'); else d.removeProperty('--nx-sa-' + k); });
    }, safe || null);
    await page.click('#nxtab-play');
    if ((await page.getAttribute('#nxmode [data-m="live"]', 'aria-pressed')) !== 'true') await page.click('#nxmode [data-m="live"]');
    await pause(250);
  };
  let frameName = '';
  const shot = async (page, what) => { if (shots && SHOTS[frameName]) await page.screenshot({ path: path.join(shots, frameName + '_' + what + '.png') }); };
  // Play's layout at one frame, as every engine must give it
  const layout = async (page, w, h, safe, scroll, at) => {
    const m = await page.evaluate(measure);
    assert.strictEqual(m.pads.length, 16, at('16 pads'));
    assert.deepStrictEqual(m.pads.filter((p) => p.problems.length).map((p) => p.id + ': ' + p.problems.join(', ')), [], at('every pad\'s labels apart'));
    assert.deepStrictEqual(await page.evaluate(reach, safe || null), [], at('every pad and control of Play can be reached'));
    assert.deepStrictEqual(m.wide, [], at('nothing wider than the window'));
    assert.deepStrictEqual(m.cut, [], at('no real term is cut'));
    assert(m.scroll[2] === 0 && m.scroll[3] <= m.scroll[4], at('the window does not scroll') + ': ' + JSON.stringify(m.scroll));
    if (scroll === 'no') assert(m.scroll[0] <= m.scroll[1], at('Play has nothing to scroll') + ': ' + JSON.stringify(m.scroll));
    if (scroll === 'must') assert(m.scroll[0] > m.scroll[1], at('Play scrolls where 16 pads of 56 px do not fit') + ': ' + JSON.stringify(m.scroll));
    assert.deepStrictEqual(m.strip, [['nxstop', true], ['nxpause', true], ['nxfade', true], ['nxblack', true]], at('Stop first and Blackout last, all four in view'));
    assert(m.pads[0].lines === 2, at('a long name takes two lines') + ': ' + JSON.stringify(m.pads[0]));
    assert(m.pads.slice(1, 15).every((p) => !p.cut), at('a short name is not cut'));
    const sizes = new Set(m.pads.map((p) => p.box[2] + 'x' + p.box[3]));
    assert.strictEqual(sizes.size, 1, at('the pads are of one size') + ': ' + JSON.stringify([...sizes]));
    assert(m.pads[0].box[3] >= 56 && m.pads[0].box[2] >= 56, at('a pad is at least 56 px') + ': ' + m.pads[0].box);
    assert.notStrictEqual(m.footDisplay, 'contents', at('the foot keeps its own box'));
    const landscape = landscapeAt(w, h);
    if (w >= 760) {
      assert.strictEqual(m.more, false, at('no More'));
      // (in view, or reached by scrolling where Play scrolls: reach() holds that)
      if (scroll === 'no') assert.deepStrictEqual(m.transVol, [true, true, true], at('Transition, Time and Volume in view without More'));
    } else assert.strictEqual(m.more, true, at('More is there'));
    if (landscape) {
      assert(m.nowBox.l >= m.padsBox.r && m.nowBox.t < m.padsBox.b, at('the Now panel stands beside the pads') + ': ' + JSON.stringify([m.nowBox, m.padsBox]));
      assert(m.padsBox.w > m.nowBox.w, at('the pads take more of the width than the Now panel') + ': ' + [m.padsBox.w, m.nowBox.w]);
    } else assert(m.nowBox.b <= m.padsBox.t, at('upright, the Now panel is over the pads') + ': ' + JSON.stringify([m.nowBox, m.padsBox]));
    if (landscape && w < 1200) assert(m.tabsBox.r <= m.stripBox.l + 0.5 && Math.abs(m.tabsBox.t - m.stripBox.t) < 1, at('the tabs stand beside the strip') + ': ' + JSON.stringify([m.tabsBox, m.stripBox]));
    if (!landscape && w < 1200) assert(m.tabsBox.t >= m.stripBox.b - 0.5, at('upright, the tabs are under the strip'));
    if (w >= 1200) {
      assert(m.tabs.every((t) => t[1] === m.tabs[0][1]) && m.tabs[1][2] > m.tabs[0][2], at('the tabs are a rail') + ': ' + JSON.stringify(m.tabs));
      assert(m.tabsBox.r <= m.place.l + 0.5, at('the rail is left of the place bar'));
      assert.deepStrictEqual([m.first, m.orient], ['nxtabs', 'vertical'], at('the rail is first in the panel and vertical'));
    } else assert.deepStrictEqual([m.first, m.orient], ['nxplace', null], at('the tabs are in the foot, not vertical'));
    // the bank buttons end where the pads end
    const bank = await page.evaluate(() => [document.getElementById('nxbank').getBoundingClientRect().right, document.getElementById('nxpads').getBoundingClientRect().right]);
    assert(Math.abs(bank[0] - bank[1]) <= 1, at('the banks end where the pads end') + ': ' + bank);
    const sa = Object.assign({ t: 0, b: 0 }, safe || {});
    if (sa.t) {
      assert.strictEqual(Math.round(m.place.t), 0, at('the place bar starts at the top'));
      assert.strictEqual(Math.round(m.place.h), 52 + sa.t, at('the place bar takes the status bar room once'));
      assert.deepStrictEqual([Math.round(m.sbar.t), Math.round(m.sbar.h), m.sbarColour], [0, sa.t, m.placeColour], at('the pinned bar paints the status bar room in the place colour'));
    } else assert.strictEqual(m.sbar.h, 0, at('no pinned bar without a top safe area'));
    assert.strictEqual(Math.round(m.foot.b), h, at('the foot reaches the bottom'));
    if (sa.b) assert.strictEqual(Math.round(m.foot.b - Math.max(m.tabsBox.b, m.stripBox.b)), sa.b, at('the home indicator room is under the foot once'));
    return m;
  };
  // More, under 760: over the pads and not over Live and FX or the banks; Less, Escape and a tap elsewhere close it
  const more = async (page, m, scroll, at) => {
    const posts = [];
    const seen = (q) => { if (q.method() === 'POST') posts.push(q.url()); };
    await page.click('#nxmore');
    assert.strictEqual(await page.isVisible('#nxmorebox'), true, at('More opens'));
    const o = await page.evaluate(measure);
    // (where Play is too short for the box, the open screen scrolls to it, and only there)
    if (scroll === 'no') assert.deepStrictEqual(o.pads.map((p) => p.box), m.pads.map((p) => p.box), at('More moves no pad'));
    assert.deepStrictEqual(await page.evaluate(() => ['nxtranscut', 'nxtransx', 'nxtransmore', 'nxtranstime', 'nxvol'].filter((id) => {
      const e = document.getElementById(id), b = e.getBoundingClientRect(), mb = document.getElementById('nxmain').getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !(b.height > 0 && b.top >= mb.top - 0.5 && b.bottom <= mb.bottom + 0.5 && hit && (hit === e || e.contains(hit)));
    })), [], at('More\'s controls are in view and on top'));
    assert.deepStrictEqual(o.wide, [], at('More is not wider than the window'));
    assert.deepStrictEqual(o.cut, [], at('More: no real term is cut'));
    const cover = await page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect(), box = r('nxmorebox');
      const over = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      return {
        bank: over(box, r('nxbank')), mode: over(box, r('nxmode')), cap: document.getElementById('nxpadscap').clientWidth > 1 && over(box, r('nxpadscap')), now: over(box, r('nxnow')),
        pads: Array.from(document.querySelectorAll('#nxpads .nx-pad')).filter((p) => over(box, p.getBoundingClientRect())).length,
        controls: ['nxtrans', 'nxtranstime', 'nxvol'].map((id) => { const b = r(id); return b.height > 0 && b.top >= box.top && b.bottom <= box.bottom && b.left >= box.left && b.right <= box.right; }),
      };
    });
    assert.deepStrictEqual([cover.bank, cover.mode, cover.cap, cover.now, cover.controls], [false, false, false, false, [true, true, true]], at('More covers neither the banks nor Live and FX, and holds its controls') + ': ' + JSON.stringify(cover));
    assert(cover.pads <= 8, at('More covers at most two rows of pads') + ': ' + cover.pads);
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.isVisible('#nxmorebox'), false, at('Escape closes More'));
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxmore', at('Escape gives the focus back to More'));
    await page.click('#nxmore');
    await shot(page, '2-play-more');
    // a tap on a pad with a clip that the box does not cover (B15): More closes, and the pad is not played
    await page.locator('#nxpad-14').scrollIntoViewIfNeeded();
    const last = await page.locator('#nxpad-14').boundingBox();
    page.on('request', seen);
    await page.mouse.click(last.x + last.width / 2, last.y + last.height / 2);
    await pause(300);
    page.off('request', seen);
    assert.strictEqual(await page.isVisible('#nxmorebox'), false, at('a tap on the pads closes More'));
    assert.deepStrictEqual([posts, await page.isVisible('#nxpadsheet')], [[], false], at('that tap plays no pad'));
    await page.click('#nxmore');
    await page.click('#nxmore');
    assert.strictEqual(await page.isVisible('#nxmorebox'), false, at('Less closes More'));
    if (scroll === 'no') assert.deepStrictEqual((await page.evaluate(measure)).pads.map((p) => p.box), m.pads.map((p) => p.box), at('closing More moves no pad'));
    await page.evaluate(() => { document.getElementById('nxmain').scrollTop = 0; });
  };
  const press = async (page, sel, ms) => {
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await pause(ms);
    await page.mouse.up();
  };
  // the mark at 100 under the thumb at 100: the thumb found in a picture of the slider, read in a blank page
  const blankCtx = await browser.newContext();
  const blank = await blankCtx.newPage();
  const tick = async (page, at) => {
    const shut = await page.isVisible('#nxmore');
    if (shut) await page.click('#nxmore');
    const box = await page.evaluate(() => {
      const v = document.getElementById('nxvol'), t = document.getElementById('nxvoltick');
      v.max = '130'; v.value = '100'; t.hidden = false; t.style.setProperty('--nx-p', String(100 / 130));
      const b = v.getBoundingClientRect(), k = t.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height, tick: k.left + k.width / 2 };
    });
    const png = await page.screenshot({ clip: { x: box.x, y: box.y + box.h / 2 - 6, width: box.w, height: 1 } });
    const xs = await blank.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = 1;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, img.width, 1).data, lum = [];
      for (let i = 0; i < img.width; i++) lum.push(d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]);
      const top = Math.max(...lum), low = Math.min(...lum), on = [];
      lum.forEach((v, i) => { if (v >= low + (top - low) * 0.6) on.push(i); });
      return [on[0], on[on.length - 1]];
    }, 'data:image/png;base64,' + png.toString('base64'));
    const centre = box.x + (xs[0] + xs[1] + 1) / 2, wide = xs[1] - xs[0] + 1;
    if (shut) await page.click('#nxmore');
    assert(Math.abs(centre - box.tick) <= 0.75 && wide >= 16 && wide <= 24, at('the mark at 100 stands under the thumb at 100') + ': ' + JSON.stringify({ thumb: xs, centre, tick: box.tick }));
  };

  const before = (await get('/api/pads')).banks;
  const shaders = (await get('/api/modules')).modules.some((x) => x.id === 'shaders' && x.enabled);
  const extra = [];
  try {
    // (FX are a part of the Shaders and Vibes module: on, so the FX page has its slots and the Strobe)
    if (!shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    await post('/api/control', { action: 'stop' });
    // bank B: a long name, short ones, an empty pad, so a frame shows each kind of pad
    for (let i = 0; i < 16; i++) {
      const body = i === 0 ? { label: LONG, file: 'intro.mkv' } : i === 15 ? { label: '', file: '' } : { label: 'Pad ' + (i + 1), file: 'tunnel.mkv' };
      assert.strictEqual(await post('/api/pads', Object.assign({ bank: BANK, index: i, ending: 'loop' }, body)), 200, 'pad B' + (i + 1) + ' is set');
    }
    const page = await open(ctx);
    assert.deepStrictEqual(await page.evaluate(buttons), [], 'the node button, the Setup rows and the Library rows are plain buttons');

    for (const [w, h, frame, safe, scroll] of FRAMES) {
      frameName = frame;
      const at = (what) => what + ' at ' + frame + ' (' + w + ' x ' + h + ')';
      await setFrame(page, w, h, safe);
      const m = await layout(page, w, h, safe, scroll, at);
      await shot(page, '1-play');
      if (m.more) await more(page, m, scroll, at);
      if (frame === 'phone' || frame === 'laptop') await tick(page, at);
      if (frame === 'laptop') {
        // the rail: Up and Down move along it as Left and Right do, and the keyboard meets it first
        await page.focus('#nxtab-play');
        await page.keyboard.press('ArrowDown');
        assert.strictEqual(await page.getAttribute('#nxtab-library', 'aria-selected'), 'true', at('Down moves along the rail'));
        await page.keyboard.press('ArrowUp');
        assert.strictEqual(await page.getAttribute('#nxtab-play', 'aria-selected'), 'true', at('Up moves back'));
        // (the open tab comes before every control of the place bar and the open screen in the order of the page)
        assert.strictEqual(await page.evaluate(() => {
          const tab = document.getElementById('nxtab-play'), all = Array.from(document.querySelectorAll('#nx button, #nx a[href], #nx input, #nx select'));
          return all.filter((x) => x.getClientRects().length && !x.closest('#nxtabs')).every((x) => tab.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
        }), true, at('the rail is first for the keyboard'));
      }
      if (scroll !== 'no') continue;     // (the rest is held at the other frames)

      // the pad selector: a hold opens it; under its kinds the list starts at once, for every kind
      await press(page, '#nxpad-1', 700);
      await page.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
      for (const k of ['clips', 'stills', 'inputs', 'shaders']) {
        await page.click('#nxpadkinds [data-k="' + k + '"]');
        await pause(150);
        const gap = await page.evaluate(() => {
          const kinds = document.getElementById('nxpadkinds').getBoundingClientRect(), list = document.getElementById('nxpadlist').getBoundingClientRect();
          return Math.round(list.top - kinds.bottom);
        });
        // (the band between them is the message line's one line of 16 px and no more: a phone showed 33 to 50 px)
        assert(gap <= 16, at('the selector\'s list starts under its kinds, ' + k) + ': ' + gap);
        assert.deepStrictEqual(await page.evaluate(() => { const s = document.getElementById('nxpadsheet').getBoundingClientRect(); return [s.width <= window.innerWidth, s.height <= window.innerHeight]; }), [true, true], at('the selector is inside the window'));
      }
      await page.click('#nxpadkinds [data-k="clips"]');
      await shot(page, '3-pad-selector');
      await page.click('#nxpadcancel');
      await page.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });

      // FX: its slots are buttons; the page does not scroll
      await page.click('#nxmode [data-m="fx"]');
      await until(async () => await page.evaluate(() => document.querySelectorAll('#nxfxslots .nx-slotb').length > 0) || 'no slots', at('FX is drawn'));
      await pause(200);
      assert.deepStrictEqual(await page.evaluate(buttons), [], at('the FX slots and the Settings button are plain buttons'));
      assert.deepStrictEqual(await page.evaluate(() => { const m = document.getElementById('nxmain'); return [m.scrollHeight <= m.clientHeight, document.documentElement.scrollWidth <= window.innerWidth]; }), [true, true], at('FX: the page does not scroll'));
      await shot(page, '4-fx');
      // a slot's popup with nothing playing: the node's sentence is said on two lines at most over the list, and is
      // whole in the line's title
      await page.click('#nxfx-1');
      await page.waitForSelector('#nxfxsheet:not([hidden])', { timeout: 5000 });
      await until(async () => (await page.textContent('#nxfxmsg')).trim() !== '' || 'no message', at('the FX popup says why'), 4000);
      await pause(300);
      const said = await page.evaluate(() => { const e = document.getElementById('nxfxmsg'); return { text: e.textContent, title: e.title, height: e.getBoundingClientRect().height, wide: e.scrollWidth > e.clientWidth + 1 }; });
      assert(said.text.trim().length > 0 && said.title === said.text && said.height <= 36.5 && !said.wide, at('the FX popup\'s message is said on two lines at most, whole in its title') + ': ' + JSON.stringify(said));
      await shot(page, '4b-fx-slot');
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
        await shot(page, (tab === 'library' ? '5-' : tab === 'control' ? '6-' : '7-') + tab);
      }
      assert.deepStrictEqual(await page.evaluate(buttons), [], at('the Library rows are plain buttons'));
      await page.click('#nxset-startup');
      await page.waitForSelector('#nxpg-startup:not([hidden])', { timeout: 5000 });
      await pause(250);
      const pg = await page.evaluate(() => { const b = document.getElementById('nxpg-startup').getBoundingClientRect(); return [Math.round(b.width), document.documentElement.scrollWidth <= window.innerWidth]; });
      assert((w < 760 || pg[0] <= 640) && pg[1], at('a Setup page keeps a line length that reads (from 760, where the list is beside it)') + ': ' + pg);
      await shot(page, '8-setup-startup');
      if (await page.isVisible('#nxsetback')) await page.click('#nxsetback');
      await page.click('#nxtab-play');
    }
    await page.evaluate(() => { ['t', 'r', 'b', 'l'].forEach((k) => document.documentElement.style.removeProperty('--nx-sa-' + k)); });
    if (shots) {
      // pads that could not be read, for the pictures (next-live.js holds it)
      const fail = (route) => route.request().method() === 'GET' ? route.fulfill({ status: 503, json: { error: 'the node is starting' } }) : route.continue();
      const fp = await ctx.newPage();
      await fp.route('**/api/pads', fail);
      for (const [w, h] of [[393, 852], [320, 568]]) {
        await fp.setViewportSize({ width: w, height: h });
        await fp.goto(base + '/next.html#play');
        await until(async () => await fp.evaluate(() => !document.getElementById('nxpadsnote').hidden) || 'not yet', 'the failure is said', 10000);
        await fp.screenshot({ path: path.join(shots, 'pads-unread_' + w + 'x' + h + '.png') });
      }
      await fp.close();
    }

    // the same layout in two older engines
    for (const mode of ['contain', 'nocq']) {
      const old = await browser.newContext({ viewport: { width: 390, height: 844 }, bypassCSP: true });
      extra.push(old);
      await old.addCookies(cookies);
      const op = await open(old);
      assert.strictEqual(await op.evaluate(olderEngine, mode), mode === 'contain', mode + ': the sheet is changed as that engine reads it');
      for (const [w, h, frame, safe, scroll] of FRAMES) {
        frameName = mode + '-' + frame;
        const at = (what) => what + ' at ' + frame + ' (' + w + ' x ' + h + ', ' + mode + ')';
        await setFrame(op, w, h, safe);
        const m = await layout(op, w, h, safe, scroll, at);
        if (m.more) await more(op, m, scroll, at);
      }
    }
    assert.deepStrictEqual(problems, [], 'the page printed problems: ' + problems.join('; '));
  } catch (e) {
    e.message = '(at ' + frameName + ') ' + e.message;     // (a Playwright time-out does not say where it was)
    throw e;
  } finally {
    const quiet = (p) => p.catch(() => {});
    for (let i = 0; i < 16; i++) await quiet(post('/api/pads', Object.assign({ bank: BANK, index: i }, before[BANK].pads[i])));
    if (!shaders) await quiet(post('/api/modules/shaders', { enabled: false }));
    for (const c of extra) await c.close().catch(() => {});
    await blankCtx.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}

module.exports = { check, measure, reach, buttons, olderEngine };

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
