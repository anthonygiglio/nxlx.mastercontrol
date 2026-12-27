// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel on a lean node (D179): a node of its own (tests/ui/harness.py with NXLX_HARNESS_BOARD=pi3), whose
// board, modules, renderer and thumbnails are the node's own answers for a Raspberry Pi 3, and the harness's own node
// seen as a standard one (a Pi 4) on the classic renderer.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it.
//
// What is held, on the Pi 3: a browser with no choice on / lands on the new panel; Play has no FX, no Controls, no
// Strobe and no switch of one, and its pads stand where a standard node has them; the Library has no Shaders; the pad's
// selector offers no Shaders and no Inputs (NDI); a pad carried from another node that holds a shader cannot be played
// and says why on a tap; Startup and Schedule offer no Vibes; Setup has no Shaders and Auto, Inputs and Mapping and
// graphics say "Not available on this node" for NDI and for projection mapping and keep the capture devices, the masks
// and the graphics; This node says, once and in plain words, why classic draws; no controller mapping for what the
// node has not got; Ask to join (D176) works as on any node, from the Connect screen of a device not paired to an
// Owner's notice and sheet; nothing overlaps at 390 x 844, 852 x 393, 820 x 1180 and 1440 x 900; no console error; and no
// request goes to a route of a module the node does not have. On the standard node on the classic renderer: FX has
// one slot, said as no fault, the chain is not asked for, and FX, Controls, the Library's Shaders and Setup's Shaders
// and Auto are all offered; before the first status (held) the switch keeps its room and is not shown, a tap there
// opens nothing, and nothing moves when it appears; a fallback to classic at run time is marked as a fault on This
// node; a status without modules offers everything. On the Pi 3 too: the held first status, then a reload that starts
// from what the node said last; an Operator and a Guest see nothing of shaders and ask nothing refused; carried pads
// (a shader, an NDI source), a carried Startup and Schedule Vibes said as doing nothing here, New carried and said in
// plain words; the Pads caption at the pads' left edge on every width; Output titled for what it holds.
'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const SIZES = [[390, 844], [852, 393], [820, 1180], [1440, 900]];
// the routes of the modules a Pi 3 does not have: shaders (and the FX, the Strobe, Vibes and the sound map it draws),
// the NDI input and projection mapping
const NOT_HERE = /^\/api\/(shaders|effects|strobe|vibes|ndi|mapper)(\/|$)|^\/api\/sound\/map/;
// what this harness answers for any node: no sound card (503) and the cluster refused to a harness (403)
const HARNESS_ONLY = /^GET \/api\/(audio 503|fleet 403)$/;

// a lean node of its own: the harness, told it is a Raspberry Pi 3
async function leanNode() {
  const server = spawn(process.env.PYTHON || 'python3', [path.join(__dirname, 'harness.py')], {
    cwd: path.join(__dirname, '..', '..'), env: Object.assign({}, process.env, { NXLX_HARNESS_BOARD: 'pi3' }), stdio: ['ignore', 'pipe', 'inherit'] });
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    const late = setTimeout(() => reject(new Error('the lean harness did not start in 60 s')), 60000);
    server.stdout.on('data', (d) => { buf += d; if (buf.includes('\n')) { clearTimeout(late); resolve(JSON.parse(buf.split('\n')[0])); } });
    server.on('exit', (c) => { clearTimeout(late); reject(new Error('lean harness exited ' + c)); });
  });
  return { server, info, base: 'http://127.0.0.1:' + info.port };
}
async function stop(server) {
  server.kill();
  await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
}

