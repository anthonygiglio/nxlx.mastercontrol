// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel's Setup, the last two Advanced pages built here (D172, mctl/web/next.html): Mapping and graphics, and
// Other nodes, against the node of tests/ui/harness.py. What the harness cannot do (it has no player to map, no other
// node on its network and no https) is answered by faked routes: the mapping, the masks and the graphics, the nodes on
// the network and the trust between nodes. Each fake keeps its own state, so a press is answered as the node answers
// it, and every body sent is checked against the one the classic panel sends.
//
//   check(o)    o.browser: a Playwright browser; o.base: the harness's address; o.cookies: the cookies of a device
//               paired as Owner
//
// tests/ui/panel-next.test.js runs check() with its own node, so CI holds it. To run only this file:
//   node tests/ui/next-setup-advanced-3.js   (needs playwright and a Chromium, as tests/ui/panel.test.js)
//
// What is held: every Advanced row is a page here, none is marked Classic. Save and Add a mask stand at the top of
// Mapping and graphics, Add a node at the top of Other nodes. Each control sends what the classic panel sends (the
// mapping on and off, the outlines on the display, a mapping saved, replaced, loaded and deleted, a surface removed and
// hidden, a mask added, removed and switched, the masks off, Hide all, a graphic shown, the two controllers' switches;
// looking for nodes, accepting devices, a node asked for its fingerprint and trusted with it typed, Stop trusting,
// Remove from this cluster, Allow again with the fingerprint, Allow again everything a node removed, a fleet list
// loaded). What interrupts the output, removes or untrusts is asked in place, the confirming button taking no tap for
// half a second; Keep sends nothing. A state change moves nothing (bounding boxes before and after). The outlines
// turned on here are turned off when the page is left; a fingerprint asked or typed is forgotten. The nodes on the
// network are read on opening, after a change of trust and on Look again only. An Operator has the mapping, the masks
// and the graphics, the Owner's switches greyed; remote support as an Operator does not open Mapping and graphics;
// Other nodes is the Owner's, not through remote support; a Guest has neither. At 320, 390, 600, 820 and 1440 px no
// name or button is cut, every control is a finger's size and each menu shows its value.
'use strict';

const assert = require('assert');
const path = require('path');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* eslint-disable no-undef */
function boxes(sel) {                      // where each part is on the page (the window plus what is scrolled)
  const top = document.getElementById('nxmain').scrollTop;
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map((e) => {
    const r = e.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top + top), Math.round(r.width), Math.round(r.height)];
  });
}
function cutOrOut(sel) {                   // the names and buttons whose text does not fit, and what runs off the side
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden' || e.closest('.nx-off')) return;
    if (e.scrollWidth > e.clientWidth + 1) out.push('cut: ' + e.textContent);
    if (e.getBoundingClientRect().right > window.innerWidth + 1) out.push('off the side: ' + e.textContent);
  });
  if (document.scrollingElement.scrollWidth > window.innerWidth + 1) out.push('the page scrolls sideways');
  return out;
}
function narrowMenus(sel) {                // the menus too narrow to show the words of their value
  const c = document.createElement('canvas').getContext('2d'), out = [];
  document.querySelectorAll(sel).forEach((s) => {
    if (!s.getClientRects().length || getComputedStyle(s).visibility === 'hidden' || s.closest('.nx-off')) return;
    const cs = getComputedStyle(s), o = s.options[s.selectedIndex];
    c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const need = Math.ceil(c.measureText(o ? o.textContent : '').width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20;
    if (need > s.clientWidth) out.push(s.id + ' ' + s.clientWidth + ' < ' + need + ': ' + (o ? o.textContent : ''));
  });
  return out;
}
function clipped(sel) {                    // the lines cut, across or down: what is shown whole has nothing hidden
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length) { out.push('not shown: ' + sel); return; }
    if (e.scrollHeight > e.clientHeight + 1) out.push('cut down ' + e.clientHeight + '/' + e.scrollHeight + ': ' + e.textContent.slice(0, 40));
    if (e.scrollWidth > e.clientWidth + 1) out.push('cut across ' + e.clientWidth + '/' + e.scrollWidth + ': ' + e.textContent.slice(0, 40));
    if (e.getBoundingClientRect().right > window.innerWidth + 1) out.push('off the side: ' + e.textContent.slice(0, 40));
  });
  return out;
}
function small(sel) {                      // the controls smaller than a finger (44 px)
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden' || e.closest('.nx-off')) return;
    const r = e.getBoundingClientRect();
    if (r.height < 43.5) out.push((e.id || e.textContent) + ' ' + Math.round(r.height) + ' px');
  });
  return out;
}
/* eslint-enable no-undef */

// the ids and fingerprints of the faked nodes (fingerprints as handover.fingerprint writes them)
const SELF = 'a'.repeat(32), N2 = 'b'.repeat(32), N3 = 'c'.repeat(32), N4 = 'd'.repeat(32), N5 = 'f'.repeat(32), N9 = 'e'.repeat(32);
const print = (ch) => (ch.repeat(4) + ' ').repeat(16).trim();
const PRINT = { [SELF]: print('1'), [N2]: print('2'), [N3]: print('3'), [N4]: print('4'), [N5]: print('5'), [N9]: print('9') };
const same = (typed, id) => typed.toLowerCase().replace(/[\s:-]/g, '') === PRINT[id].replace(/ /g, '');

