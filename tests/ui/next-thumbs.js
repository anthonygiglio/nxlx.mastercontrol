// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The pictures of clips and stills in the new panel (D166, mctl/thumbs.py, GET /api/media/thumb), against the real node
// of tests/ui/harness.py, whose mpv makes them; and the two faults folded in with them: the Volume's thumb and More on
// an upright tablet.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-thumbs.js   (needs playwright and a Chromium)
//
// What is held: the node makes a picture of a clip and of a still and names it in GET /api/pads; a pad holding either
// shows it over the whole pad, under its number, its kind and its name, each on a flat band of the page's colour (no
// gradient, no shadow), and the name is on top where it is; a picture that comes late moves nothing (every pad, number
// and name measured before and after), and one that is missing (refused, or a file the node cannot read) leaves the
// plain tile and moves nothing; the live pad keeps its outline over the picture, in the live colour; an empty pad and a
// broken clip's pad have no picture (a shader's pad: next-shader-thumbs.js); all of it at a phone, a tablet both ways and a laptop, in the
// dark, light and night looks. The Library's rows of clips and stills and the pad's source selector show the same
// picture in a box of its own size, there with or without it. The Volume's thumb is 20 px tall in the area's colour,
// not the old 28 px block of the text colour. With More open on an upright tablet, a row of pads the box reaches is
// covered whole, names too, and no pad moves. What this file changes is put back: bank C's pads 5 to 9, the look, the
// shaders' switch, and the two files it adds.
'use strict';

const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const BANK = 2, CLIP = 4, STILL = 5, SHADER = 6, BROKEN = 7, EMPTY = 8;
const MINE = [CLIP, STILL, SHADER, BROKEN, EMPTY];
const STILL_FILE = 'thumbs-still.png', BROKEN_FILE = 'thumbs-broken.mp4';
const FRAMES = [[390, 844, 'phone'], [800, 1280, 'tablet-portrait'], [1180, 820, 'tablet-landscape'], [1440, 900, 'laptop']];
const LOOKS = ['dark-stage', 'light', 'night-red'];

async function until(what, ask, ms) {        // an explicit loop: ask() again until it is true, or say what did not come
  const end = Date.now() + (ms || 30000);
  for (;;) {
    if (await ask()) return;
    if (Date.now() > end) throw new Error(what + ' did not happen in ' + Math.round((ms || 30000) / 1000) + ' s');
    await pause(200);
  }
}

