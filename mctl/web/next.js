// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel (D155). The node's address opens it by default on every node, a Pi 3 too, and the classic panel
// (app.js) where a browser chose it (D178, D179). It leaves out what the node has not got, as the status says
// (status.modules, status.renderer; D179). The frame (the
// place bar with the node button, one status line, four tabs, Play, Library, Control and Setup, and the transport
// strip), Play's Live page (the Now panel with More, banks of 16 pads, the source selector of a pad; D156, D158),
// Play's FX page (the slots, their popup and the Strobe; D160), Play's Controls page (the controls of the shader that
// plays, its presets and Audio-reactive; D167), the Library (D159), Control (D161) and Setup (D162):
// Basics and Advanced in plain view, every Basics row a page here (D162, D163), and every Advanced row (D169, D170,
// D172); a row inside a page opens a page of the classic panel for one visit, for what is rare or drawn by hand. A
// device that is not paired gets the Connect screen here (D174): one 6 digit code for every role.
//
// No route here is new to the node. Every call is one the classic panel makes (the status has three fields more, D157
// and D179's modules, and the build of the panel's files, D168):
//   GET  /api/status                     once a second while the page is shown: what plays, the mix, this device
//   GET  /api/health                     every ten seconds: OK or CHECK on the node button, and why in the Nodes list
//   GET  /api/nodes                      when the Nodes list opens (Operator and Owner): the other nodes on the network
//   POST /api/control {action: stop}     Stop, after a hold
//   POST /api/control {action: pause}    Pause and Play, one button
//   POST /api/fade {seconds: 2}          Fade out and Fade in, one button; the node decides which (D75)
//   POST /api/blackout {on}              Blackout, after a hold
//   POST /api/handover/ticket            opening a node this node trusts signed in (D132), as the classic list does
//   GET  /api/pads                       the banks and their pads, when the page starts and every five seconds on Play
//   POST /api/play {pad: [bank, index]}  a tap on a pad
//   POST /api/pads {bank, index, ...}    Save and Clear in the source selector of a pad (an Operator's and an Owner's)
//   GET  /api/media, /api/shaders, /api/ndi    the lists of the selector, each when its kind is first opened
//   POST /api/mix {transition, duration} the transition and its time, under More
//   POST /api/control {action: volume}   the volume, under More
//   GET  /api/media, /api/shaders, /api/inputs, /api/ndi    the Library's lists (NDI for an Operator and an Owner)
//   POST /api/media/info {name}          what the node says of a clip or a still, when it is opened
//   POST /api/play {file | ndi | capture}, POST /api/shaders/play {id}    Play now in the Library
//   POST /api/media/upload?name=         Add, for clips and stills (the server's own route; the file is the body)
//   POST /api/shaders {action: upload | paste | delete}    Add, Paste code, and Delete of an added shader
//   POST /api/media/rename {name, new}, POST /api/media/delete {name}    Rename and Delete of a clip or a still
//   GET  /api/effects, /api/effects/chain, /api/strobe    FX, every two seconds while it is in view (the chain and the
//                                        Strobe for an Operator and an Owner)
//   POST /api/effects {id | off}, /api/effects/values {id, values, controls}    FX slot 1
//   POST /api/effects/chain {source: 1, slot, id | off | values | controls}    FX slots 2 and up (the New renderer)
//   POST /api/strobe {arm | rate | flash | way | colour}, /api/strobe/hold, /renew, /release    the Strobe (D134)
//   GET  /api/shaders, /api/sound        Controls, every two seconds while it is in view (the sound for an Operator and an Owner)
//   POST /api/shaders/values {id, values, controls}    Controls: a value as it moves, Reset
//   POST /api/shaders/preset {id, name}, /api/shaders/presets {action: save}    Controls: Preset, Save and Save as preset
//   POST /api/sound/map {on, input, source, rest, depth, smooth}    Controls: Audio-reactive, the node's one sound mapping
//   GET  /api/room, /api/projectors      Control, every two seconds while it is in view: the presets (the Room's scenes)
//                                        and each projector's state
//   POST /api/room/scene {scene}         a preset applied
//   POST /api/projector {id, action}     On and Off of a projector, All on and All off ({id: all}), Try again ({action: state})
//   GET  /api/modules                    Setup: which features are on (the schedule, Vibes)
//   GET  /api/autostart, POST /api/autostart, /api/autostart/test    Setup, Startup
//   GET  /api/schedule, POST /api/schedule {enabled, entries}         Setup, Schedule (sent whole, as the classic panel does)
//   POST /api/modules/scheduler {enabled: true}                        Setup, Schedule: the owner switches the feature on
//   GET  /api/system, POST /api/system/clock {epoch}, GET and POST /api/timezone    Setup: the node's clock and time zone
//   GET  /api/system/update, POST /api/system/update, /api/system/update/rollback, /api/system/update/upload?name=    Setup, Updates
//   POST /api/player/restart, /api/system/reboot, /api/system/poweroff, /api/access/screen, /api/logout    Setup, System
//   Setup, Advanced (D169, D170): the routes of each page are listed above its code (Output and effects, Audio and
//   tempo, Shaders and Auto; Inputs, Controllers, This node), and in the Setup part below
//
// The page is built in next.html; this file fills it and never writes markup (textContent only). A state change
// never adds a line: the status line, the strip and the tabs keep their size whatever they say.
(function () {
  'use strict';

  var PANEL_KEY = 'mctl.panel';             // this browser's choice of panel: "classic", "next" or none for the default (D178)
  var NODES_KEY = 'mctl.nodes.opened';      // the nodes this device opened before, shared with the classic panel
  var NODES_KEPT = 32;
  var HOLD_MS = 450;                        // how long Stop and Blackout are held
  var TABS = ['play', 'library', 'control', 'setup'];
  var NAMES = { play: 'Play', library: 'Library', control: 'Control', setup: 'Setup' };
  var WAITING = 'Waiting for the node...';
  var AWAY = 'No connection to the node. It keeps playing. Reconnecting...';
  var NO_NODE = 'No connection to the node';      // what a press is answered with while the node cannot be reached
  var CONNECTING = 'Connecting to the node...';   // the line as next.html has it

  function $(id) { return document.getElementById(id); }
  var root = $('nx');
  var S = { status: null, device: null, health: null, healthWhy: '', failures: 0, away: false, tab: 'play', msg: '', leaving: false, changed: 0 };

  // el('i', 'nx-m', 'text', { href: ... }): an element with a class, its words and its attributes
  function el(tag, cls, text, attrs) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    Object.keys(attrs || {}).forEach(function (k) { if (attrs[k] !== false && attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]); });
    return e;
  }
  function sentence(t) { t = String(t || ''); return t.charAt(0).toUpperCase() + t.slice(1); }
  function base(path) { return String(path || '').split('/').pop(); }

  // ---- the status line ----------------------------------------------------
  // state: what the node's state says (the connection lost, a read refused), not an answer to a press: never laid over
  function say(text, isErr, state) {
    var was = S.msg;
    S.msg = isErr ? sentence(text) : String(text || '');
    putLine($('nxstatus'), 'nx-status', S.msg, isErr, state ? null : {});
    // (Ask to join, D176: the notice laid over this line gives way to anything new for its reading time; an error
    // hides it for as long as it stands. The node button's word still says a device asks meanwhile)
    if (AJ && S.msg && (!state || S.msg !== was)) { AJ.quiet = Date.now() + AJ_QUIET_MS; ajNote(ajList()); }
  }
  // A message line keeps its room whatever it says: its words are in a span, cut with dots where they are long (the
  // whole in the title). An error that answers a press (src: the answer, a new object for each one) is read whole for
  // WHOLE_MS: its span is laid over what is under the line, wrapped (next.css, .nx-laid), and then goes back to its
  // cut line in place; nothing moves for it. An error drawn from the node's state (no src) stays in its line, so a
  // lasting one never covers the line under it. A new answer is written again even when its words are the same, so a
  // live region says it again.
  var WHOLE_MS = 8000;
  function putLine(line, cls, text, isErr, src) {
    if (!line) return;
    var t = String(text || ''), s = line.firstChild, fresh = !!src && src !== line.__src;
    line.__src = src || null;
    if (!t) { if (s) line.textContent = ''; }        // (an empty line holds nothing, so :empty still finds it)
    else {
      // an upload's answer of several files is a button in the line's own room: a tap, Enter or Space shows the next (D177)
      var tag = src && src.list && src.list.length > 1 ? 'BUTTON' : 'SPAN';
      if (!s || s.nodeType !== 1 || s.tagName !== tag || line.childNodes.length !== 1) {
        line.textContent = '';
        s = line.appendChild(tag === 'BUTTON' ? el('button', 'nx-said', null, { type: 'button' }) : el('span', 'nx-said'));
      }
      if (fresh) s.textContent = t; else setText(s, t);
    }
    // an upload's answer (src.keep, D177) is laid whole like an error, each time a tap shows another of its lines
    var lay = isErr || (!!src && !!src.keep), turned = !!src && !!src.keep && line.__shown !== t;
    line.__shown = t;
    var title = src && src.list ? src.list.join(' ') : t;
    if (line.title !== title) line.title = title;
    if ((fresh || turned) && lay && t) {
      line.__until = Date.now() + WHOLE_MS;
      clearTimeout(line.__timer);
      line.__timer = setTimeout(function () { if (line.__src === src) line.classList.remove('nx-laid'); }, WHOLE_MS);
    }
    var whole = !!src && lay && t && Date.now() < (line.__until || 0);
    var c = cls + (isErr && t ? ' nx-err' : '') + (whole ? ' nx-laid' : '');
    if (line.className !== c) line.className = c;
  }

  // ---- an ISF upload: what a place takes, and what the node did with each file (D177) ----
  // The words of a line: [text, isErr], or an upload's answer, whose `list` holds the count and then each file's
  // result; `at` is the one shown (a tap on the line shows the next, saidNext) and `bad` says which are refusals.
  function saidText(w) { return !w ? '' : w.list ? w.list[w.at] : w[0]; }
  function saidBad(w) { return !!w && (w.list ? !!w.bad[w.at] : !!w[1]); }
  function saidNext(w, draw) {
    if (!w || !w.list || w.list.length < 2) return;
    w.at = (w.at + 1) % w.list.length;
    draw();
  }
  // What an upload place takes, from the node's own limits (never numbers of the panel's): the kind of file, its
  // size and the places left. '' until the node has said.
  function isfNote(d, kind) {
    var lim = d && !d.why && d.limits;
    if (!lim || !lim.bytes) return '';
    var mine = (d.shaders || d.effects || []).filter(function (x) { return x && x.source === 'uploaded'; }).length;
    return 'ISF ' + kind + ' .fs, up to ' + Math.round(lim.bytes / 1024) + ' KB' +
      (lim.uploads ? ', ' + Math.max(0, lim.uploads - mine) + ' of ' + lim.uploads + ' places left' : '') + '.';
  }
  // One file's result: [text, refused]. Added, with what the node corrected and the controls it found, and when the
  // GPU looks at it; or the file's name and the reason it was refused.
  function isfResult(name, up, why) {
    var n = String(name).replace(/\.fs$/i, '');
    if (why) return [n + ': ' + why, true];
    var c = up && Array.isArray(up.corrected) ? up.corrected : [], k = up && typeof up.controls === 'number' ? up.controls : -1;
    return ['Added ' + n + '.' + (c.length ? ' Corrected: ' + c.join('; ') + '.' : '') +
      (k > 0 ? ' ' + plural(k, 'control') + '.' : k === 0 ? ' No controls.' : '') +
      (up && up.not_corrected ? ' Not corrected: ' + up.not_corrected + '.' : '') +
      (up && up.gpu === 'first play' ? ' Checked when first played.' : '') + picLater(up), false];
  }
  // An upload's picture (D181): said only when it waits for the screen to show nothing.
  function picLater(up) { return up && up.thumb_when === 'not playing' ? ' Picture when the node is not playing.' : ''; }
  // ---- a clip upload: what the Library takes, and how each clip will play on this node (D180) ----
  // What Add takes, from the node's own lists and limit (GET /api/media, limits): '' until the node has said.
  function mediaNote(d, kind) {
    var lim = d && d.limits, exts = lim && (kind === 'stills' ? lim.stills : lim.clips);
    if (!lim || !lim.max_upload || !Array.isArray(exts) || !exts.length) return '';
    var shown = exts.slice(0, 3).map(function (x) { return String(x).replace(/^\./, '').toUpperCase(); }).join(', ');
    var sounds = kind !== 'stills' && Array.isArray(lim.sounds) && lim.sounds.length > 0;
    return (kind === 'stills' ? 'Stills: ' : sounds ? 'Clips and sounds: ' : 'Clips: ') + shown + (exts.length > 3 ? ' and more' : '') +
      ', up to ' + megabytes(lim.max_upload).replace(/\.0 /, ' ') + '.';
  }
  // The first sentence of each of the node's notes (the clip's Info has them whole).
  function shortNotes(notes) {
    return (Array.isArray(notes) ? notes : []).map(function (n) { var t = String(n), i = t.indexOf('. '); return i > 0 ? t.slice(0, i + 1) : t; }).join(' ');
  }
  // One file's result: [text, refused]. A clip says how it will play here; a still or a sound only that it was added.
  function clipResult(name, up, why) {
    if (why) return [name + ': ' + why, true];
    var v = up && up.verdict, n = shortNotes(up && up.notes);
    return [name + ' added.' + (v === 'fine' ? ' Plays well on this node.' : v === 'note' ? ' Note: ' + n
      : v === 'heavy' ? ' Heavy for this node. ' + n : v === 'unreadable' ? ' The node could not read it as a clip.'
      : v === 'pending' ? ' Not checked yet; open it to see how it plays.' : '') + picLater(up), false];
  }
  // The answer of one upload of several files, one after another: the count first, then every file's result.
  function isfWords(results) {
    var bad = results.filter(function (r) { return r[1]; }).length, list = results.map(function (r) { return r[0]; });
    var flags = results.map(function (r) { return r[1]; });
    if (results.length > 1) {
      list.unshift((results.length - bad) + ' of ' + results.length + ' added' + (bad ? ', ' + bad + ' refused' : '') + '. Tap here to read each.');
      flags.unshift(bad > 0);
    }
    var w = [list[0], flags[0]];
    w.list = list; w.bad = flags; w.at = 0; w.keep = true;
    return w;
  }

  // ---- the node -------------------------------------------------------------
  // This device is not signed in here: the Connect screen is the way in (D174). One that was signed in on this page
  // (it logged out, or an Owner removed it) loads the page again, so nothing of the session is left under the screen.
  function notPaired() {
    if (S.leaving || S.connect) return;
    if (S.status) { S.leaving = true; location.replace('/next.html'); return; }
    showConnect();
  }
  // Every request has a number in the order it is sent; S.changed is the number of the last change (a POST). A status
  // asked for before it may hold what the node had before the change, so poll() leaves such an answer out.
  var asked = 0;
  // Answers are numbered in the order they come back (heard): "connected again" and "pads could not be read" are
  // put in order by these numbers, never by the clock, so two in the same millisecond keep their order.
  var heard = 0;
  // ms, if given: a request the node has not answered in that time is given up, and is answered as a lost connection.
  // keep: a POST that changes nothing a read shows (the Strobe's hold and its renewals, five a second), so the reads
  // asked before it are still drawn.
  // NET.out: the requests out now, but the status poll's (a new release waits for none to be out, D168)
  var NET = { out: 0 };
  function api(method, path, body, ms, keep) {
    // (on the Connect screen only the way in is asked; the timers of the panel ask nothing until it is paired)
    if (S.connect && path !== '/api/hello' && path !== '/api/pair' && !/^\/api\/access\/ask(\/wait|\/cancel)?$/.test(path)) return Promise.resolve({ ok: false, status: 401, data: {} });
    // (refused for the secure connection: nothing more is asked until the page is loaded again)
    if (S.secure) return Promise.resolve({ ok: false, status: 403, data: {} });
    var opts = { method: method, credentials: 'same-origin', headers: {} }, late = null;
    asked++;
    var counted = !(method === 'GET' && path === '/api/status'), done = false;
    var back = function () { if (counted && !done) { done = true; NET.out--; } };
    if (counted) NET.out++;
    if (method === 'POST') {
      if (!keep) S.changed = asked;
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-MCTL-Request'] = '1';
      opts.body = JSON.stringify(body || {});
    }
    if (ms && typeof AbortController === 'function') {
      var stop = new AbortController();
      opts.signal = stop.signal;
      late = setTimeout(function () { stop.abort(); }, ms);
    }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        clearTimeout(late);
        back();
        S.failures = 0;
        // back: whatever the line said about the lost connection (the away words, or a press that found no node) is
        // replaced, and the node button gets its word back
        if (S.away) { S.away = false; S.backAt = ++heard; if (S.msg === AWAY || S.msg === NO_NODE) say('Connected again.'); draw(); }
        if (r.status === 401) notPaired();
        // owner access only over the secure connection (D79): at the first status or later, when it is switched on
        if (r.status === 403 && path !== '/api/pair' && data && typeof data === 'object' && 'https' in data) secureOnly(data);
        return { ok: r.ok, status: r.status, data: data || {} };
      });
    }, function () {
      clearTimeout(late);
      back();
      S.failures++;
      if (S.failures >= 2 && !S.away) { S.away = true; say(AWAY, true, true); draw(); }
      return { ok: false, status: 0, data: { error: NO_NODE } };
    });
  }
  // A press: the result goes to the status line. A node that is slow to answer is said after a moment.
  function act(path, body, said) {
    var slow = setTimeout(function () { say(WAITING); }, 1500);
    return api('POST', path, body).then(function (r) {
      clearTimeout(slow);
      if (!r.ok) say(r.data.error || 'Something went wrong', true);
      else say(said(r.data));
      poll();
      return r;
    });
  }

  // Who may do what is the node's word (GET /api/status, "reach"); the node checks every request again.
  function reach() {
    if (S.status && S.status.reach) return S.status.reach;
    var d = S.device;
    if (!d) return 'watch';
    if (d.role === 'full') return 'owner';
    if (d.role === 'live') return d.remote ? 'presenter' : 'operator';
    return 'watch';
  }
  // What this node has (D179). The status names the modules that are on and those the node does not have (its board
  // does not run them, or they are not built yet: "none"); every other one is here and off. What the node does not
  // have is not offered at all, so nothing suggests it could be switched on; one that is here and off keeps its "off"
  // words. Before the first status everything counts as here. It is the node's word, never the board's name.
  var NOT_HERE = 'Not available on this node';
  function nodeHas(id) {
    var m = S.status ? S.status.modules : HAS.kept;
    return !(m && Array.isArray(m.none) && m.none.indexOf(id) >= 0);
  }
  // Which program draws (the status's renderer, D95): false only where the node says classic mpv draws now. What only
  // the New renderer has (FX slots after the first) is offered where it draws, and the node's own lists say the rest.
  function drawsNew() { var r = S.status && S.status.renderer; return !(r && r.drawing === 'classic'); }
  function canLive() { return !!S.device && (S.device.role === 'live' || S.device.role === 'full'); }
  function canGuest() { return reach() === 'guest'; }
  function staff() { var r = reach(); return (r === 'owner' || r === 'operator') && !(S.device && S.device.remote); }

  function nodeName() {
    var sys = (S.status && S.status.system) || {};
    return String(sys.name || '').replace(/^nxlx-/i, '') || sys.board || 'This node';
  }
  // OK or CHECK: the node's own health (its "overall"), and CHECK at once when its player is not running. Nothing is
  // said before the node has answered, or while it cannot be reached.
  function healthWord() {
    var pl = (S.status && S.status.player) || {};
    if (S.away) return '';                 // not reachable: what it last said about itself is not known to hold
    if (S.status && pl.running === false) return 'CHECK';
    if (!S.health) return '';
    return S.health.overall === 'ok' ? 'OK' : 'CHECK';
  }
  function healthWhy() {                   // the sentences of what is not well, as the node gives them
    var d = S.health || {}, out = [];
    [d.power, d.temperature, d.player, d.osc_open].concat(d.storage || [], d.projectors || []).forEach(function (p) {
      if (p && (p.state === 'warn' || p.state === 'bad') && p.text) out.push(String(p.text));
    });
    (d.helpers || []).forEach(function (x) {       // (the network helper is started on demand, and the node does not count it either)
      if (x && x.running === false && x.name !== 'nxlx-netd') out.push(String(x.label || x.name) + ': not running.');
    });
    return out;
  }
  function playingLine() {
    var pl = (S.status && S.status.player) || {};
    if (!S.status) return '';
    if (pl.running === false) return 'The player is not running.';
    var loaded = pl.loaded === undefined ? !!pl.path : pl.loaded === true;
    if (!loaded) return 'Nothing playing.';
    return 'Playing' + (pl.path ? ' ' + base(pl.path) : '') + (pl.paused ? ', paused' : '') + '.';
  }

  // ---- drawing what the node says -------------------------------------------
  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }
  function draw() {
    var st = S.status || {}, pl = st.player || {}, mix = st.mix || {};
    var word = healthWord(), name = nodeName(), nb = $('nxnode');
    var joins = ajList().length;               // (Ask to join, D176: a word on the button, seen from every screen)
    setText(nb, (joins ? 'Join · ' : '') + (word ? name + ' · ' + word : name));
    nb.setAttribute('aria-label', 'Nodes. Connected to ' + name + (word === 'OK' ? ', OK.' : word ? ', check it.' : '.')
      + (joins ? (joins === 1 ? ' A device asks to join.' : ' ' + joins + ' devices ask to join.') : ''));

    var live = canLive(), guest = canGuest();
    var loaded = pl.loaded === undefined ? !!pl.path : pl.loaded === true;
    $('nxstop').disabled = !(live || guest);
    setText($('nxpausel'), pl.paused || !loaded ? 'Play' : 'Pause');
    $('nxpause').disabled = !live || (!loaded && pl.replay === false);
    // the one fade button (D75): the node decides which way from what the screen is doing, and the words follow it
    var down = mix.fade === 'out' || !!mix.blackout;
    setText($('nxfadel'), down || mix.fade === 'in' ? 'Fade in' : 'Fade out');
    $('nxfade').disabled = !live;
    var black = $('nxblack');
    black.disabled = !(live || guest);
    black.setAttribute('aria-pressed', mix.blackout ? 'true' : 'false');
    setText($('nxblacks'), mix.blackout ? 'ON' : 'HOLD');
    if (!$('nxnodes').hidden) drawHere();
    drawHas();                             // (what the node has: before the parts that follow it)
    drawNow();
    drawPads();
    drawLib();
    if (L.item) drawItem();                // (a delete question says what plays now)
    drawFx();                              // (what a role may do there follows the node's word)
    drawSh();                              // (the same, and another shader on the screen is read at once)
    drawCtl();                             // (the same, and the health in Needs attention)
    drawSetup();                           // (which pages this role opens, and what each control there may do)
    drawAsks();                            // (a device that asks to join: the notice and an Owner's sheet, D176)
    areaColour();                         // (a look changed under the page keeps the bars right)
  }

  // One status request at a time: a poll asked for while one is out (the timer, or a press that wants the new state)
  // is made when that one has answered, so an older answer never lands after a newer one.
  var polling = false, pollAgain = false, pollSaid = '';
  function poll() {
    if (document.visibilityState === 'hidden' || S.leaving || S.connect || S.secure) return Promise.resolve();
    if (polling) { pollAgain = true; return Promise.resolve(); }
    polling = true;
    var mine = asked + 1;                  // the number api() gives this request
    return api('GET', '/api/status').then(function (r) {
      polling = false;
      if (pollAgain) { pollAgain = false; setTimeout(poll, 0); }
      // asked for before the last change was sent: it may say what was before the change (a Transition that was
      // just changed would come back for one poll). The poll after the change's answer, or the next one, says it.
      if (mine < S.changed) return;
      if (!r.ok) {
        // before the first answer the node's refusal is said (a node that is starting, an address it does not take):
        // the line must not stay on "Connecting". Not paired has the Connect screen; no connection has its own words.
        if (!S.status && r.status !== 401 && r.status !== 0) { pollSaid = sentence(r.data.error || 'The node did not answer as expected (' + r.status + ')'); say(pollSaid, true, true); }
        return;
      }
      var first = !S.status, mods = JSON.stringify(r.data.modules || null);
      S.status = r.data;
      S.device = r.data.device || null;
      // a module switched on or off (here or on another device): Setup's own list is read again (D179)
      if (!first && mods !== S.mods && T.mods) readMods();
      S.mods = mods;
      if (mods !== HAS.keptJson) {          // (kept for this node's next load, so its first screen is already its own)
        HAS.keptJson = mods;
        try { sessionStorage.setItem(HAS_KEY, mods); } catch (x) { /* storage blocked: the next load waits for the status */ }
      }
      draw();
      release();
      if (first) {
        if (!S.msg || S.msg === CONNECTING || S.msg === pollSaid) say('Ready.');
        askHealth(); loadPads(); if (S.tab === 'library') libLoad(); if (S.tab === 'control') ctlLoad(); if (shVisible()) shLoad();
        var early = T.early; T.early = null;
        if (S.tab === 'setup') { if (early && !T.page) setOpen(early[0], early[1]); else setLoad(true); }
      }
      else if (P.failed) loadPads();       // the pads could not be read: asked again at every poll until they are
    });
  }
  // ---- a new release of the panel ----------------------------------------------
  // The node says which files of the panel it serves now (the status's "build"); this page was served with the
  // build in its head. A page left open (the launcher's WebView, a web app on a Home Screen) never loads its files
  // again by itself, so when the two differ it loads itself again, at a calm moment only: no popup, More or question
  // open, no Setup page open, nothing held, pressed or scrolled in the last seconds, no field being typed in, no
  // request out and no press still working, no file being added, no Startup change waiting to be saved. It says so on
  // the status line first and loads RELOAD_SAY_MS later, if it is still calm and the node serves the panel's script.
  var PAGE_BUILD = (function () { var m = document.querySelector('meta[name="nxlx-build"]'), b = m ? m.getAttribute('content') : ''; return /^[\w.+-]{1,80}$/.test(b) && b !== '__BUILD__' ? b : ''; })();
  var RELOAD_SAY_MS = 2500, CALM_MS = 3000;
  var NEW_RELEASE = 'The node has a new release of the panel. Loading it...';
  var U = { said: 0, touched: 0, down: {}, checking: false };
  function touched(e) {
    U.touched = Date.now();
    var t = e.type, i;
    if (t === 'pointerdown') U.down[e.pointerId] = true;
    else if (t === 'pointerup' || t === 'pointercancel') delete U.down[e.pointerId];
    else if (t === 'keydown') U.down['k' + e.key] = true;
    else if (t === 'keyup') delete U.down['k' + e.key];
    // (a finger that scrolls ends its pointer with pointercancel: the touches are counted on their own)
    else if (t === 'touchstart') { for (i = 0; i < e.changedTouches.length; i++) U.down['t' + e.changedTouches[i].identifier] = true; }
    else if (t === 'touchend' || t === 'touchcancel') { for (i = 0; i < e.changedTouches.length; i++) delete U.down['t' + e.changedTouches[i].identifier]; }
  }
  ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'keyup', 'wheel', 'scroll', 'touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (t) {
    document.addEventListener(t, touched, { capture: true, passive: true });
  });
  window.addEventListener('blur', function () { U.down = {}; });
  function shown(e) { return !!e && e.getClientRects().length > 0; }
  function typing() {
    var a = document.activeElement, t = a && a.tagName;
    if (!a || a === document.body) return false;
    if (a.isContentEditable || t === 'TEXTAREA' || t === 'SELECT') return true;
    return t === 'INPUT' && !/^(range|checkbox|radio|button|submit|reset|color)$/.test(a.type);
  }
  function calm() {
    if (document.visibilityState === 'hidden' || S.leaving) return false;
    if (Object.keys(U.down).length || Date.now() - U.touched < CALM_MS) return false;
    if (Array.prototype.some.call(document.querySelectorAll('.nx-sheet'), function (s) { return !s.hidden; })) return false;
    if ($('nxmore').getAttribute('aria-expanded') === 'true') return false;
    if (Array.prototype.some.call(document.querySelectorAll('.nx-ask'), shown)) return false;
    if (typing() || L.adding || SB.held || SB.down) return false;
    // a Setup page open (its form may hold what was typed and not saved), a request out, a press still working
    if (T.page || NET.out > 0 || Object.keys(T.busy).length || Object.keys(C.busy).length) return false;
    var st = $('nxstsave');
    return !(st && shown(st) && !st.disabled);
  }
  function newBuild() {
    var b = S.status && S.status.build;
    return !!PAGE_BUILD && typeof b === 'string' && !!b && b !== PAGE_BUILD;
  }
  function release() {
    if (!newBuild()) { U.said = 0; return; }
    if (U.checking) return;
    if (!calm()) { U.said = 0; return; }
    if (!U.said || S.msg !== NEW_RELEASE) { U.said = Date.now(); say(NEW_RELEASE); return; }
    if (Date.now() - U.said < RELOAD_SAY_MS) return;
    // the node must serve the panel's script now (a node in the middle of its update may not): if it does not, the
    // page stays as it is and tries again at a later calm moment, RELOAD_SAY_MS after this one at the soonest
    U.checking = true;
    var got = function (ok) {
      U.checking = false;
      if (ok && newBuild() && calm()) { S.leaving = true; location.reload(); return; }
      U.said = Date.now();
    };
    fetch('/next.js', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { got(r.ok); }, function () { got(false); });
  }
  window.mctlRelease = { page: PAGE_BUILD, calm: calm };      // (for the browser test)

  function askHealth() {
    if (document.visibilityState === 'hidden' || S.leaving || !S.device) return Promise.resolve();
    return api('GET', '/api/health').then(function (r) {
      if (r.ok) { S.health = r.data; S.healthWhy = ''; draw(); return; }
      // not read: Needs attention says so in place of "Checking..." (the last answer, if any, still stands), and the
      // next try is the 10-second one
      S.healthWhy = (sentence(r.data.error || 'The health could not be read') + '.').replace(/\.\.$/, '.');
      drawCtl();
    });
  }

  // ---- the tabs -------------------------------------------------------------
  // The page's theme-color is the place bar's colour, as the look in use draws it, so a browser that colours its own
  // bars from it (Safari on an iPhone, Chrome on Android) shows the open area's colour there, not Play's.
  function areaColour() {
    var m = document.querySelector('meta[name="theme-color"]'), c = getComputedStyle($('nxplace')).backgroundColor;
    if (m && c && m.getAttribute('content') !== c) m.setAttribute('content', c);
  }
  function go(tab, focus) {
    if (TABS.indexOf(tab) < 0) tab = 'play';
    S.tab = tab;
    root.setAttribute('data-area', tab);
    document.documentElement.setAttribute('data-area', tab);      // (the status bar's room takes the place colour: .nx-sbar)
    areaColour();
    setText($('nxname'), NAMES[tab]);
    TABS.forEach(function (t) {
      var on = t === tab, b = $('nxtab-' + t);
      $('nx-' + t).hidden = !on;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    $('nxmain').scrollTop = 0;
    if (tab === 'library') { libLoad(); loadPads(); }      // (read again each time the tab is opened)
    fxShown();                             // FX is read while it is in view, and a Strobe held there is let go when it is not
    shShown();                             // Controls is read while it is in view, and its popup and question end when it is not
    ctlShown();                            // Control is read while it is in view, and a question there ends when it is left
    setShown();                            // Setup: the open page is read while it is in view; a question there ends when it is left
    hTab(tab);                             // (the back key's steps: a Setup page's is kept on Setup, D163)
  }
  $('nxtabs').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-tab]') : null;
    if (b) go(b.getAttribute('data-tab'));
  });
  $('nxtabs').addEventListener('keydown', function (e) {       // the arrows move along the tabs, Home and End to the ends
    var at = TABS.indexOf(S.tab), to = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (at + 1) % TABS.length;          // (Up and Down for the rail)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (at + TABS.length - 1) % TABS.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = TABS.length - 1;
    if (to < 0) return;
    e.preventDefault();
    go(TABS[to], true);
  });

  // From 1200 px the tabs are a rail on the left (next.css, D164): the tablist is put first in the panel then, so
  // the keyboard and a screen reader meet it first, as the eye does, and it says it is vertical; under 1200 it goes
  // back to the foot, under the strip.
  var railAt = window.matchMedia ? window.matchMedia('(min-width: 1200px)') : null;
  function railPlace() {
    var tabs = $('nxtabs'), rail = !!(railAt && railAt.matches), had = tabs.contains(document.activeElement) ? document.activeElement : null;
    if (rail && tabs.parentNode !== root) root.insertBefore(tabs, $('nxplace'));
    else if (!rail && tabs.parentNode !== $('nxfoot')) $('nxfoot').appendChild(tabs);
    if (rail) tabs.setAttribute('aria-orientation', 'vertical'); else tabs.removeAttribute('aria-orientation');
    if (had && document.activeElement !== had) had.focus({ preventScroll: true });
  }
  railPlace();

  // A web app saved to the Home Screen of an iPhone (J-202). The page starts under the status bar (its style is
  // "default", next.html), and iOS blurs the top of a page under the status bar unless a bar is pinned to the top
  // edge of the page. So there, and only on a phone (navigator.standalone, which only iOS has, and a screen under
  // 500 px on its short side: an iPad keeps the frame as it is), html gets data-home="phone" and next.css lays the
  // panel in the page with the place bar sticky at the top; nothing moves. The page is then in the flow, so an offset
  // iOS leaves after a turn (the page left scrolled down) would move the whole panel: it is put back to the top,
  // except while a field is typed in.
  var s0 = window.screen, home = navigator.standalone === true && !!s0 && Math.min(s0.width, s0.height) < 500;
  if (home) document.documentElement.setAttribute('data-home', 'phone');
  function homeTop() {
    var a = document.activeElement;
    var typed = a && (a.tagName === 'TEXTAREA' || a.isContentEditable || (a.tagName === 'INPUT' && !/^(range|checkbox|radio|button|submit|reset|file|color)$/.test(a.type)));
    if (!home || typed) return;
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
  }
  if (home) {
    ['resize', 'orientationchange', 'pageshow', 'scroll'].forEach(function (t) { window.addEventListener(t, homeTop); });
    // (iOS may leave the offset after a turn or a return with no scroll event: looked at again a little later)
    ['orientationchange', 'pageshow'].forEach(function (t) {
      window.addEventListener(t, function () { setTimeout(homeTop, 300); setTimeout(homeTop, 1000); });
    });
    document.addEventListener('focusout', function () { setTimeout(homeTop, 300); });      // (a field let go of, once its keyboard is down)
  }
  if (railAt) { if (railAt.addEventListener) railAt.addEventListener('change', railPlace); else if (railAt.addListener) railAt.addListener(railPlace); }

  // ---- back to the classic panel ----------------------------------------------
  // Every "Classic panel" control is a link to /#classic: the classic panel keeps the choice of itself when it is
  // opened that way, so the way back works even if this file did not start (D178). Here it is kept at the press too.
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('[data-classic]') : null;
    if (!a) return;
    try { localStorage.setItem(PANEL_KEY, 'classic'); } catch (err) { /* storage blocked: the link's own address does it */ }
  });

  // ---- the transport strip ------------------------------------------------------
  // A hold: the press must last HOLD_MS; let go sooner and the status line says to hold. From the keyboard Space or
  // Enter is held the same way. A press that comes with no pointer and no key (a screen reader's own activation)
  // cannot be held, so it is asked twice: the second within three seconds does it.
  function hold(btn, done, hint, twice) {
    var timer = null, armed = 0;
    function start() {
      if (btn.disabled || timer) return;
      btn.classList.add('nx-holding');
      // (looked at again when the hold is over: the button may have been disabled while it was held)
      timer = setTimeout(function () { timer = null; btn.classList.remove('nx-holding'); if (!btn.disabled) done(); }, HOLD_MS);
    }
    function end(tell) {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      btn.classList.remove('nx-holding');
      if (tell) say(hint());
    }
    btn.addEventListener('pointerdown', function (e) { if (!e.button) start(); });
    btn.addEventListener('pointerup', function () { end(true); });
    btn.addEventListener('pointerleave', function () { end(true); });
    btn.addEventListener('pointercancel', function () { end(false); });
    btn.addEventListener('blur', function () { end(false); });
    btn.addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (!e.repeat) start();
    });
    btn.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); end(true); } });
    btn.addEventListener('click', function (e) {
      if (e.detail !== 0 || btn.disabled) return;       // a pointer or a key: handled above
      if (Date.now() - armed < 3000) { armed = 0; done(); } else { armed = Date.now(); say(twice()); }
    });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  function blackoutOn() { return !!(S.status && S.status.mix && S.status.mix.blackout); }
  hold($('nxstop'), function () {
    act('/api/control', { action: 'stop' }, function () { return 'Stopped.'; });
  }, function () { return 'Hold Stop to stop.'; }, function () { return 'Press Stop again to stop.'; });
  hold($('nxblack'), function () {
    var on = !blackoutOn();
    act('/api/blackout', { on: on }, function () { return on ? 'Blackout is on. Hold Blackout again to restore the output.' : 'Output restored.'; });
  }, function () { return blackoutOn() ? 'Hold Blackout to restore the output.' : 'Hold Blackout to black out the screen.'; },
  function () { return blackoutOn() ? 'Press Blackout again to restore the output.' : 'Press Blackout again to black out the screen.'; });
  // The node answers what it did ({paused}, and {replayed} when it started the last clip again): another device may
  // have paused meanwhile, so the words and the label are the node's, not a guess from what the button said.
  $('nxpause').addEventListener('click', function () {
    act('/api/control', { action: 'pause' }, function (d) {
      var paused = d.paused === true;
      if (S.status && S.status.player) { S.status.player.paused = paused; if (d.replayed) S.status.player.loaded = true; draw(); }
      return paused ? 'Paused.' : 'Playing.';
    });
  });
  $('nxfade').addEventListener('click', function () {
    act('/api/fade', { seconds: 2 }, function (d) { return d.fade === 'in' ? 'Fading in over 2 s.' : 'Fading out over 2 s.'; });
  });

  // ---- the Nodes list -------------------------------------------------------------
  // One node at a time: the list shows the node this panel is connected to, then the nodes it found on the network
  // (GET /api/nodes, D127). Choosing another node does what the classic list does: it opens in a new tab over its
  // own secure connection, signed in where this node trusts it (D132), and with its own PIN otherwise. What the list
  // says comes from other devices on the network, so it is text only, and an address becomes part of a link only
  // when it is an id of 32 hex digits, a port from 1 to 65535 and a private IPv4 address.
  var NODES_WARN = 'If your device warns about a certificate, stop there: it is not one of your nodes, or it has changed.';
  var NODES_NOTE = 'A node opens in a new tab over its secure connection. One this node trusts opens signed in, without its PIN; the others ask for their own PIN. ' + NODES_WARN;
  var NODES_NOT_BUILT = 'this node does not hand devices to other nodes';
  var NODE_TIERS = { lean: 'Pi 3 class', standard: 'Pi 4', full: 'Pi 5 or computer' };
  var IOS_STANDALONE = navigator.standalone === true;
  function nodeId(x) { return typeof x === 'string' && /^[0-9a-f]{32}$/.test(x); }
  function nodePort(p) { return typeof p === 'number' && p % 1 === 0 && p >= 1 && p <= 65535; }
  function nodeHost(n) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(n.address || ''));
    if (!m) return null;
    var o = m.slice(1).map(Number);
    if (o.some(function (x) { return x > 255; }) || m.slice(1).some(function (x) { return x.length > 1 && x[0] === '0'; })) return null;
    var priv = o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
    return priv ? o.join('.') : null;
  }
  function nodeWhere(n) { return String(n.address) + (nodePort(n.port) && n.port !== 443 && n.port !== 80 ? ':' + n.port : ''); }
  function nodesMemory() {                 // {id: {address, port}}, only well-formed entries
    var out = Object.create(null);
    try {
      var m = JSON.parse(localStorage.getItem(NODES_KEY) || '{}');
      Object.keys(m && typeof m === 'object' ? m : {}).slice(0, NODES_KEPT).forEach(function (id) {
        var v = m[id];
        if (nodeId(id) && v && nodeHost(v) && nodePort(v.port)) out[id] = { address: v.address, port: v.port };
      });
    } catch (e) { /* nothing kept, or blocked: an empty memory */ }
    return out;
  }
  function nodesRemember(n) {
    if (!nodeId(n.id) || !nodeHost(n) || !nodePort(n.port)) return;
    try {
      var m = nodesMemory(), keep = {};
      keep[n.id] = { address: n.address, port: n.port };
      Object.keys(m).filter(function (id) { return id !== n.id; }).slice(0, NODES_KEPT - 1).forEach(function (id) { keep[id] = m[id]; });
      localStorage.setItem(NODES_KEY, JSON.stringify(keep));
    } catch (e) { /* private window: nothing kept */ }
  }

  // Opening a trusted node signed in (D132), as the classic panel does it: a tab named for the node is opened inside
  // the press with no opener; this node is asked for a one-time ticket bound to a secret only this page keeps; the
  // ticket and the secret go to the other node in a form posted to that tab, never in an address. Any refusal sends
  // the tab to the node's own address, where it asks for its PIN, and the line says why.
  var handing = null;
  function sayNodes(text, isErr) {
    var line = $('nxnodesmsg');
    if (!line) return;
    line.textContent = isErr ? sentence(text) : text;
    line.className = 'nx-note nx-msg' + (isErr ? ' nx-err' : '');
  }
  document.addEventListener('securitypolicyviolation', function (e) {
    if (!handing || e.effectiveDirective !== 'form-action') return;
    var x = handing;
    handing = null;
    try { x.w.close(); } catch (err) { /* already gone */ }
    sayNodes('This panel was opened before ' + x.name + ' joined. Reload the panel, then press Open again.', true);
  });
  function hex(bytes) { return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''); }
  function nodeHandOver(n, name, url, fromId) {
    var target = 'nxlx-' + n.id, w = null;
    try { w = window.open('', target); } catch (e) { w = null; }
    if (!w) { sayNodes('The browser did not open a new tab. Allow pop-ups for this panel, then press Open again.', true); return; }
    try { w.opener = null; } catch (e) { /* the browser did it */ }
    try { w.document.title = name; w.document.body.textContent = 'Signing in to ' + name + '...'; } catch (e) { /* not ours to write */ }
    sayNodes('Signing in to ' + name + '...');
    function pin(why) {
      sayNodes('Not signed in to ' + name + ', so it asks for its PIN: ' + why + '.', true);
      if (w.closed) return;                 // the person closed the tab: it is not opened again
      var a = el('a', null, null, { href: url, target: target, referrerpolicy: 'no-referrer', hidden: '' });      // (moving the tab from here would send this node's address as the Referer)
      document.body.appendChild(a);
      a.click();
      a.parentNode.removeChild(a);
    }
    var secret;
    try {
      var b = new Uint8Array(16);
      crypto.getRandomValues(b);
      secret = hex(b);
    } catch (e) { pin('this browser cannot make the one-time secret'); return; }
    if (!window.crypto || !crypto.subtle || typeof TextEncoder === 'undefined') { pin('this browser cannot make the one-time secret'); return; }
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)).then(function (d) {
      return api('POST', '/api/handover/ticket', { to: n.id, proof: hex(new Uint8Array(d)) });
    }).then(function (r) {
      if (!r.ok) return pin(String(r.data.error || 'this node could not hand you over'));
      var a = r.data && r.data.action;
      if (typeof a !== 'string' || !/^https:\/\/([a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(:\d{1,5})?\/handover$/i.test(a)) return pin('this node gave an address the panel does not use');
      if (!fromId) return pin('this node did not say who it is');
      nodesRemember(n);
      var f = el('form', null, null, { method: 'POST', action: a, target: target, enctype: 'application/x-www-form-urlencoded', hidden: '' });
      [['ticket', String(r.data.ticket || '')], ['secret', secret], ['from', fromId]].forEach(function (kv) {
        f.appendChild(el('input', null, null, { type: 'hidden', name: kv[0], value: kv[1] }));
      });
      handing = { w: w, name: name };
      setTimeout(function () { if (handing && handing.w === w) handing = null; }, 3000);
      document.body.appendChild(f);
      f.submit();
      f.parentNode.removeChild(f);
      sayNodes(name + ' is opening in its own tab.');
    }, function () { pin('this browser cannot make the one-time secret'); });
  }

  function words(lines) {                  // the left of a row: a name and its lines, [text, class]; the name's [text, '', title]
    var n = el('span', 'nx-n');
    lines.forEach(function (l, i) { if (l && l[0]) n.appendChild(el(i ? 'i' : 'b', i ? l[1] || null : null, l[0], i ? null : { title: l[2] || null })); });
    return n;
  }
  // An NDI name is "MACHINE (Source name)": the source name is what tells the sources of one machine apart, so a list
  // shows it as the row's name, and the machine on the line under it. Questions and messages keep the whole name.
  function ndiSplit(name) {
    var n = String(name || ''), m = /^(.+?) \((.+)\)$/.exec(n);
    return m && m[1].trim() && m[2].trim() ? [m[2].trim(), m[1].trim()] : [n, ''];
  }
  // the line under an NDI source's name: its state first, so a cut falls on the address, then the machine and the address
  function ndiLine(name, state, from) {
    return [].concat(state || []).concat([ndiSplit(name)[1], from]).filter(Boolean).join(' · ');
  }
  // The node this panel is connected to, kept current by the status poll while the list is open.
  function drawHere() {
    var box = $('nxnodeshere');
    if (!box) return;
    var sys = (S.status && S.status.system) || {}, word = healthWord();
    var temp = typeof sys.temp_c === 'number' ? Math.round(sys.temp_c) + ' °C' : '';
    var lines = [[nodeName()], [[location.host, sys.board, temp].filter(Boolean).join(' · '), 'nx-m'], [playingLine(), 'nx-m']];
    if (word === 'CHECK') healthWhy().forEach(function (t) { lines.push([t, 'nx-warn']); });
    var key = JSON.stringify([lines, word]);
    if (box.getAttribute('data-key') === key) return;       // nothing changed: nothing is drawn again
    box.setAttribute('data-key', key);
    box.textContent = '';
    var row = el('div', 'nx-row nx-here', null, { id: 'nxnodehere' });
    row.appendChild(words(lines));
    if (word) row.appendChild(el('span', 'nx-chip ' + (word === 'OK' ? 'nx-on' : 'nx-check'), word === 'OK' ? 'OK' : 'Check'));
    row.appendChild(el('span', 'nx-chip nx-on', 'Connected'));
    box.appendChild(row);
  }
  function otherRow(n, groupsId, groupsName, mem, ho, selfId) {
    var name = n.name || 'A node with no name', host = nodeHost(n);
    var conflict = groupsId[n.id] > 1 || groupsName[String(n.name || '').toLowerCase()] > 1;
    var was = mem[n.id] && (mem[n.id].address !== n.address || mem[n.id].port !== n.port) ? mem[n.id] : null;
    var state = conflict ? 'Two nodes answer as this one. Check them before opening either.'
      : n.https !== true ? 'No secure connection yet, so it is not opened from here.'
      : !host || !nodePort(n.port) || !nodeId(n.id) ? 'Its address is not one of this network, so it is not opened from here.' : '';
    var url = !state ? 'https://' + host + (n.port !== 443 ? ':' + n.port : '') + '/' : null;
    var signed = !!url && ho.may && n.carry === true, opens = !!url && !ho.carried;
    var how = !opens ? '' : signed ? 'Opens signed in, without its PIN' : ho.may ? 'Asks for its own PIN' : '';
    var id = 'nxnode-' + String(n.id).replace(/\W/g, '') + '-' + String(n.address).replace(/\W/g, '-');
    var row;
    if (opens && signed) {
      row = el('button', 'nx-row', null, { type: 'button', id: id, 'aria-label': 'Open ' + name + ' signed in, in a new tab' });
      row.addEventListener('click', function () { nodeHandOver(n, name, url, selfId); });
    } else if (opens) {
      row = el('a', 'nx-row', null, { id: id, href: url, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', 'aria-label': 'Open ' + name + ' in a new tab' });
      row.addEventListener('click', function () { nodesRemember(n); });
    } else row = el('div', 'nx-row', null, { id: id });
    row.appendChild(words([[name], [nodeWhere(n), 'nx-m'], [[NODE_TIERS[n.tier], n.version].filter(Boolean).join(' · '), 'nx-m'], [state, 'nx-warn'], [how],
      [was ? 'Its address changed: you opened it at ' + nodeWhere(was) + ' before.' : '', 'nx-warn']]));
    row.appendChild(state ? el('span', 'nx-chip nx-check', 'Check') : opens ? el('span', 'nx-chev', 'Open') : el('span', 'nx-chip', 'Listed'));
    return row;
  }
  function drawOthers(r) {
    var list = $('nxnodeslist'), note = $('nxnodesnote');
    if (!list) return;
    list.textContent = '';
    var line = function (text) { var d = el('div', 'nx-row'); d.appendChild(words([[''], [text]])); list.appendChild(d); };
    if (!r) return line('Looking for nodes on this network...');
    if (!r.ok) return line('The list could not be read from this node. Press Look again.');
    var d = r.data || {}, dv = d.discovery || {}, nodes = Array.isArray(d.nodes) ? d.nodes : [], mem = nodesMemory();
    var selfId = d.self && nodeId(d.self.id) ? d.self.id : null;
    var hv = d.handover && typeof d.handover === 'object' ? d.handover : {};
    var ho = { may: hv.may === true && !!selfId, carried: hv.carried === true };
    note.textContent = ho.carried ? 'This device came here from another node, so it opens other nodes from there. ' + NODES_WARN
      : NODES_NOTE + (ho.may && IOS_STANDALONE ? ' In the Home Screen app, a node opens in Safari and signs in there, not in this app.' : '')
      + (!ho.may && hv.why && hv.why !== NODES_NOT_BUILT ? ' ' + sentence(hv.why) + '.' : '');
    var groupsId = Object.create(null), groupsName = Object.create(null), seen = Object.create(null);
    nodes.forEach(function (n) {
      groupsId[n.id] = (groupsId[n.id] || 0) + 1;
      var k = String(n.name || '').toLowerCase(), at = k + ' ' + n.address;
      if (k && !seen[at]) { seen[at] = 1; groupsName[k] = (groupsName[k] || 0) + 1; }
    });
    nodes.slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)) || String(a.address).localeCompare(String(b.address)); })
      .forEach(function (n) { list.appendChild(otherRow(n, groupsId, groupsName, mem, ho, selfId)); });
    if (!dv.on) line('Looking for other nodes is off on this node.');
    else if (!nodes.length) line('No other node answers on this network.' + (dv.detail ? ' ' + dv.detail : ''));
    if (d.error) line(sentence(String(d.error)) + '.');
  }
  function lookForNodes() {
    drawOthers(null);
    api('GET', '/api/nodes').then(function (r) { if (!$('nxnodes').hidden) drawOthers(r); });
  }
  var nodesFrom = null;
  function nodesOpen(open) {
    var sheet = $('nxnodes'), body = $('nxnodesbody'), nb = $('nxnode');
    if (open === !sheet.hidden) return;
    nb.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) {
      sheet.hidden = true;
      body.textContent = '';
      (nodesFrom && nodesFrom.isConnected ? nodesFrom : nb).focus();
      nodesFrom = null;
      return;
    }
    nodesFrom = document.activeElement;
    body.textContent = '';
    if (isOwner()) {                          // (Ask to join, D176: always there for an Owner, so nothing moves)
      var j = el('button', 'nx-btn nx-nodesask', 'No device asks to join', { type: 'button', id: 'nxnodesask', disabled: 'disabled' });
      j.addEventListener('click', function () { nodesOpen(false); ajOpen(); });
      body.appendChild(j);
      ajNote(ajList());
    }
    body.appendChild(el('h3', 'nx-cap', 'This node'));
    body.appendChild(el('div', 'nx-rows', null, { id: 'nxnodeshere' }));
    if (staff()) {
      body.appendChild(el('h3', 'nx-cap', 'Other nodes on this network'));
      body.appendChild(el('div', 'nx-rows', null, { id: 'nxnodeslist' }));
      var again = el('button', 'nx-btn', 'Look again', { type: 'button', id: 'nxnodesagain' });
      again.addEventListener('click', lookForNodes);
      body.appendChild(again);
      body.appendChild(el('p', 'nx-note nx-msg', '', { id: 'nxnodesmsg', role: 'status' }));
      body.appendChild(el('p', 'nx-note', NODES_NOTE, { id: 'nxnodesnote' }));
    }
    sheet.hidden = false;
    drawHere();
    if (staff()) lookForNodes();
    askHealth();
    $('nxnodesclose').focus({ preventScroll: true });
  }
  $('nxnode').addEventListener('click', function () { nodesOpen($('nxnodes').hidden); });
  $('nxnodesclose').addEventListener('click', function () { nodesOpen(false); });
  // A popup's keys: Escape closes it, and Tab stays in it while it is open (past the last control it goes round to the first).
  function sheetKeys(sheet, close) {
    sheet.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      var f = Array.prototype.filter.call(sheet.querySelectorAll('button, a[href], select, input, textarea'), function (x) { return !x.disabled && x.getClientRects().length > 0; });
      if (!f.length) return;
      var a = document.activeElement, first = f[0], last = f[f.length - 1];
      if (e.shiftKey ? (a === first || !sheet.contains(a)) : (a === last || !sheet.contains(a))) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    });
  }
  sheetKeys($('nxnodes'), function () { nodesOpen(false); });

  // ---- Play: the Now panel ---------------------------------------------------------
  // What plays, a plain word for its state (Live, Paused, Stopped), the place in it and a line of 2 px for the same.
  // Every part has its room whatever it says: a change of state never adds a line. More opens Transition and Volume
  // under them, in place. The node says which transitions it has (mix.transitions) and how far the volume goes
  // (player.volume_max, D157); nothing is offered that the node does not name.
  var TRANSITIONS = { cut: 'Cut', dip: 'Dip to black', crossfade: 'Crossfade', 'wipe-from-left': 'Wipe from left', 'wipe-from-right': 'Wipe from right',
    'wipe-from-top': 'Wipe from top', 'wipe-from-bottom': 'Wipe from bottom', 'slide-left': 'Slide off left', 'slide-right': 'Slide off right',
    'slide-up': 'Slide off up', 'slide-down': 'Slide off down' };
  var TIMES = [0.5, 1, 2, 3, 5, 10];       // seconds a transition may take, as choices (the node takes 0.1 to 10)
  var LOCKED = 'The room is locked for a show: you can watch.';
  var WATCH_ONLY = 'This device can watch only.';
  function clock(sec) {
    if (typeof sec !== 'number' || !(sec >= 0)) return '--:--';
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function stem(file) { return base(file).replace(/\.[^.]+$/, ''); }
  function shaderNice(id) {                // a shader's file name as words, as the classic panel says it
    var t = String(id || '').replace(/\.fs$/, '').replace(/^nxlx-/, '').replace(/[-_]+/g, ' ').trim();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
  }
  function secs(n) { return (typeof n === 'number' ? String(Math.round(n * 10) / 10) : '?') + ' s'; }
  function transitionWord(name) { return TRANSITIONS[name] || String(name || ''); }
  function transitionSaid(mix) { return mix.transition ? transitionWord(mix.transition) + (mix.transition === 'cut' ? '' : ' ' + secs(mix.duration)) : ''; }
  function isLoaded(pl) { return pl.running !== false && (pl.loaded === undefined ? !!pl.path : pl.loaded === true); }
  function nowName(pl) {
    if (pl.running === false) return 'The player is not running';
    if (pl.test_pattern) return 'Test pattern';
    if (pl.test_tone) return 'Test tone';
    if (pl.capture) return 'Live input';
    if (pl.ndi) return typeof pl.ndi === 'string' ? pl.ndi : 'NDI input';
    if (typeof pl.shader === 'string') return shaderNice(pl.shader) || 'Shader';
    if (pl.stream) return String(pl.stream);
    if (pl.path) return stem(pl.path);
    return 'Nothing playing';
  }
  function canMix() { return canLive(); }        // POST /api/mix and the volume are the Operator's (and a presenter's); the node checks again
  var volTouched = 0, volWant = null, volBusy = false;
  function drawNow() {
    if (!S.status) return;
    var st = S.status, pl = st.player || {}, mix = st.mix || {}, loaded = isLoaded(pl);
    var name = nowName(pl), used = st.screen && typeof st.screen.used === 'string' ? st.screen.used.replace(/@.*$/, '').replace('x', '×') : '';
    setText($('nxtile'), used || 'Output');
    setText($('nxnowname'), name);
    $('nxnowname').title = name;
    // (a picture set out of sight on Setup, Output and effects, says so here in the place of Live, D169: the output is
    // black while something plays)
    var cue = !loaded ? '' : mix.opacity === 0 ? 'Opacity 0%' : typeof mix.size === 'number' && mix.size <= 1 ? 'Size ' + mix.size + '%' : '';
    setText($('nxnowstate'), !loaded ? 'Stopped' : cue ? cue + (pl.paused ? ', paused' : '') : pl.paused ? 'Paused' : 'Live');
    setText($('nxnowtc'), loaded && pl.duration > 0 ? clock(pl.position) + ' / ' + clock(pl.duration) : '--:-- / --:--');
    var part = loaded && pl.duration > 0 && pl.position >= 0 ? Math.min(1, pl.position / pl.duration) : 0;
    $('nxnowbar').style.width = (Math.round(part * 1000) / 10) + '%';
    // (#nxnownext, "Next: name": the node does not say what plays next yet, so the line keeps its room and stays empty)

    var may = canMix(), names = Array.isArray(mix.transitions) ? mix.transitions.map(String) : [];
    var others = names.filter(function (n) { return n !== 'cut' && n !== 'crossfade'; });
    [['nxtranscut', 'cut', 'Cut'], ['nxtransx', 'crossfade', 'Crossfade ' + secs(mix.duration)]].forEach(function (x) {
      var b = $(x[0]);
      b.hidden = names.indexOf(x[1]) < 0;
      b.disabled = !may;
      b.setAttribute('aria-pressed', mix.transition === x[1] ? 'true' : 'false');
      setText(b, x[2]);
    });
    $('nxtransx').title = mix.fallback ? sentence(String(mix.fallback)) : '';
    var more = $('nxtransmore'), key = others.join('|');
    if (more.getAttribute('data-key') !== key) {
      more.setAttribute('data-key', key);
      more.textContent = '';
      more.appendChild(el('option', null, 'Other', { value: '' }));
      others.forEach(function (n) { more.appendChild(el('option', null, transitionWord(n), { value: n })); });
    }
    more.hidden = !others.length;
    more.disabled = !may;
    var chosen = others.indexOf(mix.transition) >= 0 ? mix.transition : '';
    if (more.value !== chosen && document.activeElement !== more) more.value = chosen;
    more.classList.toggle('nx-on', !!chosen);
    var time = $('nxtranstime'), d = typeof mix.duration === 'number' ? mix.duration : 1;
    var times = TIMES.indexOf(d) < 0 ? TIMES.concat([d]).sort(function (a, b) { return a - b; }) : TIMES;
    if (time.getAttribute('data-key') !== times.join('|')) {
      time.setAttribute('data-key', times.join('|'));
      time.textContent = '';
      times.forEach(function (t) { time.appendChild(el('option', null, secs(t), { value: String(t) })); });
    }
    if (time.value !== String(d) && document.activeElement !== time) time.value = String(d);
    time.disabled = !may || mix.transition === 'cut';

    var vol = $('nxvol'), top = typeof pl.volume_max === 'number' && pl.volume_max > 0 ? pl.volume_max : 100;
    if (vol.max !== String(top)) vol.max = String(top);
    var tick = $('nxvoltick');      // (the mark at 100, the file's own level, where the slider goes past it)
    tick.hidden = top <= 100;
    tick.style.setProperty('--nx-p', String(Math.min(1, 100 / top)));
    vol.disabled = !may || pl.running === false;
    if (Date.now() - volTouched > 1500 && volWant === null && !volBusy) {      // not while a hand is on it
      var v = String(Math.round(typeof pl.volume === 'number' ? pl.volume : 100));
      if (vol.value !== v) vol.value = v;
      setText($('nxvolout'), v);
    }
  }
  function setMix(patch) {
    var mix = (S.status && S.status.mix) || {}, next = { transition: mix.transition, duration: mix.duration };
    Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
    act('/api/mix', next, function (d) {
      if (S.status && S.status.mix) { S.status.mix.transition = d.transition; S.status.mix.duration = d.duration; drawNow(); }
      return 'Transition: ' + transitionSaid(d) + '.';
    });
  }
  $('nxtrans').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-t]') : null;
    if (b && !b.disabled) setMix({ transition: b.getAttribute('data-t') });
  });
  $('nxtransmore').addEventListener('change', function () { var v = $('nxtransmore').value; $('nxtransmore').blur(); if (v) setMix({ transition: v }); });
  $('nxtranstime').addEventListener('change', function () { var v = parseFloat($('nxtranstime').value); $('nxtranstime').blur(); if (v > 0) setMix({ duration: v }); });
  // The volume: one request at a time, and the last place of the slider is the one that is sent.
  function volSend() {
    if (volBusy || volWant === null) return;
    var v = volWant;
    volWant = null;
    volBusy = true;
    api('POST', '/api/control', { action: 'volume', value: v }).then(function (r) {
      volBusy = false;
      volTouched = Date.now();
      if (!r.ok) say(r.data.error || 'Something went wrong', true); else say('Volume ' + v + '.');
      if (volWant !== null) volSend();
    });
  }
  $('nxvol').addEventListener('input', function () {
    var v = parseInt($('nxvol').value, 10);
    volTouched = Date.now();
    setText($('nxvolout'), String(v));
    volWant = v;
    volSend();
  });
  // More (under 760 px): a box over the top of the pads, from the line under Live and FX and the banks, which it
  // leaves free. Less, Escape and a tap anywhere else close it; a tap on the pads or FX that closes it does nothing
  // else, so a pad under the finger is not played by it, while the strip, the tabs and that line act at once (D164).
  function playPage() {                    // the part of Play under the line of Live, FX and Controls: the pads, FX or Controls
    return $('nxpadbox').getClientRects().length ? $('nxpadbox') : !$('nxm-fx').hidden ? $('nxm-fx') : $('nxm-controls');
  }
  function morePlace() {
    var now = $('nxnow'), box = $('nxmorebox'), pads = $('nxpadbox').getClientRects().length > 0, at = pads ? $('nxpadbox') : playPage();
    box.style.setProperty('--nx-moretop', Math.round(at.getBoundingClientRect().top - now.getBoundingClientRect().top) + 'px');
    box.style.removeProperty('--nx-moremin');
    // (a row of pads the box covers in part is covered whole, so no pad's name shows under its edge (a tablet upright
    // has tall pads): the box is made as tall as the foot of the lowest pad it reaches. The pads do not move)
    if (!pads || box.hidden || !box.getClientRects().length) return;
    var b = box.getBoundingClientRect(), low = b.bottom;
    Array.prototype.forEach.call($('nxpads').children, function (p) {
      var r = p.getBoundingClientRect();
      if (r.height && r.top < b.bottom - 0.5 && r.bottom > low) low = r.bottom;
    });
    if (low > b.bottom + 0.5) box.style.setProperty('--nx-moremin', Math.ceil(low - b.top) + 'px');
  }
  function moreSet(open, focus) {
    $('nxmorebox').hidden = !open;
    if (open) morePlace();
    $('nxmore').setAttribute('aria-expanded', open ? 'true' : 'false');
    setText($('nxmore'), open ? 'Less' : 'More');
    if (focus) $('nxmore').focus({ preventScroll: true });
    // (where Play is too short for it, the open screen is scrolled so the box is in view: only there does a pad move)
    if (open) {
      var m = $('nxmain'), over = $('nxmorebox').getBoundingClientRect().bottom - m.getBoundingClientRect().bottom;
      if (over > 0) m.scrollTop += Math.ceil(over);
    }
  }
  function moreOpen() { return !$('nxmorebox').hidden && $('nxmore').getClientRects().length > 0; }
  $('nxmore').addEventListener('click', function () { moreSet($('nxmorebox').hidden); });
  window.addEventListener('resize', function () { if (moreOpen()) morePlace(); });
  var moreShut = 0;
  document.addEventListener('pointerdown', function (e) {
    if (!moreOpen() || $('nxmorebox').contains(e.target) || $('nxmore').contains(e.target)) return;
    moreSet(false);
    if (!$('nxpadbox').contains(e.target) && !$('nxm-fx').contains(e.target) && !$('nxm-controls').contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    moreShut = Date.now();
  }, true);
  document.addEventListener('click', function (e) {      // (the click of that same tap)
    if (moreShut && Date.now() - moreShut < 800) { moreShut = 0; e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !moreOpen()) return;
    e.preventDefault();
    moreSet(false, true);
  });
  // Live, FX and Controls (D167): one is shown. Playlist and Auto join them when they are built.
  function modeShow(m) {
    Array.prototype.forEach.call($('nxmode').children, function (x) {
      var on = x.getAttribute('data-m') === m;
      x.setAttribute('aria-pressed', on ? 'true' : 'false');
      $('nxm-' + x.getAttribute('data-m')).hidden = !on;
    });
    fxShown();
    shShown();
  }
  $('nxmode').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-m]') : null;
    if (b) modeShow(b.getAttribute('data-m'));
  });

  // What the node does not have is not offered (D179), drawn at every status (each part only when it changes).
  // FX (with the Strobe) and Controls (with Audio-reactive) are drawn by the shaders module: where the node does not
  // have it, Live is all that is left of the switch, and a switch of one is not shown. It shares its line with the
  // banks, so the pads stay where they sit on every other node. The Library's Shaders and the pad's Shaders and Inputs
  // (NDI) follow the same word, and so do the rows of Setup and what their pages offer (drawn with them).
  // Until the node has said what it has, the parts that hang on it (marked nx-wait in next.html) keep their room and
  // are not shown, so none is offered that the node lacks and nothing moves when they appear. What the node said at
  // its last load in this tab (sessionStorage, which is this node's own: one per address) is used meanwhile, so a
  // reload starts on the node's own screen.
  var HAS_KEY = 'mctl.modules', HAS = { key: '', kept: null, keptJson: null };
  try {
    HAS.keptJson = sessionStorage.getItem(HAS_KEY);
    HAS.kept = HAS.keptJson ? JSON.parse(HAS.keptJson) : null;
  } catch (x) { HAS.kept = HAS.keptJson = null; }
  function drawHas() {
    if (!S.status && !HAS.kept) return;
    var sh = nodeHas('shaders'), ndi = nodeHas('inputs-ndi'), key = [sh, ndi, nodeHas('mapper')].join();
    if (HAS.key === key) return;
    HAS.key = key;
    Array.prototype.forEach.call(document.querySelectorAll('.nx-wait'), function (x) { x.classList.remove('nx-wait'); });
    $('nxmode').hidden = !sh;
    ['fx', 'controls'].forEach(function (m) { $('nxmode').querySelector('[data-m="' + m + '"]').hidden = !sh; });
    if (!sh && (!$('nxm-fx').hidden || !$('nxm-controls').hidden)) modeShow('live');
    $('nxlibkinds').querySelector('[data-k="shaders"]').hidden = !sh;
    $('nxset-shaders').hidden = !sh;
    if (!sh && L.kind === 'shaders') L.kind = 'clips';
    $('nxpadkinds').querySelector('[data-k="shaders"]').hidden = !sh;
    $('nxpadkinds').querySelector('[data-k="inputs"]').hidden = !ndi;
    // (the lines of four Setup rows say what their pages hold here)
    setText($('nxsetline-output'), sh ? 'Picture, FX files, output' : 'Picture, output');
    // (with no effects here the page holds the output only, and is titled for it, in the row and on the page)
    TITLES.output = sh ? 'Output and effects' : 'Output';
    setText($('nxsetname-output'), TITLES.output);
    if (T.page === 'output') setText($('nxpgtitle'), TITLES.output);
    setText($('nxsetline-inputs'), ndi ? 'NDI sources, capture devices' : 'Capture devices');
    setText($('nxsetline-mapping'), nodeHas('mapper') ? 'Surfaces, masks, text and logos' : 'Masks, text and logos');
    setText($('nxsetline-audio'), sh ? 'Sound output, Audio-reactive, Link' : 'Sound output, listening, Link');
  }
  // A pad carried from another node may hold what this node cannot play: why, in a sentence, or ''
  function padNotHere(pad) {
    if (padShader(pad) && !nodeHas('shaders')) return 'holds a shader, and this node cannot draw shaders';
    if (padNdi(pad) && !nodeHas('inputs-ndi')) return 'holds an NDI source, and this node has no NDI input';
    return '';
  }

  // ---- Play, Live: the pads -----------------------------------------------------------
  // The node's banks (GET /api/pads), 16 pads each in four rows of four (D156). A tap plays the pad with the
  // transition in use (POST /api/play {pad: [bank, index]}, the call the classic pads make). A hold of 450 ms opens
  // the source selector for an Operator and an Owner; a Guest plays pads and assigns none, and the node refuses
  // POST /api/pads from anybody else whatever this page shows. The pad that plays is outlined; nothing else marks it.
  var IMAGE = /\.(png|jpe?g|bmp|gif)$/i;       // the node's stills (mediadrive.IMAGE_EXTENSIONS)
  var NDI_PAD_GUEST = 'This pad plays an NDI source. Ask an operator to start it.';
  var RENDER_PAD_GUEST = 'This pad cues a render node. Ask an operator to start it.';
  var PADS_UNREAD = 'Pads could not be read. Trying again.';
  var P = { banks: [], ndi: {}, render: {}, thumbs: {}, shaderThumbs: {}, bank: 0, sheet: null, holding: null, failed: false };
  function padsGot(d) {
    P.banks = Array.isArray(d.banks) ? d.banks : []; P.ndi = d.ndi || {}; P.render = d.render || {};
    P.thumbs = d.thumbs && typeof d.thumbs === 'object' ? d.thumbs : {};
    P.shaderThumbs = d.shader_thumbs && typeof d.shader_thumbs === 'object' ? d.shader_thumbs : {};
    if (P.bank >= P.banks.length) P.bank = 0;
    picRetry();
  }
  // The picture of a clip or a still (D166). The node makes them by itself, one at a time, and names the ones it has
  // made with a key (GET /api/pads `thumbs`, GET /api/media `thumb` of each file); the address carries that key, so
  // the browser keeps the picture and asks again only for a file that changed. A picture is put over the whole of
  // its holder, under its words, and shown once it has loaded: it takes no room, so one that comes late moves
  // nothing, and one that does not load is taken away and leaves the plain tile: it is asked for once more after the
  // next read of a list (the node may have made it since), then not again while the page is open.
  // A failure is counted once per address and list read, so the same clip on two pads still gets its one more try.
  var PIC_BAD = {};                         // address -> {n: list reads it did not load in, read: the last of them, wait}
  var picReads = 0;                         // list reads so far
  function picRetry() {
    picReads++;
    Object.keys(PIC_BAD).forEach(function (src) { if (PIC_BAD[src].n < 2) PIC_BAD[src].wait = false; });
  }
  function thumbSrc(file, key) {
    return file && typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) ? '/api/media/thumb?name=' + encodeURIComponent(file) + '&v=' + key : '';
  }
  function picSet(holder, src) {
    var bad = src ? PIC_BAD[src] : null, want = bad && (bad.n >= 2 || bad.wait) ? '' : src;
    if ((holder.getAttribute('data-pic') || '') === want) return;
    holder.setAttribute('data-pic', want);
    var old = holder.querySelector('img.nx-thumb');
    if (old) old.remove();
    holder.classList.remove('nx-pic');
    if (!want) return;
    var img = el('img', 'nx-thumb', null, { alt: '', 'aria-hidden': 'true', draggable: 'false', decoding: 'async' });
    img.addEventListener('load', function () { if (img.parentNode === holder) holder.classList.add('nx-pic'); });
    img.addEventListener('error', function () {
      var was = PIC_BAD[src];
      if (!was || was.read !== picReads) PIC_BAD[src] = { n: (was ? was.n : 0) + 1, read: picReads, wait: true };
      if (img.parentNode === holder) { img.remove(); holder.classList.remove('nx-pic'); holder.setAttribute('data-pic', ''); }
    });
    img.src = src;
    holder.insertBefore(img, holder.firstChild);
  }
  // A shader's picture (D181): the same, by its id and the key that GET /api/pads (`shader_thumbs`) or GET
  // /api/shaders (`thumb` of each shader) gave.
  function shaderSrc(id, key) {
    return id && typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) ? '/api/shaders/thumb?id=' + encodeURIComponent(id) + '&v=' + key : '';
  }
  function picBox(file, key, shader) {     // the picture's own box at the start of a row of clips, stills or shaders
    var box = el('span', 'nx-lt', null, { 'aria-hidden': 'true' });
    picSet(box, shader ? shaderSrc(file, key) : thumbSrc(file, key));
    return box;
  }
  function padShader(pad) { return !pad.file && typeof pad.shader === 'string' && pad.shader ? pad.shader : ''; }
  function padNdi(pad) { return !pad.file && !padShader(pad) && typeof pad.ndi === 'string' && /^[0-9a-f]{12}$/.test(pad.ndi) ? pad.ndi : ''; }
  function padRender(pad) { return !pad.file && !padShader(pad) && !padNdi(pad) && pad.render && typeof pad.render === 'object' && /^[0-9a-f]{8}$/.test(pad.render.node || '') ? pad.render : null; }
  function padNdiName(id) { var r = P.ndi[id]; return r && r.name ? String(r.name) : 'NDI source'; }
  function padRenderName(cue) { var r = P.render[cue.node]; return r && r.name ? String(r.name) : 'Render node'; }
  function padEmpty(pad) { return !pad.file && !padShader(pad) && !padNdi(pad) && !padRender(pad); }
  function padKind(pad) { return pad.file ? (IMAGE.test(pad.file) ? 'Still' : 'Clip') : padShader(pad) ? 'Shader' : padNdi(pad) ? 'NDI' : padRender(pad) ? 'Cue' : ''; }
  function padName(pad) {
    var cue = padRender(pad);
    return pad.label || (pad.file ? stem(pad.file) : padShader(pad) ? shaderNice(padShader(pad)) : padNdi(pad) ? padNdiName(padNdi(pad))
      : cue ? padRenderName(cue) + (cue.address ? ' ' + cue.address : '') : '');
  }
  function bankLetter(b) { return String.fromCharCode(65 + b); }
  function padId(b, i) { return bankLetter(b) + (i + 1); }
  function padPlaying(pad, pl) {           // as the classic pads decide it
    if (pl.running === false) return false;
    if (padNdi(pad)) return !!pl.ndi && pl.ndi_id === padNdi(pad);
    if (padShader(pad)) {
      var got = String(pl.shader_preset || '').toLowerCase(), want = String(pad.preset || '').toLowerCase();
      return typeof pl.shader === 'string' && pl.shader === padShader(pad).replace(/\.fs$/, '') && !pl.vibes && (want ? got === want : got === '' || got === 'default');
    }
    return !!(pl.path && pad.file && base(pl.path) === base(pad.file));
  }
  function mayAssign() { var r = reach(); return r === 'owner' || r === 'operator'; }
  function guestsLocked() { return !!(S.status && S.status.guest_controls && S.status.guest_controls.locked); }

  // A tap and a hold on one button. The hold must last HOLD_MS with the finger where it went down: a move of more
  // than 10 px, a finger that leaves or a press the browser takes away (a scroll, a call) ends it and does nothing.
  // After a hold the press's own click is swallowed, so a hold never plays the pad as well. Space and Enter are held
  // the same way; let go sooner and it is a tap. A key held down repeats: the repeats start nothing, and the key
  // that opened the selector is passed to it, which takes no press of that key until it is let go (D158). The
  // context menu of a pad (a right click, the menu key, Shift+F10, a screen reader's own command) opens the selector
  // too, without a hold, and the browser's menu does not open. While a hold is under way the grid is not drawn
  // again (P.holding): a pad taken away under the finger would end the hold.
  function press(btn, tap, held) {
    var timer = null, fired = false, x = 0, y = 0, key = null;
    function off() {
      if (timer) { clearTimeout(timer); timer = null; }
      btn.classList.remove('nx-arm');
      if (P.holding === btn) { P.holding = null; setTimeout(drawPads, 0); }       // (after the press's own click)
    }
    function start(k) {
      if (timer) return;
      fired = false;
      key = k || null;
      P.holding = btn;
      btn.classList.add('nx-arm');
      timer = setTimeout(function () {
        timer = null; fired = true; btn.classList.remove('nx-arm');
        if (P.holding === btn) P.holding = null;
        if (btn.isConnected) held(key);
        drawPads();
      }, HOLD_MS);
    }
    btn.addEventListener('pointerdown', function (e) { if (e.button) return; x = e.clientX; y = e.clientY; start(); });
    btn.addEventListener('pointermove', function (e) { if (timer && (Math.abs(e.clientX - x) > 10 || Math.abs(e.clientY - y) > 10)) off(); });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach(function (ev) { btn.addEventListener(ev, off); });
    btn.addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (!e.repeat) start(e.key);
    });
    btn.addEventListener('keyup', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      var short = !!timer;
      off();
      fired = false;
      if (short) tap();
    });
    btn.addEventListener('click', function (e) {
      if (fired) { fired = false; e.preventDefault(); return; }
      tap();
    });
    btn.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      if (P.sheet) return;                 // a long press that has already opened it (a touch screen sends both)
      off();
      if (btn.isConnected) held(null);
    });
  }

  function padTap(b, i, btn) {
    var pad = ((P.banks[b] || {}).pads || [])[i];
    if (!pad) return;
    var id = padId(b, i), r = reach(), src = padNdi(pad), cue = padRender(pad), name = padName(pad);
    if (padEmpty(pad)) return say(mayAssign() ? 'Pad ' + id + ' is empty. Hold it to assign a source.' : 'Pad ' + id + ' is empty.');
    // (a pad carried from another node that this node cannot play: never sent, and why is said, D179)
    var gone = padNotHere(pad);
    if (gone) return say('Pad ' + id + ' ' + gone + '.' + (mayAssign() ? ' Hold it to choose another source.' : ''), true);
    if (r === 'watch') return say(guestsLocked() ? LOCKED : WATCH_ONLY, true);
    if (r === 'guest' && (src || cue)) return say(src ? NDI_PAD_GUEST : RENDER_PAD_GUEST, true);     // never sent: the node refuses it to a Guest (D80, D94)
    if (btn.classList.contains('nx-busy')) return;        // an NDI source takes seconds to connect: one press at a time
    if (src) { btn.classList.add('nx-busy'); say('Connecting to ' + padNdiName(src) + '...'); }
    var how = transitionSaid((S.status && S.status.mix) || {});
    act('/api/play', { pad: [b, i] }, function () {
      return cue && !cue.show ? 'Pad ' + id + ': cue sent to ' + padRenderName(cue) + '.' : 'Pad ' + id + ': ' + name + (how && !src && !cue ? ' (' + how + ')' : '') + '.';
    }).then(function () { btn.classList.remove('nx-busy'); });
  }
  function padHold(b, i, btn, key) {
    var r = reach();
    if (r === 'watch') return say(guestsLocked() ? LOCKED : WATCH_ONLY, true);
    if (!mayAssign()) return say(r === 'guest' ? 'Guests play pads. An Operator assigns them.' : 'An Operator at the node assigns pads.');
    padSheetOpen(b, i, btn, key);
  }
  function drawPads() {
    var pl = (S.status && S.status.player) || {}, r = reach(), box = $('nxpads'), seg = $('nxbank');
    var bank = P.banks[P.bank] || { pads: [] }, pads = Array.isArray(bank.pads) ? bank.pads : [];
    // (the caption's line is always there: a failed read is said on it, and asked again at the next poll)
    // (the caption: "Pads", and how to assign in a part of its own, which a phone's row leaves out: D164)
    // (pads that could not be read: said whole in the pads' place while there are none, in the status line while the
    // last ones read are still shown)
    var none = !pads.length, note = $('nxpadsnote');
    note.hidden = !(P.failed && none);
    setText(note, P.failed && none ? PADS_UNREAD : '');
    // (said once a fault; not while the node cannot be reached, as that line says more, and not for a read that failed
    // before the node was back, so "Connected again." stays; a fault that goes on after it is said at its next read)
    if (S.away) P.saidFailed = false;
    if (P.failed && !none && !P.saidFailed && !S.away && P.failedAt > (S.backAt || 0)) { say(PADS_UNREAD, true); P.saidFailed = true; }
    if (!P.failed) P.saidFailed = false;
    var cap = $('nxpadscap'), capText = mayAssign() ? 'Pads · hold to assign' : 'Pads';
    if (cap.textContent !== capText) {
      cap.textContent = '';
      if (capText === 'Pads · hold to assign') { cap.appendChild(document.createTextNode('Pads')); cap.appendChild(el('span', 'nx-capmore', ' · hold to assign')); }
      else cap.textContent = capText;
    }
    var key = JSON.stringify([P.bank, P.banks, P.ndi, P.render, r, HAS.key]);
    if (box.getAttribute('data-key') !== key) {
      // new pads or a new role while a pad is held or its selector is open: drawn when the hold ends or the selector
      // closes, so the pad under the finger and the one being edited stay where they are
      if (P.holding || P.sheet) return;
      var at = document.activeElement, focused = at && at.parentNode === box ? at.getAttribute('data-pad') : null;
      box.setAttribute('data-key', key);
      seg.textContent = '';
      P.banks.forEach(function (bk, b) {
        var sb = el('button', null, bankLetter(b), { type: 'button', 'data-bank': b, 'aria-pressed': b === P.bank ? 'true' : 'false', 'aria-label': 'Bank ' + bankLetter(b), title: String(bk.name || '') });
        seg.appendChild(sb);
      });
      box.textContent = '';
      pads.forEach(function (pad, i) {
        var empty = padEmpty(pad), id = padId(P.bank, i), name = padName(pad);
        var gone = !empty && !!padNotHere(pad);
        var na = !empty && (gone || r === 'watch' || (r === 'guest' && !!(padNdi(pad) || padRender(pad))));
        var btn = el('button', 'nx-pad' + (empty ? ' nx-empty' : '') + (na ? ' nx-na' : ''), null, { type: 'button', id: 'nxpad-' + i, 'data-pad': i, 'aria-pressed': 'false', 'aria-disabled': na ? 'true' : null });
        if (!empty) btn.appendChild(el('span', 'nx-pv', padKind(pad), { 'aria-hidden': 'true' }));
        btn.appendChild(el('span', 'nx-k', id, { 'aria-hidden': 'true' }));
        btn.appendChild(el('b', null, empty ? 'Empty' : name, { 'aria-hidden': 'true' }));
        btn.setAttribute('data-says', 'Pad ' + id + ', ' + (empty ? 'empty' : padKind(pad).toLowerCase() + ' ' + name) + (gone ? ', cannot play on this node' : ''));
        if (mayAssign()) btn.setAttribute('aria-describedby', 'nxpadhow');
        press(btn, function () { padTap(P.bank, i, btn); }, function (k) { padHold(P.bank, i, btn, k); });
        box.appendChild(btn);
      });
      if (focused !== null && box.children[focused]) box.children[focused].focus({ preventScroll: true });    // the cursor stays on its pad
    }
    pads.forEach(function (pad, i) {       // the pad that plays: an outline in the live colour, and nothing that moves
      var btn = box.children[i];
      if (!btn) return;
      var on = !padEmpty(pad) && padPlaying(pad, pl), label = btn.getAttribute('data-says') + (on ? ', playing' : '') + (mayAssign() ? '. Hold to assign.' : '.');
      // a clip, a still or a shader (D181); NDI and a cue keep the plain tile
      picSet(btn, pad.file ? thumbSrc(pad.file, P.thumbs[pad.file]) : padShader(pad) ? shaderSrc(padShader(pad), P.shaderThumbs[padShader(pad)]) : '');
      btn.classList.toggle('nx-on', on);
      if (btn.getAttribute('aria-pressed') !== (on ? 'true' : 'false')) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
    });
  }
  $('nxbank').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-bank]') : null;
    if (!b) return;
    P.bank = parseInt(b.getAttribute('data-bank'), 10) || 0;
    drawPads();
  });
  var padsAsked = false;
  function loadPads() {
    if (document.visibilityState === 'hidden' || S.leaving || !S.device || padsAsked) return Promise.resolve();
    padsAsked = true;
    return api('GET', '/api/pads').then(function (r) {
      padsAsked = false;
      if (r.ok) { P.failed = false; padsGot(r.data); }
      else if (r.status !== 401) { P.failed = true; P.failedAt = ++heard; }     // (401: not paired, the Connect screen is on its way)
      drawPads();
      if (L.item) drawItem();             // the menus of Add to a pad
    });
  }

  // ---- the pad's source selector -------------------------------------------------------
  // Over the whole panel from the top, as the Nodes list. Cancel and Save are at the top; nothing is written until
  // Save. The kinds are what a pad of this node can hold and this page can list: Clips and Stills (GET /api/media;
  // a still is a picture file), Inputs (the NDI sources of GET /api/ndi) and Shaders (GET /api/shaders). Loop, Once
  // and Once, hold are the node's three endings of a clip (loop, stop, hold); a shader and an input have no end.
  // Clear pad asks in place. Every write is POST /api/pads, in the forms the classic editor sends.
  function sheetSay(text, isErr) {
    putLine($('nxpadmsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  function sheetPad() { var s = P.sheet; return (s && ((P.banks[s.bank] || {}).pads || [])[s.index]) || {}; }
  function pickOf(pad) {                   // what a pad holds, in the form a row of the lists is chosen in
    if (pad.file) return { kind: IMAGE.test(pad.file) ? 'stills' : 'clips', id: pad.file, name: stem(pad.file) };
    if (padShader(pad)) return { kind: 'shaders', id: padShader(pad), name: shaderNice(padShader(pad)) };
    if (padNdi(pad)) return { kind: 'inputs', id: padNdi(pad), name: padNdiName(padNdi(pad)) };
    return null;
  }
  function sheetChanged() {
    var s = P.sheet, pad = sheetPad(), was = pickOf(pad);
    if (!s.pick) return false;
    if (!was || was.kind !== s.pick.kind || was.id !== s.pick.id) return true;
    if (s.pick.kind === 'clips' || s.pick.kind === 'stills') return (pad.ending || 'loop') !== s.ending;
    return s.pick.kind === 'shaders' && String(pad.preset || '') !== s.preset;
  }
  function sheetRows() {                   // the rows of the open kind: [{id, name, meta, off}] or a sentence
    var s = P.sheet, k = s.kind;
    if (k === 'clips' || k === 'stills') {
      if (!s.media) return 'Loading the files...';
      if (!s.media.ok) return sentence(s.media.data.error || 'The files could not be read') + '.';
      var files = (s.media.data.files || []).filter(function (f) { return IMAGE.test(f) === (k === 'stills'); }), pics = {};
      (Array.isArray(s.media.data.details) ? s.media.data.details : []).forEach(function (d) { if (d && d.thumb) pics[d.name] = d.thumb; });
      return files.length ? files.map(function (f) { return { id: f, name: stem(f), meta: base(f), pic: pics[f] || '' }; }) : k === 'stills' ? 'No stills on the node yet.' : 'No clips on the node yet.';
    }
    if (k === 'shaders') {
      if (!s.shaders) return 'Loading the shaders...';
      if (!s.shaders.ok) return sentence(s.shaders.data.error || 'The shaders could not be read') + '.';
      if (s.shaders.data.enabled === false) return 'Shaders are off on this node.';
      var all = (s.shaders.data.shaders || []).filter(function (x) { return x && !x.error; });
      return all.length ? all.map(function (x) { return { id: x.id, name: shaderNice(x.id), pic: typeof x.thumb === 'string' ? x.thumb : '', shader: true, meta: x.presets && x.presets.length ? x.presets.length + (x.presets.length === 1 ? ' preset' : ' presets') : '', presets: x.presets || [] }; })
        : 'No shaders on the node yet.';
    }
    if (!s.ndi) return 'Looking for NDI sources...';
    if (!s.ndi.ok) return sentence(s.ndi.data.error || 'The NDI sources could not be read') + '.';
    var d = s.ndi.data, seen = {}, rows = [];
    (d.sources || []).forEach(function (x) { seen[x.id] = true; rows.push({ id: x.id, name: String(x.name), ndi: true, meta: ndiLine(x.name, x.twins ? 'two senders use this name: not for a pad' : 'on the network now', String(x.from || '')), off: !!x.twins }); });
    (d.allowed || []).forEach(function (x) { if (!seen[x.id]) rows.push({ id: x.id, name: String(x.name), ndi: true, meta: ndiLine(x.name, 'not on the network now', String(x.from || '')) }); });
    return rows.length ? rows : 'No NDI sources found. A pad holds an NDI source as its input.';
  }
  function drawSheet() {
    var s = P.sheet;
    if (!s) return;
    var pad = sheetPad(), id = padId(s.bank, s.index), was = pickOf(pad), cue = padRender(pad), list = $('nxpadlist');
    setText($('nxpadhead'), 'Pad ' + id);
    setText($('nxpadholds'), padEmpty(pad) ? 'Empty' : cue ? 'Cues ' + padRenderName(cue) + '. A render cue is edited in the classic panel.'
      : padNotHere(pad) ? 'Holds ' + padName(pad) + ', which cannot play on this node' : 'Plays ' + padName(pad));
    $('nxpadsave').disabled = !sheetChanged() || s.busy;
    $('nxpadcancel').disabled = s.busy;        // a save or a clear on its way is not left: its answer is drawn
    $('nxpadrow').hidden = s.asking;
    $('nxpadask').hidden = !s.asking;
    setText($('nxpadaskq'), 'Clear pad ' + id + '?');
    $('nxpadclear').disabled = padEmpty(pad) || s.busy;
    $('nxpadclearyes').disabled = s.busy;
    var file = !!s.pick && (s.pick.kind === 'clips' || s.pick.kind === 'stills');
    Array.prototype.forEach.call($('nxpadend').children, function (b) {
      b.disabled = !file;
      b.setAttribute('aria-pressed', file && b.getAttribute('data-e') === s.ending ? 'true' : 'false');
    });
    Array.prototype.forEach.call($('nxpadkinds').children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-k') === s.kind ? 'true' : 'false'); });
    var rows = sheetRows();
    // the preset a shader starts with: its own start, or one of its presets (D73)
    var prow = $('nxpadpresetrow'), psel = $('nxpadpreset'), picked = s.kind === 'shaders' && s.pick && s.pick.kind === 'shaders' && Array.isArray(rows) ? rows.filter(function (x) { return x.id === s.pick.id; })[0] : null;
    var presets = picked ? picked.presets : [];
    prow.hidden = s.kind !== 'shaders';      // in the row of the ending (a shader has no ending): nothing below moves
    $('nxpadend').hidden = s.kind === 'shaders';
    psel.textContent = '';
    psel.appendChild(el('option', null, 'Its own start', { value: '' }));
    presets.forEach(function (name) { psel.appendChild(el('option', null, String(name), { value: String(name) })); });
    if (presets.indexOf(s.preset) < 0 && s.preset && picked) psel.appendChild(el('option', null, s.preset + ' (not there any more)', { value: s.preset }));
    psel.value = picked ? s.preset : '';
    psel.disabled = !picked || (!presets.length && !s.preset);
    list.textContent = '';
    if (!Array.isArray(rows)) {
      var line = el('div', 'nx-row');
      line.appendChild(words([[''], [rows]]));
      list.appendChild(line);
      return;
    }
    rows.forEach(function (x, at) {
      var on = !!s.pick && s.pick.kind === s.kind && s.pick.id === x.id, here = !!was && was.kind === s.kind && was.id === x.id;
      var row = el('button', 'nx-row' + (on ? ' nx-sel' : '') + (x.ndi ? ' nx-ndi' : ''), null, { type: 'button', 'aria-pressed': on ? 'true' : 'false', 'data-id': x.id, disabled: x.off ? '' : null });
      if (x.pic !== undefined) row.appendChild(picBox(x.id, x.pic, x.shader));
      row.appendChild(words([[x.ndi ? ndiSplit(x.name)[0] : x.name, '', x.ndi ? x.name : ''], [x.meta, 'nx-m']]));
      row.appendChild(here ? el('span', 'nx-chip nx-on', 'On this pad') : el('span', 'nx-chev', on ? 'Selected' : 'Select'));
      row.addEventListener('click', function () {
        s.pick = { kind: s.kind, id: x.id, name: x.name };
        if (s.kind === 'shaders') s.preset = here ? String(pad.preset || '') : '';
        sheetSay('');
        drawSheet();
        if (list.children[at]) list.children[at].focus({ preventScroll: true });      // the row was drawn again: the cursor stays on it
      });
      list.appendChild(row);
    });
  }
  function sheetAsk(kind) {                // the list of a kind, asked for when the kind is first opened
    var s = P.sheet, key = kind === 'shaders' ? 'shaders' : kind === 'inputs' ? 'ndi' : 'media';
    if (!s || s[key]) return;
    var got = function (r) { if (P.sheet === s) { s[key] = r; drawSheet(); } };
    if (key === 'shaders') api('GET', '/api/shaders').then(got);
    else if (key === 'ndi') api('GET', '/api/ndi').then(got);
    else api('GET', '/api/media').then(function (r) { if (r.ok) picRetry(); got(r); });
  }
  function padSheetOpen(b, i, from, key) {
    var pad = ((P.banks[b] || {}).pads || [])[i];
    if (!pad || P.sheet) return;
    var was = pickOf(pad), kind = was ? was.kind : 'clips';
    if ((kind === 'shaders' && !nodeHas('shaders')) || (kind === 'inputs' && !nodeHas('inputs-ndi'))) kind = 'clips';     // (a kind this node does not have is not opened, D179)
    P.sheet = { bank: b, index: i, from: from, swallow: key || null, kind: kind, pick: was, ending: pad.ending === 'stop' || pad.ending === 'hold' ? pad.ending : 'loop',
      preset: String(pad.preset || ''), asking: false, busy: false, media: null, shaders: null, ndi: null };
    sheetSay('');
    drawSheet();
    $('nxpadsheet').hidden = false;
    sheetAsk(P.sheet.kind);
    $('nxpadcancel').focus({ preventScroll: true });
  }
  function padSheetClose() {
    var s = P.sheet;
    if (!s || s.busy) return;              // Cancel and Escape wait for the answer of a save or a clear
    P.sheet = null;
    $('nxpadsheet').hidden = true;
    $('nxpadlist').textContent = '';
    drawPads();
    var back = s.from && s.from.isConnected ? s.from : $('nxpad-' + s.index);
    if (back) back.focus({ preventScroll: true });
  }
  function padWrite(body, said) {
    var s = P.sheet;
    if (!s || s.busy) return;
    s.busy = true;
    drawSheet();
    var slow = setTimeout(function () { sheetSay(WAITING); }, 1500);
    api('POST', '/api/pads', body).then(function (r) {
      clearTimeout(slow);
      s.busy = false;
      if (r.ok && Array.isArray(r.data.banks)) padsGot(r.data);      // the node's answer is the banks: the pad is drawn from it now
      if (P.sheet !== s) { drawPads(); return; }
      if (!r.ok) {                         // the selector stays open with the node's words, and Save is offered again
        sheetSay(r.data.error || 'The pad could not be saved', true);
        drawSheet();
        if (!$('nxpadsave').disabled) $('nxpadsave').focus({ preventScroll: true });
        return;
      }
      padSheetClose();
      say(said);
    });
  }
  $('nxpadsave').addEventListener('click', function () {
    var s = P.sheet;
    if (!s || !s.pick || !sheetChanged()) return;
    var pad = sheetPad(), was = pickOf(pad), same = !!was && was.kind === s.pick.kind && was.id === s.pick.id;
    var body = { bank: s.bank, index: s.index, label: (same && pad.label ? String(pad.label) : s.pick.name).slice(0, 40) };
    if (s.pick.kind === 'shaders') { body.shader = s.pick.id; if (s.preset) body.preset = s.preset; }
    else if (s.pick.kind === 'inputs') body.ndi = s.pick.id;
    else { body.file = s.pick.id; body.ending = s.ending; }
    padWrite(body, 'Pad ' + padId(s.bank, s.index) + ' now plays ' + body.label + '.');
  });
  $('nxpadcancel').addEventListener('click', padSheetClose);
  $('nxpadclear').addEventListener('click', function () { if (!P.sheet) return; P.sheet.asking = true; drawSheet(); $('nxpadkeep').focus({ preventScroll: true }); });
  $('nxpadkeep').addEventListener('click', function () { if (!P.sheet) return; P.sheet.asking = false; drawSheet(); $('nxpadclear').focus({ preventScroll: true }); });
  $('nxpadclearyes').addEventListener('click', function () {
    var s = P.sheet;
    if (s) padWrite({ bank: s.bank, index: s.index, label: '', file: '', ending: 'loop' }, 'Pad ' + padId(s.bank, s.index) + ' is empty.');
  });
  $('nxpadend').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-e]') : null;
    if (!b || b.disabled || !P.sheet) return;
    P.sheet.ending = b.getAttribute('data-e');
    drawSheet();
  });
  $('nxpadkinds').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-k]') : null;
    if (!b || !P.sheet) return;
    P.sheet.kind = b.getAttribute('data-k');
    drawSheet();
    sheetAsk(P.sheet.kind);
  });
  $('nxpadpreset').addEventListener('change', function () { if (!P.sheet) return; P.sheet.preset = $('nxpadpreset').value; drawSheet(); });
  sheetKeys($('nxpadsheet'), padSheetClose);
  // The key whose hold opened the selector is still down, and it repeats: Enter would press Cancel at its first
  // repeat, and Space at its release. That key does nothing in the selector until it has been let go once.
  document.addEventListener('keydown', function (e) {
    var s = P.sheet;
    if (s && s.swallow && e.key === s.swallow) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keyup', function (e) {
    var s = P.sheet;
    if (s && s.swallow && e.key === s.swallow) { e.preventDefault(); e.stopPropagation(); s.swallow = null; }
  }, true);
  window.addEventListener('blur', function () { if (P.sheet) P.sheet.swallow = null; });      // a key let go elsewhere

  // ---- Play, FX ------------------------------------------------------------------------------
  // The FX over source 1, in the order the node applies them (D160). Slot 1 is the effect of the Effects engine
  // (GET and POST /api/effects, POST /api/effects/values: every role reads it, a Guest puts one on and takes it off);
  // slots 2 and up are the node's chain on the New renderer (GET and POST /api/effects/chain, D106: an Operator's and
  // an Owner's, read only where the node's reach for this session is Owner or Operator: a support session below
  // Owner is held to policy.LEGACY_LIVE, which has no chain). The page draws the slots the node reports: slot 1, and
  // the chain's slots of source 1 when the node says the chain is there (2 and 3 today), so three on the New renderer
  // and one on the classic renderer. A slot that
  // holds the Strobe's own copy (parked at Mix 0 for a quick hold, mctl/strobe.py) is free and is drawn empty.
  //
  // Off is a Mix of 0: the node keeps the FX in its slot and draws nothing for it (at amount 0 the classic player
  // leaves the effect's hook out and the New renderer skips its pass), so every device sees it Off, and On is one
  // value, nothing compiled. On puts back the last settled Mix above 0 for that FX in that slot
  // (the Mix before a drag began, or one let go of at MIX_FLOOR or more), else 100%.
  // Audio-reactive and Static are not offered: the node's sound follows one input of the shader on the screen
  // (POST /api/sound/map), not an effect.
  var FX_POLL_MS = 2000;                    // FX is read this often while it is in view
  var OPEN_GUARD_MS = 500;                  // a popup takes no tap this long after it opens: the second tap of a double tap lands on nothing
  var SAID_MS = 5000;                       // a refusal stays in its slot's line this long
  var STROBE_FILE = 'fx-strobe.fs';         // the Strobe's own filter, until the node has said its name (GET /api/strobe, "effect")
  var FX_UPPER = { rgb: 'RGB', lgg: 'LGG', eq: 'EQ', h: 'H', v: 'V' };       // as the classic Effects card says them
  var FX_WEIGHT = { light: 'Light', medium: 'Medium', heavy: 'Heavy' };
  var F = { fx: null, chain: null, strobe: null, why: '', read: false, asked: false, again: false, sheet: null, sset: null,
    kept: {}, sent: {}, queue: {}, order: [], sending: false, said: {}, touched: 0, armed: false, armedSeen: false, downKey: null,
    failed: '', dragging: null };
  var FX_POST_MS = 10000;                   // a change of FX the node has not answered in this long is given up, and said at its control
  var MIX_FLOOR = 0.05;                     // a Mix let go of below this is not the one On puts back (a drag down to Off passes through it)
  function mayChain() { var r = reach(); return r === 'owner' || r === 'operator'; }      // the chain is not for a presenter or a support session below Owner (policy.LEGACY_LIVE)
  function fxKeep(n, id, amount) { if (id && typeof amount === 'number' && amount > 0) F.kept[n + ' ' + id] = amount; }
  function fxNice(id) {                    // "fx-mirror-quad.fs" reads "Mirror quad", "isf-rgb-invert" reads "RGB invert"
    var t = String(id || '').replace(/\.fs$/, '').replace(/^(fx|isf)-/, '').split(/[-_ ]+/).filter(Boolean)
      .map(function (w) { return FX_UPPER[w.toLowerCase()] || w; }).join(' ');
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
  }
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
  function pct(a) { return Math.round(num(a, 1) * 100) + '%'; }
  function fxVisible() { return S.tab === 'play' && !$('nxm-fx').hidden && document.visibilityState !== 'hidden'; }
  function strobeFile() { return (F.strobe && typeof F.strobe.effect === 'string' && F.strobe.effect) || STROBE_FILE; }
  function fxRow(id) { return ((F.fx && F.fx.effects) || []).filter(function (x) { return x && x.id === id; })[0] || null; }
  function fxSlots() {                     // [{n, chain, fx: {id, amount, values, controls, pending} or null}]
    var out = [{ n: 1, chain: false }], c = F.chain;
    // (slots after the first are the New renderer's: on classic mpv slot 1 is what the node does, D179)
    if (mayChain() && drawsNew() && c && c.available && c.effects) {
      var mine = (c.slots && (c.slots['1'] || c.slots[1])) || [];
      mine.filter(function (k) { return typeof k === 'number' && k >= 2; }).sort(function (a, b) { return a - b; })
        .forEach(function (k) { out.push({ n: k, chain: true }); });
    }
    out.forEach(function (s) {
      var r = null;
      if (!s.chain) r = F.fx && F.fx.on;
      else {
        r = ((c && c.chains) || []).filter(function (x) { return x && x.source === 1 && x.slot === s.n && x.kind !== 'shader'; })[0] || null;
        if (r && r.id === strobeFile()) r = null;
      }
      s.fx = r && typeof r.id === 'string' ? { id: r.id, amount: num((r.controls || {}).amount, 1), values: r.values || {}, controls: r.controls || {}, pending: !!r.pending } : null;
      // the Mix On puts back: only a settled one, never a value of a drag on its way (see the Mix slider)
      if (s.fx && s.fx.amount >= MIX_FLOOR && F.dragging !== s.n && !fxSentMix(s.n)) fxKeep(s.n, s.fx.id, s.fx.amount);
    });
    return out;
  }
  function fxSlot(n) { return fxSlots().filter(function (s) { return s.n === n; })[0] || null; }
  function fxLine(s) {                     // the second line of a slot: its Mix and the FX's own numbers
    var fx = s.fx;
    if (!fx) return canLive() || canGuest() ? 'Select an FX' : '';
    if (fx.pending) return 'Starting...';
    var out = ['Mix ' + pct(fx.amount)], row = fxRow(fx.id);
    ((row && row.inputs) || []).forEach(function (i) {
      var v = fx.values[i.name];
      if (i.type === 'float' && typeof v === 'number') out.push(String(i.label || i.name) + ' ' + (Math.round(v * 100) / 100));
    });
    return out.join(' · ');
  }

  // ---- reading FX ----
  // Every read at once: the slot 1 effect and its library, the chain (an Operator's and an Owner's), the Strobe (the
  // same, not over remote support). A read asked for while one is out is made when that one ends; an answer asked for
  // before a change was sent is left out, as the status poll does (S.changed), and the next read draws it.
  function fxLoad() {
    if (!S.device || S.leaving) return;
    if (F.asked) { F.again = true; return; }
    F.asked = true;
    F.again = false;
    var mine = asked + 1, got = {}, chain = mayChain() && drawsNew(), st = staff();
    var asks = [api('GET', '/api/effects', null, LIB_MS).then(function (r) { got.fx = r; })];
    if (chain) asks.push(api('GET', '/api/effects/chain', null, LIB_MS).then(function (r) { got.chain = r; }));
    if (st) asks.push(api('GET', '/api/strobe', null, LIB_MS).then(function (r) { got.strobe = r; }));
    Promise.all(asks).then(function () {
      F.asked = false;
      if (!F.read || mine >= S.changed) {
        // A read that fails keeps what the node last said: the slots, an open popup and a held Strobe stay as they
        // are, and the failure is said in the caption's line (its room is kept) and once in the status line. What
        // this session may not reach any more is dropped.
        var bad = [got.fx, got.chain, got.strobe].filter(function (r) { return r && !r.ok; })[0];
        if (got.fx.ok) F.fx = got.fx.data;
        if (!F.fx) F.why = got.fx.ok ? '' : sentence(got.fx.data.error || 'The FX could not be read') + '.';
        if (!chain) F.chain = null; else if (got.chain.ok) F.chain = got.chain.data;
        if (!st) F.strobe = null; else if (got.strobe.ok) F.strobe = got.strobe.data;
        var failed = bad ? sentence(bad.data.error || 'The FX could not be read') : '';
        if (failed && failed !== F.failed && F.fx) say('FX not read now: ' + failed + '.', true, true);
        F.failed = failed;
        // the node parks the Strobe's loaded copy after a while unused (strobe.py, PARK_SECONDS): arm it again
        if (F.strobe && got.strobe && got.strobe.ok) {
          if (F.strobe.armed === true) F.armedSeen = true;
          else if (F.armedSeen) { F.armedSeen = false; F.armed = false; }
        }
        F.read = true;
        Object.keys(F.sent).forEach(function (k) {
          var s = F.sent[k];
          if (Date.now() - s.at > SENT_MS) delete F.sent[k];
          else fxLocal(+k, s);
        });
      }
      drawFx();
      drawFxSheet();
      drawStrobe();
      // the Strobe is loaded when FX is shown, so the first hold is quick (D134); once each time FX comes into view
      if (fxVisible() && staff() && F.strobe && F.strobe.available && !F.armed) { F.armed = true; api('POST', '/api/strobe', { arm: true }, FX_POST_MS, true); }
      if (F.again) fxLoad();
    });
  }
  var fxWasShown = false;
  function fxShown() {
    var now = S.tab === 'play' && !$('nxm-fx').hidden;
    if (now && !fxWasShown) { F.armed = false; fxLoad(); }
    if (!now) { strobeLetGo(); if (F.sheet) fxClose(true); if (F.sset) strobeSetClose(); }
    fxWasShown = now;
  }

  // ---- the slots ----
  function drawFx() {
    var box = $('nxfxslots');
    if (!box || $('nxm-fx').hidden) return;
    var live = canLive(), guest = canGuest(), note = !F.read ? 'Reading the FX...' : !F.fx ? F.why : F.fx.enabled === false ? 'FX are off on this node.' : '';
    var list = note ? [] : fxSlots();
    setText($('nxfxcap'), (list.length > 1 ? 'FX · ' + list.length + ' slots, in order' : 'FX') + (F.failed && F.fx ? ' · not read now' : ''));
    $('nxfxcap').title = F.failed && F.fx ? F.failed : '';
    var key = JSON.stringify([note, reach(), list.map(function (s) { return [s.n, s.fx ? [s.fx.id, s.fx.amount > 0, fxLine(s)] : null, F.said[s.n] || '']; })]);
    if (box.getAttribute('data-key') === key) return;
    var at = document.activeElement, focused = at && box.contains(at) ? at.id : null;
    box.setAttribute('data-key', key);
    box.textContent = '';
    if (note) { var line = el('div', 'nx-row'); line.appendChild(words([[''], [note]])); box.appendChild(line); return; }
    list.forEach(function (s) {
      var fx = s.fx, on = !!fx && fx.amount > 0, name = fx ? fxNice(fx.id) : 'Empty', said = F.said[s.n] || '';
      var row = el('div', 'nx-row nx-slot', null, { id: 'nxfxslot-' + s.n });
      row.appendChild(el('span', 'nx-sn', String(s.n), { 'aria-hidden': 'true' }));
      var b = el('button', 'nx-slotb', null, { type: 'button', id: 'nxfx-' + s.n, 'aria-controls': 'nxfxsheet',
        'aria-label': 'FX slot ' + s.n + ', ' + (fx ? name + (on ? ', on' : ', off') : 'empty') + '. Open.' });
      var n = el('span', 'nx-n');
      n.appendChild(el('b', null, name));
      n.appendChild(el('i', 'nx-m' + (said ? ' nx-err' : ''), said || fxLine(s), { title: said || fxLine(s) }));
      b.appendChild(n);
      b.addEventListener('click', function (e) { fxOpen(s.n, b, e.detail === 0 ? F.downKey : null); });
      row.appendChild(b);
      var right = el('div', 'nx-slotr');      // (one room for every state: On and Off, a chip, or Select)
      if (fx && live) {
        var seg = el('div', 'nx-seg', null, { role: 'group', 'aria-label': 'FX slot ' + s.n + ', ' + name });
        [['on', 'On'], ['off', 'Off']].forEach(function (w) {
          var x = el('button', null, w[1], { type: 'button', id: 'nxfx' + w[0] + '-' + s.n, 'aria-pressed': (w[0] === 'on') === on ? 'true' : 'false' });
          x.addEventListener('click', function () { fxSwitch(s.n, w[0] === 'on'); });
          seg.appendChild(x);
        });
        right.appendChild(seg);
      } else if (fx) right.appendChild(el('span', 'nx-chip' + (on ? ' nx-on' : ''), on ? 'On' : 'Off'));
      else if (live || guest) right.appendChild(el('span', 'nx-chev', 'Select', { 'aria-hidden': 'true' }));
      row.appendChild(right);
      box.appendChild(row);
    });
    if (focused && $(focused)) $(focused).focus({ preventScroll: true });      // the cursor stays where it was
  }
  // (the key that pressed a slot, so its repeats do not press the popup's controls: see fxOpen)
  $('nxfxslots').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') F.downKey = e.key; });
  $('nxfxslots').addEventListener('keyup', function () { F.downKey = null; });

  // A refusal is said at the control: in the open popup's line, or in the slot's own line for a while; and in the status line.
  function fxRefused(n, r) {
    var text = sentence(r.data.error || 'Something went wrong');
    if (F.sheet && F.sheet.n === n) fxSay(text, true);
    F.said[n] = text;
    setTimeout(function () { if (F.said[n] === text) { delete F.said[n]; drawFx(); } }, SAID_MS);
    say(text, true);
    drawFx();
  }
  // A change of values or controls (a slider as it moves, On and Off): drawn at once as it will be, merged with what
  // waits for the same slot, and sent one request at a time, the oldest slot first; the newest value of each is the one sent.
  function fxLocal(n, part) {
    var r = n === 1 ? F.fx && F.fx.on : ((F.chain && F.chain.chains) || []).filter(function (x) { return x.source === 1 && x.slot === n; })[0];
    if (!r) return;
    if (part.values) r.values = Object.assign({}, r.values || {}, part.values);
    if (part.controls) r.controls = Object.assign({}, r.controls || {}, part.controls);
  }
  // The node takes a change at once and applies it a moment later, so a read just after it may still have the value
  // before: what this page sent in the last SENT_MS is laid over what it reads (fxLoad), and nothing jumps back.
  var SENT_MS = 3000;
  function fxSentMix(n) { var s = F.sent[n]; return !!s && Date.now() - s.at <= SENT_MS && s.controls.amount !== undefined; }
  function fxSet(n, part, said) {
    var q = F.queue[n], s = F.sent[n];
    if (!q) { q = F.queue[n] = { values: {}, controls: {}, said: null }; F.order.push(n); }
    if (!s || Date.now() - s.at > SENT_MS) s = F.sent[n] = { values: {}, controls: {} };
    s.at = Date.now();
    [q, s].forEach(function (o) {
      Object.keys(part.values || {}).forEach(function (k) { o.values[k] = part.values[k]; });
      Object.keys(part.controls || {}).forEach(function (k) { o.controls[k] = part.controls[k]; });
    });
    if (said) q.said = said;
    fxLocal(n, part);
    drawFx();
    fxFlush();
  }
  function fxFlush() {
    if (F.sending || !F.order.length) return;
    var n = F.order.shift(), q = F.queue[n], s = fxSlot(n);
    delete F.queue[n];
    if (!s || !s.fx) return fxFlush();
    var body = n === 1 ? { id: s.fx.id } : { source: 1, slot: n };
    if (Object.keys(q.values).length) body.values = q.values;
    if (Object.keys(q.controls).length) body.controls = q.controls;
    F.sending = true;
    (n === 1 ? api('POST', '/api/effects/values', body, FX_POST_MS) : api('POST', '/api/effects/chain', body, FX_POST_MS)).then(function (r) {
      F.sending = false;
      if (!r.ok) fxRefused(n, r);
      else {
        fxLocal(n, { values: r.data.values, controls: r.data.controls });
        if (r.data.warning) say(r.data.warning, true); else if (q.said) say(q.said);
        drawFx();
      }
      if (F.order.length) fxFlush(); else fxLoad();
    });
  }
  function fxSwitch(n, want) {
    var s = fxSlot(n);
    if (!s || !s.fx || (s.fx.amount > 0) === want) return;
    if (!want && s.fx.amount >= MIX_FLOOR && F.dragging !== n && !fxSentMix(n)) fxKeep(n, s.fx.id, s.fx.amount);      // (what Off leaves is what On puts back)
    var amount = want ? num(F.kept[n + ' ' + s.fx.id], 1) : 0;
    fxSet(n, { controls: { amount: amount } }, 'FX slot ' + n + ', ' + fxNice(s.fx.id) + (want ? ': on, Mix ' + pct(amount) + '.' : ': off.'));
  }
  function fxChainRow(n, row) {            // the chain's row of slot n as the node now has it (null: none)
    if (!F.chain) return;
    F.chain.chains = (F.chain.chains || []).filter(function (x) { return !(x.source === 1 && x.slot === n); });
    if (row) F.chain.chains.push(row);
  }
  // An FX into a slot (in place of the one there), and a slot cleared: one request each, answered in the popup.
  function fxPut(n, id) {
    var sh = F.sheet;
    if (!sh || sh.busy) return;
    sh.busy = true;
    delete F.sent[n];                        // (a new FX in the slot: what was sent was for the one before)
    fxSay('');
    drawFxSheet();
    var slow = setTimeout(function () { fxSay(WAITING); }, 1500);
    var body = n === 1 ? { id: id } : { source: 1, slot: n, id: id };
    (n === 1 ? api('POST', '/api/effects', body, FX_POST_MS) : api('POST', '/api/effects/chain', body, FX_POST_MS)).then(function (r) {
      clearTimeout(slow);
      sh.busy = false;
      if (!r.ok) { fxRefused(n, r); if (F.sheet === sh) drawFxSheet(); return; }
      if (n === 1 && r.data && Array.isArray(r.data.effects)) F.fx = r.data;      // (the answer is the whole state)
      // (the chain's answer names the FX only: the slot says Starting... until the read just below has its Mix and values)
      if (n > 1) fxChainRow(n, { source: 1, slot: n, id: id, kind: 'effect', values: {}, controls: { amount: 1 }, pending: true });
      drawFx();
      var words = 'FX slot ' + n + ': ' + fxNice(id) + ' on.';
      if (F.sheet === sh) { sh.pick = false; fxSay(r.data.warning ? r.data.warning : words, !!r.data.warning); }
      say(r.data.warning || words, !!r.data.warning);
      fxLoad();
      if (F.sheet === sh) { drawFxSheet(); $('nxfxchange').focus({ preventScroll: true }); }
    });
  }
  function fxClear(n) {
    var sh = F.sheet;
    if (!sh || sh.busy) return;
    sh.busy = true;
    delete F.sent[n];
    clearTimeout(sh.timer);
    drawFxSheet();
    var body = n === 1 ? { off: true } : { source: 1, slot: n, off: true };
    (n === 1 ? api('POST', '/api/effects', body, FX_POST_MS) : api('POST', '/api/effects/chain', body, FX_POST_MS)).then(function (r) {
      sh.busy = false;
      sh.asking = false;
      if (!r.ok) { fxRefused(n, r); if (F.sheet === sh) { drawFxSheet(); $('nxfxclear').focus({ preventScroll: true }); } return; }
      if (n === 1 && r.data && Array.isArray(r.data.effects)) F.fx = r.data;
      if (n > 1) fxChainRow(n, null);
      fxClose();
      say('FX slot ' + n + ' is empty.');
      fxLoad();
    });
  }

  // ---- a slot's popup ----
  // Over the whole panel from the top. An empty slot opens on the list of the node's FX; a slot that holds one opens
  // on its controls: On and Off, Mix, the FX's own controls, then Change FX and Clear slot. A Guest has the list and
  // Clear slot only (the forms policy.GUEST takes); a watching device opens nothing. For OPEN_GUARD_MS after it opens
  // the popup takes no tap, and the key that opened it does nothing in it until it is let go.
  function fxSay(text, isErr) {
    putLine($('nxfxmsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  function guard(sheet) {
    sheet.classList.add('nx-guard');
    setTimeout(function () { sheet.classList.remove('nx-guard'); }, OPEN_GUARD_MS);
  }
  function fxOpen(n, from, key) {
    if (F.sheet || F.sset || P.sheet || L.item) return;
    if (SB.held || SB.down) return;          // (a second finger while the Strobe is held: the popup would cover the held button)
    var r = reach(), s = fxSlot(n);
    if (r === 'watch') return say(guestsLocked() ? LOCKED : WATCH_ONLY, true);
    if (!s) return;
    F.sheet = { n: n, from: from, pick: !s.fx, asking: false, busy: false, timer: null, swallow: key || null, ctl: '', list: '' };
    fxSay(!s.fx && F.fx && F.fx.available === false && F.fx.unavailable ? sentence(F.fx.unavailable) : '');
    $('nxfxctls').textContent = '';
    drawFxSheet();
    var sheet = $('nxfxsheet');
    sheet.hidden = false;
    guard(sheet);
    $('nxfxclose').focus({ preventScroll: true });
  }
  function fxClose(force) {
    var sh = F.sheet;
    if (!sh || (sh.busy && !force)) return;   // a request on its way is not left: its answer is drawn
    clearTimeout(sh.timer);
    F.sheet = null;
    F.dragging = null;
    $('nxfxsheet').hidden = true;
    $('nxfxlist').textContent = '';
    $('nxfxctls').textContent = '';
    if (force) return;
    var back = sh.from && sh.from.isConnected ? sh.from : $('nxfx-' + sh.n);
    if (back) back.focus({ preventScroll: true });
  }
  function fxHeld() { return Date.now() - F.touched < 1500; }      // a slider of the popup is in the hand
  function drawFxSheet() {
    var sh = F.sheet;
    if (!sh) return;
    var s = fxSlot(sh.n), live = canLive();
    if (!s) return fxClose(true);            // (the node has no such slot any more: its renderer changed)
    var fx = s.fx, row = fx ? fxRow(fx.id) : null;
    if (!fx) sh.pick = true;                 // (cleared from elsewhere: the list)
    setText($('nxfxhead'), 'FX slot ' + sh.n);
    setText($('nxfxname'), sh.pick ? 'Select an FX' : fxNice(fx.id) + (fx.amount > 0 ? '' : ' · Off'));
    $('nxfxback').hidden = !(sh.pick && fx);
    $('nxfxclose').disabled = sh.busy;
    $('nxfxset').hidden = sh.pick;
    $('nxfxpick').hidden = !sh.pick;
    if (!sh.pick) {
      $('nxfxlive').hidden = !live;
      if (live) {
        var on = fx.amount > 0;
        $('nxfxon').setAttribute('aria-pressed', on ? 'true' : 'false');
        $('nxfxoff').setAttribute('aria-pressed', on ? 'false' : 'true');
        $('nxfxon').disabled = $('nxfxoff').disabled = $('nxfxmix').disabled = sh.busy;
        if (!fxHeld()) {
          var m = String(Math.round(fx.amount * 100));
          if ($('nxfxmix').value !== m) $('nxfxmix').value = m;
          setText($('nxfxmixout'), m + '%');
        }
        drawFxCtls(sh, fx, row);
      } else $('nxfxctls').textContent = '';
      $('nxfxedit').hidden = sh.asking;
      $('nxfxchange').disabled = $('nxfxclear').disabled = sh.busy;
      $('nxfxask').hidden = !sh.asking;
      setText($('nxfxaskwhat'), 'Clear FX slot ' + sh.n + '?');
      setText($('nxfxaskwhy'), fxNice(fx.id) + ' comes off the output.');
      $('nxfxkeep').disabled = $('nxfxclearyes').disabled = sh.busy;
    } else drawFxList(sh, fx);
  }
  // The node's FX, from its library. The Strobe's own filter is not listed (it is held, below the slots); one that
  // flashes is offered only where the node allows faster than the flash limit, as the node checks (J-128); one the
  // node cannot use is shown and cannot be chosen.
  function drawFxList(sh, fx) {
    var list = $('nxfxlist'), d = F.fx || {};
    var rows = (d.effects || []).filter(function (x) { return x && typeof x.id === 'string' && x.id !== strobeFile(); });
    var key = JSON.stringify([sh.n, fx ? fx.id : '', sh.busy, !!d.faster, rows.map(function (x) { return [x.id, x.weight, !!x.error, !!x.flashes, !!x.moves, x.source]; })]);
    if (list.getAttribute('data-key') === key && list.children.length) return;
    var at = document.activeElement, focused = at && at.parentNode === list ? at.getAttribute('data-id') : null;
    list.setAttribute('data-key', key);
    list.textContent = '';
    if (!d.effects) { var w = el('div', 'nx-row'); w.appendChild(words([[''], [F.why || 'Reading the FX...']])); list.appendChild(w); return; }
    if (!rows.length) { var e = el('div', 'nx-row'); e.appendChild(words([[''], ['No FX on this node.']])); list.appendChild(e); return; }
    rows.forEach(function (x) {
      var here = !!fx && fx.id === x.id, off = !!x.error || (!!x.flashes && !d.faster) || sh.busy;
      var meta = [FX_WEIGHT[x.weight] || '', x.moves ? 'Moves' : '', x.flashes ? 'Flashes' : '', x.source === 'uploaded' ? 'Added' : '', x.error ? 'Cannot be used' : ''].filter(Boolean).join(' · ');
      var b = el('button', 'nx-row' + (here ? ' nx-sel' : ''), null, { type: 'button', 'data-id': x.id, 'aria-pressed': here ? 'true' : 'false', disabled: off ? '' : null });
      b.appendChild(words([[fxNice(x.id)], [meta, 'nx-m']]));
      b.appendChild(here ? el('span', 'nx-chip nx-on', 'In this slot') : el('span', 'nx-chev', 'Select'));
      b.addEventListener('click', function () {
        if (!F.sheet || F.sheet !== sh) return;
        if (here) { sh.pick = false; drawFxSheet(); $('nxfxchange').focus({ preventScroll: true }); return; }
        fxPut(sh.n, x.id);
      });
      list.appendChild(b);
    });
    if (focused) { var back = list.querySelector('[data-id="' + CSS.escape(focused) + '"]'); if (back) back.focus({ preventScroll: true }); }
  }
  // The FX's own controls, by the type of each input (as the node's library says them), and Speed where it moves by
  // itself (up to what the node allows it). Built once for an FX; afterwards only the values move, and never under a hand.
  function hexOf(c) {
    if (!Array.isArray(c)) return '#ffffff';
    return '#' + c.slice(0, 3).map(function (x) { var v = Math.max(0, Math.min(255, Math.round(num(x, 1) * 255))); return (v < 16 ? '0' : '') + v.toString(16); }).join('');
  }
  function rgbaOf(h, was) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h || '');
    if (!m) return null;
    return [1, 2, 3].map(function (i) { return Math.round(parseInt(m[i], 16) / 255 * 1000) / 1000; }).concat([Array.isArray(was) && was.length > 3 ? num(was[3], 1) : 1]);
  }
  function fxValue(fx, i) { var v = fx.values[i.name]; return v === undefined ? i['default'] : v; }
  function shown(v) { return typeof v === 'number' ? String(Math.round(v * 100) / 100) : ''; }
  function drawFxCtls(sh, fx, row) {
    var box = $('nxfxctls'), inputs = ((row && row.inputs) || []).filter(function (i) { return i && i.type !== 'event'; });
    var speed = row && typeof row.speed_max === 'number' && row.speed_max > 0 ? row.speed_max : 0;
    var key = JSON.stringify([sh.n, fx.id, speed, inputs.map(function (i) { return [i.name, i.type, i.min, i.max, i.values, i.labels]; })]);
    if (sh.ctl !== key) {
      sh.ctl = key;
      box.textContent = '';
      var n = sh.n, make = function (label, id, input, out) {
        var l = el('label', 'nx-sl', null, { 'for': id });
        l.appendChild(el('span', null, label, { title: label }));
        l.appendChild(input);
        if (out) l.appendChild(out);
        box.appendChild(l);
      };
      var range = function (id, min, max, step, send, text) {
        var r = el('input', null, null, { type: 'range', id: id, min: String(min), max: String(max), step: String(step) }), o = el('output', null, '', { 'for': id });
        r.addEventListener('input', function () { F.touched = Date.now(); o.textContent = text(+r.value); send(+r.value); });
        r.addEventListener('change', function () { F.touched = Date.now(); });
        return [r, o];
      };
      if (speed) {
        var sp = range('nxfxspeed', 0, speed, 0.05, function (v) { fxSet(n, { controls: { speed: v } }); }, function (v) { return shown(v) + '×'; });
        sp[0].setAttribute('data-c', 'speed');
        make('Speed', 'nxfxspeed', sp[0], sp[1]);
      }
      inputs.forEach(function (i, at) {
        var id = 'nxfxin-' + at, label = String(i.label || i.name), put = function (v) { var o = {}; o[i.name] = v; fxSet(n, { values: o }); };
        if (i.type === 'float' && i.max > i.min) {
          var f = range(id, i.min, i.max, (i.max - i.min) / 100, put, shown);
          f[0].setAttribute('data-i', i.name);
          make(label, id, f[0], f[1]);
        } else if (i.type === 'long' && Array.isArray(i.values)) {
          var sel = el('select', null, null, { id: id, 'data-i': i.name });
          i.values.forEach(function (v, k) { sel.appendChild(el('option', null, String((i.labels || [])[k] || v), { value: String(v) })); });
          sel.addEventListener('change', function () { put(parseInt(sel.value, 10)); });
          make(label, id, sel);
        } else if (i.type === 'long' && i.max > i.min) {
          var g = range(id, i.min, i.max, 1, put, shown);
          g[0].setAttribute('data-i', i.name);
          make(label, id, g[0], g[1]);
        } else if (i.type === 'bool') {
          var line = el('div', 'nx-sl'), seg = el('div', 'nx-seg nx-grow', null, { role: 'group', id: id, 'data-i': i.name, 'aria-label': label });
          [[true, 'On'], [false, 'Off']].forEach(function (w) {
            var x = el('button', null, w[1], { type: 'button', 'data-v': String(w[0]), 'aria-pressed': 'false' });
            x.addEventListener('click', function () { put(w[0]); drawFxSheet(); });
            seg.appendChild(x);
          });
          line.appendChild(el('span', null, label, { title: label }));
          line.appendChild(seg);
          box.appendChild(line);
        } else if (i.type === 'color') {
          var c = el('input', null, null, { type: 'color', id: id, 'data-i': i.name });
          c.addEventListener('change', function () { var v = rgbaOf(c.value, fxValue(fx, i)); if (v) put(v); });
          make(label, id, c);
        } else if (i.type === 'point2D' && Array.isArray(i.min) && Array.isArray(i.max)) {
          [0, 1].forEach(function (k) {
            var pid = id + (k ? 'y' : 'x');
            var p = range(pid, i.min[k], i.max[k], (i.max[k] - i.min[k]) / 100, function (v) {
              var now = fxValue(F.sheet && fxSlot(n) && fxSlot(n).fx || fx, i), xy = Array.isArray(now) ? now.slice(0, 2) : [0, 0];
              xy[k] = v;
              put(xy);
            }, shown);
            p[0].setAttribute('data-i', i.name);
            p[0].setAttribute('data-k', String(k));
            make(label + (k ? ' Y' : ' X'), pid, p[0], p[1]);
          });
        }
      });
    }
    if (fxHeld()) return;                    // (a value in the hand: drawn again when it is let go)
    Array.prototype.forEach.call(box.querySelectorAll('[data-i], [data-c]'), function (c) {
      if (c === document.activeElement && (c.tagName === 'SELECT' || c.type === 'color')) return;      // (a menu or a picker may be open)
      var i = inputs.filter(function (x) { return x.name === c.getAttribute('data-i'); })[0], v = c.getAttribute('data-c') ? num(fx.controls.speed, 1) : i ? fxValue(fx, i) : null;
      if (v === null || v === undefined) return;
      if (c.getAttribute('data-k') !== null && Array.isArray(v)) v = v[+c.getAttribute('data-k')];
      if (c.tagName === 'DIV') {
        Array.prototype.forEach.call(c.children, function (x) { x.setAttribute('aria-pressed', String(v === true) === x.getAttribute('data-v') ? 'true' : 'false'); });
      } else if (c.type === 'color') { if (c.value !== hexOf(v)) c.value = hexOf(v); }
      else if (c.tagName === 'SELECT') { if (c.value !== String(v)) c.value = String(v); }
      else if (typeof v === 'number') {
        if (c.value !== String(v)) c.value = String(v);
        var o = c.parentNode.querySelector('output');
        if (o) setText(o, c.getAttribute('data-c') ? shown(v) + '×' : shown(v));
      }
    });
  }
  $('nxfxclose').addEventListener('click', function () { fxClose(); });
  $('nxfxback').addEventListener('click', function () { if (!F.sheet) return; F.sheet.pick = false; drawFxSheet(); $('nxfxchange').focus({ preventScroll: true }); });
  $('nxfxchange').addEventListener('click', function () { if (!F.sheet || F.sheet.busy) return; F.sheet.pick = true; fxSay(''); drawFxSheet(); $('nxfxback').focus({ preventScroll: true }); });
  $('nxfxonoff').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-o]') : null;
    if (!b || b.disabled || !F.sheet) return;
    fxSwitch(F.sheet.n, b.getAttribute('data-o') === 'on');
    drawFxSheet();
  });
  $('nxfxmix').addEventListener('input', function () {
    var sh = F.sheet, v = parseInt($('nxfxmix').value, 10);
    if (!sh) return;
    F.touched = Date.now();
    // On puts back a settled Mix: the one before a drag began, or one let go of at MIX_FLOOR or more; never a value
    // the drag passed through, so a drag down to 0 and then On gives the Mix from before the drag
    if (F.dragging !== sh.n) { var was = fxSlot(sh.n); if (was && was.fx && !fxSentMix(sh.n)) fxKeep(sh.n, was.fx.id, was.fx.amount); F.dragging = sh.n; }
    setText($('nxfxmixout'), v + '%');
    fxSet(sh.n, { controls: { amount: v / 100 } });
  });
  $('nxfxmix').addEventListener('change', function () {
    var sh = F.sheet, s = sh && fxSlot(sh.n), v = parseInt($('nxfxmix').value, 10) / 100;
    F.dragging = null;
    if (s && s.fx && v >= MIX_FLOOR) fxKeep(sh.n, s.fx.id, v);
    F.touched = Date.now();
    if (s && s.fx) say('FX slot ' + sh.n + ', ' + fxNice(s.fx.id) + ': Mix ' + $('nxfxmix').value + '%.');
  });
  // Clear slot asks in place, as a delete does in the Library: the confirming Clear first, Keep last, where Clear slot
  // was, so a second tap there keeps; the confirming Clear takes no tap for ASK_GUARD_MS; no answer in ASK_MS is a no.
  function fxAskBack(said) {
    var sh = F.sheet;
    if (!sh) return;
    clearTimeout(sh.timer);
    sh.asking = false;
    drawFxSheet();
    if (said) fxSay(said);
    if (!sh.busy) $('nxfxclear').focus({ preventScroll: true });
  }
  $('nxfxclear').addEventListener('click', function () {
    var sh = F.sheet;
    if (!sh || sh.busy) return;
    sh.asking = true;
    sh.askedAt = Date.now();
    drawFxSheet();
    clearTimeout(sh.timer);
    sh.timer = setTimeout(function () { if (F.sheet === sh && sh.asking) fxAskBack('Nothing was cleared.'); }, ASK_MS);
    $('nxfxkeep').focus({ preventScroll: true });
  });
  $('nxfxkeep').addEventListener('click', function () { fxAskBack('Nothing was cleared.'); });
  $('nxfxclearyes').addEventListener('click', function () {
    var sh = F.sheet;
    if (!sh || !sh.asking || sh.busy || Date.now() - sh.askedAt < ASK_GUARD_MS) return;
    fxClear(sh.n);
  });
  sheetKeys($('nxfxsheet'), function () { fxClose(); });
  // The key whose press opened a popup is still down, and Enter repeats: it does nothing in the popup until let go.
  document.addEventListener('keydown', function (e) {
    var sh = F.sheet;
    if (sh && sh.swallow && e.key === sh.swallow) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keyup', function (e) {
    var sh = F.sheet;
    if (sh && sh.swallow && e.key === sh.swallow) { e.preventDefault(); e.stopPropagation(); sh.swallow = null; }
  }, true);
  window.addEventListener('blur', function () { if (F.sheet) F.sheet.swallow = null; F.downKey = null; });

  // ---- the Strobe ----
  // The node's Strobe (D134, mctl/strobe.py): it flashes for as long as it is held, and stops the moment it is let go.
  // A hold is a lease on the node (POST /api/strobe/hold under a holder made for each press, renewed as the node says,
  // ended by POST /api/strobe/release), so a closed tab or a lost connection ends it within half a second. It starts
  // once the press has stayed (below) and ends on anything that may mean the finger is gone: lifting it, the browser
  // taking the touch, the button or the window losing focus, the page being hidden or left, FX going out of view. A
  // read of FX that fails does not end it. Space and Enter
  // hold it too; a key's repeats start nothing. A press with no pointer and no key (a screen reader's own activation)
  // cannot be held, and is told so. An Operator's and an Owner's, not over remote support (the node lets a helper
  // release only). Settings: Flashes a second (up to the node's cap), Flash length, Flash to and Colour, sent as the
  // node takes them (POST /api/strobe), a slider on letting go.
  // A press on the button is a hold once it has stayed down STROBE_SETTLE_MS without moving more than STROBE_SLOP
  // pixels, so a flick or a scroll that starts on it sends nothing (the button takes no scroll: touch-action none).
  // The pointer is captured, so once it holds, a finger that drifts on or off the button keeps holding: only lifting
  // it, the browser taking it (pointercancel), the button or the window losing focus, the page hidden or the lease ends it.
  var STROBE_SETTLE_MS = 120;
  var STROBE_SLOP = 6;
  var STROBE_HOLD_MS = 5000;                // the first hold may load the filter (the classic renderer compiles it)
  var STROBE_RENEW_MS = 1500;               // a renewal not answered in this long has outlived its lease (0.5 s)
  // Each press holds under a holder of its own (`panel-` and 24 hex digits, never stored), so a late answer to an
  // earlier press, released when it comes, never lets go of the press that holds now.
  function strobeHolder() {
    var b = new Uint8Array(12);
    try { crypto.getRandomValues(b); } catch (e) { for (var i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); }
    return 'panel-' + hex(b);
  }
  var SB = { held: null, down: null, said: '' };
  function strobeSaid(text, isErr) { if (SB.said !== text) { SB.said = text; say(text, isErr); } }
  function strobeRelease(holder) {
    try {
      fetch('/api/strobe/release', { method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ holder: holder }) }).catch(function () {});
    } catch (e) { /* the page is going: the lease runs out by itself within half a second */ }
  }
  function strobeCancel() { var d = SB.down; if (d) { SB.down = null; clearTimeout(d.timer); } }      // a press that was not yet a hold
  function strobeLetGo(why, isErr) {
    strobeCancel();
    var x = SB.held;
    if (!x) return;
    SB.held = null;
    clearInterval(x.timer);
    $('nxstrobe').setAttribute('aria-pressed', 'false');
    $('nxstrobe').classList.remove('nx-flash');
    strobeRelease(x.holder);
    strobeSaid(why || 'Strobe off.', isErr);
  }
  // What the node says of the hold. Held and not flashing, and not waiting either (a start that failed), is said and
  // ends the hold: the button never says it flashes when it does not.
  function strobeShow(d) {
    if (d.on !== true && !d.waiting) { strobeLetGo('Strobe is not flashing. Let go and press again.', true); return false; }
    $('nxstrobe').classList.toggle('nx-flash', d.on === true);
    strobeSaid(d.waiting ? 'Strobe: waiting a moment.' : 'Strobe: flashing. Let go to stop.');
    return true;
  }
  function strobePress(pointer) {
    var b = $('nxstrobe');
    if (SB.held || b.disabled) return;
    var every = F.strobe && F.strobe.hold && F.strobe.hold.renew_every > 0 ? Math.max(100, Math.min(250, F.strobe.hold.renew_every * 1000)) : 200;
    var me = SB.held = { timer: null, holder: strobeHolder(), pointer: pointer, out: false };
    b.setAttribute('aria-pressed', 'true');
    SB.said = '';
    strobeSaid('Strobe: starting...');
    api('POST', '/api/strobe/hold', { holder: me.holder }, STROBE_HOLD_MS, true).then(function (r) {
      // let go before the answer: the release went before the hold arrived, so a hold that was taken is released again
      if (SB.held !== me) { if (r.ok) strobeRelease(me.holder); return; }
      if (!r.ok) { strobeLetGo('Strobe: ' + String(r.data.error || 'it did not start') + '.', true); return; }
      if (!strobeShow(r.data)) return;
      me.timer = setInterval(function () {
        if (SB.held !== me || me.out) return;      // (one renewal out at a time: a slow one is not overtaken)
        me.out = true;
        api('POST', '/api/strobe/renew', { holder: me.holder }, STROBE_RENEW_MS, true).then(function (n) {
          me.out = false;
          if (SB.held !== me) return;
          if (!n.ok) { strobeLetGo('Strobe stopped (' + String(n.data.error || 'not renewed') + '). Let go and press again.', true); return; }
          strobeShow(n.data);
        });
      }, every);
    });
  }
  (function () {
    var b = $('nxstrobe');
    b.addEventListener('pointerdown', function (e) {
      if (e.button || SB.held || SB.down || b.disabled) return;
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch (x) { /* the press holds all the same; lifting it ends it */ }
      var d = SB.down = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: null };
      d.timer = setTimeout(function () { if (SB.down === d) { SB.down = null; strobePress(d.id); } }, STROBE_SETTLE_MS);
    });
    b.addEventListener('pointermove', function (e) {
      var d = SB.down;
      if (d && e.pointerId === d.id && (Math.abs(e.clientX - d.x) > STROBE_SLOP || Math.abs(e.clientY - d.y) > STROBE_SLOP)) strobeCancel();
    });
    b.addEventListener('pointerup', function (e) {
      if (SB.down && SB.down.id === e.pointerId) { strobeCancel(); say('Hold Strobe to flash: press and keep it down.'); return; }
      if (SB.held && SB.held.pointer === e.pointerId) strobeLetGo();
    });
    b.addEventListener('pointercancel', function (e) {
      if (SB.down && SB.down.id === e.pointerId) strobeCancel();
      else if (SB.held && SB.held.pointer === e.pointerId) strobeLetGo();
    });
    // Where the capture is not given or is taken away, the lift may land off the button: the window hears it too, and
    // a capture that is lost ends the hold, so a pointer that is gone never leaves the Strobe flashing.
    function strobeGone(e) {
      if (SB.down && SB.down.id === e.pointerId) strobeCancel();
      else if (SB.held && SB.held.pointer === e.pointerId) strobeLetGo();
    }
    b.addEventListener('lostpointercapture', strobeGone);
    ['pointerup', 'pointercancel'].forEach(function (ev) { window.addEventListener(ev, strobeGone, true); });
    b.addEventListener('keydown', function (e) { if (e.key !== ' ' && e.key !== 'Enter') return; e.preventDefault(); if (!e.repeat && !SB.down) strobePress(null); });
    b.addEventListener('keyup', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (SB.held && SB.held.pointer === null) strobeLetGo();
    });
    b.addEventListener('blur', function () { strobeLetGo(); });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); });      // (a long press on a phone is the hold, not a menu)
    b.addEventListener('click', function (e) { if (e.detail === 0 && !SB.held) say('Hold Strobe to flash: press and keep it down.'); });
  })();
  ['blur', 'pagehide'].forEach(function (ev) { window.addEventListener(ev, function () { strobeLetGo(); }); });
  function drawStrobe() {
    var box = $('nxstrobebox'), st = F.strobe;
    box.hidden = !(staff() && st && st.available && F.fx && F.fx.enabled !== false);
    $('nxstrobe').disabled = $('nxstrobeset').disabled = box.hidden;
    if (box.hidden) strobeLetGo();
    if (F.sset) drawStrobeSet();
  }
  function strobeSay(text, isErr) {
    putLine($('nxstrobemsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  function strobeTop(d) {
    var lim = d.limits || {}, rl = lim.rate || {};
    return Math.min(num(rl.max, 3), !lim.faster && typeof rl.cap === 'number' ? rl.cap : 99);
  }
  function drawStrobeSet() {
    var d = F.strobe || {}, st = d.settings || {}, lim = d.limits || {}, rl = lim.rate || {}, fl = lim.flash || {};
    var rate = $('nxstroberate'), flash = $('nxstrobeflash'), top = strobeTop(d);
    rate.min = String(num(rl.min, 0.5));
    rate.max = String(top);
    rate.step = String(num(rl.step, 0.05));
    // (the node flashes at most `top` a second whatever was saved: a saved rate above it is shown as the rate it uses)
    if (document.activeElement !== rate && typeof st.rate === 'number') { var used = Math.min(st.rate, top); rate.value = String(used); setText($('nxstroberateout'), shown(used)); }
    flash.min = String(num(fl.min, 10));
    flash.max = String(num(fl.max, 250));
    if (document.activeElement !== flash && typeof st.flash === 'number') { flash.value = String(st.flash); setText($('nxstrobeflashout'), st.flash + ' ms'); }
    Array.prototype.forEach.call($('nxstrobeway').children, function (b) {
      var w = b.getAttribute('data-w');
      b.hidden = Array.isArray(lim.ways) && lim.ways.indexOf(w) < 0;
      b.setAttribute('aria-pressed', st.way === w ? 'true' : 'false');
    });
    var colour = $('nxstrobecolour');
    if (document.activeElement !== colour && /^#[0-9a-f]{6}$/i.test(st.colour || '') && colour.value !== st.colour.toLowerCase()) colour.value = st.colour.toLowerCase();
  }
  function strobeSet(body, said) {
    api('POST', '/api/strobe', body, FX_POST_MS).then(function (r) {
      if (!r.ok) { strobeSay(r.data.error || 'That was not taken', true); say(r.data.error || 'That was not taken', true); drawStrobeSet(); return; }
      F.strobe = r.data;
      strobeSay(said);
      say(said);
      drawStrobeSet();
    });
  }
  function strobeSetOpen() {
    if (F.sset || F.sheet || P.sheet || L.item || !F.strobe) return;
    strobeLetGo();
    F.sset = { from: document.activeElement };
    var saved = (F.strobe.settings || {}).rate, top = strobeTop(F.strobe);
    strobeSay(typeof saved === 'number' && saved > top ? 'Saved at ' + shown(saved) + ' a second; this node flashes at most ' + shown(top) + '.' : '');
    drawStrobeSet();
    var sheet = $('nxstrobesheet');
    sheet.hidden = false;
    guard(sheet);
    $('nxstrobeclose').focus({ preventScroll: true });
  }
  function strobeSetClose() {
    var x = F.sset;
    if (!x) return;
    F.sset = null;
    $('nxstrobesheet').hidden = true;
    var back = x.from && x.from.isConnected && !$('nxstrobesheet').contains(x.from) ? x.from : $('nxstrobeset');
    if (!$('nxm-fx').hidden && back) back.focus({ preventScroll: true });
  }
  $('nxstrobeset').addEventListener('click', strobeSetOpen);
  $('nxstrobeclose').addEventListener('click', strobeSetClose);
  sheetKeys($('nxstrobesheet'), strobeSetClose);
  $('nxstroberate').addEventListener('input', function () { setText($('nxstroberateout'), shown(+$('nxstroberate').value)); });
  // (sent on letting go of the slider: a change of the rate while it flashes waits 0.35 s on the node)
  $('nxstroberate').addEventListener('change', function () { var v = +$('nxstroberate').value; strobeSet({ rate: v }, 'Strobe: ' + shown(v) + ' flashes a second.'); });
  $('nxstrobeflash').addEventListener('input', function () { setText($('nxstrobeflashout'), $('nxstrobeflash').value + ' ms'); });
  $('nxstrobeflash').addEventListener('change', function () { var v = +$('nxstrobeflash').value; strobeSet({ flash: v }, 'Strobe: each flash ' + v + ' ms.'); });
  $('nxstrobeway').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-w]') : null;
    if (b) strobeSet({ way: b.getAttribute('data-w') }, 'Strobe: ' + b.textContent.toLowerCase() + '.');
  });
  $('nxstrobecolour').addEventListener('change', function () { var v = $('nxstrobecolour').value; strobeSet({ colour: v }, 'Strobe: colour ' + v + '.'); });

  // ---- Play, Controls ------------------------------------------------------------------------
  // The controls of the shader that plays on this node (D167): Speed, Colour turn and Brightness, which every shader
  // has, then one row an input of the shader, by its type, each with the number of its knob (1 to 8: the node's own
  // count for MIDI and OSC, numbers, switches, choices and events in the file's order). A value goes to the node as the
  // control moves (POST /api/shaders/values {id, values, controls}): one request at a time and at most one in
  // SH_GAP_MS, with the newest value of each control; the last value always goes. The page is read while it is in
  // view (GET /api/shaders every SH_POLL_MS, and GET /api/sound for an Owner and an Operator), never under a hand.
  // What this page sent in the last SENT_MS is laid over what it reads, so nothing jumps back.
  //
  // Save writes what is on the screen to the preset the values came from, as the node names it (playing.from_preset,
  // kept through changes, with playing.changed; D167), else to the one called default, which a plain Play uses
  // (POST /api/shaders/presets {action: save}). Every device reads the same name, so they agree; the line under the
  // buttons names it before the tap, and Save always asks in place. Save as preset names a new one (a shader keeps
  // the node's limits.presets) and asks the same way over a name the shader has. Reset puts the file's own values and
  // the three controls back, live. Preset (a menu) applies one of the shader's presets (POST /api/shaders/preset):
  // the name picked is held in the menu until the node says it is on, and a pick that fails goes back to the node's.
  //
  // Audio-reactive: the node's one sound mapping (POST /api/sound/map) on one number input of the shader. On for
  // another input moves it there; Off takes it off. Several mappings, and Audio-reactive FX, are not here.
  //
  // Roles follow the node: an Owner and an Operator have all of it; a presenter (remote support below Owner, held
  // to policy.LEGACY_LIVE) moves values and applies presets, and has no Save and no Audio-reactive; a Guest applies
  // presets only (policy.GUEST); a watching device reads. The node checks every request again.
  var SH_POLL_MS = 2000;                    // the page is read this often while it is in view
  var SH_GAP_MS = 100;                      // values go at most ten a second, as the classic Shaders page sends them
  var SH_POST_MS = 10000;                   // a change the node has not answered in this long is given up
  var SH_SAID_MS = 5000;                    // what a press said stays in the page's line this long
  var SH_KINDS = { 'float': 1, 'bool': 1, 'long': 1, color: 1, point2D: 1, event: 1 };       // the kinds the node takes (shaders.py)
  var SH_CTLS = [['speed', 'Speed'], ['hue', 'Colour turn'], ['brightness', 'Brightness']];
  var SH_GUEST = 'A Guest applies presets. An operator changes the values.';
  var SH_REMOTE = 'Through remote support: no saving and no Audio-reactive.';
  var SH_PICK_MS = 4000;                    // a pick the node took and still does not name after this long is let go
  var K = { d: null, sound: null, soundWhy: '', why: '', read: false, asked: false, again: false, id: '', pick: null, built: '', seen: null,
    hand: '', queue: null, sending: false, lastAt: 0, timer: null, sent: null, touched: 0, after: [], ask: null, askTimer: null,
    naming: false, busy: false, said: null, saidTimer: null, sheet: null, form: null, formTouched: 0, downKey: null };
  function shVisible() { return S.tab === 'play' && !$('nxm-controls').hidden && document.visibilityState !== 'hidden'; }
  function shStaff() { return mayChain(); }       // Save, Save as preset and Audio-reactive: an Owner's and an Operator's
  function shKey(n) { n = String(n || ''); return (n.normalize ? n.normalize('NFC') : n).toLowerCase(); }      // as the node compares names (name_key)
  function shLabel(i) { return String(i.label || i.name); }
  function shRow() {                        // the library's row of the shader on the screen, or null
    var d = K.d, p = d && d.playing;
    if (!p || d.enabled === false) return null;
    return (d.shaders || []).filter(function (x) { return x && x.id === p.id; })[0] || null;
  }
  function shInputs(row) { return ((row && row.inputs) || []).filter(function (i) { return i && SH_KINDS[i.type]; }); }
  function shKnobs(inputs) {                // {input name: its knob, 1 to 8}, as the node counts them (nth_control)
    var out = {}, n = 0;
    inputs.forEach(function (i) {
      if ((i.type === 'float' && i.max > i.min) || i.type === 'bool' || i.type === 'long' || i.type === 'event') { n++; if (n <= 8) out[i.name] = n; }
    });
    return out;
  }
  function shFresh() { var s = K.sent; return s && s.id === K.id && Date.now() - s.at <= SENT_MS ? s : null; }
  function shValue(i) {
    var s = shFresh(), p = (K.d && K.d.playing) || {};
    if (s && s.values[i.name] !== undefined) return s.values[i.name];
    var v = (p.values || {})[i.name];
    return v === undefined ? i['default'] : v;
  }
  function shCtl(k) {
    var s = shFresh(), p = (K.d && K.d.playing) || {}, spec = (K.d && K.d.controls && K.d.controls[k]) || {};
    if (s && s.controls[k] !== undefined) return s.controls[k];
    var v = (p.controls || {})[k];
    return typeof v === 'number' ? v : num(spec['default'], k === 'hue' ? 0 : 1);
  }
  function shHand(c) { K.touched = Date.now(); K.hand = c.id; }
  function shHeld() { return Date.now() - K.touched < 1500; }      // a control of the page is in the hand (K.hand)
  function shNumberInput(i) { return !!i && i.type === 'float' && i.max > i.min; }
  function shMapped() {                     // the input of this shader the sound moves now, or ''
    var m = K.sound && K.sound.config && K.sound.config.map, row = shRow();
    if (!m || !m.on || !row) return '';
    return shInputs(row).some(function (i) { return i.name === m.input && shNumberInput(i); }) ? m.input : '';
  }
  function shText(k, v) {                   // a value as its row says it
    if (k === 'speed') return shown(v) + '×';
    if (k === 'hue') return (v > 0 ? '+' : '') + Math.round(v) + '°';
    if (k === 'brightness') return Math.round(v * 100) + '%';
    return shown(v);
  }
  // What this device may not do here, said in the page's line ('': all of it).
  function shWhy() {
    var r = reach();
    if (r === 'watch') return guestsLocked() ? LOCKED : WATCH_ONLY;
    if (r === 'guest') return SH_GUEST;
    if (r === 'presenter') return SH_REMOTE;
    return '';
  }

  // ---- reading ----
  // The shaders (what plays, its inputs, its presets) and, for an Owner and an Operator, the sound and its mapping. A
  // read asked for while one is out is made when that one ends; an answer asked for before a change was sent is left
  // out, as the status poll does (S.changed), and the next read draws it.
  function shLoad() {
    if (!S.device || S.leaving) return;
    if (K.asked) { K.again = true; return; }
    K.asked = true;
    K.again = false;
    var mine = asked + 1, got = {}, snd = shStaff();
    var asks = [api('GET', '/api/shaders', null, LIB_MS).then(function (r) { got.sh = r; })];
    if (snd) asks.push(api('GET', '/api/sound', null, LIB_MS).then(function (r) { got.snd = r; }));
    Promise.all(asks).then(function () {
      K.asked = false;
      if (!K.read || mine >= S.changed) {
        if (got.sh.ok) { K.d = got.sh.data; K.why = ''; }
        else if (!K.d) K.why = sentence(got.sh.data.error || 'The controls could not be read') + '.';
        if (!snd) K.sound = null;
        else if (got.snd.ok) { K.sound = got.snd.data; K.soundWhy = ''; }
        else if (!K.sound) K.soundWhy = sentence(got.snd.data.error || 'The sound could not be read') + '.';
        K.read = true;
        shSeen();
      }
      drawSh();
      if (K.again) shLoad();
    });
  }
  // Another shader (or none) on the screen: what this page had for the one before goes. A preset picked in the menu
  // is held until the node names it (from_preset, unchanged), or until it has not in SH_PICK_MS after the node took it.
  function shSeen() {
    var p = K.d && K.d.enabled !== false ? K.d.playing : null, id = p && typeof p.id === 'string' ? p.id : '';
    if (id !== K.id) {
      K.id = id;
      K.sent = null;
      K.queue = null;
      K.pick = null;
      K.hand = '';
      K.touched = 0;
      if (K.ask) shAskBack('');
      if (K.naming) K.naming = false;
    }
    var k = K.pick, b = shBase();
    if (k && (k.id !== id || (b[0] !== null && shKey(b[0]) === shKey(k.name) && !b[1]) || (k.took && Date.now() - k.took > SH_PICK_MS))) K.pick = null;
  }
  // [the preset the values on the screen came from as the node names it, or null; whether they were changed since].
  // A change of this page still on its way counts as changed. (A node before D167 names only "preset", which it
  // drops at the first change.)
  function shBase() {
    var p = K.d && K.d.enabled !== false ? K.d.playing : null;
    if (!p) return [null, false];
    var b = p.from_preset !== undefined ? p.from_preset : p.preset, s = shFresh();
    return [typeof b === 'string' && b ? b : null, !!p.changed || !!(s && (Object.keys(s.values).length || Object.keys(s.controls).length))];
  }
  var shWasShown = false;
  function shShown() {
    var now = S.tab === 'play' && !$('nxm-controls').hidden;
    if (now && !shWasShown) shLoad();
    if (!now) { if (K.sheet) shSoundClose(true); if (K.ask) shAskBack(''); K.naming = false; }
    shWasShown = now;
    drawSh();
  }

  // ---- sending ----
  // A change (a control as it moves, Reset): drawn at once as it will be, merged with what waits, and sent one
  // request at a time, no sooner than SH_GAP_MS after the one before. An event is sent and never kept.
  function shSet(part, said) {
    if (!K.id) return;
    var row = shRow(), events = {};
    shInputs(row).forEach(function (i) { if (i.type === 'event') events[i.name] = true; });
    var q = K.queue;
    if (!q || q.id !== K.id) q = K.queue = { id: K.id, values: {}, controls: {}, said: null };
    var s = shFresh();
    if (!s) s = K.sent = { id: K.id, values: {}, controls: {} };
    s.at = Date.now();
    Object.keys(part.values || {}).forEach(function (k) { q.values[k] = part.values[k]; if (!events[k]) s.values[k] = part.values[k]; });
    Object.keys(part.controls || {}).forEach(function (k) { q.controls[k] = s.controls[k] = part.controls[k]; });
    if (said) q.said = said;
    shFlush();
  }
  function shFlush() {
    if (K.sending || K.timer) return;
    if (!K.queue) { var after = K.after; K.after = []; after.forEach(function (f) { f(); }); return; }
    var wait = SH_GAP_MS - (Date.now() - K.lastAt);
    if (wait > 0) { K.timer = setTimeout(function () { K.timer = null; shFlush(); }, wait); return; }
    var q = K.queue;
    K.queue = null;
    if (q.id !== K.id) return shFlush();
    var body = { id: q.id };
    if (Object.keys(q.values).length) body.values = q.values;
    if (Object.keys(q.controls).length) body.controls = q.controls;
    K.sending = true;
    K.lastAt = Date.now();
    api('POST', '/api/shaders/values', body, SH_POST_MS).then(function (r) {
      K.sending = false;
      if (!r.ok) {
        K.sent = null;                       // (refused: the node's own values go back into the controls)
        shRefused(r.status === 409 ? 'Not sent: another shader is on the screen now.' : r.data.error || 'The node did not take it');
        if (r.status === 409) shLoad();
      } else {
        var p = K.d && K.d.playing;
        if (p && p.id === r.data.id) {
          if (r.data.values) p.values = r.data.values;
          if (r.data.controls) p.controls = r.data.controls;
        }
        if (q.said) { shSay(q.said); say(q.said); }
      }
      drawSh();
      shFlush();
    });
  }
  function shIdle(fn) { if (!K.queue && !K.sending && !K.timer) fn(); else K.after.push(fn); }      // once what waits has gone

  // ---- the page's line ----
  function shSay(text, isErr) {
    clearTimeout(K.saidTimer);
    K.said = text ? [isErr ? sentence(text) : String(text), !!isErr] : null;
    if (K.said) K.saidTimer = setTimeout(function () { K.said = null; drawShMsg(); }, SH_SAID_MS);
    drawShMsg();
  }
  function shRefused(text) { text = sentence(text); shSay(text, true); say(text, true); }
  function shNa(why) { why = why || shWhy() || 'An operator or the owner does this.'; shSay(why, true); say(why, true); }
  function drawShMsg() {
    var line = $('nxshmsg'), text = '', err = false;
    if (K.said) { text = K.said[0]; err = K.said[1]; }
    else {
      text = shWhy();
      var row = shRow(), m = shMapped(), i = m ? shInputs(row).filter(function (x) { return x.name === m; })[0] : null;
      if (!text && row && shStaff()) {                  // where Save writes, before the tap
        var t = shTarget(row);
        text = 'Save writes to ' + (t[2] ? 'the default' : t[0]) + '.';
      }
      if (i && !shWhy()) text = (text ? text + ' ' : '') + 'Audio-reactive: ' + shLabel(i) + '.';
    }
    putLine(line, 'nx-padmsg', text, err, K.said || null);
  }

  // ---- drawing ----
  function drawSh() {
    var page = $('nxm-controls');
    if (!page || page.hidden) return;
    // (another shader, or none, on the screen: read now rather than at the next poll)
    var pl = (S.status && S.status.player) || {}, seen = typeof pl.shader === 'string' ? pl.shader : '';
    if (K.seen !== null && seen !== K.seen && shVisible()) { K.seen = seen; shLoad(); }
    K.seen = seen;
    var row = shRow(), live = canLive(), staff = shStaff(), presets = live || canGuest();
    var note = !K.read ? 'Reading the controls...' : !K.d ? K.why : K.d.enabled === false ? 'Shaders are off on this node.' : !row ? 'No shader is playing.' : '';
    var has = !note, why = shWhy();
    $('nxshreset').disabled = $('nxshsaveas').disabled = !has || K.busy;
    $('nxshsave').disabled = !has || K.busy || !!K.pick;       // (a pick on its way is never Save's target)
    naMark($('nxshreset'), has && !live ? why : '');
    naMark($('nxshsaveas'), has && !staff ? why : '');
    naMark($('nxshsave'), has && !staff ? why : '');
    var target = has ? shTarget(row) : null;
    $('nxshsave').setAttribute('aria-label', target ? (target[2] ? 'Save to the default' : 'Save to the preset ' + target[0]) : 'Save');
    $('nxshsave').title = target ? (target[2] ? 'Saves the default values.' : 'Saves to the preset ' + target[0] + '.') : '';
    if (K.ask && !has) shAskBack('');
    if (K.naming && !has) K.naming = false;
    $('nxshacts').hidden = !!K.ask || K.naming;
    $('nxshask').hidden = !K.ask;
    $('nxshnamerow').hidden = !K.naming || !!K.ask;
    $('nxshsaveyes').disabled = $('nxshkeep').disabled = K.busy;
    $('nxshnameok').disabled = $('nxshnamecancel').disabled = $('nxshname').disabled = K.busy;

    // the shader's presets, the one the values came from chosen (None while they came from no preset), a picked one
    // held until the node names it, and Changed in its own room once the values moved from it
    var sel = $('nxshpreset'), names = has ? (row.presets || []).map(String) : [], base = shBase(), from = K.pick ? K.pick.name : base[0];
    var want = from ? names.filter(function (n) { return shKey(n) === shKey(from); })[0] || '' : '';
    $('nxshchanged').classList.toggle('nx-on', has && !K.pick && want !== '' && base[1]);
    var pkey = JSON.stringify([names, want === '']);
    if (sel.getAttribute('data-key') !== pkey) {
      sel.setAttribute('data-key', pkey);
      sel.textContent = '';
      if (want === '') sel.appendChild(el('option', null, 'None', { value: '' }));
      names.forEach(function (n) { sel.appendChild(el('option', null, n, { value: n })); });
    }
    if (sel.value !== want && document.activeElement !== sel) sel.value = want;
    sel.disabled = !has || !presets || !names.length;

    var box = $('nxshrows'), inputs = has ? shInputs(row) : [];
    var key = JSON.stringify([note, has ? row.id : '', has ? row.speed_max : 0, K.d && K.d.controls, K.d && K.d.render ? [K.d.render.width, K.d.render.height] : 0,
      inputs.map(function (i) { return [i.name, i.type, i.min, i.max, i.values, i.labels, i.label]; }), live, staff, reach()]);
    if (box.getAttribute('data-key') !== key) {
      var at = document.activeElement, focused = at && box.contains(at) ? at.id : null;
      if (K.built !== (has ? row.id : '')) { K.hand = ''; K.touched = 0; K.built = has ? row.id : ''; }      // (another shader: nothing of it is in the hand)
      box.setAttribute('data-key', key);
      box.textContent = '';
      if (note) { var line = el('div', 'nx-row'); line.appendChild(words([[''], [note]])); box.appendChild(line); }
      else shBuild(box, row, inputs, live, staff);
      if (focused && $(focused)) $(focused).focus({ preventScroll: true });      // the cursor stays where it was
    }
    if (has) shFill(box, inputs);
    var mapped = has ? shMapped() : '';
    Array.prototype.forEach.call(box.querySelectorAll('.nx-shar'), function (b) {
      var on = b.getAttribute('data-i') === mapped;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', 'Audio-reactive, ' + b.getAttribute('data-l') + (on ? ', on' : ', off'));
    });
    drawShMsg();
    if (K.sheet) drawShSound();
  }
  // The rows, built once for a shader and a role; afterwards only the values move (shFill).
  function shRange(id, n, label, lo, hi, step, may, send, data, extra) {
    var row = el('div', 'nx-row nx-shrow nx-shsl' + (extra ? '' : ' nx-shnoar'), null, { id: id + '-row' });
    row.appendChild(el('span', 'nx-sn', n, { 'aria-hidden': 'true' }));
    row.appendChild(el('label', null, label, { 'for': id, title: label }));
    var out = el('output', null, '', { 'for': id });
    row.appendChild(out);
    if (extra) row.appendChild(extra);
    var r = el('input', null, null, { type: 'range', id: id, min: String(lo), max: String(hi), step: String(step), disabled: may ? null : '' });
    Object.keys(data).forEach(function (k) { r.setAttribute('data-' + k, data[k]); });
    r.addEventListener('input', function () { shHand(r); setText(out, shText(data.c, +r.value)); send(+r.value); });
    r.addEventListener('change', function () { shHand(r); send(+r.value); });
    r.addEventListener('dblclick', function () { if (!r.disabled && data.d !== undefined) { K.touched = 0; send(+data.d); drawSh(); } });      // a double tap puts it back
    row.appendChild(r);
    return row;
  }
  // label: the name, a label of the control where it is one a label can name (a menu, a colour), else words beside a
  // group; null for an event, whose button says its name
  function shOne(id, n, label, control) {
    var row = el('div', 'nx-row nx-shrow nx-shone' + (label === null ? ' nx-shevrow' : ''), null, { id: id + '-row' });
    row.appendChild(el('span', 'nx-sn', n, { 'aria-hidden': 'true' }));
    if (label !== null) row.appendChild(control.tagName === 'DIV' ? el('span', 'nx-shl', label, { title: label }) : el('label', null, label, { 'for': id, title: label }));
    row.appendChild(control);
    return row;
  }
  function shBuild(box, row, inputs, may, staff) {
    var knob = shKnobs(inputs), d = K.d, ctl = d.controls || {};
    SH_CTLS.forEach(function (c) {
      var spec = ctl[c[0]] || {}, lo = num(spec.min, 0), hi = c[0] === 'speed' ? num(row.speed_max, num(spec.max, 4)) : num(spec.max, 1);
      var dflt = num(spec['default'], c[0] === 'hue' ? 0 : 1);
      box.appendChild(shRange('nxsh-c-' + c[0], '', c[1], lo, hi, c[0] === 'hue' ? 1 : (hi - lo) / 200, may,
        function (v) { var o = {}; o[c[0]] = v; shSet({ controls: o }); }, { c: c[0], d: String(dflt) }, null));
    });
    inputs.forEach(function (i, at) {
      var id = 'nxsh-in-' + at, label = shLabel(i), n = knob[i.name] ? String(knob[i.name]) : '';
      var put = function (v) { var o = {}; o[i.name] = v; shSet({ values: o }); };
      var dflt = typeof i['default'] === 'number' ? String(i['default']) : undefined;
      if (shNumberInput(i)) {
        var ar = el('button', 'nx-btn nx-shar' + (staff ? '' : ' nx-na'), 'Audio-reactive', { type: 'button', id: 'nxsh-ar-' + at, 'data-i': i.name, 'data-l': label,
          'aria-pressed': 'false', 'aria-controls': 'nxshsound', 'aria-disabled': staff ? 'false' : 'true' });
        ar.addEventListener('click', function (e) {
          if (!shStaff()) return shNa();
          shSoundOpen(i, ar, e.detail === 0 ? K.downKey : null);
        });
        var data = { i: i.name };
        if (dflt !== undefined) data.d = dflt;
        box.appendChild(shRange(id, n, label, i.min, i.max, (i.max - i.min) / 100, may, put, data, ar));
      } else if (i.type === 'long' && Array.isArray(i.values)) {
        var sel = el('select', 'nx-shc', null, { id: id, 'data-i': i.name, disabled: may ? null : '' });
        i.values.forEach(function (v, k) { sel.appendChild(el('option', null, String((i.labels || [])[k] || v), { value: String(v) })); });
        sel.addEventListener('change', function () { put(parseInt(sel.value, 10)); });
        box.appendChild(shOne(id, n, label, sel));
      } else if (i.type === 'long' && i.max > i.min) {
        var data2 = { i: i.name };
        if (dflt !== undefined) data2.d = dflt;
        box.appendChild(shRange(id, n, label, i.min, i.max, 1, may, put, data2, null));
      } else if (i.type === 'bool') {
        var seg = el('div', 'nx-seg nx-wide nx-shc', null, { role: 'group', id: id, 'data-i': i.name, 'aria-label': label });
        [[true, 'On'], [false, 'Off']].forEach(function (w) {
          var x = el('button', null, w[1], { type: 'button', 'data-v': String(w[0]), 'aria-pressed': 'false', disabled: may ? null : '' });
          x.addEventListener('click', function () { put(w[0]); drawSh(); });
          seg.appendChild(x);
        });
        box.appendChild(shOne(id, n, label, seg));
      } else if (i.type === 'color') {
        var c = el('input', 'nx-shc', null, { type: 'color', id: id, 'data-i': i.name, disabled: may ? null : '' });
        var pick = function () { shHand(c); var v = rgbaOf(c.value, shValue(i)); if (v) put(v); };
        c.addEventListener('input', pick);
        c.addEventListener('change', pick);
        box.appendChild(shOne(id, n, label, c));
      } else if (i.type === 'point2D') {
        var size = d.render || {}, lo = Array.isArray(i.min) ? i.min : [0, 0], hi = Array.isArray(i.max) ? i.max : [num(size.width, 1), num(size.height, 1)];
        [0, 1].forEach(function (k) {
          if (!(hi[k] > lo[k])) return;
          box.appendChild(shRange(id + (k ? 'y' : 'x'), '', label + (k ? ' Y' : ' X'), lo[k], hi[k], (hi[k] - lo[k]) / 100, may, function (v) {
            var now = shValue(i), xy = Array.isArray(now) ? now.slice(0, 2) : [0, 0];
            xy[k] = v;
            put(xy);
          }, { i: i.name, k: String(k) }, null));
        });
      } else if (i.type === 'event') {
        var b = el('button', 'nx-btn nx-shev', label, { type: 'button', id: id, disabled: may ? null : '' });
        b.addEventListener('click', function () { put(true); shSay(label + ' sent.'); });
        box.appendChild(shOne(id, n, null, b));
      }
    });
  }
  function shFill(box, inputs) {
    var held = shHeld() ? K.hand : null;    // (the value in the hand is drawn again when it is let go)
    Array.prototype.forEach.call(box.querySelectorAll('[data-i], [data-c]'), function (c) {
      if (c.classList.contains('nx-shar') || c.id === held) return;
      if (c === document.activeElement && (c.tagName === 'SELECT' || c.type === 'color')) return;      // (a menu or a picker may be open)
      var name = c.getAttribute('data-i'), i = name ? inputs.filter(function (x) { return x.name === name; })[0] : null;
      var v = c.getAttribute('data-c') ? shCtl(c.getAttribute('data-c')) : i ? shValue(i) : null;
      if (v === null || v === undefined) return;
      if (c.getAttribute('data-k') !== null && Array.isArray(v)) v = v[+c.getAttribute('data-k')];
      if (c.tagName === 'DIV') {
        Array.prototype.forEach.call(c.children, function (x) { x.setAttribute('aria-pressed', String(v === true) === x.getAttribute('data-v') ? 'true' : 'false'); });
      } else if (c.type === 'color') { if (c.value !== hexOf(v)) c.value = hexOf(v); }
      else if (c.tagName === 'SELECT') { if (c.value !== String(v)) c.value = String(v); }
      else if (typeof v === 'number') {
        if (c.value !== String(v)) c.value = String(v);
        var o = c.parentNode.querySelector('output');
        if (o) setText(o, shText(c.getAttribute('data-c'), v));
      }
    });
  }
  // (the key that pressed a row's Audio-reactive, so its repeats do not press the popup's controls)
  $('nxshrows').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') K.downKey = e.key; });
  $('nxshrows').addEventListener('keyup', function () { K.downKey = null; });

  // ---- Save, Save as preset, Reset, Preset ----
  function shHas(row, name) { return ((row && row.presets) || []).filter(function (n) { return shKey(n) === shKey(name); })[0] || null; }
  // [the preset Save writes to, whether the shader has it, whether it is the default]: the node's base, else default
  function shTarget(row) {
    var b = shBase()[0], hit = b ? shHas(row, b) : null;
    if (hit) return [String(hit), true, shKey(hit) === 'default'];
    var d = shHas(row, 'default');
    return [d ? String(d) : 'default', !!d, true];
  }
  // Values still on their way go first, so the preset keeps what is on the screen.
  function shSave(name) {
    var id = K.id;
    if (!id || K.busy) return;
    K.busy = true;
    drawSh();
    var slow = setTimeout(function () { shSay(WAITING); }, 1500);
    shIdle(function () {
      api('POST', '/api/shaders/presets', { action: 'save', id: id, name: name }, SH_POST_MS).then(function (r) {
        clearTimeout(slow);
        K.busy = false;
        if (!r.ok) { shRefused(r.data.error || 'The preset was not saved'); drawSh(); return; }
        if (r.data && Array.isArray(r.data.shaders)) K.d = r.data;      // (the answer is the whole state)
        shSeen();
        K.naming = false;
        var words = shKey(name) === 'default' ? 'Saved as the default.' : 'Saved to the preset ' + name + '.';
        shSay(words);
        say(words);
        drawSh();
        if (!$('nxshacts').hidden && shVisible()) $('nxshsave').focus({ preventScroll: true });
      });
    });
  }
  // Save asks in place, as Clear slot does, and so does Save as preset over a name the shader has: the confirming
  // Save first, Keep last, where Save was, so a second tap there keeps; the confirming Save takes no tap for
  // ASK_GUARD_MS; no answer in ASK_MS is a no. Keep after Save as preset goes back to the name.
  function shAskOpen(name, there, naming) {
    clearTimeout(K.askTimer);
    var me = K.ask = { name: name, at: Date.now(), naming: !!naming }, def = shKey(name) === 'default';
    setText($('nxshaskwhat'), def ? (there ? 'Save over the default?' : 'Save as the default?') : 'Save over the preset ' + name + '?');
    setText($('nxshaskwhy'), def ? 'A plain Play starts with these values.' : 'Its values are replaced by these.');
    $('nxshaskwhat').title = $('nxshaskwhat').textContent;
    K.askTimer = setTimeout(function () { if (K.ask === me) shAskBack('Nothing was saved.'); }, ASK_MS);
    drawSh();
    $('nxshkeep').focus({ preventScroll: true });
  }
  function shAskBack(said) {
    clearTimeout(K.askTimer);
    var had = K.ask;
    K.ask = null;
    drawSh();
    if (said) shSay(said);
    if (!had || !shVisible()) return;
    if (had.naming && K.naming) $('nxshname').focus({ preventScroll: true });
    else if (!$('nxshsave').disabled) $('nxshsave').focus({ preventScroll: true });
  }
  $('nxshsave').addEventListener('click', function () {
    var row = shRow();
    if (!row || K.busy || K.pick) return;
    if (!shStaff()) return shNa();
    var t = shTarget(row);
    shAskOpen(t[0], t[1], false);
  });
  $('nxshkeep').addEventListener('click', function () { shAskBack('Nothing was saved.'); });
  $('nxshsaveyes').addEventListener('click', function () {
    var q = K.ask;
    if (!q || K.busy || Date.now() - q.at < ASK_GUARD_MS) return;
    clearTimeout(K.askTimer);
    K.ask = null;
    shSave(q.name);
  });
  function shNameBack(said) {
    K.naming = false;
    drawSh();
    if (said) shSay(said);
    if (!$('nxshsaveas').disabled) $('nxshsaveas').focus({ preventScroll: true });
  }
  $('nxshsaveas').addEventListener('click', function () {
    var row = shRow();
    if (!row || K.busy) return;
    if (!shStaff()) return shNa();
    var max = (K.d.limits && K.d.limits.presets) || 16;
    if ((row.presets || []).length >= max) {
      return shRefused('A shader keeps up to ' + max + ' presets. Choose one under Preset and save over it.');
    }
    K.naming = true;
    $('nxshname').value = '';
    drawSh();
    $('nxshname').focus({ preventScroll: true });
  });
  $('nxshname').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('nxshnameok').click(); }
    else if (e.key === 'Escape') { e.preventDefault(); shNameBack(''); }
  });
  $('nxshnamecancel').addEventListener('click', function () { shNameBack(''); });
  $('nxshnameok').addEventListener('click', function () {
    var t = $('nxshname').value.trim();
    if (K.busy) return;
    if (!t) { shSay('Name the preset first.', true); $('nxshname').focus({ preventScroll: true }); return; }
    // the shader's presets read again first, so a list that is out of date cannot skip the question
    var id = K.id;
    K.busy = true;
    drawSh();
    api('GET', '/api/shaders', null, LIB_MS).then(function (r) {
      K.busy = false;
      if (r.ok) { K.d = r.data; shSeen(); }
      if (K.id !== id || !K.naming) { drawSh(); return; }
      var row = shRow(), hit = shHas(row, t);
      if (!r.ok) { shRefused(r.data.error || 'The presets could not be read'); drawSh(); return; }
      if (hit) shAskOpen(String(hit), true, true);
      else shSave(t);
    });
  });
  $('nxshask').addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); shAskBack('Nothing was saved.'); } });
  $('nxshreset').addEventListener('click', function () {
    var row = shRow();
    if (!row || K.busy) return;
    if (!canLive()) return shNa();
    var values = {}, controls = {}, spec = (K.d && K.d.controls) || {};
    shInputs(row).forEach(function (i) { if (i.type !== 'event' && i['default'] !== undefined) values[i.name] = i['default']; });
    SH_CTLS.forEach(function (c) { controls[c[0]] = num((spec[c[0]] || {})['default'], c[0] === 'hue' ? 0 : 1); });
    K.touched = 0;
    shSet({ values: values, controls: controls }, 'Reset to the shader\'s own values.');
    drawSh();
  });
  $('nxshpreset').addEventListener('change', function () {
    var name = $('nxshpreset').value, id = K.id;
    if (!name || !id) return;
    if (!(canLive() || canGuest())) { drawSh(); return; }
    var me = K.pick = { name: name, id: id, took: 0 };
    K.sent = null;
    K.queue = null;                          // (what waited was for the values before the preset)
    drawSh();
    api('POST', '/api/shaders/preset', { id: id, name: name }, SH_POST_MS).then(function (r) {
      if (!r.ok) {
        if (K.pick === me) K.pick = null;    // (the menu goes back to what the node names)
        shRefused(r.status === 0 ? 'The preset was not applied: the node did not answer.' : r.data.error || 'The preset was not applied');
      } else {
        me.took = Date.now();
        var w = 'Preset ' + name + ' on.'; shSay(w); say(w);
      }
      drawSh();
      shLoad();
      setTimeout(function () { if (shVisible()) shLoad(); }, 700);      // (the node applies it a moment after it answers)
    });
  });

  // ---- Audio-reactive (a popup over the whole panel from the top, as an FX slot's) ----
  function shSoundSay(text, isErr) {
    putLine($('nxshsoundmsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  function shMapOf() { return (K.sound && K.sound.config && K.sound.config.map) || null; }
  function shSoundOpen(i, from, key) {
    if (K.sheet || F.sheet || F.sset || P.sheet || L.item) return;
    var m = shMapOf() || {};
    K.sheet = { name: i.name, label: shLabel(i), from: from ? from.id : '', busy: false, again: false, swallow: key || null };
    K.form = { source: m.source || 'level', rest: num(m.rest, 0), depth: num(m.depth, 0.5), smooth: num(m.smooth, 1.5) };
    K.formTouched = 0;
    shSoundSay('');
    drawShSound();
    var sheet = $('nxshsound');
    sheet.hidden = false;
    guard(sheet);
    $('nxshsoundclose').focus({ preventScroll: true });
    if (!K.sound) shLoad();
  }
  function shSoundClose(force) {
    var x = K.sheet;
    if (!x) return;                         // (a request on its way still lands: its answer is drawn on the rows)
    K.sheet = null;
    $('nxshsound').hidden = true;
    if (force) return;
    var back = x.from ? $(x.from) : null;
    if (back) back.focus({ preventScroll: true });
  }
  function shSoundHeld() { return Date.now() - K.formTouched < 1500; }
  function shSoundWords(k, v) { return k === 'rest' ? Math.round(v * 100) + '%' : k === 'depth' ? (v > 0 ? '+' : '') + Math.round(v * 100) + '%' : shown(v) + ' s'; }
  var SH_SOUND = { rest: 'nxshsoundrest', depth: 'nxshsounddepth', smooth: 'nxshsoundsmooth' };
  function drawShSound() {
    var x = K.sheet;
    if (!x) return;
    var row = shRow(), i = row ? shInputs(row).filter(function (y) { return y.name === x.name && shNumberInput(y); })[0] : null;
    if (!i) return shSoundClose(true);      // (another shader on the screen: its controls are not these)
    var snd = K.sound, cfg = (snd && snd.config) || {}, m = cfg.map || {}, here = shMapped() === x.name;
    setText($('nxshsoundname'), x.label);
    $('nxshsoundon').setAttribute('aria-pressed', here ? 'true' : 'false');
    $('nxshsoundoff').setAttribute('aria-pressed', here ? 'false' : 'true');
    $('nxshsoundon').disabled = $('nxshsoundoff').disabled = !snd;      // (not greyed while a request is out: the cursor stays on it)
    var src = $('nxshsoundsrc'), bands = (snd && Array.isArray(snd.bands)) ? snd.bands : [];
    var bkey = JSON.stringify(bands.map(function (b) { return [b.n, b.name]; }));
    if (src.getAttribute('data-key') !== bkey) {
      src.setAttribute('data-key', bkey);
      src.textContent = '';
      [['level', 'Level'], ['beat', 'Beat']].concat(bands.map(function (b) { return ['band' + b.n, sentence(String(b.name))]; }))
        .forEach(function (o) { src.appendChild(el('option', null, o[1], { value: o[0] })); });
    }
    // while this control follows the sound, the form is the node's mapping (another device may change it)
    if (here && !shSoundHeld() && !x.busy) K.form = { source: m.source, rest: num(m.rest, 0), depth: num(m.depth, 0.5), smooth: num(m.smooth, 1.5) };
    var f = K.form;
    src.disabled = !snd;
    if (src.value !== f.source && document.activeElement !== src) src.value = f.source;
    Object.keys(SH_SOUND).forEach(function (k) {
      var r = $(SH_SOUND[k]);
      r.disabled = !snd;
      if (!shSoundHeld()) {
        if (r.value !== String(f[k])) r.value = String(f[k]);
        setText($(SH_SOUND[k] + 'out'), shSoundWords(k, f[k]));
      }
    });
    var other = m.on && m.input && m.input !== x.name ? m.input : '';
    var otherIn = other ? shInputs(row).filter(function (y) { return y.name === other; })[0] : null;
    var st = (snd && snd.map_state) || {};
    var note = !snd ? (K.soundWhy || 'Reading the sound...')
      : (here ? 'On: ' + x.label + ' follows the sound.' + (st.what ? ' ' + sentence(String(st.what)) + '.' : '')
        : other ? 'Audio-reactive is on for ' + (otherIn ? shLabel(otherIn) : other + ', which this shader does not have') + '. On moves it here.'
          : 'Off. On makes ' + x.label + ' follow the sound.')
        + (cfg.on === false ? ' The node is not listening now: the owner switches the sound on in Setup, Audio and tempo.' : '');
    setText($('nxshsoundnote'), note);
  }
  function shMapSend(body, said) {
    var x = K.sheet;
    if (!x) return;
    if (x.busy) { x.again = true; return; }
    x.busy = true;
    drawShSound();
    api('POST', '/api/sound/map', body, SH_POST_MS).then(function (r) {
      x.busy = false;
      if (r.ok) { K.sound = r.data; if (K.sheet === x) shSoundSay(said); say(said); }
      else { var t = sentence(r.data.error || 'The node did not take it'); shSoundSay(t, true); say(t, true); }
      drawSh();
      drawShSound();
      // (a setting changed while the answer was on its way: what the form says now goes)
      if (x.again && K.sheet === x) { x.again = false; if (shMapped() === x.name) shMapSend(shForm(), 'Audio-reactive: ' + x.label + ', changed.'); }
    });
  }
  function shForm() { var f = K.form; return { source: f.source, rest: f.rest, depth: f.depth, smooth: f.smooth }; }
  $('nxshsoundonoff').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-o]') : null, x = K.sheet;
    if (!b || b.disabled || !x || x.busy) return;
    var on = b.getAttribute('data-o') === 'on', here = shMapped() === x.name, m = shMapOf() || {};
    if (on ? here : !m.on) return;          // (Off takes the node's mapping off whatever control it is on)
    var body = on ? Object.assign({ on: true, input: x.name }, shForm()) : { on: false };
    shMapSend(body, on ? 'Audio-reactive: ' + x.label + ' follows the sound.' : 'Audio-reactive is off.');
  });
  $('nxshsoundsrc').addEventListener('change', function () {
    var x = K.sheet;
    if (!x) return;
    K.form.source = $('nxshsoundsrc').value;
    if (shMapped() === x.name) shMapSend({ source: K.form.source }, 'Audio-reactive follows ' + $('nxshsoundsrc').selectedOptions[0].textContent.toLowerCase() + '.');
  });
  Object.keys(SH_SOUND).forEach(function (k) {
    var r = $(SH_SOUND[k]);
    r.addEventListener('input', function () { K.formTouched = Date.now(); K.form[k] = +r.value; setText($(SH_SOUND[k] + 'out'), shSoundWords(k, +r.value)); });
    // (sent on letting go: the node keeps the mapping in its settings)
    r.addEventListener('change', function () {
      var x = K.sheet;
      K.formTouched = Date.now();
      K.form[k] = +r.value;
      if (!x || shMapped() !== x.name) return;
      var o = {};
      o[k] = +r.value;
      shMapSend(o, 'Audio-reactive: ' + r.parentNode.querySelector('span').textContent + ' ' + shSoundWords(k, +r.value) + '.');
    });
  });
  $('nxshsoundclose').addEventListener('click', function () { shSoundClose(); });
  sheetKeys($('nxshsound'), function () { shSoundClose(); });
  // The key whose press opened the popup is still down, and Enter repeats: it does nothing in the popup until let go.
  document.addEventListener('keydown', function (e) {
    var x = K.sheet;
    if (x && x.swallow && e.key === x.swallow) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keyup', function (e) {
    var x = K.sheet;
    if (x && x.swallow && e.key === x.swallow) { e.preventDefault(); e.stopPropagation(); x.swallow = null; }
  }, true);
  window.addEventListener('blur', function () { if (K.sheet) K.sheet.swallow = null; K.downKey = null; });

  // ---- Library ----------------------------------------------------------------------------
  // What the node holds, by kind (D159): Clips and Stills (GET /api/media; a still is a picture file), Inputs (the
  // NDI sources of GET /api/ndi, which only an Operator and an Owner may read, and the capture devices of
  // GET /api/inputs) and Shaders (GET /api/shaders). The lists are read when the tab is opened and at Refresh. A row
  // opens the item over the whole panel from the top: what the node says of it, Play now, Add to a pad (the bank and
  // the pad from menus), and Rename and Delete where the node has them; Delete asks in place first. Add, at the top,
  // sends files to the node: clips and stills to its own upload route, shaders as POST /api/shaders. Nothing here is
  // new to the node, and every request is checked by the node again: a refusal is said at the control.
  var UPLOAD = '/api/media/upload';         // the server's own route (policy.OUTSIDE): the file is the body
  var ADD_WORDS = { clips: 'Add clips', stills: 'Add stills', inputs: 'Add', shaders: 'Add shaders' };
  var ACCEPT = { clips: 'video/*,audio/*,.mp4,.mov,.mkv,.avi,.webm,.m4v,.mpg,.mpeg,.ts,.wmv,.mp3,.wav,.flac,.ogg,.oga,.m4a,.aac,.opus',
    stills: 'image/png,image/jpeg,image/bmp,image/gif,.png,.jpg,.jpeg,.bmp,.gif', shaders: '.fs' };
  var ONE = { clips: 'Clip', stills: 'Still', shaders: 'Shader', ndi: 'NDI', capture: 'Capture' };
  var ASK_MS = 20000;                       // a delete question waits this long, as in the classic panel (#336)
  var L = { kind: 'clips', media: null, shaders: null, ndi: null, inputs: null, asked: false, again: false, againSaid: '', item: null, adding: false };
  function megabytes(n) {
    return typeof n !== 'number' ? '' : n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : n >= 104858 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function extOf(name) { var m = /(\.[^./]+)$/.exec(String(name || '')); return m ? m[1] : ''; }
  function folderOf(name) { var i = String(name).indexOf('/'); return i > 0 ? sentence(String(name).slice(0, i)) : ''; }
  function libSay(text, isErr) {
    putLine($('nxlibmsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  // An upload's answer on the line under Add (D177); the note of what is taken when nothing else is said there
  function libWords() {
    var w = L.said, line = $('nxlibmsg');
    if (w) { putLine(line, 'nx-padmsg', saidText(w), saidBad(w), w); return; }
    var note = L.adding ? '' : L.kind === 'shaders' ? isfNote(L.shaders && L.shaders.ok ? L.shaders.data : null, 'generator')
      : L.kind === 'clips' || L.kind === 'stills' ? mediaNote(L.media && L.media.ok ? L.media.data : null, L.kind) : '';
    // the note stands only where nothing else is said: a word of an Add stays until the next Add
    if (line.textContent && line.textContent !== line.__note) return;
    line.__note = note;
    putLine(line, 'nx-padmsg', note, false, null);
  }
  $('nxlibmsg').addEventListener('click', function () { saidNext(L.said, libWords); });
  function libBar(part) { $('nxlibbar').style.width = (Math.round(Math.max(0, Math.min(1, part)) * 1000) / 10) + '%'; }

  // Every list at once, so a kind is drawn at once when it is chosen. NDI is read only by those the node lets read it.
  // A read asked for while one is out (a Refresh, the end of an Add) is made when that one ends, so it is never lost;
  // each request is given up after LIB_MS, so a node that never answers cannot hold the lists for good.
  var LIB_MS = 15000;
  function libLoad(said) {
    if (!S.device || S.leaving) return;
    if (L.asked) { L.again = true; if (said) L.againSaid = said; return; }
    L.asked = true;
    L.again = false;
    var asks = [api('GET', '/api/media', null, LIB_MS).then(function (r) { L.media = r; if (r.ok) picRetry(); }),
      api('GET', '/api/inputs', null, LIB_MS).then(function (r) { L.inputs = r; })];
    // (what the node does not have is not asked for, D179)
    if (nodeHas('shaders')) asks.push(api('GET', '/api/shaders', null, LIB_MS).then(function (r) { L.shaders = r; }));
    else L.shaders = null;
    if (canLive() && nodeHas('inputs-ndi')) asks.push(api('GET', '/api/ndi', null, LIB_MS).then(function (r) { L.ndi = r; }));
    else L.ndi = null;
    Promise.all(asks).then(function () {
      L.asked = false;
      drawLib();
      if (L.item) drawItem();
      if (said) say(said);
      if (L.again) { var next = L.againSaid; L.againSaid = ''; libLoad(next); }
    });
  }
  // The rows of a kind: [{key, kind, id, name, meta, raw, off}] and, between them, a sentence as {note}.
  function libRows(k) {
    var out = [];
    if (k === 'clips' || k === 'stills') {
      var m = L.media;
      if (!m) return [{ note: 'Reading the files...' }];
      if (!m.ok) return [{ note: sentence(m.data.error || 'The files could not be read') + '.' }];
      var list = Array.isArray(m.data.details) ? m.data.details : (m.data.files || []).map(function (n) { return { name: n }; });
      list.forEach(function (f) {
        if (!f || typeof f.name !== 'string' || IMAGE.test(f.name) !== (k === 'stills')) return;
        var label = String(f.label || base(f.name));
        out.push({ key: k + ':' + f.name, kind: k, id: f.name, label: label, name: stem(label), raw: f,
          meta: [extOf(label).slice(1).toUpperCase(), megabytes(f.size), folderOf(f.name)].filter(Boolean).join(' · ') });
      });
      return out.length ? out : [{ note: k === 'stills' ? 'No stills on the node yet.' : 'No clips on the node yet.' }];
    }
    if (k === 'shaders') {
      var s = L.shaders;
      if (!s) return [{ note: 'Reading the shaders...' }];
      if (!s.ok) return [{ note: sentence(s.data.error || 'The shaders could not be read') + '.' }];
      if (s.data.enabled === false) return [{ note: 'Shaders are off on this node.' }];
      (s.data.shaders || []).forEach(function (x) {
        if (!x || typeof x.id !== 'string') return;
        var n = Array.isArray(x.presets) ? x.presets.length : 0;
        out.push({ key: 'shaders:' + x.id, kind: 'shaders', id: x.id, name: shaderNice(x.id), raw: x, off: !!x.error,
          meta: x.error ? 'Cannot be shown' : [x.cost ? sentence(x.cost) : '', n ? n + (n === 1 ? ' preset' : ' presets') : '', x.source === 'uploaded' ? 'Added' : ''].filter(Boolean).join(' · ') });
      });
      return out.length ? out : [{ note: 'No shaders on the node yet.' }];
    }
    if (canLive() && nodeHas('inputs-ndi')) {
      var d = L.ndi, seen = {};
      if (!d) out.push({ note: 'Looking for NDI sources...' });
      else if (!d.ok) out.push({ note: sentence(d.data.error || 'The NDI sources could not be read') + '.' });
      else {
        (d.data.sources || []).forEach(function (x) {
          seen[x.id] = true;
          out.push({ key: 'ndi:' + x.id, kind: 'ndi', id: x.id, name: String(x.name), raw: x, now: true, off: !!x.twins,
            meta: ['NDI', ndiLine(x.name, x.twins ? 'two senders use this name' : 'on the network', String(x.from || ''))].join(' · ') });
        });
        (d.data.allowed || []).forEach(function (x) {
          if (!seen[x.id]) out.push({ key: 'ndi:' + x.id, kind: 'ndi', id: x.id, name: String(x.name), raw: x, now: false, meta: ['NDI', ndiLine(x.name, 'not on the network now', String(x.from || ''))].join(' · ') });
        });
      }
    }
    var c = L.inputs;
    if (c && c.ok) (c.data.devices || []).forEach(function (x) {
      if (x && typeof x.id === 'string') out.push({ key: 'capture:' + x.id, kind: 'capture', id: x.id, name: String(x.name || x.id), raw: x, meta: 'Capture · ' + x.id });
    });
    if (!c && !out.length) return [{ note: 'Reading the inputs...' }];
    return out.some(function (x) { return !x.note; }) ? out : out.concat([{ note: 'No inputs on the node yet.' }]);
  }
  function libPlaying(x, pl) {
    if (!pl || pl.running === false) return false;
    if (x.kind === 'clips' || x.kind === 'stills') return !!pl.path && base(pl.path) === base(x.id);
    if (x.kind === 'shaders') return typeof pl.shader === 'string' && pl.shader === x.id.replace(/\.fs$/, '');
    if (x.kind === 'ndi') return !!pl.ndi && pl.ndi_id === x.id;
    return !!pl.capture && (pl.capture === x.id || pl.capture.device === x.id);
  }
  // A shader whose file names a non-commercial licence (D183): the mark informs, and stops nothing, Auto included (D184)
  function nonCom(x) { return x.kind === 'shaders' && !!x.raw && x.raw.licence === 'non-commercial'; }
  function storeLine() {
    var m = L.media, d = m && m.ok ? m.data : null, md = (d && d.media_drive) || {};
    if (!m) return ['Storage', 'Reading...', ''];
    if (!d) return ['Storage', sentence(m.data.error || 'Not read') + '.', 'nx-warn'];
    var name = md.state === 'in' ? 'Media drive' + (md.label ? ' ' + md.label : '') : 'This node';
    if (md.text) return [name, String(md.text), 'nx-warn'];
    return [name, [typeof d.free === 'number' ? megabytes(d.free) + ' free' : '', d.max_upload ? 'largest file ' + megabytes(d.max_upload) : ''].filter(Boolean).join(' · '), ''];
  }
  function drawLib() {
    var k = L.kind, pl = (S.status && S.status.player) || {};
    Array.prototype.forEach.call($('nxlibkinds').children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-k') === k ? 'true' : 'false'); });
    var add = $('nxlibadd');
    add.hidden = !mayAssign();             // adding files is an Operator's and an Owner's
    add.classList.toggle('nx-off', k === 'inputs');     // (Inputs adds nothing: its room is kept, so Refresh stays where it is)
    add.disabled = L.adding || k === 'inputs';
    setText(add, L.adding ? 'Adding...' : ADD_WORDS[k]);
    $('nxlibpaste').hidden = !mayAssign() || k !== 'shaders';     // (Refresh keeps its width, so it does not move)
    $('nxlibpaste').disabled = L.adding;
    libWords();
    var sl = storeLine();
    setText($('nxstorename'), sl[0]);
    setText($('nxstoreline'), sl[1]);
    $('nxstoreline').title = sl[1];
    $('nxstoreline').className = 'nx-m' + (sl[2] ? ' ' + sl[2] : '');
    var rows = libRows(k), list = $('nxliblist');
    var key = JSON.stringify([k, rows.map(function (x) { return [x.key, x.name, x.meta, x.note, x.off, !x.note && libPlaying(x, pl), x.raw && x.raw.thumb, nonCom(x)]; })]);
    if (list.getAttribute('data-key') === key) return;
    var at = document.activeElement, focused = at && at.parentNode === list ? at.getAttribute('data-key') : null;
    list.setAttribute('data-key', key);
    list.textContent = '';
    rows.forEach(function (x) {
      if (x.note) { var line = el('div', 'nx-row'); line.appendChild(words([[''], [x.note]])); list.appendChild(line); return; }
      var on = libPlaying(x, pl);
      var ndi = x.kind === 'ndi';
      var row = el('button', 'nx-row' + (ndi ? ' nx-ndi' : ''), null, { type: 'button', 'data-key': x.key, 'aria-controls': 'nxitem', 'aria-label': x.name + ', ' + x.meta + (nonCom(x) ? ', Non-commercial' : '') + (on ? ', playing' : '') + '. Open.' });
      if (x.kind === 'clips' || x.kind === 'stills' || x.kind === 'shaders') row.appendChild(picBox(x.id, x.raw && x.raw.thumb, x.kind === 'shaders'));
      var said = row.appendChild(words([[ndi ? ndiSplit(x.name)[0] : x.name, '', ndi ? x.name : ''], [x.meta, 'nx-m']]));
      if (nonCom(x)) said.appendChild(el('span', 'nx-chip nx-nc', 'Non-commercial'));
      row.appendChild(on ? el('span', 'nx-chip nx-live', 'Live') : el('span', 'nx-chev', 'Open'));
      row.addEventListener('click', function () { itemOpen(x, row); });
      list.appendChild(row);
    });
    if (focused) { var back = list.querySelector('[data-key="' + CSS.escape(focused) + '"]'); if (back) back.focus({ preventScroll: true }); }
  }
  $('nxlibkinds').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-k]') : null;
    if (!b) return;
    L.kind = b.getAttribute('data-k');
    if (L.said) { L.said = null; libSay(''); }       // an Add's answer of shaders is not said under another kind
    drawLib();
  });
  $('nxlibrefresh').addEventListener('click', function () { libLoad('Library read again.'); loadPads(); });

  // Add: files go one after another; the line under the buttons says how far, and what the node answered.
  $('nxlibadd').addEventListener('click', function () {
    if (L.adding || L.kind === 'inputs' || !mayAssign()) return;
    var f = $('nxlibfile');
    f.accept = ACCEPT[L.kind];
    f.setAttribute('data-k', L.kind);
    f.click();
  });
  $('nxlibfile').addEventListener('change', function () {
    var input = $('nxlibfile'), files = Array.prototype.slice.call(input.files || []), kind = input.getAttribute('data-k') || L.kind;
    input.value = '';
    if (files.length) libAdd(files, kind);
  });
  function addFile(file) {
    return new Promise(function (resolve) {
      var max = L.media && L.media.ok ? L.media.data.max_upload : 0;
      if (max && file.size > max) return resolve('larger than the node takes (' + megabytes(max) + ')');
      var xhr = new XMLHttpRequest();
      xhr.open('POST', UPLOAD + '?name=' + encodeURIComponent(file.name));
      xhr.setRequestHeader('X-MCTL-Request', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = function (e) {
        if (!e.lengthComputable || !e.total) return;
        libBar(e.loaded / e.total);
        libSay('Adding ' + file.name + ': ' + Math.floor(100 * e.loaded / e.total) + '%');
      };
      xhr.onload = function () {
        var reply = {};
        try { reply = JSON.parse(xhr.responseText); } catch (e) { /* no words from the node */ }
        if (xhr.status === 401) notPaired();
        if (xhr.status === 200) L.up = reply.uploaded || null;
        resolve(xhr.status === 200 ? null : String(reply.error || 'refused (' + xhr.status + ')'));
      };
      xhr.onerror = function () { resolve('the connection was lost'); };
      libBar(0);
      libSay('Adding ' + file.name + '...');
      xhr.send(file);
    });
  }
  function addShader(file) {
    return new Promise(function (resolve) {
      var lim = L.shaders && L.shaders.ok && L.shaders.data.limits ? L.shaders.data.limits.bytes : 0;
      if (lim && file.size > lim) return resolve('larger than ' + Math.round(lim / 1024) + ' KB');
      var reader = new FileReader();
      reader.onload = function () {
        libSay('Adding ' + file.name + '...');
        api('POST', '/api/shaders', { action: 'upload', name: file.name, source: String(reader.result) }).then(function (r) {
          var why = String(r.data.error || 'refused');
          if (r.ok) L.up = r.data.uploaded || null;
          resolve(r.ok ? null : why.indexOf(file.name + ': ') === 0 ? why.slice(file.name.length + 2) : why);
        });
      };
      reader.onerror = function () { resolve('the file could not be read'); };
      reader.readAsText(file);
    });
  }
  // An upload whose picture is being made (`thumb: "making"`, D181): the lists are read again every PIC_LOOK_MS,
  // for PIC_LOOK_FOR at most, until its row has the picture's key or none comes soon; then the usual reads. Only for
  // "making": a "made" or "pending" answer starts no look. One chain at a time: a new
  // Add joins it and moves its end. No read while the Library is not the shown area or the page is hidden. The row
  // keeps its place and size: the picture fills the box it already has.
  var PIC_LOOK_MS = 2000, PIC_LOOK_FOR = 20000, picWait = [], picEnd = 0, picTimer = null;
  // Done with an upload: its row has the picture, the node says none comes soon (`thumb_failed`), or the row is gone.
  function picDone(w) {
    var list = w.shader ? (L.shaders && L.shaders.ok ? L.shaders.data.shaders : null)
      : (L.media && L.media.ok ? L.media.data.details : null);
    if (!Array.isArray(list)) return false;
    var row = list.filter(function (x) { return x && (w.shader ? x.id : x.name) === w.name; })[0];
    return !row || (typeof row.thumb === 'string' && !!row.thumb) || row.thumb_failed === true;
  }
  function picLook(wait) {
    if (!wait.length) return;
    picWait = picWait.concat(wait);
    picEnd = Date.now() + PIC_LOOK_FOR;
    if (picTimer) return;
    (function next() {
      picTimer = setTimeout(function () {
        picTimer = null;
        picWait = picWait.filter(function (w) { return !picDone(w); });
        if (!picWait.length || Date.now() > picEnd || !S.device || S.leaving) { picWait = []; return; }
        if (S.tab === 'library' && document.visibilityState !== 'hidden') libLoad();
        next();
      }, PIC_LOOK_MS);
    })();
  }
  function libAdd(files, kind) {
    L.adding = true;
    drawLib();
    var results = [], wait = [];
    L.said = null;
    files.reduce(function (chain, file) {
      return chain.then(function () { L.up = null; return kind === 'shaders' ? addShader(file) : addFile(file); }).then(function (why) {
        results.push(kind === 'shaders' ? isfResult(file.name, L.up, why) : clipResult(file.name, L.up, why));
        if (!why && L.up && L.up.thumb === 'making' && typeof L.up.name === 'string') wait.push({ shader: kind === 'shaders', name: L.up.name });
      });
    }, Promise.resolve()).then(function () {
      L.adding = false;
      libBar(0);
      // each file's result, as Setup > Shaders and Auto says it (D177); a clip's says how it will play here (D180)
      var words = L.said = isfWords(results);
      libWords();
      say(words.list.join(' '), words[1]);
      drawLib();
      libLoad();
      picLook(wait);
    });
  }

  // ---- Library: Paste code (D183, D184) ----------------------------------------------------------
  // Shader code as text, over the whole panel from the top: POST /api/shaders {action: paste}. What the code is (ISF or
  // Shadertoy), and so whether Source and Credit are needed, is the node's to say: both are always shown, and a refusal
  // stands at the field it names, with everything typed kept. A name in use is asked about in the place of the name.
  var SP_FIELDS = ['name', 'code', 'source', 'credit', 'licence'], SP_HINT = {};
  var SP = null;                            // the open form: {busy, asking, askedAt, unsure}
  // (a request that ended with no answer may have reached the node all the same)
  var SP_UNSURE = 'No answer from the node. It may have added the shader: check the list';
  SP_FIELDS.forEach(function (f) { SP_HINT[f] = $('nxsp' + f + 'm').textContent; });
  function stopped(t) { t = sentence(t); return /[.!?]$/.test(t) ? t : t + '.'; }
  // the line under a field: what the node refused of it, or what it takes; `as`: said as it is (it starts with a name)
  function spField(f, why, as) {
    var line = $('nxsp' + f + 'm'), s = line.firstElementChild;
    if (!s) { line.textContent = ''; s = line.appendChild(el('span')); }
    setText(s, why ? (as ? why + '.' : stopped(why)) : SP_HINT[f]);
    line.classList.toggle('nx-err', !!why);
    if (why) $('nxsp' + f).setAttribute('aria-invalid', 'true'); else $('nxsp' + f).removeAttribute('aria-invalid');
  }
  function spSay(text, isErr) { putLine($('nxspmsg'), 'nx-padmsg', isErr ? stopped(text) : String(text || ''), isErr, {}); }
  function drawPaste() {
    if (!SP) return;
    $('nxspnamerow').hidden = SP.asking;
    $('nxspask').hidden = !SP.asking;
    $('nxspcancel').disabled = $('nxspreplace').disabled = $('nxsprename').disabled = SP.busy;
    $('nxspadd').disabled = SP.busy || SP.asking;
    setText($('nxspadd'), SP.busy ? 'Adding...' : 'Add');
    SP_FIELDS.forEach(function (f) { $('nxsp' + f).disabled = SP.busy; });
  }
  function spOpen() {
    if (SP || L.adding || L.item || P.sheet || L.kind !== 'shaders' || !mayAssign()) return;
    SP = { busy: false, asking: false, askedAt: 0, unsure: false };
    SP_FIELDS.forEach(function (f) { $('nxsp' + f).value = f === 'licence' ? 'none' : ''; spField(f, ''); });
    spSay('');
    drawPaste();
    $('nxsppaste').hidden = false;
    guard($('nxsppaste'));
    $('nxspcancel').focus({ preventScroll: true });
  }
  function spClose() {
    if (!SP || SP.busy) return;             // a request on its way is not left: its answer is drawn
    if (SP.unsure) libLoad();
    SP = null;
    $('nxsppaste').hidden = true;
    $('nxspcode').value = '';
    drawLib();
    var b = $('nxlibpaste');
    (!b.disabled && b.getClientRects().length ? b : $('nxlibkinds').querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
  }
  // The field a refusal is about: the node's message starts with the field's name (400), or is of the code (any other
  // 400, and 422). '' is no field's: the line at the top says it.
  function spWhere(status, why) {
    var m = status === 400 ? /^(Name|Source|Credit|Licence)\b/.exec(why) : null;
    if (m) return m[1].toLowerCase();
    if (status === 409 && /name of a bundled shader/.test(why)) return 'name';
    return status === 400 || status === 422 ? 'code' : '';
  }
  function spRefused(f, why, as) {
    spField(f, why, as);
    var line = $('nxsp' + f + 'm');
    // (what was refused of the code is read, not typed at: the cursor stays on Add, so no keyboard covers the words)
    if (f === 'code') $('nxspadd').focus({ preventScroll: true }); else $('nxsp' + f).focus({ preventScroll: true });
    line.scrollIntoView({ block: 'nearest' });
    if (f !== 'code') $('nxsp' + f).scrollIntoView({ block: 'nearest' });
  }
  function spSend(replace) {
    var f = SP;
    if (!f || f.busy) return;
    var name = $('nxspname').value.trim(), code = $('nxspcode').value, body = { action: 'paste', name: name, code: code };
    ['source', 'credit', 'licence'].forEach(function (k) { var v = $('nxsp' + k).value.trim(); if (v) body[k] = v; });
    if (replace) body.replace = true;
    f.asking = false;
    spSay('');
    SP_FIELDS.forEach(function (k) { spField(k, ''); });
    var lim = L.shaders && L.shaders.ok && L.shaders.data.limits ? L.shaders.data.limits.bytes : 0;
    if (lim && new Blob([code]).size > lim) { drawPaste(); return spRefused('code', 'larger than ' + Math.round(lim / 1024) + ' KB'); }
    f.busy = true;
    drawPaste();
    var slow = setTimeout(function () { spSay(WAITING); }, 1500);
    api('POST', '/api/shaders', body, SET_POST_MS).then(function (r) {
      clearTimeout(slow);
      f.busy = false;
      if (r.ok) { spDone(name, r.data); return; }
      var why = String(r.data.error || 'refused (' + r.status + ')'), file = /\.fs$/.test(name) ? name : name + '.fs';
      if (why.indexOf(file + ': ') === 0) why = why.slice(file.length + 2);
      spSay('');
      if (r.status === 409 && /already exists/.test(why)) {
        f.asking = true;
        f.askedAt = Date.now();
        var what = 'Replace ' + name.replace(/\.fs$/, '') + '?';
        setText($('nxspaskwhat'), what);
        $('nxspaskwhat').title = what;
        spField('name', why);
        drawPaste();
        $('nxsprename').focus({ preventScroll: true });
        $('nxspask').scrollIntoView({ block: 'nearest' });
        return;
      }
      drawPaste();
      var at = spWhere(r.status, why), named = at === 'name' && why.indexOf(file + ' ') === 0;
      if (named) why = name + why.slice(file.length);       // (the name as it was typed)
      if (at) { spRefused(at, why, named); return; }
      if (!r.status) f.unsure = true;
      spSay(r.status ? why : SP_UNSURE, true);
      $('nxspadd').focus({ preventScroll: true });
    });
  }
  // Added: the form closes, and the line under Add says it as an upload's answer (D177) with the node's first note; more
  // notes are read one after another with a tap on the line, as the results of several files are.
  function spDone(name, d) {
    var up = d.uploaded || {}, notes = d.pasted && Array.isArray(d.pasted.notes) ? d.pasted.notes.map(String) : [];
    var first = isfResult(up.name || name, up)[0], all = [first].concat(notes).join(' ');
    var w = isfWords([[[first].concat(notes.slice(0, 1)).join(' ') + (notes.length > 1 ? ' Tap here to read more.' : ''), false]]);
    notes.slice(1).forEach(function (n) { w.list.push(n); w.bad.push(false); });
    L.said = w;
    spClose();
    libWords();
    say(all);
    libLoad();
    if (up.thumb === 'making' && typeof up.name === 'string') picLook([{ shader: true, name: up.name }]);
  }
  $('nxlibpaste').addEventListener('click', spOpen);
  $('nxspcancel').addEventListener('click', spClose);
  sheetKeys($('nxsppaste'), spClose);
  $('nxspadd').addEventListener('click', function () { if (SP && !SP.asking) spSend(false); });
  $('nxspreplace').addEventListener('click', function () { if (SP && SP.asking && Date.now() - SP.askedAt >= ASK_GUARD_MS) spSend(true); });
  $('nxsprename').addEventListener('click', function () {
    if (!SP || SP.busy) return;
    SP.asking = false;
    spField('name', '');
    drawPaste();
    $('nxspname').focus();
    $('nxspname').select();
  });
  SP_FIELDS.forEach(function (f) { $('nxsp' + f).addEventListener('input', function () { spField(f, ''); }); });

  // ---- Library: an opened item ---------------------------------------------------------------
  function itemSay(text, isErr) {
    putLine($('nxitemmsg'), 'nx-padmsg', isErr ? sentence(text) : String(text || ''), isErr, {});
  }
  function isFile(x) { return x.kind === 'clips' || x.kind === 'stills'; }
  function itemMayPlay(x) { return isFile(x) || x.kind === 'shaders' ? canLive() || canGuest() : canLive(); }      // a Guest plays files and shaders (D80)
  function itemMayEdit(x) { return mayAssign() && (isFile(x) || (x.kind === 'shaders' && x.raw.source === 'uploaded')); }
  function padsHolding(x) {                // the pads that hold this item, by their numbers
    var out = [];
    P.banks.forEach(function (bk, b) {
      (bk.pads || []).forEach(function (p, i) {
        var hit = isFile(x) ? !!p.file && (p.file === x.id || base(p.file) === base(x.id)) : x.kind === 'shaders' ? padShader(p) === x.id : x.kind === 'ndi' ? padNdi(p) === x.id : false;
        if (hit) out.push(padId(b, i));
      });
    });
    return out;
  }
  // an address from a shader's file, to open: http and https only, or '' (then it is shown as text)
  function webAddress(t) { try { var u = new URL(String(t)); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch (e) { return ''; } }
  function itemFacts(it) {                 // [[name, value, class, address to open]] of what the node says of the item
    var x = it.x, r = x.raw || {}, out = [], pads = padsHolding(x);
    if (isFile(x)) {
      out.push(['File', x.label]);
      if (r.size) out.push(['Size', megabytes(r.size)]);
      if (folderOf(x.id)) out.push(['Folder', folderOf(x.id)]);
      var i = it.info;
      if (!i) out.push(['Details', 'Reading...']);
      else if (!i.ok) out.push(['Details', sentence(i.data.error || 'Not read') + '.', 'nx-warn']);
      else {
        var d = i.data;
        out.push(['Picture', d.codec ? [String(d.codec).toUpperCase(), d.width ? d.width + '×' + d.height : '', d.fps ? d.fps + ' fps' : ''].filter(Boolean).join(' · ') : 'None']);
        out.push(['Sound', d.audio ? String(d.audio) : 'None']);
        if (d.duration) out.push(['Length', clock(d.duration)]);
        if (d.container) out.push(['Format', String(d.container).split(',')[0]]);
        (Array.isArray(d.advice) ? d.advice : []).forEach(function (a) { out.push(['Note', String(a), 'nx-warn']); });
      }
    } else if (x.kind === 'shaders') {
      if (r.error) out.push(['Problem', sentence(String(r.error)), 'nx-warn']);
      if (r.description) out.push(['About', String(r.description)]);
      if (r.cost) out.push(['Load', sentence(String(r.cost))]);
      if (Array.isArray(r.categories) && r.categories.length) out.push(['Kind', r.categories.join(', ')]);
      if (Array.isArray(r.presets) && r.presets.length) out.push(['Presets', r.presets.join(', ')]);
      if (r.credit) out.push(['Credit', String(r.credit)]);
      var lic = String(r.licence_text || '');
      if (nonCom(x) && !/non-?commercial/i.test(lic)) lic = 'Non-commercial' + (lic ? ' · ' + lic : '');
      if (lic) out.push(['Licence', lic]);
      if (r.source_url) out.push(['Source', String(r.source_url), '', webAddress(r.source_url)]);
      out.push(['File', x.id]);
    } else if (x.kind === 'ndi') {
      if (r.from) out.push(['From', String(r.from)]);
      out.push(['Network', r.twins ? 'Two senders use this name. Not for a pad.' : x.now ? 'On the network now' : 'Not on the network now', r.twins || !x.now ? 'nx-warn' : '']);
    } else {
      out.push(['Device', x.id]);
      var cur = L.inputs && L.inputs.ok ? L.inputs.data : {};
      out.push(['Sizes', (cur.modes || []).join(', ')]);
    }
    if (x.kind !== 'capture') out.push(['Pads', pads.length ? pads.join(', ') : 'None']);
    return out;
  }
  function drawItem() {
    var it = L.item;
    if (!it) return;
    var x = it.x, busy = it.busy;
    setText($('nxitemhead'), x.kind === 'ndi' ? ndiSplit(x.name)[0] : x.name);
    $('nxitemhead').title = x.name;
    setText($('nxitemkind'), ONE[x.kind] + (x.meta && x.kind !== 'capture' ? ' · ' + x.meta.replace(/^NDI · /, '') : ''));
    // Play now, with the picture size for a capture device
    var mayPlay = itemMayPlay(x), mode = $('nxitemmode'), modes = x.kind === 'capture' && L.inputs && L.inputs.ok ? L.inputs.data.modes || [] : [];
    $('nxitemplayrow').hidden = !mayPlay;
    mode.hidden = x.kind !== 'capture';
    if (mode.getAttribute('data-key') !== modes.join('|')) {
      mode.setAttribute('data-key', modes.join('|'));
      mode.textContent = '';
      modes.forEach(function (m) { mode.appendChild(el('option', null, m, { value: m })); });
      if (modes.indexOf('720p30') >= 0) mode.value = '720p30';
    }
    $('nxitemplay').disabled = busy || !!x.off || (x.kind === 'capture' && !modes.length);
    // Add to a pad: the bank and the pad from menus (a capture device cannot be put on a pad)
    var mayAdd = mayAssign() && x.kind !== 'capture', bank = $('nxitembank'), pad = $('nxitempad');
    $('nxitemaddrow').hidden = !mayAdd;
    if (mayAdd) {
      if (it.bank >= P.banks.length) it.bank = 0;
      var bkey = P.banks.map(function (bk, b) { return bankLetter(b); }).join('|');
      if (bank.getAttribute('data-key') !== bkey) {
        bank.setAttribute('data-key', bkey);
        bank.textContent = '';
        P.banks.forEach(function (bk, b) { bank.appendChild(el('option', null, 'Bank ' + bankLetter(b), { value: String(b) })); });
      }
      bank.value = String(it.bank);
      var pads = (P.banks[it.bank] || {}).pads || [];
      if (it.pad === null || it.pad >= pads.length) {
        it.pad = 0;
        for (var i = 0; i < pads.length; i++) if (padEmpty(pads[i])) { it.pad = i; break; }
      }
      var pkey = JSON.stringify([it.bank, pads.map(function (p) { return padEmpty(p) ? '' : padName(p); })]);
      if (pad.getAttribute('data-key') !== pkey) {
        pad.setAttribute('data-key', pkey);
        pad.textContent = '';
        pads.forEach(function (p, n) { pad.appendChild(el('option', null, padId(it.bank, n) + ' · ' + (padEmpty(p) ? 'Empty' : padName(p)), { value: String(n) })); });
      }
      pad.value = String(it.pad);
      var target = pads[it.pad];
      setText($('nxitemadd'), !pads.length ? 'Add to pad' : (target && !padEmpty(target) ? 'Replace ' : 'Add to ') + padId(it.bank, it.pad));
      $('nxitemadd').disabled = busy || !pads.length || !!x.off;
      bank.disabled = pad.disabled = busy || !pads.length;
    }
    // Rename and Delete, and the two rows that stand in their place: the new name, and the question
    var mayEdit = itemMayEdit(x);
    $('nxitemedit').hidden = !mayEdit || it.naming || it.asking;
    $('nxitemrename').hidden = !isFile(x);
    $('nxitemrename').disabled = $('nxitemdelete').disabled = busy;
    $('nxitemnamerow').hidden = !it.naming;
    setText($('nxitemext'), extOf(x.label || x.id));
    $('nxitemnamesave').disabled = $('nxitemnamecancel').disabled = $('nxitemname').disabled = busy;
    $('nxitemask').hidden = !it.asking;
    // the question names the file with its type and says, in its second line, what the delete breaks
    var held = padsHolding(x).length, plays = libPlaying(x, (S.status && S.status.player) || {});
    var what = 'Delete ' + (isFile(x) ? x.label : x.id) + '?';
    var why = [plays ? 'Playing now' : '', held ? held + (held === 1 ? ' pad holds it' : ' pads hold it') : '', 'Cannot be undone'].filter(Boolean).join('. ') + '.';
    setText($('nxitemaskwhat'), what);
    $('nxitemaskwhat').title = what;
    setText($('nxitemaskwhy'), why);
    $('nxitemaskwhy').title = why;
    $('nxitemkeep').disabled = $('nxitemdelyes').disabled = busy;
    $('nxitemclose').disabled = busy;
    var facts = itemFacts(it), box = $('nxitemfacts'), fkey = JSON.stringify(facts);
    if (box.getAttribute('data-key') !== fkey) {
      box.setAttribute('data-key', fkey);
      box.textContent = '';
      facts.forEach(function (f) {
        var row = el('div', 'nx-row nx-fact');
        row.appendChild(el('span', 'nx-fk', f[0]));
        row.appendChild(f[3] ? el('a', 'nx-fv nx-fa', f[1], { href: f[3], target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' })
          : el('span', 'nx-fv' + (f[2] ? ' ' + f[2] : ''), f[1]));
        box.appendChild(row);
      });
    }
  }
  function itemOpen(x, from) {
    if (L.item || P.sheet) return;
    L.item = { x: x, from: from, info: null, naming: false, asking: false, busy: false, timer: null, bank: P.bank, pad: null };
    itemSay('');
    $('nxitemfacts').removeAttribute('data-key');
    drawItem();
    $('nxitem').hidden = false;
    $('nxitemclose').focus({ preventScroll: true });
    if (isFile(x)) {
      var it = L.item;
      api('POST', '/api/media/info', { name: x.id }).then(function (r) { if (L.item === it) { it.info = r; drawItem(); } });
    }
  }
  function itemClose() {
    var it = L.item;
    if (!it || it.busy) return;          // a request on its way is not left: its answer is drawn
    clearTimeout(it.timer);
    L.item = null;
    $('nxitem').hidden = true;
    $('nxitemfacts').textContent = '';
    $('nxitemfacts').removeAttribute('data-key');
    drawLib();
    var back = it.from && it.from.isConnected ? it.from : $('nxliblist').querySelector('[data-key="' + CSS.escape(it.x.key) + '"]');
    (back || $('nxlibkinds').querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
  }
  // The cursor to a control of the item: the one asked for if it can take it, the opening Delete for the two of the
  // question (gone once it ends), or else the item's first control, so it never drops to the page behind.
  function itemFocus(want) {
    var sheet = $('nxitem');
    function takes(e) { return !!e && sheet.contains(e) && !e.disabled && e.getClientRects().length > 0; }
    if ((want === $('nxitemdelyes') || want === $('nxitemkeep')) && !takes(want)) want = $('nxitemdelete');
    var to = takes(want) ? want : Array.prototype.filter.call(sheet.querySelectorAll('button, select, input'), takes)[0];
    if (to) to.focus({ preventScroll: true });
  }
  // One request of the item at a time; the node's refusal stays in the item's line with the item open. A refusal or
  // a failure also ends a delete question, so a delete is always asked again. When the request ends, the cursor goes
  // back to the control that was pressed (it was disabled meanwhile).
  function itemPost(path, body, slowWords, done) {
    var it = L.item;
    if (!it || it.busy) return;
    var pressed = document.activeElement;
    it.busy = true;
    itemSay('');
    drawItem();
    var slow = setTimeout(function () { itemSay(slowWords || WAITING); }, 1500);
    api('POST', path, body).then(function (r) {
      clearTimeout(slow);
      it.busy = false;
      if (L.item !== it) return;
      if (!r.ok) {
        clearTimeout(it.timer);
        it.asking = false;
        itemSay(r.data.error || 'Something went wrong', true);
        drawItem();
        itemFocus(pressed);
        return;
      }
      done(r.data);
      if (L.item === it) { drawItem(); itemFocus(pressed); }
      poll();
    });
  }
  $('nxitemclose').addEventListener('click', itemClose);
  sheetKeys($('nxitem'), itemClose);
  // Escape closes the item wherever the cursor is (on the page behind too), unless a request of it is on its way
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.defaultPrevented || !L.item || L.item.busy || $('nxitem').hidden || $('nxitem').contains(e.target)) return;
    e.preventDefault();
    itemClose();
  });
  $('nxitemplay').addEventListener('click', function () {
    var it = L.item;
    if (!it) return;
    var x = it.x, body = isFile(x) ? { file: x.id } : x.kind === 'ndi' ? { ndi: x.id } : x.kind === 'capture' ? { capture: { device: x.id, mode: $('nxitemmode').value } } : null;
    var path = x.kind === 'shaders' ? '/api/shaders/play' : '/api/play';
    itemPost(path, body || { id: x.id }, x.kind === 'ndi' || x.kind === 'capture' ? 'Connecting to ' + x.name + '...' : null, function () {
      var how = isFile(x) ? transitionSaid((S.status && S.status.mix) || {}) : '';
      itemClose();
      say('Playing ' + x.name + (how ? ' (' + how + ')' : '') + '.');
    });
  });
  $('nxitembank').addEventListener('change', function () { var it = L.item; if (!it) return; it.bank = parseInt($('nxitembank').value, 10) || 0; it.pad = null; drawItem(); });
  $('nxitempad').addEventListener('change', function () { var it = L.item; if (!it) return; it.pad = parseInt($('nxitempad').value, 10) || 0; drawItem(); });
  $('nxitemadd').addEventListener('click', function () {
    var it = L.item;
    if (!it || it.pad === null) return;
    var x = it.x, id = padId(it.bank, it.pad), body = { bank: it.bank, index: it.pad, label: String(x.name).slice(0, 40) };
    if (isFile(x)) { body.file = x.id; body.ending = 'loop'; } else if (x.kind === 'shaders') body.shader = x.id; else body.ndi = x.id;
    itemPost('/api/pads', body, null, function (d) {
      if (Array.isArray(d.banks)) padsGot(d);
      drawPads();
      itemClose();
      say('Pad ' + id + ' now plays ' + body.label + '.');
    });
  });
  $('nxitemrename').addEventListener('click', function () {
    var it = L.item;
    if (!it) return;
    it.naming = true;
    drawItem();
    $('nxitemname').value = stem(it.x.label || it.x.id);
    $('nxitemname').focus();
    $('nxitemname').select();
  });
  function renameBack() { var it = L.item; if (!it) return; it.naming = false; drawItem(); $('nxitemrename').focus({ preventScroll: true }); }
  function renameSend() {
    var it = L.item;
    if (!it || it.busy) return;
    var x = it.x, ext = extOf(x.label || x.id), to = $('nxitemname').value.trim();
    if (!to || to === stem(x.label || x.id)) return renameBack();
    itemPost('/api/media/rename', { name: x.id, new: to + ext }, null, function () {
      itemClose();
      say(x.name + ' is now ' + to + '.');
      libLoad();
      loadPads();                          // pads that held the file follow it (the node renames them)
    });
  }
  $('nxitemnamecancel').addEventListener('click', renameBack);
  $('nxitemnamesave').addEventListener('click', renameSend);
  $('nxitemname').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); renameSend(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); renameBack(); }
  });
  // Delete asks in place, in the row it stands in; no answer in 20 seconds is a no, and says so, even while another
  // request of the item is on its way. The confirming Delete stands away from where the opening Delete was (Keep is
  // there) and takes no tap for ASK_GUARD_MS, so a double tap on Delete cannot delete before the question is read.
  var ASK_GUARD_MS = 500;
  function askBack(said) {
    var it = L.item;
    if (!it) return;
    var had = $('nxitem').contains(document.activeElement) ? document.activeElement : null;
    clearTimeout(it.timer);
    it.asking = false;
    drawItem();
    if (said) itemSay(said);
    if (!it.busy) itemFocus($('nxitemdelete'));
    else if (had && had.getClientRects().length === 0) itemFocus(null);       // (the question's own button is gone)
  }
  $('nxitemdelete').addEventListener('click', function () {
    var it = L.item;
    if (!it || it.busy) return;
    it.asking = true;
    it.askedAt = Date.now();
    drawItem();
    clearTimeout(it.timer);
    it.timer = setTimeout(function () { if (L.item === it && it.asking) askBack('Nothing was deleted.'); }, ASK_MS);
    $('nxitemkeep').focus({ preventScroll: true });
  });
  $('nxitemkeep').addEventListener('click', function () { askBack('Nothing was deleted.'); });
  $('nxitemdelyes').addEventListener('click', function () {
    var it = L.item;
    if (!it || !it.asking || it.busy || Date.now() - it.askedAt < ASK_GUARD_MS) return;
    clearTimeout(it.timer);
    var x = it.x, shader = x.kind === 'shaders';
    itemPost(shader ? '/api/shaders' : '/api/media/delete', shader ? { action: 'delete', id: x.id } : { name: x.id }, null, function (d) {
      it.asking = false;
      itemClose();
      var n = typeof d.pads_using === 'number' ? d.pads_using : 0;
      say(x.name + ' deleted.' + (n ? ' ' + n + (n === 1 ? ' pad held it.' : ' pads held it.') : ''));
      libLoad();
    });
  });

  // ---- Control ----------------------------------------------------------------------------
  // Running the room (D161): what needs attention, the presets and the projectors, from what the node has today.
  //   Needs attention: the node's own sentences from GET /api/health (power, temperature, the player, its helpers,
  //   storage, the projectors' warnings; OSC open for an Owner), and every projector that does not answer (GET
  //   /api/projectors), that one with Try again (POST /api/projector {id, action: state}) for an Operator and an Owner.
  //   Presets: the Room's scenes (GET /api/room), applied with POST /api/room/scene {scene}; they are made in Setup.
  //   Projectors: each with its state and On and Off (POST /api/projector {id, action}), and All on and All off
  //   ({id: all}); All off asks first, in place, as a delete does in the Library.
  // The node checks every request again. What a role may not do stays in its place and says why when it is pressed:
  // a watching device watches; through remote support nothing is switched off (D99); a Guest is not given a preset
  // that plays a stream, an NDI source or a render cue (policy._scene). A Guest's switch-off needs the node's second
  // request (policy.GuestControls): the page asks the question first, and sends the second request with the node's token.
  var CTL_POLL_MS = 2000;                   // the presets and the projectors are read this often while Control is in view
  var CTL_MS = 15000;                       // a read the node has not answered in this long is given up
  var CTL_POST_MS = 40000;                  // a projector command: the node waits up to 30 s for one off the network (api.PROJECTOR_WAIT)
  var REMOTE_OFF = 'Projectors are switched off by someone in the room, not through remote support.';
  var POWER_WORDS = { on: 'On', off: 'Off', 'warming up': 'Warming up', 'cooling down': 'Cooling down' };
  var C = { room: null, projs: null, roomWhy: '', projWhy: '', read: false, asked: false, again: false, failed: '',
    busy: {}, said: {}, needSaid: {}, presetSaid: null, allSaid: null, ask: null };
  function ctlVisible() { return S.tab === 'control' && document.visibilityState !== 'hidden'; }
  function ctlRemote() { return !!(S.device && S.device.remote); }
  function ctlWatch() { return reach() === 'watch' ? (guestsLocked() ? LOCKED : WATCH_ONLY) : ''; }

  // Both lists at once; a read asked for while one is out is made when it ends, and an answer asked for before a
  // change was sent is left out (the next read has it). A read that fails keeps what the node said last.
  function ctlLoad() {
    if (!S.device || S.leaving) return;
    if (C.asked) { C.again = true; return; }
    C.asked = true;
    C.again = false;
    var mine = asked + 1, got = {};
    Promise.all([api('GET', '/api/room', null, CTL_MS).then(function (r) { got.room = r; }),
      api('GET', '/api/projectors', null, CTL_MS).then(function (r) { got.projs = r; })]).then(function () {
      C.asked = false;
      if (!C.read || mine >= S.changed) {
        if (got.room.ok) C.room = got.room.data;
        else if (!C.room) C.roomWhy = sentence(got.room.data.error || 'The presets could not be read') + '.';
        if (got.projs.ok) C.projs = got.projs.data;
        else if (!C.projs) C.projWhy = sentence(got.projs.data.error || 'The projectors could not be read') + '.';
        var bad = [got.room, got.projs].filter(function (r) { return !r.ok; })[0];
        var failed = bad ? sentence(bad.data.error || 'Not read') : '';
        if (failed && failed !== C.failed && (C.room || C.projs)) say('Control not read now: ' + failed + '.', true, true);
        C.failed = failed;
        C.read = true;
      }
      drawCtl();
      if (C.again) ctlLoad();
    });
  }
  function ctlShown() {
    if (S.tab !== 'control') { if (C.ask) ctlAskBack(''); return; }
    ctlLoad();
    askHealth();
    loadPads();                            // (whether a preset's pad plays an NDI source, for a Guest)
    drawCtl();
  }

  // One request a control at a time. The control shows at once that it was pressed and what it waits for; the node's
  // answer is said at the control and in the status line; a refusal stays there until the control is pressed again.
  // A Guest's switch-off is answered 409 with a token: ask is the question to put first (true: it was asked already).
  // The question is said in the status line too and its row brought into view (the control pressed may be far above
  // it). It is not put while Control is not shown, and a question already open is left as it is.
  var NOT_SENT = 'Not sent: answer the open question first.';
  function ctlSend(key, path, body, tell, done, ask, token) {
    C.busy[key] = true;
    drawCtl();
    var send = token ? Object.assign({ confirm: token }, body) : body;
    api('POST', path, send, CTL_POST_MS).then(function (r) {
      delete C.busy[key];
      var c = r.data && r.data.confirm;
      if (r.status === 409 && c && typeof c.token === 'string' && !token && ask) {
        if (ask === true) return ctlSend(key, path, body, tell, done, null, c.token);
        if (S.tab !== 'control') { tell(null); say(ask.no); return; }
        if (C.ask) { tell(timed([NOT_SENT, true])); drawCtl(); return; }
        tell(null);
        ctlAskOpen(ask, function () { ctlSend(key, path, body, tell, done, null, c.token); });
        say(ask.what);
        $('nxallask').scrollIntoView({ block: 'nearest' });       // (a deliberate scroll to the question: nothing moves in the page)
        drawCtl();
        return;
      }
      var words = r.ok ? done(r.data) : [sentence(r.data.error || 'Something went wrong') + '.', true];
      words[0] = words[0].replace(/\.\.$/, '.');
      tell(words);
      say(words[0], !!words[1]);
      drawCtl();
      ctlLoad();
    });
  }
  // what a press said, kept for a while when it went well and until the next press when it did not; a refusal of the
  // page's own (timed) goes after the same while; redraw: what draws the line again (Control's, unless given)
  function keepSaid(store, k, words, redraw) {
    store[k] = words;
    if (words && !words.keep && (!words[1] || words.timed)) setTimeout(function () { if (store[k] === words) { store[k] = null; (redraw || drawCtl)(); } }, SAID_MS);
  }
  function timed(words) { words.timed = true; return words; }
  // A refusal for this device's role (it watches, the room is locked, remote support): still() says the reason as it
  // holds now; once it no longer gives the same words the refusal goes, and it goes after SAID_MS in any case.
  function roleSaid(why, still) { var w = timed([why, true]); w.still = still; return w; }
  function stale(store, k) { var w = store[k]; if (w && w.still && w.still() !== w[0]) store[k] = null; }

  // ---- what needs attention ----
  function ctlNeeds() {                    // [{key, name, text, bad, proj, silent}] or null before the node has said
    var d = S.health;
    if (!d) return null;
    var out = [], troubled = function (x) { return !!x && (x.state === 'warn' || x.state === 'bad') && !!x.text; };
    [['power', 'Power'], ['temperature', 'Temperature'], ['player', 'Player']].forEach(function (k) {
      if (troubled(d[k[0]])) out.push({ key: k[0], name: k[1], text: String(d[k[0]].text), bad: d[k[0]].state === 'bad' });
    });
    (d.helpers || []).forEach(function (x) {       // (the network helper is started on demand, and the node does not count it either)
      if (x && x.running === false && x.name !== 'nxlx-netd') out.push({ key: 'helper-' + x.name, name: String(x.label || x.name), text: 'Not running.', bad: true });
    });
    (d.storage || []).forEach(function (x, i) { if (troubled(x)) out.push({ key: 'storage-' + i, name: 'Storage', text: String(x.text), bad: x.state === 'bad' }); });
    if (reach() === 'owner' && troubled(d.osc_open)) out.push({ key: 'osc', name: 'OSC', text: String(d.osc_open.text) });
    var silent = {};
    ((C.projs && C.projs.projectors) || []).forEach(function (p) {
      var st = p.status || {};
      if (st.ok === false) { silent[p.id] = true; out.push({ key: 'proj-' + p.id, name: String(p.name), text: 'No answer: ' + String(st.error || 'no reply') + '.', bad: true, proj: p.id, silent: true }); }
    });
    (d.projectors || []).forEach(function (x) { if (troubled(x) && !silent[x.id]) out.push({ key: 'proj-' + x.id, name: String(x.name), text: String(x.text), bad: x.state === 'bad', proj: x.id }); });
    return out.sort(function (a, b) { return (b.bad ? 1 : 0) - (a.bad ? 1 : 0); });
  }
  function drawNeeds() {
    var box = $('nxneedslist'), list = ctlNeeds(), live = canLive();
    // what Try again said is kept only while its row is there with the sentence it was pressed on: an old error never
    // covers a new sentence of the node's
    Object.keys(C.needSaid).forEach(function (k) {
      var w = C.needSaid[k], x = (list || []).filter(function (y) { return y.key === k; })[0];
      if (!w || !x || x.text !== w.text) delete C.needSaid[k];
    });
    var key = JSON.stringify([list, live, C.needSaid, Object.keys(C.busy), S.healthWhy]);
    if (box.getAttribute('data-key') === key) return;
    var at = document.activeElement, focused = at && box.contains(at) ? at.id : null;
    box.setAttribute('data-key', key);
    box.textContent = '';
    box.classList.toggle('nx-some', !!list && list.length > 0);
    if (!list || !list.length) {
      var calm = el('div', 'nx-row');
      calm.appendChild(words([[''], list ? ['Nothing needs attention.'] : S.healthWhy ? [S.healthWhy, 'nx-err'] : ['Checking...']]));
      box.appendChild(calm);
      return;
    }
    list.forEach(function (x) {
      var id = 'nxneed-' + x.key.replace(/[^\w-]/g, '-'), said = C.needSaid[x.key], line = said ? said[0] : x.text;
      var row = el('div', 'nx-row', null, { id: id });
      var n = el('span', 'nx-n');
      n.appendChild(el('b', null, x.name));
      n.appendChild(el('i', said ? (said[1] ? 'nx-err' : null) : x.bad ? 'nx-err' : 'nx-warn', line, { title: line }));
      row.appendChild(n);
      // Try again only for a projector that does not answer (one that answers with a warning has nothing to ask again);
      // asking a projector again is an Operator's: the node takes no "state" from a Guest
      if (x.silent && live) {
        var busy = !!C.busy['n' + x.proj];
        var b = el('button', 'nx-btn' + (busy ? ' nx-busy' : ''), busy ? 'Asking...' : 'Try again', { type: 'button', id: id + '-again', 'aria-label': 'Try ' + x.name + ' again' });
        b.addEventListener('click', function () { needAgain(x); });
        row.appendChild(b);
      }
      box.appendChild(row);
    });
    if (focused && $(focused)) $(focused).focus({ preventScroll: true });
  }
  function needAgain(x) {
    if (C.busy['n' + x.proj]) return;
    C.needSaid[x.key] = ['Asking ' + x.name + '...'];
    C.needSaid[x.key].text = x.text;
    ctlSend('n' + x.proj, '/api/projector', { id: x.proj, action: 'state' }, function (w) { if (w) w.text = x.text; keepSaid(C.needSaid, x.key, w); }, function (d) {
      var res = (d.results || {})[x.proj] || {};
      askHealth();
      return res.ok ? [x.name + ' answers' + (res.power ? ': ' + (POWER_WORDS[res.power] || res.power).toLowerCase() : '') + '.'] : [x.name + ': ' + String(res.error || 'no answer') + '.', true];
    });
  }

  // ---- presets ----
  var NODE_WORDS = { stop: 'the node stops', blackout: 'Blackout', vibes: 'Vibes on', vibes_stop: 'Vibes off', stream: 'plays a stream' };
  function presetLine(s, d) {              // what the preset does, in the node's terms: "Main wall on, HDMI 1 · plays pad A1"
    var groups = {};
    (d.groups || []).forEach(function (g) { groups[g.id] = g; });
    var parts = (s.groups || []).map(function (r) {
      var g = r.group === 'all' ? d.all : groups[r.group], name = r.group === 'all' ? 'All projectors' : g ? String(g.name) : '';
      if (!name) return '';
      var w = [];
      if (r.power && r.power !== 'leave') w.push(r.power);
      if (r.input) {
        var i = ((g && g.inputs) || []).filter(function (x) { return x.input === r.input; })[0];
        w.push(i ? String(i.label || i.name) : 'input ' + r.input);
      }
      if (r.picture && r.picture !== 'leave') w.push(r.picture === 'mute' ? 'picture muted' : 'picture shown');
      if (r.sound && r.sound !== 'leave') w.push(r.sound === 'mute' ? 'sound muted' : 'sound on');
      return w.length ? name + ' ' + w.join(', ') : '';
    }).filter(Boolean);
    var b = s.box || {}, node = b.action === 'file' ? 'plays ' + stem(b.file) : b.action === 'pad' && Array.isArray(b.pad) ? 'plays pad ' + padId(b.pad[0], b.pad[1]) : NODE_WORDS[b.action] || '';
    return parts.concat(node ? [node] : []).join(' · ') || 'Changes nothing yet';
  }
  function presetPad(s) { var b = s.box || {}; return b.action === 'pad' && Array.isArray(b.pad) ? ((P.banks[b.pad[0]] || {}).pads || [])[b.pad[1]] || null : null; }
  function presetWhyNot(s) {               // what the node would answer a tap with, said before it is sent ('' : nothing)
    var w = ctlWatch();
    if (w) return w;
    var b = s.box || {}, pad = presetPad(s);
    if (canGuest()) {
      if (b.action === 'stream') return 'This preset plays a stream. Ask an operator to start it.';
      if (pad && padNdi(pad)) return 'This preset plays an NDI source. Ask an operator to start it.';
      if (pad && padRender(pad)) return 'This preset cues a render node. Ask an operator to start it.';
    }
    if (ctlRemote() && (s.groups || []).some(function (r) { return r.power === 'off'; })) return 'This preset switches projectors off. ' + REMOTE_OFF;
    return '';
  }
  function drawPresets() {
    var box = $('nxpresets'), d = C.room, job = d && d.job;
    var note = !C.read ? 'Reading the presets...' : !d ? C.roomWhy : d.enabled === false ? 'Presets are off on this node.'
      : !(d.scenes || []).length ? 'No presets yet. They are made in Setup.' : '';
    var list = note ? [] : d.scenes;
    var key = JSON.stringify([note, list.map(function (s) { return [s.id, s.name, presetLine(s, d), presetWhyNot(s), !!job && job.scene === s.id, !!C.busy['p' + s.id]]; })]);
    if (box.getAttribute('data-key') !== key) {
      var at = document.activeElement, focused = at && box.contains(at) ? at.id : null;
      box.setAttribute('data-key', key);
      box.textContent = '';
      if (note) box.appendChild(el('p', 'nx-note', note));
      list.forEach(function (s) {
        var why = presetWhyNot(s), on = !!job && job.scene === s.id, line = presetLine(s, d), busy = !!C.busy['p' + s.id];
        var b = el('button', 'nx-preset' + (why ? ' nx-na' : '') + (busy ? ' nx-busy' : ''), null, { type: 'button', id: 'nxpreset-' + s.id,
          'aria-pressed': on ? 'true' : 'false', 'aria-disabled': why ? 'true' : null, 'aria-label': s.name + '. ' + line + (on ? '. Applied last.' : '.') + (why ? ' ' + why : '') });
        b.appendChild(el('b', null, String(s.name), { 'aria-hidden': 'true' }));
        b.appendChild(el('small', null, line, { 'aria-hidden': 'true', title: line }));
        b.addEventListener('click', function () { presetApply(s); });
        box.appendChild(b);
      });
      if (focused && $(focused)) $(focused).focus({ preventScroll: true });
    }
    // the line under the presets: what this page's press said, else how the node says the last preset is going
    stale(C, 'presetSaid');
    var said = C.presetSaid, text = said ? said[0] : job ? String(job.name) + (job.running ? ' (working): ' : ': ') + String(job.text) : '';
    var line = $('nxpresetmsg');
    putLine(line, 'nx-padmsg', text, (said ? said[1] : job && !job.running && job.ok === false), said || null);
  }
  function presetApply(s) {
    var why = presetWhyNot(s);
    if (why) { keepSaid(C, 'presetSaid', roleSaid(why, function () { return presetWhyNot(s); })); drawPresets(); return say(why, true); }
    if (C.busy['p' + s.id]) return;
    C.presetSaid = ['Applying ' + s.name + '...'];
    ctlSend('p' + s.id, '/api/room/scene', { scene: s.id }, function (w) { if (w && w[1]) keepSaid(C, 'presetSaid', w); else C.presetSaid = null; }, function (d) {
      return [String(d.name || s.name) + ': started.'];
    }, { what: 'Apply ' + s.name + '?', why: 'It switches projectors off.', yes: 'Apply', keep: 'Cancel', no: 'Nothing was applied.', from: 'nxpreset-' + s.id });
  }

  // ---- projectors ----
  function projState(p) {                  // [chip word, chip class, the row's line]
    var st = p.status || {};
    if (st.ok === undefined) return ['Checking', '', st.waiting ? 'Waiting for an earlier check to end' : 'Not checked yet'];
    if (!st.ok) return ['Check', 'nx-check', 'No answer'];
    var w = POWER_WORDS[st.power] || sentence(String(st.power || 'unknown')), line = [w];
    if (st.power === 'on' && st.input) {
      var i = (p.inputs || []).filter(function (x) { return x.code === st.input; })[0];
      line.push(i ? String(i.label || i.name) : 'input ' + st.input);
    }
    var m = st.mute || {};
    if (st.power === 'on' && (m.picture || m.sound)) line.push(m.picture && m.sound ? 'picture and sound muted' : m.picture ? 'picture muted' : 'sound muted');
    var moving = st.power === 'warming up' || st.power === 'cooling down';
    return [st.power === 'warming up' ? 'Warming' : st.power === 'cooling down' ? 'Cooling' : w, st.power === 'on' ? 'nx-on' : moving ? 'nx-check' : '', line.join(' · ')];
  }
  function projList() { return (C.projs && C.projs.enabled !== false && C.projs.projectors) || []; }
  function projNote() {
    return !C.read ? 'Reading the projectors...' : !C.projs ? C.projWhy : C.projs.enabled === false ? 'Projector control is off on this node.'
      : !projList().length ? 'No projectors yet. They are added in Setup.' : '';
  }
  function drawProjs() {
    var box = $('nxprojs'), note = projNote(), list = note ? [] : projList(), watch = ctlWatch(), remote = ctlRemote();
    list.forEach(function (p) {            // a refusal stays until the control is pressed again, or the projector itself changes
      var w = C.said[p.id];
      if (w && w[1] && w.power !== undefined && w.power !== (p.status || {}).power) C.said[p.id] = null;
    });
    Object.keys(C.said).forEach(function (k) { stale(C.said, k); });      // (one for the role, once its reason is gone)
    var key = JSON.stringify([note, watch, remote, list.map(function (p) { return [p.id, p.name, projState(p), (p.status || {}).power, C.said[p.id] || null, !!C.busy['j' + p.id]]; })]);
    if (box.getAttribute('data-key') === key) return;
    var at = document.activeElement, focused = at && box.contains(at) ? at.id : null;
    box.setAttribute('data-key', key);
    box.textContent = '';
    if (note) { var line = el('div', 'nx-row'); line.appendChild(words([[''], [note]])); box.appendChild(line); return; }
    list.forEach(function (p) {
      var st = p.status || {}, s = projState(p), said = C.said[p.id], busy = !!C.busy['j' + p.id], text = said ? said[0] : s[2];
      var lit = st.ok === true && (st.power === 'on' || st.power === 'warming up'), dark = st.ok === true && (st.power === 'off' || st.power === 'cooling down');
      var still = st.ok !== true || st.power === 'warming up' || st.power === 'cooling down';     // (a projector that does not answer, or is on its way, takes no power command)
      var row = el('div', 'nx-row nx-proj', null, { id: 'nxproj-' + p.id });
      var n = el('span', 'nx-n');
      n.appendChild(el('b', null, String(p.name)));
      n.appendChild(el('i', 'nx-m' + (said && said[1] ? ' nx-err' : ''), text, { title: text }));
      row.appendChild(n);
      row.appendChild(el('span', 'nx-chip' + (s[1] ? ' ' + s[1] : ''), s[0], { 'aria-hidden': 'true' }));
      var seg = el('div', 'nx-seg', null, { role: 'group', 'aria-label': String(p.name) + ', ' + s[2] });
      [['on', 'On', lit], ['off', 'Off', dark]].forEach(function (w) {
        var why = watch || (w[0] === 'off' && remote ? REMOTE_OFF : '');
        var b = el('button', (why ? 'nx-na' : '') + (busy ? ' nx-busy' : ''), w[1], { type: 'button', id: 'nxproj-' + p.id + '-' + w[0], 'aria-pressed': w[2] ? 'true' : 'false',
          'aria-disabled': why ? 'true' : null, disabled: !why && still ? '' : null, 'aria-label': w[1] + ', ' + String(p.name) });
        b.addEventListener('click', function () { projPress(p, w[0] === 'on'); });
        seg.appendChild(b);
      });
      row.appendChild(seg);
      box.appendChild(row);
    });
    if (focused && $(focused)) $(focused).focus({ preventScroll: true });
  }
  function projPress(p, on) {
    var still = function () { return ctlWatch() || (!on && ctlRemote() ? REMOTE_OFF : ''); }, why = still();
    if (why) { keepSaid(C.said, p.id, roleSaid(why, still)); drawProjs(); return say(why, true); }
    if (C.busy['j' + p.id]) return;
    C.said[p.id] = [on ? 'Turning on...' : 'Turning off...'];
    ctlSend('j' + p.id, '/api/projector', { id: p.id, action: on ? 'on' : 'off' }, function (w) {
      if (w && w[1]) w.power = (p.status || {}).power;
      if (w) keepSaid(C.said, p.id, w); else C.said[p.id] = null;
    }, function () {
      return [String(p.name) + (on ? ': turning on.' : ': turning off. About a minute to cool.')];
    }, { what: 'Turn off ' + p.name + '?', why: 'About a minute to cool before it can come on again.', yes: 'Turn off', keep: 'Keep on', no: 'Nothing was turned off.', from: 'nxproj-' + p.id + '-off' });
  }
  // All on and All off: every projector on the list at once ({id: all}); the line under them says what each did.
  function allWhyNot(off) {
    var w = ctlWatch() || projNote();
    if (w) return w;
    return off && ctlRemote() ? REMOTE_OFF : '';
  }
  function allSaid(d, on) {
    var res = d.results || {}, ids = Object.keys(res), bad = ids.filter(function (k) { return !res[k].ok; });
    var name = function (id) { var p = projList().filter(function (x) { return x.id === id; })[0]; return p ? String(p.name) : 'A projector'; };
    if (!bad.length) return ['All ' + (on ? 'on' : 'off') + ': ' + ids.length + (ids.length === 1 ? ' projector ' : ' projectors ') + (on ? 'turning on.' : 'turning off.')];
    return [bad.length + ' of ' + ids.length + ' did not take it. ' + name(bad[0]) + ': ' + String(res[bad[0]].error || 'no answer') + '.', true];
  }
  function drawAll() {
    var on = $('nxallon'), off = $('nxalloff'), q = C.ask;
    stale(C, 'allSaid');
    [[on, allWhyNot(false)], [off, allWhyNot(true)]].forEach(function (x) {
      x[0].classList.toggle('nx-na', !!x[1]);
      if (x[1]) x[0].setAttribute('aria-disabled', 'true'); else x[0].removeAttribute('aria-disabled');
    });
    on.classList.toggle('nx-busy', !!C.busy.allon);
    off.classList.toggle('nx-busy', !!C.busy.alloff);
    var n = projList().length;
    setText(off, 'All off');
    off.setAttribute('aria-label', 'All off' + (n ? ', ' + n + (n === 1 ? ' projector' : ' projectors') : ''));
    $('nxall').hidden = !!q;
    $('nxallask').hidden = !q;
    if (q) {
      setText($('nxallaskwhat'), q.q.what);
      $('nxallaskwhat').title = q.q.what;
      setText($('nxallaskwhy'), q.q.why);
      $('nxallaskwhy').title = q.q.why;
      setText($('nxallyes'), q.q.yes);
      setText($('nxallkeep'), q.q.keep);   // (the question's own: Keep on for a projector, Cancel for a preset)
    }
    var said = C.allSaid, line = $('nxprojmsg');
    putLine(line, 'nx-padmsg', said ? said[0] : '', said && said[1], said || null);
  }
  function allSend(on) {
    var k = on ? 'allon' : 'alloff';
    if (C.busy[k]) return;
    C.allSaid = [on ? 'Turning on every projector...' : 'Turning off every projector...'];
    ctlSend(k, '/api/projector', { id: 'all', action: on ? 'on' : 'off' }, function (w) { if (w) keepSaid(C, 'allSaid', w); }, function (d) { return allSaid(d, on); }, on ? null : true);
  }
  function allRefused(off) {
    var still = function () { return allWhyNot(off); }, why = still();
    if (!why) return false;
    keepSaid(C, 'allSaid', roleSaid(why, still));
    drawAll();
    say(why, true);
    return true;
  }
  $('nxallon').addEventListener('click', function () { if (!allRefused(false)) allSend(true); });
  $('nxalloff').addEventListener('click', function () {
    if (allRefused(true) || C.busy.alloff) return;
    var n = projList().length;
    ctlAskOpen({ what: n === 1 ? 'Turn off the projector?' : 'Turn off all ' + n + ' projectors?', why: (n === 1 ? 'It needs' : 'They need') + ' about a minute to cool.',
      yes: 'Turn off', keep: 'Keep on', no: 'Nothing was turned off.', from: 'nxalloff' }, function () { allSend(false); });
  });

  // The question, in place of All on and All off: the confirming button first, Keep where All off was, so a second
  // tap there keeps; the confirming button takes no tap for ASK_GUARD_MS; no answer in ASK_MS is a no, and says so.
  function ctlAskOpen(q, run) {
    if (C.ask) clearTimeout(C.ask.timer);
    var me = C.ask = { q: q, run: run, at: Date.now(), timer: null };
    me.timer = setTimeout(function () { if (C.ask === me) ctlAskBack(q.no); }, ASK_MS);
    drawAll();
    $('nxallkeep').focus({ preventScroll: true });
  }
  function ctlAskBack(said) {
    var q = C.ask;
    if (!q) return;
    clearTimeout(q.timer);
    var had = $('nxallask').contains(document.activeElement);
    C.ask = null;
    if (said) { keepSaid(C, 'allSaid', [said]); say(said); }
    drawAll();
    if (had) { var back = $(q.q.from) || $('nxalloff'); (back && back.getClientRects().length ? back : $('nxalloff')).focus({ preventScroll: true }); }
  }
  $('nxallkeep').addEventListener('click', function () { if (C.ask) ctlAskBack(C.ask.q.no); });
  $('nxallyes').addEventListener('click', function () {
    var q = C.ask;
    if (!q || Date.now() - q.at < ASK_GUARD_MS) return;
    clearTimeout(q.timer);
    C.ask = null;
    drawAll();
    var back = $(q.q.from);
    (back && back.getClientRects().length ? back : $('nxalloff')).focus({ preventScroll: true });
    q.run();
  });
  $('nxallask').addEventListener('keydown', function (e) { if (e.key === 'Escape' && C.ask) { e.preventDefault(); ctlAskBack(C.ask.q.no); } });

  function drawCtl() {
    if (S.tab !== 'control') return;
    drawNeeds();
    drawPresets();
    drawProjs();
    drawAll();
  }

  // ---- Setup ------------------------------------------------------------------------------
  // Setup (D162): Basics and Advanced, both lists in plain view. Every Basics row is a page here (Projectors, Presets,
  // Users and access and Network since D163, their routes listed where they are drawn); so is every Advanced row
  // (Output and effects, Audio and tempo, Shaders and Auto, D169; Inputs, Controllers and This node, D170; Mapping and
  // graphics and Other nodes, D172). A row of a page to the classic panel opens that page of it for one visit
  // (/#classic=<page>, the choice of panel stays).
  //   Startup: GET and POST /api/autostart, POST /api/autostart/test; the clips (GET /api/media) and the pads.
  //   Schedule: GET and POST /api/schedule (the entries are sent whole with the flag), the presets (GET /api/room),
  //   the shader sets (GET /api/shaders), the node's clock (GET /api/system, POST /api/system/clock) and its time zone
  //   (GET and POST /api/timezone), the Owner's module switch (GET /api/modules, POST /api/modules/scheduler).
  //   Updates: GET and POST /api/system/update, POST /api/system/update/rollback, the upload (POST
  //   /api/system/update/upload?name=, the server's own route).
  //   System: GET /api/system, the health (the panel's own GET /api/health), POST /api/player/restart, /api/system/reboot, /api/system/poweroff,
  //   POST /api/access/screen (the address on the display), POST /api/logout (this device).
  //   Inputs (D170): GET /api/ndi; POST /api/ndi {action: add_address, remove_address, add_group, remove_group,
  //   add_discovery, remove_discovery, forget, sound, sound_from, sound_delay} (the Owner's); POST /api/play {ndi} (an
  //   Operator's too); GET /api/inputs (the capture devices).
  //   Controllers (D170): GET /api/midi; POST /api/midi {enabled} (the Owner's), {builtin}, {controller, standard},
  //   {controller, lights}, {controller, brightness}; POST /api/midi/learn {start}; POST /api/midi/map {add | remove |
  //   clear | reset}; POST /api/midi/lights {controller, test}.
  //   This node (D170, the Owner's): GET and POST /api/screen {mode}, POST /api/screen/confirm, /api/screen/revert; GET
  //   and POST /api/output, POST /api/output/av (as on Output and effects); GET and POST /api/renderer {use, detail,
  //   sources, final}; GET and POST /api/stats-overlay {on, corner}.
  //   Mapping and graphics (D172): GET /api/mapper; POST /api/mapper {action: on, edit, save, load, delete, remove,
  //   show, source}; POST /api/mapper/remote {allow} (the Owner's); GET /api/overlay; POST /api/overlay {add, on},
  //   {on}, {mask, mask_on}, {remove}; GET /api/graphics; POST /api/graphics {id, on}, {all: false}; POST
  //   /api/graphics/remote {allow} (the Owner's).
  //   Other nodes (D172, the Owner's, not through remote support): GET /api/nodes, POST /api/nodes/discovery {on}; GET
  //   /api/fleet; POST /api/fleet/accept {on}, /api/fleet/list {list, sig}, /api/fleet/accepted/look {id},
  //   /api/fleet/accepted {id, carry, typed}, /api/fleet/accepted/remove {id}, /api/fleet/remove {id}, /api/fleet/allow
  //   {n, epoch, typed}, /api/fleet/allow/by {by}.
  // One read a page at a time, made on opening the page and after each press. While it is in view Startup and Schedule
  // are read every few seconds (another device may change them); the rest (System, Updates, the node's clock and zone,
  // which features are on) now and then, as it seldom changes and some of it is costly for the node (an update read
  // looks through the USB sticks). What a role may not do stays in its place and says why when it is pressed. Every
  // question that undoes something is asked in place, as in Control.
  var SET_POLL_MS = 3000;                   // Startup and Schedule are read this often while in view
  var SET_SLOW_MS = 30000;                  // the rest this often
  var SET_MS = 15000;                       // a read the node has not answered in this long is given up
  var SET_POST_MS = 20000;
  var UPDATE_UPLOAD = '/api/system/update/upload';     // the server's own route (policy.OUTSIDE, the Owner's): the file is the body
  var TITLES = { projectors: 'Projectors', presets: 'Presets', access: 'Users and access', network: 'Network', startup: 'Startup', schedule: 'Schedule',
    updates: 'Updates', system: 'System', output: 'Output and effects', audio: 'Audio and tempo', shaders: 'Shaders and Auto',
    inputs: 'Inputs', controllers: 'Controllers', node: 'This node', mapping: 'Mapping and graphics', others: 'Other nodes' };
  // (the Advanced pages drawn here, and what an Operator is told about them)
  var ADV_STAFF = { output: 'the picture and the output are set by staff.', audio: 'audio is set by staff.', shaders: 'shaders are set by staff.',
    mapping: 'mapping and graphics are set by staff.' };
  // the four pages that had opened the classic panel (D163), and four Advanced ones (D170, D172), open for the roles
  // and features its pages did (Mapping and graphics is ADV_STAFF's: its masks and graphics work with mapping off)
  var PAGE_VISIT = { projectors: 'projectors', presets: 'room', access: 'access', network: 'network', inputs: 'ndi', controllers: 'midi', node: 'screen',
    others: 'nodes' };
  var DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var ST_DELAYS = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];      // seconds the node waits at power-up (autostart.MAX_DELAY is 120)
  var ST_SECONDS = [3, 5, 10, 15, 20, 30, 60, 120, 300];        // seconds a still is shown in a slideshow (1 to 3600)
  var ST_OPTS = { off: [], file: ['file', 'loop', 'delay'], all: ['shuffle', 'loop', 'delay'], slideshow: ['seconds', 'shuffle', 'loop', 'delay'],
    pad: ['pad', 'delay'], usb: ['shuffle', 'delay'], vibes: ['delay'], preset: ['preset', 'delay'] };
  var SC_OPTS = { play: 'file', vibes: 'set', scene: 'scene', preset: 'preset' };
  var SC_DEAD = 'This node cannot draw shaders, so this does nothing.';
  var SC_VIBES = $('nxscaction').querySelector('option[value="vibes"]');    // (taken out of the menu where the node draws no shaders, D179)
  var SC_WHAT = { stop: 'Stop', blackout: 'Blackout', show: 'End blackout', projector_on: 'Projectors on', projector_off: 'Projectors off', vibes: 'Start Vibes' };
  var T = { page: null, from: null, ask: null, said: {}, busy: {}, read: {}, asked: {}, again: {}, failed: {}, at: {},
    mods: null, media: null, room: null, sets: null, st: null, stForm: null, sc: null, sheet: null, clock: null, tz: null, up: null, sys: null,
    zonePick: '' };
  function setVisible() { return S.tab === 'setup' && document.visibilityState !== 'hidden'; }
  function isOwner() { return reach() === 'owner'; }
  function mod(id) { return ((T.mods && T.mods.modules) || []).filter(function (m) { return m && m.id === id; })[0] || null; }
  function modOn(id) { var m = mod(id); return !!m && !!m.enabled && !!m.supported && nodeHas(id); }      // (on, and on this board: D179)
  function setWatch() { return reach() === 'watch' ? (guestsLocked() ? LOCKED : WATCH_ONLY) : ''; }
  // why this device cannot open a page (the node would refuse what the page does), or ''
  function pageWhyNot(p) {
    if (!S.status) return '';               // (who this is is not read yet: nothing is greyed for it, and a tap waits, setOpen)
    // (what the node does not have, D179: Shaders and Auto is not shown at all; Inputs keeps its capture devices)
    if (p === 'shaders' && !nodeHas('shaders')) return NOT_HERE + '.';
    var pv = p === 'inputs' && !nodeHas('inputs-ndi') ? 'capture' : PAGE_VISIT[p];
    if (pv) return S.device ? visitWhyNot(pv) : setWatch() || WATCH_ONLY;
    if (p === 'system') return '';
    if (p === 'updates') return isOwner() ? '' : 'Updates are installed by the owner.';
    // (an Advanced page here: an Operator's and the Owner's, as the classic panel's own rows are; not support as an Operator)
    if (ADV_STAFF[p] && !mayAssign()) return setWatch() || (reach() === 'presenter' ? 'Not through remote support as an Operator.' : 'Ask an operator: ' + ADV_STAFF[p]);
    if (!mayAssign()) return setWatch() || 'Ask an operator: ' + TITLES[p].toLowerCase() + ' is set by staff.';
    if (p === 'schedule' && T.mods && !modOn('scheduler') && !isOwner()) return 'The schedule is off on this node. The owner can switch it on.';
    return '';
  }
  // A row marked Classic opens that page of the classic panel; the classic panel opens it for the roles and features
  // it does for its own Setup (app.js sysRows and rowShown), and the index for the rest. Such a row stays in its place
  // here, greyed, and says why on a tap. role: view, live (an Operator, or support as one), op (an Operator or an
  // Owner, not support as an Operator), full; local: not through remote support; staff and owner: why, for the role;
  // off: why, when its feature is off.
  var VISITS = {
    projectors: { role: 'live', module: 'projector', staff: 'projectors are set up by staff.', off: 'Projector control is off on this node.' },
    room: { role: 'op', module: 'room', staff: 'presets are made by staff.', off: 'Presets are off on this node.' },
    access: { role: 'live', local: true, staff: 'devices and codes are managed by staff.' },
    network: { role: 'full', module: 'network', owner: 'The owner sets the network.', off: 'Network settings are off on this node.' },
    'shape/picture': { role: 'view' },
    mapping: { role: 'op', module: 'mapper', staff: 'mapping is set by staff.', off: 'Projection mapping is off on this node.' },
    ndi: { role: 'op', module: 'inputs-ndi', staff: 'inputs are set by staff.', off: 'The NDI input is off on this node.' },
    capture: { role: 'op', staff: 'inputs are set by staff.' },      // (Inputs where the node has no NDI input: its capture devices)
    midi: { role: 'op', module: 'control-midi', staff: 'controllers are set by staff.', off: 'MIDI is off on this node.' },
    soundin: { role: 'op', staff: 'audio is set by staff.' },
    vibes: { role: 'view', module: 'shaders', off: 'Shaders are off on this node.' },
    nodes: { role: 'full', local: true, owner: 'The owner adds other nodes.' },
    screen: { role: 'full', owner: 'The owner sets this node up.' },
    health: { role: 'view' },
    // (the classic pages the three D170 pages lead to: the Owner's, as the classic panel has them)
    dmx: { role: 'full', module: 'control-dmx', owner: 'The owner sets the DMX desk.', off: 'DMX is off on this node.' },
    osc: { role: 'full', owner: 'The owner sets OSC.' },
    support: { role: 'full', owner: 'The owner sets this node up.' },
    backup: { role: 'full', owner: 'The owner sets this node up.' },
    look: { role: 'full', owner: 'The owner sets this node up.' },
    // (and those the two D172 pages lead to)
    graphics: { role: 'op', staff: 'graphics are set by staff.' },
    render: { role: 'op', staff: 'render nodes are set by staff.' },
    sync: { role: 'live', module: 'wall', staff: 'nodes in step are set by staff.', off: 'Nodes in step is off on this node.' } };
  function visitId(a) { var m = /#classic=(.+)$/.exec(a.getAttribute('href') || ''); return m ? m[1] : ''; }
  function visitWhyNot(id) {
    var v = VISITS[id], d = S.device;
    if (!v || !d) return '';
    var rank = { view: 0, live: 1, full: 2 }[d.role] || 0;
    if (v.local && d.remote) return 'Not through remote support.';
    if (v.role === 'full' && rank < 2) return setWatch() || v.owner;
    if ((v.role === 'op' && !mayAssign()) || (v.role === 'live' && rank < 1)) {
      return setWatch() || (reach() === 'presenter' ? 'Not through remote support as an Operator.' : 'Ask an operator: ' + v.staff);
    }
    var m = v.module && T.mods ? mod(v.module) : null;
    if (v.module && T.mods && (!m || m.status !== 'ready' || !m.supported)) return v.off.replace(' is off on ', ' is not available on ').replace(' are off on ', ' are not available on ');
    if (m && !m.enabled && d.role !== 'full') return v.off;
    return '';
  }
  $('nx-setup').addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[data-visit]') : null, why = a ? visitWhyNot(visitId(a)) : '';
    if (why) { e.preventDefault(); say(why, true); return; }
    // (the classic page knows it came from here, in this tab only, so its Back to the new panel is a step back)
    if (a) { try { sessionStorage.setItem('mctl.visit', '1'); } catch (x) { /* storage blocked: it opens this page anew */ } }
  });
  // what a press said at a control: kept as Control keeps it
  function setSaid(k, words) { keepSaid(T.said, k, words, drawSetup); drawSetup(); }
  function setLine(id, words) {
    var line = $(id);
    if (!line) return;
    var answer = !!words && ((T.sheet && T.sheet.said === words) || Object.keys(T.said).some(function (k) { return T.said[k] === words; }));
    putLine(line, 'nx-padmsg', saidText(words), saidBad(words), answer ? words : null);
  }
  // quiet: a read the page can do without (the node's zone on System), whose failure is not said
  function setRead(key, path, got, quiet) {
    if (!S.device || S.leaving) return;
    if (T.asked[key]) { T.again[key] = true; return; }
    T.asked[key] = true;
    T.again[key] = false;
    T.at[key] = Date.now();
    var mine = asked + 1;
    api('GET', path, null, SET_MS).then(function (r) {
      T.asked[key] = false;
      if (!T.read[key] || mine >= S.changed) {
        got(r);
        T.read[key] = true;
        var failed = r.ok ? '' : sentence(r.data.error || 'Not read');
        if (failed && failed !== T.failed[key] && T.page && !quiet) say(TITLES[T.page] + ' not read now: ' + failed + '.', true, true);
        T.failed[key] = failed;
      }
      drawSetup();
      if (T.again[key]) setRead(key, path, got, quiet);
    });
  }
  // One request a control at a time; the control shows at once that it was pressed; the node's answer is said at
  // the page's line and in the status line, and a refusal stays until the next press.
  function setSend(key, path, body, line, done, ms) {
    if (T.busy[key]) return;
    T.busy[key] = true;
    drawSetup();
    api('POST', path, body, ms || SET_POST_MS).then(function (r) {
      delete T.busy[key];
      var words = r.ok ? done(r.data) : [(sentence(r.data.error || 'Something went wrong') + '.').replace(/\.\.$/, '.'), true];
      if (words) { setSaid(line, words); say(words[0], !!words[1]); }
      drawSetup();
      setLoad(true);
    });
  }
  function readMods() { setRead('mods', '/api/modules', function (r) { if (r.ok) T.mods = r.data; }); }
  function gotClock(r) { var c = r.data.clock || {}; T.clock = { from: c.clock_from_network, now: c.now, can: !!r.data.system_actions, got: Date.now() }; }
  // the schedule; a schedule the node refuses because the feature is off (409) is not kept, and which features are
  // on is read again
  function readSc(quiet) {
    setRead('sc', '/api/schedule', function (r) {
      if (r.ok) { T.sc = r.data; T.sc.got = Date.now(); return; }
      var why = { why: sentence(r.data.error || 'Not read') + '.', status: r.status };
      if (r.status === 409) { T.sc = why; if (!T.mods || modOn('scheduler')) readMods(); } else if (!T.sc || T.sc.why) T.sc = why;
    }, quiet);
  }
  // force: on opening a page or Setup, and after a press; otherwise each read when it is due
  function setLoad(force) {
    if (S.tab !== 'setup') return;
    var p = T.page, now = Date.now();
    var due = function (key, ms) { return force || !T.at[key] || now - T.at[key] >= ms - 500; };      // (the timer's own tick may come a little early)
    if (due('mods', SET_SLOW_MS)) readMods();
    if (p === 'startup') {
      if (due('st', SET_POLL_MS)) setRead('st', '/api/autostart', function (r) { if (r.ok) T.st = r.data; else if (!T.st) T.st = { why: sentence(r.data.error || 'Not read') + '.' }; });
      if (!T.media) setRead('media', '/api/media', function (r) { T.media = r.ok ? r.data : T.media; });
      if (!P.banks.length) loadPads();
    } else if (p === 'schedule') {
      if (due('sc', SET_POLL_MS)) readSc();
      if (due('clock', SET_SLOW_MS)) setRead('clock', '/api/system', function (r) { if (r.ok) gotClock(r); });
      if (isOwner() && due('tz', SET_SLOW_MS)) setRead('tz', '/api/timezone', function (r) { if (r.ok) T.tz = r.data; });
    } else if (p === 'updates') {
      if (due('up', SET_SLOW_MS)) setRead('up', '/api/system/update', function (r) { T.up = r.ok ? r.data : (T.up && !T.up.why ? T.up : { why: sentence(r.data.error || 'Not read') + '.' }); });
    } else if (p === 'projectors') {
      if (due('pj', SET_POLL_MS)) setRead('pj', '/api/projectors', function (r) { T.pj = r.ok ? r.data : (T.pj && !T.pj.why ? T.pj : { why: sentence(r.data.error || 'Not read') + '.' }); });
    } else if (p === 'presets') {
      if (due('room', SET_POLL_MS)) setRead('room', '/api/room', function (r) { if (r.ok) { T.room = r.data; T.roomWhy = ''; } else T.roomWhy = sentence(r.data.error || 'Not read') + '.'; });
    } else if (p === 'access') {
      if (due('acc', SET_POLL_MS)) setRead('acc', '/api/access', function (r) { T.acc = r.ok ? r.data : (T.acc && !T.acc.why ? T.acc : { why: sentence(r.data.error || 'Not read') + '.' }); });
      if (due('devs', SET_SLOW_MS)) setRead('devs', '/api/devices', function (r) { T.devs = r.ok ? r.data : (T.devs && !T.devs.why ? T.devs : { why: sentence(r.data.error || 'Not read') + '.' }); });
    } else if (p === 'network') {
      // (every second while a change waits for its confirmation, from its own timer below; seldom otherwise)
      var waits = T.net && !T.net.why && (T.net.pending || T.net.reverting);
      if (due('net', waits ? 1000 : SET_SLOW_MS)) setRead('net', '/api/network', function (r) { T.net = r.ok ? r.data : (T.net && !T.net.why ? T.net : { why: sentence(r.data.error || 'Not read') + '.' }); if (r.ok) netDeadline(r.data.pending); });
    } else if (p === 'output') {
      if (nodeHas('shaders') && due('fx', SET_SLOW_MS)) setRead('fx', '/api/effects', function (r) { T.fx = readOr(T.fx, r); });
      if (isOwner() && due('out', SET_SLOW_MS)) setRead('out', '/api/output', function (r) { T.out = readOr(T.out, r); });
    } else if (p === 'audio') {
      // (the level and the tempo change: read every few seconds; the output seldom, and its failure is said in its row)
      if (due('snd', SET_POLL_MS)) setRead('snd', '/api/sound', function (r) { T.snd = readOr(T.snd, r); });
      if (due('au', SET_SLOW_MS)) setRead('au', '/api/audio', function (r) { T.au = readOr(T.au, r); }, true);
    } else if (p === 'shaders') {
      if (due('shd', SET_SLOW_MS)) setRead('shd', '/api/shaders', function (r) { T.shd = readOr(T.shd, r); });
    } else if (p === 'inputs') {
      // (senders come and go: read every few seconds, as the classic page does; the capture devices seldom)
      if (nodeHas('inputs-ndi') && due('ndi', SET_POLL_MS)) setRead('ndi', '/api/ndi', function (r) { T.ndi = r.ok ? r.data : r.status === 409 ? { why: IN_OFF } : readOr(T.ndi, r); }, !!(T.mods && !modOn('inputs-ndi')));
      if (due('caps', SET_SLOW_MS)) setRead('caps', '/api/inputs', function (r) { T.caps = readOr(T.caps, r); }, true);
    } else if (p === 'controllers') {
      // (every second while a control is learned, for its countdown and the control it caught)
      if (due('midi', setFast() ? 1000 : SET_POLL_MS)) setRead('midi', '/api/midi', miGot);
    } else if (p === 'node') {
      if (due('scr', setFast() ? 1000 : SET_SLOW_MS)) setRead('scr', '/api/screen', function (r) { T.scr = ndKeep(T.scr, r); if (r.ok) T.scrEnd = ndEnd(r.data.pending); });
      if (due('rnd', SET_SLOW_MS)) setRead('rnd', '/api/renderer', function (r) { T.rnd = ndKeep(T.rnd, r); });
      if (due('stats', T.stats && T.stats.on ? 4000 : SET_SLOW_MS)) setRead('stats', '/api/stats-overlay', function (r) { T.stats = ndKeep(T.stats, r); });
      if (due('out', SET_SLOW_MS)) setRead('out', '/api/output', function (r) { T.out = readOr(T.out, r); });
    } else if (p === 'mapping') {
      // (another device may change them: read every few seconds, every second while the node builds a picture)
      var mpMs = setFast() ? 1000 : SET_POLL_MS;
      if (nodeHas('mapper') && due('mp', mpMs)) setRead('mp', '/api/mapper', mpGot);
      if (due('ov', mpMs)) setRead('ov', '/api/overlay', function (r) { T.ov = readOr(T.ov, r); });
      if (due('gfx', mpMs)) setRead('gfx', '/api/graphics', function (r) { T.gfx = readOr(T.gfx, r); });
    } else if (p === 'others') {
      // (the trust seldom changes; the nodes on the network are read on opening, after a change and on Look again only)
      if (due('fleet', SET_SLOW_MS)) setRead('fleet', '/api/fleet', function (r) { T.fleet = otFleetGot(r); });
      if (T.otNodesWant) { T.otNodesWant = false; setRead('otn', '/api/nodes', function (r) { T.otNodes = readOr(T.otNodes, r); }); }
    } else if (p === 'system') {
      if (due('sys', SET_SLOW_MS)) setRead('sys', '/api/system', function (r) { T.sys = r.ok ? r.data : (T.sys && !T.sys.why ? T.sys : { why: sentence(r.data.error || 'Not read') + '.' }); if (r.ok) gotClock(r); });
      // (the node's zone, for its clock: the schedule says it to everyone while it is on, the zone's own read to the Owner)
      if (modOn('scheduler') && due('sc', SET_SLOW_MS)) readSc(true);
      else if (isOwner() && !modOn('scheduler') && due('tz', SET_SLOW_MS)) setRead('tz', '/api/timezone', function (r) { if (r.ok) T.tz = r.data; }, true);
    }
  }
  function setShown() {
    if (S.tab !== 'setup') { if (T.ask) setAskBack(''); if (T.sheet) scSheetClose(); pgLeave(); return; }
    setLoad(true);
    drawSetup();
  }

  // ---- the lists and the open page ----
  // what a page holds only while it is open: its popups, a link just made, the PIN on show; and what is secret leaves
  // the page's rows at once, so a page that is not shown holds no PIN, link or code (the codes still valid are read
  // again and shown when the page is opened again)
  function pgLeave() { pgHideAll(); acForget(); miLeave(); mpLeave(); otLeave(); }
  function acForget() {
    T.link = null;
    acPinHide();
    ['nxacpin', 'nxaclink', 'nxaccodes'].forEach(function (id) { var b = $(id); b.textContent = ''; b.removeAttribute('data-sig'); });
  }
  // (leaving the panel, for a classic page among others: the page may be kept by the browser to come back to)
  window.addEventListener('pagehide', function () { acForget(); miLeave(); mpLeave(); otLeave(); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) drawSetup(); });
  function setOpen(p, from, pop) {
    // (a tap before the node has said who this is: the page opens, or says why not, when it has)
    if (!S.status) { if (!pop) T.early = [p, from]; return; }
    var why = pageWhyNot(p);
    // (refused for a feature that is off: which features are on is read again, as the owner may have just switched it on)
    if (why) { say(why, true); if (p === 'schedule') readMods(); return; }
    if (T.ask) setAskBack('');
    if (T.page !== p) pgLeave();
    T.page = p;
    T.from = from || null;
    if (!pop) hPage(p);
    if (p === 'startup') T.stForm = null;
    if (p === 'output' || p === 'node') { T.outPick = null; T.outNorm = ''; }
    if (p === 'inputs') T.inPick = false;
    if (p === 'node') { T.scrPick = null; T.rndForm = {}; }
    if (p === 'others') T.otNodesWant = true;
    $('nxmain').scrollTop = 0;
    setLoad(true);
    if (p === 'schedule' || p === 'startup') { if (!T.room) setRead('room', '/api/room', function (r) { if (r.ok) T.room = r.data; }); }
    if (p === 'schedule' && !T.sets && nodeHas('shaders')) setRead('sets', '/api/shaders', function (r) { if (r.ok) T.sets = (r.data.sets || []).filter(function (x) { return x && x.id; }).map(function (x) { return { id: String(x.id), name: String(x.name || x.id) }; }); });
    if (p === 'schedule' && !T.media) setRead('media', '/api/media', function (r) { T.media = r.ok ? r.data : T.media; });
    drawSetup();
    var back = $('nxsetback');
    (back.getClientRects().length ? back : $('nxpgtitle')).focus({ preventScroll: true });
  }
  function setClose(pop) {
    if (T.ask) setAskBack('');
    pgLeave();
    if (pop !== true) hPageGone();
    var p = T.page;
    T.page = null;
    T.stForm = null;
    drawSetup();
    var row = $('nxset-' + p);
    if (row) row.focus({ preventScroll: true });
  }
  $('nxsetlist').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-page]') : null;
    if (b) setOpen(b.getAttribute('data-page'), b.id);
  });
  $('nxsetback').addEventListener('click', function () { setClose(); });
  $('nxsetpage').addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (T.ask) { e.preventDefault(); setAskBack(T.ask.q.no); }
  });
  // The control that has the focus stays where it is in the window when a draw shows or hides options above it (a
  // read that changed a choice higher on the page, D182): the scroller is moved by what moved. Only for a control in
  // view in its scroller: one out of view is not what the person is looking at, and moving the page for it would move
  // what they are looking at. Where the browser keeps its own scroll anchor the control has not moved, and this does
  // nothing.
  function drawSetup() {
    if (S.tab !== 'setup') return;
    var a = document.activeElement, sc = a && a !== document.body && a.closest ? a.closest('.nx-sheet .nx-scroll, #nxmain') : null;
    var t0 = null;
    if (sc && a.getClientRects().length) {
      var ar = a.getBoundingClientRect(), vr = sc.getBoundingClientRect();
      if (ar.bottom > vr.top && ar.top < vr.bottom) t0 = ar.top;
    }
    drawSetupNow();
    if (t0 === null || !document.documentElement.contains(a) || !a.getClientRects().length) return;
    var moved = a.getBoundingClientRect().top - t0;
    if (Math.abs(moved) >= 1) sc.scrollTop += moved;
  }
  function drawSetupNow() {
    if (H.restore && S.device) { var rp = H.restore; H.restore = null; if (!T.page && !pageWhyNot(rp)) { setOpen(rp, null, true); return; } }
    Object.keys(T.said).forEach(function (k) { stale(T.said, k); });      // (a refusal for the role, once its reason is gone)
    Array.prototype.forEach.call(document.querySelectorAll('#nx-setup a[data-visit]'), function (a) {
      var why = visitWhyNot(visitId(a));
      a.classList.toggle('nx-na', !!why);
      a.setAttribute('aria-disabled', why ? 'true' : 'false');
    });
    Object.keys(TITLES).forEach(function (p) {
      var row = $('nxset-' + p), why = pageWhyNot(p);
      row.classList.toggle('nx-na', !!why);
      row.setAttribute('aria-disabled', why ? 'true' : 'false');
      row.classList.toggle('nx-sel', T.page === p);
      if (T.page === p) row.setAttribute('aria-current', 'page'); else row.removeAttribute('aria-current');
    });
    var p = T.page;
    if (p && pageWhyNot(p)) { T.page = p = null; miLeave(); mpLeave(); otLeave(); }      // the role changed under the open page
    $('nxset').classList.toggle('nx-open', !!p);
    $('nxsetnone').hidden = !!p;
    $('nxpgtop').hidden = !p;
    setText($('nxpgtitle'), p ? TITLES[p] : 'Setup');
    Object.keys(TITLES).forEach(function (k) { $('nxpg-' + k).hidden = k !== p; });
    setText($('nxpgrole'), p ? roleNote(p) : '');
    if (p === 'startup') drawStartup();
    else if (p === 'projectors') drawProjectors();
    else if (p === 'presets') drawPsPage();
    else if (p === 'access') drawAccess();
    else if (p === 'network') drawNetwork();
    else if (p === 'schedule') drawSchedule();
    else if (p === 'updates') drawUpdates();
    else if (p === 'system') drawSystem();
    else if (p === 'output') drawOutput();
    else if (p === 'audio') drawAudio();
    else if (p === 'shaders') drawShaderFiles();
    else if (p === 'inputs') drawInputs();
    else if (p === 'controllers') drawControllers();
    else if (p === 'node') drawNode();
    else if (p === 'mapping') drawMapping();
    else if (p === 'others') drawOtherNodes();
    if (T.sheet) drawScSheet();
    placeAsk();
  }
  // A question laid over the rows under it ends at a clean edge: its words' box reaches down to the foot of the last
  // row or heading it would cover in part (the heading of the next group and that group's first row, after the last
  // row of a group), so no part of a row peeks out under it. Set after each draw (in the CSSOM: the page's policy
  // takes no style attribute), as a draw puts the box back as it was built.
  function placeAsk() {
    var q = T.ask && T.ask.q;
    if (!q || !q.over) return;
    var keep = document.querySelector('[data-keep="' + CSS.escape(q.key) + '"]'), a = keep && keep.closest('.nx-qover'), w = a && a.querySelector('.nx-q');
    var pg = a && a.closest('.nx-pg');
    if (!w || !pg || !a.getClientRects().length) return;
    w.style.minHeight = '';
    var wr = w.getBoundingClientRect(), top = a.getBoundingClientRect().bottom, edge = wr.bottom;
    Array.prototype.forEach.call(pg.querySelectorAll('.nx-cap, .nx-row, .nx-padmsg, .nx-pair'), function (n) {
      if (n.contains(a)) return;
      var r = n.getBoundingClientRect();
      if (r.height && r.top >= top - 1 && r.top < wr.bottom - 1 && r.bottom > edge) edge = r.bottom;
    });
    if (edge > wr.bottom + 0.5) w.style.minHeight = Math.ceil(edge - wr.top) + 'px';
  }
  function roleNote(p) {
    if (isOwner()) return '';
    if (p === 'system') return mayAssign() ? 'Operator: restart the player. The owner restarts the node.' : 'You can read this page.';
    if (p === 'projectors') return 'Operator: the controls. The owner adds and sets up projectors.';
    if (p === 'access') return 'Operator: guest codes and guests. The rest is the owner\'s.';
    if (p === 'output') return 'Operator: the picture and FX files. The owner sets the output.';
    if (p === 'audio') return 'Operator: the sound output, the source and Tap. The rest is the owner\'s.';
    if (p === 'shaders') return 'Operator: shader files and Auto. The owner turns the flash limit off.';
    if (p === 'inputs') return 'Operator: play a source. The rest is the owner\'s.';
    if (p === 'controllers') return 'Operator: mappings, layouts and lights. The owner switches MIDI on or off.';
    if (p === 'mapping') return 'Operator: the mapping, masks and graphics. The owner lets controllers in.';
    return '';
  }

  // ---- asked in place ----
  // A question stands in the row of the control that asked it: the confirming button first, the question, then Keep
  // where the pressed button was, so a second tap there keeps. The confirming button takes no tap for ASK_GUARD_MS;
  // no answer in ASK_MS is a no and says so; Escape is Keep; leaving the page or Setup ends it.
  function setAsk(q, run) {
    if (T.ask) clearTimeout(T.ask.timer);
    var me = T.ask = { q: q, run: run, at: Date.now(), timer: null };
    me.timer = setTimeout(function () { if (T.ask === me) setAskBack(q.no); }, ASK_MS);
    drawSetup();
    var keep = document.querySelector('[data-keep="' + CSS.escape(q.key) + '"]');
    if (keep) keep.focus({ preventScroll: true });
    // (a question laid over the rows under it: its words are scrolled into sight, as far as its buttons stay in sight)
    var words = q.over && keep ? keep.parentNode.querySelector('.nx-q') : null;
    if (words) {
      var m = $('nxmain'), mr = m.getBoundingClientRect();
      var under = words.getBoundingClientRect().bottom - mr.bottom + 8, room = keep.getBoundingClientRect().top - mr.top - 8;
      if (under > 0 && room > 0) m.scrollTop += Math.min(under, room);
    }
  }
  function setAskBack(said) {
    var q = T.ask;
    if (!q) return;
    clearTimeout(q.timer);
    var had = !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('.nx-ask'));
    T.ask = null;
    if (said) { setSaid(q.q.line, [said]); say(said); }
    drawSetup();
    if (had) { var back = $(q.q.from); if (back && back.getClientRects().length) back.focus({ preventScroll: true }); }
  }
  function setAskYes() {
    var q = T.ask;
    if (!q || Date.now() - q.at < ASK_GUARD_MS) return;
    clearTimeout(q.timer);
    T.ask = null;
    drawSetup();
    var back = $(q.q.from);
    if (back && back.getClientRects().length) back.focus({ preventScroll: true });
    q.run();
  }
  // the question's row, built in the place of a row whose key it has
  function askRow(q) {
    var row = el('div', 'nx-hd nx-allrow nx-ask', null, { role: 'group', 'aria-label': q.what });
    var yes = el('button', 'nx-btn nx-danger', q.yes, { type: 'button', id: 'nxask-' + q.key });
    hand(yes, 'click', setAskYes);
    var words = el('span', 'nx-q');
    words.appendChild(el('b', null, q.what, { title: q.what }));
    words.appendChild(el('i', null, q.why, { title: q.why }));
    var keep = el('button', 'nx-btn nx-keep', q.keep, { type: 'button', 'data-keep': q.key });
    hand(keep, 'click', function () { if (T.ask) setAskBack(T.ask.q.no); });
    row.appendChild(yes);
    row.appendChild(words);
    row.appendChild(keep);
    return row;
  }
  // A question whose words are long (q.over, the Advanced pages, D169): the row stays where it is with its own room,
  // hidden under the question's two buttons (the confirming one first, Keep where the pressed button was), and the
  // words are laid over the rows under it, wrapped, so they are read whole at any width and nothing moves.
  function overAsk(row, q) {
    var a = askRow(q);
    a.className = 'nx-ask nx-qover';
    row.classList.add('nx-asking');
    row.appendChild(a);
    return row;
  }
  // a row of a list: a name, a line and one button at its end, or the question that button asked
  function actRow(o) {
    var asking = T.ask && T.ask.q.key === o.key ? T.ask.q : null;
    if (asking && !asking.over) return askRow(asking);
    var row = el('div', 'nx-row nx-act' + (o.rowCls ? ' ' + o.rowCls : ''), null, { 'data-key': o.key });
    row.appendChild(words([[o.name, '', o.title], [o.line || '\u00a0', o.lineCls || '']]));
    if (o.btn) {
      var b = el('button', 'nx-btn' + (o.cls ? ' ' + o.cls : ''), o.btn, { type: 'button', id: o.id, 'aria-label': o.label || null });
      if (o.na) { b.classList.add('nx-na'); b.setAttribute('aria-disabled', 'true'); }
      if (o.busy) b.classList.add('nx-busy');
      b.disabled = !!o.off;
      hand(b, 'click', o.press);
      row.appendChild(b);
    }
    return asking ? overAsk(row, asking) : row;
  }
  // a list drawn again only when what it shows changed, with the cursor kept on the control that had it
  function fill(box, rows, sig) {
    if (box.getAttribute('data-sig') === sig) return;
    var a = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    var had = a ? a.id : '', keep = a ? a.getAttribute('data-keep') : '';
    box.textContent = '';
    rows.forEach(function (r) { box.appendChild(r); });
    box.setAttribute('data-sig', sig);
    // (a question's Keep has no id: the cursor stays on it when the rows are drawn again, so Escape still reaches it)
    var back = had ? $(had) : keep ? box.querySelector('[data-keep="' + CSS.escape(keep) + '"]') : null;
    if (back) back.focus({ preventScroll: true });
  }
  // The rows of Projectors, Presets, Users and access and Network are drawn in place (D163): a part whose words,
  // state and value are as they were is kept, with the new draw's handlers; only what changed is put in; a menu that
  // is open or has the cursor and a slider being dragged are left as they are until they are let go. So a read that
  // changes nothing visible replaces nothing, an open menu stays open and a tap is not lost.
  function hand(n, type, fn) {                // a handler a kept part takes over from the part drawn in its place
    var h = n.__h || (n.__h = {});
    if (!(type in h)) n.addEventListener(type, function (e) { var f = n.__h[type]; if (f) f.call(n, e); });
    h[type] = fn;
  }
  function sigOf(n) {                       // what a part shows: its tag, attributes, value and state, and its parts'
    if (n.nodeType === 3) return '#' + n.nodeValue;
    if (n.nodeType !== 1) return '';
    var s = '<' + n.tagName;
    for (var i = 0; i < n.attributes.length; i++) s += ' ' + n.attributes[i].name + '=' + n.attributes[i].value;
    if (n.tagName === 'SELECT' || n.tagName === 'INPUT') s += ' :v=' + n.value;
    if (n.disabled) s += ' :d';
    s += '>';
    for (var c = n.firstChild; c; c = c.nextSibling) s += sigOf(c);
    return s + '</>';
  }
  var DRAG = { on: null };
  function inUse(n) {                       // an open menu, or one with the cursor, or a slider held down, in n
    var a = document.activeElement;
    return !!((a && a.tagName === 'SELECT' && n.contains(a)) || (DRAG.on && n.contains(DRAG.on)));
  }
  function adopt(old, nu) {
    var h = old.__h;
    if (h) Object.keys(h).forEach(function (t) { if (!nu.__h || !nu.__h[t]) h[t] = null; });
    if (nu.__h) Object.keys(nu.__h).forEach(function (t) { hand(old, t, nu.__h[t]); });
    for (var a = old.firstElementChild, b = nu.firstElementChild; a && b; a = a.nextElementSibling, b = b.nextElementSibling) adopt(a, b);
  }
  function patch(old, nu) {                 // false: a control in use was left as it was
    if (sigOf(old) === sigOf(nu)) { adopt(old, nu); return true; }
    var same = old.nodeType === 1 && nu.nodeType === 1 && old.tagName === nu.tagName && old.childNodes.length === nu.childNodes.length
      && !/^(SELECT|INPUT|IMG|OUTPUT)$/.test(old.tagName);
    if (!same) {
      if (old.nodeType === 1 && inUse(old)) return false;
      old.parentNode.replaceChild(nu, old);
      return true;
    }
    var i;
    for (i = old.attributes.length - 1; i >= 0; i--) if (!nu.hasAttribute(old.attributes[i].name)) old.removeAttribute(old.attributes[i].name);
    for (i = 0; i < nu.attributes.length; i++) if (old.getAttribute(nu.attributes[i].name) !== nu.attributes[i].value) old.setAttribute(nu.attributes[i].name, nu.attributes[i].value);
    if ('disabled' in old && old.disabled !== nu.disabled) old.disabled = nu.disabled;
    var h = old.__h;
    if (h) Object.keys(h).forEach(function (t) { if (!nu.__h || !nu.__h[t]) h[t] = null; });
    if (nu.__h) Object.keys(nu.__h).forEach(function (t) { hand(old, t, nu.__h[t]); });
    var ok = true, a = Array.prototype.slice.call(old.childNodes), b = Array.prototype.slice.call(nu.childNodes);
    for (i = 0; i < a.length; i++) {
      if (a[i].nodeType === 3 && b[i].nodeType === 3) { if (a[i].nodeValue !== b[i].nodeValue) a[i].nodeValue = b[i].nodeValue; }
      else ok = patch(a[i], b[i]) && ok;
    }
    return ok;
  }
  function fillIn(box, rows) {
    var a = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    var had = a ? a.id : '', keep = a ? a.getAttribute('data-keep') : '';
    var olds = Array.prototype.slice.call(box.childNodes);
    rows.forEach(function (r, i) { if (i < olds.length) patch(olds[i], r); else box.appendChild(r); });
    for (var i = rows.length; i < olds.length; i++) box.removeChild(olds[i]);
    if (a && !document.documentElement.contains(a)) {
      var back = had ? $(had) : keep ? box.querySelector('[data-keep="' + CSS.escape(keep) + '"]') : null;
      if (back) back.focus({ preventScroll: true });
    }
  }
  // (a part left as it was is drawn as soon as it is let go)
  document.addEventListener('pointerdown', function (e) { if (e.target && e.target.type === 'range') DRAG.on = e.target; }, true);
  ['pointerup', 'pointercancel'].forEach(function (t) {
    document.addEventListener(t, function () { if (DRAG.on) setTimeout(function () { DRAG.on = null; drawSetup(); }, 0); }, true);
  });
  document.addEventListener('focusout', function (e) { if (e.target && e.target.tagName === 'SELECT') setTimeout(drawSetup, 0); }, true);
  function options(select, list, want) {        // list: [[value, words]]; drawn again only when it changed
    var sig = JSON.stringify(list);
    if (select.getAttribute('data-sig') !== sig) {
      select.textContent = '';
      list.forEach(function (o) { select.appendChild(el('option', null, o[1], { value: o[0] })); });
      select.setAttribute('data-sig', sig);
    }
    if (want !== undefined && select.value !== String(want)) select.value = String(want);
  }

  // ---- Startup ----
  function stOf(cfg) {
    return { mode: cfg.mode, file: cfg.file || '', preset: cfg.preset || '', loop: cfg.loop !== false, delay: cfg.delay || 0,
      shuffle: !!cfg.shuffle, seconds: cfg.seconds || 10, pad: Array.isArray(cfg.pad) ? cfg.pad.slice(0, 2) : [0, 0] };
  }
  function stClips() {
    var m = T.media || {}, out = [];
    (Array.isArray(m.details) ? m.details.map(function (f) { return f && f.name; }) : (m.files || [])).forEach(function (n) { if (typeof n === 'string') out.push(n); });
    return out;
  }
  function stPads() {                       // the pads that hold a clip or a shader: what the node starts at power-up
    var out = [];
    // (a shader pad only where the node draws shaders, D179)
    P.banks.forEach(function (bk, b) { (bk.pads || []).forEach(function (pad, i) { if (pad && (pad.file || (padShader(pad) && nodeHas('shaders')))) out.push([b + ',' + i, padId(b, i) + ' · ' + padName(pad)]); }); });
    return out;
  }
  // The options of a choice stand directly under it, only the ones it has: their box is out of the layout when the
  // choice has none, so no gap is left and the parts under it move up (D182). Only message lines keep their room.
  function optsFit(box) { box.hidden = !Array.prototype.some.call(box.children, function (c) { return !c.hidden; }); }
  function withValue(list, v, words) {      // a saved value the menu does not list is kept, as itself
    return list.some(function (o) { return o[0] === String(v); }) ? list : list.concat([[String(v), words]]);
  }
  function drawStartup() {
    var d = T.st, mayEdit = mayAssign();
    var cfg = d && d.config, f = T.stForm || (cfg ? stOf(cfg) : null);
    ['nxstmode', 'nxstfile', 'nxstpad', 'nxstpreset', 'nxstseconds', 'nxstshuffle', 'nxstloop', 'nxstdelay'].forEach(function (id) { $(id).disabled = !f || !mayEdit || !!T.busy.stsave; });
    $('nxstsave').disabled = !T.stForm || !!T.busy.stsave;
    $('nxstcancel').disabled = !T.stForm || !!T.busy.stsave;
    $('nxstsave').classList.toggle('nx-busy', !!T.busy.stsave);
    var said = T.said.st || (d && d.why ? [d.why, true] : null);
    setLine('nxstmsg', said || (!d ? ['Reading what happens at startup...'] : T.stForm ? ['Not saved yet.'] : null));
    if (!f) return;
    var clips = stClips().map(function (n) { return [n, base(n)]; }), pads = stPads(), sh = nodeHas('shaders');
    // (Start Vibes only where the node draws shaders; a saved one carried from another node is kept, as itself, D179)
    options($('nxstmode'), [['off', 'Nothing'], ['file', 'Play one clip'], ['all', 'Play every clip'], ['slideshow', 'Slideshow of the stills'], ['pad', 'Play a pad'],
      ['usb', 'Play a USB drive']].concat(sh || f.mode === 'vibes' ? [['vibes', 'Start Vibes']] : []).concat([['preset', 'Old start script']]), f.mode);
    options($('nxstfile'), clips.length ? withValue(clips, f.file || clips[0][0], base(f.file)) : (f.file ? [[f.file, base(f.file)]] : [['', T.media ? 'No clips on the node yet' : 'Reading the clips...']]), f.file || (clips[0] || [''])[0]);
    var padKey = f.pad.join(',');
    options($('nxstpad'), pads.length ? withValue(pads, padKey, padId(f.pad[0], f.pad[1])) : [['', sh ? 'No pad has a clip or a shader yet' : 'No pad has a clip yet']], pads.length ? padKey : '');
    options($('nxstseconds'), withValue(ST_SECONDS.map(function (s) { return [String(s), s + ' s']; }), f.seconds, f.seconds + ' s'), f.seconds);
    options($('nxstdelay'), withValue(ST_DELAYS.map(function (s) { return [String(s), s ? s + ' s' : 'No wait']; }), f.delay, f.delay + ' s'), f.delay);
    if ($('nxstshuffle').value !== String(f.shuffle)) $('nxstshuffle').value = String(f.shuffle);
    if ($('nxstloop').value !== String(f.loop)) $('nxstloop').value = String(f.loop);
    if (document.activeElement !== $('nxstpreset') && $('nxstpreset').value !== f.preset) $('nxstpreset').value = f.preset;
    var show = ST_OPTS[f.mode] || [];
    ['file', 'pad', 'preset', 'seconds', 'shuffle', 'loop', 'delay'].forEach(function (k) { $('nxst' + k + 'row').hidden = show.indexOf(k) < 0; });
    $('nxstvibesoff').hidden = !(f.mode === 'vibes' && ((T.mods && !modOn('shaders')) || !sh));
    optsFit($('nxstopts'));
    setText($('nxstvibesoff'), sh ? 'Vibes is off on this node, so this does nothing.' : 'This node cannot draw shaders, so this does nothing.');
    var tryWhy = !mayEdit ? 'Staff try it.' : T.stForm ? 'Save first to try it.' : cfg.mode === 'off' ? 'Nothing is set to happen at startup.' : 'Runs what is saved.';
    setText($('nxsttrynote'), tryWhy);
    var tb = $('nxsttry');
    tb.disabled = !mayEdit || !!T.stForm || cfg.mode === 'off';
    tb.classList.toggle('nx-busy', !!T.busy.sttry);
    var last = d.last;
    setLine('nxstlast', T.said.sttry || (last ? ['Last run ' + last.at + ': ' + (last.ok ? 'started.' : 'failed, ' + last.message), !last.ok] : ['Not run since the node started.']));
  }
  function stRemember() {
    var cfg = T.st && T.st.config;
    if (!cfg) return;
    var mode = $('nxstmode').value, was = T.stForm || stOf(cfg);
    var f = { mode: mode, file: $('nxstfile').value, preset: $('nxstpreset').value.trim(), loop: $('nxstloop').value === 'true', delay: parseFloat($('nxstdelay').value) || 0,
      shuffle: $('nxstshuffle').value === 'true', seconds: parseFloat($('nxstseconds').value) || 10, pad: $('nxstpad').value ? $('nxstpad').value.split(',').map(Number) : was.pad };
    if (mode === 'off') f = stOf({ mode: 'off', delay: 0 });       // Nothing clears the rest
    T.stForm = JSON.stringify(f) === JSON.stringify(stOf(cfg)) ? null : f;
    T.said.st = null;
    drawStartup();
  }
  ['nxstmode', 'nxstfile', 'nxstpad', 'nxstseconds', 'nxstshuffle', 'nxstloop', 'nxstdelay'].forEach(function (id) { $(id).addEventListener('change', stRemember); });
  $('nxstpreset').addEventListener('input', stRemember);
  $('nxstcancel').addEventListener('click', function () { T.stForm = null; setSaid('st', ['Put back what is saved.']); });
  $('nxstsave').addEventListener('click', function () {
    var f = T.stForm;
    if (!f || T.busy.stsave) return;
    if (f.mode === 'file' && !f.file) f.file = $('nxstfile').value;      // (the clips came after the mode was chosen: the clip shown is the one saved)
    if (f.mode === 'file' && !f.file) { setSaid('st', ['Choose a clip first.', true]); return; }
    if (f.mode === 'pad' && !$('nxstpad').value) { setSaid('st', ['Choose a pad first.', true]); return; }
    var b = { mode: f.mode, loop: f.loop, delay: f.delay, shuffle: f.shuffle };
    if (f.mode === 'file') b.file = f.file;
    if (f.mode === 'preset') b.preset = f.preset;
    if (f.mode === 'pad') b.pad = f.pad;
    if (f.mode === 'slideshow') b.seconds = f.seconds;
    T.said.st = ['Saving...'];
    setSend('stsave', '/api/autostart', b, 'st', function (data) { T.st = data; T.stForm = null; return ['Saved.']; });
  });
  $('nxsttry').addEventListener('click', function () {
    if (T.busy.sttry) return;
    T.said.sttry = ['Starting...'];
    setSend('sttry', '/api/autostart/test', {}, 'sttry', function (data) {
      T.st = data;
      return data.last && !data.last.ok ? ['It did not start: ' + data.last.message, true] : ['Started.'];
    });
  });

  // ---- Schedule ----
  function daysText(days) {
    var s = (days || []).slice().sort().join();
    return s === '0,1,2,3,4,5,6' ? 'Every day' : s === '0,1,2,3,4' ? 'Weekdays' : s === '5,6' ? 'Weekend' : (days || []).map(function (d) { return DAY_NAMES[d]; }).join(' ');
  }
  function sceneName(id) { var s = ((T.room && T.room.scenes) || []).filter(function (x) { return x && x.id === id; })[0]; return s ? String(s.name) : 'a preset that was removed'; }
  function setName(id) { var s = (T.sets || []).filter(function (x) { return x.id === id; })[0]; return s ? s.name : 'a set that was removed'; }
  function scWhat(e) {
    if (e.action === 'play') return 'Play ' + base(e.file);
    if (e.action === 'scene') return 'Preset ' + sceneName(e.scene);
    if (e.action === 'preset') return 'Old start script ' + e.preset;
    if (e.action === 'vibes' && e.set) return 'Start Vibes, ' + setName(e.set);
    return SC_WHAT[e.action] || e.action;
  }
  function scNext(d) {                      // the next entry by the node's clock (days count from Monday)
    var m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+)/.exec(d.now || '');
    if (!m) return '';
    var today = (new Date(+m[1], +m[2] - 1, +m[3]).getDay() + 6) % 7, now = +m[4] * 60 + +m[5], best = null;
    (d.entries || []).forEach(function (e) {
      var t = /^(\d+):(\d+)$/.exec(e.time || '');
      if (!t) return;
      var at = +t[1] * 60 + +t[2];
      (e.days || []).forEach(function (day) {
        var off = (day - today + 7) % 7;
        if (off === 0 && at <= now) off = 7;
        if (!best || off * 1440 + at < best.key) best = { key: off * 1440 + at, off: off, day: DAY_NAMES[(today + off) % 7], e: e };
      });
    });
    return best ? 'Next: ' + (best.off === 0 ? 'today ' : best.day + ' ') + best.e.time + ', ' + scWhat(best.e) + '.' : '';
  }
  function scOff() { return !!(T.sc && T.sc.why && T.mods && !modOn('scheduler')); }
  function drawSchedule() {
    var d = T.sc, ok = !!(d && !d.why), staffHere = mayAssign(), off = scOff();
    var on = ok && d.enabled === true;
    var yes = $('nxsconyes'), no = $('nxsconno');
    yes.setAttribute('aria-pressed', on && !off ? 'true' : 'false');
    no.setAttribute('aria-pressed', (ok && !on) || off ? 'true' : 'false');
    yes.disabled = no.disabled = !(ok || (off && isOwner())) || !!T.busy.scon;
    yes.classList.toggle('nx-busy', !!T.busy.scon);
    $('nxscadd').disabled = !ok || !staffHere;
    var askOn = T.ask && T.ask.q.key === 'scon';
    $('nxscon').parentNode.hidden = !!askOn;
    $('nxsconask').hidden = !askOn;
    if (askOn) {
      setText($('nxsconaskwhat'), T.ask.q.what);
      setText($('nxsconaskwhy'), T.ask.q.why);
    }
    // (before the features are read, a refusal for the feature being off is not said in the node's words: it is said
    // as the page's own once it is known)
    var early = !!(d && d.why && d.status === 409 && !T.read.mods);
    setLine('nxscmsg', T.said.sc || (!d || early ? ['Reading the schedule...'] : off ? ['The schedule is off on this node.' + (isOwner() ? ' Press On to switch it on.' : ''), true] : d.why ? [d.why, true] : null));
    var nl = nodeLocal();
    setLine('nxscnow', ok ? ['Node time ' + (nl ? nl.hm : String(d.now || '').slice(11, 16)) + ' · ' + (d.zone || d.timezone || 'local')] : null);
    setLine('nxscnext', ok ? [on ? scNext(d) || 'Nothing is planned.' : 'The schedule is off.'] : null);
    var rows = [];
    if (ok) {
      (d.entries || []).slice().sort(function (a, b) { return a.time < b.time ? -1 : a.time > b.time ? 1 : 0; }).forEach(function (e) {
        var ran = (d.last || {})[e.id], key = 'sc-' + e.id;
        // (an entry carried from another node that starts Vibes where no shader is drawn is said as doing nothing here, D179)
        var dead = e.action === 'vibes' && !nodeHas('shaders');
        var row = actRow({ key: key, name: e.time + '  ' + scWhat(e), line: daysText(e.days) + (e.label ? ' · ' + e.label : '') + (ran ? ' · last ' + ran : '') + (dead ? ' · ' + SC_DEAD : ''),
          lineCls: dead ? 'nx-warn' : '', btn: 'Remove', id: 'nxscdel-' + e.id, cls: 'nx-danger', off: !staffHere || !!T.busy.scsave, press: function () { scRemove(e); } });
        if (!(T.ask && T.ask.q.key === key)) {
          var edit = el('button', 'nx-btn', 'Edit', { type: 'button', id: 'nxscedit-' + e.id, 'aria-label': 'Edit ' + e.time + ' ' + scWhat(e) });
          edit.disabled = !staffHere || !!T.busy.scsave;
          edit.addEventListener('click', function () { scSheetOpen(e, edit.id); });
          row.insertBefore(edit, row.lastChild);
        }
        rows.push(row);
      });
      if (!rows.length) rows.push(actRow({ key: 'sc-none', name: 'No entries yet', line: 'Add an entry to start something at a set time.' }));
    }
    fill($('nxsclist'), rows, JSON.stringify([ok && d.entries, ok && d.last, T.ask && T.ask.q.key, staffHere, !!T.busy.scsave, T.room && T.room.scenes, T.sets, HAS.key]));
    drawClock();
  }
  function scPost(entries, enabled, busy, said) {
    T.said.sc = [said[0]];
    setSend(busy, '/api/schedule', { enabled: enabled, entries: entries }, 'sc', function (data) { T.sc = data; return [said[1]]; });
  }
  function scRemove(e) {
    setAsk({ key: 'sc-' + e.id, what: 'Remove ' + e.time + ' ' + scWhat(e) + '?', why: daysText(e.days) + '. It will no longer happen.', yes: 'Remove', keep: 'Keep',
      no: 'Nothing was removed.', from: 'nxscdel-' + e.id, line: 'sc' }, function () {
      var left = (T.sc.entries || []).filter(function (x) { return x.id !== e.id; });
      scPost(left, T.sc.enabled, 'scsave', ['Removing...', 'Removed ' + e.time + ' ' + scWhat(e) + '.']);
    });
  }
  function scAskOn(n) {
    setAsk({ key: 'scon', what: 'Switch the schedule on?', why: (n === 1 ? '1 entry runs at its time.' : n + ' entries run at their times.'), yes: 'Switch on', keep: 'Not yet',
      no: 'The schedule stays off.', from: 'nxsconyes', line: 'sc' }, function () {
      scPost(T.sc.entries || [], true, 'scon', ['Switching on...', 'The schedule is on.']);
    });
  }
  function scSwitch(on) {
    var d = T.sc;
    if (T.busy.scon) return;
    if (scOff()) { if (on) scFeatureOn(); return; }
    if (!d || d.why || d.enabled === on) return;
    var n = (d.entries || []).length;
    if (!on || !n) { scPost(d.entries || [], on, 'scon', [on ? 'Switching on...' : 'Switching off...', on ? 'The schedule is on.' : 'The schedule is off. The entries are kept.']); return; }
    scAskOn(n);
  }
  // On while the feature is off on the node (the Owner's): the feature is switched on (POST /api/modules/scheduler)
  // and the saved schedule read, as the classic panel does it. Saved entries would start running, so it is asked
  // first, and until the answer the schedule itself is held off (sent off with its entries, as Not yet leaves it).
  function scFeatureOn() {
    var fail = function (r) {
      delete T.busy.scon;
      var w = [(sentence(r.data.error || 'Something went wrong') + '.').replace(/\.\.$/, '.'), true];
      setSaid('sc', w);
      say(w[0], true);
      setLoad(true);
    };
    T.busy.scon = true;
    T.said.sc = ['Switching the schedule on...'];
    drawSetup();
    api('POST', '/api/modules/scheduler', { enabled: true }, SET_POST_MS).then(function (r) {
      if (!r.ok) return fail(r);
      if (Array.isArray(r.data.modules)) T.mods = r.data;
      return api('GET', '/api/schedule', null, SET_MS).then(function (g) {
        if (!g.ok) return fail(g);
        var entries = g.data.entries || [], n = entries.length;
        var post = function (flag) { return api('POST', '/api/schedule', { enabled: flag, entries: entries }, SET_POST_MS); };
        return (!n ? post(true) : g.data.enabled ? post(false) : Promise.resolve(g)).then(function (h) {
          if (!h.ok) return fail(h);
          delete T.busy.scon;
          T.sc = h.data;
          T.sc.got = Date.now();
          T.read.sc = true;
          T.said.sc = null;
          if (!n) { setSaid('sc', ['The schedule is on.']); say('The schedule is on.'); }
          else if (T.page === 'schedule' && S.tab === 'setup') scAskOn(n);
          else setSaid('sc', ['The schedule stays off.']);      // (the page was left meanwhile: no question is left behind)
          setLoad(true);
        });
      });
    });
  }
  $('nxsconyes').addEventListener('click', function () { scSwitch(true); });
  $('nxsconno').addEventListener('click', function () { scSwitch(false); });
  $('nxsconaskyes').addEventListener('click', setAskYes);
  $('nxsconaskkeep').setAttribute('data-keep', 'scon');
  $('nxsconaskkeep').addEventListener('click', function () { if (T.ask) setAskBack(T.ask.q.no); });
  $('nxscadd').addEventListener('click', function () { scSheetOpen(null, 'nxscadd'); });

  // the node's clock and its zone (the schedule runs on them)
  function two(n) { return (n < 10 ? '0' : '') + n; }
  // The node's own local time now, as the node says it: the schedule's "now" (its clock in its zone), or its clock
  // (GET /api/system, seconds since 1970) moved by its zone's offset (GET /api/timezone, the Owner's), each moved on by
  // the time since it was read; null when neither has been read. Never this device's zone.
  function nodeLocal() {
    var sc = T.sc && !T.sc.why ? T.sc : null, m = sc && sc.got ? /^(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+)/.exec(sc.now || '') : null, t = null;
    if (m) t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + (Date.now() - sc.got);
    else if (T.clock && T.clock.now && T.tz && typeof T.tz.offset_minutes === 'number') t = (T.clock.now + T.tz.offset_minutes * 60) * 1000 + (Date.now() - T.clock.got);
    if (t === null) return null;
    var d = new Date(t);
    return { hm: two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()), day: d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()),
      zone: (sc && sc.zone) || (T.tz && T.tz.zone) || '' };
  }
  // the clock and the zone are the Owner's (POST /api/system/clock, POST /api/timezone; the zone never through remote
  // support): for anyone else they stay in place, greyed, and say why when pressed
  function clockWhy() { var c = T.clock; return setWatch() || (!isOwner() ? 'The owner sets the node clock.' : c && !c.can ? 'This node cannot set its clock from here.' : ''); }
  function zoneWhy() {
    return setWatch() || (!isOwner() ? 'The owner sets the time zone.' : S.device && S.device.remote ? 'Not through remote support: the zone moves every entry.'
      : T.tz && !T.tz.can_set ? 'This node cannot set its zone from here.' : '');
  }
  function naMark(b, why) { b.classList.toggle('nx-na', !!why); b.setAttribute('aria-disabled', why ? 'true' : 'false'); }
  function drawClock() {
    var c = T.clock, tz = T.tz, nl = nodeLocal();
    setText($('nxscclock'), nl ? 'Node time ' + nl.hm : 'Node time');
    var line = !c ? '' : c.from === true ? 'Set from the network.' : c.from === false ? 'Not set from the network, so it may be wrong.' : '';
    var cl = $('nxscclockline');
    setText(cl, line);
    cl.className = c && c.from === false ? 'nx-warn' : '';
    var sb = $('nxscsetclock'), cw = clockWhy();
    sb.hidden = !(c && c.from === false);
    sb.disabled = !cw && !!T.busy.clock;
    naMark(sb, cw);
    var zl = $('nxsczoneline'), zone = tz ? tz.zone : (T.sc && T.sc.zone) || '';
    var mine = '';
    try { mine = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { mine = ''; }
    setText(zl, (zone || 'Not known') + (mine && zone && mine !== zone ? ' · this device: ' + mine : ''));
    var sel = $('nxsczone'), zones = (tz && Array.isArray(tz.zones)) ? tz.zones : (zone ? [zone] : []), zw = zoneWhy();
    if (document.activeElement !== sel || zw) options(sel, zones.map(function (z) { return [z, z]; }), T.zonePick || zone);
    naMark(sel, zw);
    var zb = $('nxsczoneset');
    zb.disabled = !zw && (!!T.busy.zone || !T.zonePick || T.zonePick === zone);
    naMark(zb, zw);
  }
  // a press on a greyed clock or zone control says why there, and does nothing else
  function scNa(e, why, again) {
    if (!why) return false;
    e.preventDefault();
    setSaid('sc', roleSaid(why, again));
    say(why, true);
    return true;
  }
  $('nxsczone').addEventListener('mousedown', function (e) { scNa(e, zoneWhy(), zoneWhy); });      // (the menu does not open)
  $('nxsczone').addEventListener('keydown', function (e) { if (e.key !== 'Tab' && e.key !== 'Escape') scNa(e, zoneWhy(), zoneWhy); });
  $('nxsczone').addEventListener('change', function (e) {
    if (scNa(e, zoneWhy(), zoneWhy)) { drawClock(); return; }      // (a picker that opened anyway, on a touch screen: put back)
    T.zonePick = $('nxsczone').value;
    drawClock();
  });
  $('nxsczoneset').addEventListener('click', function (e) {
    var z = T.zonePick;
    if (scNa(e, zoneWhy(), zoneWhy) || !z) return;
    setSend('zone', '/api/timezone', { zone: z }, 'sc', function (d) { if (T.tz) T.tz.zone = d.zone || z; T.zonePick = ''; T.read.sc = false; return [d.warning || 'Node time zone set to ' + z + '.', !!d.warning]; });
  });
  $('nxscsetclock').addEventListener('click', function (e) {
    if (scNa(e, clockWhy(), clockWhy)) return;
    setSend('clock', '/api/system/clock', { epoch: Math.round(Date.now() / 1000) }, 'sc', function () { T.read.clock = false; return ['Node clock set to this device\'s time.']; });
  });

  // the entry popup: Cancel and Save at the top, the time, the days, the action and what the action needs
  function scBlank() { return { id: '', time: '18:00', days: [0, 1, 2, 3, 4, 5, 6], action: 'play', file: '', loop: true, set: '', scene: '', preset: '', label: '' }; }
  function scSheetOpen(e, from) {
    if (!mayAssign()) { say(setWatch() || 'Entries are set by staff.', true); return; }
    if (T.ask) setAskBack('');
    // (an entry's loop is kept as it is, as the classic panel keeps it: this popup does not set it)
    var f = e ? { id: e.id, time: e.time, days: e.days.slice(), action: e.action, file: e.file || '', loop: e.loop !== false, set: e.set || '', scene: e.scene || '', preset: e.preset || '', label: e.label || '' } : scBlank();
    T.sheet = { f: f, from: from, at: Date.now(), said: null };
    var sh = $('nxscsheet');
    sh.hidden = false;
    guard(sh);
    $('nxsctime').value = f.time;
    $('nxscpreset').value = f.preset;
    $('nxsclabel').value = f.label;
    drawScSheet();
    $('nxsccancel').focus({ preventScroll: true });
  }
  function scSheetClose() {
    var s = T.sheet;
    if (!s) return;
    T.sheet = null;
    $('nxscsheet').hidden = true;
    var back = $(s.from);
    if (back && back.getClientRects().length) back.focus({ preventScroll: true });
  }
  function drawScSheet() {
    var s = T.sheet;
    if (!s) return;
    var f = s.f;
    setText($('nxscsheethead'), f.id ? 'Edit entry' : 'New entry');
    Array.prototype.forEach.call($('nxscdays').querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', f.days.indexOf(+b.getAttribute('data-d')) >= 0 ? 'true' : 'false'); });
    var dk = f.days.slice().sort().join();
    Array.prototype.forEach.call($('nxscshort').querySelectorAll('button'), function (b) {
      var w = { all: '0,1,2,3,4,5,6', week: '0,1,2,3,4', end: '5,6' }[b.getAttribute('data-s')];
      b.setAttribute('aria-pressed', w === dk ? 'true' : 'false');
    });
    // (Start Vibes only where the node draws shaders, or as an entry's own action carried from another node, D179: the
    // option is taken out of the menu, not hidden, as some phones show a hidden option)
    var vib = SC_VIBES.parentNode === $('nxscaction'), wantVib = nodeHas('shaders') || f.action === 'vibes';
    if (wantVib && !vib) $('nxscaction').insertBefore(SC_VIBES, $('nxscaction').options[1] || null);
    else if (!wantVib && vib) $('nxscaction').removeChild(SC_VIBES);
    if ($('nxscaction').value !== f.action) $('nxscaction').value = f.action;
    $('nxscvibesoff').hidden = !(f.action === 'vibes' && !nodeHas('shaders'));
    // Each menu keeps the entry's own value as an option, also while its list is not read yet or could not be read,
    // so a change elsewhere in the popup never takes it away; a new entry shows the first of the list, and that is
    // what Save takes.
    var clips = stClips().map(function (n) { return [n, base(n)]; });
    if (f.file) clips = withValue(clips, f.file, base(f.file));
    options($('nxscfile'), clips.length ? clips : [['', T.media ? 'No clips on the node yet' : 'Reading the clips...']], f.file || (clips[0] || [''])[0]);
    var sets = (T.sets || []).map(function (x) { return [x.id, x.name]; });
    options($('nxscset'), f.set ? withValue([['', 'The sets in use']].concat(sets), f.set, T.sets ? 'A set that was removed' : f.set) : [['', 'The sets in use']].concat(sets), f.set);
    var scenes = ((T.room && T.room.scenes) || []).filter(function (x) { return x && x.id; }).map(function (x) { return [x.id, String(x.name)]; });
    if (f.scene) scenes = withValue(scenes, f.scene, T.room ? 'A preset that was removed' : 'The saved preset');
    options($('nxscscene'), scenes.length ? scenes : [['', T.room ? 'No presets yet' : 'Reading the presets...']], f.scene || (scenes[0] || [''])[0]);
    var need = SC_OPTS[f.action] || '';
    $('nxscfilerow').hidden = need !== 'file';
    $('nxscsetrow').hidden = need !== 'set' || (sets.length < 2 && !f.set);
    $('nxscscenerow').hidden = need !== 'scene';
    $('nxscpresetrow').hidden = need !== 'preset';
    optsFit($('nxscopts'));
    $('nxscsave').disabled = !!T.busy.scsave;
    $('nxscsave').classList.toggle('nx-busy', !!T.busy.scsave);
    setLine('nxscsheetmsg', s.said);
  }
  function scSheetTake() {
    var f = T.sheet && T.sheet.f;
    if (!f) return;
    f.time = $('nxsctime').value;
    f.action = $('nxscaction').value;
    f.file = $('nxscfile').value || f.file;      // (a menu with no list yet never takes a value away)
    f.set = $('nxscset').value;
    f.scene = $('nxscscene').value || f.scene;
    f.preset = $('nxscpreset').value.trim();
    f.label = $('nxsclabel').value;
    var need = SC_OPTS[f.action];             // what another action needs is cleared
    if (need !== 'file') f.file = '';
    if (need !== 'set') f.set = '';
    if (need !== 'scene') f.scene = '';
    if (need !== 'preset') f.preset = '';
    T.sheet.said = null;
    drawScSheet();
  }
  ['nxsctime', 'nxscaction', 'nxscfile', 'nxscset', 'nxscscene'].forEach(function (id) { $(id).addEventListener('change', scSheetTake); });
  ['nxscpreset', 'nxsclabel'].forEach(function (id) { $(id).addEventListener('input', scSheetTake); });
  $('nxscdays').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-d]') : null, f = T.sheet && T.sheet.f;
    if (!b || !f) return;
    var d = +b.getAttribute('data-d'), at = f.days.indexOf(d);
    if (at >= 0) f.days.splice(at, 1); else f.days.push(d);
    drawScSheet();
  });
  $('nxscshort').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-s]') : null, f = T.sheet && T.sheet.f;
    if (!b || !f) return;
    f.days = { all: [0, 1, 2, 3, 4, 5, 6], week: [0, 1, 2, 3, 4], end: [5, 6] }[b.getAttribute('data-s')].slice();
    drawScSheet();
  });
  $('nxsccancel').addEventListener('click', function () { if (!T.busy.scsave) scSheetClose(); });
  sheetKeys($('nxscsheet'), function () { if (!T.busy.scsave) scSheetClose(); });      // (Escape is Cancel; Tab stays in the popup)
  $('nxscsave').addEventListener('click', function () {
    var s = T.sheet;
    if (!s || T.busy.scsave || !T.sc || T.sc.why) return;
    scSheetTake();
    var f = s.f, why = !/^\d\d:\d\d$/.test(f.time) ? 'Choose a time.' : !f.days.length ? 'Choose at least one day.' :
      f.action === 'play' && !f.file ? 'Choose a clip.' : f.action === 'scene' && !f.scene ? 'Choose a preset.' : f.action === 'preset' && !f.preset ? 'Type the start script name.' : '';
    if (why) { s.said = [why, true]; drawScSheet(); return; }
    var e = { id: f.id || undefined, time: f.time, days: f.days.slice().sort(), action: f.action, label: f.label };
    if (f.action === 'play') { e.file = f.file; e.loop = f.loop !== false; }
    if (f.action === 'vibes' && f.set) e.set = f.set;
    if (f.action === 'scene') e.scene = f.scene;
    if (f.action === 'preset') e.preset = f.preset;
    var list = (T.sc.entries || []).filter(function (x) { return x.id !== f.id; }).concat([e]);
    s.said = ['Saving...'];
    T.busy.scsave = true;
    drawScSheet();
    api('POST', '/api/schedule', { enabled: T.sc.enabled, entries: list }, SET_POST_MS).then(function (r) {
      delete T.busy.scsave;
      if (!r.ok) {
        var w = [(sentence(r.data.error || 'Could not save the entry') + '. Nothing was changed.').replace(/\.\. /, '. '), true];
        if (T.sheet === s) { s.said = w; drawScSheet(); }
        say(w[0], true);
        return;
      }
      T.sc = r.data;
      var said = (f.id ? 'Saved ' : 'Added ') + e.time + ' ' + scWhat(e) + '.';
      if (T.sheet === s) scSheetClose();
      setSaid('sc', [said]);
      say(said);
      drawSetup();
    });
  });

  // ---- Updates ----
  // (an update may be installed through remote support; going back may not: it puts the old settings copy back)
  function backWhy() { return S.device && S.device.remote ? 'Not through remote support: going back puts old settings back.' : ''; }
  function drawUpdates() {
    var d = T.up, ok = !!(d && !d.why), ro = ok && !!d.read_only_root;
    $('nxupupload').disabled = !ok || ro || !!T.busy.upload;
    $('nxupupload').classList.toggle('nx-busy', !!T.busy.upload);
    setLine('nxupmsg', T.said.up || (!d ? ['Reading the updates...'] : d.why ? [d.why, true] : ro ? [d.read_only_message || 'The system disk is read-only, so an update would be lost at the next restart.', true] : null));
    var waiting = ok ? d.usb.length + d.inbox.length : 0;
    setLine('nxupver', ok ? ['Version ' + d.version + ' is installed. ' + (waiting ? 'An update is waiting.' : 'No update is waiting.')] : null);
    var last = ok && d.last, lw = last ? (last.action === 'rollback' ? { running: 'Going back: ', done: 'Last rollback: ', failed: 'Going back failed: ' } : { running: 'Updating: ', done: 'Last update: ', failed: 'Last update failed: ' }) : null;
    setLine('nxuplast', last ? [(lw[last.state] || '') + last.message + (last.at ? ' (' + new Date(last.at * 1000).toLocaleString() + ')' : ''), last.state === 'failed'] : null);
    var rows = [], seen = {};
    if (ok) {
      d.usb.forEach(function (b, i) {
        if (seen[b.version]) return;
        seen[b.version] = true;
        rows.push(upRow('usb', b, i, 'On the USB stick ' + b.drive, ' from the USB stick', b.signed ? '' : 'Its .sig file is missing from the stick, so it will be refused.'));
      });
      d.inbox.forEach(function (b, i) { rows.push(upRow('inbox', b, i, 'Uploaded', '', b.signed ? '' : 'Its .sig file is missing. Upload that file too.')); });
      if (!rows.length) rows.push(actRow({ key: 'up-none', name: 'No update is waiting', line: 'Upload one, or plug in a USB stick with one.' }));
    }
    fill($('nxuplist'), rows, JSON.stringify([ok && d.usb, ok && d.inbox, ro, T.ask && T.ask.q.key, !!T.busy.install]));
    var rb = ok ? d.rollback : null, back = [], bw = backWhy();
    if (ok) {
      var prev = rb && rb.previous, cur = rb && rb.current;
      back.push(actRow({ key: 'up-back', name: prev ? 'Version ' + prev.version : 'No earlier release', line: rb && rb.refusal ? rb.refusal : bw && prev ? bw : prev ? 'The release before this one' + (prev.date ? ', from ' + new Date(prev.date * 1000).toLocaleDateString() : '') + '.' : 'There is no earlier release on this node.',
        lineCls: (rb && rb.refusal) || (bw && prev) ? 'nx-warn' : '', btn: prev ? 'Go back' : null, id: 'nxupgoback', off: !!(rb && rb.refusal) || !!T.busy.rollback, busy: !!T.busy.rollback, na: !!bw,
        press: function () {
          if (backWhy()) { setSaid('up', roleSaid(backWhy(), backWhy)); say(T.said.up[0], true); return; }
          setAsk({ key: 'up-back', what: 'Go back to version ' + prev.version + (cur ? ' from ' + cur.version : '') + '?', why: 'The picture stops for about a minute; devices paired since may pair again.',
            yes: 'Go back', keep: 'Keep', no: 'Nothing was changed.', from: 'nxupgoback', line: 'up' }, function () {
            T.said.up = ['Going back to ' + prev.version + '...'];
            setSend('rollback', '/api/system/update/rollback', { version: prev.version, confirm: 'rollback' }, 'up', function () {
                return ['Going back to ' + prev.version + '. The node restarts; this page comes back by itself.'];
            });
          });
        } }));
    }
    fill($('nxupback'), back, JSON.stringify([rb, T.ask && T.ask.q.key, !!T.busy.rollback, bw]));
    setText($('nxupkept'), ok && d.kept ? keptWords(d.kept, ro) : '');
  }
  function keptWords(k, ro) {
    if (k.state === 'active') return 'Settings disk: in use. Settings are kept across restarts.';
    if (k.state === 'partial') return 'Settings disk: in use, but not for every folder. ' + (k.message || '');
    if (k.state === 'missing') return 'Settings disk: not found at this start. ' + (k.message || '');
    if (k.state === 'refused') return 'Settings disk: not used at this start. ' + (k.message || '');
    if (k.state === 'unknown') return 'Settings disk: ' + (k.message || 'set up, but this start did not say what it did with it.');
    return ro ? 'Settings disk: none, so changes since this start are lost at the next restart.' : 'Settings disk: none. Only needed with the read-only disk on.';
  }
  function upRow(source, b, i, where, from, problem) {
    var key = 'up-' + source + '-' + b.version, id = 'nxupinstall-' + source + i;
    return actRow({ key: key, name: 'Version ' + b.version, line: problem || where, lineCls: problem ? 'nx-warn' : '', btn: 'Install', id: id, cls: 'nx-pri',
      off: !!(T.up && T.up.read_only_root) || !!T.busy.install, busy: !!T.busy.install, press: function () {
        setAsk({ key: key, what: 'Install version ' + b.version + from + '?', why: 'The picture stops for a moment. A failed update goes back by itself.',
          yes: 'Install', keep: 'Not now', no: 'Nothing was installed.', from: id, line: 'up' }, function () {
          T.said.up = ['Starting the update to ' + b.version + '...'];
          setSend('install', '/api/system/update', { source: source, version: b.version, confirm: 'update' }, 'up', function () {
            return ['Update to ' + b.version + ' started.'];
          });
        });
      } });
  }
  $('nxupupload').addEventListener('click', function () { if (!T.busy.upload) $('nxupfile').click(); });
  $('nxupfile').addEventListener('change', function () {
    var pick = $('nxupfile'), files = Array.prototype.slice.call(pick.files || []);
    pick.value = '';
    if (!files.length) return;
    files.sort(function (a, b) { return a.name.length - b.name.length; });      // the bundle first, then its .sig
    T.busy.upload = true;
    drawSetup();
    var next = function () {
      var f = files.shift();
      if (!f) { delete T.busy.upload; setLoad(true); drawSetup(); return; }
      setSaid('up', ['Uploading ' + f.name + '...']);
      var stop = typeof AbortController === 'function' ? new AbortController() : null, late = stop ? setTimeout(function () { stop.abort(); }, 600000) : null;
      fetch(UPDATE_UPLOAD + '?name=' + encodeURIComponent(f.name), { method: 'POST', credentials: 'same-origin', signal: stop ? stop.signal : undefined,
        headers: { 'X-MCTL-Request': '1', 'Content-Type': 'application/octet-stream' }, body: f })
        .then(function (r) {
          clearTimeout(late);
          return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || 'the upload failed (' + r.status + ')'); });
        })
        .then(function () { setSaid('up', [f.name + ' uploaded.']); say(f.name + ' uploaded.'); next(); },
          function (e) {
            clearTimeout(late);
            delete T.busy.upload;
            var w = [sentence(e && e.name === 'AbortError' ? 'the upload took too long' : (e && e.message) || 'the upload failed') + '. Choose both update files and try again.', true];
            setSaid('up', w);
            say(w[0], true);
            setLoad(true);
          });
    };
    next();
  });

  // ---- System ----
  function gb(n) { return (n / 1073741824).toFixed(1) + ' GB'; }
  function roleWord(r) { return r === 'full' ? 'Owner' : r === 'live' ? 'Operator' : 'Guest'; }
  function fact(k, v, cls) {
    var row = el('div', 'nx-row nx-fact');
    row.appendChild(el('span', 'nx-fk', k));
    row.appendChild(el('span', 'nx-fv' + (cls ? ' ' + cls : ''), v));
    return row;
  }
  // Why this device may not use a control of System, or '': the node's own rules (policy.py, support.REMOTE_DENY).
  // Restart the player is an Operator's, not support's below Owner (policy.LEGACY_LIVE); the node's restart and power
  // the Owner's; through remote support nothing powers the node off, and nothing shows the address (/api/access).
  function sysWhy(k) {
    var owner = isOwner(), remote = !!(S.device && S.device.remote), actions = !!(T.sys && !T.sys.why && T.sys.system_actions);
    if (k === 'player') return setWatch() || (mayAssign() ? '' : reach() === 'presenter' ? 'Not through remote support as an Operator.' : 'Staff restart the player.');
    if (k === 'show') return !owner ? 'The owner shows the address on the display.' : remote ? 'Not through remote support: the address is a way in.' : '';
    var why = owner ? (actions ? '' : 'This node cannot restart itself from here.') : 'The owner restarts and powers off the node.';
    return why || (k === 'poweroff' && remote ? 'Not through remote support: nobody could switch the node on again.' : '');
  }
  // a press on a control this device may not use: why, at the page's line, and nothing else
  function sysNa(k) { var why = sysWhy(k); if (!why) return false; setSaid('sy', roleSaid(why, function () { return sysWhy(k); })); say(why, true); return true; }
  function drawSystem() {
    var d = T.sys, ok = !!(d && !d.why), owner = isOwner(), pw = sysWhy('player');
    setLine('nxsymsg', T.said.sy || (!d ? ['Reading this node...'] : d.why ? [d.why, true] : null));
    var power = [], whys = [pw];
    power.push(actRow({ key: 'sy-player', name: 'Restart the player', line: 'Picture stops a few seconds.', btn: 'Restart', id: 'nxsyplayer', na: !!pw, busy: !!T.busy.player,
      press: function () {
        if (sysNa('player')) return;
        setAsk({ key: 'sy-player', what: 'Restart the player?', why: 'The picture stops for a few seconds.', yes: 'Restart', keep: 'Keep', no: 'The player was not restarted.', from: 'nxsyplayer', line: 'sy' }, function () {
          T.said.sy = ['Restarting the player...'];
          setSend('player', '/api/player/restart', {}, 'sy', function () { return ['The player is restarting. It is back in a few seconds.']; });
        });
      } }));
    [['sy-reboot', 'Restart the node', 'Show stops about a minute.', 'Restart', 'nxsyreboot', '/api/system/reboot', 'reboot', 'Restart the node?', 'The node was not restarted.', 'Restarting. Open the panel again in about a minute.'],
      ['sy-off', 'Power off', 'Unplug and plug in to start it.', 'Power off', 'nxsyoff', '/api/system/poweroff', 'poweroff', 'Power the node off?', 'The node stays on.', 'Powering off. Wait for the light to stop blinking before unplugging.']].forEach(function (a) {
      var why = sysWhy(a[6]);
      whys.push(why);
      power.push(actRow({ key: a[0], name: a[1], line: why || a[2], lineCls: why && owner ? 'nx-warn' : '', btn: a[3], id: a[4], cls: 'nx-danger', na: !!why, busy: !!T.busy[a[6]],
        press: function () {
          if (sysNa(a[6])) return;
          setAsk({ key: a[0], what: a[7], why: a[2], yes: a[3], keep: a[0] === 'sy-off' ? 'Keep on' : 'Keep', no: a[8], from: a[4], line: 'sy' }, function () {
            setSend(a[6], a[5], { confirm: a[6] }, 'sy', function () { return [a[9]]; });
          });
        } }));
    });
    fill($('nxsypower'), power, JSON.stringify([whys, owner, T.ask && T.ask.q.key, T.busy.player, T.busy.reboot, T.busy.poweroff]));
    var dev = S.device || {}, me = [];
    me.push(actRow({ key: 'sy-out', name: String(dev.name || 'This device'), line: roleWord(dev.role) + (dev.remote ? ', remote support' : ''),
      btn: owner ? null : 'Log out', id: 'nxsyout', busy: !!T.busy.logout, press: function () {
        setAsk({ key: 'sy-out', what: 'Log out on this device?', why: 'The node forgets it. A code, a link or the PIN lets it in again.', yes: 'Log out', keep: 'Stay', no: 'You are still signed in.', from: 'nxsyout', line: 'sy' }, function () {
          setSend('logout', '/api/logout', {}, 'sy', function () { setTimeout(notPaired, 300); return ['Logged out.']; });
        });
      } }));
    fill($('nxsydevice'), me, JSON.stringify([dev.name, dev.role, dev.remote, owner, T.ask && T.ask.q.key, T.busy.logout]));
    var about = [], c = ok ? d.clock || {} : {}, nl = nodeLocal();
    // the node's own time in its zone; before its zone is known, this device's reading of it, and it says so
    var when = nl ? nl.day + ' ' + nl.hm + (nl.zone ? ' ' + nl.zone : '') : c.now ? new Date(c.now * 1000).toLocaleString() + ' (this device\'s zone)' : '?';
    if (ok) {
      about.push(fact('Version', String(d.version)));
      about.push(fact('Board', String(d.board || '?')));
      about.push(fact('Player', String(d.mpv || '?')));
      about.push(fact('System', [d.os, d.kernel].filter(Boolean).join(' · ')));
      if (d.disk) about.push(fact('Storage', gb(d.disk.free) + ' free of ' + gb(d.disk.total)));
      if (d.output) about.push(fact('Picture', d.output.width + ' x ' + d.output.height + (d.output.refresh ? ' at ' + d.output.refresh + ' Hz' : '')));
      (d.screens || []).forEach(function (sc) { about.push(fact(String(sc.connector), sc.connected ? 'Connected' + (sc.modes && sc.modes.length ? ' · up to ' + sc.modes[0] : '') : 'Nothing plugged in')); });
      about.push(fact('Clock', when + (c.clock_from_network === true ? ' · from the network' : c.clock_from_network === false ? ' · not from the network' : ''), c.clock_from_network === false ? 'nx-warn' : ''));
    }
    fill($('nxsyabout'), about, JSON.stringify(ok ? [d.version, d.board, d.mpv, d.os, d.kernel, d.disk && d.disk.free, d.output, d.screens, when, c.clock_from_network] : null));
    var h = S.health, hl = [];      // (the panel's own read of the health, every 10 s)
    if (h) {
      var mark = { ok: '', warn: 'nx-warn', bad: 'nx-err' };
      [['Power', h.power], ['Temperature', h.temperature], ['Player', h.player]].forEach(function (x) { if (x[1]) hl.push(fact(x[0], String(x[1].text || '?'), mark[x[1].state])); });
      if (h.cpu_percent !== undefined) hl.push(fact('Load', (h.cpu_percent === null ? '?' : h.cpu_percent + '% of all cores') + (h.memory_percent === null || h.memory_percent === undefined ? '' : ' · memory ' + h.memory_percent + '%'), h.cpu_percent >= 90 ? 'nx-warn' : ''));
      (h.helpers || []).forEach(function (x) { hl.push(fact(String(x.label || x.name), x.running ? 'Running' : x.name === 'nxlx-netd' ? 'Not running (only for network settings)' : 'Not running', x.running || x.name === 'nxlx-netd' ? '' : 'nx-err')); });
      (h.storage || []).forEach(function (x) { hl.push(fact('Storage', String(x.text || '').replace(/^Storage: /, ''), mark[x.state])); });
      (h.projectors || []).forEach(function (x) { hl.push(fact('Projector', String(x.name) + ': ' + String(x.text), mark[x.state])); });
      if (h.osc_open) hl.push(fact('OSC', String(h.osc_open.text), 'nx-warn'));
    } else hl.push(fact('Health', S.healthWhy || 'Checking...'));
    fill($('nxsyhealth'), hl, JSON.stringify(h ? [h.power, h.temperature, h.player, h.cpu_percent, h.memory_percent, h.helpers, h.storage, h.projectors, h.osc_open] : S.healthWhy));
    var addr = (h && h.addresses) || [], ar = addr.map(function (a, i) { return actRow({ key: 'sy-addr-' + i, name: String(a), line: i ? '' : 'Open the panel from another device here.' }); });
    var sw = sysWhy('show');
    ar.push(actRow({ key: 'sy-show', name: 'Show the address on the display', line: !owner ? 'The owner shows it.' : sw || 'For 2 minutes.', lineCls: sw && owner ? 'nx-warn' : '', btn: 'Show', id: 'nxsyshow', na: !!sw, busy: !!T.busy.show, press: function () {
      if (sysNa('show')) return;
      setSend('show', '/api/access/screen', { show: true, items: ['address'], seconds: 120 }, 'sy', function () { return ['The address is on the display for 2 minutes.']; });
    } }));
    fill($('nxsyaddr'), ar, JSON.stringify([addr, owner, sw, T.busy.show]));
  }

  // ---- rows with more than one button, and the popups of the four pages below ----
  // a row of a list: a name, a line, then its buttons (the last is the one a question puts Keep in the place of)
  function btnRow(o) {
    var asking = T.ask && T.ask.q.key === o.key ? T.ask.q : null;
    if (asking && !asking.over) { var a = askRow(asking); if (/\bnx-allrow\b/.test(o.cls || '')) a.classList.add('nx-tall'); return a; }
    var row = el('div', 'nx-row nx-act' + (o.cls ? ' ' + o.cls : ''), null, { 'data-key': o.key });
    row.appendChild(words([[o.name, '', o.title], [o.line || ' ', o.lineCls || '']]));
    if (o.ctl) row.appendChild(o.ctl);
    (o.btns || []).forEach(function (x) {
      if (!x) return;
      var b = el('button', 'nx-btn' + (x.cls ? ' ' + x.cls : ''), x.t, { type: 'button', id: x.id || null, 'aria-label': x.label || null,
        'aria-pressed': x.pressed === undefined ? null : x.pressed ? 'true' : 'false' });
      if (x.na) naMark(b, x.na);
      if (x.busy) b.classList.add('nx-busy');
      b.disabled = !!x.off && !x.na;           // (a greyed control takes the tap, to say why)
      hand(b, 'click', x.press);
      row.appendChild(b);
    });
    return asking ? overAsk(row, asking) : row;
  }
  // a seg of choices for a row: [[value, words]], the one pressed is `on`
  function segOf(id, label, list, on, pick, na) {
    var seg = el('div', 'nx-seg', null, { id: id, role: 'group', 'aria-label': label });
    list.forEach(function (o) {
      var b = el('button', null, o[1], { type: 'button', 'data-v': String(o[0]), 'aria-pressed': String(o[0]) === String(on) ? 'true' : 'false' });
      if (na) naMark(b, na);
      hand(b, 'click', function () { pick(o[0]); });
      seg.appendChild(b);
    });
    return seg;
  }
  function selOf(id, label, list, want, pick, off) {
    var s = el('select', null, null, { id: id, 'aria-label': label });
    options(s, list, want);
    s.disabled = !!off;
    hand(s, 'change', function () { pick(this.value); });
    return s;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function mmss(sec) { sec = Math.max(0, Math.round(sec || 0)); var m = Math.floor(sec / 60), s = sec % 60; return m + ':' + (s < 10 ? '0' : '') + s; }
  // a refusal for the role at a page's line
  function pgNa(line, why, again) { if (!why) return false; setSaid(line, roleSaid(why, again)); say(why, true); return true; }
  // A popup of these pages: opened over the page with the 500 ms guard, Cancel or Close and Save at its top; a
  // question in it ends with it; Escape keeps a question first, then closes.
  var PG_SHEETS = {};
  function pgSheet(id, close) {
    PG_SHEETS[id] = close;
    sheetKeys($(id), function () { if (T.ask && $(id).querySelector('.nx-ask')) setAskBack(T.ask.q.no); else close(); });
  }
  function pgShow(id, focus) { var sh = $(id); sh.hidden = false; guard(sh); drawSetup(); $(focus).focus({ preventScroll: true }); }
  function pgHide(id, from) {
    var sh = $(id);
    if (sh.hidden) return;
    if (T.ask && sh.querySelector('.nx-ask')) setAskBack('');
    sh.hidden = true;
    var back = from && $(from);
    if (back && back.getClientRects().length) back.focus({ preventScroll: true });
  }
  function pgHideAll() { Object.keys(PG_SHEETS).forEach(function (id) { if (!$(id).hidden) PG_SHEETS[id](); }); }

  // ---- Projectors ----
  //   GET /api/projectors (what the node's own check last got: nothing is asked of a projector by the read),
  //   POST /api/projectors (add, edit, remove, the input names, test: the Owner's), POST /api/projector (each
  //   projector's controls: staff; switching off and the picture settings not through remote support,
  //   api.PROJECTOR_REMOTE_DENY). Epson control adds freeze, brightness, Eco and the colour mode.
  var PJ_PROTOS = [['pjlink', 'PJLink'], ['both', 'PJLink and Epson control'], ['epson', 'Epson control only']];
  var PJ_POWER = { on: 'On', off: 'Off', 'warming up': 'Warming up', 'cooling down': 'Cooling down' };
  T.pj = null; T.pjOpen = null; T.pjF = null; T.pjN = null;
  function pjAll() { return T.pj && !T.pj.why ? T.pj.projectors || [] : []; }
  function pjOf(id) { return pjAll().filter(function (p) { return p.id === id; })[0] || null; }
  function pjEpson(p) { return p.protocol === 'epson' || p.protocol === 'both'; }
  function pjIn(p, code) { var i = (p.inputs || []).filter(function (x) { return x.code === code; })[0]; return i ? (i.label ? i.label + ' (' + i.name + ')' : i.name) : String(code); }
  function pjWhere(p) { return p.host + (+p.port !== 4352 ? ':' + p.port : ''); }
  function pjState(p) {                     // [words, class]
    var st = p.status || {};
    if (st.ok === undefined) return [st.waiting ? 'Waiting for an earlier check' : 'Checking...', ''];
    if (!st.ok) return ['No answer at ' + pjWhere(p), 'nx-warn'];
    var t = [PJ_POWER[st.power] || String(st.power)];
    if (st.pending_input) t.push('to ' + pjIn(p, st.pending_input) + ' when ready');
    else if (st.input) t.push(pjIn(p, st.input));
    if (st.mute && (st.mute.picture || st.mute.sound)) t.push(st.mute.picture && st.mute.sound ? 'muted' : st.mute.picture ? 'picture blanked' : 'sound muted');
    if (st.picture && st.picture.freeze) t.push('frozen');
    var w = st.warnings || {}, bad = Object.keys(w).filter(function (k) { return w[k] === 'error' || w[k] === 'warning'; });
    if (bad.length) t.push((bad.some(function (k) { return w[k] === 'error'; }) ? 'error: ' : 'warning: ') + bad.join(', '));
    return [t.join(' · '), bad.length ? 'nx-warn' : ''];
  }
  // why this device may not use a projector control, or '' (k: setup, off, pic, or any other)
  function pjWhy(k) {
    var remote = !!(S.device && S.device.remote);
    if (T.pj && T.pj.enabled === false) return 'Projector control is off on this node.';
    if (k === 'setup') return isOwner() ? '' : 'The owner adds and sets up projectors.';
    if (k === 'off' && remote) return 'Not through remote support: someone in the room switches a projector off.';
    if (k === 'pic' && remote) return 'Not through remote support: the picture is set by someone in the room.';
    return '';
  }
  function pjNa(k, line) { return pgNa(line, pjWhy(k), function () { return pjWhy(k); }); }
  function pjRun(p, action, label, extra, line) {
    var msg = { id: p ? p.id : 'all', action: action };
    Object.keys(extra || {}).forEach(function (k) { msg[k] = extra[k]; });
    setSend('pj-' + msg.id, '/api/projector', msg, line, function (d) {
      var res = d.results || {}, bad = [], wait = false;
      Object.keys(res).forEach(function (k) { if (!res[k].ok) bad.push(res[k].error || 'no answer'); if (res[k].pending) wait = true; });
      if (bad.length) return [(bad.length > 1 ? bad.length + ' projectors did not answer: ' : 'No answer: ') + bad[0] + '.', true];
      return [wait ? 'Not ready yet: the node tries again for up to 90 seconds.' : label + ': done.'];
    }, 30000);
  }
  function drawProjectors() {
    var d = T.pj, all = pjAll(), sw = pjWhy('setup');
    var add = $('nxpjadd');
    naMark(add, sw);
    add.disabled = !sw && !(d && !d.why);
    var lit = all.filter(function (p) { return /^(on|warming)/.test((p.status || {}).power || ''); }).length, n = all.length;
    setLine('nxpjmsg', T.said.pj || (!d ? ['Reading the projectors...'] : d.why ? [d.why, true] : d.enabled === false ? [pjWhy('on'), true]
      : [n ? plural(n, 'projector') + ', ' + (lit ? lit + ' on.' : 'none on.') : 'No projectors yet.']));
    var ow = pjWhy('off'), aw = pjWhy('on'), busy = !!T.busy['pj-all'];
    var allRow = btnRow({ key: 'pj-all', name: 'All projectors', line: n ? 'On or off together' : 'Add one first', btns: [
      { t: 'All on', id: 'nxpjallon', na: aw, off: !n || busy, busy: busy, press: function () { if (pjNa('on', 'pj')) return; pjRun(null, 'on', 'All on', null, 'pj'); } },
      { t: 'All off', id: 'nxpjalloff', cls: 'nx-danger', na: aw || ow, off: !n || busy, press: function () {
        if (pjNa('on', 'pj') || pjNa('off', 'pj')) return;
        setAsk({ key: 'pj-all', what: 'Switch all ' + plural(n, 'projector') + ' off?', why: 'They need about a minute to cool before they come on again.',
          yes: 'All off', keep: 'Keep on', no: 'The projectors stay as they are.', from: 'nxpjalloff', line: 'pj' }, function () { pjRun(null, 'off', 'All off', null, 'pj'); });
      } }] });
    fillIn($('nxpjall'), [allRow]);
    var rows = all.map(function (p, i) {
      var s = pjState(p);
      return actRow({ key: 'pj-row-' + p.id, name: p.name, line: s[0], lineCls: s[1], btn: 'Open', id: 'nxpjopen-' + i, label: 'Open ' + p.name,
        press: function () { pjCtlOpen(p.id, 'nxpjopen-' + i); } });
    });
    if (!rows.length) rows.push(actRow({ key: 'pj-none', name: d ? 'None yet' : 'Reading...', line: d && !d.why ? 'Switch PJLink on in the projector\'s network menu, then add it.' : '' }));
    fillIn($('nxpjlist'), rows);
    drawPjCtl();
    drawPjForm();
    drawPjNames();
  }
  $('nxpjadd').addEventListener('click', function () { if (pjNa('setup', 'pj')) return; pjFormOpen(null, 'nxpjadd'); });

  // the controls of one projector
  function pjCtlOpen(id, from) { if (T.ask) setAskBack(''); T.pjOpen = { id: id, from: from }; T.said.pjc = null; pgShow('nxpjctl', 'nxpjctlclose'); }
  function pjCtlClose() { var o = T.pjOpen; if (!o) return; T.pjOpen = null; pgHide('nxpjctl', o.from); }
  $('nxpjctlclose').addEventListener('click', pjCtlClose);
  pgSheet('nxpjctl', pjCtlClose);
  function drawPjCtl() {
    var o = T.pjOpen;
    if (!o) return;
    var p = pjOf(o.id);
    if (!p) { if (T.pj && !T.pj.why) { pjCtlClose(); say('That projector was removed.'); } return; }
    var st = p.status || {}, ok = st.ok === true, on = ok && st.power === 'on', mute = st.mute || {}, pic = st.picture || null, ep = pjEpson(p);
    var s = pjState(p), busy = !!T.busy['pj-' + p.id], k = 'pjc-' + p.id + '-', sw = pjWhy('setup'), lw = pjWhy('on');
    setText($('nxpjctlhead'), p.name);
    setText($('nxpjctlline'), s[0]);
    $('nxpjctlline').className = s[1];
    setLine('nxpjctlmsg', T.said.pjc || null);
    var run = function (a, label, extra) { return function () { if (pjNa('on', 'pjc')) return; pjRun(p, a, label, extra, 'pjc'); }; };
    var rows = [];
    // power: one button, for what it can do now
    var pw = st.ok === false ? 'state' : !ok ? '' : st.power === 'on' ? 'off' : st.power === 'off' ? 'on' : '';
    rows.push(btnRow({ key: k + 'power', name: 'Power', line: st.ok === false ? 'No answer' : ok ? PJ_POWER[st.power] || String(st.power) : 'Checking...', btns: [
      { t: pw === 'off' ? 'Switch off' : pw === 'on' ? 'Switch on' : pw === 'state' ? 'Try again' : 'Wait', id: 'nxpjpower', cls: pw === 'off' ? 'nx-danger' : pw === 'on' ? 'nx-pri' : '',
        na: lw || (pw === 'off' ? pjWhy('off') : ''), off: !pw || busy, busy: busy, press: function () {
          if (pjNa('on', 'pjc')) return;
          if (pw === 'on') return pjRun(p, 'on', 'Switch on', null, 'pjc');
          if (pw === 'state') return pjRun(p, 'state', 'Check now', null, 'pjc');
          if (pjNa('off', 'pjc')) return;
          setAsk({ key: k + 'power', what: 'Switch ' + p.name + ' off?', why: 'It needs about a minute to cool before it comes on again.', yes: 'Switch off', keep: 'Keep on',
            no: p.name + ' stays on.', from: 'nxpjpower', line: 'pjc' }, function () { pjRun(p, 'off', 'Switch off', null, 'pjc'); });
        } }] }));
    var muted = !!(mute.picture || mute.sound);
    rows.push(btnRow({ key: k + 'mute', name: ep ? 'Mute and freeze' : 'Mute (black)', line: on ? (muted ? 'Muted' : 'Showing') + (pic && pic.freeze ? ', frozen' : '') : 'When it is on', btns: [
      { t: muted ? 'Unmute' : 'Mute', id: 'nxpjmute', pressed: muted, na: lw, off: !on || busy, press: run(muted ? 'unmute' : 'mute', muted ? 'Unmute' : 'Mute') },
      ep ? { t: pic && pic.freeze ? 'Unfreeze' : 'Freeze', id: 'nxpjfreeze', pressed: !!(pic && pic.freeze), na: lw, off: !on || busy, press: run(pic && pic.freeze ? 'unfreeze' : 'freeze', pic && pic.freeze ? 'Unfreeze' : 'Freeze') } : null] }));
    // the input: picked from what the projector said it has
    if (p.protocol === 'epson') rows.push(actRow({ key: k + 'input', name: 'Input', line: 'Chosen over PJLink: edit it to use PJLink and Epson control.' }));
    else if (!(p.inputs || []).length) rows.push(btnRow({ key: k + 'input', name: 'Input', line: 'Read once it is on', btns: [{ t: 'Read inputs', id: 'nxpjreadin', na: lw, off: st.ok === false || busy, press: run('identify', 'Read inputs') }] }));
    else {
      var cur = st.pending_input || st.input || '';
      var isel = selOf('nxpjinput', 'Input of ' + p.name, [['', 'Choose...']].concat(p.inputs.map(function (i) { return [i.code, pjIn(p, i.code)]; })), cur, function (v) {
        if (pjNa('on', 'pjc')) { drawSetup(); return; }
        if (v) pjRun(p, 'input', 'Input ' + pjIn(p, v), { input: v }, 'pjc');
      }, st.ok === false || busy);
      if (lw) naMark(isel, lw);
      rows.push(btnRow({ key: k + 'input', name: 'Input', line: st.pending_input ? 'When it is ready' : '', ctl: isel }));
    }
    rows.push(btnRow({ key: k + 'ps', name: 'Picture and sound', line: on ? (mute.picture ? 'Blanked' : 'Shown') + ' · ' + (mute.sound ? 'muted' : 'sound on') : 'When it is on', btns: [
      { t: mute.picture ? 'Show' : 'Blank', id: 'nxpjpicture', pressed: !!mute.picture, label: mute.picture ? 'Show the picture' : 'Blank the picture', na: lw, off: !on || busy, press: run(mute.picture ? 'unmute_picture' : 'mute_picture', mute.picture ? 'Show the picture' : 'Blank the picture') },
      { t: mute.sound ? 'Sound on' : 'Mute sound', id: 'nxpjsound', pressed: !!mute.sound, na: lw, off: !on || busy, press: run(mute.sound ? 'unmute_sound' : 'mute_sound', mute.sound ? 'Sound on' : 'Mute sound') }] }));
    rows.push(btnRow({ key: k + 'ask', name: 'Ask it again', line: 'State, inputs, details', btns: [
      { t: 'Check now', id: 'nxpjcheck', na: lw, off: busy, press: run('state', 'Check now') },
      { t: 'Details', id: 'nxpjdetails', label: 'Read its details again', na: lw, off: busy, press: run('identify', 'Read details again') }] }));
    fillIn($('nxpjctlrows'), rows);
    // the picture over Epson control
    $('nxpjpiccap').hidden = $('nxpjpic').hidden = !ep;
    var prow = [];
    if (ep) {
      var pwhy = lw || pjWhy('pic'), have = !!pic && on;
      var bv = have && typeof pic.brightness === 'number' ? pic.brightness : null;
      if (bv !== null && busy && T.pjWant && T.pjWant.id === p.id) bv = T.pjWant.v;       // (what was just sent, until the node says)
      var bl = el('label', 'nx-sl nx-grow', null, { for: 'nxpjbright' });
      var range = el('input', null, null, { type: 'range', id: 'nxpjbright', min: '0', max: '255', step: '1', 'aria-label': 'Brightness' });
      range.value = String(bv === null ? 128 : bv);
      range.disabled = bv === null || busy;
      var out = el('output', null, bv === null ? '-' : String(bv));
      hand(range, 'input', function () { setText(this.parentNode.querySelector('output'), this.value); });
      hand(range, 'change', function () {
        if (pjNa('on', 'pjc') || pjNa('pic', 'pjc')) { drawSetup(); return; }
        T.pjWant = { id: p.id, v: +this.value };
        pjRun(p, 'brightness', 'Brightness ' + this.value, { value: +this.value }, 'pjc');
      });
      if (pwhy) { hand(range, 'pointerdown', function (e) { e.preventDefault(); pjNa('on', 'pjc') || pjNa('pic', 'pjc'); }); range.classList.add('nx-na'); }
      bl.appendChild(range);
      bl.appendChild(out);
      prow.push(btnRow({ key: k + 'bright', name: 'Brightness', line: have ? '' : st.picture_error ? 'Not read: ' + st.picture_error : 'When it is on', ctl: bl }));
      var eco = segOf('nxpjeco', 'Light', [['normal', 'Normal'], ['eco', 'Eco']], have ? pic.light : '', function (v) {
        if (pjNa('on', 'pjc') || pjNa('pic', 'pjc') || !have || v === pic.light) return;
        pjRun(p, 'light', v === 'eco' ? 'Eco on' : 'Eco off', { value: v }, 'pjc');
      }, pwhy);
      if (!have || busy) Array.prototype.forEach.call(eco.querySelectorAll('button'), function (b) { b.disabled = !pwhy; });
      prow.push(btnRow({ key: k + 'eco', name: 'Light', line: have ? '' : 'When it is on', ctl: eco }));
      var modes = have ? pic.colour_modes || [] : [];
      var csel = selOf('nxpjcolour', 'Colour mode', modes.length ? modes.map(function (m) { return [m.code, 'Mode ' + m.code + (m.known ? '' : ' (not tried)')]; }) : [['', '-']], have ? pic.colour_mode : '', function (v) {
        if (pjNa('on', 'pjc') || pjNa('pic', 'pjc')) { drawSetup(); return; }
        if (v && v !== pic.colour_mode) pjRun(p, 'colour_mode', 'Colour mode ' + v, { value: v }, 'pjc');
      }, !modes.length || busy);
      if (pwhy) naMark(csel, pwhy);
      prow.push(btnRow({ key: k + 'colour', name: 'Colour mode', line: have ? '' : 'When it is on', ctl: csel }));
    }
    fillIn($('nxpjpic'), prow);
    // set up: the Owner's
    var set = [], tk = 'pjt-' + p.id;
    set.push(btnRow({ key: k + 'test', name: 'Test', line: 'Which control it answers', btns: [{ t: 'Test', id: 'nxpjtestone', na: sw, busy: !!T.busy[tk], off: !!T.busy[tk], press: function () {
      if (pjNa('setup', 'pjc')) return;
      T.said[tk] = ['Asking it over PJLink and Epson control...'];
      T.busy[tk] = true;
      drawSetup();
      api('POST', '/api/projectors', { test: { id: p.id } }, SET_POST_MS).then(function (r) {
        delete T.busy[tk];
        T.said[tk] = [r.ok ? pjFound(r.data.test || {}) : sentence(r.data.error || 'could not test it') + '.', !r.ok];
        drawSetup();
      });
    } }] }));
    var note = el('div', 'nx-row nx-noterow');
    note.appendChild(el('p', 'nx-note nx-three' + (T.said[tk] && T.said[tk][1] ? ' nx-err' : ''), T.said[tk] ? T.said[tk][0] : '', { id: 'nxpjtestout', role: 'status' }));
    set.push(note);
    set.push(btnRow({ key: k + 'names', name: 'Name the inputs', line: (p.inputs || []).length ? plural(p.inputs.length, 'input') : 'Read once it is on', btns: [{ t: 'Name', id: 'nxpjname1', label: 'Name the inputs', na: sw, off: !(p.inputs || []).length, press: function () {
      if (pjNa('setup', 'pjc')) return;
      pjNamesOpen(p.id, 'nxpjname1');
    } }] }));
    set.push(btnRow({ key: k + 'edit', name: 'Address and control', line: pjWhere(p) + ' · ' + (PJ_PROTOS.filter(function (x) { return x[0] === p.protocol; })[0] || [0, 'PJLink'])[1], btns: [{ t: 'Edit', id: 'nxpjedit', na: sw, press: function () {
      if (pjNa('setup', 'pjc')) return;
      pjFormOpen(p, 'nxpjedit');
    } }] }));
    set.push(btnRow({ key: k + 'remove', name: 'Remove', line: 'The node forgets it', btns: [{ t: 'Remove', id: 'nxpjremove', cls: 'nx-danger', na: sw, busy: !!T.busy.pjremove, press: function () {
      if (pjNa('setup', 'pjc')) return;
      setAsk({ key: k + 'remove', what: 'Remove ' + p.name + '?', why: 'The node forgets its address, its password and its input names.', yes: 'Remove', keep: 'Keep',
        no: p.name + ' is kept.', from: 'nxpjremove', line: 'pjc' }, function () {
        setSend('pjremove', '/api/projectors', { remove: p.id }, 'pj', function (d) { T.pj = d; pjCtlClose(); return [p.name + ' is removed.']; });
      });
    } }] }));
    fillIn($('nxpjset'), set);
  }
  function pjMakerModel(maker, model) {
    maker = String(maker || '').trim(); model = String(model || '').trim();
    if (maker && model && model.toLowerCase().indexOf(maker.toLowerCase()) === 0) maker = '';
    return [maker, model].filter(Boolean).join(' ');
  }
  // what a Test found (the node never sends a password back); in the form, the Control chosen there is kept, and the
  // one the node suggests is offered beside it
  function pjFound(t, chosen) {
    var pj = t.pjlink || {}, ep = t.epson || {}, out = [];
    if (pj.ok) out.push('PJLink answers' + (pj.maker || pj.model ? ': ' + pjMakerModel(pj.maker, pj.model) : '') + '.' + (pj.password === 'right' ? ' The password is right.' : ''));
    else if (pj.password === 'needed') out.push('PJLink asks for a password.');
    else if (pj.password === 'wrong') out.push('PJLink answers: the password is wrong.');
    else out.push('No PJLink answer.');
    out.push(ep.ok ? 'Epson control answers' + (ep.serial ? ' (serial ' + ep.serial + ').' : '.') : 'No Epson control answer.');
    var best = t.suggest ? (PJ_PROTOS.filter(function (x) { return x[0] === t.suggest; })[0] || [0, t.suggest])[1] : '';
    out.push(!best ? 'Check the address, its power, and network control in its menu.' : !chosen || chosen === t.suggest ? 'Best: ' + best + '.'
      : 'Best: ' + best + '. To use it, choose it under Control.');
    return out.join(' ');
  }

  // add or edit a projector
  function pjFormOpen(p, from) {
    if (T.ask) setAskBack('');
    T.pjF = { id: p ? p.id : '', from: from, had: !!(p && p.has_password), keep: 'keep', proto: p ? p.protocol || 'pjlink' : 'pjlink', found: '',
      host0: p ? p.host : '', port0: p ? String(p.port) : '' };
    $('nxpjname').value = p ? p.name : '';
    $('nxpjhost').value = p ? p.host : '';
    $('nxpjport').value = p ? String(p.port) : '4352';
    $('nxpjpw').value = '';
    T.said.pjf = null;
    pgShow('nxpjform', 'nxpjcancel');
  }
  function pjFormClose() { var f = T.pjF; if (!f) return; T.pjF = null; $('nxpjpw').value = ''; pgHide('nxpjform', f.from); }
  function drawPjForm() {
    var f = T.pjF;
    if (!f) return;
    setText($('nxpjformhead'), f.id ? 'Edit the projector' : 'Add a projector');
    setText($('nxpjsave'), f.id ? 'Save' : 'Add');
    $('nxpjsave').disabled = !!T.busy.pjsave;
    $('nxpjtest').disabled = !!T.busy.pjtest;
    $('nxpjpwrow').hidden = !f.had;       // (only an edit of a projector with a password has one to keep)
    Array.prototype.forEach.call($('nxpjpwkeep').querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === f.keep ? 'true' : 'false'); });
    var pw = $('nxpjpw');
    pw.disabled = f.keep === 'clear';
    if (f.keep === 'clear') pw.value = '';
    pw.placeholder = f.keep === 'clear' ? 'Removed on Save' : f.had ? 'Kept unless typed' : 'Only if it asks';
    if ($('nxpjproto').value !== f.proto) $('nxpjproto').value = f.proto;
    setLine('nxpjformmsg', T.said.pjf || null);
    setText($('nxpjfound'), f.found);
  }
  function pjPort() { var v = $('nxpjport').value.trim(); return v === '' ? 4352 : /^\d+$/.test(v) ? parseInt(v, 10) : v; }
  $('nxpjcancel').addEventListener('click', pjFormClose);
  pgSheet('nxpjform', pjFormClose);
  $('nxpjproto').addEventListener('change', function () { if (T.pjF) { T.pjF.proto = $('nxpjproto').value; drawSetup(); } });
  $('nxpjpwkeep').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-v]') : null;
    if (b && T.pjF) { T.pjF.keep = b.getAttribute('data-v'); drawSetup(); }
  });
  $('nxpjpw').addEventListener('input', function () { if (T.pjF && $('nxpjpw').value) T.pjF.keep = 'keep'; });
  $('nxpjtest').addEventListener('click', function () {
    var f = T.pjF;
    if (!f || T.busy.pjtest) return;
    var host = $('nxpjhost').value.trim(), port = pjPort(), pw = $('nxpjpw').value;
    var same = f.id && !pw && f.keep === 'keep' && host === f.host0 && String(port) === f.port0;
    f.found = 'Asking it over PJLink and Epson control...';
    T.busy.pjtest = true;
    drawSetup();
    api('POST', '/api/projectors', { test: same ? { id: f.id } : { host: host, port: port, password: f.keep === 'clear' ? '' : pw } }, SET_POST_MS).then(function (r) {
      delete T.busy.pjtest;
      if (T.pjF !== f) return;
      f.found = r.ok ? pjFound(r.data.test || {}, f.proto) : sentence(r.data.error || 'could not test that address') + '.';
      drawSetup();
    });
  });
  $('nxpjsave').addEventListener('click', function () {
    var f = T.pjF;
    if (!f) return;
    var name = $('nxpjname').value.trim(), host = $('nxpjhost').value.trim(), pw = $('nxpjpw').value, body;
    if (!host) { setSaid('pjf', ['Type the projector\'s address.', true]); return; }
    if (f.id) {
      body = { edit: { id: f.id, name: name || host, host: host, port: pjPort(), protocol: f.proto } };
      if (pw) body.edit.password = pw; else if (f.keep === 'clear') body.edit.password = '';
    } else body = { add: { name: name || host, host: host, port: pjPort(), password: pw, protocol: f.proto } };
    setSend('pjsave', '/api/projectors', body, 'pjf', function (d) {
      T.pj = d;
      pjFormClose();
      setSaid('pj', [f.id ? (name || host) + ' is saved.' : 'Added. The node is asking it who it is.']);
      return null;
    });
  });

  // the names of a projector's inputs: one field each, saved one at a time (naming never switches the input)
  function pjNamesOpen(id, from) {
    var p = pjOf(id);
    if (!p) return;
    if (T.ask) setAskBack('');
    T.pjN = { id: id, from: from };
    var box = $('nxpjnameslist');
    box.textContent = '';
    p.inputs.forEach(function (i) {
      var row = el('label', 'nx-row nx-sl nx-field', null, { for: 'nxpjin-' + i.code });
      row.appendChild(el('span', null, i.name));
      var f = el('input', null, null, { type: 'text', id: 'nxpjin-' + i.code, 'data-code': i.code, maxlength: '24', autocomplete: 'off', spellcheck: 'false', placeholder: 'Matrix' });
      f.value = i.label || '';
      f.addEventListener('input', drawPjNames);
      row.appendChild(f);
      box.appendChild(row);
    });
    setText($('nxpjnameshead'), p.name + ': inputs');
    T.said.pjn = null;
    pgShow('nxpjnames', 'nxpjnamescancel');
  }
  function pjNamesClose() { var n = T.pjN; if (!n) return; T.pjN = null; pgHide('nxpjnames', n.from); }
  function pjNamesChanged() {
    var n = T.pjN, p = n && pjOf(n.id);
    if (!p) return [];
    return p.inputs.filter(function (i) { var f = $('nxpjin-' + i.code); return f && f.value.trim() !== (i.label || ''); })
      .map(function (i) { return { input: i.code, label: $('nxpjin-' + i.code).value.trim() }; });
  }
  function drawPjNames() {
    if (!T.pjN) return;
    $('nxpjnamessave').disabled = !!T.busy.pjnames || !pjNamesChanged().length;
    setLine('nxpjnamesmsg', T.said.pjn || null);
  }
  $('nxpjnamescancel').addEventListener('click', pjNamesClose);
  pgSheet('nxpjnames', pjNamesClose);
  $('nxpjnamessave').addEventListener('click', function () {
    var n = T.pjN, todo = pjNamesChanged();
    if (!n || !todo.length || T.busy.pjnames) return;
    T.busy.pjnames = true;
    drawSetup();
    (function next() {
      var x = todo.shift();
      if (!x) { delete T.busy.pjnames; pjNamesClose(); setSaid('pj', ['Names saved.']); say('Names saved.'); setLoad(true); drawSetup(); return; }
      api('POST', '/api/projectors', { label: { id: n.id, input: x.input, label: x.label } }, SET_POST_MS).then(function (r) {
        if (!r.ok) { delete T.busy.pjnames; setSaid('pjn', [sentence(r.data.error || 'could not save the name') + '.', true]); return; }
        T.pj = r.data;
        next();
      });
    })();
  });

  // ---- Presets ----
  //   GET and POST /api/room (a preset is the node's "scene": what it does to each projector group and to the node;
  //   the groups), the clips (GET /api/media), the pads, the streams (GET /api/streams, with that feature on).
  T.psF = null; T.gpF = null; T.streams = null; T.roomWhy = '';
  var PS_POWER = [['leave', 'Leave'], ['on', 'Switch on'], ['off', 'Switch off']];
  var PS_PICTURE = [['leave', 'Leave'], ['mute', 'Blank'], ['unmute', 'Show']];
  var PS_SOUND = [['leave', 'Leave'], ['mute', 'Mute'], ['unmute', 'On']];
  function psTargets() { var r = T.room || {}; return (r.groups || []).concat(r.all ? [r.all] : []); }
  function psTitle(g) { return g.id === 'all' ? 'All projectors' : g.name; }
  function psBoxes() {
    var k = [['leave', 'Nothing'], ['file', 'Play a clip'], ['pad', 'Play a pad']];
    if (modOn('inputs-srt')) k.push(['stream', 'Play a stream']);
    if (modOn('shaders')) k.push(['vibes', 'Start Vibes'], ['vibes_stop', 'Stop Vibes']);
    return k.concat([['stop', 'Stop'], ['blackout', 'Blackout']]);
  }
  function psLine(s) {
    var b = s.box || {}, groups = (T.room && T.room.groups) || [], parts = [];
    (s.groups || []).forEach(function (r) {
      var g = r.group === 'all' ? 'All' : ((groups.filter(function (x) { return x.id === r.group; })[0] || {}).name || 'a removed group');
      parts.push(g + (r.power === 'on' ? ' on' : r.power === 'off' ? ' off' : ''));
    });
    var box = (psBoxes().filter(function (x) { return x[0] === b.action; })[0] || [0, ''])[1];
    if (b.action && b.action !== 'leave') parts.push(box + (b.action === 'file' && b.file ? ' ' + base(b.file) : ''));
    return (parts.join(', ') || 'Does nothing yet') + (s.no_guests === true ? ' · not for guests' : '');
  }
  function psWhy() { return T.room && T.room.enabled === false ? 'Presets are off on this node.' : ''; }
  function psNameMax() { var l = T.room && T.room.limits; return l && l.name > 0 ? l.name : 32; }      // (room.NAME_MAX, as the node says it)
  function drawPsPage() {
    var r = T.room, ok = !!r, why = psWhy();
    [['nxpsadd', 'New preset'], ['nxgpadd', 'New group']].forEach(function (x) { var b = $(x[0]); naMark(b, why); b.disabled = !ok && !why; });
    var sc = ok ? r.scenes || [] : [], gs = ok ? r.groups || [] : [];
    setLine('nxpsmsg', T.said.ps || (!ok ? [T.roomWhy || 'Reading the presets...', !!T.roomWhy] : why ? [why, true] : [plural(sc.length, 'preset') + ', ' + plural(gs.length, 'group') + '.']));
    var busy = !!T.busy.psremove || !!T.busy.gpremove;
    var rows = sc.map(function (s, i) {
      return btnRow({ key: 'ps-' + s.id, name: s.name, line: psLine(s), btns: [
        { t: 'Edit', id: 'nxpsedit-' + i, label: 'Edit ' + s.name, na: why, press: function () { if (pgNa('ps', psWhy(), psWhy)) return; psFormOpen(s, 'nxpsedit-' + i); } },
        { t: 'Remove', id: 'nxpsremove-' + i, label: 'Remove ' + s.name, cls: 'nx-danger', na: why, off: busy, press: function () {
          if (pgNa('ps', psWhy(), psWhy)) return;
          setAsk({ key: 'ps-' + s.id, what: 'Remove the preset ' + s.name + '?', why: 'A schedule entry or a controller that starts it does nothing.', yes: 'Remove', keep: 'Keep',
            no: s.name + ' is kept.', from: 'nxpsremove-' + i, line: 'ps' }, function () {
            setSend('psremove', '/api/room', { remove_scene: s.id }, 'ps', function (d) { T.room = d; return [s.name + ' is removed.']; });
          });
        } }] });
    });
    if (!rows.length) rows.push(actRow({ key: 'ps-none', name: ok ? 'No presets yet' : 'Reading...', line: ok && !gs.length ? 'Make a group of projectors first, or a preset for the node.' : '' }));
    fillIn($('nxpslist'), rows);
    var projs = ok ? r.projectors || [] : [];
    var grows = gs.map(function (g, i) {
      var names = projs.filter(function (p) { return g.projectors.indexOf(p.id) >= 0; }).map(function (p) { return p.name; });
      return btnRow({ key: 'gp-' + g.id, name: g.name, line: names.join(', ') || 'No projectors left', btns: [
        { t: 'Edit', id: 'nxgpedit-' + i, label: 'Edit ' + g.name, na: why, press: function () { if (pgNa('ps', psWhy(), psWhy)) return; gpFormOpen(g, 'nxgpedit-' + i); } },
        { t: 'Remove', id: 'nxgpremove-' + i, label: 'Remove ' + g.name, cls: 'nx-danger', na: why, off: busy, press: function () {
          if (pgNa('ps', psWhy(), psWhy)) return;
          setAsk({ key: 'gp-' + g.id, what: 'Remove the group ' + g.name + '?', why: 'Presets that use it lose that part. The projectors stay.', yes: 'Remove', keep: 'Keep',
            no: g.name + ' is kept.', from: 'nxgpremove-' + i, line: 'ps' }, function () {
            setSend('gpremove', '/api/room', { remove_group: g.id }, 'ps', function (d) { T.room = d; return [g.name + ' is removed.']; });
          });
        } }] });
    });
    if (!grows.length) grows.push(actRow({ key: 'gp-none', name: ok ? 'No groups yet' : 'Reading...', line: ok && !projs.length ? 'Add a projector first.' : '"All projectors" is always there.' }));
    fillIn($('nxgplist'), grows);
    drawPsForm();
    drawGpForm();
  }
  $('nxpsadd').addEventListener('click', function () { if (pgNa('ps', psWhy(), psWhy)) return; psFormOpen(null, 'nxpsadd'); });
  $('nxgpadd').addEventListener('click', function () { if (pgNa('ps', psWhy(), psWhy)) return; gpFormOpen(null, 'nxgpadd'); });

  // a preset: what each group gets, then what the node does
  function psFormOpen(s, from) {
    if (!T.room) return;
    if (T.ask) setAskBack('');
    var rows = {}, b = (s && s.box) || {};
    psTargets().forEach(function (g) { rows[g.id] = { power: 'leave', input: '', picture: 'leave', sound: 'leave' }; });
    ((s && s.groups) || []).forEach(function (r) { rows[r.group] = { power: r.power || 'leave', input: r.input || '', picture: r.picture || 'leave', sound: r.sound || 'leave' }; });
    T.psF = { id: s ? s.id : '', from: from, noGuests: !!(s && s.no_guests === true), rows: rows,
      box: { action: b.action || 'leave', file: b.file || '', loop: b.loop !== false, pad: Array.isArray(b.pad) ? b.pad.join(',') : '', stream: b.stream || '' } };
    $('nxpsname').value = s ? s.name : '';
    T.said.psf = null;
    if (!T.media) setRead('media', '/api/media', function (r) { T.media = r.ok ? r.data : T.media; });
    if (!P.banks.length) loadPads();
    if (b.action === 'stream') psStreams();
    pgShow('nxpsform', 'nxpscancel');
  }
  function psStreams() { if (T.streams === null) { T.streams = []; setRead('streams', '/api/streams', function (r) { T.streams = r.ok ? r.data.streams || [] : []; }, true); } }
  function psFormClose() { var f = T.psF; if (!f) return; T.psF = null; pgHide('nxpsform', f.from); }
  function drawPsForm() {
    var f = T.psF;
    if (!f) return;
    setText($('nxpsformhead'), f.id ? 'Edit the preset' : 'New preset');
    $('nxpsname').maxLength = psNameMax();
    $('nxpssave').disabled = !!T.busy.pssave;
    setLine('nxpsformmsg', T.said.psf || null);
    Array.prototype.forEach.call($('nxpsguests').querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', (b.getAttribute('data-v') === 'true') === f.noGuests ? 'true' : 'false'); });
    // one block a target: its power, then (unless it switches off) its source, picture and sound directly under it;
    // drawn in place, so a read of the groups changes only what they show here (their names and inputs)
    var parts = [];
    psTargets().forEach(function (g) {
      var r = f.rows[g.id] || (f.rows[g.id] = { power: 'leave', input: '', picture: 'leave', sound: 'leave' }), title = psTitle(g), n = g.id;
      parts.push(el('h3', 'nx-cap', title));
      var pl = el('label', 'nx-sl nx-field', null, { for: 'nxps-' + n + '-power' });
      pl.appendChild(el('span', null, 'Power'));
      pl.appendChild(selOf('nxps-' + n + '-power', 'Power of ' + title, PS_POWER, r.power, function (v) {
        r.power = v;
        if (v === 'off') { r.input = ''; r.picture = 'leave'; r.sound = 'leave'; }      // (switched off: the rest has no meaning, and goes)
        drawSetup();
      }));
      parts.push(pl);
      var opts = el('div', 'nx-opts');
      opts.hidden = r.power === 'off';
      var srcs = [['', 'Leave']].concat((g.inputs || []).map(function (i) { return [i.input, i.label || i.name]; }));
      [['input', 'Source', withValue(srcs, r.input, 'Input ' + r.input)], ['picture', 'Picture', PS_PICTURE], ['sound', 'Sound', PS_SOUND]].forEach(function (x) {
        var l = el('label', 'nx-sl nx-field', null, { for: 'nxps-' + n + '-' + x[0] });
        l.appendChild(el('span', null, x[1]));
        l.appendChild(selOf('nxps-' + n + '-' + x[0], x[1] + ' of ' + title, x[2], r[x[0]], function (v) { r[x[0]] = v; drawSetup(); }, r.power === 'off'));
        opts.appendChild(l);
      });
      parts.push(opts);
    });
    fillIn($('nxpsgroups'), parts);
    // the node: what it does, then what that needs directly under it
    var b = f.box;
    options($('nxpsbox'), withValue(psBoxes(), b.action, b.action), b.action);
    $('nxpsfilerow').hidden = $('nxpslooprow').hidden = b.action !== 'file';
    $('nxpspadrow').hidden = b.action !== 'pad';
    $('nxpsstreamrow').hidden = b.action !== 'stream';
    optsFit($('nxpsboxopts'));
    var clips = stClips().map(function (n) { return [n, base(n)]; });
    if (b.action === 'file' && !b.file && clips.length) b.file = clips[0][0];
    options($('nxpsfile'), b.file ? withValue(clips, b.file, base(b.file)) : clips.length ? clips : [['', 'No clips yet']], b.file);
    $('nxpsloop').value = b.loop ? 'true' : 'false';
    var pads = [];
    P.banks.forEach(function (bk, bi) { (bk.pads || []).forEach(function (pad, i) { if (pad && !padEmpty(pad)) pads.push([bi + ',' + i, padId(bi, i) + ' · ' + padName(pad)]); }); });
    if (b.action === 'pad' && !b.pad && pads.length) b.pad = pads[0][0];
    options($('nxpspad'), b.pad ? withValue(pads, b.pad, b.pad.split(',').length === 2 ? padId(+b.pad.split(',')[0], +b.pad.split(',')[1]) : b.pad) : pads.length ? pads : [['', 'No pads yet']], b.pad);
    var streams = (T.streams || []).map(function (x) { return [x.id, x.name]; });
    if (b.action === 'stream' && !b.stream && streams.length) b.stream = streams[0][0];
    options($('nxpsstream'), b.stream ? withValue(streams, b.stream, b.stream) : streams.length ? streams : [['', T.streams === null || T.read.streams ? 'No streams saved' : 'Reading...']], b.stream);
  }
  $('nxpscancel').addEventListener('click', psFormClose);
  pgSheet('nxpsform', psFormClose);
  $('nxpsguests').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-v]') : null;
    if (b && T.psF) { T.psF.noGuests = b.getAttribute('data-v') === 'true'; drawSetup(); }
  });
  $('nxpsbox').addEventListener('change', function () { if (!T.psF) return; T.psF.box.action = $('nxpsbox').value; if (T.psF.box.action === 'stream') psStreams(); drawSetup(); });
  $('nxpsfile').addEventListener('change', function () { if (T.psF) T.psF.box.file = $('nxpsfile').value; });
  $('nxpsloop').addEventListener('change', function () { if (T.psF) T.psF.box.loop = $('nxpsloop').value === 'true'; });
  $('nxpspad').addEventListener('change', function () { if (T.psF) T.psF.box.pad = $('nxpspad').value; });
  $('nxpsstream').addEventListener('change', function () { if (T.psF) T.psF.box.stream = $('nxpsstream').value; });
  $('nxpssave').addEventListener('click', function () {
    var f = T.psF;
    if (!f) return;
    var b = f.box, out = { name: $('nxpsname').value.trim(), groups: [], box: { action: b.action } };
    if (f.id) out.id = f.id;
    if (f.noGuests) out.no_guests = true;
    psTargets().forEach(function (g) {
      var r = f.rows[g.id];
      if (!r || (r.power === 'leave' && !r.input && r.picture === 'leave' && r.sound === 'leave')) return;
      out.groups.push({ group: g.id, power: r.power, input: r.input, picture: r.picture, sound: r.sound });
    });
    if (!out.name) return setSaid('psf', ['Type a name for the preset.', true]);
    if (b.action === 'file') { if (!b.file) return setSaid('psf', ['Choose a clip.', true]); out.box.file = b.file; out.box.loop = b.loop; }
    if (b.action === 'pad') { if (!b.pad) return setSaid('psf', ['Choose a pad.', true]); out.box.pad = b.pad.split(',').map(Number); }
    if (b.action === 'stream') { if (!b.stream) return setSaid('psf', ['Choose a stream.', true]); out.box.stream = b.stream; }
    setSend('pssave', '/api/room', { scene: out }, 'psf', function (d) { T.room = d; psFormClose(); setSaid('ps', [out.name + ' is saved.']); return null; });
  });

  // a group: its name and which projectors are in it
  function gpFormOpen(g, from) {
    if (!T.room) return;
    if (T.ask) setAskBack('');
    T.gpF = { id: g ? g.id : '', from: from, members: g ? g.projectors.slice() : [] };
    $('nxgpname').value = g ? g.name : '';
    T.said.gpf = null;
    pgShow('nxgpform', 'nxgpcancel');
  }
  function gpFormClose() { var f = T.gpF; if (!f) return; T.gpF = null; pgHide('nxgpform', f.from); }
  function drawGpForm() {
    var f = T.gpF;
    if (!f) return;
    setText($('nxgpformhead'), f.id ? 'Edit the group' : 'New group');
    $('nxgpname').maxLength = psNameMax();
    $('nxgpsave').disabled = !!T.busy.gpsave;
    setLine('nxgpformmsg', T.said.gpf || null);
    var projs = (T.room && T.room.projectors) || [];
    var rows = projs.map(function (p, i) {
      var on = f.members.indexOf(p.id) >= 0;
      return btnRow({ key: 'gpm-' + p.id, name: p.name, line: on ? 'In this group' : '', ctl: segOf('nxgpm-' + i, p.name + ' in this group', [['out', 'Out'], ['in', 'In']], on ? 'in' : 'out', function (v) {
        var at = f.members.indexOf(p.id);
        if (v === 'in' && at < 0) f.members.push(p.id);
        if (v === 'out' && at >= 0) f.members.splice(at, 1);
        drawSetup();
      }) });
    });
    if (!rows.length) rows.push(actRow({ key: 'gpm-none', name: 'No projectors yet', line: 'Add one on Projectors first.' }));
    fillIn($('nxgpmembers'), rows);
  }
  $('nxgpcancel').addEventListener('click', gpFormClose);
  pgSheet('nxgpform', gpFormClose);
  $('nxgpsave').addEventListener('click', function () {
    var f = T.gpF;
    if (!f) return;
    var known = ((T.room && T.room.projectors) || []).map(function (p) { return p.id; });
    var g = { name: $('nxgpname').value.trim(), projectors: f.members.filter(function (p) { return known.indexOf(p) >= 0; }) };
    if (f.id) g.id = f.id;
    if (!g.name) return setSaid('gpf', ['Type a name for the group.', true]);
    if (!g.projectors.length) return setSaid('gpf', ['Choose at least one projector.', true]);
    setSend('gpsave', '/api/room', { group: g }, 'gpf', function (d) { T.room = d; gpFormClose(); setSaid('ps', [g.name + ' is saved.']); return null; });
  });

  // ---- Users and access ----
  //   GET /api/access (the codes, the room screen, and for the Owner the code from a controller), POST
  //   /api/access/code, /cancel, /screen, /controller; GET /api/devices, POST /api/devices/invite, /revoke; POST
  //   /api/pin/show, /rotate, /unlock (the Owner's); POST /api/guests (the lock on guest controls). An Operator makes and
  //   ends the guest code only (auth.PRESENTER_JOIN_MINUTES), and sees the guests and operators. None of it through
  //   remote support (support.REMOTE_DENY). Every code keeps its slot, shown or not, so nothing moves.
  var PIN_SHOW_MS = 12000;                  // the PIN stays on this screen this long after Show, as in the classic panel (D77)
  var AC_SHOW = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour']];
  T.acc = null; T.devs = null; T.link = null; T.pin = null; T.acForm = { pin: false, view: true, live: false, seconds: 300 };
  function acRoles() { return isOwner() ? ['view', 'live'] : ['view']; }
  function acName(r) { return r === 'view' ? 'Guest' : r === 'live' ? 'Operator' : 'Owner'; }
  function acOwnerWhy() { return isOwner() ? '' : 'The owner does this.'; }
  function acSend(key, path, body, said, then) {
    setSend(key, path, body, 'ac', function (d) { if (d && d.codes) T.acc = d; if (then) then(d); return said ? [said] : null; });
  }
  function drawAccess() {
    var d = T.acc, ok = !!(d && !d.why), owner = isOwner();
    setLine('nxacmsg', T.said.ac || (!d ? ['Reading...'] : d.why ? [d.why, true] : null));
    var codes = ok ? d.codes || [] : [], mins = +$('nxacmins').value || 60;
    // the two ways to make a code, at the top
    var top;
    if (T.ask && T.ask.q.key === 'ac-new') top = askRow(T.ask.q);
    else {
      top = el('div', 'nx-pair nx-allrow');
      [['view', 'Guest code', 'nxacnewview'], ['live', 'Operator code', 'nxacnewlive']].forEach(function (x) {
        var b = el('button', 'nx-btn' + (x[0] === 'view' ? ' nx-pri' : ''), x[1], { type: 'button', id: x[2] });
        var why = x[0] === 'live' ? (owner ? '' : 'The owner makes operator codes.') : '';
        if (why) naMark(b, why);
        b.disabled = !ok || !!T.busy.acnew;
        if (why) b.disabled = false;
        hand(b, 'click', function () {
          if (pgNa('ac', why, function () { return why; })) return;
          var had = codes.filter(function (c) { return c.role === x[0]; })[0];
          var make = function (replace) { acSend('acnew', '/api/access/code', { role: x[0], minutes: mins, replace: replace }, acName(x[0]) + ' code made.'); };
          if (!had) return make(false);
          setAsk({ key: 'ac-new', what: 'Make a new ' + acName(x[0]).toLowerCase() + ' code?', why: (had.by === 'owner' && !owner ? 'The owner made the active one. ' : '') + 'The active one stops working.',
            yes: 'New code', keep: 'Keep it', no: 'The active code stays.', from: x[2], line: 'ac' }, function () { make(true); });
        });
        top.appendChild(b);
      });
    }
    fillIn($('nxactop'), [top]);
    // a slot for each code this device may handle
    var slots = acRoles().map(function (role) {
      var c = codes.filter(function (x) { return x.role === role; })[0], key = 'ac-code-' + role;
      if (T.ask && T.ask.q.key === key) { var q = askRow(T.ask.q); q.classList.add('nx-code'); return q; }   // (the question keeps the slot's room)
      var row = el('div', 'nx-row nx-act nx-code', null, { 'data-key': key, 'data-role': role });
      var n = el('span', 'nx-n');
      n.appendChild(el('b', null, acName(role) + ' code'));
      n.appendChild(el('i', c ? 'nx-codev' : null, c ? String(c.code) : 'None active'));
      n.appendChild(el('i', null, c ? mmss(c.seconds_left) + ' left · ' + plural(c.uses_left, 'use') + ' left' + (c.by === 'owner' && !owner ? ' · by the owner' : '') : ' '));
      row.appendChild(n);
      var img = el('img', 'nx-qr', null, { alt: c ? 'QR code for the ' + acName(role).toLowerCase() + ' code' : '', id: 'nxacqr-' + role });
      // (the picture is asked for again only when the code changed; the code itself is never put in an address)
      if (c && T.qrCode[role] !== c.code) T.qrAt[role] = Date.now();
      T.qrCode[role] = c ? c.code : null;
      if (c) img.src = '/api/qr.svg?for=' + role + '&t=' + T.qrAt[role];
      img.classList.toggle('nx-off', !c);
      row.appendChild(img);
      var end = el('button', 'nx-btn nx-danger', 'End', { type: 'button', id: 'nxacend-' + role, 'aria-label': 'End the ' + acName(role).toLowerCase() + ' code' });
      end.disabled = !c || !!T.busy.acend;
      hand(end, 'click', function () {
        setAsk({ key: key, what: 'End the ' + acName(role).toLowerCase() + ' code?', why: 'Nobody else can join with it. People who joined stay.', yes: 'End', keep: 'Keep',
          no: 'The code still works.', from: 'nxacend-' + role, line: 'ac' }, function () { acSend('acend', '/api/access/cancel', { role: role }, 'The code is ended.'); });
      });
      row.appendChild(end);
      return row;
    });
    fillIn($('nxaccodes'), slots);
    drawAcScreen(d, ok, owner, codes, mins);
    drawAcDevices();
    drawAcLink(owner);
    drawAcPin(owner);
    drawAcGuests();
    drawAcAsk(d, ok, owner);
    drawAcCtl(d, ok, owner);
  }
  // Ask to join (D176): the Owner's switch, off unless switched on; the node refuses a request while it is off. On,
  // pressed while on, ends an Owner's 15 min and the node's hold after requests nobody let in
  function drawAcAsk(d, ok, owner) {
    var a = ok && d.ask ? d.ask : null, why = acOwnerWhy(), busy = !!T.busy.acask;
    var line = a ? (a.enabled ? (a.paused > 0 ? 'Requests stopped for ' + Math.ceil(a.paused / 60) + ' min'
      : a.held > 0 ? 'Held for ' + Math.ceil(a.held / 60) + ' min after 3 requests nobody let in' : 'A device with no code asks; an Owner lets it in')
      : 'Off: only a code pairs a device') : owner ? '' : 'The owner sets this';
    fillIn($('nxacjoin'), [btnRow({ key: 'ac-ask', name: 'Ask to join', line: line, ctl: segOf('nxacaskseg', 'Ask to join', [['false', 'Off'], ['true', 'On']], a ? String(!!a.enabled) : '', function (v) {
      var stopped = v === 'true' && (a && (a.paused > 0 || a.held > 0));
      if (pgNa('ac', acOwnerWhy(), acOwnerWhy) || !a || (String(!!a.enabled) === v && !stopped) || busy) return;
      setSend('acask', '/api/access/asks/switch', { on: v === 'true' }, 'ac', function (x) {
        if (x && x.codes) T.acc = x;
        return [v === 'true' ? 'Devices can ask to join.' : 'Devices cannot ask to join. Only a code pairs a device.'];
      });
    }, why) })]);
  }
  T.qrAt = {}; T.qrCode = {};
  $('nxacmins').addEventListener('change', drawSetup);
  function drawAcScreen(d, ok, owner, codes, mins) {
    // (the four rows stand from the first draw, before the node is read and on a node with no such display, greyed
    // then: the room is the same whatever the read says, so nothing under it moves when it comes)
    var rows = [], f = T.acForm, scr = ok ? d.screen || {} : {}, avail = !!(ok && d.screen_available);
    {
      var shown = (scr.items || []).filter(function (i) { return i !== 'address'; }).map(function (i) { return i === 'pin' ? 'the PIN' : 'the ' + acName(i).toLowerCase() + ' code'; });
      rows.push(actRow({ key: 'ac-scr-now', name: 'Now', line: !ok ? 'Reading...' : !avail ? 'This node has no room screen display.'
        : scr.showing ? (shown.join(', ') || 'the address') + ' · hides in ' + mmss(scr.seconds_left)
        : scr.other ? 'The owner has something else on it.' : 'Nothing on it' }));
      var items = owner ? [['pin', 'PIN'], ['view', 'Guest'], ['live', 'Operator']] : [['view', 'Guest']];
      var seg = el('div', 'nx-seg', null, { id: 'nxacitems', role: 'group', 'aria-label': 'What to show' });
      items.forEach(function (it) {
        var b = el('button', null, it[1], { type: 'button', 'data-v': it[0], 'aria-pressed': f[it[0]] ? 'true' : 'false' });
        b.disabled = !owner || !avail;
        hand(b, 'click', function () { f[it[0]] = !f[it[0]]; drawSetup(); });
        seg.appendChild(b);
      });
      rows.push(btnRow({ key: 'ac-scr-what', name: 'Show', line: owner ? '' : 'The guest code', ctl: seg }));
      rows.push(btnRow({ key: 'ac-scr-secs', name: 'For', ctl: selOf('nxacsecs', 'Show it for', AC_SHOW.map(function (x) { return [String(x[0]), x[1]]; }), String(f.seconds), function (v) { f.seconds = +v; }, !avail) }));
      var canShow = avail && (owner || !scr.other), busy = !!T.busy.acscreen;
      rows.push(btnRow({ key: 'ac-scr-go', name: 'On the room screen', line: canShow || !avail ? '' : 'When the owner\'s is gone', btns: [
        { t: 'Take it off', id: 'nxacoff', off: !scr.showing || busy, press: function () { acSend('acscreen', '/api/access/screen', { show: false }, 'Taken off the room screen.'); } },
        { t: scr.showing ? 'Show again' : 'Show', id: 'nxacshow', cls: 'nx-pri', off: !canShow || busy, busy: busy, press: function () {
          var list = owner ? ['pin', 'view', 'live'].filter(function (i) { return f[i]; }) : ['view'];
          if (!list.length) return setSaid('ac', ['Choose what to show.', true]);
          var show = function () { acSend('acscreen', '/api/access/screen', { show: true, items: list, seconds: f.seconds }, 'On the room screen.'); };
          if (owner && f.pin) {
            return setAsk({ key: 'ac-scr-go', what: 'Show the PIN on the room screen?', why: 'Anyone who sees it can pair as an owner.', yes: 'Show the PIN', keep: 'Do not',
              no: 'Nothing was shown.', from: 'nxacshow', line: 'ac' }, show);
          }
          if (owner || codes.some(function (c) { return c.role === 'view'; })) return show();
          // no guest code yet: one for the time chosen above, then shown (409: someone made one meanwhile)
          T.busy.acscreen = true;
          api('POST', '/api/access/code', { role: 'view', minutes: mins, replace: false }, SET_POST_MS).then(function (r) {
            delete T.busy.acscreen;
            if (!r.ok && r.status !== 409) { setSaid('ac', [sentence(r.data.error || 'Something went wrong') + '.', true]); return; }
            show();
          });
        } }] }));
    }
    fillIn($('nxacscreen'), rows);
  }
  function acVia(v) { return v === 'recovery' ? ' · came in with a recovery code' : v === 'stick' ? ' · came in with a recovery stick' : ''; }
  function drawAcDevices() {
    var list = T.devs && !T.devs.why ? T.devs.devices || [] : null, me = S.device || {};
    var rows = (list || []).map(function (x, i) {
      var mine = x.id === me.id;
      return btnRow({ key: 'ac-dev-' + x.id, name: String(x.name), line: acName(x.role) + acVia(x.via) + (mine ? ' · this device' : ''), btns: mine ? [] : [
        { t: 'Remove', id: 'nxacdev-' + i, label: 'Remove ' + x.name, cls: 'nx-danger', off: !!T.busy.acrevoke, press: function () {
          setAsk({ key: 'ac-dev-' + x.id, what: 'Remove ' + x.name + '?', why: 'It needs a code, a link or the PIN to get back in.', yes: 'Remove', keep: 'Keep',
            no: x.name + ' stays paired.', from: 'nxacdev-' + i, line: 'ac' }, function () {
            setSend('acrevoke', '/api/devices/revoke', { id: x.id }, 'ac', function () { T.at.devs = 0; return [x.name + ' is removed.']; });
          });
        } }] });
    });
    if (!rows.length) rows.push(actRow({ key: 'ac-dev-none', name: list ? 'None' : T.devs && T.devs.why ? T.devs.why : 'Reading...' }));
    fillIn($('nxacdevices'), rows);
  }
  function drawAcLink(owner) {
    var rows = [], L2 = T.link, roles = owner ? [['view', 'Guest'], ['live', 'Operator']] : [['view', 'Guest']];
    if (!T.linkRole || (!owner && T.linkRole !== 'view')) T.linkRole = 'view';
    rows.push(btnRow({ key: 'ac-link', name: 'For', ctl: selOf('nxaclinkrole', 'The link is for', roles, T.linkRole, function (v) { T.linkRole = v; }), btns: [
      { t: 'Create link', id: 'nxaclinkmake', off: !!T.busy.aclink, busy: !!T.busy.aclink, press: function () {
        var role = T.linkRole;
        setAsk({ key: 'ac-link', what: 'Create a link for ' + (role === 'live' ? 'an operator' : 'a guest') + '?', why: 'It works until its device is removed above.', yes: 'Create', keep: 'Not now',
          no: 'No link was made.', from: 'nxaclinkmake', line: 'ac' }, function () {
          setSend('aclink', '/api/devices/invite', { name: role === 'view' ? 'Guest link' : 'Operator link', role: role, origin: location.origin }, 'ac', function (d) {
            T.link = { url: location.origin + '/#token=' + d.token, qr: d.qr_svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(d.qr_svg) : '' };
            T.at.devs = 0;
            return ['Link made. It is shown until you leave this page.'];
          });
        });
      } }] }));
    // the link as made, until the page is left: its room is kept
    var out = el('div', 'nx-row nx-act nx-code', null, { id: 'nxaclinkout' });
    var n = el('span', 'nx-n');
    n.appendChild(el('b', null, L2 ? 'The link' : 'No link made'));
    n.appendChild(el('i', 'nx-m', L2 ? L2.url : ' ', { id: 'nxaclinkurl', title: L2 ? L2.url : '' }));
    out.appendChild(n);
    var img = el('img', 'nx-qr' + (L2 && L2.qr ? '' : ' nx-off'), null, { alt: L2 ? 'QR code for the link' : '', id: 'nxaclinkqr' });
    if (L2 && L2.qr) img.src = L2.qr;
    out.appendChild(img);
    var copy = el('button', 'nx-btn', 'Copy', { type: 'button', id: 'nxaclinkcopy' });
    copy.disabled = !L2;
    hand(copy, 'click', function () { if (T.link) acCopy(T.link.url, 'The link is copied.'); });
    out.appendChild(copy);
    rows.push(out);
    fillIn($('nxaclink'), rows);
  }
  function acCopy(text, said) {
    var done = function () { setSaid('ac', [said]); say(said); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { setSaid('ac', ['Select it and copy it.', true]); });
    else setSaid('ac', ['Select it and copy it.', true]);
  }
  // the PIN: never on this screen until Show, and gone again after PIN_SHOW_MS and with the page
  function acPinShow(pin) {
    clearTimeout(T.pinTimer);
    T.pin = pin;
    T.pinTimer = setTimeout(function () { T.pin = null; drawSetup(); }, PIN_SHOW_MS);
  }
  function acPinHide() { clearTimeout(T.pinTimer); T.pin = null; }
  function acWithPin(then) {
    if (T.busy.acpin) return;
    T.busy.acpin = true;
    drawSetup();
    api('POST', '/api/pin/show', {}, SET_POST_MS).then(function (r) {
      delete T.busy.acpin;
      if (!r.ok) setSaid('ac', [sentence(r.data.error || 'the PIN could not be read') + '.', true]);
      else if (!r.data.known) { acPinHide(); setSaid('ac', ['Not known since the node started: New PIN makes one.', true]); }
      else then(String(r.data.pin));
      drawSetup();
    });
  }
  function drawAcPin(owner) {
    var why = acOwnerWhy(), rows = [], busy = !!T.busy.acpin || !!T.busy.acrotate;
    rows.push(btnRow({ key: 'ac-pin', name: 'PIN', line: T.pin ? T.pin : owner ? 'Hidden' : 'The owner\'s', lineCls: T.pin ? 'nx-m nx-pinv' : '', btns: [
      { t: 'Show', id: 'nxacpinshow', na: why, off: busy, press: function () {
        if (pgNa('ac', acOwnerWhy(), acOwnerWhy)) return;
        acWithPin(function (pin) { acPinShow(pin); setSaid('ac', ['The PIN is on this screen for ' + PIN_SHOW_MS / 1000 + ' seconds.']); });
      } },
      { t: 'Copy', id: 'nxacpincopy', na: why, off: busy, press: function () {
        if (pgNa('ac', acOwnerWhy(), acOwnerWhy)) return;
        acWithPin(function (pin) { acCopy(pin, 'The PIN is copied.'); });
      } }] }));
    rows.push(btnRow({ key: 'ac-rotate', name: 'New PIN', line: 'Paired devices stay paired', btns: [
      { t: 'New PIN', id: 'nxacrotate', cls: 'nx-danger', na: why, off: busy, busy: !!T.busy.acrotate, press: function () {
        if (pgNa('ac', acOwnerWhy(), acOwnerWhy)) return;
        setAsk({ key: 'ac-rotate', what: 'Make a new PIN?', why: 'The old PIN stops working. Paired devices stay paired.', yes: 'New PIN', keep: 'Keep the old',
          no: 'The PIN is unchanged.', from: 'nxacrotate', line: 'ac' }, function () {
          setSend('acrotate', '/api/pin/rotate', {}, 'ac', function (d) { acPinShow(String(d.pin)); return ['The PIN is changed. The new one is on this screen for ' + PIN_SHOW_MS / 1000 + ' seconds.']; });
        });
      } }] }));
    rows.push(btnRow({ key: 'ac-unlock', name: 'Joining blocked?', line: 'After too many wrong tries', btns: [
      { t: 'Unblock', id: 'nxacunlock', na: why, off: !!T.busy.acunlock, press: function () {
        if (pgNa('ac', acOwnerWhy(), acOwnerWhy)) return;
        setSend('acunlock', '/api/pin/unlock', {}, 'ac', function () { return ['Joining is open again. The PIN is unchanged.']; });
      } }] }));
    fillIn($('nxacpin'), rows);
  }
  function drawAcGuests() {
    var locked = guestsLocked(), busy = !!T.busy.acguests;
    var seg = segOf('nxacguestseg', 'Guest controls', [['open', 'Open'], ['locked', 'Locked']], locked ? 'locked' : 'open', function (v) {
      if ((v === 'locked') === guestsLocked() || T.busy.acguests) return;
      setSend('acguests', '/api/guests', { locked: v === 'locked' }, 'ac', function (d) {
        if (S.status && d.guest_controls) S.status.guest_controls = d.guest_controls;
        return [d.guest_controls && d.guest_controls.locked ? 'Guest controls are locked.' : 'Guest controls are open.'];
      });
    });
    var row = btnRow({ key: 'ac-guests', name: 'Guests', line: locked ? 'Watch only' : 'Presets, pads, projectors', ctl: seg });
    fillIn($('nxacguests'), [row]);
  }
  var CTL_HOW = { used: 'used', expired: 'ran out unused', 'pressed again': 'hidden at the controller', cancelled: 'ended here',
    replaced: 'replaced by a newer one', 'switched off': 'ended when switched off', 'not shown': 'the display could not show it' };
  function drawAcCtl(d, ok, owner) {
    var rows = [], c = ok && d.controller ? d.controller : null, why = acOwnerWhy(), busy = !!T.busy.acctl;
    var send = function (change, said) { setSend('acctl', '/api/access/controller', change, 'ac', function (x) { if (x && x.codes) T.acc = x; return [said]; }); };
    rows.push(btnRow({ key: 'ac-ctl-on', name: 'A hold shows a code', line: c ? '' : owner ? '' : 'The owner sets this', ctl: segOf('nxacctlon', 'A controller may show a code', [['false', 'Off'], ['true', 'On']], c ? String(!!c.enabled) : '', function (v) {
      if (pgNa('ac', acOwnerWhy(), acOwnerWhy) || !c || String(!!c.enabled) === v || busy) return;
      send({ enabled: v === 'true' }, v === 'true' ? 'A controller can show a code.' : 'A controller shows no code.');
    }, why) }));
    rows.push(btnRow({ key: 'ac-ctl-owner', name: 'Owner codes too', ctl: segOf('nxacctlowner', 'An owner code from a controller', [['false', 'Off'], ['true', 'On']], c ? String(!!c.owner) : '', function (v) {
      if (pgNa('ac', acOwnerWhy(), acOwnerWhy) || !c || String(!!c.owner) === v || busy) return;
      if (v === 'false') return send({ owner: false }, 'A controller shows no owner code.');
      setAsk({ key: 'ac-ctl-owner', what: 'Let a controller show an owner code?', why: 'Anyone at the controller could pair as an owner.', yes: 'Allow', keep: 'Keep off',
        no: 'A controller still shows no owner code.', from: 'nxacctlowner', line: 'ac' }, function () { send({ owner: true }, 'A controller can show an owner code.'); });
    }, why) }));
    rows.push(btnRow({ key: 'ac-ctl-join', name: 'Its code pairs', ctl: segOf('nxacctljoin', 'The code from a controller pairs', [['view', 'Guest'], ['live', 'Operator']], c ? c.join || 'view' : '', function (v) {
      if (pgNa('ac', acOwnerWhy(), acOwnerWhy) || !c || (c.join || 'view') === v || busy) return;
      send({ join: v }, 'Its code pairs ' + (v === 'live' ? 'an operator.' : 'a guest.'));
    }, why) }));
    var st = (c && c.status) || {};
    var line = !c ? '' : st.active ? 'A' + (st.kind === 'owner' ? 'n owner' : ' join') + ' code is on the display · ' + mmss(st.seconds_left) + ' left'
      : st.last ? 'Last: ' + (CTL_HOW[st.last] || String(st.last)) : 'None on the display';
    rows.push(btnRow({ key: 'ac-ctl-end', name: 'On the display', line: line, btns: [{ t: 'End', id: 'nxacctlend', na: why, off: !st.active || busy, press: function () {
      if (pgNa('ac', acOwnerWhy(), acOwnerWhy)) return;
      send({ cancel: true }, 'The code on the display is ended.');
    } }] }));
    fillIn($('nxacctl'), rows);
  }

  // ---- Network ----
  //   GET /api/network, POST /api/network/plan (the commands, nothing changed), /apply (a change the node tries and
  //   takes back by itself unless it is confirmed in time, netcfg.py), /confirm (not through remote support), /revert,
  //   /scan (the Wi-Fi networks in reach). The Owner's. Read every second while a change waits, and only then.
  var NET_MODES = [['dhcp', 'Automatic (DHCP)'], ['static', 'Fixed address'], ['linklocal', 'Link-local (direct cable)'], ['share', 'DHCP server']];
  var NET_WIFI = [['dhcp', 'Join a network'], ['static', 'Join, fixed address'], ['hotspot', 'Own hotspot'], ['off', 'Wi-Fi off']];
  var NET_PREFIX = [8, 16, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
  T.net = null; T.netF = { iface: '', mode: 'dhcp', secs: '', pick: '', sec: 'wpa-psk', hidden: false, band: 'bg', prefix: '24' }; T.netScan = null; T.netNote = ''; T.netPlan = null;
  function netMask(n) { var m = []; for (var i = 0; i < 4; i++) { var b = Math.max(0, Math.min(8, n - i * 8)); m.push(256 - Math.pow(2, 8 - b)); } return m.join('.'); }
  function netIfaces() { return T.net && !T.net.why ? T.net.interfaces || [] : []; }
  function netKind() { var i = netIfaces().filter(function (x) { return x.name === T.netF.iface; })[0]; return i ? i.kind : 'wired'; }
  function netWifiLine(i, w) {
    if (!w) return 'Wi-Fi';
    if (w.hardware === false) return 'blocked (a switch, or no Wi-Fi country set)';
    if (w.radio === false) return 'off';
    var now = w.ports && w.ports[i.name];
    return !now ? 'not connected' : (now.hotspot ? 'own hotspot "' : 'joined "') + now.ssid + '"';
  }
  function netConfirmWhy() { return S.device && S.device.remote ? 'Not through remote support: someone at the studio confirms it.' : ''; }
  function netConfig() {
    var f = T.netF, kind = netKind(), m = f.mode, v = function (id) { return $(id).value.trim(); };
    var c = { iface: f.iface, mode: m, revert_seconds: +(f.secs || (kind === 'wifi' ? 120 : 60)) };
    if (m === 'static' || m === 'share' || m === 'hotspot') { if (v('nxnetaddr')) c.address = v('nxnetaddr'); c.prefix = +(f.prefix || 24); }
    if (m === 'static') { if (v('nxnetgw')) c.gateway = v('nxnetgw'); c.dns = v('nxnetdns').split(/[ ,]+/).filter(Boolean); }
    if (kind === 'wifi' && m !== 'off') {
      c.ssid = netSsid();
      c.security = m === 'hotspot' ? 'wpa-psk' : f.sec;
      if (c.security !== 'open') c.password = $('nxnetpass').value;
      if (m === 'hotspot') c.band = f.band; else c.hidden = !!f.hidden;
    }
    return c;
  }
  // the network's name as the form shows it: typed where the name field is shown, else the network chosen from the
  // scan (a name typed under Another name and then left is not sent)
  function netTyped() { var f = T.netF; return f.mode === 'hotspot' || f.hidden || f.pick === '*'; }
  function netSsid() { var f = T.netF; return netTyped() ? $('nxnetssid').value : f.pick.indexOf('n:') === 0 ? f.pick.slice(2) : ''; }
  function netConn(name) { var i = netIfaces().filter(function (x) { return x.name === name; })[0]; return (i && i.kind === 'wifi' ? 'Wi-Fi (' : 'Cable (') + name + ')'; }
  // the question before Try: the connection and, for a Wi-Fi, the network by its name
  function netAskWhat(c) {
    var conn = netConn(c.iface);
    if (c.mode === 'off') return 'Switch ' + conn + ' off?';
    if (c.mode === 'hotspot') return 'Start the hotspot "' + c.ssid + '" on ' + conn + '?';
    if (c.ssid !== undefined) return 'Join "' + c.ssid + '"' + (c.mode === 'static' ? ' with a fixed address' : '') + ' on ' + conn + '?';
    return 'Try ' + ((NET_MODES.filter(function (x) { return x[0] === c.mode; })[0] || [0, c.mode])[1]) + ' on ' + conn + '?';
  }
  function drawNetwork() {
    var d = T.net, ok = !!(d && !d.why), f = T.netF, pend = ok ? d.pending : null, cw = netConfirmWhy();
    var ifs = netIfaces();
    if (ok && ifs.length && !ifs.some(function (i) { return i.name === f.iface; })) f.iface = ifs[0].name;
    var kind = netKind(), modes = kind === 'wifi' ? NET_WIFI : NET_MODES;
    if (!modes.some(function (m) { return m[0] === f.mode; })) f.mode = 'dhcp';
    setLine('nxnetmsg', T.said.net || (!d ? ['Reading the network...'] : d.why ? [d.why, true] : d.reverting ? ['Going back to the previous network. If this page stops, reconnect at the old address.', true]
      : !d.helper ? ['The part of the node that changes the network is not running: restart the node.', true] : null));
    setText($('nxnetnote'), pend ? T.netNote : '');
    // the one action row: Try, or the change that waits
    var top;
    if (pend) {
      var what = pend.mode === 'hotspot' ? 'own hotspot "' + pend.ssid + '"' : pend.ssid ? 'joining "' + pend.ssid + '"' : pend.mode === 'off' ? 'Wi-Fi off' : pend.mode;
      // (counted down here from the last deadline the node said, so a read that fails does not stop it)
      var left = T.netEnd ? Math.max(0, Math.ceil((T.netEnd - Date.now()) / 1000)) : pend.seconds_left;
      top = btnRow({ key: 'net-pend', cls: 'nx-allrow', name: pend.iface + ': ' + what, line: 'Goes back in ' + left + ' s unless confirmed', lineCls: 'nx-warn', btns: [
        { t: 'Go back now', id: 'nxnetrevert', off: !!T.busy.netrevert, press: function () { setSend('netrevert', '/api/network/revert', {}, 'net', function () { T.netNote = ''; return ['Going back to the previous network.']; }); } },
        { t: 'Confirm', id: 'nxnetconfirm', cls: 'nx-pri', na: cw, off: !!T.busy.netconfirm, press: function () {
          if (pgNa('net', netConfirmWhy(), netConfirmWhy)) return;
          setSend('netconfirm', '/api/network/confirm', {}, 'net', function () { T.netNote = ''; return ['The network is kept.']; });
        } }] });
    } else {
      top = btnRow({ key: 'net-try', cls: 'nx-allrow', name: 'Try this setting', line: 'Goes back unless confirmed', btns: [
        { t: 'Commands', id: 'nxnetshow', label: 'Show the commands', off: !ok || !!T.busy.netplan, press: function () {
          if (T.busy.netplan) return;
          T.busy.netplan = true;
          drawSetup();
          api('POST', '/api/network/plan', netConfig(), SET_POST_MS).then(function (r) {
            delete T.busy.netplan;
            T.netPlan = r.ok ? (r.data.commands || []).join('\n') : null;
            if (!r.ok) setSaid('net', [sentence(r.data.error || 'not valid') + '.', true]);
            drawSetup();
          });
        } },
        { t: 'Try', id: 'nxnettry', cls: 'nx-pri', off: !ok || !d.helper || !ifs.length || !!T.busy.netapply, busy: !!T.busy.netapply, press: function () {
          var c = netConfig();
          if (c.ssid !== undefined && !c.ssid) { setSaid('net', [c.mode === 'hotspot' ? 'Type a name for the hotspot.' : 'Choose a network, or type its name under Another name.', true]); return; }
          setAsk({ key: 'net-try', what: netAskWhat(c),
            why: 'This connection may drop. It goes back in ' + c.revert_seconds + ' s unless confirmed.', yes: c.mode === 'off' ? 'Switch off' : 'Try it', keep: 'Keep as is',
            no: 'The network is unchanged.', from: 'nxnettry', line: 'net' }, function () {
            setSend('netapply', '/api/network/apply', c, 'net', function (x) {
              T.netNote = c.mode === 'hotspot' ? 'Join "' + c.ssid + '", open https://' + (c.address || '10.43.0.1') + ' and confirm.'
                : c.mode === 'static' || c.mode === 'share' ? 'If this page stops, open https://' + (c.address || '10.42.0.1') + ' and confirm.'
                : c.ssid ? 'If this page stops, join "' + c.ssid + '", find the node there and confirm.' : 'If this page stops, find the node at its new address and confirm.';
              if (T.net && !T.net.why) T.net.pending = x.pending;
              netDeadline(x.pending);
              $('nxnetpass').value = '';
              T.netPlan = null;
              return ['Trying it. Confirm before it goes back.'];
            });
          });
        } }] });
    }
    var tbox = el('div', 'nx-rows nx-list');
    tbox.appendChild(top);
    fillIn($('nxnettop'), [tbox]);
    // the connections
    var rows = ifs.map(function (i) {
      return actRow({ key: 'net-if-' + i.name, name: (i.kind === 'wifi' ? 'Wi-Fi (' : 'Cable (') + i.name + ')',
        line: (i.kind === 'wired' ? (i.carrier ? 'connected' : 'nothing plugged in') + (i.speed_mbps ? ' · ' + i.speed_mbps + ' Mbit/s' : '') : netWifiLine(i, d.wifi)) + ' · ' + ((i.addresses || []).join(', ') || 'no address') });
    });
    if (!rows.length) rows.push(actRow({ key: 'net-if-none', name: ok ? 'No network port found' : 'Reading...' }));
    fillIn($('nxnetports'), rows);
    // the change: the connection, the mode, how long it waits, then what the mode needs; held while a change waits
    // and while Try's question stands, as what is sent is the setting as it was when Try was pressed
    var off = !!pend || !ok || !!(T.ask && T.ask.q.key === 'net-try');
    $('nxnetifacerow').hidden = ifs.length < 2;
    options($('nxnetiface'), ifs.map(function (i) { return [i.name, (i.kind === 'wifi' ? 'Wi-Fi (' : 'Cable (') + i.name + ')']; }), f.iface);
    options($('nxnetmode'), modes, f.mode);
    if (!f.secs) $('nxnetsecs').value = kind === 'wifi' ? '120' : '60';
    ['nxnetiface', 'nxnetmode', 'nxnetsecs', 'nxnetpick', 'nxnetscan', 'nxnetssid', 'nxnetsec', 'nxnetpass', 'nxnetband', 'nxnetaddr', 'nxnetprefix', 'nxnetgw', 'nxnetdns'].forEach(function (id) { $(id).disabled = off; });
    Array.prototype.forEach.call($('nxnethidden').querySelectorAll('button'), function (b) { b.disabled = off; b.setAttribute('aria-pressed', (b.getAttribute('data-v') === 'true') === !!f.hidden ? 'true' : 'false'); });
    var m = f.mode, wifi = kind === 'wifi' && m !== 'off', join = wifi && m !== 'hotspot';
    var scan = T.netScan, nets = scan && scan.networks ? scan.networks : [];
    var picks = [['', scan === null ? 'Find networks first' : scan.busy ? 'Looking...' : nets.length ? 'Choose a network' : 'None found']]
      .concat(nets.filter(function (n) { return n.security !== 'unsupported'; }).map(function (n) { return ['n:' + n.ssid, n.ssid + ' · ' + n.signal + '%' + (n.security === 'open' ? ' · open' : '') + (n.in_use ? ' · in use' : '')]; }))
      .concat([['*', 'Another name']]);
    options($('nxnetpick'), picks, f.pick);
    $('nxnetscan').disabled = off || !!(scan && scan.busy);
    var typed = netTyped();
    $('nxnetpickrow').hidden = $('nxnetscanrow').hidden = !join;
    $('nxnethiddenrow').hidden = !join;
    $('nxnetssidrow').hidden = !wifi || !typed;
    setText($('nxnetssidname'), m === 'hotspot' ? 'Its name' : 'Name');
    $('nxnetsecrow').hidden = !join;
    if ($('nxnetsec').value !== f.sec) $('nxnetsec').value = f.sec;
    $('nxnetpassrow').hidden = !wifi || (join && f.sec === 'open');
    $('nxnetbandrow').hidden = m !== 'hotspot';
    if ($('nxnetband').value !== f.band) $('nxnetband').value = f.band;
    var addr = m === 'static' || m === 'share' || m === 'hotspot';
    $('nxnetaddrrow').hidden = $('nxnetprefixrow').hidden = !addr;
    $('nxnetaddr').placeholder = m === 'hotspot' ? '10.43.0.1' : m === 'share' ? '10.42.0.1' : '192.168.1.50';
    options($('nxnetprefix'), NET_PREFIX.map(function (n) { return [String(n), n + ' (' + netMask(n) + ')']; }), f.prefix || '24');
    $('nxnetgwrow').hidden = $('nxnetdnsrow').hidden = m !== 'static';
    optsFit($('nxnetopts'));
    var plan = $('nxnetplan');
    plan.hidden = T.netPlan === null;
    setText(plan, T.netPlan || '');
  }
  function netChanged() { T.netPlan = null; drawSetup(); }
  function netDeadline(pend) { T.netEnd = pend && typeof pend.seconds_left === 'number' ? Date.now() + pend.seconds_left * 1000 : null; }
  $('nxnetiface').addEventListener('change', function () { T.netF.iface = $('nxnetiface').value; T.netF.secs = ''; T.netScan = null; T.netF.pick = ''; netChanged(); });
  $('nxnetmode').addEventListener('change', function () { T.netF.mode = $('nxnetmode').value; netChanged(); });
  $('nxnetsecs').addEventListener('change', function () { T.netF.secs = $('nxnetsecs').value; });
  $('nxnetprefix').addEventListener('change', function () { T.netF.prefix = $('nxnetprefix').value; netChanged(); });
  $('nxnetsec').addEventListener('change', function () { T.netF.sec = $('nxnetsec').value; netChanged(); });
  $('nxnetband').addEventListener('change', function () { T.netF.band = $('nxnetband').value; netChanged(); });
  $('nxnetpick').addEventListener('change', function () {
    var v = $('nxnetpick').value, n = ((T.netScan && T.netScan.networks) || []).filter(function (x) { return 'n:' + x.ssid === v; })[0];
    T.netF.pick = v;
    if (n) T.netF.sec = n.security === 'open' || n.security === 'sae' ? n.security : 'wpa-psk';
    netChanged();
  });
  $('nxnethidden').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-v]') : null;
    if (b && !b.disabled) { T.netF.hidden = b.getAttribute('data-v') === 'true'; netChanged(); }
  });
  ['nxnetaddr', 'nxnetgw', 'nxnetdns', 'nxnetssid'].forEach(function (id) { $(id).addEventListener('input', function () { if (T.netPlan !== null) netChanged(); }); });
  $('nxnetscan').addEventListener('click', function () {
    var f = T.netF;
    if (T.netScan && T.netScan.busy) return;
    T.netScan = { busy: true, networks: T.netScan && T.netScan.networks };
    drawSetup();
    api('POST', '/api/network/scan', { iface: f.iface }, 30000).then(function (r) {
      T.netScan = { networks: r.ok ? r.data.networks || [] : [] };
      if (!r.ok) setSaid('net', [sentence(r.data.error || 'could not look for networks') + '.', true]);
      drawSetup();
    });
  });

  // ---- Setup, Advanced: Output and effects, Audio and tempo, Shaders and Auto ----
  // Three pages of the Advanced list drawn here; the other five still open the classic panel. Their rows are plain
  // rows as on the Basics pages: a row that does not apply to the choice above it is hidden and the rows under it move
  // up (D182), so Off hides what depends on it; what the node knows is a menu; what stops or undoes something asks in place first.
  //   Output and effects: the picture from the status's mix (POST /api/control: opacity, size, position, position_y,
  //   flip_h, flip_v, rotate, reset; POST /api/testpattern), FX files (GET /api/effects, POST /api/effects/library:
  //   an Operator's and the Owner's) and the output (GET and POST /api/output, POST /api/output/av: the Owner's, not
  //   changed through remote support).
  //   Audio and tempo: the sound output (GET and POST /api/audio, POST /api/testtone: an Operator's), what
  //   Audio-reactive listens to (GET /api/sound; POST /api/sound: listening, the device, its input, the gain and what
  //   is sent, the Owner's; POST /api/sound/source: between the sources the Owner allowed, an Operator's too) and the
  //   tempo (Tap, POST /api/tempo/tap, not through remote support; Follow Ableton Link, POST /api/tempo/link, the
  //   Owner's). The shader input the sound moves is chosen on Play, Controls (Audio-reactive there).
  //   Shaders and Auto: shader files (POST /api/shaders {action: upload}), Auto's variation and how long each shader
  //   stays, and leaving out heavy shaders (POST /api/shaders {action: config}: an Operator's and the Owner's), and the
  //   flash limit ({faster}): the Owner's here, as a safety setting, though the node also takes it from an Operator.
  var PIC = [['opacity', 'Opacity', 0, 100, 100, '%'], ['size', 'Size', 1, 200, 100, '%'], ['position', 'Position X', -100, 100, 0, ''], ['position_y', 'Position Y', -100, 100, 0, '']];
  var AU_GAINS = [-24, -18, -12, -6, 0, 6, 12, 18, 24];
  var SHF_DWELL = [10, 20, 30, 60, 120, 180, 300, 600, 900, 1800, 3600];
  T.fx = null; T.out = null; T.outPick = null; T.outNorm = ''; T.au = null; T.snd = null; T.shd = null; T.toneCh = '';
  T.picWant = {}; T.picNext = {};
  function readOr(old, r) { return r.ok ? r.data : old && !old.why ? old : { why: sentence(r.data.error || 'Not read') + '.' }; }
  function advRemote() { return !!(S.device && S.device.remote); }
  function offRow(r, off) { if (off) r.hidden = true; return r; }      // (a row that does not apply now: out of the layout, D182)
  function roomRow(r, off) { if (off) r.classList.add('nx-off'); return r; }  // (a message row with nothing to say now: its room is kept, D182)
  function secsWords(n) { return n < 60 ? n + ' seconds' : n % 60 ? Math.floor(n / 60) + ' min ' + (n % 60) + ' s' : n === 60 ? '1 minute' : n / 60 + ' minutes'; }
  // Off and On for a row; na: why this device may not change it (greyed, the tap says why); off: not now (disabled)
  function onOff(id, label, on, pick, na, off) {
    var s = segOf(id, label, [['false', 'Off'], ['true', 'On']], on === null ? '' : String(!!on), function (v) { pick(v === 'true' || v === true); }, na);
    if (off && !na) Array.prototype.forEach.call(s.querySelectorAll('button'), function (b) { b.disabled = true; });
    return s;
  }

  // -- Output and effects --
  function picValue(k, d) {
    var w = T.picWant[k], m = (S.status && S.status.mix) || {};
    if (w && Date.now() - w.at <= SENT_MS) return w.v;          // (what was just sent, until the status has it)
    return m[k] === undefined ? d : m[k];
  }
  // one value of the picture: sent as the control moves, one request at a time, the newest value next
  function picSend(k, v, said) {
    T.picWant[k] = { v: v, at: Date.now() };
    var key = 'pic-' + k;
    if (T.busy[key]) { T.picNext[k] = [v, said]; return; }
    T.busy[key] = true;
    api('POST', '/api/control', { action: k, value: v }, SET_POST_MS).then(function (r) {
      delete T.busy[key];
      var nx = T.picNext[k];
      delete T.picNext[k];
      if (!r.ok) {
        delete T.picWant[k];
        var w = [(sentence(r.data.error || 'Not changed') + '.').replace(/\.\.$/, '.'), true];
        setSaid('out', w);
        say(w[0], true);
      } else if (said) { setSaid('out', [said]); say(said); }
      if (nx && r.ok) picSend(k, nx[0], nx[1]); else poll();
      drawSetup();
    });
  }
  function picSlider(o) {
    var k = o[0], v = picValue(k, o[4]), id = 'nxout-' + k.replace('_', '');
    var bl = el('label', 'nx-sl nx-grow', null, { for: id });
    var range = el('input', null, null, { type: 'range', id: id, min: String(o[2]), max: String(o[3]), step: '1', 'aria-label': o[1] });
    range.value = String(v);
    hand(range, 'input', function () { setText(this.parentNode.querySelector('output'), this.value + o[5]); picSend(k, +this.value); });
    hand(range, 'change', function () { picSend(k, +this.value); });
    // (a double tap puts it back, as on Play, Controls)
    hand(range, 'dblclick', function () { this.value = String(o[4]); picSend(k, o[4], o[1] + ' back to ' + o[4] + o[5] + '.'); drawSetup(); });
    bl.appendChild(range);
    bl.appendChild(el('output', null, v + o[5]));
    return btnRow({ key: 'out-' + k, name: o[1], cls: 'nx-advsl', ctl: bl });
  }
  function drawOutput() {
    var pl = (S.status && S.status.player) || {};
    var fxNote = isfNote(T.fx, 'filter');
    setLine('nxoutmsg', T.said.out || (fxNote ? [fxNote] : null));
    var rows = PIC.map(picSlider);
    [['flip_h', 'Flip left-right'], ['flip_v', 'Flip upside down']].forEach(function (f) {
      var on = !!picValue(f[0], false);
      rows.push(btnRow({ key: 'out-' + f[0], name: f[1], line: 'Rear projection, a mirror', ctl: onOff('nxout-' + f[0].replace('_', ''), f[1], on, function (v) {
        if (v !== on) picSend(f[0], v, f[1] + (v ? ' on.' : ' off.'));
      }) }));
    });
    var rot = picValue('rotate', 0);
    rows.push(btnRow({ key: 'out-rotate', name: 'Rotate', cls: 'nx-advrot', ctl: segOf('nxout-rotate', 'Rotate', [[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']], rot, function (v) {
      if (+v !== +rot) picSend('rotate', +v, 'Rotated to ' + v + '°.');
    }) }));
    var tp = !!pl.test_pattern;
    rows.push(btnRow({ key: 'out-test', name: 'Test pattern', line: 'Bars in place of what plays', ctl: onOff('nxout-test', 'Test pattern', tp, function (v) {
      if (v === tp) return;
      var go = function () { setSend('outtest', '/api/testpattern', { on: v }, 'out', function () { poll(); return [v ? 'The test pattern is on the screen.' : 'The test pattern is off.']; }); };
      // (on over something loaded or playing: asked first, as it stops it, the same as a test sound)
      if (!v || !isLoaded((S.status && S.status.player) || {})) { go(); return; }
      setAsk({ key: 'out-test', over: true, what: 'Show the test pattern?', why: 'It stops what is playing now.', yes: 'Show it', keep: 'Not now', no: 'Nothing was changed.', from: 'nxout-test', line: 'out' }, go);
    }, '', !!T.busy.outtest) }));
    rows.push(btnRow({ key: 'out-reset', name: 'Reset picture', line: 'Opacity, size, position, flip, rotate, speed', btns: [{ t: 'Reset', id: 'nxout-reset', busy: !!T.busy.outreset, off: !!T.busy.outreset, press: function () {
      setAsk({ key: 'out-reset', over: true, what: 'Reset the picture?', why: 'Opacity, size, position, flip, rotate and speed go back to normal.', yes: 'Reset', keep: 'Keep', no: 'The picture is as it was.', from: 'nxout-reset', line: 'out' }, function () {
        T.picWant = {};
        setSend('outreset', '/api/control', { action: 'reset' }, 'out', function () { poll(); return ['The picture is reset.']; });
      });
    } }] }));
    fillIn($('nxoutpic'), rows);
    drawOutFx();
    drawOutConn($('nxoutconn'), 'nxout', 'out');
  }
  // FX files: the ones added here can be removed; the bundled ones are counted
  function fxWhy() { return T.fx && !T.fx.why && T.fx.enabled === false ? 'FX are off on this node: shaders are off.' : ''; }
  function drawOutFx() {
    // (FX are drawn by the shaders module: where the node does not have it, the FX files are not shown, D179)
    var sh = nodeHas('shaders');
    $('nxoutfxpair').hidden = $('nxoutfxcap').hidden = $('nxoutfx').hidden = !sh;
    if (!sh) return;
    var d = T.fx, ok = !!(d && !d.why), why = fxWhy(), add = $('nxoutfxadd');
    naMark(add, why);
    add.disabled = !why && (!ok || !!T.busy.fxadd);
    add.classList.toggle('nx-busy', !!T.busy.fxadd);
    var all = ok ? d.effects || [] : [], mine = all.filter(function (x) { return x && x.source === 'uploaded'; });
    var rows = [actRow({ key: 'fx-count', name: 'FX', line: !d ? 'Reading...' : d.why ? d.why : why || (all.length - mine.length) + ' bundled · ' + mine.length + ' added',
      lineCls: d && (d.why || why) ? 'nx-warn' : '' })];
    mine.forEach(function (x, i) {
      rows.push(actRow({ key: 'fx-' + x.id, name: String(x.name || x.id), line: x.error ? String(x.error) : 'Added', lineCls: x.error ? 'nx-warn' : '',
        btn: 'Remove', id: 'nxoutfxrm-' + i, cls: 'nx-danger', label: 'Remove ' + (x.name || x.id), busy: !!T.busy.fxrm, off: !!T.busy.fxrm, press: function () {
          setAsk({ key: 'fx-' + x.id, over: true, what: 'Remove ' + x.id + '?', why: 'A slot that holds it is cleared.', yes: 'Remove', keep: 'Keep', no: 'Nothing was removed.', from: 'nxoutfxrm-' + i, line: 'out' }, function () {
            setSend('fxrm', '/api/effects/library', { action: 'delete', id: x.id }, 'out', function (r) { T.fx = r; return [x.id + ' is removed.']; });
          });
        } }));
    });
    fillIn($('nxoutfx'), rows);
  }
  $('nxoutfxadd').addEventListener('click', function () { if (pgNa('out', fxWhy())) return; if (!T.busy.fxadd) $('nxoutfxfile').click(); });
  // files added one after the other (as the Library adds shaders); the request of each is counted (api(), T.busy), so
  // a new release waits for them
  function advUpload(input, busy, line, path, limit, done) {
    var files = Array.prototype.slice.call(input.files || []);
    input.value = '';
    if (!files.length || T.busy[busy]) return;
    T.busy[busy] = true;
    drawSetup();
    var results = [];
    files.reduce(function (chain, file) {
      var up = null;
      return chain.then(function () {
        return new Promise(function (resolve) {
          if (limit && file.size > limit) { resolve('larger than ' + Math.round(limit / 1024) + ' KB'); return; }
          var reader = new FileReader();
          reader.onload = function () {
            setSaid(line, ['Adding ' + file.name + '...']);
            api('POST', path, { action: 'upload', name: file.name, source: String(reader.result) }, SET_POST_MS).then(function (r) {
              var why = String(r.data.error || 'refused');
              if (r.ok) { up = r.data.uploaded || null; done(r.data); }
              resolve(r.ok ? null : why.indexOf(file.name + ': ') === 0 ? why.slice(file.name.length + 2) : why);
            });
          };
          reader.onerror = function () { resolve('the file could not be read'); };
          reader.readAsText(file);
        });
      }).then(function (why) { results.push(isfResult(file.name, up, why)); });
    }, Promise.resolve()).then(function () {
      delete T.busy[busy];
      var words = isfWords(results);
      setSaid(line, words);
      say(words.list.join(' '), words[1]);
      setLoad(true);
    });
  }
  $('nxoutfxfile').addEventListener('change', function () {
    advUpload(this, 'fxadd', 'out', '/api/effects/library', T.fx && T.fx.limits ? T.fx.limits.bytes : 0, function (d) { T.fx = d; });
  });
  // the output: which connector the picture goes to, and the AV output of a Pi (D128); the Owner's
  function outWhy() { return !isOwner() ? 'The owner sets the output.' : advRemote() ? 'Not through remote support: the output is changed in the room.' : ''; }
  function outLabel(d, conn) { var o = (d.outputs || []).filter(function (x) { return x.connector === conn; })[0]; return o ? String(o.label) : String(conn || ''); }
  function drawOutConn(box, pre, line) {
    var d = T.out, ok = !!(d && !d.why), why = outWhy(), rows = [];
    if (!isOwner()) rows.push(actRow({ key: 'oc-owner', name: 'Output', line: why }));
    else if (!ok) rows.push(actRow({ key: 'oc-read', name: 'Output', line: d ? d.why : 'Reading...', lineCls: d ? 'nx-warn' : '' }));
    else {
      var pick = T.outPick !== null ? T.outPick : String(d.saved), busy = !!T.busy.outuse;
      var list = [['auto', 'Automatic']].concat((d.outputs || []).map(function (o) { return [String(o.connector), String(o.label) + (o.connected ? '' : ' (nothing connected)')]; }));
      var sel = selOf(pre + 'connpick', 'The output the picture goes to', withValue(list, d.saved, String(d.saved)), pick, function (v) { T.outPick = v; drawSetup(); }, busy);
      if (why) naMark(sel, why);
      var using = 'In use: ' + (d.using ? outLabel(d, d.using) : 'none') + (d.why ? ' · ' + d.why : '');
      rows.push(btnRow({ key: 'oc-pick', name: 'Output', line: using, lineCls: (d.why ? 'nx-warn ' : '') + 'nx-st2', cls: 'nx-advsel', ctl: sel, btns: [{ t: 'Use', id: pre + 'connuse', na: why, off: busy || pick === String(d.saved), busy: busy, press: function () {
        if (pgNa(line, outWhy())) return;
        // (the node saves it and restarts the player at once, which reads it at its start: asked first)
        var want = pick, name = want === 'auto' ? 'Automatic' : outLabel(d, want);
        setAsk({ key: 'oc-pick', over: true, what: 'Use ' + name + '?', why: 'The player restarts now. ' + (want === 'auto' ? 'The node picks the output.' : 'The picture goes to ' + name + '.'),
          yes: 'Use', keep: 'Not now', no: 'The output is as it was.', from: pre + 'connuse', line: line }, function () {
          setSend('outuse', '/api/output', { output: want }, line, function (r) { T.out = r; T.outPick = null; return ['Output: ' + (want === 'auto' ? 'Automatic' : outLabel(r, want)) + '. The player restarted with it.']; });
        });
      } }] }));
      var av = d.av || {}, avBusy = !!T.busy.outav, can = !!av.supported && av.helper !== false;
      var avLine = !av.supported ? sentence(String(av.why || 'this node has no AV output')) : av.helper === false ? 'The system helper is not running'
        : (av.enabled ? (av.active ? 'On' : 'On after the next restart') : (av.active ? 'Off after the next restart' : 'Off')) + (av.restart_needed ? ' · restart the node' : '');
      var turnOn = !av.enabled;
      rows.push(btnRow({ key: 'oc-av', name: 'AV output', line: avLine, lineCls: (av.restart_needed || av.helper === false ? 'nx-warn ' : '') + 'nx-st2', btns: can ? [{ t: turnOn ? 'Turn on' : 'Turn off', id: pre + 'av', na: why, off: avBusy, busy: avBusy, press: function () {
        if (pgNa(line, outWhy())) return;
        var costs = (av.costs || []).join(' ') || 'A restart of the node is needed for it.';
        setAsk({ key: 'oc-av', over: true, what: turnOn ? 'Turn the AV output on?' : 'Turn the AV output off?', why: costs, yes: turnOn ? 'Turn on' : 'Turn off', keep: 'Not now', no: 'The AV output is as it was.', from: pre + 'av', line: line }, function () {
          var body = { enable: turnOn, confirm: 'av' };
          if (turnOn) body.norm = T.outNorm || av.norm || av.default_norm;
          setSend('outav', '/api/output/av', body, line, function (r) { T.out = r; return [turnOn ? 'The AV output is on after the next restart.' : 'The AV output is off after the next restart.']; });
        });
      } }] : [] }));
      // (the TV standard applies only while the AV output is off and can be turned on: hidden otherwise)
      var norms = (av.norms || []).map(function (n) { return [String(n), n + (n === av.default_norm ? ' (usual)' : '')]; });
      var nsel = selOf(pre + 'norm', 'TV standard of the AV output', norms.length ? norms : [['', '-']], T.outNorm || av.norm || av.default_norm || '', function (v) { T.outNorm = v; }, !norms.length || avBusy);
      if (why) naMark(nsel, why);
      rows.push(offRow(btnRow({ key: 'oc-norm', name: 'TV standard', cls: 'nx-advsel', ctl: nsel }), !(can && turnOn)));
    }
    fillIn(box, rows);
  }

  // -- Audio and tempo --
  // why this device may not change a part of Audio-reactive or the tempo, or '' (the node's own rules, D84, D96, D117)
  function auWhy(k) {
    var owner = isOwner(), remote = advRemote();
    if (k === 'tap') return remote ? 'Not through remote support.' : '';
    if (k === 'link' || k === 'link-on') return !owner ? 'The owner sets Ableton Link.' : k === 'link-on' && remote ? 'Not through remote support: Link is switched on in the room.' : '';
    if (!owner) return 'The owner chooses this.';
    if (!remote) return '';
    // (through remote support the node refuses these, mctl/api.py set_sound: greyed here with its reason)
    var on = !!(T.snd && !T.snd.why && T.snd.config && T.snd.config.on);
    if (k === 'listen-on' || k === 'device') return 'Not through remote support: listening is switched on in the room.';
    if (k === 'send-on') return 'Not through remote support: sending levels is switched on in the room.';
    if (k === 'channel' && on) return 'Not through remote support: the input is chosen in the room.';
    return '';
  }
  function lowFirst(s) { return s.charAt(0).toLowerCase() + s.slice(1); }      // (a name inside a sentence: OSC and NDI kept)
  function auState(d) {                       // [words, class] of what the node listens to now
    var hlp = d.helper || {}, cfg = d.config || {};
    if (!hlp.running) return ['The sound service is not running', 'nx-warn'];
    if (!cfg.on) return ['Off. Nothing is listened to', ''];
    var nm = String(((d.inputs || []).filter(function (x) { return x.id === cfg.source; })[0] || {}).name || cfg.source);
    if (cfg.source !== 'device') return hlp.state === 'capturing' ? ['Taking the levels of ' + lowFirst(nm), ''] : [sentence(String(d.feed_why || d.meter_why || hlp.why || 'waiting for ' + lowFirst(nm))), 'nx-warn'];
    if (!cfg.device) return ['On, no capture device chosen', 'nx-warn'];
    if (!d.plugged) return [cfg.device + ' is not plugged in', 'nx-warn'];
    return hlp.state === 'capturing' ? ['Listening to ' + cfg.device, ''] : [sentence(String(hlp.why || 'not listening')), 'nx-warn'];
  }
  function linkWords(l) {
    if (!l.available) return 'Not available on this node' + (l.on ? ': on when it is' : '');
    if (!l.on) return 'Off';
    if (l.peers > 0) return 'Following ' + plural(l.peers, 'peer') + (l.bpm ? ' at ' + Math.round(l.bpm) + ' BPM' : '');
    return l.state === 'joining' ? 'Joining a session' : 'On, no peers';
  }
  function clockWords(c) {
    if (!c || !c.bpm) return 'No tempo yet: tap it';
    var from = { link: 'from Link', tap: 'tapped', osc: 'from OSC', sound: 'from the sound' }[c.source] || '';
    return Math.round(c.bpm * 10) / 10 + ' BPM' + (from ? ' · ' + from : '');
  }
  function auPost(change, said) { setSend('snd', '/api/sound', change, 'au', function (r) { T.snd = r; return [said]; }); }
  function drawAudio() {
    var a = T.au, s = T.snd, rows = [];
    setLine('nxaumsg', T.said.au || null);
    // the sound output
    if (!a || a.why) rows.push(actRow({ key: 'au-out', name: 'Sound output', line: a ? 'Not read: ' + a.why : 'Reading...', lineCls: a ? 'nx-warn' : '' }));
    else {
      var devs = a.devices || [];
      // (an older node sends no outputs: its whole list, as the classic panel does)
      var outs = a.outputs || devs.filter(function (x) { return x.name !== 'auto'; }).map(function (x) { return { name: x.name, label: x.description || x.name }; });
      var autoName = String(a.automatic_label || (a.automatic_is && a.automatic_is !== 'auto' ? a.automatic_is : 'the player\'s choice'));
      var list = [['auto', 'Automatic: ' + autoName]].concat(outs.map(function (x) { return [String(x.name), String(x.label)]; }));
      var gone = a.device !== 'auto' && !devs.some(function (x) { return x.name === a.device; });
      var sel = selOf('nxauoutdev', 'Where the sound comes out', withValue(list, a.device, String(a.device_label || a.device)), a.device, function (v) {
        setSend('auout', '/api/audio', { device: v }, 'au', function (r) { T.au = r; return ['Sound output: ' + (v === 'auto' ? 'Automatic' : String(r.device_label || v)) + '.']; });
      }, !!T.busy.auout);
      // (Automatic says the node's own note when it has one, such as several HDMI screens, and nothing otherwise)
      var note = a.device === 'auto' ? String(a.automatic_note || '') : '';
      rows.push(btnRow({ key: 'au-out', name: 'Sound output', cls: 'nx-advsel', line: gone ? 'Not there now: plays on Automatic' : a.device === 'auto' ? note : 'Fixed',
        lineCls: (gone || note ? 'nx-warn ' : '') + 'nx-st2', ctl: sel }));
    }
    // (each button plays the tone on its side; while something plays, it asks first, as it stops what plays)
    rows.push(btnRow({ key: 'au-tone', name: 'Test sound', line: '5 s tone', cls: 'nx-autone', btns: ['left', 'both', 'right'].map(function (ch) {
      return { t: sentence(ch), id: 'nxautone-' + ch, label: 'Play a test sound: ' + ch, busy: !!T.busy.tone && T.toneCh === ch, off: !!T.busy.tone, press: function () {
        var go = function () { T.toneCh = ch; setSend('tone', '/api/testtone', { channel: ch }, 'au', function () { poll(); return ['Playing a test sound: ' + ch + '.']; }); };
        if (!isLoaded((S.status && S.status.player) || {})) { go(); return; }
        setAsk({ key: 'au-tone', over: true, what: 'Play a test sound?', why: 'It stops what is playing now.', yes: 'Play it', keep: 'Not now', no: 'Nothing was played.', from: 'nxautone-' + ch, line: 'au' }, go);
      } };
    }) }));
    fillIn($('nxauout'), rows);
    // Audio-reactive: what the node listens to. Off hides the rest, and what is under it moves up. Where the node draws no shaders
    // nothing reacts to it on the screen, and the levels still go out over OSC and give the tempo: it is Listening (D179).
    setText($('nxaurxcap'), nodeHas('shaders') ? 'Audio-reactive' : 'Listening');
    var rx = [];
    if (!s || s.why) rx.push(actRow({ key: 'au-rx', name: 'Listening', line: s ? s.why : 'Reading...', lineCls: s ? 'nx-warn' : '' }));
    else {
      var cfg = s.config || {}, on = !!cfg.on, busy = !!T.busy.snd, st = auState(s);
      rx.push(btnRow({ key: 'au-listen', name: 'Listening', line: st[0], lineCls: (st[1] ? st[1] + ' ' : '') + 'nx-st2', ctl: onOff('nxaulisten', 'Listening', on, function (v) {
        if (v === on || pgNa('au', v ? auWhy('listen-on') : auWhy('listen'))) return;
        auPost({ on: v }, v ? 'The node listens now: levels only, no sound is kept.' : 'The node no longer listens.');
      }, on ? auWhy('listen') : auWhy('listen-on'), busy) }));
      var allowed = (s.inputs || []).filter(function (x) { return x.allowed; });
      var src = selOf('nxausource', 'Source', allowed.map(function (x) { return [String(x.id), String(x.name)]; }), cfg.source, function (v) {
        setSend('sndsrc', '/api/sound/source', { source: v }, 'au', function (r) { T.snd = r; return ['The source is ' + lowFirst(String(((r.inputs || []).filter(function (x) { return x.id === v; })[0] || {}).name || v)) + '.']; });
      }, allowed.length < 2 || !!T.busy.sndsrc);
      // (through remote support the node does not switch to the capture device while it listens: that choice is greyed)
      var noDev = advRemote() && on && cfg.source !== 'device' && allowed.some(function (x) { return x.id === 'device'; });
      if (noDev) Array.prototype.forEach.call(src.options, function (x) { if (x.value === 'device') { x.disabled = true; x.textContent = x.textContent + ' (in the room)'; } });
      rx.push(offRow(btnRow({ key: 'au-source', name: 'Source', cls: 'nx-advsel', line: noDev ? 'The capture device is chosen in the room' : allowed.length < 2 ? 'The owner allows more' : '', ctl: src }), !on));
      var isDev = on && cfg.source === 'device', dw = auWhy('device'), gw = auWhy('gain'), cw = auWhy('channel');
      var dl = [['', (s.devices || []).length ? 'None' : 'Nothing plugged in']].concat((s.devices || []).map(function (x) { return [String(x.id), String(x.name)]; }));
      if (cfg.device && !s.plugged) dl.push([String(cfg.device), cfg.device + ' (not plugged in)']);
      var dsel = selOf('nxaudevice', 'Capture device', dl, cfg.device || '', function (v) {
        if (pgNa('au', auWhy('device'))) { drawSetup(); return; }
        auPost({ device: v }, v ? 'Capture device chosen.' : 'No capture device.');
      }, busy);
      if (dw) naMark(dsel, dw);
      rx.push(offRow(btnRow({ key: 'au-device', name: 'Capture device', cls: 'nx-advsel', ctl: dsel }), !isDev));
      var n = s.channels || 0, cl = [['mix', 'All inputs mixed']];
      for (var i = 1; i <= n; i++) cl.push([String(i), n === 2 ? (i === 1 ? 'Left (input 1)' : 'Right (input 2)') : 'Input ' + i]);
      var csel = selOf('nxauchannel', 'Input', cl, String(cfg.channel), function (v) {
        if (pgNa('au', auWhy('channel'))) { drawSetup(); return; }
        auPost({ channel: v === 'mix' ? 'mix' : parseInt(v, 10) }, 'Input chosen.');
      }, busy);
      if (cw) naMark(csel, cw);
      rx.push(offRow(btnRow({ key: 'au-channel', name: 'Input', cls: 'nx-advsel', ctl: csel }), !(isDev && cfg.device && n > 1)));
      var g = Math.round(cfg.gain_db || 0);
      var gsel = selOf('nxaugain', 'Gain trim', withValue(AU_GAINS.map(function (x) { return [String(x), (x > 0 ? '+' : '') + x + ' dB']; }), g, g + ' dB'), String(g), function (v) {
        if (pgNa('au', auWhy('gain'))) { drawSetup(); return; }
        auPost({ gain_db: parseInt(v, 10) }, 'Gain trim ' + v + ' dB.');
      }, busy);
      if (gw) naMark(gsel, gw);
      rx.push(offRow(btnRow({ key: 'au-gain', name: 'Gain trim', cls: 'nx-advsel', ctl: gsel }), !isDev));
      [['osc_render', 'To render nodes', 'nxaurender', 'Sound goes to the render nodes.', 'Sound no longer goes to the render nodes.'],
        ['osc_state', 'To state targets', 'nxaustate', 'Sound goes to the state targets of OSC.', 'Sound no longer goes to the state targets.']].forEach(function (x) {
        var v0 = !!cfg[x[0]], sw = v0 ? auWhy('send') : auWhy('send-on');
        rx.push(offRow(btnRow({ key: 'au-' + x[0], name: x[1], line: 'Levels over OSC', ctl: onOff(x[2], x[1], v0, function (v) {
          if (v === v0 || pgNa('au', v ? auWhy('send-on') : auWhy('send'))) return;
          var c = {};
          c[x[0]] = v;
          auPost(c, v ? x[3] : x[4]);
        }, sw, busy) }), !on));
      });
      var lv = s.levels, live = !!(lv && lv.capturing);
      rx.push(offRow(actRow({ key: 'au-level', name: 'Level', line: live ? lv.db.toFixed(1) + ' dB' + (lv.clipped ? ', clipping' : '') + (lv.bpm > 0 ? ' · about ' + Math.round(lv.bpm) + ' BPM' : '') : 'Nothing heard now' }), !on));
    }
    fillIn($('nxaurx'), rx);
    // the tempo: the node's clock and Tap, and following Ableton Link
    var ok = !!(s && !s.why), link = ok ? s.link || null : null, tw = auWhy('tap'), tr = [];
    tr.push(btnRow({ key: 'au-tap', name: 'Tempo', line: ok ? clockWords(s.clock) : '', btns: [{ t: 'Tap', id: 'nxautap', na: tw, press: function () {
      if (pgNa('au', auWhy('tap'))) return;
      api('POST', '/api/tempo/tap', {}, SET_POST_MS).then(function (r) {
        if (!r.ok) { var w = [sentence(r.data.error || 'Not taken') + '.', true]; setSaid('au', w); say(w[0], true); return; }
        var c = r.data.clock || r.data;
        if (T.snd && !T.snd.why && c && typeof c === 'object' && 'bpm' in c) T.snd.clock = c;
        setSaid('au', [c && c.bpm ? 'Tapped: ' + Math.round(c.bpm * 10) / 10 + ' BPM.' : 'Tapped. Tap again to set the tempo.']);
      });
    } }] }));
    var lon = !!(link && link.on);
    tr.push(btnRow({ key: 'au-link', name: 'Ableton Link', line: link ? linkWords(link) : '', lineCls: 'nx-st2', ctl: onOff('nxaulink', 'Follow Ableton Link', link ? lon : null, function (v) {
      if (v === lon || pgNa('au', v ? auWhy('link-on') : auWhy('link'))) return;
      setSend('link', '/api/tempo/link', { on: v }, 'au', function () { return [v ? 'The node follows a Link session when there is one.' : 'The node no longer follows Link.']; });
    }, lon ? auWhy('link') : auWhy('link-on'), !link || !!T.busy.link) }));
    fillIn($('nxautempo'), tr);
  }

  // -- Shaders and Auto --
  function shfWhy(k) {
    var d = T.shd;
    if (d && !d.why && d.enabled === false) return 'Shaders are off on this node.';
    if (k === 'flash' && !isOwner()) return 'The owner turns the flash limit off.';
    return '';
  }
  function shfConfig(body, key, said) {
    var b = { action: 'config' };
    Object.keys(body).forEach(function (k) { b[k] = body[k]; });
    setSend(key, '/api/shaders', b, 'shf', function (r) { T.shd = r; return [said]; });
  }
  function drawShaderFiles() {
    var d = T.shd, ok = !!(d && !d.why), off = shfWhy(''), cfg = ok ? d.config || {} : {}, add = $('nxshfadd');
    naMark(add, off);
    add.disabled = !off && (!ok || !!T.busy.shfadd);
    add.classList.toggle('nx-busy', !!T.busy.shfadd);
    setLine('nxshfmsg', T.said.shf || (!d ? ['Reading the shaders...'] : d.why ? [d.why, true] : off ? [off, true] : isfNote(d, 'generator') ? [isfNote(d, 'generator')] : null));
    var all = ok ? d.shaders || [] : [], mine = all.filter(function (x) { return x && x.source === 'uploaded'; });
    var files = [actRow({ key: 'shf-count', name: 'Shaders', line: ok && !off ? plural(all.length, 'shader') + ' · ' + mine.length + ' added' : off })];
    var guard = cfg.guard !== false;
    files.push(btnRow({ key: 'shf-guard', name: 'Skip heavy ones', line: 'Too heavy for this node', ctl: onOff('nxshfguard', 'Leave out heavy shaders', ok ? guard : null, function (v) {
      if (v === guard || pgNa('shf', shfWhy(''))) return;
      shfConfig({ guard: v }, 'shfguard', v ? 'Heavy shaders are left out.' : 'Heavy shaders are no longer left out.');
    }, off, !ok || !!T.busy.shfguard) }));
    fillIn($('nxshffiles'), files);
    var auto = [], vary = cfg.vary !== false, dwell = cfg.dwell || 180, lim = (ok && d.limits && d.limits.dwell) || [10, 3600];
    auto.push(btnRow({ key: 'shf-vary', name: 'Vary each round', line: 'Speed and colours, a little', ctl: onOff('nxshfvary', 'Vary each round', ok ? vary : null, function (v) {
      if (v === vary || pgNa('shf', shfWhy(''))) return;
      shfConfig({ vary: v }, 'shfvary', v ? 'Auto varies each round.' : 'Auto no longer varies.');
    }, off, !ok || !!T.busy.shfvary) }));
    var dl = SHF_DWELL.filter(function (n) { return n >= lim[0] && n <= lim[1]; }).map(function (n) { return [String(n), secsWords(n)]; });
    var dsel = selOf('nxshfdwell', 'Each shader stays', withValue(dl, dwell, secsWords(dwell)), String(dwell), function (v) {
      if (pgNa('shf', shfWhy(''))) { drawSetup(); return; }
      shfConfig({ dwell: parseInt(v, 10) }, 'shfdwell', 'Each shader stays ' + secsWords(parseInt(v, 10)) + '.');
    }, !ok || !!T.busy.shfdwell);
    if (off) naMark(dsel, off);
    auto.push(btnRow({ key: 'shf-dwell', name: 'Each shader stays', cls: 'nx-advsel', ctl: dsel }));
    fillIn($('nxshfauto'), auto);
    // the flash limit: turning it off is the Owner's and asks first; turning it on again is an Operator's too, at once
    var faster = !!cfg.faster, fw = off || (faster ? '' : shfWhy('flash')), fb = !!T.busy.shfflash;
    fillIn($('nxshfflash'), [btnRow({ key: 'shf-flash', name: ok ? (faster ? 'Off' : 'On') : 'Flash limit', line: !ok ? '' : faster ? 'Fast flashing is allowed' : 'Flashing stays under 3 a second', lineCls: faster ? 'nx-warn' : '',
      btns: [{ t: faster ? 'Turn on' : 'Turn off', id: 'nxshfflashbtn', cls: faster ? '' : 'nx-danger', na: fw, off: !ok || fb, busy: fb, press: function () {
        if (faster) { if (!pgNa('shf', shfWhy(''))) shfConfig({ faster: false }, 'shfflash', 'The flash limit is on.'); return; }
        if (pgNa('shf', shfWhy('flash'))) return;
        setAsk({ key: 'shf-flash', over: true, what: 'Turn the flash limit off?', why: 'Fast flashing can trigger seizures in people with photosensitive epilepsy.', yes: 'Turn off', keep: 'Keep on',
          no: 'The flash limit stays on.', from: 'nxshfflashbtn', line: 'shf' }, function () { shfConfig({ faster: true }, 'shfflash', 'The flash limit is off.'); });
      } }] })]);
  }
  $('nxshfmsg').addEventListener('click', function () { saidNext(T.said.shf, drawSetup); });
  $('nxoutmsg').addEventListener('click', function () { saidNext(T.said.out, drawSetup); });
  $('nxshfadd').addEventListener('click', function () { if (pgNa('shf', shfWhy(''))) return; if (!T.busy.shfadd) $('nxshffile').click(); });
  $('nxshffile').addEventListener('change', function () {
    advUpload(this, 'shfadd', 'shf', '/api/shaders', T.shd && T.shd.limits ? T.shd.limits.bytes : 0, function (d) { T.shd = d; });
  });

  // ---- Setup, Advanced: Inputs, Controllers and This node (D170) ----
  // Three more pages of the Advanced list, drawn as the three above (D169): rows that do not apply are hidden,
  // what the node knows is a menu, Add stands at the top, and what interrupts the output, restarts the player or
  // removes something asks in place first. What is large or rare stays on the classic page, one row away.
  //   Inputs: what the node looks for and shows of NDI (GET /api/ndi; POST /api/ndi {action: add_address,
  //   remove_address, add_group, remove_group, add_discovery, remove_discovery, forget, sound, sound_from, sound_delay},
  //   the Owner's), Play of a source (POST /api/play {ndi}, an Operator's too), and the capture devices plugged in (GET
  //   /api/inputs, read only: they are played from the Library and the pads).
  //   Controllers: MIDI (GET /api/midi; POST /api/midi {enabled}, the Owner's; {builtin}, {controller, standard},
  //   {controller, lights}, {controller, brightness}; POST /api/midi/learn {start}; POST /api/midi/map {add | remove |
  //   clear | reset}; POST /api/midi/lights {controller, test}: an Operator's too, except a control that shows an access
  //   code). DMX and OSC are the Owner's classic pages.
  //   This node, the Owner's: the screen mode (GET and POST /api/screen {mode}, POST /api/screen/confirm, the keep, not
  //   through remote support, and /api/screen/revert), the output (as on Output and effects), the renderer (GET and
  //   POST /api/renderer {use, detail, sources, final}, not through remote support) and the stats on the output (GET
  //   and POST /api/stats-overlay {on, corner}, not through remote support).
  var IN_OFF = 'The NDI input is off on this node. More in the classic panel, below, switches it on.';
  // a kind of entry Add makes: [the field's name, the action, the field sent, its longest, an example, the node's
  // most, the list it joins, the row's name, the line under it]
  var IN_KINDS = {
    address: ['Address', 'add_address', 'address', 15, '192.168.1.20', 'max_addresses', 'addresses', 'Add an address to ask', 'The computer that sends, on a private network'],
    group: ['Group', 'add_group', 'group', 64, 'Leyline', 'max_groups', 'groups', 'Add a group', 'As the sending program names it, capitals too'],
    discovery: ['Server', 'add_discovery', 'server', 21, '192.168.1.5', 'max_discovery', 'discovery_saved', 'Add a discovery server', 'NDI starts again: a source on the screen stops'] };
  T.ndi = null; T.caps = null; T.inPick = false; T.inKind = 'address'; T.inPlaying = ''; T.inDelay = null;
  T.midi = null; T.miForm = { action: 'opacity', bank: 0, index: 0 }; T.miLearn = false; T.miGen = 0; T.miCtls = {};
  T.scr = null; T.scrPick = null; T.scrEnd = null; T.rnd = null; T.rndForm = {}; T.stats = null; T.statsCorner = '';
  // (pages whose node waits on an answer: read every second)
  function setFast() {
    if (T.page === 'network') return !!(T.net && !T.net.why && (T.net.pending || T.net.reverting));
    if (T.page === 'controllers') return !!(T.miLearn || (T.midi && !T.midi.why && T.midi.learn && T.midi.learn.active));
    if (T.page === 'node') return !!(T.scr && !T.scr.failed && T.scr.pending);
    if (T.page === 'mapping') {
      return !!((T.mp && !T.mp.why && T.mp.status && T.mp.status.state === 'building') || (T.ov && !T.ov.why && T.ov.status && T.ov.status.state === 'combining')
        || (T.gfx && !T.gfx.why && (T.gfx.items || []).some(function (it) { return it.status && it.status.state === 'building'; })));
    }
    return false;
  }
  function endStop(t) { t = String(t || ''); return sentence(t) + (/[.!?]$/.test(t) ? '' : '.'); }

  // -- Inputs --
  function inWhy() { return isOwner() ? '' : 'The owner sets NDI up.'; }
  function inPost(body, key, said) { setSend(key, '/api/ndi', body, 'in', function (r) { T.ndi = r; T.inPick = false; return [said]; }); }
  function inNotice(d) {                     // why the node finds no source now, or ''
    if (d.setup === false) return 'NDI is not set up on this node yet.';
    if (!d.helper) return 'The NDI helper is not running: restart the node.';
    var rt = d.runtime || {};
    if (rt.loaded && !rt.problem) return '';
    return rt.present ? endStop(rt.problem || 'the NDI runtime is on the node and not loaded yet') : 'The NDI runtime is not on this node yet.';
  }
  function inPlayWords(p) {
    return ({ playing: 'on the screen', still: 'on the screen, a still picture', ready: 'starting', connecting: 'connecting',
      waiting: 'waiting for the sender', changed: 'loading it again' })[p.state] || 'on the screen';
  }
  function inSoundWords(d) {                 // what arrives of NDI sound now, in a line
    var ss = d.sound_source, p = d.playing, a = p && p.audio;
    if (!d.sound) return 'NDI pictures play without sound';
    if (ss && !(p && p.id === ss.id)) {
      if (ss.state === 'away') return ss.name + ' is not on the network now: pictures play without sound';
      if (ss.state === 'restless') return ss.name + ' keeps changing its sound: pictures play without it for now';
      if (ss.state === 'twins') return 'Two senders are named ' + ss.name + ': pictures play without sound';
      if (!p) return 'From ' + ss.name + ' at ' + ss.from + ', when an NDI picture plays';
      if (ss.state !== 'playing') return 'Connecting to ' + ss.name;
      return a && a.arriving && !a.silent ? 'From ' + ss.name + ', loudest at ' + a.level_db + ' dB' : ss.name + ' sends no sound now';
    }
    if (!p) return 'Each picture plays its own sound. No source is on the screen';
    if (!a || !a.rate) return 'The source on the screen sends no sound';
    return !a.arriving ? 'No sound arrived in the last second' : a.silent ? 'Sound arrives, and it is silent' : 'Sound arrives, loudest at ' + a.level_db + ' dB';
  }
  function inScopeWords(d) {
    if (d.setup === false || !d.helper || !(d.runtime && d.runtime.loaded)) return 'Not looking: NDI is not ' + (d.setup === false ? 'set up' : 'running') + ' on this node';
    var g = d.groups_now && d.groups_now.length ? 'In ' + (d.groups_now.length === 1 ? 'the group ' : 'the groups ') + d.groups_now.join(', ') : 'In NDI\'s default group, Public';
    var s = d.discovery_now && d.discovery_now.length ? ', asking ' + d.discovery_now.join(', ') + ' and' : ',';
    var wait = JSON.stringify(d.discovery || []) !== JSON.stringify(d.discovery_now || []) ? '. A new server is not in force yet' : '';
    return g + s + ' on the local network' + wait;
  }
  function inUseSound(src) { inPost({ action: 'sound_from', id: src.id }, 'insound', 'NDI sound now comes from ' + src.name + '.'); }
  // Play a source: what plays is replaced, so that is asked first while something is loaded
  function inPlay(s, key, from) {
    var go = function () {
      T.inPlaying = s.id;
      setSend('inplay', '/api/play', { ndi: s.id }, 'in', function () { poll(); return ['Showing ' + s.name + '.']; });
    };
    if (!isLoaded((S.status && S.status.player) || {})) { go(); return; }
    setAsk({ key: key, over: true, what: 'Show ' + s.name + '?', why: 'It takes the place of what is playing now.', yes: 'Show it', keep: 'Not now', no: 'Nothing was changed.', from: from, line: 'in' }, go);
  }
  function inAdd() {
    if (pgNa('in', inWhy())) return;
    var k = IN_KINDS[T.inKind], raw = $('nxintext').value, v = T.inKind === 'group' ? raw : raw.trim();
    if (!v.trim()) { setSaid('in', [T.inKind === 'group' ? 'Type the group\'s name first.' : 'Type the address first.', true]); return; }
    var body = { action: k[1] };
    body[k[2]] = v;
    var go = function () { setSend('inadd', '/api/ndi', body, 'in', function (r) { T.ndi = r; $('nxintext').value = ''; return [v + ' is added.']; }); };
    // (a discovery server starts NDI on the node again: a source on the screen stops, so that is asked first)
    var pl = (S.status && S.status.player) || {};
    if (T.inKind !== 'discovery' || !pl.ndi) { go(); return; }
    setAsk({ key: 'in-add', over: true, what: 'Add ' + v + '?', why: 'NDI starts again on the node: the source on the screen stops, and is started again by hand.', yes: 'Add', keep: 'Not now', no: 'Nothing was added.', from: 'nxinadd', line: 'in' }, go);
  }
  function drawInputs() {
    // (a node without the NDI input: its parts are not offered, one row says so, and the capture devices stay, D179)
    var ndi = nodeHas('inputs-ndi');
    ['nxinkindbox', 'nxintextbox', 'nxinaddrow', 'nxinpadscap', 'nxinpads', 'nxinsoundcap', 'nxinsound', 'nxinscopecap', 'nxinscope', 'nxinmore'].forEach(function (id) { $(id).hidden = !ndi; });
    if (!ndi) {
      setLine('nxinmsg', T.said.in || null);
      fillIn($('nxinsrc'), [actRow({ key: 'in-state', name: 'NDI', line: NOT_HERE })]);
      drawCaps();
      return;
    }
    var d = T.ndi, ok = !!(d && !d.why), owner = isOwner(), why = inWhy();
    setLine('nxinmsg', T.said.in || (!d ? ['Reading NDI...'] : d.why ? [d.why, true] : null));
    // Add: the kind, what is typed (an address or a name the node cannot know), then Add
    var k = IN_KINDS[T.inKind], have = ok ? d[k[6]] || (T.inKind === 'discovery' ? d.discovery || [] : []) : [], full = ok && have.length >= d[k[5]];
    var kind = $('nxinkind'), text = $('nxintext');
    if (kind.value !== T.inKind) kind.value = T.inKind;
    kind.disabled = !owner || !!T.busy.inadd;
    setText($('nxintextname'), k[0]);
    if (text.maxLength !== k[3]) text.maxLength = k[3];
    if (text.placeholder !== k[4]) text.placeholder = k[4];
    text.inputMode = T.inKind === 'address' ? 'decimal' : 'text';
    text.disabled = !owner || !ok || full || !!T.busy.inadd;
    fillIn($('nxinaddrow'), [btnRow({ key: 'in-add', name: full ? 'The list is full' : k[7], line: full ? 'At most ' + d[k[5]] + '. Remove one first.' : k[8], lineCls: 'nx-st2',
      btns: [{ t: 'Add', id: 'nxinadd', cls: 'nx-pri', na: why, off: !ok || full || !!T.busy.inadd, busy: !!T.busy.inadd, press: inAdd }] })]);
    // the senders on the network now, each with Play (and Use for sound, the Owner's, for one that sent only sound)
    var rows = [], pl = (S.status && S.status.player) || {};
    if (!ok) rows.push(actRow({ key: 'in-state', name: 'On the network', line: d ? d.why : 'Reading...', lineCls: (d ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      var note = inNotice(d) || (d.ended ? d.ended.name + ' stopped: ' + endStop(d.ended.message) : '') || (d.notice ? endStop(d.notice) : '')
        || (d.cut ? 'More senders are on the network than this list holds (' + d.max_sources + '). Add the address of one that is missing.' : '');
      var n = (d.sources || []).length;
      rows.push(actRow({ key: 'in-state', name: 'On the network', line: note || (n ? plural(n, 'source') : 'None yet. Switch NDI output on in the sending program.'), lineCls: (note ? 'nx-warn ' : '') + 'nx-st2' }));
      (d.sources || []).forEach(function (s, i) {
        var p = d.playing, mine = !!p && p.id === s.id && p.state !== 'refused' && p.state !== 'stopped';
        var isSound = d.sound_from === s.id, only = !!s.sound_only, btns = [];
        var line = ndiLine(s.name, [mine ? inPlayWords(p) : only ? 'sound only' : '', isSound ? (d.sound ? 'the sound source' : 'kept for sound') : ''], String(s.from));
        if (only && owner && !isSound) btns.push({ t: 'Use for sound', id: 'nxinuse-' + i, label: 'Use ' + s.name + ' for sound', off: !!T.busy.insound, busy: !!T.busy.insound, press: function () { inUseSound(s); } });
        // (one button a row: a sender that sent only sound is the Owner's sound source; Play of it stays in the Library)
        if (!(isSound && d.sound) && !(only && owner && !isSound)) {
          btns.push({ t: 'Play', id: 'nxinplay-' + i, cls: only ? '' : 'nx-pri', label: 'Play ' + s.name, off: !!T.busy.inplay, busy: !!T.busy.inplay && T.inPlaying === s.id,
            press: function () { inPlay(s, 'in-src-' + s.id, 'nxinplay-' + i); } });
        }
        rows.push(btnRow({ key: 'in-src-' + s.id, cls: 'nx-ndi', name: ndiSplit(s.name)[0], title: String(s.name), line: line, lineCls: 'nx-st2', btns: btns }));
      });
      if (!pl.ndi) T.inPlaying = '';
    }
    fillIn($('nxinsrc'), rows);
    // the sources pads may hold: an Operator adds one by putting it on a pad; the Owner removes one, asked first
    var here = {}, pads = [];
    (ok ? d.sources || [] : []).forEach(function (x) { here[x.id] = true; });
    (ok ? d.allowed || [] : []).forEach(function (a, i) {
      pads.push(actRow({ key: 'in-pad-' + a.id, rowCls: 'nx-ndi', name: ndiSplit(a.name)[0], title: String(a.name), line: ndiLine(a.name, here[a.id] ? 'on the network now' : 'not on the network now', a.from),
        btn: 'Remove', id: 'nxinforget-' + i, cls: 'nx-danger', label: 'Remove ' + a.name, na: why, off: !why && !!T.busy.inforget, busy: !!T.busy.inforget, press: function () {
          if (pgNa('in', inWhy())) return;
          setAsk({ key: 'in-pad-' + a.id, over: true, what: 'Remove ' + a.name + '?', why: 'Pads that hold it stop playing it until a source is chosen for them again.', yes: 'Remove', keep: 'Keep',
            no: 'Nothing was removed.', from: 'nxinforget-' + i, line: 'in' }, function () { inPost({ action: 'forget', id: a.id }, 'inforget', a.name + ' is removed.'); });
        } }));
    });
    if (!pads.length) pads.push(actRow({ key: 'in-pad-none', name: 'None yet', line: ok ? 'A source joins when it is put on a pad' : '' }));
    fillIn($('nxinpads'), pads);
    // NDI sound: none, the source on the screen, or one source for every picture (its delay only then)
    var sr = [];
    if (!ok) sr.push(actRow({ key: 'in-sound', name: 'Sound', line: '' }));
    else {
      if (T.inPick && (T.inPick.sound !== !!d.sound || T.inPick.from !== String(d.sound_from || '') || Date.now() - T.inPick.at > 60000)) T.inPick = false;
      var ss = d.sound_source, mode = T.inPick ? 'one' : !d.sound ? 'none' : d.sound_from ? 'one' : 'own', sb = !!T.busy.insound;
      var msel = selOf('nxinsoundmode', 'Where NDI sound comes from', [['none', 'No sound'], ['own', 'The source on the screen'], ['one', 'One source for every picture']], mode, function (v) {
        if (pgNa('in', inWhy())) { drawSetup(); return; }
        T.inPick = false;
        if (v === 'none') inPost({ action: 'sound', on: false }, 'insound', 'NDI pictures play without sound.');
        else if (v === 'own') inPost({ action: 'sound_from', id: '' }, 'insound', 'Each NDI picture plays its own sender\'s sound.');
        else if (d.sound_from && ss) inPost({ action: 'sound', on: true }, 'insound', 'NDI sound comes from ' + ss.name + ' again.');
        else { T.inPick = { sound: !!d.sound, from: String(d.sound_from || ''), at: Date.now() }; setSaid('in', ['Choose the sound source below.']); }
      }, sb);
      if (why) naMark(msel, why);
      sr.push(btnRow({ key: 'in-sound', name: 'Sound', cls: 'nx-advsel', line: inSoundWords(d), lineCls: 'nx-st2', ctl: msel }));
      var listed = (d.sources || []).filter(function (x) { return !x.twins; });
      var picks = (d.sound_from ? [] : [['', listed.length ? 'Choose a sender' : 'No sender on the network now']])
        .concat(listed.map(function (x) { return [String(x.id), [ndiSplit(x.name)[0], ndiLine(x.name, '', String(x.from || ''))].filter(Boolean).join(' · ') + (x.sound_only ? ', sound only' : '')]; }));
      if (d.sound_from && !listed.some(function (x) { return x.id === d.sound_from; })) picks.push([String(d.sound_from), (ss ? ndiSplit(ss.name)[0] : d.sound_from) + ' (not on the network now)']);
      var psel = selOf('nxinsoundfrom', 'The sound source', picks, d.sound_from || '', function (v) {
        if (pgNa('in', inWhy())) { drawSetup(); return; }
        var src = listed.filter(function (x) { return x.id === v; })[0];
        if (src && src.id !== d.sound_from) inUseSound(src);
      }, sb);
      if (why) naMark(psel, why);
      sr.push(offRow(btnRow({ key: 'in-soundfrom', name: 'Sound source', cls: 'nx-advsel', ctl: psel }), mode !== 'one'));
      // (the delay of one source's sound against a picture from another sender, set by ear; a picture's own is never moved)
      var range = d.sound_delay_range || [-250, 500], ms = T.inDelay !== null ? T.inDelay : d.sound_delay_ms || 0;
      var bl = el('label', 'nx-sl nx-grow', null, { for: 'nxinsounddelay' });
      var bar = el('input', null, null, { type: 'range', id: 'nxinsounddelay', min: String(range[0]), max: String(range[1]), step: '10', 'aria-label': 'Sound against the picture, in ms' });
      bar.value = String(ms);
      bar.disabled = !!why || sb;
      hand(bar, 'input', function () { setText(this.parentNode.querySelector('output'), (+this.value > 0 ? '+' : '') + this.value); });
      hand(bar, 'change', function () {
        var v = +this.value;
        T.inDelay = v;
        setSend('insound', '/api/ndi', { action: 'sound_delay', ms: v }, 'in', function (r) {
          T.ndi = r; T.inDelay = null;
          return [v ? 'The sound of an NDI picture comes ' + Math.abs(v) + ' ms ' + (v > 0 ? 'later.' : 'earlier.') : 'The sound of an NDI picture is not moved.'];
        });
      });
      bl.appendChild(bar);
      bl.appendChild(el('output', null, (ms > 0 ? '+' : '') + ms));
      sr.push(offRow(btnRow({ key: 'in-delay', name: 'Delay (ms)', cls: 'nx-advsl', ctl: bl }), !(d.sound && d.sound_from && mode === 'one')));
      if (!T.busy.insound) T.inDelay = null;
    }
    fillIn($('nxinsound'), sr);
    // where the node looks: its groups, the discovery servers it asks and the addresses it asks, each removed asked first
    var sc = [];
    if (ok) {
      sc.push(actRow({ key: 'in-scope', name: 'Looking', line: inScopeWords(d), lineCls: 'nx-st2' }));
      [['groups', 'Group', 'remove_group', 'group', 'The node stops looking in it.'],
        ['discovery_saved', 'Discovery server', 'remove_discovery', 'server', 'NDI starts again on the node: a source on the screen stops, and is started again by hand.'],
        ['addresses', 'Address to ask', 'remove_address', 'address', 'The node stops asking it for sources.']].forEach(function (g) {
        var items = g[0] === 'discovery_saved' ? d.discovery_saved || d.discovery || [] : d[g[0]] || [];
        items.forEach(function (v, i) {
          var key = 'in-' + g[3] + '-' + v, id = 'nxinrm-' + g[3] + '-' + i;
          sc.push(actRow({ key: key, name: String(v), line: g[1], btn: 'Remove', id: id, cls: 'nx-danger', label: 'Remove ' + v, na: why, off: !why && !!T.busy.inrm, busy: !!T.busy.inrm, press: function () {
            if (pgNa('in', inWhy())) return;
            setAsk({ key: key, over: true, what: 'Remove ' + v + '?', why: g[4], yes: 'Remove', keep: 'Keep', no: 'Nothing was removed.', from: id, line: 'in' }, function () {
              var b = { action: g[2] };
              b[g[3]] = v;
              inPost(b, 'inrm', v + ' is removed.');
            });
          } }));
        });
      });
    } else sc.push(actRow({ key: 'in-scope', name: 'Looking', line: '' }));
    fillIn($('nxinscope'), sc);
    drawCaps();
  }
  // the capture devices plugged in, as the node lists them
  function drawCaps() {
    var c = T.caps, cr = [];
    if (!c || c.why) cr.push(actRow({ key: 'in-cap', name: 'Capture devices', line: c ? c.why : 'Reading...', lineCls: c ? 'nx-warn' : '' }));
    else if (!(c.devices || []).length) cr.push(actRow({ key: 'in-cap', name: 'None plugged in', line: 'A USB capture device or camera' }));
    else {
      c.devices.forEach(function (x) {
        var on = !!(c.running && c.current && typeof c.current === 'object' && c.current.device === x.id);
        cr.push(actRow({ key: 'in-cap-' + x.id, name: String(x.name), line: String(x.id) + (on ? ' · on the screen' : '') }));
      });
    }
    fillIn($('nxincap'), cr);
  }
  $('nxinkind').addEventListener('change', function () { T.inKind = this.value in IN_KINDS ? this.value : 'address'; drawSetup(); });
  $('nxintext').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inAdd(); } });

  // -- Controllers --
  // what a control can be made to do (app.js MIDI_ACTIONS, the same words)
  var MIDI_ACTIONS = [['pad', 'Play a pad'], ['stop', 'Stop'], ['pause', 'Pause / resume'], ['blackout', 'Blackout on / off'], ['fadeout', 'Fade out'],
    ['fade', 'Fade out, then in (one button)'],
    ['reset', 'Reset mix'], ['opacity', 'Opacity (fader)'], ['size', 'Zoom: the size (fader)'], ['position', 'Position X (fader)'], ['position_y', 'Position Y (fader)'],
    ['rotate', 'Rotate a quarter turn'], ['flip_h', 'Mirror left to right on / off'], ['flip_v', 'Mirror top to bottom on / off'], ['overlay', 'Overlay picture on / off'],
    ['seek_back', 'Back 10 seconds'], ['seek_forward', 'Forward 10 seconds'], ['loop', 'Loop on / off'], ['mute', 'Sound off / on'], ['test_pattern', 'Test pattern on / off'],
    ['mapping_mode', 'Mapping mode on / off (needs the switch on the Mapping page)'], ['map_surface_next', 'Mapping mode: next surface'], ['map_surface_prev', 'Mapping mode: the surface before'],
    ['map_corner_next', 'Mapping mode: next corner'], ['map_corner_prev', 'Mapping mode: the corner before'], ['map_left', 'Mapping mode: nudge left'], ['map_right', 'Mapping mode: nudge right'],
    ['map_up', 'Mapping mode: nudge up'], ['map_down', 'Mapping mode: nudge down'], ['map_step', 'Mapping mode: step size (1, 10, 50)'], ['map_undo', 'Mapping mode: undo the last nudge'],
    ['map_x', 'Mapping mode: nudge left and right by turning (fader)'], ['map_y', 'Mapping mode: nudge up and down by turning (fader)'],
    ['layer_geometry', 'Geometry on / off: the controls marked "geometry" set zoom and position'],
    ['speed', 'Speed (fader)'],
    ['volume', 'Volume (fader)'], ['blackout_hold', 'Blackout while held up (fader)'],
    ['vibes', 'Vibes on / off'], ['vibes_next', 'Vibes: next shader'], ['vibes_dwell', 'Vibes: time each shader stays (fader)'],
    ['shader_speed', 'Shader: speed (fader)'], ['shader_prev', 'Shader: the one before'], ['shader_next', 'Shader: the next one']]
    .concat([1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return ['shader_control_' + n, 'Shader: control ' + n + ' of the one playing (knob)']; }))
    .concat([1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return ['shader_preset_' + n, 'Shader: preset ' + n + ' of the one playing']; }))
    .concat([['shader_hue', 'Shader: colour turn (fader)'], ['shader_brightness', 'Shader: brightness (fader)'],
      ['vibes_ambient', 'Vibes: start the set Ambient'], ['vibes_show', 'Vibes: start the set Show'],
      ['clip_prev', 'Previous clip'], ['clip_next', 'Next clip'], ['fadein', 'Fade in'],
      ['bank_pad', 'Play a pad of the controllers\' bank'], ['bank_prev', 'Controllers\' bank: the one before'], ['bank_next', 'Controllers\' bank: the next']])
    .concat([1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return ['scene_' + n, 'Room scene ' + n]; }))
    .concat([['effect_amount', 'Effect: amount (fader)'], ['effect_toggle', 'Effect on / off'], ['effect_prev', 'Effect: the one before'], ['effect_next', 'Effect: the next one'], ['clock_tap', 'Tap the tempo (node clock)'],
      ['strobe_hold', 'Strobe, while held (a pad or button; stops when you let go)'], ['strobe_rate', 'Strobe: flashes a second (fader)']])
    .concat([1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return ['effect_control_' + n, 'Effect: control ' + n + ' of the one that is on (knob)']; }))
    .concat([['code_join', 'Show a one-time guest code on the display (hold 3 seconds, let go)'],
      ['code_owner', 'Show a one-time owner code on the display (hold 3 seconds, let go)']]);
  // a control that shows an access code is the Owner's: the node refuses it to anyone else (D80)
  function miOwners(name) { return name === 'code_join' || name === 'code_owner'; }
  function miMay(a) { return isOwner() || (mayAssign() && !(a && miOwners(a.action))); }
  // (what the node does not have is not offered as a mapping, D179: Vibes, shaders, effects and the Strobe are the
  // shaders module's, the mapping mode the mapper's; a mapping already made keeps its words, miDoes)
  function miHas(name) {
    if (/^(vibes|shader_|effect_|strobe_)/.test(name)) return nodeHas('shaders');
    if (/^(mapping_mode|map_)/.test(name)) return nodeHas('mapper');
    return true;
  }
  function miChoices() { return MIDI_ACTIONS.filter(function (a) { return (isOwner() || !miOwners(a[0])) && miHas(a[0]); }); }
  function miControl(e) { return (e.kind === 'note' ? 'Note ' : e.kind === 'cc' ? 'CC ' : 'Program ') + e.number + (e.channel ? ', channel ' + e.channel : ''); }
  function miDoes(e) {
    var what = MIDI_ACTIONS.filter(function (a) { return a[0] === e.action; })[0];
    return (what ? what[1] : String(e.action)) + (e.action === 'pad' ? ' ' + 'ABC'[e.bank] + (e.index + 1) : e.action === 'bank_pad' ? ' ' + (e.index + 1) : '');
  }
  function miPost(path, body, key, said) { setSend(key, path, body, 'mi', function (r) { T.midi = r; return said ? [said] : null; }); }
  var MI_LEARN_S = 20;                      // how long the node waits for a control (midi.py LEARN_SECONDS), until it says
  function miHere() { return T.page === 'controllers' && setVisible(); }
  // A learn is this page's only from the node's yes to Learn until the page, the Setup tab or the browser tab is left;
  // then the node is told to stop (as Cancel does), so a control moved later is never mapped on coming back.
  function miLeave() {
    T.miGen++;
    if (!T.miLearn) return;
    T.miLearn = false;
    api('POST', '/api/midi/learn', { start: false }, SET_POST_MS);
  }
  function miStart() {
    var gen = T.miGen;
    setSend('milearn', '/api/midi/learn', { start: true }, 'mi', function (r) {
      T.midi = r;
      if (gen === T.miGen && miHere()) T.miLearn = true;
      else api('POST', '/api/midi/learn', { start: false }, SET_POST_MS);      // (left while it was asked: stopped again)
      return null;
    });
  }
  // a read of MIDI; while a control is learned here, the control it caught is mapped to what the form says
  function miGot(r) {
    T.midi = readOr(T.midi, r);
    if (!r.ok || !T.miLearn || T.busy.milearn) return;
    if (!miHere()) { miLeave(); return; }
    var l = r.data.learn || {};
    if (l.captured) { T.miLearn = false; miSave(l.captured); }
    else if (!l.active) { T.miLearn = false; setSaid('mi', ['Learning stopped: nothing was moved or pressed.', true]); }
  }
  function miSave(c) {
    var f = T.miForm, entry = { source: c.source, kind: c.kind, channel: 0, number: c.number, action: f.action };
    if (f.action === 'pad') entry.bank = f.bank;
    if (f.action === 'pad' || f.action === 'bank_pad') entry.index = f.index;
    miPost('/api/midi/map', { add: entry }, 'mimap', 'Mapped: ' + miControl(entry) + ' of ' + (entry.source === '*' ? 'any controller' : entry.source) + ' to ' + miDoes(entry) + '.');
  }
  function drawControllers() {
    var d = T.midi, ok = !!(d && !d.why), owner = isOwner(), learning = ok && !!(d.learn && d.learn.active);
    setLine('nxmimsg', T.said.mi || (!d ? ['Reading MIDI...'] : d.why ? [d.why, true] : null));
    // Add a mapping: what it does, the pad when it plays one, then Learn and the control moved
    var f = T.miForm, held = !ok || learning;
    var choices = miChoices().map(function (a) { return [a[0], a[1]]; });
    if (!choices.some(function (a) { return a[0] === f.action; })) f.action = 'opacity';
    var add = [btnRow({ key: 'mi-action', name: 'What it does', cls: 'nx-advsel', ctl: selOf('nxmiaction', 'What the control does', choices, f.action, function (v) { T.miForm.action = v; drawSetup(); }, held) })];
    var bsel = selOf('nxmibank', 'Bank', [['0', 'Bank A'], ['1', 'Bank B'], ['2', 'Bank C']], String(f.bank), function (v) { T.miForm.bank = parseInt(v, 10) || 0; }, held);
    var psel = selOf('nxmipad', 'Pad', Array.apply(null, Array(12)).map(function (_, i) { return [String(i), 'Pad ' + (i + 1)]; }), String(f.index), function (v) { T.miForm.index = parseInt(v, 10) || 0; }, held);
    // (the bank only for a pad of a bank; the row only for a pad: hidden otherwise)
    if (f.action !== 'pad') bsel.hidden = true;
    var prow = btnRow({ key: 'mi-pad', name: 'Pad', cls: 'nx-advsel', ctl: bsel });
    prow.appendChild(psel);
    add.push(offRow(prow, f.action !== 'pad' && f.action !== 'bank_pad'));
    var lb = !!T.busy.milearn;
    // (through remote support the node sets no control that shows an access code, D84: said before Learn)
    var learnWhy = function () {
      var m = T.midi;
      return m && !m.why && !m.enabled ? 'Switch MIDI on first.' : advRemote() && miOwners(T.miForm.action) ? 'Not through remote support: a control that shows an access code is set in the room.' : '';
    };
    var lw = ok ? learnWhy() : '';
    add.push(btnRow({ key: 'mi-learn', name: learning ? 'Move or press a control now' : 'Learn a control', lineCls: (lw ? 'nx-warn ' : '') + 'nx-st2',
      line: learning ? d.learn.seconds_left + ' s left, on any controller' : lw || 'Then move or press it within ' + MI_LEARN_S + ' s', btns: [learning
        ? { t: 'Cancel', id: 'nxmilearn', off: lb, busy: lb, press: function () { T.miLearn = false; miPost('/api/midi/learn', { start: false }, 'milearn', 'Learning stopped.'); } }
        : { t: 'Learn', id: 'nxmilearn', cls: 'nx-pri', na: lw, off: !ok || lb, busy: lb, press: function () {
          if (pgNa('mi', learnWhy())) return;
          miStart();
        } }] }));
    fillIn($('nxmiadd'), add);
    // MIDI itself: on or off (the Owner's) and the built-in map
    var mr = [];
    if (!ok) mr.push(actRow({ key: 'mi-on', name: 'MIDI', line: d ? d.why : 'Reading...', lineCls: d ? 'nx-warn' : '' }));
    else {
      var n = (d.devices || []).length;
      var line = !d.enabled ? 'Off' : n ? 'On · ' + plural(n, 'controller') + ' plugged in' : 'On · no controller plugged in';
      mr.push(btnRow({ key: 'mi-on', name: 'MIDI', line: line, lineCls: 'nx-st2', ctl: onOff('nxmion', 'MIDI', !!d.enabled, function (v) {
        if (v === !!d.enabled || pgNa('mi', owner ? '' : 'The owner switches MIDI on or off.')) return;
        miPost('/api/midi', { enabled: v }, 'mion', v ? 'MIDI is on.' : 'MIDI is off.');
      }, owner ? '' : 'The owner switches MIDI on or off.', !!T.busy.mion) }));
      mr.push(btnRow({ key: 'mi-builtin', name: 'Built-in map', line: 'Notes 36 to 71 play pads', lineCls: 'nx-st2', ctl: onOff('nxmibuiltin', 'Built-in map', !!d.builtin, function (v) {
        if (v !== !!d.builtin) miPost('/api/midi', { builtin: v }, 'mibuiltin', v ? 'The built-in map is on.' : 'The built-in map is off.');
      }, '', !!T.busy.mibuiltin) }));
    }
    fillIn($('nxmimidi'), mr);
    // each controller plugged in: what the node knows of it, its standard layout and its lights. While MIDI is off the
    // node lists no controller: the ones it last listed here, still plugged in, keep their rows, greyed, so On and Off
    // move nothing
    var cr = [], midiOff = ok && !d.enabled, here = {};
    (ok ? d.devices || [] : []).forEach(function (x) { here[x.name] = true; });
    if (ok && d.enabled) { T.miCtls = {}; (d.controllers || []).forEach(function (c) { T.miCtls[c.name] = c; }); }
    var ctls = !ok ? [] : d.enabled ? d.controllers || [] : Object.keys(T.miCtls).map(function (k) { return T.miCtls[k]; }).filter(function (c) { return here[c.name]; });
    var offSay = 'Switch MIDI on first.';
    ctls.forEach(function (c, i) {
      var nm = c.profile ? String(c.profile.name) : String(c.name), reading = c.connected ? '' : ', not reading';
      var mine = (c.controls || []).filter(function (x) { return x.origin === 'yours'; }).length;
      var layer = c.layer === 'mapping' ? '. Mapping mode is on' : c.layer ? '. Geometry is on' : '';
      var codes = (c.controls || []).some(function (x) { return (x.standard && miOwners(x.standard.action)) || (x.action && miOwners(x.action.action)); });
      cr.push(actRow({ key: 'mi-c-' + c.name, name: nm, lineCls: (midiOff || c.messages > 0 ? '' : 'nx-warn ') + 'nx-st2',
        line: midiOff ? 'MIDI is off' : (!c.profile ? 'No built-in layout' + reading + '. Map its controls above' : 'Recognized' + reading + (mine ? ', ' + plural(mine, 'control') + ' changed' : '')) + layer + (c.messages > 0 ? '' : '. Nothing received yet: move a control') }));
      if (c.profile) {
        // (the node's rule, D80 and D84: a layout with a control that shows an access code is switched by the Owner,
        // in the room)
        var stdWhy = midiOff ? offSay : codes && !owner ? 'The owner switches this layout: it has a control that shows an access code.'
          : codes && advRemote() ? 'Not through remote support: this layout has a control that shows an access code.' : '';
        cr.push(btnRow({ key: 'mi-std-' + c.name, name: 'Standard layout', line: nm, ctl: onOff('nxmistd-' + i, 'Standard layout of ' + nm, !!c.standard, function (v) {
          if (v === !!c.standard || pgNa('mi', stdWhy)) return;
          miPost('/api/midi', { controller: c.name, standard: v }, 'mistd', 'The standard layout of ' + nm + ' is ' + (v ? 'on.' : 'off.'));
        }, stdWhy, !!T.busy.mistd) }));
      }
      if (c.lights) {
        var L = c.lights, lwhy = midiOff ? offSay : '';
        cr.push(btnRow({ key: 'mi-lights-' + c.name, name: 'Lights', line: midiOff ? '' : String(L.line || '') + (L.testing ? ' Testing: each light comes on in turn.' : ''), lineCls: 'nx-st2', ctl: onOff('nxmilights-' + i, 'Lights of ' + nm, !!L.on, function (v) {
          if (v === !!L.on || pgNa('mi', lwhy)) return;
          miPost('/api/midi', { controller: c.name, lights: v }, 'milights', 'The lights of ' + nm + ' are ' + (v ? 'on.' : 'off.'));
        }, lwhy, !!T.busy.milights) }));
        // (the brightness where the controller has one, and the test sweep, only while the lights are on)
        if (L.levels) {
          cr.push(offRow(btnRow({ key: 'mi-bright-' + c.name, name: 'Brightness', cls: 'nx-advrot', ctl: segOf('nxmibright-' + i, 'Brightness of the lights of ' + nm, [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], L.brightness, function (v) {
            if (v !== L.brightness && !pgNa('mi', lwhy)) miPost('/api/midi', { controller: c.name, brightness: v }, 'milights', 'Brightness ' + v + '.');
          }, lwhy) }), !L.on));
        }
        cr.push(offRow(btnRow({ key: 'mi-test-' + c.name, name: 'Test lights', line: 'Each light comes on in turn', btns: [{ t: 'Test', id: 'nxmitest-' + i, na: lwhy, off: !lwhy && (!!L.testing || !!T.busy.mitest), busy: !!L.testing, press: function () {
          if (pgNa('mi', lwhy)) return;
          miPost('/api/midi/lights', { controller: c.name, test: true }, 'mitest', 'Each light of ' + nm + ' comes on in turn, then they go back.');
        } }] }), L.state !== 'on'));
      }
      // (the controls changed on the classic page's drawn layout, all back at once: asked first. The row stays when
      // none is changed, so a reset moves nothing)
      if (c.profile) {
        var rwhy = midiOff ? offSay : codes && advRemote() ? 'Not through remote support: this layout has a control that shows an access code.' : '';
        cr.push(actRow({ key: 'mi-reset-' + c.name, name: 'Back to the standard', line: mine ? plural(mine, 'control') + ' you changed' : 'No control changed', lineCls: 'nx-st2',
          btn: 'Reset', id: 'nxmireset-' + i, label: 'Back to the standard layout of ' + nm, na: rwhy, off: !rwhy && (!mine || !!T.busy.mireset), press: function () {
            if (pgNa('mi', rwhy)) return;
            setAsk({ key: 'mi-reset-' + c.name, over: true, what: 'Put ' + plural(mine, 'control') + ' back?', why: 'The controls you changed on ' + nm + ' do what its standard layout says again.', yes: 'Reset', keep: 'Keep mine',
              no: 'Nothing was changed.', from: 'nxmireset-' + i, line: 'mi' }, function () { miPost('/api/midi/map', { reset: { controller: c.name } }, 'mireset', nm + ' is back to the standard.'); });
          } }));
      }
    });
    if (!cr.length) cr.push(actRow({ key: 'mi-c-none', name: 'None', line: !ok ? '' : midiOff ? 'MIDI is off' : 'Plug a controller in by USB' }));
    fillIn($('nxmictl'), cr);
    // the mappings made here or on the classic page, each removed asked first, and all of them
    var map = ok ? d.map || [] : [], rows = [];
    map.forEach(function (e, i) {
      var may = miMay(e);
      rows.push(actRow({ key: 'mi-map-' + e.id, name: miControl(e) + ' to ' + miDoes(e), line: (e.source === '*' ? 'Any controller' : String(e.source)) + (may ? '' : ' · the owner\'s: it shows an access code'), lineCls: 'nx-st2',
        btn: 'Remove', id: 'nxmirm-' + i, cls: 'nx-danger', label: 'Remove ' + miControl(e) + ' to ' + miDoes(e), na: may ? '' : 'The owner removes this one: it shows an access code.', off: may && !!T.busy.mimap, press: function () {
          if (pgNa('mi', may ? '' : 'The owner removes this one: it shows an access code.')) return;
          setAsk({ key: 'mi-map-' + e.id, over: true, what: 'Remove ' + miControl(e) + ' to ' + miDoes(e) + '?', why: 'The control goes back to what it did before.', yes: 'Remove', keep: 'Keep', no: 'Nothing was removed.', from: 'nxmirm-' + i, line: 'mi' }, function () {
            miPost('/api/midi/map', { remove: e.id }, 'mimap', 'Mapping removed.');
          });
        } }));
    });
    if (map.length > 1) {
      // (an Operator's Remove all leaves the Owner's mappings that show an access code, as the node does)
      var gone = map.filter(function (e) { return miMay(e); }).length, stay = map.length - gone;
      rows.push(actRow({ key: 'mi-clear', name: 'All mappings', line: plural(gone, 'mapping') + (stay ? ' · the owner\'s ' + stay + ' stay' : ''), lineCls: 'nx-st2',
        btn: 'Remove all', id: 'nxmiclear', cls: 'nx-danger', off: !gone || !!T.busy.mimap, press: function () {
          setAsk({ key: 'mi-clear', over: true, what: 'Remove ' + (stay ? '' : 'all ') + plural(gone, 'mapping') + '?', why: 'Each control goes back to what it did before.' + (stay === 1 ? ' The owner\'s mapping that shows an access code stays.' : stay ? ' The owner\'s ' + stay + ' mappings that show an access code stay.' : ''),
            yes: 'Remove all', keep: 'Keep them', no: 'Nothing was removed.', from: 'nxmiclear', line: 'mi' }, function () {
            miPost('/api/midi/map', { clear: true }, 'mimap', stay ? plural(gone, 'mapping') + ' removed. The owner\'s stay.' : 'All mappings are removed.');
          });
        } }));
    }
    if (!rows.length) rows.push(actRow({ key: 'mi-map-none', name: 'None yet', line: ok ? 'Add a mapping at the top of this page' : '' }));
    fillIn($('nxmimap'), rows);
  }

  // -- This node --
  // (these reads carry a "why" of their own, a word of the node's: a failed read is kept apart)
  function ndKeep(old, r) { return r.ok ? r.data : old && !old.failed ? old : { failed: endStop(r.data.error || 'not read') }; }
  function ndEnd(p) { return p && typeof p.seconds_left === 'number' ? Date.now() + p.seconds_left * 1000 : null; }
  function ndRemote(what) { return advRemote() ? 'Not through remote support: ' + what : ''; }
  function scrWords(t) {                     // "1920x1080@60.00" -> "1920 x 1080 at 60 Hz"
    var m = /^(\d+)x(\d+)@(\d+\.\d\d)$/.exec(t || '');
    return m ? m[1] + ' x ' + m[2] + ' at ' + String(parseFloat(m[3])) + ' Hz' : 'The screen\'s own mode';
  }
  var RND_NAMES = { classic: 'Classic (mpv)', 'new': 'New (mctl-render)' };
  var RND_DETAIL = { auto: 'Automatic', 540: '540 lines', 720: '720 lines', output: 'The screen\'s own size' };
  var RND_FINAL = { auto: 'Automatic', full: 'The screen\'s own size', 720: '720 lines, scaled by the display' };
  var STATS_CORNERS = [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']];
  function ndNum(v) { return /^\d+$/.test(String(v)) ? parseInt(v, 10) : String(v); }
  function drawNode() {
    setLine('nxndmsg', T.said.nd || null);
    // the screen mode: tried, then kept within the node's time, or it goes back by itself
    var d = T.scr, ok = !!(d && !d.failed), sr = [], keepWhy = ndRemote('a screen mode is kept by someone who sees the screen.');
    if (!ok) sr.push(actRow({ key: 'nd-inuse', name: 'In use', line: d ? d.failed : 'Reading...', lineCls: d ? 'nx-warn' : '' }));
    else {
      var warn = d.why ? endStop(d.why) : d.note ? String(d.note) : '';
      sr.push(actRow({ key: 'nd-inuse', name: 'In use', line: (d.used ? scrWords(d.used) + (d.saved === 'auto' ? ', Automatic' : ', chosen by hand') + (warn ? '. ' + warn : '') : warn || 'Not known yet'), lineCls: (warn ? 'nx-warn ' : '') + 'nx-st2' }));
      // (the mode, then the keep: the keep row comes from a try and goes on the node's own timer, so it is a message and
      // keeps its room while nothing waits, D182)
      var p = d.pending;
      if (!(d.modes || []).length && !p) {
        sr.push(actRow({ key: 'nd-mode', name: 'Mode', line: d.connected ? 'The screen\'s modes are read each time the player starts' : 'No screen is connected. Connect one, then restart the player', lineCls: 'nx-st2' }));
      } else {
        if (T.scrPick === null || (T.scrPick !== 'auto' && !(d.modes || []).some(function (m) { return m.mode === T.scrPick; }))) T.scrPick = String(d.saved);
        var list = [['auto', 'Automatic' + (d.automatic ? ' (' + scrWords(d.automatic) + ')' : '')]].concat((d.modes || []).map(function (m) { return [String(m.mode), m.words + (m.mode === d.own ? ' (the screen\'s own)' : '')]; }));
        var msel = selOf('nxndmode', 'Screen mode', withValue(list, d.saved, scrWords(d.saved)), T.scrPick, function (v) { T.scrPick = v; drawSetup(); }, !!T.busy.scrtry || !!p);
        sr.push(btnRow({ key: 'nd-pick', name: 'Mode', cls: 'nx-advsel', ctl: msel }));
        sr.push(btnRow({ key: 'nd-mode', name: 'Try this mode', line: 'Automatic is recommended' + (d.connector ? ' · ' + d.connector : ''), lineCls: 'nx-st2', btns: [{ t: 'Try', id: 'nxndscrtry', cls: 'nx-pri',
          off: !!p || T.scrPick === String(d.saved) || !!T.busy.scrtry, busy: !!T.busy.scrtry, press: function () {
            var want = T.scrPick, words = want === 'auto' ? 'Automatic' : scrWords(want);
            var secs = d.keep_seconds || 15;
            setAsk({ key: 'nd-mode', over: true, what: 'Try ' + words + '?', why: 'The player restarts and the screen goes dark for a few seconds. ' + (advRemote()
              ? 'It is not kept through remote support: it goes back by itself after ' + secs + ' seconds.' : 'Then you have ' + secs + ' seconds to keep it, or it goes back by itself.'),
              yes: 'Try it', keep: 'Not now', no: 'The screen mode is as it was.', from: 'nxndscrtry', line: 'nd' }, function () {
              setSend('scrtry', '/api/screen', { mode: want }, 'nd', function (r) { T.scr = r; T.scrPick = null; T.scrEnd = ndEnd(r.pending); return ['Trying ' + words + '. Keep it if the picture is right.']; });
            });
          } }] }));
        var left = p && T.scrEnd ? Math.max(0, Math.ceil((T.scrEnd - Date.now()) / 1000)) : p ? p.seconds_left : 0;
        var what = p ? (p.mode === 'auto' ? 'Automatic' : scrWords(p.mode)) : '';
        sr.push(roomRow(btnRow({ key: 'nd-keep', name: p ? 'Keep ' + what + '?' : 'Keep this mode?', line: !p ? '' : p.state === 'waiting' ? 'Goes back in ' + left + ' s unless kept' : 'The player is starting with it...', lineCls: 'nx-warn nx-st2', btns: [
          { t: 'Go back now', id: 'nxndscrback', off: !p || !!T.busy.scrback, press: function () { setSend('scrback', '/api/screen/revert', {}, 'nd', function (r) { T.scr = r; T.scrEnd = null; return ['Going back to the mode before.']; }); } },
          { t: 'Keep', id: 'nxndscrkeep', cls: 'nx-pri', na: keepWhy, off: !p || p.state !== 'waiting' || !!T.busy.scrkeep, press: function () {
            if (pgNa('nd', keepWhy)) return;
            setSend('scrkeep', '/api/screen/confirm', {}, 'nd', function (r) { T.scr = r; T.scrEnd = null; return ['Kept.']; });
          } }] }), !p));
      }
    }
    fillIn($('nxndscreen'), sr);
    drawOutConn($('nxndconn'), 'nxnd', 'nd');
    // the renderer: which program draws, and the new renderer's own settings (shown only while it is chosen)
    var r = T.rnd, rok = !!(r && !r.failed), rr = [], rWhy = ndRemote('the renderer is chosen in the room.');
    if (!rok) rr.push(actRow({ key: 'nd-rnow', name: 'Drawing now', line: r ? r.failed : 'Reading...', lineCls: r ? 'nx-warn' : '' }));
    else {
      var rf = T.rndForm, use = rf.use !== undefined ? rf.use : String(r.use);
      // (New chosen where classic draws because the node cannot run it, as on a Pi 3: said here once, in plain words and
      // not as a fault, D179. A fallback at run time, mctl-render ending twice in a row and the like, and the player
      // ending mctl-render, are faults, D105. Where New cannot run, the node's reason is the line, new_why)
      var nwhy = r.new_why || (!r.available ? 'mctl-render is not built on this node' : '');
      var rnote = r.why ? 'New is chosen, and classic draws here: ' + r.why : r.switched ? 'The player ended mctl-render: ' + r.switched : nwhy ? 'The new renderer cannot run here: ' + nwhy : '';
      var rbad = (r.why && r.why !== r.new_why) || !!r.switched;
      rr.push(actRow({ key: 'nd-rnow', name: 'Drawing now', line: (RND_NAMES[r.drawing] || String(r.drawing)) + (rnote ? '. ' + endStop(rnote) : ''), lineCls: (rbad ? 'nx-warn ' : '') + 'nx-st2' }));
      if (r.profile) rr.push(actRow({ key: 'nd-tier', name: 'This node', line: String(r.profile.tier_words || r.profile.tier) + (r.profile.model ? ' · ' + r.profile.model : '') + (r.profile_note ? '. ' + r.profile_note : ''), lineCls: (r.profile_note ? 'nx-warn ' : '') + 'nx-st2' }));
      var rb = !!T.busy.rnd, pickF = function (k) { return function (v) { if (!pgNa('nd', ndRemote('the renderer is chosen in the room.'))) T.rndForm[k] = v; drawSetup(); }; };
      var usel = selOf('nxndruse', 'Renderer', (r.uses || []).map(function (u) { return [String(u), RND_NAMES[u] || String(u)]; }), use, pickF('use'), rb);
      Array.prototype.forEach.call(usel.options, function (o) {
        if (o.value !== 'new' || !nwhy || r.use === 'new') return;
        o.disabled = true;
        o.textContent = 'New (mctl-render, not on this node)';
      });
      if (rWhy) naMark(usel, rWhy);
      rr.push(btnRow({ key: 'nd-ruse', name: 'Renderer', cls: 'nx-advsel', ctl: usel }));
      var isNew = use === 'new';
      var dsel = selOf('nxndrdetail', 'Picture detail inside', (r.details || []).map(function (v) { return [String(v), RND_DETAIL[v] || String(v)]; }), rf.detail !== undefined ? rf.detail : String(r.detail), pickF('detail'), rb);
      if (rWhy) naMark(dsel, rWhy);
      rr.push(offRow(btnRow({ key: 'nd-rdetail', name: 'Picture detail', cls: 'nx-advsel', ctl: dsel }), !isNew));
      var src = r.sources || null;
      if (src && src.cap >= 1) {
        var counts = [['auto', 'Automatic: ' + src['default']]];
        for (var n = 1; n <= src.cap; n++) counts.push([String(n), plural(n, 'source')]);
        var ssel = selOf('nxndrsources', 'Sources the new renderer plays at once', counts, rf.sources !== undefined ? rf.sources : src.chosen === null ? 'auto' : String(src.chosen), pickF('sources'), rb);
        if (rWhy) naMark(ssel, rWhy);
        rr.push(offRow(btnRow({ key: 'nd-rsources', name: 'Sources', cls: 'nx-advsel', ctl: ssel }), !isNew));
      }
      if (r.finals) {
        var fsel = selOf('nxndrfinal', 'Final picture', r.finals.map(function (v) { return [String(v), RND_FINAL[v] || String(v)]; }), rf.final !== undefined ? rf.final : String(r.final), pickF('final'), rb);
        if (rWhy) naMark(fsel, rWhy);
        rr.push(offRow(btnRow({ key: 'nd-rfinal', name: 'Final picture', cls: 'nx-advsel', ctl: fsel }), !isNew));
      }
      var changed = Object.keys(rf).length > 0;
      rr.push(btnRow({ key: 'nd-rapply', name: 'Use these settings', line: 'The player restarts with them', btns: [{ t: 'Use', id: 'nxndruse-go', cls: 'nx-pri', na: rWhy, off: !changed || rb, busy: rb, press: function () {
        if (pgNa('nd', ndRemote('the renderer is chosen in the room.'))) return;
        var want = { use: use, detail: ndNum(rf.detail !== undefined ? rf.detail : r.detail) };
        if (r.finals) want.final = ndNum(rf.final !== undefined ? rf.final : r.final);
        if (src && src.cap >= 1) { var sv = rf.sources !== undefined ? rf.sources : src.chosen === null ? 'auto' : src.chosen; want.sources = sv === 'auto' ? 'auto' : parseInt(sv, 10); }
        setAsk({ key: 'nd-rapply', over: true, what: 'Restart the player?', why: 'The screen goes dark for a few seconds while the player starts with ' + (RND_NAMES[use] || use) + '.', yes: 'Restart', keep: 'Not now',
          no: 'The renderer is as it was.', from: 'nxndruse-go', line: 'nd' }, function () {
          setSend('rnd', '/api/renderer', want, 'nd', function (x) { T.rnd = x; T.rndForm = {}; return ['Saved. The player is restarting.']; });
        });
      } }] }));
    }
    fillIn($('nxndrender'), rr);
    // the stats on the output: a debugging overlay, off by itself after a while
    var st = T.stats, sok = !!(st && !st.failed), xr = [], sWhy = ndRemote('the stats are turned on in the room.');
    if (!sok) xr.push(actRow({ key: 'nd-stats', name: 'Show stats', line: st ? st.failed : 'Reading...', lineCls: st ? 'nx-warn' : '' }));
    else {
      var corner = T.statsCorner || String(st.corner || 'tl'), cname = (STATS_CORNERS.filter(function (c) { return c[0] === corner; })[0] || STATS_CORNERS[0])[1];
      var mins = Math.max(1, Math.round((st.seconds_left || 0) / 60));
      var words2 = st.on ? 'On, ' + cname.toLowerCase() + (st.hidden ? ', hidden for now: ' + st.hidden : '') + '. Off by itself in ' + plural(mins, 'minute') : 'For checking a node, never for a show';
      var sb2 = !!T.busy.stats;
      xr.push(btnRow({ key: 'nd-stats', name: 'Show stats', line: words2, lineCls: 'nx-st2', ctl: onOff('nxndstats', 'Show stats on the output', !!st.on, function (v) {
        if (v === !!st.on || pgNa('nd', ndRemote('the stats are turned on in the room.'))) return;
        var body = { on: v };
        if (v) body.corner = corner;
        setSend('stats', '/api/stats-overlay', body, 'nd', function (x) { T.stats = x; return [v ? 'The stats are on the output.' : 'The stats are off.']; });
      }, sWhy, sb2) }));
      var csel = selOf('nxndcorner', 'Corner for the stats', STATS_CORNERS, corner, function (v) {
        if (pgNa('nd', ndRemote('the stats are turned on in the room.'))) { drawSetup(); return; }
        T.statsCorner = v;
        if (st.on) setSend('stats', '/api/stats-overlay', { on: true, corner: v }, 'nd', function (x) { T.stats = x; T.statsCorner = ''; return ['The stats moved.']; });
        else drawSetup();
      }, sb2);
      if (sWhy) naMark(csel, sWhy);
      xr.push(btnRow({ key: 'nd-corner', name: 'Corner', cls: 'nx-advsel', ctl: csel }));
    }
    fillIn($('nxndstats'), xr);
  }

  // ---- Setup, Advanced: Mapping and graphics, and Other nodes (D172) ----
  // The last two pages of the Advanced list, drawn as the six above (D169, D170): rows that do not apply are
  // hidden, what the node knows is a menu, Add stands at the top, and what interrupts the output, removes something or
  // untrusts a node asks in place first, naming it. What is drawn by hand stays on the classic pages, one row away.
  //   Mapping and graphics, an Operator's and the Owner's: the mapping (GET /api/mapper; POST /api/mapper {action: on,
  //   edit, save, load, delete, remove, show, source}; POST /api/mapper/remote {allow}, the Owner's), the masks (GET
  //   /api/overlay; POST /api/overlay {add, on}, {on}, {mask, mask_on}, {remove}) and the graphics (GET /api/graphics;
  //   POST /api/graphics {id, on}, {all: false}; POST /api/graphics/remote {allow}, the Owner's). The corners on the
  //   display, new surfaces, grids, names and order (the classic mapping page), the mask order (Shape, Picture) and the
  //   graphics editor (text, logos, place, motion, logo files) are the classic pages'.
  //   Other nodes, the Owner's, not through remote support: GET /api/nodes (on opening, after a change of trust and
  //   on Look again only, as a read may start a scan, D127), POST /api/nodes/discovery {on}; GET /api/fleet; POST
  //   /api/fleet/accept {on}, /api/fleet/list {list, sig}, /api/fleet/accepted/look {id}, /api/fleet/accepted {id,
  //   carry, typed}, /api/fleet/accepted/remove {id}, /api/fleet/remove {id}, /api/fleet/allow {n, epoch, typed},
  //   /api/fleet/allow/by {by}.
  var MP_OFF = 'Projection mapping is off on this node. The owner switches it on under Setup.';
  var MP_STATE = { off: 'Mapping is off', building: 'Preparing the mapped picture...', on: 'Mapping is on', editing: 'Outlines on the display' };
  var MP_TYPES = { quad: 'Four corners', triangle: 'Triangle', grid: 'Grid' };
  T.mp = null; T.ov = null; T.gfx = null; T.mpMask = ''; T.mpEdit = false; T.mpWant = -1; T.mpGen = 0;
  T.fleet = null; T.otNodes = null; T.otNodesWant = false; T.otPick = ''; T.otLook = null; T.otCarry = ''; T.otAllow = ''; T.otAllowShown = null; T.otGen = 0;

  // -- Mapping and graphics --
  function mpOn() { return (!T.mods || modOn('mapper')) && !(T.mp && !T.mp.why && T.mp.enabled === false); }
  function mpOff() { return mpOn() ? '' : MP_OFF; }
  function mpOwner() { return isOwner() ? '' : 'The owner switches it.'; }
  function mpPost(body, key, said) { setSend(key, '/api/mapper', body, 'mp', function (r) { T.mp = r; return [said]; }); }
  function ovPost(body, key, said) { setSend(key, '/api/overlay', body, 'mp', function (r) { T.ov = r; return [said]; }); }
  function gfxPost(body, key, said) { setSend(key, '/api/graphics', body, 'mp', function (r) { T.gfx = r; return [said]; }); }
  function mpGot(r) {
    T.mp = readOr(T.mp, r);
    var on = !!(r.ok && r.data.edit && r.data.edit.on);
    if (r.ok && !on) T.mpEdit = false;
    // (an On asked here whose answer was lost, a timeout: the node's read says it took it, so they are this page's)
    else if (on && T.mpWant === T.mpGen && mpHere()) T.mpEdit = true;
  }
  function mpHere() { return T.page === 'mapping' && setVisible(); }
  // The outlines on the display are this page's from its On (asked, or the node's read after it) until the page, the
  // Setup tab or the browser tab is left, the page reloaded or closed, or another page opened (a row to the classic
  // panel, another node): then they are turned off again, as Off does, so the room is never left with them over the
  // show. The Off is sent with keepalive, so it goes out while the page goes away (the same headers as api()). Outlines
  // turned on elsewhere (the classic page, a controller's mapping mode) are left as they are, and the row says so.
  // Not covered (PANEL.md): a role taken away meanwhile (the node refuses a Guest's Off) and a lost connection.
  function mpOffNow() {
    try {
      fetch('/api/mapper', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' },
        body: JSON.stringify({ action: 'edit', on: false }) }).catch(function () {});
    } catch (e) { /* no fetch: nothing more can be done as the page goes */ }
  }
  function mpLeave() {
    var asked = T.mpWant === T.mpGen;
    T.mpGen++;
    T.mpWant = -1;
    if (!T.mpEdit && !asked) return;
    T.mpEdit = false;
    mpOffNow();
  }
  function mpEditPost(v) {
    var gen = T.mpGen;
    T.mpWant = v ? gen : -1;
    setSend('mpedit', '/api/mapper', { action: 'edit', on: v }, 'mp', function (r) {
      T.mp = r;
      if (!v) T.mpEdit = false;
      else if (gen === T.mpGen && mpHere()) T.mpEdit = true;
      else mpOffNow();       // (left while it was asked: off again)
      return [v ? 'The outlines are on the display.' : 'The outlines are off.'];
    });
  }
  function mpSave() {
    var d = T.mp;
    if (!d || d.why || pgNa('mp', mpOff())) return;
    var name = $('nxmpname').value.trim();
    if (!name) { setSaid('mp', ['Type a name for the mapping first.', true]); return; }
    var go = function () { setSend('mpsave', '/api/mapper', { action: 'save', name: name }, 'mp', function (r) { T.mp = r; $('nxmpname').value = ''; return [name + ' is saved.']; }); };
    if ((d.sets || []).indexOf(name) < 0) { go(); return; }
    setAsk({ key: 'mp-save', over: true, what: 'Replace ' + name + '?', why: 'The saved mapping of that name becomes the mapping in use now.', yes: 'Replace', keep: 'Keep it',
      no: 'Nothing was saved.', from: 'nxmpsave', line: 'mp' }, go);
  }
  function ovWords(d) {                      // the masks in a line, as the classic card says them
    var st = d.status || {}, n = st.count || 0;
    if (st.state === 'combining') return 'Combining...';
    if (st.state === 'error') return endStop(st.message || 'the masks could not be combined');
    if (!d.on) return (d.masks || []).length ? 'The masks are off' : 'No masks yet';
    var line = st.state === 'on' && n ? plural(n, 'mask') + ' on' : 'Nothing is shown';
    return st.message ? line + ': ' + st.message : line;
  }
  function gfxWords(it) {
    var s = it.status || {};
    if (s.state === 'error') return s.message || 'It could not be drawn';
    if (s.state === 'building') return 'Drawing...';
    if (s.state === 'held') return s.message || 'Held back while a code is on the screen';
    return s.state === 'on' ? 'On the screen' : 'Off';
  }
  function drawMapping() {
    // (a node without projection mapping: its parts are not offered and one row says so; masks and graphics stay, D179)
    var noMp = !nodeHas('mapper');
    ['nxmpnamebox', 'nxmpsetscap', 'nxmpsets', 'nxmpsurfcap', 'nxmpsurf', 'nxmpmore'].forEach(function (id) { $(id).hidden = noMp; });
    var d = noMp ? null : T.mp, ok = !!(d && !d.why), on = ok && mpOn(), offWhy = ok && !on ? MP_OFF : '', ow = mpOwner();
    setLine('nxmpmsg', T.said.mp || (noMp ? null : !d ? ['Reading the mapping...'] : d.why ? [d.why, true] : null));
    // at the top: Save the mapping as the name typed, and Add a mask from the Library's PNGs
    var sets = ok ? d.sets || [] : [], lim = ok && d.limits ? d.limits.sets : 0;
    $('nxmpname').disabled = !on || !!T.busy.mpsave;
    var ov = T.ov, ook = !!(ov && !ov.why), masks = ook ? ov.masks || [] : [];
    var free = ook ? (ov.choices || []).filter(function (n) { return !masks.some(function (m) { return m.file === n; }); }) : [];
    var full = ook && masks.length >= ov.max;
    if (free.indexOf(T.mpMask) < 0) T.mpMask = free[0] || '';
    var top = noMp ? [] : [btnRow({ key: 'mp-save', name: 'Save mapping', line: !ok ? '' : on ? 'As the name above. ' + sets.length + ' of ' + lim + ' saved' : 'Projection mapping is off on this node',
      lineCls: 'nx-st2', btns: [{ t: 'Save', id: 'nxmpsave', cls: 'nx-pri', na: offWhy, off: !ok || !!T.busy.mpsave, busy: !!T.busy.mpsave, press: mpSave }] })];
    var mpick = selOf('nxmpmaskpick', 'Picture for the new mask', free.length && !full ? free.map(function (n) { return [n, n]; })
      : [['', !ook ? 'Reading...' : full ? 'The masks are full' : 'No PNG left in the Library']], T.mpMask, function (v) { T.mpMask = v; drawSetup(); }, !free.length || full || !!T.busy.ovadd);
    top.push(btnRow({ key: 'mp-maskpick', name: 'Mask picture', cls: 'nx-advsel', ctl: mpick }));
    var addLine = full ? 'At most ' + ov.max + '. Remove one first.' : !ook ? '' : ov.on || !masks.length ? 'It goes on the output at once, transparent where the picture shows'
      : 'Added on, shown once the masks are on';
    top.push(btnRow({ key: 'mp-maskadd', name: 'Add a mask', line: addLine, lineCls: 'nx-st2',
      btns: [{ t: 'Add', id: 'nxmpmaskadd', cls: 'nx-pri', off: !T.mpMask || full || !!T.busy.ovadd, busy: !!T.busy.ovadd, press: function () {
        var file = T.mpMask, b = { add: file };
        if (!file) return;
        if (!masks.length) b.on = true;         // (the first mask: shown at once, as the classic card adds it)
        ovPost(b, 'ovadd', file + ' is added to the masks.');
      } }] }));
    fillIn($('nxmpadd'), top);
    // the mapping: its state, on or off, the outlines on the display, and the Owner's switch for controllers
    var mr = [];
    if (noMp) mr.push(actRow({ key: 'mp-state', name: 'Projection mapping', line: NOT_HERE }));
    else if (!ok) mr.push(actRow({ key: 'mp-state', name: 'State', line: d ? d.why : 'Reading...', lineCls: (d ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      var st = d.status || {}, rc = d.controllers || {}, warn = st.state === 'error';
      var line = (!on ? 'Off on this node' : st.state === 'error' ? 'Problem: ' + endStop(st.message) : MP_STATE[st.state] || String(st.state))
        + ' · screen ' + d.screen[0] + ' x ' + d.screen[1] + ' · ' + plural(d.surfaces.length, 'surface');
      if (on && rc.mode) { warn = true; line = 'A controller is adjusting the mapping, ' + rc.step + ' px a step. It ends ' + Math.ceil((rc.seconds_left || 0) / 60) + ' min after the last nudge'; }
      else if (d.reshaped && d.made_at) { warn = true; line = 'Made on a ' + d.made_at[0] + ' x ' + d.made_at[1] + ' screen, another shape: check each surface on the screen'; }
      mr.push(actRow({ key: 'mp-state', name: 'State', line: line, lineCls: (warn ? 'nx-warn ' : '') + 'nx-st2' }));
      mr.push(btnRow({ key: 'mp-on', name: 'Mapping', line: 'The picture bent onto the surfaces', lineCls: 'nx-st2', ctl: onOff('nxmpon', 'Mapping', !!d.on, function (v) {
        if (v === !!d.on || pgNa('mp', mpOff())) return;
        var go = function () { mpPost({ action: 'on', on: v }, 'mpon', v ? 'The mapping is on.' : 'The mapping is off.'); };
        if (v) { go(); return; }
        setAsk({ key: 'mp-on', over: true, what: 'Turn the mapping off?', why: 'The picture goes back to the whole screen at once, unbent.', yes: 'Turn off', keep: 'Keep it on',
          no: 'The mapping is as it was.', from: 'nxmpon', line: 'mp' }, go);
      }, offWhy, !!T.busy.mpon) }));
      var eon = !!(d.edit && d.edit.on);
      var eline = !eon ? 'On the display: each surface outlined over the picture, to place it' : T.mpEdit ? 'On the display from here: turned off when this page is left'
        : 'On the display, turned on elsewhere: left on when this page is left. Off turns them off';
      mr.push(btnRow({ key: 'mp-edit', name: 'Outlines', line: eline, lineCls: (eon && !T.mpEdit ? 'nx-warn ' : '') + 'nx-st2', ctl: onOff('nxmpedit', 'Outlines on the display', eon, function (v) {
        if (v === !!(d.edit && d.edit.on) || pgNa('mp', mpOff())) return;
        if (!v) { mpEditPost(false); return; }
        setAsk({ key: 'mp-edit', over: true, what: 'Show the outlines on the display?', why: 'They are drawn over the picture in the room until they are turned off, or this page is left.',
          yes: 'Show them', keep: 'Not now', no: 'Nothing was changed.', from: 'nxmpedit', line: 'mp' }, function () { mpEditPost(true); });
      }, offWhy, !!T.busy.mpedit) }));
      mr.push(btnRow({ key: 'mp-remote', name: 'Controllers', line: 'May adjust it: a MIDI controller or OSC enters mapping mode and nudges corners', lineCls: 'nx-st2', ctl: onOff('nxmpremote', 'Controllers may adjust the mapping', !!rc.allow, function (v) {
        if (v === !!rc.allow || pgNa('mp', mpOff() || mpOwner())) return;
        setSend('mpremote', '/api/mapper/remote', { allow: v }, 'mp', function (r) { T.mp = r; return [v ? 'A MIDI controller or OSC can now enter mapping mode.' : 'Controllers cannot change the mapping.']; });
      }, offWhy || ow, !!T.busy.mpremote) }));
    }
    fillIn($('nxmpmap'), mr);
    // the saved mappings, each loaded or deleted after a question
    var sr = [];
    if (!ok) sr.push(actRow({ key: 'mp-sets', name: 'Saved mappings', line: '' }));
    else if (!sets.length) sr.push(actRow({ key: 'mp-sets', name: 'None yet', line: 'Save the mapping at the top of the page' }));
    sets.forEach(function (n, i) {
      var key = 'mp-set-' + n, sb = !!T.busy.mpset;
      sr.push(btnRow({ key: key, name: String(n), line: 'Saved mapping', cls: 'nx-stack', btns: [
        { t: 'Load', id: 'nxmpload-' + i, label: 'Load ' + n, na: offWhy, off: sb, press: function () {
          if (pgNa('mp', mpOff())) return;
          setAsk({ key: key, over: true, what: 'Load ' + n + '?', why: 'It takes the place of the ' + plural(d.surfaces.length, 'surface') + ' in use now' + (d.on ? ', on the wall at once' : '') + '. Save them first to keep them.',
            yes: 'Load', keep: 'Not now', no: 'The mapping is as it was.', from: 'nxmpload-' + i, line: 'mp' }, function () { mpPost({ action: 'load', name: n }, 'mpset', n + ' is loaded.'); });
        } },
        { t: 'Delete', id: 'nxmpdel-' + i, cls: 'nx-danger', label: 'Delete ' + n, na: offWhy, off: sb, press: function () {
          if (pgNa('mp', mpOff())) return;
          setAsk({ key: key, over: true, what: 'Delete the saved mapping ' + n + '?', why: 'The mapping in use stays as it is.', yes: 'Delete', keep: 'Keep it',
            no: 'Nothing was deleted.', from: 'nxmpdel-' + i, line: 'mp' }, function () { mpPost({ action: 'delete', name: n }, 'mpset', n + ' is deleted.'); });
        } }] }));
    });
    fillIn($('nxmpsets'), sr);
    // the surfaces: each removed after a question, shown or hidden (hidden asked while the mapping is on), and what it
    // shows where the node's renderer plays more than one source (chosen on This node)
    var sf = [], have = ok ? Math.max(1, d.sources || 1) : 1;
    var multi = ok && (have > 1 || d.surfaces.some(function (s) { return (s.source || 1) > 1; }));
    if (!ok) sf.push(actRow({ key: 'mp-surf', name: 'Surfaces', line: '' }));
    else if (!d.surfaces.length) sf.push(actRow({ key: 'mp-surf', name: 'None yet', line: 'Surfaces are drawn in the classic panel, below' }));
    (ok ? d.surfaces : []).forEach(function (s, i) {
      var mine = s.source || 1, kind = (MP_TYPES[s.type] || String(s.type)) + (s.type === 'grid' ? ' ' + s.cols + ' x ' + s.rows : '');
      sf.push(btnRow({ key: 'mp-s-' + s.id, name: String(s.name), line: kind + (multi ? ' · Source ' + mine : ''), lineCls: 'nx-st2', btns: [{ t: 'Remove', id: 'nxmprm-' + i, cls: 'nx-danger',
        label: 'Remove ' + s.name, na: offWhy, off: !!T.busy.mprm, busy: !!T.busy.mprm, press: function () {
          if (pgNa('mp', mpOff())) return;
          setAsk({ key: 'mp-s-' + s.id, over: true, what: 'Remove ' + s.name + '?', why: 'Its corners are lost' + (d.on && s.on ? ', and its part of the picture goes from the wall at once.' : '.'),
            yes: 'Remove', keep: 'Keep it', no: 'Nothing was removed.', from: 'nxmprm-' + i, line: 'mp' }, function () { mpPost({ action: 'remove', id: s.id }, 'mprm', s.name + ' is removed.'); });
        } }] }));
      sf.push(btnRow({ key: 'mp-show-' + s.id, name: 'Shown', line: s.on ? 'On the wall while the mapping is on' : 'Hidden', ctl: onOff('nxmpshow-' + i, 'Show ' + s.name, !!s.on, function (v) {
        if (v === !!s.on || pgNa('mp', mpOff())) return;
        var go = function () { mpPost({ action: 'show', id: s.id, on: v }, 'mpshow', s.name + (v ? ' is shown.' : ' is hidden.')); };
        if (v || !d.on) { go(); return; }
        setAsk({ key: 'mp-show-' + s.id, over: true, what: 'Hide ' + s.name + '?', why: 'Its part of the picture goes dark on the wall at once.', yes: 'Hide', keep: 'Keep it',
          no: 'Nothing was changed.', from: 'nxmpshow-' + i, line: 'mp' }, go);
      }, offWhy, !!T.busy.mpshow) }));
      if (!multi) return;
      var ch = [];
      for (var k = 1; k <= Math.max(have, mine); k++) ch.push([String(k), 'Source ' + k + (k === 1 ? ' (the player)' : '') + (k > have ? ', not running now' : '')]);
      var ssel = selOf('nxmpsrc-' + i, 'What ' + s.name + ' shows', ch, String(mine), function (v) {
        if (pgNa('mp', mpOff())) { drawSetup(); return; }
        if (+v === mine) return;
        var go = function () { mpPost({ action: 'source', id: s.id, source: +v }, 'mpsrc', s.name + ' shows Source ' + v + '.'); };
        if (!d.on) { go(); return; }
        setAsk({ key: 'mp-src-' + s.id, over: true, what: 'Show Source ' + v + ' on ' + s.name + '?', why: 'Its part of the picture on the wall changes at once.', yes: 'Show it', keep: 'Keep',
          no: 'Nothing was changed.', from: 'nxmpsrc-' + i, line: 'mp' }, go);
      }, !!T.busy.mpsrc);
      if (offWhy) naMark(ssel, offWhy);
      sf.push(btnRow({ key: 'mp-src-' + s.id, name: 'Shows', cls: 'nx-advsel', ctl: ssel }));
    });
    fillIn($('nxmpsurf'), sf);
    // the masks: all on or off (off asked), each removed after a question, each on or off
    var mk = [];
    if (!ook) mk.push(actRow({ key: 'mp-ov', name: 'Masks', line: ov ? ov.why : 'Reading...', lineCls: (ov ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      mk.push(btnRow({ key: 'mp-ov', name: 'Masks', line: ovWords(ov), lineCls: ((ov.status || {}).state === 'error' ? 'nx-warn ' : '') + 'nx-st2', ctl: onOff('nxmpovon', 'Masks', !!ov.on, function (v) {
        if (v === !!ov.on || !masks.length) return;
        var go = function () { ovPost({ on: v }, 'ovon', v ? 'The masks are on.' : 'The masks are off.'); };
        if (v) { go(); return; }
        setAsk({ key: 'mp-ov', over: true, what: 'Turn the masks off?', why: 'Light falls again, at once, where the masks kept it off.', yes: 'Turn off', keep: 'Keep them on',
          no: 'The masks are as they were.', from: 'nxmpovon', line: 'mp' }, go);
      }, '', !masks.length || !!T.busy.ovon) }));
      if (!masks.length) mk.push(actRow({ key: 'mp-m-none', name: 'None yet', line: (ov.choices || []).length ? 'Add one at the top of the page' : 'Add a PNG to the Library first' }));
      masks.forEach(function (m, i) {
        mk.push(btnRow({ key: 'mp-m-' + m.file, name: (i + 1) + '. ' + m.file, line: m.missing ? 'Not in the Library' : i ? 'Drawn over the one before' : 'The first mask', lineCls: m.missing ? 'nx-warn' : '',
          btns: [{ t: 'Remove', id: 'nxmpmrm-' + i, cls: 'nx-danger', label: 'Remove ' + m.file, off: !!T.busy.ovrm, busy: !!T.busy.ovrm, press: function () {
            setAsk({ key: 'mp-m-' + m.file, over: true, what: 'Take ' + m.file + ' out of the masks?', why: 'The picture stays in the Library.', yes: 'Remove', keep: 'Keep',
              no: 'Nothing was removed.', from: 'nxmpmrm-' + i, line: 'mp' }, function () { ovPost({ remove: m.file }, 'ovrm', m.file + ' is out of the masks.'); });
          } }] }));
        mk.push(btnRow({ key: 'mp-mo-' + m.file, name: 'Shown', ctl: onOff('nxmpmask-' + i, 'Mask ' + m.file, !!m.on, function (v) {
          if (v === !!m.on) return;
          var go = function () { ovPost({ mask: m.file, mask_on: v }, 'ovmask', m.file + (v ? ' is on.' : ' is off.')); };
          var only = ov.on && masks.filter(function (x) { return x.on; }).length === 1;
          if (v || !only) { go(); return; }
          setAsk({ key: 'mp-mo-' + m.file, over: true, what: 'Turn ' + m.file + ' off?', why: 'It is the only mask shown: light falls again, at once, where it kept it off.', yes: 'Turn off', keep: 'Keep it on',
            no: 'The masks are as they were.', from: 'nxmpmask-' + i, line: 'mp' }, go);
        }, '', !!T.busy.ovmask) }));
      });
    }
    fillIn($('nxmpmasks'), mk);
    // the graphics: Hide all (no question: it is the emergency), each shown or hidden, and the Owner's switch for OSC
    var g = T.gfx, gok = !!(g && !g.why), gr = [];
    if (!gok) gr.push(actRow({ key: 'mp-g', name: 'Graphics', line: g ? g.why : 'Reading...', lineCls: (g ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      var items = g.items || [], shown = g.on ? items.filter(function (it) { return it.on && (it.status || {}).state !== 'error'; }).length : 0;
      var head = !g.available ? 'The picture helper is not running on this node, so text and logos cannot be drawn' : shown ? plural(shown, 'graphic') + ' on the screen'
        : !g.on && items.some(function (it) { return it.on; }) ? 'Hidden with Hide all. Show one to bring them back' : items.length ? 'Nothing on the screen' : 'No graphics yet';
      gr.push(btnRow({ key: 'mp-g', name: 'Graphics', line: head, lineCls: (!g.available ? 'nx-warn ' : '') + 'nx-st2', btns: [{ t: 'Hide all', id: 'nxmpgfxhide', cls: 'nx-danger',
        off: !shown || !!T.busy.gfxall, busy: !!T.busy.gfxall, press: function () { gfxPost({ all: false }, 'gfxall', 'Every graphic is hidden.'); } }] }));
      if (!items.length) gr.push(actRow({ key: 'mp-g-none', name: 'None yet', line: 'Text and logos are made in the graphics editor, below' }));
      items.forEach(function (it) {
        var on = !!(it.on && g.on);
        gr.push(btnRow({ key: 'mp-g-' + it.id, name: String(it.name), line: (it.kind === 'logo' ? 'Logo' : 'Text') + ' · ' + gfxWords(it), lineCls: ((it.status || {}).state === 'error' ? 'nx-warn ' : '') + 'nx-st2',
          ctl: onOff('nxmpgfx-' + it.slot, 'Show ' + it.name, on, function (v) { if (v !== on) gfxPost({ id: it.id, on: v }, 'gfx', it.name + (v ? ' is shown.' : ' is hidden.')); }, '', !!T.busy.gfx) }));
      });
      gr.push(btnRow({ key: 'mp-g-remote', name: 'OSC text', line: 'Controllers may push text: OSC sets the text of a graphic', lineCls: 'nx-st2', ctl: onOff('nxmpgfxremote', 'Controllers may push text', !!g.controllers_text, function (v) {
        if (v === !!g.controllers_text || pgNa('mp', mpOwner())) return;
        setSend('gfxremote', '/api/graphics/remote', { allow: v }, 'mp', function () { return [v ? 'OSC can now put a line of text on the screen.' : 'OSC can no longer put text on the screen.']; });
      }, ow, !!T.busy.gfxremote) }));
    }
    fillIn($('nxmpgfx'), gr);
  }
  $('nxmpname').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); mpSave(); } });

  // -- Other nodes --
  // (the states of mctl/fleet.py's announcement; any other is said in the node's own words, its detail)
  var OT_LOOK = { announcing: 'On: this node tells other nodes it is here, and looks for them', off: 'Off: this node neither tells other nodes it is here nor looks for them' };
  function otLookWords(dv) {
    if (dv.on && dv.state === 'off') return 'On: starting';                  // (just switched on: the node announces within seconds)
    if (OT_LOOK[dv.state] && (dv.state === 'off') === !dv.on) return OT_LOOK[dv.state];
    return (dv.on ? 'On. ' : 'Off. ') + endStop(dv.detail || String(dv.state || ''));
  }
  // the trust between nodes as read: not on this node (404), or over plain http (403: hand-overs need https)
  function otFleetGot(r) {
    if (r.status === 404) return { gone: true, why: 'Nodes that open each other are not on this node.' };
    if (r.status === 403 && /secure connection/.test(String(r.data.error || ''))) {
      return { gone: true, https: true, why: 'Nodes that open each other work over the secure connection only: open this node\'s https address.' };
    }
    return readOr(T.fleet && !T.fleet.gone ? T.fleet : null, r);
  }
  // (said as what happens to a person who comes over, as the classic page says it)
  var OT_THERE = { full: 'Someone from here keeps their role there', live: 'Someone from here runs the show there, not settings', none: 'Someone from here needs its PIN' };
  var OT_HERE = { full: 'Someone from it keeps their role here', live: 'Someone from it runs the show here, not settings', none: 'Someone from it needs this node\'s PIN' };
  var OT_CARRY = [['full', 'They keep their role (an Owner there is an Owner here)'], ['live', 'They run the show, not settings (Operator at most)'], ['none', 'They need this node\'s PIN']];
  // A fingerprint asked of a node, and what was typed, are this page's only until it, the Setup tab or the panel is
  // left. (Not when the browser tab is only hidden: the fingerprint is read on the other node's own panel, often in
  // another tab, and nothing runs on the node meanwhile.)
  function otForget() { T.otGen++; T.otLook = null; T.otCarry = ''; $('nxotprint').value = ''; }
  function otLeave() { otForget(); T.otPick = ''; T.otAllow = ''; T.otAllowShown = null; $('nxotallowprint').value = ''; }
  function otAgain() { T.otNodesWant = true; }     // (the nodes on the network are read again with the next read)
  function otTrusted(f) {                    // the nodes trusted here: on the signed list, or accepted by fingerprint
    var me = f.self && f.self.id, rows = [], seen = {}, acc = {};
    ((f.list && f.list.nodes) || []).forEach(function (n) { if (n.id !== me && !seen[n.id]) { seen[n.id] = true; rows.push({ id: n.id, name: String(n.name || 'a node'), how: 'On the fleet list. ' + (OT_THERE[n.carry] || '') }); } });
    (f.accepted || []).forEach(function (n) { acc[n.id] = true; if (!seen[n.id]) { seen[n.id] = true; rows.push({ id: n.id, name: String(n.name || 'a node'), how: 'Accepted by its fingerprint. ' + (OT_HERE[n.carry] || '') }); } });
    rows.forEach(function (n) { n.accepted = !!acc[n.id]; });
    return { rows: rows, seen: seen, me: me };
  }
  function drawOtherNodes() {
    var f = T.fleet, fok = !!(f && !f.why), nd = T.otNodes, nok = !!(nd && !nd.why);
    setLine('nxotmsg', T.said.ot || (!f ? ['Reading...'] : f.why ? [f.why, !f.gone] : null));
    var t = fok ? otTrusted(f) : { rows: [], seen: {}, me: null }, got = {};
    var cands = (nok ? nd.nodes || [] : []).filter(function (n) {
      if (!nodeId(n.id) || n.id === t.me || t.seen[n.id] || n.https !== true || got[n.id]) return false;
      got[n.id] = true;
      return true;
    });
    if (T.otPick && !got[T.otPick]) { T.otPick = ''; otForget(); }
    var look = T.otLook && T.otLook.id === T.otPick ? T.otLook : null, dv = nok ? nd.discovery || {} : {};
    // Add a node: one found on this network that answers over a secure connection, its fingerprint asked of it and
    // typed back as read on its own panel, and what someone from it gets here
    var none = !f || !nd ? 'Looking...' : !fok ? (f.https ? 'Needs the secure connection' : f.gone ? 'Not on this node' : 'This node could not say') : !nok ? 'This node could not say' : !dv.on ? 'Looking for other nodes is off' : 'None waiting to be trusted';
    var psel = selOf('nxotpick', 'A node on this network', cands.length ? [['', 'Choose a node']].concat(cands.map(function (n) { return [n.id, String(n.name || 'a node') + ' (' + nodeWhere(n) + ')']; })) : [['', none]],
      T.otPick, function (v) { T.otPick = v; otForget(); drawSetup(); }, !fok || !cands.length || !!T.busy.otlook || !!T.busy.ottrust);
    var add = [btnRow({ key: 'ot-pick', name: 'Found', cls: 'nx-advsel', ctl: psel })];
    add.push(btnRow({ key: 'ot-ask', name: 'Ask the node', line: look ? 'Type it below as ' + look.name + '\'s own panel shows it. If they differ, stop: it is not that node'
      : 'For its fingerprint, over the checked connection', lineCls: (look ? 'nx-warn ' : '') + 'nx-st2',
      btns: [{ t: 'Ask', id: 'nxotask', cls: 'nx-pri', off: !T.otPick || !!T.busy.otlook, busy: !!T.busy.otlook, press: function () {
        var id = T.otPick;
        if (!id) return;
        otForget();
        var gen = T.otGen;
        setSend('otlook', '/api/fleet/accepted/look', { id: id }, 'ot', function (r) {
          if (gen !== T.otGen || T.page !== 'others' || T.otPick !== id) return null;      // (another node chosen, or the page left, meanwhile)
          T.otLook = { id: id, name: String(r.name || 'that node'), print: String(r.fingerprint || '') };
          return [T.otLook.name + ' gave its fingerprint. Compare it with ' + T.otLook.name + '\'s own panel.'];
        });
      } }] }));
    add.push(actRow({ key: 'ot-print', name: 'It says', line: look ? look.print : '', lineCls: 'nx-fp' }));
    fillIn($('nxotadd'), add);
    $('nxotprint').disabled = !look || !!T.busy.ottrust;
    var csel = selOf('nxotcarry', 'When someone from it opens this node', [['', 'Choose']].concat(OT_CARRY), T.otCarry, function (v) { T.otCarry = v; drawSetup(); }, !look || !!T.busy.ottrust);
    var tr = [btnRow({ key: 'ot-carry', name: 'Someone from it', cls: 'nx-advsel', ctl: csel })];
    tr.push(btnRow({ key: 'ot-trust', name: 'Trust it', line: look && T.otCarry ? OT_HERE[T.otCarry] : 'Type its fingerprint and choose above first', lineCls: 'nx-st2',
      btns: [{ t: 'Trust', id: 'nxottrustgo', cls: 'nx-pri', off: !look || !T.otCarry || !!T.busy.ottrust, busy: !!T.busy.ottrust, press: function () {
        var l = T.otLook, typed = $('nxotprint').value;
        if (!l || !T.otCarry) return;
        if (!typed.trim()) { setSaid('ot', ['Type the fingerprint ' + l.name + '\'s own panel shows first.', true]); return; }
        setSend('ottrust', '/api/fleet/accepted', { id: l.id, carry: T.otCarry, typed: typed }, 'ot', function () { otForget(); T.otPick = ''; otAgain(); return [l.name + ' is trusted here now.']; });
      } }] }));
    fillIn($('nxottrust'), tr);
    // this node: what the node warns of, its own fingerprint, accepting devices from other nodes (off asked) and the list
    var sr = [];
    if (!fok) sr.push(actRow({ key: 'ot-notes', name: 'Nodes that open each other', line: f ? f.why : 'Reading...', lineCls: (f && !f.gone ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      var notes = (Array.isArray(f.banner) ? f.banner : []).map(function (b) { return String(b.text || '') + '. If that was not you, remove that node below, then allow again what it removed.'; });
      if (f.removed_from_cluster) notes.push('Another node removed this node from the cluster. It works on its own, and other nodes ask for its PIN.');
      if (f.deny_problem) notes.push('The list of removed nodes has a problem: ' + endStop(f.deny_problem));
      if (f.list_problem) notes.push(endStop(f.list_problem));
      // (one notice a row, each read whole, as the classic page lists them; an unchanged list is drawn as it was)
      if (!notes.length) sr.push(actRow({ key: 'ot-notes', name: 'Notices', line: 'None', lineCls: 'nx-whole' }));
      notes.forEach(function (n, i) { sr.push(actRow({ key: 'ot-note-' + i, name: notes.length > 1 ? 'Notice ' + (i + 1) : 'Notice', line: n, lineCls: 'nx-warn nx-whole' })); });
      sr.push(actRow({ key: 'ot-self', name: 'Fingerprint', line: f.self && f.self.fingerprint ? String(f.self.fingerprint) : 'None yet', lineCls: 'nx-fp' }));
      sr.push(btnRow({ key: 'ot-accept', name: 'Accept devices', line: 'From other nodes: ' + (f.accept ? 'a device signed in on a node trusted here opens this node without its PIN' : 'none; every device pairs here with this node\'s own PIN'),
        lineCls: 'nx-st2', ctl: onOff('nxotaccept', 'Accept devices from other nodes', !!f.accept, function (v) {
          if (v === !!f.accept) return;
          var go = function () { setSend('otaccept', '/api/fleet/accept', { on: v }, 'ot', function () { return [v ? 'This node accepts devices from the nodes it trusts.' : 'This node no longer accepts devices from other nodes.']; }); };
          if (v) { go(); return; }
          setAsk({ key: 'ot-accept', over: true, what: 'Stop accepting devices from other nodes?', why: 'Every device that came here from another node is signed out now.', yes: 'Stop accepting', keep: 'Keep',
            no: 'Nothing was changed.', from: 'nxotaccept', line: 'ot' }, go);
        }, '', !!T.busy.otaccept) }));
      var held = f.list;
      sr.push(btnRow({ key: 'ot-list', name: 'Fleet list', line: held ? '"' + String(held.name || 'The fleet list') + '", serial ' + held.serial + (held.issued ? ', signed ' + held.issued : '') + ', naming ' + plural((held.nodes || []).length, 'node')
        : 'None loaded. Sign one on your own computer with your root, then load its two files', lineCls: 'nx-st2',
        btns: [{ t: 'Load', id: 'nxotload', off: !!T.busy.otlist, busy: !!T.busy.otlist, press: function () { $('nxotfile').click(); } }] }));
    }
    fillIn($('nxotself'), sr);
    // looking for other nodes (off asked: it also stops this node telling others it is here), and the nodes seen
    var lr = [];
    if (!nok) lr.push(actRow({ key: 'ot-look', name: 'Looking', line: nd ? nd.why : 'Reading...', lineCls: (nd ? 'nx-warn ' : '') + 'nx-st2' }));
    else {
      lr.push(btnRow({ key: 'ot-look', name: 'Looking', line: otLookWords(dv), lineCls: (OT_LOOK[dv.state] || (dv.on && dv.state === 'off') ? '' : 'nx-warn ') + 'nx-st2',
        ctl: onOff('nxotdisc', 'Looking for other nodes', !!dv.on, function (v) {
          if (v === !!dv.on) return;
          var go = function () { setSend('otdisc', '/api/nodes/discovery', { on: v }, 'ot', function () { otAgain(); return [v ? 'This node looks for other nodes now.' : 'This node no longer looks for other nodes.']; }); };
          if (v) { go(); return; }
          setAsk({ key: 'ot-look', over: true, what: 'Stop looking for other nodes?', why: 'This node also stops telling other nodes it is here.', yes: 'Stop', keep: 'Keep looking',
            no: 'Nothing was changed.', from: 'nxotdisc', line: 'ot' }, go);
        }, '', !!T.busy.otdisc) }));
    }
    var seenN = nok ? (nd.nodes || []).length : 0;
    lr.push(btnRow({ key: 'ot-seen', name: 'On this network', line: !nok ? '' : (dv.on ? plural(seenN, 'other node') + (nd.scanning ? ', still looking' : '') : 'Not looking') + (nd.error ? '. ' + endStop(nd.error) : ''),
      lineCls: 'nx-st2', btns: [{ t: 'Look again', id: 'nxotagain', off: !!T.asked.otn, busy: !!T.asked.otn, press: function () { otAgain(); setLoad(false); drawSetup(); } }] }));
    fillIn($('nxotlook'), lr);
    // the nodes trusted here: Remove from this cluster (asked), and Stop trusting here (asked) for one accepted here
    var tl = [];
    if (!fok) tl.push(actRow({ key: 'ot-trusted', name: 'Trusted nodes', line: '' }));
    else if (!t.rows.length) tl.push(actRow({ key: 'ot-trusted', name: 'None yet', line: 'A node is trusted when it is on a fleet list you signed, or accepted here by its fingerprint', lineCls: 'nx-st2' }));
    t.rows.forEach(function (n, i) {
      var key = 'ot-n-' + n.id, btns = [];
      if (n.accepted) btns.push({ t: 'Stop trusting', id: 'nxotstop-' + i, label: 'Stop trusting ' + n.name + ' here', off: !!T.busy.otstop, busy: !!T.busy.otstop, press: function () {
        setAsk({ key: key, over: true, what: 'Stop trusting ' + n.name + ' here?', why: 'Devices that came here from it are signed out here. Other nodes are not told.', yes: 'Stop trusting', keep: 'Keep',
          no: 'Nothing was changed.', from: 'nxotstop-' + i, line: 'ot' }, function () {
          setSend('otstop', '/api/fleet/accepted/remove', { id: n.id }, 'ot', function () { otAgain(); return [n.name + ' is no longer trusted here.']; });
        });
      } });
      btns.push({ t: 'Remove', id: 'nxotrm-' + i, cls: 'nx-danger', label: 'Remove ' + n.name + ' from this cluster', off: !!T.busy.otrm, busy: !!T.busy.otrm, press: function () {
        setAsk({ key: key, over: true, what: 'Remove ' + n.name + ' from this cluster?', why: 'Every node in this cluster refuses it, and every device it carried is signed out everywhere.', yes: 'Remove', keep: 'Keep',
          no: 'Nothing was removed.', from: 'nxotrm-' + i, line: 'ot' }, function () {
          setSend('otrm', '/api/fleet/remove', { id: n.id }, 'ot', function (r) {
            var k = r && typeof r.signed_out === 'number' ? r.signed_out : 0;
            otAgain();
            return [n.name + ' was removed from this cluster. ' + (k === 1 ? '1 device it carried was' : k + ' devices it carried were') + ' signed out here.'];
          });
        });
      } });
      tl.push(btnRow({ key: key, name: n.name, line: n.how, lineCls: 'nx-st2', cls: 'nx-stack', btns: btns }));
    });
    fillIn($('nxottrusted'), tl);
    // removed from this cluster: Allow again (a removal picked from a menu, its fingerprint typed back), each removal,
    // and Allow again everything a node removed (asked)
    var removed = fok && Array.isArray(f.removed) ? f.removed : [], rmById = {};
    removed.forEach(function (x) { rmById[String(x.n)] = x; });
    if (!rmById[T.otAllow]) T.otAllow = removed.length ? String(removed[0].n) : '';
    // (the fingerprint typed is for the removal picked: any change of the pick, by hand or by a read, empties it)
    if (T.otAllowShown !== null && T.otAllowShown !== T.otAllow) $('nxotallowprint').value = '';
    T.otAllowShown = T.otAllow;
    var asel = selOf('nxotallowpick', 'The removed node to allow again', removed.length ? removed.map(function (x) { return [String(x.n), String(x.name || 'a node')]; }) : [['', fok ? 'None removed' : '']],
      T.otAllow, function (v) { T.otAllow = v; drawSetup(); }, !removed.length || !!T.busy.otallow);
    fillIn($('nxotallow'), [btnRow({ key: 'ot-allowpick', name: 'Removed node', cls: 'nx-advsel', ctl: asel })]);
    $('nxotallowprint').disabled = !removed.length || !!T.busy.otallow;
    var rr = [btnRow({ key: 'ot-allowgo', name: 'Allow again', line: 'Here: it opens this node again once it is on the fleet list or accepted again', lineCls: 'nx-st2',
      btns: [{ t: 'Allow', id: 'nxotallowgo', cls: 'nx-pri', off: !removed.length || !!T.busy.otallow, busy: !!T.busy.otallow, press: function () {
        var fl = T.fleet, x = (fl && !fl.why && Array.isArray(fl.removed) ? fl.removed : []).filter(function (r) { return String(r.n) === T.otAllow; })[0];
        var typed = $('nxotallowprint').value;
        if (!x) return;
        if (!typed.trim()) { setSaid('ot', ['Type the fingerprint ' + String(x.name || 'that node') + '\'s own panel shows first.', true]); return; }
        setSend('otallow', '/api/fleet/allow', { n: x.n, epoch: x.epoch, typed: typed }, 'ot', function () {
          T.otAllow = ''; $('nxotallowprint').value = '';
          return [String(x.name || 'That node') + ' is allowed again here. It opens this node again once it is on the fleet list or accepted again.'];
        });
      } }] })];
    var peers = [];
    removed.forEach(function (x) {
      var by = String(x.by || 'an Owner');
      rr.push(actRow({ key: 'ot-rm-' + x.n, name: String(x.name || 'a node'), line: x.from_peer ? 'Removed by ' + by + ', another node' : 'Removed here by ' + by, lineCls: 'nx-st2' }));
      if (x.from_peer && x.by && peers.indexOf(x.by) < 0) peers.push(x.by);
    });
    peers.forEach(function (by, i) {
      rr.push(btnRow({ key: 'ot-by-' + by, name: by, line: 'Everything it removed, allowed again on this node only', lineCls: 'nx-st2', cls: 'nx-stack', btns: [{ t: 'Allow again', id: 'nxotallowby-' + i,
        off: !!T.busy.otallowby, busy: !!T.busy.otallowby, press: function () {
          setAsk({ key: 'ot-by-' + by, over: true, what: 'Allow again everything ' + by + ' removed?', why: 'Each node it removed may open this node again once it is trusted here.', yes: 'Allow again', keep: 'Keep',
            no: 'Nothing was changed.', from: 'nxotallowby-' + i, line: 'ot' }, function () {
            setSend('otallowby', '/api/fleet/allow/by', { by: by }, 'ot', function () { return ['Everything ' + by + ' removed is allowed again here.']; });
          });
        } }] }));
    });
    fillIn($('nxotremoved'), rr);
  }
  // the fleet list: its two files chosen together, within the node's sizes (mctl/fleetlist.py: the list at most 65536
  // bytes, the signature at most 2048 characters of base64); one that replaces a held list is asked, the question
  // saying what this list says of itself (the node checks its signature on loading)
  $('nxotfile').addEventListener('change', function () {
    var files = Array.prototype.slice.call(this.files || []);
    this.value = '';
    var json = files.filter(function (x) { return /\.json$/i.test(x.name); }), sig = files.filter(function (x) { return /\.sig$/i.test(x.name); });
    if (json.length !== 1 || sig.length !== 1) { setSaid('ot', ['Choose the two files together: fleet.json and fleet.sig.', true]); return; }
    if (json[0].size > 65536 || sig[0].size > 2048) { setSaid('ot', ['Those files are larger than a fleet list can be.', true]); return; }
    Promise.all([json[0].text(), sig[0].text()]).then(function (txt) {
      if (T.page !== 'others') return;
      var go = function () {
        setSend('otlist', '/api/fleet/list', { list: txt[0], sig: txt[1] }, 'ot', function (r) {
          var l = r && r.list;
          otAgain();
          return [l ? 'The fleet list "' + String(l.name || '') + '", serial ' + l.serial + ', is loaded.' : 'The fleet list is loaded.'];
        });
      };
      var held = T.fleet && !T.fleet.why && T.fleet.list;
      if (!held) { go(); return; }
      var nw = null;
      try { nw = JSON.parse(txt[0]); } catch (e) { nw = null; }
      var what = nw && typeof nw === 'object' && nw.serial !== undefined ? '"' + String(nw.name || 'A fleet list') + '", serial ' + nw.serial + (nw.issued ? ', signed ' + nw.issued : '')
        + (Array.isArray(nw.nodes) ? ', naming ' + plural(nw.nodes.length, 'node') : '') : '';
      setAsk({ key: 'ot-list', over: true, what: 'Load ' + json[0].name + '?', why: (what ? 'It says it is ' + what + '. ' : '') + 'The node checks its signature first. It takes the place of "' + String(held.name || 'the fleet list') + '", serial '
        + held.serial + ': a node on that one and not on this one is no longer trusted here.',
        yes: 'Load', keep: 'Keep the old one', no: 'The fleet list is as it was.', from: 'nxotload', line: 'ot' }, go);
    }, function () { setSaid('ot', ['Those files could not be read. Choose them again.', true]); });
  });

  // ---- the back key (D163) ----
  // A Setup page and each popup is one step of this tab's history: the phone's back key closes the popup on top,
  // then the page, back to the Setup list, and only then leaves the panel. The steps are the panel's own (history
  // state, the address as it is), so a reload and the /#classic links are as before. A popup that does not close at
  // the key (a save on its way) keeps its step. Whenever popups open or close, by any route and any number at once,
  // and on loading the page, the steps are made to match what is open (hsync), so the key never has a step that
  // does nothing.
  var SHEET_CLOSE = { nxnodes: 'nxnodesclose', nxpadsheet: 'nxpadcancel', nxitem: 'nxitemclose', nxsppaste: 'nxspcancel', nxfxsheet: 'nxfxclose', nxstrobesheet: 'nxstrobeclose', nxshsound: 'nxshsoundclose',
    nxscsheet: 'nxsccancel', nxpjctl: 'nxpjctlclose', nxpjform: 'nxpjcancel', nxpjnames: 'nxpjnamescancel', nxpsform: 'nxpscancel', nxgpform: 'nxgpcancel', nxlocked: 'nxlockedclose',
    nxasksheet: 'nxasklater' };
  var H = { skip: 0, then: [], restore: null, order: [], gen: 0 };
  function hst() { var s = history.state; return s && s.nx ? s : { nx: 1, page: null, open: [] }; }
  function hput(st, push, url) { try { history[push ? 'pushState' : 'replaceState'](st, '', url || location.href); } catch (e) { /* the steps are as they were */ } }
  function hlater(fn) { if (H.skip) H.then.push(fn); else fn(); }
  function hrun() { var t = H.then; H.then = []; t.forEach(function (f) { f(); }); }
  // n steps back, the panel's own: what waits for them runs when they are done (or after a second, if the browser had
  // no such steps to go back)
  function hback(n) {
    n = n || 1;
    H.skip++;
    var me = ++H.gen;
    history.go(-n);
    setTimeout(function () { if (H.skip && H.gen === me) { H.skip = 0; hrun(); } }, 1000);
  }
  function hSheets() { return Array.prototype.filter.call(document.querySelectorAll('.nx-sheet'), function (s) { return !s.hidden; }); }
  // the popups open now, in the order they opened
  function hOpen() {
    var now = hSheets().map(function (s) { return s.id; });
    H.order = H.order.filter(function (id) { return now.indexOf(id) >= 0; }).concat(now.filter(function (id) { return H.order.indexOf(id) < 0; }));
    return H.order.slice();
  }
  // the steps above the page's as the popups open now: back past those that are no longer open, then one step for
  // each popup opened since
  function hsync() {
    hlater(function () {
      var st = hst(), have = st.open || [], want = hOpen(), k = 0;
      while (k < have.length && k < want.length && have[k] === want[k]) k++;
      if (k < have.length) { hback(have.length - k); hlater(hsync); return; }
      for (var i = k; i < want.length; i++) hput({ nx: 1, page: st.page, open: want.slice(0, i + 1) }, true);
    });
  }
  // the tab's address, with the page's step kept on Setup
  function hTab(tab) {
    hlater(function () {
      var st = history.state && history.state.nx ? history.state : null;
      if (tab !== 'setup' && st && st.page) { hback(1 + (st.open || []).length); hlater(function () { hput(null, false, '#' + tab); }); return; }
      if (tab === 'setup' && T.page && !(st && st.page)) { hput(null, false, '#' + tab); hput({ nx: 1, page: T.page, open: [] }, true); return; }
      hput(st && tab === 'setup' ? st : null, false, '#' + tab);
    });
  }
  function hPage(p) {                       // a page opened: its step, or the place of the page that was open
    hlater(function () { var st = hst(); hput({ nx: 1, page: p, open: st.open || [] }, !st.page); });
  }
  // the page closed: its step and those of its popups (closed with it) are taken back
  function hPageGone() { hlater(function () { var st = hst(); if (st.page) { H.order = []; hback(1 + (st.open || []).length); } }); }
  var hObs = typeof MutationObserver === 'function' ? new MutationObserver(function () { hsync(); }) : null;
  if (hObs) Array.prototype.forEach.call(document.querySelectorAll('.nx-sheet'), function (s) { hObs.observe(s, { attributes: true, attributeFilter: ['hidden'] }); });
  window.addEventListener('popstate', function () {
    if (H.skip) { H.skip--; if (!H.skip) hrun(); return; }
    var st = hst(), open = st.open || [];
    hSheets().reverse().forEach(function (sh) {
      if (open.indexOf(sh.id) >= 0) return;
      var b = $(SHEET_CLOSE[sh.id]);
      if (b && !b.disabled) b.click();
    });
    if (S.tab === 'setup') {
      if (T.page && !st.page) setClose(true);
      else if (st.page && st.page !== T.page) setOpen(st.page, null, true);
    }
    hsync();                                // (a popup that stayed keeps its step; one the step names that is not open loses it)
  });
  // (loaded again, with a step for a popup that is not open now: back to the step of the page)
  (function () { var st = history.state; if (st && st.nx && st.page) H.restore = st.page; if (st && st.nx && (st.open || []).length) hsync(); })();

  // ---- A device asks to join (D176) -------------------------------------------------------------
  // On an Owner's panel only. The node's status lists the requests that wait ("asks": for an Owner, never through
  // remote support) and how the recent ones ended. A waiting request is never put in front of the Owner by itself:
  // the status line shows a notice in its own room ("iPhone asks to join · Number 47", Open), laid over its words so
  // nothing moves, and the node button carries the word Join. The notice takes no focus and no press, so a held
  // Strobe, a pad or a key goes on as it was. Open (or the entry in the Nodes sheet) opens the sheet from the top, with
  // the focus on its heading, a guard against a tap for AJ_GUARD_MS and the keys still down swallowed until let go:
  // who asks (the name, the browser and the network, as the node says them), the number, Guest, Operator and Owner,
  // Refuse, and Stop requests (15 min, or Off). Owner asks once more, in the place of its row; it is not offered for a
  // device that asked over http:// while owner access is https-only (the node refuses it too). The sheet holds the one
  // request it was opened for: when that one ends (answered here or by another Owner, cancelled, run out), the sheet
  // closes and the status line says how it ended; another waiting request is the notice again, to be opened afresh.
  // POST /api/access/asks/answer {id, answer: view | live | full | refuse}, /api/access/asks/pause, .../switch {on}.
  var AJ_GUARD_MS = 800, AJ_QUIET_MS = 4000;
  var AJ = { cur: null, mine: {}, busy: false, confirm: null, from: null, shown: 0, btns: null, swallow: {}, quiet: 0, quietTimer: null, told: {} };
  var AJ_ROLES = [['view', 'Guest', ''], ['live', 'Operator', 'Play, Library and Control'], ['full', 'Owner', 'Everything, with Setup']];
  function pad2(n) { n = Math.max(0, Math.min(99, +n || 0)); return (n < 10 ? '0' : '') + n; }
  function ajList() { var a = S.status && S.status.asks; return !S.connect && !S.away && isOwner() && a && Array.isArray(a.open) ? a.open.filter(function (r) { return r && typeof r.id === 'string'; }) : []; }
  function ajDone(id) {
    var a = S.status && S.status.asks, d = a && Array.isArray(a.done) ? a.done : [];
    for (var i = d.length - 1; i >= 0; i--) if (d[i] && d[i].id === id) return d[i];
    return null;
  }
  // what a Guest may do, in the words of the Guests row of Users and access: it follows the lock on guest controls
  function ajGuestLine() { return guestsLocked() ? 'Watch only' : 'Watch, and presets, pads, projectors'; }
  // how a request ended, as the status line says it
  function ajWords(d, name) {
    var who = String((d && d.name) || name || 'The device'), by = String((d && d.by) || 'An Owner');
    if (!d) return who + ' is no longer asking.';
    if (d.how === 'let in') return by + ' let ' + who + ' in as ' + roleWord(d.role) + '.';
    if (d.how === 'refused') return by + ' refused ' + who + '.';
    if (d.how === 'expired') return 'No Owner answered ' + who + ' in time.';
    if (d.how === 'not collected' || d.how === 'removed') return who + ' was let in but did not connect, so it was removed.';
    if (d.how === 'switched off') return 'Ask to join was switched off, so ' + who + ' was not let in.';
    if (d.how === 'stopped') return 'Requests to join were stopped, so ' + who + ' was not let in.';
    return who + ' stopped asking.';
  }
  // the notice in the status line and the word on the node button: no focus, no layout of their own
  function ajNote(list) {
    var note = $('nxasknote'), n = list.length, wait = AJ.quiet - Date.now(), err = $('nxstatus').classList.contains('nx-err');
    ajTell(list);
    if (!n || wait > 0 || err) {
      if (!note.hidden) {
        // (the focus on Open goes to the node button, which still carries the word, rather than to nothing)
        if (note.contains(document.activeElement)) $('nxnode').focus({ preventScroll: true });
        note.hidden = true;
      }
      // (what the sheet's end said is read first: the notice comes back over the line after AJ_QUIET_MS)
      if (n && !AJ.quietTimer) AJ.quietTimer = setTimeout(function () { AJ.quietTimer = null; ajNote(ajList()); }, wait + 50);
    }
    else {
      setText($('nxasknotew'), n === 1 ? String(list[0].name || 'A device') + ' asks to join · Number ' + pad2(list[0].number) : n + ' devices ask to join');
      if (note.hidden) note.hidden = false;
    }
    var j = $('nxnodesask');
    if (j) {
      setText(j, n ? (n === 1 ? '1 device asks to join: Open' : n + ' devices ask to join: Open') : 'No device asks to join');
      j.disabled = !n;
    }
  }
  // A screen reader hears each request once, politely (#nxasktell, outside the notice, so hiding the notice for the
  // status line's words says nothing again); a poll that brings the same requests says nothing.
  function ajTell(list) {
    var fresh = list.filter(function (r) { return !AJ.told[r.id]; }), keep = {};
    list.forEach(function (r) { keep[r.id] = true; });
    AJ.told = keep;
    if (!fresh.length) return;
    $('nxasktell').textContent = fresh.length === 1 ? String(fresh[0].name || 'A device') + ' asks to join, number ' + pad2(fresh[0].number) + '.'
      : fresh.length + ' devices ask to join.';
  }
  // the buttons, made once: the three roles, the second question for Owner, Refuse, Stop requests
  function ajBuild() {
    if (AJ.btns) return AJ.btns;
    var box = $('nxaskroles'), b = { roles: {} };
    AJ_ROLES.forEach(function (x) {
      var btn = el('button', 'nx-btn nx-askrole', null, { type: 'button', id: 'nxask' + x[0] });
      btn.appendChild(el('b', null, x[1]));
      btn.appendChild(el('i', null, x[2]));
      btn.addEventListener('click', function () { if (x[0] === 'full') ajConfirm(); else ajAnswer(x[0]); });
      box.appendChild(btn);
      b.roles[x[0]] = btn;
    });
    var q = el('div', 'nx-hd nx-allrow nx-ask', null, { role: 'group', 'aria-label': 'Let this device in as an Owner?', id: 'nxaskownerq', hidden: 'hidden' });
    b.yes = el('button', 'nx-btn nx-danger', 'Let in', { type: 'button', id: 'nxaskowneryes' });
    var w = el('span', 'nx-q');
    w.appendChild(el('b', null, 'Let this device in as an Owner?'));
    w.appendChild(el('i', null, 'It can do everything, including Setup.'));
    b.keep = el('button', 'nx-btn nx-keep', 'Keep', { type: 'button', id: 'nxaskownerkeep' });
    q.appendChild(b.yes); q.appendChild(w); q.appendChild(b.keep);
    box.insertBefore(q, b.roles.full);
    b.q = q;
    b.yes.addEventListener('click', function () {
      if (!AJ.confirm || Date.now() - AJ.confirm.at < ASK_GUARD_MS) return;
      ajConfirmEnd();
      ajAnswer('full');
    });
    b.keep.addEventListener('click', function () { ajConfirmEnd(true); cSay($('nxaskmsg'), 'Not let in as an Owner.'); });
    $('nxaskrefuse').addEventListener('click', function () { ajAnswer('refuse'); });
    $('nxaskpause').addEventListener('click', function () { ajStop('pause'); });
    $('nxaskoff').addEventListener('click', function () { ajStop('off'); });
    $('nxasklater').addEventListener('click', function () { ajClose(); });
    sheetKeys($('nxasksheet'), function () { if (AJ.confirm) { ajConfirmEnd(true); cSay($('nxaskmsg'), 'Not let in as an Owner.'); } else ajClose(); });
    AJ.btns = b;
    return b;
  }
  function ajBusy() {
    var b = ajBuild(), cur = AJ.cur, off = AJ.busy;
    b.roles.view.disabled = off; b.roles.live.disabled = off;
    b.roles.full.disabled = off || !(cur && cur.owner);
    b.yes.disabled = off; b.keep.disabled = off;
    $('nxaskrefuse').disabled = off; $('nxaskpause').disabled = off; $('nxaskoff').disabled = off;
  }
  function ajGuarded() { return !AJ.cur || AJ.busy || Date.now() - AJ.shown < AJ_GUARD_MS; }
  function ajConfirm() {
    var b = ajBuild();
    if (ajGuarded() || !AJ.cur.owner) return;
    var me = AJ.confirm = { at: Date.now(), timer: null };
    me.timer = setTimeout(function () { if (AJ.confirm === me) { ajConfirmEnd(true); cSay($('nxaskmsg'), 'Not let in as an Owner.'); } }, ASK_MS);
    b.roles.full.hidden = true;
    b.q.hidden = false;
    cSay($('nxaskmsg'), '');
    b.keep.focus({ preventScroll: true });
  }
  function ajConfirmEnd(focus) {
    var b = ajBuild(), had = !!AJ.confirm;
    if (AJ.confirm) clearTimeout(AJ.confirm.timer);
    AJ.confirm = null;
    b.q.hidden = true;
    b.roles.full.hidden = false;
    if (had && focus && !b.roles.full.disabled) b.roles.full.focus({ preventScroll: true });
  }
  // the sheet, for the oldest waiting request; only from Open or the Nodes sheet's entry
  function ajOpen() {
    var list = ajList(), sheet = $('nxasksheet');
    if (!list.length || !sheet.hidden || AJ.busy) return;
    var b = ajBuild(), cur = AJ.cur = list[0];
    setText($('nxaskname'), String(cur.name || 'Device'));
    setText($('nxaskwhat'), String(cur.browser || 'A browser') + ' · ' + String(cur.where || ''));
    setText($('nxasknum'), pad2(cur.number));
    cSay($('nxaskmsg'), '');
    ajConfirmEnd();
    ajFill(list);
    AJ.swallow = {};
    Object.keys(U.down).forEach(function (k) { if (k.charAt(0) === 'k') AJ.swallow[k.slice(1)] = true; });   // (the key that pressed Open is still down)
    AJ.shown = Date.now();
    AJ.from = document.activeElement;
    sheet.hidden = false;
    sheet.classList.add('nx-guard');
    setTimeout(function () { sheet.classList.remove('nx-guard'); }, AJ_GUARD_MS);
    $('nxaskhead').focus({ preventScroll: true });
    ajNote(list);
  }
  // what changes on the sheet while it is open: how many wait, what a Guest may do, whether Owner is offered
  function ajFill(list) {
    var b = ajBuild(), cur = AJ.cur;
    setText($('nxaskof'), (Math.max(0, list.indexOf(cur)) + 1) + ' of ' + Math.max(1, list.length));
    setText(b.roles.view.querySelector('i'), ajGuestLine());
    setText(b.roles.full.querySelector('i'), cur.owner ? 'Everything, with Setup' : 'Not for a device that asked over http://');
    if (!cur.owner && AJ.confirm) ajConfirmEnd();
    ajBusy();
  }
  function ajClose(words, isErr) {
    var sheet = $('nxasksheet');
    ajConfirmEnd();
    AJ.cur = null;
    AJ.swallow = {};
    if (!sheet.hidden) {
      sheet.hidden = true;
      cSay($('nxaskmsg'), '');
      var back = AJ.from;
      AJ.from = null;
      if (back && back.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
      else if (!$('nxasknote').hidden) $('nxasknoteopen').focus({ preventScroll: true });
    }
    if (words) { say(words, isErr); AJ.quiet = Date.now() + AJ_QUIET_MS; }
    ajNote(ajList());
  }
  function ajAnswer(answer) {
    var cur = AJ.cur, line = $('nxaskmsg');
    if (ajGuarded()) return;
    AJ.busy = true;
    ajBusy();
    cSay(line, answer === 'refuse' ? 'Refusing...' : 'Letting in...');
    api('POST', '/api/access/asks/answer', { id: cur.id, answer: answer }, 10000).then(function (r) {
      AJ.busy = false;
      if (AJ.cur !== cur) return;
      if (r.ok && r.data.done) {
        AJ.mine[cur.id] = true;
        if (S.status && r.data.asks) S.status.asks = r.data.asks;
        var d = r.data.done;
        ajClose(d.how === 'refused' ? 'Refused ' + d.name + '.' : 'Let ' + d.name + ' in as ' + roleWord(d.role) + '.');
      } else if ((r.status === 409 && r.data.done) || r.status === 404) {
        AJ.mine[cur.id] = true;               // (another Owner answered first, or it ended: said as it ended)
        ajClose(ajWords(r.data.done || ajDone(cur.id), cur.name));
      } else {
        ajBusy();
        cSay(line, r.status === 0 ? NO_NODE + '.' : (sentence(r.data.error || 'Could not answer') + '.').replace(/\.\.$/, '.'), true);
      }
    });
  }
  // Stop requests: "15 min" (the node takes none for 15 minutes, then again by itself) or "Off" (the switch in Setup)
  function ajStop(how) {
    var cur = AJ.cur, line = $('nxaskmsg');
    if (ajGuarded()) return;
    AJ.busy = true;
    ajBusy();
    cSay(line, 'Stopping requests...');
    var go = how === 'pause' ? api('POST', '/api/access/asks/pause', {}, 10000) : api('POST', '/api/access/asks/switch', { on: false }, 10000);
    go.then(function (r) {
      AJ.busy = false;
      if (AJ.cur !== cur) return;
      if (!r.ok) {
        ajBusy();
        cSay(line, r.status === 0 ? NO_NODE + '.' : (sentence(r.data.error || 'Could not stop requests') + '.').replace(/\.\.$/, '.'), true);
        return;
      }
      AJ.mine[cur.id] = true;
      if (S.status && r.data.asks) S.status.asks = r.data.asks;
      ajClose(how === 'pause' ? 'Requests to join are stopped for 15 minutes.' : 'Ask to join is off. Switch it on in Setup, Users and access.');
    });
  }
  $('nxasknote').addEventListener('click', ajOpen);         // (the whole bar; Open is its word and its key)
  // A key still down when the sheet opened (the Enter or Space that pressed Open, a held key) does nothing in it until
  // it has been let go once, as in the pad, FX and shader sheets.
  document.addEventListener('keydown', function (e) {
    if (AJ.cur && AJ.swallow[e.key]) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keyup', function (e) {
    if (AJ.cur && AJ.swallow[e.key]) { e.preventDefault(); e.stopPropagation(); delete AJ.swallow[e.key]; }
  }, true);
  window.addEventListener('blur', function () { AJ.swallow = {}; });
  // after each status: the notice, and the sheet's own request (it closes when that one ends)
  function drawAsks() {
    var list = ajList();
    ajNote(list);
    if (!AJ.cur || AJ.busy) return;
    var cur = list.filter(function (r) { return r.id === AJ.cur.id; })[0];
    if (!cur) {                               // it ended elsewhere: another Owner answered, it ran out, it was cancelled
      var gone = AJ.cur;
      ajClose(AJ.mine[gone.id] ? '' : ajWords(ajDone(gone.id), gone.name));
      return;
    }
    AJ.cur = cur;
    ajFill(list);
  }

  // ---- Connect (D174) ------------------------------------------------------------------
  // The screen of a device that is not paired: one code of 6 digits for every role, a name for the device and one
  // button. The node knows the role from the code (POST /api/pair {pin, name, tz}, the classic panel's own call) and
  // the answer says it: "Connected as Owner.", then the panel opens. Under "Locked out?": a recovery code (D81) and
  // the other ways in. GET /api/hello says whether owner codes are https-only (D79): until it has answered, and over
  // http:// when they are, the recovery code field is not offered, as nothing typed there may cross the network in the
  // clear. A 6 digit PIN typed by hand cannot be told from a guest's code before it is sent: the node replaces one
  // that came over http:// and the answer names the secure address. A PIN from a scanned QR code (#pin=) is known
  // to be one: it is not sent until hello has answered, and never over http:// while owner codes are https-only. A
  // code in the address (#code= or #pin=) is put in its boxes and taken out of the address at once. In a window of a
  // saved app, the line of D151 says why it asks again. Support through the tunnel signs in on the classic panel.
  var CN = { hello: null, asking: false, httpsOnly: false, busy: false, scanned: null, pinScan: null, code: null, ask: null };
  var APP_NOTE = 'This app keeps its own sign-in, apart from the browser it was saved from, so it asks once more. Type the code or the PIN shown on the node\'s screen. (A QR code scanned with the camera opens the browser, not this app.)';
  var ASKING = 'One moment: asking the node how it takes owner codes.', NO_HELLO = 'Could not ask the node.';
  (function () {
    var m = /^#(code|pin)=([0-9]{6})$/.exec(location.hash || '');
    if (!m) return;
    CN.scanned = { kind: m[1], value: m[2] };
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* the address keeps it */ }
  })();
  // the name a device is given unless it is changed, from what its browser says it is
  function deviceName() {
    var ua = navigator.userAgent || '', touch = navigator.maxTouchPoints || 0;
    if (/iPhone|iPod/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return 'iPad';      // (an iPad says it is a Mac with a touch screen)
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows PC';
    return 'Device';
  }
  function inApp() {
    try {
      return navigator.standalone === true || ['standalone', 'fullscreen', 'minimal-ui'].some(function (m) { return window.matchMedia('(display-mode: ' + m + ')').matches; });
    } catch (e) { return false; }
  }
  function zone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } }
  function hostWord() { return String(location.hostname || '').replace(/\.local\.?$/i, '') || 'This node'; }
  // an address the node gave, as a link only when it is an https:// one
  function httpsOf(u) { u = String(u || ''); return /^https:\/\/[^\s]+$/i.test(u) ? { href: u } : null; }
  function httpsLink() { return httpsOf(CN.hello && CN.hello.https); }
  // a line of words and links: [text, {href}, text]; its whole in its title
  function cSay(line, parts, isErr) {
    parts = Array.isArray(parts) ? parts : [parts || ''];
    line.textContent = '';
    parts.forEach(function (p) {
      if (p && typeof p === 'object') line.appendChild(el('a', null, p.href, { href: p.href }));
      else if (p) line.appendChild(document.createTextNode(String(p)));
    });
    var t = line.textContent;
    if (line.title !== t) line.title = t;
    line.classList.toggle('nx-err', !!isErr && !!t);
  }
  // "Open <the secure address>" when the node gave one, else its words without a link
  function openThere(before, link, after) {
    return link ? [before + 'Open ', link, after] : [before + 'Open the node\'s https:// address' + after];
  }
  // boxes of one digit each: a digit typed moves on, Backspace goes back, a paste or an autofilled code fills them all
  function digitBoxes(box, n, label, submit) {
    var ins = [];
    function spread(from, text) {
      var ds = String(text || '').replace(/\D/g, '').split(''), k = from;
      ds.forEach(function (d) { if (k < n) ins[k++].value = d; });
      (ins[Math.min(k, n - 1)] || ins[0]).focus();
    }
    for (var i = 0; i < n; i++) {
      (function (j) {
        var d = el('input', null, null, { type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: String(n), autocomplete: j === 0 ? 'one-time-code' : 'off',
          spellcheck: 'false', 'aria-label': label + ', digit ' + (j + 1) + ' of ' + n, id: box.id + '-' + (j + 1) });
        d.addEventListener('focus', function () { try { d.select(); } catch (e) { /* nothing to select */ } });
        d.addEventListener('input', function () {
          var v = d.value.replace(/\D/g, '');
          if (v.length > 1) { d.value = ''; spread(j, v); return; }
          d.value = v;
          if (v && ins[j + 1]) ins[j + 1].focus();
        });
        d.addEventListener('keydown', function (e) {
          if (e.key === 'Backspace' && !d.value && ins[j - 1]) { e.preventDefault(); ins[j - 1].value = ''; ins[j - 1].focus(); }
          else if (e.key === 'ArrowLeft' && ins[j - 1]) { e.preventDefault(); ins[j - 1].focus(); }
          else if (e.key === 'ArrowRight' && ins[j + 1]) { e.preventDefault(); ins[j + 1].focus(); }
          else if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
        d.addEventListener('paste', function (e) {
          var t = (e.clipboardData && e.clipboardData.getData('text')) || '';
          if (!/\d/.test(t)) return;
          e.preventDefault();
          spread(j, t);
        });
        ins.push(d);
        box.appendChild(d);
      })(i);
    }
    return {
      value: function () { return ins.map(function (d) { return d.value; }).join(''); },
      set: function (t) { ins.forEach(function (d) { d.value = ''; }); String(t || '').split('').forEach(function (c, k) { if (ins[k]) ins[k].value = c; }); },
      focus: function () { var e = ins.filter(function (d) { return !d.value; })[0] || ins[n - 1]; e.focus(); },
      disable: function (b) { ins.forEach(function (d) { d.disabled = b; }); }
    };
  }
  // what an answer that is not a pairing is said as (kind: code or recovery)
  function cWhy(r, kind) {
    if (r.status === 0) return NO_NODE + '.';
    if (r.status === 429 || r.data.retry_after) return 'Too many tries. Try again in ' + (r.data.retry_after || 60) + ' seconds.';
    if (r.status === 403 && r.data.https) {
      var link = httpsOf(r.data.https);
      if (r.data.pin_replaced) {
        return link ? ['This node takes the Owner PIN over https:// only. That PIN crossed the network in the clear, so the node made a new one. Use the new one at ', link, '.']
          : 'This node takes the Owner PIN over https:// only. That PIN crossed the network in the clear, so the node made a new one. Use the new one at the node\'s https:// address.';
      }
      return openThere('This node pairs an Owner over https:// only. ', link, ' and use the code there.');
    }
    if (r.status === 403) return kind === 'recovery' ? 'That recovery code is wrong or was used already.' : 'That code is wrong or has expired.';
    return (sentence(r.data.error || 'Could not connect') + '.').replace(/\.\.$/, '.');
  }
  // the PIN read from the node's QR code, on http:// while owner codes are https-only: never sent
  function pinNotSent() {
    return openThere('This is the Owner PIN. Over http:// it is not sent: it would cross the network in the clear. ', httpsLink(), ' and use it there.');
  }
  function cBusy(b) {
    CN.busy = b;
    ['nxconnectgo', 'nxrecgo', 'nxaskgo'].forEach(function (id) { $(id).disabled = b; });
    CN.code.disable(b);
  }
  function cJoin(secret, kind, line) {
    if (CN.busy) return;
    cBusy(true);
    cSay(line, 'Connecting...');
    var name = $('nxdevname').value.trim() || deviceName();
    api('POST', '/api/pair', { pin: secret, name: name, tz: zone() }, 15000).then(function (r) {
      if (!r.ok || !r.data.device) { cBusy(false); cSay(line, cWhy(r, kind), true); return; }
      // nothing typed stays in the page once it has done its work
      CN.code.set(''); $('nxreccode').value = ''; CN.pinScan = null;
      var said = 'Connected as ' + roleWord(r.data.device.role) + '.';
      cSay(line, said + ' Opening the panel.');
      setTimeout(function () { cOpen(said, r.data.timezone); }, 900);
    });
  }
  function cGo() {
    var line = $('nxconnectmsg'), v = CN.code.value();
    if (v.length !== 6) { cSay(line, 'Type the 6 digit code.', true); CN.code.focus(); return; }
    if (CN.pinScan && v === CN.pinScan) {
      if (!CN.hello) {
        cSay(line, 'One moment: asking the node.');
        if (!CN.asking) cAsk().then(function (ok) { if (ok) cGo(); else if (!S.leaving) cSay(line, NO_HELLO + ' Try again.', true); });
        return;
      }
      if (CN.httpsOnly) { cSay(line, pinNotSent(), true); return; }
    }
    cJoin(v, 'code', line);
  }
  function recGo() {
    var line = $('nxlockedmsg'), typed = $('nxreccode').value, bare = typed.replace(/[-\s]/g, '');
    if (CN.httpsOnly || !CN.hello) return;          // (the field is not offered then; nothing is sent)
    if (bare.length !== 12) { cSay(line, 'Type the 12 character code from your paper, like XXXX-XXXX-XXXX.', true); return; }
    // the alphabet has no 0, O, 1, I or L: a code with one was misread, and the node would count it as a wrong guess
    if (/[01OIL]/.test(bare)) { cSay(line, 'Recovery codes never have 0, O, 1, I or L in them. Read the paper again.', true); return; }
    cJoin(typed, 'recovery', line);
  }
  // the recovery code's box while hello has not answered: the wait, or why not and Try again (the field stays shut)
  function recWait(failed) {
    setText($('nxrecwait'), failed ? NO_HELLO : ASKING);
    $('nxrecwait').hidden = false;
    $('nxrecretry').hidden = !failed;
    $('nxrecform').hidden = true;
    $('nxrechttps').hidden = true;
  }
  // GET /api/hello: true once it has truly answered
  function cAsk() {
    CN.hello = null; CN.asking = true;
    recWait(false);
    return api('GET', '/api/hello', undefined, 8000).then(function (r) {
      CN.asking = false;
      if (!r.ok || !r.data || typeof r.data !== 'object') {
        var back = document.activeElement === $('nxrecretry');
        recWait(true);
        if (back) $('nxrecretry').focus();
        return false;
      }
      CN.hello = r.data;
      if (CN.hello.remote) { S.leaving = true; location.replace('/'); return false; }       // (support through the tunnel: the classic panel's screen)
      cHello();
      return true;
    });
  }
  // what hello said: the recovery code's field, or the secure address in its place
  function cHello() {
    var h = CN.hello || {}, link = httpsLink();
    CN.httpsOnly = !!(h.owner_https_only && location.protocol === 'http:');
    askOffer(h.ask === true);
    var moving = document.activeElement === $('nxrecretry');
    $('nxrecwait').hidden = true; $('nxrecretry').hidden = true;
    $('nxrecform').hidden = CN.httpsOnly;
    $('nxrechttps').hidden = !CN.httpsOnly;
    if (moving) (CN.httpsOnly ? $('nxlockedclose') : $('nxreccode')).focus();
    if (!CN.httpsOnly) return;
    cSay($('nxrechttps'), openThere('Over http:// this node does not take owner codes: they would cross the network in the clear. ', link, ' and type it there.'));
    var line = $('nxconnectmsg');
    if (CN.pinScan) cSay(line, pinNotSent(), true);
    else if (!line.textContent) cSay(line, openThere('An Owner uses the PIN over https:// only: over http:// it would cross the network in the clear. ', link, '.'));
  }
  function lockedOpen(open) {
    $('nxlocked').hidden = !open;
    $('nxlockedopen').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (!$('nxrecform').hidden) $('nxreccode').focus();
      else if (!$('nxrecretry').hidden) $('nxrecretry').focus();
      else $('nxlockedclose').focus();
    } else $('nxlockedopen').focus();
  }
  // An Owner device refused while owner access is only over the secure connection (D79: this page is on http://, or the
  // device was paired over http://): the node's words and a link to its https:// address in the Connect frame, and
  // nothing of the panel under it. Try again loads the page again (the setting may have been switched off).
  function secureOnly(d) {
    if (S.secure || S.leaving) return;
    S.secure = true;
    hSheets().forEach(function (s) { s.hidden = true; });
    root.setAttribute('data-connect', '');
    root.setAttribute('data-area', 'connect');
    document.documentElement.setAttribute('data-area', 'connect');
    setText($('nxname'), 'Secure address');
    setText($('nxcnode'), hostWord());
    $('nxcnode').hidden = false;
    $('nxconnect').hidden = true;
    $('nxsecure').hidden = false;
    areaColour();
    setText($('nxsecuremsg'), sentence(d.error || 'Owner access is only over the secure connection') + '.');
    var link = httpsOf(d.https), a = $('nxsecurelink');
    if (link) { a.href = link.href; setText(a, 'Open ' + link.href); a.hidden = false; }
    else { a.removeAttribute('href'); a.hidden = true; }
    $('nxsecureagain').onclick = function () { location.reload(); };
  }
  function showConnect() {
    if (S.secure) return;
    S.connect = true;
    hSheets().forEach(function (s) { s.hidden = true; });
    root.setAttribute('data-connect', '');
    root.setAttribute('data-area', 'connect');
    document.documentElement.setAttribute('data-area', 'connect');
    setText($('nxname'), 'Connect');
    setText($('nxcnode'), hostWord());
    $('nxcnode').hidden = false;
    $('nxconnect').hidden = false;
    areaColour();
    if (inApp()) { setText($('nxappnote'), APP_NOTE); $('nxappnote').hidden = false; }
    if (!CN.code) {
      CN.code = digitBoxes($('nxcode'), 6, 'Code', cGo);
      $('nxdevname').value = deviceName();
      $('nxdevname').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); cGo(); } });
      $('nxconnectgo').addEventListener('click', cGo);
      $('nxrecgo').addEventListener('click', recGo);
      $('nxrecretry').addEventListener('click', function () { if (!CN.asking) cAsk(); });
      $('nxreccode').addEventListener('input', function () { var f = $('nxreccode'), v = f.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20); if (f.value !== v) f.value = v; });
      $('nxreccode').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); recGo(); } });
      $('nxlockedopen').addEventListener('click', function () { lockedOpen(true); });
      $('nxlockedclose').addEventListener('click', function () { lockedOpen(false); });
      sheetKeys($('nxlocked'), function () { lockedOpen(false); });      // (Escape closes it; Tab stays in it)
      $('nxaskgo').addEventListener('click', askGo);
      $('nxcwaitcancel').addEventListener('click', askCancel);
      $('nxcwait').addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); askCancel(); } });
    }
    askOffer(false);                        // (until hello says the node offers it: its room is kept, nothing moves)
    if (!CN.ask) askView(false);
    var sc = CN.scanned;
    CN.scanned = null;
    if (sc) {
      CN.code.set(sc.value);
      CN.pinScan = sc.kind === 'pin' ? sc.value : null;
      cSay($('nxconnectmsg'), 'Code read from the QR code. Tap Connect.');
    } else CN.code.focus();
    cAsk();
  }
  // ---- Ask to join (D176), the asking side ----
  // The Connect screen's other way in, with the Device name above. The node makes a request with a two digit number
  // and a long request secret; the page keeps the secret in memory only (never in the address or in storage) and waits
  // with it, every ASK_WAIT_MS, in the place of the form: the number for the two people to compare, WAITING, the name
  // and how long is left, and Cancel (or Escape). Let in: "Connected as Guest." (Operator, Owner) and the panel opens,
  // as after a code. Refused, or nobody answered: said, and back to the form after ASK_BACK_MS with the same words.
  // POST /api/access/ask {name, tz}, /api/access/ask/wait {secret}, /api/access/ask/cancel {secret}.
  var ASK_WAIT_MS = 1500, ASK_BACK_MS = 1500;
  var ASK_ENDS = { refused: 'An Owner refused.', expired: 'No Owner answered.', 'not collected': 'No Owner answered.',
    'switched off': 'Ask to join was switched off on this node.', cancelled: 'This request ended: another one was made from this device.',
    stopped: 'An Owner stopped requests to join for now. Type a code instead.', reset: 'The node was reset. Ask again later.',
    removed: 'An Owner let this device in, but it was removed before it connected.' };
  function askOffer(on) {
    var box = $('nxcaskbox');
    if (on) box.removeAttribute('data-off'); else box.setAttribute('data-off', '');
    box.setAttribute('aria-hidden', on ? 'false' : 'true');
    $('nxaskgo').tabIndex = on ? 0 : -1;
  }
  function askView(on) {
    $('nxcform').hidden = on;
    $('nxcwait').hidden = !on;
  }
  function askChip(word, cls) { var c = $('nxcwaitchip'); setText(c, word); c.className = 'nx-chip' + (cls ? ' ' + cls : ''); }
  function askTick() {
    var a = CN.ask;
    if (a && !a.over) cSay($('nxcwaitline'), a.name + ' · ends in ' + mmss((a.ends - Date.now()) / 1000));
  }
  function askStop(a) {
    clearTimeout(a.timer); clearInterval(a.tick);
    a.over = true;
    if (CN.ask === a) CN.ask = null;
  }
  // back to the form, with what happened in its line
  function askToForm(words, isErr) {
    askView(false);
    cSay($('nxconnectmsg'), words, isErr);
    if (!$('nxcaskbox').hasAttribute('data-off')) $('nxaskgo').focus({ preventScroll: true });
  }
  function askGo() {
    var line = $('nxconnectmsg');
    if (CN.busy || CN.ask || !CN.hello || CN.hello.ask !== true) return;
    cBusy(true);
    cSay(line, 'Asking the node...');
    var name = $('nxdevname').value.trim() || deviceName();
    api('POST', '/api/access/ask', { name: name, tz: zone() }, 15000).then(function (r) {
      cBusy(false);
      if (!r.ok || typeof r.data.secret !== 'string') {
        if (r.status === 403) { CN.hello.ask = false; askOffer(false); }
        cSay(line, r.status === 0 ? NO_NODE + '.' : r.status === 429 ? (sentence(r.data.error || 'Too many tries') + '. Try again in ' + (r.data.retry_after || 60) + ' seconds.').replace(/\.\. /, '. ')
          : r.status === 403 ? (r.data.retry_after ? 'An Owner stopped requests to join for now. Type a code instead.' : 'Ask to join is switched off on this node. Type a code instead.') : (sentence(r.data.error || 'Could not ask') + '.').replace(/\.\.$/, '.'), true);
        return;
      }
      var a = CN.ask = { secret: r.data.secret, name: String(r.data.name || name), ends: Date.now() + (+r.data.seconds_left || 0) * 1000, timer: null, tick: null, over: false };
      cSay(line, '');
      setText($('nxcnum'), pad2(r.data.number));
      askChip('Waiting');
      askTick();
      $('nxcwaitcancel').disabled = false;
      askView(true);
      $('nxcwaitcancel').focus({ preventScroll: true });
      a.tick = setInterval(askTick, 1000);
      askPoll(a);
    });
  }
  function askPoll(a) {
    a.timer = setTimeout(function () {
      if (a.over) return;
      api('POST', '/api/access/ask/wait', { secret: a.secret }, 10000).then(function (r) {
        if (a.over) return;
        var st = r.ok ? r.data.state : r.status === 404 ? 'expired' : null;
        if (st === 'let in' && r.data.device) return askIn(a, r.data);
        if (st === 'waiting') {
          if (typeof r.data.seconds_left === 'number') a.ends = Date.now() + r.data.seconds_left * 1000;
          return askPoll(a);
        }
        if (st) return askEnd(a, ASK_ENDS[st] || 'This request ended.', st === 'refused' ? 'Refused' : 'Ended');
        if (r.status === 0) return askPoll(a);          // (the node did not answer this once: ask again)
        askEnd(a, (sentence(r.data.error || 'Could not ask') + '.').replace(/\.\.$/, '.'), 'Ended');
      });
    }, ASK_WAIT_MS);
  }
  function askIn(a, d) {
    askStop(a);
    var said = 'Connected as ' + roleWord(d.device.role) + '.';
    askChip('Let in', 'nx-on');
    cSay($('nxcwaitline'), said + ' Opening the panel.');
    $('nxcwaitcancel').disabled = true;
    setTimeout(function () { askView(false); cOpen(said, d.timezone); }, 900);
  }
  function askEnd(a, words, chip) {
    askStop(a);
    if (words === ASK_ENDS['switched off'] || words === ASK_ENDS.stopped) { if (CN.hello) CN.hello.ask = false; askOffer(false); }
    askChip(chip, 'nx-no');
    cSay($('nxcwaitline'), words, true);
    $('nxcwaitcancel').disabled = true;
    setTimeout(function () { if (!CN.ask && S.connect) askToForm(words, true); }, ASK_BACK_MS);
  }
  function askCancel() {
    var a = CN.ask;
    if (!a) return;
    askStop(a);
    api('POST', '/api/access/ask/cancel', { secret: a.secret }, 8000);
    askToForm('You stopped asking.', false);
  }
  // paired: the panel opens in place, and the status line keeps what the pairing said
  function cOpen(said, tz) {
    S.connect = false;
    $('nxlocked').hidden = true;
    $('nxconnect').hidden = true;
    $('nxcnode').hidden = true;
    root.removeAttribute('data-connect');
    if (tz && tz.error) say(said + ' ' + tz.error, true);
    else if (tz) say(said + ' This node was on ' + tz.was + '. Its time zone is now ' + tz.zone + ', the one this device is in.');
    else say(said);
    go(S.tab);
    poll();                                // (its first answer reads the rest, as at the start)
  }

  // ---- start ------------------------------------------------------------------------
  // Inside the FireTab launcher the foot keeps clear of the launcher's own swipe edge (as the classic panel does).
  if (/NXLXLauncher\//.test(navigator.userAgent)) document.documentElement.setAttribute('data-launcher', '');
  go((location.hash || '').slice(1));
  drawHas();                               // (from what this node said at its last load in this tab, if it said it)
  poll();
  setInterval(poll, 1000);
  setInterval(askHealth, 10000);
  // (the pads, as another device may have left them: asked again now and then while Play is open and no pad is being edited)
  setInterval(function () { if (S.tab === 'play' && !P.sheet) loadPads(); }, 5000);
  // (FX, as another device may have left them: read while in view, unless a change of this page is on its way)
  setInterval(function () { if (fxVisible() && !F.sending && !F.order.length && !fxHeld()) fxLoad(); }, FX_POLL_MS);
  // (Controls, as the node and other devices leave the shader: read while in view, unless a change of this page is on its way)
  setInterval(function () { if (shVisible() && !K.sending && !K.queue && !K.busy && !shHeld()) shLoad(); }, SH_POLL_MS);
  // (Control, as the node and other devices leave it: read while in view)
  setInterval(function () { if (ctlVisible()) ctlLoad(); }, CTL_POLL_MS);
  // (Setup, as the node and other devices leave it: each read of the open page as it falls due, while in view)
  setInterval(function () { if (setVisible()) setLoad(false); }, SET_POLL_MS);
  // (a network change that waits for its confirmation: read every second while it is in view)
  setInterval(function () { if (setVisible() && setFast()) { setLoad(false); drawSetup(); } }, 1000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { strobeLetGo(); miLeave(); mpLeave(); return; }
    poll(); askHealth(); if (!P.sheet) loadPads(); if (fxVisible()) fxLoad(); if (shVisible()) shLoad(); if (ctlVisible()) ctlLoad(); if (setVisible()) setLoad(true);
  });
  window.mctlNext = true;
})();
