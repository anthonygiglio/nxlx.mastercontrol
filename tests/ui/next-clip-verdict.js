// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
'use strict';
// The new panel's clip uploads (D180): the note under Library > Add before anything is chosen, read from the node's own
// lists and limit (GET /api/media, limits), for clips and for stills; then the answer of an upload: one file says how it
// will play on this node, several files give the count first and each file's result at a tap (as the shader upload,
// D177). A fine clip, a note, a heavy one, one the node cannot read, one not checked yet, a still (no verdict) and a
// refused file, answered by the test in the node's own shape; one real upload of a made-up clip, which the node stores
// and says it cannot read. Nothing on the page moves for any of it. 390 x 844 and 1440 x 900.
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const LIB = '#nxlibkinds, #nxlibacts, .nx-libline, #nxlibmsg, #nxliblist > :first-child';
const REAL = 'nxcv-real.mkv';

function boxes(sel) {                       // where the parts are (top and height), to see that nothing moved
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.offsetParent !== null).slice(0, 40)
    .map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.round(r.height)]; });
}
function line(id) {                         // [text, height, cut across, title, a button] of a message line
  const e = document.getElementById(id), s = e.firstElementChild;
  return [e.textContent, Math.round(e.getBoundingClientRect().height), !!s && !e.classList.contains('nx-laid') && s.scrollWidth > e.clientWidth + 1, e.title, !!s && s.tagName === 'BUTTON'];
}
function size(n) { return n >= 1073741824 ? (n / 1073741824).toFixed(1).replace(/\.0$/, '') + ' GB' : (n / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB'; }
function note(lim, kind) {                  // the note, from the node's own lists, as the test reads them
  const ext = kind === 'stills' ? lim.stills : lim.clips;
  return (kind === 'stills' ? 'Stills: ' : 'Clips and sounds: ') + ext.slice(0, 3).map((x) => x.slice(1).toUpperCase()).join(', ') +
    (ext.length > 3 ? ' and more' : '') + ', up to ' + size(lim.max_upload) + '.';
}

// The answers the test gives, in the node's own shape (mctl/api.py, Api._uploaded)
const PRORES = 'PRORES is an editing format: far too heavy for playback on this node. Export H.264 or HEVC (see Prepare your clips in the manual).';
const JUDDER = 'At 60.00 Hz a 24 fps clip judders in slow movement: its frames are shown for 3 and 2 refreshes in turn (3:2). Matching the clip to the screen\'s rate (for example 30 or 60 fps on 60 Hz, 25 or 50 fps on 50 Hz) avoids it.';
const ANSWERS = {
  'nxcv-fine.mp4': { verdict: 'fine', notes: [], info: { codec: 'h264', width: 1920, height: 1080, fps: 30, duration: 12 } },
  'nxcv-judder.mp4': { verdict: 'note', notes: [JUDDER], info: { codec: 'h264', width: 1280, height: 720, fps: 24, duration: 9 } },
  'nxcv-prores.mov': { verdict: 'heavy', notes: [PRORES], info: { codec: 'prores', width: 1920, height: 1080, fps: 25, duration: 4 } },
  'nxcv-broken.mkv': { verdict: 'unreadable', notes: [] },
  'nxcv-later.mp4': { verdict: 'pending', notes: [] },
  'nxcv-still.png': null,
};
const RESULTS = ['6 of 7 added, 1 refused. Tap here to read each.',
  'nxcv-fine.mp4 added. Plays well on this node.',
  'nxcv-judder.mp4 added. Note: At 60.00 Hz a 24 fps clip judders in slow movement: its frames are shown for 3 and 2 refreshes in turn (3:2).',
  'nxcv-prores.mov added. Heavy for this node. PRORES is an editing format: far too heavy for playback on this node.',
  'nxcv-broken.mkv added. The node could not read it as a clip.',
  'nxcv-later.mp4 added. Not checked yet; open it to see how it plays.',
  'nxcv-still.png added.',
  'nxcv-taken.mp4: a file with that name already exists'];

async function check(o) {
  const { browser, base, cookies } = o;
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 4(09|22)/.test(m.text())) problems.push(m.text()); });
    const post = (path, body) => ctx.request.post(base + path, { data: body, headers: HEADERS }).then((r) => r.status());
    const get = (path) => ctx.request.get(base + path).then((r) => r.json());
    const until = async (want, what, ms) => {
      const end = Date.now() + (ms || 15000);
      for (;;) {
        const last = await want();
        if (last === true) return;
        if (Date.now() > end) throw new Error(what + ' (' + width + '): ' + JSON.stringify(last));
        await pause(150);
      }
    };
    const shown = () => page.evaluate(line, 'nxlibmsg');
    try {
      const lim = (await get('/api/media')).limits;
      assert(lim && lim.max_upload > 0 && lim.clips.length && lim.stills.length && lim.sounds.length, 'the node says what the Library takes: ' + JSON.stringify(lim));

      // -- the note before anything is chosen: clips, stills, and back --
      await page.goto(base + '/next.html#library');
      await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxliblist .nx-row').length > 0, null, { timeout: 10000 });
      await until(async () => (await shown())[0] === note(lim, 'clips') || await shown(), 'the note under Add clips');
      const room = (await shown())[1];
      assert.strictEqual((await shown())[2], false, 'the note fits its line');
      const before = await page.evaluate(boxes, LIB);
      await page.click('#nxlibkinds button[data-k="stills"]');
      await until(async () => (await shown())[0] === note(lim, 'stills') || await shown(), 'the note under Add stills');
      assert.strictEqual((await shown())[2], false, 'the stills note fits its line');
      await page.click('#nxlibkinds button[data-k="clips"]');
      await until(async () => (await shown())[0] === note(lim, 'clips') || await shown(), 'the clips note again');

      // -- several files with mixed verdicts: the count, then each file at a tap; nothing moves --
      const ups = [];
      const answer = (route) => {
        const n = new URL(route.request().url()).searchParams.get('name');
        ups.push(n);
        if (!(n in ANSWERS)) return route.fulfill({ status: 409, json: { error: 'a file with that name already exists' } });
        const up = Object.assign({ name: n, size: 1, kind: /\.png$/.test(n) ? 'still' : 'clip' }, ANSWERS[n] || {});
        return route.fulfill({ status: 200, json: { name: n, size: 1, uploaded: up } });
      };
      await page.route('**/api/media/upload*', answer);
      const names = Object.keys(ANSWERS).concat(['nxcv-taken.mp4']);
      await page.setInputFiles('#nxlibfile', names.map((name) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from('x') })));
      await until(async () => (await shown())[0] === RESULTS[0] || await shown(), 'the count of the upload');
      assert.deepStrictEqual(ups, names, 'one upload a file, in order');
      assert.strictEqual((await shown())[4], true, 'several results: the line is a button');
      const seen = [(await shown())[0]];
      for (let i = 0; i < RESULTS.length; i++) {
        await page.click('#nxlibmsg');
        const l = await shown();
        seen.push(l[0]);
        assert.strictEqual(l[1], room, 'the line keeps its room at result ' + i);
      }
      assert.deepStrictEqual(seen, RESULTS.concat([RESULTS[0]]), 'each file\'s result in turn, and back to the count');
      const l = await shown();
      assert(l[3].includes(RESULTS[3]) && l[3].includes(RESULTS[7]), 'the title holds every result');
      await until(async () => JSON.stringify(await page.evaluate(boxes, LIB)) === JSON.stringify(before) || 'moved', 'nothing moved in the Library');

      // -- one file: its own line, no button --
      ups.length = 0;
      await page.setInputFiles('#nxlibfile', [{ name: 'nxcv-prores.mov', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]);
      await until(async () => (await shown())[0] === RESULTS[3] || await shown(), 'the result of one heavy clip');
      assert.strictEqual((await shown())[4], false, 'one result: no button');
      assert.strictEqual((await shown())[1], room, 'the line keeps its room');
      assert.strictEqual(await page.textContent('#nxstatus'), RESULTS[3], 'the status line says it too');
      await page.unroute('**/api/media/upload*', answer);

      // -- a real upload (390 only): the node stores a file it cannot read, and says so --
      if (width === 390) {
        await page.setInputFiles('#nxlibfile', [{ name: REAL, mimeType: 'video/x-matroska', buffer: Buffer.from('not a clip, only for the clip check test') }]);
        const said = [REAL + ' added. The node could not read it as a clip.', REAL + ' added. Not checked yet; open it to see how it plays.'];
        await until(async () => said.includes((await shown())[0]) || await shown(), 'the node\'s answer of a made-up clip');
        assert((await get('/api/media')).files.includes(REAL), 'the file is stored');
        // the list grows by one row: what stands above it is what must not move
        const top = await page.evaluate(boxes, '#nxlibkinds, #nxlibacts, .nx-libline, #nxlibmsg');
        assert.deepStrictEqual(top, before.slice(0, top.length), 'nothing above the list moved');
      }
      assert.deepStrictEqual(problems, [], 'no errors on the page');
    } finally {
      if ((await get('/api/media').catch(() => ({ files: [] }))).files.includes(REAL)) await post('/api/media/delete', { name: REAL }).catch(() => {});
      await ctx.close();
    }
  }
}

module.exports = { check };