async function check(o) {
  const { browser, base, cookies } = o;
  const problems = [];
  let printed = 0;
  const watch = (pg, who) => {
    pg.on('console', (m) => {
      if (++printed === 500) problems.push(who + ' floods its console: ' + m.type() + ' ' + m.text());
      if (printed >= 500) return;
      if (['error', 'warning'].includes(m.type())) problems.push(who + ': ' + m.text());
    });
    pg.on('pageerror', (e) => { if (problems.length < 200) problems.push(who + ' pageerror: ' + e.message); });
  };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addCookies(cookies);
  const post = (p, body) => ctx.request.post(base + p, { data: body, headers: HEADERS }).then(async (r) => ({ status: r.status(), data: await r.json().catch(() => ({})) }));
  const until = async (want, what, ms) => {
    const end = Date.now() + (ms || 15000);
    let last = null;
    for (;;) {
      last = await want();
      if (last === true) return;
      if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
      await pause(150);
    }
  };
  const status = (pg) => pg.textContent('#nxstatus');
  const says = (pg, words, ms) => until(async () => (await status(pg)) === words || await status(pg), 'the status line should say ' + JSON.stringify(words), ms || 10000);
  const ready = (pg) => until(async () => await pg.evaluate(() => window.mctlNext === true && !!document.getElementById('nxnowstate').textContent) || 'not ready', 'the page starts', 10000);
  const at = (pg, sel) => pg.evaluate(boxes, sel);
  const ROWS = (p) => '#nxpg-' + p + ' .nx-row, #nxpg-' + p + ' .nx-cap, #nxpg-' + p + ' .nx-padmsg, #nxpg-' + p + ' .nx-field';
  const open = async (pg, p) => {
    if (await pg.isVisible('#nxsetback')) await pg.click('#nxsetback');
    await pg.click('#nxset-' + p);
    await pg.waitForSelector('#nxpg-' + p + ':not([hidden])');
  };
  const greyed = (pg, sel, what) => until(async () => (await pg.getAttribute(sel, 'aria-disabled')) === 'true' || 'not greyed', what);
  const text = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent : null; }, sel);
  const ROUTES = /\/api\/(mapper|mapper\/remote|overlay|graphics|graphics\/remote|nodes\/discovery|fleet(\/[a-z/]+)?)$/;
  const track = (pg, into) => pg.on('request', (q) => {
    const p = new URL(q.url()).pathname;
    if (q.method() === 'POST' && ROUTES.test(p)) into.push([p, (() => { try { return q.postDataJSON(); } catch (e) { return null; } })()]);
  });
  // a question in place: the confirming button takes no tap at first, its words are the page's, the cursor is on Keep
  const asked = async (pg, press, key, words) => {
    const r = await pg.evaluate(([s, k]) => {
      document.querySelector(s).click();
      const yes = document.getElementById('nxask-' + k);
      if (!yes) return 'no question';
      yes.click();
      return !!document.getElementById('nxask-' + k);
    }, [press, key]);
    assert.strictEqual(r, true, press + ': the confirming button takes no tap at first');
    assert.strictEqual(await pg.evaluate((k) => document.activeElement && document.activeElement.getAttribute('data-keep') === k, key), true, press + ': the cursor is on Keep');
    if (words) assert.strictEqual(await pg.evaluate((k) => document.querySelector('[data-keep="' + k + '"]').parentNode.querySelector('.nx-q').textContent, key), words);
  };
  const yes = async (pg, key) => { await pause(600); await pg.click('[id="nxask-' + key + '"]'); };
  const keepIt = (pg, key) => pg.evaluate((k) => document.querySelector('[data-keep="' + k + '"]').click(), key);

  // -- the faked parts --
  const fake = {};
  const resetFakes = () => {
    fake.mod = true;
    fake.mp = { enabled: true, on: true, screen: [1920, 1080], sets: ['Main stage'], sources: 1, made_at: [1920, 1080], reshaped: false,
      surfaces: [{ id: 's1', type: 'quad', name: 'Left wall', on: true, source: 1 }, { id: 's2', type: 'grid', name: 'Dome', on: true, source: 1, cols: 3, rows: 2 }],
      edit: { on: false, selected: 's1', corner: 0, target: 'screen' }, status: { state: 'on', message: '' },
      controllers: { allow: false, mode: false, step: 10, seconds_left: 0 }, limits: { surfaces: 16, sets: 8, sources: 8 } };
    fake.ov = { file: '', on: true, max: 8, masks: [{ file: 'mask-a.png', on: true, missing: false }], status: { state: 'on', count: 1, message: '' }, choices: ['mask-a.png', 'mask-b.png'] };
    fake.gfx = { on: true, available: true, controllers_text: false, max_items: 8, max_on: 2,
      items: [{ id: 'g1', slot: 1, name: 'DJ name', kind: 'text', on: true, status: { state: 'on' } }, { id: 'g2', slot: 2, name: 'Club logo', kind: 'logo', on: false, status: { state: 'off' } }] };
    fake.fleet = { accept: true, self: { id: SELF, name: 'node-01', fingerprint: PRINT[SELF] },
      banner: [{ text: 'node-02 removed node-09 from this cluster at 21:14 on 22 December, and every node that trusts node-02 was told of it' }],
      list_problem: 'the fleet list held here was signed by a root this node does not know, so it is not used',
      list: { name: 'Leyline', serial: 3, issued: '2026-12-01', nodes: [{ id: SELF, name: 'node-01', carry: 'full' }, { id: N2, name: 'node-02', carry: 'live' }] },
      accepted: [{ id: N3, name: 'node-03', carry: 'full' }], removed: [{ n: 1, name: 'node-09', by: 'node-02', epoch: 2, from_peer: true }] };
    fake.fleetGone = false;
    fake.nodes = { self: { id: SELF, name: 'node-01' }, discovery: { on: true, state: 'announcing', detail: 'This node tells the local network its name, model and version.' }, scanning: false, error: null,
      nodes: [{ id: N2, name: 'node-02', address: '192.168.0.42', port: 443, https: true }, { id: N3, name: 'node-03', address: '192.168.0.43', port: 443, https: true },
        { id: N4, name: 'node-04', address: '192.168.0.44', port: 443, https: true }, { id: N5, name: 'node-05', address: '192.168.0.45', port: 443, https: true }, { id: N9, name: 'node-99', address: '192.168.0.99', port: 80, https: false }] };
    fake.nodesReads = 0;
  };
  resetFakes();
  const json = (route, d, st) => route.fulfill({ status: st || 200, contentType: 'application/json', body: JSON.stringify(d) });
  const bad = (route, words, st) => json(route, { error: words }, st || 400);
  const fakes = async (pg) => {
    await pg.route(/\/api\/modules(\?|$)/, async (route) => {
      const d = await (await route.fetch()).json();
      d.modules = (d.modules || []).filter((m) => m.id !== 'mapper').concat([{ id: 'mapper', enabled: fake.mod, status: 'ready', supported: true }]);
      return json(route, d);
    });
    await pg.route(/\/api\/mapper(\/remote)?(\?|$)/, (route) => {
      const q = route.request(), d = fake.mp, p = new URL(q.url()).pathname;
      d.enabled = fake.mod;
      if (q.method() === 'GET') return json(route, d);
      if (!fake.mod) return bad(route, 'turn on the Projection mapper module in System first', 409);
      const b = q.postDataJSON();
      if (p === '/api/mapper/remote') d.controllers.allow = b.allow;
      else if (b.action === 'on') { d.on = b.on; d.status.state = b.on ? 'on' : 'off'; }
      else if (b.action === 'edit') { d.edit.on = b.on; d.status.state = b.on ? 'editing' : d.on ? 'on' : 'off'; }
      else if (b.action === 'save') { if (!d.sets.includes(b.name)) d.sets = d.sets.concat([b.name]).sort(); }
      else if (b.action === 'delete') d.sets = d.sets.filter((n) => n !== b.name);
      else if (b.action === 'remove') d.surfaces = d.surfaces.filter((s) => s.id !== b.id);
      else if (b.action === 'show') d.surfaces.forEach((s) => { if (s.id === b.id) s.on = b.on; });
      else if (b.action !== 'load') return bad(route, 'unknown action');
      return json(route, d);
    });
    await pg.route(/\/api\/overlay(\?|$)/, (route) => {
      const q = route.request(), d = fake.ov;
      if (q.method() === 'POST') {
        const b = q.postDataJSON();
        if (b.add) { d.masks.push({ file: b.add, on: true, missing: false }); if (b.on) d.on = true; }
        else if (b.remove) d.masks = d.masks.filter((m) => m.file !== b.remove);
        else if (b.mask) d.masks.forEach((m) => { if (m.file === b.mask) m.on = b.mask_on; });
        else if ('on' in b) d.on = b.on;
        d.status = { state: 'on', count: d.on ? d.masks.filter((m) => m.on).length : 0, message: '' };
      }
      return json(route, d);
    });
    await pg.route(/\/api\/graphics(\/remote)?(\?|$)/, (route) => {
      const q = route.request(), d = fake.gfx, p = new URL(q.url()).pathname;
      if (q.method() === 'POST') {
        const b = q.postDataJSON();
        if (p === '/api/graphics/remote') { d.controllers_text = b.allow; return json(route, { ok: true }); }
        if (b.all === false) d.on = false;
        else d.items.forEach((it) => { if (it.id === b.id) { it.on = b.on; it.status = { state: b.on ? 'on' : 'off' }; if (b.on) d.on = true; } });
      }
      return json(route, d);
    });
    await pg.route(/\/api\/nodes(\/discovery)?(\?|$)/, (route) => {
      const q = route.request();
      // (as the node answers: the switch at once, the announcement's state a few seconds later)
      if (q.method() === 'POST') { const on = q.postDataJSON().on; fake.nodes.discovery = { on: on, state: 'off', detail: '' }; return json(route, fake.nodes.discovery); }
      fake.nodesReads++;
      return json(route, Object.assign({}, fake.nodes, { nodes: fake.nodes.discovery.on ? fake.nodes.nodes : [] }));
    });
    await pg.route(/\/api\/fleet(\/[a-z/]+)?(\?|$)/, (route) => {
      const q = route.request(), f = fake.fleet, p = new URL(q.url()).pathname;
      if (fake.fleetGone) return bad(route, 'not available on this node', 404);
      if (q.method() === 'GET') return json(route, f);
      const b = q.postDataJSON();
      const name = (id) => (fake.nodes.nodes.filter((n) => n.id === id)[0] || { name: 'a node' }).name;
      if (p === '/api/fleet/accept') f.accept = b.on;
      else if (p === '/api/fleet/accepted/look') return json(route, { id: b.id, name: name(b.id), fingerprint: PRINT[b.id] });
      else if (p === '/api/fleet/accepted') {
        if (!same(b.typed, b.id)) return bad(route, 'the fingerprint typed does not match that node\'s key: read it from the node itself and type it again, nothing was changed');
        f.accepted.push({ id: b.id, name: name(b.id), carry: b.carry });
      } else if (p === '/api/fleet/accepted/remove') f.accepted = f.accepted.filter((n) => n.id !== b.id);
      else if (p === '/api/fleet/remove') {
        f.list.nodes = f.list.nodes.filter((n) => n.id !== b.id);
        f.accepted = f.accepted.filter((n) => n.id !== b.id);
        f.removed.push({ n: f.removed.length + 1, name: name(b.id), by: 'test owner', epoch: 1, from_peer: false });
        return json(route, Object.assign({}, f, { signed_out: 2 }));
      } else if (p === '/api/fleet/allow') {
        const x = f.removed.filter((r) => r.n === b.n)[0];
        if (!x) return bad(route, 'that node is not on the removed list', 404);
        if (!same(b.typed, N9)) return bad(route, 'the fingerprint typed does not match that node\'s key');
        f.removed = f.removed.filter((r) => r.n !== b.n);
      } else if (p === '/api/fleet/allow/by') f.removed = f.removed.filter((r) => r.by !== b.by);
      else if (p === '/api/fleet/list') { f.list = JSON.parse(b.list); return json(route, Object.assign({}, f, { list: f.list })); }
      else return bad(route, 'unknown');
      return json(route, f);
    });
  };

  const devices = [];
  const pages = [];
  try {
    const page = await ctx.newPage();
    pages.push(page);
    require('./routes').patchUnroute(page);
    watch(page, 'Owner');
    const sent = [];
    track(page, sent);
    const taken = () => sent.splice(0);
    await fakes(page);
    await page.goto(base + '/next.html#setup');
    await ready(page);

    // -- the rows: every Advanced row is a page here; none says Classic --
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#nxadvanced > .nx-row')).map((r) => [r.id, r.tagName, r.querySelector('.nx-chev').textContent]));
    assert.deepStrictEqual(rows.filter((r) => r[0] === 'nxset-mapping' || r[0] === 'nxset-others'), [['nxset-mapping', 'BUTTON', 'Open'], ['nxset-others', 'BUTTON', 'Open']]);
    assert.deepStrictEqual(rows.filter((r) => r[2] !== 'Open'), [], 'no Advanced row is marked Classic');

    // ================= Mapping and graphics =================
    await open(page, 'mapping');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-mapping .nx-cap')).map((c) => c.textContent)),
      ['Mapping', 'Saved mappings', 'Surfaces', 'Masks', 'Graphics']);
    const top = await page.evaluate(() => [document.getElementById('nxmpname').getBoundingClientRect().top, document.querySelector('#nxpg-mapping .nx-cap').getBoundingClientRect().top]);
    assert(top[0] < top[1], 'Save stands at the top');
    await until(async () => (await text(page, '#nxmpsets')).includes('Main stage') || await text(page, '#nxmpsets'), 'the saved mappings are read');
    await until(async () => (await text(page, '#nxmpgfx')).includes('DJ name') || await text(page, '#nxmpgfx'), 'the graphics are read');
    assert.strictEqual(await page.inputValue('#nxmpmaskpick'), 'mask-b.png', 'the mask menu holds only the PNGs that are not masks yet');
    // Save: an empty name is said, nothing sent; a new name saved; a name that is saved already asked first
    await page.click('#nxmpsave');
    await until(async () => (await text(page, '#nxmpmsg')) === 'Type a name for the mapping first.' || await text(page, '#nxmpmsg'), 'an empty name is said');
    assert.deepStrictEqual(taken(), []);
    await page.fill('#nxmpname', 'Encore');
    await page.press('#nxmpname', 'Enter');
    await says(page, 'Encore is saved.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'save', name: 'Encore' }]]);
    assert.strictEqual(await page.inputValue('#nxmpname'), '', 'the field is emptied');
    await page.fill('#nxmpname', 'Main stage');
    await asked(page, '#nxmpsave', 'mp-save', 'Replace Main stage?The saved mapping of that name becomes the mapping in use now.');
    await keepIt(page, 'mp-save');
    await says(page, 'Nothing was saved.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await asked(page, '#nxmpsave', 'mp-save');
    await yes(page, 'mp-save');
    await says(page, 'Main stage is saved.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'save', name: 'Main stage' }]]);
    // the mapping off is asked, and nothing moves while it is asked or after
    let box = await at(page, ROWS('mapping'));
    await asked(page, '#nxmpon button[data-v="false"]', 'mp-on', 'Turn the mapping off?The picture goes back to the whole screen at once, unbent.');
    assert.deepStrictEqual(await at(page, ROWS('mapping')), box, 'the question moves nothing');
    await yes(page, 'mp-on');
    await says(page, 'The mapping is off.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'on', on: false }]]);
    await until(async () => (await text(page, '#nxmpmap [data-key="mp-state"] i')).startsWith('Mapping is off') || await text(page, '#nxmpmap [data-key="mp-state"] i'), 'the state says it');
    assert.deepStrictEqual(await at(page, ROWS('mapping')), box, 'the mapping off moves nothing');
    await page.click('#nxmpon button[data-v="true"]');
    await says(page, 'The mapping is on.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'on', on: true }]], 'on is not asked');
    // the controllers' switch, the Owner's: moves nothing
    await page.click('#nxmpremote button[data-v="true"]');
    await says(page, 'A MIDI controller or OSC can now enter mapping mode.');
    assert.deepStrictEqual(taken(), [['/api/mapper/remote', { allow: true }]]);
    assert.deepStrictEqual(await at(page, ROWS('mapping')), box, 'a switch moves nothing');
    // the outlines on the display: asked, and turned off again when the page is left
    await asked(page, '#nxmpedit button[data-v="true"]', 'mp-edit');
    await yes(page, 'mp-edit');
    await says(page, 'The outlines are on the display.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'edit', on: true }]]);
    await page.click('#nxsetback');
    await until(async () => sent.length === 1 || sent, 'leaving the page turns the outlines off');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'edit', on: false }]]);
    await open(page, 'mapping');
    await until(async () => (await page.getAttribute('#nxmpedit button[data-v="false"]', 'aria-pressed')) === 'true' || 'on', 'the outlines are off');
    const outlinesOn = async () => {
      await until(async () => (await page.getAttribute('#nxmpedit button[data-v="false"]', 'aria-pressed')) === 'true' || 'on', 'the outlines are off first');
      await asked(page, '#nxmpedit button[data-v="true"]', 'mp-edit');
      await yes(page, 'mp-edit');
      // (the status line may still hold these words from the On before: the row is waited for, it changes with the answer)
      await until(async () => (await text(page, '[data-key="mp-edit"] i')) === 'On the display from here: turned off when this page is left' || await text(page, '[data-key="mp-edit"] i'), 'the outlines are on from here');
      assert.strictEqual(await status(page), 'The outlines are on the display.');
      assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'edit', on: true }]]);
    };
    // the browser tab hidden: off again
    await outlinesOn();
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await until(async () => sent.length === 1 || sent, 'a hidden tab turns the outlines off');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'edit', on: false }]]);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    // the Setup tab left: off again
    await outlinesOn();
    await page.click('#nxtab-play');
    await until(async () => sent.length === 1 || sent, 'leaving Setup turns the outlines off');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'edit', on: false }]]);
    await page.click('#nxtab-setup');
    await open(page, 'mapping');
    // a reload (the page goes): off again, sent with keepalive as it goes (the fake keeps what the node was told)
    await outlinesOn();
    await page.reload();
    await ready(page);
    await until(async () => fake.mp.edit.on === false || 'still on', 'a reload turns the outlines off');
    taken();
    await open(page, 'mapping');
    // outlines turned on elsewhere: shown as they are, said so, and left on when the page is left
    fake.mp.edit.on = true;
    await page.click('#nxsetback');
    await open(page, 'mapping');
    await until(async () => /^On the display, turned on elsewhere: left on when this page is left\. Off turns them off$/.test(await text(page, '[data-key="mp-edit"] i')) || await text(page, '[data-key="mp-edit"] i'), 'outlines from elsewhere are said');
    assert.notStrictEqual(await page.getAttribute('#nxmpedit button[data-v="false"]', 'aria-disabled'), 'true', 'Off is there for them');
    await page.click('#nxsetback');
    await pause(400);
    assert.deepStrictEqual(taken(), [], 'outlines turned on elsewhere are not turned off');
    fake.mp.edit.on = false;
    await open(page, 'mapping');
    // a saved mapping loaded and deleted after a question
    await until(async () => await page.$('#nxmpload-0') !== null || await text(page, '#nxmpsets'), 'the sets have Load');
    await asked(page, '#nxmpload-0', 'mp-set-Encore');
    assert.match(await text(page, '[data-key="mp-set-Encore"] .nx-q'), /^Load Encore\?It takes the place of the 2 surfaces in use now, on the wall at once\. Save them first to keep them\.$/);
    await yes(page, 'mp-set-Encore');
    await says(page, 'Encore is loaded.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'load', name: 'Encore' }]]);
    await asked(page, '#nxmpdel-0', 'mp-set-Encore', 'Delete the saved mapping Encore?The mapping in use stays as it is.');
    await yes(page, 'mp-set-Encore');
    await says(page, 'Encore is deleted.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'delete', name: 'Encore' }]]);
    // a surface hidden (asked while the mapping is on) and removed (asked)
    await asked(page, '#nxmpshow-1 button[data-v="false"]', 'mp-show-s2', 'Hide Dome?Its part of the picture goes dark on the wall at once.');
    await yes(page, 'mp-show-s2');
    await says(page, 'Dome is hidden.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'show', id: 's2', on: false }]]);
    assert.strictEqual(await text(page, '#nxmpsurf [data-key="mp-s-s2"] i'), 'Grid 3 x 2');
    await asked(page, '#nxmprm-1', 'mp-s-s2', 'Remove Dome?Its corners are lost.');
    await yes(page, 'mp-s-s2');
    await says(page, 'Dome is removed.');
    assert.deepStrictEqual(taken(), [['/api/mapper', { action: 'remove', id: 's2' }]]);
    // the masks: one added from the menu, one switched, the masks off asked, one removed asked
    await page.click('#nxmpmaskadd');
    await says(page, 'mask-b.png is added to the masks.');
    assert.deepStrictEqual(taken(), [['/api/overlay', { add: 'mask-b.png' }]]);
    await until(async () => await page.$('#nxmpmask-1') !== null || await text(page, '#nxmpmasks'), 'the mask is listed');
    box = await at(page, ROWS('mapping'));
    await page.click('#nxmpmask-1 button[data-v="false"]');
    await says(page, 'mask-b.png is off.');
    assert.deepStrictEqual(taken(), [['/api/overlay', { mask: 'mask-b.png', mask_on: false }]]);
    assert.deepStrictEqual(await at(page, ROWS('mapping')), box, 'a mask off moves nothing');
    await asked(page, '#nxmpmask-0 button[data-v="false"]', 'mp-mo-mask-a.png', 'Turn mask-a.png off?It is the only mask shown: light falls again, at once, where it kept it off.');
    await keepIt(page, 'mp-mo-mask-a.png');
    await says(page, 'The masks are as they were.');
    assert.deepStrictEqual(taken(), [], 'Keep sent nothing');
    await asked(page, '#nxmpovon button[data-v="false"]', 'mp-ov', 'Turn the masks off?Light falls again, at once, where the masks kept it off.');
    await yes(page, 'mp-ov');
    await says(page, 'The masks are off.');
    assert.deepStrictEqual(taken(), [['/api/overlay', { on: false }]]);
    assert.deepStrictEqual(await at(page, ROWS('mapping')), box, 'the masks off moves nothing');
    await asked(page, '#nxmpmrm-0', 'mp-m-mask-a.png', 'Take mask-a.png out of the masks?The picture stays in the Library.');
    await yes(page, 'mp-m-mask-a.png');
    await says(page, 'mask-a.png is out of the masks.');
    assert.deepStrictEqual(taken(), [['/api/overlay', { remove: 'mask-a.png' }]]);
    // the graphics: Hide all at once (no question), one shown, the Owner's switch for OSC
    await page.click('#nxmpgfxhide');
    await says(page, 'Every graphic is hidden.');
    assert.deepStrictEqual(taken(), [['/api/graphics', { all: false }]]);
    assert.strictEqual(await page.locator('.nx-ask:visible').count(), 0, 'Hide all is never asked');
    await page.click('#nxmpgfx-2 button[data-v="true"]');
    await says(page, 'Club logo is shown.');
    assert.deepStrictEqual(taken(), [['/api/graphics', { id: 'g2', on: true }]]);
    await page.click('#nxmpgfxremote button[data-v="true"]');
    await says(page, 'OSC can now put a line of text on the screen.');
    assert.deepStrictEqual(taken(), [['/api/graphics/remote', { allow: true }]]);
    // mapping off on the node: the mapping's rows are greyed and say why; the masks and graphics still work
    fake.mod = false;
    await page.reload();
    await ready(page);
    await open(page, 'mapping');
    await greyed(page, '#nxmpon button[data-v="false"]', 'the mapping is greyed with the module off');
    await page.click('#nxmpon button[data-v="false"]', { force: true });
    await says(page, 'Projection mapping is off on this node. The owner switches it on under Setup.');
    await greyed(page, '#nxmpsave', 'Save is greyed with the module off');
    assert.strictEqual(await page.isDisabled('#nxmpname'), true);
    assert.deepStrictEqual(taken(), [], 'nothing refused was sent');
    await page.click('#nxmpmask-0 button[data-v="true"]');
    await says(page, 'mask-b.png is on.');
    assert.deepStrictEqual(taken(), [['/api/overlay', { mask: 'mask-b.png', mask_on: true }]], 'the masks work with mapping off');
    fake.mod = true;

    // ================= Other nodes =================
    fake.nodesReads = 0;
    await open(page, 'others');
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxpg-others .nx-cap')).map((c) => c.textContent)),
      ['Add a node', 'This node', 'Looking for other nodes', 'Trusted nodes', 'Removed from this cluster']);
    await until(async () => (await text(page, '#nxottrusted')).includes('node-03') || await text(page, '#nxottrusted'), 'the trust is read');
    await until(async () => fake.nodesReads === 1 || fake.nodesReads, 'the nodes are read once on opening');
    assert.strictEqual(await text(page, '#nxotself [data-key="ot-self"] i'), PRINT[SELF], 'this node\'s fingerprint, whole');
    // the menu holds the nodes not trusted yet that answer over a secure connection
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxotpick option')).map((x) => [x.value, x.textContent])),
      [['', 'Choose a node'], [N4, 'node-04 (192.168.0.44)'], [N5, 'node-05 (192.168.0.45)']]);
    // each notice of the node a row, read whole
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxotself [data-key^="ot-note-"] b')).map((b) => b.textContent)), ['Notice 1', 'Notice 2']);
    assert.match(await text(page, '[data-key="ot-note-1"] i'), /^The fleet list held here was signed by a root this node does not know, so it is not used\.$/);
    assert.strictEqual(await page.isDisabled('#nxotask'), true, 'Ask waits for a node');
    box = await at(page, ROWS('others'));
    await page.selectOption('#nxotpick', N4);
    await page.click('#nxotask');
    await until(async () => (await text(page, '#nxotadd [data-key="ot-print"] i')) === PRINT[N4] || await text(page, '#nxotadd [data-key="ot-print"] i'), 'its fingerprint is shown');
    assert.deepStrictEqual(taken(), [['/api/fleet/accepted/look', { id: N4 }]]);
    assert.strictEqual(await page.inputValue('#nxotprint'), '', 'the fingerprint is never filled in: it is typed as read on the other node');
    assert.strictEqual(await page.isDisabled('#nxottrustgo'), true, 'Trust waits for what someone from it gets');
    await page.selectOption('#nxotcarry', 'live');
    await page.click('#nxottrustgo');
    await until(async () => (await text(page, '#nxotmsg')) === 'Type the fingerprint node-04\'s own panel shows first.' || await text(page, '#nxotmsg'), 'an empty fingerprint is said');
    assert.deepStrictEqual(taken(), []);
    assert.deepStrictEqual(await at(page, ROWS('others')), box, 'asking a node moves nothing');
    // left and opened again: what was asked and typed is forgotten
    await page.fill('#nxotprint', '4444');
    await page.click('#nxsetback');
    await open(page, 'others');
    assert.strictEqual(await page.inputValue('#nxotprint'), '', 'the typed fingerprint is forgotten');
    assert.strictEqual(await text(page, '#nxotadd [data-key="ot-print"] i'), ' ', 'the asked fingerprint is forgotten');
    assert.strictEqual(await page.inputValue('#nxotpick'), '');
    taken();
    await page.selectOption('#nxotpick', N4);
    await page.click('#nxotask');
    await until(async () => (await text(page, '#nxotadd [data-key="ot-print"] i')) === PRINT[N4] || 'not asked', 'asked again');
    // a fingerprint that is not that node's: the node refuses it, in its words, and nothing is trusted
    await page.fill('#nxotprint', PRINT[N5]);
    await page.selectOption('#nxotcarry', 'live');
    await page.click('#nxottrustgo');
    await until(async () => /^The fingerprint typed does not match that node's key/.test(await text(page, '#nxotmsg')) || await text(page, '#nxotmsg'), 'a wrong fingerprint is refused');
    assert.deepStrictEqual(taken(), [['/api/fleet/accepted/look', { id: N4 }], ['/api/fleet/accepted', { id: N4, carry: 'live', typed: PRINT[N5] }]]);
    assert.strictEqual(fake.fleet.accepted.some((n) => n.id === N4), false);
    // another node picked between Ask and Trust: what was asked, typed and chosen is forgotten
    await page.selectOption('#nxotpick', N5);
    assert.deepStrictEqual([await page.inputValue('#nxotprint'), await text(page, '#nxotadd [data-key="ot-print"] i'), await page.inputValue('#nxotcarry'), await page.isDisabled('#nxottrustgo')],
      ['', '\u00a0', '', true], 'a pick changed clears the fingerprint asked and typed and the choice');
    await page.selectOption('#nxotpick', N4);
    await page.click('#nxotask');
    await until(async () => (await text(page, '#nxotadd [data-key="ot-print"] i')) === PRINT[N4] || 'not asked', 'asked once more');
    taken();
    await page.fill('#nxotprint', PRINT[N4]);
    await page.selectOption('#nxotcarry', 'live');
    const reads = fake.nodesReads;
    await page.click('#nxottrustgo');
    await says(page, 'node-04 is trusted here now.');
    assert.deepStrictEqual(taken(), [['/api/fleet/accepted', { id: N4, carry: 'live', typed: PRINT[N4] }]]);
    await until(async () => fake.nodesReads === reads + 1 || fake.nodesReads, 'the nodes are read again after a change of trust');
    assert.strictEqual(await page.inputValue('#nxotprint'), '', 'the field is emptied');
    // accepting devices: off asked; a press that changes no trust does not read the network
    const before = fake.nodesReads;
    await asked(page, '#nxotaccept button[data-v="false"]', 'ot-accept', 'Stop accepting devices from other nodes?Every device that came here from another node is signed out now.');
    await yes(page, 'ot-accept');
    await says(page, 'This node no longer accepts devices from other nodes.');
    assert.deepStrictEqual(taken(), [['/api/fleet/accept', { on: false }]]);
    await pause(500);
    assert.strictEqual(fake.nodesReads, before, 'the network is not asked after every press');
    // looking: off asked, Keep sends nothing; Look again reads the network
    await asked(page, '#nxotdisc button[data-v="false"]', 'ot-look', 'Stop looking for other nodes?This node also stops telling other nodes it is here.');
    await keepIt(page, 'ot-look');
    await says(page, 'Nothing was changed.');
    assert.deepStrictEqual(taken(), []);
    await page.click('#nxotagain');
    await until(async () => fake.nodesReads === before + 1 || fake.nodesReads, 'Look again reads the network');
    // Stop trusting and Remove from this cluster, each asked
    await until(async () => await page.$('[data-key="ot-n-' + N3 + '"] button') !== null || 'not drawn', 'node-03 is listed');
    const stop = await page.evaluate((k) => document.querySelector('[data-key="' + k + '"] button').id, 'ot-n-' + N3);
    await asked(page, '#' + stop, 'ot-n-' + N3, 'Stop trusting node-03 here?Devices that came here from it are signed out here. Other nodes are not told.');
    await yes(page, 'ot-n-' + N3);
    await says(page, 'node-03 is no longer trusted here.');
    assert.deepStrictEqual(taken(), [['/api/fleet/accepted/remove', { id: N3 }]]);
    const rm = await page.evaluate((k) => document.querySelector('[data-key="' + k + '"] .nx-danger').id, 'ot-n-' + N2);
    await asked(page, '#' + rm, 'ot-n-' + N2, 'Remove node-02 from this cluster?Every node in this cluster refuses it, and every device it carried is signed out everywhere.');
    await yes(page, 'ot-n-' + N2);
    await says(page, 'node-02 was removed from this cluster. 2 devices it carried were signed out here.');
    assert.deepStrictEqual(taken(), [['/api/fleet/remove', { id: N2 }]]);
    // Allow again: the removal from a menu, its fingerprint typed back
    await page.selectOption('#nxotallowpick', '1');
    await page.fill('#nxotallowprint', PRINT[N4]);
    await page.click('#nxotallowgo');
    await until(async () => /^The fingerprint typed does not match that node's key/.test(await text(page, '#nxotmsg')) || await text(page, '#nxotmsg'), 'a wrong fingerprint is refused for Allow again');
    assert.deepStrictEqual(taken(), [['/api/fleet/allow', { n: 1, epoch: 2, typed: PRINT[N4] }]]);
    assert.strictEqual(fake.fleet.removed.some((r) => r.n === 1), true, 'nothing was allowed again');
    await page.fill('#nxotallowprint', PRINT[N9]);
    await page.click('#nxotallowgo');
    await says(page, 'node-09 is allowed again here. It opens this node again once it is on the fleet list or accepted again.');
    assert.deepStrictEqual(taken(), [['/api/fleet/allow', { n: 1, epoch: 2, typed: PRINT[N9] }]]);
    // a fleet list: its two files together, asked as it replaces the one held
    const list = JSON.stringify({ name: 'Leyline', serial: 4, issued: '2026-12-22', nodes: [{ id: SELF, name: 'node-01', carry: 'full' }] });
    await page.setInputFiles('#nxotfile', [{ name: 'fleet.json', mimeType: 'application/json', buffer: Buffer.from(list) }, { name: 'fleet.sig', mimeType: 'text/plain', buffer: Buffer.from('c2ln') }]);
    await until(async () => await page.$('[data-keep="ot-list"]') !== null || 'no question', 'a newer list is asked');
    assert.strictEqual(await text(page, '[data-key="ot-list"] .nx-q'), 'Load fleet.json?It says it is "Leyline", serial 4, signed 2026-12-22, naming 1 node. The node checks its signature first. '
      + 'It takes the place of "Leyline", serial 3: a node on that one and not on this one is no longer trusted here.');
    await yes(page, 'ot-list');
    await says(page, 'The fleet list "Leyline", serial 4, is loaded.');
    assert.deepStrictEqual(taken(), [['/api/fleet/list', { list: list, sig: 'c2ln' }]]);
    await page.setInputFiles('#nxotfile', [{ name: 'fleet.json', mimeType: 'application/json', buffer: Buffer.from(list) }]);
    await until(async () => (await text(page, '#nxotmsg')) === 'Choose the two files together: fleet.json and fleet.sig.' || await text(page, '#nxotmsg'), 'one file is said');
    assert.deepStrictEqual(taken(), []);
    // Allow again everything a node removed: asked
    fake.fleet.removed = [{ n: 5, name: 'node-07', by: 'node-02', epoch: 1, from_peer: true }];
    await page.click('#nxsetback');
    await open(page, 'others');
    await until(async () => await page.$('#nxotallowby-0') !== null || await text(page, '#nxotremoved'), 'the removals of a node are listed');
    await asked(page, '#nxotallowby-0', 'ot-by-node-02', 'Allow again everything node-02 removed?Each node it removed may open this node again once it is trusted here.');
    await yes(page, 'ot-by-node-02');
    await says(page, 'Everything node-02 removed is allowed again here.');
    assert.deepStrictEqual(taken(), [['/api/fleet/allow/by', { by: 'node-02' }]]);
    // a node with no hand-overs: the page says so, and nothing is offered
    fake.fleetGone = true;
    await page.click('#nxsetback');
    await open(page, 'others');
    await until(async () => (await text(page, '#nxotmsg')) === 'Nodes that open each other are not on this node.' || await text(page, '#nxotmsg'), 'no hand-overs is said');
    assert.strictEqual(await page.isDisabled('#nxotpick'), true);
    fake.fleetGone = false;
    resetFakes();

    // -- every width: menus show their value, no name or button is cut, controls are a finger's size --
    await page.reload();
    await ready(page);
    for (const [w, h] of [[320, 640], [390, 844], [600, 800], [820, 1180], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['mapping', 'others']) {
        await open(page, p);
        await pause(600);
        if (p === 'others') {
          await page.selectOption('#nxotpick', N4);
          await page.click('#nxotask');
          await until(async () => (await text(page, '#nxotadd [data-key="ot-print"] i')) === PRINT[N4] || 'not asked', 'asked at ' + w);
        }
        if (w < 480) assert.deepStrictEqual(await page.evaluate(narrowMenus, '#nxpg-' + p + ' select'), [], p + ': each menu shows its value at ' + w + ' px');
        if (p === 'others' && w < 480) {
          const parts = '[data-key="ot-print"] i, [data-key="ot-self"] i, #nxotself [data-key^="ot-note-"] i, #nxottrusted .nx-row b, #nxotremoved .nx-row b';
          assert.deepStrictEqual(await page.evaluate(clipped, parts), [], 'fingerprints, notices and names are whole at ' + w + ' px');
          assert.strictEqual(await text(page, '[data-key="ot-print"] i'), PRINT[N4]);
        }
        if (p === 'mapping' && w < 480) assert.deepStrictEqual(await page.evaluate(clipped, '#nxmpsets .nx-row b'), [], 'saved mappings are whole at ' + w + ' px');
        const sel = '#nxpg-' + p + ' .nx-row .nx-n b, #nxpg-' + p + ' .nx-btn, #nxpg-' + p + ' .nx-seg button, #nxpg-' + p + ' select';
        assert.deepStrictEqual(await page.evaluate(cutOrOut, sel), [], p + ' at ' + w + ' px');
        assert.deepStrictEqual(await page.evaluate(small, '#nxpg-' + p + ' .nx-btn, #nxpg-' + p + ' .nx-seg, #nxpg-' + p + ' select, #nxpg-' + p + ' input[type="text"]'), [], p + ': every control a finger\'s size at ' + w + ' px');
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    taken();

    // -- remote support as the Owner (the node's answer faked): Other nodes is not opened; Mapping and graphics is --
    {
      const rp = await ctx.newPage(), rsent = [];
      pages.push(rp);
      require('./routes').patchUnroute(rp);
      watch(rp, 'remote Owner');
      track(rp, rsent);
      await fakes(rp);
      await rp.route(/\/api\/status(\?|$)/, async (route) => {
        const d = await (await route.fetch()).json();
        if (d.device) d.device.remote = true;
        return json(route, d);
      });
      await rp.goto(base + '/next.html#setup');
      await ready(rp);
      await greyed(rp, '#nxset-others', 'Other nodes is greyed through remote support');
      await rp.click('#nxset-others', { force: true });
      await says(rp, 'Not through remote support.');
      assert.strictEqual(await rp.isVisible('#nxpg-others'), false, 'Other nodes did not open');
      await open(rp, 'mapping');
      assert.deepStrictEqual(rsent, [], 'nothing was sent');
      await rp.close();
    }

    // -- an Operator: the mapping, the masks and the graphics; the Owner's switches greyed; Other nodes the Owner's --
    {
      const invite = await post('/api/devices/invite', { name: 'advanced 3 operator', role: 'live' });
      assert.strictEqual(invite.status, 200);
      devices.push(invite.data.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await c.addCookies([{ name: 'mctl_token', value: invite.data.token, url: base }]);
        const pg = await c.newPage(), os = [];
        require('./routes').patchUnroute(pg);
        watch(pg, 'Operator');
        track(pg, os);
        await fakes(pg);
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await open(pg, 'mapping');
        assert.strictEqual(await pg.textContent('#nxpgrole'), 'Operator: the mapping, masks and graphics. The owner lets controllers in.');
        await until(async () => await pg.$('#nxmpremote') !== null || 'not read', 'the mapping is read');
        await greyed(pg, '#nxmpremote button[data-v="true"]', 'the controllers\' switch is the Owner\'s');
        await pg.click('#nxmpremote button[data-v="true"]', { force: true });
        await says(pg, 'The owner switches it.');
        await greyed(pg, '#nxmpgfxremote button[data-v="true"]', 'OSC text is the Owner\'s');
        await pg.click('#nxmpgfxremote button[data-v="true"]', { force: true });
        await says(pg, 'The owner switches it.');
        assert.deepStrictEqual(os.splice(0), [], 'no refused control sent anything');
        await pg.click('#nxmpgfx-2 button[data-v="true"]');
        await says(pg, 'Club logo is shown.');
        assert.deepStrictEqual(os.splice(0), [['/api/graphics', { id: 'g2', on: true }]], 'an Operator shows a graphic');
        await pg.click('#nxsetback');
        await greyed(pg, '#nxset-others', 'Other nodes is the Owner\'s');
        await pg.click('#nxset-others', { force: true });
        await says(pg, 'The owner adds other nodes.');
        assert.strictEqual(await pg.isVisible('#nxpg-others'), false, 'Other nodes did not open');
        // remote support as an Operator (the node's answer faked): Mapping and graphics does not open
        await pg.route(/\/api\/status(\?|$)/, async (route) => {
          const d = await (await route.fetch()).json();
          if (d.device) d.device.remote = true;
          d.reach = 'presenter';
          return json(route, d);
        });
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        await greyed(pg, '#nxset-mapping', 'Mapping and graphics is greyed');
        await pg.click('#nxset-mapping', { force: true });
        await says(pg, 'Not through remote support as an Operator.');
        assert.strictEqual(await pg.isVisible('#nxpg-mapping'), false, 'Mapping and graphics did not open');
        await pg.unroute(/\/api\/status(\?|$)/);
      } finally { await c.close().catch(() => {}); }
    }

    // -- a Guest: both rows stay in place, greyed, and say who sets them --
    {
      const invite = await post('/api/devices/invite', { name: 'advanced 3 guest', role: 'view' });
      assert.strictEqual(invite.status, 200);
      devices.push(invite.data.device.id);
      const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        await c.addCookies([{ name: 'mctl_token', value: invite.data.token, url: base }]);
        const pg = await c.newPage();
        require('./routes').patchUnroute(pg);
        watch(pg, 'Guest');
        await pg.goto(base + '/next.html#setup');
        await ready(pg);
        const said = { mapping: 'Ask an operator: mapping and graphics are set by staff.', others: 'The owner adds other nodes.' };
        for (const p of ['mapping', 'others']) {
          await greyed(pg, '#nxset-' + p, p + ' is greyed');
          await pg.click('#nxset-' + p, { force: true });
          await says(pg, said[p]);
          assert.strictEqual(await pg.isVisible('#nxpg-' + p), false, p + ' did not open');
        }
      } finally { await c.close().catch(() => {}); }
    }

    // (the browser prints a line for each refusal the node sends: exactly those this check asks for, a wrong fingerprint
    // for Trust and for Allow again, and a node with no hand-overs; nothing else)
    const REFUSED = /^Owner: Failed to load resource: the server responded with a status of (\d+) /;
    assert.deepStrictEqual(problems.filter((t) => REFUSED.test(t)).map((t) => REFUSED.exec(t)[1]), ['400', '400', '404'], 'the refusals asked for, and only those');
    assert.deepStrictEqual(problems.filter((t) => !REFUSED.test(t)), [], 'no console errors');
  } finally {
    // put back what was changed (every route of these pages was faked: only the devices made here are real)
    const quiet = (p) => p.catch(() => {});
    for (const pg of pages) await quiet(pg.close());
    for (const id of devices) await quiet(post('/api/devices/revoke', { id }));
    await ctx.close().catch(() => {});
  }
}

module.exports = { check };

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
      const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'setup advanced 3 test' }, headers: HEADERS });
      assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
      const cookies = await jar.cookies();
      await jar.close();
      await check({ browser, base, cookies, ports: info.projector_ports, midi: info.midi_dir });
      console.log('new panel Setup, Mapping and graphics, Other nodes: OK');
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
