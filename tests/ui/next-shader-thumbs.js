// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The pictures of shaders in the new panel (D181: GET /api/pads `shader_thumbs`, GET /api/shaders `thumb`,
// GET /api/shaders/thumb), against the node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-shader-thumbs.js   (needs playwright and a Chromium)
//
// What the node gives is set by this file (routes over the node's own answers), so it is the same whether or not the
// harness's node can draw the pictures itself: first no key, then a key for one shader of two. What is held, at
// 390 x 844 and 1440 x 900: a shader pad with no key keeps the plain tile; once the node names its picture the pad
// shows it over the whole pad, its SHADER kind and its name still there, and no pad, number, kind or name moves; the
// other shader's pad keeps the plain tile. The Library's Shaders and the pad's source selector put the picture in the
// box of 64 by 36 px that every row has, with or without one: a picture that comes moves no row, the words of every
// row start at one place, and the selector's rows keep one height. An upload in the Library: when the node answers
// that its picture is being made, the row shows it a few seconds later with no reload and nothing moves, and the
// result line says nothing of the picture; when the node answers that it waits, the line says "Picture when the node
// is not playing." On a node without
// shaders nothing is asked for (next-lean.js holds that no /api/shaders route is asked there).
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const BANK = 2, A = 10, B = 11;
const KEY = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const FRAMES = [[390, 844, 'phone'], [1440, 900, 'laptop']];