// boxes on the screen that overlap, of the controls and pads in view (an element and what it holds are not counted)
function overlaps() {
  /* eslint-disable no-undef */
  const els = Array.from(document.querySelectorAll('button, select, input:not([type="file"]), a.nx-row, .nx-pad'))
    .filter((e) => {
      const r = e.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || getComputedStyle(e).visibility === 'hidden' || e.closest('[hidden]') || e.closest('.nx-sheet')) return false;
      // (in view: what is scrolled under the foot of a short screen, as on every node, is not on the screen)
      const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
      return !!top && (e.contains(top) || top.contains(e));
    });
  const out = [];
  for (let i = 0; i < els.length; i++) {
    for (let j = i + 1; j < els.length; j++) {
      const a = els[i], b = els[j];
      if (a.contains(b) || b.contains(a)) continue;
      // (the open screen scrolls under the bars at its edges, on every node: not an overlap)
      const bar = (e) => !!e.closest('#nxfoot, #nxplace, #nxstatus, .nx-askbar');
      if (bar(a) !== bar(b)) continue;
      const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
      if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push((a.id || a.className) + ' / ' + (b.id || b.className));
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push('the page is wider than the screen');
  return out;
  /* eslint-enable no-undef */
}
const padsBox = () => { const r = document.getElementById('nxpads').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
// the line of This node's "Drawing now", and whether it is marked as a fault
const drawingNow = () => {
  /* eslint-disable no-undef */
  const r = Array.from(document.querySelectorAll('#nxpg-node .nx-row')).find((x) => /Drawing now/.test(x.textContent));
  return r ? [r.querySelector('i') ? r.querySelector('i').textContent : r.textContent, !!r.querySelector('.nx-warn')] : null;
  /* eslint-enable no-undef */
};
const box = (sel) => (pg) => pg.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }, sel);
const shown = (sel) => (pg) => pg.evaluate((s) => Array.from(document.querySelectorAll(s)).filter((e) => e.getClientRects().length > 0).map((e) => e.getAttribute('data-k') || e.getAttribute('data-m') || e.getAttribute('data-page') || e.id), sel);

