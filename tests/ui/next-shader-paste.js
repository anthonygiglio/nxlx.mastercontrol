// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
'use strict';
// The new panel's Paste code (D183, D184): Library > Shaders, against the node's real paste. The button is there for an
// Owner and an Operator, under Shaders only, and never for a Guest; the form opens over the whole panel from the top and
// moves nothing of the Library; the request sent; a refusal stands at the field it names (Source, Credit, the code, the
// name) with everything typed kept; a name in use offers Replace in the form, sent with replace true; an added shader
// closes the form and says the node's notes; the Non-commercial mark, and the licence and the address in the opened
// item (an address that is not http or https is text, never a link); an answer of the node's own trouble stays in the
// form, as does a lost connection or a node that never answers; one request for a double tap, and nothing closes the form
// while it is out; no field moves for any refusal. 390 x 844, 390 x 560, 820 x 1180 and 1440 x 900. The only shaders it deletes are its own (nxsp-*.fs).
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const NAME = 'nxsp-toy', FILE = NAME + '.fs', PLAIN = 'nxsp-isf';
const PAGE = 'https://www.shadertoy.com/view/nxspec';
const TOY = 'void mainImage( out vec4 fragColor, in vec2 fragCoord )\n{\n    vec2 uv = fragCoord / iResolution.xy;\n' +
  '    float random = 0.5 + 0.5 * sin(iTime);\n    fragColor = vec4(uv, random, 1.0);\n}\n';
const CHANNEL = TOY.replace('0.5 + 0.5 * sin(iTime)', 'texture(iChannel0, uv).x');
const ISF = '/*{"DESCRIPTION": "x", "INPUTS": [{"NAME": "zoom", "TYPE": "float", "DEFAULT": 1.0}]}*/\n' +
  'void main() { gl_FragColor = vec4(vec3(zoom * isf_FragNormCoord.x), 1.0); }\n';

const UNSURE = 'No answer from the node. It may have added the shader: check the list.';

/* eslint-disable no-undef */
function tooWide() {
  const out = [], w = window.innerWidth;
  if (document.documentElement.scrollWidth > w) out.push('the page is ' + document.documentElement.scrollWidth + ' wide');
  document.querySelectorAll('#nx *').forEach((e) => {
    const r = e.getBoundingClientRect();
    if (r.width && r.height && (r.right > w + 0.5 || r.left < -0.5)) out.push((e.id || e.className || e.tagName) + ' ' + Math.round(r.left) + ' to ' + Math.round(r.right));
  });
  const s = document.querySelector('#nxsppaste .nx-scroll');
  if (s.scrollWidth > s.clientWidth) out.push('the form scrolls sideways');
  return out;
}
// every control of the form: at least 44 px tall and wide, its words not cut
function small() {
  return Array.from(document.querySelectorAll('#nxsppaste button, #nxsppaste input, #nxsppaste select, #nxsppaste textarea, #nxlibacts button'))
    .filter((e) => e.getClientRects().length > 0)
    .filter((e) => { const r = e.getBoundingClientRect(); return r.height < 43.5 || r.width < 43.5 || (e.tagName === 'BUTTON' && (e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight)); })
    .map((e) => e.id);
}
// where the Library's parts and rows are, but the row of `mine`
function places(mine) {
  const b = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  return ['nxstore', 'nxlibkinds', 'nxlibadd', 'nxlibpaste', 'nxlibrefresh', 'nxlibmsg'].map((id) => [id, b(document.getElementById(id))])
    .concat([['list', b(document.getElementById('nxliblist')).slice(0, 3)]])
    .concat(mine ? [] : Array.from(document.querySelectorAll('#nxliblist .nx-row')).slice(0, 20).map((e) => [e.getAttribute('data-key'), b(e)]));
}
// where each part of the form is in its own scrolled content: [id, top, left, width, height]
function parts() {
  const s = document.querySelector('#nxsppaste .nx-scroll');
  return ['nxsphead', 'nxspcancel', 'nxspadd', 'nxspnamem', 'nxspcode', 'nxspcodem', 'nxspsource', 'nxspsourcem', 'nxspcredit', 'nxspcreditm', 'nxsplicence', 'nxsplicencem'].map((id) => {
    const e = document.getElementById(id), r = e.getBoundingClientRect();
    return [id, Math.round(r.top + (s.contains(e) ? s.scrollTop : 0)), Math.round(r.left), Math.round(r.width), Math.round(r.height)];
  });
}
function form() {
  const v = (id) => document.getElementById(id).value, t = (id) => document.getElementById(id).textContent, e = (id) => document.getElementById(id);
  const vis = (id) => e(id).getClientRects().length > 0;
  return { open: vis('nxsppaste'), values: ['nxspname', 'nxspcode', 'nxspsource', 'nxspcredit', 'nxsplicence'].map(v),
    lines: ['name', 'code', 'source', 'credit', 'licence'].filter((f) => e('nxsp' + f + 'm').classList.contains('nx-err')).map((f) => [f, t('nxsp' + f + 'm')]),
    invalid: ['name', 'code', 'source', 'credit', 'licence'].filter((f) => e('nxsp' + f).getAttribute('aria-invalid') === 'true'),
    asking: vis('nxspask'), what: t('nxspaskwhat'), msg: t('nxspmsg'), add: !e('nxspadd').disabled, focus: document.activeElement && document.activeElement.id };
}
/* eslint-enable no-undef */

