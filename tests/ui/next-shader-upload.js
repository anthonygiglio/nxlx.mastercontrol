// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
'use strict';
// The new panel's shader uploads (D177): the note of what each upload place takes, read from the node's limits, and
// the answer of an upload of several files: the count, then each file's result (added with its controls, corrected,
// or refused with the reason), read one after another with a tap on the line. Both places, Library > Shaders > Add
// and Setup > Shaders and Auto, through the node's real upload; nothing on the page moves for any of it. 390 x 844 and
// 1440 x 900.
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const HEAD = '/*{"DESCRIPTION": "x", "INPUTS": [{"NAME": "zoom", "TYPE": "float", "DEFAULT": 1.0}]}*/\n';
const PLAIN = HEAD + 'void main() { gl_FragColor = vec4(vec3(zoom * isf_FragNormCoord.x), 1.0); }\n';
// the file from a Pi 4 that the GPU refused at first play, cut down to what matters
const VECTOR = HEAD + '#define PI 3.14159\nfloat speed=TIME;\nfloat ground_z=4.0*sin(PI*speed*0.0625);\n' +
  'void main() {\n    gl_FragColor = vec4(vec3(fract(ground_z * zoom)), 1.0);\n}\n';
const BAD = 'void main() { gl_FragColor = vec4(1.0); }\n';
const NOTE = (kind, lim, mine) => 'ISF ' + kind + ' .fs, up to ' + Math.round(lim.bytes / 1024) + ' KB, ' + (lim.uploads - mine) + ' of ' + lim.uploads + ' places left.';