async function check(o) {
  const { browser } = o;
  const ready = (pg) => pg.waitForFunction(() => window.mctlNext === true && document.getElementById('nxstatus').textContent === 'Ready.', null, { timeout: 15000 });
  const says = (pg, words) => pg.waitForFunction((w) => document.getElementById('nxstatus').textContent === w, words, { timeout: 5000 });
  const page = async (base, cookies, watch) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(cookies);
    const pg = await ctx.newPage();
    pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) watch.errors.push(m.text()); });
    pg.on('pageerror', (e) => watch.errors.push('pageerror: ' + e.message));
    pg.on('request', (q) => { const u = new URL(q.url()); if (u.origin === base) watch.asked.push(q.method() + ' ' + u.pathname); });
    pg.on('response', (r) => { const u = new URL(r.url()); if (u.origin === base && r.status() >= 400) watch.refused.push(r.request().method() + ' ' + u.pathname + ' ' + r.status()); });
    return { ctx, pg };
  };

  // -- the standard node (the harness's own, said to be a Pi 4) on the classic renderer: the pads' places, one FX slot --
  const standardPads = {};
  {
    const watch = { errors: [], asked: [], refused: [] };
    const { ctx, pg } = await page(o.base, o.cookies, watch);
    // (the Shaders and Vibes module switched on for this, as on a standard node that uses it, and put back after)
    const wasOn = (await (await ctx.request.get(o.base + '/api/modules')).json()).modules.some((m) => m.id === 'shaders' && m.enabled);
    const shaders = (on) => ctx.request.post(o.base + '/api/modules/shaders', { data: { enabled: on }, headers: HEADERS });
    try {
      if (!wasOn) assert.strictEqual((await shaders(true)).status(), 200, 'shaders on');
      let release = null, noModules = false;
      const held = new Promise((r) => { release = r; });
      await pg.route('**/api/status', async (route) => {
        await held;
        const r = await route.fetch(), j = await r.json();
        if (j.system) j.system.board = 'pi4';
        j.renderer = { use: 'classic', drawing: 'classic', why: '' };
        if (noModules) delete j.modules;
        return route.fulfill({ response: r, json: j });
      });
      await pg.goto(o.base + '/next.html#play');
      // -- before the first status (held here): the switch keeps its room and is not shown, and a tap on FX opens nothing --
      await pg.waitForFunction(() => window.mctlNext === true, null, { timeout: 10000 });
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.getElementById('nxmode')).visibility), 'hidden', 'no switch before the node has said what it has');
      const roomBefore = await box('#nxmode')(pg), padsBefore = await box('#nxpadbox')(pg);
      await pg.mouse.click(roomBefore[0] + roomBefore[2] / 2, roomBefore[1] + roomBefore[3] / 2);
      await pause(600);
      assert.strictEqual(await pg.isVisible('#nxm-fx'), false, 'a tap where FX will be opens nothing');
      release();
      await ready(pg);
      assert.deepStrictEqual(await shown('#nxmode button')(pg), ['live', 'fx', 'controls'], 'a standard node: Live, FX and Controls');
      assert.deepStrictEqual([await box('#nxmode')(pg), await box('#nxpadbox')(pg)], [roomBefore, padsBefore], 'nothing moves when they appear');
      for (const [w, h] of SIZES) {
        await pg.setViewportSize({ width: w, height: h });
        await pause(250);
        standardPads[w + 'x' + h] = await pg.evaluate(padsBox);
      }
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.click('#nxmode [data-m="fx"]');
      await pg.waitForFunction(() => document.querySelectorAll('#nxfxslots > .nx-slot').length === 1, null, { timeout: 5000 });
      await pause(2500);
      assert.strictEqual(await pg.textContent('#nxfxcap'), 'FX', 'one slot, said as no fault');
      assert.strictEqual(await pg.locator('#nxfxcap.nx-warn, #nxfxslots .nx-warn').count(), 0, 'nothing in FX is marked as a fault');
      assert.strictEqual(await pg.isVisible('#nxstrobebox'), true, 'the Strobe is there');
      assert(!watch.asked.some((x) => x === 'GET /api/effects/chain'), 'the chain is not asked for where classic draws');
      await pg.click('#nxmode [data-m="live"]');
      await pg.click('#nxtab-library');
      assert(( await shown('#nxlibkinds button')(pg)).includes('shaders'), 'the Library has Shaders');
      await pg.click('#nxtab-setup');
      assert.strictEqual(await pg.isVisible('#nxset-shaders'), true, 'Setup has Shaders and Auto');
      assert.strictEqual(await pg.textContent('#nxsetname-output'), 'Output and effects');
      // -- a fallback to classic at run time, New chosen: marked as a fault (D105) --
      await pg.route('**/api/renderer', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const r = await route.fetch(), j = await r.json();
        Object.assign(j, { use: 'new', drawing: 'classic', why: 'mctl-render ended twice in a row (exit 3)' });
        delete j.new_why;
        return route.fulfill({ response: r, json: j });
      });
      await pg.click('#nxset-node');
      await pg.waitForFunction(() => Array.from(document.querySelectorAll('#nxpg-node .nx-row')).some((x) => /Drawing now.*ended twice/.test(x.textContent)), null, { timeout: 8000 });
      const fell = await pg.evaluate(drawingNow);
      assert.deepStrictEqual(fell, ['Classic (mpv). New is chosen, and classic draws here: mctl-render ended twice in a row (exit 3).', true], 'a run-time fallback is a fault');
      await pg.unroute('**/api/renderer');
      // -- a status without modules (a node from before D179): everything offered, nothing breaks --
      noModules = true;
      await pg.goto('about:blank');           // (a load of its own: a change of the hash alone is not one)
      await pg.goto(o.base + '/next.html#play');
      await ready(pg);
      assert.deepStrictEqual(await shown('#nxmode button')(pg), ['live', 'fx', 'controls'], 'no modules: Live, FX and Controls');
      await pg.click('#nxtab-library');
      assert(( await shown('#nxlibkinds button')(pg)).includes('shaders'), 'no modules: the Library has Shaders');
      await pg.click('#nxtab-setup');
      assert.strictEqual(await pg.isVisible('#nxset-shaders'), true, 'no modules: Setup has Shaders and Auto');
      assert.deepStrictEqual(watch.errors, [], 'no console error on the standard node');
    } finally {
      if (!wasOn) await shaders(false).catch(() => {});
      await ctx.close().catch(() => {});
    }
  }

  // -- the Pi 3 --
  const lean = await leanNode();
  try {
    const { base } = lean;
    const jar = await browser.newContext();
    const r = await jar.request.post(base + '/api/pair', { data: { pin: lean.info.pin, name: 'lean node test' }, headers: HEADERS });
    assert.strictEqual(r.status(), 200, 'the test device pairs with the lean node');
    const cookies = await jar.cookies();
    // (switched on, as an Owner would: the schedule, the network page and MIDI, which a Pi 3 has; so a refusal below is
    // one this node gives for what it has not got)
    for (const id of ['scheduler', 'network', 'control-midi']) {
      const m = await jar.request.post(base + '/api/modules/' + id, { data: { enabled: true }, headers: HEADERS });
      assert.strictEqual(m.status(), 200, id + ' switched on');
    }
    const st = await (await jar.request.get(base + '/api/status')).json();
    assert.strictEqual(st.system.board, 'pi3');
    assert.deepStrictEqual(st.renderer, { use: 'classic', drawing: 'classic', why: '' }, 'a Pi 3 draws with classic mpv');
    for (const id of ['shaders', 'mapper', 'inputs-ndi', 'ndi-discovery', 'inputs-audio-ip', 'layout-import']) assert(st.modules.none.includes(id), id + ' is one the node has not got');
    assert(st.modules.on.includes('scheduler'), 'and the status names what is on');
    await jar.close();

    // -- before the first status (held): nothing the node lacks is shown; after a reload the node's own screen at once --
    {
      const w0 = { errors: [], asked: [], refused: [] };
      const { ctx: c0, pg: p0 } = await page(base, cookies, w0);
      try {
        let release = null;
        let held = new Promise((r) => { release = r; });
        await p0.route('**/api/status', async (route) => { await held; return route.continue(); });
        await p0.goto(base + '/next.html#play');
        await p0.waitForFunction(() => window.mctlNext === true, null, { timeout: 10000 });
        assert.strictEqual(await p0.evaluate(() => getComputedStyle(document.getElementById('nxmode')).visibility), 'hidden', 'lean, before the status: no switch shown');
        const fx = await box('#nxmode')(p0);
        await p0.mouse.click(fx[0] + fx[2] / 2, fx[1] + fx[3] / 2);
        await pause(600);
        assert.strictEqual(await p0.isVisible('#nxm-fx'), false, 'lean, before the status: no FX page opens');
        release();
        await ready(p0);
        assert.strictEqual(await p0.isVisible('#nxmode'), false, 'lean: no switch once the node has said it');
        held = new Promise((r) => { release = r; });
        await p0.reload();
        await p0.waitForFunction(() => window.mctlNext === true, null, { timeout: 10000 });
        assert.strictEqual(await p0.isVisible('#nxmode'), false, 'a reload, before the status: what the node said last is used');
        assert.strictEqual(await p0.locator('.nx-wait').count(), 0, 'and nothing waits');
        release();
        await ready(p0);
        assert.deepStrictEqual(w0.errors, [], 'no console error before the first status');
      } finally {
        await c0.close().catch(() => {});
      }
    }

    // -- an Operator and a Guest on the lean node: nothing of shaders, no refused request --
    for (const role of ['live', 'view']) {
      const invite = await (await browser.newContext()).request.post(base + '/api/devices/invite', { data: { name: 'lean ' + role, role }, headers: Object.assign({}, HEADERS, { Cookie: cookies.map((c) => c.name + '=' + c.value).join('; ') }) });
      assert.strictEqual(invite.status(), 200, 'a device link for ' + role);
      const made = await invite.json();
      const wr = { errors: [], asked: [], refused: [] };
      const { ctx: cr, pg: pr } = await page(base, [{ name: 'mctl_token', value: made.token, url: base }], wr);
      try {
        await pr.goto(base + '/next.html#play');
        await ready(pr);
        assert.strictEqual(await pr.isVisible('#nxmode'), false, role + ': no switch');
        await pr.click('#nxtab-library');
        await pause(800);
        assert(!(await shown('#nxlibkinds button')(pr)).includes('shaders'), role + ': the Library has no Shaders');
        await pr.click('#nxtab-control');
        await pause(1200);
        await pr.click('#nxtab-setup');
        await pause(800);
        assert.strictEqual(await pr.isVisible('#nxset-shaders'), false, role + ': Setup has no Shaders and Auto');
        assert(!/Shader|Vibes|Audio-reactive|FX file/.test(await pr.innerText('#nxmain')), role + ': nothing of shaders');
        await pr.click('#nxtab-play');
        await pause(1500);
        assert.deepStrictEqual(Array.from(new Set(wr.asked.filter((x) => NOT_HERE.test(x.split(' ')[1])))), [], role + ': no request to a route the node has not got');
        assert.deepStrictEqual(Array.from(new Set(wr.refused)).filter((x) => !HARNESS_ONLY.test(x)), [], role + ': nothing refused');
        assert.deepStrictEqual(wr.errors, [], role + ': no console error');
      } finally {
        await cr.close().catch(() => {});
      }
    }

    const watch = { errors: [], asked: [], refused: [] };
    const { ctx, pg } = await page(base, cookies, watch);
    try {
      // pads carried from another node's settings: one that holds a shader (A1), one an NDI source (A2)
      await pg.route('**/api/pads', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const g = await route.fetch(), j = await g.json();
        j.banks[0].pads[0] = { shader: 'plasma.fs', label: '' };
        j.banks[0].pads[1] = { ndi: '0123456789ab', label: '' };
        return route.fulfill({ response: g, json: j });
      });
      // -- a default browser on / lands on the new panel --
      await pg.goto(base + '/');
      await pg.waitForURL((u) => u.pathname === '/next.html', { timeout: 10000 });
      await ready(pg);
      // -- Play --
      assert.strictEqual(await pg.isVisible('#nxmode'), false, 'no switch of one: Live is all Play has');
      assert.deepStrictEqual(await shown('#nxmode button')(pg), [], 'no FX, no Controls');
      assert.strictEqual(await pg.isVisible('#nxm-live'), true);
      for (const [w, h] of SIZES) {
        await pg.setViewportSize({ width: w, height: h });
        await pause(250);
        assert.deepStrictEqual(await pg.evaluate(padsBox), standardPads[w + 'x' + h], 'the pads stand where a standard node has them at ' + w + ' x ' + h);
        const cap = await box('#nxpadscap')(pg), pads = await pg.evaluate(padsBox);
        assert(cap[2] > 1 && cap[3] > 1, 'the Pads caption is shown at ' + w + ' x ' + h);
        assert(Math.abs(cap[0] - pads[0]) <= 1, 'at the pads\' left edge at ' + w + ' x ' + h + ': ' + cap[0] + ' and ' + pads[0]);
        assert.deepStrictEqual(await pg.evaluate(overlaps), [], 'nothing overlaps on Play at ' + w + ' x ' + h);
      }
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForSelector('#nxpad-0.nx-na');
      assert.strictEqual(await pg.getAttribute('#nxpad-0', 'aria-disabled'), 'true', 'the carried shader pad cannot be played');
      const before = watch.asked.length;
      await pg.click('#nxpad-0', { force: true });
      await says(pg, 'Pad A1 holds a shader, and this node cannot draw shaders. Hold it to choose another source.');
      assert(!watch.asked.slice(before).some((x) => x.startsWith('POST ')), 'and a tap sends nothing');
      assert.strictEqual(await pg.getAttribute('#nxpad-1', 'aria-disabled'), 'true', 'the carried NDI pad cannot be played');
      await pg.click('#nxpad-1', { force: true });
      await says(pg, 'Pad A2 holds an NDI source, and this node has no NDI input. Hold it to choose another source.');
      assert(!watch.asked.slice(before).some((x) => x.startsWith('POST ')), 'and a tap sends nothing');
      // -- the pad's selector: no Shaders, no Inputs (NDI); the carried pad's kind is not opened --
      await pg.click('#nxpad-0', { button: 'right', force: true });
      await pg.waitForSelector('#nxpadsheet:not([hidden])', { timeout: 5000 });
      assert.deepStrictEqual(await shown('#nxpadkinds button')(pg), ['clips', 'stills'], 'the selector offers clips and stills');
      assert.strictEqual(await pg.getAttribute('#nxpadkinds [data-k="clips"]', 'aria-pressed'), 'true', 'and opens on clips');
      assert(/cannot play on this node/.test(await pg.textContent('#nxpadholds')), await pg.textContent('#nxpadholds'));
      await pg.click('#nxpadcancel');
      await pg.waitForSelector('#nxpadsheet', { state: 'hidden', timeout: 5000 });
      // -- the Library --
      await pg.click('#nxtab-library');
      await pause(800);
      assert.deepStrictEqual(await shown('#nxlibkinds button')(pg), ['clips', 'stills', 'inputs'], 'the Library has no Shaders');
      assert.strictEqual(await pg.isVisible('#nxlibpaste'), false, 'and no Paste code');
      for (const k of ['stills', 'inputs', 'clips']) { await pg.click('#nxlibkinds [data-k="' + k + '"]'); await pause(200); }
      for (const [w, h] of SIZES) {
        await pg.setViewportSize({ width: w, height: h });
        await pause(250);
        assert.deepStrictEqual(await pg.evaluate(overlaps), [], 'nothing overlaps in the Library at ' + w + ' x ' + h);
      }
      await pg.setViewportSize({ width: 390, height: 844 });
      // -- Control --
      await pg.click('#nxtab-control');
      await pause(1500);
      // -- Setup: no Shaders and Auto; every other row opens --
      await pg.click('#nxtab-setup');
      await pause(500);
      assert.strictEqual(await pg.isVisible('#nxset-shaders'), false, 'Setup has no Shaders and Auto');
      assert.strictEqual(await pg.textContent('#nxsetline-output'), 'Picture, output');
      assert.strictEqual(await pg.textContent('#nxsetname-output'), 'Output', 'titled for what it holds here');
      assert.strictEqual(await pg.textContent('#nxsetline-inputs'), 'Capture devices');
      assert.strictEqual(await pg.textContent('#nxsetline-mapping'), 'Masks, text and logos');
      for (const [w, h] of SIZES) {
        await pg.setViewportSize({ width: w, height: h });
        await pause(250);
        assert.deepStrictEqual(await pg.evaluate(overlaps), [], 'nothing overlaps in Setup at ' + w + ' x ' + h);
      }
      await pg.setViewportSize({ width: 390, height: 844 });
      const rows = await shown('#nxsetlist button[data-page]')(pg);
      for (const p of rows) {
        assert.strictEqual(await pg.getAttribute('#nxset-' + p, 'aria-disabled'), 'false', p + ' opens for the Owner');
        await pg.click('#nxset-' + p);
        await pg.waitForSelector('#nxpg-' + p + ':not([hidden])', { timeout: 5000 });
        await pause(900);
        const txt = await pg.innerText('#nxpg-' + p);
        assert(!/Shader|Vibes|Audio-reactive|FX file/.test(txt), p + ': nothing of shaders: ' + (txt.match(/.{0,40}(Shader|Vibes|Audio-reactive|FX file).{0,40}/) || [''])[0]);
        if (p === 'output') {
          assert.strictEqual(await pg.textContent('#nxpgtitle'), 'Output');
        } else if (p === 'startup') {
          const modes = await pg.$$eval('#nxstmode option', (os) => os.map((x) => x.value));
          assert(!modes.includes('vibes'), 'Startup offers no Vibes');
        } else if (p === 'schedule') {
          await pg.click('#nxscadd');
          await pg.waitForSelector('#nxscsheet:not([hidden])', { timeout: 5000 });
          const acts = await pg.$$eval('#nxscaction option', (os) => os.map((x) => x.value));
          assert(!acts.includes('vibes'), 'Schedule offers no Vibes');
          await pg.click('#nxsccancel');
          await pg.waitForSelector('#nxscsheet', { state: 'hidden', timeout: 5000 });
        } else if (p === 'inputs') {
          assert.strictEqual(await pg.textContent('#nxinsrc'), 'NDINot available on this node', 'Inputs: NDI is not available here');
          assert.strictEqual(await pg.isVisible('#nxinkind'), false, 'and its controls are not offered');
          assert.strictEqual(await pg.isVisible('#nxincap'), true, 'the capture devices stay');
        } else if (p === 'mapping') {
          assert.strictEqual(await pg.textContent('#nxmpmap'), 'Projection mappingNot available on this node', 'Mapping: not available here');
          assert.strictEqual(await pg.isVisible('#nxmpsave'), false, 'and its controls are not offered');
          assert.strictEqual(await pg.isVisible('#nxmpgfx'), true, 'the graphics stay');
          assert.strictEqual(await pg.isVisible('#nxmpmasks'), true, 'the masks stay');
        } else if (p === 'controllers') {
          const acts = await pg.$$eval('#nxmiaction option', (os) => os.map((x) => x.value));
          assert(!acts.some((a) => /^(vibes|shader_|effect_|strobe_|mapping_mode|map_)/.test(a)), 'no mapping for what the node has not got');
          assert(acts.includes('pad') && acts.includes('opacity'), 'and the rest are offered');
        } else if (p === 'node') {
          await pg.waitForFunction(() => /Drawing now/.test(document.getElementById('nxpg-node').textContent) && !/Reading/.test(document.getElementById('nxndrender') ? document.getElementById('nxndrender').textContent : ''), null, { timeout: 5000 }).catch(() => {});
          const line = await pg.evaluate(() => { const r = document.querySelector('[data-key="nd-rnow"]') || Array.from(document.querySelectorAll('#nxpg-node .nx-row')).find((x) => /Drawing now/.test(x.textContent)); return r ? [r.textContent, !!r.querySelector('.nx-warn')] : null; });
          assert(line && /OpenGL ES 3/.test(line[0]), 'This node says why classic draws: ' + (line && line[0]));
          assert.strictEqual(line[1], false, 'in plain words, not as a fault');
          assert.deepStrictEqual(await pg.evaluate(drawingNow), ['Classic (mpv). The new renderer cannot run here: mctl-render needs OpenGL ES 3 and this node\'s graphics chip only has version 2.', false]);
          const opt = await pg.$eval('#nxndruse option[value="new"]', (x) => [x.disabled, x.textContent]).catch(() => null);
          if (opt) assert.deepStrictEqual(opt, [true, 'New (mctl-render, not on this node)'], 'New is not offered');
        }
        for (const [w, h] of p === 'node' || p === 'inputs' || p === 'mapping' ? SIZES : []) {
          await pg.setViewportSize({ width: w, height: h });
          await pause(250);
          assert.deepStrictEqual(await pg.evaluate(overlaps), [], 'nothing overlaps on ' + p + ' at ' + w + ' x ' + h);
        }
        await pg.setViewportSize({ width: 390, height: 844 });
        await pg.click('#nxsetback');
        await pause(150);
      }
      // -- carried from another node's settings: Startup's and a Schedule entry's Vibes, said as doing nothing here; New
      // chosen, said in plain words as the node's own reason --
      {
        const DEAD = 'This node cannot draw shaders, so this does nothing.';
        await pg.route('**/api/autostart', async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const g = await route.fetch(), j = await g.json();
          j.config = Object.assign({}, j.config, { mode: 'vibes' });
          return route.fulfill({ response: g, json: j });
        });
        await pg.route('**/api/schedule', async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const g = await route.fetch(), j = await g.json();
          j.entries = (j.entries || []).concat([{ id: 'carried', time: '20:00', days: [0, 1, 2, 3, 4, 5, 6], action: 'vibes', label: '' }]);
          return route.fulfill({ response: g, json: j });
        });
        await pg.route('**/api/renderer', async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const g = await route.fetch(), j = await g.json();
          Object.assign(j, { use: 'new', why: j.new_why });
          return route.fulfill({ response: g, json: j });
        });
        await pg.goto('about:blank');
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await pg.click('#nxset-startup');
        await pg.waitForSelector('#nxstvibesoff:not([hidden])', { timeout: 8000 });
        assert.strictEqual(await pg.textContent('#nxstvibesoff'), DEAD, 'Startup: a carried Vibes does nothing here');
        await pg.click('#nxsetback');
        await pg.click('#nxset-schedule');
        await pg.waitForSelector('#nxscedit-carried', { timeout: 8000 });
        const row = await pg.evaluate(() => { const r = document.getElementById('nxscedit-carried').closest('.nx-row'); return [r.innerText, !!r.querySelector('.nx-warn')]; });
        assert(row[0].includes(DEAD) && row[1], 'Schedule: the carried entry says it does nothing here: ' + row[0]);
        await pg.click('#nxscedit-carried');
        await pg.waitForSelector('#nxscsheet:not([hidden])', { timeout: 5000 });
        assert.strictEqual(await pg.isVisible('#nxscvibesoff'), true, 'and its sheet says so');
        assert.strictEqual(await pg.inputValue('#nxscaction'), 'vibes', 'keeping its own action');
        await pg.click('#nxsccancel');
        await pg.waitForSelector('#nxscsheet', { state: 'hidden', timeout: 5000 });
        await pg.click('#nxsetback');
        await pg.click('#nxset-node');
        await pg.waitForFunction(() => Array.from(document.querySelectorAll('#nxpg-node .nx-row')).some((x) => /Drawing now.*New is chosen/.test(x.textContent)), null, { timeout: 8000 });
        assert.deepStrictEqual(await pg.evaluate(drawingNow), ['Classic (mpv). New is chosen, and classic draws here: mctl-render needs OpenGL ES 3 and this node\'s graphics chip only has version 2.', false], 'New carried to a Pi 3: plain words, not a fault');
        await pg.unroute('**/api/autostart');
        await pg.unroute('**/api/schedule');
        await pg.unroute('**/api/renderer');
        await pg.click('#nxsetback');
      }
      // -- Ask to join (D176) on the lean node: the Connect screen of a device not paired, the Owner's notice and
      // sheet; no module is needed for it --
      {
        // (an Owner's panel of its own, on Play: the Other nodes page read above stands refused over http in this
        // harness, and a lasting error in the status line holds the notice back, as on any node)
        const op = await pg.context().newPage();
        op.on('pageerror', (e) => watch.errors.push('owner pageerror: ' + e.message));
        await op.goto(base + '/next.html#play');
        await op.waitForSelector('#nxnode', { state: 'visible', timeout: 10000 });
        const on = await pg.request.post(base + '/api/access/asks/switch', { data: { on: true }, headers: HEADERS });
        assert.strictEqual(on.status(), 200, 'Ask to join switched on');
        const actx = await browser.newContext({ viewport: { width: 390, height: 844 } });
        try {
          const ap = await actx.newPage();
          ap.on('pageerror', (e) => watch.errors.push('asking device pageerror: ' + e.message));
          await ap.goto(base + '/');
          await ap.waitForURL((u) => u.pathname === '/next.html', { timeout: 10000 });
          await ap.waitForSelector('#nxconnect:not([hidden])', { timeout: 10000 });
          await ap.waitForSelector('#nxcaskbox:not([data-off])', { timeout: 8000 });
          assert.deepStrictEqual(await ap.evaluate(overlaps), [], 'nothing overlaps on the Connect screen');
          await ap.fill('#nxdevname', 'Lean asker');
          await ap.click('#nxaskgo');
          await ap.waitForSelector('#nxcwait:not([hidden])', { timeout: 8000 });
          await op.waitForSelector('#nxasknote:not([hidden])', { timeout: 10000 });
          assert(/^Lean asker asks to join · Number \d\d$/.test(await op.textContent('#nxasknotew')), await op.textContent('#nxasknotew'));
          await op.click('#nxasknoteopen');
          await op.waitForSelector('#nxasksheet:not([hidden])', { timeout: 8000 });
          await pause(900);                  // (past the sheet's guard)
          assert.strictEqual(await op.textContent('#nxasknum'), await ap.textContent('#nxcnum'), 'the same number on both');
          await op.click('#nxaskrefuse');
          await op.waitForSelector('#nxasksheet', { state: 'hidden', timeout: 8000 });
          await ap.waitForSelector('#nxcform:not([hidden])', { timeout: 8000 });
          await ap.waitForFunction(() => document.getElementById('nxconnectmsg').textContent === 'An Owner refused.', null, { timeout: 5000 });
        } finally {
          await actx.close().catch(() => {});
          await op.close().catch(() => {});
        }
      }
      // the status line said nothing alarming of the renderer
      assert(!/renderer|mctl-render|OpenGL/i.test(await pg.textContent('#nxstatus')), 'the status line says nothing of the renderer');
      // -- what was asked of the node --
      const bad = Array.from(new Set(watch.asked.filter((x) => NOT_HERE.test(x.split(' ')[1]))));
      assert.deepStrictEqual(bad, [], 'no request to a route of a module the node has not got');
      const refused = Array.from(new Set(watch.refused)).filter((x) => !HARNESS_ONLY.test(x));
      assert.deepStrictEqual(refused, [], 'nothing the node refuses is asked for');
      assert.deepStrictEqual(watch.errors, [], 'no console error on the lean node');
    } finally {
      await ctx.close().catch(() => {});
    }
  } finally {
    await stop(lean.server);
  }
}

module.exports = { check };
