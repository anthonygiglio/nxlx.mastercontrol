// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// Browser test of the new panel (D155 to D166): every tests/ui/next-*.js check, in turn, against one harness of its
// own (tests/ui/harness.py). The CI job panel-next-ui runs it beside panel-ui, which runs the classic panel's test
// (panel.test.js), so neither job comes near its time limit. Each check puts back what it changed.
// Run: node tests/ui/panel-next.test.js   (needs playwright and a Chromium)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');

const HEADERS = { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' };
// [file, what it covers]: in the order panel.test.js ran them before (D163)
const CHECKS = [
  ['next-frame', 'new panel frame: the switch, the tabs, the node button, the strip'],
  ['next-default', 'new panel by default (D178, D179): no classic paint on the way, the classic choice kept, a Pi 3 too, a rollback, pairing, remote support, a visit'],
  ['next-live', 'new panel Play: the Now panel, 16 pads a bank, tap and hold, the source selector, a Guest'],
  ['next-fx', 'new panel Play, FX: the slots, the popup, Mix, Clear slot, the chain, the Strobe, a Guest'],
  ['next-controls', 'new panel Play, Controls: each kind of control, the throttle, Save, presets, Reset, Audio-reactive, a Guest'],
  ['next-library', 'new panel Library: the kinds, Add, an item, Play now, Add to a pad, Rename, Delete, a Guest'],
  ['next-control', 'new panel Control: what needs attention, the presets, the projectors, All off asked first, the roles'],
  ['next-setup-basics', 'new panel Setup: Basics and Advanced, Startup, Schedule, Updates, System, the questions, the roles'],
  ['next-setup-basics-2', 'new panel Setup: Projectors, Presets, Users and access, Network, the back key, the way back from a classic visit'],
  ['next-setup-advanced', 'new panel Setup, Advanced: Output and effects, Audio and tempo, Shaders and Auto, the questions, the roles, every width'],
  ['next-setup-advanced-2', 'new panel Setup, Advanced: Inputs, Controllers and This node, the questions, the roles, every width'],
  ['next-shader-upload', 'new panel shader uploads (D177): the note of what is taken, each file\'s result, a corrected and a refused one, both places, two widths'],
  ['next-shader-paste', 'new panel Paste code (D183, D184): the button by role, the form, refusals at their field, Replace, the notes, the Non-commercial mark, three widths'],
  ['next-clip-verdict', 'new panel clip uploads (D180): the note of what is taken, how each clip will play, mixed verdicts, a real clip, two widths'],
  ['next-setup-advanced-3', 'new panel Setup, Advanced: Mapping and graphics, Other nodes, the questions, the roles, every width'],
  ['next-setup-gaps', 'new panel Setup keeps no empty room (D182): every page at every width and its popups, options directly under their choice, the focus kept in place only in view'],
  ['next-wide', 'new panel at every width: tablets, a laptop, phones, the seams, short frames that scroll, the safe areas, two older engines'],
  ['next-release', 'new panel bars in the open area\'s colour, the primary button in every look, and an open page that loads a new release at a calm moment only'],
  ['next-thumbs', 'new panel pictures of clips and stills (D166): pads, the Library, the selector, late and missing ones, every width and look; the Volume thumb; More on an upright tablet'],
  ['next-shader-thumbs', 'new panel pictures of shaders (D181): pads, the selector and the Library, a late one moves nothing, a phone and a laptop'],
  ['next-connect', 'new panel Connect (D174): one 6 digit code for every role, the message line, Locked out?, a scanned code, https-only, every width'],
  ['next-ask', 'new panel Ask to join (D176): asking, waiting, let in as each role, refused, run out, cancel, several requests, the Owner question, another Owner first, the switch, every width'],
  ['next-lean', 'new panel on a lean node (D179): a Pi 3 on the classic renderer, nothing it does not have offered, no request it would refuse; a standard node on the classic renderer'],
  ['next-handover', 'opening another node signed in (D132), from both panels: a real browser says which page the form came from, the links to a node do not'],
  ['next-home-screen', 'new panel saved to the Home Screen of an iPhone: the status bar style, the sticky place bar on a phone, and short windows on a phone on its side'],
];

(async () => {
  const server = spawn(process.env.PYTHON || 'python3', [path.join(__dirname, 'harness.py')], { cwd: path.join(__dirname, '..', '..'), stdio: ['ignore', 'pipe', 'inherit'] });
  // (a run that dies before the finally below still ends the harness, and with it its mpv)
  process.on('exit', () => { server.kill(); });
  let failed = false, browser = null;
  const started = Date.now();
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
    const r = await jar.request.post(base + '/api/pair', { data: { pin: info.pin, name: 'new panel test' }, headers: HEADERS });
    assert.strictEqual(r.status(), 200, 'the test device pairs with the PIN');
    const cookies = await jar.cookies();
    await jar.close();
    for (const [file, words] of CHECKS) {
      const at = Date.now();
      await require('./' + file).check({ browser, base, cookies, ports: info.projector_ports, midi: info.midi_dir, pin: info.pin });
      console.log(words + ' (' + Math.round((Date.now() - at) / 1000) + ' s)');
    }
    console.log('new panel: OK in ' + Math.round((Date.now() - started) / 1000) + ' s');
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