function boxes(sel) {                       // where the parts are (top and height), to see that nothing moved
  return Array.from(document.querySelectorAll(sel)).filter((e) => e.offsetParent !== null).slice(0, 40)
    .map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.round(r.height)]; });
}
// the Library's list grows by the files added: what stands above it, and where it starts, must not move
const LIB = '#nxlibkinds, #nxlibacts, .nx-libline, #nxlibmsg, #nxliblist > :first-child';
const SHF = '#nxpg-shaders .nx-pair, #nxshfmsg, #nxpg-shaders .nx-cap, #nxpg-shaders .nx-row';
function line(id) {                         // [text, height, cut across] of a message line
  const e = document.getElementById(id), s = e.firstElementChild;
  return [e.textContent, Math.round(e.getBoundingClientRect().height), !!s && !e.classList.contains('nx-laid') && s.scrollWidth > e.clientWidth + 1, e.title];
}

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
    const mine = async () => ((await get('/api/shaders')).shaders || []).filter((x) => x.source === 'uploaded');
    const tidy = async () => { for (const x of await mine()) if (/^nxup-/.test(x.id)) await post('/api/shaders', { action: 'delete', id: x.id }); };
    const wasOn = (await get('/api/modules')).modules.some((m) => m.id === 'shaders' && m.enabled);
    if (!wasOn) assert.strictEqual(await post('/api/modules/shaders', { enabled: true }), 200, 'shaders on');
    await tidy();
    const lim = (await get('/api/shaders')).limits;
    assert(lim && lim.bytes && lim.uploads, 'the node says its limits');
    const files = [{ name: 'nxup-plain.fs', mimeType: 'text/plain', buffer: Buffer.from(PLAIN) },
      { name: 'nxup-vector.fs', mimeType: 'text/plain', buffer: Buffer.from(VECTOR) },
      { name: 'nxup-bad.fs', mimeType: 'text/plain', buffer: Buffer.from(BAD) }];
    const RESULTS = ['2 of 3 added, 1 refused. Tap here to read each.',
      'Added nxup-plain. 1 control. Checked when first played.',
      'Added nxup-vector. Corrected: 2 values set outside main now set at the start of main. 1 control. Checked when first played.'];
    // the answer on a line: the count, then each file at a tap, and back to the count; all of it in the line's title
    const answers = async (id) => {
      const room = (await page.evaluate(line, id))[1];
      await until(async () => (await page.evaluate(line, id))[0] === RESULTS[0] || await page.evaluate(line, id), 'the count of the upload');
      const seen = [(await page.evaluate(line, id))[0]];
      for (let i = 0; i < 4; i++) {
        await page.click('#' + id);
        seen.push((await page.evaluate(line, id))[0]);
      }
      assert.deepStrictEqual(seen.slice(0, 3), RESULTS, 'each file\'s result in turn');
      assert(/^nxup-bad: not an ISF file/.test(seen[3]), 'the refusal names the file and the reason: ' + seen[3]);
      assert.strictEqual(seen[4], RESULTS[0], 'and back to the count');
      // the same from the keyboard: the line's text is a button, Enter and Space show the next
      await page.focus('#' + id + ' > button.nx-said');
      await page.keyboard.press('Enter');
      assert.strictEqual((await page.evaluate(line, id))[0], RESULTS[1], 'Enter shows the next');
      await page.keyboard.press('Space');
      assert.strictEqual((await page.evaluate(line, id))[0], RESULTS[2], 'and Space');
      const l = await page.evaluate(line, id);
      assert.strictEqual(l[1], room, 'the line keeps its room');
      assert(l[3].includes(RESULTS[2]) && l[3].includes('nxup-bad: '), 'the title holds every result');
      const stored = (await mine()).map((x) => x.id).sort();
      assert.deepStrictEqual(stored, ['nxup-plain.fs', 'nxup-vector.fs'], 'the refused file is not kept');
    };

    // -- Library > Shaders: the note before anything is chosen, then the three files --
    await page.goto(base + '/next.html#library');
    await page.waitForFunction(() => window.mctlNext === true && document.querySelectorAll('#nxliblist .nx-row').length > 0, null, { timeout: 10000 });
    await page.click('#nxlibkinds button[data-k="shaders"]');
    const n0 = (await mine()).length;
    await until(async () => (await page.evaluate(line, 'nxlibmsg'))[0] === NOTE('generator', lim, n0) || await page.evaluate(line, 'nxlibmsg'), 'the note under Add');
    assert.strictEqual((await page.evaluate(line, 'nxlibmsg'))[2], false, 'the note fits its line');
    await page.click('#nxlibkinds button[data-k="clips"]');
    await until(async () => /^Clips/.test((await page.evaluate(line, 'nxlibmsg'))[0]) || await page.evaluate(line, 'nxlibmsg'), 'the clips\' own note under clips (D180)');
    await page.click('#nxlibkinds button[data-k="shaders"]');
    await until(async () => (await page.evaluate(line, 'nxlibmsg'))[0] !== '' || 'empty', 'the note again');
    const before = await page.evaluate(boxes, LIB);
    await page.setInputFiles('#nxlibfile', files);
    await answers('nxlibmsg');
    await until(async () => JSON.stringify(await page.evaluate(boxes, LIB)) === JSON.stringify(before) || 'moved', 'nothing moved in the Library');
    const kept = await get('/api/shaders');
    assert.strictEqual(kept.shaders.filter((x) => x.id === 'nxup-vector.fs')[0].error, null, 'the corrected file is in the library');
    await tidy();

    // -- Setup > Shaders and Auto: the same note and the same answer --
    await page.goto('about:blank');                 // (a change of the hash alone is no new page)
    await page.goto(base + '/next.html#setup');
    await page.waitForFunction(() => window.mctlNext === true, null, { timeout: 10000 });
    await page.click('#nxset-shaders');
    await page.waitForSelector('#nxpg-shaders:not([hidden])');
    await until(async () => (await page.evaluate(line, 'nxshfmsg'))[0] === NOTE('generator', lim, n0) || await page.evaluate(line, 'nxshfmsg'), 'the note under Add a shader file');
    assert.strictEqual((await page.evaluate(line, 'nxshfmsg'))[2], false, 'the note fits its line');
    const setBefore = await page.evaluate(boxes, SHF);
    await page.setInputFiles('#nxshffile', files);
    await answers('nxshfmsg');
    assert.deepStrictEqual(await page.evaluate(boxes, SHF), setBefore, 'nothing moved on Shaders and Auto');
    await tidy();

    // -- Setup > Output and effects: the FX upload takes ISF filters, said the same way --
    if (await page.isVisible('#nxsetback')) await page.click('#nxsetback');
    await page.click('#nxset-output');
    await page.waitForSelector('#nxpg-output:not([hidden])');
    const fx = await get('/api/effects');
    const fxMine = (fx.effects || []).filter((x) => x.source === 'uploaded').length;
    await until(async () => (await page.evaluate(line, 'nxoutmsg'))[0] === NOTE('filter', fx.limits, fxMine) || await page.evaluate(line, 'nxoutmsg'), 'the note under Add an FX file');
    assert.strictEqual((await page.evaluate(line, 'nxoutmsg'))[2], false, 'the FX note fits its line');
    assert.deepStrictEqual(problems, [], 'no errors on the page');
    if (!wasOn) await post('/api/modules/shaders', { enabled: false });
    await ctx.close();
  }
}

module.exports = { check };
