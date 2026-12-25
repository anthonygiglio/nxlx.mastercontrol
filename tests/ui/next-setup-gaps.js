// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup keeps no empty room (D182, mctl/web/next.html), against the real node of tests/ui/harness.py.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-gaps.js   (needs playwright and a Chromium)
//
// What is held: in Setup a choice shows and hides its own options directly under it, and no room is kept for the
// options a choice does not have, so a blank gap cannot come back unnoticed. Every page of Setup and the popups of
// Schedule, Projectors and Presets are walked at 390 x 844, and the pages again at 852 x 393, 820 x 1180 and 1440 x
// 900: no part of them taller than the normal spacing shows
// nothing (a part hidden by visibility, or a box kept tall with nothing shown in it); message lines keep their room
// and are not counted. With a choice that has no options the next part starts right after the control; with one
// that has them they stand directly under it. A read that hides rows above the control that has the focus leaves that
// control where it is in the window, and one with the focus out of view moves nothing in view. Every page or popup
// that keeps empty room is told in one run. The features switched on here and the sound are put back.
'use strict';

const assert = require('assert');
const path = require('path');
const { gaps, emptyBoxes, near } = require('./gaps');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const PAGES = ['projectors', 'presets', 'schedule', 'access', 'startup', 'network', 'updates', 'system', 'output', 'mapping', 'inputs', 'controllers', 'audio', 'shaders', 'others', 'node'];
const MODULES = ['projector', 'room', 'network', 'scheduler', 'inputs-ndi', 'control-midi', 'shaders'];