/* eslint-disable no-undef */
function rects() {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  return Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((p) => {
    const pv = p.querySelector('.nx-pv'), s = pv && getComputedStyle(pv), b = pv && pv.getBoundingClientRect();
    return [p.id, r(p), r(p.querySelector('.nx-k')), r(p.querySelector('b')),
      pv ? [Math.round(b.top + parseFloat(s.paddingTop)), Math.round(b.bottom - parseFloat(s.paddingBottom)), Math.round(b.right - parseFloat(s.paddingRight))] : null];
  });
}
function pad(i) {
  const p = document.getElementById('nxpad-' + i), img = p.querySelector('img.nx-thumb'), pr = p.getBoundingClientRect();
  const fills = img ? (() => { const b = img.getBoundingClientRect(); return Math.abs(b.left - pr.left) <= 1.5 && Math.abs(b.top - pr.top) <= 1.5 && Math.abs(b.width - pr.width) <= 3 && Math.abs(b.height - pr.height) <= 3; })() : false;
  const pv = p.querySelector('.nx-pv'), name = p.querySelector('b');
  return { pic: p.classList.contains('nx-pic'), img: !!img, src: img ? img.getAttribute('src') : '', loaded: !!img && img.complete && img.naturalWidth > 0,
    fills, kind: pv ? pv.textContent : '', name: name ? name.textContent : '' };
}
function rows(sel) {
  return Array.from(document.querySelectorAll(sel)).map((r) => {
    const t = r.querySelector('.nx-lt'), b = t && t.getBoundingClientRect(), w = r.querySelector('.nx-lt + *');
    return { id: r.getAttribute('data-key') || r.getAttribute('data-id'), h: Math.round(r.getBoundingClientRect().height), box: b ? [Math.round(b.width), Math.round(b.height)] : null,
      pic: !!t && t.classList.contains('nx-pic'), img: !!(t && t.querySelector('img')), words: w ? Math.round(w.getBoundingClientRect().left - r.getBoundingClientRect().left) : null };
  });
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  const expected = /status of (404|409)|net::ERR_FAILED/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const api = await browser.newContext();
  await api.addCookies(cookies);
  const post = (path, body) => api.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => api.request.get(base + path).then((r) => r.json());
  const before = { pads: (await get('/api/pads')).banks, shaders: (await get('/api/modules')).modules.some((x) => x.id === 'shaders' && x.enabled) };
  try {
    if (!before.shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    const list = ((await get('/api/shaders')).shaders || []).filter((x) => x && !x.error);
    assert(list.length >= 2, 'the node has two shaders to put on pads');
    const [one, two] = [list[0].id, list[1].id];
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: A, label: '', shader: one }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: B, label: '', shader: two }), 200);
    // a JPEG for the picture, drawn here
    const maker = await api.newPage();
    const jpeg = Buffer.from(await maker.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 180;
      const g = c.getContext('2d');
      ['#7c3aed', '#06b6d4', '#f97316'].forEach((col, i) => { g.fillStyle = col; g.fillRect(i * 107, 0, 107, 180); });
      return c.toDataURL('image/jpeg', 0.8).split(',')[1];
    }), 'base64');
    await maker.close();

    for (const [w, h, frame] of FRAMES) {
      const at = (what) => what + ' (' + frame + ')';
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      require('./routes').patchUnroute(page);
      watch(page, frame);
      let give = false;
      const asked = [];
      // the node's own answers, with its shader keys taken out, and the one key of this file put in once `give`
      await page.route('**/api/pads', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const r = await route.fetch(), d = await r.json();
        delete d.shader_thumbs;
        if (give) d.shader_thumbs = { [one]: KEY };
        return route.fulfill({ response: r, json: d });
      });
      await page.route('**/api/shaders', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const r = await route.fetch(), d = await r.json();
        (d.shaders || []).forEach((x) => { delete x.thumb; if (give && x.id === one) x.thumb = KEY; });
        return route.fulfill({ response: r, json: d });
      });
      await page.route('**/api/shaders/thumb*', async (route) => {
        const u = new URL(route.request().url());
        asked.push([u.searchParams.get('id'), u.searchParams.get('v')]);
        await pause(600);                    // late: it must move nothing when it comes
        if (u.searchParams.get('id') === one && u.searchParams.get('v') === KEY) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg });
        return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no thumbnail yet"}' });
      });

      // -- the pads: the plain tile, then the picture once the node names it, and nothing moves --
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      await page.click('#nxbank button[data-bank="' + BANK + '"]');
      await page.waitForFunction((i) => /shader/i.test(document.querySelector('#nxpad-' + i + ' .nx-pv').textContent), A, { timeout: 10000 });
      const plain = await page.evaluate(pad, A);
      assert.deepStrictEqual([plain.pic, plain.img], [false, false], at('a shader pad the node names no picture for keeps the plain tile'));
      const early = await page.evaluate(rects);
      assert.deepStrictEqual(asked, [], at('nothing is asked for without a key'));
      give = true;                           // the node has made it: named at the next read of the pads (every 5 s)
      await page.waitForFunction((i) => !!document.querySelector('#nxpad-' + i + ' img.nx-thumb'), A, { timeout: 12000 });
      assert.strictEqual((await page.evaluate(pad, A)).pic, false, at('not shown before it has loaded'));
      await page.waitForFunction((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic'), A, { timeout: 10000 });
      const shown = await page.evaluate(pad, A);
      assert(shown.loaded && shown.fills, at('the shader\'s picture has loaded and fills the pad') + ': ' + JSON.stringify(shown));
      assert.strictEqual(shown.src, '/api/shaders/thumb?id=' + encodeURIComponent(one) + '&v=' + KEY, at('asked for by its id and key'));
      assert.deepStrictEqual([shown.kind, shown.name], [plain.kind, plain.name], at('the SHADER kind and the name stay as they are'));
      assert.deepStrictEqual(await page.evaluate(rects), early, at('a picture that comes late moves no pad, number, kind or name'));
      const other = await page.evaluate(pad, B);
      assert.deepStrictEqual([other.pic, other.img], [false, false], at('a shader with no picture yet keeps the plain tile'));

      // -- the source selector: the same picture at the start of the shader's row --
      await page.click('#nxpad-' + A, { button: 'right' });
      await page.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
      if (!(await page.isVisible('#nxpadlist [data-id="' + one + '"]'))) await page.click('#nxpadkinds [data-k="shaders"]');
      await page.waitForFunction((id) => { const r = document.querySelector('#nxpadlist [data-id="' + id + '"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, one, { timeout: 10000 })
        .catch(() => { throw new Error(at('the selector\'s row of the shader shows its picture')); });
      const sheet = await page.evaluate(rows, '#nxpadlist .nx-row');
      assert(sheet.every((r) => r.box && r.box[0] === 64 && r.box[1] === 36), at('every row of shaders has the picture\'s box, with or without one') + ': ' + JSON.stringify(sheet.slice(0, 4)));
      assert.strictEqual(new Set(sheet.map((r) => r.h)).size, 1, at('the rows keep one height'));
      assert.strictEqual(new Set(sheet.map((r) => r.words)).size, 1, at('the words of every row start at one place'));
      assert.deepStrictEqual(sheet.filter((r) => r.pic).map((r) => r.id), [one], at('only the shader the node named has a picture'));
      await page.click('#nxpadcancel');
      await page.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });

      // -- the Library's Shaders: first with no key, then with it (read again when the Library is opened again) --
      give = false;
      await page.click('#nxtabs button[data-tab="library"]');
      await page.click('#nxlibkinds button[data-k="shaders"]');
      await page.waitForFunction((id) => !!document.querySelector('#nxliblist [data-key="shaders:' + id + '"] .nx-lt'), one, { timeout: 10000 });
      await pause(500);
      const bare = await page.evaluate(rows, '#nxliblist .nx-row[data-key]');
      assert(!bare.some((r) => r.pic), at('no key, no picture in the Library'));
      give = true;
      await page.click('#nxtabs button[data-tab="play"]');
      await page.click('#nxtabs button[data-tab="library"]');
      await page.waitForFunction((id) => { const r = document.querySelector('#nxliblist [data-key="shaders:' + id + '"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, one, { timeout: 10000 })
        .catch(() => { throw new Error(at('the Library\'s row of the shader shows its picture')); });
      const lib = await page.evaluate(rows, '#nxliblist .nx-row[data-key]');
      assert(lib.length >= 2 && lib.every((r) => r.box && r.box[0] === 64 && r.box[1] === 36), at('every Library row of shaders has the box') + ': ' + JSON.stringify(lib.slice(0, 4)));
      assert.deepStrictEqual(lib.map((r) => [r.id, r.h, r.words]), bare.map((r) => [r.id, r.h, r.words]), at('the picture moves no row of the Library'));
      assert.strictEqual(new Set(lib.map((r) => r.words)).size, 1, at('the words of every Library row start at one place'));
      const twoRow = lib.filter((r) => r.id === 'shaders:' + two)[0];
      assert(twoRow && !twoRow.pic && !twoRow.img, at('a shader with no picture has the plain box'));
      await ctx.close();
    }

    // -- an upload in the Library: the picture comes with no reload; the line says when only when it waits --
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      require('./routes').patchUnroute(page);
      watch(page, 'upload');
      const UP = 'nxst-upload.fs', LATER = 'nxst-later.fs', SRC = '/*{}*/\nvoid main() { gl_FragColor = vec4(1.0, 0.8, 0.2, 1.0); }\n';
      let madeAt = 0;
      // the node's own answers; the upload's picture state is set here, and the key comes 3 s after the upload
      await page.route('**/api/shaders', async (route) => {
        const req = route.request();
        if (req.method() === 'POST') {
          const b = JSON.parse(req.postData() || '{}');
          const r = await route.fetch(), d = await r.json();
          if (b.action === 'upload' && d.uploaded) {
            delete d.uploaded.thumb; delete d.uploaded.thumb_when;
            if (b.name === UP) { d.uploaded.thumb = 'making'; madeAt = Date.now() + 3000; } else { d.uploaded.thumb = 'pending'; d.uploaded.thumb_when = 'not playing'; }
          }
          return route.fulfill({ response: r, json: d });
        }
        const r = await route.fetch(), d = await r.json();
        (d.shaders || []).forEach((x) => { delete x.thumb; if (x.id === UP && madeAt && Date.now() >= madeAt) x.thumb = KEY; });
        return route.fulfill({ response: r, json: d });
      });
      await page.route('**/api/shaders/thumb*', (route) => {
        const u = new URL(route.request().url());
        if (u.searchParams.get('id') === UP && u.searchParams.get('v') === KEY) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg });
        return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no thumbnail yet"}' });
      });
      await page.goto(base + '/next.html#library');
      await page.waitForFunction(() => window.mctlNext === true, null, { timeout: 10000 });
      await page.click('#nxlibkinds button[data-k="shaders"]');
      await page.waitForFunction(() => document.querySelectorAll('#nxliblist .nx-row[data-key]').length >= 2, null, { timeout: 10000 });
      const loads = [];
      page.on('framenavigated', (f) => { if (f === page.mainFrame()) loads.push(f.url()); });
      await page.setInputFiles('#nxlibfile', [{ name: UP, mimeType: 'text/plain', buffer: Buffer.from(SRC) }]);
      await page.waitForFunction((id) => !!document.querySelector('#nxliblist [data-key="shaders:' + id + '"] .nx-lt'), UP, { timeout: 10000 });
      const line = await page.textContent('#nxlibmsg');
      assert(/Added nxst-upload/.test(line) && !/Picture when/.test(line), 'the line of an upload whose picture is being made says nothing of it: ' + line);
      const bare = await page.evaluate(rows, '#nxliblist .nx-row[data-key]');
      assert(!bare.some((r) => r.id === 'shaders:' + UP && r.pic), 'no picture before the node has made it');
      await page.waitForFunction((id) => { const r = document.querySelector('#nxliblist [data-key="shaders:' + id + '"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, UP, { timeout: 15000 })
        .catch(() => { throw new Error('the uploaded shader\'s row shows its picture with no reload'); });
      assert.deepStrictEqual(loads, [], 'the page was not loaded again');
      const shown = await page.evaluate(rows, '#nxliblist .nx-row[data-key]');
      assert.deepStrictEqual(shown.map((r) => [r.id, r.h, r.words]), bare.map((r) => [r.id, r.h, r.words]), 'the picture moves no row');
      await page.setInputFiles('#nxlibfile', [{ name: LATER, mimeType: 'text/plain', buffer: Buffer.from(SRC.replace('0.8', '0.7')) }]);
      await page.waitForFunction(() => /Added nxst-later/.test(document.getElementById('nxlibmsg').textContent), null, { timeout: 10000 });
      const later = await page.textContent('#nxlibmsg');
      assert(/Picture when the node is not playing\./.test(later), 'the line says when a waiting picture comes: ' + later);
      for (const r of ['**/api/shaders', '**/api/shaders/thumb*']) await page.unroute(r);     // the look may still be reading
      await ctx.close();
      for (const id of [UP, LATER]) await post('/api/shaders', { action: 'delete', id });
    }
    assert.deepStrictEqual(problems, [], 'no errors on the pages');
  } finally {
    for (const i of [A, B]) {
      const p = before.pads[BANK].pads[i];
      await post('/api/pads', Object.assign({ bank: BANK, index: i }, p.shader ? { label: p.label || '', shader: p.shader } : { label: p.label || '', file: p.file || '', ending: p.ending || 'loop' }));
    }
    if (!before.shaders) await post('/api/modules/shaders', { enabled: false });
    await api.close();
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'shader thumbs test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel pictures of shaders: OK');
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
