// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// Browser test: drives the real panel against tests/ui/harness.py.
// Run: node tests/ui/panel.test.js   (needs playwright and a Chromium)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const net = require('net');
const crypto = require('crypto');
// Moving about in the Workspace shell (D65, D72): go(page, 'area/screen') presses what a person would at the page's
// width, at(page) is the open screen's key, back(page) is a page's own Back where it has one, stripOpen(page) opens
// the transport strip's More on a phone.
const shell = require('./signal-pages');
const { go, at, back, stripOpen } = shell;
// Waiting in the page for a check that fetches or awaits: pollFor(page, check, timeout, arg) polls it (see poll.js).
const { pollFor } = require('./poll');
// A route is taken off only once no answer from it is still on its way (see routes.js): else its fulfil throws "Route is already handled".
const { patchUnroute } = require('./routes');

// One PJLink question to the harness's fake projector, straight over TCP (not through the panel): what it really did.
function pjlink(port, password, body) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '', sent = false;
    sock.setTimeout(5000, () => { sock.destroy(); reject(new Error('fake projector: no answer')); });
    sock.on('error', reject);
    sock.on('data', (d) => {
      buf += d;
      if (!buf.includes('\r')) return;
      const line = buf.split('\r')[0];
      buf = buf.slice(line.length + 1);
      if (sent) { sock.destroy(); return resolve(line.split('=')[1]); }
      const m = /^PJLINK 1 ([0-9a-f]{8})$/.exec(line);
      sent = true;
      sock.write((m ? crypto.createHash('md5').update(m[1] + password).digest('hex') : '') + '%1' + body + '\r');
    });
  });
}

const shots = process.env.SHOTS || '';
const pyBin = process.env.PYTHON || 'python3';

function startServer(env) {          // env: more for the harness's environment (NXLX_HARNESS_NO_PLAYER: a box with no player)
  return new Promise((resolve, reject) => {
    const p = spawn(pyBin, [path.join(__dirname, 'harness.py')], { cwd: path.join(__dirname, '..', '..'), stdio: ['ignore', 'pipe', 'inherit'], env: Object.assign({}, process.env, env || {}) });
    let buf = '';
    p.stdout.on('data', (d) => { buf += d; const line = buf.split('\n')[0]; if (buf.includes('\n')) resolve({ p, info: JSON.parse(line) }); });
    p.on('exit', (c) => reject(new Error('harness exited ' + c)));
  });
}

(async () => {
  const { p: server, info } = await startServer();
  // The harness ends its mpv when it is told to stop. A run that dies without reaching the finally below (an error
  // nobody awaited, which Node turns into an exit) still tells it so, or its mpv stays behind.
  process.on('exit', () => { server.kill(); });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  {
    const probe = await (await browser.newContext()).newPage();
    patchUnroute(probe);
    await probe.context().close();
  }
  let failed = false;
  // For a failure that comes and goes: every page the test opens is kept, with the box's last answers to it, and
  // when a step fails report() prints what each open page showed at that moment (the screen, the message line, the
  // field in use, the cards the failed step named) and those answers. Nothing here changes what the test does.
  const opened = [];
  const noteAnswer = (who) => (res) => {
    const req = res.request(), url = res.url(), at = url.indexOf('/api/');
    if (at < 0) return;
    const entry = { t: Date.now(), line: req.method() + ' ' + url.slice(at) + ' ' + res.status() };
    const quiet = req.method() === 'GET' && res.status() < 400 && /\/api\/status$/.test(url);     // asked every second
    if (quiet) { who.polls = (who.polls || 0) + 1; return; }
    if (req.method() !== 'GET') entry.line += ' sent ' + String(req.postData() || '').slice(0, 300);
    who.answers.push(entry);
    if (who.answers.length > 30) who.answers.shift();
    if (res.status() >= 400) res.text().then((t) => { entry.line += ' answered ' + t.slice(0, 300); }, () => {});
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const c = await newContext(options);
    const who = { n: opened.length + 1, answers: [], page: null };
    opened.push(who);
    c.on('page', (pg) => { who.page = who.page || pg; });
    c.on('response', noteAnswer(who));
    return c;
  };
  const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
  async function report(error) {
    const ids = Array.from(new Set((String(error && error.message).match(/#[A-Za-z][\w-]*/g) || []).map((x) => x.slice(1)))).slice(0, 8);
    const now = Date.now();
    for (const who of opened) {
      const pg = who.page;
      if (!pg || pg.isClosed()) continue;
      let seen = null;
      try {
        seen = await within(pg.evaluate((names) => {
          const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + ' [...]' : t; };
          const text = (el) => (el ? cut(el.innerText || el.textContent, 1500) : null);
          const one = (q) => document.querySelector(q);
          const screen = one('main.ws') || one('.shell > .screen') || one('#app > *');
          const active = document.activeElement;
          const tab = one('main.ws');
          return {
            screen: screen ? (screen.id || screen.className) + (screen.dataset && screen.dataset.page ? ' (' + screen.dataset.page + ')' : '') : 'none',
            tab: tab ? tab.getAttribute('data-screen') : null,
            title: text(one('h1')),
            msg: one('#msg') ? one('#msg').className + ': ' + cut(one('#msg').textContent, 300) : null,
            asking: text(one('#confirmrow')),
            offline: Array.from(document.querySelectorAll('.offline, #offline')).some((el) => !el.hidden),
            focus: active && active !== document.body ? (active.id ? '#' + active.id : active.tagName.toLowerCase()) + ('value' in active ? ' = ' + JSON.stringify(cut(active.value, 80)) : '') : 'nothing',
            named: names.map((id) => {
              const el = document.getElementById(id);
              if (!el) return '#' + id + ': not in the page';
              const box = el.getBoundingClientRect(), card = el.closest('.card');
              return '#' + id + ': ' + (box.width && box.height ? 'shown' : 'hidden or empty') + (el.disabled ? ', disabled' : '') +
                ('value' in el && el.tagName !== 'BUTTON' ? ', value ' + JSON.stringify(cut(el.value, 80)) : '') + ', text ' + JSON.stringify(cut(el.innerText || el.textContent, 300)) +
                (card && card !== el ? ' | its card' + (card.id ? ' #' + card.id : '') + ': ' + JSON.stringify(cut(card.innerText, 900)) : '');
            }),
            all: text(screen),
          };
        }, ids), 5000);
      } catch (e) { seen = null; }
      console.error('--- page ' + who.n + (who.n === 1 ? ' (the full-access phone)' : '') + ' at ' + pg.url().replace(/#.*/, '#...') + ' ---');
      if (!seen) console.error('  the page did not answer');
      else {
        console.error('  screen: ' + seen.screen + ' | open screen: ' + seen.tab + ' | title: ' + seen.title + ' | focus: ' + seen.focus + (seen.offline ? ' | OFFLINE banner shown' : ''));
        console.error('  message line: ' + seen.msg + (seen.asking ? ' | a question is open: ' + seen.asking : ''));
        seen.named.forEach((line) => console.error('  ' + line));
        console.error('  the whole screen: ' + seen.all);
      }
      console.error('  the last answers of the box (seconds before the failure; ' + (who.polls || 0) + ' status polls left out):');
      who.answers.slice(-25).forEach((a) => console.error('    -' + ((now - a.t) / 1000).toFixed(2) + ' ' + a.line));
    }
  }
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const problems = [];
    // The 401 before pairing, the 403 for the wrong PIN, the 400 for a refused upload, the 409 for a Freeze refused on purpose and for a value sent to a
    // shader that has left the screen and the 503 for a screen preview from a harness player with no window are
    // provoked on purpose; so is the 502 for "Try again" on a projector that nothing answers for.
    // And the 422 for a theme file the box refuses (its text cannot be read, or it holds CSS), and the 415 for a logo that is a text file.
    const expected = /status of (400|401|403|409|415|422|502|503)/;
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !expected.test(m.text())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    const fontRequests = [];             // the default look must never ask for a font file; Signal asks the box itself
    page.on('request', (r) => { if (/\.woff2?(\?|$)/.test(r.url())) fontRequests.push(r.url()); });
    const base = 'http://127.0.0.1:' + info.port;
    await page.goto(base + '/');

    // Connect screen
    await page.waitForSelector('.pin');
    if (shots) await page.screenshot({ path: path.join(shots, '1-connect.png') });
    // wrong PIN first
    const wrong = info.pin === '0000' ? '1111' : '0000';
    for (let i = 0; i < 4; i++) await page.fill(`input[aria-label="PIN digit ${i + 1}"]`, wrong[i]);
    await page.click('#pairbtn');
    await page.waitForFunction(() => /Wrong PIN/.test(document.getElementById('msg').textContent));
    // right PIN
    for (let i = 0; i < 4; i++) await page.fill(`input[aria-label="PIN digit ${i + 1}"]`, info.pin[i]);
    await page.click('#pairbtn');
    await page.waitForSelector('#nowscreen');
    assert.strictEqual(await at(page), 'now/now', 'the owner starts on Now');
    assert.strictEqual(await page.evaluate(() => document.documentElement.getAttribute('data-tone')), 'dark', 'the root says the look is dark (Dark stage), for what is drawn in shade');
    await go(page, 'play/pads');
    await page.waitForSelector('.pads');
    await stripOpen(page);            // a phone: the place in the clip, back and forward 10 s, the fades and Freeze are under More

    // Pads: assign a pad, then play it
    await page.click('text=Edit pads');
    await page.click('.pad >> nth=0');
    await page.waitForSelector('.picker .sheet');
    {
      // a scroll over the pad's dialog, on the sheet or on the dark around it, never moves the page behind it
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const [where, sel] of [['the sheet', '.picker .sheet'], ['the dark around it', '.picker']]) {
        const b = await page.locator(sel).boundingBox();
        await page.mouse.move(b.x + b.width / 2, b.y + (sel === '.picker' ? 20 : Math.min(b.height / 2, 150)));
        for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(40); }
        await page.waitForTimeout(300);
        assert.strictEqual(await page.evaluate(() => window.scrollY), 0, 'a scroll over ' + where + ' of the pad dialog leaves the page where it is');
      }
      // a list inside the dialog that scrolls takes the scroll first, even with the sheet at its end (made so here:
      // the clip list three lines tall), and still not the page
      const inner = await page.evaluate(() => {
        const l = document.querySelector('.picker .sheet .list');
        l.style.maxHeight = '60px'; l.style.overflowY = 'auto';
        const sh = document.querySelector('.picker .sheet'); sh.scrollTop = sh.scrollHeight;
        return { room: l.scrollHeight - l.clientHeight };
      });
      assert(inner.room > 0, 'the clip list is made to scroll for this check: ' + JSON.stringify(inner));
      const lb = await page.locator('.picker .sheet .list >> nth=0').boundingBox();
      await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
      for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(40); }
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => ({ list: document.querySelector('.picker .sheet .list').scrollTop, page: window.scrollY }));
      assert(after.list > 0 && after.page === 0, 'the wheel over a list inside the pad dialog scrolls that list, not the page: ' + JSON.stringify(after));
      await page.evaluate(() => { const l = document.querySelector('.picker .sheet .list'); l.style.maxHeight = ''; l.style.overflowY = ''; });
    }
    await page.click('.sheet >> text=intro.mkv');
    await page.click('text=Done editing');
    await page.waitForSelector('.pad:not(.empty)');
    await page.click('.pad >> nth=0');
    await page.waitForFunction(() => /intro/.test(document.getElementById('np').textContent), null, { timeout: 8000 });
    await page.waitForSelector('.pad.on');
    {
      // What the message line says when a press goes wrong (2026-11-09): the node's reason as a sentence, with a
      // capital; and a press the node is slow to answer says so after a moment, then gives the line back
      const refuse = (route) => route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: 'the player is restarting' } }) : route.continue();
      await page.route('**/api/control', refuse);
      await stripOpen(page);
      await page.click('#freeze');
      await page.waitForFunction(() => document.getElementById('msg').textContent === 'The player is restarting', null, { timeout: 5000 })
        .catch(async () => { throw new Error('a refusal is said as a sentence: ' + JSON.stringify(await page.textContent('#msg'))); });
      await page.unroute('**/api/control', refuse);
      let free;
      const slow = (route) => route.request().method() === 'POST' ? new Promise((res) => { free = () => { route.continue().then(res, res); }; }) : route.continue();
      await page.route('**/api/control', slow);
      await page.click('#freeze');
      await page.waitForFunction(() => document.getElementById('msg').textContent === 'Waiting for the node...', null, { timeout: 4000 })
        .catch(async () => { throw new Error('a slow press says it is waiting: ' + JSON.stringify(await page.textContent('#msg'))); });
      free();
      await page.waitForFunction(() => document.getElementById('msg').textContent !== 'Waiting for the node...', null, { timeout: 5000 });
      await page.unroute('**/api/control', slow);
      // (the second press froze it; the label follows at the next status, so wait for it, then press it back)
      await page.waitForFunction(() => document.getElementById('freeze').textContent === 'Play', null, { timeout: 5000 });
      await page.click('#freeze');
      await page.waitForFunction(() => document.getElementById('freeze').textContent === 'Pause', null, { timeout: 5000 });
      // Play after Stop (the owner, 2026-11-11): with nothing loaded the button says Play, and it starts the last clip again
      const sent = [];
      const seen = (q) => { if (q.method() === 'POST' && /\/api\/control$/.test(q.url())) sent.push(q.postDataJSON()); };
      page.on('request', seen);
      await page.click('#stop');
      await page.waitForFunction(() => document.getElementById('freeze').textContent === 'Play', null, { timeout: 8000 })
        .catch(async () => { throw new Error('after Stop the button says Play: ' + JSON.stringify(await page.textContent('#freeze'))); });
      await page.click('#freeze');
      await page.waitForFunction(() => document.getElementById('freeze').textContent === 'Pause', null, { timeout: 10000 })
        .catch(async () => { throw new Error('Play after Stop plays again: ' + JSON.stringify(await page.textContent('#freeze')) + ' ' + JSON.stringify(sent)); });
      page.off('request', seen);
      assert.deepStrictEqual(sent, [{ action: 'stop' }, { action: 'pause' }], 'Stop, then the one play and pause press');
    }
    if (shots) await page.screenshot({ path: path.join(shots, '2-live.png') });
    // Screen snapshot: one picture on request. The harness player has no real window (--vo=null), so no picture can be
    // made here; the panel must say so instead of showing a broken image, and must not keep asking by itself.
    let previewRequests = 0;
    page.on('request', (r) => { if (r.url().includes('/api/preview.jpg')) previewRequests++; });
    await page.click('#previewbtn');
    await page.waitForFunction(() => { const m = document.getElementById('previewmsg'); return m && !m.hidden && /No picture/.test(m.textContent); }, null, { timeout: 8000 });
    await page.waitForTimeout(1500);
    assert.strictEqual(previewRequests, 1, 'a snapshot is taken once per tap, never repeated by itself (' + previewRequests + ' requests)');
    await page.click('#black');
    await page.waitForFunction(() => document.getElementById('black').textContent === 'Show');
    assert.strictEqual(await page.locator('#black').evaluate((el) => el.classList.contains('flash') && getComputedStyle(el).animationName), 'fadeflash', 'Blackout flashes for as long as it is on');
    assert.strictEqual(await page.locator('#fade').evaluate((el) => el.classList.contains('flash')), false, 'under Blackout the fade button is steady: each shows its own state');
    await page.click('#black');
    await page.waitForFunction(() => document.getElementById('black').textContent === 'Blackout');
    // One fade button (D75): a press fades out and the button flashes while the picture is down, the next press fades
    // in. For someone who asked for less motion it does not flash: it stands inverted with a dashed edge.
    assert.strictEqual(await page.locator('#fadein').count(), 0, 'the two fade buttons are one');
    assert.strictEqual(await page.textContent('#fade'), 'Fade out');
    const fadeBox = await page.locator('#fade').boundingBox();
    await page.click('#fade');
    await page.waitForFunction(() => { const b = document.getElementById('fade'); return b.classList.contains('flash') && b.textContent === 'Fade in'; }, null, { timeout: 8000 });
    assert.strictEqual(await page.locator('#fade').evaluate((el) => getComputedStyle(el).animationName), 'fadeflash');
    assert.deepStrictEqual(await page.locator('#fade').boundingBox(), fadeBox, 'the flashing button moved or changed size');
    assert.strictEqual((await page.evaluate(() => fetch('/api/status').then((r) => r.json()))).mix.fade, 'out');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepStrictEqual(await page.locator('#fade').evaluate((el) => [getComputedStyle(el).animationName, getComputedStyle(el).borderTopStyle]), ['none', 'dashed'],
      'with less motion asked for the button is steady and marked another way');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.click('#fade');
    await page.waitForFunction(() => { const b = document.getElementById('fade'); return !b.classList.contains('flash') && b.textContent === 'Fade out'; }, null, { timeout: 12000 });
    assert.strictEqual((await page.evaluate(() => fetch('/api/status').then((r) => r.json()))).mix.fade, null);
    // Transport: the position slider is on the strip (under More on a phone); the test pattern switches on and off
    // (it is on Shape > Mapping; on this new box the mapper is off, there is no Mapping screen, and it is on
    // Shape > Picture, where it was)
    await page.waitForSelector('#seek');
    assert(await page.isVisible('#fade') && await page.isVisible('#freeze') && await page.isVisible('#back10') && await page.isVisible('#fwd10'), 'More opens the rest of the strip in place');
    await go(page, 'shape/picture');
    assert(await page.isVisible('#seek') && await page.isVisible('#stop'), 'the strip is on every screen, and stays open');
    await page.click('#testpattern');
    await page.waitForFunction(() => /Test pattern off/.test(document.getElementById('testpattern').textContent), null, { timeout: 8000 });
    await page.click('#testpattern');
    await page.waitForFunction(() => document.getElementById('testpattern').textContent === 'Test pattern', null, { timeout: 8000 });
    await go(page, 'play/pads');
    // Stop ends the clip and leaves the player running (a view-only guest gets a disabled button, checked below)
    await page.click('#stop');
    await page.waitForFunction(() => /Player idle/.test(document.getElementById('np').textContent), null, { timeout: 8000 });

    // A snapshot with nothing playing is not an error: the Screen card says so in plain words. (An earlier answer
    // is remembered by the box for a few seconds, so this asks until the box has looked again.)
    for (let tries = 0; ; tries++) {
      await page.waitForFunction(() => !document.getElementById('previewbtn').disabled);
      await page.click('#previewbtn');
      try {
        await page.waitForFunction(() => { const m = document.getElementById('previewmsg'); return m && !m.hidden && m.textContent === 'Nothing is on the screen right now.'; }, null, { timeout: 2500 });
        break;
      } catch (e) { if (tries >= 4) throw new Error('an idle snapshot does not say that nothing is on the screen: ' + await page.textContent('#previewmsg')); }
    }
    assert(!(await page.isVisible('#preview')), 'no broken picture for an idle snapshot');
    // Pad endings: the pad editor offers loop, once, and hold
    await page.click('text=Edit pads');
    await page.click('.pad >> nth=1');
    await page.waitForSelector('#padending');
    assert.deepStrictEqual(await page.$$eval('#padending option', (os) => os.map((o) => o.value)), ['loop', 'stop', 'hold']);
    await page.selectOption('#padending', 'hold');
    await page.click('.sheet >> text=tunnel.mkv');
    await page.click('text=Done editing');
    // Media: upload a file, see it listed, rename it, delete it
    await go(page, 'play/library');
    await page.waitForSelector('#uploadbtn');
    await page.setInputFiles('#filepick', { name: 'from-phone.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(300000, 7) });
    await page.waitForSelector('.item:has-text("from-phone.mp4") >> text=Rename', { timeout: 8000 });
    // No browser dialog anywhere in the panel: one would be a problem at the end of the test
    page.on('dialog', (d) => { problems.push('a browser dialog opened: ' + d.message()); d.dismiss(); });
    await page.click('.item:has-text("from-phone.mp4") >> text=Rename');
    await page.fill('.renamebox input', 'renamed-on-phone.mp4');
    await page.click('.renamebox button:text-is("Rename")');
    await page.waitForSelector('.item:has-text("renamed-on-phone.mp4")');
    // Delete asks first, in place, naming the file; "Keep it" changes nothing
    await page.click('.item:has-text("renamed-on-phone.mp4") >> text=Delete');
    await page.waitForSelector('#confirmrow:has-text("Delete renamed-on-phone.mp4? The file is removed from the node.")');
    await page.click('#confirmno');
    await page.waitForSelector('.item:has-text("renamed-on-phone.mp4") >> text=Delete');
    // Left alone, the question waits 20 s (past the 8 s of other questions), then closes and nothing is deleted
    await page.click('.item:has-text("renamed-on-phone.mp4") >> text=Delete');
    await page.waitForSelector('#confirmrow');
    await page.waitForTimeout(10000);
    assert(await page.locator('#confirmrow').count() === 1, 'a delete question is still open after 10 s');
    await page.waitForSelector('#confirmrow', { state: 'detached', timeout: 15000 });
    await page.waitForSelector('#confirmgone:has-text("Nothing was deleted: the question closed after 20 seconds.")');
    assert(await page.locator('.item:has-text("renamed-on-phone.mp4")').count() === 1, 'a delete question that closes by itself deletes nothing');
    await page.click('.item:has-text("renamed-on-phone.mp4") >> text=Delete');
    await page.click('#confirmyes');
    await page.waitForFunction(() => !/renamed-on-phone/.test(document.body.textContent));
    await page.setInputFiles('#filepick', { name: 'virus.exe', mimeType: 'application/octet-stream', buffer: Buffer.alloc(100, 1) });
    await page.waitForFunction(() => /only video, image and audio files/.test(document.getElementById('uploads').textContent), null, { timeout: 8000 });

    // Nothing in a card may be wider than the card at phone width (names squeezed, buttons off the edge). Only cards
    // that are shown are measured: since the Workspace shell (D65) a build holds the cards of its other screens too,
    // hidden (Room's set-up card while Walls is open, the Effects card while Picture is), and a hidden card has no
    // width, so every row in it read as "squeezed". At least one card must have been measured.
    async function fitsCard(selector, what) {
      const bad = await page.evaluate((sel) => {
        const out = [];
        let measured = 0;
        document.querySelectorAll(sel).forEach((card) => {
          const box = card.getBoundingClientRect();
          if (!box.width || !box.height) return;
          measured++;
          card.querySelectorAll('button, input, select, span, img').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) out.push((el.textContent || el.id || el.tagName).trim().slice(0, 30));
          });
          card.querySelectorAll('.item > span:first-child').forEach((el) => { if (el.getBoundingClientRect().width < 60 && el.textContent.length > 8) out.push('squeezed: ' + el.textContent.slice(0, 30)); });
        });
        if (!measured) out.push('no card is shown for ' + sel);
        return out;
      }, selector);
      assert(bad.length === 0, what + ': outside the card or squeezed: ' + bad.join(', '));
    }
    await fitsCard('.card', 'Media');
    // Nothing may make the page wider than the phone.
    async function fitsPhone(what) {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(wide <= 1, what + ': ' + wide + ' px wider than the phone');
    }
    // Masks (D100): two PNGs in the Library are added to the overlay's list on Shape > Picture at phone width, one is
    // moved up, one switched off and taken out with the question in place. The harness's player draws to no screen,
    // so the status line says what the box says about it; it must say something.
    {
      const { PNG } = require('pngjs');
      const pic = new PNG({ width: 4, height: 4 });
      pic.data.fill(0);
      const bytes = Array.from(PNG.sync.write(pic));
      for (const name of ['mask-a.png', 'mask-b.png']) {
        const st = await page.evaluate(async ([n, b]) => (await fetch('/api/media/upload?name=' + n, { method: 'POST', headers: { 'X-MCTL-Request': '1', 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(b) })).status, [name, bytes]);
        assert.strictEqual(st, 200, 'upload ' + name);
      }
      await go(page, 'shape/picture');
      await page.waitForSelector('#overlayadd');
      await page.selectOption('#overlayfile', 'mask-a.png');
      await page.click('#overlayadd');
      await page.waitForSelector('#overlaylist .maskrow:has-text("1. mask-a.png")');
      await page.waitForFunction(() => { const s = document.getElementById('overlaystatus'); return s && s.textContent.length > 3; });
      await page.selectOption('#overlayfile', 'mask-b.png');
      await page.click('#overlayadd');
      await page.waitForSelector('#overlaylist .maskrow:has-text("2. mask-b.png")');
      await fitsCard('#overlaycard', 'Masks');
      await fitsPhone('Masks');
      await page.click('.maskrow:has-text("mask-b.png") .maskup');
      await page.waitForSelector('#overlaylist .maskrow:has-text("1. mask-b.png")');
      await page.click('.maskrow:has-text("mask-a.png") .maskswitch');
      await page.waitForSelector('.maskrow:has-text("mask-a.png") .maskswitch[aria-checked="false"]');
      await page.click('.maskrow:has-text("mask-a.png") .maskremove');
      await page.waitForSelector('#confirmrow:has-text("Take mask-a.png out of the masks?")');
      await page.click('#confirmyes');
      await page.waitForFunction(() => !/mask-a\.png/.test(document.getElementById('overlaylist').textContent));
      const masks = await page.evaluate(() => fetch('/api/overlay').then((r) => r.json()));
      assert.deepStrictEqual(masks.masks.map((m) => m.file), ['mask-b.png']);
      assert.strictEqual(masks.on, true, 'the first one added was shown');
      await page.evaluate(async () => {          // and the box as it was for the rest of the test
        const h = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
        await fetch('/api/overlay', { method: 'POST', headers: h, body: JSON.stringify({ remove: 'mask-b.png' }) });
        for (const n of ['mask-a.png', 'mask-b.png']) await fetch('/api/media/delete', { method: 'POST', headers: h, body: JSON.stringify({ name: n }) });
      });
    }
    // The same two checks for any page of any device (the owner's, a presenter's, a guest's), at any width.
    const fitsOn = async (pg, what) => {
      const bad = await pg.evaluate(() => {
        const out = [];
        if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push('the page is wider than the window');
        document.querySelectorAll('.card').forEach((card) => {
          const box = card.getBoundingClientRect();
          card.querySelectorAll('button, input, select, span, img').forEach((el) => {
            if (el.closest('.ctlscroll')) return;               // a controller's drawing scrolls sideways inside its card, on purpose
            const r = el.getBoundingClientRect();
            if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) out.push((el.textContent || el.id || el.tagName).trim().slice(0, 30));
          });
        });
        return out;
      });
      assert.deepStrictEqual(bad, [], what + ': ' + bad.join('; '));
    };
    // Setup is an index of rows and one page per row. sysIndex() goes to the index, sys(name) opens a row's page
    // (Shaders and Vibes, Projection mapping and Sound open as screens of Play and Shape, with a Back to the index),
    // onPage() checks the open page fits, chip() waits for what a row's chip says.
    const rowOf = (name) => `.navrow:has(.navname:text-is("${name}"))`;
    const sysIndex = () => shell.sysIndex(page);
    const sys = (name) => shell.sys(page, name);
    async function chip(name, word) { await page.waitForSelector(`${rowOf(name)} .chip:text-is("${word}")`, { timeout: 8000 }); }
    async function onPage(name) {
      assert.strictEqual(await page.textContent('#syspage .syshead :is(h1, h2)'), name, 'still on the ' + name + ' page');
      await fitsCard('.card, #syspage', name + ' page');
      await fitsPhone(name + ' page');
    }
    const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(b) }).then((r) => r.status), [path, body]);
    const get = (path) => page.evaluate((p) => fetch(p).then((r) => r.json()), path);
    // Phone-width faults, measured on what is drawn (the same checks run in the default look and in Signal).
    // A page's big title and its switch share one row at phone widths (a long title goes on to a second line, the switch stays
    // beside it, 44 px at least, nothing cut); Shape > Picture's four sliders have space between one bar and the next label;
    // Screen output's Mode choice shows its whole first option.
    async function titleBesideSwitch(names, widths, what) {
      const was = page.viewportSize();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        for (const name of names) {
          await sys(name);
          await page.waitForSelector('#syspage .syshead .switchwrap');
          await page.waitForTimeout(150);
          const m = await page.evaluate(() => {
            const head = document.querySelector('#syspage .syshead'), t = head.querySelector('h1, h2'), w = head.querySelector('.switchwrap'), s = document.getElementById('sysswitch');
            const tr = t.getBoundingClientRect(), wr = w.getBoundingClientRect(), sr = s.getBoundingClientRect(), hr = head.getBoundingClientRect();
            return { titleRight: tr.right, titleH: tr.height, wrapLeft: wr.left, wrapRight: wr.right, wrapH: wr.height, headH: hr.height, sw: sr.width, sh: sr.height, clip: t.scrollWidth > t.clientWidth + 1, vw: window.innerWidth };
          });
          const msg = what + ', ' + name + ' at ' + width + ' px: ' + JSON.stringify(m);
          assert(m.wrapLeft >= m.titleRight - 1, 'the switch is beside the title: ' + msg);
          assert(m.headH <= Math.max(m.titleH, m.wrapH) + 1, 'the title and the switch share one row: ' + msg);
          assert(m.sw >= 43.5 && m.sh >= 43.5 && m.wrapRight <= m.vw + 1, 'the switch is 44 px at least and in the window: ' + msg);
          assert(!m.clip, 'the title is not cut: ' + msg);
        }
      }
      await page.setViewportSize(was);
    }
    async function slidersApart(widths, what) {
      const was = page.viewportSize();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await go(page, 'shape/picture');
        await page.waitForSelector('#picturescreen #mo');
        const rows = await page.$$eval('#picturescreen .slider', (cs) => cs.map((c) => { const l = c.querySelector('label'), b = c.getBoundingClientRect();
          return { name: l.firstChild.textContent, labelTop: l.getBoundingClientRect().top, barBottom: c.querySelector('input').getBoundingClientRect().bottom, top: b.top, bottom: b.bottom }; }));
        assert.deepStrictEqual(rows.map((r) => r.name), ['Opacity', 'Size', 'Position X', 'Position Y']);
        for (let i = 1; i < rows.length; i++) {
          assert(rows[i].top - rows[i - 1].bottom >= 11.5 && rows[i].labelTop - rows[i - 1].barBottom >= 11.5, what + ': ' + rows[i].name + ' has space above it at ' + width + ' px: ' + JSON.stringify(rows.slice(i - 1, i + 1)));
        }
      }
      await page.setViewportSize(was);
    }
    async function modeShowsWhole(widths, what) {
      const was = page.viewportSize();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await sys('Screen output');
        await page.waitForSelector('#screenmode');
        const r = await page.$eval('#screenmode', (sel) => {
          const cs = getComputedStyle(sel), probe = document.createElement('span');
          probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + cs.font + ';text-transform:' + cs.textTransform + ';letter-spacing:' + cs.letterSpacing;
          probe.textContent = sel.options[0].text; document.body.appendChild(probe);
          const need = probe.getBoundingClientRect().width; probe.remove();
          return { w: sel.getBoundingClientRect().width, need, text: sel.options[0].text };
        });
        assert(r.w >= r.need + 40, what + ': the first option is shown whole at ' + width + ' px (' + Math.round(r.w) + ' px for ' + Math.round(r.need) + ' px of text and the arrow): ' + r.text);
      }
      await page.setViewportSize(was);
    }
    const TITLE_PAGES = ['Streams', 'OSC', 'Network', 'Projectors', 'MIDI controller', 'DMX lighting desk', 'Remote support', 'NDI® discovery server', 'Projection mapping', 'Shaders and Vibes'];
    const moduleIsOn = async (id) => (await get('/api/modules')).modules.some((m) => m.id === id && m.enabled);
    // Switching off with the page's switch: the page then shows only the description and the big button
    async function switchOff(name) {
      await page.click('#sysswitch');
      await page.waitForSelector('#sysoff');
      await page.waitForFunction(() => /Switched off/.test(document.getElementById('msg').textContent));
      assert.strictEqual(await page.getAttribute('#sysswitch', 'aria-checked'), 'false', name + ' is off');
      assert.strictEqual(await page.textContent('#syspage .syshead :is(h1, h2)'), name, 'switching off keeps the ' + name + ' page open');
    }
    // The page's switch: off shows only the description and one big button; switching on keeps the person there
    async function switchOn(name) {
      assert.strictEqual(await page.getAttribute('#sysswitch', 'aria-checked'), 'false', name + ' starts off');
      assert.strictEqual(await page.textContent('#sysswitchlabel'), 'Off');
      assert(/Your settings are kept/.test(await page.textContent('#sysoff')), name + ': the off page says the settings are kept');
      assert.strictEqual(await page.textContent('#sysswitchon'), 'Switch on ' + name);
      await page.click('#sysswitchon');
      await page.waitForSelector('#sysswitch[aria-checked="true"]');
      await page.waitForFunction(() => /Switched on/.test(document.getElementById('msg').textContent));
      assert.strictEqual(await page.textContent('#sysswitchlabel'), 'On');
      assert.strictEqual(await page.textContent('#syspage .syshead :is(h1, h2)'), name, 'switching on keeps the ' + name + ' page open');
    }

    // The Transition is on Play > Pads, under the pads (D72). Crossfade can be chosen (it used to be greyed out as
    // "soon"); the box keeps it and the picker shows it
    await go(page, 'play/pads');
    await page.waitForSelector('#transitioncard');
    await page.click('#transitioncard button:has-text("Crossfade")');
    await pollFor(page, () => fetch('/api/status').then((r) => r.json()).then((j) => j.mix.transition === 'crossfade'));
    await page.waitForSelector('button.on:has-text("Crossfade")');
    {
      // a slow status answer: the chosen transition is still the one shown as chosen once the answer is in
      const slow = async (route) => { await new Promise((r) => setTimeout(r, 600)); await route.continue().catch(() => {}); };
      await page.route('**/api/status', slow);
      await page.click('button:has-text("Wipe from right")');
      await page.waitForSelector('button.on:has-text("Wipe from right")', { timeout: 5000 })
        .catch(async () => { throw new Error('a slow status leaves the old transition shown as chosen: ' + await page.textContent('#transitioncard button.on')); });
      await page.unroute('**/api/status', slow);
    }
    for (const [label, value] of [['Wipe from left', 'wipe-from-left'], ['Wipe from bottom', 'wipe-from-bottom'], ['Slide off left', 'slide-left'], ['Slide off down', 'slide-down']]) {
      await page.click('button:has-text("' + label + '")');
      await pollFor(page, (v) => fetch('/api/status').then((r) => r.json()).then((j) => j.mix.transition === v), undefined, value);
      await page.waitForSelector('button.on:has-text("' + label + '")');
    }
    // A box that gave up on the transition says why under the picker, in words that stay inside a phone's width, and
    // Try again does what choosing the transition again does. (The box's answer is given a reason here: nothing in
    // the harness is slow enough to make one.)
    {
      const why = '2 stills in a row took over a second (1.2, 1.4); dipping to black instead. The node tries again in 5 minutes, or at once when the transition is chosen again';
      assert.strictEqual(await page.locator('#mixfallback').count(), 0, 'nothing is said while the box does the transition');
      let giveUp = true;
      await page.route('**/api/status', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (giveUp) body.mix.fallback = why;
        await route.fulfill({ response, json: body });
      });
      const before = page.viewportSize();
      await page.setViewportSize({ width: 320, height: before.height });
      await page.waitForSelector('#mixfallbackwhy', { timeout: 15000 });        // the card follows the poll: nothing is pressed
      assert.strictEqual(await at(page), 'play/pads', 'the reason is under the pads, where the transition is chosen');
      assert.strictEqual(await page.textContent('#mixfallbackwhy'), 'This node is not doing that transition now: ' + why + '.');
      const fits = await page.evaluate(() => {
        const box = document.getElementById('mixfallback').getBoundingClientRect(), text = document.getElementById('mixfallbackwhy').getBoundingClientRect();
        return { right: Math.max(box.right, text.right), wide: window.innerWidth, page: document.documentElement.scrollWidth };
      });
      assert(fits.right <= fits.wide && fits.page <= fits.wide, 'the reason sticks out at 320 px: ' + JSON.stringify(fits));
      // Press Try again while the box still gives its reason. Letting go of the reason first (giveUp = false) before the
      // press let a status poll in between draw the card anew without the button (followFallback), and the press then
      // found nothing to press for 30 s (CI, 2026-11-02). The request and the press are awaited together, so a failed
      // press is this step's failure and not a request wait that nobody awaits.
      const [sent] = await Promise.all([
        page.waitForRequest((r) => r.url().endsWith('/api/mix') && r.method() === 'POST'),
        page.click('#mixretry'),
      ]);
      giveUp = false;
      assert.deepStrictEqual(JSON.parse(sent.postData()), { transition: 'slide-down', duration: (await get('/api/status')).mix.duration });
      await page.waitForFunction(() => !document.getElementById('mixfallback'));
      await page.unroute('**/api/status');
      await page.setViewportSize(before);
    }
    // The Mix card says a shader pad still cuts on a node that cuts (mix.shader_cut), and says nothing otherwise.
    {
      let cuts = true;
      await page.route('**/api/status', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (cuts) body.mix.shader_cut = 'On this node a shader pad still arrives with a cut, whatever is chosen here.';
        else delete body.mix.shader_cut;
        await route.fulfill({ response, json: body });
      });
      await page.click('#transitioncard button:has-text("Crossfade")');
      await page.waitForSelector('#mixshadercut', { timeout: 15000 });
      assert.strictEqual(await page.textContent('#mixshadercut'), 'On this node a shader pad still arrives with a cut, whatever is chosen here.');
      cuts = false;
      await page.waitForFunction(() => !document.getElementById('mixshadercut'), null, { timeout: 15000 });
      await page.unroute('**/api/status');
    }
    await page.click('button:has-text("Dip to black")');
    await pollFor(page, () => fetch('/api/status').then((r) => r.json()).then((j) => j.mix.transition === 'dip'));
    await page.waitForSelector('button.on:has-text("Dip to black")');
    // Shape > Picture (what Mix held): drag a slider and check the throttle keeps request count sane
    await go(page, 'shape/picture');
    await page.waitForSelector('#mo');
    let controlCalls = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/control') && r.method() === 'POST') controlCalls++; });
    await page.evaluate(() => {
      const el = document.getElementById('mo');
      for (let v = 100; v >= 20; v--) { el.value = v; el.dispatchEvent(new Event('input')); }
      el.dispatchEvent(new Event('change'));
    });
    await page.waitForTimeout(400);
    assert(controlCalls > 0 && controlCalls < 10, 'expected throttled slider requests, got ' + controlCalls);
    if (shots) await page.screenshot({ path: path.join(shots, '3-mix.png') });
    await page.click('text=90°');
    await page.click('text=Reset mix');

    // The output (D128), on Screen output and under The node on Now: the connector chosen, and the AV output turned on
    // after its costs are read (the node's answers routed: the harness has no screens of its own)
    {
      let od = { saved: 'auto', using: 'HDMI-A-1', why: '', note: '',
        outputs: [{ connector: 'HDMI-A-1', label: 'HDMI 1', kind: 'hdmi', connected: true, modes: [], card: 'card1', saved: false, using: true },
          { connector: 'Composite-1', label: 'AV (composite)', kind: 'composite', connected: false, modes: [], card: 'card1', saved: false, using: false }],
        av: { supported: true, why: '', enabled: false, active: false, restart_needed: false, norm: 'NTSC', norms: ['NTSC', 'PAL'], default_norm: 'NTSC', hdmi_off: true,
          costs: ['Turning the AV output on switches the HDMI outputs off on this model.', 'A restart of the node is needed to turn it on or off.'], helper: true } };
      const sent = [];
      let failNext = false;
      const outRoute = async (route) => {
        const req = route.request();
        if (req.method() === 'POST' && failNext) { failNext = false; return route.fulfill({ status: 409, json: { error: 'That output is not listed' } }); }
        if (req.method() === 'POST') {
          const b = JSON.parse(req.postData() || '{}');
          sent.push([req.url().replace(/^.*\/api/, '/api'), b]);
          if (b.output) od = Object.assign({}, od, { saved: b.output });
          if ('enable' in b) od = Object.assign({}, od, { av: Object.assign({}, od.av, { enabled: b.enable, restart_needed: true, norm: b.norm || od.av.norm }), changed: true, note: 'The AV output is on in the boot files. A restart of the node is needed.' });
        }
        await route.fulfill({ json: od });
      };
      await page.route('**/api/output', outRoute);
      await page.route('**/api/output/av', outRoute);
      await sys('Screen output');
      await page.waitForSelector('#outputline:text-is("In use: HDMI 1, chosen automatically.")', { timeout: 15000 });
      await page.selectOption('#outputpick', 'Composite-1');
      await page.click('#outputuse');
      await page.waitForFunction(() => /next start/.test(document.getElementById('outputmsg').textContent), null, { timeout: 8000 });
      assert.deepStrictEqual(sent[0], ['/api/output', { output: 'Composite-1' }], 'Use sends the connector chosen');
      // Not now sends nothing
      await page.click('#outputav');
      await page.waitForSelector('#confirmrow');
      await page.click('#confirmrow button:text-is("Not now")');
      await page.waitForSelector('#confirmrow', { state: 'detached' });
      assert.strictEqual(sent.length, 1, 'Not now sends nothing');
      await page.selectOption('#outputavnorm', 'PAL');
      await page.click('#outputav');
      await page.waitForSelector('#confirmrow');
      assert.match(await page.textContent('#confirmrow'), /HDMI outputs off/, 'the costs are read before the AV output is turned on');
      assert.match(await page.textContent('#confirmrow'), /over the network/, 'and that the panel still works over the network');
      await page.click('#confirmrow button:text-is("Turn it on")');
      await page.waitForSelector('#outputavrestart', { timeout: 8000 });
      assert.deepStrictEqual(sent[1], ['/api/output/av', { enable: true, confirm: 'av', norm: 'PAL' }], 'the AV output is sent with the confirm and the standard');
      assert.strictEqual(await page.textContent('#outputavstate'), 'On after the next restart.');
      // turning it off says HDMI comes back, and sends enable false with the confirm
      await page.click('#outputav');
      await page.waitForSelector('#confirmrow');
      assert.match(await page.textContent('#confirmrow'), /HDMI output comes back/, 'turning it off says HDMI comes back after the restart');
      await page.click('#confirmrow button:text-is("Turn it off")');
      await page.waitForSelector('#outputav:text-is("Turn the AV output on")', { timeout: 8000 });
      assert.deepStrictEqual(sent[2], ['/api/output/av', { enable: false, confirm: 'av' }], 'turning it off sends enable false with the confirm');
      // a refusal is said in the card, and the card is read again
      failNext = true;
      await page.selectOption('#outputpick', 'HDMI-A-1');
      await page.click('#outputuse');
      await page.waitForSelector('#outputmsg.err:text-is("That output is not listed.")', { timeout: 8000 });
      assert(!(await page.isDisabled('#outputuse')), 'after a refusal the card is drawn again, its button ready');
      // no AV output on this node: its reason and no switch; no system helper: nothing to write
      od = Object.assign({}, od, { av: { supported: false, why: 'This model has no AV output the node can switch' } });
      await sys('Screen output');
      await page.waitForSelector('#outputavwhy:text-is("This model has no AV output the node can switch.")', { timeout: 15000 });
      assert.strictEqual(await page.locator('#outputav').count(), 0, 'no switch where the AV output is not supported');
      od = Object.assign({}, od, { av: { supported: true, why: '', enabled: false, active: false, restart_needed: false, norm: 'NTSC', norms: ['NTSC'], default_norm: 'NTSC', hdmi_off: true, costs: [], helper: false } });
      await sys('Screen output');
      await page.waitForSelector('#outputavhelper', { timeout: 15000 });
      assert.strictEqual(await page.locator('#outputav').count(), 0, 'no switch without the system helper');
      od = Object.assign({}, od, { av: Object.assign({}, od.av, { restart_needed: true }) });      // a change waiting for a restart, for Now
      await go(page, 'now/now');
      await page.waitForSelector('#nownode-output', { timeout: 40000 });
      assert.match(await page.textContent('#nownode-output .navstate'), /^HDMI 1 \u00b7 the AV output needs a restart$/, 'The node on Now says the output and the restart');
      await page.unroute('**/api/output', outRoute);
      await page.unroute('**/api/output/av', outRoute);
    }
    // Render nodes: the page says when a cue was sent and when the node went back from a picture in its own words
    // ("2 min ago", "30 s ago"; the controllers' card says "2 minutes ago" and "just now"). The node's answer is
    // changed on the way: one render node with a cue sent 125 s ago, and a picture gone 30 s ago.
    {
      const withNode = async (route) => {
        const res = await route.fetch(); const d = await res.json();
        d.nodes = [{ id: 'agotest', name: 'Ago test', host: '192.168.1.9', port: 7400, profile: 'generic', picture: 'none', showing: false, error: null,
          last_address: '/cue/1', last_sent_ago: 125, ndi: '', ndi_name: '', still: 0 }];
        d.back = { node: 'Ago test', ago: 30, why: 'its picture went', to: 'the clip again' };
        await route.fulfill({ response: res, json: d });
      };
      await page.route('**/api/render', withNode);
      await sys('Render nodes');
      await page.waitForSelector('.render-entry', { timeout: 15000 });
      assert.match(await page.textContent('.render-entry'), /Last cue: \/cue\/1, sent 2 min ago/, 'a cue sent 125 s ago, in the page\'s words');
      assert.match(await page.textContent('#renderback'), /picture 30 s ago: /, 'a picture gone 30 s ago, in the page\'s words');
      await page.unroute('**/api/render', withNode);
    }
    // Setup: the index (three groups, a row each), the folded list of what is not built, then each page
    await sysIndex();
    await page.waitForSelector('h1#wstitle:text-is("Setup")');
    assert.deepStrictEqual(await page.$$eval('.navhead', (hs) => hs.map((x) => x.textContent)), ['Everyday', 'Show tools', 'This node']);
    assert.deepStrictEqual(await page.$$eval('.navname', (ns) => ns.map((x) => x.textContent)), ['Health', 'Projectors', 'Room', 'Schedule', 'Shaders and Vibes', 'People and codes', 'Sound',
      'At power-up', 'Streams', 'NDI\u00ae input', 'Render nodes', 'Sound reactivity', 'NDI\u00ae discovery server', 'Projection mapping', 'Graphics', 'Nodes in step', 'MIDI controller', 'DMX lighting desk', 'OSC',
      'Network', 'Screen output', 'Updates', 'Remote support', 'Nodes on this network', 'Secure connection', 'Backup and reset', 'Look', 'Save as an app', 'About and power'], 'the rows a full-access device sees');
    const low = await page.$$eval('.navrow', (rs) => rs.filter((r) => r.getBoundingClientRect().height < 56).map((r) => r.textContent));
    assert.deepStrictEqual(low, [], 'every row is at least 56 px high');
    assert.strictEqual(await page.textContent('#notbuilt summary'), 'Not built yet (4)');
    assert(!(await page.isVisible('#notbuilt >> text=AES67 and Dante audio')), 'the list of what is not built starts folded');
    await page.click('#notbuilt summary');
    assert(await page.isVisible('#notbuilt >> text=AES67 and Dante audio'), 'AES67 and Dante audio is listed as not built yet');
    assert(await page.isVisible('#notbuilt >> text=Dante devices interoperate through AES67 mode'), 'with its description');
    assert.strictEqual(await page.locator('#notbuilt >> text=NDI').count(), 0, 'the NDI input is built: it has a row of its own');
    assert.strictEqual(await page.locator('#notbuilt button').count(), 0, 'what is not built has no switch');
    await page.click('#notbuilt summary');
    await page.waitForFunction(() => document.querySelector('#nav-health .navstate').textContent.length > 8, null, { timeout: 8000 });   // the box's name and "all well", or the worst problem
    await chip('Network', 'Off');
    await chip('At power-up', 'Off');
    await fitsCard('.card', 'System index');
    await fitsPhone('System index');
    // Graphics (D129, slice 2): Play > Graphics, opened from its row of the Setup index as Mapping is. A text is typed (the
    // node previews the line as typed and keeps nothing), sent, hidden and shown, set (a font, a place, an outline, saved
    // lines), a logo file is uploaded (a PNG kept, a text file refused in words), chosen by a logo graphic and deleted
    // from under it, Hide all hides everything and a Show brings it back, and a ninth graphic is refused. The harness
    // draws to no screen and has a stand-in for the picture helper; tests/test_graphics.py and tests/test_raster.py hold
    // the engine, the routes and the real program.
    {
      await chip('Graphics', 'Set up');
      assert(/No graphics yet/.test(await page.textContent(rowOf('Graphics') + ' .navstate')), 'the row says there is nothing yet');
      await sys('Graphics');
      assert.strictEqual(await at(page), 'play/graphics', 'Graphics is a screen of Play, opened from its row');
      await page.waitForSelector('#graphicaddtext');
      assert.strictEqual(await page.textContent('#graphicsstatus'), 'No graphics yet');
      assert(await page.isDisabled('#graphicshideall'), 'nothing to hide yet');
      await fitsCard('#graphicscard, #logofilescard', 'Graphics');
      await fitsPhone('Graphics');
      const previews = [];
      page.on('request', (r) => { if (r.url().includes('/api/graphics/preview.png')) previews.push({ method: r.method(), url: decodeURIComponent(r.url()), body: r.postData() || '' }); });
      await page.click('#graphicaddtext');
      await page.waitForSelector('#graphic-1-text');
      assert.strictEqual(await page.textContent('#graphic-1-state'), 'Off');
      assert.strictEqual(await page.getAttribute('#graphic-1-settings', 'open'), '', 'a graphic that was just added has its settings open');
      await page.fill('#graphic-1-text', 'NEXT UP: DJ MARA');
      await page.waitForFunction(() => { const i = document.getElementById('graphic-1-preview'); return i && i.complete && i.naturalWidth > 0 && !i.classList.contains('none'); }, null, { timeout: 10000 });
      assert(previews.some((p) => p.method === 'POST' && /NEXT UP: DJ MARA/.test(p.body)), 'the preview is of the line as typed, in the body: ' + JSON.stringify(previews));
      assert(!previews.some((p) => /NEXT UP|text=/.test(p.url)), 'and the line is never in the address (the access log keeps addresses): ' + JSON.stringify(previews));
      let gfx = await get('/api/graphics');
      assert.deepStrictEqual([gfx.items[0].text.value, gfx.items[0].on, gfx.showing], ['', false, 0], 'typing keeps nothing and shows nothing');
      await page.click('#graphic-1-send');
      await page.waitForFunction(() => document.getElementById('graphic-1-state').textContent === 'On the screen', null, { timeout: 10000 });
      gfx = await get('/api/graphics');
      assert.deepStrictEqual([gfx.items[0].text.value, gfx.items[0].on, gfx.showing], ['NEXT UP: DJ MARA', true, 1], 'Send keeps the line and shows it');
      assert.strictEqual(await page.textContent('#graphicsstatus'), '1 graphic on the screen');
      assert.strictEqual((await get('/api/status')).graphics_on, 1, 'every role\'s status says how many are on');
      assert.strictEqual(await page.getAttribute('#graphic-1-show', 'aria-pressed'), 'true');
      assert.strictEqual(await page.textContent('#graphic-1-show'), 'Hide');
      await page.click('#graphic-1-show');
      await page.waitForFunction(() => document.getElementById('graphic-1-state').textContent === 'Off' && document.getElementById('graphic-1-show').textContent === 'Show');
      assert.strictEqual((await get('/api/graphics')).showing, 0, 'the same button hides it');
      await page.click('#graphic-1-show');
      await page.waitForFunction(() => document.getElementById('graphic-1-state').textContent === 'On the screen', null, { timeout: 10000 });
      // its settings: a font with one weight has no weight slider, one with many has; a place; an outline and its width
      await page.selectOption('#graphic-1-font', 'oswald');
      await page.waitForSelector('#graphic-1-weight', { timeout: 8000 });
      await page.selectOption('#graphic-1-font', 'bebas-neue');
      await page.waitForFunction(() => !document.getElementById('graphic-1-weight') && document.getElementById('graphic-1-font').value === 'bebas-neue', null, { timeout: 8000 });
      assert.strictEqual((await get('/api/graphics')).items[0].text.font, 'bebas-neue');
      assert.strictEqual(await page.inputValue('#graphic-1-text'), 'NEXT UP: DJ MARA', 'what is typed survives a change of font');
      await page.click('#graphic-1-anchor-tl');
      await page.waitForFunction(() => document.getElementById('graphic-1-anchor-tl').getAttribute('aria-pressed') === 'true' && document.getElementById('graphic-1-anchor-bc').getAttribute('aria-pressed') === 'false');
      await page.click('#graphic-1-outline');
      await page.waitForSelector('#graphic-1-outlinewidth', { timeout: 8000 });
      const slid = await page.evaluate(() => { const r = document.getElementById('graphic-1-size'); r.value = '20'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return r.value; });
      assert.strictEqual(slid, '20');
      await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].text.size === 20, 8000);
      gfx = await get('/api/graphics');
      assert.deepStrictEqual([gfx.items[0].place.anchor, gfx.items[0].text.outline.on, gfx.items[0].text.size], ['tl', true, 20]);
      assert.strictEqual(await page.inputValue('#graphic-1-size'), '20', 'a slider that was moved stays where it was put (the card is not drawn again under the hand)');
      // saved lines: kept, then one tap sends it
      await page.fill('#graphic-1-newline', 'THANK YOU, SASKATOON');
      await page.press('#graphic-1-newline', 'Enter');
      await page.waitForSelector('#graphic-1-line-0');
      await page.click('#graphic-1-line-0');
      await page.waitForFunction(() => document.getElementById('graphic-1-text').value === 'THANK YOU, SASKATOON', null, { timeout: 8000 });
      assert.strictEqual((await get('/api/graphics')).items[0].text.value, 'THANK YOU, SASKATOON', 'a saved line goes to the screen with one tap');
      // the words for what does not exist yet
      assert(/Keys and effects, and showing it over or as one source, come in later releases/.test(await page.textContent('#graphic-1-settings')), 'keys and effects are said to come later, not offered');
      assert.strictEqual(await page.locator('#graphic-1-settings :is([id*="chroma"], [id*="luma"])').count(), 0, 'and there is no control for them');
      // motion (slice 3). The harness's player is classic mpv: None, Fade and Typewriter (stepped), Scroll and Crawl greyed out with the reason.
      assert.strictEqual(await page.locator('#graphic-1-motion button').count(), 5, 'five motions are listed');
      for (const k of ['none', 'fade', 'typewriter']) assert(await page.isEnabled('#graphic-1-motion-' + k), k + ' is offered on a node without the New renderer');
      for (const k of ['scroll', 'crawl']) {
        assert(await page.isDisabled('#graphic-1-motion-' + k), k + ' is greyed out');
        assert.strictEqual(await page.getAttribute('#graphic-1-motion-' + k, 'title'), 'Needs the New renderer.');
      }
      assert.strictEqual(await page.getAttribute('#graphic-1-motion-none', 'aria-pressed'), 'true');
      assert.strictEqual(await page.textContent('#graphic-1-motionnote'), 'This node draws graphics without the New renderer: only None, Fade and Typewriter, with steps.');
      assert(await page.isDisabled('#graphic-1-replay'), 'with no motion there is nothing to replay');
      const motionPosts = [];
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/graphics')) motionPosts.push(JSON.parse(r.postData() || '{}')); });
      await page.click('#graphic-1-motion-fade');
      await page.waitForSelector('#graphic-1-fadein');
      assert.strictEqual(await page.getAttribute('#graphic-1-motion-fade', 'aria-pressed'), 'true');
      assert.strictEqual((await get('/api/graphics')).items[0].motion.kind, 'fade');
      assert(/fades in when it is shown/.test(await page.textContent('#graphic-1-motionhint')), 'what the motion does is said');
      assert.strictEqual(await page.locator('#graphic-1-speed, #graphic-1-loop').count(), 0, 'a fade has no speed and no loop');
      const moveSlider = (id, v) => page.evaluate(([i, x]) => { const r = document.getElementById(i); r.value = String(x); r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return r.value; }, [id, v]);
      await moveSlider('graphic-1-fadein', 2.5);
      await moveSlider('graphic-1-fadeout', 1.5);
      await pollFor(page, async () => { const m = (await fetch('/api/graphics').then((r) => r.json())).items[0].motion; return m.seconds === 2.5 && m.out === 1.5; }, 8000);
      assert.strictEqual(await page.textContent('label[for="graphic-1-fadein"] .k'), '2.5 s', 'the time is said in seconds');
      await page.waitForFunction(() => !document.getElementById('graphic-1-replay').disabled, null, { timeout: 8000 });
      motionPosts.length = 0;
      await page.click('#graphic-1-replay');
      await page.waitForFunction(() => true);
      assert.deepStrictEqual(motionPosts.map((b) => Object.keys(b).sort().join()), ['id,replay'], 'Replay sends one replay of that graphic');
      assert.strictEqual(motionPosts[0].replay, true);
      assert.strictEqual(await post('/api/graphics', { id: (await get('/api/graphics')).items[0].id, set: { motion: { kind: 'crawl' } } }), 400, 'and the node refuses a crawl in words');
      await page.click('#graphic-1-motion-typewriter');
      await page.waitForSelector('#graphic-1-typetime');
      assert.strictEqual(await page.locator('#graphic-1-fadein, #graphic-1-fadeout').count(), 0, 'the fade times go with the fade');
      await moveSlider('graphic-1-typetime', 4);
      await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].motion.seconds === 4, 8000);
      // the same screen on a node with the New renderer's stage (the harness switches on the file): all five, speed and loop
      const stageFile = path.join(path.dirname(info.midi_dir), 'gpu-stage');
      require('fs').writeFileSync(stageFile, '');
      try {
        await go(page, 'play/pads');
        await go(page, 'play/graphics');
        await page.waitForSelector('#graphic-1-motion');
        for (const k of ['none', 'fade', 'typewriter', 'scroll', 'crawl']) assert(await page.isEnabled('#graphic-1-motion-' + k), k + ' is offered on a node with the New renderer');
        assert.strictEqual(await page.locator('#graphic-1-motionnote').count(), 0, 'and there is no note about steps');
        // the position selector keeps what is stored through every motion change, and says what a moving one makes of it
        await page.click('#graphic-1-anchor-tl');
        await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].place.anchor === 'tl', 8000);
        await page.click('#graphic-1-motion-crawl');
        await page.waitForSelector('#graphic-1-speed');
        assert.strictEqual(await page.getAttribute('#graphic-1-anchor-tl', 'aria-pressed'), 'true', 'the selector still shows the stored place after the motion changed');
        assert.strictEqual((await get('/api/graphics')).items[0].place.anchor, 'tl');
        assert(/only the row counts/.test(await page.textContent('#graphic-1-anchorhint')), 'a crawl says that only the row counts');
        assert(await page.isDisabled('#graphic-1-x') && !(await page.isDisabled('#graphic-1-y')), 'the nudge across does nothing for a crawl, the nudge down does');
        await page.click('#graphic-1-anchor-br');
        await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].place.anchor === 'br', 8000);
        assert.strictEqual(await page.getAttribute('#graphic-1-anchor-br', 'aria-pressed'), 'true');
        assert.strictEqual(await page.getAttribute('#graphic-1-anchor-tl', 'aria-pressed'), 'false');
        // a card refresh (a GET) that was asked before a tap and answers after it must not draw the old place again
        {
          // (the test looks at the box from outside the page: a look from inside would be held too)
          const origin = new URL(page.url()).origin;
          const peek = async () => (await page.request.get(origin + '/api/graphics')).json();
          const until = async (ok) => { for (let i = 0; i < 160; i++) { if (ok(await peek())) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('the box did not get there'); };
          let held = 0, release = null;
          const gate = new Promise((res) => { release = res; });
          await page.route('**/api/graphics', async (route) => {
            if (route.request().method() === 'GET' && held === 0) {
              held++;
              const resp = await route.fetch();               // answered now, with the place as it is now ...
              await gate;                                      // ... and delivered after the next tap
              await route.fulfill({ response: resp });
            } else await route.continue();
          });
          await page.click('#graphic-1-anchor-tl');
          await until((g) => g.items[0].place.anchor === 'tl');
          const wasOn = (await peek()).controllers_text;
          await page.click('#graphicsctl');                    // its answer is followed by a GET of the card: the one held
          await page.waitForFunction(() => true);
          for (let i = 0; i < 100 && held === 0; i++) await new Promise((r) => setTimeout(r, 50));
          assert.strictEqual(held, 1, 'a refresh of the card was held');
          await page.click('#graphic-1-anchor-br');
          await until((g) => g.items[0].place.anchor === 'br');
          release();
          await new Promise((r) => setTimeout(r, 2000));
          assert.strictEqual((await peek()).items[0].place.anchor, 'br');
          assert.strictEqual(await page.getAttribute('#graphic-1-anchor-br', 'aria-pressed'), 'true', 'the selector shows the last tap, not the older refresh');
          assert.strictEqual(await page.getAttribute('#graphic-1-anchor-tl', 'aria-pressed'), 'false');
          await page.unroute('**/api/graphics');
          if (wasOn !== (await peek()).controllers_text) await page.click('#graphicsctl');    // the Owner's switch as it was
          await until((g) => g.controllers_text === wasOn);
        }
        await page.click('#graphic-1-motion-scroll');
        await page.waitForFunction(() => { const n = document.getElementById('graphic-1-anchorhint'); return n && /only the column counts/.test(n.textContent); }, null, { timeout: 8000 });
        assert(/only the column counts/.test(await page.textContent('#graphic-1-anchorhint')));
        assert(await page.isDisabled('#graphic-1-y') && !(await page.isDisabled('#graphic-1-x')));
        assert.strictEqual(await page.getAttribute('#graphic-1-anchor-br', 'aria-pressed'), 'true');
        await page.click('#graphic-1-motion-fade');
        await page.waitForSelector('#graphic-1-fadein');
        assert.strictEqual(await page.locator('#graphic-1-anchorhint').count(), 0, 'the note goes with the moving motion');
        assert(!(await page.isDisabled('#graphic-1-x')) && !(await page.isDisabled('#graphic-1-y')), 'both nudges are back');
        assert.strictEqual(await page.getAttribute('#graphic-1-anchor-br', 'aria-pressed'), 'true', 'and the place is as it was left');
        await page.click('#graphic-1-motion-crawl');
        await page.waitForSelector('#graphic-1-speed');
        assert.strictEqual(await page.locator('#graphic-1-typetime').count(), 0);
        assert(/like a ticker/.test(await page.textContent('#graphic-1-motionhint')));
        await moveSlider('graphic-1-speed', 40);
        await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].motion.speed === 40, 8000);
        assert.strictEqual(await page.textContent('label[for="graphic-1-speed"] .k'), '40% of the screen a second');
        assert.strictEqual(await page.getAttribute('#graphic-1-loop', 'aria-checked'), 'false');
        await page.click('#graphic-1-loop');
        await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].motion.loop === true, 8000);
        await page.click('#graphic-1-motion-scroll');
        await page.waitForSelector('#graphic-1-speed');
        assert.strictEqual((await get('/api/graphics')).items[0].motion.kind, 'scroll');
        assert(/rises from the bottom/.test(await page.textContent('#graphic-1-motionhint')));
        await fitsCard('#graphicscard', 'Graphics, motion open');
        await fitsPhone('Graphics, motion open');
      } finally {
        require('fs').unlinkSync(stageFile);
      }
      // the stage went again (a node that fell back to classic): the scroll chosen is kept and said to be shown still
      await go(page, 'play/pads');
      await go(page, 'play/graphics');
      await page.waitForSelector('#graphic-1-motionstill');
      assert(/cannot draw scroll\. It is shown still/.test(await page.textContent('#graphic-1-motionstill')));
      assert(await page.isDisabled('#graphic-1-replay'), 'a motion this node cannot draw is not replayed');
      assert.strictEqual((await get('/api/graphics')).items[0].motion.kind, 'scroll', 'and it is kept');
      await page.click('#graphic-1-motion-none');
      await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[0].motion.kind === 'none', 8000);
      await fitsCard('#graphicscard', 'Graphics, settings open');
      await fitsPhone('Graphics, settings open');
      // logo files: a text file is refused in words, a PNG is kept and gets a thumbnail
      const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await page.setInputFiles('#logopick', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
      await page.waitForFunction(() => /Only PNG, JPEG and SVG pictures are accepted/.test(document.getElementById('logoresult').textContent), null, { timeout: 8000 });
      assert.strictEqual(await page.locator('#logofiles .logorow').count(), 0, 'a refused file is not kept');
      await page.setInputFiles('#logopick', { name: 'mara-logo.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForSelector('#logofile-0');
      assert(/mara-logo\.png is stored as mara-logo\.png \(1 x 1\)/.test(await page.textContent('#logoresult')), 'what was kept is said: ' + await page.textContent('#logoresult'));
      await page.waitForFunction(() => { const i = document.querySelector('#logofile-0 img.logothumb'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 });
      await fitsCard('#logofilescard', 'Logo files');
      // a logo graphic chooses it, shows it, and loses it when the file is deleted
      await page.click('#graphicaddlogo');
      await page.waitForSelector('#graphic-2-file');
      assert.strictEqual(await page.textContent('#graphic-2-state'), 'Off');
      await page.selectOption('#graphic-2-file', 'mara-logo.png');
      await pollFor(page, async () => (await fetch('/api/graphics').then((r) => r.json())).items[1].logo.file === 'mara-logo.png', 8000);
      await page.click('#graphic-2-show');
      await page.waitForFunction(() => document.getElementById('graphic-2-state').textContent === 'On the screen', null, { timeout: 10000 });
      assert.strictEqual((await get('/api/graphics')).showing, 2);
      assert.strictEqual(await page.textContent('#graphicsstatus'), '2 graphics on the screen');
      assert(/used by 1 graphic/.test(await page.textContent('#logofile-0')), 'a file says what uses it');
      await page.click('#logofile-0-delete');
      await page.waitForSelector('#confirmrow:has-text("Delete mara-logo.png?")');
      assert(/1 graphic uses it and will be taken off the screen/.test(await page.textContent('#confirmrow')), 'the question says what the deletion costs');
      await page.click('#confirmyes');
      await page.waitForFunction(() => /not in the graphics store/.test(document.getElementById('graphic-2-state').textContent), null, { timeout: 10000 });
      assert.strictEqual((await get('/api/graphics')).files.length, 0);
      // Hide all: everything is hidden, each keeps its own switch, and a Show brings the stage back
      await page.click('#graphicshideall');
      await page.waitForFunction(() => /Hidden with Hide all/.test(document.getElementById('graphicsstatus').textContent));
      gfx = await get('/api/graphics');
      assert.deepStrictEqual([gfx.on, gfx.showing, gfx.items[0].on], [false, 0, true]);
      assert.strictEqual((await get('/api/status')).graphics_on, 0);
      assert(await page.isDisabled('#graphicshideall'));
      assert.strictEqual(await page.textContent('#graphic-1-show'), 'Show');
      await page.click('#graphic-1-show');
      await page.waitForFunction(() => document.getElementById('graphic-1-state').textContent === 'On the screen' && document.getElementById('graphicsstatus').textContent === '1 graphic on the screen', null, { timeout: 10000 });
      // a graphic is removed with the question in place
      await page.click('#graphic-2-remove');
      await page.waitForSelector('#confirmrow:has-text("Take")');
      await page.click('#confirmyes');
      await page.waitForFunction(() => !document.getElementById('graphic-2'));
      assert.strictEqual((await get('/api/graphics')).items.length, 1);
      // up to eight
      for (let i = 0; i < 7; i++) assert.strictEqual(await post('/api/graphics', { add: 'text' }), 200);
      await go(page, 'play/pads');
      await go(page, 'play/graphics');
      await page.waitForSelector('#graphicsfull');
      assert(await page.isDisabled('#graphicaddtext') && await page.isDisabled('#graphicaddlogo'), 'a ninth is not offered');
      assert.strictEqual(await post('/api/graphics', { add: 'text' }), 400, 'and the node refuses it');
      // the box as it was for the rest of the test
      for (const it of (await get('/api/graphics')).items) assert.strictEqual(await post('/api/graphics', { id: it.id, remove: true }), 200);
      await sysIndex();
      await chip('Graphics', 'Set up');
    }
    // Screen output (D90): the screen's own list (the harness writes the report a player on the owner's 1440p monitor
    // would write), Automatic first (its pick is in the note under the choice); a try is asked in place first, and Cancel sends nothing
    await chip('Screen output', 'Ready');
    await sys('Screen output');
    await page.waitForSelector('#screenline');
    assert.strictEqual(await page.textContent('#screenline'), 'In use: 1920 x 1080 at 60 Hz, Automatic.');
    assert.strictEqual(await page.$eval('#screenmode', (s) => s.options[0].textContent), 'Automatic (recommended)');
    assert.strictEqual(await page.$eval('#screenmode', (s) => s.options[1].textContent), '2560 x 1440 at 74.97 Hz (the screen\'s own)');
    assert(/2560 x 1440 at 74.97 Hz/.test(await page.textContent('#screenauto')), 'why Automatic chose what it chose');
    assert(/here it picks 1920 x 1080 at 60 Hz/.test(await page.textContent('#screenmodewrap')), 'the Mode note says what Automatic picks, so the option itself stays short');
    assert(/50 Hz suits clips made at 25/.test(await page.textContent('#screenmodewrap')), 'the note on 50 Hz');
    assert(await page.isDisabled('#screentry'), 'nothing to try while what is saved is chosen');
    await page.selectOption('#screenmode', '1920x1080@50.00');
    assert(!(await page.isDisabled('#screentry')), 'another mode can be tried');
    {
      let tried = false;
      const seen = (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/screen')) tried = true; };
      page.on('request', seen);
      await page.click('#screentry');
      await page.waitForSelector('#confirmrow:has-text("The player restarts")');
      await page.click('#confirmno');
      page.off('request', seen);
      assert(!tried, 'Cancel sent nothing');
    }
    assert(await page.isVisible('#screencard #testpattern'), 'the test pattern is on the page');
    // Show stats on output (D133): the Owner's switch on this card, off by default, with a corner and the words about its end.
    {
      assert.strictEqual(await page.getAttribute('#statsswitch', 'aria-checked'), 'false', 'the stats overlay is off when the page opens');
      assert.deepStrictEqual(await page.$$eval('#statscorner option', (os) => os.map((o) => o.value)), ['tl', 'tr', 'bl', 'br']);
      assert.strictEqual(await page.inputValue('#statscorner'), 'tl', 'the top left is the default corner');
      assert(/after 15 minutes/.test(await page.textContent('#statsnote')) && /whenever the player restarts/.test(await page.textContent('#statsnote')), 'it says when it ends');
      assert.strictEqual((await get('/api/stats-overlay')).on, false, 'the box has it off');
      let state = { on: false, corner: 'tl', seconds_left: null, hidden: null, renderer: 'classic' };
      const sentStats = [];
      let refuseStats = null, hideIt = false;
      const statsRoute = async (route) => {
        const req = route.request();
        if (req.method() === 'POST') {
          const b = JSON.parse(req.postData());
          sentStats.push(b);
          if (refuseStats) return route.fulfill({ status: 409, json: { error: refuseStats } });
          state = b.on ? { on: true, corner: b.corner || 'tl', seconds_left: 900, hidden: hideIt ? 'blackout' : null, renderer: 'classic' } : { on: false, corner: 'tl', seconds_left: null, hidden: null, renderer: null };
        }
        return route.fulfill({ status: 200, json: state });
      };
      await page.route('**/api/stats-overlay', statsRoute);
      await page.click('#statsswitch');
      await page.waitForFunction(() => /^On in the top left corner/.test(document.getElementById('statsline').textContent));
      assert.deepStrictEqual(sentStats[0], { on: true, corner: 'tl' }, 'the switch sends on and the corner, and no minutes (the box\'s 15)');
      assert(/Off by itself in 15 minutes/.test(await page.textContent('#statsline')), 'the time left is said');
      assert.strictEqual(await page.getAttribute('#statsswitch', 'aria-checked'), 'true');
      await page.selectOption('#statscorner', 'br');
      await page.waitForFunction(() => /bottom right corner/.test(document.getElementById('statsline').textContent));
      assert.deepStrictEqual(sentStats[1], { on: true, corner: 'br' }, 'a new corner is sent while it is on');
      hideIt = true;
      await page.selectOption('#statscorner', 'tr');
      await page.waitForFunction(() => /top right corner.*hidden for now: blackout/.test(document.getElementById('statsline').textContent));
      await page.click('#statsswitch');
      await page.waitForFunction(() => document.getElementById('statsline').textContent === 'Off.');
      assert.deepStrictEqual(sentStats[sentStats.length - 1], { on: false }, 'off sends only off');
      refuseStats = 'The new renderer on this node is too old to draw the stats overlay';
      await page.click('#statsswitch');
      await page.waitForFunction(() => /too old/.test(document.getElementById('statsmsg').textContent));
      assert.strictEqual(await page.getAttribute('#statsswitch', 'aria-checked'), 'false', 'a refused switch goes back to off');
      assert(await page.$eval('#statsmsg', (e) => e.classList.contains('err')), 'the refusal is shown as an error');
      // the three widths of the panel brief (D102): nothing runs past the card, the switch and the choice stay usable
      const wasStatsSize = page.viewportSize();
      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(150);
        const over = await page.$$eval('#statsbox *', (els) => { const card = document.getElementById('screencard').getBoundingClientRect();
          return els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > card.right + 1 || r.left < card.left - 1); })
            .map((e) => (e.id || e.tagName) + ': ' + Math.round(e.getBoundingClientRect().right) + ' > ' + Math.round(card.right)); });
        assert.deepStrictEqual(over, [], 'the stats section fits the Screen output card at ' + width + ' px');
        const small = await page.$$eval('#statsswitch, #statscorner', (els) => els.filter((e) => e.getBoundingClientRect().height < 40).map((e) => e.id));
        assert.deepStrictEqual(small, [], 'the switch and the corner are big enough to tap at ' + width + ' px');
        const tiny = await page.$$eval('#statsbox *', (els) => els.filter((e) => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 13).map((e) => e.id || e.textContent.slice(0, 20)));
        assert.deepStrictEqual(tiny, [], 'no text under 13 px at ' + width + ' px');
      }
      await page.setViewportSize(wasStatsSize);
      await page.unroute('**/api/stats-overlay', statsRoute);
    }
    // The renderer (D95) on the same page: classic mpv draws until the owner chooses the new one
    await page.waitForSelector('#renderline');
    assert.strictEqual(await page.textContent('#renderline'), 'Drawing now: Classic (mpv).');
    assert.strictEqual(await page.$eval('#renderuse', (s) => s.value), 'classic');
    assert.strictEqual(await page.$eval('#renderdetail', (s) => s.value), 'auto');
    // Sources (D101): the Owner chooses how many, up to the board's cap, beside the renderer (the review of #158)
    {
      const st = (await page.evaluate(() => fetch('/api/renderer').then((r) => r.json()))).sources;
      assert.strictEqual(await page.$eval('#rendersources', (s) => s.value), 'auto', 'no number chosen: Automatic');
      assert.deepStrictEqual(await page.$$eval('#rendersources option', (os) => os.map((o) => o.value)),
        ['auto'].concat(Array.from({ length: st.cap }, (_, i) => String(i + 1))), 'Automatic, then 1 to the cap');
      assert.strictEqual(await page.textContent('#rendersources option[value="auto"]'), 'Automatic: ' + st.default + ' on this node');
      assert.match(await page.textContent('#rendersourceswrap'), new RegExp('Up to ' + st.cap + ' on this node'));
      // what Use this sends, answered here so that the harness's player is not restarted
      let sent = null;
      const now = await page.evaluate(() => fetch('/api/renderer').then((r) => r.json()));
      await page.route('**/api/renderer', (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        sent = JSON.parse(route.request().postData());
        const after = Object.assign({}, now, { sources: Object.assign({}, now.sources, { chosen: sent.sources, starts: sent.sources }) });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(after) });
      });
      await page.selectOption('#rendersources', '2');
      await page.click('#renderapply');
      await page.waitForSelector('#confirmrow:has-text("The player restarts")');
      await page.click('#confirmyes');
      await page.waitForSelector('#rendermsg:has-text("Saved")');       // the answer has drawn: the select below was already 2 before it came
      await page.waitForFunction(() => document.getElementById('rendersources') && document.getElementById('rendersources').value === '2');
      assert.deepStrictEqual(sent, { use: 'classic', detail: 'auto', final: 'auto', sources: 2 }, 'the number goes with the renderer and its detail');
      await page.unroute('**/api/renderer');
      // The final pass (D108): the Owner's choice beside the detail, and in plain words what it draws at now
      assert.strictEqual(await page.$eval('#renderfinal', (s) => s.value), 'auto');
      assert.deepStrictEqual(await page.$$eval('#renderfinal option', (os) => os.map((o) => o.value)), ['auto', 'full', '720']);
      assert.strictEqual(await page.$('#renderfinalnow'), null, 'classic draws: no word about a final pass');
      let answer = Object.assign({}, now, { final: 'auto', final_now: { final: 720, why: 'the node was busy: 21 in 100 frames came late with a load of 5' } });
      await page.route('**/api/renderer', (route) => {
        if (route.request().method() !== 'POST') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
        sent = JSON.parse(route.request().postData());
        answer = Object.assign({}, now, { final: sent.final, final_now: { final: 'full', why: 'the display\'s primary plane was not found' } });     // a later look says the same
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
      });
      await page.selectOption('#renderfinal', '720');
      // the look 6 s after the Use this above redraws the card with its answer of 'auto': the choice not applied yet stays
      await page.waitForResponse((res) => res.url().endsWith('/api/renderer') && res.request().method() === 'GET', { timeout: 7000 }).catch(() => {});
      await page.waitForTimeout(100);
      assert.strictEqual(await page.$eval('#renderfinal', (s) => s.value), '720', 'a redraw keeps a choice not applied yet');
      await page.click('#renderapply');
      await page.waitForSelector('#confirmrow:has-text("The player restarts")');
      await page.click('#confirmyes');
      await page.waitForSelector('#renderfinalnow:has-text("primary plane")');      // the answer to Use this: the line is there before it, from the look
      assert.strictEqual(sent.final, 720, 'a number goes as a number');
      assert.strictEqual(await page.textContent('#renderfinalnow'), 'Final picture now: the screen\'s own size: the display\'s primary plane was not found.');
      await page.unroute('**/api/renderer');
    }
    await onPage('Screen output');
    await sysIndex();
    // Network: switch the module on, preview, apply, watch the countdown, confirm
    await sys('Network');
    assert.strictEqual(await page.locator('#netcard').count(), 0, 'a module that is off shows no card');
    await switchOn('Network');
    await page.waitForSelector('#netiface');
    await page.waitForSelector('#netcard >> text=192.168.1.9/24', { timeout: 8000 });  // the address arrives after the card first draws
    // Every field has a visible label; the box tries a setting, it does not just "apply" it; the rest is under Advanced
    await page.click('#netmodes >> text=Fixed address');
    await page.waitForSelector('#netgw');
    for (const [id, text] of [['netaddr', 'Address'], ['netprefix', 'Size of the network'], ['netgw', 'Router (optional)'], ['netdns', 'Name servers (optional)']]) {
      assert.strictEqual(await page.textContent(`label[for="${id}"]`), text, 'the label of #' + id);
    }
    assert.strictEqual(await page.textContent('#netapply'), 'Try this setting');
    assert(!(await page.isVisible('#netpreview')) && !(await page.isVisible('#netsecs')), 'the commands and the time to go back are under Advanced');
    assert(await page.isVisible('#netiface'), 'two ports: the choice of port is shown');
    await page.fill('#netaddr', '192.168.50.20');
    await page.fill('#netprefix', '24');
    // The gateway is set without any input event (as a lost or late event would): the redraw must still keep it.
    // (waits for the field: the card may be being redrawn at this moment, which is exactly what this step is about)
    await page.waitForFunction(() => { const g = document.getElementById('netgw'); if (!g) return false; g.value = '192.168.50.1'; return true; }, null, { timeout: 8000 });
    // A redraw of the screen must not wipe what was typed: leave for another screen and come back to the page
    await go(page, 'shape/picture');
    await page.waitForSelector('#mo');
    await sys('Network');
    try {
      await page.waitForFunction(() => {
        const a = document.getElementById('netaddr'), g = document.getElementById('netgw');
        return a && g && a.value === '192.168.50.20' && g.value === '192.168.50.1';
      }, null, { timeout: 8000 });  // typed values survive the redraw (polls until the card is rebuilt)
    } catch (e) {
      // Say what the card looked like, so a failure that only happens on a slow runner can be understood.
      const seen = await page.evaluate(() => {
        const card = document.getElementById('netcard');
        const v = (id) => { const el = document.getElementById(id); return el ? el.value : '(missing)'; };
        return JSON.stringify({ cards: document.querySelectorAll('#netcard').length, addr: v('netaddr'), prefix: v('netprefix'), gw: v('netgw'),
          mode: document.querySelector('#netmodes .on') && document.querySelector('#netmodes .on').textContent,
          text: card ? card.textContent.slice(0, 300) : '(no card)' });
      }).catch((x) => 'evaluate failed: ' + x.message);
      throw new Error(e.message.split('\n')[0] + ' | card state: ' + seen);
    }
    // The card can still be redrawn once more after loading (which clears the preview), so press again until it sticks
    for (let tries = 0; ; tries++) {
      if (!(await page.isVisible('#netpreview'))) await page.click('#netadv > summary');      // the commands are under Advanced
      await page.click('#netpreview');
      try {
        await page.waitForFunction(() => { const e = document.getElementById('netplan'); return e && /ipv4\.addresses 192\.168\.50\.20\/24/.test(e.textContent); }, null, { timeout: 2500 });
        break;
      } catch (e) { if (tries >= 4) throw e; }
    }
    await page.fill('#netaddr', '8.8.8.8; reboot');
    if (shots) await page.screenshot({ path: path.join(shots, '6-network.png'), fullPage: true });
    await page.click('#netapply');
    await page.waitForFunction(() => /address/i.test(document.getElementById('netresult').textContent) && document.getElementById('netresult').className.includes('err'));
    await page.fill('#netaddr', '192.168.50.20');
    await page.click('#netapply');
    await page.waitForSelector('#netpending');
    await page.waitForFunction(() => /Reverts in \d+ s/.test(document.getElementById('netleft').textContent));
    await page.click('#netconfirm');
    await page.waitForSelector('#netiface');
    await page.click('#netmodes >> text=Direct cable');
    await page.click('#netapply');
    await page.waitForSelector('#netpending');
    await page.click('#netrevert');
    await page.waitForSelector('#netiface');
    // Wi-Fi: pick the Wi-Fi port, find networks, choose one, type its password, apply, confirm; the password never comes back
    await page.selectOption('#netiface', 'wlan0');
    await page.waitForSelector('#netmodes >> text=Own hotspot');
    assert(!(await page.isVisible('#netmodes >> text=Direct cable')), 'wired modes are not offered for Wi-Fi');
    await page.click('#netscanbtn');
    await page.waitForSelector('#netscan >> text=Leyline Staff');
    assert(await page.isDisabled('#netscan button:has-text("Corp")'), 'a company (802.1X) network cannot be chosen');
    assert(await page.isVisible('#netscan button:has-text("<img src=x")'), 'a hostile name is shown as text');
    assert.strictEqual(await page.$$eval('#netcard img', (els) => els.length), 0, 'and never becomes markup');
    assert(!(await page.evaluate(() => window.pwned)), 'nothing from a network name ran');
    await page.click('#netscan >> text=Leyline Staff');
    assert.strictEqual(await page.inputValue('#netssid'), 'Leyline Staff');
    await page.fill('#netpass', 'short');
    await page.click('#netapply');
    await page.waitForFunction(() => /password/i.test(document.getElementById('netresult').textContent) && document.getElementById('netresult').className.includes('err'));
    await page.fill('#netpass', 'staff only 2026');
    const applied = page.waitForResponse((r) => r.url().endsWith('/api/network/apply'));
    await page.click('#netapply');
    assert(!(await (await applied).text()).includes('staff only'), 'the password is not sent back');
    await page.waitForFunction(() => /joining \u201cLeyline Staff\u201d/.test((document.getElementById('netpending') || {}).textContent || ''));
    await page.click('#netconfirm');
    await page.waitForFunction(() => /joined \u201cLeyline Staff\u201d/.test((document.getElementById('netline-wlan0') || {}).textContent || ''));
    assert(!(await page.content()).includes('staff only'), 'the password is not left on the page');
    await page.selectOption('#netiface', 'wlan0');
    await page.click('#netmodes >> text=Own hotspot');
    await page.waitForSelector('#netband');
    await page.selectOption('#netiface', 'eth0');
    await page.waitForSelector('#netmodes >> text=Direct cable');
    await page.waitForFunction(() => !document.getElementById('netreverting') && !document.getElementById('netpending'));
    await onPage('Network');
    // Back returns to the index (the button, and the phone's own back), and the row now tells the truth
    await back(page);
    await page.waitForSelector('#sysindex');
    await chip('Network', 'Ready');
    await page.waitForSelector(`${rowOf('Network')} .navstate:has-text("192.168.1.9/24")`);
    await page.click(rowOf('Network'));
    await page.waitForSelector('#syspage .syshead :is(h1, h2):text-is("Network")');
    await page.evaluate(() => history.back());
    await page.waitForSelector('#sysindex');
    // OSC has no module: the page's switch is OSC itself, and there is no second switch inside the card
    await sysIndex();
    await chip('OSC', 'Off');
    await sys('OSC');
    assert.strictEqual(await page.locator('#osccard, #oscline').count(), 0, 'OSC off shows no card');
    await switchOn('OSC');
    await page.waitForFunction(() => /^Listening on UDP port \d+\. Nothing received yet\.$/.test(document.getElementById('oscline').textContent));
    assert.strictEqual((await get('/api/osc')).enabled, true, 'the page switch turned OSC on');
    // D83: the first switch-on of OSC on a box brings the paired-device lock, and what it asks is said beside its switch
    await page.waitForSelector('#oscpaireddefault');
    assert(/pair it once/.test(await page.textContent('#oscpaireddefault')) && /address changes/.test(await page.textContent('#oscpaireddefault')), 'what the lock asks of the owner is said');
    assert.deepStrictEqual(await get('/api/osc').then((d) => [d.paired_on, d.paired_default, d.open]), [true, true, false], 'the first switch-on brought the paired lock');
    assert.strictEqual(await page.locator('#oscopen').count(), 0, 'no warning while a lock is on');
    await page.click('#oscpaired');                           // the owner's own choice: off. Now OSC is open, and three places say so
    await page.waitForSelector('#oscopen');
    assert(/^OSC is open: anyone on this network can control the node\. Switch on a lock\./.test(await page.textContent('#oscopen')), 'the plain warning on the OSC page');
    assert.strictEqual(await page.locator('#oscpaireddefault').count(), 0, 'the note is for a lock the box put on, not one the owner switched');
    await sysIndex();
    await chip('OSC', 'Check');
    await page.waitForSelector(`${rowOf('OSC')} .navstate:has-text("Open: anyone on this network can control the node")`);
    await sys('Health');
    await page.waitForSelector('#healthosc:has-text("OSC is open: anyone on this network can control the node")', { timeout: 15000 });
    await sysIndex();
    await sys('OSC');
    await page.waitForSelector('#oscopen');
    // Fields have labels; Save changes waits for a change; the extra networks are under Advanced
    assert.strictEqual(await page.textContent('label[for="oscport"]'), 'UDP port');
    assert(await page.isDisabled('#oscsave') && !(await page.isVisible('#oscallow')), 'nothing to save yet, and the networks are folded');
    await page.click('#oscadv > summary');
    assert.strictEqual(await page.textContent('label[for="oscallow"]'), 'Also accept from these networks');
    const oscPort = await page.inputValue('#oscport');
    await page.fill('#oscport', '80');
    assert(await page.isVisible('#oscsavedirty'), 'a changed port says Not saved yet');
    await page.click('#oscsave');
    await page.waitForFunction(() => /Nothing was changed/.test(document.getElementById('oscsaveresult').textContent));
    await page.fill('#oscport', oscPort);
    assert(await page.isDisabled('#oscsave'), 'back to the saved port: nothing to save');
    assert.strictEqual(await page.locator('#osctoggle').count(), 0, 'no second switch inside the OSC card');
    // Who may send (D78): three locks, all off on a box that updates. Real OSC over UDP on loopback, from this test.
    const oscUdp = (await get('/api/osc')).port;
    const oscSend = (address) => new Promise((resolve) => {
      const z = (t) => { const b = Buffer.from(t + '\0'); return Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)]); };
      const sock = require('dgram').createSocket('udp4');
      sock.send(Buffer.concat([z(address), z(',')]), oscUdp, '127.0.0.1', () => { sock.close(); resolve(); });
    });
    const oscRow = '.oscsender[data-id="127.0.0.1"]';
    const oscNow = await get('/api/osc');
    assert.deepStrictEqual([oscNow.only_on, oscNow.paired_on, oscNow.key_on, oscNow.only, oscNow.senders, 'key' in oscNow], [false, false, false, [], [], false], 'every lock is off until it is switched on');
    await page.waitForSelector('#oscnosenders');
    assert(/None of them is encryption/.test(await page.textContent('#oscwhohint')), 'the limit is said beside the locks');
    await oscSend('/mctl/nothing-here');                       // the sender appears by itself, with its button
    await page.waitForSelector(`${oscRow} button:text-is("Allow this one")`, { timeout: 15000 });
    await page.click('#osconly');                             // lock 1: nobody yet, said in place
    await page.waitForSelector('#osconlyempty');
    await oscSend('/mctl/stop');
    await page.waitForSelector(`${oscRow} .warn:has-text("Refused: not in the list of devices that may send")`, { timeout: 15000 });
    await page.click(`${oscRow} button:text-is("Allow this one")`);
    await page.waitForSelector('#osconlylist .addr:text-is("127.0.0.1")');
    assert.strictEqual(await page.locator('#osconlyempty').count(), 0, 'the warning goes once a device is in the list');
    await page.waitForSelector(`${oscRow} .hint:text-is("In the list")`);
    await oscSend('/mctl/stop');
    await page.waitForSelector(`${oscRow} .state:has-text("the last one /mctl/stop")`, { timeout: 15000 });
    await page.click('#osclog > summary');                    // Last messages: what was let in, and why the other was not
    await page.waitForSelector('#oscmessages .oscmsg:has-text("/mctl/stop")');
    await page.waitForSelector('#oscmessages .oscmsg:has-text("Refused: not in the list")');
    await page.click('#oscpaired');                           // lock 2: this browser is a paired device on loopback
    await page.waitForFunction(() => { const n = document.getElementById('oscpairednow'); return n && n.textContent === 'Counts now: 127.0.0.1.'; });
    await page.selectOption('#oscpairedhours', '3');
    for (let i = 0; i < 100; i++) { const d = await get('/api/osc'); if (d.paired_hours === 3 && d.listening) break; await page.waitForTimeout(100); }   // the choice is saved
    await page.waitForFunction(() => { const n = document.getElementById('oscpairedhours'); return n && n.value === '3'; });
    assert.deepStrictEqual(await get('/api/osc').then((d) => [d.paired_on, d.paired_hours, d.paired_roles]), [true, 3, 'full']);
    await page.click('#osckey');                              // lock 3: the key is hidden until Show, and hides again
    await page.waitForSelector('#osckeyshow');
    assert(!(await page.isVisible('#osckeyout')), 'the key is hidden until Show is pressed');
    await page.click('#osckeyshow');
    await page.waitForFunction(() => /^\/k\/[0-9a-f]{20}$/.test(document.getElementById('osckeyout').textContent));
    const oscPrefix = await page.textContent('#osckeyout');
    assert((await page.textContent('#osckeywhere')).includes(oscPrefix + '/mctl/stop'), 'where the key goes in TouchOSC is said with it');
    assert(!JSON.stringify(await get('/api/osc')).includes(oscPrefix.slice(3)), 'the key is not in what the page asks for by itself');
    await oscSend('/mctl/stop');
    await page.waitForSelector(`${oscRow} .warn:has-text("no key in the address")`, { timeout: 15000 });
    await oscSend(oscPrefix + '/mctl/stop');
    await page.waitForSelector(`${oscRow} .state:has-text("the last one /mctl/stop")`, { timeout: 15000 });
    // Send state back (D82): off, nobody in the list, and the reason said in place. "Use the device that is sending
    // now" fills the form and adds nothing; this browser's loopback address is then refused as a target by the box.
    await page.waitForSelector('#oscstatecard:not([hidden]) #oscstate[aria-checked="false"]');
    assert(/off by default because a node that answers over the network could be made to send at someone else/.test(await page.textContent('#oscstatecard')), 'why it is off is said on the card');
    assert.deepStrictEqual(await get('/api/osc').then((d) => [d.feedback.on, d.feedback.targets, d.feedback.max, d.feedback.sending]), [false, [], 4, false], 'state feedback is off with no target until the owner says so');
    await page.waitForSelector('#oscstatenone');
    await page.waitForSelector('#oscstateuse:not([disabled])', { timeout: 15000 });
    await page.click('#oscstateuse');
    assert.strictEqual(await page.inputValue('#oscstateaddr'), '127.0.0.1', 'the last sender that was let in fills the address');
    assert(/Nothing was added yet/.test(await page.textContent('#oscstateused')));
    assert.deepStrictEqual((await get('/api/osc')).feedback.targets, [], 'filling the form adds nothing');
    await page.fill('#oscstatename', 'Desk tablet');
    await page.fill('#oscstateport', '9000');
    await page.click('#oscstateadd');
    await page.waitForFunction(() => /not an address on a private network.*Nothing was changed/.test(document.getElementById('msg').textContent));
    assert.deepStrictEqual((await get('/api/osc')).feedback.targets, [], 'loopback is never a target');
    await page.click('#oscstate');
    await page.waitForSelector('#oscstateempty');
    assert.deepStrictEqual(await get('/api/osc').then((d) => [d.feedback.on, d.feedback.sending]), [true, false], 'on with nobody in the list sends nothing');
    await page.click('#oscstate');
    await page.waitForSelector('#oscstate[aria-checked="false"]');
    for (let i = 0; i < 100; i++) { if (!(await get('/api/osc')).feedback.on) break; await page.waitForTimeout(100); }
    assert.strictEqual((await get('/api/osc')).feedback.on, false);
    await page.click('#osckeyshow');
    assert(!(await page.isVisible('#osckeyout')) && (await page.textContent('#osckeyout')) === '', 'Hide takes the key off the page');
    await page.click('#osckeynew');
    await page.click('#confirmyes');
    await page.waitForFunction((old) => { const t = document.getElementById('osckeyout').textContent; return /^\/k\/[0-9a-f]{20}$/.test(t) && t !== old; }, oscPrefix);
    await oscSend(oscPrefix + '/mctl/stop');                   // the old key stops at once
    await page.waitForSelector(`${oscRow} .warn:has-text("Refused: wrong key")`, { timeout: 15000 });
    await page.waitForSelector(`${oscRow} .oscwrong:text-is("1 wrong key from this address.")`);
    assert.strictEqual(await page.locator(`${oscRow} .oscnopanel`).count(), 0, 'this browser is a panel device at that address');
    await page.waitForFunction(() => document.getElementById('osckeyout').hidden && !document.getElementById('osckeyout').textContent, null, { timeout: 45000 });   // it hides itself
    // At 320 px with the longest addresses there are (IPv6, a full list, 64 character OSC addresses): nothing overruns.
    const oscLong = (n) => 'fd12:3456:789a:bcde:f012:3456:789a:' + (0xbc00 + n).toString(16);
    const oscWide = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch(), d = await res.json();
      d.only = Array.from({ length: 16 }, (_, n) => oscLong(n));
      d.paired_now = [oscLong(1), oscLong(2), oscLong(3)];
      d.paired_v6 = [oscLong(5), oscLong(6)];
      d.refused = 1234567;
      d.senders = [{ address: oscLong(1), messages: 123456, refused: 0, last: '/mctl/' + 'x'.repeat(59), accepted: true, why: 'nothing to do (an unknown address, or a button release)', at: 1 },
        { address: oscLong(40), messages: 0, refused: 98765, wrong_keys: 98765, panel: false, last: '', accepted: false, why: 'not in the list of devices that may send', at: 1 }];
      d.feedback = { on: true, sending: true, max: 4, sender: '192.168.100.200', targets: [0, 1, 2, 3].map((n) => ({ name: 'A_tablet_with_a_long_name_' + 'x'.repeat(5) + n, address: '192.168.100.20' + n, port: 65530 + n,
        last_sent: n === 0 ? null : n * 40, why: n === 3 ? 'not on this network now, nothing is sent to it' : '' })) };
      await route.fulfill({ response: res, json: d });
    };
    const oscWideLog = async (route) => route.fulfill({ json: { messages: [
      { at: 1791650837, from: oscLong(1), address: '/mctl/' + 'x'.repeat(59), ok: true, why: '', count: 1 },
      { at: 1791650837, from: oscLong(40), address: '', ok: false, why: 'not in the list of devices that may send', count: 98765 }] } });
    await page.route('**/api/osc', oscWide);
    await page.route('**/api/osc/messages', oscWideLog);
    await page.setViewportSize({ width: 320, height: 844 });
    await sys('OSC');
    await page.waitForFunction(() => document.querySelectorAll('#osconlylist .item').length === 16 && document.querySelectorAll('.oscsender').length === 2);
    await page.waitForSelector('#oscmessages .oscmsg:has-text("98765 times")');
    assert(/reached the panel over IPv6 .*open the panel by the node's IPv4 address\.$/.test(await page.textContent('#oscpairednow')), 'an IPv6 panel device is said not to count');
    assert.strictEqual(await page.textContent('.oscsender .oscwrong'), '98765 wrong keys from this address.');
    assert.strictEqual(await page.textContent('.oscsender .oscnopanel'), 'No panel device here, check before allowing.');
    await page.click('#osckeyshow');
    await page.waitForFunction(() => /^\/k\/[0-9a-f]{20}$/.test(document.getElementById('osckeyout').textContent));
    await fitsOn(page, 'OSC at 320 px with IPv6 addresses');
    const oscOver = await page.$$eval('#oscwho *', (els) => { const card = document.getElementById('osccard').getBoundingClientRect();
      return els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > card.right + 1 || r.left < card.left - 1 || (e.matches('.addr, .lname, .state, .hint') && e.scrollWidth > e.clientWidth + 1)); }).map((e) => (e.id || e.className) + ': ' + e.textContent.slice(0, 30)); });
    assert.deepStrictEqual(oscOver, [], 'nothing in "Who may send" overruns at 320 px');
    await page.waitForFunction(() => document.querySelectorAll('.oscstaterow').length === 4 && !!document.getElementById('oscstatefull'));
    assert.deepStrictEqual(await page.$$eval('.oscstaterow .state, .oscstaterow .warn', (els) => els.map((e) => e.textContent)),
      ['Nothing sent yet.', 'Last sent 40 seconds ago.', 'Last sent 1 minute ago.', 'Not on this network now, nothing is sent to it.'], 'each target says when it was last sent to, or why not');
    assert.strictEqual(await page.locator('.oscstaterow button:text-is("Remove")').count(), 4, 'a stale target can be removed');
    assert(await page.isDisabled('#oscstateadd') && await page.isDisabled('#oscstateuse'), 'a full list takes no fifth');
    const oscStateOver = await page.$$eval('#oscstatecard *', (els) => { const card = document.getElementById('oscstatecard').getBoundingClientRect();
      return els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > card.right + 1 || r.left < card.left - 1 || (e.matches('.addr, .lname, .state, .hint, .btn') && e.scrollWidth > e.clientWidth + 1)); }).map((e) => (e.id || e.className) + ': ' + e.textContent.slice(0, 30)); });
    assert.deepStrictEqual(oscStateOver, [], 'nothing in "Send state back" overruns at 320 px');
    assert.strictEqual(await page.locator('.oscsender button:text-is("Allow this one")').count(), 1, 'a listed sender has no button, the other one has');
    assert(await page.isDisabled('.oscsender button:text-is("Allow this one")'), 'a full list takes no more');
    await page.unroute('**/api/osc', oscWide);
    await page.unroute('**/api/osc/messages', oscWideLog);
    // The title bar stays at the top while a screen scrolls (mctl/PROPOSALS.md, 2): on a tablet, also with the strip's
    // More open; on a phone under 800 px high it scrolls away; the offline banner shows above it.
    const headAt = () => page.evaluate(() => ({ top: Math.round(document.getElementById('wshead').getBoundingClientRect().top),
      pos: getComputedStyle(document.getElementById('wshead')).position, y: Math.round(window.scrollY) }));
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForFunction(() => window.scrollY > 100);
    let headNow = await headAt();
    assert.deepStrictEqual([headNow.top, headNow.pos], [0, 'sticky'], 'the title bar stays at the top of a scrolled screen at 820 x 1180: ' + JSON.stringify(headNow));
    if (await page.isVisible('#wsmore')) {
      await stripOpen(page);
      await page.waitForFunction(() => document.getElementById('wsmore').getAttribute('aria-expanded') === 'true', null, { timeout: 3000 })
        .catch(() => { throw new Error('More opens the strip at 820, with one click'); });
      {
        // with More open the strip is a panel over the page: a scroll over it does not move the page behind it
        const b = await page.locator('#wstp').boundingBox(), y0 = await page.evaluate(() => window.scrollY);
        await page.mouse.move(b.x + 20, b.y + b.height / 2);
        for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(40); }
        await page.waitForTimeout(300);
        assert.strictEqual(await page.evaluate(() => window.scrollY), y0, 'a scroll over the open strip leaves the page where it is');
      }
      await page.evaluate(() => window.scrollTo(0, 2000));
      headNow = await headAt();
      assert.deepStrictEqual([headNow.top, headNow.pos], [0, 'sticky'], 'and with More open: ' + JSON.stringify(headNow));
      await page.click('#wsmore');
    }
    await page.evaluate(() => { document.getElementById('offline').hidden = false; });
    assert(await page.evaluate(() => { const o = document.getElementById('offline'), r = o.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && o.contains(hit); }), 'the offline banner shows above the title bar');
    await page.evaluate(() => { document.getElementById('offline').hidden = true; });
    await page.setViewportSize({ width: 390, height: 700 });
    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForFunction(() => window.scrollY > 100);
    headNow = await headAt();
    assert.strictEqual(headNow.pos, 'static', 'on a phone under 800 px high the title bar scrolls away: ' + JSON.stringify(headNow));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.setViewportSize({ width: 390, height: 844 });
    assert.strictEqual(await post('/api/osc', { only_on: false, only: [], paired_on: false, key_on: false }), 200);
    await sys('OSC');
    await page.waitForSelector('#oscnosenders, .oscsender');
    assert.strictEqual(await page.locator('#osckeybox, #osconlylist, #oscpairednow').count(), 0, 'all three locks are off again');
    await onPage('OSC');
    await sysIndex();
    await chip('OSC', 'Check');                              // D83: on with every lock off is said on its row
    assert.strictEqual(await post('/api/osc', { paired_on: true }), 200);
    await sys('OSC');
    await page.waitForSelector('#oscpairednow');
    assert.strictEqual(await page.locator('#oscopen, #oscpaireddefault').count(), 0, 'a lock the owner switched on: no warning, and no note about a default');
    await sysIndex();
    await chip('OSC', 'Ready');
    assert.strictEqual(await post('/api/osc', { paired_on: false }), 200);
    await sys('OSC');
    await page.waitForSelector('#oscopen');
    await switchOff('OSC');
    assert.strictEqual((await get('/api/osc')).enabled, false, 'the page switch turned OSC off');
    await onPage('OSC');
    // Autostart: reject a missing clip, then save "play every clip" and see it summarised
    await sys('At power-up');
    await page.waitForSelector('#autoline:has-text("Off")');
    assert(await page.isDisabled('#autosave'), 'nothing to save until something changed');
    assert.strictEqual(await page.textContent('#autosave'), 'Save changes');
    assert.strictEqual(await page.textContent('label[for="automode"]'), 'What happens at power-up', 'a visible label above the choice');
    await page.selectOption('#automode', 'file');
    assert(await page.isVisible('#autosavedirty') && /Not saved yet/.test(await page.textContent('#autosavedirty')), 'a change says Not saved yet');
    assert(await page.isDisabled('#autotest') && /Save first to try it/.test(await page.textContent('#autotestnote')), 'Try it now waits for the save');
    for (const id of ['autofile', 'autoloop', 'autodelay']) assert(await page.isVisible('label[for="' + id + '"]'), 'a visible label for #' + id);
    await page.selectOption('#autofile', { index: 0 });
    await page.fill('#autodelay', '999');
    await page.click('#autosave');
    await page.waitForFunction(() => /Delay must be/.test(document.getElementById('msg').textContent));
    await page.fill('#autodelay', '3');
    await page.selectOption('#automode', 'all');
    await page.click('#autosave');
    await page.waitForFunction(() => /Play every clip.*after 3 s/.test(document.getElementById('autoline').textContent));
    assert.strictEqual(await page.textContent('#autosaveresult'), 'Saved', 'the result is said under the button');
    assert(await page.isDisabled('#autosave') && !(await page.isDisabled('#autotest')), 'saved: nothing more to save, and it can be tried');
    // Vibes needs its module, which is off here: the choice is marked, and choosing it offers the switch in place
    assert(/Start Vibes \(Vibes is off\)/.test(await page.textContent('#automode option[value="vibes"]')), 'the Vibes choice is marked off');
    await page.selectOption('#automode', 'vibes');
    assert(/Vibes is switched off, so this will do nothing/.test(await page.textContent('#autovibesoff')), 'choosing it says so');
    assert.strictEqual(await page.textContent('#autovibesoffon'), 'Switch Vibes on');
    await page.selectOption('#automode', 'slideshow');
    assert(await page.isVisible('#autoseconds') && await page.isVisible('#autoshuffle') && !(await page.isVisible('#autofile')), 'slideshow fields');
    await page.fill('#autoseconds', '8');
    await page.selectOption('#autoshuffle', 'true');
    await page.click('#autosave');
    await page.waitForFunction(() => /Slideshow.*8 s a picture.*shuffled/.test(document.getElementById('autoline').textContent));
    await page.selectOption('#automode', 'usb');
    await page.click('#autosave');
    await page.waitForFunction(() => /USB drive/.test(document.getElementById('autoline').textContent));
    await page.selectOption('#automode', 'off');
    await page.click('#autosave');
    await page.waitForFunction(() => /^Off/.test(document.getElementById('autoline').textContent));
    await onPage('At power-up');
    // DMX: ONE switch. It switches the module on and then DMX itself, so the box is listening when it says On.
    await sys('DMX lighting desk');
    await switchOn('DMX lighting desk');
    await page.waitForSelector('#dmxline:text-is("Listening for Art-Net on universe 0. Nothing received yet.")');
    assert(await moduleIsOn('control-dmx') && (await get('/api/dmx')).enabled === true, 'the page switch turned on the module and DMX itself');
    assert.strictEqual(await page.locator('#dmxtoggle').count(), 0, 'no second switch inside the DMX card');
    for (const id of ['dmxproto', 'dmxuni', 'dmxstart']) assert(await page.isVisible(`label[for="${id}"]`), `a visible label above #${id}`);
    assert(await page.isDisabled('#dmxsave') && !(await page.isVisible('#dmxallow')), 'nothing to save yet, and the networks are folded under Advanced');
    // The channel table: number, what it does, the live level; eight channels from the start channel, and the ninth
    assert.deepStrictEqual(await page.$$eval('#dmxchannels tbody tr', (rs) => rs.map((r) => r.children[0].textContent + ' ' + r.querySelector('.field').textContent)),
      ['1 Opacity', '2 Size', '3 Position X', '4 Speed', '5 Volume', '6 Blackout', '7 Pad', '8 Function', '9 Vibes (optional)'], 'the channels, by name');
    await page.fill('#dmxuni', '99999');
    assert(await page.isVisible('#dmxsavedirty'), 'a change says Not saved yet');
    await page.click('#dmxsave');
    await page.waitForFunction(() => /universe/i.test(document.getElementById('msg').textContent));
    assert(/universe/i.test(await page.textContent('#dmxsaveresult')), 'the refusal is under the button too');
    await page.fill('#dmxuni', '2');
    await page.fill('#dmxstart', '101');
    await page.click('#dmxsave');
    await pollFor(page, () => fetch('/api/dmx').then((r) => r.json()).then((d) => d.universe === 2 && d.start === 101));
    await page.waitForSelector('#dmxline:has-text("Listening for Art-Net on universe 2.")');
    await page.waitForSelector('#dmxchannels tr[data-ch="101"]');
    assert.strictEqual(await page.textContent('#dmxchannels tbody tr >> nth=0 >> td >> nth=0'), '101', 'the table follows the start channel');
    assert.strictEqual(await page.textContent('#dmxsaveresult'), 'Saved');
    await page.fill('#dmxstart', '1');                                // back to channel 1, where the rest of this test expects it
    await page.click('#dmxsave');
    await page.waitForSelector('#dmxchannels tr[data-ch="1"]');
    await onPage('DMX lighting desk');
    await sysIndex();
    await chip('DMX lighting desk', 'Ready');
    await page.waitForSelector(`${rowOf('DMX lighting desk')} .navstate:has-text("Listening")`);
    // A box in the mixed state (the module on, DMX itself off, as boxes set up before this were): the row and the
    // page say Off, and switching on sends only DMX's own call. A field being edited is never saved by the switch.
    assert.strictEqual(await post('/api/dmx', { enabled: false }), 200);
    await sys('DMX lighting desk');
    await page.waitForSelector('#sysoff');
    assert.strictEqual(await page.getAttribute('#sysswitch', 'aria-checked'), 'false', 'module on but DMX off shows Off');
    await sysIndex();
    await chip('DMX lighting desk', 'Off');
    assert(!/not listening|inside/.test(await page.textContent(rowOf('DMX lighting desk'))), 'the row no longer points at a second switch');
    await sys('DMX lighting desk');
    await page.waitForSelector('#sysswitchon');
    const dmxCalls = [];
    const dmxSeen = (r) => { if (r.method() === 'POST' && /\/api\/(dmx|modules\/control-dmx)$/.test(r.url())) dmxCalls.push(r.url().replace(/^.*\/api\//, '') + ' ' + r.postData()); };
    page.on('request', dmxSeen);
    await page.click('#sysswitchon');
    await page.waitForSelector('#sysswitch[aria-checked="true"]');
    await page.waitForSelector('#dmxuni');
    assert.deepStrictEqual(dmxCalls, ['dmx {"enabled":true}'], 'switching on from the mixed state sends only the inner call, with nothing but the flag');
    await page.fill('#dmxuni', '7');                                 // typed, not saved
    dmxCalls.length = 0;
    await page.click('#sysswitch');
    await page.waitForSelector('#sysoff');
    assert.deepStrictEqual(dmxCalls, ['modules/control-dmx {"enabled":false}'], 'switching off switches the module off and saves nothing else');
    await page.click('#sysswitchon');
    await page.waitForSelector('#sysswitch[aria-checked="true"]');
    page.off('request', dmxSeen);
    assert.strictEqual((await get('/api/dmx')).universe, 2, 'the switch did not save the universe that was only typed');
    await onPage('DMX lighting desk');
    // MIDI: switch the module on; nothing is plugged in here, so check the card and the learn flow, then turn it off
    await sys('MIDI controller');
    await switchOn('MIDI controller');
    await page.waitForFunction(() => /waiting for a controller/.test(document.getElementById('midiline').textContent));
    assert(await moduleIsOn('control-midi') && (await get('/api/midi')).enabled === true, 'the page switch turned on the module and MIDI itself');
    assert.strictEqual(await page.locator('#miditoggle').count(), 0, 'no second switch inside the MIDI card');
    await page.waitForSelector('#midinomap');
    for (const a of ['vibes', 'vibes_next', 'vibes_dwell']) assert.strictEqual(await page.locator('#midiaction option[value="' + a + '"]').count(), 1, 'the MIDI action list offers ' + a);
    for (const a of ['code_join', 'code_owner']) assert(/hold 3 seconds/.test(await page.textContent('#midiaction option[value="' + a + '"]')), 'the action list offers ' + a + ' and says it is a hold');
    await page.selectOption('#midiaction', 'pad');
    await page.selectOption('#midibank', '1');
    await page.click('#midilearn');
    await page.waitForSelector('#midilearning');
    await page.click('#midicancel');
    await page.waitForSelector('#midilearn');
    assert.strictEqual(await page.getAttribute('#midibuiltin', 'role'), 'switch', 'the built-in map is a real switch');
    await page.click('#midibuiltin');
    await page.waitForFunction(() => { const b = document.getElementById('midibuiltin'); return b && b.getAttribute('aria-checked') === 'false'; });
    assert.strictEqual((await get('/api/midi')).builtin, false, 'the switch applied on tap');
    // Controller profiles: the harness's fake Korg nanoKONTROL2 (pipes, no hardware) is plugged in while the page is
    // open. It is recognised and its layout is drawn; a moved control lights up; a tap changes what a control does.
    const fs = require('fs');
    const midiPlug = path.join(info.midi_dir, 'plug'), midiIn = path.join(info.midi_dir, 'in');
    const nano = '.ctlcard[data-ctl="nanoKONTROL2"]';
    assert.strictEqual(await page.locator('.ctlcard').count(), 0, 'no controller card before one is plugged in');
    fs.writeFileSync(midiPlug, '');
    await page.waitForSelector(nano + ' .ctlline:has-text("Korg nanoKONTROL2: recognised, standard layout on.")', { timeout: 15000 });
    await page.waitForSelector('.ctlcard[data-ctl="keys"] .ctlline:has-text("No built-in layout for this one yet. Teach it below.")');
    assert.strictEqual(await page.locator(nano + ' .ctl').count(), 51, 'every control of the nanoKONTROL2 is drawn');
    assert.strictEqual(await page.locator('.ctlcard[data-ctl="keys"] .ctl').count(), 0, 'an unknown controller has no drawn layout');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="fader1"] .ctlwhat'), 'Opacity');
    // all eight knobs are the shader's (the owner, 2026-10-10); zoom and the two positions are their other selves in the geometry layer
    assert.deepStrictEqual(await page.locator(nano + ' .ctl[data-id^="knob"] .ctlwhat').allTextContents(),
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => 'Shader control ' + n));
    assert.deepStrictEqual(await page.locator(nano + ' .ctl[data-id^="knob"] .ctlalt[data-layer="geometry"]').allTextContents(),
      ['geometry: Zoom', 'geometry: Position X', 'geometry: Position Y', 'geometry: nothing', 'geometry: nothing', 'geometry: nothing', 'geometry: nothing', 'geometry: nothing']);
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="m6"] .ctlwhat'), 'Geometry');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="m8"] .ctlwhat'), 'Mapping mode 2x');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="r7"] .ctlwhat'), 'Fade out / in');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="m7"] .ctlwhat'), 'Rotate');      // over Fade, not beside it
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="r6"] .ctlwhat'), 'Spare');
    // the parts of the controller are tinted and named once under the drawing
    assert.strictEqual(await page.locator(nano + ' .ctl.z-picture').count(), 4, 'the opacity, Geometry, the quarter turn and mapping mode are one zone');
    assert.deepStrictEqual(await page.locator(nano + ' .ctlzone').allTextContents(),
      ['Pads', 'The clip', 'The screen: fade, freeze, stop, black', 'The picture: zoom, place, turn', 'Sound', 'Shaders and Vibes', 'Effects', 'Room']);
    assert.notStrictEqual(await page.locator(nano + ' .ctl[data-id="knob1"]').evaluate((el) => getComputedStyle(el).boxShadow), 'none', 'a zone is drawn');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="r8"] .ctlwhat'), 'Blackout on / off 2x');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="fader8"] .ctlwhat'), 'Spare');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="fader7"] .ctlwhat'), 'Effect amount');
    assert.strictEqual(await page.locator(nano + ' .ctl.lit').count(), 0, 'nothing is lit before a control is moved');
    await page.waitForSelector(nano + ' .ctlquiet:has-text("Nothing received yet. Move a control. If this is a nanoKONTROL2, hold SET MARKER and CYCLE while plugging it in")');
    fs.appendFileSync(midiIn, 'B0 10 40\n');                                    // knob 1 is turned
    await page.waitForSelector(nano + ' .ctl[data-id="knob1"].lit');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="knob1"] .ctlval'), '64');
    assert.strictEqual(await page.locator(nano + ' .ctlquiet').isHidden(), true, 'the "nothing received" line goes with the first message');
    await page.waitForSelector(nano + ' .ctl[data-id="knob1"]:not(.lit)', { timeout: 8000 });      // and goes dark again
    // the geometry layer: one press of M 6 (CC 53) and the card says so and shows the knobs' other selves; a press again and it is over
    fs.appendFileSync(midiIn, 'B0 35 7F\nB0 35 00\n');
    await page.waitForSelector(nano + ' .ctllayer:has-text("Geometry is on")', { timeout: 8000 });
    assert.deepStrictEqual((await page.locator(nano + ' .ctl[data-id^="knob"] .ctlwhat').allTextContents()).slice(0, 4), ['Zoom', 'Position X', 'Position Y', 'Spare']);
    assert.strictEqual(await page.locator(nano + ' .ctlalt.now').count(), 8);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'the layer made the page scroll sideways');
    await page.waitForTimeout(400);
    fs.appendFileSync(midiIn, 'B0 35 7F\nB0 35 00\n');
    await page.waitForFunction((sel) => !document.querySelector(sel + ' .ctllayer'), nano, { timeout: 8000 });
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="knob1"] .ctlwhat'), 'Shader control 1');
    fs.appendFileSync(midiIn, 'B0 00 05\n');                                    // fader 1, far below the box's 100 percent: it waits (pickup)
    await page.waitForSelector(nano + ' .ctl[data-id="fader1"].wait');
    assert.strictEqual((await get('/api/midi')).controllers[0].controls.filter((x) => x.id === 'fader1')[0].pickup, true);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'the drawn layout made the page scroll sideways');
    // a tap opens the chooser; the choice is saved as this person's mapping, and "Back to the standard" undoes it
    await page.click(nano + ' .ctl[data-id="r5"]');
    await page.waitForSelector('#ctldetail #ctlnow:has-text("R 5: Effect on / off (standard layout)")');     // it was spare before effects came
    assert.strictEqual(await page.locator('#ctlaction option[value="opacity"]').count(), 0, 'a button is not offered a fader\'s action');
    await page.selectOption('#ctlaction', 'pad');
    await page.selectOption('#ctlbank', '1');
    await page.selectOption('#ctlindex', '2');
    await page.click('#ctlsave');
    await page.waitForSelector(nano + ' .ctl[data-id="r5"].mine:has-text("Pad B3")');
    await page.waitForSelector(nano + ' .ctlline:has-text("1 control changed by you")');
    let midiMap = (await get('/api/midi')).map;
    assert.deepStrictEqual(midiMap.map((e) => [e.source, e.kind, e.number, e.action, e.bank, e.index]), [['nanoKONTROL2', 'cc', 68, 'pad', 1, 2]]);
    await page.waitForSelector('#midicard .midi-entry:has-text("nanoKONTROL2")');       // and it is listed with the other mappings
    await page.click('#ctlback');
    await page.waitForSelector(nano + ' .ctl[data-id="r5"]:not(.mine):has-text("Effect on / off")');
    assert.strictEqual((await get('/api/midi')).map.length, 0, 'Back to the standard removed the mapping');
    // Save on a guarded control that was not changed is not offered, so the press-twice guard cannot be saved away
    await page.click(nano + ' .ctl[data-id="r8"]');
    await page.waitForSelector('#ctldetail #ctlnow:has-text("R 8: Blackout on / off (standard layout)")');
    assert.strictEqual(await page.isDisabled('#ctlsave'), true, 'Save is off until the choice differs');
    assert.strictEqual(await page.getAttribute('#ctltwice', 'aria-checked'), 'true', 'press twice is on');
    assert.strictEqual(await post('/api/midi/map', { set: { controller: 'nanoKONTROL2', control: 'r8', action: { action: 'blackout' } } }), 200);
    assert.strictEqual((await get('/api/midi')).map.length, 0, 'saving the standard through the API stores nothing either');
    await page.click('#ctltwice');
    assert.strictEqual(await page.isDisabled('#ctlsave'), false, 'switching press twice off is a change');
    await page.click('#ctltwice');
    assert.strictEqual(await page.isDisabled('#ctlsave'), true);
    await page.selectOption('#ctlaction', 'stop');
    assert.strictEqual(await page.locator('#ctltwicerow').isHidden(), true, 'press twice is only for blackout and Room scenes');
    assert.strictEqual(await page.isDisabled('#ctlsave'), false);
    // the whole controller, with the question in place
    await page.click(nano + ' .ctl[data-id="stop"]');
    await page.selectOption('#ctlaction', 'none');
    await page.click('#ctlsave');
    await page.waitForSelector(nano + ' .ctl[data-id="stop"].mine:has-text("Nothing")');
    await page.click(nano + ' .ctlreset');
    await page.waitForSelector('#confirmrow:has-text("back to the standard?")');
    await page.click('#confirmno');
    assert.strictEqual((await get('/api/midi')).map.length, 1, 'answering no keeps the mapping');
    await page.click(nano + ' .ctlreset');
    await page.click('#confirmyes');
    await page.waitForSelector(nano + ' .ctl[data-id="stop"]:not(.mine):has-text("Stop")');
    assert.strictEqual((await get('/api/midi')).map.length, 0);
    // Lights: off for a nanoKONTROL2 until someone switches them on (its LED mode has to be set in Korg's editor first);
    // the real switch applies on tap, the drawn layout marks the controls that have a light, and Test lights runs the
    // sweep. What the box writes to the (fake) controller is read back: fixed three-byte messages, nothing else.
    const midiOut = path.join(info.midi_dir, 'out');
    const wrote = async (re) => {
      for (let i = 0; i < 150; i++) {
        const text = fs.existsSync(midiOut) ? fs.readFileSync(midiOut, 'utf8') : '';
        if (re.test(text)) return text;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('the controller was never sent ' + re);
    };
    await page.waitForSelector(nano + ' .ctllightline:has-text("Lights off.")');
    await page.waitForSelector(nano + ' .ctllightnote:has-text("Set LED mode to External in Korg\'s editor first")');
    assert.strictEqual(await page.getAttribute(nano + ' .ctllights', 'role'), 'switch', 'Lights is a real switch');
    assert.strictEqual(await page.getAttribute(nano + ' .ctllights', 'aria-checked'), 'false', 'off until switched on');
    assert.strictEqual(await page.locator(nano + ' .ctltest').count(), 0, 'no Test lights while the lights are off');
    assert.strictEqual(await page.locator(nano + ' .ctl.haslight').count(), 30, 'the drawn layout marks the thirty controls that have a light');
    assert.strictEqual(await page.locator(nano + ' .ctl[data-id="fader1"].haslight, ' + nano + ' .ctl[data-id="track_prev"].haslight').count(), 0);
    assert(!fs.existsSync(midiOut), 'nothing is written to a controller whose lights are off');
    await page.click(nano + ' .ctllights');
    await page.waitForSelector(nano + ' .ctllights[aria-checked="true"]');
    await page.waitForSelector(nano + ' .ctllightline:has-text("Lights on.")');
    assert.strictEqual((await get('/api/midi')).controllers[0].lights.on, true, 'the switch applied on tap');
    await wrote(/^b0 20 (00|7f)$/m);                                             // S 1 was told what to show (CC 32)
    assert.strictEqual(await page.locator(nano + ' .ctlbright').count(), 0, 'lights of one colour: no brightness choice');
    await page.click(nano + ' .ctltest');
    await page.waitForSelector(nano + ' .ctllightline:has-text("Testing")');
    await wrote(/^b0 47 7f$/m);                                                  // the sweep reached R 8 (CC 71), which is dark otherwise
    await page.waitForSelector(nano + ' .ctltest:not([disabled])', { timeout: 15000 });
    await page.waitForSelector(nano + ' .ctllightline:not(:has-text("Testing"))');
    const sentToNano = (await wrote(/^b0 47 00$/m)).trim().split('\n');            // and back to what the box says
    assert(sentToNano.length >= 60 && sentToNano.every((l) => /^b0 [0-9a-f]{2} (00|7f)$/.test(l)), 'only the profile\'s own messages reach the controller');
    assert.strictEqual(await post('/api/midi/lights', { controller: 'nanoKONTROL2', test: true, bytes: [240, 1, 247] }), 400, 'a request cannot carry bytes');
    assert.strictEqual(await post('/api/midi/lights', { controller: 'keys', test: true }), 409, 'no lights for a controller without a layout');
    assert.strictEqual(await page.locator('.ctlcard[data-ctl="keys"] .ctllights').count(), 0);
    await page.click(nano + ' .ctllights');
    await page.waitForSelector(nano + ' .ctllightline:has-text("Lights off.")');
    assert.strictEqual(await page.locator(nano + ' .ctltest').count(), 0);
    // the switch per controller: a real switch, and the layout is off without unplugging
    assert.strictEqual(await page.getAttribute(nano + ' .ctlstd', 'role'), 'switch');
    await page.click(nano + ' .ctlstd');
    await page.waitForSelector(nano + ' .ctlline:has-text("standard layout off")');
    await page.waitForSelector(nano + ' .ctlstd[aria-checked="false"]');
    assert.strictEqual(await page.textContent(nano + ' .ctl[data-id="fader1"] .ctlwhat'), 'Spare');
    assert.deepStrictEqual((await get('/api/midi')).controllers.map((c) => [c.name, c.standard]), [['nanoKONTROL2', false], ['keys', true]]);
    await page.click(nano + ' .ctlstd');
    await page.waitForSelector(nano + ' .ctlstd[aria-checked="true"]');
    fs.unlinkSync(midiPlug);                                                    // unplugged: the cards go
    await page.waitForFunction(() => document.querySelectorAll('.ctlcard').length === 0, null, { timeout: 15000 });
    await onPage('MIDI controller');
    await switchOff('MIDI controller');
    assert(!(await moduleIsOn('control-midi')), 'switching off switches the MIDI module off');
    await onPage('MIDI controller');
    // Streams: the index says Off before; switch the module on, reject a bad address, save one with a login (hidden),
    // remove it; the index says Set up after (on, but nothing saved)
    await sysIndex();
    await chip('Streams', 'Off');
    await sys('Streams');
    await switchOn('Streams');
    await page.waitForSelector('#streamempty');
    assert(/No streams yet\. A stream is live video/.test(await page.textContent('#streamempty')), 'the empty state says what a stream is');
    assert.strictEqual(await page.textContent('label[for="streamurl"]'), 'Address');
    assert.strictEqual(await page.textContent('#streamadd'), 'Add');
    await page.fill('#streamname', 'Cam');
    await page.fill('#streamurl', 'file:///etc/passwd');
    await page.click('#streamadd');
    await page.waitForFunction(() => /must start with/.test(document.getElementById('msg').textContent));
    assert(/must start with/.test(await page.textContent('#streamerr')), 'the refusal is under the Add button too');
    await page.fill('#streamurl', 'rtsp://admin:hunter2@10.0.0.5/live');
    await page.click('#streamadd');
    await page.waitForSelector('.stream-entry:has-text("rtsp://***@10.0.0.5/live")');
    assert(!(await page.textContent('body')).includes('hunter2'), 'stream password is never shown');
    await sysIndex();
    await chip('Streams', 'Ready');
    await sys('Streams');
    // The row: one primary action (Play) and More; Remove is under More and asks first, naming the stream
    await page.waitForSelector('.stream-entry .lacts');
    assert.deepStrictEqual(await page.$$eval('.stream-entry .lacts button', (bs) => bs.map((b) => b.textContent)), ['Play', 'More'], 'a stream row has Play and More');
    assert.strictEqual(await page.locator('#streamopen').count(), 1, 'with a stream saved the Add form is folded behind "+ Add a stream"');
    await page.click('.stream-entry .morebtn');
    await page.click('.stream-entry .moreacts button:has-text("Remove")');
    await page.waitForSelector('#confirmrow:has-text("Remove Cam? Its address is forgotten.")');
    await page.click('#confirmno');
    assert.strictEqual((await get('/api/streams')).streams.length, 1, '"Keep it" removes nothing');
    await page.click('.stream-entry .moreacts button:has-text("Remove")');
    await page.click('#confirmyes');
    await page.waitForSelector('#streamempty');
    assert(await page.isVisible('#streamname'), 'an empty list has the Add form open');
    await onPage('Streams');
    await sysIndex();
    await chip('Streams', 'Set up');
    // NDI input: off before; switched on in a harness that, like a box where nobody ran the opt-in command, has nothing of
    // NDI set up: the page says so in plain words and names the one command, with the trademark sentence and the link NDI
    // asks for, and its address form is on the same page:
    // a public address is refused under the button, a private one is added, and Remove asks first.
    // WRITTEN AND SYNTAX-CHECKED ONLY: this step had not been run when it was committed (no Playwright on the dev Mac).
    const NDI = 'NDI® input';
    await sysIndex();
    await chip(NDI, 'Off');
    await sys(NDI);
    await switchOn(NDI);
    await page.waitForSelector('#ndiruntime');
    assert(/NDI is not set up on this node/.test(await page.textContent('#ndinotsetup')), 'a box that did not opt in says so in plain words');
    assert(!/is not running/.test(await page.textContent('#ndiruntime')), 'and does not speak of a helper that stopped: there never was one');
    assert.strictEqual(await page.textContent('#ndicommand'), 'sudo nxlx-ndi-runtime install "/path/to/NDI SDK for Linux"', 'the one command is named');
    assert.strictEqual((await get('/api/ndi')).setup, false, 'the route says the same');
    assert((await page.textContent('#ndimark')).includes('NDI® is a registered trademark of Vizrt NDI AB.'), 'the trademark sentence is beside the list of sources');
    assert.deepStrictEqual(await page.$$eval('#ndimark a', (as) => as.map((a) => [a.getAttribute('href'), a.getAttribute('rel'), a.getAttribute('target')])),
      [['https://ndi.video/', 'noopener noreferrer', '_blank'], ['https://ndi.video/tools/', 'noopener noreferrer', '_blank']], 'the links NDI asks for, opened apart from the panel');
    assert.strictEqual(await page.locator('.ndi-entry').count(), 0, 'no source is listed without the helper');
    assert(await page.isVisible('#ndiaddress'), 'the address form is on the same page, open while the list is empty');
    assert.strictEqual(await page.textContent('label[for="ndiaddress"]'), 'Address');
    await page.fill('#ndiaddress', '8.8.8.8');
    await page.click('#ndiaddradd');
    await page.waitForFunction(() => /private network/.test(document.getElementById('ndiaddrerr').textContent));
    await page.fill('#ndiaddress', '192.168.1.20');
    await page.click('#ndiaddradd');
    await page.waitForSelector('.ndiaddr-entry:has-text("192.168.1.20")');
    assert.deepStrictEqual((await get('/api/ndi')).addresses, ['192.168.1.20'], 'the address is saved');
    await page.waitForTimeout(2300);                                             // the list of sources is asked again every 2 seconds
    assert.strictEqual(await page.locator('.ndiaddr-entry').count(), 1, 'the refresh of the sources leaves the address list alone');
    await onPage(NDI);
    await page.click('.ndiaddr-entry .morebtn');
    await page.click('.ndiaddr-entry .moreacts button:has-text("Remove")');
    await page.waitForSelector('#confirmrow:has-text("Remove 192.168.1.20? The node stops asking it for sources.")');
    await page.click('#confirmno');
    assert.strictEqual((await get('/api/ndi')).addresses.length, 1, '"Keep it" removes nothing');
    await page.click('.ndiaddr-entry .moreacts button:has-text("Remove")');
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('.ndiaddr-entry').length === 0);
    assert.strictEqual(await post('/api/play', { ndi: 'RESOLUME (Output)' }), 409, 'a name is never played, only an id');
    // Where sound comes from (D87): three choices (no sound, the source on the screen, one sound source for every
    // NDI picture), a line that says what is arriving, and the delay of the sound against the picture.
    // WRITTEN AND SYNTAX-CHECKED ONLY when it was committed (no Playwright on the dev Mac).
    await page.waitForSelector('#ndisoundnone');
    assert.strictEqual(await page.textContent('#ndisoundcard h2'), 'Where sound comes from');
    assert.deepStrictEqual(await page.$$eval('#ndisoundmode [role=radio]', (bs) => bs.map((b) => [b.textContent, b.getAttribute('aria-checked')])),
      [['No sound', 'true'], ['The source on the screen', 'false'], ['One sound source for every NDI picture', 'false']], 'no sound until someone chooses it (never heard on a box)');
    assert.strictEqual((await get('/api/ndi')).sound, false);
    assert.deepStrictEqual(await page.$$eval('#ndisoundmode .hint', (hs) => hs.map((x) => [x.id, parseFloat(getComputedStyle(x).fontSize) >= 13])),
      [['ndisoundnonehint', true], ['ndisoundownhint', true], ['ndisoundonehint', true]], 'what each choice means, in the page\'s own hint type and never smaller');
    assert(/No sound: NDI pictures are shown without sound/.test(await page.textContent('#ndisoundline')), 'the line says so');
    assert(/it was measured and not listened to.*within 40 ms.*Nobody has yet confirmed by ear/.test(await page.textContent('#ndisoundbody')), 'and exactly what is known of it: what was measured, and what nobody has heard');
    assert.strictEqual(await page.locator('#ndisounddelay').count(), 0, 'no delay to set while there is no sound');
    await page.click('#ndisoundown');
    await page.waitForFunction(() => /No source is on the screen/.test(document.getElementById('ndisoundline').textContent));
    let snd = await get('/api/ndi');
    assert.deepStrictEqual([snd.sound, snd.sound_from, snd.sound_source], [true, '', null], 'each picture\'s own sound: the old switch, on');
    assert.strictEqual(await page.getAttribute('#ndisoundown', 'aria-checked'), 'true');
    // the delay belongs to "one sound source" alone: a picture with its own sender's sound is never moved, so no slider here
    assert.strictEqual(await page.locator('#ndisounddelay').count(), 0, 'no delay to set for a picture that plays its own sound');
    assert.strictEqual(await post('/api/ndi', { action: 'sound_delay', ms: 9000 }), 400, 'held to its bounds by the box, not by the slider');
    assert.strictEqual(await post('/api/ndi', { action: 'sound_delay', ms: 120 }), 200);
    assert.strictEqual((await get('/api/ndi')).sound_delay_ms, 120, 'the number is kept, whatever the mode');
    assert.strictEqual(await post('/api/ndi', { action: 'sound_delay', ms: 0 }), 200);
    // one sound source: nothing is saved until a sender is chosen, and with no sender on the network the picker says so
    await page.click('#ndisoundone');
    await page.waitForSelector('#ndisoundpick');
    assert.strictEqual(await page.$eval('#ndisoundpick', (el) => el.options[el.selectedIndex].textContent), 'No sender is on the network now');
    assert.strictEqual(await page.getAttribute('#ndisoundone', 'aria-checked'), 'true');
    assert.strictEqual((await get('/api/ndi')).sound_from, '', 'opening the picker saves nothing');
    assert.strictEqual(await post('/api/ndi', { action: 'sound_from', id: 'VLC (NDI Audio)' }), 400, 'a name is never a sound source, only an id');
    // (asked beside the page, not from it: a 404 answered to the page's own fetch is a console error, and the page
    // itself must never ask for what is not there; the check at the end holds it to that)
    assert.strictEqual((await page.request.post(base + '/api/ndi', { data: { action: 'sound_from', id: '0123456789ab' }, headers: { 'X-MCTL-Request': '1' } })).status(), 404,
      'and only an id that is on the network now');
    await page.click('#ndisoundnone');
    await page.waitForFunction(() => /No sound: NDI pictures are shown without sound/.test(document.getElementById('ndisoundline').textContent));
    assert.strictEqual((await get('/api/ndi')).sound, false, 'and off again, as it is on a new box');
    assert.strictEqual(await page.locator('#ndisoundpick, #ndisounddelay').count(), 0);
    // With senders (the box's answer is given: the harness has no helper). One has sound and no picture: it is
    // labelled, it has "Use for sound" where the others have Play, and choosing it says that sound was switched on.
    // Then it is connected and sends nothing, and the page says that in so many words.
    {
      const CAM = { id: 'aaaaaaaaaaaa', name: 'STAGE-LAPTOP (Scan Converter)', from: '192.168.1.30:5961' };
      const VOX = { id: 'bbbbbbbbbbbb', name: 'STAGE-LAPTOP (macOS AV Output)', from: '192.168.1.30:5962', sound_only: true };
      const ROW = { id: VOX.id, name: VOX.name, from: VOX.from };
      const world = { sound: false, sound_from: '', source: null, playing: null, sent: [], delay: 0 };
      await page.route('**/api/ndi', async (route) => {
        const answer = async () => {
          // the box's own answer (through the page's own session), with senders and a sound source put into it
          const response = route.request().method() === 'GET' ? await route.fetch() : await page.request.get(base + '/api/ndi');
          const body = await response.json();
          return Object.assign(body, { setup: true, helper: true, runtime: { present: true, loaded: true, version: 'fake', problem: '' }, sources: [CAM, VOX],
            allowed: world.sound_from ? [ROW] : [], sound: world.sound, sound_from: world.sound_from, sound_source: world.source, playing: world.playing, ended: null, sound_delay_ms: world.delay });
        };
        if (route.request().method() === 'POST') {
          const sent = route.request().postDataJSON();
          world.sent.push(sent);
          if (sent.action === 'sound_from') Object.assign(world, { sound: true, sound_from: sent.id, source: sent.id ? Object.assign({ state: 'ready', arriving: false }, ROW) : null });
          if (sent.action === 'sound_delay') world.delay = sent.ms;
          if (sent.action === 'sound') Object.assign(world, { sound: sent.on, source: world.sound_from ? Object.assign({ state: sent.on ? 'ready' : 'off', arriving: false }, ROW) : null });
        }
        await route.fulfill({ status: 200, json: await answer() });
      });
      await page.waitForSelector('.ndi-entry.ndi-soundonly');
      const rows = await page.$$eval('.ndi-entry', (rs) => rs.map((r) => [r.getAttribute('data-id'), (r.querySelector('.ndionly') || {}).textContent || '', Array.from(r.querySelectorAll('.lacts button')).map((b) => b.textContent)]));
      assert.deepStrictEqual(rows, [[CAM.id, '', ['Play']], [VOX.id, 'sound only', ['Use for sound', 'Play']]], 'a sender that sent sound and no picture is labelled, offered for sound first, and Play stays: the label never locks');
      assert(/sent sound and no picture\..*If it does have a picture and was only slow, Play shows it\./.test(await page.textContent('.ndi-soundonly .lnote')), 'and the row says why, and what Play is for');
      await page.click('.ndi-soundonly .ndiusesound');
      await page.waitForFunction(() => /Sound was off: choosing a sound source switched it on\./.test(document.getElementById('msg').textContent));
      assert.deepStrictEqual(world.sent, [{ action: 'sound_from', id: VOX.id }], 'the box is given the id, never a name or an address');
      assert.strictEqual(await page.textContent('#msg'), 'Sound for every NDI picture now comes from ' + VOX.name + '. Sound was off: choosing a sound source switched it on.');
      await page.waitForFunction(() => document.getElementById('ndisoundone').getAttribute('aria-checked') === 'true');
      assert.strictEqual(await page.$eval('#ndisoundpick', (el) => el.options[el.selectedIndex].textContent), VOX.name + ' (' + VOX.from + ') · sound only');
      assert.strictEqual(await page.textContent('#ndisoundline'), 'Sound comes from ' + VOX.name + ' at ' + VOX.from + '. It is on the network; the node connects to it when an NDI picture plays.');
      assert.strictEqual(await page.locator('.ndi-soundonly .ndiusesound').count(), 0, 'it is the sound source now: nothing more to choose on its row');
      assert(/The sound of every NDI picture comes from this sender/.test(await page.textContent('.ndi-soundonly .lnote')));
      // the delay: only now, with one sound source chosen; the sentence that says why; saved when the slider is let go
      await page.waitForSelector('#ndisounddelay');
      assert.strictEqual(await page.textContent('#ndisounddelayhint'), 'Picture and sound come from two senders and may be out of step; set the delay by ear.');
      assert.deepStrictEqual(await page.$eval('#ndisounddelay', (el) => [el.min, el.max, el.value]), ['-250', '500', '0']);
      assert.strictEqual(await page.textContent('#ndisounddelayval'), 'not moved');
      await page.$eval('#ndisounddelay', (el) => { el.value = '120'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
      assert.strictEqual(await page.textContent('#ndisounddelayval'), '120 ms later');
      await page.waitForFunction(() => /now comes 120 ms later/.test(document.getElementById('msg').textContent));
      assert.deepStrictEqual(world.sent[world.sent.length - 1], { action: 'sound_delay', ms: 120 });
      // a picture plays; the sound sender is connected and sends nothing (nothing plays into it)
      world.source = Object.assign({ state: 'playing', arriving: false }, ROW);
      world.playing = { id: CAM.id, name: CAM.name, state: 'playing', message: '', width: 1540, height: 866, fps: 30, counts: { received: 9, shown: 9, dropped: 0 }, container: 'raw',
        audio: { rate: 0, channels: 0, played: 0, arriving: false, level_db: null, silent: true, problem: '', counts: {} } };
      const SILENT = VOX.name + ' is connected and silent: it sends no sound now. The picture plays without sound; when its sound starts, the picture is loaded again with it.';
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want, SILENT);
      // its sound starts: the level and the shape, with where it comes from
      world.source.arriving = true;
      Object.assign(world.playing, { container: 'matroska', audio: { rate: 48000, channels: 6, played: 2, arriving: true, level_db: -31.5, silent: false, problem: '', counts: { received: 90, written: 90, dropped: 0 } } });
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want,
        'Sound from ' + VOX.name + ' at ' + VOX.from + ': arriving, loudest at -31.5 dB (0 is as loud as it goes) · 6 channels (the first 2 are played) at 48000 samples a second · dropped 0');
      // and it stops again under a stream that has a sound track: silence is played, and the page says so
      world.source.arriving = false;
      Object.assign(world.playing.audio, { arriving: false, level_db: null, silent: true });
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want, VOX.name + ' is connected and silent: it sends no sound now, so silence is played until it does.');
      // it keeps changing the form of its sound: held back, the picture plays on, and the page says why
      world.source = Object.assign({ state: 'restless', arriving: true }, ROW);
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want,
        VOX.name + ' keeps changing its sound; pictures play without it for now. The node takes its sound again by itself once it has stopped changing.');
      // away
      world.source = Object.assign({ state: 'away', arriving: false }, ROW);
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want, VOX.name + ' is not on the network now; pictures play without sound.');
      const before = page.viewportSize();
      await page.setViewportSize({ width: 320, height: before.height });
      const soundOut = await page.$$eval('#ndisoundcard *, #ndicard *', (els) => els.filter((e) => { const card = e.closest('.card').getBoundingClientRect(), r = e.getBoundingClientRect();
        return r.width && (r.right > card.right + 1 || r.left < card.left - 1); }).map((e) => e.textContent.slice(0, 40)));
      assert.deepStrictEqual(soundOut, [], 'text sticks out of the sound card or the list at 320 px: ' + JSON.stringify(soundOut));
      await fitsPhone('NDI input with a sound source');
      await page.setViewportSize(before);
      // "No sound" keeps the choice and says so
      world.playing = null;
      await page.click('#ndisoundnone');
      await page.waitForFunction((want) => document.getElementById('ndisoundline').textContent === want, 'No sound: NDI pictures are shown without sound. ' + VOX.name + ' is kept as the sound source for when sound is on again.');
      assert.deepStrictEqual(world.sent[world.sent.length - 1], { action: 'sound', on: false });
      await page.unroute('**/api/ndi');
      await page.waitForFunction(() => document.querySelectorAll('.ndi-entry').length === 0);
    }
    // Which senders this node looks for (D62, 2026-10-11): groups and discovery servers, the Owner's, with the honest
    // words beside them. WRITTEN AND SYNTAX-CHECKED ONLY when it was committed (no Playwright on the dev Mac).
    {
      await page.waitForSelector('#ndiscopecard');
      assert.strictEqual(await page.textContent('#ndiscopecard h2'), 'Which senders this node looks for');
      assert.strictEqual(await page.textContent('#ndiscopenow'), 'Not looking yet: NDI is not set up on this node.', 'not set up is said as that, not as "no senders in a group"');
      assert(/They are not a password and they encrypt nothing/.test(await page.textContent('#ndiscopenote')), 'the honest words are beside the settings');
      assert(/NDI documents no setting that stops that/.test(await page.textContent('#ndiscopenote')), 'and that the box goes on listening on the local network');
      assert.strictEqual(await page.textContent('#ndigroupempty'), "No group set: the node looks in NDI's default group, Public.");
      assert.strictEqual(await page.textContent('#ndidiscoveryempty'), 'No discovery server set.');
      // The two halves (2026-10-12): the list is named as what this box ASKS, and under "Use this box's own discovery
      // server" stands the state of the server this node runs and whether the two fit.
      assert((await page.$$eval('#ndiscopecard .field', (els) => els.map((e) => e.textContent))).includes('Discovery servers this node asks'), 'the list says whose servers these are');
      assert(/finding one does not prove that a discovery server is in use/.test(await page.textContent('#ndiscopenote')), 'a sender found on the local network proves nothing about a server');
      await page.waitForSelector('#ndiownline');
      assert.strictEqual(await page.textContent('#ndiownline'), "This node runs no discovery server (none is set up), and this switch is off. The two fit.");
      assert(!(await page.$eval('#ndiownline', (e) => e.classList.contains('warn'))), 'a pair that fits is not a warning');
      await page.click('#ndiown');
      await page.waitForFunction(() => document.getElementById('ndiownline').textContent === 'This is on, but no discovery server is set up on this node, so it does nothing.');
      assert(await page.$eval('#ndiownline', (e) => e.classList.contains('warn')), 'a pair that does not fit is a warning');
      assert.strictEqual((await get('/api/ndi')).own_discovery, true, 'the switch is saved');
      assert(!(await page.$('#ndiownoff')), 'no button to switch on a server that is not set up');
      await page.click('#ndiown');
      await page.waitForFunction(() => /The two fit\.$/.test(document.getElementById('ndiownline').textContent));
      assert.strictEqual((await get('/api/ndi')).own_discovery, false, 'and off again, as it is on a new box');
      await page.click('#ndigroupopen');
      await page.fill('#ndigroup', 'a,b');
      await page.click('#ndigroupadd');
      await page.waitForFunction(() => /no comma/.test(document.getElementById('ndigrouperr').textContent));
      await page.fill('#ndigroup', 'Leyline Staff');
      await page.click('#ndigroupadd');
      await page.waitForSelector('.ndigroup-entry:has-text("Leyline Staff")');
      assert.deepStrictEqual((await get('/api/ndi')).groups, ['Leyline Staff'], 'the group is saved exactly as typed');
      await page.click('#ndidiscopen');
      await page.fill('#ndidiscovery', '8.8.8.8');
      await page.click('#ndidiscoveryadd');
      await page.waitForFunction(() => /private network/.test(document.getElementById('ndidiscoveryerr').textContent));
      await page.fill('#ndidiscovery', '192.168.1.5:5959');
      await page.click('#ndidiscoveryadd');
      await page.waitForSelector('.ndidisc-entry:has-text("192.168.1.5:5959")');
      const scoped = await get('/api/ndi');
      assert.deepStrictEqual([scoped.discovery, scoped.discovery_now], [['192.168.1.5:5959'], []], 'saved, and not said to be in force on a box that cannot hand it to NDI');
      assert(!/nxlx-ndi-runtime refresh/.test(scoped.notice), 'a box with no NDI set-up at all is not told to refresh one: ' + scoped.notice);
      assert.strictEqual(await page.textContent('#ndiscopenow'), 'Not looking yet: NDI is not set up on this node.', 'and the line still says why nothing is looked for');
      assert.strictEqual(await page.textContent('#ndiallowedempty'), 'No pad holds an NDI source yet.');
      const before = page.viewportSize();
      await page.setViewportSize({ width: 320, height: before.height });
      const scopeOut = await page.$$eval('#ndiscopecard *, #ndiallowedcard *', (els) => els.filter((e) => { const card = e.closest('.card').getBoundingClientRect(), r = e.getBoundingClientRect();
        return r.width && (r.right > card.right + 1 || r.left < card.left - 1); }).map((e) => e.textContent.slice(0, 40)));
      assert.deepStrictEqual(scopeOut, [], 'text sticks out of the NDI cards at 320 px: ' + JSON.stringify(scopeOut));
      await fitsPhone('NDI input with a group and a discovery server');
      await page.setViewportSize(before);
      assert.strictEqual(await post('/api/ndi', { action: 'remove_group', group: 'Leyline Staff' }), 200);
      assert.strictEqual(await post('/api/ndi', { action: 'remove_discovery', server: '192.168.1.5:5959' }), 200);
    }
    await onPage(NDI);
    await sysIndex();
    await chip(NDI, 'Set up');
    await sys(NDI);
    await switchOff(NDI);
    assert(!(await moduleIsOn('inputs-ndi')), 'the NDI input is off again, as it is on a new box');
    // The NDI discovery server on the box (D85): the Owner's page. The harness, like a box where nobody ran the command,
    // has nothing of it set up: the page says so with the one command, the settings are kept all the same, and the
    // honest words are on the page. WRITTEN AND SYNTAX-CHECKED ONLY when it was committed (no Playwright on the dev Mac).
    {
      const DS = 'NDI® discovery server';
      await sysIndex();
      await chip(DS, 'Off');
      assert(!(await moduleIsOn('ndi-discovery')), 'the discovery server is off on a new box');
      await sys(DS);
      await switchOn(DS);
      await page.waitForSelector('#ndiscnotsetup');
      assert(/is not set up on this node, so nothing listens/.test(await page.textContent('#ndiscnotsetup')), 'a box without the set-up says so');
      assert.strictEqual(await page.textContent('#ndisccommand'), 'sudo nxlx-ndi-runtime server install "/path/to/NDI SDK for Linux"', 'the one command is named');
      // The two halves (2026-10-12): the page says it RUNS a server, and whether this box's own input asks it. NDI
      // input is off here, so the line says that and there is no switch.
      assert.strictEqual(await page.textContent('#ndisccard h2'), 'The discovery server this node runs');
      assert(/That is one half\. The other half is whether this node's own NDI input asks it/.test(await page.textContent('#ndiscwhat')), 'the page names both halves');
      await page.waitForSelector('#ndiscownline');
      assert.strictEqual(await page.textContent('#ndiscownline'), 'NDI input is switched off on this node, so this node itself asks no discovery server. Other machines can still use this one.');
      assert(!(await page.$('#ndiscown')), 'no switch for an input that is off');
      const ds = await get('/api/ndi/discovery');
      assert.strictEqual(ds.own, false, 'and the answer says this box does not ask its own server');
      assert.deepStrictEqual([ds.setup, ds.supervisor, ds.listening, ds.network, ds.port, ds.module], [false, false, null, 'wired', 5959, true]);
      assert(/not a password: anything that can reach it can register with it/.test(await page.textContent('#ndiscnote')), 'what a discovery server is not');
      assert(/never part of nxlx\.mastercontrol and the node never downloads it/.test(await page.textContent('#ndiscnote')), 'and where the program comes from');
      assert((await page.textContent('#ndiscmark')).includes('NDI® is a registered trademark of Vizrt NDI AB.'), 'the trademark sentence');
      assert.deepStrictEqual(await page.$$eval('#ndiscnetwork option', (os) => os.map((o) => o.value)), ['wired', 'wifi', 'all']);
      assert(!(await page.isVisible('#ndiscallwarn')), 'no warning while one network is chosen');
      await page.selectOption('#ndiscnetwork', 'all');
      assert(await page.isVisible('#ndiscallwarn'), 'choosing every network says what that means');
      await page.fill('#ndiscport', '80');
      await page.click('#ndiscsave');
      await page.waitForFunction(() => /1024 to 65535/.test(document.getElementById('ndiscerr').textContent));
      await page.fill('#ndiscport', '6000');
      await page.click('#ndiscsave');
      await pollFor(page, () => fetch('/api/ndi/discovery').then((r) => r.json()).then((d) => d.network === 'all' && d.port === 6000));
      const before = page.viewportSize();
      await page.setViewportSize({ width: 320, height: before.height });
      // asked and measured in one step in the page: between two steps the saved answer draws the cards again (seen in CI, 2026-10-12)
      const dsOut = await page.evaluate(() => Array.from(document.querySelectorAll('#ndisccard *, #ndiscsetcard *, #ndiscnotecard *')).filter((e) => { const card = e.closest('.card').getBoundingClientRect(), r = e.getBoundingClientRect();
        return r.width && (r.right > card.right + 1 || r.left < card.left - 1); }).map((e) => e.textContent.slice(0, 40)));
      assert.deepStrictEqual(dsOut, [], 'text sticks out of the discovery server cards at 320 px: ' + JSON.stringify(dsOut));
      await fitsPhone('NDI discovery server, not set up');
      await page.setViewportSize(before);
      assert.strictEqual(await post('/api/ndi/discovery', { network: 'wired', port: 5959 }), 200);
      await onPage(DS);
      await sysIndex();
      await chip(DS, 'Set up');
      await sys(DS);
      await switchOff(DS);
      assert(!(await moduleIsOn('ndi-discovery')), 'the discovery server is off again, as it is on a new box');
    }
    // Schedule: switch the module on, add an entry, turn the schedule on and off, remove the entry
    await sys('Schedule');
    await switchOn('Schedule');
    await page.waitForSelector('#schedclock');
    const schedRow = (n) => `.sched-entry >> nth=${n}`;
    const schedNames = () => page.$$eval('.sched-entry .lname', (ns) => ns.map((x) => x.textContent));
    const schedDays = () => page.$$eval('#scheddays button[aria-pressed="true"]', (bs) => bs.map((b) => b.textContent));
    async function removeEntry(n) {
      await page.click(`${schedRow(n)} >> .morebtn`);
      await page.click(`${schedRow(n)} >> button:text-is("Remove")`);
      await page.waitForSelector('#confirmrow');
      await page.click('#confirmyes');
    }
    assert(/^Node time now: (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ [A-Z][a-z]{2}, \d\d:\d\d \(.+\)$/.test(await page.textContent('#schedclock')), 'the box time, readable, with its zone: ' + await page.textContent('#schedclock'));
    assert(/^No entries yet\. An entry makes something happen by itself at a set time/.test(await page.textContent('#schedempty')), 'the empty state says what an entry is for');
    for (const id of ['schedtime', 'schedaction', 'schedlabel']) assert(await page.isVisible(`label[for="${id}"]`), `a visible label above #${id}`);
    assert(/An entry runs only if the node is on at that minute\. A missed entry is not caught up\./.test(await page.textContent('#schedform')), 'the form says what happens to a missed entry');
    // What happens, in plain words; a choice whose feature is off is marked; the old start script is under Advanced
    assert.deepStrictEqual(await page.$$eval('#schedaction option', (os) => os.map((o) => o.textContent)),
      ['Play a clip', 'Start Vibes (Vibes is off)', 'Apply a Room scene (Room is off)', 'Projectors on (Projectors is off)', 'Projectors off (Projectors is off)',
        'Screen to black', 'Screen back on', 'Stop playing', 'Old start script'], 'the choices of the schedule');
    assert.strictEqual(await page.locator('#schedaction optgroup[label="Advanced"] option[value="preset"]').count(), 1, 'the old start script is under Advanced');
    // Choosing one that is off says so and has the switch right there; it is switched on without leaving the page
    await page.selectOption('#schedaction', 'vibes');
    assert(/Vibes is switched off, so this will do nothing\./.test(await page.textContent('#schedoff')), 'choosing Vibes while it is off says so');
    assert.strictEqual(await page.textContent('#schedoffon'), 'Switch Vibes on');
    await page.click('#schedoffon');
    await page.waitForFunction(() => !document.getElementById('schedoff') && /Vibes is switched on/.test(document.getElementById('msg').textContent));
    assert(await moduleIsOn('shaders'), 'the button switched Vibes on in place');
    assert.strictEqual(await page.textContent('#schedaction option[value="vibes"]'), 'Start Vibes', 'the mark is gone once it is on');
    assert.strictEqual(await page.textContent('#syspage .syshead :is(h1, h2)'), 'Schedule', 'still on the Schedule page');
    // Days: three shortcuts above seven chips
    await page.click('#schedshort button:text-is("Weekdays")');
    assert.deepStrictEqual(await schedDays(), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'Weekdays');
    await page.click('#schedshort button:text-is("Weekend")');
    assert.deepStrictEqual(await schedDays(), ['Sat', 'Sun'], 'Weekend');
    await page.click('#schedshort button:text-is("Every day")');
    assert.strictEqual((await schedDays()).length, 7, 'Every day');
    await page.selectOption('#schedaction', 'stop');
    await page.fill('#schedlabel', 'Close');
    await page.click('#schedadd');
    await page.waitForSelector('.sched-entry:has-text("18:00 \u00b7 Stop playing")');
    assert.strictEqual(await page.textContent('.sched-entry .state'), 'Every day \u00b7 Close', 'the days in words, then the note');
    await page.waitForSelector('#schednext');
    assert(/^Next: (today|tomorrow) 18:00, Stop playing$/.test(await page.textContent('#schednext')), 'what happens next: ' + await page.textContent('#schednext'));
    assert.strictEqual(await page.locator('#schedtoggle').count(), 0, 'no second switch inside the Schedule card');
    let sched = await get('/api/schedule');
    assert(sched.enabled === true && sched.entries.length === 1, 'with no entries the switch turned the schedule on without asking, and the entry was added');
    // Off: only the schedule's own flag; the module stays on and the entries are kept
    await switchOff('Schedule');
    sched = await get('/api/schedule');
    assert(sched.enabled === false && sched.entries.length === 1 && await moduleIsOn('scheduler'), 'switching off keeps the module on and the entries saved');
    await sysIndex();
    await chip('Schedule', 'Off');
    await page.waitForSelector(`${rowOf('Schedule')} .navstate:has-text("1 entry saved, not running")`);
    // On with a saved entry: it would start running at once, so the switch asks first, in place
    await sys('Schedule');
    await page.click('#sysswitchon');
    await page.waitForSelector('#confirmrow:has-text("Switch the schedule on? 1 entry will start running at its time.")');
    await fitsPhone('Schedule page, asking');
    await page.click('#confirmno');
    await page.waitForSelector('#sysswitchon');
    assert.strictEqual(await page.locator('#confirmrow').count(), 0, 'the question is gone after "Not yet"');
    assert.strictEqual((await get('/api/schedule')).enabled, false, '"Not yet" leaves the schedule off');
    await page.click('#sysswitchon');
    await page.click('#confirmyes');
    await page.waitForSelector('#sysswitch[aria-checked="true"]');
    sched = await get('/api/schedule');
    assert(sched.enabled === true && sched.entries.length === 1 && sched.entries[0].label === 'Close', 'switching on kept the saved entry');
    await sysIndex();
    await chip('Schedule', 'Ready');
    await page.waitForSelector(`${rowOf('Schedule')} .navstate:has-text("18:00 Stop")`);    // the row shows the next one
    await sys('Schedule');
    // A second entry, earlier in the day: the list is in time order, and its days read "Mon to Fri"
    await page.waitForSelector('.sched-entry');
    await page.click('#schedopen');
    await page.fill('#schedtime', '09:30');
    await page.click('#schedshort button:text-is("Weekdays")');
    await page.selectOption('#schedaction', 'blackout');
    await page.click('#schedadd');
    await page.waitForFunction(() => document.querySelectorAll('.sched-entry').length === 2);
    assert.deepStrictEqual(await schedNames(), ['09:30 \u00b7 Screen to black', '18:00 \u00b7 Stop playing'], 'entries are sorted by time');
    assert.strictEqual(await page.textContent(`${schedRow(0)} >> .state`), 'Mon to Fri');
    // Edit: the same form, filled in. Saving changes that entry, keeps its id, and leaves the other one alone.
    const schedBefore = await get('/api/schedule');
    await page.click(`${schedRow(0)} >> .morebtn`);
    assert.deepStrictEqual(await page.$$eval('.sched-entry .moreacts button', (bs) => bs.map((b) => b.textContent)), ['Edit', 'Remove'], 'Edit and Remove are under More');
    await page.click(`${schedRow(0)} >> button:text-is("Edit")`);
    await page.waitForSelector('#schedformtitle:text-is("Change the entry")');
    assert.strictEqual(await page.inputValue('#schedtime'), '09:30', 'the form holds the entry\'s time');
    assert.strictEqual(await page.inputValue('#schedaction'), 'blackout', 'and what it does');
    assert.deepStrictEqual(await schedDays(), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'and its days');
    assert.strictEqual(await page.textContent('#schedadd'), 'Save changes');
    await page.fill('#schedtime', '19:15');
    await page.click('#scheddays button:text-is("Sat")');
    await page.selectOption('#schedaction', 'show');
    await page.click('#schedadd');
    await page.waitForSelector('.sched-entry:has-text("19:15 \u00b7 Screen back on")');
    const schedAfter = await get('/api/schedule');
    const wasEntry = schedBefore.entries.find((e) => e.action === 'blackout'), isEntry = schedAfter.entries.find((e) => e.action === 'show');
    assert(schedAfter.entries.length === 2 && isEntry && isEntry.id === wasEntry.id && isEntry.time === '19:15' && isEntry.days.join() === '0,1,2,3,4,5',
      'the edit changed that entry and kept its id: ' + JSON.stringify(schedAfter.entries));
    assert(schedAfter.entries.some((e) => e.label === 'Close' && e.action === 'stop' && e.time === '18:00'), 'the other entry is untouched by the edit');
    assert.deepStrictEqual(await schedNames(), ['18:00 \u00b7 Stop playing', '19:15 \u00b7 Screen back on'], 'the edited entry moved to its place in time order');
    assert.strictEqual(await page.textContent(`${schedRow(1)} >> .state`), 'Mon to Sat');
    assert.strictEqual(await page.textContent('#schedformtitle, #schedopen'), '+ Add an entry', 'the form is folded again after the edit');
    await onPage('Schedule');
    // A laptop: the list on the left, the form beside it, nothing sticking out
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.waitForFunction(() => { const l = document.getElementById('schedlist'), f = document.getElementById('schedopen'); return l && f && f.getBoundingClientRect().left > l.getBoundingClientRect().right - 2; });
    await fitsCard('.card, #syspage', 'Schedule page on a laptop');
    assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Schedule on a laptop is not wider than the window');
    await page.setViewportSize({ width: 390, height: 844 });
    // Remove is under More, asks first and names the entry; "Keep it" removes nothing
    await page.click(`${schedRow(1)} >> .morebtn`);
    await page.click(`${schedRow(1)} >> button:text-is("Remove")`);
    await page.waitForSelector('#confirmrow:has-text("Remove 19:15 Screen back on (Mon to Sat)? It will no longer happen.")');
    await page.click('#confirmno');
    assert.strictEqual((await get('/api/schedule')).entries.length, 2, '"Keep it" removes nothing');
    await page.click(`${schedRow(1)} >> button:text-is("Remove")`);
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('.sched-entry').length === 1);
    await removeEntry(0);
    await page.waitForSelector('#schedempty');
    await page.selectOption('#schedaction', 'preset');
    await page.fill('#schedpreset', 'startlessonce01');
    await page.click('#schedadd');
    await page.waitForSelector('.sched-entry:has-text("Old start script startlessonce01")');
    await removeEntry(0);
    await page.waitForSelector('#schedempty');
    // Vibes was switched on from the schedule's form: off again, on its own page, as the rest of this test expects
    await sys('Shaders and Vibes');
    await switchOff('Shaders and Vibes');
    await sys('Schedule');
    await page.waitForSelector('#schedempty');
    await onPage('Schedule');
    // Projectors: a public address is refused; the harness's fake PJLink projector (loopback, allowed there only)
    // is added, says who it is, shows its state, lamp hours and a warning in its one state line, has ONE power button
    // that follows its state, takes an input, names for its inputs and a blanked picture
    await sys('Projectors');
    await switchOn('Projectors');
    await page.waitForSelector('#projline');
    assert.strictEqual(await page.textContent('#projline'), 'No projectors yet. On the projector, open its network menu and switch PJLink on. Then add it here.', 'the empty state says the first step');
    assert(!/Beamer/.test(await page.textContent('#sysbody')), 'no word about the old Beamer buttons');
    for (const id of ['projname', 'projhost', 'projport', 'projpw']) assert(await page.isVisible(`label[for="${id}"]`), `a visible label above #${id}`);
    assert.strictEqual(await page.textContent('#projadd'), 'Add');
    await page.fill('#projname', 'Main');
    await page.fill('#projhost', '8.8.8.8');
    await page.click('#projadd');
    await page.waitForFunction(() => /private/.test(document.getElementById('msg').textContent));
    assert(/private/.test(await page.textContent('#projerr')), 'the refusal is under the Add button too');
    await page.fill('#projhost', '127.0.0.1');
    await page.fill('#projport', String(info.projector_ports[0]));
    await page.fill('#projpw', 'secret1');
    await page.click('#projadd');
    await page.waitForSelector('.proj-entry:has-text("password set")');
    // The password is gone from the form (page.content() does not show what an input holds, so ask the input),
    // and no answer of the API carries it. With a projector in the list the form is behind "+ Add a projector".
    await page.click('#projopen');
    if (await page.inputValue('#projpw') !== '') problems.push('the projector password is still in the form');
    await page.click('#projcancel');
    await page.waitForSelector('#projopen');
    const told = await page.evaluate(() => Promise.all(['/api/projectors', '/api/health', '/api/status', '/api/modules'].map((u) => fetch(u).then((r) => r.text()))));
    if (told.join(' ').includes('secret1')) problems.push('the projector password came back from the API');
    if (!told[0].includes('"has_password": true') && !told[0].includes('"has_password":true')) problems.push('the projector list did not answer: ' + told[0].slice(0, 200));
    if ((await page.content()).includes('secret1')) problems.push('the projector password came back to the page');
    await page.waitForSelector('.proj-details:has-text("NXLX Test Works FP-1")', { timeout: 15000 });
    {
      // A model that already starts with the maker is not printed after it ("EPSON EPSON X27")
      const both = async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch(), body = await response.json();
        (body.projectors || []).forEach((q) => { q.details = Object.assign({}, q.details, { maker: 'EPSON', model: 'epson X27', name: '' }); });
        await route.fulfill({ response, json: body });
      };
      await page.route('**/api/projectors', both);
      await page.waitForSelector('.proj-details:has-text("epson X27")', { timeout: 15000 });
      const line = await page.textContent('.proj-details');
      assert(!/EPSON epson/i.test(line) && /^epson X27/.test(line), 'the maker is not repeated when the model starts with it: ' + line);
      await page.unroute('**/api/projectors', both);
      await page.waitForSelector('.proj-details:has-text("NXLX Test Works FP-1")', { timeout: 15000 });
      // The same in what Test of the add form says (the answer is made up here: a projector that answers "EPSON" and "EPSON X27")
      const asked = async (route) => {
        if (route.request().method() !== 'POST' || !/"test"/.test(route.request().postData() || '')) return route.fallback();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ test: { pjlink: { ok: true, maker: 'EPSON', model: 'EPSON X27' } } }) });
      };
      await page.route('**/api/projectors', asked);
      await page.click('#projopen');
      await page.fill('#projhost', '127.0.0.1');
      await page.click('#projtest');
      await page.waitForFunction(() => /PJLink answers/.test(document.getElementById('projfound').textContent));
      const found = await page.textContent('#projfound');
      assert(/^PJLink answers: EPSON X27\./.test(found), 'the Test result does not repeat the maker: ' + found);
      await page.unroute('**/api/projectors', asked);
      await page.click('#projcancel');
      await page.waitForSelector('#projopen');
    }
    await page.waitForSelector('.proj-status:has-text("lamp 1234 h")', { timeout: 15000 });
    if (!/^On/.test(await page.textContent('.proj-status'))) problems.push('the projector status does not say On: ' + await page.textContent('.proj-status'));
    await page.waitForSelector('.proj-status .proj-warn:has-text("Warning: filter")');       // the warning is in the state line
    // One power button, from the state: it is on, so the button turns it off; the row has that and More, nothing else
    await page.waitForSelector('.proj-power:text-is("Turn off")');
    assert.deepStrictEqual(await page.$$eval('.proj-entry .lacts button', (bs) => bs.map((b) => b.textContent)), ['Turn off', 'More'], 'a projector row has one power button and More');
    // A tap is not lost to the page's own redraw: the 5 second look draws the list again when an answer differs (here
    // every answer does), and a press held across it acts on its release, once, with no second try.
    {
      // (an answer still on its way when the route is taken off is let go: its fulfil would throw "already handled")
      const moving = (route) => route.fetch().then((res) => res.json().then((d) => route.fulfill({ response: res, json: Object.assign(d, { asked_at: Date.now() }) })))
        .catch((e) => (/already handled/.test(String(e && e.message)) ? null : route.continue().catch(() => null)));
      await page.route('**/api/projectors', moving);
      const more = page.locator('.proj-entry .lacts button.morebtn').first();
      const box = await more.boundingBox();
      await page.focus('.proj-entry .proj-power');                       // a control that stays: its blur at the press is not a release
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const held = await more.elementHandle();
      await page.waitForTimeout(6500);                                     // longer than the look
      assert(await held.evaluate((el) => el.isConnected), 'the control under the finger is not replaced while it is pressed');
      await page.mouse.up();
      await page.waitForSelector('.proj-entry .morebtn[aria-expanded="true"]', { timeout: 3000 });
      await page.unroute('**/api/projectors', moving);
      await page.click('.proj-entry .morebtn[aria-expanded="true"]');
      await page.waitForSelector('.proj-entry .morebtn[aria-expanded="true"]', { state: 'detached' });
    }
    // Inputs: a plain hint from the PJLink kind until somebody names them; the choice applies when made
    assert.deepStrictEqual(await page.$$eval('.proj-input option', (os) => os.map((o) => o.textContent)),
      ['Choose...', 'RGB 1 (computer, VGA)', 'Digital 1 (HDMI or DVI)', 'Digital 2 (HDMI or DVI)'], 'unnamed inputs say what kind of socket they are');
    assert(await page.isVisible('label[for^="projinput-"]'), 'the input choice has a visible label');
    await page.selectOption('.proj-input', '31');
    await page.waitForSelector('.proj-status:has-text("input Digital 1 (HDMI or DVI)")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '31') problems.push('the fake projector is not on input 31');
    // More: the secondary actions in plain words, Remove last
    await page.click('.proj-entry .morebtn');
    assert.deepStrictEqual(await page.$$eval('.proj-entry .moreacts button', (bs) => bs.map((b) => b.textContent)),
      ['Blank the picture', 'Mute the sound', 'Name the inputs', 'Check now', 'Read details again', 'Test', 'Edit', 'Remove'], 'what is under More, in order');
    // Name the inputs: one row per input, one Save names; naming an input that is not in use does not switch to it
    await page.click('.proj-namebtn');
    await page.waitForSelector('#projnames');
    assert(/Naming an input does not switch the projector\./.test(await page.textContent('#projnames')), 'the naming panel says it does not switch');
    assert.strictEqual(await page.locator('.proj-nameinput').count(), 3, 'one field per input');
    assert(await page.isDisabled('#projnamessave'), 'no names to save yet');
    await page.fill('.proj-nameinput[data-code="32"]', 'Box');
    await page.fill('.proj-nameinput[data-code="31"]', 'Matrix');
    await page.click('#projnamessave');
    await page.waitForSelector('.proj-input option:has-text("Box (Digital 2)")', { state: 'attached', timeout: 15000 });
    await page.waitForSelector('.proj-status:has-text("input Matrix (Digital 1)")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '31') problems.push('naming an input switched the projector to it');
    assert.strictEqual(await page.locator('#projnames').count(), 0, 'the naming panel closes after Save names');
    // "Show" in the naming panel does switch, so the person can see which socket is which
    await page.click('.proj-entry .morebtn');
    await page.click('.proj-namebtn');
    await page.click('button[aria-label="Show Digital 2 (HDMI or DVI) on Main"]');
    await page.waitForSelector('.proj-status:has-text("input Box (Digital 2)")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '32') problems.push('Show did not switch the projector to that input');
    await page.click('button[aria-label="Show Digital 1 (HDMI or DVI) on Main"]');
    await page.waitForSelector('.proj-status:has-text("input Matrix (Digital 1)")', { timeout: 15000 });
    await page.click('#projnamescancel');
    await page.click('.proj-entry .morebtn');
    await page.click('button[aria-label="Check Main"]');          // a fresh status, so a wrong switch would show
    await page.waitForFunction(() => /Power: on/.test(document.querySelector('.proj-entry').textContent), null, { timeout: 15000 });
    await page.click('button[aria-label="Blank the picture on Main"]');
    await page.waitForSelector('.proj-status:has-text("picture muted")', { timeout: 15000 });
    await page.click('button[aria-label="Show the picture on Main"]');
    await page.waitForFunction(() => !/muted/.test(document.querySelector('.proj-status').textContent), null, { timeout: 15000 });
    await page.click('button[aria-label="Read the details of Main again"]');
    await page.waitForFunction(() => /Read details again: done/.test(document.getElementById('msg').textContent));
    // Turn off asks first, in place, naming the projector and what it costs; "Keep it on" sends nothing
    await page.click('.proj-power');
    await page.waitForSelector('#confirmrow:has-text("Turn off Main? It needs about a minute to cool before it can come on again.")');
    await page.click('#confirmno');
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '1') problems.push('"Keep it on" switched the projector off');
    await page.click('.proj-power');
    await page.click('#confirmyes');
    await page.waitForSelector('.proj-power:text-is("Turn on")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '0') problems.push('Turn off did not switch the projector off');
    assert(/\bon\b/.test(await page.getAttribute('.proj-power', 'class')), 'Turn on is the accent button');
    assert(/^Off/.test(await page.textContent('.proj-status')), 'the state line says Off');
    // Cooling down: this fake goes straight to standby, so the box's answer is given that state on its way to the
    // page. The button waits, disabled, and says so. (Warming up is the second fake projector, further down.)
    const cooling = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch(), d = await res.json();
      d.projectors.forEach((x) => { if (x.status && x.status.ok) x.status.power = 'cooling down'; });
      await route.fulfill({ response: res, json: d });
    };
    await page.route('**/api/projectors', cooling);
    await page.waitForSelector('.proj-power:text-is("Cooling down...")', { timeout: 15000 });
    assert(await page.isDisabled('.proj-power'), 'no power button to press while it cools');
    assert(/^Cooling down/.test(await page.textContent('.proj-status')));
    await page.unroute('**/api/projectors', cooling);
    await page.waitForSelector('.proj-power:text-is("Turn on")', { timeout: 15000 });
    await page.click('.proj-power');                                 // on needs no question
    await page.waitForSelector('.proj-power:text-is("Turn off")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '1') problems.push('Turn on did not switch the projector on');
    await page.waitForSelector('.proj-status:has-text("input Matrix (Digital 1)")', { timeout: 15000 });
    // Edit, in place: the add form filled in. Nothing to save until something changed; a refusal is said under the
    // button; the password is never in the form; a rename keeps the password and the input names.
    await page.click('button[aria-label="Edit Main"]');                 // More is still open
    await page.waitForSelector('#projedit');
    if (!(await page.isDisabled('#projeditsave'))) problems.push('Save changes can be pressed with nothing changed');
    if (await page.inputValue('#projeditpw') !== '') problems.push('the edit form has something in its password field');
    if (!/A password is set\. Type a new one to change it, or leave empty to keep it\./.test(await page.textContent('#projeditpwhint'))) problems.push('the edit form does not say that a password is set');
    for (const id of ['projeditname', 'projedithost', 'projeditport', 'projeditpw']) {
      if (!(await page.locator(`label[for="${id}"]`).isVisible())) problems.push(`no visible label above #${id}`);
    }
    if (await page.inputValue('#projedithost') !== '127.0.0.1' || await page.inputValue('#projeditport') !== String(info.projector_ports[0])) problems.push('the edit form is not filled in with the projector\'s address and port');
    if (await page.isVisible('#projeditmoved')) problems.push('the new-address hint shows before the address was changed');
    await page.fill('#projedithost', '8.8.8.8');
    if (await page.isDisabled('#projeditsave')) problems.push('Save changes stays disabled after a change');
    if (!/If the password belongs to the old projector only, remove it or type the new one\./.test(await page.textContent('#projeditmoved')) || !(await page.isVisible('#projeditmoved')))
      problems.push('a new address does not say that the stored password is used there');
    await page.click('#projeditsave');
    await page.waitForSelector('#projediterr:has-text("private network")');
    await page.fill('#projedithost', '127.0.0.1');
    if (!(await page.isDisabled('#projeditsave'))) problems.push('Save changes is enabled again although the address is back as it was');
    await page.fill('#projeditname', 'Main wall');
    await page.click('#projeditclear');                              // "Remove the password": the field is closed, and what was typed stays
    await page.waitForSelector('#projeditpwhint:has-text("will be removed")');
    if (!(await page.isDisabled('#projeditpw'))) problems.push('the password field is still open with Remove the password on');
    if (await page.inputValue('#projeditname') !== 'Main wall') problems.push('the name being typed was lost when the form was drawn again');
    await page.click('#projeditclear');
    await page.waitForSelector('#projeditpwhint:has-text("A password is set")');
    await page.click('#projeditsave');
    await page.waitForSelector('.proj-entry:has-text("Main wall")');
    if (await page.$('#projedit')) problems.push('the edit form is still open after saving');
    if (!/password set/.test(await page.textContent('.proj-entry'))) problems.push('a rename lost the projector password');
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '31') problems.push('the fake projector moved after a rename');
    await page.waitForSelector('.proj-status:has-text("input Matrix (Digital 1)")', { timeout: 15000 });      // the label is kept, and it still answers with the kept password
    await page.click('.proj-entry .morebtn');
    await page.click('button[aria-label="Check Main wall"]');
    await page.waitForFunction(() => /Power: on/.test(document.querySelector('.proj-entry').textContent), null, { timeout: 15000 });
    await page.click('button[aria-label="Edit Main wall"]');
    await page.fill('#projeditname', 'Main');
    await page.click('#projeditsave');
    await page.waitForSelector('.proj-entry .lname:text-is("Main")');
    if ((await page.content()).includes('secret1')) problems.push('the projector password came back to the page after an edit');
    await onPage('Projectors');
    await sysIndex();
    await chip('Projectors', 'Problem');                             // the projector's own warning reaches the index row
    await page.waitForSelector(`${rowOf('Projectors')} .navstate:has-text("Main has a warning")`);
    await sys('Health');
    await page.waitForSelector('#healthcard .item:has-text("Projector: Main"):has-text("lamp 1234 h"):has-text("Warning: filter")', { timeout: 15000 });
    assert.strictEqual(await page.getAttribute('#healthcard > h2', 'class'), 'samename', 'the Health card keeps its heading, marked as the page name again');
    assert(!(await page.locator('#healthcard > h2').isVisible()), 'on the Health page the card does not say Health again under the title');
    // A timed card knows its own element: a late answer to a Health card that was drawn again meanwhile is dropped,
    // and does not take the card's next look away from the new one (another card with the same id). Every request
    // made while the first card is open is held back 4 s, so its answer lands while a press is down, after the page
    // was drawn again; on the release the new card keeps its own look and shows the node's latest answer.
    {
      let oldCard = true, held4 = 0, lateDone, lamp = '1234', lateIn = false;
      const late = new Promise((res) => { lateDone = res; }).then(() => { lateIn = true; });
      const slowHealth = async (route) => {
        const slow = oldCard;
        if (slow) held4++;
        try {
          const answer = await route.fetch();
          const text = (await answer.text()).replace(/lamp 1234 h/g, 'lamp ' + lamp + ' h');
          if (slow) await new Promise((res) => setTimeout(res, 4000));
          await route.fulfill({ response: answer, body: text });
        } catch (e) { if (!slow) throw e; }
        if (slow && --held4 === 0 && !oldCard) lateDone();
      };
      await sysIndex();
      await page.route('**/api/health', slowHealth);
      await sys('Health');                                   // the first card: its answers come in 4 s
      await page.waitForFunction(() => !!document.getElementById('healthcard'));
      oldCard = false;
      if (held4 === 0) lateDone();
      await sysIndex();
      await sys('Health');                                   // the new card
      const head = await page.locator('#healthcard').boundingBox();          // (its heading is left out on Health)
      await page.mouse.move(head.x + 6, head.y + 6);
      await page.mouse.down();
      try {
        if (lateIn) throw new Error('the held-back Health answers came before the press: the case did not test anything');
        await Promise.race([late, new Promise((res, rej) => setTimeout(() => rej(new Error('the held-back Health answers never came')), 15000))]);
        lamp = '4321';
        await page.waitForTimeout(300);
      } finally {
        await page.mouse.up();
      }
      await page.waitForSelector('#healthcard .item:has-text("lamp 4321 h")', { timeout: 8000 }).catch(() => {
        throw new Error('a late answer to a card drawn again took its next look away: the new Health card stopped refreshing');
      });
      await page.unroute('**/api/health', slowHealth);
    }
    await onPage('Health');
    // Now (2026-11-07): first in the menus, what needs you with the way to it, the projectors, the node and today.
    {
      await go(page, 'now/now');
      await page.waitForSelector('#nownode .nowrow', { timeout: 15000 });
      const menus = await page.evaluate(() => [...document.querySelectorAll('#wsside button, #wstabs button')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim().toUpperCase())[0]);
      assert.strictEqual(menus, 'NOW', 'Now is the first area of the menu');
      assert(await page.isVisible('#nowscreens') && await page.isVisible('#nownodecard') && await page.isVisible('#nowtodaycard') && await page.isVisible('#nowsrc-1'), 'Now has the screens, the node and today');
      await page.waitForSelector('#nowproj-1, [id^="nowproj-"]', { timeout: 15000 });
      // each problem by itself: the projector with its warning, from Health, and no Health or Projectors row beside it
      await page.waitForSelector('[id^="nowneed-proj-"] .chip-problem, [id^="nowneed-proj-"] .chip-check', { timeout: 40000 });
      assert.strictEqual(await page.locator('#nowneed-health, #nowneed-projectors').count(), 0, 'Needs you does not say the Health or Projectors row again');
      assert(/^Needs you \(\d+\)$/.test(await page.textContent('#nowneedshead')), 'Needs you counts what needs you');
      // each line of Needs you, its name and what it says, begins with a capital: they are sentences, made by the node
      const lower = await page.$$eval('#nowneedslist .nowrow', (rows) => rows.map((r) => [r.querySelector('.lname'), r.querySelector('.navstate')])
        .flat().filter(Boolean).map((e) => e.textContent.trim()).filter((t) => t && /^[a-z]/.test(t)));
      assert.deepStrictEqual(lower, [], 'every line of Needs you begins with a capital');
      // what happened (D125): the node's last events under Today, the whole log on Health
      // (a fresh harness node may have nothing in it yet: then each place says so)
      await page.waitForSelector('#nowevents .eventrow, #nowevents .state', { timeout: 40000 });
      if (await page.$('#nowevent-0')) assert(/ \u00b7 (\d\d:\d\d|.+, \d\d:\d\d)$/.test(await page.textContent('#nowevent-0 .lname')), 'an event says its kind and when: ' + await page.textContent('#nowevent-0 .lname'));
      await page.click('#nowtoevents');
      await page.waitForSelector('#eventscard #eventlist .eventrow, #eventscard #eventnone', { timeout: 15000 });
      assert(/kept|memory/.test(await page.textContent('#eventnote')), 'the log says where it is kept');
      // 20 at first, Show more for the rest, and a repeated event with its count (answers routed: a harness node
      // has few events of its own)
      {
        const evs = Array.from({ length: 25 }, (_, i) => Object.assign({ t: Math.floor(Date.now() / 1000) - i * 60, kind: i % 2 ? 'projector' : 'player', text: 'Test event ' + i }, i === 0 ? { n: 3 } : {}));
        const evRoute = (route) => route.fulfill({ json: { events: evs, cap: 500, kept: true, note: 'The last 500 events are kept in the panel\'s state folder and survive a restart.' } });
        await page.route('**/api/events', evRoute);
        await page.click('#eventrefresh');
        await page.waitForFunction(() => document.querySelectorAll('#eventlist .eventrow').length === 20, null, { timeout: 8000 });
        assert(await page.isVisible('#eventmore'), 'Show more is there while more events are kept than shown');
        assert(/^Test event 0 \(3 times\)/.test(await page.textContent('#event-0 .navstate')), 'a repeated event says how many times: ' + await page.textContent('#event-0 .navstate'));
        await page.click('#eventmore');
        await page.waitForFunction(() => document.querySelectorAll('#eventlist .eventrow').length === 25, null, { timeout: 8000 });
        assert(!(await page.isVisible('#eventmore')), 'Show more goes once every event is shown');
        await page.unroute('**/api/events', evRoute);
      }
      await go(page, 'now/now');
      await page.waitForSelector('#nownode .nowrow', { timeout: 15000 });
      assert.strictEqual(await page.textContent('#nowfade'), await page.textContent('#fade'), 'Now\'s fade button says what the strip\'s says (D75: out, then in)');
      // The node: the clock with Tap, and remote support (no longer under Today)
      await page.waitForFunction(() => !/Checking/.test((document.querySelector('#nownode-clock .navstate') || {}).textContent || 'Checking'), null, { timeout: 15000 });
      const tapped = page.waitForResponse((r) => r.url().endsWith('/api/tempo/tap') && r.request().method() === 'POST');
      await page.click('#nownode-clock button');
      assert.strictEqual((await tapped).status(), 200, 'Tap on Now taps the node\'s clock');
      await page.waitForTimeout(500);                                  // half a second after the first: 120 BPM, within 30 to 300
      await page.click('#nownode-clock button');                      // a second tap in time: the node has a tempo
      await page.waitForFunction(() => /^Tapped: \d+(\.\d+)? BPM$/.test(document.getElementById('msg').textContent), null, { timeout: 10000 })
        .catch(async () => { throw new Error('two taps say the tempo: ' + await page.textContent('#msg')); });
      await page.waitForFunction(() => /^\d+(\.\d+)? BPM, tapped/.test((document.querySelector('#nownode-clock .navstate') || {}).textContent || ''), null, { timeout: 10000 })
        .catch(async () => { throw new Error('the clock line says the tapped tempo: ' + await page.textContent('#nownode-clock .navstate')); });
      await page.waitForSelector('#nownode-support');
      assert.strictEqual(await page.locator('#nowtoday-support').count(), 0, 'remote support is under The node, not Today');
      // who is here and the last change (D126): this device, and the tap just made, by "you"
      await page.waitForFunction(() => /\d+ here: .*\(you\)/.test((document.querySelector('#nowhere .navstate') || {}).textContent || ''), null, { timeout: 10000 });
      await page.waitForFunction(() => [...document.querySelectorAll('[id^="nowchange-"]')].some((r) => /^Tempo/.test(r.textContent) && /Changed by you, \d+ (s|min) ago/.test(r.textContent)), null, { timeout: 10000 });
      // what the node tells a Guest (counted, nobody listed, no names), and an Operator (guests counted, not listed):
      // the status's presence changed on the way to this page
      {
        let shape = null;
        const asTold = async (route) => { const res = await route.fetch(); const d = await res.json(); d.presence = shape; await route.fulfill({ response: res, json: d }); };
        await page.route('**/api/status', asTold);
        shape = { window_seconds: 30, count: 3, guests: 0, devices: [], changes: [{ area: 'Mix', by: null, role: null, you: false, seconds_ago: 12 }] };
        await page.waitForFunction(() => (document.querySelector('#nowhere .navstate') || {}).textContent === '3 here', null, { timeout: 8000 })
          .catch(async () => { throw new Error('as a Guest is told: "3 here", not "' + await page.textContent('#nowhere .navstate') + '"'); });
        assert.strictEqual(await page.textContent('#nowchange-0 .navstate'), 'Changed by someone, 12 s ago');
        shape = { window_seconds: 30, count: 4, guests: 2, devices: [{ name: 'FireTab', role: 'Operator', you: true, seconds_ago: 0 }, { name: null, role: 'Owner', you: false, seconds_ago: 3 }], changes: [] };
        await page.waitForFunction(() => (document.querySelector('#nowhere .navstate') || {}).textContent === '4 here: FireTab (you), Owner, 2 guests', null, { timeout: 8000 })
          .catch(async () => { throw new Error('as an Operator is told: not "' + await page.textContent('#nowhere .navstate') + '"'); });
        shape = null;                                                       // no presence in the answer: nothing old stays
        await page.waitForFunction(() => !document.querySelector('#nowhere'), null, { timeout: 8000 });
        await page.unroute('**/api/status', asTold);
      }
      assert.strictEqual(await page.locator('[id^="nowneed-proj-"] button').first().textContent(), 'Try again', 'a projector that needs you has Try again');
      await page.locator('[id^="nowneed-proj-"] button').first().click();
      await page.waitForFunction(() => /asked again/.test(document.getElementById('msg').textContent), null, { timeout: 15000 });
      {
        const downAndOpen = async (route) => {
          const res = await route.fetch(); const d = await res.json();
          d.player = { state: 'bad', text: 'The player is not running.' };
          d.osc_open = { state: 'warn', text: 'OSC is open: anyone on this network can control the node. Switch on a lock.' };
          d.storage = [{ id: 'media', name: 'the media disk', folders: ['media'], state: 'warn', free_bytes: 14e8, total_bytes: 28e9, free_percent: 5,
            text: 'Storage: 1.4 GB free on the media disk (5 percent): running low. Remove clips you no longer need, or move them to a bigger drive.' },
            { id: 'state', name: 'the system disk (settings and logs)', folders: ['state'], state: 'ok', free_bytes: 9e9, total_bytes: 16e9, free_percent: 56,
            text: 'Storage: 9.0 GB free on the system disk (settings and logs) (56 percent).' }];
          await route.fulfill({ response: res, json: d });
        };
        await page.route('**/api/health', downAndOpen);
        await page.waitForSelector('#nowneed-node-player button:text-is("Restart player")', { timeout: 15000 });
        assert.strictEqual(await page.locator('[id="nowneed-osc"]').count(), 1, 'OSC open is one line in Needs you, not two');
        // low storage reaches Needs you, one line for the disk that is low (not the one with room), with the Library to free it
        await page.waitForSelector('#nowneed-storage-media .chip-check', { timeout: 15000 });
        assert.strictEqual(await page.locator('[id="nowneed-storage-state"]').count(), 0, 'a disk with room is not in Needs you');
        assert(/^1\.4 GB free on the media disk/.test(await page.textContent('#nowneed-storage-media .navstate')), 'the storage line says what is free, once (no "Storage: Storage:")');
        assert.strictEqual(await page.textContent('#nowneed-storage-media button'), 'Open the library', 'low media storage opens the Library, where clips are deleted');
        await page.click('#nowneed-node-player button');
        await page.waitForSelector('#nowneedslist #confirmrow');
        await page.waitForTimeout(6500);                                   // longer than a look (5 s)
        assert(await page.isVisible('#nowneedslist #confirmrow'), 'the question of Restart player is not wiped by the next look');
        await page.click('#confirmrow button:text-is("Not now")');
        await page.waitForSelector('#nowneedslist #confirmrow', { state: 'detached' });
        await page.unroute('**/api/health', downAndOpen);
      }
      await page.click('#nowtohealth');
      await page.waitForSelector('#sysback:text-is("Back to Now")');
      await page.click('#sysback');
      await page.waitForSelector('#nowscreen');
      // The node switcher (fleet step 2b): asked only when pressed; a node opens by a plain https link in a new tab;
      // a conflict (one id at two addresses) and a node without a secure connection have no Open; names are text;
      // a node opened before at another address says so
      {
        let asked = 0;
        const fleet = async (route) => {
          asked++;
          await route.fulfill({ json: { self: { id: 'a'.repeat(32), name: 'nxlx-node-01', tier: 'standard', version: '1.0' },
            discovery: { on: true, state: 'on', detail: '' }, scanning: false, error: null, nodes: [
              { id: 'b'.repeat(32), name: 'nxlx-node-02', address: '192.168.0.170', port: 443, tier: 'full', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: 'c'.repeat(32), name: '<b>bold</b>', address: '192.168.0.171', port: 8443, tier: 'lean', version: '1.0', https: true, seen_seconds_ago: 2 },
              { id: 'd'.repeat(32), name: 'nxlx-plain', address: '192.168.0.172', port: 80, tier: 'standard', version: '1.0', https: false, seen_seconds_ago: 3 },
              { id: 'e'.repeat(32), name: 'nxlx-twin', address: '192.168.0.173', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: 'e'.repeat(32), name: 'nxlx-twin', address: '192.168.0.174', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              // hostile rows (the review of #238): what other devices say is checked by the panel too
              { id: 'f'.repeat(32), name: 'nxlx-port', address: '192.168.0.175', port: '443@evil.example', tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '1'.repeat(32), name: 'nxlx-short', address: '1.2.3', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '2'.repeat(32), name: 'nxlx-dots', address: '....', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '3'.repeat(32), name: 'nxlx-public', address: '8.8.8.8', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '4'.repeat(32), name: 'nxlx-node-O2', address: '192.168.0.176', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '5'.repeat(32), name: 'constructor', address: '192.168.0.177', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 },
              { id: '6'.repeat(32), name: 'constructor', address: '192.168.0.178', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1 }] } });
        };
        await page.route('**/api/nodes', fleet);
        await page.evaluate((id) => localStorage.setItem('mctl.nodes.opened', JSON.stringify({ [id]: { address: '192.168.0.99', port: 443 } })), 'b'.repeat(32));
        await page.waitForTimeout(1500);
        assert.strictEqual(asked, 0, 'the node list is not asked for before Nodes is pressed');
        const headBefore = await page.evaluate(() => document.getElementById('wshead').getBoundingClientRect().height);
        await page.click('#nodesbtn');
        await page.waitForSelector('#nodesheet #nodeslist .nodesrow');
        assert.strictEqual(asked, 1, 'pressing Nodes asks once');
        {
          // Nodes opens the This node sheet at its list (the owner, 2026-11-09): the title bar does not grow (the list
          // used to open inside it, which then scrolled with the page), and the button says the sheet is open
          assert.strictEqual(await page.evaluate(() => document.getElementById('wshead').getBoundingClientRect().height), headBefore, 'the title bar keeps its height while the nodes are shown');
          assert.strictEqual(await page.evaluate(() => !!document.querySelector('#wshead #nodespop')), false, 'the list is not in the title bar');
          assert.strictEqual(await page.getAttribute('#nodesbtn', 'aria-expanded'), 'true', 'Nodes says the sheet is open');
          assert.strictEqual(await page.getAttribute('#nodesbtn', 'aria-haspopup'), 'dialog', 'Nodes says it opens a dialog');
          assert.strictEqual(await page.textContent('#nshead'), 'Nodes', 'the sheet is called Nodes');
          assert.strictEqual(await page.$eval('#nodesheet h3', (e) => e.textContent), 'This node', 'the node being looked at comes first (the owner, 2026-11-11)');
          assert.deepStrictEqual(await page.$$eval('#nodesheet .nssec', (x) => x.map((e) => e.querySelector('h3').textContent)), ['This node', 'Nodes on this network', 'This device', 'Tools'], 'each section is a block with its heading');
          const hd = await page.$eval('#nshd-nodes', (e) => { const s = getComputedStyle(e); return { size: parseFloat(s.fontSize), weight: +s.fontWeight }; });
          assert(hd.size >= 18 && hd.weight >= 700, 'a section heading is a real heading, bigger and bold: ' + JSON.stringify(hd));
          const band = await page.$eval('#nshd-nodes', (e) => ({ bg: getComputedStyle(e).backgroundColor, sheet: getComputedStyle(document.getElementById('nodesheet')).backgroundColor, gap: parseFloat(getComputedStyle(e.parentNode).marginTop) }));
          assert(band.bg !== band.sheet && band.bg !== 'rgba(0, 0, 0, 0)' && band.gap >= 16, 'each heading is a band of its own tone, with space before the section: ' + JSON.stringify(band));
          assert.strictEqual(await page.$eval('#nssec-node .list > .item', (e) => getComputedStyle(e).borderTopStyle), 'none', 'no rule between a heading and its first row');
        }
        const rows = await page.$$eval('#nodeslist .nodesrow', (els) => els.map((el) => ({ name: el.querySelector('.lname').textContent,
          where: el.querySelector('.nodeswhere').textContent, href: el.querySelector('a') ? el.querySelector('a').getAttribute('href') : null,
          rel: el.querySelector('a') ? el.querySelector('a').getAttribute('rel') : null, target: el.querySelector('a') ? el.querySelector('a').getAttribute('target') : null,
          moved: !!el.querySelector('.nodesmoved'), bold: !!el.querySelector('.lname b') })));
        const by = (n) => rows.filter((r) => r.name === n);
        assert.strictEqual(by('nxlx-node-02')[0].href, 'https://192.168.0.170/', 'a node opens at its own https address, with nothing of this node in the link');
        assert(/noopener/.test(by('nxlx-node-02')[0].rel) && /noreferrer/.test(by('nxlx-node-02')[0].rel) && by('nxlx-node-02')[0].target === '_blank', 'it opens in a new tab with no opener and no referrer');
        assert(by('nxlx-node-02')[0].moved, 'a node opened before at another address says its address changed');
        assert.strictEqual(by('<b>bold</b>')[0].href, 'https://192.168.0.171:8443/', 'a port other than 443 is in the link');
        assert(!by('<b>bold</b>')[0].bold, 'a name is text, never markup');
        assert.strictEqual(by('nxlx-plain')[0].href, null, 'a node without a secure connection has no Open');
        assert.strictEqual(by('nxlx-twin').length, 2, 'one id at two addresses is two rows, each with its address');
        assert(by('nxlx-twin').every((r) => r.href === null), 'a conflict has no Open');
        assert(rows.every((r) => !/token|pin/i.test(r.href || '')), 'no link carries a token or a PIN');
        assert.strictEqual(by('nxlx-port')[0].href, null, 'a port that is not a whole number from 1 to 65535 makes no link (443@evil.example)');
        assert.strictEqual(by('nxlx-short')[0].href, null, 'an address of three numbers makes no link');
        assert.strictEqual(by('nxlx-dots')[0].href, null, 'an address of dots makes no link');
        assert.strictEqual(by('nxlx-public')[0].href, null, 'a public address makes no link');
        assert(rows.every((r) => r.href === null || /^https:\/\/(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+(:\d+)?\/$/.test(r.href)), 'every link is https to a private address and a port, nothing else');
        assert.strictEqual(by('nxlx-node-O2')[0].where, '192.168.0.176', 'a lookalike name stands as its own row, with its own address beside it');
        assert.strictEqual(by('nxlx-node-02')[0].where, '192.168.0.170', 'and the real one keeps its address');
        assert(by('constructor').length === 2 && by('constructor').every((r) => r.href === null), 'a name like "constructor" is grouped too: two at two addresses are a conflict');
        assert(await page.isVisible('#nodesdisc'), 'the owner has the switch for looking');
        await page.click('#nodesagain');
        await page.waitForFunction(() => document.querySelectorAll('#nodeslist .nodesrow').length === 12);
        assert.strictEqual(asked, 2, 'Look again asks again');
        {
          // A scroll over the list stays in the sheet (the owner, 2026-11-09: "i notice the page underneath moving"):
          // the sheet scrolls to its end, and the page behind it does not move, then or after
          // Clicking Look again (at the foot of the list) scrolled the sheet to bring it into view, so the top of the
          // list was above the screen and the pointer would land outside the sheet: the sheet starts at its top
          await page.evaluate(() => { document.getElementById('nodesheet').scrollTop = 0; });
          const box = await page.locator('#nodeslist').boundingBox();
          const y0 = await page.evaluate(() => window.scrollY);
          await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 150));
          for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(40); }
          await page.waitForTimeout(400);
          const sc = await page.evaluate(() => { const p = document.getElementById('nodesheet'); return { page: window.scrollY, end: p.scrollTop + p.clientHeight >= p.scrollHeight - 1 }; });
          assert.deepStrictEqual(sc, { page: y0, end: true }, 'a scroll over the Nodes list scrolls the sheet to its end and not the page: ' + JSON.stringify(sc));
        }
        {
          await page.evaluate(() => localStorage.setItem('mctl.nodes.opened', JSON.stringify({ x: { address: '8.8.8.8', port: 443 }, ['9'.repeat(32)]: { address: '192.168.0.9', port: '1@e' } })));
          await page.click('#nodesagain');
          // (the list already has 12 rows before Look again redraws it: wait for the answer, then for the redraw)
          for (let i = 0; i < 100 && asked < 3; i++) await page.waitForTimeout(100);
          await page.waitForFunction(() => document.querySelectorAll('#nodeslist .nodesrow').length === 12 && !document.querySelector('.nodesmoved'), null, { timeout: 5000 }).catch(() => {});
          assert.strictEqual(await page.locator('.nodesmoved').count(), 0, 'a remembered entry that is not well formed is ignored');
          await page.evaluate(() => localStorage.removeItem('mctl.nodes.opened'));
        }
        await page.click('#nsclose');
        await page.waitForSelector('#nodespop', { state: 'detached' });
        assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nodesbtn', 'Close puts the cursor back on Nodes');
        assert.strictEqual(await page.getAttribute('#nodesbtn', 'aria-expanded'), 'false', 'Nodes says the sheet is closed');
        {
          // The node sheet (2026-11-09): the pill opens it too, with the cursor on Close; it has the nodes, how this
          // node is, this device and the tools; Escape closes it and the cursor goes back to the pill; a
          // press on the dark around it closes it too
          assert.strictEqual(await page.getAttribute('#pill', 'role'), 'button', 'the pill is a button');
          await page.click('#pill');
          await page.waitForSelector('#nodesheet');
          assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nsclose', 'the sheet opens with the cursor on Close');
          assert.deepStrictEqual(await page.$$eval('#nodesheet h3', (x) => x.map((e) => e.textContent)), ['This node', 'Nodes on this network', 'This device', 'Tools'], 'what the sheet has, for the Owner');
          assert(await page.isVisible('#ns-node') && await page.isVisible('#ns-me') && await page.isVisible('#nslogout') && await page.isVisible('#nslook'), 'the node, this device, Log out and Look');
          await page.waitForFunction(() => /^nxlx\.mastercontrol \S+/.test(document.getElementById('nsversion').textContent), null, { timeout: 5000 });
          await page.keyboard.press('Escape');
          await page.waitForSelector('#nodesheetback', { state: 'detached' });
          assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'pill', 'Escape closes the sheet and the cursor is back on the pill');
          await page.focus('#pill');
          await page.keyboard.press('Enter');
          await page.waitForSelector('#nodesheet');
          {
            // Tab stays in the sheet: round from the last control to the first, and Shift+Tab back again
            const inSheet = () => page.evaluate(() => !!document.activeElement.closest('#nodesheet'));
            const n = await page.$$eval('#nodesheet :is(button, a[href], input, select, textarea, [tabindex])', (x) => x.filter((e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length).length);
            for (let i = 0; i < n + 2; i++) { await page.keyboard.press('Tab'); assert(await inSheet(), 'Tab ' + (i + 1) + ' stays in the sheet'); }
            await page.focus('#nsclose');
            await page.keyboard.press('Shift+Tab');
            assert(await inSheet(), 'Shift+Tab from the first control stays in the sheet');
            assert.notStrictEqual(await page.evaluate(() => document.activeElement.id), 'nsclose', 'Shift+Tab from Close goes round to the last control');
          }
          // (the sheet hangs from the top, at most 88% of the screen: the dark is below it)
          await page.mouse.click(5, await page.evaluate(() => innerHeight - 5));
          await page.waitForSelector('#nodesheetback', { state: 'detached' });
          {
            // There is no swipe up any more (the owner, 2026-11-09: "I do not like the swipe up panel"): a finger that
            // goes up from Blackout or Stop opens nothing and presses neither (real touch events, so Chrome's own
            // rules decide whether a click follows the touch)
            const cdp = await ctx.newCDPSession(page);
            const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
            const pressed = [];
            const seen = (q) => { if (q.method() === 'POST' && /\/api\/control/.test(q.url())) pressed.push(q.postData()); };
            page.on('request', seen);
            for (const id of ['black', 'stop']) {
              assert(await page.isVisible('#' + id), '#' + id + ' is on the strip');
              const b = await page.$eval('#' + id, (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
              await touch('touchStart', b.x, b.y);
              for (let i = 1; i <= 8; i++) { await touch('touchMove', b.x, b.y - i * 15); await page.waitForTimeout(16); }
              await touch('touchEnd');
              await page.waitForTimeout(600);
              assert.strictEqual(await page.locator('#nodesheet').count(), 0, 'a swipe up from #' + id + ' opens nothing');
              assert.deepStrictEqual(pressed, [], 'a swipe up that starts on #' + id + ' does not press it');
            }
            page.off('request', seen);
            await cdp.detach();
          }
        }
        {
          const was = asked;
          await page.waitForTimeout(1500);
          assert.strictEqual(asked, was, 'nothing is asked after the sheet is closed');
        }
        await page.unroute('**/api/nodes', fleet);
        const remote = async (route) => { const res = await route.fetch(); const d = await res.json(); if (d.device) d.device.remote = true; await route.fulfill({ response: res, json: d }); };
        await page.route('**/api/status', remote);
        await page.reload();
        await page.waitForSelector('#wshead');
        await page.waitForTimeout(1500);
        assert.strictEqual(await page.locator('#nodesbtn').count(), 0, 'an Owner over remote support has no Nodes');
        await page.unroute('**/api/status', remote);
        await page.reload();
        await page.waitForSelector('#nodesbtn');
        await go(page, 'now/now');
        // the iOS nudge (app.js IOS_WEBKIT) is not set up outside iOS: a viewport event here counts nothing
        await page.evaluate(() => { window.visualViewport.dispatchEvent(new Event('resize')); document.body.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
        await page.waitForTimeout(600);
        assert.strictEqual(await page.getAttribute('html', 'data-vvfix'), null, 'the iOS viewport nudge is never set up in Chromium');
      }
    }
    // Opening a trusted node signed in (D132, slice 5; the node itself is not changed: the requests are answered here, and
    // the page's policy is given form-action for the trusted node as the TLS listener gives it). Nothing is asked before
    // Open; then one ticket from this node (the node's id and the hash of a secret, nothing else) and one form to the other
    // node (ticket, secret, this node's id), never in an address, in a tab with no opener. A refusal sends that tab to the
    // node's own address, where it asks for its PIN, and says why. A node the page's policy does not name: the browser
    // stops the form and the line says to reload. A node not trusted keeps its plain link. A device that came from another
    // node gets no Open; one that may not carry gets plain links and the reason.
    {
      const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);
      let ho = { may: true, why: null, carried: false }, ticketAnswer = null;
      const tickets = [], forms = [];
      const nodesAnswer = () => ({ self: { id: A, name: 'nxlx-node-01', tier: 'standard', version: '1.0' }, discovery: { on: true, state: 'on', detail: '' },
        scanning: false, error: null, handover: ho, nodes: [
          { id: B, name: 'nxlx-node-02', address: '192.168.0.170', port: 443, tier: 'lean', version: '1.0', https: true, seen_seconds_ago: 1, carry: true },
          { id: C, name: 'nxlx-venue', address: '192.168.0.180', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1, carry: false }] });
      const nodesR = (route) => route.fulfill({ json: nodesAnswer() });
      const ticketR = async (route) => {
        tickets.push(route.request().postDataJSON());
        await route.fulfill(ticketAnswer || { json: { ticket: 'f'.repeat(32), action: 'https://192.168.0.170/handover', origin: 'https://192.168.0.169', seconds: 60 } });
      };
      const formR = async (route) => { forms.push({ method: route.request().method(), body: route.request().postData() }); await route.fulfill({ contentType: 'text/html', body: '<p>signed in</p>' }); };
      const plainR = (route) => route.fulfill({ contentType: 'text/html', body: '<p>the PIN screen</p>' });
      const policy = async (route) => {
        const res = await route.fetch(); const hd = res.headers();
        hd['content-security-policy'] = String(hd['content-security-policy']).replace("form-action 'self'", "form-action 'self' https://192.168.0.170");
        await route.fulfill({ response: res, headers: hd });
      };
      await page.route('**/api/nodes', nodesR);
      await page.route('**/api/handover/ticket', ticketR);
      await ctx.route('https://192.168.0.170/handover', formR);
      await ctx.route('https://192.168.0.170/', plainR);
      await ctx.route('https://192.168.0.180/', plainR);
      await page.route(base + '/', policy);
      await page.reload();
      await page.waitForSelector('#nodesbtn');
      const openRow = (name) => '#nodeslist .nodesrow:has(.lname:text-is("' + name + '")) .row > :text-is("Open")';
      const rowHow = (name) => page.locator('#nodeslist .nodesrow:has(.lname:text-is("' + name + '")) .nodeshow');
      const look = async () => {
        if (!(await page.isVisible('#nodesheet'))) await page.evaluate(() => document.getElementById('nodesbtn').click());
        else await page.evaluate(() => document.getElementById('nodesagain').click());
        await page.waitForSelector('#nodesheet #nodeslist .nodesrow');
        await page.waitForTimeout(300);
      };
      await look();
      assert.deepStrictEqual(tickets, [], 'no ticket is asked for before Open is pressed');
      assert.strictEqual(await rowHow('nxlx-node-02').textContent(), 'Opens signed in, without its PIN', 'a trusted node says it opens signed in');
      assert.strictEqual(await rowHow('nxlx-venue').textContent(), 'Asks for its own PIN', 'another node says it asks for its PIN');
      assert.strictEqual(await page.getAttribute(openRow('nxlx-venue'), 'href'), 'https://192.168.0.180/', 'a node not trusted keeps its plain link');
      assert.strictEqual(await page.locator(openRow('nxlx-node-02')).evaluate((e) => e.tagName), 'BUTTON', 'a trusted node opens by a press, not a link');
      const note = await page.textContent('#nodesnote');
      assert(/opens signed in, without its PIN; the others ask for their own PIN/.test(note) && !/asks for its own pairing/.test(note), 'the note says which nodes open signed in: ' + note);
      // the hand-over
      let pop = ctx.waitForEvent('page');
      await page.click(openRow('nxlx-node-02'));
      let tab = await pop;
      await tab.waitForURL('https://192.168.0.170/handover');
      await page.waitForFunction(() => /is opening in its own tab/.test(document.getElementById('nodesmsg').textContent));
      assert.strictEqual(tickets.length, 1, 'one ticket is asked for');
      assert.deepStrictEqual(Object.keys(tickets[0]).sort(), ['proof', 'to'], 'the ticket request has the node and the proof, nothing else');
      assert.strictEqual(tickets[0].to, B, 'the node by its id, never an address');
      assert.strictEqual(forms.length, 1, 'one form goes to the other node');
      assert.strictEqual(forms[0].method, 'POST', 'posted');
      const fields = new URLSearchParams(forms[0].body);
      assert.deepStrictEqual([...fields.keys()].sort(), ['from', 'secret', 'ticket'], 'the form has the ticket, the secret and this node, nothing else');
      assert.strictEqual(fields.get('ticket'), 'f'.repeat(32), 'the ticket this node gave');
      assert.strictEqual(fields.get('from'), A, 'this node by its id');
      assert.strictEqual(require('crypto').createHash('sha256').update(fields.get('secret')).digest('hex'), tickets[0].proof, 'the secret is the one whose hash was the proof');
      assert(![tab.url(), page.url()].some((u) => /f{32}|secret|ticket/.test(u)), 'no ticket or secret in any address');
      assert.strictEqual(await tab.evaluate(() => window.opener), null, 'the tab has no opener');
      assert.strictEqual(await page.locator('form').count(), 0, 'the form is gone from the page');
      await tab.close();
      // a refusal: the node's own address, where it asks for the PIN, and why
      ticketAnswer = { status: 409, json: { error: 'nxlx-node-02 is not one this node trusts now' } };
      pop = ctx.waitForEvent('page');
      await page.click(openRow('nxlx-node-02'));
      tab = await pop;
      await tab.waitForURL('https://192.168.0.170/');
      await page.waitForFunction(() => /so it asks for its PIN/.test(document.getElementById('nodesmsg').textContent));
      assert.strictEqual(await page.textContent('#nodesmsg'), 'Not signed in to nxlx-node-02, so it asks for its PIN: nxlx-node-02 is not one this node trusts now.', 'a refusal says why');
      assert.strictEqual(forms.length, 1, 'no form after a refusal');
      await tab.close();
      // a node the page's policy does not name (it joined after the panel was loaded): the browser stops the form
      ticketAnswer = { json: { ticket: 'e'.repeat(32), action: 'https://192.168.0.171/handover', origin: 'https://192.168.0.169', seconds: 60 } };
      pop = ctx.waitForEvent('page');
      await page.click(openRow('nxlx-node-02'));
      tab = await pop;
      await page.waitForFunction(() => /^This panel was opened before nxlx-node-02 joined\. Reload the panel, then press Open again\.$/.test(document.getElementById('nodesmsg').textContent), null, { timeout: 5000 });
      assert.strictEqual(forms.length, 1, 'the stopped form reached nobody');
      await tab.waitForEvent('close', { timeout: 3000 }).catch(() => {});
      assert(tab.isClosed(), 'the waiting tab is closed');
      for (let i = problems.length - 1; i >= 0; i--) if (/form-action/.test(problems[i]) && /192\.168\.0\.171/.test(problems[i])) problems.splice(i, 1);      // (the one violation this step makes on purpose)
      ticketAnswer = null;
      // a device that came from another node: no Open at all
      ho = { may: false, why: 'a device that joined by a code, a link or from another node does not carry to other nodes', carried: true };
      await look();
      assert.strictEqual(await page.locator('#nodeslist .row > :text-is("Open")').count(), 0, 'a device from another node opens nothing further');
      assert(/came here from another node/.test(await page.textContent('#nodesnote')), 'and the note says why');
      // a device that may not carry: plain links, and the reason
      ho = { may: false, why: 'this device was paired over plain http: log out and pair it again over https first', carried: false };
      await look();
      assert.strictEqual(await page.getAttribute(openRow('nxlx-node-02'), 'href'), 'https://192.168.0.170/', 'a device that may not carry gets the plain link');
      assert.strictEqual(await page.locator('#nodeslist .nodeshow').count(), 0, 'and no row says it opens signed in');
      assert(/This device was paired over plain http/.test(await page.textContent('#nodesnote')), 'the reason is in the note');
      await page.click('#nsclose');
      await page.waitForSelector('#nodesheetback', { state: 'detached' });
      await page.unroute('**/api/nodes', nodesR);
      await page.unroute('**/api/handover/ticket', ticketR);
      await ctx.unroute('https://192.168.0.170/handover', formR);
      await ctx.unroute('https://192.168.0.170/', plainR);
      await ctx.unroute('https://192.168.0.180/', plainR);
      await page.unroute(base + '/', policy);
      await page.reload();
      await page.waitForSelector('#nodesbtn');
    }
    // The Owner's card for nodes that open each other (D132, slice 5; GET /api/fleet answered here): the banner (a node's
    // name keeps its case), deny_problem said plainly, the switch (Stop is asked first), this node's fingerprint, the
    // trusted nodes with Remove (asked first, the count said), the removals with Allow again (the fingerprint typed back;
    // 409 and 404 said plainly), Allow again everything one node removed (asked first); at every width
    {
      const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);
      const posts = [];
      let allowStatus = 200;
      const fleetAnswer = () => ({ accept: true, self: { id: A, name: 'nxlx-node-01', fingerprint: '3F:9A:12:CD' },
        list: { fleet: '0123456789abcdef', name: 'rig', serial: 3, issued: '2026-11-09', nodes: [{ id: A, name: 'nxlx-node-01', carry: 'full' }, { id: B, name: 'nxlx-node-02', carry: 'full' }] },
        list_problem: null, deny_problem: 'deny.json could not be read and was kept aside', accepted: [{ id: C, name: 'nxlx-venue', carry: 'live' }],
        removed: [{ n: 4, name: 'nxlx-old', by: 'nxlx-node-03', epoch: 2, from_peer: true }, { n: 5, name: 'nxlx-lent', by: 'Owner phone', epoch: 1, from_peer: false }],
        banner: [{ by: 'nxlx-node-03', names: ['nxlx-old'], red: true, text: 'nxlx-node-03 removed nxlx-old from this cluster' }],
        removed_from_cluster: false, removal_floods: [], unknown_calls: 0 });
      const fleetR = (route) => route.fulfill({ json: fleetAnswer() });
      const D = 'd'.repeat(32);
      const seenR = (route) => route.fulfill({ json: { self: { id: A, name: 'nxlx-node-01' }, discovery: { on: true, state: 'on', detail: '' }, scanning: false, error: null,
        handover: { may: true, why: null, carried: false }, nodes: [
          { id: B, name: 'nxlx-node-02', address: '192.168.0.170', port: 443, tier: 'lean', version: '1.0', https: true, seen_seconds_ago: 1, carry: true },
          { id: D, name: 'nxlx-friend', address: '192.168.0.190', port: 443, tier: 'standard', version: '1.0', https: true, seen_seconds_ago: 1, carry: false },
          { id: 'e'.repeat(32), name: 'nxlx-plain', address: '192.168.0.191', port: 80, tier: 'standard', version: '1.0', https: false, seen_seconds_ago: 1, carry: false }] } });
      const postR = async (route) => {
        const p = new URL(route.request().url()).pathname;
        posts.push([p, route.request().postDataJSON()]);
        if (p === '/api/fleet/accepted/look') return route.fulfill({ json: { id: D, name: 'nxlx-friend', fingerprint: '7C:22:9B:0E' } });
        if (p === '/api/fleet/allow' && allowStatus !== 200) return route.fulfill({ status: allowStatus, json: { error: 'no' } });
        await route.fulfill({ json: Object.assign(fleetAnswer(), p === '/api/fleet/remove' ? { signed_out: 2 } : {}) });
      };
      await page.route('**/api/fleet', fleetR);
      await page.route('**/api/fleet/*', postR);
      await page.route('**/api/fleet/allow/by', postR);
      await page.route('**/api/fleet/accepted/*', postR);
      await page.route('**/api/nodes', seenR);
      await sysIndex();
      await page.click('#sysindex .navrow:has(.navname:text-is("Nodes on this network"))');
      await page.waitForSelector('#clustercard #clusterremoved');
      const banner = await page.textContent('#clusterbanner-0');
      assert(/^nxlx-node-03 removed nxlx-old from this cluster\. If that was not you/.test(banner), 'the banner keeps the node name as it is: ' + banner);
      assert(await page.evaluate(() => document.getElementById('clusterbanner-0').classList.contains('bad')), 'more than one removal a minute is the red banner');
      assert.strictEqual(await page.textContent('#clusterdeny'), 'The list of removed nodes has a problem: deny.json could not be read and was kept aside.', 'deny_problem is said plainly');
      assert(/3F:9A:12:CD/.test(await page.textContent('#clusterprint')), 'this node\'s fingerprint is shown');
      assert.deepStrictEqual(await page.$$eval('#clustertrusted .lname', (x) => x.map((e) => e.textContent)), ['nxlx-node-02', 'nxlx-venue'], 'the trusted nodes, without this node');
      const sub = await page.$$eval('#clusterbody > h3', (x) => x.map((e) => { const s = getComputedStyle(e); return [e.textContent, parseFloat(s.fontSize) >= 18 && +s.fontWeight >= 700]; }));
      assert(sub.length >= 3 && sub.every((x) => x[1]), 'the sections of the card have real headings: ' + JSON.stringify(sub));
      for (const [w, hgt] of [[390, 844], [820, 1180], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: hgt });
        await page.waitForTimeout(300);
        assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'the card fits at ' + w);
        assert(await page.isVisible('#clusteraccept') && await page.isVisible('#clustertrusted'), 'the switch and the list at ' + w);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      // the switch: Stop is asked first
      await page.click('#clusteraccept');
      await page.waitForSelector('#confirmrow');
      assert(/signed out now/.test(await page.textContent('#confirmrow')), 'stopping says devices from other nodes are signed out');
      await page.click('#confirmrow button:text-is("Stop accepting")');
      await page.waitForFunction(() => /no longer accepts/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/accept', { on: false }], 'the switch is posted off');
      // Remove: asked first, then the count
      await page.click('#clustertrusted .item:has(.lname:text-is("nxlx-node-02")) button');
      await page.waitForSelector('#confirmrow');
      assert(/refused by every node in this cluster, and every device it carried will be signed out everywhere/.test(await page.textContent('#confirmrow')), 'Remove says what it does');
      await page.click('#confirmrow button:text-is("Remove")');
      await page.waitForFunction(() => /2 devices it carried were signed out/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/remove', { id: B }], 'removed by id');
      // Allow again: the fingerprint typed back
      await page.click('#clusterremoved-4 button:text-is("Allow again")');
      await page.fill('#clustertyped-4', '3f9a 0000');
      await page.click('#clusterremoved-4 button:text-is("Allow")');
      await page.waitForFunction(() => /allowed again here/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/allow', { n: 4, epoch: 2, typed: '3f9a 0000' }], 'Allow again sends the number, the epoch seen and what was typed');
      const before = problems.length;
      for (const [st, words] of [[409, 'That removal was made again since this page asked'], [404, 'That removal is gone already']]) {
        allowStatus = st;
        await page.click('#clusterremoved-5 button:text-is("Allow again")');
        await page.fill('#clustertyped-5', 'x');
        await page.click('#clusterremoved-5 button:text-is("Allow")');
        await page.waitForFunction((t) => document.getElementById('clustermsg').textContent.indexOf(t) === 0, words);
      }
      allowStatus = 200;
      for (let i = problems.length - 1; i >= before; i--) if (/status of 404/.test(problems[i])) problems.splice(i, 1);      // (the 404 this step answers on purpose)
      // Allow again everything one node removed: asked first
      await page.click('#clusterallowby-0');
      await page.waitForSelector('#confirmrow');
      await page.click('#confirmrow button:text-is("Allow again")');
      await page.waitForFunction(() => /Everything nxlx-node-03 removed is allowed again here/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/allow/by', { by: 'nxlx-node-03' }], 'by the node that sent them');
      // The fleet list (the follow-up to slice 5): what is held, and loading the two files chosen together
      assert(/^Holding "rig", serial 3, signed 2026-11-09, naming 2 nodes\.$/.test(await page.textContent('#clusterlistheld')), 'the held list is described');
      const fs = require('fs');
      const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mctl-fleet-'));
      fs.writeFileSync(path.join(dir, 'fleet.json'), '{"v":1,"name":"rig"}');
      fs.writeFileSync(path.join(dir, 'fleet.sig'), 'c2lnbmF0dXJl');
      await page.setInputFiles('#clusterlistpick', [path.join(dir, 'fleet.json')]);
      await page.waitForFunction(() => /Choose the two files together/.test(document.getElementById('clustermsg').textContent));
      await page.setInputFiles('#clusterlistpick', [path.join(dir, 'fleet.json'), path.join(dir, 'fleet.sig')]);
      await page.waitForFunction(() => /The fleet list "rig", serial 3, is loaded/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/list', { list: '{"v":1,"name":"rig"}', sig: 'c2lnbmF0dXJl' }], 'the two files go as they are');
      fs.rmSync(dir, { recursive: true, force: true });
      // Stop trusting a node accepted by fingerprint (asked first; the cluster is not told)
      assert.strictEqual(await page.locator('#clusternode-' + B + ' button:text-is("Stop trusting here")').count(), 0, 'a node on the fleet list has no Stop trusting');
      await page.click('#clusternode-' + C + ' button:text-is("Stop trusting here")');
      await page.waitForSelector('#confirmrow');
      assert(/Other nodes are not told/.test(await page.textContent('#confirmrow')), 'Stop trusting says it is this node only');
      await page.click('#confirmrow button:text-is("Stop trusting")');
      await page.waitForFunction(() => /is no longer trusted here/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/accepted/remove', { id: C }], 'by id');
      // Trust a node by its fingerprint (design 3.4): only a node on the network with a secure connection that is not trusted
      // yet; the fingerprint is shown from its card, the box is never filled in, and Trust waits for the typing and a choice
      await page.waitForSelector('#clustercand-' + D);
      assert.deepStrictEqual(await page.$$eval('#clustercandidates .lname', (x) => x.map((e) => e.textContent)), ['nxlx-friend'], 'only the untrusted node with a secure connection');
      await page.$eval('#clustercand-' + D + ' button', (e) => e.click());
      await page.waitForSelector('#clustercandtyped-' + D);
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/accepted/look', { id: D }], 'its card is asked for');
      assert.strictEqual(await page.textContent('#clustercandprint-' + D), '7C:22:9B:0E', 'its fingerprint is shown');
      // the three choices answer a question said in words (the owner, 2026-11-11: "What does this section mean?")
      assert.strictEqual(await page.textContent('#clustercandask-' + D + ' .nscarryq'), 'When someone from nxlx-friend opens this node:', 'the question the choices answer');
      assert.strictEqual(await page.textContent('#clustercandtrust-' + D), 'Trust nxlx-friend', 'Trust names the node');
      assert.strictEqual(await page.inputValue('#clustercandtyped-' + D), '', 'the fingerprint is never filled in for the Owner');
      assert(await page.isDisabled('#clustercandtrust-' + D), 'Trust waits');
      await page.fill('#clustercandtyped-' + D, '7c229b0e');
      assert(await page.isDisabled('#clustercandtrust-' + D), 'Trust still waits for a choice');
      // (pressed in the page: the panel puts its scroll back when it redraws, which fights Playwright's own scrolling here)
      await page.$eval('#clustercandask-' + D + ' button[data-carry="live"]', (e) => e.click());
      assert(await page.evaluate((id) => document.querySelector('#clustercandask-' + id + ' button[data-carry="live"]').classList.contains('on'), D), 'the choice shows');
      await page.$eval('#clustercandtrust-' + D, (e) => e.click());
      await page.waitForFunction(() => /nxlx-friend is trusted here now/.test(document.getElementById('clustermsg').textContent));
      assert.deepStrictEqual(posts.pop(), ['/api/fleet/accepted', { id: D, carry: 'live', typed: '7c229b0e' }], 'the id, the choice and what was typed');
      for (const [w, hgt] of [[390, 844], [820, 1180], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: hgt });
        await page.click('#clustercand-' + D + ' button:text-is("Trust by fingerprint")', { timeout: 2000 }).catch(() => {});      // (open already after the first width)
        await page.waitForSelector('#clustercandtyped-' + D);
        const lay = await page.evaluate((id) => {
          const words = document.querySelector('#clustercand-' + id + ' .lname').getBoundingClientRect();
          return { wide: document.documentElement.scrollWidth - innerWidth, name: Math.round(words.width) };
        }, D);
        assert(lay.wide === 0 && lay.name >= 60, 'the trust form fits and the name is not squeezed at ' + w + ': ' + JSON.stringify(lay));
        const spill = await page.$$eval('#clustercandask-' + D + ' .nscarry .btn, #clustercandtrust-' + D, (bs) => { const card = document.getElementById('clustercard').getBoundingClientRect(); return bs.filter((b) => b.getBoundingClientRect().right > card.right + 1 || b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent); });
        assert.deepStrictEqual(spill, [], 'every choice fits inside the card at ' + w);
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await page.unroute('**/api/fleet', fleetR);
      await page.unroute('**/api/fleet/*', postR);
      await page.unroute('**/api/fleet/allow/by', postR);
      await page.unroute('**/api/fleet/accepted/*', postR);
      await page.unroute('**/api/nodes', seenR);
      // (the phone emulation keeps a zoomed-out scale after being stretched to 1440 and back: 853 px of window over a page
      // laid out at 390, so presses land beside what they aim at; a reload sets the scale again)
      await page.reload();
      await page.waitForSelector('#wsmain');
      await go(page, 'now/now');
    }
    // The discovery switch on its own Setup page (This node > Nodes on this network): it says what it does now, Stop
    // is asked first, and the answer is shown (the node itself is not changed: the requests are answered here)
    {
      let on = true, posted = null;
      const answer = () => ({ self: { id: 'a'.repeat(32), name: 'nxlx-node-01', tier: 'standard', version: '1.0' },
        discovery: { on, state: on ? 'on' : 'off', detail: '' }, nodes: [], scanning: false, error: null });
      const list = async (route) => route.fulfill({ json: answer() });
      const flip = async (route) => { posted = route.request().postDataJSON(); on = !!posted.on; await route.fulfill({ json: answer() }); };
      await page.route('**/api/nodes', list);
      await page.route('**/api/nodes/discovery', flip);
      await sys('Nodes on this network');
      await page.waitForSelector('#nodessetswitch');
      assert(/^On: /.test(await page.textContent('#nodessetstate')), 'the page says looking is on');
      await page.click('#nodessetswitch');
      await page.waitForSelector('#nodessetcard #confirmrow');
      assert.strictEqual(posted, null, 'Stop looking is asked first');
      await page.click('#confirmrow button:text-is("Stop")');
      await page.waitForFunction(() => /^Off: /.test(document.getElementById('nodessetstate').textContent), null, { timeout: 15000 });
      assert.deepStrictEqual(posted, { on: false }, 'Stop sends on: false');
      await page.click('#nodessetswitch');
      await page.waitForFunction(() => /^On: /.test(document.getElementById('nodessetstate').textContent), null, { timeout: 15000 });
      assert.deepStrictEqual(posted, { on: true }, 'Look for nodes sends on: true, without a question');
      await page.unroute('**/api/nodes/discovery', flip);
      await page.unroute('**/api/nodes', list);
    }
    await sys('Projectors');
    await page.waitForSelector('.proj-entry');
    if ((await page.content()).includes('secret1')) problems.push('the projector password came back to the page');
    if ((await page.evaluate(() => fetch('/api/projectors').then((r) => r.text()))).includes('secret1')) problems.push('the projector password came back from the API');
    // The room: the harness's second fake projector (in standby, slow to warm up), two groups, a scene tapped on the
    // Room screen, a wall's own buttons, All off with a second tap, what a guest and a presenter get, the schedule
    await page.click('#projopen');
    await page.fill('#projname', 'Painting');
    await page.fill('#projhost', '127.0.0.1');
    await page.fill('#projport', String(info.projector_ports[1]));
    await page.click('#projadd');
    await page.waitForFunction(() => document.querySelectorAll('.proj-entry').length === 2);
    await page.waitForFunction(() => document.querySelectorAll('.proj-input').length === 2, null, { timeout: 15000 });   // both input lists are read
    await sys('Room');
    await switchOn('Room');
    await page.waitForSelector('#tab-room');                         // the area is there at once (a phone: its tab)
    await page.waitForSelector('#syspage #roomsetup #roomgname');    // the Room controls are on the page itself, under its switch
    assert.strictEqual(await page.locator('#syspage button:has-text("Open Room")').count(), 0, 'the Room page does not send anyone to another screen');
    assert.strictEqual(await page.locator('#msg').count(), 1, 'one message line on the Room page');
    await onPage('Room');
    await sysIndex();
    await chip('Room', 'Set up');
    await page.waitForSelector(`${rowOf('Room')} .navstate:has-text("No groups or scenes yet")`);
    // The groups and the scenes are set up here, on Setup > Room (the Room screens are for running the room). The
    // page is opened anew, and the wait is for its own card: typing into a page that is about to be replaced lost the group's name.
    await sys('Room');
    await page.waitForSelector('#syspage #roomsetup #roomgname');
    for (const [wall, member] of [['Main wall', 'Main'], ['Painting wall', 'Painting']]) {
      await page.fill('#roomgname', wall);
      await page.click(`#roomgmembers >> button:has-text("${member}")`);
      await page.click('#roomgsave');
      await page.waitForSelector(`#roomglist .room-gitem:has-text("${wall}")`);
      await page.waitForSelector(`.room-group:has-text("${wall}")`, { state: 'attached' });      // (the group's own card is on Room > Walls)
    }
    await page.fill('#roomsname', 'Console night');
    await page.selectOption('select[aria-label="Power of Main wall"]', 'on');
    await page.selectOption('select[aria-label="Source of Main wall"]', '32');
    await page.selectOption('select[aria-label="Sound of Main wall"]', 'mute');
    await page.selectOption('select[aria-label="Power of Painting wall"]', 'on');
    await page.selectOption('#roomsbox', 'file');
    await page.selectOption('#roomsfile', 'tunnel.mkv');
    await page.click('#roomssave');
    await page.waitForSelector('.room-scene:has-text("Console night")', { state: 'attached' });       // (the button is on Room > Scenes)
    await page.waitForSelector('.room-sitem:has-text("Main wall: on, Box, sound muted"):has-text("Node: play tunnel.mkv")');
    await fitsCard('#roomscreen .card', 'Setup > Room');
    await fitsPhone('Setup > Room');
    assert.strictEqual(await page.locator('#syspage .room-group:visible, #syspage .room-scene:visible, #syspage #roomletin:visible').count(), 0, 'Setup > Room holds the set-up, not the room\'s own controls');
    // Room > Walls: each group with its state; Room > Scenes: ambience and the scenes; no set-up card on either
    await go(page, 'room/walls');
    await page.waitForSelector('.room-group:has-text("Main wall") .room-state:has-text("On")', { timeout: 15000 });
    await page.waitForSelector('.room-group:has-text("Painting wall") .room-state:has-text("Off")', { timeout: 15000 });
    assert(!(await page.isVisible('#roomsetup')) && !(await page.isVisible('#roomscenes')), 'Walls shows the groups, not the scenes or the set-up');
    await fitsCard('#roomscreen .card', 'Room > Walls');
    await go(page, 'room/scenes');
    await page.waitForSelector('.room-scene:has-text("Console night")');
    assert(!(await page.isVisible('#roomsetup')) && !(await page.isVisible('#roomgroups')), 'Scenes shows the scenes, not the groups or the set-up');
    await fitsCard('#roomscreen .card', 'Room > Scenes');
    const roomWide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (roomWide > 1) problems.push('the Room screen is ' + roomWide + ' px wider than the phone');
    // Shaders and Vibes is off: the owner gets one line and the way to its page (Back returns to Room), no ambience button
    assert.strictEqual(await page.locator('#roomambience, #roomamb').count(), 0, 'no ambience control while Shaders and Vibes is off');
    assert.strictEqual(await page.textContent('#roomamboff .hint'), 'Ambience (Vibes) is switched off.');
    await page.click('#roomambopen');
    await page.waitForSelector('#syspage .syshead :is(h1, h2):text-is("Shaders and Vibes")');
    await back(page);
    await page.waitForSelector('#roomscreen #roomamboff');
    await page.click('.room-scene:has-text("Console night")');
    await page.waitForFunction(() => /Main wall: on, input Box, sound muted\. Painting wall: switching on \(warming up\)\. Node: playing tunnel\.mkv\./.test((document.getElementById('roomjob') || {}).textContent || ''), null, { timeout: 20000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '32') problems.push('the scene did not switch the main wall to input 32');
    if (await pjlink(info.projector_ports[0], 'secret1', 'AVMT ?') !== '21') problems.push('the scene did not mute the sound of the main wall only');
    if (await pjlink(info.projector_ports[1], '', 'POWR ?') !== '3') problems.push('the scene did not switch the painting wall on');
    await pollFor(page, () => fetch('/api/status').then((r) => r.json()).then((d) => /tunnel/.test((d.player || {}).path || '')), 8000);
    await go(page, 'room/walls');
    await page.waitForSelector('.room-group:has-text("Painting wall") .room-state:has-text("Warming up")', { timeout: 15000 });
    await page.waitForSelector('.room-group:has-text("Main wall") .room-text:has-text("On · Box · sound muted")', { timeout: 15000 });
    await page.click('button[aria-label="Main wall: Matrix"]');
    await page.waitForSelector('.room-group:has-text("Main wall") .room-text:has-text("On · Matrix")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'INPT ?') !== '31') problems.push('the source button did not switch the main wall to input 31');
    await page.click('button[aria-label="Main wall: Sound on"]');
    await page.waitForFunction(() => !/muted/.test(document.querySelector('.room-group .room-text').textContent), null, { timeout: 15000 });
    // Now's room has the walls: each with its state in a line, and On and Off
    {
      await go(page, 'now/now');
      const wall = '[id^="nowwall-"]:has(.lname:text-is("Main wall"))';
      await page.waitForSelector(wall + ' .navstate:has-text("On")', { timeout: 15000 });
      assert.deepStrictEqual(await page.$$eval(wall + ' button', (bs) => bs.map((b) => b.textContent)), ['On', 'Off'], 'a wall on Now has On and Off');
      await page.click(wall + ' button[data-action="on"]');
      await page.waitForFunction(() => /Main wall: On, started/.test(document.getElementById('msg').textContent), null, { timeout: 15000 });
      // Off asks first; Not now sends nothing (the wall stays on for the steps after this)
      let offSent = false;
      const offWatch = (req) => { if (req.url().endsWith('/api/room/group') && /"off"/.test(req.postData() || '')) offSent = true; };
      page.on('request', offWatch);
      await page.click(wall + ' button[data-action="off"]');
      await page.waitForSelector('#confirmrow:has-text("Switch Main wall off?")');
      {
        // the question stays put while Now looks again: Not now is the same button after a refresh of the walls
        const before = await page.$('#confirmno');
        await page.waitForRequest((q) => q.url().endsWith('/api/room') && q.method() === 'GET', { timeout: 7000 });
        await page.waitForTimeout(600);
        const same = await page.evaluate((b) => b.isConnected && b === document.getElementById('confirmno'), before);
        assert.strictEqual(same, true, 'Not now on a wall of Now is the same button after Now looks again (it was rebuilt under the finger)');
      }
      await page.click('#confirmrow button:text-is("Not now")');
      await page.waitForSelector('#confirmrow', { state: 'detached' });
      await page.waitForTimeout(500);
      page.off('request', offWatch);
      assert.strictEqual(offSent, false, 'Not now sends no Off');
      // a node with no walls lists its projectors instead (the room's answer changed on the way)
      const noWalls = async (route) => { const res = await route.fetch(); const d = await res.json(); d.groups = []; await route.fulfill({ response: res, json: d }); };
      await page.route('**/api/room', noWalls);
      await page.waitForSelector('[id^="nowproj-"]', { timeout: 15000 });
      assert.strictEqual(await page.locator('[id^="nowwall-"]').count(), 0, 'no walls: the projectors are listed');
      await page.unroute('**/api/room', noWalls);
      await go(page, 'room/walls');
      await page.waitForSelector('.room-group:has-text("Main wall")');
    }
    // A guest sees the state and no button that does anything; a presenter starts on Now and has the buttons on the Room screen
    const roomTokens = await page.evaluate(() => Promise.all(['view', 'live'].map((role) => fetch('/api/devices/invite', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ name: 'room ' + role, role: role }) }).then((r) => r.json()).then((d) => d.token))));
    for (const [n, role] of [[0, 'view'], [1, 'live']]) {
      const roomCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const staff = await roomCtx.newPage();
      staff.on('console', (m) => { if (['error'].includes(m.type()) && !expected.test(m.text())) problems.push('room ' + role + ': ' + m.text()); });
      staff.on('pageerror', (e) => problems.push('room ' + role + ' pageerror: ' + e.message));
      await staff.goto(base + '/#token=' + roomTokens[n]);
      await staff.waitForFunction(() => !!document.querySelector('main.ws'), null, { timeout: 15000 });
      assert.strictEqual(await at(staff), role === 'live' ? 'now/now' : 'room/scenes', role + ': starts on ' + (role === 'live' ? 'Now' : 'the Room screens'));
      if (role === 'live') await go(staff, 'room/scenes');
      await staff.waitForSelector('#roomscreen .room-scene');
      // (D80: a guest taps a scene too while guest controls are open, on the same buttons, and his card holds no second list)
      assert(!(await staff.isDisabled('.room-scene')), role + ': the scene button is for tapping');
      assert.strictEqual(await staff.locator('#gscenes, #roomscenes button:disabled').count(), 0, role + ': no second list of scenes and no dead button on the Room screens');
      assert.strictEqual(await staff.locator('#roomviewonly:visible').count(), role === 'view' ? 1 : 0, role + ': the view only note');
      assert.deepStrictEqual(await staff.$$eval('#wssub [data-go]', (bs) => bs.map((b) => b.getAttribute('data-go'))), role === 'view' ? ['room/scenes', 'room/walls'] : ['room/scenes', 'room/walls', 'room/guests'], role + ': the screens of Room');
      await go(staff, 'room/walls');
      try {
        await staff.waitForSelector('#roomscreen .room-group:has-text("Painting wall") .room-state:has-text("Warming up")', { timeout: 15000 });
      } catch (e) {     // say what the device had on its screen, what the box answered, and any error of the page
        const seen = await staff.evaluate(() => fetch('/api/room').then((r) => r.text()).then((t) => ({
          at: (document.querySelector('main.ws') || { getAttribute: () => null }).getAttribute('data-screen'), screen: (document.getElementById('app') || {}).textContent.slice(0, 400), room: t.slice(0, 700) })));
        throw new Error('room ' + role + ': not on Room > Walls with the painting wall warming up: ' + JSON.stringify(seen) + ' problems: ' + problems.join('; '));
      }
      assert.strictEqual(await staff.locator('#roomalloff').count(), role === 'view' ? 0 : 1, role + ': All off');
      assert.strictEqual(await staff.locator('#roomsetup:visible').count(), 0, role + ': no set-up among the Room\'s screens (it is Setup > Room, the Owner\'s and since D80 the Operator\'s)');
      assert.strictEqual(await staff.locator('#roomsetup').count(), role === 'view' ? 0 : 1, role + ': the set-up is built for an Operator since D80, never for a guest');
      assert.strictEqual(await staff.locator('#guestlockcard #guestlock').count(), role === 'view' ? 0 : 1, role + ': the lock on guest controls, on Room > Guests');
      assert.strictEqual(await staff.locator('#roomambience, #roomamboff').count(), 0, role + ': nothing about ambience while Shaders and Vibes is off');
      // Letting a guest in is a screen of Room for staff (a presenter), and not there for a guest
      assert.strictEqual(await staff.locator('#roomletin').count(), role === 'view' ? 0 : 1, role + ': Let someone in');
      if (role === 'live') {
        await go(staff, 'room/guests');
        await staff.click('#roomletin summary');
        await staff.waitForSelector('#roomletin #newguest');
        assert.strictEqual(await staff.locator('#newpresenter, #show-pin, #printsheet').count(), 0, 'staff on the Room screen get the guest code only');
        await staff.waitForSelector('#roomletin #nocodes');
      }
      await roomCtx.close();
    }
    // All off: a double tap sends nothing (its second tap lands on the question, which is not taken yet); the
    // question names what happens; "Keep them on" puts the buttons back; the deliberate two steps switch off
    let groupPosts = 0;
    const countPosts = (r) => { if (r.url().endsWith('/api/room/group') && r.method() === 'POST') groupPosts++; };
    page.on('request', countPosts);
    await page.dblclick('#roomalloff');
    await page.waitForTimeout(700);
    assert.strictEqual(groupPosts, 0, 'a double tap on All off sent ' + groupPosts + ' request(s)');
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '1') problems.push('a double tap on All off switched a projector off');
    if (await page.locator('#roomallask').count()) await page.click('#roomallkeep');
    await page.waitForSelector('#roomalloff');
    // the same with the second tap exactly on "Turn off", at once: not taken
    await page.evaluate(() => { document.getElementById('roomalloff').click(); document.getElementById('roomalloffyes').click(); });
    await page.waitForSelector('#roomallask:has-text("Turn off all 2 projectors? They need about a minute to cool before they can come on again.")');
    await page.waitForTimeout(700);
    assert.strictEqual(groupPosts, 0, 'a tap on Turn off in the same moment as the question sent ' + groupPosts + ' request(s)');
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '1') problems.push('Turn off was taken in the same moment as the question');
    await fitsCard('#roomscreen .card', 'Room, All off asking');
    await page.click('#roomallkeep');
    await page.waitForSelector('#roomalloff');
    assert.strictEqual(await page.locator('#roomallask').count(), 0, 'Keep them on puts the buttons back');
    await page.click('#roomalloff');
    await page.waitForSelector('#roomalloffyes');
    await page.waitForTimeout(700);
    await page.click('#roomalloffyes');
    page.off('request', countPosts);
    assert.strictEqual(groupPosts, 1, 'the two deliberate steps send All off once');
    await page.waitForSelector('.room-group:has-text("Main wall") .room-state:has-text("Off")', { timeout: 15000 });
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '0') problems.push('All off did not switch the main wall off');
    if (shots) await page.screenshot({ path: path.join(shots, '8-room.png'), fullPage: true });
    await sysIndex();
    await chip('Room', 'Ready');
    await page.waitForSelector(`${rowOf('Room')} .navstate:has-text("2 groups, 1 scene")`);
    await sys('Schedule');
    await page.waitForSelector('#schedscene', { state: 'attached' });
    await page.selectOption('#schedaction', 'scene');
    await page.click('#schedadd');
    await page.waitForSelector('.sched-entry:has-text("Scene Console night")');
    await removeEntry(0);
    await page.waitForSelector('#schedempty');
    // A box whose clock was not set from the network says so on this page (this harness has no clock helper, so the
    // box's answer is given that on its way to the page)
    const noClock = async (route) => {
      const res = await route.fetch(), d = await res.json();
      d.clock = Object.assign({}, d.clock, { clock_from_network: false });
      await route.fulfill({ response: res, json: d });
    };
    await page.route('**/api/system', noClock);
    await sys('Schedule');
    await page.waitForSelector('#schedclockwarn:has-text("The node clock was not set from the network, so it may be wrong.")');
    await onPage('Schedule');
    await page.unroute('**/api/system', noClock);
    await sys('Room');                                  // the scene is removed where it was made, on Setup > Room
    await page.click('button[aria-label="Remove scene Console night"]');
    await page.waitForSelector('#confirmrow:has-text("Remove the scene Console night?")');
    await page.click('#confirmyes');
    await page.waitForSelector('#roomnoscenes', { state: 'attached' });       // (the line itself is on Room > Scenes)
    await sys('Room');
    await page.click('#sysswitch');
    await page.waitForSelector('#sysoff');
    await page.waitForFunction(() => !document.getElementById('tab-room') && !document.querySelector('#wsside [data-ar="room"]'));
    await sys('Projectors');
    // The second fake projector was switched on by the scene and is slow: it is still warming up, and says so on
    // a button that cannot be pressed. The first one was switched off by All off.
    const rowP = (name) => `.proj-entry:has(.lname:text-is("${name}"))`;
    await page.waitForSelector(`${rowP('Painting')} .proj-power:text-is("Warming up...")`, { timeout: 15000 });
    assert(await page.isDisabled(`${rowP('Painting')} .proj-power`), 'no power button to press while it warms up');
    await page.waitForSelector(`${rowP('Main')} .proj-power:text-is("Turn on")`, { timeout: 15000 });
    // All on and All off ask first and name the count
    await page.click('#projalloff');
    await page.waitForSelector('#confirmrow:has-text("Turn off all 2 projectors? They need about a minute to cool before they can come on again.")');
    await page.click('#confirmno');
    await page.click('#projallon');
    await page.waitForSelector('#confirmrow:has-text("Turn on all 2 projectors?")');
    await page.click('#confirmno');
    if (await pjlink(info.projector_ports[0], 'secret1', 'POWR ?') !== '0') problems.push('a question that was answered no switched a projector');
    // Laptop: the list and the Add form side by side, nothing sticking out
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.waitForFunction(() => { const l = document.getElementById('projlist'), f = document.getElementById('projopen'); return l && f && f.getBoundingClientRect().left > l.getBoundingClientRect().right - 2; });
    await fitsCard('.card, #syspage', 'Projectors page on a laptop');
    assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Projectors on a laptop is not wider than the window');
    await page.setViewportSize({ width: 390, height: 844 });
    // Remove is under More and asks first, naming the projector
    await page.click(`${rowP('Painting')} .morebtn`);
    await page.click('button[aria-label="Remove Painting"]');
    await page.waitForSelector('#confirmrow:has-text("Remove Painting? The node forgets its address, its password and the names of its inputs.")');
    await page.click('#confirmno');
    assert.strictEqual((await get('/api/projectors')).projectors.length, 2, '"Keep it" removes nothing');
    await page.click('button[aria-label="Remove Painting"]');
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('.proj-entry').length === 1);
    // A projector that does not answer (nothing listens at this port): the row says what to check, and the one
    // button is Try again
    await page.click('#projopen');
    await page.fill('#projname', 'Ghost');
    await page.fill('#projhost', '127.0.0.1');
    await page.fill('#projport', '1');
    await page.click('#projadd');
    await page.waitForSelector(`${rowP('Ghost')} .problem`, { timeout: 20000 });
    assert(/^Not answering at 127\.0\.0\.1:1\. Is it plugged in at the wall, and is PJLink switched on in its network menu\?/.test(await page.textContent(`${rowP('Ghost')} .problem`)),
      'a silent projector says what to check: ' + await page.textContent(`${rowP('Ghost')} .problem`));
    assert.strictEqual(await page.textContent(`${rowP('Ghost')} .proj-power`), 'Try again');
    await page.click(`${rowP('Ghost')} .proj-power`);
    await page.waitForSelector(`${rowP('Ghost')} .problem`, { timeout: 20000 });
    await onPage('Projectors');
    await page.click(`${rowP('Ghost')} .morebtn`);
    await page.click('button[aria-label="Remove Ghost"]');
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('.proj-entry').length === 1);
    await page.click('.proj-entry .morebtn');
    await page.click('button[aria-label="Remove Main"]');
    await page.click('#confirmyes');
    await page.waitForFunction(() => !document.querySelector('.proj-entry'));
    await page.waitForSelector('#projline:has-text("No projectors yet")');
    assert(await page.isVisible('#projname'), 'an empty list has the Add form open');
    // Sync and video wall: switch the module on, be a server, set a wall tile, back to off
    // This step failed twice in CI only. If it fails again it says what the form held, what the message was, what is
    // saved, and every /api/sync request the page made with its answer.
    const syncSeen = [];
    page.on('response', (r) => {
      if (!r.url().endsWith('/api/sync')) return;
      const q = r.request();
      r.text().catch(() => '(no body)').then((t) => {
        syncSeen.push(q.method() + ' ' + (q.postData() || '') + ' -> ' + r.status() + ' ' + t.slice(0, 160));
        if (syncSeen.length > 10) syncSeen.shift();
      });
    });
    const syncState = async () => {
      const form = await page.evaluate(() => {
        const v = (id) => { const el = document.getElementById(id); return el ? el.value : '(missing)'; };
        const m = document.getElementById('msg');
        return fetch('/api/sync').then((r) => r.json()).catch((x) => ({ config: 'fetch failed: ' + x.message })).then((d) => ({
          cols: v('wallcols'), rows: v('wallrows'), col: v('wallcol'), row: v('wallrow'), bezel: v('wallbezel'),
          msg: m ? m.textContent : '(missing)', saved: d.config }));
      }).catch((x) => 'evaluate failed: ' + x.message);
      return JSON.stringify({ form: form, requests: syncSeen });
    };
    await sys('Nodes in step');
    await switchOn('Nodes in step');
    await page.waitForSelector('#syncrole-server');
    // The first thing asked is what this box does: two large choices, and nothing else to fill in yet
    assert.strictEqual(await page.textContent('#syncask'), 'What does this node do?');
    assert.deepStrictEqual(await page.$$eval('#syncroles button', (bs) => bs.map((b) => b.textContent)), ['LeadOther nodes follow this one.', 'FollowThis node follows another.'], 'lead or follow');
    assert.strictEqual(await page.locator('#syncgroup, #wallfold').count(), 0, 'the group and the wall come after the choice');
    await page.click('#syncrole-server');
    await page.waitForSelector('#syncline:has-text("server of group")');
    await page.waitForSelector('label[for="syncgroup"]:text-is("Group name")');
    // The video wall is folded until it is used; a screen's place is offered only inside the chosen size
    assert(!(await page.isVisible('#wallcols')), 'the wall is folded while it is not in use');
    await page.click('#wallfold > summary');
    assert.strictEqual(await page.locator('#wallcol option').count(), 1, 'one column: one place to choose');
    await page.selectOption('#wallcols', '2');
    assert.strictEqual(await page.locator('#wallcol option').count(), 2, 'two columns: two places');
    await page.selectOption('#wallcol', '1');
    await page.fill('#wallbezel', '3');
    await page.click('#wallsave');
    try {
      await pollFor(page, () => fetch('/api/sync').then((r) => r.json()).then((d) => d.config.wall.cols === 2 && d.config.wall.col === 1 && d.config.wall.bezel === 3), 15000);
    } catch (e) { throw new Error(e.message.split('\n')[0] + ' | the wall was not saved: ' + await syncState()); }
    // The card is rebuilt by the answer to the save above and, while it is a server, every 2 seconds. A column chosen
    // just before such a rebuild must still be there at the click. It is set without an event (as the Network step
    // does), the line at the top of the card is marked, and the step waits until that line is a new one.
    await page.evaluate(() => { document.getElementById('syncline').dataset.seen = '1'; document.getElementById('wallcol').value = '0'; });
    await page.waitForFunction(() => { const l = document.getElementById('syncline'); return l && !l.dataset.seen; }, null, { timeout: 8000 });
    if (await page.evaluate(() => document.getElementById('wallcol').value) !== '0') throw new Error('a redraw of the Sync card lost the chosen column: ' + await syncState());
    assert(await page.isVisible('#wallcols'), 'a wall in use stays unfolded through a redraw');
    await page.click('#wallsave');
    try {
      await pollFor(page, () => fetch('/api/sync').then((r) => r.json()).then((d) => d.config.wall.col === 0), 15000);
    } catch (e) { throw new Error(e.message.split('\n')[0] + ' | the column was not saved: ' + await syncState()); }
    // a tile outside the wall can no longer be chosen in the panel; the box still refuses one
    assert.strictEqual(await post('/api/sync', { wall: { cols: 2, rows: 1, col: 2, row: 0, bezel: 3 } }), 400, 'the box refuses a tile outside the wall');
    // Stopping asks first: the other boxes stop following
    await page.click('#syncrole-off');
    await page.waitForSelector('#confirmrow:has-text("Stop leading? The other nodes stop following this one.")');
    await page.click('#confirmyes');
    await page.waitForSelector('#syncline:has-text("Off")');
    await fitsCard('#synccard', 'Sync card');
    await onPage('Nodes in step');
    // Projection mapping: switch the module on (its page says where the controls are and takes you there), add a
    // quad on Mix, drag and nudge a corner, save, switch it on
    await sys('Projection mapping');
    await switchOn('Projection mapping');
    await onPage('Projection mapping');
    assert.strictEqual(await page.locator('#syspage button:has-text("Open Mix")').count(), 0, 'the mapping page does not send anyone to Mix');
    await page.waitForSelector('#syspage #mapadd-quad');             // the controls are on the page itself
    await page.click('#mapadd-quad');
    await page.waitForSelector('.map-entry:has-text("Quad")');
    await page.waitForSelector('#mapsel:has-text("corner 1 of 4")');
    // (On a phone the canvas starts above the top of the window, where the mouse cannot reach it: the drag below
    // went nowhere, and the wait for the corner to move was a no-op that never noticed.)
    await page.locator('#mapcanvas').scrollIntoViewIfNeeded();
    const box = await page.locator('#mapcanvas').boundingBox();
    assert(box && box.width > 200 && box.height > 100, 'the mapping canvas is drawn');
    const before = await page.evaluate(() => fetch('/api/mapper').then((r) => r.json()).then((d) => d.surfaces[0].vertices[0]));
    // the new quad's first corner is at a quarter of the screen: drag it towards the top left
    await page.mouse.move(box.x + box.width / 4, box.y + box.height / 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 8, box.y + box.height / 8, { steps: 5 });
    await page.mouse.up();
    await pollFor(page, (b) => fetch('/api/mapper').then((r) => r.json()).then((d) => d.surfaces[0].vertices[0][0] < b[0] - 100), undefined, before);
    await page.selectOption('#mapstep', '50');
    const x0 = await page.evaluate(() => fetch('/api/mapper').then((r) => r.json()).then((d) => d.surfaces[0].vertices[0][0]));
    // The card is drawn again by the answer to every change. drawnAgain() marks the line at its top and waits until
    // that line is a new one (as the Sync step does): the step goes on from what the panel shows, not from what
    // the box already knows. (The box knows a change a few milliseconds before its answer is back.)
    const markMap = () => page.evaluate(() => { document.getElementById('mapstatus').dataset.seen = '1'; });
    const drawnAgain = () => page.waitForFunction(() => { const l = document.getElementById('mapstatus'); return l && !l.dataset.seen; }, null, { timeout: 8000 });
    await markMap();
    await page.click('#mapright');
    await pollFor(page, (x) => fetch('/api/mapper').then((r) => r.json()).then((d) => Math.abs(d.surfaces[0].vertices[0][0] - (x + 50)) < 0.01), undefined, x0);
    await drawnAgain();
    // A name is typed while the card is drawn again. This is the failure that came and went here ("Main stage" not
    // seen in 30 s): the answer to the nudge arrived between the moment the name field was chosen and the typing,
    // the card was rebuilt, the letters went nowhere and Save sent an empty name, which the box refused. Here the
    // answer is held back for a moment, as on a slow link, so it happens every time: the field must keep the
    // cursor, the letters typed so far and the place in them, and take the rest.
    let holdBack = true;
    const slowAnswer = async (route) => {
      if (holdBack && route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    };
    await page.route('**/api/mapper', slowAnswer);
    await markMap();
    await page.click('#mapleft');                 // back to where it was; its answer comes 700 ms later
    await page.focus('#mapsetname');
    await page.keyboard.type('Min');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');       // the cursor is after the M
    await drawnAgain();
    const typing = await page.evaluate(() => { const a = document.activeElement, f = document.getElementById('mapsetname'); return { cursorIn: a ? a.id : '', text: f ? f.value : null, at: f ? f.selectionStart : null }; });
    assert.deepStrictEqual(typing, { cursorIn: 'mapsetname', text: 'Min', at: 1 }, 'a redraw of the mapping card took #mapsetname away from the person typing in it: ' + JSON.stringify(typing));
    await page.keyboard.type('a');
    await page.keyboard.press('End');
    await page.keyboard.type(' stage');
    holdBack = false;
    await page.unroute('**/api/mapper', slowAnswer);
    assert.strictEqual(await page.inputValue('#mapsetname'), 'Main stage', 'what was typed across the redraw is all there');
    await pollFor(page, (x) => fetch('/api/mapper').then((r) => r.json()).then((d) => Math.abs(d.surfaces[0].vertices[0][0] - x) < 0.01), undefined, x0);     // the nudge back was taken
    // Save with the cursor left in the name field, as on Safari and iOS, where a tapped button does not take it
    // (Chromium's click would): the button's own click() presses it and moves nothing.
    const press = (id) => page.evaluate((x) => document.getElementById(x).click(), id);
    const nameField = () => page.evaluate(() => { const a = document.activeElement, f = document.getElementById('mapsetname'); return { cursorIn: a ? a.id : '', text: f ? f.value : null }; });
    await press('mapsave');
    await fitsCard('#mapcard', 'Mapping card');
    {
      // The display draws in the look's colours (PROPOSALS 6): its background is the page's --bg, not a fixed black.
      const px = await page.evaluate(() => {
        const c = document.getElementById('mapcanvas'), d = (() => { const t = document.createElement('canvas'); t.width = 4; t.height = 4; const g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(c, -1, -1); return g.getImageData(0, 0, 1, 1).data; })();      // (read from a copy: the page's own canvas is not read back, which the browser warns of)
        const probe = document.createElement('canvas').getContext('2d');
        probe.fillStyle = getComputedStyle(c).getPropertyValue('--bg').trim(); probe.fillRect(0, 0, 1, 1);
        const want = probe.getImageData(0, 0, 1, 1).data;
        return { got: [d[0], d[1], d[2]], want: [want[0], want[1], want[2]] };
      });
      assert.deepStrictEqual(px.got, px.want, 'the mapping display is drawn on the look\'s --bg: ' + JSON.stringify(px));
      // and drawn again when a new look's stylesheet has loaded ('mctl-look'), in the new colours
      const again = await page.evaluate(() => {
        const c = document.getElementById('mapcanvas'), read = () => Array.from((() => { const t = document.createElement('canvas'); t.width = 4; t.height = 4; const g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(c, -1, -1); return g.getImageData(0, 0, 1, 1).data; })().slice(0, 3));
        document.documentElement.style.setProperty('--bg', 'rgb(1, 2, 3)');
        window.dispatchEvent(new Event('mctl-look'));
        const got = read();
        document.documentElement.style.removeProperty('--bg');
        window.dispatchEvent(new Event('mctl-look'));
        return got;
      });
      assert.deepStrictEqual(again, [1, 2, 3], 'a new look redraws the mapping display in its colours: ' + JSON.stringify(again));
    }
    await page.waitForSelector('#mapsets >> option:has-text("Main stage")', { state: 'attached' });
    // Review of #86, finding 2b. The saved name is gone from the field, and stays gone through later redraws: put
    // back by a redraw it would be shown while a second Save sent an empty name, which the box refuses.
    assert.deepStrictEqual(await nameField(), { cursorIn: 'mapsetname', text: '' }, 'after Save the name field #mapsetname is empty and still has the cursor: ' + JSON.stringify(await nameField()));
    for (const arrow of ['mapright', 'mapleft']) {
      await markMap();
      await press(arrow);
      await drawnAgain();
      assert.deepStrictEqual(await nameField(), { cursorIn: 'mapsetname', text: '' }, 'a redraw after Save does not put the saved name back into #mapsetname: ' + JSON.stringify(await nameField()));
    }
    // A saved mapping's Delete asks first (D50); Keep it leaves the mapping saved.
    await page.click('#mapdelete');
    assert.strictEqual(await page.textContent('#confirmrow > span'), 'Delete the saved mapping Main stage?');
    assert((await get('/api/mapper')).sets.includes('Main stage'), 'nothing is deleted before the answer');
    // A change made while the question is open (here by another phone: Quad hidden) is drawn once it has closed.
    const q0 = (await get('/api/mapper')).surfaces[0];
    const showQ = (on) => page.evaluate((b) => fetch('/api/mapper', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(b) }), { action: 'show', id: q0.id, on });
    await showQ(false);
    await press('mapleft'); await press('mapright');               // their answers come while the question is open
    await page.waitForTimeout(800);
    await page.click('#confirmno');
    await page.waitForSelector('#confirmrow', { state: 'detached' });
    assert((await get('/api/mapper')).sets.includes('Main stage'), 'Keep it keeps the saved mapping');
    await page.waitForSelector('.map-entry button[aria-label="Show ' + q0.name + '"]', { timeout: 5000 });
    await showQ(true);
    // Finding 2a. The surface's name field belongs to the chosen surface. Another surface is chosen by an answer
    // that arrives while a new name is being typed (held back here; it could as well come from another phone):
    // the field then holds the new surface's name, never the text typed for the old one, or Rename would give
    // that text to the wrong surface. The cursor stays.
    holdBack = true;
    await page.route('**/api/mapper', slowAnswer);
    await markMap();
    await press('mapadd-triangle');               // its answer, 700 ms later, chooses the new triangle
    await page.focus('#mapname');
    await page.keyboard.press('End');
    await page.keyboard.type(' on the left');
    assert.strictEqual(await page.inputValue('#mapname'), 'Quad on the left');
    await drawnAgain();
    holdBack = false;
    await page.unroute('**/api/mapper', slowAnswer);
    const chosen = await page.evaluate(() => fetch('/api/mapper').then((r) => r.json()).then((d) => d.surfaces.filter((x) => x.id === d.edit.selected)[0]));
    assert.strictEqual(chosen.type, 'triangle', 'the new triangle is the chosen surface');
    const surfaceName = await page.evaluate(() => { const a = document.activeElement, f = document.getElementById('mapname'); return { cursorIn: a ? a.id : '', text: f ? f.value : null }; });
    assert.deepStrictEqual(surfaceName, { cursorIn: 'mapname', text: chosen.name }, 'the name field #mapname shows the surface that is chosen now, not what was typed for the one before: ' + JSON.stringify(surfaceName));
    assert.deepStrictEqual((await get('/api/mapper')).surfaces.map((x) => x.name).sort(), ['Quad', chosen.name].sort(), 'nothing was renamed');
    await page.click(`.map-entry:has-text("${chosen.name}") >> button:has-text("Remove")`);
    assert.strictEqual(await page.textContent('#confirmrow > span'), 'Remove ' + chosen.name + '? Its corners are lost.', 'a surface\'s Remove asks first (D50)');
    assert.strictEqual((await get('/api/mapper')).surfaces.length, 2, 'nothing is removed before the answer');
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('.map-entry').length === 1);
    await page.waitForSelector('.map-entry:has-text("Quad")');
    // Sources (D101). The harness's player is classic mpv: the chosen surface's Shows offers Source 1 alone and says
    // what the others need; the strip says the same.
    await page.waitForSelector('#mapsource');
    assert.deepStrictEqual(await page.$$eval('#mapsource option', (os) => os.map((o) => o.value)), ['1'], 'classic: Source 1 only');
    assert.match(await page.textContent('#mapsourcenote'), /need the New renderer/);
    await page.waitForSelector('#mapsources #srcclassic');
    // A box on the New renderer with four sources (its answers changed on the way, as the harness has no mctl-render):
    // Shows offers Source 1 to 4, and a choice is the surface's own, kept by the box and shown in the list.
    const withSources = (n) => async (route) => {
      const res = await route.fetch();
      const data = await res.json();
      data.sources = n;
      await route.fulfill({ response: res, json: data });
    };
    const four = withSources(4);
    await page.route('**/api/mapper', four);
    const quadId = (await get('/api/mapper')).surfaces[0].id;
    await markMap();
    await page.click('.map-entry:has-text("Quad") >> button.linkish');
    await drawnAgain();
    assert.deepStrictEqual(await page.$$eval('#mapsource option', (os) => os.map((o) => o.value)), ['1', '2', '3', '4'], 'four sources: Shows offers them all');
    await markMap();
    await page.selectOption('#mapsource', '3');
    await drawnAgain();
    assert.strictEqual((await get('/api/mapper')).surfaces[0].source, 3, 'the box keeps the surface on Source 3');
    await page.waitForSelector('.map-entry:has-text("Source 3")');
    assert.strictEqual(await page.inputValue('#mapsource'), '3');
    // back on the classic answers: Source 3 stays chosen and the card says it needs the New renderer
    await page.unroute('**/api/mapper', four);
    await markMap();
    await page.click('.map-entry:has-text("Quad") >> button.linkish');
    await drawnAgain();
    assert.strictEqual(await page.inputValue('#mapsource'), '3', 'a source the box does not run stays chosen');
    assert.match(await page.textContent('#mapsourcenote'), /^Source 3 needs the New renderer: until then this surface shows Source 1\.$/);
    await markMap();
    await page.selectOption('#mapsource', '1');
    await drawnAgain();
    assert.strictEqual((await get('/api/mapper')).surfaces[0].source, undefined, 'Source 1 is stored as no key, as before D101');
    assert.strictEqual(await post('/api/mapper', { action: 'source', id: quadId, source: 9 }), 400, 'the box refuses a source past 8');
    // The Sources strip with four sources: what each plays, Play from the Library to a source, Stop, and the warning
    // about load. The box's answers are made up here; what the panel sends is checked.
    const sourcesAnswer = {
      count: 4, cap: 4, warning: 'this may drop frames on this node; 720p clips are lighter',
      sources: [{ source: 1, idle: false, name: 'intro.mkv', height: 180, pause: false }, { source: 2, idle: true, name: null, height: null, pause: false },
        { source: 3, idle: false, name: 'big.mkv', height: 1080, pause: false }, { source: 4, idle: false, name: 'tunnel.mkv', height: 720, pause: false }],
    };
    const srcSent = [];
    const sourcesRoute = async (route) => {
      const req = route.request();
      if (req.method() === 'POST') srcSent.push(JSON.parse(req.postData()));
      await route.fulfill({ json: sourcesAnswer });
    };
    const playRoute = async (route) => {
      const b = JSON.parse(route.request().postData());
      if (!b.source) return route.continue();
      srcSent.push(b);
      await route.fulfill({ json: { playing: b.file || b.shader || 'intro.mkv', source: b.source, warning: 'this may drop frames on this node; 720p clips are lighter' } });
    };
    // The harness's player is classic: no chain controls in the strip until the box says it runs chains (D106 step e)
    await page.waitForSelector('#srcclassic', { timeout: 10000 });
    assert.strictEqual(await page.$('[id^="srcfx-"]'), null, 'no chain controls on a player without chains');
    // The chains of the New renderer (D106 step e), made up as the sources are: an effect on Source 3, one after
    // Source 1's own effect, the libraries to choose from; what the panel sends is checked
    const chainAnswer = {
      available: true, effects: true, shaders: true, slots: { 1: [2, 3], 2: [0, 1, 2, 3], 3: [0, 1, 2, 3], 4: [0, 1, 2, 3] },
      chains: [{ source: 3, slot: 1, id: 'fx-grade.fs', kind: 'effect', values: {}, controls: { amount: 0.5, speed: 1 }, preset: null },
        { source: 4, slot: 0, id: 'nxlx-tide.fs', kind: 'shader', values: {}, controls: { speed: 1, hue: 0, brightness: 1 }, preset: null },
        { source: 1, slot: 2, id: 'fx-ring.fs', kind: 'effect', values: {}, controls: { amount: 1, speed: 1 }, preset: null }],
    };
    const chainSent = [];
    let chainGets = 0;
    const chainRoute = async (route) => {
      const req = route.request();
      if (req.method() === 'POST') { chainSent.push(JSON.parse(req.postData())); return route.fulfill({ json: { ok: true } }); }
      chainGets += 1;
      await route.fulfill({ json: chainAnswer });
    };
    const fxLibRoute = async (route) => (route.request().method() === 'GET'
      ? route.fulfill({ json: { effects: [{ id: 'fx-grade.fs', name: 'Grade' }, { id: 'fx-ring.fs', name: 'Ring' }] } }) : route.continue());
    const shLibRoute = async (route) => (route.request().method() === 'GET'
      ? route.fulfill({ json: { shaders: [{ id: 'nxlx-silk.fs', name: 'Silk' }, { id: 'nxlx-tide.fs', name: 'Tide' }] } }) : route.continue());
    await page.route('**/api/effects/chain', chainRoute);
    await page.route('**/api/effects', fxLibRoute);
    await page.route('**/api/shaders', shLibRoute);
    await page.route('**/api/sources', sourcesRoute);
    await page.route('**/api/play', playRoute);
    await page.waitForSelector('#srcnow-3:text-is("Source 3: big.mkv (1080p)")', { timeout: 10000 });
    assert.strictEqual(await page.textContent('#srcnow-2'), 'Source 2: nothing');
    assert.match(await page.textContent('#srcwarn'), /this may drop frames on this node; 720p clips are lighter/);
    assert.strictEqual(await page.isDisabled('#srcstop-2'), true, 'an idle source has nothing to stop');
    await page.click('#srcstop-3');
    await page.waitForFunction(() => /Source 3 stopped/.test(document.getElementById('msg').textContent));
    await page.selectOption('#srcclip-2', 'tunnel.mkv');
    await page.click('#srcplay-2');
    await page.waitForFunction(() => /Source 2 plays tunnel\.mkv: this may drop frames on this node; 720p clips are lighter/.test(document.getElementById('msg').textContent));
    assert.deepStrictEqual(srcSent.slice(0, 2), [{ source: 3, action: 'stop' }, { source: 2, file: 'tunnel.mkv' }]);
    // each source's effect: what is on, its amount, Off, another one On; the advanced slots after it; a shader to a source
    await page.waitForSelector('#srcfx-3-1', { timeout: 10000 });
    assert.strictEqual(await page.inputValue('#srcfx-3-1'), 'fx-grade.fs');
    assert.strictEqual(await page.inputValue('#srcfxamt-3-1'), '0.5');
    assert.strictEqual(await page.isDisabled('#srcfxoff-2-1'), true, 'nothing on: nothing to take off');
    assert.strictEqual(await page.$('#srcfx-1-1'), null, "Source 1's own effect stays under Effect");
    assert.strictEqual(await page.$eval('#srcmore-1', (d) => d.open), true, 'the advanced slots are open where one is on');
    assert.strictEqual(await page.$eval('#srcmore-2', (d) => d.open), false, 'and closed where none is');
    assert.strictEqual(await page.inputValue('#srcfx-1-2'), 'fx-ring.fs');
    assert.strictEqual(await page.inputValue('#srcshader-4'), 'nxlx-tide.fs', "slot 0 is the source's shader, shown in the Shader row");
    assert.strictEqual(await page.$('#srcfx-4-0'), null, 'and never as an effect slot');
    assert.strictEqual(await page.$('#srcshader-1'), null, "Source 1's shader stays the Shaders screen's");
    await page.click('#srcfxoff-3-1');
    await page.waitForFunction(() => /Source 3: the effect is off/.test(document.getElementById('msg').textContent));
    await page.selectOption('#srcfx-2-1', 'fx-ring.fs');
    await page.click('#srcfxon-2-1');
    await page.waitForFunction(() => /Source 2: fx-ring\.fs is on/.test(document.getElementById('msg').textContent));
    const sentSoFar = async (n, what) => {             // what the panel sent, waited for (never a fixed pause)
      for (let i = 0; i < 100 && chainSent.length < n; i++) await page.waitForTimeout(50);
      assert(chainSent.length >= n, what);
    };
    await page.$eval('#srcfxamt-1-2', (e) => { e.value = '0.25'; e.dispatchEvent(new Event('change')); });
    await sentSoFar(3, 'the amount was sent');
    await page.selectOption('#srcshader-2', 'nxlx-tide.fs');
    await page.click('#srcshaderplay-2');
    await page.waitForFunction(() => /Source 2 plays nxlx-tide\.fs/.test(document.getElementById('msg').textContent));
    for (let i = 0; i < 100 && srcSent[srcSent.length - 1].shader !== 'nxlx-tide.fs'; i++) await page.waitForTimeout(50);
    assert.deepStrictEqual(chainSent.slice(0, 3), [{ source: 3, slot: 1, off: true }, { source: 2, slot: 1, id: 'fx-ring.fs' },
      { source: 1, slot: 2, controls: { amount: 0.25 } }]);
    assert.deepStrictEqual(srcSent[srcSent.length - 1], { source: 2, shader: 'nxlx-tide.fs' });
    // The review of #172: what is opened and chosen by hand outlives the strip's redraw every 4 s, and an amount in
    // the hand is not taken out of it
    await page.click('#srcmore-2 > summary');
    assert.strictEqual(await page.$eval('#srcmore-2', (d) => d.open), true);
    await page.click('#srcmore-1 > summary');
    assert.strictEqual(await page.$eval('#srcmore-1', (d) => d.open), false, 'closed by hand where one is on');
    await page.selectOption('#srcfx-2-2', 'fx-grade.fs');
    await page.selectOption('#srcfx-3-1', 'fx-ring.fs');            // another than the one on, not yet put on
    const twoRedraws = async () => {                    // the strip draws again every 4 s: two of them, waited for
      const from = chainGets, el = await page.$('#srcmore-2');
      for (let i = 0; i < 240 && (chainGets < from + 2 || await el.evaluate((e) => e.isConnected)); i++) await page.waitForTimeout(50);
      assert(chainGets >= from + 2, 'the strip asked the box again (more than 4 s)');
    };
    await twoRedraws();
    assert.strictEqual(await page.$eval('#srcmore-2', (d) => d.open), true, 'opened by hand: still open after the redraws');
    assert.strictEqual(await page.$eval('#srcmore-1', (d) => d.open), false, 'closed by hand: still closed');
    assert.strictEqual(await page.inputValue('#srcfx-2-2'), 'fx-grade.fs', 'the effect chosen stays chosen');
    const amtBefore = await page.$('#srcfxamt-3-1');
    await page.$eval('#srcfxamt-3-1', (e) => { e.value = '0.8'; e.dispatchEvent(new Event('input')); });     // in the hand
    const held = chainGets;
    for (let i = 0; i < 240 && chainGets < held + 2; i++) await page.waitForTimeout(50);
    assert(chainGets >= held + 2, 'the strip asked the box again while the amount was held');
    assert.strictEqual(await amtBefore.evaluate((e) => e.isConnected && e.value), '0.8', 'the amount in the hand was not drawn over');
    await page.$eval('#srcfxamt-3-1', (e) => { e.dispatchEvent(new Event('change')); });                      // let go
    await sentSoFar(4, 'the amount let go was sent');
    for (let i = 0; i < 200 && (await amtBefore.evaluate((e) => e.isConnected)); i++) await page.waitForTimeout(50);
    assert.strictEqual(await page.inputValue('#srcfx-3-1'), 'fx-ring.fs', 'the choice made beside the slider stays too');
    // the chain rows at the three widths of the panel brief (D102): nothing runs past the card, a choice stays usable
    const wasSize = page.viewportSize();
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const drawnAt = chainGets;
      for (let i = 0; i < 200 && chainGets < drawnAt + 1; i++) await page.waitForTimeout(50);
      await page.waitForTimeout(100);
      const over = await page.$$eval('#mapsources *', (els) => { const card = document.getElementById('mapsources').getBoundingClientRect();
        return els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > card.right + 1 || r.left < card.left - 1 || (e.matches('select') && r.width < 120)); })
          .map((e) => (e.id || e.tagName) + ': ' + Math.round(e.getBoundingClientRect().width) + ' px'); });
      assert.deepStrictEqual(over, [], 'the Sources card\'s chain rows fit at ' + width + ' px');
    }
    await page.setViewportSize(wasSize);
    await page.unroute('**/api/effects/chain', chainRoute);
    await page.unroute('**/api/effects', fxLibRoute);
    await page.unroute('**/api/shaders', shLibRoute);
    // The pads' Play to: Source 1 by default; with Source 2 chosen a pad's clip goes there
    assert.strictEqual(await post('/api/pads', { bank: 0, index: 11, label: 'To a source', file: 'intro.mkv' }), 200);
    await page.reload();
    await go(page, 'play/pads');
    await page.waitForSelector('#playto');
    assert.strictEqual(await page.inputValue('#playto'), '1', 'the pads play to Source 1 unless another is chosen');
    assert.deepStrictEqual(await page.$$eval('#playto option', (os) => os.map((o) => o.value)), ['1', '2', '3', '4']);
    // Phone widths (411 px, the narrowest the Moto g play makes, and 360): Play to is the label and the whole choice on one row,
    // the help under them; a pad's name is cut between words, never in the middle of one; the work filter is four equal columns on one row.
    {
      const wasPhone = page.viewportSize();
      for (const width of [360, 411, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(150);
        const row = await page.$eval('#playtorow', (r) => { const k = r.querySelector('.k').getBoundingClientRect(), sel = r.querySelector('select'), sr = sel.getBoundingClientRect(), hint = r.querySelector('.hint').getBoundingClientRect();
          const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(sel).font; probe.textContent = sel.options[sel.selectedIndex].text; document.body.appendChild(probe);
          const need = probe.getBoundingClientRect().width; probe.remove();
          return { kh: k.height, kTop: k.top, selTop: sr.top, selW: sr.width, need, hintTop: hint.top, selBottom: sr.bottom }; });
        assert(row.kh < 24 && Math.abs(row.kTop + row.kh / 2 - (row.selTop + 22)) < 20, 'Play to is one line, beside its choice, at ' + width + ' px');
        assert(row.selW >= row.need + 20, 'the choice shows its whole value at ' + width + ' px: ' + Math.round(row.selW) + ' px for ' + Math.round(row.need));
        if (width <= 480) assert(row.hintTop >= row.selBottom - 1, 'the help is under the label and the choice at ' + width + ' px');
        const pad = await page.$eval('#pads .pad span.t', (e) => { const c = getComputedStyle(e); return { wrap: c.overflowWrap, brk: c.wordBreak, hy: c.hyphens }; });
        assert(pad.wrap !== 'anywhere' && pad.brk !== 'break-all' && pad.hy === 'auto', 'a pad name is never cut in the middle of a word without a hyphen at ' + width + ' px: ' + JSON.stringify(pad));
      }
      await page.setViewportSize(wasPhone);
    }
    await page.selectOption('#playto', '2');
    await page.click('#pads button[data-pad="11"]');
    await page.waitForFunction(() => /Source 2 plays intro\.mkv: this may drop frames/.test(document.getElementById('msg').textContent));
    assert.deepStrictEqual(srcSent[srcSent.length - 1], { source: 2, pad: [0, 11] });
    await page.unroute('**/api/sources', sourcesRoute);
    await page.unroute('**/api/play', playRoute);
    assert.strictEqual(await post('/api/pads', { bank: 0, index: 11, label: '', file: '' }), 200);
    // On the harness's classic player the box itself refuses a play to Source 2, in plain words
    assert.strictEqual(await post('/api/play', { file: 'intro.mkv', source: 2 }), 409);
    await page.reload();
    await sys('Projection mapping');
    await page.waitForSelector('.map-entry:has-text("Quad")');
    await page.click('#mapon');
    await page.waitForSelector('#mapstatus:has-text("Mapping is on")', { timeout: 20000 });
    if (shots) await page.screenshot({ path: path.join(shots, '7-mapper.png'), fullPage: true });
    // Now says which surfaces each source is on, by the node's rule (D101): a surface draws its own source when the
    // player has that many, Source 1 otherwise; a hidden surface is left out; with the mapping off nothing is said.
    // The node's answers are changed on the way: the sources to three (Source 3 playing), the mapping as each case needs.
    {
      const threeSrc = (route) => route.fulfill({ json: { count: 3, sources: [{ source: 1, idle: false, name: 'intro.mkv' }, { source: 2, idle: true }, { source: 3, idle: false, name: 'tunnel.mkv' }] } });
      let mapCase = null;
      const mapRoute = async (route) => {
        const res = await route.fetch();
        const data = await res.json();
        Object.assign(data, mapCase);
        await route.fulfill({ response: res, json: data });
      };
      const surfaces = [{ id: 's1', type: 'quad', name: 'Quad', on: true, source: 2 }, { id: 's2', type: 'quad', name: 'Hidden', on: false, source: 2 },
        { id: 's3', type: 'quad', name: 'Left', on: true, source: 3 }, { id: 's4', type: 'quad', name: 'Centre', on: true, source: 3 }];
      await page.route('**/api/sources', threeSrc);
      await page.route('**/api/mapper', mapRoute);
      const says = async (want, why) => {
        for (const k of [1, 2, 3]) {
          await page.waitForFunction(([id, re]) => new RegExp(re).test((document.querySelector('#' + id + ' .navstate') || {}).textContent || ''), ['nowsrc-' + k, want[k - 1].source], { timeout: 15000 })
            .catch(async () => { throw new Error(why + ': Source ' + k + ' on Now does not end with ' + want[k - 1] + ' but says "' + await page.textContent('#nowsrc-' + k + ' .navstate') + '"'); });
        }
      };
      mapCase = { enabled: true, on: true, sources: 3, surfaces };
      await go(page, 'now/now');
      await says([/ \u00b7 on no surface$/, / \u00b7 on Quad$/, /^tunnel\.mkv \u00b7 on Left, Centre$/], 'three sources');
      mapCase = { enabled: true, on: true, sources: 1, surfaces };          // a player with one source: every surface shows Source 1
      await says([/ \u00b7 on Quad, Left, Centre$/, / \u00b7 on no surface$/, / \u00b7 on no surface$/], 'one source');
      mapCase = { enabled: true, on: false, sources: 3, surfaces };         // the mapping off: the whole screen, nothing said
      await says([/^((?! \u00b7 on ).)*$/, /^Nothing loaded$/, /^tunnel\.mkv$/], 'the mapping off');
      await page.unroute('**/api/mapper', mapRoute);
      await page.unroute('**/api/sources', threeSrc);
      await sys('Projection mapping');
      await page.waitForSelector('#mapstatus:has-text("Mapping is on")', { timeout: 20000 });
    }
    await page.click('#mapon');
    await page.waitForSelector('#mapstatus:has-text("Mapping is off")');
    await page.click('.map-entry >> button:has-text("Remove")');
    await page.click('#confirmyes');                              // a surface's Remove asks first (D50)
    await page.waitForFunction(() => !document.querySelector('.map-entry'));
    await sys('Remote support');
    // Remote support: off by default; settings saved and checked; allowing it shows the start controls
    await page.waitForSelector('#supportcard #supportline');
    assert(/Remote support is off/.test(await page.textContent('#supportcard')), 'remote support starts off');
    // What staff see first is the state; the support server is under Advanced
    assert(!(await page.isVisible('#support-endpoint')), 'the support server fields are folded');
    await page.click('#supportadv > summary');
    for (const id of ['support-endpoint', 'support-server_key', 'support-address', 'support-network']) assert(await page.isVisible(`label[for="${id}"]`), `a visible label above #${id}`);
    assert(await page.isDisabled('#supportsave'), 'nothing to save until something is typed');
    assert.strictEqual(await page.getAttribute('#sysswitch', 'aria-checked'), 'false', 'and its switch is the page switch');
    assert.strictEqual(await page.locator('#supportallow').count(), 0, 'no second switch inside the Remote support card');
    await page.fill('#support-endpoint', 'support.example.com:51820');
    await page.fill('#support-server_key', 'a2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2s=');
    await page.fill('#support-address', '10.77.0.40');
    await page.fill('#support-network', '10.77.0.0/24');
    await page.click('#supportsave');
    await pollFor(page, () => fetch('/api/support').then((r) => r.json()).then((d) => d.config.address === '10.77.0.40'));
    await page.click('#sysswitch');
    await page.waitForSelector('#sysswitch[aria-checked="true"]');
    assert.strictEqual((await get('/api/support')).config.allowed, true, 'the page switch allowed remote support');
    await page.waitForSelector('#supportstart');
    assert(await page.isVisible('label[for="supportminutes"]') && await page.isVisible('label[for="supportrole"]'), 'how long and what support may do have labels');
    // D84: before a session is started the page says in two short lists what a helper can and cannot do
    assert(await page.isVisible('#supportcan') && await page.isVisible('#supportcannot'), 'the two lists are there before Start');
    assert(/remove a guest's or an operator's device/.test(await page.textContent('#supportcan')) && /make a new key afterwards/.test(await page.textContent('#supportcan')), 'what support can do, with the word about the OSC key');
    assert(/pair a device/.test(await page.textContent('#supportcannot')) && /remove an owner's device/.test(await page.textContent('#supportcannot')) && /switch the node off/.test(await page.textContent('#supportcannot')), 'what support can never do');
    assert.strictEqual(await page.locator('#supportoldkey').count(), 0, 'no word about the OSC key when no session saw it');
    assert(await page.isVisible('#support-address'), 'Advanced stays open through a redraw');
    await page.waitForSelector('#supportwhy');                       // no helper in the test harness: said plainly
    await page.fill('#support-address', '10.99.0.40');
    await page.click('#supportsave');
    await page.waitForFunction(() => /inside the support network/.test(document.getElementById('msg').textContent));
    await page.click('#sysswitch');
    await page.waitForSelector('#sysswitch[aria-checked="false"]');
    await page.waitForFunction(() => /Remote support is off/.test(document.getElementById('supportcard').textContent));
    assert.strictEqual((await get('/api/support')).config.allowed, false, 'the page switch turned remote support off');
    await onPage('Remote support');
    // The Look page draws each look as a small picture in that look's own type, so it is the one place where the
    // default look asks the box for the two shipped fonts (D60). Nowhere before it, and never from anywhere else.
    assert.deepStrictEqual(fontRequests, [], 'a font file was fetched before the Look page was opened: ' + fontRequests.join(', '));
    await sys('Look');
    await page.waitForSelector('#lookthemes .looktile[data-theme="signal"] .lt-title');
    assert.deepStrictEqual(await page.$$eval('#lookthemes .looktile', (ts) => ts.map((t) => t.getAttribute('data-theme')).sort()),
      ['dark-stage', 'high-contrast', 'light', 'night-red', 'signal', 'signal-light'], 'every look has its picture');
    await page.click('button:has-text("Night red")');
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(0, 0, 0)');
    await onPage('Look');
    await sys('People and codes');
    assert.deepStrictEqual(await page.$$eval('#linkrole option', (os) => os.map((o) => o.textContent)), ['Guest (can watch)', 'Operator (runs the room)'], 'the link roles, in the one vocabulary');
    assert(/Owner \(everything\)/.test(await page.textContent('#devicescard')), 'this device is named Owner (everything) in the list');
    assert(!/watch only|View only|\(play and mix\)|[Pp]resenter/.test(await page.textContent('#sysbody')), 'no other names for the roles on People and codes: ' + await page.textContent('#sysbody'));
    // The owner PIN (D77): not on the screen until Show, then the box's own PIN, gone again by itself; Copy; this
    // device marked in the list with Log out, whose question (as the last owner device) shows the PIN; all of it
    // at 320 px without anything leaving its card.
    assert.strictEqual(await page.inputValue('#pinvalue'), '', 'the PIN is not on the screen until asked for');
    assert(!(await page.textContent('#devicescard')).includes(info.pin), 'and nowhere else on the card');
    await page.setViewportSize({ width: 320, height: 844 });
    await page.click('#showpin');
    await page.waitForFunction((pin) => document.getElementById('pinvalue').value === pin, info.pin);
    await fitsOn(page, 'People and codes at 320 with the PIN shown');
    await page.waitForFunction(() => document.getElementById('pinvalue').value === '', null, { timeout: 25000 });      // gone by itself
    await page.click('#copypin');
    await page.waitForFunction(() => /copied|copy it/.test(document.getElementById('msg').textContent));
    assert(/this device/.test(await page.textContent('#devicelist')), 'this device is marked in the list');
    const owners = (await get('/api/devices')).devices.filter((d) => d.role === 'full').length;
    await page.click('#logoutbtn');
    await page.waitForSelector('#devicescard #confirmrow');
    const askedOut = await page.textContent('#confirmrow');
    if (owners === 1) assert(/last device with everything allowed/.test(askedOut) && askedOut.includes('The PIN to pair again is ' + info.pin), 'the last owner device is told the PIN before it logs out: ' + askedOut);
    else assert(/need the PIN/.test(askedOut) && !askedOut.includes(info.pin), 'with another owner device paired the question is plain: ' + askedOut);
    await fitsOn(page, 'People and codes at 320 with the Log out question open');
    await page.click('#confirmno');
    await page.waitForSelector('#logoutbtn');
    await page.setViewportSize({ width: 390, height: 844 });
    assert((await get('/api/status')).device, 'Stay logs nothing out');
    await page.waitForSelector('#showpin');
    // Recovery (D81): the card with no set yet; a set made and shown once, in the form for paper, and gone from the
    // card after Done; the count; the stick switch on by default; all of it at 320 px. Then a fresh page (a found
    // phone) pairs as an owner with one code through "I have a recovery code", the same code fails a second time,
    // and the owner's card shows the notice with the device's name.
    await page.waitForSelector('#recoverycard #makerecovery');
    assert(/No recovery codes yet/.test(await page.textContent('#recoverycard')), 'no set on a new box');
    assert.strictEqual(await page.getAttribute('#recovery-usb', 'aria-checked'), 'true', 'the stick way is on by default');
    await page.click('#makerecovery');
    await page.waitForSelector('#recoverycodes');
    const codes = await page.$$eval('#recoverycodes li', (ls) => ls.map((l) => l.textContent));
    assert.strictEqual(codes.length, 8, 'eight codes');
    codes.forEach((c) => assert(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/.test(c), 'a code for paper: ' + c));
    await page.setViewportSize({ width: 320, height: 844 });
    await fitsOn(page, 'the recovery codes at 320');
    await page.click('#recoverydone');
    await page.waitForFunction(() => /8 of 8 codes left/.test(document.getElementById('recoverycard').textContent));
    await fitsOn(page, 'the Recovery card at 320');
    await page.setViewportSize({ width: 390, height: 844 });
    assert(!(await page.textContent('#recoverycard')).includes(codes[0]), 'the codes are gone from the card');
    assert(!JSON.stringify(await get('/api/recovery')).includes(codes[0].replace(/-/g, '')), 'and the box never gives them again');
    // a new set in the place of the old (a question first); the codes leave the screen by themselves when the page
    // is hidden for more than a moment (review of #122, L4). The new set is the one the found phone uses below.
    await page.click('#makerecovery');
    await page.waitForSelector('#recoverycard #confirmrow');
    await page.click('#confirmyes');
    await page.waitForSelector('#recoverycodes');
    assert(/not while this screen is shared or projected/.test(await page.textContent('#recoverycard')), 'the words about a shared screen');
    const codes2 = await page.$$eval('#recoverycodes li', (ls) => ls.map((l) => l.textContent));
    assert.strictEqual(codes2.length, 8, 'a new set of eight');
    assert(!codes2.includes(codes[0]), 'a new set, not the old one');
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => !document.getElementById('recoverycodes'), null, { timeout: 8000 });
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    assert(/8 of 8 codes left/.test(await page.textContent('#recoverycard')), 'the card is back to its count after the page was hidden');
    const lostCtx = await browser.newContext({ viewport: { width: 320, height: 844 } });
    const lost = await lostCtx.newPage();
    await lost.goto(base);
    await lost.waitForSelector('#recoverylink');
    assert(await lost.isHidden('#recoverycode'), 'the code field is folded until asked for');
    assert(/Locked out\?/.test(await lost.textContent('.screen')), 'the pairing screen has the Locked out help');
    await lost.click('#lockedout summary');
    assert(/nxlx-recover/.test(await lost.textContent('#lockedout')) && /factory reset/.test(await lost.textContent('#lockedout')), 'the help names the stick and the reset');
    await lost.click('#recoverylink');
    await lost.fill('#recoverycode', 'ABCD-EFGH-JKL0');
    await lost.click('#recoverybtn');
    await lost.waitForFunction(() => /never have 0, O, 1, I or L/.test(document.getElementById('msg').textContent));
    await lost.fill('#recoverycode', codes2[2].toLowerCase());
    assert.strictEqual(await lost.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'the pairing screen fits at 320 with the code and the help open');
    await lost.click('#recoverybtn');
    await lost.waitForSelector('#nowscreen');                   // an owner starts on Now
    const lostDev = (await lost.evaluate(() => fetch('/api/status').then((r) => r.json()))).device;
    assert.strictEqual(lostDev.role, 'full', 'a recovery code pairs an owner');
    assert.strictEqual((await lost.evaluate(() => fetch('/api/recovery').then((r) => r.json()))).codes.left, 7, 'one code is burnt');
    const againCtx = await browser.newContext({ viewport: { width: 320, height: 844 } });   // its own context: no cookie from the phone that just paired
    const again = await againCtx.newPage();
    await again.goto(base);
    await again.click('#recoverylink');
    await again.fill('#recoverycode', codes2[2]);
    await again.click('#recoverybtn');
    await again.waitForFunction(() => /wrong or was used/.test(document.getElementById('msg').textContent));
    await again.close();
    await againCtx.close();
    // J-129: an Owner's browser that is in another time zone than the node is offered the browser's zone in one tap. The
    // harness has no system helper (so no real zone to set), so the node's answers about its zone are given on their way.
    {
      const tzCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Regina' });
      const tzPage = await tzCtx.newPage();
      const tzNode = { zone: 'Asia/Tokyo', confirmed: false, can_set: true, zones: ['America/Regina', 'Asia/Tokyo', 'Europe/London'], now: 1790000000, offset_minutes: 540 };
      const tzPosts = [], pairs = [];
      await tzPage.route('**/api/timezone', async (route) => {
        const req = route.request();
        if (req.method() === 'POST') {
          const sent = req.postDataJSON();
          tzPosts.push(sent);
          if (sent.keep) tzNode.confirmed = true;                 // "the zone it is on is right": nothing else changes
          else Object.assign(tzNode, { zone: sent.zone, confirmed: true, offset_minutes: -360 });
        }
        await route.fulfill({ json: tzNode });
      });
      tzPage.on('request', (r) => { if (r.method() === 'POST' && /\/api\/pair$/.test(r.url())) pairs.push(r.postDataJSON()); });
      await tzPage.goto(base);
      await tzPage.waitForSelector('.pin');
      for (let i = 0; i < 4; i++) await tzPage.fill(`input[aria-label="PIN digit ${i + 1}"]`, info.pin[i]);
      await tzPage.click('#pairbtn');
      await tzPage.waitForSelector('#tzprompt');
      assert.strictEqual(pairs.length, 1);
      assert.strictEqual(pairs[0].tz, 'America/Regina', 'the pairing carries the browser\'s own zone');
      assert.strictEqual(await tzPage.textContent('#tzprompttext'), 'This node is on Asia/Tokyo, your device is on America/Regina. Use America/Regina?');
      assert.strictEqual(await tzPage.textContent('#tzuse'), 'Use America/Regina');
      assert.deepStrictEqual(tzPosts, [], 'nothing is changed until the Owner taps');
      await tzPage.click('#tzuse');
      await tzPage.waitForSelector('#tzprompt', { state: 'detached' });
      assert.deepStrictEqual(tzPosts, [{ zone: 'America/Regina' }], 'one tap sends the browser\'s zone and nothing else');
      await pollFor(tzPage, () => fetch('/api/timezone').then((r) => r.json()).then((d) => d.zone === 'America/Regina' && d.confirmed === true), 8000);
      // the same zones: no prompt after a reload; and "Not now" is remembered for this pair of zones
      await tzPage.reload();
      await tzPage.waitForSelector('#nowscreen');
      await pollFor(tzPage, () => fetch('/api/timezone').then((r) => r.json()).then((d) => d.zone === 'America/Regina'), 8000);
      assert.strictEqual(await tzPage.locator('#tzprompt').count(), 0, 'no prompt when the zones agree');
      Object.assign(tzNode, { zone: 'Europe/London', confirmed: false });
      await tzPage.reload();
      await tzPage.waitForSelector('#tzprompt');
      await Promise.all([tzPage.waitForResponse((r) => /\/api\/timezone$/.test(r.url()) && r.request().method() === 'POST'), tzPage.click('#tzskip')]);
      await tzPage.waitForSelector('#tzprompt', { state: 'detached' });
      await tzPage.reload();
      await tzPage.waitForSelector('#nowscreen');
      await pollFor(tzPage, () => fetch('/api/timezone').then((r) => r.json()).then((d) => d.zone === 'Europe/London'), 8000);
      assert.strictEqual(await tzPage.locator('#tzprompt').count(), 0, 'Not now is remembered');
      assert.deepStrictEqual(tzPosts, [{ zone: 'America/Regina' }, { keep: true }], 'Not now tells the node its zone is right and changes nothing else');
      assert.strictEqual(tzNode.zone, 'Europe/London');
      // the schedule card: the node's zone, the difference from this device, a warning, and the Owner's picker with this device's zone first
      Object.assign(tzNode, { zone: 'Asia/Tokyo', confirmed: false, offset_minutes: 540 });
      await tzPage.route('**/api/schedule', async (route) => {
        const res = await route.fetch(), d = await res.json();
        await route.fulfill({ response: res, json: Object.assign(d, { zone: tzNode.zone, timezone: 'JST', utc_offset_minutes: tzNode.offset_minutes }) });
      });
      await shell.sys(tzPage, 'Schedule');
      // the Scheduler is on already when earlier steps left it on (it is, in a full run), off on a new node: switch it on only if
      // it is off, and put it back as found
      await tzPage.waitForSelector('#sysswitch');
      const schedWasOff = (await tzPage.getAttribute('#sysswitch', 'aria-checked')) === 'false';
      if (schedWasOff) await tzPage.click('#sysswitchon');
      await tzPage.waitForSelector('#schedzone');
      assert.strictEqual(await tzPage.textContent('#schedzone'), 'Node time zone: Asia/Tokyo (JST)');
      await tzPage.waitForSelector('#schedzonewarn');
      assert(/^This node is on Asia\/Tokyo and this device is on America\/Regina: the node's time is 15 h ahead of this device\. Entries run at the node's time\.$/.test(await tzPage.textContent('#schedzonewarn')), await tzPage.textContent('#schedzonewarn'));
      await tzPage.waitForSelector('#schedzonesel');
      assert.deepStrictEqual(await tzPage.$$eval('#schedzonesel option', (os) => os.slice(0, 2).map((o) => o.textContent)), ['America/Regina (this device)', 'Asia/Tokyo'], 'this device\'s zone is first');
      assert.strictEqual(await tzPage.inputValue('#schedzonesel'), 'America/Regina', 'and chosen');
      await tzPage.click('#schedzoneset');
      await pollFor(tzPage, () => fetch('/api/timezone').then((r) => r.json()).then((d) => d.zone === 'America/Regina'), 8000);
      assert.deepStrictEqual(tzPosts, [{ zone: 'America/Regina' }, { keep: true }, { zone: 'America/Regina' }], 'the picker sends the chosen zone');
      if (schedWasOff) {                                          // the Scheduler is back as it was found
        await tzPage.click('#sysswitch');
        await tzPage.waitForSelector('#sysoff');
      }
      const tzId = (await tzPage.evaluate(() => fetch('/api/status').then((r) => r.json()))).device.id;
      await tzPage.close();
      await tzCtx.close();
      assert.strictEqual(await page.evaluate((id) => fetch('/api/devices/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ id }) }).then((r) => r.status), tzId), 200, 'the extra owner device is taken off again');
    }
    // over plain http while the owner-only switch is on, the code is not asked for at all (review of #122, M2): the
    // page learns it from hello (stubbed here: this box has no certificate) and offers the https address instead
    const httpsCtx = await browser.newContext({ viewport: { width: 320, height: 844 } });
    const onHttp = await httpsCtx.newPage();
    await onHttp.route('**/api/hello', (route) => route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ name: 'nxlx.mastercontrol', paired: false, board: 'x86', remote: false, owner_https_only: true, https: 'https://nxlx-mastercontrol.local/' }) }));
    await onHttp.goto(base);
    await onHttp.click('#recoverylink');
    await onHttp.waitForSelector('#recoveryhttps');
    assert.strictEqual(await onHttp.locator('#recoverycode').count(), 0, 'no code field over http while the switch is on');
    assert.strictEqual(await onHttp.getAttribute('#recoveryhttpslink', 'href'), 'https://nxlx-mastercontrol.local/', 'the link to the secure address');
    assert(/in the clear/.test(await onHttp.textContent('#recoveryhttps')), 'one sentence why');
    assert.strictEqual(await onHttp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'the https hint fits at 320');
    // the same after Log out (review of #122, second read): the pairing screen reached from inside the panel asks the
    // box afresh, so the field is withheld there too (hello stubbed on this context as above)
    const pins = await onHttp.$$('input.pin');
    for (let i = 0; i < 4; i++) await pins[i].fill(info.pin[i]);
    await onHttp.click('#pairbtn');
    await onHttp.waitForSelector('#nowscreen');
    await go(onHttp, 'setup/index');                                 // an owner logs out under People and codes (a guest's Log out is on About and power)
    await onHttp.click(rowOf('People and codes'));
    await onHttp.waitForSelector('#logoutbtn');
    await onHttp.click('#logoutbtn');
    await onHttp.waitForSelector('#devicescard #confirmrow');
    await onHttp.click('#confirmyes');
    await onHttp.waitForSelector('#pairbtn');
    await onHttp.click('#recoverylink');
    await onHttp.waitForSelector('#recoveryhttps');
    assert.strictEqual(await onHttp.locator('#recoverycode').count(), 0, 'no code field after Log out either');
    await onHttp.close();
    await httpsCtx.close();
    await lost.close();
    await lostCtx.close();
    await sysIndex();
    await sys('People and codes');
    await page.waitForFunction(() => /A recovery code was used by "My phone"/.test((document.getElementById('recoverycard') || {}).textContent || ''));
    assert(/7 of 8 codes left/.test(await page.textContent('#recoverycard')), 'the owner sees seven left');
    assert(/My phone.*came in with a recovery code/.test(await page.textContent('#devicelist')), 'the device list says which owner came by a code');
    assert.strictEqual(await page.locator('#recoveryfew').count(), 0, 'no nudge at seven left');
    // five more spent, each from its own cookie jar: two left, and the card says to make a new set (review of #122)
    for (let i = 3; i < 8; i++) {
      const jar = await browser.newContext();
      const r = await jar.request.post(base + '/api/pair', { data: { pin: codes2[i], name: 'spent ' + i }, headers: { 'X-MCTL-Request': '1' } });
      assert.strictEqual(r.status(), 200, 'code ' + i + ' pairs');
      await jar.close();
    }
    await sysIndex();
    await sys('People and codes');
    await page.waitForSelector('#recoveryfew');
    assert(/Only 2 codes left/.test(await page.textContent('#recoveryfew')), 'the nudge: ' + await page.textContent('#recoveryfew'));
    await fitsOn(page, 'the Recovery card with the nudge');
    // the stick switch: off applies on the box and says what remains; on again. Cancel: a question in place, then no set
    await page.click('#recovery-usb');
    await page.waitForFunction(() => /shows nothing now/.test(document.getElementById('msg').textContent));
    await page.waitForSelector('#recovery-usb[aria-checked="false"]');
    assert.strictEqual((await get('/api/recovery')).usb, false, 'the stick way is off on the box');
    await page.click('#recovery-usb');
    await page.waitForSelector('#recovery-usb[aria-checked="true"]');
    await page.click('#cancelrecovery');
    await page.waitForSelector('#recoverycard #confirmrow');
    await page.click('#confirmyes');
    await page.waitForFunction(() => /No recovery codes yet/.test(document.getElementById('recoverycard').textContent));
    assert.strictEqual((await get('/api/recovery')).codes, null, 'the set is gone from the box');
    await page.waitForSelector('#showpin');
    // A code from a controller (D61): off on a new box; a question in place before it goes on; the full access kind is
    // a second switch that is only there once the first is on; off applies at once and takes the second with it. The
    // card never holds a code: only a hold on a controller makes one, and this test has no controller on this page.
    await page.waitForSelector('#ctlcodecard #ctlcode-on');
    assert.strictEqual(await page.getAttribute('#ctlcode-on', 'aria-checked'), 'false', 'codes from a controller are off on a new box');
    assert.strictEqual(await page.locator('#ctlcode-owner, #ctlcodeshown, #ctlcodeend').count(), 0, 'no second switch and no code while it is off');
    await page.click('#ctlcode-on');
    await page.waitForSelector('#ctlcodecard #confirmrow');
    assert.strictEqual((await get('/api/access')).controller.enabled, false, 'nothing is switched on before the question is answered');
    await page.click('#confirmno');
    await page.waitForFunction(() => document.getElementById('ctlcode-on').getAttribute('aria-checked') === 'false' && !document.getElementById('confirmrow'));
    await page.click('#ctlcode-on');
    await page.click('#confirmyes');
    await page.waitForSelector('#ctlcode-owner');
    assert.deepStrictEqual(await get('/api/access').then((a) => [a.controller.enabled, a.controller.owner, a.controller.status.active]), [true, false, false], 'on, without the full access kind');
    await page.waitForSelector('#ctlcode-join');
    assert.strictEqual(await page.inputValue('#ctlcode-join'), 'view', 'a controller\'s join code pairs a guest unless the owner chooses an operator');
    assert(/No code has been shown from a controller/.test(await page.textContent('#ctlcodelast')), 'the card says nothing was shown yet');
    await page.click('#ctlcode-owner');
    await page.waitForSelector('#ctlcodecard #confirmrow');
    assert(/everything allowed/.test(await page.textContent('#confirmrow')), 'the question says what a full access code gives');
    await page.click('#confirmyes');
    await page.waitForFunction(() => { const s = document.getElementById('ctlcode-owner'); return s && s.getAttribute('aria-checked') === 'true'; });
    assert.strictEqual((await get('/api/access')).controller.owner, true, 'the full access kind is allowed');
    assert.strictEqual(await post('/api/access/controller', { kind: 'owner' }), 400, 'no request makes a code');
    assert.strictEqual(await post('/api/access/controller', { cancel: true }), 409, 'and there is none to end');
    assert(!/[0-9]{6}/.test(await page.textContent('#ctlcodecard')), 'no digits on the card');
    await page.click('#ctlcode-on');                                  // off: at once, no question
    await page.waitForFunction(() => !document.getElementById('ctlcode-owner') && document.getElementById('ctlcode-on').getAttribute('aria-checked') === 'false');
    assert.deepStrictEqual(await get('/api/access').then((a) => [a.controller.enabled, a.controller.owner]), [false, false], 'off takes the full access kind off with it');
    await page.click('#makelink');
    await page.waitForFunction(() => { const i = document.querySelector('input[aria-label="Link"]'); return i && !i.hidden && /#token=/.test(i.value); });
    const guestLink = await page.inputValue('input[aria-label="Link"]');
    await onPage('People and codes');
    await sys('Sound');
    await page.waitForSelector('#audioline, #audiomsg');
    await onPage('Sound');
    {
      // D154: the select offers the node's short list by plain names, never mpv's backends or raw ALSA names. This
      // machine's own answer first, then a Pi 4's (node-01's 19 entries come to three outputs; the list itself is
      // tests/test_sound_outputs.py's), at phone width.
      const real = await get('/api/audio');
      if (real.outputs) {
        const texts = await page.$$eval('#audiodev option', (os) => os.map((o) => [o.value, o.textContent]));
        assert.deepStrictEqual(texts.slice(1).map((t) => t[0]), real.outputs.map((o) => o.name), 'the select is the short list');
        assert(!texts.some((t) => ['alsa', 'jack', 'sdl', 'sndio'].includes(t[0])), 'no bare backend is offered: ' + JSON.stringify(texts));
      }
      const pi = { device: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', automatic_is: 'alsa/sysdefault:CARD=vc4hdmi0', automatic_note: '',
        devices: [{ name: 'auto', description: 'Autoselect device' }, { name: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', description: 'vc4-hdmi-0, MAI PCM i2s-hifi-0/Hardware device with all software conversions' }],
        outputs: [{ name: 'alsa/sysdefault:CARD=Headphones', label: 'Headphone jack' }, { name: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', label: 'HDMI 1, screen connected' },
          { name: 'alsa/sysdefault:CARD=vc4hdmi1', label: 'HDMI 2' }],
        device_label: 'HDMI 1, screen connected', automatic_label: 'HDMI 1, screen connected' };
      const piAudio = (body) => async (route) => (route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }) : route.fallback());
      const was = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      let handler = piAudio(pi);
      await page.route('**/api/audio', handler);
      try {
        await sys('Updates');
        await page.waitForSelector('#updateversion');
        await sys('Sound');
        await page.waitForSelector('#audiodev');
        const seen = await page.evaluate(() => ({ line: document.getElementById('audioline').textContent,
          options: Array.from(document.querySelectorAll('#audiodev option')).map((o) => o.textContent), value: document.getElementById('audiodev').value }));
        assert.deepStrictEqual(seen.options, ['Automatic: HDMI 1, screen connected', 'Headphone jack', 'HDMI 1, screen connected', 'HDMI 2'], 'a Pi 4 shows three outputs by name');
        assert.strictEqual(seen.value, 'alsa/plughw:CARD=vc4hdmi0,DEV=0', 'an output saved in another form is shown as chosen');
        assert.strictEqual(seen.line, 'Fixed to HDMI 1, screen connected.', 'the line names the output in words');
        await onPage('Sound');
        await page.unroute('**/api/audio', handler);
        handler = piAudio(Object.assign({}, pi, { device: 'auto' }));
        await page.route('**/api/audio', handler);
        await sys('Updates');
        await page.waitForSelector('#updateversion');
        await sys('Sound');
        await page.waitForSelector('#audiodev');
        assert.strictEqual(await page.textContent('#audioline'), 'Automatic: HDMI 1, screen connected. This is the HDMI sound of the screen, when the node can tell which it is.', 'Automatic in words');
        assert.strictEqual(await page.inputValue('#audiodev'), 'auto');
        await sysIndex();                               // the Sound row of the Setup index says it in words too
        await page.waitForSelector(`${rowOf('Sound')} .navstate:text-is("Automatic: HDMI 1, screen connected")`, { timeout: 8000 });
        // a saved output the player no longer lists: the line says what really plays (ensure_audio's Automatic pick)
        await page.unroute('**/api/audio', handler);
        handler = piAudio(Object.assign({}, pi, { device: 'alsa/plughw:CARD=Device,DEV=0', device_label: 'Device, not found now',
          outputs: pi.outputs.concat([{ name: 'alsa/plughw:CARD=Device,DEV=0', label: 'Device, not found now' }]) }));
        await page.route('**/api/audio', handler);
        await sys('Sound');
        await page.waitForSelector('#audiodev');
        assert.strictEqual(await page.textContent('#audioline'), 'Fixed to Device, not found now; playing on Automatic: HDMI 1, screen connected.', 'a gone output says what plays');
        assert.strictEqual(await page.inputValue('#audiodev'), 'alsa/plughw:CARD=Device,DEV=0', 'and stays chosen');
        // an older node (no `outputs`): the whole list by description, and a fixed output still shown as chosen
        await page.unroute('**/api/audio', handler);
        handler = piAudio({ device: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', automatic_is: 'auto', automatic_note: '', devices: pi.devices });
        await page.route('**/api/audio', handler);
        await sys('Updates');
        await page.waitForSelector('#updateversion');
        await sys('Sound');
        await page.waitForSelector('#audiodev');
        assert.strictEqual(await page.inputValue('#audiodev'), 'alsa/plughw:CARD=vc4hdmi0,DEV=0', 'an older node: the fixed output is chosen');
        assert(/^Fixed to vc4-hdmi-0, MAI PCM/.test(await page.textContent('#audioline')), 'an older node: the line names it');
      } finally {
        await page.unroute('**/api/audio', handler);
        await page.setViewportSize(was);
      }
      await sys('Sound');
      await page.waitForSelector('#audioline, #audiomsg');
    }
    await sys('Updates');
    await page.waitForSelector('#updateversion');
    await onPage('Updates');
    {
      // J-174: the card with the read-only root off and on. The real answer is used with only read_only_root set, so the
      // result does not depend on whether the machine running this test has an overlay root (a container's root is one).
      const statusAs = (readOnly, keptView) => async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const real = await (await route.fetch()).json();
        const text = 'The system disk is read-only (power-loss protection is on), so an update would be lost at the next restart.';
        return route.fulfill({ status: 200, contentType: 'application/json',
          // One bundle on a stick, so at least one Install button exists: with an empty list the "every button" check below passes for nothing.
          body: JSON.stringify(Object.assign({}, real, { read_only_root: readOnly, read_only_message: readOnly ? text : '',
            usb: [{ version: '9.9.9', drive: 'TESTSTICK', signed: true }], inbox: [] }, keptView ? { kept: keptView } : {})) });
      };
      const ask = async (readOnly, until, keptView) => {
        const handler = statusAs(readOnly, keptView);
        await page.route('**/api/system/update', handler);
        try {
          await sys('Sound');
          await page.waitForSelector('#audioline, #audiomsg');
          await sys('Updates');
          await pollFor(page, until, 8000, keptView ? keptView.state : undefined);
          return await page.evaluate(() => ({
            upload: document.getElementById('updateupload') && document.getElementById('updateupload').disabled,
            warn: document.getElementById('updatereadonly') && document.getElementById('updatereadonly').textContent,
            kept: document.getElementById('updatekept') && [document.getElementById('updatekept').className, document.getElementById('updatekept').textContent],
            installs: Array.from(document.querySelectorAll('.update-entry button')).map((b) => b.disabled) }));
        } finally {
          await page.unroute('**/api/system/update', handler);
        }
      };
      const normal = await ask(false, () => !!document.getElementById('updateupload'));
      assert.deepStrictEqual([normal.upload, normal.warn], [false, null], 'a normal node: Upload an update is enabled, no read-only warning');
      assert(normal.installs.length >= 1 && normal.installs.every((d) => d === false), 'a normal node: the Install button is enabled');
      const locked = await ask(true, () => !!document.getElementById('updatereadonly'));
      assert.match(locked.warn, /read-only .*lost at the next restart/, 'the read-only sentence is shown');
      assert.strictEqual(locked.upload, true, 'Upload an update is disabled while the root is read-only');
      assert(locked.installs.length >= 1, 'the answer lists a bundle, so there is an Install button to check');
      assert(locked.installs.every((d) => d === true), 'every Install button is disabled while the root is read-only');
      // J-050 part 2: the line about the kept settings disk, from what this start reported (the test machine has none set up)
      assert(normal.kept && /none is set up/.test(normal.kept[1]) && !/warn/.test(normal.kept[0]), 'no kept disk and a writable root: a calm line: ' + normal.kept);
      assert(locked.kept && /none is set up.*lost at the next restart/.test(locked.kept[1]) && /warn/.test(locked.kept[0]), 'no kept disk and a read-only root: a warning: ' + locked.kept);
      const keptAs = (view) => ask(true, (want) => { const k = document.getElementById('updatekept'); return !!k && k.getAttribute('data-state') === want; }, view);
      const inUse = await keptAs({ state: 'active', message: '', folders: { state: 'bound', wifi: 'bound' } });
      assert(/in use\. The PIN, scenes.*also with the read-only disk on/.test(inUse.kept[1]) && !/warn/.test(inUse.kept[0]), 'a kept disk in use: ' + inUse.kept);
      const half = await keptAs({ state: 'partial', message: '', folders: { state: 'bound', wifi: 'left as it is: busy', netd: 'not on this node' } });
      assert(/not for Wi-Fi: what changes there is lost/.test(half.kept[1]) && /warn/.test(half.kept[0]), 'a folder left on the system disk is named: ' + half.kept);
      const gone = await keptAs({ state: 'missing', message: 'the kept disk (UUID x) is not there. Pair again with the PIN.', folders: {} });
      assert(/not found at this start\. the kept disk \(UUID x\) is not there/.test(gone.kept[1]) && /warn/.test(gone.kept[0]), 'a missing kept disk says the boot message: ' + gone.kept);
      await sys('Sound');
      await page.waitForSelector('#audioline, #audiomsg');
      await sys('Updates');
      await page.waitForSelector('#updateversion');
    }
    await sys('About and power');
    await page.waitForFunction(() => !/Loading/.test(document.getElementById('boxbody').textContent));
    await onPage('About and power');
    await sysIndex();
    await fitsCard('.card', 'System index, modules on');
    if (shots) await page.screenshot({ path: path.join(shots, '4-system.png'), fullPage: true });

    // Box care: export the settings (no access data in the file), change something, import the file back; a file
    // with a repeated key is refused; diagnostics downloads; factory reset wants a choice and can be cancelled
    // (a real reset would unpair this test's own device, so it is covered by tests/test_boxcare.py)
    // Secure connection (D79): HTTP only at first, the request made from the page, the device card in the words of
    // the device being held, all of it at 320 px; and the platform text for injected user agents.
    await sys('Secure connection');
    await page.waitForSelector('#httpsline');
    assert(/HTTP only/.test(await page.textContent('#httpsline')), 'a new box is HTTP only: ' + await page.textContent('#httpsline'));
    assert(/over http:\/\//.test(await page.textContent('#httpsyouare')), 'the page says what it is read over');
    assert.strictEqual(await page.getAttribute('#httpsowneronly', 'disabled'), '', 'the owner-only switch cannot be flipped from http://');
    await page.setViewportSize({ width: 320, height: 844 });
    await fitsOn(page, 'Secure connection at 320');
    await page.click('#httpsrequest');
    await page.waitForSelector('#httpsdownload', { timeout: 20000 });
    assert(/Request made for/.test(await page.textContent('#msg')), 'the request was made (the page is redrawn from a fresh answer, so the word is in the message line): ' + await page.textContent('#msg'));
    await fitsOn(page, 'Secure connection at 320 with the request made');
    await page.click('#httpsprobe');
    await page.waitForFunction(() => /^(Yes|No)/.test(document.getElementById('httpstrust').textContent), null, { timeout: 15000 });
    // With no certificate the page answers by itself and makes no fetch: a fetch of https://<host> from this http
    // page would be refused by the page's policy, which names that origin only once a certificate is in use (page_csp),
    // and the CSP check at the end of this test would fail. That is the check that found this (2026-10-10).
    assert(/^No\. The node has no certificate/.test(await page.textContent('#httpstrust')), 'with no certificate the trust check says no, without asking: ' + await page.textContent('#httpstrust'));
    await page.setViewportSize({ width: 390, height: 844 });
    const platforms = await page.evaluate(() => [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0',
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0'].map((ua) => window.mctlHttpsPlatform(ua)));
    assert.deepStrictEqual(platforms.map((p) => p.name), ['iPhone', 'Android', 'Mac', 'Windows', 'Chromebook', 'Linux'], 'each device is told apart by its user agent');
    assert(platforms[0].steps.join(' ').includes('Certificate Trust Settings'), 'the iPhone is told about the second step in Settings');
    assert(platforms[1].steps.join(' ').includes('CA certificate'), 'Android is told where the CA certificate goes');
    assert(platforms[2].steps.join(' ').includes('Always Trust'), 'the Mac is told about Always Trust');
    assert(platforms[3].steps.join(' ').includes('Trusted Root Certification Authorities'), 'Windows is told the store');

    await sys('Backup and reset');
    await page.waitForSelector('#settingscard #exportbtn');
    assert.deepStrictEqual(await page.$$eval('#sysbody > *', (els) => els.map((e) => e.id)), ['settingscard', 'diagcard', 'dangerhead', 'resetcard'], 'reset is last, under Danger');
    const [exported] = await Promise.all([page.waitForEvent('download'), page.click('#exportbtn')]);
    assert(/^nxlx-settings-.+\.json$/.test(exported.suggestedFilename()), 'export file name: ' + exported.suggestedFilename());
    const exportedText = require('fs').readFileSync(await exported.path(), 'utf8');
    const exportedFile = JSON.parse(exportedText);
    assert.strictEqual(exportedFile.passwords_included, false, 'no passwords unless ticked');
    for (const k of ['auth', 'devices', 'support', 'support_log']) assert(!(k in exportedFile.settings), k + ' must not be exported');
    assert(!/token|pin_hash|a2tra2tr/.test(exportedText), 'no access data or support key in the export');
    const otherDuration = exportedFile.settings.mix.duration === 3 ? 4 : 3;
    assert.strictEqual(await post('/api/mix', { transition: exportedFile.settings.mix.transition, duration: otherDuration }), 200);
    await page.setInputFiles('#importpick', { name: 'my-settings.json', mimeType: 'application/json', buffer: Buffer.from(exportedText) });
    await page.waitForSelector('#confirmrow:has-text("Replace this node\'s settings with my-settings.json?")');
    await page.click('#confirmyes');
    await page.waitForFunction(() => /Settings imported/.test(document.getElementById('msg').textContent));
    await page.waitForFunction(() => /no passwords/.test(document.getElementById('importresult').textContent));
    const mixNow = await page.evaluate(() => fetch('/api/status').then((r) => r.json()).then((j) => j.mix.duration));
    assert.strictEqual(mixNow, exportedFile.settings.mix.duration, 'the import put the exported value back');
    assert.strictEqual(await page.evaluate(() => fetch('/api/status').then((r) => r.status)), 200, 'still paired after an import');
    await page.waitForSelector('#importbtn');
    await page.setInputFiles('#importpick', { name: 'twice.json', mimeType: 'application/json', buffer: Buffer.from(exportedText.replace('{', '{"format": "x", ')) });
    await page.click('#confirmyes');
    await page.waitForFunction(() => /appears twice/.test(document.getElementById('msg').textContent));
    const [diag] = await Promise.all([page.waitForEvent('download'), page.click('#diagbtn')]);
    assert(/^nxlx-diagnostics-.+\.json$/.test(diag.suggestedFilename()), 'diagnostics file name');
    const diagText = require('fs').readFileSync(await diag.path(), 'utf8');
    const diagFile = JSON.parse(diagText);
    assert(diagFile.version && diagFile.health && diagFile.settings && diagFile.log, 'diagnostics has its parts');
    assert(!/token_hash|pin_hash|pin_salt|server_key|a2tra2tr/.test(diagText) && !diagText.includes(info.pin + ' ('), 'no secret in the diagnostics file');
    await page.waitForFunction(() => /^Log: /.test(document.getElementById('diagnote').textContent));
    let resets = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/system/factory-reset')) resets++; });
    await page.click('#resetbtn');
    await page.waitForFunction(() => /Choose what happens to the clips/.test(document.getElementById('msg').textContent));
    await page.selectOption('#resetmedia', 'keep');
    await page.click('#resetbtn');
    await page.waitForSelector('#confirmrow');
    const asked = await page.textContent('#confirmrow > span');
    await page.click('#confirmno');
    await page.waitForSelector('#resetbtn');
    assert.strictEqual(await page.inputValue('#resetmedia'), 'keep');
    assert(/every device is unpaired/.test(asked) && /The clips stay/.test(asked), 'the reset question says what it does: ' + asked);
    assert.strictEqual(resets, 0, 'a cancelled reset sends nothing');
    await fitsCard('#settingscard, #diagcard, #resetcard', 'Box care');
    await onPage('Backup and reset');

    // Guest (view only) via the link in a fresh context
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const guest = await guestCtx.newPage();
    guest.on('console', (m) => { if (['error'].includes(m.type()) && !expected.test(m.text())) problems.push('guest: ' + m.text()); });
    await guest.goto(guestLink.replace(/^https?:\/\/[^/]+/, base));
    await guest.waitForSelector('.pads');
    // Guest controls (D80): open unless locked. A card of the guest's own (at the top of Play > Pads on a box without the
    // Room, of Room > Scenes with it), and in the strip the four controls the box takes from a guest; the owner locks
    // and the guest reads one plain line, with every control of the strip disabled
    const stripOf = () => guest.$$eval('#wstp button[id], #wstp input', (els) => els.filter((e) => !e.disabled).map((e) => e.id).sort());
    await guest.waitForSelector('#padsscreen > #guestcard #guesthint');
    assert.strictEqual(await guest.locator('#guestcard button:disabled').count(), 0, 'nothing disabled among the guest controls');
    assert.strictEqual(await guest.locator('#gstop, #gblack, #gprev, #gnext').count(), 0, 'Stop, Blackout, Previous and Next are the strip\'s: no second copy in the guest\'s card');
    assert.deepStrictEqual((await stripOf()).filter((id) => id !== 'prev' && id !== 'next'), ['black', 'stop', 'wsmore'], 'a guest with guest controls open has Stop and Blackout in the strip (Previous and Next with a playlist), and nothing else');
    {     // a guest's Blackout is taken by the box, on and off again (Stop is not pressed here: it would end what the next steps look at)
      assert(!(await guest.isDisabled('#stop')), 'a guest can press Stop');
      const dark = guest.waitForResponse((r) => r.url().endsWith('/api/blackout') && r.request().method() === 'POST');
      await guest.click('#black');
      assert.strictEqual((await dark).status(), 200, 'a guest\'s Blackout');
      await guest.waitForSelector('#black:text-is("Show")', { timeout: 20000 });
      await guest.waitForTimeout(2100);
      const light = guest.waitForResponse((r) => r.url().endsWith('/api/blackout') && r.request().method() === 'POST');
      await guest.click('#black');
      assert.strictEqual((await light).status(), 200, 'a guest takes the blackout off again');
      await guest.waitForSelector('#black:text-is("Blackout")', { timeout: 20000 });
    }
    assert.strictEqual(await post('/api/guests', { locked: true }), 200);
    await guest.waitForSelector('#guestlocked:has-text("The room is locked for a show: you can watch")', { timeout: 20000 });
    assert.strictEqual(await guest.locator('#guestcard').count(), 0, 'no guest controls while they are locked');
    assert.deepStrictEqual(await stripOf(), ['wsmore'], 'locked: a guest can press nothing in the strip but More');
    assert(await guest.isDisabled('#black'), 'a guest who only watches cannot blackout');
    assert(await guest.isDisabled('#stop'), 'a guest who only watches cannot stop');
    assert.strictEqual(await post('/api/guests', { locked: false }), 200);
    await guest.waitForSelector('#guestcard #guesthint', { timeout: 20000 });
    assert(!(await guest.isDisabled('#stop')) && !(await guest.isDisabled('#black')), 'open again: Stop and Blackout are back');
    assert(await guest.isDisabled('#freeze') && await guest.isDisabled('#fade') && await guest.isDisabled('#seek'), 'a guest never has Freeze, the fades or the place in the clip');
    assert(!(await guest.isVisible('text=Edit pads')), 'view-only guest cannot edit pads');
    assert.strictEqual(await guest.evaluate(() => location.hash), '', 'token removed from the URL');
    // A guest's Setup has only what a guest can use: no disabled lists
    await go(guest, 'setup/index');
    await guest.waitForSelector('#sysindex');
    assert.deepStrictEqual(await guest.$$eval('.navname', (ns) => ns.map((x) => x.textContent)), ['Health', 'Save as an app', 'About and power'], 'the rows a guest sees');
    assert.strictEqual(await guest.locator('#notbuilt').count(), 0, 'a guest gets no list of modules');
    await guest.click('.navrow:has-text("About and power")');
    await guest.waitForSelector('#boxcard');
    assert.strictEqual(await guest.locator('#syspage button:disabled').count(), 0, 'nothing disabled on a guest page');
    // A guest's two pages, on a phone and on a laptop: they fit, there is no power action, and the one button asks first
    for (const width of [390, 1366]) {
      await guest.setViewportSize({ width, height: 844 });
      await guest.waitForSelector('#boxcard .kvv');
      await fitsOn(guest, "a guest's About and power page at " + width);
      await back(guest);
      await guest.click('.navrow:has-text("Health")');
      await guest.waitForSelector('#healthpower');
      await fitsOn(guest, "a guest's Health page at " + width);
      assert.strictEqual(await guest.locator('#healthshowaddr, #sysswitch').count(), 0, 'nothing to press on a guest\'s Health page');
      await back(guest);
      await guest.click('.navrow:has-text("About and power")');
    }
    await guest.setViewportSize({ width: 390, height: 844 });
    await guest.waitForSelector('#boxcard .kvv');
    assert.strictEqual(await guest.locator('#powercard, #sysswitch, #setclock, #rebootbtn, #poweroffbtn, #restartplayer').count(), 0, 'a guest gets no power action');
    assert(!/Vitals/.test(await guest.textContent('#sysbody')), 'no second card repeating the board and the player');
    await guest.click('#forgetdevice');
    await guest.waitForSelector('#confirmrow:has-text("Log out on this phone? The node forgets it. You will need a code, a link or the PIN to get back in.")');
    await guest.click('#confirmno');
    await guest.waitForSelector('#forgetdevice');

    // Scan-to-join: the owner makes a guest code; a phone opens the QR code's link and joins with one tap as view only
    await sys('People and codes');
    await page.waitForSelector('#newguest');
    assert.deepStrictEqual(await page.$$eval('#joinminutes option', (os) => os.map((o) => o.textContent)), ['15 minutes', '1 hour', '2 hours'], 'how long a new code works');
    assert.strictEqual(await page.inputValue('#joinminutes'), '60', 'one hour unless chosen otherwise');
    await page.selectOption('#joinminutes', '15');
    const [codeReq] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/api/access/code')), page.click('#newguest')]);
    assert.strictEqual(JSON.parse(codeReq.postData()).minutes, 15, 'the chosen time is what is sent');
    await page.waitForSelector('.join-code[data-role="view"]');
    assert(/Works for 1[45]:[0-9]{2} more/.test(await page.textContent('.join-code[data-role="view"]')), 'the code says how long it works: ' + await page.textContent('.join-code[data-role="view"]'));
    await page.selectOption('#joinminutes', '60');
    const joinCode = await page.evaluate(() => document.querySelector('.join-code[data-role="view"] .big-code').textContent);
    assert(/^[0-9]{6}$/.test(joinCode), 'a 6 digit guest code: ' + joinCode);
    await page.waitForFunction(() => { const i = document.querySelector('.join-code[data-role="view"] img.qr'); return i && i.complete && i.naturalWidth > 0; });
    await page.click('#showaccess');
    await page.waitForFunction(() => /On the room screen now: the Guest \(can watch\) code/.test(document.getElementById('accessscreenline').textContent));
    await page.click('#hideaccess');
    await page.waitForFunction(() => /Nothing on the room screen/.test(document.getElementById('accessscreenline').textContent));
    const scanCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const scanner = await scanCtx.newPage();
    scanner.on('console', (m) => { if (['error'].includes(m.type()) && !expected.test(m.text())) problems.push('scanner: ' + m.text()); });
    await scanner.goto(base + '/#code=' + joinCode);
    await scanner.waitForSelector('#scannednote');
    assert.strictEqual(await scanner.evaluate(() => location.hash), '', 'the code is removed from the address bar');
    assert.strictEqual(await scanner.inputValue('#joincode'), joinCode, 'the scanned code is filled in');
    await scanner.click('#joinbtn');
    await scanner.waitForSelector('.pads');
    // a guest code gives a guest's access (D80): his own card, Stop and Blackout while guest controls are open, and
    // nothing of the Operator's
    await scanner.waitForSelector('#guestcard #guesthint');
    assert(await scanner.isDisabled('#freeze') && await scanner.isDisabled('#fade') && await scanner.isDisabled('#seek'), 'a guest code gives a guest\'s access: no Freeze, no fade, no place in the clip');
    assert(!(await scanner.isDisabled('#black')) && !(await scanner.isVisible('text=Edit pads')), 'a guest has Blackout while guest controls are open, and never Edit pads');
    await scanCtx.close();

    // Shaders and Vibes: one page holds everything about shaders. Switch the module on there, start the rotation with
    // the big button on Pads, open the page from the link next to it, choose one shader by hand (which ends the
    // rotation), move a slider, change the settings, add and remove a file. The harness player draws nothing
    // (--vo=null), so this checks the panel and the API, not the picture; that is tests/test_shaders_gpu.py.
    const BUNDLED_SHADERS = 39;         // the files in mctl/shaders.d (named one by one in tests/test_shaders.py)
    await go(page, 'play/pads');
    await page.waitForSelector('.pads');
    assert.strictEqual(await page.locator('#vibes').count(), 0, 'no Vibes button while the module is off');
    assert.strictEqual(await page.locator('#shaderslink').count(), 0, 'and no Shaders link');
    await sys('Shaders and Vibes');
    assert.strictEqual(await page.locator('#shaderpage').count(), 0, 'the module off shows only the description and the big button');
    assert.strictEqual(await page.textContent('#sysback'), 'Back to Setup', 'opened from the Setup index, the page goes back to it');
    await switchOn('Shaders and Vibes');
    assert(await moduleIsOn('shaders'), 'the shaders module is on');
    await page.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"]');
    assert.strictEqual(await page.locator('#shadercard [data-shader^="nxlx-"]').count(), BUNDLED_SHADERS, 'the project\'s own shaders are listed');
    // and the third-party pack (Vidvox ISF-Files): every one the API lists, and none of them in the Vibes rotation
    const packed = (await get('/api/shaders')).shaders.filter((s) => s.pack === 'isf-files');
    assert(packed.length === 7 && packed.every((s) => s.source === 'bundled' && !s.vibes && !s.error), 'the ISF-Files pack is listed, out of Vibes');
    assert.strictEqual(await page.locator('#shadercard [data-shader]').count(), BUNDLED_SHADERS + packed.length, 'the pack is listed with the project\'s own');
    // somebody else's work says so on its row: the pack and the author's own credit; the project's own rows do not
    assert.strictEqual(await page.locator('#shadercard [data-pack="isf-files"]').count(), packed.length, 'each pack row is marked with its pack');
    assert.strictEqual(await page.textContent('#shadercard [data-shader="isf-simplex-noise.fs"] .shadercredit'),
      'From the isf-files pack. Credit: by VIDVOX (simplex by Ashima Arts / Stefan Gustavson)', 'a pack shader shows its pack and credit');
    assert.strictEqual(await page.locator('#shadercard [data-pack="isf-files"] .shadercredit').count(), packed.length, 'every pack row has the line');
    assert.strictEqual(await page.locator('#shadercard [data-pack="nxlx"] .shadercredit').count(), 0, 'the project\'s own rows carry no credit line');
    assert.deepStrictEqual(await page.$$eval('#shaderpage .card', (cs) => cs.map((x) => x.id)), ['shadernow', 'shadercard', 'vibessettings', 'shaderremote'],
      'the page, top to bottom: now, the library, Vibes settings, other ways to control it (no sliders while nothing plays)');
    assert.strictEqual(await page.textContent('#shaderplaying'), 'No shader on screen');
    assert(/\bnoshader\b/.test(await page.getAttribute('#shaderplaying', 'class')), 'with nothing playing the line is plain type, not a shader name');
    assert.strictEqual(await page.textContent('#vibesbtn'), 'Start Vibes');
    assert(/Light work/.test(await page.textContent('#shadercard [data-shader="nxlx-silk.fs"]')), 'a shader says how much work it is');
    await onPage('Shaders and Vibes');
    // The module goes off under the open page. The box is "off" from the first moment of the switch's request, and
    // it still answers GET /api/shaders then (200), with no shader and no set; the page asks that every few seconds.
    // It drew the answer and read the time of a set that was not there: "Cannot read properties of null (reading
    // 'dwell')", seen once in CI when the question's answer overtook the switch's. Both orders are forced here: the
    // switch's own answer is held back until the page has asked again, and then the module is switched off from
    // elsewhere. Either way the page must follow the box (the Off page with its one button), with no page error.
    {
      const followsOrBreaks = async (what) => {
        let hear;
        const broke = new Promise((res) => { hear = (e) => res(e.message); page.on('pageerror', hear); });
        const how = await Promise.race([page.waitForSelector('#sysoff', { timeout: 15000 }).then(() => ''), broke]);
        page.off('pageerror', hear);
        assert.strictEqual(how, '', what + ': the Shaders page drew an answer that had no set: ' + how);
        assert.strictEqual(await page.getAttribute('#sysswitch', 'aria-checked'), 'false', what + ': the switch says Off');
        assert.strictEqual(await page.locator('#shaderpage').count(), 0, what + ': none of the cards is left to tap');
        assert.strictEqual(await page.textContent('#syspage .syshead :is(h1, h2)'), 'Shaders and Vibes', what + ': still on its page');
      };
      const backOn = async () => {
        await page.click('#sysswitchon');
        await page.waitForSelector('#vibessettings');
        assert(await moduleIsOn('shaders'), 'the shaders module is on again');
      };
      let letGo;
      const held = new Promise((res) => { letGo = res; });
      await page.route('**/api/modules/shaders', async (route) => {
        const answer = await route.fetch();           // the box has switched it off; the panel does not know yet
        await held;
        await route.fulfill({ response: answer });
      });
      try {
        await page.click('#sysswitch');               // nothing plays, so it asks nothing first
        await followsOrBreaks('the answer to the switch held back');
        assert.strictEqual(await moduleIsOn('shaders'), false, 'the box had switched it off');
      } finally {
        letGo();
      }
      await page.waitForFunction(() => /Switched off/.test(document.getElementById('msg').textContent));
      await page.unroute('**/api/modules/shaders');
      await page.waitForSelector('#sysoff');
      await backOn();
      assert.strictEqual(await post('/api/modules/shaders', { enabled: false }), 200);      // as another device would
      await followsOrBreaks('switched off from elsewhere');
      await backOn();
      await page.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"]');
      assert.strictEqual(await page.textContent('#vibesbtn'), 'Start Vibes');
    }
    // Shape (what Mix held) has no shaders card
    await go(page, 'shape/picture');
    await page.waitForSelector('#mo');
    assert.strictEqual(await page.locator('#shadercard, #shaderpage').count(), 0, 'no shaders card on Shape');
    // Pads: one large Vibes button, with its state in words, and the Shaders link next to it
    await go(page, 'play/pads');
    await page.waitForSelector('#vibes');
    const big = await page.evaluate(() => { const r = document.getElementById('vibes').getBoundingClientRect(); return { h: r.height, w: r.width, vw: window.innerWidth }; });
    assert(big.h >= 56 && big.w >= big.vw - 34, 'the Vibes button is big and as wide as the phone screen allows: ' + JSON.stringify(big));
    assert.strictEqual(await page.textContent('#vibeswords'), 'Start Vibes');
    assert(!(await page.isVisible('#vibesskip')) && !(await page.isVisible('#liveprev')), 'no Previous and Next while no shader is on');
    await page.waitForSelector('#liveset:visible', { timeout: 20000 });
    assert.deepStrictEqual(await page.$$eval('#liveset option', (os) => os.map((o) => o.textContent)), ['Set: Ambient', 'Set: Show'], 'a new box has two sets, and Pads has the simple chooser beside the Vibes button');
    await fitsPhone('Pads with the Vibes button');
    await page.click('#vibes');
    await page.waitForFunction(() => /^Vibes: [A-Z]/.test((document.getElementById('np') || {}).textContent), null, { timeout: 15000 });
    await page.waitForFunction(() => /^Vibes is playing: [A-Z]/.test((document.getElementById('vibeswords') || {}).textContent));
    assert.strictEqual(await page.getAttribute('#vibes', 'aria-pressed'), 'true');
    assert.strictEqual(await page.textContent('#vibessub'), 'Tap to stop');
    // Starting, stopping, skipping and what is playing are together on Live
    await page.waitForSelector('#vibesskip:visible');
    assert((await page.evaluate(() => document.getElementById('vibesskip').getBoundingClientRect().height)) >= 44, 'Next one on Live is easy to hit');
    const skipped = page.waitForResponse((r) => r.url().endsWith('/api/shaders/step') && r.request().postData() === '{"dir":1}');
    await page.click('#vibesskip');
    assert.strictEqual((await skipped).status(), 200, 'Next on Pads goes to the next shader');
    assert(await page.isVisible('#liveprev'), 'and Previous is beside it');
    await fitsPhone('Pads while Vibes is playing');
    if (shots) await page.screenshot({ path: path.join(shots, '8-live-vibes.png') });
    // The Shaders tab above the pads leads to the same page (Play > Shaders): another tab of Play, so there is no
    // Back, and the Pads tab leads back. The link that stood beside the Vibes button is not shown: it did what the tab does.
    assert.strictEqual(await page.isVisible('#shaderslink'), false, 'no link to the Shaders screen beside the Vibes button');
    await go(page, 'play/shaders');
    await page.waitForSelector('#syspage .syshead :is(h1, h2):text-is("Shaders and Vibes")');
    await page.waitForFunction(() => /Vibes is playing/.test((document.getElementById('shaderline') || {}).textContent));
    assert.strictEqual(await page.textContent('#vibesbtn'), 'Stop Vibes');
    assert.strictEqual(await page.textContent('#shadernext'), 'Next');
    assert.strictEqual(await at(page), 'play/shaders', 'the Shaders link opens Play > Shaders');
    assert.strictEqual(await page.locator('#sysback').count(), 0, 'a tab of the same area has no Back');
    if (shots) await page.screenshot({ path: path.join(shots, '9-shaders.png'), fullPage: true });
    // A guest sees what is playing, and nothing to press
    await go(guest, 'play/pads');
    await guest.waitForSelector('#vibes');
    assert(!(await guest.isDisabled('#vibes')), 'a guest starts and stops Vibes with the big button while guest controls are open (D80)');
    assert.strictEqual(await guest.locator('#gvibes, #gvibesstop, #gclip, #gplay').count(), 0, 'and has no second copy of it, or of the Library\'s Play, in his card');
    await go(guest, 'play/shaders');
    await guest.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"]');
    assert(/Vibes is playing/.test(await guest.textContent('#shaderline')), 'a guest sees that Vibes is playing');
    assert.strictEqual(await guest.locator('#shaderpage button, #shaderpage input[type=range], #vibesdwell, #shaderheight, #sysswitch').count(), 0, 'a guest gets nothing to press on the Shaders page (only the filter of the list)');
    // Log out (D77), from the guest's own page (Setup > About and power): the box forgets the device, the cookie is
    // gone (a reload stays on the pairing screen) and the owner's list is one shorter.
    const devicesBefore = (await get('/api/devices')).devices.length;
    await go(guest, 'setup/about');
    await guest.waitForSelector('#forgetdevice');
    await guest.click('#forgetdevice');
    await guest.waitForSelector('#confirmrow');
    await guest.click('#confirmyes');
    await guest.waitForSelector('#pairbtn');
    await guest.reload();
    await guest.waitForSelector('#pairbtn');
    assert.strictEqual(await guest.evaluate(() => fetch('/api/status').then((r) => r.status)), 401, 'the guest\'s cookie is gone after Log out');
    assert.strictEqual((await get('/api/devices')).devices.length, devicesBefore - 1, 'the guest\'s device is gone from the owner\'s list');
    await go(page, 'play/pads');
    await page.waitForSelector('.pads:visible');
    assert.strictEqual(await at(page), 'play/pads', 'the Pads tab leads back from the Shaders screen');
    // Switching the module off while Vibes is on the screen asks first, in place; "no" puts the switch back and changes nothing
    await sysIndex();
    await chip('Shaders and Vibes', 'Active');
    await page.waitForSelector(`${rowOf('Shaders and Vibes')} .navstate:has-text("Vibes is playing")`);
    await sys('Shaders and Vibes');
    await page.click('#sysswitch');
    await page.waitForSelector('#confirmrow:has-text("Vibes is on the screen. Switching off stops it now.")');
    assert(!(await page.isVisible('#sysswitch')), 'the question takes the place of the switch');
    await fitsPhone('Shaders page, asking');
    await page.click('#confirmno');
    await page.waitForSelector('#sysswitch[aria-checked="true"]');
    assert.strictEqual(await page.locator('#confirmrow').count(), 0, 'the question is gone after "no"');
    assert(await moduleIsOn('shaders'), 'the module is still on after "no"');
    assert((await get('/api/shaders')).vibes.running, 'and Vibes is still playing');
    // Play just one. By its label, not its text, so it is the same button whether or not it is the one on screen.
    await page.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"]');
    await page.click('#shadercard [data-shader="nxlx-tide.fs"] button[aria-label="Play Tide"]');
    await page.waitForFunction(() => (document.getElementById('shaderplaying') || {}).textContent === 'Tide');
    await page.waitForFunction(() => /One shader, until something else plays/.test((document.getElementById('shaderline') || {}).textContent));
    assert.strictEqual((await get('/api/shaders')).vibes.running, false, 'choosing a shader by hand ends the rotation');
    await page.waitForSelector('#vibeslast:has-text("a shader was chosen by hand")');      // why Vibes ended, in words
    await page.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"] .chip:text-is("Playing")');
    // Its number inputs are sliders, with their range and usual value, a Reset each and Reset all; applied when let go
    await page.waitForSelector('#shin-speed');
    assert.deepStrictEqual(await page.$$eval('#shaderpage .card', (cs) => cs.map((x) => x.id)), ['shadernow', 'shadercontrols', 'shaderpresets', 'shadercard', 'vibessettings', 'shaderremote']);
    const speed = (await get('/api/shaders')).shaders.find((x) => x.id === 'nxlx-tide.fs').inputs.find((i) => i.name === 'speed');
    assert(new RegExp(speed.min + ' to ' + speed.max + ', normally ' + speed.default).test(await page.textContent('#shadersliders')), 'a slider says its range and its usual value');
    assert(/does not stop Vibes/.test(await page.textContent('#slidernote')) && /save a preset/.test(await page.textContent('#slidernote')), 'the page says what a control does to Vibes and how to keep its value');
    const speedNow = () => get('/api/shaders').then((d) => d.playing && d.playing.values.speed);
    await page.evaluate((v) => { const el = document.getElementById('shin-speed'); el.value = v; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); }, speed.max);
    // The slider's top position is the top value exactly: its last step falls a hair short in the browser (1.991 of
    // 2), and the panel sends the end itself.
    await pollFor(page, (v) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && Math.abs(d.playing.values.speed - v) < 1e-6), undefined, speed.max);
    await page.click('#shadersliders button[aria-label="Reset ' + speed.label + '"]');
    await pollFor(page, (v) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && Math.abs(d.playing.values.speed - v) < 1e-6), undefined, speed.default);
    await page.waitForSelector('#shin-speed');
    await page.evaluate((v) => { const el = document.getElementById('shin-speed'); el.value = v; el.dispatchEvent(new Event('change')); }, speed.min);
    await pollFor(page, (v) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && Math.abs(d.playing.values.speed - v) < 1e-6), undefined, speed.min);
    await page.click('#shaderresetall');
    await pollFor(page, (v) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && Math.abs(d.playing.values.speed - v) < 1e-6), undefined, speed.default);
    assert.strictEqual(typeof await speedNow(), 'number');
    // Vibes settings apply on tap, with a brief "Saved"; there is no Save button
    assert.strictEqual(await page.locator('#shadersave').count(), 0, 'no Save button for the Vibes settings');
    assert.deepStrictEqual(await page.$$eval('#vibesdwell option', (os) => os.map((o) => o.textContent)),
      ['30 seconds', '1 minute', '2 minutes', '3 minutes', '5 minutes', '10 minutes', '15 minutes', '30 minutes', '1 hour']);
    await page.selectOption('#vibesdwell', '60');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.dwell === 60));
    await page.waitForSelector('#saved-dwell:text-is("Saved")');
    const vary = (await get('/api/shaders')).config.vary;
    await page.click('#vibesvary');
    await pollFor(page, (was) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.vary === !was), undefined, vary);
    await page.waitForSelector('#vibesvary[aria-checked="' + String(!vary) + '"]');
    // A time that is not in the list (set from a MIDI knob or the API) shows as it is, never as a wrong one
    assert.strictEqual(await post('/api/shaders', { action: 'config', dwell: 45 }), 200);
    await sys('Shaders and Vibes');
    await page.waitForSelector('#vibesdwell');
    assert.strictEqual(await page.$eval('#vibesdwell', (el) => el.options[el.selectedIndex].textContent), 'Custom (45 s)');
    // In or out of the Vibes rotation: a switch per shader, applied on tap
    const tideSwitch = '#shadercard [data-shader="nxlx-tide.fs"] .switch';
    assert.strictEqual(await page.getAttribute(tideSwitch, 'aria-checked'), 'true');
    await page.evaluate(() => { document.querySelector('#shadercard [data-shader="nxlx-tide.fs"]').dataset.seen = '1'; });
    await page.click(tideSwitch);
    await page.waitForSelector(tideSwitch + '[aria-checked="false"]');
    assert.strictEqual(await page.getAttribute('#shadercard [data-shader="nxlx-tide.fs"]', 'data-seen'), '1', 'a rotation switch changes its own row; the list is not drawn again');
    assert.strictEqual((await get('/api/shaders')).shaders.find((x) => x.id === 'nxlx-tide.fs').vibes, false, 'the switch took the shader out of the rotation');
    await page.click(tideSwitch);
    await page.waitForSelector(tideSwitch + '[aria-checked="true"]');
    // The library will grow: find by name, show by how much work it is; filtering only hides rows
    const shownRows = () => page.$$eval('#shadercard [data-shader]', (rs) => rs.filter((r) => !r.hidden).map((r) => r.dataset.shader));
    await page.fill('#shaderfilter', 'tid');
    assert.deepStrictEqual(await shownRows(), ['nxlx-tide.fs'], 'the filter finds a shader by name');
    await page.fill('#shaderfilter', 'zzz');
    await page.waitForSelector('#shadernone:has-text("No shader has")');
    await page.fill('#shaderfilter', '');
    await page.selectOption('#shadercost', 'medium');
    const mediums = await shownRows();
    assert(mediums.length >= 1 && mediums.length < BUNDLED_SHADERS, 'the work filter narrows the list: ' + mediums.length);
    assert((await page.$$eval('#shadercard [data-shader]', (rs) => rs.filter((r) => !r.hidden).every((r) => /Medium work/.test(r.textContent)))), 'and shows only medium work');
    await page.selectOption('#shadercost', 'all');
    assert.strictEqual((await shownRows()).length, BUNDLED_SHADERS + packed.length);
    // A MIDI controller and a lighting desk are set up on this page: no button that leads to another page
    assert.strictEqual(await page.locator('#shaderto-dmx, #shaderto-midi').count(), 0, 'no buttons that open the MIDI and DMX pages');
    await page.waitForSelector('#shaderdmxline:has-text("Vibes is on channel 9")');
    assert(/Stop: 50 to 99/.test(await page.textContent('#shaderdmxzones')) && /Start: 100 to 149/.test(await page.textContent('#shaderdmxzones')) && /Next one: 150 to 199/.test(await page.textContent('#shaderdmxzones')), 'the ninth channel\'s ranges are shown');
    assert(/Level now/.test(await page.textContent('#shaderdmxlevel')), 'and its level');
    assert.strictEqual(await page.getAttribute('#shaderdmxsw', 'aria-checked'), 'true', 'DMX shows as on');
    assert.strictEqual(await page.getAttribute('#shadermidisw', 'aria-checked'), 'false', 'MIDI shows as off (switched off above)');
    await page.click('#shadermidisw');
    await page.waitForSelector('#shadermidisw[aria-checked="true"]');
    assert(await moduleIsOn('control-midi') && (await get('/api/midi')).enabled === true, 'the MIDI switch here is the same one switch');
    assert.strictEqual(await page.locator('#shadermidi .teach').count(), 3, 'teach rows for Vibes on and off, next one, and the time each stays');
    await page.click('#shadermidi [data-teach="vibes_next"] button:has-text("Teach a control")');
    await page.waitForSelector('#shadermidi [data-teach="vibes_next"] #shaderlearning:has-text("Move or press the control now")');
    assert.strictEqual((await get('/api/midi')).learn.active, true, 'Teach starts the box listening for a control');
    await page.click('#shaderteachcancel');
    await page.waitForFunction(() => !document.getElementById('shaderlearning'));
    assert.strictEqual(await post('/api/midi/map', { add: { source: '*', kind: 'cc', channel: 0, number: 30, action: 'vibes_dwell' } }), 200);
    await sys('Shaders and Vibes');
    await page.waitForSelector('#shadermidi [data-teach="vibes_dwell"]:has-text("any controller, control 30")');     // what is mapped already, in place
    await page.click('#shadermidi [data-teach="vibes_dwell"] button:has-text("Remove")');
    await page.waitForSelector('#shadermidi [data-teach="vibes_dwell"]:has-text("Not on any control yet")');
    assert.strictEqual((await get('/api/midi')).map.filter((e) => e.action === 'vibes_dwell').length, 0, 'Remove took the mapping off');
    // Advanced is folded; a refused file says why under the button, not in the page's message line
    assert(!(await page.isVisible('#shaderupload')), 'Advanced starts folded');
    await page.click('#shaderadvanced summary');
    await page.waitForSelector('#shaderupload');
    assert(/too heavy for this node/.test(await page.textContent('#shaderadvanced')), 'the guard\'s switch is under Advanced');
    assert(/lightest/.test(await page.textContent('#shaderheight')), 'picture detail (beside the load, not under Advanced) says which choice is the lightest');
    await page.setInputFiles('#shaderpick', { name: 'bad$name.fs', mimeType: 'text/plain', buffer: Buffer.from('void main() {}') });
    await page.waitForFunction(() => /bad\$name\.fs was not added: a shader file is named/.test(document.getElementById('shaderuploadmsg').textContent));
    assert(/err/.test(await page.getAttribute('#shaderuploadmsg', 'class')), 'the refusal is shown as a problem');
    assert(!/not added|named with/.test(await page.textContent('#msg')), 'and not in the message line at the top');
    const flat = '/*{"ISFVSN":"2","DESCRIPTION":"A flat grey for the browser test.","CATEGORIES":["Generator"],"INPUTS":[{"NAME":"level","LABEL":"Level","TYPE":"float","MIN":0.0,"MAX":1.0,"DEFAULT":0.5}]}*/\nvoid main() { gl_FragColor = vec4(vec3(level), 1.0); }\n';
    await page.setInputFiles('#shaderpick', { name: 'flat-grey.fs', mimeType: 'text/plain', buffer: Buffer.from(flat) });
    const mine = '#shadercard [data-shader="flat-grey.fs"]';
    await page.waitForSelector(mine);
    assert(/Flat grey/.test(await page.textContent(mine)) && /your upload/.test(await page.textContent(mine)), 'an uploaded shader is listed as an upload');
    assert(await page.isVisible('#shaderupload'), 'Advanced stays open after an upload');
    assert.strictEqual(await page.locator('#shadercard [data-shader="nxlx-tide.fs"] button:has-text("Remove")').count(), 0, 'a bundled shader has no Remove');
    assert.strictEqual(await page.$eval(mine + ' .shaderacts', (row) => row.lastElementChild.textContent), 'Remove', 'Remove is the last control of an uploaded shader');
    await onPage('Shaders and Vibes');                               // sliders, settings and Advanced all open
    const small = await page.$$eval('#syspage button, #syspage select, #syspage summary, #syspage input[type=range]', (els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 44; })
      .map((e) => (e.getAttribute('aria-label') || e.textContent || e.id).slice(0, 30)));
    assert.deepStrictEqual(small, [], 'every control on the Shaders page is at least 44 px high');
    await page.click(mine + ' button:has-text("Remove")');
    await page.waitForSelector('#confirmrow:has-text("Remove Flat grey? The file is deleted from the node.")');
    await fitsPhone('Shaders page, asking about a file');
    await page.click('#confirmno');
    await page.waitForFunction(() => !document.getElementById('confirmrow'));
    assert.strictEqual(await page.locator(mine).count(), 1, '"Keep it" keeps the file');
    await page.click(mine + ' button:has-text("Remove")');
    await page.click('#confirmyes');
    await page.waitForFunction(() => !document.querySelector('#shadercard [data-shader="flat-grey.fs"]'));
    assert.strictEqual((await get('/api/shaders')).shaders.filter((s) => s.id === 'flat-grey.fs').length, 0, 'the uploaded file is gone from the box');
    // ---- The instrument: controls by type, presets, sets, the load, a controller beside each control, the keys ----
    // A shader with every kind of input, uploaded as a file would be. The harness player draws nothing, so what is
    // checked is what the page sends and shows; the picture is tests/test_shaderlive_gpu.py.
    const ALL = '/*{"DESCRIPTION": "Every kind of control, for the browser test.", "COST": "low: no loop", "INPUTS": [' +
      '{"NAME": "level", "TYPE": "float", "MIN": 0.0, "MAX": 2.0, "DEFAULT": 0.5, "LABEL": "Level"},' +
      '{"NAME": "lit", "TYPE": "bool", "DEFAULT": false, "LABEL": "Lit"},' +
      '{"NAME": "mode", "TYPE": "long", "VALUES": [0, 2, 5], "LABELS": ["None", "Two", "Five"], "DEFAULT": 2, "LABEL": "Mode"},' +
      '{"NAME": "shape", "TYPE": "long", "VALUES": [0, 1, 2, 3, 4, 5, 6], "LABELS": ["Dot", "Line", "Ring", "Star", "Wave", "Grid", "Cross"], "DEFAULT": 1, "LABEL": "Shape"},' +
      '{"NAME": "count", "TYPE": "long", "MIN": 1, "MAX": 6, "DEFAULT": 3, "LABEL": "Count"},' +
      '{"NAME": "tint", "TYPE": "color", "DEFAULT": [1.0, 0.5, 0.25, 1.0], "LABEL": "Tint"},' +
      '{"NAME": "spot", "TYPE": "point2D", "DEFAULT": [0.5, 0.5], "MIN": [0.0, 0.0], "MAX": [1.0, 1.0], "LABEL": "Spot"},' +
      '{"NAME": "bang", "TYPE": "event", "LABEL": "Flash"},' +
      '{"NAME": "steps", "TYPE": "float", "MIN": 1.0, "MAX": 6.0, "DEFAULT": 3.0, "LABEL": "Steps"}]}*/\n' +
      'void main() {\n    float v = 0.0;\n    for (int i = 0; i < 6; i++) { if (float(i) < steps) { v += level; } }\n' +
      '    gl_FragColor = vec4(tint.rgb * v + vec3(spot, float(mode + count + shape)), (lit || bang) ? 1.0 : 0.5);\n}\n';
    const AID = 'all-inputs.fs';
    assert.strictEqual(await post('/api/shaders', { action: 'upload', name: AID, source: ALL }), 200);
    assert.strictEqual(await post('/api/shaders/play', { id: AID }), 200);
    await page.waitForSelector('#shin-level');
    assert.deepStrictEqual(await page.$$eval('#shaderpage .card', (cs) => cs.map((x) => x.id)), ['shadernow', 'shadercontrols', 'shaderpresets', 'shadercard', 'vibessettings', 'shaderremote'],
      'a phone, top to bottom: now, controls, presets, the library, Vibes, controllers');
    const sent = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/(shaders\/(values|play|step|preset)|vibes)$/.test(r.url())) sent.push({ path: new URL(r.url()).pathname, body: JSON.parse(r.postData() || '{}') });
    });
    const sentTo = (p) => sent.filter((x) => x.path === p).map((x) => x.body);
    async function wasSent(p, test, what) {
      const hit = typeof test === 'function' ? test : (b) => JSON.stringify(b) === JSON.stringify(test);
      for (let n = 0; n < 80; n++) { if (sentTo(p).some(hit)) return; await page.waitForTimeout(50); }
      assert.fail(what + ': not sent to ' + p + (typeof test === 'function' ? '' : ' ' + JSON.stringify(test)) + '; the last were ' + JSON.stringify(sentTo(p).slice(-4)));
    }
    const V = (values) => ({ values, id: AID });
    const C = (controls) => ({ controls, id: AID });
    const VALUES = '/api/shaders/values';
    const boxHas = (name, v) => pollFor(page, ([n, x]) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && JSON.stringify(d.playing.values[n]) === JSON.stringify(x)), undefined, [name, v]);
    const aPoll = () => page.waitForResponse((r) => r.url().endsWith('/api/shaders') && r.request().method() === 'GET', { timeout: 20000 });
    const setRange = (id, v, events) => page.evaluate(([i, x, evs]) => { const el = document.getElementById(i); el.value = x; evs.forEach((e) => el.dispatchEvent(new Event(e))); }, [id, v, events]);
    // a number: a slider that sends while it is dragged (a few times a second, not once per step), keeps its place
    // through a poll while it is held, and always sends the last value when it is let go
    await page.evaluate(() => {
      const el = document.getElementById('shin-level');
      el.dataset.seen = '1';
      el.dispatchEvent(new Event('pointerdown'));
      for (let n = 50; n <= 125; n++) { el.value = n / 100; el.dispatchEvent(new Event('input')); }
    });
    await page.waitForTimeout(400);
    const dragged = sentTo(VALUES).length;
    assert(dragged >= 1 && dragged <= 4, '76 steps of a drag are a few sends, not 76: ' + dragged);
    assert.strictEqual(await post(VALUES, { values: { level: 0.2 } }), 200);            // moved from somewhere else meanwhile
    await aPoll(); await aPoll();
    await page.waitForTimeout(200);
    {
      const held = await page.$eval('#shin-level', (el) => [+el.value, el.dataset.seen]);
      assert(Math.abs(held[0] - 1.25) < 0.006 && held[1] === '1', 'a slider that is held is neither moved nor drawn again by a poll: ' + JSON.stringify(held));
    }
    await setRange('shin-level', 1.5, ['input', 'change', 'pointerup']);
    await wasSent(VALUES, V({ level: 1.5 }), 'a slider, let go');
    await boxHas('level', 1.5);
    assert.strictEqual(await post(VALUES, { values: { level: 0.3 } }), 200);            // and once nobody holds it, it follows the box
    await page.waitForFunction(() => Math.abs(+document.getElementById('shin-level').value - 0.3) < 0.006, null, { timeout: 20000 });
    assert.strictEqual(await page.$eval('#shin-level', (el) => el.dataset.seen), '1', 'the box\'s value is put into the slider that is there; the card is not drawn again');
    // a switch
    await page.click('#shin-lit');
    await wasSent(VALUES, V({ lit: true }), 'a switch');
    assert.strictEqual(await page.getAttribute('#shin-lit', 'aria-checked'), 'true');
    assert.strictEqual(await page.getAttribute('#shin-lit', 'role'), 'switch');
    // a choice of three: all in view; of seven: a list
    assert.deepStrictEqual(await page.$$eval('#shin-mode [role=radio]', (bs) => bs.map((b) => b.textContent + ':' + b.getAttribute('aria-checked'))), ['None:false', 'Two:true', 'Five:false']);
    await page.click('#shin-mode [data-value="5"]');
    await wasSent(VALUES, V({ mode: 5 }), 'a choice, as buttons');
    assert.strictEqual(await page.getAttribute('#shin-mode [data-value="5"]', 'aria-checked'), 'true');
    assert.strictEqual(await page.$eval('#shin-shape', (el) => el.tagName + ':' + el.options.length), 'SELECT:7');
    await page.selectOption('#shin-shape', '4');
    await wasSent(VALUES, V({ shape: 4 }), 'a choice, as a list');
    await setRange('shin-count', 5, ['input', 'change']);
    await wasSent(VALUES, V({ count: 5 }), 'a whole number in a range');
    // a colour: a swatch large enough to hit, and alpha beside it
    {
      const sw = await page.$eval('#shin-tint', (el) => { const r = el.getBoundingClientRect(); return [el.type, r.width, r.height]; });
      assert(sw[0] === 'color' && sw[1] >= 44 && sw[2] >= 44, 'the colour swatch is a native colour field of at least 44 px: ' + JSON.stringify(sw));
    }
    await setRange('shin-tint', '#00ff00', ['input', 'change']);
    await wasSent(VALUES, V({ tint: [0, 1, 0, 1] }), 'a colour');
    await setRange('shin-tint-alpha', 0.5, ['input', 'change']);
    await wasSent(VALUES, V({ tint: [0, 1, 0, 0.5] }), 'a colour\'s alpha');
    // a point: a square to drag in, which keeps its place through a poll while held; the arrows nudge it (and do not step)
    const xy = (type, fx, fy) => page.evaluate(([t, x, y]) => {
      const el = document.getElementById('shin-spot'), r = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
    }, [type, fx, fy]);
    const spotNear = (x, y) => (b) => b.values && b.values.spot && Math.abs(b.values.spot[0] - x) < 0.011 && Math.abs(b.values.spot[1] - y) < 0.011;
    await page.locator('#shin-spot').scrollIntoViewIfNeeded();
    {
      const pad = await page.$eval('#shin-spot', (el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; });
      assert(pad[0] >= 120 && Math.abs(pad[0] - pad[1]) < 2, 'the XY pad is a square: ' + JSON.stringify(pad));
    }
    await xy('pointerdown', 0.25, 0.25);
    await wasSent(VALUES, spotNear(0.25, 0.75), 'a point, pressed (up is more)');
    assert.strictEqual(await page.textContent('[data-input="spot"] .slidervalue'), 'x 0.25  y 0.75', 'the two numbers are shown');
    assert.strictEqual(await post(VALUES, { values: { spot: [0.9, 0.9] } }), 200);
    await aPoll(); await aPoll();
    assert.strictEqual(await page.textContent('[data-input="spot"] .slidervalue'), 'x 0.25  y 0.75', 'a held point is not moved by a poll');
    await xy('pointermove', 0.75, 0.25);
    await xy('pointerup', 0.75, 0.25);
    await wasSent(VALUES, spotNear(0.75, 0.75), 'a point, dragged');
    const stepsBefore = sentTo('/api/shaders/step').length;
    await page.focus('#shin-spot');
    await page.keyboard.press('ArrowLeft');
    await wasSent(VALUES, spotNear(0.73, 0.75), 'a point, nudged with an arrow key');
    assert.strictEqual(sentTo('/api/shaders/step').length, stepsBefore, 'an arrow key on the XY pad moves the point, not the shader');
    await page.evaluate(() => document.activeElement.blur());
    // an event: a button
    await page.click('#shin-bang');
    await wasSent(VALUES, V({ bang: true }), 'an event');
    // the three every shader has, above its own: Speed with Freeze, Colour turn, Brightness trim, each with Reset
    assert.deepStrictEqual(await page.$$eval('#shadercommon .ctl', (cs) => cs.map((x) => x.dataset.common)), ['speed', 'hue', 'brightness']);
    // (a shader's control and a drawn controller's cell share the class ctl; the cell's box, centred small type and
    // pointer once leaked onto every shader control)
    assert.deepStrictEqual(await page.$eval('#shadercommon .ctl', (c) => { const cs = getComputedStyle(c); return [cs.borderLeftWidth, cs.borderRadius, cs.textAlign, cs.cursor, cs.overflow]; }),
      ['0px', '0px', 'start', 'auto', 'visible'], 'a shader control is not drawn as a controller cell');
    assert(await page.evaluate(() => document.getElementById('shadercommon').compareDocumentPosition(document.getElementById('shadersliders')) & Node.DOCUMENT_POSITION_FOLLOWING), 'the common controls are above the shader\'s own');
    {
      const d = await get('/api/shaders'), limits = d.controls.speed, mine = d.shaders.find((x) => x.id === AID);
      assert(mine.speed_max === limits.max, 'a shader that is not of the Performance family may run at the box\'s top speed');
      assert.deepStrictEqual(await page.$eval('#shc-speed', (el) => [+el.min, +el.max]), [limits.min, mine.speed_max], 'Speed runs from 0 to what the box allows this shader');
      assert.strictEqual(await page.locator('#shadercommon [data-common="speed"] .trackmark').count(), 1, 'and 1 is marked');
    }
    await setRange('shc-speed', 2, ['input', 'change']);
    await wasSent(VALUES, C({ speed: 2 }), 'Speed');
    await page.click('#shc-speed-freeze');
    await wasSent(VALUES, C({ speed: 0 }), 'Freeze');
    assert.strictEqual(await page.getAttribute('#shc-speed-freeze', 'aria-checked'), 'true');
    const twos = sentTo(VALUES).filter((b) => b.controls && b.controls.speed === 2).length;
    await page.click('#shc-speed-freeze');
    await page.waitForFunction(() => document.getElementById('shc-speed-freeze').getAttribute('aria-checked') === 'false');
    for (let n = 0; n < 60 && sentTo(VALUES).filter((b) => b.controls && b.controls.speed === 2).length === twos; n++) await page.waitForTimeout(50);
    assert.strictEqual(sentTo(VALUES).filter((b) => b.controls && b.controls.speed === 2).length, twos + 1, 'Freeze off goes back to the speed before');
    await setRange('shc-hue', 90, ['input', 'change']);
    await wasSent(VALUES, C({ hue: 90 }), 'Colour turn');
    await page.click('#shadercommon button[aria-label="Reset Colour turn"]');
    await wasSent(VALUES, C({ hue: 0 }), 'Reset of Colour turn');
    await setRange('shc-brightness', 1.5, ['input', 'change']);
    await wasSent(VALUES, C({ brightness: 1.5 }), 'Brightness trim');
    assert.strictEqual(sentTo('/api/shaders/play').length, 0, 'no control sends a Play');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.playing && d.playing.values.lit === true && d.playing.values.mode === 5 && d.playing.controls.brightness === 1.5 && d.playing.controls.speed === 2));
    // a refusal is said at the control: here a value for a shader that has just left the screen
    {
      const said = await page.evaluate(() => fetch('/api/shaders/play', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ id: 'nxlx-tide.fs' }) }).then(() => {
        document.getElementById('shin-lit').click();
        return new Promise((done) => {
          let n = 0;
          const t = setInterval(() => { const e = document.querySelector('[data-input="lit"] .ctlnote.err'); if ((e && e.textContent) || ++n > 200) { clearInterval(t); done(e ? e.textContent : ''); } }, 20);
        });
      }));
      assert(/another shader is on the screen/.test(said), 'a refused value is said beside its control: ' + said);
    }
    assert.strictEqual(await post('/api/shaders/play', { id: AID }), 200);
    await page.waitForFunction(() => document.getElementById('shin-level') && !document.querySelector('.ctlnote.err') && document.getElementById('shaderplaying').textContent === 'All inputs', null, { timeout: 20000 });
    // Presets. The keys do nothing while a name is being typed.
    assert(/Presets: your saved versions of this shader/.test(await page.textContent('#shaderpresets')));
    await page.fill('#presetname', 'x');
    {
      const before = sent.length;
      for (const k of ['Space', '1', 'ArrowRight', 'ArrowLeft']) await page.keyboard.press(k);
      await page.waitForTimeout(400);
      assert.strictEqual(sent.length, before, 'no key does anything while a field has the cursor: ' + JSON.stringify(sent.slice(before)));
    }
    await page.fill('#presetname', 'Bright');
    await page.click('#presetsave');
    await page.waitForSelector('#presetrow [data-preset="Bright"][aria-pressed="true"]');           // saved, and marked as the one in use
    assert.deepStrictEqual((await get('/api/shaders')).shaders.find((s) => s.id === AID).presets, ['Bright']);
    await page.click('#shin-lit');
    await page.waitForSelector('#presetchanged');                                                     // the values differ from it now
    await page.waitForSelector('#presetrow [data-preset="Bright"].was');
    await page.click('#presetrow [data-preset="Bright"]');
    await wasSent('/api/shaders/preset', { id: AID, name: 'Bright' }, 'a tap on a preset');
    await page.waitForSelector('#presetrow [data-preset="Bright"][aria-pressed="true"]');
    await page.waitForFunction(() => !document.getElementById('presetchanged'));
    await page.click('#presetmore summary');
    await page.click('[data-preset-edit="Bright"] button:has-text("Rename")');
    await page.fill('.renamerow input', 'Night');
    await page.click('.renamerow button:has-text("Save")');
    await page.waitForSelector('#presetrow [data-preset="Night"]');
    assert.deepStrictEqual((await get('/api/shaders')).shaders.find((s) => s.id === AID).presets, ['Night'], 'renamed on the box');
    await page.click('[data-preset-edit="Night"] button:has-text("Delete")');
    await page.waitForSelector('#confirmrow:has-text("Delete the preset Night?")');
    await page.click('#confirmno');
    await page.waitForFunction(() => !document.getElementById('confirmrow'));
    assert.strictEqual(await page.locator('#presetrow [data-preset="Night"]').count(), 1, '"Keep it" keeps the preset');
    await page.click('[data-preset-edit="Night"] button:has-text("Delete")');
    await page.click('#confirmyes');
    await page.waitForSelector('#nopresets');
    assert.deepStrictEqual((await get('/api/shaders')).shaders.find((s) => s.id === AID).presets, [], 'deleted on the box');
    for (const name of ['One', 'Two']) {
      await page.fill('#presetname', name);
      await page.click('#presetsave');
      await page.waitForSelector('#presetrow [data-preset="' + name + '"][aria-pressed="true"]');
    }
    assert.deepStrictEqual(await page.$$eval('#presetrow .slot', (xs) => xs.map((x) => x.textContent)), ['1', '2'], 'each preset shows its number, which is its key and its pad');
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('1');
    await wasSent('/api/shaders/preset', { id: AID, name: 'One' }, 'the key 1');
    await page.waitForSelector('#presetrow [data-preset="One"][aria-pressed="true"]');
    // A controller is taught beside the thing it controls: knob N is the N-th input a knob can drive (a colour and a
    // point are not), and Speed, Previous, Next and the eight preset places have their own
    assert.deepStrictEqual(await page.$$eval('#shadersliders [data-midi]', (bs) => bs.map((b) => b.dataset.midi)), [1, 2, 3, 4, 5, 6, 7].map((n) => 'shader_control_' + n));
    assert.strictEqual(await page.locator('#shadersliders [data-input="tint"] [data-midi], #shadersliders [data-input="spot"] [data-midi]').count(), 0);
    assert.strictEqual(await page.getAttribute('[data-input="bang"] [data-midi]', 'data-midi'), 'shader_control_6');
    for (const a of ['shader_speed', 'shader_prev', 'shader_next']) assert.strictEqual(await page.locator('#shaderpage [data-midi="' + a + '"]').count(), 1, 'a MIDI button for ' + a);
    assert.deepStrictEqual(await page.$$eval('#presetslots [data-midi]', (bs) => bs.map((b) => b.dataset.midi)), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => 'shader_preset_' + n));
    await page.click('[data-midi="shader_control_1"]');
    await page.waitForSelector('[data-teach="shader_control_1"]:has-text("Knob 1 follows the first control of whichever shader is playing")');
    await page.click('[data-teach="shader_control_1"] button:has-text("Teach a control")');
    await page.waitForSelector('[data-teach="shader_control_1"] #shaderlearning:has-text("Move or press the control now")');
    await page.click('#shaderteachcancel');
    await page.waitForFunction(() => !document.getElementById('shaderlearning'));
    assert.strictEqual(await post('/api/midi/map', { add: { source: '*', kind: 'cc', channel: 0, number: 41, action: 'shader_control_1' } }), 200);
    await page.click('[data-midi="shader_control_1"]');                                             // closed, and opened again: it asks the box
    await page.click('[data-midi="shader_control_1"]');
    await page.waitForSelector('[data-teach="shader_control_1"]:has-text("Now on: any controller, control 41")');
    await page.waitForSelector('[data-midi="shader_control_1"].mapped');
    await onPage('Shaders and Vibes');                               // every kind of control, presets and a teach box open, at phone width
    {
      const small = await page.$$eval('#syspage button, #syspage select, #syspage summary, #syspage input[type=range], #syspage input[type=color], #syspage .xypad', (els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 44 || r.width < 44); })
        .map((e) => (e.getAttribute('aria-label') || e.textContent || e.id).slice(0, 30)));
      assert.deepStrictEqual(small, [], 'every control of the instrument is at least 44 px');
    }
    await page.click('[data-teach="shader_control_1"] button:has-text("Remove")');
    await page.waitForSelector('[data-teach="shader_control_1"]:has-text("Not on any control yet")');
    assert.strictEqual((await get('/api/midi')).map.filter((e) => e.action === 'shader_control_1').length, 0);
    await page.click('[data-midi="shader_control_1"]');
    // The library: measured numbers, the pack filter, picture detail from this board's own list
    {
      // the run that counts for this harness's screen (D93): the shader's own pass above 1920 x 1080, a whole frame's passes up to it
      const silk = (await get('/api/shaders')).shaders.find((s) => s.id === 'nxlx-silk.fs').measured;
      const want = typeof silk.pass_ms === 'number' ? 'Light work. 7.5 ms on a Pi 4 at 720 lines' : 'Light work. 19.6 ms a frame in all on a Pi 4 at 720 lines';
      assert((await page.textContent('#shadercard [data-shader="nxlx-silk.fs"]')).includes(want), 'a measured shader says its numbers: ' + want);
    }
    await page.selectOption('#shaderpack', 'isf-files');
    assert.strictEqual((await shownRows()).length, packed.length, 'the pack filter shows the pack');
    await page.selectOption('#shaderpack', 'all');
    {
      const rows = (await get('/api/shaders')).shaders, of = (f) => rows.filter((x) => (x.categories || []).includes(f)).length;
      assert(of('Performance') === 15 && of('Ambient') >= 15, 'the box has both families: ' + of('Ambient') + ' and ' + of('Performance'));
      for (const f of ['Performance', 'Ambient']) {
        await page.selectOption('#shaderfamily', f);
        assert.strictEqual((await shownRows()).length, of(f), 'the family filter shows the ' + f + ' shaders');
      }
      await page.selectOption('#shaderfamily', 'all');
      assert(/Performance/.test(await page.textContent('#shadercard [data-shader="nxlx-bars.fs"] .shaderfacts')), 'a row says its family');
    }
    {
      const render = (await get('/api/shaders')).render;
      assert.deepStrictEqual(await page.$$eval('#shaderheight option', (os) => os.map((o) => +o.value)), render.heights, 'picture detail offers this board\'s own heights');
      assert(/usual here/.test(await page.$eval('#shaderheight option[value="' + render.default + '"]', (o) => o.textContent)), 'and marks the usual one');
      const other = render.heights.find((x) => x !== render.height);
      await page.selectOption('#shaderheight', String(other));
      await pollFor(page, (x) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.height === x), undefined, other);
      await page.waitForSelector('#shaderheight');
      await page.selectOption('#shaderheight', String(render.height));
      await pollFor(page, (x) => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.height === x), undefined, render.height);
      // A saved picture detail above this board's usual one (a box set up by the first version): a plain line beside
      // the load says so, and one tap puts it back
      const saved = (await get('/api/shaders')).config.height, above = render.heights.find((x) => x > render.default);
      assert(above, 'this board offers a height above its usual one');
      if (saved <= render.default) assert.strictEqual(await page.locator('#detailhigh').count(), 0, 'nothing is said while the detail is the usual one or lower');
      assert.strictEqual(await post('/api/shaders', { action: 'config', height: above }), 200);
      try {
        await page.waitForSelector('#shadernow #detailhigh', { timeout: 15000 });
      } catch (e) {
        // Timed out here once (2026-10-05) with the box holding the new height and the page asking every 3 seconds.
        // The page does not draw a card again while a field in it has the cursor or a question waits in it: say
        // which of those it was, or that it was neither.
        const why = await page.evaluate(() => fetch('/api/shaders').then((r) => r.json()).then((d) => {
          const a = document.activeElement, slot = document.querySelector('.slot-now'), q = document.getElementById('confirmrow'), pick = document.getElementById('shaderheight');
          return { boxHeight: d.config.height, usual: d.render.default, chooserShows: pick ? pick.value : null, pageThere: !!document.getElementById('shaderpage'),
            cursorIn: a && a !== document.body ? a.tagName.toLowerCase() + '#' + a.id : 'nothing', cursorInTheNowCard: !!(a && slot && slot.contains(a)),
            question: q ? q.textContent.slice(0, 80) : null, questionInTheNowCard: !!(q && slot && slot.contains(q)), line: (document.getElementById('shaderline') || {}).textContent };
        }));
        throw new Error(e.message.split('\n')[0] + ' | the line about a high picture detail did not come (#shadernow #detailhigh): ' + JSON.stringify(why));
      }
      assert.strictEqual(await page.textContent('#detailhighwords'), 'Picture detail is ' + above + ' lines. This node is happier at ' + render.default + '.');
      assert.strictEqual(await page.textContent('#detailuse'), 'Use ' + render.default);
      await onPage('Shaders and Vibes');
      const lowered = page.waitForResponse((r) => r.url().endsWith('/api/shaders') && r.request().method() === 'POST' && r.request().postData() === JSON.stringify({ action: 'config', height: render.default }));
      await page.click('#detailuse');
      assert.strictEqual((await lowered).status(), 200, 'Use ' + render.default + ' applies on tap');
      await page.waitForFunction(() => !document.getElementById('detailhigh'), null, { timeout: 15000 });
      assert.strictEqual((await get('/api/shaders')).config.height, render.default);
      assert.strictEqual(await page.inputValue('#shaderheight'), String(render.default), 'and the chooser shows it');
      assert.strictEqual(await post('/api/shaders', { action: 'config', height: saved }), 200);       // as it was, for the steps that follow
      await page.waitForFunction((x) => document.getElementById('shaderheight') && document.getElementById('shaderheight').value === String(x), saved, { timeout: 15000 });
    }
    // Automatic picture detail (D93) is offered on a Pi 4 only, and this box is not one: its answer is given what a
    // Pi 4's says, first under Automatic, then with a height an earlier version saved. The tap is answered here too.
    {
      const auto = { lines: 720, other: 540, lower: { 'nxlx-aurora.fs': 540, 'nxlx-nebula.fs': 540 }, output: [1920, 1080] }, render0 = (await get('/api/shaders')).render;
      let mode = 'auto', sent = null, last = null;
      await page.route('**/api/shaders', async (route) => {
        if (route.request().method() === 'POST') {
          sent = route.request().postData();
          mode = 'auto';
          return route.fulfill({ status: 200, json: Object.assign({}, last, { config: Object.assign({}, last.config, { height: 'auto', height_kept: false }) }) });
        }
        const res = await route.fetch(), d = await res.json();
        d.render.auto = auto;
        d.render.measured = true;
        d.config.height = mode === 'auto' ? 'auto' : 720;
        d.config.height_kept = mode !== 'auto';
        if (d.playing && mode === 'auto') { d.playing.load = 'heavy'; d.playing.drops_per_second = 4.2; }
        last = d;
        await route.fulfill({ response: res, json: d });
      });
      await page.waitForSelector('#shaderheight option[value="auto"]', { state: 'attached', timeout: 20000 });     // an option is never "visible"
      assert.deepStrictEqual(await page.$$eval('#shaderheight option', (os) => os.map((o) => o.value)), ['auto'].concat(render0.heights.map(String)), 'Automatic first, then the heights');
      assert.strictEqual(await page.textContent('#shaderheight option[value="auto"]'), 'Automatic (usual here)');
      assert.strictEqual(await page.inputValue('#shaderheight'), 'auto');
      assert.strictEqual(await page.textContent('#detailhint'), 'Automatic draws each shader at the most lines it kept up at on a Pi 4 with a 1920 x 1080 screen: 720 lines, 540 for 2 heavier ones (Aurora, Nebula), and 540 for a shader you add.');
      assert.strictEqual(await page.locator('#detailhigh').count(), 0, 'nothing more is said under Automatic');
      // dropping frames under Automatic: the page says that a number is for every shader before anyone chooses one
      await page.waitForSelector('#shaderload[data-load="heavy"]', { timeout: 20000 });
      assert(/Picture detail is Automatic: this shader is drawn at \d+ lines\. A number chosen there draws every shader at it\./.test(await page.textContent('#shaderloadwords')),
        'under Automatic the load line says what a lower detail does: ' + await page.textContent('#shaderloadwords'));
      mode = 'kept';
      await page.waitForSelector('#shadernow #detailhigh', { timeout: 20000 });
      assert.strictEqual(await page.textContent('#detailhighwords'), 'Picture detail is 720 lines for every shader, saved by an earlier version. Automatic draws each shader at the most lines it keeps up at on this node.');
      assert.strictEqual(await page.textContent('#detailuse'), 'Use Automatic');
      await page.click('#detailuse');
      await page.waitForFunction(() => !document.getElementById('detailhigh'), null, { timeout: 20000 });
      assert.strictEqual(sent, JSON.stringify({ action: 'config', height: 'auto' }), 'Use Automatic sends Automatic');
      await page.unroute('**/api/shaders');
      await page.waitForFunction(() => document.getElementById('shaderheight') && !document.querySelector('#shaderheight option[value="auto"]'), null, { timeout: 20000 });
    }
    // What this harness cannot make happen by itself (no GPU): a load that is too high and a GPU refusal. The box's
    // answer is given those fields on its way to the page.
    let faked = true;
    await page.route('**/api/shaders', async (route) => {
      if (!faked || route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch(), d = await res.json();
      d.shaders.find((s) => s.id === 'nxlx-ember.fs').refused = 'line 6: no such thing';
      if (d.playing) { d.playing.load = 'heavy'; d.playing.drops_per_second = 4.2; }
      await route.fulfill({ response: res, json: d });
    });
    await page.waitForSelector('#shaderload[data-load="heavy"]', { timeout: 20000 });
    assert(/Dropping frames: try a lower picture detail/.test(await page.textContent('#shaderloadwords')) && /4\.2 dropped frames a second/.test(await page.textContent('#shaderloadwords')), 'the load is said in words');
    assert(await page.evaluate(() => document.getElementById('shadernow').contains(document.getElementById('shaderheight'))), 'picture detail is right there with the load');
    await page.waitForSelector('#shadercard [data-shader="nxlx-ember.fs"] .shaderrefused:has-text("This node\'s GPU refused it: line 6: no such thing")');
    faked = false;
    await page.unroute('**/api/shaders');
    await page.waitForFunction(() => document.getElementById('shaderload').getAttribute('data-load') !== 'heavy' && !document.querySelector('.shaderrefused'), null, { timeout: 20000 });
    // Too heavy on this node: said on its row, with the way back
    assert.strictEqual(await post('/api/shaders', { action: 'heavy', id: 'nxlx-silk.fs', on: true }), 200);
    await page.waitForSelector('#shadercard [data-shader="nxlx-silk.fs"] .shaderheavy:has-text("Too heavy on this node. Left out of Vibes.")', { timeout: 20000 });
    await page.click('#shadercard [data-shader="nxlx-silk.fs"] .shaderheavy button:has-text("Put it back")');
    await page.waitForFunction(() => !document.querySelector('#shadercard [data-shader="nxlx-silk.fs"] .shaderheavy'));
    assert.strictEqual((await get('/api/shaders')).shaders.find((s) => s.id === 'nxlx-silk.fs').heavy, null, '"Put it back" took the note off');
    // Sets. A new box has two (Ambient, the usual one, and Show with the Performance shaders), so there is a simple
    // chooser beside Start Vibes. With one set, nothing on the page asks anyone to think about sets.
    assert.deepStrictEqual(await page.$$eval('#vibesset option', (os) => os.map((o) => o.textContent)), ['Ambient (usual)', 'Show'], 'the chooser: Ambient or Show');
    assert.strictEqual(await page.textContent('#vibessettings h2'), 'Vibes sets');
    assert.strictEqual(await page.textContent('#libset'), 'The switches put a shader in or out of the set Ambient.');
    {
      const first = (await get('/api/shaders')).sets.find((e) => e.name === 'Show');
      assert.strictEqual(await post('/api/shaders', { action: 'set', op: 'delete', id: first.id }), 200);
      await page.waitForFunction(() => !document.getElementById('vibesset') && !document.getElementById('setlist'), null, { timeout: 20000 });
    }
    assert.strictEqual(await page.locator('#vibesset, #setlist, #setstart').count(), 0, 'one set: no chooser and no list of sets');
    assert.strictEqual(await page.textContent('#vibessettings h2'), 'Vibes settings');
    assert.strictEqual(await page.textContent('#libset'), 'The switch puts a shader in or out of Vibes.');
    await page.click('#setaddfold summary');
    await page.fill('#setname', 'Show');
    await page.click('#setadd');
    await page.waitForSelector('#setediting:text-is("Editing: Show")');
    assert.strictEqual(await page.textContent('#vibessettings h2'), 'Vibes sets');
    assert.strictEqual(await page.textContent('#libset'), 'The switches put a shader in or out of the set Show.', 'the library says which set its switches edit');
    const inSet = (id) => '#shadercard [data-shader="' + id + '"] .switch';
    assert.strictEqual(await page.getAttribute(inSet('nxlx-prism.fs'), 'aria-checked'), 'false', 'the new set is empty');
    assert(await page.isDisabled('#setstart'), 'an empty set cannot be started');
    for (const id of ['nxlx-prism.fs', AID]) {
      await page.click(inSet(id));
      await page.waitForSelector(inSet(id) + '[aria-checked="true"]');
    }
    {
      const d = await get('/api/shaders'), show = d.sets.find((e) => e.name === 'Show');
      assert.deepStrictEqual(show.shaders.map((r) => r.id), ['nxlx-prism.fs', AID], 'the switches filled the set being edited');
      assert(d.active !== show.id && d.sets.find((e) => e.id === d.active).shaders.every((r) => r.id !== AID), 'and left the usual set alone');
      assert.strictEqual(await page.locator('#vibesset option').count(), 2, 'with two sets there is a chooser beside the Vibes button');
      await page.click('#setactivate');
      await page.waitForFunction(() => !document.getElementById('setactivate'));
      assert.strictEqual((await get('/api/shaders')).active, show.id, 'made the usual set');
    }
    await page.click('#setstart');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.vibes.running && d.vibes.set && d.vibes.set.name === 'Show' && d.playing), 20000);
    await page.waitForFunction(() => /Vibes is playing the set Show/.test(document.getElementById('shaderline').textContent), null, { timeout: 20000 });
    // moving a control while Vibes runs does not end it
    await page.waitForSelector('#shc-hue');
    await setRange('shc-hue', 45, ['input', 'change']);
    await wasSent(VALUES, (b) => b.controls && b.controls.hue === 45, 'Colour turn during Vibes');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.vibes.running && d.playing && d.playing.controls.hue === 45), 20000);
    // The keys: the arrows step, space stops and starts Vibes
    await page.evaluate(() => document.activeElement.blur());
    assert(/Space/.test(await page.textContent('#shaderkeys')), 'the keys are said on the page');
    await page.keyboard.press('ArrowRight');
    await wasSent('/api/shaders/step', { dir: 1 }, 'the right arrow');
    await page.keyboard.press('ArrowLeft');
    await wasSent('/api/shaders/step', { dir: -1 }, 'the left arrow');
    await page.keyboard.press('Space');
    await wasSent('/api/vibes', { on: false }, 'space, while Vibes runs');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => !d.vibes.running));
    await page.waitForSelector('#vibesbtn:text-is("Start Vibes")');
    await page.keyboard.press('Space');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.vibes.running && d.vibes.set.name === 'Show'), 20000);
    await page.waitForSelector('#vibesbtn:text-is("Stop Vibes")', { timeout: 20000 });
    // Previous and Next are buttons too, and work without Vibes
    await page.click('#vibesbtn');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => !d.vibes.running));
    {
      const n = sentTo('/api/shaders/step').length;
      await page.click('#shadernext');
      await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => !d.vibes.running && d.playing), 20000);
      assert.deepStrictEqual(sentTo('/api/shaders/step').slice(n), [{ dir: 1 }], 'Next steps without Vibes');
      assert.strictEqual(await page.textContent('#shaderprev'), 'Previous');
    }
    // A Performance shader flashes, so its Speed stops at 1 until the owner allows faster, under Advanced, with a
    // plain warning
    assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-bars.fs' }), 200);
    await page.waitForFunction(() => document.getElementById('speedlimit') && document.getElementById('shc-speed').max === '1', null, { timeout: 20000 });
    assert.strictEqual(await page.textContent('#fasterwarning'), 'Lets performance shaders flash faster than 3 times a second. This can trigger seizures in people with photosensitive epilepsy.');
    assert(await page.evaluate(() => document.getElementById('shaderadvanced').contains(document.getElementById('shaderfaster'))), 'the switch for faster is under Advanced');
    assert.strictEqual(await page.getAttribute('#shaderfaster', 'aria-checked'), 'false', 'and it is off until someone switches it on');
    if (!(await page.isVisible('#shaderfaster'))) await page.click('#shaderadvanced summary');
    await page.click('#shaderfaster');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.faster === true));
    await page.waitForFunction(() => document.getElementById('shc-speed').max === '4' && !document.getElementById('speedlimit'), null, { timeout: 20000 });
    await page.waitForSelector('#shaderfaster[aria-checked="true"]');
    await page.click('#shaderfaster');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.config.faster === false));
    await page.waitForFunction(() => document.getElementById('shc-speed').max === '1', null, { timeout: 20000 });
    // A set is renamed and deleted in place
    assert.strictEqual(await post('/api/shaders', { action: 'set', op: 'add', name: 'Temp', shaders: ['nxlx-silk.fs'] }), 200);
    await page.waitForSelector('#setlist .setrow:has-text("Temp")', { timeout: 20000 });
    await page.click('#setlist .setrow:has-text("Temp")');
    await page.waitForSelector('#setediting:text-is("Editing: Temp")');
    await page.click('#setrename');
    await page.fill('.renamerow input', 'Late');
    await page.click('.renamerow button:has-text("Save")');
    await page.waitForSelector('#setediting:text-is("Editing: Late")');
    await page.selectOption('#vibesorder', 'listed');
    await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.sets.some((e) => e.name === 'Late' && e.order === 'listed')));
    await page.waitForSelector('#setdelete');
    await page.click('#setdelete');
    await page.waitForSelector('#confirmrow:has-text("Delete the set Late?")');
    await fitsPhone('Shaders page, asking about a set');
    await page.click('#confirmyes');
    await page.waitForFunction(() => document.querySelectorAll('#setlist .setrow').length === 2);
    assert.deepStrictEqual((await get('/api/shaders')).sets.map((e) => e.name), ['Ambient', 'Show']);
    // The shader that is on has ONE place for its controls, the Controls card of Play > Shaders. Until D72 a strip
    // on Shape > Controls (before the shell: on Live) carried a copy of five of them, Speed and the shader's first
    // four; each of those five is on the card, and the strip is not in the page any more. Play > Pads: the shader
    // before and the next one beside the Vibes button, and the set to play
    assert.strictEqual(await post('/api/shaders/play', { id: AID }), 200);
    await go(page, 'play/shaders');
    await page.waitForSelector('#shadercontrols:visible', { timeout: 20000 });
    await page.waitForFunction(() => (document.getElementById('shaderplaying') || {}).textContent === 'All inputs', null, { timeout: 20000 });
    {
      const have = await page.$$eval('#shadercontrols .ctl', (cs) => cs.map((x) => x.dataset.common || x.dataset.input));
      const want = ['speed', 'level', 'lit', 'mode', 'shape'];
      assert.deepStrictEqual(want.filter((c) => have.indexOf(c) < 0), [], 'the Controls card has Speed and the shader\'s first four controls, which the strip carried: ' + have.join(' '));
      assert.strictEqual(await page.locator('#liveshader, #livectls, #livename, #livemore, [id^="live-"]').count(), 0, 'the strip is not in the page');
    }
    await setRange('shin-level', 0.8, ['input', 'change']);
    await wasSent(VALUES, V({ level: 0.8 }), 'a slider of the Controls card on Play > Shaders');
    await fitsPhone('Play > Shaders with a shader on');
    await go(page, 'play/pads');
    await page.waitForSelector('#liveprev:visible', { timeout: 20000 });
    assert(await page.isVisible('#liveprev') && await page.isVisible('#vibesskip'), 'Previous and Next are beside the Vibes button while a shader is on');
    await page.waitForFunction(() => document.querySelectorAll('#liveset option').length === 2, null, { timeout: 20000 });      // and the set to play, since there are two
    await fitsPhone('Pads with a shader on');
    assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
    await go(page, 'play/pads');
    await page.waitForFunction(() => /^Shader: Tide/.test((document.getElementById('np') || {}).textContent), null, { timeout: 8000 });
    assert.strictEqual(await page.textContent('#vibeswords'), 'Start Vibes');
    await page.click('#stop');
    await page.waitForFunction(() => /Player idle/.test((document.getElementById('np') || {}).textContent), null, { timeout: 8000 });

    // A presenter's Setup: the rows a presenter can use (the modules that are on), no switches, nothing disabled
    const presenterToken = await page.evaluate(() => fetch('/api/devices/invite', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' },
      body: JSON.stringify({ name: 'Presenter', role: 'live' }) }).then((r) => r.json()).then((d) => d.token));
    const liveCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const presenter = await liveCtx.newPage();
    presenter.on('console', (m) => { if (['error'].includes(m.type()) && !expected.test(m.text())) problems.push('presenter: ' + m.text()); });
    presenter.on('pageerror', (e) => problems.push('presenter pageerror: ' + e.message));
    await presenter.goto(base + '/#token=' + presenterToken);
    await presenter.waitForSelector('#nowscreen');
    assert.strictEqual(await at(presenter), 'now/now', 'a presenter starts on Now');
    await presenter.waitForSelector('#nownode-clock button:text-is("Tap")');      // an operator reads the clock and taps it (a Guest has no Now)
    await go(presenter, 'play/pads');
    await presenter.waitForSelector('.pads');
    // A presenter's Shaders page: start, stop, skip, play one and move sliders; no switches, no settings, no upload
    await presenter.waitForSelector('#vibes');
    assert(!(await presenter.isDisabled('#vibes')), 'a presenter can use the Vibes button');
    await go(presenter, 'play/shaders');
    await presenter.waitForSelector('#shadercard [data-shader="nxlx-tide.fs"]');
    // An Operator (D80; "presenter" in the names below is the same live-role device): the settings of the page are his,
    // the module's switch and the links to MIDI and DMX stay the Owner's
    assert((await presenter.$$eval('#shaderpage .card', (cs) => cs.map((x) => x.id))).includes('shadercard'), 'an operator gets the shader list');
    assert.strictEqual(await presenter.locator('#sysswitch, #shaderdmx').count(), 0, 'no module switch and no DMX for an operator (MIDI teaching is his since the owner\'s answer of 2026-10-10)');
    assert.strictEqual(await presenter.locator('#shadercard button[aria-label^="Play "]').count(), (await get('/api/shaders')).shaders.length, 'a presenter can play each shader');
    await presenter.click('#shadercard [data-shader="nxlx-tide.fs"] button[aria-label="Play Tide"]');
    await presenter.waitForFunction(() => (document.getElementById('shaderplaying') || {}).textContent === 'Tide');
    await presenter.waitForSelector('#shin-speed');                  // a presenter gets the controls
    // a presenter moves controls and applies presets, and saves none
    await presenter.waitForSelector('#nopresets:has-text("None yet. Set the controls as you like them, then save.")');     // saving a preset is the Operator's since D80
    assert.strictEqual(await post('/api/shaders/presets', { action: 'save', id: 'nxlx-tide.fs', name: 'Calm' }), 200);       // the owner saves one
    await presenter.waitForSelector('#presetrow [data-preset="Calm"]', { timeout: 20000 });
    {
      const applied = presenter.waitForResponse((r) => r.url().endsWith('/api/shaders/preset') && r.request().method() === 'POST');
      await presenter.click('#presetrow [data-preset="Calm"]');
      assert.strictEqual((await applied).status(), 200, 'a presenter applies a preset');
      const moved = presenter.waitForResponse((r) => r.url().endsWith('/api/shaders/values') && r.request().method() === 'POST');
      await presenter.evaluate(() => { const el = document.getElementById('shc-hue'); el.value = 30; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
      assert.strictEqual((await moved).status(), 200, 'a presenter moves a control');
    }
    assert.strictEqual(await post('/api/shaders/presets', { action: 'delete', id: 'nxlx-tide.fs', name: 'Calm' }), 200);
    // and chooses the set Vibes plays (there are two), without changing which one is the usual one
    await presenter.selectOption('#vibesset', { label: 'Ambient' });
    await presenter.waitForSelector('#vibesbtn:text-is("Start Vibes")');
    await presenter.click('#vibesbtn');
    await presenter.waitForSelector('#vibesbtn:text-is("Stop Vibes")', { timeout: 15000 });
    await pollFor(presenter, () => fetch('/api/shaders').then((r) => r.json()).then((d) => d.vibes.running && d.vibes.set.name === 'Ambient' && d.sets.find((e) => e.id === d.active).name === 'Show'), 20000);
    await presenter.waitForSelector('#shadernext');
    await presenter.click('#vibesbtn');
    await presenter.waitForSelector('#vibesbtn:text-is("Start Vibes")', { timeout: 15000 });
    {
      const wide = await presenter.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(wide <= 1, 'a presenter\'s Shaders page: ' + wide + ' px wider than the phone');
    }
    assert.strictEqual(await presenter.locator('#sysback').count(), 0, 'a tab of the same area has no Back');
    await go(presenter, 'play/pads');
    await presenter.waitForSelector('.pads:visible');
    await go(presenter, 'setup/index');
    await presenter.waitForSelector('#sysindex');
    {     // an Operator's rows (D80): what a presenter had, the daily pages that were the owner's, and nothing system critical
      const rows = await presenter.$$eval('.navname', (ns) => ns.map((x) => x.textContent));
      for (const name of ['Health', 'Projectors', 'Shaders and Vibes', 'People and codes', 'Sound', 'At power-up', 'Streams', 'Render nodes', 'Sound reactivity', 'Nodes in step', 'About and power']) {
        assert(rows.includes(name), 'an operator sees ' + name + ': ' + rows.join(', '));
      }
      for (const name of ['Network', 'Screen output', 'Updates', 'Remote support', 'Backup and reset', 'Look', 'DMX lighting desk', 'OSC']) {
        assert(!rows.includes(name), 'an operator does not see ' + name + ': ' + rows.join(', '));
      }
    }
    assert.strictEqual(await presenter.locator('#notbuilt').count(), 0, 'a presenter gets no list of modules');
    // A presenter's People and codes (D48): the guest code and nothing else. The owner has a guest code and a
    // presenter code active; the presenter sees the first, is asked before replacing or ending it, and never sees
    // the second.
    assert.strictEqual(await post('/api/access/code', { role: 'view', minutes: 60 }), 200);
    assert.strictEqual(await post('/api/access/code', { role: 'live', minutes: 60 }), 200);
    const ownersCodes = (await get('/api/access')).codes;
    const ownersGuest = ownersCodes.filter((c) => c.role === 'view')[0].code, ownersPresenter = ownersCodes.filter((c) => c.role === 'live')[0].code;
    await presenter.click('.navrow:has-text("People and codes")');
    await presenter.waitForSelector('#accesscard .join-code[data-role="view"]');
    assert.strictEqual(await presenter.textContent('#accesscard h2'), 'Let someone in');
    assert.strictEqual(await presenter.locator('#devicescard, #newpresenter, #printsheet, #show-pin, #show-live, #makelink, #unlockpair, .join-code[data-role="live"]').count(), 0,
      'a presenter gets no devices, presenter code, PIN, link or print sheet');
    assert.strictEqual(await presenter.locator('#syspage .switch').count(), 0, 'and no switch');
    assert.strictEqual(await presenter.textContent('.join-code .big-code'), ownersGuest, 'a presenter sees the owner\'s guest code');
    assert(/Made by the owner/.test(await presenter.textContent('.join-code')), 'and is told who made it');
    assert(!(await presenter.content()).includes(ownersPresenter), 'the presenter code is nowhere on a presenter\'s page');
    assert(/Guest \(can watch\)/.test(await presenter.textContent('#accesscard')) && !/watch only|View only/.test(await presenter.textContent('#accesscard')), 'the one vocabulary for roles');
    assert.deepStrictEqual(await presenter.$$eval('#joinminutes option', (os) => os.map((o) => o.textContent)), ['15 minutes', '1 hour', '2 hours']);
    assert.strictEqual(await presenter.inputValue('#joinminutes'), '60', 'one hour unless chosen otherwise');
    await presenter.waitForFunction(() => { const i = document.querySelector('.join-code img.qr'); return i && i.complete && i.naturalWidth > 0; });
    assert(!(await presenter.getAttribute('.join-code img.qr', 'src')).includes(ownersGuest), 'the code is not in the QR picture\'s address');
    await presenter.click('.endcode');                               // ending the owner's code asks first
    await presenter.waitForSelector('#confirmrow:has-text("The owner made this code")');
    await presenter.click('#confirmno');
    await presenter.waitForSelector('.join-code .big-code');
    assert.strictEqual((await get('/api/access')).codes.filter((c) => c.role === 'view')[0].code, ownersGuest, '"Keep it" ended nothing');
    await presenter.selectOption('#joinminutes', '120');
    await presenter.click('#newguest');                              // so does replacing it
    await presenter.waitForSelector('#confirmrow:has-text("The owner made the code that is active")');
    const [guestReq] = await Promise.all([presenter.waitForRequest((r) => r.url().endsWith('/api/access/code')), presenter.click('#confirmyes')]);
    assert.deepStrictEqual(JSON.parse(guestReq.postData()), { role: 'view', minutes: 120, replace: true }, 'the chosen two hours are sent');
    await presenter.waitForFunction((old) => { const c = document.querySelector('.join-code .big-code'); return c && /^[0-9]{6}$/.test(c.textContent) && c.textContent !== old; }, ownersGuest);
    const staffCode = await presenter.textContent('.join-code .big-code');
    assert(/Works for 1(19|20):[0-9]{2} more/.test(await presenter.textContent('.join-code')), 'the new code works for two hours: ' + await presenter.textContent('.join-code'));
    assert(!/Made by the owner/.test(await presenter.textContent('.join-code')), 'the presenter\'s own code is not called the owner\'s');
    const after = (await get('/api/access')).codes;
    assert.deepStrictEqual(after.map((c) => [c.role, c.by]).sort(), [['live', 'owner'], ['view', 'presenter']], 'one guest code, the presenter\'s; the presenter code untouched');
    assert.strictEqual(after.filter((c) => c.role === 'live')[0].code, ownersPresenter);
    await presenter.selectOption('#showsecs', '60');
    await presenter.click('#showaccess');
    await presenter.waitForFunction(() => /On the room screen now: the Guest \(can watch\) code/.test(document.getElementById('accessscreenline').textContent));
    assert.deepStrictEqual((await get('/api/access')).screen.items, ['view'], 'only the guest code went on the room screen');
    assert.strictEqual(await presenter.locator('#syspage button:disabled').count(), 0, 'nothing disabled on a presenter\'s People and codes');
    {
      const wide = await presenter.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(wide <= 1, 'a presenter\'s People and codes: ' + wide + ' px wider than the phone');
    }
    await presenter.click('#hideaccess');
    await presenter.waitForFunction(() => /Nothing on the room screen/.test(document.getElementById('accessscreenline').textContent));
    // what the page does not offer, the box refuses: asked straight from the presenter's browser
    const refused = await presenter.evaluate((digits) => Promise.all([
      ['/api/access/code', { role: 'live' }], ['/api/access/code', { role: 'view', minutes: 121, replace: true }], ['/api/access/code', { role: 'view', uses: 21, replace: true }],
      ['/api/access/cancel', { all: true }], ['/api/access/cancel', { role: 'live' }], ['/api/access/cancel', { code: digits }],
      ['/api/access/screen', { show: true, items: ['pin'] }], ['/api/access/screen', { show: true, items: ['view', 'live'] }],
      ['/api/devices/invite', { name: 'x', role: 'live' }], ['/api/pin/rotate', {}], ['/api/pin/unlock', {}]
    ].map((x) => fetch(x[0], { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(x[1]) }).then((r) => r.status))), ownersPresenter);
    assert.deepStrictEqual(refused, [403, 400, 400, 403, 403, 403, 403, 403, 403, 403, 403], 'what an operator is refused (D80: also a link above a guest; whom he may remove is in tests/test_roles.py)');
    assert.strictEqual(await presenter.evaluate(() => fetch('/api/qr.svg?for=live').then((r) => r.status)), 403, 'no QR code of the presenter code for a presenter');
    assert.strictEqual(await presenter.evaluate(() => fetch('/api/access/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"role":"view","replace":true}' }).then((r) => r.status)), 403,
      'and nothing without the request header (CSRF)');
    assert.strictEqual((await get('/api/access')).codes.filter((c) => c.role === 'view')[0].code, staffCode, 'none of that changed the guest code');
    await presenter.click('.endcode');
    await presenter.waitForSelector('#confirmrow:has-text("End this code?")');
    assert(!/The owner made/.test(await presenter.textContent('#confirmrow')), 'ending the presenter\'s own code does not mention the owner');
    await presenter.click('#confirmyes');
    await presenter.waitForSelector('#nocodes');
    assert.deepStrictEqual((await get('/api/access')).codes.map((c) => c.role), ['live'], 'the guest code is ended, the presenter code is still the owner\'s');
    assert.strictEqual(await post('/api/access/cancel', { all: true }), 200);
    await back(presenter);
    await presenter.waitForSelector('#sysindex');
    await presenter.waitForSelector(`${rowOf('People and codes')} .navstate:has-text("No guest code")`);
    await presenter.click('.navrow:has-text("Projectors")');
    await presenter.waitForSelector('#projline');
    assert.strictEqual(await presenter.locator('.switch').count(), 0, 'a presenter gets no switch');
    assert.strictEqual(await presenter.locator('#projadd, #projopen').count(), 0, 'and no form to add a projector');
    await back(presenter);
    await presenter.waitForSelector('#sysindex');
    // A presenter's view of every page this pass changed, on a phone and on a laptop: it fits, and nothing on it sets
    // the box up (no switch, no Add form, no Save, no Edit or Remove, no power action)
    for (const width of [390, 1366]) {
      await presenter.setViewportSize({ width, height: 844 });
      for (const [name, marker] of [['Health', '#healthpower'], ['Projectors', '#projline'], ['People and codes', '#accesshint'], ['Sound', '#audioline'],
        ['Streams', '#streamempty, .stream-entry'], ['Nodes in step', '#syncline'], ['About and power', '#boxcard .kvv']]) {
        await presenter.click(`.navrow:has(.navname:text-is("${name}"))`);
        await presenter.waitForSelector(marker);
        await fitsOn(presenter, `a presenter's ${name} page at ${width}`);
        // An Operator (D80): the sound output is his, and so are the guests on People and codes (a card of its own, with Remove);
        // nothing else on these pages sets the box up
        assert.strictEqual(await presenter.locator('#sysswitch, .addform, .addopen, #powercard, #syncroles, #devicescard, #syspage button:text-is("Edit")').count(), 0,
          `nothing to set the box up with on an operator's ${name} page`);
        if (name !== 'Sound') assert.strictEqual(await presenter.locator('.savebar, #audiodev').count(), 0, `no setting to save on an operator's ${name} page`);
        assert.strictEqual(await presenter.locator('#syspage button:text-is("Remove")').count(), await presenter.locator('#guestdevices button:text-is("Remove")').count(),
          `Remove only for guests and operators on an operator's ${name} page`);
        await back(presenter);
        await presenter.waitForSelector('#sysindex');
      }
    }
    await presenter.click(`.navrow:has(.navname:text-is("Sound"))`);
    await presenter.waitForSelector('#tone-both');
    assert.strictEqual(await presenter.locator('#tonerow button:disabled').count(), 0, 'a presenter can play the test sound');
    await back(presenter);
    await presenter.waitForSelector('#sysindex');
    await liveCtx.close();

    // Ambience on the Room screen (the Vibes rotation under the name staff use): a presenter lands on Room, starts it
    // there, reads the shader's name, goes to the next one and stops it. A guest reads the state and has nothing to
    // press. Nothing sticks out on a phone. Room is switched on for this step only.
    assert.strictEqual(await post('/api/modules/room', { enabled: true }), 200);
    {
      const tokens = await page.evaluate(() => Promise.all(['live', 'view'].map((role) => fetch('/api/devices/invite', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ name: 'ambience ' + role, role: role }) }).then((r) => r.json()).then((d) => d.token))));
      const open = async (token, who) => {
        const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const pg = await c.newPage();
        pg.on('console', (m) => { if (['error'].includes(m.type()) && !expected.test(m.text())) problems.push(who + ': ' + m.text()); });
        pg.on('pageerror', (e) => problems.push(who + ' pageerror: ' + e.message));
        await pg.goto(base + '/#token=' + token);
        await pg.waitForSelector('main.ws', { timeout: 15000 });
        if ((await at(pg)) === 'now/now') await go(pg, 'room/scenes');      // a presenter starts on Now
        await pg.waitForSelector('#roomscreen #roomambience', { timeout: 15000 });
        return pg;
      };
      const vibesPost = (pg, body) => pg.waitForResponse((r) => r.url().endsWith('/api/vibes') && r.request().method() === 'POST' && r.request().postData() === body);
      // The owner, and only the owner, also reads on Room that the saved picture detail is above this board's usual
      // one, with the one tap that puts it back
      const shaderState = await get('/api/shaders');
      const usual = shaderState.render.default, above = shaderState.render.heights.find((x) => x > usual);
      assert.strictEqual(await post('/api/shaders', { action: 'config', height: above }), 200);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.waitForSelector('#tab-room');
      await go(page, 'room/scenes');
      await page.waitForSelector('#roomscreen #roomambdetail:visible', { timeout: 15000 });
      assert.strictEqual(await page.textContent('#roomambdetailwords'), 'Picture detail ' + above + ' is high here.');
      assert.strictEqual(await page.textContent('#roomambuse'), 'Use ' + usual);
      {
        const one = await page.evaluate(() => { const w = document.getElementById('roomambdetailwords'), b = document.getElementById('roomambuse').getBoundingClientRect(), r = w.getBoundingClientRect();
          return { lines: r.height / parseFloat(getComputedStyle(w).lineHeight), beside: b.left >= r.right - 1 && b.top < r.bottom && b.bottom > r.top }; });
        assert(one.lines < 1.5 && one.beside, 'the picture detail line on Room is one line with its button beside it: ' + JSON.stringify(one));
      }
      await fitsOn(page, "the owner's Room screen with the picture detail line");
      const staff = await open(tokens[0], 'ambience presenter');
      await staff.waitForSelector('#roomambset:visible');
      assert.strictEqual(await staff.locator('#roomambdetail').count(), 1, 'the picture detail is the Operator\'s too since D80');
      await page.click('#roomambuse');
      await page.waitForFunction(() => document.getElementById('roomambdetail').hidden, null, { timeout: 15000 });
      assert.strictEqual((await get('/api/shaders')).config.height, usual, 'Use ' + usual + ' on Room applies on tap');
      assert.strictEqual(await post('/api/shaders', { action: 'config', height: shaderState.config.height }), 200);
      assert.strictEqual(await staff.textContent('#roomambwords'), 'Start ambience');
      assert.strictEqual(await staff.getAttribute('#roomamb', 'aria-pressed'), 'false');
      assert((await staff.evaluate(() => document.getElementById('roomamb').getBoundingClientRect().height)) >= 56, 'the ambience button is at least 56 px high');
      assert(!(await staff.isVisible('#roomambnext')), 'no Next one while nothing plays');
      await staff.waitForSelector('#roomambset:visible');           // two sets: a chooser beside the button
      assert.deepStrictEqual(await staff.$$eval('#roomambset option', (os) => os.map((o) => o.textContent)), ['Set: Ambient', 'Set: Show']);
      const started = vibesPost(staff, '{"on":true}');             // the usual set: nothing is said about sets
      await staff.click('#roomamb');
      assert.strictEqual((await started).status(), 200, 'a presenter starts ambience on the Room screen');
      await staff.waitForFunction(() => /^Ambience is playing: [A-Z].*\.$/.test((document.getElementById('roomambwords') || {}).textContent), null, { timeout: 20000 });
      assert.strictEqual(await staff.textContent('#roomambsub'), 'Tap to stop');
      assert.strictEqual(await staff.getAttribute('#roomamb', 'aria-pressed'), 'true');
      assert((await get('/api/shaders')).vibes.running, 'the rotation is running on the box');
      const guest2 = await open(tokens[1], 'ambience guest');
      await guest2.waitForFunction(() => /^Ambience is playing: [A-Z].*\.$/.test((document.getElementById('roomambstate') || {}).textContent), null, { timeout: 20000 });
      assert.strictEqual(await guest2.locator('#roomamb, #roomambnext, #roomambset, #roomambience button, #roomambience select').count(), 0, 'a guest reads the state and has nothing to press');
      await fitsOn(guest2, "a guest's Room screen while ambience plays");
      await staff.waitForSelector('#roomambnext:visible');
      assert((await staff.evaluate(() => document.getElementById('roomambnext').getBoundingClientRect().height)) >= 56, 'Next one is easy to hit');
      const nexted = vibesPost(staff, '{"next":true}');
      await staff.click('#roomambnext');
      assert.strictEqual((await nexted).status(), 200, 'Next one goes to the next shader');
      await staff.waitForFunction(() => /^Ambience is playing: [A-Z]/.test((document.getElementById('roomambwords') || {}).textContent), null, { timeout: 20000 });
      await fitsOn(staff, "a presenter's Room screen while ambience plays");
      if (shots) await staff.screenshot({ path: path.join(shots, '9-room-ambience.png') });
      const stopped = vibesPost(staff, '{"on":false}');
      await staff.click('#roomamb');
      assert.strictEqual((await stopped).status(), 200, 'a tap stops it');
      await staff.waitForFunction(() => (document.getElementById('roomambwords') || {}).textContent === 'Start ambience');
      await pollFor(page, () => fetch('/api/shaders').then((r) => r.json()).then((d) => !d.vibes.running), 20000);
      await guest2.waitForFunction(() => (document.getElementById('roomambstate') || {}).textContent === 'Ambience is not playing.', null, { timeout: 20000 });
      await staff.waitForFunction(() => document.getElementById('roomambnext').hidden && document.getElementById('roomamb').getAttribute('aria-pressed') === 'false', null, { timeout: 20000 });
      await fitsOn(staff, "a presenter's Room screen with ambience stopped");
      await staff.context().close();
      await guest2.context().close();
    }
    await go(page, 'play/pads');                // off the Room screen before its module goes, so it asks nothing more
    await page.waitForSelector('.pads');
    assert.strictEqual(await post('/api/modules/room', { enabled: false }), 200);

    // The Strobe (D134, the owner, 2026-11-11: "a hold-to-strobe button for the panel... that stops the moment you let go"):
    // on Shape > Effect for Operators and Owners. It arms the node when shown; a press holds under this tab's own holder
    // and renews every 0.2 s; letting go, sliding off or the window losing focus releases; Space holds too; a refused
    // renewal stops it and says to press again; waiting is said; the settings are sent on letting go of a slider. Against
    // the sandbox node, whose strobe goes on as the effect (no chain here)
    {
      const strobeReq = [];
      const seenS = (q) => { if (q.method() === 'POST' && /\/api\/strobe/.test(q.url())) strobeReq.push([new URL(q.url()).pathname, q.postDataJSON()]); };
      page.on('request', seenS);
      // a clip with a picture: a strobe needs one to flash over (the harness player takes a moment to have it). The hold
      // puts the strobe on as the effect here, so it is refused by the same check as GET /api/effects (effects.available).
      // That check read "available" from the picture before this play (10 ms after it, on CI run 43138645183), and the
      // player had no picture a moment later while it loaded the clip, so the hold was refused. So: stop, wait until
      // nothing has a picture, then play and wait for the picture of this clip, seen on three polls in a row.
      // On CI (CI run 43613035748, mpv 0.37) the picture was there on three polls within 80 ms of the play, before the clip
      // had a frame to show (mpv gives the stream's size once it has probed it, then drops it while it starts the decoder),
      // and the hold 0.4 s later found none: 409 "Nothing with a picture is playing". So the picture is trusted only once
      // the clip is rolling too: the player reports a position of 0.2 s or more (a frame has been shown), on the same polls.
      // `want(position)` must hold, with an effect available (the same check the hold makes), on `n` samples in a row 100 ms apart.
      const steady = async (want, n, what, nap = 100) => {
        const end = Date.now() + 20000;
        let run = 0, last = null;
        while (run < n) {
          if (Date.now() > end) throw new Error(what + ': ' + JSON.stringify(last));
          const r = await page.evaluate(async () => {
            const d = await fetch('/api/effects').then((x) => x.json());
            const at = (await fetch('/api/status').then((x) => x.json())).player.position;
            return { available: d.available, unavailable: d.unavailable, at };
          });
          last = r;
          run = r.available === true && typeof r.at === 'number' && r.at >= 0.2 && want(r.at) ? run + 1 : 0;
          if (run < n && nap) await page.waitForTimeout(nap);
        }
      };
      assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
      await pollFor(page, () => fetch('/api/effects').then((r) => r.json()).then((d) => d.available === false), 20000);
      assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);
      // (Not page.waitForFunction with an async function: Playwright waits for the promise it returns and then takes the
      // wait as done whatever it said, so such a wait never polls. The polling is here, one page.evaluate at a time.)
      await steady(() => true, 3, 'the picture for the strobe');
      await go(page, 'shape/effect');
      await page.waitForSelector('#strobecard #strobehold:not([disabled])', { timeout: 10000 });
      await page.waitForTimeout(300);
      assert.deepStrictEqual(strobeReq.filter((x) => x[0] === '/api/strobe'), [['/api/strobe', { arm: true }]], 'the button being shown arms the node, so the first hold is quick');
      const kinds = () => strobeReq.map((x) => x[0].replace('/api/strobe', '') || 'set');
      const holder = () => strobeReq.filter((x) => x[0] !== '/api/strobe').map((x) => x[1].holder);
      // a press and three quarters of a second: one hold, renewals every 0.2 s, one release on letting go
      strobeReq.length = 0;
      const box = await page.locator('#strobehold').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      // The test clip is 2 seconds long and loops, and at the start of each pass (and while the decoder starts) mpv has no
      // video-params for a moment, so a hold that lands there is refused with the same 409 ("Nothing with a picture is
      // playing"). Loading the screen above takes about as long as a pass, so the clip's phase at the press is not known.
      // So press in the middle of a pass: the picture is there and the clip is between 0.3 and 0.8 seconds in, which
      // leaves more than a second (the hold below lasts 0.75) before the next pass starts.
      // One look inside the window, taken as fast as the box answers. The window is half a second of a two second pass and three
      // looks in a row 100 ms apart fit in it only when nothing is slow: on a machine kept busy a look takes long enough that
      // no three ever fell inside it, and the wait ran out with the clip somewhere else (0.36 s). That the clip is rolling is
      // already known from the wait above; the window only says where in the pass the press lands.
      await steady((at) => at >= 0.3 && at < 0.7, 1, 'no moment in the middle of a pass of the strobe clip', 0);
      await page.mouse.down();
      await page.waitForFunction(() => /Flashing|Waiting|Held/.test(document.getElementById('strobestate').textContent), null, { timeout: 8000 });
      assert.strictEqual(await page.getAttribute('#strobehold', 'aria-pressed'), 'true', 'the button is drawn pressed while held');
      await page.waitForTimeout(750);
      await page.mouse.up();
      await page.waitForFunction(() => /^Ready/.test(document.getElementById('strobestate').textContent), null, { timeout: 3000 });
      const k1 = kinds();
      assert.strictEqual(k1[0], '/hold', 'a hold first: ' + JSON.stringify(k1));
      assert(k1.filter((k) => k === '/renew').length >= 2, 'renewed while held: ' + JSON.stringify(k1));
      assert.strictEqual(k1[k1.length - 1], '/release', 'released on letting go');
      const hs = holder();
      assert(hs.length && hs.every((x) => x === hs[0]) && /^panel-[0-9a-f]{24}$/.test(hs[0]), 'one holder of this tab\'s own: ' + hs[0]);
      // sliding off the button lets go
      strobeReq.length = 0;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height + 120);
      await page.waitForTimeout(300);
      assert.strictEqual(kinds()[kinds().length - 1], '/release', 'sliding off the button lets go: ' + JSON.stringify(kinds()));
      await page.mouse.up();
      // the window losing focus lets go
      strobeReq.length = 0;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.waitForTimeout(200);
      assert.strictEqual(kinds()[kinds().length - 1], '/release', 'the window losing focus lets go');
      await page.mouse.up();
      // Space holds and releases
      strobeReq.length = 0;
      await page.focus('#strobehold');
      await page.keyboard.down('Space');
      await page.waitForTimeout(500);
      await page.keyboard.up('Space');
      await page.waitForTimeout(200);
      assert.deepStrictEqual([kinds()[0], kinds()[kinds().length - 1]], ['/hold', '/release'], 'Space holds and lets go: ' + JSON.stringify(kinds()));
      // waiting is said; a refused renewal stops it and says to press again
      const waitR = (route) => route.fulfill({ json: { ok: true, held: 1, on: false, renew_every: 0.2, expires_in: 0.5, waiting: true } });
      const refuseR = (route) => route.fulfill({ status: 409, json: { error: 'that hold has ended' } });
      await page.route('**/api/strobe/hold', waitR);
      await page.route('**/api/strobe/renew', refuseR);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForFunction(() => /Let go and press again/.test(document.getElementById('strobestate').textContent), null, { timeout: 3000 });
      assert.strictEqual(await page.getAttribute('#strobehold', 'aria-pressed'), 'false', 'a refused renewal ends the hold here too');
      await page.mouse.up();
      await page.unroute('**/api/strobe/renew', refuseR);
      const beforeWait = strobeReq.length;
      await page.mouse.down();
      await page.waitForFunction(() => /Waiting a moment/.test(document.getElementById('strobestate').textContent), null, { timeout: 3000 });
      await page.mouse.up();
      await page.unroute('**/api/strobe/hold', waitR);
      assert(strobeReq.length > beforeWait, 'the waiting hold was asked for');
      for (let i = problems.length - 1; i >= 0; i--) if (/status of 409/.test(problems[i])) problems.splice(i, 1);      // (the refusal this step makes on purpose)
      // the settings: the rate on letting go of the slider, up to the cap; the way at once
      strobeReq.length = 0;
      assert.strictEqual(await page.getAttribute('#stroberate', 'max'), '3', 'the rate goes up to the cap of 3 a second');
      await page.$eval('#stroberate', (e) => { e.value = '2.5'; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); });
      await page.$eval('#strobeway-black', (e) => e.click());
      await page.waitForTimeout(400);
      assert.deepStrictEqual(strobeReq.map((x) => x[1]), [{ rate: 2.5 }, { way: 'black' }], 'the rate and the way are sent');
      assert.strictEqual(await page.textContent('#stroberateval'), '2.5 a second');
      for (const [w, hgt] of [[390, 844], [820, 1180], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: hgt });
        await page.waitForTimeout(300);
        const lay = await page.evaluate(() => { const b = document.getElementById('strobehold').getBoundingClientRect(); return { wide: document.documentElement.scrollWidth - innerWidth, h: Math.round(b.height), shown: b.width > 0 }; });
        assert(lay.wide === 0 && lay.shown && lay.h >= 80, 'the hold button is a big target and fits at ' + w + ': ' + JSON.stringify(lay));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();                      // (the phone emulation keeps a zoomed-out scale after 1440 and back)
      await page.waitForSelector('#wsmain');
      page.off('request', seenS);
      await go(page, 'now/now');
    }
    // Effects: a filter over what plays. Shape > Effect has the card: the effect that is on with Previous, On or
    // Off and Next, the list, the controls of the one that is on (Amount first) and its presets. It is the one place:
    // the compact strip that Shape > Controls carried until D72 (before the shell: Live) was a copy of the card's
    // head and its Amount, and each of those is held here on the card.
    // The harness player draws nothing (--vo=null), so this checks the panel and the API, not the picture; that is
    // tests/test_effects_gpu.py.
    {
      const fxName = (id, want) => page.waitForFunction(([i, w]) => (document.getElementById(i) || {}).textContent === w, [id, want], { timeout: 20000 });
      assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
      await go(page, 'shape/effect');
      await page.waitForSelector('#fxwhy', { timeout: 20000 });
      assert(/Nothing with a picture is playing/.test(await page.textContent('#fxwhy')), 'with nothing playing the card says why no effect can go on');
      assert((await page.isDisabled('#fxon')) && (await page.isDisabled('#fxnext')) && (await page.isDisabled('#fxprev')), 'and its buttons are not to be pressed');
      assert.strictEqual(await page.locator('#livefx, [id^="livefx"], #live-fx-amount').count(), 0, 'the effect strip is not in the page');
      assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);
      await page.waitForSelector('#fxon:not([disabled])', { timeout: 20000 });
      assert.strictEqual(await page.locator('#fx-amount').count(), 0, 'no Amount while no effect is on');
      const low = await page.$$eval('#fxhead button', (els) => els.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.id));
      assert.deepStrictEqual(low, [], 'every button of the card\'s head is at least 44 px high');
      await fitsPhone('Shape > Effect with no effect on');
      await page.waitForSelector('#fxlist [data-effect="fx-vignette.fs"]', { timeout: 20000 });
      assert.strictEqual(await at(page), 'shape/effect');
      const fxs = (await get('/api/effects')).effects;
      assert(fxs.length >= 29 && fxs.filter((s) => s.pack === 'nxlx').length === 13 && fxs.every((s) => !s.error), 'the project\'s twelve filters, the Strobe and the pack are listed');
      assert.strictEqual(await page.locator('#fxlist [data-effect]').count(), fxs.length, 'every filter has a row');
      assert.strictEqual(await page.textContent('#fxname'), 'No effect is on');
      assert.strictEqual(await page.textContent('#fxchip'), 'Off');
      assert(/Medium work on a Pi 4: holds a 720p clip at full size, a 1080p clip at (720|540) lines/.test(await page.textContent('#fxlist [data-effect="fx-vignette.fs"]')), 'a filter says how much work it is, as a Pi 4 measured it');
      assert(/Light work on a Pi 4: holds a 1080p clip/.test(await page.textContent('#fxlist [data-effect="isf-duotone.fs"]')), 'the one filter that held a 1080p clip at full size says so');
      assert(/measured on a Raspberry Pi 4/.test(await page.textContent('#fxworknote')), 'the list says where its words about work come from');
      assert(/from the isf-files pack, by VIDVOX/.test(await page.textContent('#fxlist [data-effect="isf-mirror.fs"]')), 'somebody else\'s filter says whose it is');
      assert(/moves by itself/.test(await page.textContent('#fxlist [data-effect="fx-kaleido.fs"]')), 'a filter that moves by itself says so');
      // J-128: a filter that flashes cannot be put on from the list while "Allow faster than the flash limit" is off (a plain
      // line says why; the node refuses it too). Sync predicates only: an async waitForFunction never polls.
      assert(await page.isDisabled('#fxlist [data-put="fx-strobe.fs"]'), 'the Strobe Put on button is disabled while the opt-in is off');
      assert(!(await page.isDisabled('#fxlist [data-put="fx-vignette.fs"]')), 'a quiet filter\'s Put on is enabled');
      assert(/Hold the Strobe button to flash it/.test(await page.textContent('#fxlist [data-effect="fx-strobe.fs"] .fxflash')), 'and the row says why in plain words');
      // the list by name and by weight
      await page.fill('#fxfilter', 'vign');
      await page.waitForFunction(() => document.querySelectorAll('#fxlist [data-effect]').length === 1);
      await page.fill('#fxfilter', 'no such effect');
      await page.waitForSelector('#fxnone');
      await page.fill('#fxfilter', '');
      await page.click('#fxweight [data-weight="medium"]');
      const medium = await page.locator('#fxlist [data-effect]').count();
      assert(medium >= 1 && medium < fxs.length, 'the work filter narrows the list: ' + medium);
      await page.click('#fxweight [data-weight="all"]');
      await page.waitForFunction((n) => document.querySelectorAll('#fxlist [data-effect]').length === n, fxs.length);
      {
        const wasFx = page.viewportSize();
        for (const width of [360, 390, 411, 820, 1440]) {
          await page.setViewportSize({ width, height: wasFx.height });
          await page.waitForTimeout(150);
          const cells = await page.$$eval('#fxweight .segbtn', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), w: Math.round(r.width), clipped: e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().height > 60 }; }));
          assert.strictEqual(cells.length, 4);
          assert(cells.every((c) => c.top === cells[0].top), 'All, Light, Medium and Heavy are on one row at ' + width + ' px: ' + JSON.stringify(cells));
          assert(cells.every((c) => Math.abs(c.w - cells[0].w) <= 1 && !c.clipped), 'the four are equal and whole at ' + width + ' px: ' + JSON.stringify(cells));
        }
        await page.setViewportSize(wasFx);
      }
      // Put on: the clip plays on, the card shows the effect with Amount first, then its own controls by type
      const put = page.waitForResponse((r) => r.url().endsWith('/api/effects') && r.request().method() === 'POST');
      await page.click('#fxlist [data-put="fx-vignette.fs"]');
      assert.strictEqual((await put).status(), 200, 'Put on is taken');
      await fxName('fxname', 'Vignette');
      assert.strictEqual(await page.textContent('#fxchip'), 'On');
      assert((await get('/api/status')).player.path, 'the clip is still what plays');
      assert.deepStrictEqual(await page.$$eval('#fxctls > .ctl', (els) => els.slice(0, 2).map((e) => e.getAttribute('data-common') || 'input')), ['amount', 'input'],
        'Amount is the first control, then the filter\'s own (a filter that does not move has no Speed)');
      assert.strictEqual(await page.locator('#fx-half').count(), 0, 'the Half resolution switch is gone: Effect detail took its place');
      // Effect detail: one setting for the box, the size an effect works at. It applies on tap and is kept.
      {
        const det = (await get('/api/effects')).detail;
        assert.deepStrictEqual(det.choices, ['auto', 540, 720, 'full']);
        assert.strictEqual(det.value, det.default, 'nobody chose yet: the board\'s own default');
        assert.strictEqual(await page.inputValue('#fxdetailpick'), String(det.value), 'the picker shows what is in force');
        assert.deepStrictEqual(await page.$$eval('#fxdetailpick option', (els) => els.map((e) => e.textContent)),
          ['Automatic' + (det.default === 'auto' ? ' (recommended on this node)' : ''), '540 lines', '720 lines', 'Full']);
        assert(/fine patterns \(dots, lines, tiles\) look larger/.test(await page.textContent('#fxdetailnote')), 'the price in look is said');
        const lineIs = (re) => page.waitForFunction((src) => new RegExp(src).test((document.getElementById('fxworking') || {}).textContent || ''), re.source, { timeout: 20000 });
        const clip = (await get('/api/effects')).on.working.clip;
        assert(clip && clip.lines > 0 && clip.lines <= 540, 'the test clip is a small one: ' + JSON.stringify(clip));
        const other = det.value === 540 ? 720 : 540;
        const saved = page.waitForResponse((r) => r.url().endsWith('/api/effects/config') && r.request().method() === 'POST');
        await page.selectOption('#fxdetailpick', String(other));
        assert.strictEqual((await saved).status(), 200, 'a choice is sent as it is made');
        await lineIs(new RegExp('^Working at full size for this ' + clip.lines + 'p clip \\(it is within ' + other + ' lines\\)\\.$'));
        assert.strictEqual((await get('/api/effects')).detail.value, other);
        await page.reload();
        await go(page, 'shape/effect');
        await page.waitForSelector('#fxdetailpick', { timeout: 20000 });
        assert.strictEqual(await page.inputValue('#fxdetailpick'), String(other), 'the choice is kept');
        const full = page.waitForResponse((r) => r.url().endsWith('/api/effects/config') && r.request().method() === 'POST');
        await page.selectOption('#fxdetailpick', 'full');
        assert.strictEqual((await full).status(), 200);
        await lineIs(new RegExp('^Working at full size for this ' + clip.lines + 'p clip\\.$'));
        const back = page.waitForResponse((r) => r.url().endsWith('/api/effects/config') && r.request().method() === 'POST');
        await page.selectOption('#fxdetailpick', String(det.default));
        assert.strictEqual((await back).status(), 200);
        await pollFor(page, (want) => fetch('/api/effects').then((r) => r.json()).then((d) => d.detail.value === want), 15000, det.default);
        if (det.default === 'auto') await lineIs(/^Automatic: working at /);
        await fxName('fxname', 'Vignette');
      }
      assert.deepStrictEqual(await page.$$eval('#fxctls > .ctl[data-input]', (els) => els.map((e) => e.getAttribute('data-type'))),
        ['float', 'float', 'float', 'long', 'point2D', 'color'], 'its own inputs are drawn by type');
      assert.strictEqual(await page.locator('#fxlist [data-effect="fx-vignette.fs"] [data-off]').count(), 1, 'its row offers Off');
      const sent = page.waitForResponse((r) => r.url().endsWith('/api/effects/values'));
      await page.$eval('#fx-amount', (el) => { el.value = 0.4; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
      assert.strictEqual((await sent).status(), 200, 'a move of Amount is sent');
      await pollFor(page, () => fetch('/api/effects').then((r) => r.json()).then((d) => d.on && d.on.controls.amount === 0.4), 15000);
      // the MIDI buttons are beside what they drive (the owner's)
      for (const a of ['effect_amount', 'effect_prev', 'effect_toggle', 'effect_next', 'effect_control_1', 'effect_control_4']) {
        assert.strictEqual(await page.locator('#fxcard [data-midi="' + a + '"]').count(), 1, 'a MIDI button for ' + a);
      }
      assert.strictEqual(await page.locator('#fxctls [data-input="centre"] [data-midi], #fxctls [data-input="edge"] [data-midi]').count(), 0, 'a point and a colour have no knob');
      const small = await page.$$eval('#fxcard button, #fxcard select, #fxcard input[type=range], #fxcard input[type=search], #fxcard input[type=text]',
        (els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).map((e) => (e.getAttribute('aria-label') || e.textContent || e.id).slice(0, 30)));
      assert.deepStrictEqual(small, [], 'every control of the Effects card is at least 44 px high');
      await fitsPhone('Shape > Effect with an effect on');
      if (shots) await page.screenshot({ path: path.join(shots, '10-mix-effects.png'), fullPage: true });
      // a preset of this filter
      await page.fill('#fxpresetname', 'Soft');
      await page.click('#fxpresetsave');
      await page.waitForSelector('#fxpresets [data-preset="Soft"]', { timeout: 15000 });
      // The card's head has the name, Off, Previous and Next, and Amount is the first of its controls (what the
      // strip carried); the transport strip says an effect is on
      await fxName('fxname', 'Vignette');
      await page.waitForSelector('#fx-amount');
      await page.waitForFunction(() => /effect: Vignette/.test((document.getElementById('np') || {}).textContent), null, { timeout: 15000 });
      assert.strictEqual(await page.locator('#fxoff').count(), 1, 'Off is on the card while an effect is on');
      const stepped = page.waitForResponse((r) => r.url().endsWith('/api/effects/step') && r.request().postData() === '{"dir":1}');
      await page.click('#fxnext');
      assert.strictEqual((await stepped).status(), 200, 'Next on the card goes to the next effect');
      await fxName('fxname', 'Wash');
      // a generator shader takes the screen: the effect stays on, over it (D74), and the card goes on offering everything
      // (the effect's strip of before D72 is gone; the card on Shape > Effect is where its head is now)
      assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
      await page.waitForFunction(() => /Shader: Tide.*effect: Wash/.test((document.getElementById('np') || {}).textContent), null, { timeout: 20000 });
      await fxName('fxname', 'Wash');
      assert.strictEqual(await page.locator('#fxwhy').count(), 0, 'the card has no reason why none can go on: one is on, over the shader');
      assert.strictEqual(await page.locator('#fxoff').count(), 1, 'Off is on the card while an effect is on over a shader');
      assert(!(await page.isDisabled('#fxnext')), 'Next is offered over a shader');
      let over = null;                                                 // the worker's look at the picture under the effect comes once a second
      for (let i = 0; i < 40; i++) {
        over = await get('/api/effects');
        if (over.on && over.on.working.under === 'shader') break;
        await page.waitForTimeout(250);
      }
      assert.deepStrictEqual([over.available, over.on && over.on.id, over.on && over.on.working.under], [true, 'fx-wash.fs', 'shader']);
      assert(/over a shader and Vibes; Stop takes it off/.test(await page.textContent('#fxrule')), 'the card says the effect stays over a shader');
      await page.waitForFunction(() => /line shader/.test((document.getElementById('fxworking') || {}).textContent || ''), null, { timeout: 20000 });
      await fitsPhone('Shape > Effect with an effect on over a shader');
      await page.setViewportSize({ width: 320, height: 844 });         // the narrowest phone: no text runs out of its card
      await fitsOn(page, 'the Effect card at 320 with an effect on over a shader');
      await page.setViewportSize({ width: 390, height: 844 });
      // another effect is put on over the shader from the list, and the shader plays on under it
      assert(!(await page.isDisabled('#fxlist [data-put="fx-vignette.fs"]')), 'Put on is offered over a shader');
      await page.click('#fxlist [data-put="fx-vignette.fs"]');
      await fxName('fxname', 'Vignette');
      const st = (await get('/api/status')).player;
      assert.deepStrictEqual([st.shader, st.effect], ['nxlx-tide', 'fx-vignette'], 'the shader plays on under the new effect');
      // a clip again: an effect goes on and comes off with Off
      assert.strictEqual(await post('/api/play', { file: 'intro.mkv' }), 200);
      await page.waitForSelector('#fxlist [data-put="fx-wash.fs"]:not([disabled])', { timeout: 20000 });
      await page.click('#fxlist [data-put="fx-wash.fs"]');
      await page.waitForSelector('#fxoff', { timeout: 15000 });
      await page.click('#fxoff');
      await fxName('fxname', 'No effect is on');
      assert.strictEqual((await get('/api/effects')).on, null);
      assert.strictEqual(await post('/api/effects/presets', { action: 'delete', id: 'fx-vignette.fs', name: 'Soft' }), 200);
      assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
      await go(page, 'play/pads');
      await page.waitForSelector('.pads');
    }

    // A pad can hold a generator shader instead of a clip (D73): the pad editor offers Clip or Shader and then the
    // list; the pad says Shader and which; a tap shows it as choosing it on the Shaders page does; and a name of any
    // length stays inside the pad, at a phone's narrowest width too.
    {
      assert(await moduleIsOn('shaders'), 'the shaders module is on for the shader pad');
      await go(page, 'play/pads');
      await page.waitForSelector('.pads:visible');
      await page.click('text=Edit pads');
      await page.click('.pad >> nth=5');
      await page.waitForSelector('#padkind');
      assert(await page.isVisible('#padending'), 'the editor of an empty pad opens on Clip');
      assert.strictEqual(await page.getAttribute('#padkindclip', 'aria-pressed'), 'true');
      await page.click('#padkindshader');
      await page.waitForSelector('#padshaders .padpick');
      assert(!(await page.isVisible('#padending')), 'a shader has no ending to choose');
      assert(!(await page.isVisible('.sheet >> text=intro.mkv')), 'the clips are put away while the shaders show');
      await page.click('#padkindclip');
      assert(await page.isVisible('.sheet >> text=intro.mkv'), 'and come back with Clip');
      await page.click('#padkindshader');
      await page.click('#padshaders .padpick:has-text("Aurora")');
      await page.waitForSelector('.pad.shader');
      await page.click('text=Done editing');
      const shaderPad = page.locator('.pad >> nth=5');
      assert.strictEqual(await shaderPad.locator('.padkind').textContent(), 'Shader');
      assert.strictEqual(await shaderPad.locator('.t').textContent(), 'Aurora');
      assert.strictEqual(await shaderPad.getAttribute('title'), 'Shader: Aurora');
      assert.deepStrictEqual((await get('/api/pads')).banks[0].pads[5], { label: 'Aurora', file: '', shader: 'nxlx-aurora.fs' });
      await shaderPad.click();
      await page.waitForFunction(() => /Shader: Aurora/.test(document.getElementById('np').textContent), null, { timeout: 20000 });
      await page.waitForSelector('.pad.shader.on');
      assert.strictEqual((await get('/api/shaders')).playing.id, 'nxlx-aurora.fs');
      // its editor opens on Shader, with its own row marked
      await page.click('text=Edit pads');
      await shaderPad.click();
      await page.waitForSelector('#padshaders .padpick.on:has-text("Aurora")');
      assert.strictEqual(await page.getAttribute('#padkindshader', 'aria-pressed'), 'true');
      await page.click('.sheet >> text=Cancel');
      await page.click('text=Done editing');
      // a clip pad after it takes the screen, and the shader pad is no longer the one that is on
      await page.click('.pad >> nth=0');
      await page.waitForFunction(() => /intro/.test(document.getElementById('np').textContent), null, { timeout: 15000 });
      await page.waitForFunction(() => !document.querySelector('.pad.shader.on'));
      // The two together (D73 and D74): with an effect on over the clip, the shader pad's tap brings its shader up
      // under the effect. The pad is the one playing, Now playing names both, and the effect's strip still has Off.
      {
        assert.strictEqual(await post('/api/effects', { id: 'fx-wash.fs' }), 200);
        await page.waitForFunction(() => /effect: Wash/.test(document.getElementById('np').textContent), null, { timeout: 15000 });
        await shaderPad.click();
        await page.waitForFunction(() => /Shader: Aurora.*effect: Wash/.test(document.getElementById('np').textContent), null, { timeout: 20000 });
        await page.waitForSelector('.pad.shader.on');
        const both = (await get('/api/status')).player;
        assert.deepStrictEqual([both.shader, both.effect, both.shader_refused], ['nxlx-aurora', 'fx-wash', undefined]);
        await go(page, 'shape/effect');                                   // (the effect's strip is gone, D72: its Off is on the card)
        await page.waitForSelector('#fxoff', { timeout: 15000 });
        assert.strictEqual(await page.locator('#fxoff').count(), 1, 'Off is on the Effect card while the effect is on over the pad\'s shader');
        await go(page, 'play/pads');
        await page.waitForSelector('.pad.shader.on');
        assert.strictEqual(await page.locator('#padrefused').count(), 0, 'nothing is said under the pads: nothing was refused');
        await fitsPhone('Play > Pads with a shader pad playing under an effect');
        assert.strictEqual(await post('/api/effects', { off: true }), 200);
        await page.waitForSelector('.pad.shader.on');                    // the effect off: the pad's shader plays on, and is still the one playing
        await page.click('.pad >> nth=0');
        await page.waitForFunction(() => /intro/.test(document.getElementById('np').textContent), null, { timeout: 15000 });
        await page.waitForFunction(() => !document.querySelector('.pad.shader.on'));
      }
      // A pad's shader that the box's graphics chip refused is said where the pads are: one line under them, and
      // the pad marked. (The box's answer is given a refusal here: the harness's player refuses nothing.)
      {
        const message = "the player refused nxlx-aurora.fs: line 12: `oops' undeclared. The screen is black.";
        assert.strictEqual(await page.locator('#padrefused').count(), 0, 'nothing is said while nothing was refused');
        let refused = true;
        await page.route('**/api/status', async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          if (refused) body.player.shader_refused = { id: 'nxlx-aurora.fs', message, at: '2026-10-09 12:00:00' };
          await route.fulfill({ response, json: body });
        });
        await page.waitForSelector('#padrefused');
        assert.strictEqual(await page.textContent('#padrefused'), "A pad's shader was not shown. The node refused nxlx-aurora.fs: line 12: `oops' undeclared. The screen is black.");
        assert.deepStrictEqual(await page.$$eval('.pad', (els) => els.map((el, i) => (el.classList.contains('refused') ? i : -1)).filter((i) => i >= 0)), [5]);
        const fits = await page.evaluate(() => {
          const line = document.getElementById('padrefused').getBoundingClientRect(), pads = document.getElementById('pads').getBoundingClientRect();
          return { right: line.right, wide: window.innerWidth, page: document.documentElement.scrollWidth, under: line.top >= pads.bottom - 1 };
        });
        assert(fits.right <= fits.wide && fits.page <= fits.wide && fits.under, 'the refusal sticks out, or is not under the pads: ' + JSON.stringify(fits));
        refused = false;
        await page.waitForFunction(() => !document.getElementById('padrefused') && !document.querySelector('.pad.refused'));
        await page.unroute('**/api/status');
      }
      // Which pad is "the one playing": two pads with the same shader and different presets, only the one whose
      // preset is on is marked; and none while Vibes is the one showing that shader.
      {
        assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-aurora.fs' }), 200);
        assert.strictEqual(await post('/api/shaders/presets', { action: 'save', name: 'Slow', id: 'nxlx-aurora.fs' }), 200);
        assert.strictEqual(await post('/api/pads', { bank: 0, index: 6, label: 'Aurora slow', shader: 'nxlx-aurora.fs', preset: 'Slow' }), 200);
        assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
        await page.reload();
        await go(page, 'play/pads');
        await page.waitForSelector('.pad.shader >> nth=1');
        const marked = () => page.$$eval('.pad', (els) => els.map((el, i) => (el.classList.contains('on') && el.classList.contains('shader') ? i : -1)).filter((i) => i >= 0));
        const until = async (want, what) => {
          try { await page.waitForFunction((w) => JSON.stringify(Array.from(document.querySelectorAll('.pad')).map((el, i) => (el.classList.contains('on') && el.classList.contains('shader') ? i : -1)).filter((i) => i >= 0)) === w, JSON.stringify(want), { timeout: 20000 }); }
          catch (e) { throw new Error(what + ': the shader pads marked as playing are ' + JSON.stringify(await marked()) + ', expected ' + JSON.stringify(want)); }
        };
        await page.click('.pad >> nth=5');
        await until([5], 'the pad without a preset was tapped');
        await page.click('.pad >> nth=6');
        await until([6], 'the pad with the preset Slow was tapped');
        assert.strictEqual((await get('/api/status')).player.shader_preset, 'Slow');
        assert.strictEqual(await post('/api/vibes', { on: true }), 200);
        await pollFor(page, () => fetch('/api/status').then((r) => r.json()).then((s) => s.player.vibes === true && typeof s.player.shader === 'string'), 20000);
        await until([], 'Vibes is the one showing a shader');
        assert.strictEqual(await post('/api/vibes', { on: false }), 200);
        assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
        assert.strictEqual(await post('/api/shaders/presets', { action: 'delete', id: 'nxlx-aurora.fs', name: 'Slow' }), 200);
      }
      // a long label and a long shader name: nothing sticks out of the pad or of the page, at 320 and as it was
      assert.strictEqual(await post('/api/pads', { bank: 0, index: 6, label: 'Averyveryverylongshadernamewithnospaces', shader: 'nxlx-tide.fs' }), 200);
      const before = page.viewportSize();
      for (const width of [320, before.width]) {
        await page.setViewportSize({ width, height: before.height });
        await page.reload();
        await go(page, 'play/pads');
        await page.waitForSelector('.pad.shader >> nth=1');
        const out = await page.evaluate(() => Array.from(document.querySelectorAll('.pad')).map((el) => {
          const b = el.getBoundingClientRect(), t = el.querySelector('.t').getBoundingClientRect(), n = el.querySelector('.n').getBoundingClientRect();
          return { text: el.textContent, inside: t.right <= b.right + 0.5 && n.right <= b.right + 0.5 && t.bottom <= b.bottom + 0.5, page: document.documentElement.scrollWidth <= window.innerWidth };
        }).filter((x) => !x.inside || !x.page));
        assert.deepStrictEqual(out, [], 'a pad whose text sticks out at ' + width + ' px: ' + JSON.stringify(out));
      }
      assert.strictEqual(await post('/api/pads', { bank: 0, index: 5, label: '', file: '' }), 200);
      assert.strictEqual(await post('/api/pads', { bank: 0, index: 6, label: '', file: '' }), 200);
      assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);
      await page.reload();
      await go(page, 'play/pads');
      await page.waitForSelector('.pads:visible');
    }

    // A pad can hold an NDI source (D62, 2026-10-11): the pad editor's third kind. The harness has no NDI helper (as a
    // box where nobody ran the opt-in command), so the empty states are the box's own answers, and the source, the
    // saved pad and what plays are given to the page as the box would give them (the routes below).
    // WRITTEN AND SYNTAX-CHECKED ONLY when it was committed (no Playwright on the dev Mac).
    {
      const SRC = { id: '0123456789ab', name: 'STAGE-LAPTOP-WITH-A-LONG-NAME (Resolume Arena Output 1)', from: '192.168.100.200:5961' };
      const AWAY = { id: 'ba9876543210', name: 'CAMERA (Out)', from: '192.168.1.30:5961' };
      const NOTE = "A pad follows a sender's name at one machine's address, not the sender itself. Anyone on the network can announce a name, and an address can change hands. On a network you do not control, give the sender's address under NDI input.";
      const before = page.viewportSize();
      await page.setViewportSize({ width: 320, height: before.height });
      await go(page, 'play/pads');
      await page.waitForSelector('.pads:visible');
      await page.click('text=Edit pads');
      await page.click('.pad >> nth=7');
      await page.waitForSelector('#padkind');
      assert.deepStrictEqual(await page.$$eval('#padkind button', (bs) => bs.map((b) => b.textContent)), ['Clip', 'Shader', 'NDI source', 'Render cue'], 'the four kinds of pad (D94 added the render cue)');
      await page.click('#padkindndi');
      assert.strictEqual(await page.textContent('#padndioff'), 'NDI is off. Turn on NDI input in Setup, then give the pad a source.', 'with NDI off the editor says where to switch it on');
      assert(!(await page.isVisible('#padending')), 'an NDI source has no ending to choose');
      await fitsPhone('the pad editor on NDI source, NDI off');
      await page.click('.sheet button:text-is("Cancel")');
      assert.strictEqual(await post('/api/modules/inputs-ndi', { enabled: true }), 200);
      await page.reload();
      await go(page, 'play/pads');
      await page.waitForSelector('.pads:visible');
      await page.click('text=Edit pads');
      await page.click('.pad >> nth=7');
      await page.click('#padkindndi');
      await page.waitForSelector('#padndiempty');
      assert(/NDI is not set up on this node yet/.test(await page.textContent('#padndiempty')), 'a box without NDI set up says so in the editor');
      // a source on the network, one at an address the owner gave that is away, and two senders under one name
      await page.route('**/api/ndi', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        Object.assign(body, { setup: true, helper: true, runtime: { present: true, loaded: true, version: 'fake', problem: '' },
          sources: [SRC, { id: 'cccccccccccc', name: 'TWICE (Out)', from: '192.168.1.40:5961', twins: true }], allowed: [AWAY], addresses: ['192.168.1.30'] });
        await route.fulfill({ response, json: body });
      });
      await page.click('#padkindclip');
      await page.click('#padkindndi');
      await page.waitForSelector('#padndi .padndirow');
      assert.deepStrictEqual(await page.$$eval('#padndi .padndirow', (rs) => rs.map((r) => [r.getAttribute('data-ndi'), r.querySelector('.t.s').textContent, r.disabled])), [
        [SRC.id, '192.168.100.200:5961 · found by its announcement · on the network now', false],
        ['cccccccccccc', '192.168.1.40:5961 · found by its announcement · two senders use this name here: not for a pad', true],
        [AWAY.id, '192.168.1.30:5961 · an address the owner gave · not on the network now', false]], 'each source with where it comes from');
      assert.strictEqual(await page.textContent('#padndinote'), NOTE, 'the honest line about names');
      assert.strictEqual(await page.locator('#padndi input, #padndi textarea').count(), 0, 'nothing is typed into the pad: a source is chosen from the list');
      const sheetOut = await page.evaluate(() => { const box = document.querySelector('.sheet').getBoundingClientRect();
        return Array.from(document.querySelectorAll('#padkind *, #padndi *')).filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > box.right + 1 || r.left < box.left - 1); }).map((e) => e.textContent.slice(0, 40))
          .concat(document.documentElement.scrollWidth > window.innerWidth ? ['the page is wider than the phone'] : []); });
      assert.deepStrictEqual(sheetOut, [], 'text sticks out of the pad editor at 320 px: ' + JSON.stringify(sheetOut));
      // choosing it saves the id and nothing else of the source (the box's answer is given: the harness has no sender)
      const banks = (await get('/api/pads')).banks;
      banks[0].pads[7] = { label: SRC.name.slice(0, 40), file: '', ndi: SRC.id };
      let sent = null;
      await page.route('**/api/pads', async (route) => {
        if (route.request().method() === 'POST') sent = route.request().postDataJSON();
        await route.fulfill({ status: 200, json: { banks, ndi: { [SRC.id]: { name: SRC.name, from: SRC.from } } } });
      });
      await page.click('#padndi .padndirow >> nth=0');
      await page.waitForSelector('.pad.ndi');
      assert.deepStrictEqual(sent, { bank: 0, index: 7, label: SRC.name.slice(0, 40), ndi: SRC.id }, 'the pad is given the id, never a name or an address');
      await page.click('text=Done editing');
      const ndiPad = page.locator('.pad >> nth=7');
      assert.strictEqual(await ndiPad.locator('.padkind').textContent(), 'NDI');
      assert.strictEqual(await ndiPad.getAttribute('title'), 'NDI source: ' + SRC.name + ', from ' + SRC.from);
      const padOut = await page.evaluate(() => Array.from(document.querySelectorAll('.pad')).map((el) => {
        const b = el.getBoundingClientRect(), t = el.querySelector('.t').getBoundingClientRect(), n = el.querySelector('.n').getBoundingClientRect();
        return { text: el.textContent, inside: t.right <= b.right + 0.5 && n.right <= b.right + 0.5 && t.bottom <= b.bottom + 0.5, page: document.documentElement.scrollWidth <= window.innerWidth };
      }).filter((x) => !x.inside || !x.page));
      assert.deepStrictEqual(padOut, [], 'an NDI pad whose text sticks out at 320 px: ' + JSON.stringify(padOut));
      // the playing pad lights by the source's id, and a refusal is said under the pads as a shader's is
      let state = 'playing';
      await page.route('**/api/status', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (state === 'playing') Object.assign(body.player, { running: true, path: null, ndi: SRC.name, ndi_id: SRC.id });
        if (state === 'other') Object.assign(body.player, { running: true, path: null, ndi: 'ANOTHER (Out)', ndi_id: 'dddddddddddd' });
        if (state === 'refused') body.player.ndi_refused = { id: SRC.id, message: "NDI source '" + SRC.name + "' is not on the network now" };
        await route.fulfill({ response, json: body });
      });
      await page.waitForSelector('.pad.ndi.on');
      assert.strictEqual(await ndiPad.getAttribute('aria-pressed'), 'true');
      await page.waitForFunction(() => /^NDI: STAGE-LAPTOP/.test(document.getElementById('np').textContent));
      state = 'other';
      await page.waitForFunction(() => !document.querySelector('.pad.ndi.on'));
      state = 'refused';
      await page.waitForSelector('#padrefused');
      assert.strictEqual(await page.textContent('#padrefused'), "A pad's NDI source was not shown. NDI source '" + SRC.name + "' is not on the network now.");
      assert(await ndiPad.evaluate((el) => el.classList.contains('refused')), 'the pad is marked');
      await fitsPhone('Play > Pads with an NDI pad refused');
      state = 'none';
      await page.waitForFunction(() => !document.getElementById('padrefused') && !document.querySelector('.pad.refused'));
      // a press with the box's real answer (no helper here): the reason is said, in a sentence
      await ndiPad.click();
      await page.waitForFunction(() => /not allowed any more|NDI is not set up|not running|empty/i.test(document.getElementById('msg').textContent));
      // a guest sees such a pad as not available, and his tap is answered in place and never sent
      const guestToken = await page.evaluate(() => fetch('/api/devices/invite', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ name: 'NDI guest', role: 'view' }) }).then((r) => r.json()).then((d) => d.token));
      const guestCtx = await browser.newContext({ viewport: { width: 320, height: 700 } });
      const gp = await guestCtx.newPage();
      const asked = [];
      await gp.route('**/api/pads', (route) => route.fulfill({ status: 200, json: { banks } }));
      await gp.route('**/api/play', (route) => { asked.push(route.request().postData()); return route.continue(); });
      await gp.goto(base + '/#token=' + guestToken);
      await gp.waitForFunction(() => !!document.querySelector('main.ws'), null, { timeout: 15000 });
      await go(gp, 'play/pads');
      await gp.waitForSelector('.pad.ndi.na');
      const guestPad = gp.locator('.pad >> nth=7');
      assert.strictEqual(await guestPad.getAttribute('aria-disabled'), 'true');
      assert.strictEqual(await guestPad.locator('.padkind').textContent(), 'Operator');
      assert.strictEqual(await guestPad.locator('.t').textContent(), SRC.name.slice(0, 40), 'the label the operator gave; no address');
      assert.strictEqual(await guestPad.getAttribute('title'), 'This pad plays an NDI source. Ask an operator to start it.');
      await guestPad.click({ force: true });        // marked aria-disabled, which Playwright will not click by itself; a finger can
      await gp.waitForFunction(() => /This pad plays an NDI source\. Ask an operator to start it\./.test(document.getElementById('msg').textContent));
      assert.deepStrictEqual(asked, [], 'the guest\'s tap on an NDI pad is not sent');
      await guestCtx.close();
      await page.unroute('**/api/status');
      await page.unroute('**/api/pads');
      await page.unroute('**/api/ndi');
      assert.strictEqual(await post('/api/modules/inputs-ndi', { enabled: false }), 200);
      await page.setViewportSize(before);
      await page.reload();
      await go(page, 'play/pads');
      await page.waitForSelector('.pads:visible');
    }

    // A laptop (D72, changed 2026-10-10): Play is a desk. At 1366 px the pads and the library stand side by side
    // beside the rail, each in its phone's form, inside the window, and the Shaders screen is a tab beside them
    // with the whole width, where it has its own laptop form; the link from the pads to the Shaders screen is not
    // shown. From 1700 px the three share the page. On a very wide panel (1920 px) the Shaders column has the room
    // its own laptop form was written for: its library a column that scrolls by itself, what is playing and its
    // controls beside it and in view, the settings and controllers a third column. Nothing sticks out at any width.
    await page.setViewportSize({ width: 1366, height: 768 });
    assert.strictEqual(await post('/api/shaders/play', { id: 'nxlx-tide.fs' }), 200);
    await go(page, 'play/pads');
    await page.waitForSelector('#shadercontrols #shin-speed', { timeout: 20000, state: 'attached' });
    const deskNow = () => page.evaluate(() => {
      const r = (el) => { const b = el ? el.getBoundingClientRect() : { left: -1, right: -1, width: 0 }; return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; };
      const col = (id) => r(document.querySelector('main.ws > .desk > .deskcol[data-col="' + id + '"]'));
      return { side: r(document.getElementById('wsside')), pads: col('pads'), library: col('library'), shaders: col('shaders'), tabs: r(document.getElementById('wstabs')), sub: r(document.getElementById('wssub')),
        link: r(document.getElementById('shaderslink')), vibes: r(document.getElementById('vibes')), ctl: r(document.getElementById('shadercontrols')), vw: window.innerWidth };
    });
    {
      const desk = await deskNow();
      assert(desk.side.width > 0 && desk.side.right <= desk.pads.left && desk.pads.right <= desk.library.left && desk.library.right <= desk.vw,
        'on a laptop under 1700 px Play is the rail, then the pads and the library side by side, inside the window: ' + JSON.stringify(desk));
      assert(desk.shaders.width === 0 && desk.ctl.width === 0, 'the Shaders screen is not beside them there: it is a tab with the whole width: ' + JSON.stringify(desk));
      assert(Math.min(desk.pads.width, desk.library.width) >= 320, 'no column of the desk is narrower than a phone: ' + JSON.stringify(desk));
      assert(desk.tabs.width === 0 && desk.sub.width > 0 && desk.link.width === 0, 'no tabs at the foot, the tabs of the screens (the desk, Shaders) and no link to the Shaders screen: ' + JSON.stringify(desk));
      assert(desk.vibes.left >= desk.pads.left && desk.vibes.right <= desk.pads.right, 'the Vibes button is in the pads\' column: ' + JSON.stringify(desk));
    }
    await fitsPhone('Play at 1366 px');
    await go(page, 'play/shaders');
    await page.waitForSelector('#shadercontrols #shin-speed', { timeout: 20000 });
    {
      const one = await deskNow();
      assert(one.pads.width === 0 && one.library.width === 0 && one.shaders.width > 0 && one.shaders.right <= one.vw && one.ctl.left >= one.shaders.left && one.ctl.right <= one.shaders.right,
        'at 1366 px the Shaders tab has the whole width, with the playing shader\'s controls in it: ' + JSON.stringify(one));
    }
    await fitsPhone('Play > Shaders at 1366 px');
    await page.setViewportSize({ width: 1700, height: 900 });
    await go(page, 'play/pads');
    {
      const three = await deskNow();
      assert(three.pads.right <= three.library.left && three.library.right <= three.shaders.left && three.shaders.right <= three.vw && three.sub.width > 0 && three.ctl.left >= three.shaders.left,
        'from 1700 px the pads, the library and the shaders share the page, and the bar of tabs holds only the desk and Graphics (Graphics is a screen of its own, D129): ' + JSON.stringify(three));
      assert(Math.min(three.pads.width, three.library.width, three.shaders.width) >= 320, 'no column of the desk is narrower than a phone: ' + JSON.stringify(three));
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
    await go(page, 'play/shaders');
    await page.waitForSelector('#shadercontrols #shin-speed');
    await page.waitForSelector('#shaderdmxline');
    const lay = await page.evaluate(() => {
      const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
      const list = document.getElementById('shaderlist');
      return { lib: r('shadercard'), now: r('shadernow'), ctl: r('shadercontrols'), set: r('vibessettings'), remote: r('shaderremote'), vh: window.innerHeight,
        overflow: getComputedStyle(list).overflowY, listShown: list.clientHeight, listAll: list.scrollHeight };
    });
    assert(lay.lib.right <= lay.now.left && lay.now.right <= lay.set.left, 'three columns of the Shaders screen at 1920 px: library, stage, settings: ' + JSON.stringify(lay));
    assert(Math.abs(lay.ctl.left - lay.now.left) < 1 && lay.ctl.top >= lay.now.bottom, 'the controls are under what is playing, in the middle column');
    assert(Math.abs(lay.remote.left - lay.set.left) < 1, 'the controllers are under the settings');
    assert(lay.overflow === 'auto' && lay.listAll > lay.listShown, 'the library scrolls by itself: ' + JSON.stringify(lay));
    assert(lay.ctl.top < lay.vh && lay.lib.top < lay.vh, 'the playing shader\'s controls are in view without scrolling the library');
    for (const w of [900, 1100, 1200, 1366, 1600, 1700, 1920]) {
      await page.setViewportSize({ width: w, height: 768 });
      await page.waitForTimeout(150);
      await fitsPhone('Play > Shaders at ' + w + ' px');
    }
    await fitsCard('#shaderpage .card', 'Shaders screen on a laptop');
    assert.strictEqual(await post('/api/control', { action: 'stop' }), 200);

    // A laptop: every page of the Setup index this pass changed, as the box is at the end of this test, fits its cards and the
    // window (the Shaders page, Projection mapping and Room have their own steps)
    await page.setViewportSize({ width: 1366, height: 800 });
    await go(page, 'setup/index');                             // from wherever the last step left the panel
    await page.waitForSelector('#sysindex');
    const laptopRows = (await page.$$eval('.navname', (ns) => ns.map((x) => x.textContent))).filter((n) => !['Shaders and Vibes', 'Projection mapping', 'Room'].includes(n));
    for (const name of laptopRows) {
      await sys(name);
      await page.waitForTimeout(700);          // the page's own cards arrive after it opens
      await fitsOn(page, name + ' page at 1366');
    }
    // People and codes and the MIDI page are two columns on a laptop; a list that grows scrolls by itself
    await sys('People and codes');
    await page.waitForSelector('#devicelist');
    assert(await page.evaluate(() => { const a = document.getElementById('accesscard').getBoundingClientRect(), b = document.getElementById('devicescard').getBoundingClientRect(); return b.left > a.right - 2; }),
      'People and codes: the two cards are side by side on a laptop');
    // "A code from a controller" (D61) is in the left column, under "Let someone in", and the devices card is beside both
    await page.waitForSelector('#ctlcodecard #ctlcode-on');
    const cols = await page.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); return { a: r('accesscard'), c: r('ctlcodecard'), d: r('devicescard') }; });
    assert(Math.abs(cols.c.left - cols.a.left) <= 1 && Math.abs(cols.c.right - cols.a.right) <= 1, 'the controller code card is in the left column: ' + JSON.stringify(cols));
    assert(cols.c.top >= cols.a.bottom - 1, 'it is under Let someone in: ' + JSON.stringify(cols));
    assert(cols.d.left > cols.c.right - 2 && Math.abs(cols.d.top - cols.a.top) <= 1, 'the devices card is beside both, from the top: ' + JSON.stringify(cols));
    await fitsCard('#ctlcodecard', 'A code from a controller at 1366');
    await fitsOn(page, 'People and codes at 1366 with the controller code card');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('devicelist')).overflowY), 'auto', 'the device list scrolls by itself on a laptop');
    // Desktop width
    await page.setViewportSize({ width: 1280, height: 800 });
    await go(page, 'play/pads');
    await page.waitForSelector('.pads');
    if (shots) await page.screenshot({ path: path.join(shots, '5-desktop.png') });

    // The phone-width faults of the second batch, in the default look (Signal has its own step below)
    await titleBesideSwitch(TITLE_PAGES, [320, 360, 411, 481, 820], 'default look');
    await slidersApart([360, 411], 'default look');
    await modeShowsWhole([360, 411], 'default look');

    // ---- The look "Signal" (D54): chosen under System > Look, it restyles the whole panel; the default look, which
    // every step above ran in, never loads its fonts. The layout checks run again with it on: nothing sticks out at
    // 390 px, everything that can be tapped is 44 px at least (56 px on the Room screen), no text is under 13 px, every
    // text reads at 4.5 to 1 on what is behind it, and the title, the open tab and the focus ring take the area's
    // colour. This step comes last and puts the default look back.
    {
      assert(fontRequests.every((u) => u.indexOf(base + '/fonts/') === 0), 'a font was asked for somewhere other than the box: ' + fontRequests.join(', '));
      assert.strictEqual(await page.evaluate(() => document.documentElement.hasAttribute('data-style')), false, 'the default look has no style on the root element');
      const AREA = { room: 'rgb(255, 214, 10)', shaders: 'rgb(255, 79, 163)', clips: 'rgb(61, 220, 151)', mix: 'rgb(183, 140, 255)', system: 'rgb(122, 162, 255)' };
      await page.setViewportSize({ width: 390, height: 844 });
      for (const id of ['room', 'shaders', 'control-midi', 'projector']) assert.strictEqual(await post('/api/modules/' + id, { enabled: true }), 200, 'module ' + id);
      await post('/api/midi', { enabled: true });
      try { fs.writeFileSync(path.join(info.midi_dir, 'plug'), ''); } catch (e) { /* the page is checked without a controller drawn */ }
      await page.goto(base + '/');
      await page.waitForSelector('main.ws');
      await sys('Look');
      await page.waitForSelector('#lookthemes');
      assert((await page.locator('.swatch').count()) > 0, 'the default look offers accents');
      await page.click('#lookthemes button[data-theme="signal"]');
      await page.waitForSelector('html[data-style="signal"]');           // applies on tap, with no reload
      await page.waitForSelector('#lookareas');
      assert.strictEqual(await page.locator('.swatch').count(), 0, 'Signal has a colour per area, so no accent is offered');
      assert.strictEqual(await page.getAttribute('#lookthemes button[data-theme="signal"]', 'aria-pressed'), 'true');
      assert.deepStrictEqual((await get('/api/theme')).theme.name, 'signal', 'the box remembers the look');
      // the fonts come from the box itself, with the right type
      // (a face is fetched when something on the page first uses it; the page asks for both here, as a number would)
      const faces = await page.evaluate(() => Promise.all([document.fonts.load('900 44px Archivo'), document.fonts.load('500 16px "JetBrains Mono"')]).then((r) => r.map((x) => x.length)));
      assert.deepStrictEqual(faces, [1, 1], 'both typefaces load');
      assert(await page.evaluate(() => document.fonts.check('900 44px Archivo') && document.fonts.check('500 16px "JetBrains Mono"')), 'both typefaces are ready');
      const fontNames = fontRequests.map((u) => u.replace(base, '')).sort();
      assert(fontNames.includes('/fonts/archivo-latin.06fa7831.woff2') && fontNames.includes('/fonts/jetbrains-mono-500-latin.6c95bc2f.woff2'), 'both fonts are fetched from the box: ' + fontNames.join(', '));
      assert(fontRequests.every((u) => u.indexOf(base + '/fonts/') === 0), 'a font was asked for somewhere else: ' + fontRequests.join(', '));
      for (const f of ['/fonts/archivo-latin.06fa7831.woff2', '/fonts/jetbrains-mono-500-latin.6c95bc2f.woff2']) {
        const got = await page.evaluate((u) => fetch(u).then(async (r) => [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]), f);
        assert(got[0] === 200 && got[1] === 'font/woff2' && got[2] > 4000, f + ' is served by the box as a font: ' + JSON.stringify(got));
      }
      assert(/^"?Archivo/.test(await page.evaluate(() => getComputedStyle(document.querySelector('#syspage .syshead :is(h1, h2)')).fontFamily)), 'titles are set in Archivo');
      // The phone-width fixes in this look (the one the panel normally runs in): a long pad name is not cut in the middle of
      // a word, and the work filter is four equal columns on one row. Measured on what is drawn, at 360 and 411 px.
      {
        const wasSignal = page.viewportSize();
        assert.strictEqual(await post('/api/pads', { bank: 0, index: 10, label: 'Kaleidoscope', file: 'intro.mkv' }), 200);
        for (const width of [360, 411]) {
          await page.setViewportSize({ width, height: 900 });
          await go(page, 'play/pads');
          await page.waitForSelector('#pads .pad .t:text-is("Kaleidoscope")');
          const pad = await page.$eval('#pads .pad .t:text-is("Kaleidoscope")', (t) => { const r = document.createRange(); r.selectNodeContents(t); const c = getComputedStyle(t);
            return { lines: r.getClientRects().length, over: t.scrollWidth > t.clientWidth + 1, wrap: c.overflowWrap, brk: c.wordBreak, hy: c.hyphens, size: parseFloat(c.fontSize) }; });
          assert(pad.lines === 1 && !pad.over, 'Kaleidoscope is one line, not cut inside the word, in the Signal look at ' + width + ' px: ' + JSON.stringify(pad));
          assert(pad.wrap !== 'anywhere' && pad.brk !== 'break-all' && pad.hy === 'auto' && pad.size >= 13, 'a pad name is held to the same rules in the Signal look at ' + width + ' px: ' + JSON.stringify(pad));
          await go(page, 'shape/effect');
          await page.waitForSelector('#fxweight .segbtn');
          const cells = await page.$$eval('#fxweight .segbtn', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), w: Math.round(r.width), clipped: e.scrollWidth > e.clientWidth + 1 }; }));
          assert(cells.length === 4 && cells.every((c) => c.top === cells[0].top && Math.abs(c.w - cells[0].w) <= 1 && !c.clipped), 'All, Light, Medium and Heavy are four equal columns in the Signal look at ' + width + ' px: ' + JSON.stringify(cells));
        }
        assert.strictEqual(await post('/api/pads', { bank: 0, index: 10, label: '', file: '' }), 200);
        await page.setViewportSize(wasSignal);
        await sys('Look');
        await page.waitForSelector('#lookthemes');
      }
      // The second batch of phone-width faults in this look: the big title and its switch on one row, the Picture sliders apart, Mode whole.
      await titleBesideSwitch(TITLE_PAGES, [320, 360, 411, 481, 600, 820], 'Signal');
      await slidersApart([360, 411], 'Signal');
      await modeShowsWhole([360, 411], 'Signal');
      await page.setViewportSize({ width: 390, height: 844 });
      await sys('Look');
      await page.waitForSelector('#lookthemes');

      // Every screen, page and state in the list of tests/ui/signal-pages.js (the same list the pictures are taken
      // from), at 390 and at 1366 px in the dark and at 390 px in the light, each held to the rules of the look by
      // that file's check(): nothing sticks out, no word in capitals is cut and no sentence is in capitals, touch
      // targets (44 px; 56 px for what staff press on Room and Live), no text under 13 px, contrast 4.5 to 1, names
      // of clips keep their case, numbers in the number face, a state chip never in the area's colour, in the light
      // no line in an area's colour, slider fills, and the title block and the open tab in the area's colour.
      const signal = require('./signal-pages');
      const signalBad = [];              // every screen is looked at before the step fails, so one run names everything
      const st = { page, browser, base, info, width: 390, scale: 1, notes: [], contexts: [] };
      await signal.setUp(st);
      // The width sweep (D64, tests/ui/sweep.js): each of those screens, while it is open, is also resized through
      // every size class of the resizing study (320 to 1600 px wide, and three phones held sideways) and held to
      // the rules that keep a layout whole: no sideways scroll, nothing wider than the window or out of its card,
      // touch targets, no clipped or broken words on a button, the menus and the transport strip within reach. In Signal
      // it rides on the first round below; the default look has a round of its own once that look is back. Every
      // fault of every screen is collected, so one run names them all. What it costs is printed at the end.
      const sweep = require('./sweep');
      const sweepBad = [];
      const sweepCost = { screens: 0, measuring: 0, plainRound: 0 };
      const sweepHere = async (on, name, look) => {
        const began = Date.now();
        try { sweep.lines(await sweep.sweep(on, { signal: look === 'Signal' })).forEach((f) => sweepBad.push(look + ', ' + name + ': ' + f)); }
        catch (e) { sweepBad.push(look + ', ' + name + ' could not be swept: ' + e.message.split('\n')[0]); }
        await on.setViewportSize({ width: st.width, height: 844 }).catch(() => {});
        sweepCost.screens += 1;
        sweepCost.measuring += Date.now() - began;
      };
      const signalRound = async (label, light, swept) => {
        for (const p of signal.pages()) {
          try {
            const on = (await p.open(st)) || page;
            if (!p.quick) await on.waitForTimeout(1000);          // a page's own cards arrive after it opens
            const found = await signal.check(on, { area: p.area, desk: p.desk, light });
            if (found.length) signalBad.push('Signal, ' + p.name + label + ': ' + found.join('; '));
            if (swept) await sweepHere(on, p.name, 'Signal');
          } catch (e) { signalBad.push('Signal, ' + p.name + label + ' could not be looked at: ' + e.message.split('\n')[0]); }
          if (p.done) await p.done(st).catch((e) => signalBad.push('Signal, ' + p.name + label + ', putting back: ' + e.message.split('\n')[0]));
        }
      };
      await signalRound('', false, true);
      // The Room screen as staff use it: named group cards, source buttons with their labels and a result line were
      // on the screen that was checked (the built-in "Everything" card alone is not what staff see).
      await go(page, 'room/walls');
      await page.waitForSelector('#roomscreen');
      await page.waitForSelector('.room-group:has-text("Main wall")', { timeout: 8000 }).catch(() => {});
      const onRoom = await page.evaluate(() => ({ named: Array.prototype.filter.call(document.querySelectorAll('.room-group'), (g) => /wall/.test(g.textContent)).length,
        sources: document.querySelectorAll('.room-source').length, results: document.querySelectorAll('.room-result').length,
        labelled: Array.prototype.some.call(document.querySelectorAll('.room-source'), (b) => /Laptop|Console/.test(b.textContent)) }));
      if (onRoom.named < 2 || !onRoom.sources || !onRoom.results || !onRoom.labelled) signalBad.push('Signal, Room: the screen that was checked did not have two named groups, labelled source buttons and a result line: ' + JSON.stringify(onRoom)
        + ' projectors: ' + JSON.stringify(((await get('/api/projectors')).projectors || []).map((x) => [x.name, x.inputs.length, x.status && x.status.power]))
        + ' groups: ' + JSON.stringify(((await get('/api/room')).groups || []).map((g) => [g.name, g.projectors.length, g.inputs && g.inputs.length, g.state])));
      // On and Off are the two halves of one switch: the half in force is filled (On with the screen's colour)
      const halves = await page.evaluate(() => { const g = Array.prototype.filter.call(document.querySelectorAll('.room-group'), (x) => x.querySelector('.room-state.state-on') && x.getAttribute('data-id') !== 'all')[0];
        return g ? [getComputedStyle(g.querySelector('[data-action="on"]')).backgroundColor, getComputedStyle(g.querySelector('[data-action="off"]')).backgroundColor] : null; });
      if (halves) assert(halves[0] === AREA.room && halves[1] !== AREA.room, 'a group that is on has its On half in the Room colour: ' + JSON.stringify(halves));
      // All off is the danger red, never the screen's colour
      const allOff = await page.evaluate(() => { const b = document.getElementById('roomalloff'); return b ? getComputedStyle(b).backgroundColor : null; });
      if (allOff) assert.strictEqual(allOff, 'rgb(255, 59, 48)', 'All off is the danger red');
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return [document.activeElement.tagName, cs.outlineStyle, cs.outlineWidth, cs.outlineColor]; });
      assert(ring[1] === 'solid' && ring[2] === '3px' && ring[3] === AREA.room, 'the focus ring on Room is the area colour, 3 px: ' + JSON.stringify(ring));
      await go(page, 'play/pads');
      await page.waitForSelector('.pads');
      const liveTitle = await page.evaluate(() => { const t = document.getElementById('wstitle'), j = document.getElementById('wsjob'), bar = document.getElementById('wshead');
          return [t.tagName, t.textContent, getComputedStyle(t).textTransform, parseFloat(getComputedStyle(t).fontSize) >= 28, getComputedStyle(j).fontSize, /^Pads: /.test(j.textContent), getComputedStyle(bar).backgroundColor, getComputedStyle(t, '::before').content, getComputedStyle(t, '::after').content]; });
      assert.deepStrictEqual(liveTitle, ['H1', 'Play', 'uppercase', true, '15px', true, AREA.clips, 'none', 'none'], 'in Signal the title bar is a block of the area\'s colour with the area\'s name in large capitals (real text, nothing written by the stylesheet) and the screen\'s job small under it: ' + JSON.stringify(liveTitle));
      await go(page, 'shape/picture');
      await page.waitForSelector('#fliph');
      const moved = await page.evaluate(() => { const r = document.getElementById('mo'); if (!r) return null;
        const min = r.min === '' ? 0 : parseFloat(r.min), max = r.max === '' ? 100 : parseFloat(r.max);
        const was = r.value; r.value = String(min + (max - min) * 0.75); const v = parseFloat(r.value); r.dispatchEvent(new Event('input', { bubbles: true }));
        const out = [Math.round(1000 * (v - min) / (max - min)) / 10, parseFloat(getComputedStyle(r).getPropertyValue('--fill'))];
        r.value = was; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return out; });
      assert(moved && Math.abs(moved[0] - moved[1]) <= 0.2, 'a slider that is moved is filled up to where it is, at once: ' + JSON.stringify(moved));
      await sysIndex();
      await page.waitForSelector('.navrow .chip-ready, .navrow .chip-active, .navrow .chip-off');
      const subTitle = await page.evaluate(() => { const t = document.getElementById('wstitle'), j = document.getElementById('wsjob'); return [t.tagName, t.textContent, !j.hidden && /Find a setting/.test(j.textContent), document.querySelectorAll('h1').length]; });
      assert.deepStrictEqual(subTitle, ['H1', 'Setup', true, 1], 'the Setup index is headed by the title bar, with its job as the small line under the title, and has one heading: ' + JSON.stringify(subTitle));
      const active = await page.evaluate(() => { const c = document.querySelector('.navrow .chip-active'); return c ? [getComputedStyle(c).backgroundColor, getComputedStyle(c).color, c.textContent] : null; });
      if (active) assert.deepStrictEqual(active, ['rgb(0, 224, 255)', 'rgb(11, 11, 13)', 'Active'], 'Active is its own fixed colour, with the word');
      const setUpChip = await page.evaluate(() => { const c = document.querySelector('.navrow .chip-setup'); return c ? [getComputedStyle(c).backgroundColor, c.textContent] : null; });
      if (setUpChip) assert.deepStrictEqual(setUpChip, ['rgb(255, 149, 0)', 'Set up'], 'Set up is the orange that is not Room yellow (D57), with the word');
      const longNames = await page.$$eval('.navname', (ns) => ns.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent));
      assert.deepStrictEqual(longNames, [], 'a row name is cut off in capitals');
      // Projectors: every power state is on the page that was checked, each with its own chip and its own button
      await sys('Projectors');
      await page.waitForSelector('.proj-entry');
      const powers = await page.$$eval('.proj-entry', (rows) => rows.map((r) => { const b = r.querySelector('.proj-power');
        return [r.getAttribute('data-power'), getComputedStyle(r.querySelector('.lname'), '::after').content, b ? getComputedStyle(b).backgroundColor : '']; }));
      for (const want of ['on', 'off', 'warming up', 'cooling down', 'no answer']) {
        if (!powers.some((x) => x[0] === want)) signalBad.push('Signal, Projectors: no projector in the state "' + want + '" on the page that was checked: ' + JSON.stringify(powers));
      }
      const look = {};
      powers.forEach((x) => { look[x[0]] = x[1] + ' ' + x[2]; });
      assert.strictEqual(new Set(Object.values(look)).size, Object.keys(look).length, 'each power state has a chip and a button of its own: ' + JSON.stringify(look));
      // a reload: the server writes the style into the page, so it is there before any script runs
      const html = await page.evaluate(() => fetch('/').then((r) => r.text()));
      assert(/<html lang="en" data-style="signal">/.test(html), 'the page as served carries the style');
      // a laptop
      st.width = 1366;
      await page.setViewportSize({ width: 1366, height: 800 });
      await signalRound(' at 1366', false);
      // The place in the clip is on the strip of every screen, and the box moves it once a second: its fill follows
      // it at every moment, at each width (a bar along the strip's top edge under 1640 px, on the line from there).
      // A clip has to be playing for this to try anything: one is started if none is, and a frozen one is let go.
      await signal.go(page, 'play/pads');
      await page.waitForSelector('.pads');
      const nowPl = (await get('/api/status')).player || {};
      if (!(nowPl.duration > 0)) { assert.strictEqual(await post('/api/play', { file: 'tunnel.mkv' }), 200); await page.waitForTimeout(2500); }
      else if (nowPl.paused) { assert.strictEqual(await post('/api/control', { action: 'pause' }), 200); await page.waitForTimeout(1500); }
      for (const [w, more] of [[1920, false], [1366, false], [768, false], [390, false]]) {       // (it is never behind More)
        await page.setViewportSize({ width: w, height: 800 });
        if (more) await signal.stripOpen(page);
        const f = await signal.seekFill(page);
        if (!f.shown) signalBad.push('Signal, the strip at ' + w + ': the place in the clip is not shown');
        f.bad.forEach((b) => signalBad.push('Signal, the strip at ' + w + ' while the clip plays: ' + b));
        if (f.values < 2) signalBad.push('Signal, the strip at ' + w + ': the place in the clip stood still for three seconds, so its fill was not tried');
        if (more) await page.click('#wsmore');
      }
      // the light room
      st.width = 390;
      await page.setViewportSize({ width: 390, height: 844 });
      assert.strictEqual(await post('/api/theme', { name: 'signal-light', accent: null }), 200);
      await page.goto(base + '/');
      await page.waitForSelector('main.ws');
      assert.strictEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(242, 240, 234)', 'Signal light has the off-white page');
      await signalRound(' in the light', true);
      await go(page, 'room/scenes');
      await page.waitForSelector('#roomscreen');
      await page.keyboard.press('Tab');
      const ringLight = await page.evaluate(() => getComputedStyle(document.activeElement).outlineColor);
      assert.strictEqual(ringLight, 'rgb(11, 11, 13)', 'in the light the focus ring is the text colour (yellow on off-white would be lost)');
      await signal.closeOthers(st);
      if (st.notes.length) console.log('Signal, while setting screens up:\n  ' + st.notes.join('\n  '));
      if (signalBad.length && sweepBad.length) console.log('the width sweep, in Signal (the step fails on the rules of the look first):\n' + sweepBad.join('\n'));
      assert.deepStrictEqual(signalBad, [], 'in Signal:\n' + signalBad.join('\n'));
      // back to the default look, as the box was
      await sys('Look');
      await page.click('#lookthemes button[data-theme="dark-stage"]');
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-style'));
      assert((await page.locator('.swatch').count()) > 0, 'the default look offers accents again');
      // The width sweep in the default look, the one a box comes with: the same screens, opened once more. (Its
      // words are in the system's typeface, so widths here are those of the machine the test runs on.)
      {
        const began = Date.now(), notesBefore = st.notes.length;
        st.plain = true;
        for (const p of signal.pages()) {
          try {
            const on = (await p.open(st)) || page;
            if (!p.quick) await on.waitForTimeout(500);
            await sweepHere(on, p.name, 'the default look');
          } catch (e) { sweepBad.push('the default look, ' + p.name + ' could not be opened: ' + e.message.split('\n')[0]); }
          if (p.done) await p.done(st).catch((e) => sweepBad.push('the default look, ' + p.name + ', putting back: ' + e.message.split('\n')[0]));
        }
        await signal.closeOthers(st);
        st.plain = false;
        sweepCost.plainRound = Date.now() - began;
        if (st.notes.length > notesBefore) console.log('the default look, while setting screens up:\n  ' + st.notes.slice(notesBefore).join('\n  '));
      }
      console.log('width sweep: ' + sweepCost.screens + ' screens at ' + sweep.SIZES.length + ' sizes each; resizing and measuring took ' + (sweepCost.measuring / 1000).toFixed(1)
        + ' s, and the round in the default look ' + (sweepCost.plainRound / 1000).toFixed(1) + ' s in all (opening its screens included)');
      assert.deepStrictEqual(sweepBad, [], 'the width sweep (' + sweepBad.length + '):\n' + sweepBad.join('\n'));

      // ---- The Workspace shell with its rail, tabs and desks (D65, D72, tests/ui/shell.js), in the look a box comes
      // with and with every module on: every screen is reached by a press and with the keyboard at 390, 768 and
      // 1366 px, with the title bar, the open items, one heading, the columns that width has, the strip and the
      // cursor held on each; the tabs at the foot are there under 600 px, the rail and the tabs of the screens
      // from 600 px, the desks from 1200 px; each card is in the page once; what is typed survives a tab and a
      // resize; the strip is one line from 600 px (Speed and Loop on it from 1080 px, everything from 1640 px, the
      // rest behind More; the place in the clip never behind More, a bar along the strip's top edge under 1640 px)
      // and on a phone four buttons with More, with Speed and Loop on it and nowhere else; its
      // time and clip count are never broken and its name never under 180 px, in every look from 320 to 1920 px; an owner, a presenter and a guest
      // each have the screens and the columns they should, and a module that is off has no screen while the
      // owner's index keeps its row.
      {
        const ws = require('./shell');
        const began = Date.now();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base + '/');
        await page.waitForSelector('main.ws');
        const taps = await ws.reach(page, 'tap');
        const keys = await ws.reach(page, 'keys');
        const walked = await ws.tabWalk(page);
        await ws.menus(page);
        await ws.strip(page);
        {
          // Room at a desk (1440 x 900): Scenes and Guests stay in the page, so their names are not stuck (a stuck
          // name's band of page colour covered the Walls column beside them); Walls scrolls by itself and keeps its name
          await page.setViewportSize({ width: 1440, height: 900 });
          await go(page, 'room/scenes');
          await page.waitForSelector('.deskcol[data-col="guests"] > .deskhead');
          const pos = await page.evaluate(() => ['scenes', 'guests', 'walls'].map((c) => {
            const x = document.querySelector('.deskcol[data-col="' + c + '"] > .deskhead'); return x ? getComputedStyle(x).position : null; }));
          assert.deepStrictEqual(pos, ['static', 'static', 'sticky'], 'on Room at 1440 only the Walls name is stuck (scenes, guests, walls): ' + JSON.stringify(pos));
        }
        const call = (url, body) => page.evaluate(([u, b]) => fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(b || {}) }).then((r) => r.json().catch(() => ({}))), [url, body]);
        {
          // The keyboard's ring on the title bar can be seen in Signal, where the bar is the area's colour: the ring is
          // the bar's ink there, not the area's colour (it was the same colour as the bar)
          const was = (await page.evaluate(() => fetch('/api/theme', { credentials: 'same-origin' }).then((r) => r.json()))).theme || { name: 'dark-stage', accent: null };
          await call('/api/theme', { name: 'signal', accent: null });
          await page.reload();
          await page.waitForSelector('#nodesbtn');
          await page.focus('#nodesbtn');
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          const ring = await page.evaluate(() => {
            const b = document.activeElement, cs = getComputedStyle(b), bar = getComputedStyle(document.getElementById('wshead'));
            return { id: b.id, style: cs.outlineStyle, ring: cs.outlineColor, bar: bar.backgroundColor };
          });
          assert(ring.id === 'nodesbtn' && ring.style === 'solid' && ring.ring !== ring.bar, 'the focus ring on Nodes is not the title bar\'s colour in Signal: ' + JSON.stringify(ring));
          await call('/api/theme', { name: was.name, accent: was.accent || null });
          await page.reload();
          await page.waitForSelector('#wsmain');
        }
        // no text overruns on any screen at 320, 390, 600 and 768 px, on a phone held sideways and at the desk's
        // widths (1200, 1366, 1440 and 1920 px), in both looks, with long names in the box's answers (2026-10-09)
        const narrowBegan = Date.now();
        const narrowLooks = await ws.narrow(page, call, (url) => page.evaluate((u) => fetch(u, { credentials: 'same-origin' }).then((r) => r.json().catch(() => ({}))), url));
        console.log('text at narrow and at desk widths: ' + narrowLooks + ' looks at every screen with long names, in both looks, nothing overran (' + ((Date.now() - narrowBegan) / 1000).toFixed(1) + ' s)');
        await ws.seekBar(page);          // the place in the clip: a bar along the strip's edge under 1640 px, usable there and on the line
        const stripLooks = await ws.stripText(page, call, (url) => page.evaluate((u) => fetch(u, { credentials: 'same-origin' }).then((r) => r.json().catch(() => ({}))), url));
        console.log('the words on the strip: ' + stripLooks + ' looks, 320 to 1920 px in every look the box has, the time and the clip count whole and the name at its least width or more');
        const people = [];
        const person = async (name, role) => {
          const token = (await call('/api/devices/invite', { name, role })).token;
          const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
          people.push(c);
          const pg = await c.newPage();
          pg.on('pageerror', (e) => problems.push('shell, ' + name + ' pageerror: ' + e.message));
          pg.on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) problems.push('shell, ' + name + ': ' + m.text()); });
          await pg.goto(base + '/#token=' + token);
          return pg;
        };
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.goto(base + '/');
          await ws.roles({ owner: page, presenter: await person('Shell presenter', 'live'), guest: await person('Shell guest', 'view') }, call);
        } finally { for (const c of people) await c.close().catch(() => {}); }
        console.log('the Workspace shell: ' + taps + ' screens opened by a press and ' + keys + ' with the keyboard, at 390, 768 and 1366 px; the Tab key alone came to every menu item and the strip (' + JSON.stringify(walked) + ' stops); menus, desks, strip and roles held (' + ((Date.now() - began) / 1000).toFixed(1) + ' s)');
        await page.goto(base + '/');
        await page.waitForSelector('main.ws');
      }
      // ---- Nothing was lost in the move (D65, tests/ui/inventory.js): the controls an owner, a presenter and a guest
      // can reach on every screen, against the list taken from the panel before the shell
      // (tests/ui/fixtures/controls-before.json). That list was made on a machine with no player, so this runs on a
      // second box of the harness that has none; it holds the layout, the steps above hold what plays.
      // Two boxes on one machine cannot both listen for DMX and OSC (the same UDP ports): the first one is switched
      // off for the time of the inventory and put back as it was. Without that the second box refuses to switch them
      // on, and its pages show "Switch on" in place of their cards (inventory.prepare says so if it happens).
      {
        const ws = require('./shell');
        const inv = require('./inventory');
        const began = Date.now();
        const flag = (url, body) => page.evaluate(([u, b]) => fetch(u, b ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(b) } : { credentials: 'same-origin' }).then((r) => r.json().then((d) => [r.status, d.enabled])), [url, body]);
        const held = [], back = [];
        for (const url of ['/api/dmx', '/api/osc']) {
          if ((await flag(url))[1] !== true) continue;
          assert.deepStrictEqual(await flag(url, { enabled: false }), [200, false], 'the first box lets go of ' + url + ' for the inventory');
          held.push(url);
        }
        const bare = await startServer({ NXLX_HARNESS_NO_PLAYER: '1' });
        const base2 = 'http://127.0.0.1:' + bare.info.port, mine = [];
        try {
          const fresh = async () => { const c = await browser.newContext({ viewport: { width: 1366, height: 900 } }); mine.push(c); const pg = await c.newPage(); pg.on('pageerror', (e) => problems.push('inventory pageerror: ' + e.message)); return pg; };
          const owner = await fresh();
          await owner.goto(base2 + '/');
          await owner.waitForSelector('.pin');
          const paired = await owner.evaluate(([pin, name]) => fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ pin, name }) }).then((r) => r.status), [bare.info.pin, inv.OWNER]);
          assert.strictEqual(paired, 200, 'pairing with the box that has no player');
          await owner.goto(base2 + '/');
          await owner.waitForSelector('main.ws');
          const t2 = { page: owner, browser, base: base2, info: bare.info, width: 1366, scale: 1, notes: [], contexts: [], plain: true };
          await ws.inventory({ t: t2, log: (line) => console.log(line),
            open: async (token) => { if (!token) { await owner.goto(base2 + '/'); return owner; } const pg = await fresh(); await pg.goto(base2 + '/#token=' + token); return pg; } });
          if (t2.notes.length) console.log('the inventory, while setting up:\n  ' + t2.notes.join('\n  '));
        } finally {
          for (const c of mine) await c.close().catch(() => {});
          bare.p.kill();
          await new Promise((done) => { if (bare.p.exitCode !== null || bare.p.signalCode !== null) done(); else bare.p.once('exit', done); });      // its ports are free again
          for (const url of held) back.push([url].concat(await flag(url, { enabled: true }).catch((e) => [String(e.message).split('\n')[0]])));
        }
        assert.deepStrictEqual(back, held.map((url) => [url, 200, true]), 'the first box listens again after the inventory');
        console.log('the control inventory took ' + ((Date.now() - began) / 1000).toFixed(1) + ' s');
      }
      assert.strictEqual(await post('/api/modules/room', { enabled: false }), 200);
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    // ---- A theme of the owner's own (D60): a small file added on the Look page. One that cannot be read is refused in
    // plain words; a good one shows among the looks marked "yours", applies on tap (its radius, its sentence-case
    // titles and its two colours are on Room and on Live), can be saved as a file again, and is removed with a
    // question asked in place, the panel going back to the look it came with.
    {
      await page.setViewportSize({ width: 390, height: 844 });
      assert.strictEqual(await post('/api/modules/room', { enabled: true }), 200);
      await page.goto(base + '/');
      await page.waitForSelector('main.ws');
      await sys('Look');
      await page.waitForSelector('#lookthemes .looktile');
      // the pictures: each look in its own colours, type and case
      const tiles = await page.$$eval('#lookthemes .looktile', (ts) => ts.map((t) => { const art = t.querySelector('.lt-art'), ti = t.querySelector('.lt-title'), cs = getComputedStyle(ti);
        return [t.getAttribute('data-theme'), getComputedStyle(art).backgroundColor, cs.textTransform, cs.fontFamily.split(',')[0].replace(/"/g, ''), t.querySelectorAll('.lt-areas i').length, t.querySelector('.lt-btn').textContent, t.querySelector('.lt-chip').textContent]; }));
      const tile = {};
      tiles.forEach((x) => { tile[x[0]] = x.slice(1); });
      assert.deepStrictEqual(tile.signal, ['rgb(11, 11, 13)', 'uppercase', 'Archivo', 5, 'Play', 'Active'], 'Signal\'s picture: ' + JSON.stringify(tile.signal));
      assert.deepStrictEqual(tile['signal-light'].slice(0, 2), ['rgb(242, 240, 234)', 'uppercase']);
      assert.deepStrictEqual([tile['dark-stage'][0], tile['dark-stage'][1], tile['dark-stage'][3]], ['rgb(18, 18, 20)', 'none', 1], 'Dark stage\'s picture: ' + JSON.stringify(tile['dark-stage']));
      assert.strictEqual(await page.locator('#lookthemes .looktile.on[data-theme="dark-stage"] .lt-inuse').count(), 1, 'the look in use says so in words');
      assert.strictEqual(await page.locator('.lt-mine').count(), 0, 'nothing is marked "yours" before a theme is added');
      const wide = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      assert(wide[0] <= wide[1] + 1, 'the Look page is wider than a phone: ' + JSON.stringify(wide));
      const small = await page.$$eval('#lookcard .lt-title, #lookcard .lt-btn, #lookcard .lt-chip, #lookcard .lt-name span', (els) => els.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 13).length);
      assert.strictEqual(small, 0, 'text under 13 px in a look\'s picture');
      // An accent is offered only where it can be read on the look in use (the box refuses the others): on Dark stage
      // every swatch but the dark orange, on Light the dark orange alone; and each one offered is taken.
      const swatches = () => page.$$eval('.swatch', (ss) => ss.map((x) => x.getAttribute('aria-label').replace('Accent ', '')));
      assert.deepStrictEqual(await swatches(), ['#f59e0b', '#22d3ee', '#e879f9', '#a3e635', '#ffffff'], 'the accents offered on Dark stage');
      assert.strictEqual(await post('/api/theme', { name: 'dark-stage', accent: '#c2410c' }), 400, 'the box refuses an accent that cannot be read');
      await page.click('.looktile[data-theme="light"]');
      await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(244, 243, 239)');
      assert.deepStrictEqual(await swatches(), ['#c2410c'], 'the accents offered on Light');
      assert.strictEqual(await post('/api/theme', { name: 'light', accent: '#ffffff' }), 400);
      await page.click('.swatch');
      await page.waitForSelector('.swatch.cur');
      assert.deepStrictEqual((await get('/api/theme')).theme, { name: 'light', accent: '#c2410c' }, 'a swatch that is offered is taken');
      assert.strictEqual(await page.locator('#accentdropped').count(), 0);
      await page.click('.looktile[data-theme="dark-stage"]');          // the accent chosen for Light cannot be read on Dark stage: tapping the look must not be refused
      await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(18, 18, 20)', null, { timeout: 8000 });
      assert.deepStrictEqual((await get('/api/theme')).theme, { name: 'dark-stage', accent: null }, 'an accent that the next look cannot carry is left behind');
      const signalTheme = (await get('/api/theme')).available.filter((t) => t.id === 'signal')[0].look;
      const own = { id: 'browser-test', name: 'Browser test', style: 'signal', tokens: signalTheme.tokens, areas: Object.assign({}, signalTheme.areas, { room: '#ff8a65', clips: '#4dd0e1' }),
        states: signalTheme.states, design: { radius_control: 14, title_case: 'sentence' } };
      // one whose text cannot be read: refused, with the pair named, and nothing added
      const dim = Object.assign({}, own, { id: 'dim', name: 'Dim', tokens: Object.assign({}, own.tokens, { fg: '#555555' }) });
      await page.setInputFiles('#themepick', { name: 'dim.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dim)) });
      await page.waitForFunction(() => { const m = document.getElementById('themeresult'); return m && /err/.test(m.className) && /Text on the page is 2\.6 to 1; it needs 4\.5/.test(m.textContent); }, null, { timeout: 8000 });
      assert(/^This theme cannot be used: /.test(await page.textContent('#themeresult')), 'the refusal is said plainly: ' + await page.textContent('#themeresult'));
      assert.strictEqual(await page.locator('.looktile[data-theme="dim"]').count(), 0);
      // CSS in a theme never gets as far as the page
      await page.setInputFiles('#themepick', { name: 'css.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(Object.assign({}, own, { css: 'body{display:none}' }))) });
      await page.waitForFunction(() => /unknown keys: css/.test(document.getElementById('themeresult').textContent), null, { timeout: 8000 });
      await page.setInputFiles('#themepick', { name: 'huge.json', mimeType: 'application/json', buffer: Buffer.alloc(40000, 32) });
      await page.waitForFunction(() => /too large for a theme/.test(document.getElementById('themeresult').textContent), null, { timeout: 8000 });
      // a good one
      await page.setInputFiles('#themepick', { name: 'browser-test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(own, null, 2)) });
      await page.waitForSelector('.looktile[data-theme="browser-test"] .lt-mine:text-is("yours")', { timeout: 8000 });
      assert.strictEqual(await page.textContent('#themeresult'), 'Added Browser test. Tap it to use it.');
      assert.strictEqual(await page.evaluate(() => document.documentElement.hasAttribute('data-style')), false, 'adding a theme does not put it on');
      const mineTile = await page.$eval('.looktile[data-theme="browser-test"]', (t) => [getComputedStyle(t.querySelector('.lt-title')).textTransform, getComputedStyle(t.querySelector('.lt-btn')).backgroundColor, getComputedStyle(t.querySelector('.lt-btn')).borderTopLeftRadius, getComputedStyle(t.querySelector('.lt-areas i:nth-child(3)')).backgroundColor]);
      assert.deepStrictEqual(mineTile, ['none', 'rgb(255, 138, 101)', '12px', 'rgb(77, 208, 225)'], 'its picture shows its case, its radius and its two colours before it is tapped: ' + JSON.stringify(mineTile));
      // tap: it is the look, at once
      await page.click('.looktile[data-theme="browser-test"]');
      await page.waitForSelector('html[data-style="signal"]');
      await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--tk-r').trim() === '14px', null, { timeout: 8000 });
      assert.strictEqual((await get('/api/theme')).theme.name, 'browser-test');
      const seen = async () => page.evaluate(() => { const top = document.getElementById('wshead'), h1 = document.getElementById('wstitle'), tab = document.querySelector('#wstabs .btn.on'), plain = document.querySelector('#wstabs .btn:not(.on)');
          return [getComputedStyle(top).backgroundColor, getComputedStyle(h1).textTransform, h1.textContent, getComputedStyle(tab).backgroundColor, getComputedStyle(plain).borderTopLeftRadius, getComputedStyle(plain).minHeight]; });
      await go(page, 'room/scenes');
      await page.waitForSelector('#roomscreen');
      await page.waitForFunction(() => document.documentElement.getAttribute('data-area') === 'room');
      const onRoom = await seen();
      assert.deepStrictEqual(onRoom, ['rgb(255, 138, 101)', 'none', 'Room', 'rgb(255, 138, 101)', '14px', '56px'], 'Room in the owner\'s theme: its colour on the title bar and the open tab, sentence case, rounded: ' + JSON.stringify(onRoom));
      const roomBtn = await page.evaluate(() => { const b = document.querySelector('#roomscreen .btn'); return b ? [getComputedStyle(b).borderTopLeftRadius, b.getBoundingClientRect().height >= 55.5] : null; });
      if (roomBtn) assert.deepStrictEqual(roomBtn, ['14px', true], 'a button on Room is rounded and still 56 px: ' + JSON.stringify(roomBtn));
      await go(page, 'play/pads');
      await page.waitForSelector('.pads');
      await page.waitForFunction(() => document.documentElement.getAttribute('data-area') === 'clips');
      const onLive = await seen();
      assert.deepStrictEqual(onLive.slice(0, 5), ['rgb(77, 208, 225)', 'none', 'Play', 'rgb(77, 208, 225)', '14px'], 'Play in the owner\'s theme: ' + JSON.stringify(onLive));
      assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.pad')).borderTopLeftRadius), '14px', 'a pad is rounded');
      const html2 = await page.evaluate(() => fetch('/').then((r) => r.text()));
      assert(/<html lang="en" data-style="signal">/.test(html2), 'the page as served carries the style of the owner\'s theme');
      const css2 = await page.evaluate(() => fetch('/theme.css').then((r) => r.text()));
      assert(/^:root\{[^{}<>]*--tk-r:14px;[^{}<>]*\}$/.test(css2) && !/display|url\(/.test(css2), 'what the box serves for the theme is one block of variables: ' + css2.slice(0, 200));
      // a laptop: the pictures fit, and the theme is saved as a file that holds what was added
      await page.setViewportSize({ width: 1366, height: 800 });
      await sys('Look');
      await page.waitForSelector('.looktile[data-theme="browser-test"].on .lt-inuse');
      const wide2 = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth, document.querySelectorAll('#lookthemes .looktile').length]);
      assert(wide2[0] <= wide2[1] + 1 && wide2[2] === 7, 'the Look page on a laptop: ' + JSON.stringify(wide2));
      assert.strictEqual(await page.locator('.swatch').count(), 0, 'a theme with a colour per area offers no accent');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#themesave')]);
      assert.strictEqual(download.suggestedFilename(), 'nxlx-theme-browser-test.json');
      const saved = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      assert.deepStrictEqual([saved.id, saved.name, saved.areas.room, saved.design.radius_control, saved.design.title_case, saved.design.border_width], ['browser-test', 'Browser test', '#ff8a65', 14, 'sentence', 3], 'the saved file: ' + JSON.stringify(saved));
      // removing the look in use asks first, in place, and says what will happen
      await page.setViewportSize({ width: 390, height: 844 });
      await page.click('#themelist button[data-remove="browser-test"]');
      await page.waitForSelector('#confirmrow:has-text("Remove the theme Browser test from this node? It is the look in use: the panel goes back to Dark stage.")');
      await page.click('#confirmno');
      assert.strictEqual((await get('/api/theme')).theme.name, 'browser-test', '"Keep it" changes nothing');
      await page.click('#themelist button[data-remove="browser-test"]');
      await page.click('#confirmyes');
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-style') && !document.querySelector('.looktile[data-theme="browser-test"]'), null, { timeout: 8000 });
      assert.deepStrictEqual((await get('/api/theme')).theme, { name: 'dark-stage', accent: null }, 'the box is back on the look it came with');
      assert.strictEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(18, 18, 20)');
      assert.strictEqual(await page.locator('#themelist').count(), 0);
      assert.strictEqual(await page.textContent('#themeresult'), 'Removed Browser test.');
      assert.strictEqual(await post('/api/modules/room', { enabled: false }), 200);
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    {
      // The new panel beside this one (D155, tests/ui/next-frame.js): the switch in Setup and the way back, the four tabs,
      // the node button, the strip. On pages of its own, with this device's cookies, so this page is where it was.
      await require('./next-frame').check({ browser, base, cookies: await page.context().cookies() });
      console.log('new panel frame: the switch, the tabs, the node button, the strip');
    }

    {
      // Play of the new panel, the Live page (D156 to D158, tests/ui/next-live.js): the Now panel with More, banks of 16 pads,
      // tap and hold, the source selector, a real Guest. It puts back the pads, the transition and the volume it changed.
      await require('./next-live').check({ browser, base, cookies: await page.context().cookies() });
      console.log('new panel Play: the Now panel, 16 pads a bank, tap and hold, the source selector, a Guest');
    }

    {
      // Play of the new panel, the FX page (D160, tests/ui/next-fx.js): the slots the node reports, a slot's popup, On and
      // Off as Mix 0, Clear slot with its question, the chain faked as the New renderer's, the Strobe, a real Guest. It
      // takes its effect off and puts back the Strobe's settings and the guests' lock.
      await require('./next-fx').check({ browser, base, cookies: await page.context().cookies() });
      console.log('new panel Play, FX: the slots, the popup, Mix, Clear slot, the chain, the Strobe, a Guest');
    }

    {
      // The Library of the new panel (D159, tests/ui/next-library.js): the kinds, Add at the top, an item over the whole
      // panel, Play now, Add to a pad, Rename, Delete with its question, a real Guest. It deletes only the file it added,
      // and puts back the pad and the transition it changed.
      await require('./next-library').check({ browser, base, cookies: await page.context().cookies() });
      console.log('new panel Library: the kinds, Add, an item, Play now, Add to a pad, Rename, Delete, a Guest');
    }

    {
      // Control of the new panel (D161, tests/ui/next-control.js): what needs attention, the presets, each projector's On
      // and Off on the fake projectors, All on, All off with its question, a refusal, remote support, an Operator and a
      // real Guest. It removes its projectors, group and presets, and puts back the modules and the guests' lock.
      await require('./next-control').check({ browser, base, cookies: await page.context().cookies(), ports: info.projector_ports });
      console.log('new panel Control: what needs attention, the presets, the projectors, All off asked first, the roles');
      // Setup of the new panel, its Basics (D162, tests/ui/next-setup-basics.js): the two lists, Startup, Schedule, Updates
      // and System, the questions in place, the roles. It puts back the schedule, the start-up setting, the modules, its
      // devices and the guests' lock; the network is never touched.
      await require('./next-setup-basics').check({ browser, base, cookies: await page.context().cookies() });
      console.log('new panel Setup: Basics and Advanced, Startup, Schedule, Updates, System, the questions, the roles');
    }

    {
      // A file of the page that the box does not deliver (D68, tests/ui/delivery.js): asked for again, and said when it
      // still does not come. On a page of its own, whose console (the withheld files, by design) is not this test's.
      const fresh = async () => {
        const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
        const said = [];
        pg.on('console', (m) => said.push(m.text()));
        return { pg, said };
      };
      await require('./delivery').check({ info, base, page, fresh });
      console.log('files not delivered: asked for again, said when missing');
    }

    const csp = problems.filter((t) => /Content Security Policy|Refused to/i.test(t));
    assert.deepStrictEqual(csp, [], 'CSP violations: ' + csp.join('; '));
    assert.deepStrictEqual(problems, [], 'console problems: ' + problems.join('; '));
    console.log('panel browser test: OK');
  } catch (e) {
    failed = true;
    console.error('FAILED:', e.message, (e.stack || '').split('\n').filter(function (l) { return /panel.test.js/.test(l); }).slice(0, 2).join(' | '));
    try { await report(e); } catch (x) { console.error('(no report of the pages: ' + x.message + ')'); }
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    // wait for the harness to let go of its player (it stops mpv before it exits), so none is left when this ends
    await new Promise((done) => { if (server.exitCode !== null || server.signalCode !== null) done(); else { server.once('exit', done); setTimeout(done, 10000); } });
  }
  process.exit(failed ? 1 : 0);
})();
