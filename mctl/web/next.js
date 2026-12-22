// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The new panel, the frame (D155). It is a preview beside the classic panel (app.js), which stays the default:
// the place bar with the node button, one status line, four tabs (Play, Library, Control, Setup) and the transport
// strip. The screens themselves come in later pieces; until then each says so and links back to the classic panel.
//
// Nothing here is new to the node. Every call is one the classic panel makes:
//   GET  /api/status                     once a second while the page is shown: what plays, the mix, this device
//   GET  /api/health                     every ten seconds: OK or CHECK on the node button, and why in the Nodes list
//   GET  /api/nodes                      when the Nodes list opens (Operator and Owner): the other nodes on the network
//   POST /api/control {action: stop}     Stop, after a hold
//   POST /api/control {action: pause}    Pause and Play, one button
//   POST /api/fade {seconds: 2}          Fade out and Fade in, one button; the node decides which (D75)
//   POST /api/blackout {on}              Blackout, after a hold
//   POST /api/handover/ticket            opening a node this node trusts signed in (D132), as the classic list does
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
  var S = { status: null, device: null, health: null, failures: 0, away: false, tab: 'play', msg: '', leaving: false };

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
  function api(method, path, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (method === 'POST') {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-MCTL-Request'] = '1';
      opts.body = JSON.stringify(body || {});
    }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        S.failures = 0;
        // back: whatever the line said about the lost connection (the away words, or a press that found no node) is
        // replaced, and the node button gets its word back
        if (S.away) { S.away = false; if (S.msg === AWAY || S.msg === NO_NODE) say('Connected again.'); draw(); }
        if (r.status === 401) toClassic();
        return { ok: r.ok, status: r.status, data: data || {} };
      });
    }, function () {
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
  }

  // One status request at a time: a poll asked for while one is out (the timer, or a press that wants the new state)
  // is made when that one has answered, so an older answer never lands after a newer one.
  var polling = false, pollAgain = false, pollSaid = '';
  function poll() {
    if (document.visibilityState === 'hidden' || S.leaving) return Promise.resolve();
    if (polling) { pollAgain = true; return Promise.resolve(); }
    polling = true;
    return api('GET', '/api/status').then(function (r) {
      polling = false;
      if (pollAgain) { pollAgain = false; setTimeout(poll, 0); }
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
      if (first) { if (!S.msg || S.msg === CONNECTING || S.msg === pollSaid) say('Ready.'); askHealth(); }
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
  $('nxnodes').addEventListener('keydown', function (e) {
    var sheet = $('nxnodes');
    if (e.key === 'Escape') { e.stopPropagation(); nodesOpen(false); return; }
    if (e.key !== 'Tab') return;           // Tab stays in the list while it is open: past the last control it goes round to the first
    var f = Array.prototype.filter.call(sheet.querySelectorAll('button, a[href]'), function (x) { return !x.disabled && x.getClientRects().length > 0; });
    if (!f.length) return;
    var a = document.activeElement, first = f[0], last = f[f.length - 1];
    if (e.shiftKey ? (a === first || !sheet.contains(a)) : (a === last || !sheet.contains(a))) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  });

  // ---- start ------------------------------------------------------------------------
  // Inside the FireTab launcher the foot keeps clear of the launcher's own swipe edge (as the classic panel does).
  if (/NXLXLauncher\//.test(navigator.userAgent)) document.documentElement.setAttribute('data-launcher', '');
  go((location.hash || '').slice(1));
  poll();
  setInterval(poll, 1000);
  setInterval(askHealth, 10000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState !== 'hidden') { poll(); askHealth(); } });
  window.mctlNext = true;
})();
