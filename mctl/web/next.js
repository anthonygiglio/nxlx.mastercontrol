// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel (D155). It is a preview beside the classic panel (app.js), which stays the default: the frame (the
// place bar with the node button, one status line, four tabs, Play, Library, Control and Setup, and the transport
// strip), Play's Live page (the Now panel with More, banks of 16 pads, the source selector of a pad; D156, D158) and
// the Library (D159). The other screens come in later pieces; until then each says so and links back to the classic
// panel.
//
// No route here is new to the node. Every call is one the classic panel makes (the status has two fields more, D157):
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
//   POST /api/shaders {action: upload | delete}    Add, and Delete of an added shader
//   POST /api/media/rename {name, new}, POST /api/media/delete {name}    Rename and Delete of a clip or a still
//
// The page is built in next.html; this file fills it and never writes markup (textContent only). A state change
// never adds a line: the status line, the strip and the tabs keep their size whatever they say.
(function () {
  'use strict';

  var PANEL_KEY = 'mctl.panel';             // this browser's choice of panel: "next" while the new one is wanted (D155)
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
  var S = { status: null, device: null, health: null, failures: 0, away: false, tab: 'play', msg: '', leaving: false, changed: 0 };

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
  function say(text, isErr) {
    var line = $('nxstatus');
    S.msg = isErr ? sentence(text) : String(text || '');
    line.textContent = S.msg;
    line.title = S.msg;                    // the line is cut with dots where it is long: the whole of it is here
    line.className = 'nx-status' + (isErr ? ' nx-err' : '');
  }

  // ---- the node -------------------------------------------------------------
  function toClassic() {                   // this device is not signed in here: the classic panel has the way in
    if (S.leaving) return;
    S.leaving = true;
    location.replace('/');
  }
  // Every request has a number in the order it is sent; S.changed is the number of the last change (a POST). A status
  // asked for before it may hold what the node had before the change, so poll() leaves such an answer out.
  var asked = 0;
  // ms, if given: a request the node has not answered in that time is given up, and is answered as a lost connection.
  function api(method, path, body, ms) {
    var opts = { method: method, credentials: 'same-origin', headers: {} }, late = null;
    asked++;
    if (method === 'POST') {
      S.changed = asked;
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
        S.failures = 0;
        // back: whatever the line said about the lost connection (the away words, or a press that found no node) is
        // replaced, and the node button gets its word back
        if (S.away) { S.away = false; if (S.msg === AWAY || S.msg === NO_NODE) say('Connected again.'); draw(); }
        if (r.status === 401) toClassic();
        return { ok: r.ok, status: r.status, data: data || {} };
      });
    }, function () {
      clearTimeout(late);
      S.failures++;
      if (S.failures >= 2 && !S.away) { S.away = true; say(AWAY, true); draw(); }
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
    setText(nb, word ? name + ' · ' + word : name);
    nb.setAttribute('aria-label', 'Nodes. Connected to ' + name + (word === 'OK' ? ', OK.' : word ? ', check it.' : '.'));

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
    drawNow();
    drawPads();
    drawLib();
    if (L.item) drawItem();                // (a delete question says what plays now)
  }

  // One status request at a time: a poll asked for while one is out (the timer, or a press that wants the new state)
  // is made when that one has answered, so an older answer never lands after a newer one.
  var polling = false, pollAgain = false, pollSaid = '';
  function poll() {
    if (document.visibilityState === 'hidden' || S.leaving) return Promise.resolve();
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
        // the line must not stay on "Connecting". Not paired is on its way to the classic panel; no connection has its own words.
        if (!S.status && r.status !== 401 && r.status !== 0) { pollSaid = sentence(r.data.error || 'The node did not answer as expected (' + r.status + ')'); say(pollSaid, true); }
        return;
      }
      var first = !S.status;
      S.status = r.data;
      S.device = r.data.device || null;
      draw();
      if (first) { if (!S.msg || S.msg === CONNECTING || S.msg === pollSaid) say('Ready.'); askHealth(); loadPads(); if (S.tab === 'library') libLoad(); }
      else if (P.failed) loadPads();       // the pads could not be read: asked again at every poll until they are
    });
  }
  function askHealth() {
    if (document.visibilityState === 'hidden' || S.leaving || !S.device) return Promise.resolve();
    return api('GET', '/api/health').then(function (r) { if (r.ok) { S.health = r.data; draw(); } });
  }

  // ---- the tabs -------------------------------------------------------------
  function go(tab, focus) {
    if (TABS.indexOf(tab) < 0) tab = 'play';
    S.tab = tab;
    root.setAttribute('data-area', tab);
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
    try { history.replaceState(null, '', '#' + tab); } catch (e) { /* the address stays as it was */ }
  }
  $('nxtabs').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-tab]') : null;
    if (b) go(b.getAttribute('data-tab'));
  });
  $('nxtabs').addEventListener('keydown', function (e) {       // the arrows move along the tabs, Home and End to the ends
    var at = TABS.indexOf(S.tab), to = -1;
    if (e.key === 'ArrowRight') to = (at + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') to = (at + TABS.length - 1) % TABS.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = TABS.length - 1;
    if (to < 0) return;
    e.preventDefault();
    go(TABS[to], true);
  });

  // ---- back to the classic panel ----------------------------------------------
  // Every "Classic panel" control is a link to /#classic: the classic panel forgets the choice when it is opened
  // that way, so the way back works even if this file did not start. Here the choice is forgotten at the press too.
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('[data-classic]') : null;
    if (!a) return;
    try { localStorage.removeItem(PANEL_KEY); } catch (err) { /* storage blocked: the link's own address does it */ }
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
      try { w.location.replace(url); } catch (e) { /* the tab was closed */ }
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

  function words(lines) {                  // the left of a row: a name and its lines, [text, class]
    var n = el('span', 'nx-n');
    lines.forEach(function (l, i) { if (l && l[0]) n.appendChild(el(i ? 'i' : 'b', i ? l[1] || null : null, l[0])); });
    return n;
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
      var f = Array.prototype.filter.call(sheet.querySelectorAll('button, a[href], select, input'), function (x) { return !x.disabled && x.getClientRects().length > 0; });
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
    setText($('nxnowstate'), !loaded ? 'Stopped' : pl.paused ? 'Paused' : 'Live');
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
  $('nxmore').addEventListener('click', function () {
    var box = $('nxmorebox'), open = box.hidden;
    box.hidden = !open;
    $('nxmore').setAttribute('aria-expanded', open ? 'true' : 'false');
    setText($('nxmore'), open ? 'Less' : 'More');
  });
  // Live, Playlist, Auto, FX: one is shown. Only Live is built yet.
  $('nxmode').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-m]') : null;
    if (!b) return;
    Array.prototype.forEach.call($('nxmode').children, function (x) {
      x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
      $('nxm-' + x.getAttribute('data-m')).hidden = x !== b;
    });
  });

  // ---- Play, Live: the pads -----------------------------------------------------------
  // The node's banks (GET /api/pads), 16 pads each in four rows of four (D156). A tap plays the pad with the
  // transition in use (POST /api/play {pad: [bank, index]}, the call the classic pads make). A hold of 450 ms opens
  // the source selector for an Operator and an Owner; a Guest plays pads and assigns none, and the node refuses
  // POST /api/pads from anybody else whatever this page shows. The pad that plays is outlined; nothing else marks it.
  var IMAGE = /\.(png|jpe?g|bmp|gif)$/i;       // the node's stills (mediadrive.IMAGE_EXTENSIONS)
  var NDI_PAD_GUEST = 'This pad plays an NDI source. Ask an operator to start it.';
  var RENDER_PAD_GUEST = 'This pad cues a render node. Ask an operator to start it.';
  var PADS_UNREAD = 'Pads could not be read. Trying again.';
  var P = { banks: [], ndi: {}, render: {}, bank: 0, sheet: null, holding: null, failed: false };
  function padsGot(d) { P.banks = Array.isArray(d.banks) ? d.banks : []; P.ndi = d.ndi || {}; P.render = d.render || {}; if (P.bank >= P.banks.length) P.bank = 0; }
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
    setText($('nxpadscap'), P.failed ? PADS_UNREAD : mayAssign() ? 'Pads · hold to assign' : 'Pads');
    var key = JSON.stringify([P.bank, P.banks, P.ndi, P.render, r]);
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
        var na = !empty && (r === 'watch' || (r === 'guest' && !!(padNdi(pad) || padRender(pad))));
        var btn = el('button', 'nx-pad' + (empty ? ' nx-empty' : '') + (na ? ' nx-na' : ''), null, { type: 'button', id: 'nxpad-' + i, 'data-pad': i, 'aria-pressed': 'false', 'aria-disabled': na ? 'true' : null });
        if (!empty) btn.appendChild(el('span', 'nx-pv', padKind(pad), { 'aria-hidden': 'true' }));
        btn.appendChild(el('span', 'nx-k', id, { 'aria-hidden': 'true' }));
        btn.appendChild(el('b', null, empty ? 'Empty' : name, { 'aria-hidden': 'true' }));
        btn.setAttribute('data-says', 'Pad ' + id + ', ' + (empty ? 'empty' : padKind(pad).toLowerCase() + ' ' + name));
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
      else if (r.status !== 401) P.failed = true;     // (401: on its way to the classic panel)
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
    var line = $('nxpadmsg');
    line.textContent = isErr ? sentence(text) : String(text || '');
    line.className = 'nx-padmsg' + (isErr ? ' nx-err' : '');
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
      var files = (s.media.data.files || []).filter(function (f) { return IMAGE.test(f) === (k === 'stills'); });
      return files.length ? files.map(function (f) { return { id: f, name: stem(f), meta: base(f) }; }) : k === 'stills' ? 'No stills on the node yet.' : 'No clips on the node yet.';
    }
    if (k === 'shaders') {
      if (!s.shaders) return 'Loading the shaders...';
      if (!s.shaders.ok) return sentence(s.shaders.data.error || 'The shaders could not be read') + '.';
      if (s.shaders.data.enabled === false) return 'Shaders are off on this node.';
      var all = (s.shaders.data.shaders || []).filter(function (x) { return x && !x.error; });
      return all.length ? all.map(function (x) { return { id: x.id, name: shaderNice(x.id), meta: x.presets && x.presets.length ? x.presets.length + (x.presets.length === 1 ? ' preset' : ' presets') : '', presets: x.presets || [] }; })
        : 'No shaders on the node yet.';
    }
    if (!s.ndi) return 'Looking for NDI sources...';
    if (!s.ndi.ok) return sentence(s.ndi.data.error || 'The NDI sources could not be read') + '.';
    var d = s.ndi.data, seen = {}, rows = [];
    (d.sources || []).forEach(function (x) { seen[x.id] = true; rows.push({ id: x.id, name: String(x.name), meta: String(x.from || '') + ' · ' + (x.twins ? 'two senders use this name: not for a pad' : 'on the network now'), off: !!x.twins }); });
    (d.allowed || []).forEach(function (x) { if (!seen[x.id]) rows.push({ id: x.id, name: String(x.name), meta: String(x.from || '') + ' · not on the network now' }); });
    return rows.length ? rows : 'No NDI sources found. A pad holds an NDI source as its input.';
  }
  function drawSheet() {
    var s = P.sheet;
    if (!s) return;
    var pad = sheetPad(), id = padId(s.bank, s.index), was = pickOf(pad), cue = padRender(pad), list = $('nxpadlist');
    setText($('nxpadhead'), 'Pad ' + id);
    setText($('nxpadholds'), padEmpty(pad) ? 'Empty' : cue ? 'Cues ' + padRenderName(cue) + '. A render cue is edited in the classic panel.' : 'Plays ' + padName(pad));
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
    prow.classList.toggle('nx-off', s.kind !== 'shaders');      // its room is kept on every kind: the list does not move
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
      var row = el('button', 'nx-row' + (on ? ' nx-sel' : ''), null, { type: 'button', 'aria-pressed': on ? 'true' : 'false', 'data-id': x.id, disabled: x.off ? '' : null });
      row.appendChild(words([[x.name], [x.meta, 'nx-m']]));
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
    else api('GET', '/api/media').then(got);
  }
  function padSheetOpen(b, i, from, key) {
    var pad = ((P.banks[b] || {}).pads || [])[i];
    if (!pad || P.sheet) return;
    var was = pickOf(pad);
    P.sheet = { bank: b, index: i, from: from, swallow: key || null, kind: was ? was.kind : 'clips', pick: was, ending: pad.ending === 'stop' || pad.ending === 'hold' ? pad.ending : 'loop',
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
    var line = $('nxlibmsg');
    line.textContent = isErr ? sentence(text) : String(text || '');
    line.title = line.textContent;
    line.className = 'nx-padmsg' + (isErr ? ' nx-err' : '');
  }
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
    var asks = [api('GET', '/api/media', null, LIB_MS).then(function (r) { L.media = r; }), api('GET', '/api/shaders', null, LIB_MS).then(function (r) { L.shaders = r; }),
      api('GET', '/api/inputs', null, LIB_MS).then(function (r) { L.inputs = r; })];
    if (canLive()) asks.push(api('GET', '/api/ndi', null, LIB_MS).then(function (r) { L.ndi = r; }));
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
    if (canLive()) {
      var d = L.ndi, seen = {};
      if (!d) out.push({ note: 'Looking for NDI sources...' });
      else if (!d.ok) out.push({ note: sentence(d.data.error || 'The NDI sources could not be read') + '.' });
      else {
        (d.data.sources || []).forEach(function (x) {
          seen[x.id] = true;
          out.push({ key: 'ndi:' + x.id, kind: 'ndi', id: x.id, name: String(x.name), raw: x, now: true, off: !!x.twins,
            meta: ['NDI', String(x.from || ''), x.twins ? 'two senders use this name' : 'on the network'].filter(Boolean).join(' · ') });
        });
        (d.data.allowed || []).forEach(function (x) {
          if (!seen[x.id]) out.push({ key: 'ndi:' + x.id, kind: 'ndi', id: x.id, name: String(x.name), raw: x, now: false, meta: ['NDI', String(x.from || ''), 'not on the network now'].filter(Boolean).join(' · ') });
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
    var sl = storeLine();
    setText($('nxstorename'), sl[0]);
    setText($('nxstoreline'), sl[1]);
    $('nxstoreline').title = sl[1];
    $('nxstoreline').className = 'nx-m' + (sl[2] ? ' ' + sl[2] : '');
    var rows = libRows(k), list = $('nxliblist');
    var key = JSON.stringify([k, rows.map(function (x) { return [x.key, x.name, x.meta, x.note, x.off, !x.note && libPlaying(x, pl)]; })]);
    if (list.getAttribute('data-key') === key) return;
    var at = document.activeElement, focused = at && at.parentNode === list ? at.getAttribute('data-key') : null;
    list.setAttribute('data-key', key);
    list.textContent = '';
    rows.forEach(function (x) {
      if (x.note) { var line = el('div', 'nx-row'); line.appendChild(words([[''], [x.note]])); list.appendChild(line); return; }
      var on = libPlaying(x, pl);
      var row = el('button', 'nx-row', null, { type: 'button', 'data-key': x.key, 'aria-haspopup': 'dialog', 'aria-label': x.name + ', ' + x.meta + (on ? ', playing' : '') + '. Open.' });
      row.appendChild(words([[x.name], [x.meta, 'nx-m']]));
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
        if (xhr.status === 401) toClassic();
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
          resolve(r.ok ? null : why.indexOf(file.name + ': ') === 0 ? why.slice(file.name.length + 2) : why);
        });
      };
      reader.onerror = function () { resolve('the file could not be read'); };
      reader.readAsText(file);
    });
  }
  function libAdd(files, kind) {
    L.adding = true;
    drawLib();
    var added = 0, failed = [];
    files.reduce(function (chain, file) {
      return chain.then(function () { return kind === 'shaders' ? addShader(file) : addFile(file); }).then(function (why) {
        if (why) failed.push(file.name + ': ' + why); else added++;
      });
    }, Promise.resolve()).then(function () {
      L.adding = false;
      libBar(0);
      // several files: how many were added and how many failed, with the first reason, on the one kept line
      var text = files.length === 1 ? (failed.length ? failed[0] : files[0].name + ' added.')
        : added + ' of ' + files.length + ' added' + (failed.length ? ', ' + failed.length + ' failed. ' + failed[0] : '.');
      libSay(text, failed.length > 0);
      say(text, failed.length > 0);
      drawLib();
      libLoad();
    });
  }

  // ---- Library: an opened item ---------------------------------------------------------------
  function itemSay(text, isErr) {
    var line = $('nxitemmsg');
    line.textContent = isErr ? sentence(text) : String(text || '');
    line.title = line.textContent;
    line.className = 'nx-padmsg' + (isErr ? ' nx-err' : '');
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
  function itemFacts(it) {                 // [[name, value, class]] of what the node says of the item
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
    setText($('nxitemhead'), x.name);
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
        row.appendChild(el('span', 'nx-fv' + (f[2] ? ' ' + f[2] : ''), f[1]));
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

  // ---- start ------------------------------------------------------------------------
  // Inside the FireTab launcher the foot keeps clear of the launcher's own swipe edge (as the classic panel does).
  if (/NXLXLauncher\//.test(navigator.userAgent)) document.documentElement.setAttribute('data-launcher', '');
  go((location.hash || '').slice(1));
  poll();
  setInterval(poll, 1000);
  setInterval(askHealth, 10000);
  // (the pads, as another device may have left them: asked again now and then while Play is open and no pad is being edited)
  setInterval(function () { if (S.tab === 'play' && !P.sheet) loadPads(); }, 5000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState !== 'hidden') { poll(); askHealth(); if (!P.sheet) loadPads(); } });
  window.mctlNext = true;
})();