/* eslint-disable no-undef */
// Where every pad and each of its parts is, rounded, to see that nothing moved.
function rects() {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  return { pads: r(document.getElementById('nxpads')), each: Array.from(document.querySelectorAll('#nxpads .nx-pad')).map((p) => {
    // (the kind's words: where they stand, its content box; with a picture it gets a band of its own width, so its box changes)
    const pv = p.querySelector('.nx-pv'), s = pv && getComputedStyle(pv), b = pv && pv.getBoundingClientRect();
    return [p.id, r(p), r(p.querySelector('.nx-k')), r(p.querySelector('b')), pv ? [Math.round(b.top + parseFloat(s.paddingTop)), Math.round(b.bottom - parseFloat(s.paddingBottom)), Math.round(b.right - parseFloat(s.paddingRight))] : null];
  }) };
}
// What a pad shows: its picture, and for each of its words the band behind it and anything that is not flat.
function padLook(i) {
  const p = document.getElementById('nxpad-' + i), img = p.querySelector('img.nx-thumb'), pr = p.getBoundingClientRect();
  const ground = getComputedStyle(document.getElementById('nx')).backgroundColor;
  const probe = document.createElement('i');
  document.getElementById('nx').appendChild(probe);
  probe.style.color = 'var(--nx-live)';
  const live = getComputedStyle(probe).color;
  probe.remove();
  const words = ['.nx-k', '.nx-pv', 'b'].map((sel) => {
    const e = p.querySelector(sel);
    if (!e) return null;
    const s = getComputedStyle(e), b = e.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return { sel, band: s.backgroundColor, flat: s.backgroundImage === 'none' && s.boxShadow === 'none' && s.textShadow === 'none' && s.filter === 'none',
      onTop: !!hit && (hit === e || e.contains(hit)), colour: s.color };
  }).filter(Boolean);
  const after = getComputedStyle(p, '::after');
  return {
    pic: p.classList.contains('nx-pic'), img: !!img, loaded: !!img && img.complete && img.naturalWidth > 0,
    fills: img ? (() => { const b = img.getBoundingClientRect(); return Math.abs(b.left - pr.left) <= 1.5 && Math.abs(b.top - pr.top) <= 1.5 && Math.abs(b.width - pr.width) <= 3 && Math.abs(b.height - pr.height) <= 3; })() : false,
    shown: img ? getComputedStyle(img).opacity : null, ground, words, on: p.classList.contains('nx-on'), empty: p.classList.contains('nx-empty'),
    ring: { width: after.borderTopWidth, colour: after.borderTopColor, style: after.borderTopStyle }, live,
    padFlat: getComputedStyle(p).backgroundImage === 'none' && getComputedStyle(p).boxShadow === 'none',
  };
}
function luminance(c) {
  const m = /rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/.exec(c);
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(+m[1]) + 0.7152 * f(+m[2]) + 0.0722 * f(+m[3]);
}
/* eslint-enable no-undef */
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  // allowed refusals: 409 for NDI (off on the harness), 404 for a picture this file refuses on purpose
  // and, where this file makes them on purpose, 500 for the pads and requests cut off
  const expected = /status of (404|409|500)|net::ERR_FAILED/;
  const watch = (pg, who) => {
    pg.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
    pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
  };
  const api = await browser.newContext();
  await api.addCookies(cookies);
  const post = (path, body) => api.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
  const get = (path) => api.request.get(base + path).then((r) => r.json());
  const upload = (name, bytes) => api.request.post(base + '/api/media/upload?name=' + encodeURIComponent(name),
    { data: bytes, headers: { 'X-MCTL-Request': '1', 'Content-Type': 'application/octet-stream' } }).then((r) => r.status());

  const before = { pads: (await get('/api/pads')).banks, theme: (await get('/api/theme')).theme || { name: 'dark-stage', accent: null },
    shaders: (await get('/api/modules')).modules.some((x) => x.id === 'shaders' && x.enabled) };
  const added = [];
  try {
    // -- the media: a still drawn here (a PNG), a "clip" the node cannot read, and the harness's own clip --
    const maker = await api.newPage();
    const png = Buffer.from(await maker.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const g = c.getContext('2d');
      ['#e11d48', '#2563eb', '#16a34a', '#f59e0b'].forEach((col, i) => { g.fillStyle = col; g.fillRect(i * 160, 0, 160, 360); });
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    await maker.close();
    assert.strictEqual(await upload(STILL_FILE, png), 200, 'the still is added');
    added.push(STILL_FILE);
    assert.strictEqual(await upload(BROKEN_FILE, Buffer.alloc(4096, 7)), 200, 'a file named as a clip that holds no video is added');
    added.push(BROKEN_FILE);
    if (!before.shaders) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200);
    const shader = ((await get('/api/shaders')).shaders || []).filter((x) => x && !x.error)[0];
    for (const i of MINE) assert.strictEqual(await post('/api/pads', { bank: BANK, index: i, label: '', file: '', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: CLIP, label: 'Picture clip', file: 'intro.mkv', ending: 'loop' }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: STILL, label: 'Picture still', file: STILL_FILE, ending: 'loop' }), 200);
    if (shader) assert.strictEqual(await post('/api/pads', { bank: BANK, index: SHADER, label: 'A shader', shader: shader.id }), 200);
    assert.strictEqual(await post('/api/pads', { bank: BANK, index: BROKEN, label: 'Broken clip', file: BROKEN_FILE, ending: 'loop' }), 200);

    // -- the node makes the pictures by itself, and names them in the pads' answer; the broken one never comes --
    const thumbs = async () => (await get('/api/pads')).thumbs || {};
    await until('the node naming the pictures of the clip and the still', async () => { const t = await thumbs(); return !!(t['intro.mkv'] && t[STILL_FILE]); }, 60000);
    await pause(1500);                       // (the broken file has had its turn by now)
    const named = await thumbs();
    assert(!named[BROKEN_FILE], 'a file mpv cannot read gets no picture');
    const keys = { clip: named['intro.mkv'], still: named[STILL_FILE] };
    const pic = await api.request.get(base + '/api/media/thumb?name=intro.mkv&v=' + keys.clip);
    assert.strictEqual(pic.status(), 200);
    assert.strictEqual(pic.headers()['content-type'], 'image/jpeg');
    assert.strictEqual(pic.headers()['cache-control'], 'private, max-age=31536000, immutable', 'a picture asked for by its key is kept');

    // -- a picture that comes late moves nothing, and a missing one leaves the plain tile; the missing still is on two
    // pads here (the empty pad holds it for this part), and each gets its one more try --
    {
      assert.strictEqual(await post('/api/pads', { bank: BANK, index: EMPTY, label: 'Still again', file: STILL_FILE, ending: 'loop' }), 200);
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      require('./routes').patchUnroute(page);
      watch(page, 'late');
      const asked = [];
      const slow = async (route) => {
        const u = new URL(route.request().url());
        asked.push(u.searchParams.get('name'));
        if (u.searchParams.get('name') === STILL_FILE) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no thumbnail yet"}' });
        await pause(1500);
        return route.continue();
      };
      await page.route('**/api/media/thumb*', slow);
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      await page.evaluate((name) => {        // each time a pad is given the missing still's picture to load
        window.nxStillTries = [];
        new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
          if (n.nodeType === 1 && n.matches('img.nx-thumb') && n.src.includes('name=' + encodeURIComponent(name))) window.nxStillTries.push(n.parentNode.id);
        }))).observe(document.getElementById('nxpads'), { childList: true, subtree: true });
      }, STILL_FILE);
      const tries = (i) => page.evaluate((id) => window.nxStillTries.filter((t) => t === id).length, 'nxpad-' + i);
      await page.click('#nxbank button[data-bank="' + BANK + '"]');
      await page.waitForFunction((i) => !!document.querySelector('#nxpad-' + i + ' img.nx-thumb'), CLIP, { timeout: 10000 });
      const early = await page.evaluate(rects);
      assert.strictEqual(await page.evaluate((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic'), CLIP), false, 'not shown before it has loaded');
      await page.waitForFunction((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic'), CLIP, { timeout: 10000 });
      const late = await page.evaluate(rects);
      assert.deepStrictEqual(late, early, 'a picture that comes late moves no pad, number or name');
      const still = await page.evaluate(padLook, STILL);
      assert.deepStrictEqual([still.pic, still.img], [false, false], 'a picture that is refused is taken away: the plain tile stays');
      assert(asked.includes(STILL_FILE) && asked.includes('intro.mkv'), 'both were asked for: ' + JSON.stringify(asked));
      await pause(5500);                     // (polls that read no list: nothing is asked again, nothing moves)
      assert.deepStrictEqual(await page.evaluate(rects), early, 'nor at the next polls');
      assert(asked.filter((n) => n === STILL_FILE).length <= 2, 'a missing picture is not asked for at each poll (once, and once more after a read of the pads)');
      const relist = async () => {           // Library, then Play: the pads and the library are read again
        await page.click('#nxtab-library');
        await page.waitForFunction(() => !!document.querySelector('#nxliblist [data-key]'), null, { timeout: 10000 });
        await page.click('#nxtab-play');
        await page.waitForFunction(() => document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
        await pause(800);
      };
      const first = [await tries(STILL), await tries(EMPTY)];
      assert(first[0] >= 1 && first[0] <= 2 && first[1] >= 1 && first[1] <= 2, 'each pad tried it once (twice if the pads were read again soon after loading): ' + first);
      await relist();
      await until('the missing picture asked for once more after the lists were read', async () => asked.filter((n) => n === STILL_FILE).length >= 2, 5000);
      await until('both pads with it tried it once more', async () => (await tries(STILL)) === 2 && (await tries(EMPTY)) === 2, 5000);
      const once = asked.filter((n) => n === STILL_FILE).length;
      await relist();
      await relist();
      assert.strictEqual(asked.filter((n) => n === STILL_FILE).length, once, 'then not again while the page is open');
      assert.deepStrictEqual([await tries(STILL), await tries(EMPTY)], [2, 2], 'on neither pad');
      assert.deepStrictEqual(await page.evaluate(rects), early, 'and nothing moved');
      await page.unroute('**/api/media/thumb*', slow);
      await ctx.close();
      assert.strictEqual(await post('/api/pads', { bank: BANK, index: EMPTY, label: '', file: '', ending: 'loop' }), 200);
    }

    // -- one page asks the node for each picture once: drawn again (another bank and back, a list read), it comes
    //    from the browser's own store. Counted by the browser's own network log, without a route (a route would
    //    bypass the store) --
    {
      const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      watch(page, 'reuse');
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      const fetched = {};
      cdp.on('Network.responseReceived', (e) => {
        if (e.response.url.includes('/api/media/thumb') && !e.response.fromDiskCache && !e.response.fromServiceWorker) {
          fetched[e.response.url] = (fetched[e.response.url] || 0) + 1;
        }
      });
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      await page.click('#nxbank button[data-bank="' + BANK + '"]');
      await page.waitForFunction((ids) => ids.every((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic')), [CLIP, STILL], { timeout: 10000 });
      for (let n = 0; n < 3; n++) {
        await page.click('#nxbank button[data-bank="0"]');
        await page.click('#nxbank button[data-bank="' + BANK + '"]');
        await page.waitForFunction((ids) => ids.every((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic')), [CLIP, STILL], { timeout: 10000 });
      }
      await page.click('#nxtab-library');
      await page.waitForFunction(() => { const r = document.querySelector('#nxliblist [data-key="clips:intro.mkv"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, null, { timeout: 10000 });
      await page.click('#nxtab-play');
      await pause(500);
      const urls = Object.keys(fetched);
      assert(urls.length >= 2, 'the pictures were fetched: ' + JSON.stringify(fetched));
      assert.deepStrictEqual(urls.filter((u) => fetched[u] !== 1), [], 'each picture once from the node in one page: ' + JSON.stringify(fetched));
      await ctx.close();
    }

    // -- the status line: a pads' fault that goes on after the node is back is said; one from before is not said
    //    over "Connected again." --
    {
      const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      require('./routes').patchUnroute(page);
      watch(page, 'status');
      const AWAY = 'No connection to the node. It keeps playing. Reconnecting...', BACK = 'Connected again.', UNREAD = 'Pads could not be read. Trying again.';
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      // every line the status line says, in order (one can follow another within a frame)
      await page.evaluate(() => {
        const line = document.getElementById('nxstatus');
        window.nxSaid = [line.textContent];
        new MutationObserver(() => { if (window.nxSaid[window.nxSaid.length - 1] !== line.textContent) window.nxSaid.push(line.textContent); })
          .observe(line, { childList: true, characterData: true, subtree: true });
      });
      const said = () => page.evaluate(() => window.nxSaid.slice());
      const after = async (text, from, ms) => {       // the first place of `text` in what was said, after place `from`
        let at = -1;
        await until('the status line saying ' + JSON.stringify(text), async () => { at = (await said()).indexOf(text, from + 1); return at >= 0; }, ms || 15000)
          .catch(async (e) => { throw new Error(e.message + ': ' + JSON.stringify(await said())); });
        return at;
      };
      const padsDown = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' });
      await page.route('**/api/pads', padsDown);
      await page.click('#nxtab-library');          // a read of the pads, while the node answers the rest
      await page.click('#nxtab-play');
      await pause(1500);
      const cut = (route) => route.abort();
      await page.route('**/api/**', cut);
      const away = await after(AWAY, -1);
      await page.unroute('**/api/**', cut);        // the node is back; its pads still cannot be read
      const back = await after(BACK, away);
      await after(UNREAD, back);
      await page.unroute('**/api/pads', padsDown);
      await ctx.close();
    }

    // -- at every width and in every look: the picture fills the pad, the words are on flat bands on top --
    for (const look of LOOKS) {
      assert.strictEqual(await post('/api/theme', { name: look, accent: null }), 200, 'the look ' + look);
      for (const [w, h, name] of FRAMES) {
        const at = (what) => what + ' (' + name + ', ' + look + ')';
        const ctx = await browser.newContext({ viewport: { width: w, height: h } });
        await ctx.addCookies(cookies);
        const page = await ctx.newPage();
        watch(page, name + ' ' + look);
        await page.goto(base + '/next.html#play');
        await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
        await page.click('#nxbank button[data-bank="' + BANK + '"]');
        await page.waitForFunction((ids) => ids.every((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic')), [CLIP, STILL], { timeout: 10000 })
          .catch(() => { throw new Error(at('the clip\'s and the still\'s pads show their pictures')); });
        for (const i of [CLIP, STILL]) {
          const l = await page.evaluate(padLook, i);
          assert(l.loaded && l.fills && l.shown === '1', at('pad ' + (i + 1) + ': the picture has loaded and fills the pad') + ': ' + JSON.stringify(l));
          assert(l.padFlat, at('the pad is flat'));
          for (const word of l.words) {
            assert.strictEqual(word.band, l.ground, at('pad ' + (i + 1) + ' ' + word.sel + ' stands on a band of the page\'s colour'));
            assert(word.flat, at('pad ' + (i + 1) + ' ' + word.sel + ': no gradient, glow or shadow'));
            assert(word.onTop, at('pad ' + (i + 1) + ' ' + word.sel + ' is over the picture'));
            assert(contrast(word.colour, word.band) >= 4.5, at('pad ' + (i + 1) + ' ' + word.sel + ' reads on its band') + ': ' + contrast(word.colour, word.band).toFixed(2));
          }
        }
        for (const [i, why] of [[BROKEN, 'a clip with no picture'], [EMPTY, 'an empty pad']]) {     // (a shader's picture: next-shader-thumbs.js, D181)
          const l = await page.evaluate(padLook, i);
          assert.deepStrictEqual([l.pic, l.img], [false, false], at(why + ' keeps the plain tile'));
        }
        assert.strictEqual((await page.evaluate(padLook, EMPTY)).empty, true, at('the empty pad is drawn as an empty pad'));
        await ctx.close();
      }
    }
    assert.strictEqual(await post('/api/theme', { name: before.theme.name, accent: before.theme.accent || null }), 200);

    // -- the live pad keeps its outline over its picture --
    {
      const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      watch(page, 'live');
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      await page.click('#nxbank button[data-bank="' + BANK + '"]');
      await page.waitForFunction((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic'), CLIP, { timeout: 10000 });
      const was = await page.evaluate(rects);
      assert.strictEqual(await post('/api/play', { pad: [BANK, CLIP] }), 200);
      await page.waitForFunction((i) => document.getElementById('nxpad-' + i).classList.contains('nx-on'), CLIP, { timeout: 10000 });
      const l = await page.evaluate(padLook, CLIP);
      assert.deepStrictEqual([l.ring.width, l.ring.style, l.ring.colour], ['2px', 'solid', l.live], 'the live pad is outlined in the live colour over its picture');
      assert.deepStrictEqual(await page.evaluate(rects), was, 'the outline moves nothing');
      const still = await page.evaluate(padLook, STILL);
      assert.notStrictEqual(still.ring.style, 'solid', 'a pad that is not live has no outline');
      assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);

      // -- the source selector: the same picture at the start of the clip's row --
      await page.click('#nxpad-' + CLIP, { button: 'right' });
      await page.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
      await page.waitForFunction(() => { const r = document.querySelector('#nxpadlist [data-id="intro.mkv"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, null, { timeout: 10000 })
        .catch(() => { throw new Error('the selector\'s row of the clip shows its picture'); });
      const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpadlist .nx-row')).map((r) => { const t = r.querySelector('.nx-lt'), b = t && t.getBoundingClientRect(); return [r.getBoundingClientRect().height, b ? [b.width, b.height] : null]; }));
      assert(boxes.every((b) => b[1] && b[1][0] === 64 && b[1][1] === 36), 'every row of clips has its picture\'s box, with or without one: ' + JSON.stringify(boxes));
      assert.strictEqual(new Set(boxes.map((b) => b[0])).size, 1, 'and the rows are of one height');
      await page.click('#nxpadcancel');
      await page.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });

      // -- the Library's rows --
      await page.click('#nxtabs button[data-tab="library"]');
      await page.waitForFunction(() => { const r = document.querySelector('#nxliblist [data-key="clips:intro.mkv"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, null, { timeout: 10000 })
        .catch(() => { throw new Error('the Library\'s row of the clip shows its picture'); });
      const broken = await page.evaluate((n) => { const r = document.querySelector('#nxliblist [data-key="clips:' + n + '"]'); return r ? [!!r.querySelector('.nx-lt'), !!r.querySelector('img')] : null; }, BROKEN_FILE);
      assert.deepStrictEqual(broken, [true, false], 'a clip with no picture has the plain box');
      await page.click('#nxlibkinds button[data-k="stills"]');
      await page.waitForFunction((n) => { const r = document.querySelector('#nxliblist [data-key="stills:' + n + '"] .nx-lt'); return !!r && r.classList.contains('nx-pic'); }, STILL_FILE, { timeout: 10000 })
        .catch(() => { throw new Error('the Library\'s row of the still shows its picture'); });
      await ctx.close();
    }

    // -- the Volume's thumb: 20 px tall, in the area's colour, the same box in every engine's rules --
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      watch(page, 'volume');
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      const box = await page.evaluate(() => {
        const v = document.getElementById('nxvol'), b = v.getBoundingClientRect();
        v.value = v.min;
        const probe = document.createElement('i');
        document.getElementById('nx').appendChild(probe);
        probe.style.color = 'var(--nx-area)';
        const area = getComputedStyle(probe).color;
        probe.remove();
        return { x: b.left, y: b.top, h: b.height, area };
      });
      const png = await page.screenshot({ clip: { x: Math.round(box.x + 10), y: Math.round(box.y), width: 1, height: Math.round(box.h) } });
      const col = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement('canvas'); c.width = 1; c.height = img.height;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, 1, img.height).data, out = [];
        for (let i = 0; i < img.height; i++) out.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
        return out;
      }, 'data:image/png;base64,' + png.toString('base64'));
      const area = /rgba?\((\d+), (\d+), (\d+)/.exec(box.area).slice(1).map(Number);
      const near = (p) => Math.abs(p[0] - area[0]) + Math.abs(p[1] - area[1]) + Math.abs(p[2] - area[2]) <= 60;
      const rows = col.filter(near).length;
      assert(rows >= 18 && rows <= 21, 'the Volume\'s thumb is 20 px tall in the area\'s colour: ' + rows + ' rows of ' + JSON.stringify(area));
      await ctx.close();
    }

    // -- More on an upright tablet (under 760 wide): a row of pads it reaches is covered whole; no pad moves --
    for (const [w, h] of [[600, 1024], [744, 1133], [390, 844]]) {
      const at = (what) => what + ' (' + w + ' x ' + h + ')';
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      watch(page, 'more ' + w);
      await page.goto(base + '/next.html#play');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxpads .nx-pad').length === 16, null, { timeout: 10000 });
      await page.click('#nxbank button[data-bank="' + BANK + '"]');
      await page.waitForFunction((i) => document.getElementById('nxpad-' + i).classList.contains('nx-pic'), CLIP, { timeout: 10000 });
      const shut = await page.evaluate(rects);
      await page.click('#nxmore');
      assert.strictEqual(await page.isVisible('#nxmorebox'), true, at('More opens'));
      const cover = await page.evaluate(() => {
        const box = document.getElementById('nxmorebox').getBoundingClientRect(), out = [];
        document.querySelectorAll('#nxpads .nx-pad').forEach((p) => {
          const r = p.getBoundingClientRect();
          if (r.top >= box.bottom - 0.5) return;
          const name = p.querySelector('b').getBoundingClientRect(), hit = document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2);
          out.push({ id: p.id, whole: r.bottom <= box.bottom + 0.5, nameHidden: !!hit && document.getElementById('nxmorebox').contains(hit) });
        });
        return out;
      });
      assert(cover.length >= 4, at('More reaches the first row of pads'));
      assert.deepStrictEqual(cover.filter((c) => !c.whole || !c.nameHidden), [], at('every pad More reaches is covered whole, its name too'));
      assert(cover.length <= 8, at('More covers at most two rows'));
      assert.deepStrictEqual(await page.evaluate(rects), shut, at('More moves no pad'));
      await page.click('#nxmore');
      assert.strictEqual(await page.isVisible('#nxmorebox'), false, at('Less closes More'));
      await ctx.close();
    }
    assert.deepStrictEqual(problems, [], 'no errors on the pages');
  } finally {
    for (const i of MINE) {
      const p = before.pads[BANK].pads[i];
      await post('/api/pads', Object.assign({ bank: BANK, index: i }, p.shader ? { label: p.label || '', shader: p.shader } : { label: p.label || '', file: p.file || '', ending: p.ending || 'loop' }));
    }
    for (const name of added) await post('/api/media/delete', { name });
    await post('/api/theme', { name: before.theme.name, accent: before.theme.accent || null });
    if (!before.shaders) await post('/api/modules/shaders', { enabled: false });
    await post('/api/control', { action: 'stop' });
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'thumbs test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies });
      console.log('new panel pictures of clips and stills: OK');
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