async function check(o) {
  const { browser, base, cookies } = o;
  const owner = await browser.newContext();
  await owner.addCookies(cookies);
  const post = (path, body) => owner.request.post(base + path, { data: body, headers: HEADERS });
  const get = (path) => owner.request.get(base + path).then((r) => r.json());
  const mine = async () => ((await get('/api/shaders')).shaders || []).filter((x) => /^nxsp-/.test(x.id));
  const tidy = async () => { for (const x of await mine()) await post('/api/shaders', { action: 'delete', id: x.id }); };
  const wasOn = (await get('/api/modules')).modules.some((m) => m.id === 'shaders' && m.enabled);
  const wasLocked = (await get('/api/status')).guest_controls.locked === true;
  const invited = [];
  const open = async (ctx, problems, width, height) => {
    const page = await ctx.newPage();
    if (width) await page.setViewportSize({ width, height });
    require('./routes').patchUnroute(page);
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('dialog', (d) => { problems.push('a dialog of the browser: ' + d.message()); d.dismiss(); });
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|409|422|507)|ERR_(FAILED|ABORTED)/.test(m.text())) problems.push(m.text()); });
    await page.goto(base + '/next.html#library');
    await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxliblist .nx-row').length > 0, null, { timeout: 10000 });
    return page;
  };
  const shaders = async (page) => {
    await page.click('#nxlibkinds button[data-k="shaders"]');
    await page.waitForFunction(() => document.querySelectorAll('#nxliblist .nx-row[data-key^="shaders:"]').length > 0, null, { timeout: 10000 });
  };
  try {
    if (!wasOn) assert.strictEqual((await post('/api/modules/shaders', { enabled: true })).status(), 200, 'shaders on');
    if (wasLocked) await post('/api/guests', { locked: false });
    await tidy();

    for (const [width, height] of [[390, 844], [390, 560], [820, 1180], [1440, 900]]) {
      const at = (t) => t + ' (' + width + ' x ' + height + ')';
      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addCookies(cookies);
      const problems = [], sent = [];
      const page = await open(ctx, problems);
      page.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname === '/api/shaders') sent.push(q.postDataJSON()); });
      const until = async (want, what) => {
        const end = Date.now() + 10000;
        for (;;) {
          const f = await page.evaluate(form);
          if (want(f)) return f;
          if (Date.now() > end) throw new Error(at(what) + ': ' + JSON.stringify(f));
          await pause(60);
        }
      };
      const shot = (n) => (process.env.NXSP_SHOTS ? page.screenshot({ path: process.env.NXSP_SHOTS + '/' + n + '-' + width + 'x' + height + '.png' }) : null);
      const begin = async () => {
        await page.click('#nxlibpaste');
        await page.waitForFunction(() => !document.getElementById('nxsppaste').hidden && !document.getElementById('nxsppaste').classList.contains('nx-guard'), null, { timeout: 5000 });
      };

      // -- under Shaders only, and Refresh stays where it is --
      assert.strictEqual(await page.isVisible('#nxlibpaste'), false, at('no Paste code under Clips'));
      const refresh = await page.evaluate(places, true);
      await shaders(page);
      assert.strictEqual(await page.isVisible('#nxlibpaste'), true, at('an Owner has Paste code'));
      const before = await page.evaluate(places);
      const part = (list, id) => list.filter((x) => x[0] === id)[0];
      ['nxstore', 'nxlibkinds', 'nxlibrefresh', 'nxlibmsg', 'list'].forEach((id) => assert.deepStrictEqual(part(before, id), part(refresh, id), at(id + ' does not move for the kind')));
      await shot('library');

      // -- the form opens over the whole panel, from the top; nothing of the Library moves --
      await begin();
      assert.deepStrictEqual(await page.evaluate(() => { const s = document.getElementById('nxsppaste').getBoundingClientRect(), p = document.getElementById('nx').getBoundingClientRect(); return [s.top - p.top, s.left - p.left, s.width - p.width, s.height - p.height].map(Math.round); }), [0, 0, 0, 0], at('the form fills the panel'));
      assert.deepStrictEqual(await page.evaluate(places), before, at('nothing moved for the form'));
      assert.deepStrictEqual(await page.evaluate(tooWide), [], at('nothing is wider than the window'));
      assert.deepStrictEqual(await page.evaluate(small), [], at('every control is at least 44 px and none is cut'));
      assert.deepStrictEqual((await page.evaluate(form)).values, ['', '', '', '', 'none'], at('an empty form'));
      assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#nxsplicence option')).map((x) => x.value)), ['mit', 'cc0', 'cc-by', 'cc-by-nc-sa', 'other', 'none']);
      await shot('form');
      const still = await page.evaluate(parts);
      const stays = async (what) => assert.deepStrictEqual(await page.evaluate(parts), still, at(what + ' moves nothing in the form'));

      // -- nothing typed: the node says what is missing, at the Name --
      await page.click('#nxspadd');
      let f = await until((x) => x.lines.length === 1 && x.add, 'the Name is asked for');
      assert(/^Name is missing/.test(f.lines[0][1]) && f.lines[0][0] === 'name' && f.focus === 'nxspname', at(JSON.stringify(f)));
      await stays('the refusal of the Name');

      // -- Shadertoy code with no Source, then no Credit: at the field, everything typed kept --
      sent.length = 0;
      await page.fill('#nxspname', NAME);
      await page.fill('#nxspcode', TOY);
      await page.click('#nxspadd');
      f = await until((x) => x.lines.length === 1 && x.add, 'the missing Source');
      assert.deepStrictEqual([f.lines[0][0], f.invalid, f.focus, f.open], ['source', ['source'], 'nxspsource', true], at('the refusal is at Source'));
      assert(/^Source is missing: /.test(f.lines[0][1]), f.lines[0][1]);
      assert.deepStrictEqual(f.values, [NAME, TOY, '', '', 'none'], at('what was typed is kept'));
      assert.deepStrictEqual(sent, [{ action: 'paste', name: NAME, code: TOY, licence: 'none' }], at('the request of a paste'));
      assert.deepStrictEqual(await page.evaluate(tooWide), [], at('nor with a refusal'));
      await stays('the refusal of Source');
      await shot('refused');
      await page.fill('#nxspsource', PAGE);
      assert.deepStrictEqual((await page.evaluate(form)).lines, [], at('typing at the field takes its refusal away'));
      await page.click('#nxspadd');
      f = await until((x) => x.lines.length === 1 && x.add, 'the missing Credit');
      assert.deepStrictEqual([f.lines[0][0], f.focus], ['credit', 'nxspcredit'], at('then at Credit'));
      await stays('the refusal of Credit');
      await page.fill('#nxspcredit', 'A. Author');

      // -- code the node cannot take (422): the reason under the code, the form open --
      await page.fill('#nxspcode', CHANNEL);
      await page.click('#nxspadd');
      f = await until((x) => x.lines.length === 1 && x.add, 'the refusal of the code');
      assert(f.lines[0][0] === 'code' && /^It reads iChannel0 .*not supported yet/.test(f.lines[0][1]), at(JSON.stringify(f.lines)));
      assert.deepStrictEqual(f.values, [NAME, CHANNEL, PAGE, 'A. Author', 'none'], at('the text is kept'));
      await stays('the refusal of the code');
      assert.strictEqual((await mine()).length, 0, 'nothing is stored');

      // -- a bundled shader's name: at the Name, as it was typed --
      await page.fill('#nxspcode', ISF);
      for (const typed of ['nxlx-aurora', 'nxlx-aurora.fs']) {
        await page.fill('#nxspname', typed);
        await page.click('#nxspadd');
        f = await until((x) => x.lines.length === 1 && x.add, 'the bundled name');
        assert.deepStrictEqual([f.lines[0], f.asking, f.focus], [['name', typed + ' is the name of a bundled shader; choose another name.'], false, 'nxspname'], at('the refusal of a bundled name'));
        await stays('the refusal of a bundled name');
      }
      // words longer than the room (a long reason of the node's) are laid over the gap, and move nothing either
      await page.route('**/api/shaders', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'it holds ' + 'a long reason, '.repeat(16) }) }) : r.fallback()));
      await page.click('#nxspadd');
      await until((x) => x.lines.length === 1 && x.lines[0][0] === 'code' && x.add, 'a long refusal');
      await stays('a long refusal');
      await page.unroute('**/api/shaders');
      await page.fill('#nxspname', NAME);
      await page.fill('#nxspcode', CHANNEL);

      // -- trouble that is no field's: said at the top of the form --
      await page.route('**/api/shaders', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 507, contentType: 'application/json', body: '{"error": "the disk is full"}' }) : r.fallback()));
      await page.click('#nxspadd');
      f = await until((x) => x.msg === 'The disk is full.' && x.add, 'the trouble of the node');
      assert(f.open && f.lines.length === 0 && f.values[1] === CHANNEL, at('the form stays, with the text'));
      await page.unroute('**/api/shaders');

      // -- the connection lost: said, and the form stays with its text --
      await page.route('**/api/shaders', (r) => (r.request().method() === 'POST' ? r.abort() : r.fallback()));
      await page.click('#nxspadd');
      f = await until((x) => x.msg === UNSURE && x.add, 'the lost connection');
      assert.deepStrictEqual([f.open, f.lines, f.values], [true, [], [NAME, CHANNEL, PAGE, 'A. Author', 'none']], at('the form stays, with everything typed'));
      await page.unroute('**/api/shaders');

      // -- taken: the form closes, the list has it, the line says the notes, nothing above the list moves --
      // (held on its way: a second tap sends nothing, Escape and the back key close nothing, Add keeps its width)
      sent.length = 0;
      await page.fill('#nxspcode', TOY);
      let go = null;
      const held = new Promise((done) => { go = done; });
      await page.route('**/api/shaders', async (r) => { if (r.request().method() === 'POST') await held; return r.fallback(); });
      try {
        await page.evaluate(() => { const b = document.getElementById('nxspadd'); b.click(); b.click(); });
        await page.waitForFunction(() => document.getElementById('nxspadd').textContent === 'Adding...', null, { timeout: 5000 });
        await stays('Adding...');
        assert.deepStrictEqual(await page.evaluate(small), [], at('Adding... is whole'));
        await page.evaluate(() => document.getElementById('nxspname').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
        await page.keyboard.press('Escape');
        assert.strictEqual(await page.isVisible('#nxsppaste'), true, at('Escape closes nothing during a request'));
        await page.evaluate(() => history.back());
        await pause(400);
        assert.strictEqual(await page.isVisible('#nxsppaste') && await page.evaluate(() => window.mctlNext === true), true, at('nor does the back key'));
        assert.strictEqual(sent.length, 1, at('a double tap sends one request'));
      } finally { go(); }
      await until((x) => !x.open, 'the form closes');
      assert.deepStrictEqual(sent, [{ action: 'paste', name: NAME, code: TOY, source: PAGE, credit: 'A. Author', licence: 'none' }], at('the whole request, once'));
      await page.unroute('**/api/shaders');
      const row = '#nxliblist [data-key="shaders:' + FILE + '"]';
      await page.waitForSelector(row, { timeout: 10000 });
      const said = () => page.textContent('#nxlibmsg');
      assert(/^Added nxsp-toy\. No controls\. Checked when first played\..* Shadertoy code, converted to ISF\. Tap here to read more\.$/.test(await said()), at(await said()));
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nxlibpaste', at('the cursor is back on Paste code'));
      await page.click('#nxlibmsg');
      assert.strictEqual(await said(), 'Renamed, since the node uses the name itself: random.', at('a tap reads the next note'));
      await page.click('#nxlibmsg');
      assert(/^No licence stated: /.test(await said()), at(await said()));
      assert(/converted to ISF\..*Renamed, .*No licence stated/.test(await page.textContent('#nxstatus')), at('the status line has them all'));
      const after = await page.evaluate(places, true);
      assert.deepStrictEqual(after, before.slice(0, after.length), at('nothing above the list moved for the note'));

      // -- the mark on the row, for a screen reader too, and only there --
      assert.strictEqual(await page.textContent(row + ' .nx-nc'), 'Non-commercial', at('the row is marked'));
      assert(/, Non-commercial/.test(await page.getAttribute(row, 'aria-label')), at('and says it'));
      assert.strictEqual(await page.locator('#nxliblist .nx-nc').count(), 1, at('no other row is'));
      assert.deepStrictEqual(await page.evaluate(tooWide), [], at('the marked row fits'));
      await page.locator(row).scrollIntoViewIfNeeded();
      await shot('marked');
      await page.click(row);
      const facts = await page.evaluate(() => Array.from(document.querySelectorAll('#nxitemfacts .nx-fact')).map((r) => [r.children[0].textContent, r.children[1].textContent, r.children[1].tagName, r.children[1].getAttribute('href'), r.children[1].getAttribute('rel'), r.children[1].getAttribute('target')]));
      const fact = (n) => facts.filter((x) => x[0] === n)[0];
      assert(/non-commercial/.test(fact('Licence')[1]), at('the item says the licence'));
      assert.deepStrictEqual(fact('Source').slice(1), [PAGE, 'A', PAGE, 'noopener noreferrer', '_blank'], at('and the address, to open'));
      assert((await page.locator('#nxitemfacts a').boundingBox()).height >= 43.5, at('the address takes a tap over 44 px'));
      await shot('item');
      await page.click('#nxitemclose');

      // -- the same name again: Replace is asked in the form, Change name goes back, Replace sends replace true --
      await begin();
      await page.fill('#nxspname', NAME);
      await page.fill('#nxspcode', ISF);
      // (Replace takes no tap in its first 500 ms: one is made at the moment the question shows)
      await page.evaluate(() => {
        const q = document.getElementById('nxspask');
        const o = new MutationObserver(() => { if (!q.hidden) { o.disconnect(); window.nxspEarly = true; document.getElementById('nxspreplace').click(); } });
        window.nxspEarly = false;
        o.observe(q, { attributes: true, attributeFilter: ['hidden'] });
      });
      sent.length = 0;
      await page.click('#nxspadd');
      f = await until((x) => x.asking, 'Replace is offered');
      assert.deepStrictEqual([f.what, f.focus, f.add, f.lines], ['Replace nxsp-toy?', 'nxsprename', false, [['name', 'A shader with that name already exists.']]], at('the question'));
      await stays('the question');
      assert.deepStrictEqual([await page.evaluate(() => window.nxspEarly), sent.length], [true, 1], at('a tap on Replace at once sends nothing'));
      assert.deepStrictEqual(await page.evaluate(small), [], at('its buttons are whole'));
      assert.deepStrictEqual(await page.evaluate(tooWide), [], at('and fit'));
      await shot('replace');
      await page.click('#nxsprename');
      f = await page.evaluate(form);
      assert.deepStrictEqual([f.asking, f.focus, f.values[0], f.values[1], f.lines], [false, 'nxspname', NAME, ISF, []], at('Change name goes back to the name'));
      await page.click('#nxspadd');
      await until((x) => x.asking, 'Replace is offered again');
      await pause(600);
      await page.click('#nxspreplace');
      await until((x) => !x.open, 'replaced');
      assert.deepStrictEqual(sent, [false, false, true].map((r) => Object.assign({ action: 'paste', name: NAME, code: ISF, licence: 'none' }, r ? { replace: true } : {})), at('replace only when asked'));
      await page.waitForFunction((s) => { const r = document.querySelector(s); return !!r && !r.querySelector('.nx-nc'); }, row, { timeout: 10000 });
      assert.strictEqual(await said().then((t) => t.replace(' Picture when the node is not playing.', '')), 'Added nxsp-toy. 1 control. Checked when first played.', at('ISF as it is has no note'));

      // -- Escape closes the form, and so does the back key --
      await begin();
      await page.focus('#nxspcode');
      await page.keyboard.press('Escape');
      assert.strictEqual(await page.isVisible('#nxsppaste'), false, at('Escape closes it'));
      await begin();
      await page.goBack();
      await page.waitForSelector('#nxsppaste', { state: 'hidden', timeout: 5000 });
      assert.strictEqual(await page.isVisible('#nxliblist'), true, at('the back key closes the form, not the panel'));

      // -- an address that is not http or https is text (the node drops it: the panel does not count on that) --
      if (width === 390) {
        await page.route('**/api/shaders', async (r) => {
          if (r.request().method() !== 'GET') return r.fallback();
          const res = await r.fetch(), d = await res.json();
          d.shaders.forEach((x) => { if (x.id === FILE) Object.assign(x, { source_url: 'javascript:alert(1)', licence: 'non-commercial', licence_text: '<b>mine</b>' }); });
          return r.fulfill({ response: res, json: d });
        });
        await page.click('#nxlibrefresh');
        await page.waitForSelector(row + ' .nx-nc', { timeout: 10000 });
        await page.click(row);
        assert.strictEqual(await page.locator('#nxitemfacts a, #nxitemfacts b').count(), 0, 'no link and no markup from a file');
        const text = await page.textContent('#nxitemfacts');
        assert(text.includes('javascript:alert(1)') && text.includes('Non-commercial · <b>mine</b>'), text);
        await page.click('#nxitemclose');
        await page.unroute('**/api/shaders');
      }
      assert.deepStrictEqual(problems, [], at('no errors on the page'));
      await ctx.close();
      await tidy();
    }

    // -- a node that never answers: given up after 20 s (the page's own clock), said, the text kept; closing reads the list --
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addCookies(cookies);
      await ctx.clock.install();
      const problems = [], page = await open(ctx, problems);
      let reads = 0, posts = 0, end = null;
      const never = new Promise((done) => { end = done; });
      page.on('request', (q) => { if (q.method() === 'GET' && new URL(q.url()).pathname === '/api/shaders') reads++; });
      await shaders(page);
      await page.route('**/api/shaders', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); posts++; await never; return r.abort().catch(() => {}); });
      await page.click('#nxlibpaste');
      await page.clock.runFor(600);
      await page.fill('#nxspname', NAME);
      await page.fill('#nxspcode', ISF);
      await page.click('#nxspadd');
      await page.clock.runFor(2000);
      assert.strictEqual(await page.textContent('#nxspmsg'), 'Waiting for the node...', 'a slow node is said');
      await page.clock.runFor(18500);
      await page.waitForFunction((t) => document.getElementById('nxspmsg').textContent === t, UNSURE, { timeout: 5000 });
      const f = await page.evaluate(form);
      assert.deepStrictEqual([f.open, f.add, f.values[0], f.values[1], posts], [true, true, NAME, ISF, 1], 'given up after 20 s, with the text kept');
      const before = reads;
      await page.click('#nxspcancel');
      for (let i = 0; i < 50 && reads === before; i++) await pause(100);
      assert(reads > before, 'closing the form then reads the list again');
      end();
      await page.unroute('**/api/shaders');
      assert.deepStrictEqual(problems, [], 'no errors on the page of the node that never answers');
      await ctx.close();
    }

    // -- the roles: an Operator pastes; a Guest has no button, and the node refuses a Guest's paste --
    for (const [role, has] of [['live', true], ['view', false]]) {
      const r = await post('/api/devices/invite', { name: 'paste ' + role, role });
      assert.strictEqual(r.status(), 200, 'a link for ' + role);
      const made = await r.json();
      invited.push(made.device.id);
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addCookies([{ name: 'mctl_token', value: made.token, url: base }]);
      const problems = [], page = await open(ctx, problems);
      await shaders(page);
      assert.strictEqual(await page.isVisible('#nxlibpaste'), has, role + ': Paste code');
      assert.strictEqual(await page.isVisible('#nxlibadd'), has, role + ': as Add');
      if (has) {
        await page.click('#nxlibpaste');
        await page.waitForFunction(() => !document.getElementById('nxsppaste').hidden && !document.getElementById('nxsppaste').classList.contains('nx-guard'), null, { timeout: 5000 });
        await page.fill('#nxspname', PLAIN);
        await page.fill('#nxspcode', ISF);
        await page.click('#nxspadd');
        await page.waitForSelector('#nxsppaste', { state: 'hidden', timeout: 10000 });
        await page.waitForSelector('#nxliblist [data-key="shaders:' + PLAIN + '.fs"]', { timeout: 10000 });
        assert(/^Added nxsp-isf\./.test(await page.textContent('#nxlibmsg')), 'an Operator adds a shader with the form');
      } else {
        const status = (await ctx.request.post(base + '/api/shaders', { data: { action: 'paste', name: PLAIN, code: ISF }, headers: HEADERS })).status();
        assert.strictEqual(status, 403, role + ': the node says the same');
      }
      assert.deepStrictEqual(problems, [], role + ': no errors on the page');
      await ctx.close();
    }
  } finally {
    const quiet = (p) => p.catch(() => {});
    await quiet(tidy());
    for (const id of invited) await quiet(post('/api/devices/revoke', { id }));
    if (wasLocked) await quiet(post('/api/guests', { locked: true }));
    if (!wasOn) await quiet(post('/api/modules/shaders', { enabled: false }));
    await owner.close().catch(() => {});
  }
}

module.exports = { check };