async function check(o) {
  const { browser, base, cookies, ports } = o;
  const problems = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  require('./routes').patchUnroute(page);
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/the server responded with a status of [45]\d\d/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const post = (p, body) => ctx.request.post(base + p, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const get = (p) => ctx.request.get(base + p).then((r) => r.json());
  const until = async (want, what, ms) => {          // (polled from here, one look at a time: see the note in panel.test.js)
    const end = Date.now() + (ms || 15000);
    let last = null;
    for (;;) {
      last = await want();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(150);
    }
  };
  const open = async (p) => {
    if (await page.isVisible('#nxsetback')) await page.click('#nxsetback');
    await page.click('#nxset-' + p);
    await page.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  const quiet = (p) => p.catch(() => {});
  const empties = [];                                // (every page and popup that keeps empty room, told in one run)
  const noRoom = async (what) => { const e = await page.evaluate(emptyBoxes); if (e.length) empties.push(what + ': ' + JSON.stringify(e)); };
  const mods = (await get('/api/modules')).modules;
  const was = (id) => mods.some((m) => m.id === id && m.enabled);
  const before = { mods: MODULES.filter((m) => !was(m)), sound: (await get('/api/sound')).config, autostart: (await get('/api/autostart')).config };
  try {
    for (const m of before.mods) assert.strictEqual((await post('/api/modules/' + m, { enabled: true })).status, 200, m + ' on');
    assert.strictEqual((await post('/api/autostart', { mode: 'off', loop: true, delay: 0, shuffle: false })).status, 200);
    await page.goto(base + '/next.html#setup');
    await until(async () => await page.evaluate(() => window.mctlNext === true && !!document.getElementById('nxnowstate').textContent) || 'not ready', 'the page starts', 10000);

    // -- every page: no part taller than the normal spacing that shows nothing --
    for (const p of PAGES) {
      await open(p);
      await pause(1500);                              // (the page's reads answered and drawn)
      await noRoom(p);
    }
    // (and at the other frames a design fix is checked at: a phone on its side, an upright tablet, a laptop)
    for (const [w, h] of [[852, 393], [820, 1180], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of PAGES) {
        await open(p);
        await pause(500);
        await noRoom(p + ' at ' + w + ' x ' + h);
      }
      await open('startup');
      near(await page.evaluate(gaps, ['label[for="nxstmode"]', '#nxstopts', '#nxsttry']), 'Startup, Nothing: Try it now right under At startup at ' + w + ' x ' + h);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // -- the popups of Setup, with their first choice and with a choice that has no options --
    await open('schedule');
    await page.click('#nxscadd');
    await page.waitForSelector('#nxscsheet:not([hidden])');
    await noRoom('a new schedule entry');
    near(await page.evaluate(gaps, ['label[for="nxscaction"]', '#nxscopts', 'label[for="nxsclabel"]']), 'Play a clip: the clip under Action');
    await page.selectOption('#nxscaction', 'projector_on');
    assert.strictEqual(await page.isVisible('#nxscopts'), false, 'Projectors on needs nothing: the options are out of the layout');
    near(await page.evaluate(gaps, ['label[for="nxscaction"]', 'label[for="nxsclabel"]']), 'Projectors on: the Note right after Action');
    await noRoom('a schedule entry, Projectors on');
    await page.click('#nxsccancel');
    await page.waitForSelector('#nxscsheet', { state: 'hidden' });

    await open('projectors');
    await until(async () => !(await page.isDisabled('#nxpjadd')) || 'disabled', 'Add a projector');
    await page.click('#nxpjadd');
    await page.waitForSelector('#nxpjform:not([hidden])');
    assert.strictEqual(await page.isVisible('#nxpjpwrow'), false, 'a new projector has no stored password: its row is out of the layout');
    near(await page.evaluate(gaps, ['label[for="nxpjpw"]', 'label[for="nxpjproto"]']), 'Control right after Password');
    await noRoom('Add a projector');
    await page.click('#nxpjcancel');
    await page.waitForSelector('#nxpjform', { state: 'hidden' });

    await open('presets');
    await until(async () => !(await page.isDisabled('#nxpsadd')) || 'disabled', 'New preset');
    await page.click('#nxpsadd');
    await page.waitForSelector('#nxpsform:not([hidden])');
    await pause(500);
    await noRoom('a new preset');
    const acts = await page.evaluate(() => Array.from(document.querySelectorAll('#nxpsbox option')).map((x) => x.value));
    for (const a of acts) {
      await page.selectOption('#nxpsbox', a);
      const shown = await page.isVisible('#nxpsboxopts');
      if (shown) near(await page.evaluate(gaps, ['label[for="nxpsbox"]', '#nxpsboxopts']), a + ': its options under Does');
      await noRoom('a preset, Does ' + a);
    }
    await page.click('#nxpscancel');
    await page.waitForSelector('#nxpsform', { state: 'hidden' });
    await until(async () => !(await page.isDisabled('#nxgpadd')) || 'disabled', 'New group');
    await page.click('#nxgpadd');
    await page.waitForSelector('#nxgpform:not([hidden])');
    await pause(500);
    await noRoom('a new group');
    await page.click('#nxgpcancel');
    await page.waitForSelector('#nxgpform', { state: 'hidden' });

    // (a projector's controls, and the names of its inputs from there: one of the harness's fake projectors, on)
    assert(Array.isArray(ports) && ports.length, 'the harness has its fake projectors');
    assert.strictEqual((await post('/api/projectors', { add: { name: 'Gaps', host: '127.0.0.1', port: ports[0], password: 'secret1' } })).status, 200, 'a projector to look at');
    await open('projectors');
    const gapsAt = () => page.evaluate(() => Array.from(document.querySelectorAll('#nxpjlist .nx-row b')).map((b) => b.textContent).indexOf('Gaps'));
    await until(async () => (await gapsAt()) >= 0 || 'not listed', 'the projector is listed');
    await page.click('#nxpjopen-' + await gapsAt());
    await page.waitForSelector('#nxpjctl:not([hidden])');
    await pause(1500);
    await noRoom('a projector\'s controls');
    await until(async () => !(await page.isDisabled('#nxpjname1')) || 'disabled', 'Name the inputs', 20000);
    await page.click('#nxpjname1');
    await page.waitForSelector('#nxpjnames:not([hidden])');
    await pause(500);
    await noRoom('Name the inputs');
    await page.click('#nxpjnamescancel');
    await page.waitForSelector('#nxpjnames', { state: 'hidden' });
    if (await page.isVisible('#nxpjctlclose')) await page.click('#nxpjctlclose');
    await page.waitForSelector('#nxpjctl', { state: 'hidden' });
    assert.deepStrictEqual(empties, [], 'no empty room is kept');

    // -- a read that hides rows above the control that has the focus: the control stays where it is --
    assert.strictEqual((await post('/api/sound', { on: true })).status, 200);
    await open('audio');
    await until(async () => await page.evaluate(() => { const r = document.querySelector('#nxaurx [data-key="au-gain"]'); return !!(r && !r.hidden && document.getElementById('nxautap')); }) || 'not on', 'the rows of listening are shown');
    // (room under the page, so the scroller is not held at its end by the foot of the page)
    await page.evaluate(() => { const s = document.createElement('div'); s.id = 'nxgapsspacer'; s.setAttribute('aria-hidden', 'true'); s.textContent = '.'; s.style.height = '1500px'; document.getElementById('nxpg-audio').appendChild(s); });
    await page.evaluate(() => { const m = document.getElementById('nxmain'), t = document.getElementById('nxautap'); m.scrollTop += t.getBoundingClientRect().top - 300; });
    await page.focus('#nxautap');
    const tapTop = () => page.evaluate(() => Math.round(document.getElementById('nxautap').getBoundingClientRect().top));
    const t0 = await tapTop();
    assert.strictEqual((await post('/api/sound', { on: false })).status, 200);
    await until(async () => await page.evaluate(() => { const r = document.querySelector('#nxaurx [data-key="au-gain"]'); return !!(r && r.hidden); }) || 'still shown', 'the rows of listening are hidden by the read');
    await pause(300);
    const t1 = await tapTop();
    assert(Math.abs(t1 - t0) <= 1, 'Tap stays where it was in the window when the rows above it go: ' + t0 + ' then ' + t1);
    assert.strictEqual(await page.evaluate(() => document.activeElement && document.activeElement.id), 'nxautap', 'the focus stays on Tap');
    await page.evaluate(() => document.getElementById('nxgapsspacer').remove());

    // -- the same read with the focus on a control out of view (Ableton Link, under the fold of a short window):
    // what is in view, Listening, does not move, as the focused control is not what is looked at --
    await page.setViewportSize({ width: 390, height: 520 });
    assert.strictEqual((await post('/api/sound', { on: true })).status, 200);
    await until(async () => await page.evaluate(() => { const r = document.querySelector('#nxaurx [data-key="au-gain"]'); return !!(r && !r.hidden && document.querySelector('#nxaulink button')); }) || 'not on', 'the rows of listening are shown again');
    await page.evaluate(() => { const s = document.createElement('div'); s.id = 'nxgapsspacer'; s.setAttribute('aria-hidden', 'true'); s.textContent = '.'; s.style.height = '1500px'; document.getElementById('nxpg-audio').appendChild(s); });
    await page.evaluate(() => { const m = document.getElementById('nxmain'), l = document.querySelector('#nxaurx [data-key="au-listen"]'); m.scrollTop += l.getBoundingClientRect().top - m.getBoundingClientRect().top - 40; });
    await page.evaluate(() => document.querySelector('#nxaulink button').focus({ preventScroll: true }));
    const outOfView = await page.evaluate(() => { const b = document.activeElement.getBoundingClientRect(), m = document.getElementById('nxmain').getBoundingClientRect(); return document.activeElement.closest('#nxaulink') !== null && (b.top >= m.bottom || b.bottom <= m.top); });
    assert.strictEqual(outOfView, true, 'the focus is on Ableton Link, out of view');
    const listenTop = () => page.evaluate(() => Math.round(document.querySelector('#nxaurx [data-key="au-listen"]').getBoundingClientRect().top));
    const l0 = await listenTop();
    assert.strictEqual((await post('/api/sound', { on: false })).status, 200);
    await until(async () => await page.evaluate(() => { const r = document.querySelector('#nxaurx [data-key="au-gain"]'); return !!(r && r.hidden); }) || 'still shown', 'the rows of listening are hidden by the read, again');
    await pause(300);
    const l1 = await listenTop();
    assert(Math.abs(l1 - l0) <= 1, 'Listening, in view, stays where it was while the focused control is out of view: ' + l0 + ' then ' + l1);
    await page.evaluate(() => document.getElementById('nxgapsspacer').remove());
    await page.setViewportSize({ width: 390, height: 844 });

    assert.deepStrictEqual(problems, [], 'no console error or warning');
  } finally {
    await quiet(post('/api/sound', { on: !!(before.sound && before.sound.on) }));
    const pj = await get('/api/projectors').catch(() => null);
    if (pj) for (const x of pj.projectors || []) if (x.name === 'Gaps') await quiet(post('/api/projectors', { remove: x.id }));
    if (before.autostart) await quiet(post('/api/autostart', before.autostart));
    for (const m of before.mods.slice().reverse()) await quiet(post('/api/modules/' + m, { enabled: false }));
    await ctx.close().catch(() => {});
  }
}

module.exports = { check };

// Run alone: a node of the harness, a device paired with its PIN, the check, and the node stopped again.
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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup gaps test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports });
      console.log('new panel Setup keeps no empty room: OK');
    } catch (e) {
      failed = true;
      console.error('FAILED:', e.stack || e.message);
    } finally {
      if (browser) await browser.close().catch(() => {});
      server.kill();
      await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
    }
    process.exit(failed ? 1 : 0);
  })();
}
